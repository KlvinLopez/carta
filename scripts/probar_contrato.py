"""Prueba de contrato con `schemathesis` contra la API viva (T-4.9).

    ENTORNO=desarrollo uv run python scripts/seed.py            # base migrada y sembrada
    ENTORNO=desarrollo LIMITE_ADMIN_POR_IP=1000000 AVISOS_LLAVE="$(openssl rand -base64 32)" \\
        uv run uvicorn app.main:app --port 8000
    ENTORNO=desarrollo uv run python scripts/probar_contrato.py --url http://127.0.0.1:8000

**Dos direcciones** (ADR-023): la API sabe a cuál le hablan por el `Host`, así que cada petición
lleva el suyo (`DOMINIO` para todo, `DOMINIO_PANEL` para `/api/v1/admin`); `--url` dice sólo a
dónde conectar. Con el `Host` equivocado casi todo responde 404, que muchas rutas declaran: por
eso cada pasada falla si ninguna de sus respuestas pasó de 404 o 410 (`llego_a_la_api`).

**Con `AVISOS_LLAVE`** (T-4.59), una nueva cada vez: sin ella las cuatro rutas de avisos sin sesión
contestan siempre 503, que aquí es un fallo, y no se probaría nada de lo que hay detrás.

Lee `/openapi.json` de la API que corre y comprueba que cada ruta responde sólo lo que su
contrato declara (códigos, envoltura de error, esquema de la respuesta, cabeceras, sin 5xx):
todas las comprobaciones de la 4.36.2 listadas en `COMPROBACIONES`, menos
`positive_data_acceptance` (abajo). Cuatro pasadas:

1. **Sin credencial**, todas las rutas, en dos tandas (las de la carta y las del panel): cada una
   debe responder lo declarado (401, 403, 404, 422, 429…) con la envoltura de error, nunca un 500.
2. **Con la cookie de invitado**, las rutas de `/p`: así llegan a la lógica del comensal. El
   límite del comensal es de 120 peticiones por minuto **por miembro** y un 429 ocultaría lo que
   hay detrás, así que se turnan `MIEMBROS` comensales, cada uno solo en su mesa de «La Ceiba»
   (las que deja `scripts/seed.py`): a cada uno le toca una petición de cada `MIEMBROS` y ninguno
   pasa de `RITMO_POR_MIEMBRO` (T-4.74; con uno solo, la pasada era 361 de los 390 s del paso,
   medido en la corrida 51705036050). Los casos son los mismos: el turno cambia sólo la cabecera
   `Cookie` de lo que ya se iba a mandar (`before_call`, en este mismo archivo). Cada uno tiene
   además **un compañero en su mesa**, que entró después: una ruta con `{miembro_id}` recibe por
   turnos al propio comensal, a su compañero y el identificador generado, y la pasada falla si
   falta alguna de las respuestas de `EXIGIDAS_CON_SESION`. La pasada llega con su propia IP (`IP_DE_LOS_COMENSALES`, por `X-Forwarded-For`, que uvicorn sólo cree
   desde la misma máquina): `entrar` y `ver` cuentan por IP y las pasadas anteriores, sin
   credencial, ya gastaron el minuto. Un 401 o un 429 del límite de tasa en esta pasada la pone
   en rojo (`sin_rechazos_de_la_puerta`): el turno no está puesto, el ritmo ya no cabe o la API
   no corre como en `ci.yml`.
3. **Salir de la mesa**, aparte y al final: retira al miembro de la mesa 1 y todo lo que venga
   después daría 403.

**Por qué `ENTORNO=desarrollo`.** La semilla se niega en cualquier otro entorno (borra y recrea
«La Ceiba»: es el único borrado físico del proyecto) y la API tiene que correr sobre esa base.
`/openapi.json` se publica igual en todos los entornos; lo que cambia en desarrollo es Swagger y
`/almacen`, que esta prueba no toca. El script se niega si la API no responde como desarrollo.

**Qué queda fuera** (por operación, método y ruta: `EXCLUIDAS`, cinco exactas).
- Las subidas `multipart` (`POST …/platillos/{id}/foto` y `POST …/restaurantes/{rid}/importaciones`):
  `schemathesis` genera partes de archivo al azar, que no son imágenes ni PDF y gastan el turno
  único de procesamiento; sus respuestas las cubren `tests/integration/test_fotos.py` y
  `test_importaciones.py`. `DELETE …/foto` sí se prueba.
- Las tres líneas SSE (`GET /p/sesion/eventos`, `/op/eventos`, `/admin/eventos/{rid}`): abren una
  respuesta que no termina (10 min); las cubren las pruebas de `test_linea_*`. `POST /p/eventos`
  (la analítica) sí se prueba.
- `positive_data_acceptance` («un dato válido según el esquema debe aceptarse»): varios campos
  de texto se validan con reglas de Pydantic que JSON Schema no expresa (sin caracteres de
  control, con al menos un carácter visible, `app/schemas/comun.py`) y rutas sin parámetros que
  responden 410 o 409 por el estado. El 422 o el 410 declarado es ahí la respuesta correcta.
  Se pierde la señal «el esquema publicado es más estrecho que la validación» (04 §11, fila de
  T-4.9, dice dónde avisa `schemathesis` y qué no se ve).

**Los 503 que piden esperar** (T-4.98). Cualquier ruta puede contestarlo si la base va lenta
(`app.api.esperas`), y en una máquina de la CI pasa. Uno con la envoltura, `Retry-After` en
segundos y un código de la base (`SERVICIO_OCUPADO`; en una lectura, también
`BASE_NO_DISPONIBLE`) **se repite una vez**, tras esperar lo que pide, y las comprobaciones ven la
segunda respuesta. Todo lo demás es rojo como cualquier 5xx: el segundo 503, uno sin `Retry-After`
o con otro código, un 500 (aunque el contrato lo declare), un 502 y un 504. Cada respuesta se
espera `PLAZO_DE_PETICION_S`, más que lo que tarda el 503 más lento. La corrida entera espera como
mucho `ESPERA_TOTAL_S`: agotado, ya no se repite. Al final dice cuántos hubo y en qué rutas, y es
roja (`revisar_las_esperas`) si pasan de `PARTE_MAXIMA` de las peticiones, si una operación sólo
contestó 503 o lo contestó de entrada la mayor parte de las veces, o si alguno se quedó sin repetir.
No cubre las peticiones con las que el guion prepara la corrida.

**Mínimos.** Cada pasada falla si prueba menos operaciones de `MINIMO_*`: un `/openapi.json` que
pierde rutas no puede pasar en verde.

Cómo declarar una respuesta nueva para que esta prueba no falle: ver 04 §11, fila de T-4.9.

Sale con 0 si todas las pasadas pasan, con 1 si alguna encuentra un fallo y con 2 si no pudo
prepararse (API caída, entorno que no es desarrollo, semilla ausente).
"""

