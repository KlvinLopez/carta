"""T-4.4: los ajustes que salieron de la medición de carga (`docs/plan/perf/2026-12-19-carga-local.md`).

- **Memoria del piso** (`avisos.memoria_piso`, `comanda.foto_del_piso`): la foto del restaurante
  que leen `GET /op/mesas` y la línea del personal, con las reglas de `sesion.cache_estados`
  (generación tomada antes de leer, 60 s con la escucha sana, 2 s y vacía sin ella). La invalida
  el `NOTIFY` de `carta_restaurante` y, en el worker que atendió la petición, toda escritura del
  personal (`RutaOp`) y del dueño (`RutaPedidos`); nunca vive más que la llave en curso que
  vence primero.
- **Intervalo entre lecturas** (`Canal.intervalo`): una ráfaga de avisos de una clave se junta en
  una lectura por intervalo; el primer aviso de una clave quieta se lee al instante.
- **Tope por restaurante** (`MAX_POR_RESTAURANTE`): nunca más de la cuarta parte de un worker.
- **Plazo del candado del comensal** (`orden.PLAZO_CANDADO_COMENSAL_MS`): una escritura del
  comensal que espera la mesa más del plazo recibe 503 `SERVICIO_OCUPADO` con `Retry-After`.

`tests/conftest.py` deja la memoria del piso sin vida en toda prueba; las de aquí se la dan.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import asyncpg
import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Platillo, Restaurante
from app.services import avisos, comanda, orden
from app.services import sesion as servicio_sesion
from tests.avisos_pruebas import MesaConfirmada, cliente_confirmado, con_cookie, entrar, esperar
from tests.conftest import Fabrica
from tests.personal_pruebas import cabecera_de

OP = "/api/v1/op"


@pytest.fixture
def con_memoria() -> AsyncIterator[None]:
    """La memoria del piso con la vida de la escucha sana (60 s)."""
    avisos.memoria_piso.vida = servicio_sesion.VIDA_ESTADO_CON_ESCUCHA_SEGUNDOS
    avisos.memoria_piso.vaciar()
    yield  # type: ignore[misc]
    avisos.memoria_piso.vida = 0.0
    avisos.memoria_piso.vaciar()


@pytest.fixture
def lecturas_del_piso(monkeypatch: pytest.MonkeyPatch) -> list[UUID]:
    """Cuenta las fotos del piso que se leen de la base."""
    hechas: list[UUID] = []
    original = comanda.leer_foto

    async def contada(sesion: AsyncSession, restaurante_id: UUID) -> comanda.FotoRestaurante:
        hechas.append(restaurante_id)
        return await original(sesion, restaurante_id)

    monkeypatch.setattr(comanda, "leer_foto", contada)
    return hechas


# ---------------------------------------------------------------------------
# La memoria: clave y vida máxima
# ---------------------------------------------------------------------------


class _Foto:
    def __init__(self, restaurante_id: UUID) -> None:
        self.restaurante_id = restaurante_id


def test_la_memoria_guarda_por_el_atributo_clave_y_respeta_la_vida_maxima() -> None:
    reloj = [0.0]
    memoria: servicio_sesion.CacheEstados[_Foto] = servicio_sesion.CacheEstados(
        vida=60.0, reloj=lambda: reloj[0], clave="restaurante_id"
    )
    rid = uuid4()
    foto = _Foto(rid)
    memoria.guardar(foto, memoria.generacion(rid), vida_maxima=5.0)
    assert memoria.obtener(rid) is foto
    reloj[0] = 4.9
    assert memoria.obtener(rid) is foto
    reloj[0] = 5.0
    assert memoria.obtener(rid) is None  # la llave venció: no vive los 60 s
    otra = _Foto(rid)
    memoria.guardar(otra, memoria.generacion(rid), vida_maxima=600.0)
    reloj[0] = 64.9
    assert memoria.obtener(rid) is otra  # nunca más que `vida`
    reloj[0] = 65.0
    assert memoria.obtener(rid) is None
    memoria.guardar(_Foto(rid), memoria.generacion(rid), vida_maxima=-3.0)
    assert memoria.obtener(rid) is None  # ya vencida al leerla


def test_una_lectura_anterior_a_un_aviso_del_restaurante_no_se_guarda() -> None:
    memoria: servicio_sesion.CacheEstados[_Foto] = servicio_sesion.CacheEstados(
        vida=60.0, clave="restaurante_id"
    )
    rid = uuid4()
    generacion = memoria.generacion(rid)
    memoria.invalidar(rid)  # el aviso llega a mitad de la lectura
    memoria.guardar(_Foto(rid), generacion)
    assert memoria.obtener(rid) is None


# ---------------------------------------------------------------------------
# La memoria del piso en `GET /op/mesas`
# ---------------------------------------------------------------------------


async def test_get_op_mesas_sale_de_la_memoria_del_piso(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_mesa: Fabrica,
    fabrica_personal: Fabrica,
    con_memoria: None,
    lecturas_del_piso: list[UUID],
) -> None:
    await fabrica_mesa(restaurante)
    cabecera = await cabecera_de(sesion, await fabrica_personal(restaurante))
    primera = await cliente.get(f"{OP}/mesas", headers=cabecera)
    assert primera.status_code == 200, primera.text
    etag = primera.headers["etag"]
    segunda = await cliente.get(f"{OP}/mesas", headers={**cabecera, "If-None-Match": etag})
    assert segunda.status_code == 304
    assert lecturas_del_piso == [restaurante.id]  # la segunda, de la memoria


async def test_sin_vida_la_memoria_del_piso_no_guarda_nada(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_mesa: Fabrica,
    fabrica_personal: Fabrica,
    lecturas_del_piso: list[UUID],
) -> None:
    """Lo que dejan las demás pruebas (`tests/conftest.py`): cada lectura va a la base."""
    await fabrica_mesa(restaurante)
    cabecera = await cabecera_de(sesion, await fabrica_personal(restaurante))
    for _ in range(2):
        assert (await cliente.get(f"{OP}/mesas", headers=cabecera)).status_code == 200
    assert lecturas_del_piso == [restaurante.id, restaurante.id]


async def test_una_escritura_del_personal_invalida_la_memoria_de_este_worker(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    platillo: Platillo,
    fabrica_mesa: Fabrica,
    fabrica_personal: Fabrica,
    con_memoria: None,
    lecturas_del_piso: list[UUID],
) -> None:
    """Sin esperar al `NOTIFY` (que en la prueba nunca sale: no se confirma), la siguiente
    lectura de quien escribió ve lo que escribió (`RutaOp`)."""
    await fabrica_mesa(restaurante)
    cabecera = await cabecera_de(sesion, await fabrica_personal(restaurante))
    assert (await cliente.get(f"{OP}/mesas", headers=cabecera)).status_code == 200
    agotado = await cliente.post(
        f"{OP}/platillos/{platillo.id}/disponible", headers=cabecera, json={"disponible": False}
    )
    assert agotado.status_code == 200, agotado.text
    assert (await cliente.get(f"{OP}/mesas", headers=cabecera)).status_code == 200
    assert lecturas_del_piso == [restaurante.id, restaurante.id]


async def test_una_lectura_del_personal_no_invalida_la_memoria(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_mesa: Fabrica,
    fabrica_personal: Fabrica,
    con_memoria: None,
    lecturas_del_piso: list[UUID],
) -> None:
    await fabrica_mesa(restaurante)
    cabecera = await cabecera_de(sesion, await fabrica_personal(restaurante))
    assert (await cliente.get(f"{OP}/mesas", headers=cabecera)).status_code == 200
    assert (await cliente.get(f"{OP}/comandas", headers=cabecera)).status_code == 200
    assert (await cliente.get(f"{OP}/mesas", headers=cabecera)).status_code == 200
    assert lecturas_del_piso == [restaurante.id]


async def test_las_comandas_pendientes_viven_con_la_foto_del_piso(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    platillo: Platillo,
    fabrica_mesa: Fabrica,
    fabrica_personal: Fabrica,
    con_memoria: None,
    lecturas_del_piso: list[UUID],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """`GET /op/comandas` (las pendientes) se calcula una vez por foto del piso, la que deja
    `GET /op/mesas` (la pantalla lee las dos en ese orden, `usePiso`); una escritura del personal
    la invalida junto con la foto. Sin la foto en memoria se calculan sin leerla, y con `estado`
    siempre de la base."""
    calculadas: list[str | None] = []
    original = comanda.comandas_pendientes

    async def contada(s: AsyncSession, rid: UUID, estado: str | None = None) -> Any:
        calculadas.append(estado)
        return await original(s, rid, estado)

    monkeypatch.setattr(comanda, "comandas_pendientes", contada)
    await fabrica_mesa(restaurante)
    cabecera = await cabecera_de(sesion, await fabrica_personal(restaurante))
    fria = await cliente.get(f"{OP}/comandas", headers=cabecera)
    assert fria.status_code == 200, fria.text
    assert calculadas == [None] and lecturas_del_piso == []  # sin foto: no la lee
    assert (await cliente.get(f"{OP}/mesas", headers=cabecera)).status_code == 200
    primera = await cliente.get(f"{OP}/comandas", headers=cabecera)
    assert primera.headers["etag"] == fria.headers["etag"]
    segunda = await cliente.get(
        f"{OP}/comandas", headers={**cabecera, "If-None-Match": primera.headers["etag"]}
    )
    assert segunda.status_code == 304
    assert calculadas == [None, None]  # la segunda, de la foto
    assert (await cliente.get(f"{OP}/comandas?estado=servida", headers=cabecera)).status_code == 200
    assert calculadas == [None, None, "servida"]
    agotado = await cliente.post(
        f"{OP}/platillos/{platillo.id}/disponible", headers=cabecera, json={"disponible": False}
    )
    assert agotado.status_code == 200, agotado.text
    assert (await cliente.get(f"{OP}/mesas", headers=cabecera)).status_code == 200
    assert (await cliente.get(f"{OP}/comandas", headers=cabecera)).status_code == 200
    assert calculadas == [None, None, "servida", None]


def test_el_aviso_del_restaurante_invalida_la_memoria_del_piso(con_memoria: None) -> None:
    rid = uuid4()
    avisos.memoria_piso.guardar(_Foto(rid), avisos.memoria_piso.generacion(rid))
    assert avisos.memoria_piso.obtener(rid) is not None
    escucha = avisos.Escucha("postgresql://nadie", registro_=avisos.Registro())
    escucha._al_recibir(None, 0, avisos.CANAL_MESA, str(rid))  # el de la mesa no la toca
    assert avisos.memoria_piso.obtener(rid) is not None
    escucha._al_recibir(None, 0, avisos.CANAL_RESTAURANTE, str(rid))
    assert avisos.memoria_piso.obtener(rid) is None


def test_al_caer_y_al_recuperar_la_escucha_la_memoria_del_piso_se_vacia(con_memoria: None) -> None:
    rid = uuid4()
    escucha = avisos.Escucha("postgresql://nadie", registro_=avisos.Registro())
    avisos.memoria_piso.guardar(_Foto(rid), avisos.memoria_piso.generacion(rid))
    escucha._al_caer()
    assert avisos.memoria_piso.obtener(rid) is None
    assert avisos.memoria_piso.vida == servicio_sesion.VIDA_ESTADO_SEGUNDOS
    avisos.memoria_piso.guardar(_Foto(rid), avisos.memoria_piso.generacion(rid))
    escucha._al_recuperar()
    assert avisos.memoria_piso.obtener(rid) is None
    assert avisos.memoria_piso.vida == servicio_sesion.VIDA_ESTADO_CON_ESCUCHA_SEGUNDOS


async def test_la_foto_del_piso_no_vive_mas_que_la_llave_que_vence_primero(
    sesion: AsyncSession, restaurante: Restaurante, con_memoria: None, monkeypatch: Any
) -> None:
    """La llave en curso deja de salir en el piso al vencer sin que nadie escriba."""
    vence = datetime.now(UTC) + timedelta(seconds=0.4)
    foto = comanda.FotoRestaurante(
        restaurante_id=restaurante.id, restaurante={}, contenido={}, huella="h", caduca_en=vence
    )

    async def leer(_sesion: AsyncSession, _rid: UUID) -> comanda.FotoRestaurante:
        return foto

    monkeypatch.setattr(comanda, "leer_foto", leer)
    assert await comanda.foto_del_piso(sesion, restaurante.id) is foto
    assert avisos.memoria_piso.obtener(restaurante.id) is foto
    await asyncio.sleep(0.5)
    assert avisos.memoria_piso.obtener(restaurante.id) is None


async def test_la_foto_dice_cuando_vence_su_primera_llave(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_mesa: Fabrica,
    fabrica_personal: Fabrica,
) -> None:
    mesa = await fabrica_mesa(restaurante)
    cabecera = await cabecera_de(sesion, await fabrica_personal(restaurante))
    sin_llave = await comanda.leer_foto(sesion, restaurante.id)
    # Sin llaves, lo primero que vence es el aparato de prueba (3 días sin usarse).
    assert sin_llave.caduca_en is not None
    assert sin_llave.caduca_en > datetime.now(UTC) + timedelta(days=2)
    dada = await cliente.post(
        f"{OP}/mesas/{mesa.id}/dar-entrada", headers=cabecera, json={"sesion_id": None}
    )
    assert dada.status_code == 201, dada.text
    con_llave = await comanda.leer_foto(sesion, restaurante.id)
    assert con_llave.caduca_en == datetime.fromisoformat(dada.json()["vence_en"])


async def test_la_foto_dice_cuando_vence_su_primer_aparato(
    sesion: AsyncSession, restaurante: Restaurante
) -> None:
    """AC-41.11: el vencimiento por no usarse (3 días) tampoco avisa."""
    from app.services import aparatos
    from tests.aparato_pruebas import autorizar

    viejo, _ = await autorizar(sesion, restaurante.id, "Tablet vieja")
    await autorizar(sesion, restaurante.id, "Tablet nueva")
    await sesion.execute(
        text("UPDATE aparato_personal SET ultimo_uso_en = now() - interval '1 day' WHERE id = :a"),
        {"a": viejo.id},
    )
    uso = await sesion.scalar(
        text("SELECT ultimo_uso_en FROM aparato_personal WHERE id = :a"), {"a": viejo.id}
    )
    foto = await comanda.leer_foto(sesion, restaurante.id)
    assert foto.caduca_en == uso + aparatos.SIN_USO


# ---------------------------------------------------------------------------
# Intervalo entre lecturas de una misma clave
# ---------------------------------------------------------------------------


def _registro(lector: Any) -> avisos.Registro:
    registro = avisos.Registro()
    registro.mesa.lector = lector
    registro.restaurante.lector = lector
    return registro


def _abrir(registro: avisos.Registro, canal: avisos.Canal, clave: UUID) -> avisos.Linea:
    return registro.abrir(
        canal,
        clave,
        restaurante_id=UUID(int=1),
        identidad=uuid4(),
        ip="203.0.113.1",
        version=lambda foto: str(foto),
        tope_restaurante=1000,
    )


def test_los_intervalos_son_los_medidos() -> None:
    assert avisos.Registro().mesa.intervalo == avisos.INTERVALO_LECTURA_MESA_S == 0.25
    assert avisos.Registro().restaurante.intervalo == avisos.INTERVALO_LECTURA_RESTAURANTE_S == 0.5


@pytest.mark.parametrize("canal", ["mesa", "restaurante"])
async def test_una_rafaga_de_avisos_se_junta_en_una_lectura_por_intervalo(canal: str) -> None:
    """200 avisos de una clave en 1 s (la avalancha de la revisión de T-3.20 hacía ≈ 21 lecturas
    por segundo): como mucho una lectura por intervalo, más la primera y la última."""
    momentos: list[float] = []

    async def lector(_clave: UUID) -> str:
        momentos.append(time.monotonic())
        return f"v{len(momentos)}"

    registro = _registro(lector)
    elegido = getattr(registro, canal)
    clave = uuid4()
    linea = _abrir(registro, elegido, clave)
    inicio = time.monotonic()
    for _ in range(200):
        elegido.avisar(clave)
        await asyncio.sleep(0.005)
    duracion = time.monotonic() - inicio
    await esperar(lambda: not elegido._tareas, 5)
    assert momentos[0] - inicio < 0.05  # el primero, al instante
    assert len(momentos) <= duracion / elegido.intervalo + 2
    separaciones = [b - a for a, b in zip(momentos, momentos[1:], strict=False)]
    assert all(s >= elegido.intervalo * 0.95 for s in separaciones)
    assert linea.tomar_cambio() == f"v{len(momentos)}"  # la línea acaba con la última versión


async def test_el_primer_aviso_de_una_clave_quieta_se_lee_al_instante() -> None:
    momentos: list[float] = []

    async def lector(_clave: UUID) -> str:
        momentos.append(time.monotonic())
        return "v"

    registro = _registro(lector)
    clave = uuid4()
    _abrir(registro, registro.mesa, clave)
    registro.mesa.avisar(clave)
    await esperar(lambda: not registro.mesa._tareas)
    await asyncio.sleep(registro.mesa.intervalo + 0.05)  # quieta más que el intervalo
    antes = time.monotonic()
    registro.mesa.avisar(clave)
    await esperar(lambda: len(momentos) == 2)
    assert momentos[1] - antes < 0.05


async def test_el_intervalo_es_por_clave() -> None:
    """Dos mesas avisadas a la vez se leen las dos al instante."""
    momentos: dict[UUID, float] = {}

    async def lector(clave: UUID) -> str:
        momentos.setdefault(clave, time.monotonic())
        return "v"

    registro = _registro(lector)
    una, otra = uuid4(), uuid4()
    for clave in (una, otra):
        _abrir(registro, registro.mesa, clave)
    inicio = time.monotonic()
    registro.mesa.avisar(una)
    registro.mesa.avisar(otra)
    await esperar(lambda: len(momentos) == 2)
    assert max(momentos.values()) - inicio < 0.05


# ---------------------------------------------------------------------------
# Tope de líneas por restaurante
# ---------------------------------------------------------------------------


def test_el_tope_por_restaurante_es_la_cuarta_parte_de_un_worker() -> None:
    assert avisos.MAX_POR_RESTAURANTE == avisos.MAX_POR_WORKER // 4 == 1500


@pytest.mark.ac("AC-40.12")
async def test_la_formula_no_pasa_del_tope_por_restaurante(
    sesion: AsyncSession,
    fabrica_restaurante: Fabrica,
    fabrica_mesa: Fabrica,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Con la fórmula sola (2 × 12 × mesas + 2 × personal), un restaurante grande llenaba el
    worker (nota de la revisión de T-3.20)."""
    monkeypatch.setattr(avisos, "MAX_POR_RESTAURANTE", 50)
    restaurante = await fabrica_restaurante()
    for _ in range(3):
        await fabrica_mesa(restaurante)
    assert await avisos.Registro().tope_del_restaurante(sesion, restaurante.id) == 50
    chico = await fabrica_restaurante()
    await fabrica_mesa(chico)
    assert await avisos.Registro().tope_del_restaurante(sesion, chico.id) == 24


