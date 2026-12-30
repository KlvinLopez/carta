"""T-3.0: el disparador de avisos del ADR-018 (`fn_avisar_cambio`, migración 0004).

Con `LISTEN` en otra conexión, cada tabla de la lista cerrada de 03 §2.4 emite **un** aviso por
canal al confirmar (`carta_mesa` con la sesión, `carta_restaurante` con el restaurante) y
ninguno si la transacción se deshace; el aviso sólo lleva el id. Y la lista no se puede
quedar corta: toda tabla del esquema está clasificada (avisa o es excepción con su porqué) y
lo que lee `leer_estado` (la foto que pinta el comensal) avisa. T-3.4 añade aquí la lectura
del estado del personal (`LECTORES`).

Las pruebas de avisos necesitan datos **confirmados**: `NOTIFY` sólo se entrega al confirmar,
y la transacción por prueba de `tests/conftest.py` nunca confirma. La fixture `mesa_viva`
confirma su escenario con su propia conexión y lo borra al terminar (skill `/pruebas` §3).
"""

from __future__ import annotations

import asyncio
import json
import re
import time
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass
from typing import Any

import asyncpg
import pytest
from sqlalchemy import event, text
from sqlalchemy.engine import Engine
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.database import Base
from app.db.models import Mesa, MiembroSesion, Restaurante, SesionGrupal
from app.services import comanda as servicio_comanda
from app.services import sesion as servicio_sesion
from tests import fabricas
from tests.borrado_pruebas import borrado_fisico

CANALES = ("carta_mesa", "carta_restaurante")

# 03 §2.4: lo que ven la mesa y el personal avisa; el resto es excepción con su porqué.
OBSERVADAS = {
    "sesion_grupal",
    "miembro_sesion",
    "orden_personal",
    "item_orden",
    "comanda",
    "comanda_orden",
    "llamada_mesero",
    "reparto_cargo",
    "movimiento_cargo",
    "solicitud_entrada",
    "marca_ciclo",
    "mesa",
    "restaurante",
    "ajuste_restaurante",
    "permiso_rol",
    "personal_restaurante",
    "aparato_personal",  # T-3.27: la baja corta la línea del personal (AC-41.5)
    "operador_restaurante",  # T-3.7: la baja o el cambio de rol corta la línea del panel
    "duda_mesa",  # T-4.23: «No lo conozco» lo ven los demás comensales y el personal
    "llave_mesa",  # T-4.23: «Entraron N de M» en el piso (sólo las del personal o el dueño)
}
EXCEPCIONES = {
    "platillo": (
        "el menú no viaja por la línea: es público, cacheable y se refresca (ADR-016); "
        "`leer_estado` sólo lee el nombre de lo pedido (T-3.2), que se ve en el siguiente cambio; "
        "`comanda.comandas_del_piso` también (T-4.4, M3 de su revisión): renombrar un platillo con "
        "una comanda abierta no avisa y el nombre viejo sale, con el mismo `ETag`, hasta el "
        "siguiente aviso del restaurante o hasta que la foto del piso vence (60 s)"
    ),
    "categoria_menu": "ídem: parte del menú público",
    "evento_analitica": "no cambia lo que ve una mesa ni el personal",
    "clave_idempotencia": "respuestas guardadas; no es estado de la mesa",
    "importacion_menu": "sólo la ve el operador, que pregunta mientras espera (ADR-018 §10)",
    "usuario": (
        "cuenta del operador; el piso y sus comandas sólo leen el `nombre_display` del dueño que "
        "atendió, sirvió o marcó «No había nadie» (T-4.19, T-4.23): cambiarlo no avisa, como el "
        "nombre de un platillo (M3 de la revisión de T-4.4)"
    ),
    "codigo_aparato": "la espera del aparato sin autorizar; la pantalla pregunta (ADR-018 §10)",
    "pase_aparato": (
        "el enlace de «Usar este teléfono» (T-4.64): lo mira y lo gasta el teléfono que lo abrió"
    ),
    # T-4.22 (0012). `llave_mesa` pasó a `OBSERVADAS` con T-4.23 (`0013`): el piso la lee.
    "entrada_por_red": "conteo del piloto (AC-42.25); no la lee ninguna línea",
    # T-4.28 (0014, ADR-022): la analítica sustituye a `evento_analitica` y tampoco es estado.
    "visita_analitica": "la analítica de cada visita; no cambia lo que ve una mesa ni el personal",
    "conteo_platillo_dia": "ídem: las vistas de cada platillo y día",
    "lote_analitica": "los lotes de las últimas 24 h, para no contar dos veces un reintento",
    "foto_por_borrar": "lista de trabajo del borrado de fotos (T-4.44); no la lee ninguna línea",
    "comprobacion_correo": (
        "los correos para comprobar una dirección (T-4.58): sólo los ve Ajustes, que pregunta; la "
        "comprobación queda en `restaurante`, que sí avisa"
    ),
    "suscripcion_aviso": "los teléfonos del dueño (T-4.59): sólo los ve Ajustes, que pregunta",
    "suscripcion_personal": "los avisos de un aparato (T-4.70): sólo los ve su tarjeta, que pregunta",
    "aviso_comanda": "lo que la revisión avisó de una comanda sin atender (T-4.61); no lo ve nadie",
    "intento_aviso": "ídem: cuántos códigos y pruebas lleva cada persona",
    "baja_restaurante": (
        "ninguna línea la lee (T-4.47): lo que las cierra es `restaurante.activo`, que sí avisa y "
        "cambia en la misma transacción"
    ),
    "aceptacion_terminos": (
        "ninguna línea la lee (T-4.116, ADR-027 §6): el panel la recibe con su restaurante"
    ),
}


