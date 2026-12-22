"""T-4.31 · el pago se valida sobre el total que la persona vio (AC-29.16, registro B5).

Las dos rutas de «validar el pago» (`/op` y la del panel del dueño) reciben `total_visto_centavos` y
el servicio lo compara, **bajo el candado de la sesión**, con la misma función que arma la cuenta que
se enseña. Si no es el mismo, 409 `TOTAL_CAMBIADO` y no se escribe nada. Sin el campo se valida como
antes (una versión, ADR-016) y el registro cuenta la petición.

El total de una cuenta cerrada cambia por tres caminos: el comensal cambia su propina, se cancela un
platillo o se le pasa la cuenta de otro (en los dos últimos la cuenta se reabre y se vuelve a cerrar
mientras la hoja de confirmación sigue abierta en el teléfono de quien valida).
"""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any
from uuid import UUID

import pytest
from httpx import Response
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.errores import ErrorCarta
from app.core.registro import CAMPOS_EXTRA
from app.db.models import RepartoCargo
from app.schemas.ciclo import TOTAL_MAXIMO_CENTAVOS
from app.services import ciclo
from tests.comanda_pruebas import MesaReal, mesa_confirmada
from tests.integration.test_admin_pedidos_acciones import Dueno, dueno
from tests.integration.test_ciclo_concurrencia import (
    Operacion,
    _codigo,
    _con_ronda,
    _en_orden,
    _fila,
    _persona,
)
from tests.integration.test_disparador_avisos import Oyente, oyente
from tests.invitado_pruebas import P, con_token
from tests.op_mesa_pruebas import Ceiba, ceiba, codigo

__all__ = ["ceiba", "dueno", "oyente"]

Validar = Callable[..., Awaitable[Response]]


@pytest.fixture(params=["personal", "dueno"])
def validar(request: pytest.FixtureRequest, ceiba: Ceiba, dueno: Dueno) -> Validar:
    """«Sí, cobré $X» desde el teléfono de Marisol o desde el panel de la dueña."""

    async def desde_el_piso(token: str, **extra: Any) -> Response:
        return await ceiba.en_miembro("pago/validar", token, **extra)

    async def desde_el_panel(token: str, **extra: Any) -> Response:
        return await dueno.en_miembro("pago/validar", token, **extra)

    return desde_el_piso if request.param == "personal" else desde_el_panel


async def _propina(c: Ceiba, token: str, centavos: int) -> None:
    respuesta = await c.cliente.put(
        f"{P}/cuenta/propina", headers=con_token(token), json={"propina_centavos": centavos}
    )
    assert respuesta.status_code == 200, respuesta.text


async def _cierra(c: Ceiba, token: str, propina: int | None = None) -> None:
    respuesta = await c.cliente.post(
        f"{P}/cuenta/cerrar", headers=con_token(token), json={"propina_centavos": propina}
    )
    assert respuesta.status_code == 200, respuesta.text


async def _visto(c: Ceiba, token: str) -> int:
    """El total a cobrar de ese comensal en el detalle de la mesa, que es lo que enseña la hoja."""
    (cuenta,) = [
        m["cuenta"] for m in (await c.detalle())["miembros"] if m["id"] == c.miembro(token)
    ]
    return int(cuenta["total_a_cobrar_centavos"])


async def _estado(c: Ceiba, token: str) -> str:
    (cuenta,) = [
        m["cuenta"] for m in (await c.detalle())["miembros"] if m["id"] == c.miembro(token)
    ]
    return str(cuenta["estado"])


TABLAS = (
    ("sesion_grupal", "id = :s"),
    ("miembro_sesion", "sesion_id = :s"),
    ("marca_ciclo", "sesion_id = :s"),
    ("orden_personal", "sesion_id = :s"),
    ("comanda", "sesion_id = :s"),
    ("reparto_cargo", "sesion_id = :s"),
    ("item_orden", "orden_id IN (SELECT id FROM orden_personal WHERE sesion_id = :s)"),
)


async def _foto(c: Ceiba, token: str) -> dict[str, list[Any]]:
    """Cada fila de la mesa con su `xmin` (la transacción que la escribió): si algo se escribió,
    aunque fuera con los mismos valores, la foto cambia."""
    foto = {}
    for tabla, donde in TABLAS:
        filas = await c.sesion.execute(
            text(f"SELECT t.xmin::text, to_jsonb(t) FROM {tabla} t WHERE {donde} ORDER BY t.id"),
            {"s": UUID(c.sesion_id(token))},
        )
        foto[tabla] = [tuple(f) for f in filas.all()]
    return foto


