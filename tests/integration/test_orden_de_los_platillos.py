"""T-4.132 · los platillos salen en el orden en que se agregaron, en toda lista que alguien lee.

Hasta T-4.132 salían por `item_orden.id`, que es un UUID al azar. Aquí cada ítem nace con un `id`
**menor** que el del anterior (`ids_al_reves`): una lista por `id` sale justo al revés, así que
ninguna de estas pruebas pasa por suerte. Todas las peticiones de una prueba van en la misma
transacción (`tests/conftest.py`), donde `now()` no se mueve: las altas se distinguen porque la hora
la pone `clock_timestamp()`.
"""

from __future__ import annotations

import asyncio
import itertools
from collections.abc import Iterator
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import Response
from sqlalchemy import event, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.seguridad import Invitado, verificar_token_invitado
from app.db.models import CategoriaMenu, ItemOrden, OrdenPersonal, RepartoCargo, Usuario
from app.services import ciclo, comanda, derechos, orden
from app.services import sesion as servicio_sesion
from app.services.derechos import Clase, Numero
from tests.auth_pruebas import cabecera_de as cabecera_del_operador
from tests.comanda_pruebas import agregar, confirmar, deshacer, mesa_confirmada
from tests.conftest import Fabrica
from tests.invitado_pruebas import P, con_token, token_de
from tests.op_mesa_pruebas import OP, Ceiba, ceiba

__all__ = ["ceiba"]

pytestmark = pytest.mark.usefixtures("ids_al_reves")

# Ni alfabético ni al revés: ordenar por el nombre tampoco pasa.
PEDIDOS = ["Mole", "Agua", "Tacos", "Cabrito", "Flan"]


@pytest.fixture
def ids_al_reves() -> Iterator[None]:
    """Cada `item_orden` nace con un `id` menor que el anterior."""
    desde, van = uuid4().int, itertools.count(1)

    def poner(_mapper: Any, _conexion: Any, item: ItemOrden) -> None:
        item.id = UUID(int=desde - next(van))

    event.listen(ItemOrden, "before_insert", poner)
    yield
    event.remove(ItemOrden, "before_insert", poner)


@pytest.fixture
async def carta(
    ceiba: Ceiba, fabrica_platillo: Fabrica, fabrica_categoria: Fabrica
) -> dict[str, UUID]:
    categoria: CategoriaMenu = await fabrica_categoria(ceiba.restaurante)
    return {
        nombre: (
            await fabrica_platillo(
                ceiba.restaurante, categoria, nombre=nombre, precio=Decimal("50.00")
            )
        ).id
        for nombre in PEDIDOS
    }


# ---------------------------------------------------------------------------
# Lo que lee cada quien
# ---------------------------------------------------------------------------


def _bien(respuesta: Response) -> dict[str, Any]:
    assert respuesta.is_success, respuesta.text
    cuerpo: dict[str, Any] = respuesta.json()
    return cuerpo


def nombres(items: list[dict[str, Any]]) -> list[str]:
    return [i["nombre"] for i in items]


async def pide(c: Ceiba, token: str, carta: dict[str, UUID], *platillos: str) -> list[str]:
    """Los agrega uno por uno; regresa los `id` de los ítems, en el orden en que se agregaron."""
    ids: list[str] = []
    for nombre in platillos:
        items = _bien(await agregar(c.cliente, token, carta[nombre]))["items"]
        ids.append(min(i["id"] for i in items))  # el que acaba de nacer
    return ids


async def ve(c: Ceiba, token: str) -> dict[str, Any]:
    """`GET /p/sesion`, leído de la base."""
    servicio_sesion.cache_estados.vaciar()
    return _bien(await c.cliente.get(f"{P}/sesion", headers=con_token(token)))


async def cuenta(c: Ceiba, token: str) -> list[dict[str, Any]]:
    partidas: list[dict[str, Any]] = _bien(
        await c.cliente.get(f"{P}/cuenta", headers=con_token(token))
    )["partidas"]
    return partidas


async def en_la_cocina(c: Ceiba, miembro: str) -> list[str]:
    """Lo de esa persona en la última comanda, como la lee la cocina."""
    (comanda, *_) = reversed(
        _bien(await c.cliente.get(f"{OP}/comandas", headers=c.marisol))["comandas"]
    )
    (suyo,) = [x for x in comanda["por_comensal"] if x["miembro_id"] == miembro]
    return nombres(suyo["items"])