def _url_asyncpg(url_bd: str) -> str:
    return url_bd.replace("postgresql+asyncpg://", "postgresql://", 1)


# ---------------------------------------------------------------------------
# Escenario confirmado: un restaurante con una mesa viva y todo lo que cuelga de ella
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class MesaViva:
    restaurante: uuid.UUID
    usuario: uuid.UUID
    mesa: uuid.UUID
    platillo: uuid.UUID
    personal: uuid.UUID
    sesion: uuid.UUID
    miembro: uuid.UUID
    orden: uuid.UUID
    item: uuid.UUID
    comanda: uuid.UUID
    llamada: uuid.UUID
    aparato: uuid.UUID
    otro: uuid.UUID  # T-4.23: el segundo comensal, para la duda
    duda: uuid.UUID
    llave: uuid.UUID  # una llave del personal (la que ve el piso)


async def _crear(conexion: asyncpg.Connection) -> MesaViva:
    sufijo = uuid.uuid4().hex[:12]
    uno = conexion.fetchval
    r = await uno(
        "INSERT INTO restaurante (nombre, slug) VALUES ('Aviso', $1) RETURNING id",
        f"aviso-{sufijo}",
    )
    u = await uno(
        "INSERT INTO usuario (firebase_uid, provider) VALUES ($1, 'google') RETURNING id",
        f"aviso-{sufijo}",
    )
    m = await uno(
        "INSERT INTO mesa (restaurante_id, numero, codigo_publico) VALUES ($1, 7, $2) RETURNING id",
        r,
        f"aviso-{sufijo}-" + "x" * 16,
    )
    p = await uno(
        "INSERT INTO platillo (restaurante_id, nombre, precio) VALUES ($1, 'Flan', 60) RETURNING id",
        r,
    )
    pr = await uno(
        "INSERT INTO personal_restaurante (restaurante_id, nombre, pin_hash) "
        "VALUES ($1, 'Marisol', '$argon2id$v=19$m=65536,t=3,p=4$abc$def') RETURNING id",
        r,
    )
    s = await uno(
        "INSERT INTO sesion_grupal (mesa_id, restaurante_id) VALUES ($1, $2) RETURNING id", m, r
    )
    mb = await uno("INSERT INTO miembro_sesion (sesion_id) VALUES ($1) RETURNING id", s)
    o = await uno(
        "INSERT INTO orden_personal (sesion_id, miembro_id) VALUES ($1, $2) RETURNING id", s, mb
    )
    it = await uno(
        "INSERT INTO item_orden (orden_id, platillo_id, precio_unitario, subtotal, "
        "pedido_por_miembro_id) VALUES ($1, $2, 60, 60, $3) RETURNING id",
        o,
        p,
        mb,
    )
    c = await uno(
        "INSERT INTO comanda (restaurante_id, mesa_id, sesion_id) VALUES ($1, $2, $3) RETURNING id",
        r,
        m,
        s,
    )
    ll = await uno(
        "INSERT INTO llamada_mesero (restaurante_id, mesa_id, sesion_id, miembro_id) "
        "VALUES ($1, $2, $3, $4) RETURNING id",
        r,
        m,
        s,
        mb,
    )
    ap = await uno(
        "INSERT INTO aparato_personal (restaurante_id, nombre, secreto_hash) "
        "VALUES ($1, 'Tablet', repeat('a', 64)) RETURNING id",
        r,
    )
    otro = await uno("INSERT INTO miembro_sesion (sesion_id) VALUES ($1) RETURNING id", s)
    duda = await uno(
        "INSERT INTO duda_mesa (sesion_id, sobre_miembro_id, por_miembro_id) "
        "VALUES ($1, $2, $3) RETURNING id",
        s,
        otro,
        mb,
    )
    llave = await uno(
        "INSERT INTO llave_mesa (restaurante_id, mesa_id, dada_por, personal_id, cupo, "
        "cifras_hash, token_hash, vence_en) VALUES ($1, $2, 'personal', $3, 4, repeat('a', 64), "
        "md5($4) || md5($4), now() + interval '3 min') RETURNING id",
        r,
        m,
        pr,
        sufijo,
    )
    return MesaViva(r, u, m, p, pr, s, mb, o, it, c, ll, ap, otro, duda, llave)


async def _borrar(conexion: asyncpg.Connection, datos: MesaViva) -> None:
    # La orden sigue `armando` (no bloqueada): borrar la sesión arrastra órdenes e ítems, y
    # después el restaurante su platillo (ya sin ítems que lo retengan, INV-4).
    async with borrado_fisico(conexion):
        await conexion.execute(
            "DELETE FROM sesion_grupal WHERE restaurante_id = $1", datos.restaurante
        )
        await conexion.execute("DELETE FROM restaurante WHERE id = $1", datos.restaurante)
        await conexion.execute("DELETE FROM usuario WHERE id = $1", datos.usuario)