from __future__ import annotations

import argparse
import asyncio
import itertools
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import uuid
from collections import Counter
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any, NamedTuple

import httpx
import schemathesis
from schemathesis.transport.requests import RequestsTransport
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from app.core.config import settings
from app.core.seguridad import COOKIE_INVITADO
from app.db.conexion import PLAZOS
from app.db.database import POOL_TIMEOUT_SEGUNDOS
from app.db.models import Mesa, OperadorRestaurante, Platillo, Restaurante
from app.services import llaves, permisos
from app.services.entrada import AutorPersonal

SLUG = "la-ceiba"
SEMILLA = 20261216
RAIZ = Path(__file__).resolve().parents[1]
# Quiénes se turnan en la pasada con cookie, cada uno en una mesa (la semilla trae 8), y lo que
# cada uno puede mandar por minuto (el límite es de 120, `app.api.publico.limites`).
MIEMBROS = 8
RITMO_POR_MIEMBRO = 110
# Los comensales del turno llegan al proceso de `schemathesis` por aquí, y a este archivo como sus
# *hooks* (`SCHEMATHESIS_HOOKS`).
VARIABLE_COMENSALES = "CARTA_COMENSALES_DEL_CONTRATO"
# Respuestas que la pasada con cookie tiene que haber visto (final de la ruta, código de estado,
# código de error): sin el propio `miembro_id` y el de un compañero no se llega a ellas.
EXIGIDAS_CON_SESION = (
    ("/no-lo-conozco", 409, "SOBRE_TI_MISMO"),
    ("/no-lo-conozco", 200, ""),
)
IP_DE_LOS_COMENSALES = "192.0.2.74"  # bloque reservado para ejemplos (RFC 5737)
# Sentar a la mesa también cuenta en el cubo de la IP: con la suya no le quita sitio a las tandas
# sin credencial (sus 429 llegarían antes y taparían otras respuestas).
IP_DE_LA_PREPARACION = "192.0.2.73"
MODULO_DE_HOOKS = "scripts.probar_contrato"
# Los 503 que piden esperar: el proceso de `schemathesis` anota cada petición en `ARCHIVO_ESPERAS`,
# junto al contrato, así que las cuatro pasadas comparten la cuenta y el tope.
ARCHIVO_ESPERAS = "esperas.jsonl"
VARIABLE_ESPERAS = "CARTA_ESPERAS_DEL_CONTRATO"
LECTURAS = ("GET", "HEAD")
PARTE_MAXIMA = 0.01  # de las peticiones de la corrida [supuesto]
ESPERA_TOTAL_S = 60  # lo que se espera como mucho en toda la corrida [supuesto]
# Una operación cuyo primer intento dio 503 tantas veces y en tanta parte de sus peticiones falla,
# aunque al repetir conteste: en el total de la corrida se diluye [supuestos].
DE_ENTRADA_MINIMO = 3
DE_ENTRADA_PARTE = 0.5
# Lo que `schemathesis` espera cada respuesta (sin decirlo, 10 s: lo mismo que tarda la base en
# cortar una sentencia, y ese 503 no llegaba). Lo más que tarda una ruta en contestar el suyo:
# esperar una conexión libre, comprobarla, abrir otra si estaba muerta, empezar, una sentencia que
# no contesta y deshacer (`app.db`); y 2 s de margen.
PLAZO_DE_PETICION_S = (
    POOL_TIMEOUT_SEGUNDOS + PLAZOS.conectar_s + 3 * PLAZOS.instante_s + PLAZOS.sentencia_s + 2
)
# Operaciones que quedan fuera de las pasadas, por método y ruta (lista cerrada: un patrón sobre
# la ruta atrapaba también `POST /p/eventos`, la analítica, y `DELETE …/foto`, que no son lo que
# se quería sacar). `tests/unit/test_probar_contrato.py` la compara con `app.openapi()`: una ruta
# SSE o multipart nueva, o una que desaparezca, la rompe.
LINEAS_SSE = (
    "GET /api/v1/p/sesion/eventos",
    "GET /api/v1/op/eventos",
    "GET /api/v1/admin/eventos/{rid}",
)
SUBIDAS = (
    "POST /api/v1/admin/platillos/{platillo_id}/foto",
    "POST /api/v1/admin/restaurantes/{rid}/importaciones",
)
EXCLUIDAS = (*LINEAS_SSE, *SUBIDAS)
SALIR = "POST /api/v1/p/mesa/salir"
# Todas las comprobaciones de `schemathesis` 4.36.2 menos `positive_data_acceptance` (ver arriba):
# listadas a propósito para que la exclusión se vea en el comando.
COMPROBACIONES = (
    "not_a_server_error",
    "status_code_conformance",
    "content_type_conformance",
    "response_headers_conformance",
    "response_schema_conformance",
    "negative_data_rejection",
    "missing_required_header",
    "unsupported_method",
    "allow_header_conformance",
    "use_after_free",
    "ensure_resource_availability",
    "ignored_auth",
    "object_level_authorization",
)
# Mínimo de operaciones que cada pasada debe probar (línea «Tested: N» del resumen de
# `schemathesis`): un `/openapi.json` que pierde rutas hace fallar el job en vez de pasar con menos.
# Origen: las de `/p` y «salir», medidas en la corrida de T-4.9 (04 §11, su fila); las dos tandas
# sin credencial, el 23 de diciembre de 2026 en la de T-4.41.
MINIMO_DE_LA_CARTA = 52
MINIMO_DEL_PANEL = 57
MINIMO_CON_COOKIE = 18
MINIMO_SALIR = 1
CODIGO_PREPARACION = 2
# Las rutas que sólo existen en la dirección del panel (`app.core.sitios.API_PANEL`).
RUTAS_DEL_PANEL = r"^/api/v1/admin"
RE_PROBADAS = re.compile(r"^\s*Tested:\s+(\d+)\s*$", re.MULTILINE)