async def _etags(c: Ceiba, token: str) -> tuple[str, str, str]:
    """Lo que leen el piso, la línea del comensal y su cuenta: si cambia, alguien relee."""
    cuenta = await c.cliente.get(f"{P}/cuenta", headers=con_token(token))
    assert cuenta.status_code == 200, cuenta.text
    return await c.etag_mesas(), await c.etag_comensal(token), cuenta.headers["etag"]


# ---------------------------------------------------------------------------
# El mismo total valida
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-29.16")
@pytest.mark.parametrize("propina", [None, 0, 4800])
async def test_con_el_total_que_se_ve_el_pago_queda_validado(
    ceiba: Ceiba, validar: Validar, propina: int | None
) -> None:
    beto = await ceiba.comensal()
    await ceiba.ronda([beto], cocina="servida")
    await _cierra(ceiba, beto, propina)
    visto = await _visto(ceiba, beto)
    respuesta = await validar(beto, total_visto_centavos=visto)
    assert respuesta.status_code == 200, respuesta.text
    assert await _estado(ceiba, beto) == "pagada"


@pytest.mark.ac("AC-29.16")
async def test_un_cargo_repartido_se_compara_con_la_parte_que_se_ve(
    ceiba: Ceiba, validar: Validar
) -> None:
    """El total sale del reparto en centavos (el resto del redondeo va por posición), no de sumar
    los subtotales: una segunda fórmula del total fallaría aquí para los dos."""
    await ceiba.sesion.execute(
        text("UPDATE platillo SET precio = 33.33 WHERE id = :p"), {"p": ceiba.platillo_id}
    )
    await ceiba.sesion.commit()
    ana, beto = await ceiba.comensales(2)
    await ceiba.ronda([ana, beto], cocina="servida")
    (plato,) = await ceiba.items_de(ana)
    await ceiba.sesion.execute(
        text("UPDATE reparto_cargo SET parte_pb = 5000 WHERE item_id = :i"), {"i": plato.id}
    )
    ceiba.sesion.add(
        RepartoCargo(
            item_id=plato.id,
            sesion_id=UUID(ceiba.sesion_id(ana)),
            miembro_id=UUID(ceiba.miembro(beto)),
            parte_pb=5000,
            posicion=2,  # la de Ana es la 1: con dos iguales, el resto iría según el id
        )
    )
    await ceiba.sesion.commit()
    for token in (ana, beto):
        await _cierra(ceiba, token, 1000)
    vistos = [await _visto(ceiba, t) for t in (ana, beto)]
    assert vistos == [1666 + 1000, 3333 + 1667 + 1000]
    for token, visto in zip((ana, beto), vistos, strict=True):
        respuesta = await validar(token, total_visto_centavos=visto)
        assert respuesta.status_code == 200, respuesta.text


# ---------------------------------------------------------------------------
# Otro total no valida nada
# ---------------------------------------------------------------------------


async def _sube_la_propina(c: Ceiba, beto: str) -> None:
    await _propina(c, beto, 7200)


async def _baja_la_propina(c: Ceiba, beto: str) -> None:
    await _propina(c, beto, 0)


async def _cancela_un_platillo(c: Ceiba, beto: str) -> None:
    """Ernesto reabre la cuenta, Marisol cancela un platillo y la vuelven a cerrar."""
    plato = (await c.items_de(beto))[0]
    assert (await c.en_miembro("cuenta/reabrir", beto, quien=c.ernesto)).status_code == 200
    cancelado = await c.accion(f"/items/{plato.id}/cancelar", {"sesion_id": c.sesion_id(beto)})
    assert cancelado.status_code == 200, cancelado.text
    assert (await c.en_miembro("cuenta/cerrar", beto)).status_code == 200


async def _le_pasan_la_cuenta_de_ana(c: Ceiba, beto: str) -> None:
    ana = next(m["id"] for m in (await c.detalle())["miembros"] if m["id"] != c.miembro(beto))
    assert (await c.en_miembro("cuenta/reabrir", beto, quien=c.ernesto)).status_code == 200
    pasada = await c.accion(
        f"/miembros/{ana}/pasar-cuenta",
        {"sesion_id": c.sesion_id(beto), "destino_miembro_id": c.miembro(beto)},
    )
    assert pasada.status_code == 200, pasada.text
    assert (await c.en_miembro("cuenta/cerrar", beto)).status_code == 200