@pytest.fixture
async def mesa_viva(esquema_migrado: str) -> AsyncIterator[MesaViva]:
    """Datos confirmados de verdad (los avisos sólo salen al confirmar); se borran al final."""
    conexion = await asyncpg.connect(_url_asyncpg(esquema_migrado))
    try:
        async with conexion.transaction():
            datos = await _crear(conexion)
        yield datos
        async with conexion.transaction():
            await _borrar(conexion, datos)
        assert (
            await conexion.fetchval(
                "SELECT count(*) FROM restaurante WHERE id = $1", datos.restaurante
            )
            == 0
        )
    finally:
        await conexion.close()


CENTINELA = "carta_prueba_centinela"


class Oyente:
    """Una conexión con `LISTEN` en los dos canales que junta lo que llega.

    Para saber que ya llegó todo (ronda de revisión, C2), `esperar` manda un `NOTIFY` propio
    por un canal de la prueba y espera a recibirlo: PostgreSQL entrega los avisos en el orden en
    que confirmaron sus transacciones, así que al llegar el centinela ya llegó todo lo que se
    confirmó antes, sin ventanas de tiempo fijas."""

    def __init__(self, conexion: asyncpg.Connection) -> None:
        self.conexion = conexion
        self.recibidos: list[tuple[str, str]] = []
        self._centinelas: set[str] = set()

    def _al_recibir(self, _c: object, _pid: int, canal: str, carga: str) -> None:
        if canal == CENTINELA:
            self._centinelas.add(carga)
        else:
            self.recibidos.append((canal, carga))

    async def escuchar(self) -> None:
        for canal in (*CANALES, CENTINELA):
            await self.conexion.add_listener(canal, self._al_recibir)

    async def esperar(self, cuantos: int = 0, plazo: float = 5.0) -> list[tuple[str, str]]:
        """Todo lo confirmado antes de llamar; `cuantos` sólo sirve de diagnóstico."""
        marca = uuid.uuid4().hex
        await self.conexion.execute(f"NOTIFY {CENTINELA}, '{marca}'")
        limite = time.monotonic() + plazo
        while marca not in self._centinelas:
            assert time.monotonic() < limite, f"no llegó el centinela (esperaba {cuantos})"
            await self.conexion.execute("SELECT 1")
            await asyncio.sleep(0.01)
        return list(self.recibidos)


@pytest.fixture
async def oyente(esquema_migrado: str) -> AsyncIterator[Oyente]:
    conexion = await asyncpg.connect(_url_asyncpg(esquema_migrado))
    try:
        oyente = Oyente(conexion)
        await oyente.escuchar()
        yield oyente
    finally:
        await conexion.close()


@pytest.fixture
async def escritor(esquema_migrado: str) -> AsyncIterator[asyncpg.Connection]:
    conexion = await asyncpg.connect(_url_asyncpg(esquema_migrado))
    try:
        yield conexion
    finally:
        await conexion.close()


# ---------------------------------------------------------------------------
# Una escritura por tabla observada y los avisos que debe producir
# ---------------------------------------------------------------------------

Escritura = Callable[[asyncpg.Connection, MesaViva], Awaitable[Any]]


def _sql(sentencia: str, *campos: str) -> Escritura:
    async def escribir(conexion: asyncpg.Connection, d: MesaViva) -> Any:
        return await conexion.execute(sentencia, *(getattr(d, c) for c in campos))

    return escribir