def esperar_api(url: str, segundos: int = 60) -> None:
    limite = time.monotonic() + segundos
    while time.monotonic() < limite:
        try:
            if httpx.get(f"{url}/health", timeout=2).status_code == 200:
                return
        except httpx.HTTPError:
            pass
        time.sleep(1)
    print(f"La API no responde en {url}/health tras {segundos} s.", file=sys.stderr)
    raise SystemExit(CODIGO_PREPARACION)


def de_la_carta() -> dict[str, str]:
    return {"Host": settings.DOMINIO}


def del_panel() -> dict[str, str]:
    return {"Host": settings.DOMINIO_PANEL}


def exigir_direcciones(url: str) -> None:
    """La API conoce las mismas dos direcciones que este guion: sin eso todo sería 404."""
    panel = httpx.get(f"{url}/api/v1/admin/restaurantes", headers=del_panel(), timeout=5)
    if panel.status_code != 401:
        print(
            f"El panel ({settings.DOMINIO_PANEL}) respondió {panel.status_code} y no 401: la API "
            "y este guion deben correr con los mismos DOMINIO y DOMINIO_PANEL.",
            file=sys.stderr,
        )
        raise SystemExit(CODIGO_PREPARACION)


def exigir_desarrollo(url: str) -> None:
    """En desarrollo FastAPI publica Swagger en `/docs`; en los demás entornos no."""
    if httpx.get(f"{url}/docs", headers=de_la_carta(), timeout=5).status_code != 200:
        print(
            "La API no corre con ENTORNO=desarrollo (no publica /docs): esta prueba y la "
            "semilla sólo valen en desarrollo.",
            file=sys.stderr,
        )
        raise SystemExit(CODIGO_PREPARACION)