CAMBIOS = {
    "sube la propina": _sube_la_propina,
    "baja la propina": _baja_la_propina,
    "se cancela un platillo": _cancela_un_platillo,
    "le pasan la cuenta de otro": _le_pasan_la_cuenta_de_ana,
}


@pytest.mark.ac("AC-29.16")
@pytest.mark.parametrize("cambio", CAMBIOS, ids=list(CAMBIOS))
async def test_con_el_total_viejo_409_y_no_se_escribe_nada(
    ceiba: Ceiba, validar: Validar, cambio: str
) -> None:
    """Marisol tiene la hoja abierta con un total; la cuenta de Beto cambia; Marisol toca «Sí,
    cobré»: la cuenta sigue por pagar, sin marca, sin última acción y sin que nadie tenga que
    releer. Con el total nuevo, el pago se valida."""
    ana, beto = await ceiba.comensales(2)
    for token in (ana, beto, beto):  # Beto pide dos: cancelar uno no lo deja sin consumo
        await ceiba.agrega(token)
    for token in (ana, beto):
        assert (await ceiba.confirma(token)).status_code == 200
    await _cierra(ceiba, beto, 4800)
    viejo = await _visto(ceiba, beto)
    await CAMBIOS[cambio](ceiba, beto)
    nuevo = await _visto(ceiba, beto)
    assert nuevo != viejo
    foto, etags = await _foto(ceiba, beto), await _etags(ceiba, beto)

    respuesta = await validar(beto, total_visto_centavos=viejo)
    assert codigo(respuesta) == (409, "TOTAL_CAMBIADO")
    assert await _foto(ceiba, beto) == foto
    assert await _etags(ceiba, beto) == etags
    assert await _estado(ceiba, beto) == "cuenta_cerrada"

    respuesta = await validar(beto, total_visto_centavos=nuevo)
    assert respuesta.status_code == 200, respuesta.text
    assert await _estado(ceiba, beto) == "pagada"
    assert await _foto(ceiba, beto) != foto  # la foto sí ve una escritura


@pytest.mark.ac("AC-29.16")
@pytest.mark.parametrize("de_mas", [-1, 1])
async def test_un_centavo_de_diferencia_ya_es_otro_total(
    ceiba: Ceiba, validar: Validar, de_mas: int
) -> None:
    beto = await ceiba.comensal()
    await ceiba.ronda([beto], cocina="servida")
    await _cierra(ceiba, beto, 4800)
    visto = await _visto(ceiba, beto)
    respuesta = await validar(beto, total_visto_centavos=visto + de_mas)
    assert codigo(respuesta) == (409, "TOTAL_CAMBIADO")


@pytest.mark.ac("AC-29.16")
async def test_un_total_visto_de_cero_tambien_se_compara(ceiba: Ceiba, validar: Validar) -> None:
    """`0` es un total (nadie pidió nada, o todo se canceló), no «sin el campo»."""
    beto = await ceiba.comensal()
    await ceiba.ronda([beto], cocina="servida")
    await _cierra(ceiba, beto, 4800)
    assert codigo(await validar(beto, total_visto_centavos=0)) == (409, "TOTAL_CAMBIADO")


@pytest.mark.ac("AC-29.16")
async def test_la_cuenta_abierta_y_el_pago_ya_validado_ganan_sobre_el_total(
    ceiba: Ceiba, validar: Validar
) -> None:
    """Con el total viejo y la cuenta reabierta, lo que hay que decir es que está abierta; con el
    pago ya validado, que ya se validó: «el total cambió» mandaría a cobrar otra vez."""
    beto = await ceiba.comensal()
    await ceiba.ronda([beto], cocina="servida")
    assert codigo(await validar(beto, total_visto_centavos=1)) == (409, "CUENTA_ABIERTA")
    await _cierra(ceiba, beto, 4800)
    visto = await _visto(ceiba, beto)
    assert (await validar(beto, total_visto_centavos=visto)).status_code == 200
    assert codigo(await validar(beto, total_visto_centavos=1)) == (409, "PAGO_YA_VALIDADO")


@pytest.mark.parametrize("malo", ["52800", 528.0, 528.5, True, -1, TOTAL_MAXIMO_CENTAVOS + 1])
async def test_el_total_visto_es_un_entero_de_centavos_en_rango(
    ceiba: Ceiba, validar: Validar, malo: Any
) -> None:
    beto = await ceiba.comensal()
    await ceiba.ronda([beto], cocina="servida")
    await _cierra(ceiba, beto)
    respuesta = await validar(beto, total_visto_centavos=malo)
    assert respuesta.status_code == 422, respuesta.text
    assert await _estado(ceiba, beto) == "cuenta_cerrada"
    # El tope sí es un total que se puede ver: se compara, no se rechaza por su forma.
    respuesta = await validar(beto, total_visto_centavos=TOTAL_MAXIMO_CENTAVOS)
    assert codigo(respuesta) == (409, "TOTAL_CAMBIADO")