# tabla → (escritura, ¿avisa a la mesa?). Todas avisan al restaurante.
ESCRITURAS: dict[str, tuple[Escritura, bool]] = {
    "sesion_grupal": (
        _sql("UPDATE sesion_grupal SET entrada_cerrada = true WHERE id = $1", "sesion"),
        True,
    ),
    "miembro_sesion": (
        _sql("UPDATE miembro_sesion SET alias = 'Ana' WHERE id = $1", "miembro"),
        True,
    ),
    "orden_personal": (_sql("UPDATE orden_personal SET total = 60 WHERE id = $1", "orden"), True),
    "item_orden": (
        _sql("UPDATE item_orden SET cantidad = 2, subtotal = 120 WHERE id = $1", "item"),
        True,
    ),
    "comanda": (_sql("UPDATE comanda SET num_comensales = 2 WHERE id = $1", "comanda"), True),
    "comanda_orden": (
        _sql(
            "INSERT INTO comanda_orden (comanda_id, orden_id) VALUES ($1, $2)", "comanda", "orden"
        ),
        True,
    ),
    "llamada_mesero": (
        _sql("UPDATE llamada_mesero SET motivo = 'cuenta' WHERE id = $1", "llamada"),
        True,
    ),
    "reparto_cargo": (
        _sql(
            "INSERT INTO reparto_cargo (item_id, sesion_id, miembro_id) VALUES ($1, $2, $3)",
            "item",
            "sesion",
            "miembro",
        ),
        True,
    ),
    "movimiento_cargo": (
        _sql(
            "INSERT INTO movimiento_cargo (sesion_id, tipo, de_miembro_id, "
            "propuesto_por_personal_id) VALUES ($1, 'flotante', $2, $3)",
            "sesion",
            "miembro",
            "personal",
        ),
        True,
    ),
    "solicitud_entrada": (
        _sql(
            "INSERT INTO solicitud_entrada (restaurante_id, mesa_id, sesion_id, alias, motivo, "
            "vence_en) VALUES ($1, $2, $3, 'Luis', 'entrada_cerrada', "
            "now() + interval '10 minutes')",
            "restaurante",
            "mesa",
            "sesion",
        ),
        True,
    ),
    "marca_ciclo": (
        _sql(
            "INSERT INTO marca_ciclo (restaurante_id, sesion_id, paso, autor, autor_personal_id) "
            "VALUES ($1, $2, 'todo_bien', 'personal', $3)",
            "restaurante",
            "sesion",
            "personal",
        ),
        True,
    ),
    "duda_mesa": (
        _sql("UPDATE duda_mesa SET resuelta_en = now() WHERE id = $1", "duda"),
        True,
    ),
    # Las de abajo avisan además a la sesión viva de la mesa o del restaurante (03 §2.4).
    "mesa": (_sql("UPDATE mesa SET capacidad = 6 WHERE id = $1", "mesa"), True),
    "restaurante": (
        _sql("UPDATE restaurante SET nombre = 'Aviso 2' WHERE id = $1", "restaurante"),
        True,
    ),
    "ajuste_restaurante": (
        _sql(
            "UPDATE ajuste_restaurante SET max_comensales = 10 WHERE restaurante_id = $1",
            "restaurante",
        ),
        True,
    ),
    "permiso_rol": (
        _sql(
            "UPDATE permiso_rol SET permitido = true "
            "WHERE restaurante_id = $1 AND rol = 'mesero' AND permiso = 'cambiar_entrada'",
            "restaurante",
        ),
        False,
    ),
    "personal_restaurante": (
        _sql("UPDATE personal_restaurante SET rol = 'capitan' WHERE id = $1", "personal"),
        False,
    ),
    "aparato_personal": (
        _sql(
            "UPDATE aparato_personal SET activo = false, baja_en = now(), motivo_baja = 'dueno' "
            "WHERE id = $1",
            "aparato",
        ),
        False,
    ),
    "operador_restaurante": (
        _sql(
            "INSERT INTO operador_restaurante (usuario_id, restaurante_id, rol) "
            "VALUES ($1, $2, 'gerente')",
            "usuario",
            "restaurante",
        ),
        False,
    ),
    # T-4.23: sólo al restaurante (el piso; la mesa no ve las llaves).
    "llave_mesa": (
        _sql("UPDATE llave_mesa SET entradas_qr = entradas_qr + 1 WHERE id = $1", "llave"),
        False,
    ),
}


def _esperados(datos: MesaViva, a_la_mesa: bool) -> list[tuple[str, str]]:
    esperados = [("carta_restaurante", str(datos.restaurante))]
    if a_la_mesa:
        esperados.append(("carta_mesa", str(datos.sesion)))
    return sorted(esperados)


def test_cada_tabla_observada_tiene_su_escritura_de_prueba() -> None:
    assert set(ESCRITURAS) == OBSERVADAS


@pytest.mark.parametrize("tabla", sorted(ESCRITURAS))
async def test_cada_tabla_observada_avisa_una_vez_por_canal_al_confirmar(
    tabla: str, mesa_viva: MesaViva, oyente: Oyente, escritor: asyncpg.Connection
) -> None:
    escribir, a_la_mesa = ESCRITURAS[tabla]
    async with escritor.transaction():
        await escribir(escritor, mesa_viva)
        # La misma escritura dos veces en la transacción: PostgreSQL pliega los avisos iguales.
        if tabla not in _SOLO_UNA_VEZ:
            await escribir(escritor, mesa_viva)
        assert await oyente.esperar(0, plazo=0) == []  # nada antes de confirmar
    esperados = _esperados(mesa_viva, a_la_mesa)
    recibidos = await oyente.esperar(len(esperados))
    assert sorted(recibidos) == esperados
    # El aviso sólo lleva un id: un UUID, nada del negocio.
    for _canal, carga in recibidos:
        assert str(uuid.UUID(carga)) == carga


# Inserciones que chocarían consigo mismas (llave primaria o única) si se repiten.
_SOLO_UNA_VEZ = {"comanda_orden", "reparto_cargo", "operador_restaurante"}


@pytest.mark.parametrize("tabla", sorted(ESCRITURAS))
async def test_si_la_transaccion_se_deshace_no_sale_ningun_aviso(
    tabla: str, mesa_viva: MesaViva, oyente: Oyente, escritor: asyncpg.Connection
) -> None:
    escribir, _ = ESCRITURAS[tabla]
    transaccion = escritor.transaction()
    await transaccion.start()
    await escribir(escritor, mesa_viva)
    await transaccion.rollback()
    assert await oyente.esperar(1, plazo=0.3) == []