def exigir_avisos(url: str) -> None:
    """Los avisos al teléfono están encendidos (`AVISOS_LLAVE`)."""
    llave = httpx.get(f"{url}/api/v1/admin/avisos/llave", headers=del_panel(), timeout=5)
    if llave.status_code != 200:
        print(
            f"Los avisos al teléfono respondieron {llave.status_code} y no 200: la API corre sin "
            'AVISOS_LLAVE. Arráncala con AVISOS_LLAVE="$(openssl rand -base64 32)".',
            file=sys.stderr,
        )
        raise SystemExit(CODIGO_PREPARACION)


async def _datos_de_la_semilla() -> tuple[str, list[tuple[str, str]]] | None:
    """(id de un platillo, [(código público, secreto del QR de una llave nueva del dueño)] de las
    mesas 1 a `MIEMBROS`) de «La Ceiba», o `None` sin semilla. Desde T-4.22 escanear no une a
    nadie (Spec 004): la cookie del comensal sale de unirse con la llave, que se pide aquí al
    servicio, como el dueño, y sólo vive en memoria."""
    motor = create_async_engine(settings.DATABASE_URL)
    try:
        async with AsyncSession(motor, expire_on_commit=False) as sesion:
            mesas = (
                await sesion.scalars(
                    select(Mesa)
                    .join(Restaurante, Restaurante.id == Mesa.restaurante_id)
                    .where(Restaurante.slug == SLUG, Mesa.numero <= MIEMBROS)
                    .order_by(Mesa.numero)
                )
            ).all()
            platillo = await sesion.scalar(
                select(Platillo.id)
                .join(Restaurante, Restaurante.id == Platillo.restaurante_id)
                .where(Restaurante.slug == SLUG, Platillo.activo.is_(True))
                .order_by(Platillo.id)
                .limit(1)
            )
            if len(mesas) != MIEMBROS or platillo is None:
                return None
            restaurante_id = mesas[0].restaurante_id
            dueno = await sesion.scalar(
                select(OperadorRestaurante.usuario_id).where(
                    OperadorRestaurante.restaurante_id == restaurante_id,
                    OperadorRestaurante.rol.in_(permisos.ROLES_DUENO),
                    OperadorRestaurante.activo.is_(True),
                )
            )
            if dueno is None:
                return None
            # Antes de la primera llave: `dar_del_personal` confirma y expira lo cargado.
            datos = [(m.id, m.codigo_publico) for m in mesas]
            llaves_dadas: list[tuple[str, str]] = []
            for mesa_id, codigo in datos:
                dada = await llaves.dar_del_personal(
                    sesion, restaurante_id, mesa_id, AutorPersonal(usuario_id=dueno)
                )
                llaves_dadas.append((codigo, dada.token))
            return str(platillo), llaves_dadas
    finally:
        await motor.dispose()


def datos_de_la_semilla() -> tuple[str, list[tuple[str, str]]]:
    datos = asyncio.run(_datos_de_la_semilla())
    if datos is None:
        print("No hay «la-ceiba» sembrada: corre scripts/seed.py antes.", file=sys.stderr)
        raise SystemExit(CODIGO_PREPARACION)
    return datos


class Comensal(NamedTuple):
    """Quien se turna en la pasada con cookie."""

    cookie: str  # `carta_invitado=<pase>`, para la cabecera `Cookie`
    propio: str  # su `miembro_id`
    companero: str  # el de quien entró a su mesa después que él


def de_la_preparacion() -> dict[str, str]:
    return {**de_la_carta(), "X-Forwarded-For": IP_DE_LA_PREPARACION}