async def las_seis(c: Ceiba, ana: str, beto: str) -> dict[str, list[str]]:
    """Lo de Ana en cada una de las lecturas de una mesa que ya mandó su ronda y arma la otra."""
    quien = c.miembro(ana)
    suya, de_beto, partidas = await ve(c, ana), await ve(c, beto), await cuenta(c, ana)
    (vista_por_beto,) = [m for m in de_beto["miembros"] if m["id"] == quien]
    detalle = await c.detalle()
    (en_detalle,) = [m for m in detalle["miembros"] if m["id"] == quien]
    (del_detalle,) = [x for x in detalle["comandas"][0]["por_comensal"] if x["miembro_id"] == quien]
    return {
        "mi orden": nombres(suya["mi_orden"]["items"]),
        "la orden de otra persona": nombres(vista_por_beto["items"]),
        "mi cuenta": nombres(partidas),
        "lo pedido en la ronda 1": nombres([p for p in partidas if p["ronda"] == 1]),
        "la comanda de la cocina": await en_la_cocina(c, quien),
        "el detalle, la comanda": nombres(del_detalle["items"]),
        "el detalle, su cuenta": nombres(en_detalle["cuenta"]["partidas"]),
    }


async def test_las_seis_lecturas_salen_como_se_agregaron(
    ceiba: Ceiba, carta: dict[str, UUID]
) -> None:
    ana, beto = await ceiba.comensales(2)
    primeros = await pide(ceiba, ana, carta, *PEDIDOS)
    assert primeros == sorted(primeros, reverse=True), "la prueba no distingue nada"
    await pide(ceiba, beto, carta, "Agua")
    for token in (ana, beto):
        _bien(await confirmar(ceiba.cliente, token))
    # La ronda ya salió; Ana arma la segunda con lo mismo en otro orden.
    segunda = ["Flan", "Mole", "Cabrito", "Agua", "Tacos"]
    await pide(ceiba, ana, carta, *segunda)

    assert await las_seis(ceiba, ana, beto) == {
        "mi orden": segunda,
        "la orden de otra persona": segunda,
        "mi cuenta": PEDIDOS,
        "lo pedido en la ronda 1": PEDIDOS,
        "la comanda de la cocina": PEDIDOS,
        "el detalle, la comanda": PEDIDOS,
        "el detalle, su cuenta": PEDIDOS,
    }


async def test_el_dueno_lee_lo_mismo_en_su_panel(
    ceiba: Ceiba, carta: dict[str, UUID], fabrica_operador: Fabrica
) -> None:
    (ana,) = await ceiba.comensales(1)
    await pide(ceiba, ana, carta, *PEDIDOS)
    _bien(await confirmar(ceiba.cliente, ana))
    operador = await fabrica_operador(ceiba.restaurante)
    usuario = await ceiba.sesion.get(Usuario, operador.usuario_id)
    assert usuario is not None
    raiz = f"/api/v1/admin/restaurantes/{ceiba.restaurante.id}"
    del_dueno = cabecera_del_operador(usuario.firebase_uid)
    comandas = _bien(await ceiba.cliente.get(f"{raiz}/comandas", headers=del_dueno))["comandas"]
    detalle = _bien(
        await ceiba.cliente.get(f"{raiz}/mesas-vivo/{ceiba.mesa_id}", headers=del_dueno)
    )
    assert nombres(comandas[0]["por_comensal"][0]["items"]) == PEDIDOS
    assert nombres(detalle["comandas"][0]["por_comensal"][0]["items"]) == PEDIDOS
    assert nombres(detalle["miembros"][0]["cuenta"]["partidas"]) == PEDIDOS


# ---------------------------------------------------------------------------
# Lo que se hace con la orden no la reacomoda
# ---------------------------------------------------------------------------