async def test_borrar_y_mover_tambien_avisan(
    mesa_viva: MesaViva, oyente: Oyente, escritor: asyncpg.Connection
) -> None:
    """DELETE avisa por la fila vieja (quitar la llamada atendida, por ejemplo)."""
    async with escritor.transaction():
        async with borrado_fisico(escritor):
            await escritor.execute("DELETE FROM llamada_mesero WHERE id = $1", mesa_viva.llamada)
    esperados = _esperados(mesa_viva, True)
    assert sorted(await oyente.esperar(len(esperados))) == esperados


async def test_una_mesa_sin_sesion_viva_avisa_solo_al_restaurante(
    mesa_viva: MesaViva, oyente: Oyente, escritor: asyncpg.Connection
) -> None:
    async with escritor.transaction():
        await escritor.execute(
            "UPDATE sesion_grupal SET estado = 'cerrada', fin = now() WHERE id = $1",
            mesa_viva.sesion,
        )
    await oyente.esperar(2)
    oyente.recibidos.clear()
    async with escritor.transaction():
        await escritor.execute("UPDATE mesa SET capacidad = 2 WHERE id = $1", mesa_viva.mesa)
    assert await oyente.esperar(1) == [("carta_restaurante", str(mesa_viva.restaurante))]


async def test_los_intentos_de_pin_no_avisan(
    mesa_viva: MesaViva, oyente: Oyente, escritor: asyncpg.Connection
) -> None:
    """`personal_restaurante` avisa sólo por lo que revalida la línea (activo, rol, sello de
    sesiones y nombre), no por cada intento de PIN ni por el último acceso."""
    async with escritor.transaction():
        await escritor.execute(
            "UPDATE personal_restaurante SET intentos_fallidos = 1, ultimo_acceso_en = now() "
            "WHERE id = $1",
            mesa_viva.personal,
        )
    assert await oyente.esperar(1, plazo=0.3) == []
    async with escritor.transaction():
        await escritor.execute(
            "UPDATE personal_restaurante SET sesiones_desde = now() WHERE id = $1",
            mesa_viva.personal,
        )
    assert await oyente.esperar(1) == [("carta_restaurante", str(mesa_viva.restaurante))]


async def test_el_uso_de_un_aparato_no_avisa(
    mesa_viva: MesaViva, oyente: Oyente, escritor: asyncpg.Connection
) -> None:
    """T-3.27: `aparato_personal` avisa sólo por la baja (lo que revalida la línea), no por el
    último uso ni por quién entró (se escriben con el uso, como el último acceso del PIN)."""
    async with escritor.transaction():
        await escritor.execute(
            "UPDATE aparato_personal SET ultimo_uso_en = now(), ultima_persona_id = $2, "
            "nombre = 'Barra' WHERE id = $1",
            mesa_viva.aparato,
            mesa_viva.personal,
        )
    assert await oyente.esperar(1, plazo=0.3) == []


async def test_los_intentos_de_cifras_y_las_llaves_de_un_comensal_no_avisan(
    mesa_viva: MesaViva, oyente: Oyente, escritor: asyncpg.Connection
) -> None:
    """T-4.23 (lente de abuso de la Spec 004 §6): un guion que teclea códigos equivocados sólo
    cambia `intentos` y `cifras_apagadas_en`, que el piso no ve, así que no hace releer el piso a
    todo el personal; tampoco «Agregar a alguien», que sólo ve quien la da. Darla, una entrada y
    sustituirla sí avisan."""
    async with escritor.transaction():
        await escritor.execute(
            "UPDATE llave_mesa SET intentos = 5, cifras_apagadas_en = now() WHERE id = $1",
            mesa_viva.llave,
        )
        await escritor.execute(
            "INSERT INTO llave_mesa (restaurante_id, mesa_id, sesion_id, dada_por, miembro_id, "
            "cupo, cifras_hash, token_hash, vence_en) VALUES ($1, $2, $3, 'comensal', $4, 1, "
            "repeat('b', 64), md5($5) || md5($5), now() + interval '2 min')",
            mesa_viva.restaurante,
            mesa_viva.mesa,
            mesa_viva.sesion,
            mesa_viva.miembro,
            uuid.uuid4().hex,
        )
    assert await oyente.esperar(1, plazo=0.3) == []
    async with escritor.transaction():
        await escritor.execute(
            "UPDATE llave_mesa SET sustituida_en = now() WHERE id = $1", mesa_viva.llave
        )
    assert await oyente.esperar(1) == [("carta_restaurante", str(mesa_viva.restaurante))]


async def test_un_restaurante_nuevo_avisa_con_su_siembra(
    oyente: Oyente, escritor: asyncpg.Connection
) -> None:
    """Crear un restaurante (y su siembra de ajustes y permisos) es un solo aviso."""
    async with escritor.transaction():
        nuevo = await escritor.fetchval(
            "INSERT INTO restaurante (nombre, slug) VALUES ('Nuevo', $1) RETURNING id",
            f"nuevo-{uuid.uuid4().hex[:12]}",
        )
    try:
        assert await oyente.esperar(1) == [("carta_restaurante", str(nuevo))]
    finally:
        async with escritor.transaction():
            async with borrado_fisico(escritor):
                await escritor.execute("DELETE FROM restaurante WHERE id = $1", nuevo)