def unirse(url: str, cuerpo: dict[str, str]) -> tuple[str, str]:
    """Se une a una mesa de la semilla: (`carta_invitado=<pase>`, `miembro_id`)."""
    respuesta = httpx.post(
        f"{url}/api/v1/p/sesion/entrar", json=cuerpo, headers=de_la_preparacion(), timeout=10
    )
    if respuesta.status_code not in (200, 201):
        print(
            f"Entrar a una mesa dio {respuesta.status_code}: la prueba fuerza las mesas hasta "
            "dejarlas cerradas; vuelve a correr scripts/seed.py antes de repetirla.",
            file=sys.stderr,
        )
        raise SystemExit(CODIGO_PREPARACION)
    for cabecera in respuesta.headers.get_list("set-cookie"):
        if cabecera.startswith(f"{COOKIE_INVITADO}="):
            return cabecera.split(";", 1)[0], str(respuesta.json()["miembro"]["id"])
    print("La entrada no dejó la cookie de invitado.", file=sys.stderr)
    raise SystemExit(CODIGO_PREPARACION)


def _pedir_como(url: str, ruta: str, cookie: str) -> dict[str, Any]:
    cabeceras = {**de_la_preparacion(), "Cookie": cookie}
    respuesta = httpx.post(f"{url}{ruta}", headers=cabeceras, timeout=10)
    if respuesta.status_code not in (200, 201):
        print(f"Sentar a un compañero: {ruta} dio {respuesta.status_code}.", file=sys.stderr)
        raise SystemExit(CODIGO_PREPARACION)
    return dict(respuesta.json())


def sentar_comensales(url: str, llaves_de_mesas: list[tuple[str, str]]) -> list[Comensal]:
    """Un comensal por mesa, con la llave del dueño, y después su compañero, con «Agregar a
    alguien». El compañero dice «No voy a pedir»: cuenta como listo y no detiene las rondas."""
    comensales = []
    for codigo, llave in llaves_de_mesas:
        cookie, propio = unirse(url, {"codigo_mesa": codigo, "llave": llave})
        cifras = _pedir_como(url, "/api/v1/p/mesa/agregar", cookie)["cifras"]
        del_companero, companero = unirse(url, {"codigo_mesa": codigo, "cifras": cifras})
        _pedir_como(url, "/api/v1/p/orden/no-voy-a-pedir", del_companero)
        comensales.append(Comensal(cookie, propio, companero))
    return comensales


def _es_uuid(valor: object) -> bool:
    try:
        uuid.UUID(str(valor))
    except ValueError:
        return False
    return True


def turno_de_cookies(comensales: list[Comensal]) -> Callable[[Any, Any, dict[str, Any]], None]:
    """El *hook* `before_call`: pone a cada petición la cookie del siguiente comensal y, si la ruta
    lleva un `miembro_id` con forma de identificador, le toca por turnos el suyo, el de su
    compañero o el generado. Lo que se genera y cuánto se genera no cambia; lo que no es un UUID
    (un caso negativo) se manda tal cual. Va en el caso y no en `kwargs`, que `Case.call` ya
    reparte aparte (`headers=` repetido es un `TypeError`)."""
    turno = itertools.cycle(comensales)
    con_miembro = itertools.count()

    def before_call(context: Any, case: Any, kwargs: dict[str, Any]) -> None:
        quien = next(turno)
        case.headers = {**(case.headers or {}), "Cookie": quien.cookie}
        parametros = getattr(case, "path_parameters", None) or {}
        if _es_uuid(parametros.get("miembro_id")):
            elegido = (quien.propio, quien.companero, parametros["miembro_id"])
            case.path_parameters = {
                **parametros,
                "miembro_id": elegido[next(con_miembro) % len(elegido)],
            }

    return before_call


if os.environ.get(VARIABLE_COMENSALES):  # dentro del proceso de `schemathesis`
    schemathesis.hook(
        turno_de_cookies([Comensal(*c) for c in json.loads(os.environ[VARIABLE_COMENSALES])])
    )


def segundos_que_pide(
    metodo: str | None, estado: int, cabeceras: Mapping[str, list[str]], cuerpo: bytes
) -> int | None:
    """Lo que un 503 de la base pide esperar antes de repetir, o `None` si no se repite: no es un
    503, no trae la envoltura o `Retry-After` en segundos, o su código no es de la base."""
    if estado != 503:
        return None
    try:
        error = json.loads(cuerpo)["error"]
        codigo, _ = error["codigo"], error["mensaje"]
    except (ValueError, TypeError, KeyError):
        return None
    # Una escritura sin conexión contesta 500: un 503 con ese código no se repite (02 §10.4).
    if codigo != "SERVICIO_OCUPADO" and not (codigo == "BASE_NO_DISPONIBLE" and metodo in LECTURAS):
        return None
    pide = cabeceras.get("retry-after", [""])[0]
    return int(pide) if pide.isdecimal() else None


def _anotadas(registro: Path) -> list[dict[str, Any]]:
    if not registro.exists():
        return []
    return [json.loads(linea) for linea in registro.read_text(encoding="utf-8").splitlines()]