async def test_cambiar_la_cantidad_o_la_nota_no_mueve_nada(
    ceiba: Ceiba, carta: dict[str, UUID]
) -> None:
    """También en la respuesta de cada acción, que es lo que el teléfono pinta."""
    (ana,) = await ceiba.comensales(1)
    ids = await pide(ceiba, ana, carta, *PEDIDOS)
    antes = await _horas(ceiba)

    async def cambia(item: str, **cambios: Any) -> list[str]:
        r = await ceiba.cliente.patch(
            f"{P}/orden/items/{item}", json=cambios, headers=con_token(ana)
        )
        return nombres(_bien(r)["items"])

    assert await cambia(ids[1], cantidad=4) == PEDIDOS
    assert await cambia(ids[1], cantidad=1) == PEDIDOS
    assert await cambia(ids[3], notas="sin sal") == PEDIDOS
    assert nombres((await ve(ceiba, ana))["mi_orden"]["items"]) == PEDIDOS
    assert await _horas(ceiba) == antes


async def test_quitar_y_volver_a_agregar_lo_pone_al_final(
    ceiba: Ceiba, carta: dict[str, UUID]
) -> None:
    (ana,) = await ceiba.comensales(1)
    ids = await pide(ceiba, ana, carta, *PEDIDOS)
    r = await ceiba.cliente.delete(f"{P}/orden/items/{ids[0]}", headers=con_token(ana))
    assert nombres(_bien(r)["items"]) == PEDIDOS[1:]
    await agregar(ceiba.cliente, ana, carta["Mole"])
    assert nombres((await ve(ceiba, ana))["mi_orden"]["items"]) == [*PEDIDOS[1:], "Mole"]


async def test_agregar_otra_vez_el_mismo_platillo_es_otro_renglon_al_final(
    ceiba: Ceiba, carta: dict[str, UUID]
) -> None:
    """Lo que ya hacía el servidor: no lo junta con el que está."""
    (ana,) = await ceiba.comensales(1)
    await pide(ceiba, ana, carta, *PEDIDOS)
    r = _bien(await agregar(ceiba.cliente, ana, carta["Agua"], 3))
    assert [(i["nombre"], i["cantidad"]) for i in r["items"]] == [
        *((n, 1) for n in PEDIDOS),
        ("Agua", 3),
    ]


async def test_confirmar_repetirlo_deshacer_y_volver_a_confirmar(
    ceiba: Ceiba, carta: dict[str, UUID]
) -> None:
    ana, _beto = await ceiba.comensales(2)  # Beto no confirma: la ronda no sale
    await pide(ceiba, ana, carta, *PEDIDOS)
    antes, clave = await _horas(ceiba), str(uuid4())
    primera = _bien(await confirmar(ceiba.cliente, ana, clave))
    repetida = _bien(await confirmar(ceiba.cliente, ana, clave))
    assert nombres(primera["items"]) == PEDIDOS
    assert repetida == primera
    assert nombres(_bien(await deshacer(ceiba.cliente, ana))["items"]) == PEDIDOS
    # Lo que se agrega después de deshacer va detrás.
    await agregar(ceiba.cliente, ana, carta["Mole"])
    otra = _bien(await confirmar(ceiba.cliente, ana, str(uuid4())))
    assert nombres(otra["items"]) == [*PEDIDOS, "Mole"]
    despues = await _horas(ceiba)
    assert {k: v for k, v in despues.items() if k in antes} == antes


async def test_lo_armado_en_el_telefono_sube_en_su_orden(
    ceiba: Ceiba, carta: dict[str, UUID]
) -> None:
    """Todo sube en una transacción, con lo que no cabe en medio: lo demás conserva su orden."""
    armado = [{"platillo_id": str(carta[n]), "cantidad": 1} for n in PEDIDOS]
    armado.insert(2, {"platillo_id": str(uuid4()), "cantidad": 1})  # uno que no existe
    r = await ceiba.cliente.post(
        f"{P}/sesion/entrar", json={"codigo_mesa": ceiba.codigo, "orden": armado}
    )
    assert len(_bien(r)["no_subieron"]) == 1
    assert nombres((await ve(ceiba, token_de(r)))["mi_orden"]["items"]) == PEDIDOS


