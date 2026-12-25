"""La app con contadores por worker, para medir el piso en las corridas de carga (T-4.30).

    CARGA_RAIZ=<checkout a medir> CARGA_CONTADORES=<carpeta fuera del repositorio> \\
    ENTORNO=desarrollo DATABASE_URL=…/carta_carga_<algo> \\
        taskset -c 0,1 .venv/bin/uvicorn instrumentada:app --app-dir pruebas/carga --workers 2 …

Envuelve `app.main:app` **sin cambiar su comportamiento** y cuenta, en la memoria de cada worker:

- las sentencias SQL (las mismas cabezas que `explicar.py`) por ruta (método y plantilla, con los
  ids como `{id}`), y las de fondo (las lecturas del `Canal` de la línea, fuera de toda petición);
- las peticiones por ruta y las fotos del piso armadas en la base (`comanda.leer_foto`) por ruta;
- cada `GET /op/comandas` sin `estado` (y su gemela del panel): si salió de la memoria del worker o
  se armó en la base (alguna sentencia dentro de `comanda.comandas_del_piso`) y **por qué**: el
  estado de `avisos.memoria_piso` para ese restaurante justo antes (foto con comandas, foto sin
  comandas o sin foto) y, sin foto, lo último que le pasó: invalidada por un aviso de la base,
  invalidada por una escritura atendida en este worker, vencida, vaciada o nunca guardada; con
  el código de T-4.30, `sin_foto_en_vuelo` si había una lectura de la foto en curso al llegar
  (`comanda._vuelo`: la espera sin sentencias propias si su generación es la vigente);
- en la cabecera `X-Carga-Foto` de `GET /op/mesas` y `GET /op/comandas`, a qué hora empezó a leerse
  la foto con que se contestó (microsegundos del reloj de la máquina, el mismo para todos los
  workers): los `ETag` no dicen cuál de dos versiones es la más vieja, y esto sí (T-4.87);
- con el código de T-4.30, cada `comanda._foto_del_piso` por ruta con el mismo estado y su origen
  (`memoria` si no corrió ninguna sentencia: de la memoria o de una lectura en curso).

Cada segundo vuelca los contadores a `<CARGA_CONTADORES>/<pid>.json`; `carga.mjs --contadores`
resta los de antes y después de la ventana de medición. `CARGA_RAIZ` va al frente de `sys.path`
antes de importar la app: así la misma envoltura mide el código de antes (una copia de trabajo
del commit base, `git worktree`) y el de después. Sólo lee atributos privados de la memoria del piso
para clasificar; no los escribe.
"""

from __future__ import annotations

import contextvars
import json
import os
import re
import sys
import threading
import time
from collections import Counter
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any
from uuid import UUID

_raiz = os.environ.get("CARGA_RAIZ")
if _raiz:
    sys.path.insert(0, str(Path(_raiz).resolve()))

from sqlalchemy import event  # noqa: E402

import app as paquete_app  # noqa: E402
from app.db.database import engine  # noqa: E402
from app.main import app as aplicacion  # noqa: E402
from app.services import avisos, comanda  # noqa: E402
from app.services import sesion as sesion_mesa  # noqa: E402

CONTADORES: Counter[str] = Counter()
_RUTA: contextvars.ContextVar[str] = contextvars.ContextVar("carga_ruta", default="fondo")
# Las cajas abiertas (una por envoltura en curso): cada sentencia cuenta en todas.
_CAJAS: contextvars.ContextVar[tuple[list[int], ...]] = contextvars.ContextVar(
    "carga_cajas", default=()
)
# La hora de la foto del piso con que se contesta la petición en curso (la última que se usó).
_FOTO: contextvars.ContextVar[list[int] | None] = contextvars.ContextVar("carga_foto", default=None)
_CON_FOTO = {"GET /op/mesas", "GET /op/comandas"}
_ID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|carga-\d+")
_CABEZAS = {"SELECT", "WITH", "UPDATE", "INSERT", "DELETE"}


def _plantilla(metodo: str, ruta: str, consulta: bytes) -> str:
    plantilla = _ID.sub("{id}", ruta)
    if plantilla.startswith("/api/v1/p/menu/"):
        plantilla = "/api/v1/p/menu/{slug}"
    if b"estado=" in consulta:
        plantilla += "?estado"
    return f"{metodo} {plantilla.removeprefix('/api/v1')}"