# ---------------------------------------------------------------------------
# La lista no se queda corta
# ---------------------------------------------------------------------------


def test_toda_tabla_avisa_o_es_excepcion_con_su_porque() -> None:
    """Una tabla nueva sin clasificar rompe esto: hay que decidir si la ve una mesa."""
    tablas = set(Base.metadata.tables)
    assert not OBSERVADAS & set(EXCEPCIONES)
    assert OBSERVADAS | set(EXCEPCIONES) == tablas
    assert all(motivo.strip() for motivo in EXCEPCIONES.values())


async def test_cada_tabla_observada_tiene_el_disparador_en_la_base(sesion: AsyncSession) -> None:
    filas = await sesion.execute(
        text(
            "SELECT c.relname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid "
            "JOIN pg_proc p ON p.oid = t.tgfoid "
            "WHERE NOT t.tgisinternal AND p.proname = 'fn_avisar_cambio'"
        )
    )
    assert {fila[0] for fila in filas} == OBSERVADAS


async def test_la_funcion_no_es_security_definer_y_fija_su_search_path(
    sesion: AsyncSession,
) -> None:
    fila = (
        await sesion.execute(
            text(
                "SELECT prosecdef, proconfig, prosrc FROM pg_proc "
                "WHERE proname = 'fn_avisar_cambio' AND pronamespace = 'public'::regnamespace"
            )
        )
    ).one()
    assert fila.prosecdef is False
    assert fila.proconfig == ["search_path=pg_catalog, public"]
    # Sólo avisa por los dos canales; que la carga sea un id lo comprueban las pruebas por
    # tabla (ronda de revisión, C1: no se fija el texto de la función).
    assert set(re.findall(r"pg_notify\('([a-z_]+)'", fila.prosrc)) == set(CANALES)


Lectura = Callable[[], Awaitable[Any]]


async def _prepara_estado_del_comensal(
    sesion: AsyncSession, restaurante: Restaurante, mesa: Mesa
) -> Lectura:
    """Una mesa con varios comensales, uno con su orden confirmada y otro armando, ítems y una
    comanda: que ninguna rama de `leer_estado` se quede sin ejercer (B14)."""
    grupal = SesionGrupal(mesa_id=mesa.id, restaurante_id=restaurante.id)
    sesion.add(grupal)
    await sesion.flush()
    miembros = [
        MiembroSesion(sesion_id=grupal.id, alias=alias, color_avatar="#B8860B")
        for alias in ("Ana", "Beto", "Carla")
    ]
    sesion.add_all(miembros)
    await sesion.flush()
    platillo = await sesion.scalar(
        text(
            "INSERT INTO platillo (restaurante_id, nombre, precio) VALUES (:r, 'Flan', 60) "
            "RETURNING id"
        ),
        {"r": restaurante.id},
    )
    for miembro, estado in zip(miembros, ("confirmada", "armando", "armando"), strict=True):
        orden = await sesion.scalar(
            text("INSERT INTO orden_personal (sesion_id, miembro_id) VALUES (:s, :m) RETURNING id"),
            {"s": grupal.id, "m": miembro.id},
        )
        await sesion.execute(
            text(
                "INSERT INTO item_orden (orden_id, platillo_id, precio_unitario, subtotal, "
                "pedido_por_miembro_id) VALUES (:o, :p, 60, 60, :m)"
            ),
            {"o": orden, "p": platillo, "m": miembro.id},
        )
        if estado == "confirmada":
            await sesion.execute(
                text(
                    "UPDATE orden_personal SET estado = 'confirmada', bloqueada = true, "
                    "confirmada_en = now() WHERE id = :o"
                ),
                {"o": orden},
            )
            comanda = await sesion.scalar(
                text(
                    "INSERT INTO comanda (restaurante_id, mesa_id, sesion_id) "
                    "VALUES (:r, :m, :s) RETURNING id"
                ),
                {"r": restaurante.id, "m": mesa.id, "s": grupal.id},
            )
            await sesion.execute(
                text("INSERT INTO comanda_orden (comanda_id, orden_id) VALUES (:c, :o)"),
                {"c": comanda, "o": orden},
            )

    async def leer() -> Any:
        return await servicio_sesion.leer_estado(sesion, grupal.id)

    return leer


async def _prepara_estado_del_personal(
    sesion: AsyncSession, restaurante: Restaurante, mesa: Mesa
) -> Lectura:
    """La mesa del comensal (con comanda y órdenes), más una llamada, una solicitud pendiente y
    una persona del personal: toda rama de `comanda.leer_foto` (T-3.4) se ejerce."""
    leer_mesa = await _prepara_estado_del_comensal(sesion, restaurante, mesa)
    foto = await leer_mesa()
    await sesion.execute(
        text("INSERT INTO llamada_mesero (restaurante_id, mesa_id, sesion_id) VALUES (:r, :m, :s)"),
        {"r": restaurante.id, "m": mesa.id, "s": foto.sesion_id},
    )
    await sesion.execute(
        text(
            "INSERT INTO solicitud_entrada (restaurante_id, mesa_id, sesion_id, alias, motivo, "
            "vence_en) VALUES (:r, :m, :s, 'Luis', 'entrada_cerrada', now() + interval '5 min')"
        ),
        {"r": restaurante.id, "m": mesa.id, "s": foto.sesion_id},
    )
    await fabricas.crear_personal(sesion, restaurante)

    async def leer() -> Any:
        return await servicio_comanda.leer_foto(sesion, restaurante.id)

    return leer