@pytest.mark.timeout(60)
async def test_dos_personas_agregando_a_la_vez_y_una_con_dos_toques_a_la_vez(
    motor_pruebas: AsyncEngine,
) -> None:
    """Cada quien en su conexión, contra datos confirmados. Los toques de una misma persona esperan su
    turno en el candado de la mesa: la hora se pone con el candado en la mano, así que sale primero el que
    entró primero, y lo de cada quien queda como lo pidió aunque la mesa pida a la vez."""
    async with mesa_confirmada(motor_pruebas) as m:
        ana, beto = await m.comensal(), await m.comensal()

        async def cinco(invitado: Invitado) -> list[UUID]:
            nacidos = []
            for _ in range(5):
                async with m.fabrica() as s:
                    nacidos.append((await orden.agregar(s, invitado, m.platillo_id)).id)
            return nacidos

        async def suyos(invitado: Invitado) -> list[tuple[UUID, Any]]:
            async with m.fabrica() as s:
                mia = await orden.mi_orden(s, invitado)
                assert mia is not None
                filas = await s.execute(select(ItemOrden.id, ItemOrden.agregado_en))
                horas = {fila.id: fila.agregado_en for fila in filas}
            return [(i.id, horas[i.id]) for i in mia.items]

        de_ana, de_beto = await asyncio.gather(cinco(ana), cinco(beto))
        assert [i for i, _ in await suyos(ana)] == de_ana
        assert [i for i, _ in await suyos(beto)] == de_beto
        await asyncio.gather(*(m.agregar(ana) for _ in range(5)))
        al_final = await suyos(ana)
        assert [i for i, _ in al_final[:5]] == de_ana
        horas = [h for _, h in al_final]
        assert horas == sorted(set(horas)) and len(horas) == 10


# ---------------------------------------------------------------------------
# Las cuentas que cambian de dueño
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("como", ["Yo pago la de Ana", "pasar la cuenta"])
async def test_una_cuenta_que_cambia_de_dueno_conserva_la_hora_de_cada_platillo(
    ceiba: Ceiba, carta: dict[str, UUID], como: str
) -> None:
    """Cambia quién responde, no cuándo se pidió: lo de los dos queda en un solo orden, el de la
    mesa."""
    ana, beto = await ceiba.comensales(2)
    # Van pidiendo por turnos.
    for quien, platillo in zip(itertools.cycle((ana, beto)), PEDIDOS, strict=False):
        await pide(ceiba, quien, carta, platillo)
    await ceiba.confirma(ana)
    await ceiba.confirma(beto)
    await ceiba.cocina("servida")
    antes = await _horas(ceiba)
    de_ana = PEDIDOS[::2]
    if como == "pasar la cuenta":
        r = await ceiba.en_miembro("pasar-cuenta", ana, destino_miembro_id=ceiba.miembro(beto))
        _bien(r)
    else:
        _bien(await ceiba.en_miembro("flotante", ana))
        (dejada,) = (await ve(ceiba, beto))["cuentas_en_la_mesa"]
        assert nombres(dejada["platillos"]) == de_ana
        r = await ceiba.cliente.post(
            f"{P}/miembros/{ceiba.miembro(ana)}/tomar-cuenta",
            headers=con_token(beto),
            json={"total_visto_centavos": dejada["total_centavos"]},
        )
        assert nombres(_bien(r)["partidas"]) == PEDIDOS
    partidas = await cuenta(ceiba, beto)
    assert nombres(partidas) == PEDIDOS
    assert nombres([p for p in partidas if p["pidio"] == ceiba.miembro(ana)]) == de_ana
    assert await _horas(ceiba) == antes