# ---------------------------------------------------------------------------
# Sin el campo: como antes, y el registro lo cuenta (ADR-016)
# ---------------------------------------------------------------------------


def _sin_total(caplog: pytest.LogCaptureFixture) -> list[logging.LogRecord]:
    return [r for r in caplog.records if getattr(r, "codigo", None) == "SIN_TOTAL_VISTO"]


@pytest.mark.ac("AC-29.16")
@pytest.mark.parametrize("extra", [{}, {"total_visto_centavos": None}], ids=["falta", "nulo"])
async def test_sin_el_campo_se_valida_como_antes_y_el_registro_lo_cuenta(
    ceiba: Ceiba, validar: Validar, caplog: pytest.LogCaptureFixture, extra: dict[str, Any]
) -> None:
    """Una pestaña abierta con el JS de antes no manda el total: valida, aunque la propina haya
    cambiado. Una línea por petición, sólo con claves de `CAMPOS_EXTRA` y sin nada del comensal."""
    beto = await ceiba.comensal()
    await ceiba.ronda([beto], cocina="servida")
    await _cierra(ceiba, beto, 4800)
    await _propina(ceiba, beto, 7200)
    limpio = vars(logging.LogRecord("", 0, "", 0, "", (), None))
    with caplog.at_level(logging.INFO, logger="carta.ciclo"):
        respuesta = await validar(beto, **extra)
    assert respuesta.status_code == 200, respuesta.text
    assert await _estado(ceiba, beto) == "pagada"
    (linea,) = _sin_total(caplog)
    assert set(vars(linea)) - set(limpio) - {"message", "asctime"} <= set(CAMPOS_EXTRA)
    assert linea.levelno == logging.INFO
    assert linea.__dict__["restaurante_id"] == str(ceiba.restaurante.id)
    for dato in (ceiba.miembro(beto), ceiba.sesion_id(beto), "Marisol"):
        assert dato not in linea.getMessage() + str(vars(linea))


@pytest.mark.ac("AC-29.16")
async def test_con_el_campo_el_registro_no_cuenta_nada(
    ceiba: Ceiba, validar: Validar, caplog: pytest.LogCaptureFixture
) -> None:
    beto = await ceiba.comensal()
    await ceiba.ronda([beto], cocina="servida")
    await _cierra(ceiba, beto, 4800)
    visto = await _visto(ceiba, beto)
    with caplog.at_level(logging.INFO, logger="carta.ciclo"):
        assert (await validar(beto, total_visto_centavos=visto + 1)).status_code == 409
        assert (await validar(beto, total_visto_centavos=visto)).status_code == 200
    assert _sin_total(caplog) == []


@pytest.mark.ac("AC-29.16")
async def test_se_cuenta_tambien_la_peticion_sin_total_que_no_llega_a_validar(
    ceiba: Ceiba, validar: Validar, caplog: pytest.LogCaptureFixture
) -> None:
    """Se cuentan las que **llegan**: es lo que dice si todavía queda alguien con el JS viejo."""
    beto = await ceiba.comensal()
    await ceiba.ronda([beto], cocina="servida")
    with caplog.at_level(logging.INFO, logger="carta.ciclo"):
        assert codigo(await validar(beto)) == (409, "CUENTA_ABIERTA")
    assert len(_sin_total(caplog)) == 1


# ---------------------------------------------------------------------------
# Dos conexiones reales: la comparación es bajo el candado de la sesión
# ---------------------------------------------------------------------------


@pytest.fixture
async def mesa_real(motor_pruebas: AsyncEngine) -> AsyncIterator[MesaReal]:
    async with mesa_confirmada(motor_pruebas) as mesa:
        yield mesa


async def _por_cobrar(mesa: MesaReal, propina: int) -> tuple[Any, int]:
    """Beto con la cuenta cerrada; regresa también el total que se ve."""
    (beto,) = await _con_ronda(mesa, 1)
    async with mesa.fabrica() as s:
        cuenta = await ciclo.cerrar_mi_cuenta(s, beto, propina_centavos=propina)
    return beto, cuenta.total_a_cobrar_centavos