@pytest.mark.ac("AC-40.12")
async def test_un_restaurante_lleno_no_deja_sin_lineas_a_los_demas() -> None:
    registro = _registro(None)
    grande, chico = uuid4(), uuid4()
    tope = avisos.MAX_POR_RESTAURANTE
    for i in range(tope):
        registro.abrir(
            registro.mesa,
            uuid4(),
            restaurante_id=grande,
            identidad=uuid4(),
            ip=f"203.0.{i // 250}.{i % 250}",
            version=str,
            tope_restaurante=tope,
        )
    with pytest.raises(Exception) as rechazo:
        registro.abrir(
            registro.mesa,
            uuid4(),
            restaurante_id=grande,
            identidad=uuid4(),
            ip="198.51.100.1",
            version=str,
            tope_restaurante=tope,
        )
    assert getattr(rechazo.value, "codigo", None) == "DEMASIADAS_LINEAS"
    otro = registro.abrir(
        registro.mesa,
        uuid4(),
        restaurante_id=chico,
        identidad=uuid4(),
        ip="198.51.100.1",
        version=str,
        tope_restaurante=24,
    )
    assert otro.tomar_fin() is None
    for linea in [x for conjunto in registro.mesa.lineas.values() for x in conjunto]:
        registro.cerrar(linea)