async def test_en_la_cuenta_que_quedo_en_la_mesa_las_partes_de_un_cargo_no_se_mezclan(
    ceiba: Ceiba, carta: dict[str, UUID]
) -> None:
    """El reparto se lee por ítem y, dentro, por posición: con la hora delante, los centavos que
    sobran siguen yendo a la última parte."""
    ana, beto = await ceiba.comensales(2)
    ids = await pide(ceiba, ana, carta, *PEDIDOS)
    await ceiba.confirma(ana)
    _bien(await ceiba.cliente.post(f"{P}/orden/no-voy-a-pedir", headers=con_token(beto)))
    await ceiba.cocina("servida")
    s = ceiba.sesion
    # Dos de los cinco, a medias con Beto, 33.33 % y 66.67 % de $50.
    for item in (ids[0], ids[3]):
        suyo = await s.scalar(select(RepartoCargo).where(RepartoCargo.item_id == UUID(item)))
        assert suyo is not None
        suyo.parte_pb = 3333
        s.add(
            RepartoCargo(
                item_id=UUID(item),
                sesion_id=suyo.sesion_id,
                miembro_id=UUID(ceiba.miembro(beto)),
                parte_pb=6667,
                posicion=2,
            )
        )
    await s.commit()
    _bien(await ceiba.en_miembro("flotante", ana))
    (dejada,) = (await ve(ceiba, beto))["cuentas_en_la_mesa"]
    assert [(p["nombre"], p["importe_centavos"]) for p in dejada["platillos"]] == [
        ("Mole", 1666),
        ("Agua", 5000),
        ("Tacos", 5000),
        ("Cabrito", 1666),
        ("Flan", 5000),
    ]
    assert [
        (p["nombre"], p["responde"][1]["importe_centavos"]) for p in await cuenta(ceiba, beto)
    ] == [("Mole", 3334), ("Cabrito", 3334)]


# ---------------------------------------------------------------------------
# Lo que viaja en otras respuestas
# ---------------------------------------------------------------------------


async def test_los_precios_que_cambiaron_se_dicen_en_ese_orden(
    ceiba: Ceiba, carta: dict[str, UUID]
) -> None:
    (ana,) = await ceiba.comensales(1)
    await pide(ceiba, ana, carta, *PEDIDOS)
    await _en_la_carta(ceiba, carta, *PEDIDOS, sql="precio = 55")
    r = _bien(await confirmar(ceiba.cliente, ana))
    assert nombres(r["cambios_de_precio"]) == PEDIDOS


async def test_lo_que_ya_no_hay_se_dice_en_ese_orden(ceiba: Ceiba, carta: dict[str, UUID]) -> None:
    (ana,) = await ceiba.comensales(1)
    ids = await pide(ceiba, ana, carta, *PEDIDOS)
    await _en_la_carta(ceiba, carta, "Flan", "Mole", "Tacos", sql="disponible = false")
    r = await confirmar(ceiba.cliente, ana)
    assert r.status_code == 409, r.text
    assert r.json()["error"]["detalles"]["item_ids"] == [ids[0], ids[2], ids[4]]


async def test_lo_que_impide_quitar_a_alguien_se_dice_en_ese_orden(
    ceiba: Ceiba, carta: dict[str, UUID]
) -> None:
    """Las comandas se bloquean por `id`; lo que se dice, como se agregó: por cancelar y ya hecho."""
    ana, beto = await ceiba.comensales(2)
    ids = await pide(ceiba, ana, carta, *PEDIDOS)
    await pide(ceiba, beto, carta, "Agua")
    for token in (ana, beto):
        _bien(await confirmar(ceiba.cliente, token))

    async def lo_impide(codigo: str) -> None:
        r = await ceiba.en_miembro("quitar", ana)
        assert r.status_code == 409, r.text
        assert r.json()["error"]["codigo"] == codigo
        assert r.json()["error"]["detalles"]["items"] == ids

    await lo_impide("CARGOS_POR_CANCELAR")
    (comanda,) = _bien(await ceiba.cliente.get(f"{OP}/comandas", headers=ceiba.marisol))["comandas"]
    _bien(await ceiba.cliente.post(f"{OP}/comandas/{comanda['id']}/atender", headers=ceiba.marisol))
    await lo_impide("CARGOS_VALIDADOS")


async def test_la_copia_de_sus_datos_sale_en_ese_orden_y_dice_la_hora(
    ceiba: Ceiba, carta: dict[str, UUID]
) -> None:
    (ana,) = await ceiba.comensales(1)
    ids = await pide(ceiba, ana, carta, *PEDIDOS)
    await ceiba.confirma(ana)
    horas = await _horas(ceiba)
    ficha = await derechos.ver(ceiba.sesion, Numero(Clase.comensal, UUID(ceiba.miembro(ana))))
    assert isinstance(ficha, derechos.FichaComensal)
    assert [(p.platillo, p.agregado_en) for p in ficha.pidio] == [
        (n, horas[UUID(i)]) for n, i in zip(PEDIDOS, ids, strict=True)
    ]


# ---------------------------------------------------------------------------
# La hora: la pone la base, y a veces no está
# ---------------------------------------------------------------------------