def repetir_las_esperas(enviar: Callable[..., Any], registro: Path) -> Callable[..., Any]:
    """Envuelve `RequestsTransport.send`, por donde sale cada petición de `schemathesis`, también
    las que mandan sus comprobaciones. Repite una vez el 503 que pide esperar y anota en `registro`
    los códigos de cada intento."""
    gastado = sum(a["espera"] for a in _anotadas(registro))

    def send(transporte: Any, case: Any, *args: Any, **kwargs: Any) -> Any:
        nonlocal gastado
        respuesta = enviar(transporte, case, *args, **kwargs)
        metodo = respuesta.request.method
        estados = [respuesta.status_code]
        pide = segundos_que_pide(
            metodo, respuesta.status_code, respuesta.headers, respuesta.content
        )
        cabe = pide is not None and gastado + pide <= ESPERA_TOTAL_S
        # Con el método que salió: un sondeo con otro método (405) no es esa operación.
        anotada: dict[str, Any] = {"op": f"{metodo} {case.operation.path}", "espera": 0}
        if pide is not None and cabe:
            time.sleep(pide)
            gastado += pide
            anotada["espera"] = pide
            respuesta = enviar(transporte, case, *args, **kwargs)
            estados.append(respuesta.status_code)
        elif pide is not None:
            anotada["sin_repetir"] = True
        anotada["estados"] = estados
        with registro.open("a", encoding="utf-8") as archivo:
            archivo.write(json.dumps(anotada) + "\n")
        return respuesta

    return send


if os.environ.get(VARIABLE_ESPERAS):  # dentro del proceso de `schemathesis`
    RequestsTransport.send = repetir_las_esperas(  # type: ignore[method-assign]
        RequestsTransport.send, Path(os.environ[VARIABLE_ESPERAS])
    )


def revisar_las_esperas(registro: Path) -> bool:
    """Los 503 de toda la corrida: dice cuántos y en qué rutas. Falla si pasan de `PARTE_MAXIMA`
    de las peticiones; si una operación sólo contestó 503, o lo contestó de entrada en
    `DE_ENTRADA_MINIMO` o más y en `DE_ENTRADA_PARTE` o más de las suyas; si alguno se quedó sin
    repetir porque se acabó la espera, o si no se anotó nada."""
    anotadas = _anotadas(registro)
    if not anotadas:
        print(
            "FALLA: no se anotó ninguna petición: el reintento de los 503 no está puesto en "
            "`schemathesis`.",
            file=sys.stderr,
        )
        return False
    peticiones = sum(len(a["estados"]) for a in anotadas)
    por_ruta = Counter(a["op"] for a in anotadas for estado in a["estados"] if estado == 503)
    total = sum(por_ruta.values())
    rutas = "".join(f" · {op} ×{n}" for op, n in sorted(por_ruta.items()))
    print(f"503: {total} de {peticiones} peticiones{rutas}")
    contestaron = {a["op"] for a in anotadas if any(estado != 503 for estado in a["estados"])}
    mudas = sorted(set(por_ruta) - contestaron)
    if mudas:
        print(f"FALLA: sólo contestó 503: {', '.join(mudas)}.", file=sys.stderr)
    suyas = Counter(a["op"] for a in anotadas)
    de_entrada = Counter(a["op"] for a in anotadas if a["estados"][0] == 503)
    siempre = [
        f"{op} ({n} de {suyas[op]})"
        for op, n in sorted(de_entrada.items())
        if n >= DE_ENTRADA_MINIMO and n >= DE_ENTRADA_PARTE * suyas[op]
    ]
    if siempre:
        print(
            f"FALLA: contestó 503 de entrada la mitad de las veces o más: {', '.join(siempre)}.",
            file=sys.stderr,
        )
    sin_repetir = Counter(a["op"] for a in anotadas if a.get("sin_repetir"))
    if sin_repetir:
        cuales = ", ".join(f"{op} ×{n}" for op, n in sorted(sin_repetir.items()))
        print(
            f"FALLA: {sum(sin_repetir.values())} se quedaron sin repetir porque se acabaron los "
            f"{ESPERA_TOTAL_S} s de espera de la corrida: {cuales}.",
            file=sys.stderr,
        )
    de_mas = total > PARTE_MAXIMA * peticiones
    if de_mas:
        print(
            f"FALLA: hubo 503 en más del {PARTE_MAXIMA * 100:g} % de las peticiones "
            f"({total} de {peticiones}).",
            file=sys.stderr,
        )
    return not (mudas or siempre or sin_repetir or de_mas)