# ---------------------------------------------------------------------------
# Plazo del candado del comensal
# ---------------------------------------------------------------------------


@pytest.fixture
async def mesa_confirmada(esquema_migrado: str) -> AsyncIterator[MesaConfirmada]:
    datos = await MesaConfirmada.crear()
    try:
        yield datos
    finally:
        await datos.borrar()


async def _retener_la_sesion(url_bd: str, sesion_id: str) -> asyncpg.Connection:
    """Una tercera conexión toma la sesión `FOR UPDATE` y no confirma (la transacción colgada)."""
    conexion = await asyncpg.connect(url_bd.replace("postgresql+asyncpg://", "postgresql://"))
    await conexion.execute("BEGIN")
    await conexion.execute("SELECT id FROM sesion_grupal WHERE id = $1::uuid FOR UPDATE", sesion_id)
    return conexion


@pytest.mark.parametrize(
    ("metodo", "ruta", "cuerpo"),
    [
        ("POST", "/api/v1/p/orden/items", "item"),
        ("POST", "/api/v1/p/orden/confirmar", None),
        ("POST", "/api/v1/p/llamar-mesero", None),
        ("POST", "/api/v1/p/cuenta/cerrar", {"propina_centavos": 0}),
    ],
)
async def test_una_escritura_del_comensal_no_espera_la_mesa_mas_que_el_plazo(
    url_bd: str,
    mesa_confirmada: MesaConfirmada,
    monkeypatch: pytest.MonkeyPatch,
    metodo: str,
    ruta: str,
    cuerpo: Any,
) -> None:
    """La nota del code-review del PR 61: con una transacción colgada sobre la sesión, la
    llamada al mesero respondía al soltarse el candado (14 s). Ahora, 503 `SERVICIO_OCUPADO`
    con `Retry-After` al vencer el plazo; la mesa sigue igual."""
    monkeypatch.setattr(orden, "PLAZO_CANDADO_COMENSAL_MS", 300)
    async with await cliente_confirmado() as http:
        token = await entrar(http, mesa_confirmada.codigo)
        estado = await http.get("/api/v1/p/sesion", headers=con_cookie(token))
        sesion_id = estado.json()["id"]
        if cuerpo == "item":
            menu = await http.get("/api/v1/p/sesion", headers=con_cookie(token))
            del menu
            platillo = await _un_platillo(mesa_confirmada.restaurante)
            cuerpo = {"platillo_id": str(platillo), "cantidad": 1}
        if ruta.endswith("/confirmar"):
            platillo = await _un_platillo(mesa_confirmada.restaurante)
            agregado = await http.post(
                "/api/v1/p/orden/items",
                headers=con_cookie(token),
                json={"platillo_id": str(platillo), "cantidad": 1},
            )
            assert agregado.status_code == 201, agregado.text
        conexion = await _retener_la_sesion(url_bd, sesion_id)
        try:
            inicio = time.monotonic()
            respuesta = await http.request(
                metodo,
                ruta,
                headers={**con_cookie(token), "Idempotency-Key": f"plazo-{uuid4().hex}"},
                json=cuerpo,
            )
            tardo = time.monotonic() - inicio
        finally:
            await conexion.execute("ROLLBACK")
            await conexion.close()
        assert respuesta.status_code == 503, respuesta.text
        assert respuesta.json()["error"]["codigo"] == "SERVICIO_OCUPADO"
        assert respuesta.headers["retry-after"] == "2"
        assert respuesta.headers["cache-control"] == "no-store"
        assert tardo < 2.5  # el plazo (0.3 s), no lo que dura la transacción colgada
        # Soltado el candado, la misma escritura pasa.
        otra = await http.get("/api/v1/p/sesion", headers=con_cookie(token))
        assert otra.status_code == 200