@event.listens_for(engine.sync_engine, "before_cursor_execute")
def _contar_sentencia(  # noqa: PLR0913 — la firma la pone SQLAlchemy
    _conn: Any, _cursor: Any, statement: str, _parameters: Any, _context: Any, _executemany: bool
) -> None:
    if statement.lstrip().split(None, 1)[0].upper() not in _CABEZAS:
        return
    CONTADORES[f"sql {_RUTA.get()}"] += 1
    for caja in _CAJAS.get():
        caja[0] += 1


# ---- La memoria del piso: lo último que le pasó a cada restaurante en este worker ----
memoria = avisos.memoria_piso
_ultimo: dict[UUID, str] = {}
_en_aviso = False


def _envolver_memoria() -> None:
    invalidar, guardar, vaciar = memoria.invalidar, memoria.guardar, memoria.vaciar

    def invalidar_contado(clave: UUID) -> None:
        _ultimo[clave] = "invalidada_por_aviso" if _en_aviso else "invalidada_por_escritura"
        invalidar(clave)

    def guardar_contado(foto: Any, generacion: int, **resto: Any) -> None:
        guardar(foto, generacion, **resto)
        clave = foto.restaurante_id
        entrada = memoria._fotos.get(clave)
        if entrada is not None and entrada.foto is foto:
            _ultimo[clave] = "guardada"
            CONTADORES["piso guardada"] += 1
        else:
            CONTADORES["piso descartada_por_generacion"] += 1

    def vaciar_contado() -> None:
        for clave in list(_ultimo):
            _ultimo[clave] = "vaciada"
        CONTADORES["piso vaciada"] += 1
        vaciar()

    memoria.invalidar = invalidar_contado  # type: ignore[method-assign,assignment]
    memoria.guardar = guardar_contado  # type: ignore[method-assign]
    memoria.vaciar = vaciar_contado  # type: ignore[method-assign]


def _envolver_escucha() -> None:
    original = avisos.Escucha._al_recibir

    def al_recibir(self: Any, conexion: object, pid: int, canal: str, carga: str) -> None:
        global _en_aviso
        _en_aviso = True
        try:
            original(self, conexion, pid, canal, carga)
        finally:
            _en_aviso = False

    avisos.Escucha._al_recibir = al_recibir  # type: ignore[method-assign,assignment]


def _estado_de(clave: UUID) -> str:
    entrada = memoria._fotos.get(clave)
    if entrada is not None and entrada.expira > memoria.reloj():
        return "foto_con_comandas" if "comandas" in entrada.foto.extras else "foto_sin_comandas"
    vuelo = getattr(comanda, "_vuelo", None)  # desde T-4.87; en T-4.30 era `_en_curso`
    if clave in (getattr(comanda, "_en_curso", {}) if vuelo is None else vuelo.en_curso):
        return "sin_foto_en_vuelo"
    if entrada is not None:
        return "sin_foto_vencida"
    motivo = _ultimo.get(clave)
    if motivo == "guardada":
        return "sin_foto_vencida"
    return f"sin_foto_{motivo}" if motivo else "sin_foto_nunca"


def _envolver_comandas() -> None:
    original: Callable[..., Awaitable[Any]] = comanda.comandas_del_piso

    async def comandas_del_piso(sesion: Any, restaurante_id: UUID, *pos: Any, **resto: Any) -> Any:
        estado = _estado_de(restaurante_id)
        caja = [0]
        ficha = _CAJAS.set((*_CAJAS.get(), caja))
        try:
            return await original(sesion, restaurante_id, *pos, **resto)
        finally:
            _CAJAS.reset(ficha)
            origen = "base" if caja[0] else "memoria"
            CONTADORES[f"comandas {origen} {estado}"] += 1
            CONTADORES[f"comandas_sql {origen} {estado}"] += caja[0]

    comanda.comandas_del_piso = comandas_del_piso  # type: ignore[assignment]