async def _prepara_estado_del_dueno(
    sesion: AsyncSession, restaurante: Restaurante, mesa: Mesa
) -> Lectura:
    """La del personal más un dueño: `mesas-vivo` y `GET /admin/eventos` leen la misma foto y
    revalidan con `FotoRestaurante.duenos` (`operador_restaurante`, 0008)."""
    leer_personal = await _prepara_estado_del_personal(sesion, restaurante, mesa)
    operador = await fabricas.crear_operador(sesion, restaurante)

    async def leer() -> Any:
        foto = await leer_personal()
        servicio_comanda.version_del_dueno(foto, restaurante.id, operador.usuario_id)
        return foto

    return leer


async def _prepara_comandas_del_piso(
    sesion: AsyncSession, restaurante: Restaurante, mesa: Mesa
) -> Lectura:
    """Las comandas pendientes que vive con la foto del piso (`comanda.comandas_del_piso`, T-4.4):
    las de `GET /op/comandas`, que la pantalla relee con cada `cambio` de su línea."""
    await _prepara_estado_del_personal(sesion, restaurante, mesa)

    async def leer() -> Any:
        return await servicio_comanda.comandas_del_piso(sesion, restaurante.id)

    return leer


# Lo que pinta cada línea de avisos: la del comensal (T-3.20) y la del personal
# (`GET /op/mesas`, T-3.4), las comandas que la pantalla del personal relee con cada aviso
# (`GET /op/comandas`, T-4.4) y la del panel del dueño (`mesas-vivo`, T-3.7).
LECTORES: dict[str, Callable[[AsyncSession, Restaurante, Mesa], Awaitable[Lectura]]] = {
    "leer_estado (comensal)": _prepara_estado_del_comensal,
    "leer_foto (personal)": _prepara_estado_del_personal,
    "comandas_del_piso (personal)": _prepara_comandas_del_piso,
    "leer_foto (dueño)": _prepara_estado_del_dueno,
}

_LECTURA = re.compile(r"\s*(select|with)\b", re.IGNORECASE)


def _relaciones(plan: Any) -> set[str]:
    """Los `Relation Name` de un plan de `EXPLAIN (FORMAT JSON)`: ve CTE, subconsultas y
    todas las tablas de un `FROM a, b`, escriba quien escriba el SQL."""
    nombres: set[str] = set()
    if isinstance(plan, dict):
        if "Relation Name" in plan:
            nombres.add(plan["Relation Name"])
        for valor in plan.values():
            nombres |= _relaciones(valor)
    elif isinstance(plan, list):
        for valor in plan:
            nombres |= _relaciones(valor)
    return nombres


async def _tablas_leidas(sesion: AsyncSession, lectura: Lectura) -> set[str]:
    """Captura cada lectura que hace `lectura` y pregunta a PostgreSQL qué tablas toca."""
    capturadas: list[tuple[str, Any]] = []

    def anotar(_c: Any, _cursor: Any, sentencia: str, parametros: Any, *_args: Any) -> None:
        if _LECTURA.match(sentencia):
            capturadas.append((sentencia, parametros))

    event.listen(Engine, "before_cursor_execute", anotar)
    try:
        await lectura()
    finally:
        event.remove(Engine, "before_cursor_execute", anotar)
    assert capturadas, "la captura de SQL no vio ninguna lectura"
    conexion = await sesion.connection()
    crudo = (await conexion.get_raw_connection()).driver_connection
    assert crudo is not None
    tablas: set[str] = set()
    for sentencia, parametros in capturadas:
        plan = await crudo.fetchval(f"EXPLAIN (FORMAT JSON) {sentencia}", *(parametros or ()))
        tablas |= _relaciones(json.loads(plan) if isinstance(plan, str) else plan)
    return tablas


@pytest.mark.parametrize("lector", list(LECTORES))
async def test_lo_que_leen_las_lineas_avisa(
    lector: str, sesion: AsyncSession, restaurante: Restaurante, mesa: Mesa
) -> None:
    """Falla si la foto de una línea lee una tabla que no avisa y no está en `EXCEPCIONES` con
    su porqué: esa escritura no llegaría a nadie (03 §2.4). Desde T-3.2 `leer_estado` lee el
    nombre de `platillo` (excepción): la prueba exige además que sea la única."""
    leer = await LECTORES[lector](sesion, restaurante, mesa)
    leidas = await _tablas_leidas(sesion, leer)
    assert leidas <= set(Base.metadata.tables), leidas
    assert leidas & set(EXCEPCIONES) <= {"platillo"}, leidas
    sin_aviso = leidas - OBSERVADAS - set(EXCEPCIONES)
    assert not sin_aviso, f"{lector} lee tablas que no avisan: {sorted(sin_aviso)}"