def faltan_respuestas(informe: Path) -> list[str]:
    """Las de `EXIGIDAS_CON_SESION` que la pasada no vio."""
    entradas = json.loads(informe.read_text(encoding="utf-8"))["log"]["entries"]
    return [
        f"{final} → {estado} {codigo}".strip()
        for final, estado, codigo in EXIGIDAS_CON_SESION
        if not any(
            e["request"]["url"].split("?")[0].endswith(final)
            and e["response"]["status"] == estado
            and codigo in e["response"].get("content", {}).get("text", "")
            for e in entradas
        )
    ]


def sin_rechazos_de_la_puerta(informe: Path) -> bool:
    """En la pasada con cookie ninguna respuesta puede ser 401 (el turno no está puesto o un pase
    no vale) ni el 429 del límite de tasa (el ritmo no cabe o la pasada comparte IP): las dos
    esconden lo que hay detrás. Otro 429 es del dominio (`LLAMADA_RECIENTE`) y sí vale."""
    entradas = json.loads(informe.read_text(encoding="utf-8"))["log"]["entries"]
    return not any(
        e["response"]["status"] == 401
        or (
            e["response"]["status"] == 429
            and "DEMASIADAS_PETICIONES" in e["response"].get("content", {}).get("text", "")
        )
        for e in entradas
    )


def llego_a_la_api(informe: Path) -> bool:
    """Si alguna respuesta de `/api/` pasó del 404 y del 410, que es lo que contesta la dirección
    equivocada. `informe` es el HAR de la pasada."""
    entradas = json.loads(informe.read_text(encoding="utf-8"))["log"]["entries"]
    return any(
        "/api/" in e["request"]["url"] and e["response"]["status"] not in (404, 410)
        for e in entradas
    )