def _validar_con(mesa: MesaReal, beto: Any, autor: Any, visto: int) -> Operacion:
    return lambda s: ciclo.validar_pago(
        s,
        mesa.restaurante_id,
        beto.sesion_id,
        beto.miembro_id,
        autor,
        total_visto_centavos=visto,
    )


async def _como_quedo(mesa: MesaReal, beto: Any) -> tuple[Any, ...]:
    fila = await _fila(
        mesa,
        "SELECT m.estado, m.propina_centavos, m.pago_validado_por_personal_id, "
        "(SELECT count(*) FROM marca_ciclo c WHERE c.sesion_id = m.sesion_id "
        " AND c.paso = 'pago_validado') FROM miembro_sesion m WHERE m.id = :m",
        m=beto.miembro_id,
    )
    return tuple(fila)


@pytest.mark.ac("AC-29.16")
async def test_beto_sube_la_propina_justo_antes_y_el_pago_no_se_valida(
    mesa_real: MesaReal,
) -> None:
    """La validación ya esperaba el candado cuando la propina cambió: compara con lo de después de
    tomarlo. Comparar antes dejaría pagada una cuenta de $552 con $528 cobrados."""
    marisol = await _persona(mesa_real, "Marisol")
    beto, visto = await _por_cobrar(mesa_real, 4800)
    resultados = await _en_orden(
        mesa_real,
        beto.sesion_id,
        lambda s: ciclo.cambiar_mi_propina(s, beto, 7200),
        _validar_con(mesa_real, beto, marisol, visto),
    )
    assert [_codigo(r) for r in resultados] == [None, "TOTAL_CAMBIADO"]
    assert await _como_quedo(mesa_real, beto) == ("cuenta_cerrada", 7200, None, 0)


@pytest.mark.ac("AC-29.16", "AC-37.8")
async def test_marisol_valida_justo_antes_y_la_propina_queda_como_ella_la_vio(
    mesa_real: MesaReal,
) -> None:
    marisol = await _persona(mesa_real, "Marisol")
    beto, visto = await _por_cobrar(mesa_real, 4800)
    resultados = await _en_orden(
        mesa_real,
        beto.sesion_id,
        _validar_con(mesa_real, beto, marisol, visto),
        lambda s: ciclo.cambiar_mi_propina(s, beto, 7200),
    )
    assert [_codigo(r) for r in resultados] == [None, "PAGO_YA_VALIDADO"]
    assert await _como_quedo(mesa_real, beto) == ("pagada", 4800, marisol.personal_id, 1)


@pytest.mark.ac("AC-29.16", "AC-29.8")
@pytest.mark.parametrize("de_la_segunda", [0, 1], ids=["mismo total", "total viejo"])
async def test_dos_validaciones_a_la_vez_dejan_una_y_la_otra_ya_estaba_validada(
    mesa_real: MesaReal, de_la_segunda: int
) -> None:
    marisol, ernesto = await _persona(mesa_real, "Marisol"), await _persona(mesa_real, "Ernesto")
    beto, visto = await _por_cobrar(mesa_real, 4800)
    resultados = await _en_orden(
        mesa_real,
        beto.sesion_id,
        _validar_con(mesa_real, beto, marisol, visto),
        _validar_con(mesa_real, beto, ernesto, visto + de_la_segunda),
    )
    assert [_codigo(r) for r in resultados] == [None, "PAGO_YA_VALIDADO"]
    assert await _como_quedo(mesa_real, beto) == ("pagada", 4800, marisol.personal_id, 1)


@pytest.mark.ac("AC-29.16")
async def test_un_total_cambiado_no_avisa_a_nadie(mesa_real: MesaReal, oyente: Oyente) -> None:
    """Datos confirmados y `LISTEN`: el 409 no manda ningún `NOTIFY`; la validación buena, sí."""
    marisol = await _persona(mesa_real, "Marisol")
    beto, visto = await _por_cobrar(mesa_real, 4800)
    propios = {str(beto.sesion_id), str(mesa_real.restaurante_id)}

    async def avisos() -> set[str]:
        return {canal for canal, carga in await oyente.esperar() if carga in propios}

    await avisos()
    oyente.recibidos.clear()
    async with mesa_real.fabrica() as s:
        with pytest.raises(ErrorCarta) as error:
            await _validar_con(mesa_real, beto, marisol, visto + 1)(s)
    assert (error.value.http, error.value.codigo) == (409, "TOTAL_CAMBIADO")
    assert await avisos() == set()
    async with mesa_real.fabrica() as s:
        await _validar_con(mesa_real, beto, marisol, visto)(s)
    assert await avisos() == {"carta_mesa", "carta_restaurante"}