async def test_el_centinela_espera_a_lo_confirmado_antes(
    oyente: Oyente, escritor: asyncpg.Connection
) -> None:
    """N13 (revisión de T-3.20): `esperar` devuelve todo lo que se confirmó antes de llamarla,
    también desde otra conexión y en varias transacciones, sin ventanas de tiempo fijas."""
    claves = [str(uuid.uuid4()) for _ in range(5)]
    for clave in claves:
        async with escritor.transaction():
            await escritor.execute("SELECT pg_notify('carta_restaurante', $1)", clave)
    recibidos = await oyente.esperar(len(claves))
    assert [carga for canal, carga in recibidos if canal == "carta_restaurante"][-5:] == claves
    # Lo que se deshace no sale nunca.
    transaccion = escritor.transaction()
    await transaccion.start()
    await escritor.execute("SELECT pg_notify('carta_restaurante', 'deshecho')")
    await transaccion.rollback()
    assert "deshecho" not in [carga for _, carga in await oyente.esperar()]


@pytest.mark.parametrize(
    "sql",
    [
        "select p.id from platillo p limit 1",
        "WITH x AS (SELECT id FROM platillo) SELECT count(*) FROM x",
        "SELECT m.id, p.id FROM mesa m, platillo p LIMIT 1",
        "SELECT id FROM mesa WHERE id IN (SELECT categoria_id FROM platillo)",
    ],
)
async def test_el_detector_ve_una_lectura_escondida(sesion: AsyncSession, sql: str) -> None:
    """Control (B14): una lectura de una tabla que no avisa se detecta aunque vaya en
    minúsculas, en una CTE, en un `FROM a, b` o en una subconsulta."""

    async def lectura() -> None:
        await sesion.execute(text(sql))

    assert "platillo" in await _tablas_leidas(sesion, lectura)


async def test_la_ultima_actividad_no_despierta_a_la_mesa(
    mesa_viva: MesaViva, oyente: Oyente, escritor: asyncpg.Connection
) -> None:
    """B8: `entrar` al reanudar mueve `ultima_actividad_en` (base de la última acción) sin cambiar lo que
    ven la mesa ni el personal, y un `NOTIFY` cuesta un candado global al confirmar. Desde T-3.12
    lo hace con `carta.sin_accion`: sin él, mover la actividad es una acción y avisa."""
    async with escritor.transaction():
        await escritor.execute("SELECT set_config('carta.sin_accion', 'si', true)")
        await escritor.execute(
            "UPDATE sesion_grupal SET ultima_actividad_en = now() WHERE id = $1", mesa_viva.sesion
        )
    assert await oyente.esperar(1, plazo=0.3) == []
    async with escritor.transaction():
        await escritor.execute(
            "UPDATE sesion_grupal SET estado = 'lista_para_enviar' WHERE id = $1", mesa_viva.sesion
        )
    assert sorted(await oyente.esperar(2)) == _esperados(mesa_viva, True)


@pytest.mark.ac("AC-30.6", "AC-40.9")
async def test_la_ultima_accion_avisa_a_la_mesa_y_al_restaurante(
    mesa_viva: MesaViva, oyente: Oyente, escritor: asyncpg.Connection
) -> None:
    """T-3.12: una acción que sólo mueve la actividad (como «todo bien» sin su marca, o cambiar
    el alias) mueve `ultima_accion_en` por el trigger de `0006`, y eso avisa: la hora de la
    última acción está en lo que ven la mesa y el personal."""
    async with escritor.transaction():
        await escritor.execute(
            "UPDATE sesion_grupal SET ultima_actividad_en = clock_timestamp() WHERE id = $1",
            mesa_viva.sesion,
        )
    assert sorted(await oyente.esperar(2)) == _esperados(mesa_viva, True)


async def test_toda_columna_de_la_sesion_salvo_la_ultima_actividad_avisa(
    sesion: AsyncSession,
) -> None:
    """Una columna nueva de `sesion_grupal` que no entre en el `UPDATE OF` del disparador no
    avisaría: se lee del catálogo, no de una lista escrita a mano."""
    columnas = {
        fila[0]
        for fila in await sesion.execute(
            text(
                "SELECT column_name FROM information_schema.columns "
                "WHERE table_schema = 'public' AND table_name = 'sesion_grupal'"
            )
        )
    }
    definicion = (
        await sesion.execute(
            text(
                "SELECT pg_get_triggerdef(oid) FROM pg_trigger "
                "WHERE tgname = 'tr_aviso_sesion_grupal'"
            )
        )
    ).scalar_one()
    vigiladas = re.search(r"UPDATE OF (.+?) ON ", definicion)
    assert vigiladas is not None, definicion
    # `ultima_accion_en` (T-3.12) avisa por su propio trigger `WHEN` cambia: la escribe un
    # trigger `BEFORE`, que `UPDATE OF` no ve.
    assert set(vigiladas.group(1).split(", ")) == columnas - {
        "ultima_actividad_en",
        "ultima_accion_en",
    }
    accion = (
        await sesion.execute(
            text(
                "SELECT pg_get_triggerdef(oid) FROM pg_trigger "
                "WHERE tgname = 'tr_aviso_sesion_grupal_accion'"
            )
        )
    ).scalar_one()
    assert "old.ultima_accion_en IS DISTINCT FROM new.ultima_accion_en" in accion