def correr(
    url: str,
    contrato: Path,
    titulo: str,
    *extra: str,
    host: dict[str, str],
    ejemplos: int,
    semilla: int,
    minimo: int,
    config: Path | None = None,
    excluir: tuple[str, ...] = (),
    comensales: list[Comensal] | None = None,
    con_sesion: bool = False,
) -> bool:
    """Una pasada de `schemathesis`. Falla si encuentra algo, si prueba menos de `minimo`
    operaciones (una lista de rutas que se encoge no puede pasar en verde) o si sus peticiones no
    llegaron a la API (`llego_a_la_api`). Con `comensales`, se turnan (`turno_de_cookies`). La
    pasada `con_sesion` no admite que la puerta la rechace (`sin_rechazos_de_la_puerta`) y tiene
    que haber visto lo de `EXIGIDAS_CON_SESION`: lo exige la pasada, lleguen o no las cookies."""
    print(f"\n=== {titulo} ===", flush=True)
    informe = contrato.with_name("pasada.har")
    informe.unlink(missing_ok=True)
    orden = [
        "schemathesis",
        *(["--config-file", str(config)] if config else []),
        "run",
        str(contrato),
        "--url",
        url,
        *(arg for nombre, valor in host.items() for arg in ("-H", f"{nombre}: {valor}")),
        "--report-har-path",
        str(informe),
        "--checks",
        ",".join(COMPROBACIONES),
        "--max-examples",
        str(ejemplos),
        "--seed",
        str(semilla),
        "--request-timeout",
        f"{PLAZO_DE_PETICION_S:g}",
        "--workers",
        "1",
        *(arg for nombre in (*EXCLUIDAS, *excluir) for arg in ("--exclude-name", nombre)),
        "--suppress-health-check",
        "all",
        *extra,
    ]
    salida: list[str] = []
    entorno = {
        **os.environ,
        "SCHEMATHESIS_HOOKS": MODULO_DE_HOOKS,
        VARIABLE_ESPERAS: str(contrato.with_name(ARCHIVO_ESPERAS)),
    }
    if comensales:
        entorno[VARIABLE_COMENSALES] = json.dumps(comensales)
    with subprocess.Popen(
        orden,
        cwd=RAIZ,  # `schemathesis` importa sus *hooks* desde la carpeta en que corre
        env=entorno,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    ) as proceso:
        assert proceso.stdout is not None
        for linea in proceso.stdout:
            print(linea, end="", flush=True)
            salida.append(linea)
    probadas = RE_PROBADAS.findall("".join(salida))
    n = int(probadas[-1]) if probadas else 0
    if proceso.returncode != 0:
        return False
    if n < minimo:
        print(
            f"FALLA: la pasada probó {n} operaciones y se esperaban al menos {minimo}: "
            "¿`/openapi.json` perdió rutas?",
            file=sys.stderr,
        )
        return False
    if not llego_a_la_api(informe):
        print(
            "FALLA: ninguna respuesta pasó de 404 o 410: las peticiones no llegaron a la API "
            f"por {host}.",
            file=sys.stderr,
        )
        return False
    if con_sesion and not sin_rechazos_de_la_puerta(informe):
        print(
            "FALLA: la pasada con cookie recibió un 401 o el 429 del límite de tasa: el turno de "
            "cookies no está puesto, un pase no vale o el ritmo ya no cabe.",
            file=sys.stderr,
        )
        return False
    if con_sesion and (faltan := faltan_respuestas(informe)):
        print(
            f"FALLA: la pasada con cookie no llegó a estas respuestas: {'; '.join(faltan)}.",
            file=sys.stderr,
        )
        return False
    print(f"operaciones probadas: {n} (mínimo {minimo})")
    return True


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    p.add_argument("--url", default="http://127.0.0.1:8000", help="la API que corre")
    p.add_argument("--ejemplos", type=int, default=25, help="casos por operación y fase")
    p.add_argument(
        "--ejemplos-con-cookie", type=int, default=4, help="lo mismo, en las pasadas de /p"
    )
    p.add_argument("--semilla", type=int, default=SEMILLA, help="fija el azar: corrida repetible")
    args = p.parse_args()
    url = args.url.rstrip("/")

    esperar_api(url)
    exigir_direcciones(url)
    exigir_desarrollo(url)
    exigir_avisos(url)
    platillo, llaves_de_mesas = datos_de_la_semilla()
    comensales = sentar_comensales(url, llaves_de_mesas)
    cookie = comensales[0].cookie  # la de la mesa 1, la que sale de la mesa al final

    with tempfile.TemporaryDirectory() as carpeta:
        # Valores reales para los parámetros de ruta que el azar no acierta: sin ellos el menú
        # y el detalle del platillo sólo se prueban con un 404.
        config = Path(carpeta) / "schemathesis.toml"
        config.write_text(
            f'[parameters]\nslug = "{SLUG}"\nplatillo_id = "{platillo}"\n', encoding="utf-8"
        )
        # El contrato sólo se publica en la carta; las rutas del panel se prueban desde el archivo.
        contrato = Path(carpeta) / "openapi.json"
        publicado = httpx.get(f"{url}/openapi.json", headers=de_la_carta(), timeout=10)
        contrato.write_bytes(publicado.raise_for_status().content)
        pasadas = {
            "sin credencial, carta": correr(
                url,
                contrato,
                "Las rutas de la carta, sin credencial",
                "--exclude-path-regex",
                RUTAS_DEL_PANEL,
                host=de_la_carta(),
                ejemplos=args.ejemplos,
                semilla=args.semilla,
                minimo=MINIMO_DE_LA_CARTA,
                config=config,
            ),
            "sin credencial, panel": correr(
                url,
                contrato,
                "Las rutas del panel, sin credencial",
                "--include-path-regex",
                RUTAS_DEL_PANEL,
                host=del_panel(),
                ejemplos=args.ejemplos,
                semilla=args.semilla,
                minimo=MINIMO_DEL_PANEL,
                config=config,
            ),
            "con cookie de invitado": correr(
                url,
                contrato,
                f"Rutas de /p con la cookie de invitado de {MIEMBROS} comensales por turnos",
                "-H",
                f"X-Forwarded-For: {IP_DE_LOS_COMENSALES}",
                "--include-path-regex",
                r"^/api/v1/p/",
                "--rate-limit",
                f"{MIEMBROS * RITMO_POR_MIEMBRO}/m",
                host=de_la_carta(),
                ejemplos=args.ejemplos_con_cookie,
                semilla=args.semilla,
                minimo=MINIMO_CON_COOKIE,
                config=config,
                excluir=(SALIR,),
                comensales=comensales,
                con_sesion=True,
            ),
            # Salir retira al miembro: va aparte y al final, porque después todo da 403.
            "salir": correr(
                url,
                contrato,
                "Salir de la mesa (retira al miembro de la cookie)",
                "-H",
                f"Cookie: {cookie}",
                "--include-name",
                SALIR,
                host=de_la_carta(),
                ejemplos=args.ejemplos_con_cookie,
                semilla=args.semilla,
                minimo=MINIMO_SALIR,
            ),
        }
        pasadas["los 503"] = revisar_las_esperas(contrato.with_name(ARCHIVO_ESPERAS))
    print("\n" + " · ".join(f"{n}: {'ok' if bien else 'FALLA'}" for n, bien in pasadas.items()))
    return 0 if all(pasadas.values()) else 1


if __name__ == "__main__":
    raise SystemExit(main())