def _envolver_vuelo() -> None:
    """`comanda._foto_del_piso` (desde T-4.30; el código de antes no la tiene)."""
    original: Callable[..., Awaitable[Any]] | None = getattr(comanda, "_foto_del_piso", None)
    if original is None:
        return
    leer = original

    async def foto_del_piso(
        sesion: Any, restaurante_id: UUID, *, de_la_base: bool, **resto: Any
    ) -> Any:
        estado = "de_la_base" if de_la_base else _estado_de(restaurante_id)
        caja = [0]
        ficha = _CAJAS.set((*_CAJAS.get(), caja))
        try:
            leida = await leer(sesion, restaurante_id, de_la_base=de_la_base, **resto)
            hora = _FOTO.get()
            if hora is not None:
                hora[:] = [leida[0].extras.get("carga_empezo", 0)]
            return leida
        finally:
            _CAJAS.reset(ficha)
            origen = "base" if caja[0] else "memoria"
            CONTADORES[f"vuelo {_RUTA.get()} {origen} {estado}"] += 1

    comanda._foto_del_piso = foto_del_piso


def _envolver_foto() -> None:
    original: Callable[..., Awaitable[Any]] = comanda.leer_foto

    async def leer_foto(sesion: Any, restaurante_id: UUID) -> Any:
        CONTADORES[f"foto {_RUTA.get()}"] += 1
        empezo = time.monotonic_ns() // 1000
        foto = await original(sesion, restaurante_id)
        foto.extras["carga_empezo"] = empezo
        return foto

    comanda.leer_foto = leer_foto  # type: ignore[assignment]


def _envolver_estados() -> None:
    """`GET /p/sesion` que dice qué versión espera (desde T-4.87): `mesa forzada` es la que fue a
    la base teniendo este worker una foto vigente, porque no era la esperada."""
    vuelo = getattr(sesion_mesa, "vuelo_estados", None)
    if vuelo is None:
        return
    original: Callable[..., Awaitable[Any]] = vuelo.foto

    async def foto(sesion: Any, fotos: Any, clave: UUID, *pos: Any, **resto: Any) -> Any:
        habia = fotos.obtener(clave) is not None
        leida, propia = await original(sesion, fotos, clave, *pos, **resto)
        motivo = "memoria" if not propia else "forzada" if habia else "sin_foto"
        CONTADORES[f"mesa {motivo}"] += 1
        return leida, propia

    vuelo.foto = foto


@event.listens_for(engine.sync_engine, "checkout")
def _al_tomar_conexion(*_: Any) -> None:
    """Lo más que este worker tuvo tomado del pool a la vez (`max …` no se suma ni se resta)."""
    tomadas = engine.sync_engine.pool.checkedout()  # type: ignore[attr-defined]
    CONTADORES["max conexiones"] = max(CONTADORES["max conexiones"], tomadas)


_envolver_memoria()
_envolver_escucha()
_envolver_estados()
_envolver_comandas()
_envolver_vuelo()
_envolver_foto()


async def app(scope: dict[str, Any], receive: Any, send: Any) -> None:
    if scope["type"] != "http":
        await aplicacion(scope, receive, send)
        return
    ruta = _plantilla(scope["method"], scope["path"], scope.get("query_string", b""))
    CONTADORES[f"peticion {ruta}"] += 1
    ficha = _RUTA.set(ruta)
    hora: list[int] = []
    ficha_foto = _FOTO.set(hora if ruta in _CON_FOTO else None)

    async def enviar(mensaje: Any) -> None:
        if mensaje["type"] == "http.response.start" and hora:
            propia = (b"x-carga-foto", str(hora[0]).encode())
            mensaje = {**mensaje, "headers": [*mensaje.get("headers", []), propia]}
        await send(mensaje)

    try:
        await aplicacion(scope, receive, enviar if ruta in _CON_FOTO else send)
    finally:
        _FOTO.reset(ficha_foto)
        _RUTA.reset(ficha)


def _volcar(carpeta: Path) -> None:
    destino = carpeta / f"{os.getpid()}.json"
    temporal = carpeta / f".{os.getpid()}.json"
    while True:
        try:
            datos = dict(CONTADORES)
        except RuntimeError:  # cambió mientras se copiaba: al siguiente segundo
            time.sleep(0.05)
            continue
        temporal.write_text(json.dumps({"pid": os.getpid(), "t": time.time(), "c": datos}))
        temporal.replace(destino)
        time.sleep(1.0)


_carpeta = os.environ.get("CARGA_CONTADORES")
if _carpeta:
    Path(_carpeta).mkdir(parents=True, exist_ok=True)
    threading.Thread(target=_volcar, args=(Path(_carpeta),), daemon=True).start()
print(f"instrumentada: app desde {Path(paquete_app.__file__).parent}", file=sys.stderr, flush=True)
