"""T-3.10: entrada de la mesa (Spec 001: US-29, US-33). Por HTTP con la transacción de la prueba
y, para las carreras (INV-11 extendida: la entrada, el tope de comensales y el de solicitudes
se deciden con la sesión bloqueada), con conexiones reales y datos confirmados (skill /pruebas §3).

Cerrar o abrir la entrada y resolver solicitudes se llaman **por el servicio**: sus rutas son de
T-3.11 (que cierra AC-33.1, AC-33.3, AC-33.5 y AC-33.8 por HTTP).
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import delete, func, select, text, update
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.core.errores import ErrorCarta
from app.core.seguridad import COOKIE_SOLICITUD, verificar_token_invitado
from app.db.models import (
    AjusteRestaurante,
    CategoriaMenu,
    Comanda,
    ComandaOrden,
    EstadoComanda,
    MarcaCiclo,
    Mesa,
    MiembroSesion,
    OrdenPersonal,
    PersonalRestaurante,
    Platillo,
    Restaurante,
    SesionGrupal,
    SolicitudEntrada,
)
from app.services import entrada, mesas, orden
from app.services import sesion as servicio_sesion
from tests.entrada_pruebas import (
    autor_personal,
    escanear,
    miembros_en_lugar,
    poner_estado_miembro,
    poner_estado_sesion,
    solicitudes_de,
    valor_de,
)
from tests.fabricas import codigo_de_mesa
from tests.invitado_pruebas import estado as leer_estado


@dataclass
class Mesa7:
    """La mesa 7 de La Ceiba con sus comensales (tokens) y una persona del personal."""

    restaurante_id: UUID
    mesa_id: UUID
    codigo: str
    sesion_id: UUID
    tokens: list[str]
    personal_id: UUID
    platillo_id: UUID


@pytest.fixture
async def ceiba(
    sesion: AsyncSession,
    fabrica_restaurante: Any,
    fabrica_mesa: Any,
    fabrica_personal: Any,
    fabrica_categoria: Any,
    fabrica_platillo: Any,
) -> Any:
    restaurante = await fabrica_restaurante(nombre="La Ceiba")
    personal = await fabrica_personal(restaurante)
    categoria = await fabrica_categoria(restaurante)
    platillo = await fabrica_platillo(restaurante, categoria)
    ids = (restaurante.id, personal.id, platillo.id)

    async def con_comensales(cliente: AsyncClient, n: int, **valores: Any) -> Mesa7:
        mesa = await fabrica_mesa(restaurante, **valores)
        tokens = []
        for _ in range(n):
            respuesta = await escanear(cliente, mesa.codigo_publico)
            assert respuesta.status_code == 200, respuesta.json()
            token = valor_de(respuesta, "carta_invitado")
            assert token
            tokens.append(token)
        sesion_id = verificar_token_invitado(tokens[0]).sesion_id if tokens else uuid4()
        return Mesa7(ids[0], mesa.id, mesa.codigo_publico, sesion_id, tokens, ids[1], ids[2])

    return con_comensales


async def _cerrar_entrada(sesion: AsyncSession, mesa: Mesa7, cerrada: bool = True) -> None:
    await entrada.cambiar_entrada(
        sesion, mesa.restaurante_id, mesa.sesion_id, cerrada, autor_personal(mesa.personal_id)
    )


# ---------------------------------------------------------------------------
# AC-29.1 · la mesa se abre con el primer escaneo y guarda su hora
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-29.1")
async def test_el_primer_escaneo_abre_la_mesa_y_guarda_su_hora(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any
) -> None:
    antes = datetime.now(UTC)
    mesa = await ceiba(cliente, 2)
    grupal = await sesion.get(SesionGrupal, mesa.sesion_id, populate_existing=True)
    assert grupal is not None and grupal.estado == "activa"
    assert antes <= grupal.inicio <= datetime.now(UTC)
    marcas = (
        await sesion.scalars(select(MarcaCiclo).where(MarcaCiclo.sesion_id == mesa.sesion_id))
    ).all()
    # Una sola marca: el segundo escaneo no abre nada.
    assert [(m.paso, m.autor) for m in marcas] == [("primer_escaneo", "comensal")]
    assert marcas[0].miembro_id == verificar_token_invitado(mesa.tokens[0]).miembro_id
    # La hora de la marca la fija la base al insertar (`tr_marca_ciclo_inmutable`).
    assert abs(marcas[0].ocurrido_en - grupal.inicio) < timedelta(seconds=5)


# ---------------------------------------------------------------------------
# AC-29.5 · candado: con la cuenta cerrada, un no miembro habla con el mesero
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-29.5")
async def test_con_la_cuenta_cerrada_un_no_miembro_no_entra_ni_deja_solicitud(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any
) -> None:
    """Con la mesa «pagada» ya no es este 409 sino la espera de AC-29.13 (enmienda del 13 de
    diciembre, T-3.25): `test_mesa_por_limpiar.py`."""
    mesa = await ceiba(cliente, 3)
    await poner_estado_sesion(sesion, mesa.sesion_id, "cuenta_cerrada")

    for alias in (None, "Dani"):
        dani = await escanear(cliente, mesa.codigo, alias=alias)
        assert dani.status_code == 409
        error = dani.json()["error"]
        assert error["codigo"] == "MESA_CERRANDO_CUENTA"
        assert "habla con tu mesero" in error["mensaje"]
        assert error["detalles"]["restaurante"]["nombre"] == "La Ceiba"
        assert valor_de(dani, "carta_invitado") is None
        assert valor_de(dani, COOKIE_SOLICITUD) is None
    assert await solicitudes_de(sesion, mesa.mesa_id) == []
    assert await miembros_en_lugar(sesion, mesa.sesion_id) == 3
    # Los miembros conservan su acceso para ver su cuenta.
    ana = await escanear(cliente, mesa.codigo, invitado=mesa.tokens[0])
    assert ana.status_code == 200
    assert ana.json()["miembro"]["id"] == str(verificar_token_invitado(mesa.tokens[0]).miembro_id)


@pytest.mark.ac("AC-29.5")
async def test_el_candado_gana_a_la_entrada_cerrada(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any
) -> None:
    mesa = await ceiba(cliente, 2)
    await _cerrar_entrada(sesion, mesa)
    await poner_estado_sesion(sesion, mesa.sesion_id, "cuenta_cerrada")
    dani = await escanear(cliente, mesa.codigo, alias="Dani")
    assert dani.json()["error"]["codigo"] == "MESA_CERRANDO_CUENTA"
    assert await solicitudes_de(sesion, mesa.mesa_id) == []


# ---------------------------------------------------------------------------
# AC-33.1, AC-33.2 · entrada cerrada: los miembros siguen, los demás piden
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-33.1", "AC-33.2")
async def test_con_la_entrada_cerrada_los_seis_siguen_pidiendo_y_luis_queda_en_solicitud(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any
) -> None:
    mesa = await ceiba(cliente, 6)
    await _cerrar_entrada(sesion, mesa)

    for token in mesa.tokens:
        vuelve = await escanear(cliente, mesa.codigo, invitado=token)
        assert vuelve.status_code == 200
        invitado = verificar_token_invitado(token)
        item = await orden.agregar(sesion, invitado, mesa.platillo_id)
        assert item.precio_unitario == Decimal("100.00")
    foto = await leer_estado(cliente, mesa.tokens[0])
    assert foto.json()["entrada_cerrada"] is True

    sin_nombre = await escanear(cliente, mesa.codigo)
    assert sin_nombre.status_code == 409
    assert sin_nombre.json()["error"]["codigo"] == "SOLICITUD_NECESARIA"
    assert sin_nombre.json()["error"]["detalles"]["motivo"] == "entrada_cerrada"
    assert await solicitudes_de(sesion, mesa.mesa_id) == []

    luis = await escanear(cliente, mesa.codigo, alias="Luis")
    assert luis.status_code == 202
    cuerpo = luis.json()
    assert cuerpo["estado"] == "pendiente"
    assert cuerpo["alias"] == "Luis"
    assert cuerpo["motivo"] == "entrada_cerrada"
    assert valor_de(luis, "carta_invitado") is None
    assert valor_de(luis, COOKIE_SOLICITUD)
    [solicitud] = await solicitudes_de(sesion, mesa.mesa_id)
    assert (solicitud.alias, solicitud.sesion_id) == ("Luis", mesa.sesion_id)
    # No ocupa lugar: la mesa sigue con seis.
    assert await miembros_en_lugar(sesion, mesa.sesion_id) == 6
    servicio_sesion.cache_estados.vaciar()
    assert (await leer_estado(cliente, mesa.tokens[0])).json()["total_miembros"] == 6


@pytest.mark.ac("AC-33.2")
async def test_un_alias_de_la_lista_de_bloqueo_no_deja_solicitud(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any
) -> None:
    mesa = await ceiba(cliente, 1)
    await _cerrar_entrada(sesion, mesa)
    respuesta = await escanear(cliente, mesa.codigo, alias="Pendejo")
    assert respuesta.status_code == 422
    assert respuesta.json()["error"]["codigo"] == "ALIAS_NO_PERMITIDO"
    assert await solicitudes_de(sesion, mesa.mesa_id) == []


# ---------------------------------------------------------------------------
# AC-33.3 · aprobar o rechazar (por el servicio; la ruta es de T-3.11)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-33.3")
async def test_aprobada_luis_es_el_septimo_y_rechazada_queda_el_mensaje_neutro(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any
) -> None:
    mesa = await ceiba(cliente, 6)
    await _cerrar_entrada(sesion, mesa)
    await escanear(cliente, mesa.codigo, alias="Luis")
    await escanear(cliente, mesa.codigo, alias="Memo")
    luis, memo = await solicitudes_de(sesion, mesa.mesa_id)
    luis_id, memo_id = luis.id, memo.id
    autor = autor_personal(mesa.personal_id)

    aprobada = await entrada.aprobar(sesion, mesa.restaurante_id, luis_id, autor)
    assert aprobada.estado == "aprobada"
    assert aprobada.resuelta_por_personal_id == mesa.personal_id
    miembro = await sesion.get(MiembroSesion, aprobada.miembro_id)
    assert miembro is not None and miembro.alias == "Luis"
    assert miembro.sesion_id == mesa.sesion_id
    assert await miembros_en_lugar(sesion, mesa.sesion_id) == 7

    rechazada = await entrada.rechazar(sesion, mesa.restaurante_id, memo_id, autor)
    assert rechazada.estado == "rechazada"
    assert rechazada.miembro_id is None
    assert await miembros_en_lugar(sesion, mesa.sesion_id) == 7
    pasos = set(
        (
            await sesion.scalars(
                select(MarcaCiclo.paso).where(MarcaCiclo.sesion_id == mesa.sesion_id)
            )
        ).all()
    )
    assert {"entrada_cerrada", "solicitud_aprobada", "solicitud_rechazada"} <= pasos

    with pytest.raises(ErrorCarta) as repetida:
        await entrada.aprobar(sesion, mesa.restaurante_id, memo_id, autor)
    assert (repetida.value.http, repetida.value.codigo) == (409, "SOLICITUD_RESUELTA")


@pytest.mark.usefixtures("sin_tope_de_entradas")
@pytest.mark.ac("AC-33.3")
async def test_aprobar_respeta_el_tope_y_otro_restaurante_es_404(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: Any,
    fabrica_restaurante: Any,
    fabrica_personal: Any,
) -> None:
    mesa = await ceiba(cliente, 11)
    await _cerrar_entrada(sesion, mesa)
    await escanear(cliente, mesa.codigo, alias="Luis")
    await escanear(cliente, mesa.codigo, alias="Memo")
    luis_id, memo_id = [s.id for s in await solicitudes_de(sesion, mesa.mesa_id)]
    otro = await fabrica_restaurante()
    ajeno = await fabrica_personal(otro)
    otro_id, ajeno_id = otro.id, ajeno.id
    with pytest.raises(ErrorCarta) as ajena:
        await entrada.aprobar(sesion, otro_id, luis_id, autor_personal(ajeno_id))
    assert ajena.value.http == 404

    autor = autor_personal(mesa.personal_id)
    await entrada.aprobar(sesion, mesa.restaurante_id, luis_id, autor)
    with pytest.raises(ErrorCarta) as llena:
        await entrada.aprobar(sesion, mesa.restaurante_id, memo_id, autor)
    assert (llena.value.http, llena.value.codigo) == (409, "SESION_LLENA")
    memo = await sesion.get(SolicitudEntrada, memo_id, populate_existing=True)
    assert memo is not None and memo.estado == "pendiente"


# ---------------------------------------------------------------------------
# AC-33.4 · tope de 5 pendientes por mesa y caducidad de 10 min
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-33.4")
async def test_con_cinco_pendientes_el_sexto_ve_mesa_ocupada_y_no_crea_nada(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any
) -> None:
    mesa = await ceiba(cliente, 2)
    await _cerrar_entrada(sesion, mesa)
    for n in range(5):
        assert (await escanear(cliente, mesa.codigo, alias=f"Visita {n}")).status_code == 202
    sexto = await escanear(cliente, mesa.codigo, alias="Sexto")
    assert sexto.status_code == 409
    assert sexto.json()["error"]["codigo"] == "MESA_OCUPADA"
    assert "habla con tu mesero" in sexto.json()["error"]["mensaje"]
    # Sin alias también: no se le pide un nombre para después rechazarlo.
    assert (await escanear(cliente, mesa.codigo)).json()["error"]["codigo"] == "MESA_OCUPADA"
    assert len(await solicitudes_de(sesion, mesa.mesa_id)) == 5


@pytest.mark.ac("AC-33.4")
async def test_a_los_diez_minutos_una_solicitud_vence_y_deja_lugar(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any
) -> None:
    mesa = await ceiba(cliente, 1)
    await _cerrar_entrada(sesion, mesa)
    ahora = datetime.now(UTC)
    for n in range(5):
        hora = ahora + timedelta(minutes=n)
        resultado = await entrada.entrar(sesion, mesa.codigo, alias=f"V{n}", ahora=hora)
        assert isinstance(resultado, entrada.Pendiente)
        assert resultado.solicitud.vence_en == hora + timedelta(minutes=10)
    primera_id = (await solicitudes_de(sesion, mesa.mesa_id))[0].id
    with pytest.raises(ErrorCarta) as ocupada:
        await entrada.entrar(sesion, mesa.codigo, alias="Tarde", ahora=ahora + timedelta(minutes=9))
    assert ocupada.value.codigo == "MESA_OCUPADA"

    # A los 10 min de la primera, ya no cuenta: entra otra.
    diez = ahora + timedelta(minutes=10)
    nueva = await entrada.entrar(sesion, mesa.codigo, alias="Tarde", ahora=diez)
    assert isinstance(nueva, entrada.Pendiente)
    with pytest.raises(ErrorCarta) as vencida:
        await entrada.aprobar(
            sesion, mesa.restaurante_id, primera_id, autor_personal(mesa.personal_id), ahora=diez
        )
    assert vencida.value.codigo == "SOLICITUD_VENCIDA"
    # La purga la marca vencida; las de la lista del personal son sólo las vigentes.
    assert await entrada.purgar_solicitudes(sesion, ahora=diez) == (1, 0)
    primera = await sesion.get(SolicitudEntrada, primera_id, populate_existing=True)
    assert primera is not None and primera.estado == "vencida"
    assert primera.resuelta_en == primera.vence_en
    vigentes = await entrada.pendientes(sesion, mesa.restaurante_id, ahora=diez)
    assert primera_id not in {s.id for s, _ in vigentes}
    assert len(vigentes) == 5


@pytest.mark.ac("AC-33.4")
async def test_la_purga_borra_las_solicitudes_un_dia_despues_de_vencer(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any
) -> None:
    mesa = await ceiba(cliente, 1)
    await _cerrar_entrada(sesion, mesa)
    ahora = datetime.now(UTC)
    await entrada.entrar(sesion, mesa.codigo, alias="Vieja", ahora=ahora)
    await entrada.entrar(sesion, mesa.codigo, alias="Nueva", ahora=ahora + timedelta(hours=1))
    despues = ahora + timedelta(minutes=10) + timedelta(hours=24, seconds=1)
    assert await entrada.purgar_solicitudes(sesion, ahora=despues) == (2, 1)
    assert [s.alias for s in await solicitudes_de(sesion, mesa.mesa_id)] == ["Nueva"]


# ---------------------------------------------------------------------------
# AC-33.5 · reabrir la entrada
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-33.5", "AC-33.1")
async def test_al_reabrir_la_entrada_escanear_vuelve_a_admitir_directo(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any
) -> None:
    mesa = await ceiba(cliente, 2)
    await _cerrar_entrada(sesion, mesa)
    await _cerrar_entrada(sesion, mesa)  # repetirlo no deja otra marca
    assert (await escanear(cliente, mesa.codigo)).status_code == 409
    await _cerrar_entrada(sesion, mesa, cerrada=False)
    respuesta = await escanear(cliente, mesa.codigo)
    assert respuesta.status_code == 200
    assert await miembros_en_lugar(sesion, mesa.sesion_id) == 3
    pasos = (
        await sesion.scalars(
            select(MarcaCiclo.paso)
            .where(MarcaCiclo.sesion_id == mesa.sesion_id, MarcaCiclo.autor == "personal")
            .order_by(MarcaCiclo.ocurrido_en)
        )
    ).all()
    assert list(pasos) == ["entrada_cerrada", "entrada_abierta"]


@pytest.mark.ac("AC-33.1")
async def test_cerrar_la_entrada_de_otro_restaurante_es_404_y_de_una_mesa_ya_cerrada_409(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: Any,
    fabrica_restaurante: Any,
    fabrica_personal: Any,
) -> None:
    mesa = await ceiba(cliente, 1)
    otro = await fabrica_restaurante()
    ajeno = await fabrica_personal(otro)
    otro_id, ajeno_id = otro.id, ajeno.id
    with pytest.raises(ErrorCarta) as ajena:
        await entrada.cambiar_entrada(
            sesion, otro_id, mesa.sesion_id, True, autor_personal(ajeno_id)
        )
    assert ajena.value.http == 404
    await sesion.execute(
        update(SesionGrupal).where(SesionGrupal.id == mesa.sesion_id).values(estado="cerrada")
    )
    await sesion.commit()
    with pytest.raises(ErrorCarta) as vieja:
        await _cerrar_entrada(sesion, mesa)
    assert (vieja.value.http, vieja.value.codigo) == (409, "SESION_NO_VIGENTE")


# ---------------------------------------------------------------------------
# AC-33.6 · regenerar el código conserva la sesión y la entrada cerrada
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-33.6")
async def test_regenerar_con_la_entrada_cerrada_la_deja_cerrada(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any
) -> None:
    mesa = await ceiba(cliente, 6)
    await _cerrar_entrada(sesion, mesa)
    regenerada = await mesas.regenerar_codigo(sesion, mesa.mesa_id, mesa.restaurante_id)
    nuevo = regenerada.codigo_publico
    assert nuevo != mesa.codigo

    viejo = await escanear(cliente, mesa.codigo, alias="Filtrado")
    assert viejo.status_code == 404
    for token in mesa.tokens:
        assert (await escanear(cliente, nuevo, invitado=token)).status_code == 200
    grupal = await sesion.get(SesionGrupal, mesa.sesion_id, populate_existing=True)
    assert grupal is not None and grupal.estado == "activa" and grupal.entrada_cerrada
    desconocido = await escanear(cliente, nuevo)
    assert desconocido.json()["error"]["codigo"] == "SOLICITUD_NECESARIA"
    assert await miembros_en_lugar(sesion, mesa.sesion_id) == 6


# ---------------------------------------------------------------------------
# AC-33.7 · mesa llena (12, ajuste por restaurante) sin solicitud
# ---------------------------------------------------------------------------


@pytest.mark.usefixtures("sin_tope_de_entradas")
@pytest.mark.ac("AC-33.7")
@pytest.mark.parametrize("entrada_cerrada", [False, True])
async def test_el_decimotercero_ve_mesa_llena_sin_solicitud(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any, entrada_cerrada: bool
) -> None:
    mesa = await ceiba(cliente, 12)
    if entrada_cerrada:
        await _cerrar_entrada(sesion, mesa)
    trece = await escanear(cliente, mesa.codigo, alias="Trece")
    assert trece.status_code == 409
    assert trece.json()["error"]["codigo"] == "SESION_LLENA"
    assert "llena" in trece.json()["error"]["mensaje"]
    assert await solicitudes_de(sesion, mesa.mesa_id) == []
    # Un miembro vuelve aunque la mesa esté llena (AC-01.4).
    assert (await escanear(cliente, mesa.codigo, invitado=mesa.tokens[5])).status_code == 200


@pytest.mark.ac("AC-33.7")
async def test_el_maximo_es_un_ajuste_del_restaurante_y_los_retirados_no_cuentan(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any
) -> None:
    mesa = await ceiba(cliente, 3)
    await sesion.execute(
        update(AjusteRestaurante)
        .where(AjusteRestaurante.restaurante_id == mesa.restaurante_id)
        .values(max_comensales=3)
    )
    await sesion.commit()
    assert (await escanear(cliente, mesa.codigo)).json()["error"]["codigo"] == "SESION_LLENA"
    retirado = verificar_token_invitado(mesa.tokens[1]).miembro_id
    await poner_estado_miembro(sesion, retirado, "retirado")
    cuarto = await escanear(cliente, mesa.codigo)
    assert cuarto.status_code == 200
    assert cuarto.json()["miembro"]["alias"] == "Comensal 4"


@pytest.mark.ac("AC-33.7")
@pytest.mark.parametrize("estado_miembro", ["retirado", "flotante"])
async def test_un_retirado_o_flotante_que_vuelve_entra_como_persona_nueva(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any, estado_miembro: str
) -> None:
    """Nota de T-3.1: `entrar` ya no reanuda a quien perdió su lugar ni le firma el pase."""
    mesa = await ceiba(cliente, 2)
    beto = verificar_token_invitado(mesa.tokens[1]).miembro_id
    await poner_estado_miembro(sesion, beto, estado_miembro)
    vuelve = await escanear(cliente, mesa.codigo, invitado=mesa.tokens[1])
    assert vuelve.status_code == 200
    assert vuelve.json()["miembro"]["id"] != str(beto)
    assert vuelve.json()["miembro"]["alias"] == "Comensal 3"
    # Con la entrada cerrada, ya no pasa: pide entrar como cualquiera.
    await _cerrar_entrada(sesion, mesa)
    de_nuevo = await escanear(cliente, mesa.codigo, invitado=mesa.tokens[1])
    assert de_nuevo.json()["error"]["codigo"] == "SOLICITUD_NECESARIA"


# ---------------------------------------------------------------------------
# AC-33.8 · cuántas solicitudes tiene cada mesa y quién las pidió (servicio)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-33.8")
async def test_la_lista_del_personal_tiene_mesa_y_alias(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any
) -> None:
    siete = await ceiba(cliente, 1, numero=7)
    tres = await ceiba(cliente, 1, numero=3)
    for mesa in (siete, tres):
        await _cerrar_entrada(sesion, mesa)
    await escanear(cliente, siete.codigo, alias="Luis")
    await escanear(cliente, siete.codigo, alias="Memo")
    await escanear(cliente, tres.codigo, alias="Rosa")
    lista = await entrada.pendientes(sesion, siete.restaurante_id)
    assert [(n, s.alias) for s, n in lista] == [(7, "Luis"), (7, "Memo"), (3, "Rosa")]


# ---------------------------------------------------------------------------
# Carreras con conexiones reales (INV-11 extendida)
# ---------------------------------------------------------------------------


@dataclass
class MesaReal:
    fabrica: async_sessionmaker[AsyncSession]
    restaurante_id: UUID
    mesas: list[Mesa]
    personal_id: UUID

    async def entrar(self, mesa: Mesa, **valores: Any) -> Any:
        async with self.fabrica() as s:
            try:
                return await entrada.entrar(s, mesa.codigo_publico, **valores)
            except ErrorCarta as error:
                return error


@pytest.fixture
async def mesa_real(motor_pruebas: AsyncEngine) -> AsyncIterator[MesaReal]:
    """Restaurante con cinco mesas, una persona y un platillo, confirmados; al final se borra
    el restaurante (arrastra sesiones, miembros, solicitudes y marcas)."""
    fabrica = async_sessionmaker(motor_pruebas, expire_on_commit=False)
    async with fabrica() as s:
        restaurante = Restaurante(nombre="Carrera entrada", slug=f"carrera-ent-{uuid4().hex[:8]}")
        s.add(restaurante)
        await s.flush()
        lista = [
            Mesa(restaurante_id=restaurante.id, numero=n, codigo_publico=codigo_de_mesa())
            for n in range(1, 6)
        ]
        categoria = CategoriaMenu(restaurante_id=restaurante.id, nombre="Bebidas", orden=1)
        persona = PersonalRestaurante(
            restaurante_id=restaurante.id, nombre="Marisol", pin_hash="$argon2id$x"
        )
        s.add_all([*lista, categoria, persona])
        await s.flush()
        s.add(
            Platillo(
                restaurante_id=restaurante.id,
                categoria_id=categoria.id,
                nombre="Café",
                precio=Decimal("30"),
            )
        )
        await s.commit()
    try:
        yield MesaReal(fabrica, restaurante.id, lista, persona.id)
    finally:
        servicio_sesion.cache_estados.vaciar()
        async with fabrica() as s:
            await _borrar_restaurante(s, restaurante.id)


async def _borrar_restaurante(s: AsyncSession, restaurante_id: UUID) -> None:
    """Desbloquea y borra las órdenes (INV-3 no deja borrar ítems de una orden enviada y el
    platillo es `RESTRICT`) y después el restaurante, que arrastra lo demás."""
    filtro = "FROM sesion_grupal g WHERE g.id = o.sesion_id AND g.restaurante_id = :r"
    await s.execute(
        text(
            "UPDATE orden_personal o SET estado = 'armando', bloqueada = false, "
            f"confirmada_en = NULL {filtro}"
        ),
        {"r": restaurante_id},
    )
    await s.execute(
        text(
            "DELETE FROM orden_personal o USING sesion_grupal g "
            "WHERE g.id = o.sesion_id AND g.restaurante_id = :r"
        ),
        {"r": restaurante_id},
    )
    await s.execute(delete(Restaurante).where(Restaurante.id == restaurante_id))
    await s.commit()


async def _esperar_bloqueo(fabrica: async_sessionmaker[AsyncSession], pid: int) -> None:
    async with fabrica() as s:
        for _ in range(500):
            esperando = await s.scalar(
                text("SELECT wait_event_type = 'Lock' FROM pg_stat_activity WHERE pid = :pid"),
                {"pid": pid},
            )
            if esperando:
                return
            await s.rollback()
            await asyncio.sleep(0.01)
    raise AssertionError("la otra conexión nunca esperó el candado")


@pytest.mark.ac("AC-33.4")
async def test_ocho_a_la_vez_con_la_entrada_cerrada_dejan_cinco_solicitudes(
    mesa_real: MesaReal,
) -> None:
    mesa = mesa_real.mesas[0]
    host = await mesa_real.entrar(mesa)
    async with mesa_real.fabrica() as s:
        await entrada.cambiar_entrada(
            s, mesa_real.restaurante_id, host.sesion.id, True, autor_personal(mesa_real.personal_id)
        )
    resultados = await asyncio.gather(*(mesa_real.entrar(mesa, alias=f"V{n}") for n in range(8)))
    pendientes = [r for r in resultados if isinstance(r, entrada.Pendiente)]
    ocupadas = [r for r in resultados if isinstance(r, ErrorCarta)]
    assert len(pendientes) == 5
    assert {e.codigo for e in ocupadas} == {"MESA_OCUPADA"} and len(ocupadas) == 3
    async with mesa_real.fabrica() as s:
        assert len(await solicitudes_de(s, mesa.id)) == 5


@pytest.mark.ac("AC-33.4")
async def test_veinticinco_a_la_vez_en_cinco_mesas_respetan_el_tope_del_restaurante(
    mesa_real: MesaReal,
) -> None:
    """Fuera de horario y con las mesas libres no hay sesión que bloquear: el tope de 20 del
    restaurante lo serializa el candado consultivo (AC-38.3)."""
    async with mesa_real.fabrica() as s:
        await s.execute(
            update(Restaurante)
            .where(Restaurante.id == mesa_real.restaurante_id)
            .values(horarios={"version": 1, "dias": {}})  # cerrado todos los días
        )
        await s.commit()
    resultados = await asyncio.gather(
        *(mesa_real.entrar(m, alias=f"V{n}") for m in mesa_real.mesas for n in range(5))
    )
    pendientes = [r for r in resultados if isinstance(r, entrada.Pendiente)]
    assert len(pendientes) == 20
    assert all(r.solicitud.sesion_id is None for r in pendientes)
    assert {r.codigo for r in resultados if isinstance(r, ErrorCarta)} == {"MESA_OCUPADA"}


@pytest.mark.ac("AC-33.7")
async def test_dos_a_la_vez_por_el_ultimo_lugar_entra_uno(mesa_real: MesaReal) -> None:
    mesa = mesa_real.mesas[1]
    for _ in range(11):
        await mesa_real.entrar(mesa)
    resultados = await asyncio.gather(mesa_real.entrar(mesa), mesa_real.entrar(mesa))
    assert sorted(type(r).__name__ for r in resultados) == ["Entrada", "ErrorCarta"]
    assert [r.codigo for r in resultados if isinstance(r, ErrorCarta)] == ["SESION_LLENA"]


@pytest.mark.ac("AC-33.1", "AC-33.2")
async def test_quien_entra_mientras_se_cierra_la_entrada_espera_y_queda_en_solicitud(
    mesa_real: MesaReal,
) -> None:
    """A cierra la entrada sin confirmar todavía; B escanea y espera el candado de la sesión.
    Al confirmar A, B lo ve cerrado: no entra (INV-11 extendida)."""
    mesa = mesa_real.mesas[2]
    host = await mesa_real.entrar(mesa)
    async with mesa_real.fabrica() as a, mesa_real.fabrica() as b:
        grupal = await a.scalar(
            select(SesionGrupal).where(SesionGrupal.id == host.sesion.id).with_for_update()
        )
        assert grupal is not None
        grupal.entrada_cerrada = True
        await a.flush()
        pid_b = await b.scalar(text("SELECT pg_backend_pid()"))
        tarea = asyncio.create_task(entrada.entrar(b, mesa.codigo_publico))
        await _esperar_bloqueo(mesa_real.fabrica, int(pid_b or 0))
        await a.commit()
        with pytest.raises(ErrorCarta) as pide:
            await asyncio.wait_for(tarea, timeout=10)
    assert pide.value.codigo == "SOLICITUD_NECESARIA"
    async with mesa_real.fabrica() as s:
        assert await miembros_en_lugar(s, host.sesion.id) == 1


@pytest.mark.ac("AC-33.3", "AC-33.7")
async def test_aprobar_y_entrar_a_la_vez_por_el_ultimo_lugar(mesa_real: MesaReal) -> None:
    """La aprobación y un escaneo compiten por el lugar 12: uno gana, el otro ve la mesa llena
    y, si perdió la aprobación, la solicitud sigue pendiente."""
    mesa = mesa_real.mesas[3]
    for _ in range(11):
        ultimo = await mesa_real.entrar(mesa)
    async with mesa_real.fabrica() as s:
        await entrada.cambiar_entrada(
            s,
            mesa_real.restaurante_id,
            ultimo.sesion.id,
            True,
            autor_personal(mesa_real.personal_id),
        )
    pendiente = await mesa_real.entrar(mesa, alias="Luis")
    async with mesa_real.fabrica() as s:
        await entrada.cambiar_entrada(
            s,
            mesa_real.restaurante_id,
            ultimo.sesion.id,
            False,
            autor_personal(mesa_real.personal_id),
        )

    async def aprobar() -> Any:
        async with mesa_real.fabrica() as s:
            try:
                return await entrada.aprobar(
                    s,
                    mesa_real.restaurante_id,
                    pendiente.solicitud.id,
                    autor_personal(mesa_real.personal_id),
                )
            except ErrorCarta as error:
                return error

    resultados = await asyncio.gather(aprobar(), mesa_real.entrar(mesa))
    errores = [r for r in resultados if isinstance(r, ErrorCarta)]
    assert [e.codigo for e in errores] == ["SESION_LLENA"]
    async with mesa_real.fabrica() as s:
        assert await miembros_en_lugar(s, ultimo.sesion.id) == 12
        en_sesion = await s.scalar(
            select(func.count())
            .select_from(MiembroSesion)
            .where(MiembroSesion.sesion_id == ultimo.sesion.id)
        )
        assert en_sesion == 12


# ---------------------------------------------------------------------------
# Ronda de revisión: topes y fronteras (C1–C4)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-33.4")
async def test_resolver_una_solicitud_libera_su_lugar_en_el_tope_de_cinco(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any
) -> None:
    mesa = await ceiba(cliente, 2)
    await _cerrar_entrada(sesion, mesa)
    for n in range(5):
        assert (await escanear(cliente, mesa.codigo, alias=f"V{n}")).status_code == 202
    primera = (await solicitudes_de(sesion, mesa.mesa_id))[0].id
    await entrada.aprobar(sesion, mesa.restaurante_id, primera, autor_personal(mesa.personal_id))
    sexto = await escanear(cliente, mesa.codigo, alias="Sexto")  # la aprobada ya no cuenta
    assert sexto.status_code == 202


@pytest.mark.ac("AC-38.3")
async def test_las_pendientes_de_otro_restaurante_no_cuentan_para_el_tope_de_veinte(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: Any,
    fabrica_restaurante: Any,
    fabrica_mesa: Any,
    fabrica_personal: Any,
) -> None:
    ajeno = await fabrica_restaurante(nombre="El Faro")
    persona = await fabrica_personal(ajeno)
    ajeno_id, persona_id = ajeno.id, persona.id
    for n in range(1, 5):  # 4 mesas × 5 = 20 pendientes en El Faro
        m = await fabrica_mesa(ajeno, numero=n)
        codigo = m.codigo_publico
        primera = await escanear(cliente, codigo)
        assert primera.status_code == 200
        grupal = verificar_token_invitado(valor_de(primera, "carta_invitado") or "").sesion_id
        await entrada.cambiar_entrada(sesion, ajeno_id, grupal, True, autor_personal(persona_id))
        for k in range(5):
            assert (await escanear(cliente, codigo, alias=f"F{n}{k}")).status_code == 202
    mesa = await ceiba(cliente, 1)
    await _cerrar_entrada(sesion, mesa)
    luis = await escanear(cliente, mesa.codigo, alias="Luis")
    assert luis.status_code == 202, luis.json()


@pytest.mark.ac("AC-33.4")
async def test_en_el_instante_del_vencimiento_la_solicitud_ya_vencio(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any
) -> None:
    mesa = await ceiba(cliente, 1)
    await _cerrar_entrada(sesion, mesa)
    t0 = datetime.now(UTC)
    primera = await entrada.entrar(sesion, mesa.codigo, alias="Luis", ahora=t0)
    assert isinstance(primera, entrada.Pendiente)
    vence = primera.solicitud.vence_en
    assert vence == t0 + timedelta(minutes=10)
    pase, restaurante_id = primera.pase, mesa.restaurante_id
    # Un microsegundo antes: sigue pendiente y volver a escanear recupera la misma.
    casi = vence - timedelta(microseconds=1)
    igual = await entrada.entrar(sesion, mesa.codigo, alias="Luis", pase=pase, ahora=casi)
    assert isinstance(igual, entrada.Pendiente) and igual.solicitud.id == pase.solicitud_id
    assert (await entrada.estado_de_solicitud(sesion, pase, ahora=casi)).estado == "pendiente"
    vigentes = await entrada.pendientes(sesion, restaurante_id, ahora=casi)
    assert [s.id for s, _ in vigentes] == [pase.solicitud_id]
    # En `vence_en` exacto: vencida, fuera de la lista y escanear de nuevo es otra solicitud.
    assert (await entrada.estado_de_solicitud(sesion, pase, ahora=vence)).estado == "vencida"
    assert await entrada.pendientes(sesion, restaurante_id, ahora=vence) == []
    otra = await entrada.entrar(sesion, mesa.codigo, alias="Luis", pase=pase, ahora=vence)
    assert isinstance(otra, entrada.Pendiente) and otra.solicitud.id != pase.solicitud_id
    assert otra.solicitud.vence_en > vence


@pytest.mark.ac("AC-33.4")
async def test_la_purga_borra_estrictamente_despues_de_veinticuatro_horas(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any
) -> None:
    mesa = await ceiba(cliente, 1)
    await _cerrar_entrada(sesion, mesa)
    t0 = datetime.now(UTC) - timedelta(days=3)
    p = await entrada.entrar(sesion, mesa.codigo, alias="Luis", ahora=t0)
    assert isinstance(p, entrada.Pendiente)
    id_, vence = p.solicitud.id, p.solicitud.vence_en
    await entrada.purgar_solicitudes(sesion, ahora=vence + timedelta(hours=24))
    assert await sesion.get(SolicitudEntrada, id_, populate_existing=True) is not None
    await entrada.purgar_solicitudes(sesion, ahora=vence + timedelta(hours=24, seconds=1))
    assert await sesion.get(SolicitudEntrada, id_, populate_existing=True) is None


@pytest.mark.ac("AC-33.3")
async def test_aprobar_con_la_cuenta_cerrada_da_409_y_la_solicitud_sigue_pendiente(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: Any
) -> None:
    mesa = await ceiba(cliente, 3)
    await _cerrar_entrada(sesion, mesa)
    await escanear(cliente, mesa.codigo, alias="Luis")
    [s] = await solicitudes_de(sesion, mesa.mesa_id)
    sid = s.id
    await poner_estado_sesion(sesion, mesa.sesion_id, "cuenta_cerrada")
    with pytest.raises(ErrorCarta) as error:
        await entrada.aprobar(sesion, mesa.restaurante_id, sid, autor_personal(mesa.personal_id))
    assert (error.value.http, error.value.codigo) == (409, "MESA_CERRANDO_CUENTA")
    despues = await sesion.get(SolicitudEntrada, sid, populate_existing=True)
    assert despues is not None and despues.estado == "pendiente" and despues.miembro_id is None
    filas = await sesion.scalars(
        select(MiembroSesion.id).where(MiembroSesion.sesion_id == mesa.sesion_id)
    )
    assert len(filas.all()) == 3


@pytest.mark.ac("AC-33.3")
async def test_rechazar_con_la_solicitud_de_otro_restaurante_es_404_y_no_la_toca(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: Any,
    fabrica_restaurante: Any,
    fabrica_personal: Any,
) -> None:
    mesa = await ceiba(cliente, 1)
    await _cerrar_entrada(sesion, mesa)
    await escanear(cliente, mesa.codigo, alias="Luis")
    [s] = await solicitudes_de(sesion, mesa.mesa_id)
    sid = s.id
    otro = await fabrica_restaurante()
    ajeno = await fabrica_personal(otro)
    otro_id, ajeno_id = otro.id, ajeno.id
    with pytest.raises(ErrorCarta) as error:
        await entrada.rechazar(sesion, otro_id, sid, autor_personal(ajeno_id))
    assert error.value.http == 404
    despues = await sesion.get(SolicitudEntrada, sid, populate_existing=True)
    assert despues is not None and despues.estado == "pendiente"


# ---------------------------------------------------------------------------
# Ronda de revisión: candados con dos conexiones (B1, C6, C9)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-33.3")
async def test_rechazar_toma_la_solicitud_for_update_y_espera_a_quien_la_tiene(
    mesa_real: MesaReal,
) -> None:
    mesa = mesa_real.mesas[0]
    host = await mesa_real.entrar(mesa)
    async with mesa_real.fabrica() as s:
        await entrada.cambiar_entrada(
            s, mesa_real.restaurante_id, host.sesion.id, True, autor_personal(mesa_real.personal_id)
        )
    pendiente = await mesa_real.entrar(mesa, alias="Luis")
    sid = pendiente.solicitud.id
    async with mesa_real.fabrica() as a, mesa_real.fabrica() as b:
        await a.execute(
            text("SELECT 1 FROM solicitud_entrada WHERE id = :i FOR UPDATE"), {"i": sid}
        )
        pid_b = await b.scalar(text("SELECT pg_backend_pid()"))
        tarea = asyncio.create_task(
            entrada.rechazar(
                b, mesa_real.restaurante_id, sid, autor_personal(mesa_real.personal_id)
            )
        )
        await _esperar_bloqueo(mesa_real.fabrica, int(pid_b or 0))
        await a.execute(
            text(
                "UPDATE solicitud_entrada SET estado = 'vencida', resuelta_en = now() WHERE id = :i"
            ),
            {"i": sid},
        )
        await a.commit()
        # Releyó la fila tras el candado (ya vencida) y no la pisó como «rechazada».
        with pytest.raises(ErrorCarta) as error:
            await asyncio.wait_for(tarea, 10)
    assert error.value.codigo == "SOLICITUD_RESUELTA"


@pytest.mark.ac("AC-34.4")
async def test_salir_pide_el_candado_exclusivo_de_la_sesion(mesa_real: MesaReal) -> None:
    """Un `FOR KEY SHARE` (el de una FK que se inserta) sólo choca con `FOR UPDATE`: salir
    lo espera porque `enviar_si_todos_listos` necesita el candado exclusivo."""
    mesa = mesa_real.mesas[1]
    host = await mesa_real.entrar(mesa)
    invitado = host.invitado
    async with mesa_real.fabrica() as a, mesa_real.fabrica() as b:
        await a.execute(
            text("SELECT 1 FROM sesion_grupal WHERE id = :i FOR KEY SHARE"),
            {"i": invitado.sesion_id},
        )
        pid_b = await b.scalar(text("SELECT pg_backend_pid()"))
        tarea = asyncio.create_task(entrada.salir(b, invitado))
        await _esperar_bloqueo(mesa_real.fabrica, int(pid_b or 0))
        await a.commit()
        await asyncio.wait_for(tarea, 10)


async def _platillo_de(mesa_real: MesaReal) -> UUID:
    async with mesa_real.fabrica() as s:
        platillo_id = await s.scalar(
            select(Platillo.id).where(Platillo.restaurante_id == mesa_real.restaurante_id)
        )
    assert platillo_id is not None
    return platillo_id


async def _enviar_en_comanda(
    s: AsyncSession, mesa_real: MesaReal, mesa: Mesa, invitado: Any, *, secuencia: int = 1
) -> UUID:
    """Lo que hace la ronda al salir (`orden.enviar_si_todos_listos`), sin confirmar: bajo el
    `FOR UPDATE` de la sesión, la orden de `invitado` queda `enviada` en una comanda nueva."""
    await s.execute(
        text("SELECT 1 FROM sesion_grupal WHERE id = :i FOR UPDATE"),
        {"i": invitado.sesion_id},
    )
    orden_id = await s.scalar(
        select(OrdenPersonal.id).where(OrdenPersonal.miembro_id == invitado.miembro_id)
    )
    await s.execute(
        update(OrdenPersonal)
        .where(OrdenPersonal.id == orden_id)
        .values(estado="enviada", bloqueada=True)
    )
    comanda = Comanda(
        restaurante_id=mesa_real.restaurante_id,
        mesa_id=mesa.id,
        sesion_id=invitado.sesion_id,
        secuencia=secuencia,
    )
    s.add(comanda)
    await s.flush()
    s.add(ComandaOrden(comanda_id=comanda.id, orden_id=orden_id))
    await s.flush()
    return comanda.id


async def _platillos_de_retirados_en_comandas(
    mesa_real: MesaReal, sesion_id: UUID
) -> list[tuple[Any, ...]]:
    """Ítems vigentes de un comensal `retirado` en alguna comanda no cancelada: lo que T-3.24
    no deja que pase nunca."""
    async with mesa_real.fabrica() as s:
        filas = await s.execute(
            text(
                "SELECT m.id, c.estado FROM miembro_sesion m "
                "JOIN reparto_cargo r ON r.miembro_id = m.id "
                "JOIN item_orden i ON i.id = r.item_id AND i.estado = 'vigente' "
                "JOIN comanda_orden co ON co.orden_id = i.orden_id "
                "JOIN comanda c ON c.id = co.comanda_id AND c.estado <> 'cancelada' "
                "WHERE m.sesion_id = :s AND m.estado = 'retirado'"
            ),
            {"s": sesion_id},
        )
        return [tuple(f) for f in filas]


@pytest.mark.ac("AC-34.4")
async def test_salir_mientras_se_crea_la_comanda_con_sus_platillos_no_la_deja_retirada(
    mesa_real: MesaReal,
) -> None:
    """T-3.24: la ronda de Ana sale (comanda `abierta` con sus tacos) sin confirmar todavía;
    salir espera el `FOR UPDATE` de la sesión, ve la comanda nueva y la detiene con 409. Sin la
    enmienda salía y quedaba retirada con platillos en la comanda."""
    mesa = mesa_real.mesas[2]
    host = await mesa_real.entrar(mesa)
    invitado = host.invitado
    platillo_id = await _platillo_de(mesa_real)
    async with mesa_real.fabrica() as s:
        await orden.agregar(s, invitado, platillo_id)
    async with mesa_real.fabrica() as a, mesa_real.fabrica() as b:
        await _enviar_en_comanda(a, mesa_real, mesa, invitado)
        pid_b = await b.scalar(text("SELECT pg_backend_pid()"))
        tarea = asyncio.create_task(entrada.salir(b, invitado))
        await _esperar_bloqueo(mesa_real.fabrica, int(pid_b or 0))
        await a.commit()
        with pytest.raises(ErrorCarta) as error:
            await asyncio.wait_for(tarea, 10)
    assert error.value.codigo == "CARGOS_SIN_PAGAR"
    assert error.value.mensaje == "Tienes platillos por servir; habla con Carrera entrada."
    assert await _platillos_de_retirados_en_comandas(mesa_real, invitado.sesion_id) == []


@pytest.mark.ac("AC-34.4")
async def test_salir_y_la_ronda_a_la_vez_nunca_dejan_platillos_de_un_retirado(
    mesa_real: MesaReal,
) -> None:
    """T-3.24, carrera real: Ana confirmó y Beto confirma (sale la ronda 1) mientras Ana toca
    «salir». Gane quien gane: o Ana sale y su orden vuelve a `armando` fuera de la comanda, o
    la comanda lleva sus platillos y ella sigue en la mesa con 409."""
    platillo_id = await _platillo_de(mesa_real)
    for mesa in mesa_real.mesas[3:5]:
        ana = (await mesa_real.entrar(mesa)).invitado
        beto = (await mesa_real.entrar(mesa)).invitado
        for quien in (ana, beto):
            async with mesa_real.fabrica() as s:
                await orden.agregar(s, quien, platillo_id)
        async with mesa_real.fabrica() as s:
            assert (await orden.confirmar(s, ana)).comanda_id is None  # falta Beto

        async def salir_ana(ana: Any = ana) -> Any:
            async with mesa_real.fabrica() as s:
                try:
                    await entrada.salir(s, ana)
                except ErrorCarta as error:
                    return error.codigo
                return None

        async def confirmar_beto(beto: Any = beto) -> Any:
            async with mesa_real.fabrica() as s:
                return (await orden.confirmar(s, beto)).comanda_id

        resultado, comanda_id = await asyncio.gather(salir_ana(), confirmar_beto())
        assert comanda_id is not None
        assert resultado in (None, "CARGOS_SIN_PAGAR")
        assert await _platillos_de_retirados_en_comandas(mesa_real, ana.sesion_id) == []
        async with mesa_real.fabrica() as s:
            estado_ana = await s.scalar(
                select(MiembroSesion.estado).where(MiembroSesion.id == ana.miembro_id)
            )
        assert estado_ana == ("retirado" if resultado is None else "activo")


@pytest.mark.ac("AC-34.4")
async def test_salir_espera_al_personal_que_cancela_la_comanda(mesa_real: MesaReal) -> None:
    """B1 con la enmienda de T-3.24: el personal deja la comanda `cancelada` sin confirmar
    todavía; salir lee las comandas con `FOR SHARE`, la espera y decide con el estado final:
    nada la detiene, sale. Sin el `FOR SHARE` leería `abierta` y daría 409."""
    mesa = mesa_real.mesas[1]
    host = await mesa_real.entrar(mesa)
    invitado = host.invitado
    platillo_id = await _platillo_de(mesa_real)
    async with mesa_real.fabrica() as s:
        await orden.agregar(s, invitado, platillo_id)
    async with mesa_real.fabrica() as s:
        comanda_id = await _enviar_en_comanda(s, mesa_real, mesa, invitado)
        await s.commit()
    async with mesa_real.fabrica() as a, mesa_real.fabrica() as b:
        await a.execute(
            update(Comanda)
            .where(Comanda.id == comanda_id)
            .values(estado=EstadoComanda.cancelada, nota_cancelacion="Se fueron")
        )
        pid_b = await b.scalar(text("SELECT pg_backend_pid()"))
        tarea = asyncio.create_task(entrada.salir(b, invitado))
        await _esperar_bloqueo(mesa_real.fabrica, int(pid_b or 0))
        await a.commit()
        await asyncio.wait_for(tarea, 10)
    async with mesa_real.fabrica() as s:
        estado_ana = await s.scalar(
            select(MiembroSesion.estado).where(MiembroSesion.id == invitado.miembro_id)
        )
    assert estado_ana == "retirado"


@pytest.mark.ac("AC-34.4")
async def test_salir_espera_a_la_cocina_que_marca_la_comanda_atendida(
    mesa_real: MesaReal,
) -> None:
    """B1: la cocina deja la comanda `atendida` sin confirmar todavía; salir lee las comandas
    con `FOR SHARE`, la espera y decide con el estado final: cargo validado, «por pagar»."""
    mesa = mesa_real.mesas[0]
    host = await mesa_real.entrar(mesa)
    invitado = host.invitado
    platillo_id = await _platillo_de(mesa_real)
    async with mesa_real.fabrica() as s:
        await orden.agregar(s, invitado, platillo_id)
    async with mesa_real.fabrica() as s:
        comanda_id = await _enviar_en_comanda(s, mesa_real, mesa, invitado)
        await s.commit()
    async with mesa_real.fabrica() as a, mesa_real.fabrica() as b:
        await a.execute(
            update(Comanda)
            .where(Comanda.id == comanda_id)
            .values(estado=EstadoComanda.atendida, atendida_en=datetime.now(UTC))
        )
        pid_b = await b.scalar(text("SELECT pg_backend_pid()"))
        tarea = asyncio.create_task(entrada.salir(b, invitado))
        await _esperar_bloqueo(mesa_real.fabrica, int(pid_b or 0))
        await a.commit()
        with pytest.raises(ErrorCarta) as error:
            await asyncio.wait_for(tarea, 10)
    assert error.value.codigo == "CARGOS_SIN_PAGAR"
    assert error.value.mensaje.startswith("Tienes consumo por pagar")


# ---------------------------------------------------------------------------
# Micro-ronda del code-review (A1): aprobar y escanear otra mesa a la vez
# ---------------------------------------------------------------------------


async def _luis_pendiente_en(
    mesa_real: MesaReal, mesa: Mesa, ahora: datetime | None = None
) -> entrada.Pendiente:
    """Ana abre `mesa`, se cierra la entrada y Luis queda en solicitud."""
    host = await mesa_real.entrar(mesa)
    async with mesa_real.fabrica() as s:
        await entrada.cambiar_entrada(
            s, mesa_real.restaurante_id, host.sesion.id, True, autor_personal(mesa_real.personal_id)
        )
    pendiente = await mesa_real.entrar(mesa, alias="Luis", ahora=ahora)
    assert isinstance(pendiente, entrada.Pendiente)
    return pendiente


async def _miembros_de_la_mesa(mesa_real: MesaReal, mesa: Mesa) -> int:
    async with mesa_real.fabrica() as s:
        return int(
            await s.scalar(
                select(func.count())
                .select_from(MiembroSesion)
                .join(SesionGrupal, SesionGrupal.id == MiembroSesion.sesion_id)
                .where(SesionGrupal.mesa_id == mesa.id)
            )
            or 0
        )


@pytest.mark.ac("AC-34.1")
async def test_aprobar_con_un_reloj_un_instante_atras_no_aprueba_la_solicitud_soltada(
    mesa_real: MesaReal,
) -> None:
    """Luis entra a la 4 con el pase pendiente de la 3 a la hora `t`; un `aprobar` que tomó su
    hora un segundo antes (otro worker, o antes de esperar el candado) ya la ve vencida."""
    siete, ocho = mesa_real.mesas[2], mesa_real.mesas[3]
    t = datetime.now(UTC)
    pendiente = await _luis_pendiente_en(mesa_real, siete, ahora=t - timedelta(minutes=5))
    nueva = await mesa_real.entrar(ocho, pase=pendiente.pase, ahora=t)
    assert isinstance(nueva, entrada.Entrada)
    async with mesa_real.fabrica() as s:
        with pytest.raises(ErrorCarta) as error:
            await entrada.aprobar(
                s,
                mesa_real.restaurante_id,
                pendiente.solicitud.id,
                autor_personal(mesa_real.personal_id),
                ahora=t - timedelta(seconds=1),
            )
    assert error.value.codigo == "SOLICITUD_VENCIDA"


@pytest.mark.ac("AC-34.1")
async def test_si_la_aprueban_entre_la_lectura_y_el_candado_luis_no_queda_en_dos_mesas(
    mesa_real: MesaReal, monkeypatch: pytest.MonkeyPatch
) -> None:
    """La aprobación se confirma (en otra conexión) después de que `entrar` leyó la solicitud
    pendiente y antes del candado: tras el candado se ve aprobada y Luis, que sigue en la 3,
    recibe «ya estás en la mesa 3»; en la 4 no queda nadie."""
    siete, ocho = mesa_real.mesas[2], mesa_real.mesas[4]
    pendiente = await _luis_pendiente_en(mesa_real, siete)
    original = entrada._sesion_de_la_mesa
    hecho = False

    async def envuelta(
        s: AsyncSession, m: Mesa, momento: datetime, *, crear: bool, exclusivo: bool = False
    ) -> Any:
        nonlocal hecho
        if m.id == ocho.id and not hecho:
            hecho = True
            async with mesa_real.fabrica() as otra:
                await entrada.aprobar(
                    otra,
                    mesa_real.restaurante_id,
                    pendiente.solicitud.id,
                    autor_personal(mesa_real.personal_id),
                )
        return await original(s, m, momento, crear=crear, exclusivo=exclusivo)

    monkeypatch.setattr(entrada, "_sesion_de_la_mesa", envuelta)
    resultado = await mesa_real.entrar(ocho, pase=pendiente.pase)
    assert hecho
    assert isinstance(resultado, ErrorCarta) and resultado.codigo == "YA_EN_OTRA_MESA"
    assert await _miembros_de_la_mesa(mesa_real, ocho) == 0


@pytest.mark.ac("AC-33.3", "AC-01.4")
async def test_si_la_aprueban_mientras_vuelve_a_escanear_entra_como_el_miembro_aprobado(
    mesa_real: MesaReal, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Nano-ronda, B4: Luis tiene la solicitud pendiente de la mesa y vuelve a escanearla; la
    aprobación se confirma (en otra conexión) antes del candado. Entra como el miembro que
    creó `aprobar` y la sesión no gana otro miembro."""
    mesa = mesa_real.mesas[1]
    pendiente = await _luis_pendiente_en(mesa_real, mesa)
    original = entrada._sesion_de_la_mesa
    aprobada: list[Any] = []

    async def envuelta(
        s: AsyncSession, m: Mesa, momento: datetime, *, crear: bool, exclusivo: bool = False
    ) -> Any:
        if m.id == mesa.id and not aprobada:
            aprobada.append(None)  # antes de aprobar: su propia llamada va a la original
            async with mesa_real.fabrica() as otra:
                aprobada[0] = await entrada.aprobar(
                    otra,
                    mesa_real.restaurante_id,
                    pendiente.solicitud.id,
                    autor_personal(mesa_real.personal_id),
                )
        return await original(s, m, momento, crear=crear, exclusivo=exclusivo)

    monkeypatch.setattr(entrada, "_sesion_de_la_mesa", envuelta)
    resultado = await mesa_real.entrar(mesa, pase=pendiente.pase)
    assert aprobada and aprobada[0] is not None
    assert isinstance(resultado, entrada.Entrada), resultado
    assert resultado.miembro.id == aprobada[0].miembro_id and resultado.reanudada
    assert await _miembros_de_la_mesa(mesa_real, mesa) == 2  # Ana y Luis, sin fantasma
