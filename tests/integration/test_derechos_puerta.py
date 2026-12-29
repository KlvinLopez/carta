"""T-4.108 (AC-48.7, ADR-026): qué deja pasar la base en un pedido confirmado con la puerta de las
notas cerrada y abierta, y que la puerta no se quede en la conexión del pool.

Aquí la puerta se abre a mano (`tests/derechos_pruebas.py`): lo que se prueba es la base, no el servicio.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from uuid import UUID

import pytest
from sqlalchemy import UUID as UUID_
from sqlalchemy import DateTime, Integer, Numeric, String, Text, text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from app.core.errores import sqlstate_de
from app.db.models import ItemOrden
from app.services import derechos
from tests.borrado_pruebas import borrado_fisico
from tests.derechos_pruebas import (
    ABRIR,
    ABRIR_MAL,
    Conexion,
    Visita,
    abrir_mesa,
    ejecutar,
    hace,
    local,
    nota,
    quitar_local,
    sentar,
    uno,
)

VACIAR = "UPDATE item_orden SET notas = NULL WHERE id = :i"
FILA = "SELECT to_jsonb(i) - 'notas' FROM item_orden i WHERE id = :i"
DEL_PEDIDO = (
    "SELECT jsonb_agg(to_jsonb(i) ORDER BY id) FROM item_orden i "
    "WHERE orden_id = (SELECT orden_id FROM item_orden WHERE id = :i)"
)
# La dueña del restaurante de ese platillo.
DUENO = (
    "(SELECT o.usuario_id FROM operador_restaurante o "
    "JOIN platillo p ON p.restaurante_id = o.restaurante_id WHERE p.id = item_orden.platillo_id)"
)


async def _pedido(sesion: Conexion, estado: str = "enviada") -> Visita:
    donde = await local(sesion)
    mesa = await abrir_mesa(sesion, donde, hace(0))
    return await sentar(sesion, donde, mesa, "Ana", ("sin cacahuate", None), estado=estado)


async def _rechaza(sesion: AsyncSession, sql: str, **p: object) -> None:
    with pytest.raises(IntegrityError, match="INV-3"):
        async with sesion.begin_nested():
            await sesion.execute(text(sql), p)


@pytest.mark.ac("AC-48.7")
@pytest.mark.parametrize("estado", ["confirmada", "enviada", "cerrada"])
async def test_cerrada_no_se_vacia_una_nota_confirmada_y_abierta_si(
    sesion: AsyncSession, estado: str
) -> None:
    v = await _pedido(sesion, estado)
    await _rechaza(sesion, VACIAR, i=v.items[0])
    assert await nota(sesion, v.items[0]) == "sin cacahuate"
    antes = await uno(sesion, FILA, i=v.items[0])

    await ejecutar(sesion, ABRIR)
    await ejecutar(sesion, VACIAR, i=v.items[0])

    assert await nota(sesion, v.items[0]) is None
    assert await uno(sesion, FILA, i=v.items[0]) == antes


@pytest.mark.ac("AC-48.7")
async def test_abierta_tambien_se_vacia_la_de_un_platillo_cancelado(sesion: AsyncSession) -> None:
    v = await _pedido(sesion)
    await ejecutar(
        sesion,
        "UPDATE item_orden SET estado = 'cancelado_personal', cancelado_en = now(), "
        f"cancelado_por_usuario_id = {DUENO} WHERE id = :i",
        i=v.items[0],
    )
    antes = await uno(sesion, FILA, i=v.items[0])
    await ejecutar(sesion, ABRIR)
    await ejecutar(sesion, VACIAR, i=v.items[0])
    assert await nota(sesion, v.items[0]) is None
    assert await uno(sesion, FILA, i=v.items[0]) == antes


CAMBIOS = {
    "otra nota": "UPDATE item_orden SET notas = 'con cacahuate' WHERE id = :i",
    "una nota en blanco": "UPDATE item_orden SET notas = '' WHERE id = :i",
    "una nota donde no había": "UPDATE item_orden SET notas = 'picante' WHERE id = :j",
    "el precio": "UPDATE item_orden SET precio_unitario = 1 WHERE id = :i",
    "el subtotal": "UPDATE item_orden SET subtotal = 1 WHERE id = :i",
    "la cantidad": "UPDATE item_orden SET cantidad = 2 WHERE id = :i",
    "la nota y la cantidad": "UPDATE item_orden SET notas = NULL, cantidad = 2 WHERE id = :i",
    "la nota y el precio": "UPDATE item_orden SET notas = NULL, precio_unitario = 1 WHERE id = :i",
    "la nota y quién lo pidió": (
        "UPDATE item_orden SET notas = NULL, pedido_por_miembro_id = NULL WHERE id = :i"
    ),
    "la nota y de dónde salió": (
        "UPDATE item_orden SET notas = NULL, origen = 'personal' WHERE id = :i"
    ),
    "la nota y una cancelación sin autor a medias": (
        "UPDATE item_orden SET notas = NULL, estado = 'cancelado_personal', cancelado_en = now(), "
        f"cancelado_por_usuario_id = {DUENO} WHERE id = :i"
    ),
    "un ítem nuevo sin nota": (
        "INSERT INTO item_orden (orden_id, platillo_id, precio_unitario, subtotal) "
        "SELECT orden_id, platillo_id, 1, 1 FROM item_orden WHERE id = :i"
    ),
    "un ítem que se borra": "DELETE FROM item_orden WHERE id = :i",
    "lo mismo que había": "UPDATE item_orden SET notas = NULL WHERE id = :j",
}


@pytest.mark.ac("AC-48.7")
@pytest.mark.parametrize("que", CAMBIOS)
@pytest.mark.parametrize("puerta", ["cerrada", "abierta"])
async def test_nada_mas_cambia_en_un_pedido_confirmado(
    sesion: AsyncSession, que: str, puerta: str
) -> None:
    v = await _pedido(sesion)
    antes = await uno(sesion, DEL_PEDIDO, i=v.items[0])
    if puerta == "abierta":
        await ejecutar(sesion, ABRIR)
    sql = CAMBIOS[que]
    await _rechaza(sesion, sql, **({"j": v.items[1]} if ":j" in sql else {"i": v.items[0]}))
    assert await uno(sesion, DEL_PEDIDO, i=v.items[0]) == antes


# Otro valor para cada tipo de columna. Lo rechaza la puerta antes de que lo miren un CHECK o una llave.
OTRO_VALOR: dict[type, str] = {
    UUID_: "gen_random_uuid()",
    Integer: "coalesce({c}, 0) + 1",
    Numeric: "coalesce({c}, 0) + 1",
    String: "coalesce({c}, '') || 'x'",
    Text: "coalesce({c}, '') || 'x'",
    DateTime: "now()",
}
# Las que además vigilan de qué mesa o de qué restaurante es: con uno que valga, contesta la puerta.
QUE_VALGA = {
    "pedido_por_miembro_id": "NULL",
    "cancelado_por_personal_id": (
        "(SELECT q.id FROM personal_restaurante q JOIN platillo p USING (restaurante_id) "
        "WHERE p.id = item_orden.platillo_id)"
    ),
    "cancelado_por_usuario_id": DUENO,
}


@pytest.mark.ac("AC-48.7")
@pytest.mark.parametrize(
    "columna", [c.name for c in ItemOrden.__table__.columns if c.name != "notas"]
)
@pytest.mark.parametrize("nota_tambien", ["y vaciando la nota", "con la nota igual"])
async def test_con_la_puerta_abierta_no_cambia_ninguna_otra_columna(
    sesion: AsyncSession, columna: str, nota_tambien: str
) -> None:
    """**Todas** las que tenga la tabla: una nueva entra sola, y su tipo tiene que estar en la lista."""
    v = await _pedido(sesion)
    antes = await uno(sesion, DEL_PEDIDO, i=v.items[0])
    await ejecutar(sesion, ABRIR)
    tipo = type(ItemOrden.__table__.columns[columna].type)
    otro = QUE_VALGA.get(columna) or OTRO_VALOR[tipo].format(c=columna)
    vaciar = "notas = NULL, " if nota_tambien == "y vaciando la nota" else ""
    with pytest.raises(IntegrityError) as fallo:
        async with sesion.begin_nested():
            await ejecutar(
                sesion,
                f"UPDATE item_orden SET {vaciar}{columna} = {otro} WHERE id = :i",
                i=v.items[0],
            )
    assert "INV-3" in str(fallo.value) or columna == "orden_id"  # ésa tiene además su propia guarda
    assert await uno(sesion, DEL_PEDIDO, i=v.items[0]) == antes


@pytest.mark.ac("AC-48.7")
async def test_las_dos_puertas_no_se_abren_una_a_otra(sesion: AsyncSession) -> None:
    """Con la del borrado no se vacía una nota, y con la de las notas no se borra una sesión."""
    v = await _pedido(sesion)
    async with borrado_fisico(sesion):
        await _rechaza(sesion, VACIAR, i=v.items[0])
    await ejecutar(sesion, ABRIR)
    with pytest.raises(DBAPIError) as fallo:
        async with sesion.begin_nested():
            await ejecutar(sesion, "DELETE FROM sesion_grupal WHERE id = :s", s=v.sesion_id)
    assert sqlstate_de(fallo.value) == "R9001"


async def test_lo_que_se_arma_se_cambia_como_siempre(sesion: AsyncSession) -> None:
    v = await _pedido(sesion, "armando")
    for valor in ("con cacahuate", None):
        await ejecutar(
            sesion, "UPDATE item_orden SET notas = :n WHERE id = :i", n=valor, i=v.items[0]
        )
        assert await nota(sesion, v.items[0]) == valor


@pytest.mark.parametrize("valor", ["SI", "true", "on", "1", "no", ""])
async def test_solo_el_valor_exacto_abre(sesion: AsyncSession, valor: str) -> None:
    v = await _pedido(sesion)
    await ejecutar(sesion, "SELECT set_config('carta.vaciar_notas', :v, true)", v=valor)
    await _rechaza(sesion, VACIAR, i=v.items[0])


async def test_el_servicio_la_cierra_al_salir_de_su_bloque(sesion: AsyncSession) -> None:
    """Quitar los datos de alguien hace más cosas después de vaciar, en la misma transacción."""
    v = await _pedido(sesion)
    async with derechos._puerta_de_las_notas(sesion):
        pass
    await _rechaza(sesion, VACIAR, i=v.items[0])


async def test_un_savepoint_deshecho_cierra_la_puerta_que_abrio(sesion: AsyncSession) -> None:
    v = await _pedido(sesion)
    anidada = await sesion.begin_nested()
    await ejecutar(sesion, ABRIR)
    await ejecutar(sesion, VACIAR, i=v.items[0])
    await anidada.rollback()
    assert await nota(sesion, v.items[0]) == "sin cacahuate"
    await _rechaza(sesion, VACIAR, i=v.items[0])


# ---------------------------------------------------------------------------
# La puerta vale para una transacción y no se queda en la conexión
# ---------------------------------------------------------------------------


@pytest.fixture
async def pool(esquema_migrado: str) -> AsyncIterator[AsyncEngine]:
    """El motor de la aplicación con **una** conexión: quien la pide después recibe la misma."""
    motor = create_async_engine(esquema_migrado, pool_pre_ping=True, pool_size=1, max_overflow=0)
    try:
        yield motor
    finally:
        await motor.dispose()


Confirmado = tuple[async_sessionmaker[AsyncSession], list[UUID]]


@pytest.fixture
async def confirmado(pool: AsyncEngine) -> AsyncIterator[Confirmado]:
    """Un pedido enviado con dos notas, confirmado de verdad en la base."""
    fabrica = async_sessionmaker(pool, expire_on_commit=False)
    async with fabrica() as s:
        donde = await local(s)
        mesa = await abrir_mesa(s, donde, hace(0))
        v = await sentar(s, donde, mesa, "Ana", ("sin cacahuate", "sin gluten"))
        await s.commit()
    try:
        yield fabrica, v.items
    finally:
        await quitar_local(fabrica, donde)


@pytest.mark.ac("AC-48.7")
@pytest.mark.parametrize("abrir", [ABRIR, ABRIR_MAL], ids=["set-local", "set-a-secas"])
async def test_tras_vaciar_y_confirmar_la_siguiente_peticion_la_ve_cerrada(
    confirmado: Confirmado, abrir: str
) -> None:
    """También si alguien la abrió con `SET` a secas, que dura lo que la conexión."""
    fabrica, (una, otra) = confirmado
    async with fabrica() as s:
        pid = await uno(s, "SELECT pg_backend_pid()")
        await ejecutar(s, abrir)
        await ejecutar(s, VACIAR, i=una)
        await s.commit()
    async with fabrica() as s:
        assert await uno(s, "SELECT pg_backend_pid()") == pid  # la misma conexión
        assert await nota(s, una) is None
        await _rechaza(s, VACIAR, i=otra)
        assert await nota(s, otra) == "sin gluten"


async def test_set_local_y_deshacer_no_deja_nada_abierto(confirmado: Confirmado) -> None:
    fabrica, (una, _) = confirmado
    async with fabrica() as s:
        await ejecutar(s, ABRIR)
        await ejecutar(s, VACIAR, i=una)
        await s.rollback()
    async with fabrica() as s:
        assert await nota(s, una) == "sin cacahuate"
        await _rechaza(s, VACIAR, i=una)


async def test_un_cambio_rechazado_con_la_puerta_abierta_no_la_deja_abierta(
    confirmado: Confirmado,
) -> None:
    fabrica, (una, _) = confirmado
    async with fabrica() as s:
        await ejecutar(s, ABRIR)
        await _rechaza(s, CAMBIOS["otra nota"], i=una)
        await s.commit()
    async with fabrica() as s:
        await _rechaza(s, VACIAR, i=una)


async def test_un_set_a_secas_sin_vaciar_deja_abierta_una_sola_transaccion(
    confirmado: Confirmado,
) -> None:
    """El mismo límite que la puerta del borrado (03 §5.1): un `SET` a secas que no vacía nada sigue
    puesto hasta la siguiente transacción que vacíe, y con ella se cierra."""
    fabrica, (una, otra) = confirmado
    async with fabrica() as s:
        await ejecutar(s, ABRIR_MAL)
        await s.commit()
    async with fabrica() as s:
        await ejecutar(s, VACIAR, i=una)
        await s.commit()
    async with fabrica() as s:
        await _rechaza(s, VACIAR, i=otra)