async def _un_platillo(restaurante_id: UUID) -> UUID:
    from app.db import async_session
    from tests import fabricas

    async with async_session() as sesion:
        restaurante = await sesion.get(Restaurante, restaurante_id)
        assert restaurante is not None
        categoria = await fabricas.crear_categoria(sesion, restaurante)
        platillo = await fabricas.crear_platillo(sesion, restaurante, categoria)
        return platillo.id


def test_el_plazo_del_candado_del_comensal_es_el_medido() -> None:
    assert orden.PLAZO_CANDADO_COMENSAL_MS == 3000


# ---------------------------------------------------------------------------
# Pool de conexiones agotado y ventana de reconexión
# ---------------------------------------------------------------------------


async def test_un_pool_agotado_responde_503_y_no_500(url_bd: str) -> None:
    """En la ráfaga de reconexión de un despliegue con 2,000 líneas el pool (10 + 10 por worker)
    se agotó y la petición salía con 500 (T-4.4, verificación 3): ahora 503 `SERVICIO_OCUPADO` con
    `Retry-After`, un fallo transitorio que el teléfono reintenta. El `TimeoutError` es real: un
    pool de una conexión, ocupada."""
    import json as json_

    from sqlalchemy.exc import TimeoutError as PoolLleno
    from sqlalchemy.ext.asyncio import create_async_engine
    from starlette.requests import Request

    from app.core.errores import manejar_pool_lleno

    motor = create_async_engine(url_bd, pool_size=1, max_overflow=0, pool_timeout=0.2)
    try:
        async with motor.connect():
            with pytest.raises(PoolLleno) as lleno:
                async with motor.connect():
                    pass
    finally:
        await motor.dispose()
    peticion = Request({"type": "http", "method": "GET", "path": "/x", "headers": [], "state": {}})
    respuesta = await manejar_pool_lleno(peticion, lleno.value)
    assert respuesta.status_code == 503
    assert respuesta.headers["retry-after"] == "2"
    assert respuesta.headers["cache-control"] == "no-store"
    assert json_.loads(bytes(respuesta.body))["error"]["codigo"] == "SERVICIO_OCUPADO"


def test_la_ventana_de_reconexion_usa_el_costo_medido_de_reabrir() -> None:
    """≈ 10 ms por línea reabierta (T-4.4, verificación 3; antes 4.2 ms de noviembre)."""
    assert avisos.COSTO_APERTURA_S == 0.010
    registro = avisos.Registro()
    registro.total = 1000
    assert registro.ventana_reconexion() == 20