async def test_el_telefono_no_puede_mandar_la_hora(ceiba: Ceiba, carta: dict[str, UUID]) -> None:
    (ana,) = await ceiba.comensales(1)
    antes = "2020-01-01T00:00:00Z"
    r = await agregar(ceiba.cliente, ana, carta["Mole"], agregado_en=antes)
    assert r.status_code == 422, r.text
    ids = await pide(ceiba, ana, carta, "Mole")
    r = await ceiba.cliente.patch(
        f"{P}/orden/items/{ids[0]}",
        json={"cantidad": 2, "agregado_en": antes},
        headers=con_token(ana),
    )
    assert r.status_code == 422, r.text


async def test_la_hora_no_sale_en_ninguna_lectura(ceiba: Ceiba, carta: dict[str, UUID]) -> None:
    """Enseñarla queda fuera de la tarea: el contrato no cambia."""
    documento = (await ceiba.cliente.get("/openapi.json")).text
    assert "agregado_en" not in documento


async def test_lo_de_antes_sin_hora_va_delante_y_por_id(
    ceiba: Ceiba, carta: dict[str, UUID]
) -> None:
    """Una mesa abierta mientras se despliega: lo que ya tenía no lleva hora y sale como salía, por
    `id`; lo que se agregue después va detrás, en su orden."""
    ana, beto = await ceiba.comensales(2)
    viejos = await pide(ceiba, ana, carta, *PEDIDOS[:3])
    await _sin_hora(ceiba, viejos)
    await pide(ceiba, ana, carta, *PEDIDOS[3:])
    esperado = [*reversed(PEDIDOS[:3]), *PEDIDOS[3:]]  # sus `id` nacieron al revés
    assert nombres((await ve(ceiba, ana))["mi_orden"]["items"]) == esperado
    await pide(ceiba, beto, carta, "Agua")
    await ceiba.confirma(ana)
    await ceiba.confirma(beto)
    await pide(ceiba, ana, carta, "Mole")
    leido = await las_seis(ceiba, ana, beto)
    assert leido.pop("mi orden") == leido.pop("la orden de otra persona") == ["Mole"]
    assert leido == dict.fromkeys(leido, esperado)
    ficha = await derechos.ver(ceiba.sesion, Numero(Clase.comensal, UUID(ceiba.miembro(ana))))
    assert isinstance(ficha, derechos.FichaComensal)
    # En la copia, lo que no lleva hora conserva el orden que tenía: por su nombre.
    assert [p.platillo for p in ficha.pidio] == ["Agua", "Mole", "Tacos", "Cabrito", "Flan", "Mole"]


async def test_dos_altas_en_una_sentencia_tienen_cada_una_su_hora(
    ceiba: Ceiba, carta: dict[str, UUID]
) -> None:
    """Con `now()` serían la misma, la del principio de la transacción."""
    (ana,) = await ceiba.comensales(1)
    await pide(ceiba, ana, carta, "Mole")
    s = ceiba.sesion
    de_ana = await s.scalar(
        select(OrdenPersonal.id).where(
            OrdenPersonal.miembro_id == verificar_token_invitado(ana).miembro_id
        )
    )
    s.add_all(
        ItemOrden(
            orden_id=de_ana,
            platillo_id=carta[n],
            cantidad=1,
            precio_unitario=Decimal("50"),
            subtotal=Decimal("50"),
        )
        for n in PEDIDOS[1:]
    )
    await s.commit()
    horas = list((await _horas(ceiba)).values())
    assert None not in horas
    assert len(set(horas)) == len(PEDIDOS)
    assert nombres((await ve(ceiba, ana))["mi_orden"]["items"]) == PEDIDOS


async def test_la_hora_de_un_pedido_confirmado_no_cambia(
    ceiba: Ceiba, carta: dict[str, UUID]
) -> None:
    """INV-3 compara la fila entera: la columna nueva queda protegida sin tocar el disparador."""
    (ana,) = await ceiba.comensales(1)
    await pide(ceiba, ana, carta, "Mole")
    await ceiba.confirma(ana)
    with pytest.raises(DBAPIError, match="INV-3"):
        async with ceiba.sesion.begin_nested():
            await ceiba.sesion.execute(text("UPDATE item_orden SET agregado_en = now()"))


# ---------------------------------------------------------------------------
# La versión de lo que se lee
# ---------------------------------------------------------------------------


async def _versiones(c: Ceiba, ana: str) -> tuple[str, str]:
    """La de Ana (su orden, su cuenta) y la del piso, leídas de la base."""
    return await c.etag_comensal(ana), await c.etag_mesas()


async def _versiones_por_id(c: Ceiba, ana: str, monkeypatch: pytest.MonkeyPatch) -> tuple[str, str]:
    """Las que daría el código de antes de T-4.132, que ordenaba todo por `id`."""
    with monkeypatch.context() as antes:
        for modulo in (servicio_sesion, ciclo):
            antes.setattr(modulo, "como_se_agregaron", lambda: (ItemOrden.id, ItemOrden.id))
        antes.setattr(comanda, "lugar_en_la_lista", lambda _hora, item_id: item_id)
        return await _versiones(c, ana)


@pytest.mark.parametrize("en", ["la orden que arma", "la cuenta y la cocina"])
async def test_quien_tenia_el_orden_de_antes_se_entera_y_no_vuelve_a_leer(
    ceiba: Ceiba, carta: dict[str, UUID], monkeypatch: pytest.MonkeyPatch, en: str
) -> None:
    """Con altas de esa mesa entre un despliegue y otro, la pantalla que ya tenía la lista por `id`
    recibe otra versión; y leída, la versión se queda quieta."""
    (ana,) = await ceiba.comensales(1)
    await pide(ceiba, ana, carta, *PEDIDOS)
    if en != "la orden que arma":
        await ceiba.confirma(ana)
        assert (await ve(ceiba, ana))["mi_orden"] is None  # sólo queda la huella de su cuenta
    de_antes = await _versiones_por_id(ceiba, ana, monkeypatch)
    ahora = await _versiones(ceiba, ana)
    assert ahora[0] != de_antes[0]
    # El piso enseña lo que está en una comanda; lo que se arma, todavía no.
    assert (ahora[1] != de_antes[1]) == (en != "la orden que arma")
    assert await _versiones(ceiba, ana) == ahora


async def test_sin_horas_la_version_es_la_de_antes(
    ceiba: Ceiba, carta: dict[str, UUID], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Lo de antes de la `0029` sale igual, así que nadie vuelve a leer por el despliegue."""
    (ana,) = await ceiba.comensales(1)
    ids = await pide(ceiba, ana, carta, *PEDIDOS)
    await _sin_hora(ceiba, ids)
    assert await _versiones(ceiba, ana) == await _versiones_por_id(ceiba, ana, monkeypatch)
    await ceiba.confirma(ana)
    assert await _versiones(ceiba, ana) == await _versiones_por_id(ceiba, ana, monkeypatch)


# ---------------------------------------------------------------------------
# Ayudantes
# ---------------------------------------------------------------------------


async def _horas(c: Ceiba) -> dict[UUID, Any]:
    """La hora guardada de cada ítem de la mesa, en el orden en que nacieron."""
    filas = await c.sesion.execute(
        text(
            "SELECT i.id, i.agregado_en FROM item_orden i JOIN orden_personal o ON o.id = i.orden_id "
            "JOIN sesion_grupal g ON g.id = o.sesion_id WHERE g.mesa_id = :m ORDER BY i.id DESC"
        ),
        {"m": c.mesa_id},
    )
    return {fila[0]: fila[1] for fila in filas.all()}


async def _sin_hora(c: Ceiba, ids: list[str]) -> None:
    """Como quedan los de antes de la migración."""
    await c.sesion.execute(
        text("UPDATE item_orden SET agregado_en = NULL WHERE id = ANY(CAST(:ids AS uuid[]))"),
        {"ids": [UUID(i) for i in ids]},
    )
    await c.sesion.commit()


async def _en_la_carta(c: Ceiba, carta: dict[str, UUID], *platillos: str, sql: str) -> None:
    await c.sesion.execute(
        text(f"UPDATE platillo SET {sql} WHERE id = ANY(CAST(:ids AS uuid[]))"),
        {"ids": [carta[n] for n in platillos]},
    )
    await c.sesion.commit()
