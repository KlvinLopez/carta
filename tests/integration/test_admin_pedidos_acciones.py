"""T-3.7 · adenda de la ronda de la maestra (B4): las acciones del panel del dueño con datos reales.

- **B4.1** Cada ruta de acción de `/admin/restaurantes/{rid}/pedidos` se ejecuta sobre la mesa 7
  de La Ceiba (fixture `ceiba` de `tests/op_mesa_pruebas.py`) con lo que esa acción necesita, y se
  comprueba **su** efecto en la base y que el autor que queda es el usuario del dueño (donde la
  fila guarda autor: las comandas y llamadas sólo guardan personal, pregunta abierta en 04 §11).
  La lista es cerrada: falla si una ruta de acción del panel no tiene su escenario.
- **B4.2** El dueño de **otro** restaurante, con su token y su propio `rid`, y los ids reales de
  La Ceiba: el 404 de siempre en cada acción y en el detalle, y nada cambia. Y dentro del mismo
  restaurante, la sesión de una mesa con la `mesa_id` de otra: 404.
- **B4.3** El candado de `servir` y de `atender_llamada` (además de `atender`): dueño dado de baja
  o degradado a `gerente` mientras espera, 404 y nada hecho.
- **B4.5** `GET …/comandas` con `If-None-Match`: 304; tras una llamada nueva, otro `ETag`.
"""

from __future__ import annotations

import re
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import pytest
from httpx import Response
from sqlalchemy import select, text

from app.core.errores import ErrorCarta
from app.db.models import (
    Comanda,
    ItemOrden,
    LlamadaMesero,
    LlaveMesa,
    MarcaCiclo,
    Mesa,
    MiembroSesion,
    Restaurante,
    SesionGrupal,
    SolicitudEntrada,
    Usuario,
)
from app.services import comanda as servicio_comanda
from tests.auth_pruebas import cabecera_de
from tests.conftest import Fabrica
from tests.fabricas import crear_solicitud
from tests.integration.test_auth_admin import rutas_api
from tests.invitado_pruebas import P, con_token
from tests.op_mesa_pruebas import Ceiba, ceiba

__all__ = ["ceiba"]

A = "/api/v1/admin"
SIN_CACHE = "private, no-store"


@dataclass
class Dueno:
    ceiba: Ceiba
    usuario_id: UUID
    cabecera: dict[str, str]

    @property
    def rid(self) -> UUID:
        return self.ceiba.restaurante.id

    async def accion(self, ruta: str, cuerpo: dict[str, Any] | None = None) -> Response:
        return await self.ceiba.cliente.post(
            f"{A}/restaurantes/{self.rid}/pedidos{ruta}", headers=self.cabecera, json=cuerpo
        )

    async def en_mesa(self, accion: str, token: str, **extra: Any) -> Response:
        cuerpo = {"sesion_id": self.ceiba.sesion_id(token), **extra}
        return await self.accion(f"/mesas/{self.ceiba.mesa_id}/{accion}", cuerpo)

    async def en_miembro(self, accion: str, token: str, **extra: Any) -> Response:
        cuerpo = {"sesion_id": self.ceiba.sesion_id(token), **extra}
        return await self.accion(f"/miembros/{self.ceiba.miembro(token)}/{accion}", cuerpo)


async def _dueno_de(ceiba: Ceiba, fabrica_operador: Fabrica, restaurante: Restaurante) -> Dueno:
    operador = await fabrica_operador(restaurante)
    usuario = await ceiba.sesion.get(Usuario, operador.usuario_id)
    assert usuario is not None
    return Dueno(ceiba, usuario.id, cabecera_de(usuario.firebase_uid))


@pytest.fixture
async def dueno(ceiba: Ceiba, fabrica_operador: Fabrica) -> Dueno:
    return await _dueno_de(ceiba, fabrica_operador, ceiba.restaurante)


def _ok(respuesta: Response) -> dict[str, Any]:
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.headers["cache-control"] == SIN_CACHE  # C6
    cuerpo: dict[str, Any] = respuesta.json()
    return cuerpo


async def _grupal(d: Dueno, token: str) -> SesionGrupal:
    fila = await d.ceiba.sesion.get(
        SesionGrupal, UUID(d.ceiba.sesion_id(token)), populate_existing=True
    )
    assert fila is not None
    return fila


async def _miembro(d: Dueno, token: str) -> MiembroSesion:
    fila = await d.ceiba.sesion.get(
        MiembroSesion, UUID(d.ceiba.miembro(token)), populate_existing=True
    )
    assert fila is not None
    return fila


async def _marca_del_dueno(d: Dueno, token: str, paso: str) -> None:
    """El paso quedó en `marca_ciclo` a nombre del usuario del dueño (autor `operador`)."""
    filas = (
        await d.ceiba.sesion.scalars(
            select(MarcaCiclo).where(
                MarcaCiclo.sesion_id == UUID(d.ceiba.sesion_id(token)), MarcaCiclo.paso == paso
            )
        )
    ).all()
    assert [(m.autor, m.autor_usuario_id) for m in filas] == [("operador", d.usuario_id)], paso


async def _comanda_de(d: Dueno) -> Comanda:
    fila = await d.ceiba.sesion.scalar(
        select(Comanda)
        .where(Comanda.mesa_id == d.ceiba.mesa_id)
        .order_by(Comanda.secuencia.desc())
        .execution_options(populate_existing=True)
    )
    assert fila is not None
    return fila


async def _pagada(d: Dueno) -> str:
    """Una mesa `pagada`: ronda servida, cuenta cerrada y pago validado por la dueña."""
    token = await d.ceiba.comensal()
    await d.ceiba.ronda([token], cocina="servida")
    _ok(await d.en_mesa("cuentas/cerrar", token))
    _ok(await d.en_miembro("pago/validar", token))
    return token


# ---------------------------------------------------------------------------
# B4.1 · cada acción, su efecto
# ---------------------------------------------------------------------------


async def _atender(d: Dueno) -> None:
    token = await d.ceiba.comensal()
    await d.ceiba.ronda([token])
    comanda = await _comanda_de(d)
    _ok(await d.accion(f"/comandas/{comanda.id}/atender"))
    assert (await _comanda_de(d)).estado.value == "atendida"


async def _servir(d: Dueno) -> None:
    token = await d.ceiba.comensal()
    await d.ceiba.ronda([token])
    comanda = await _comanda_de(d)
    _ok(await d.accion(f"/comandas/{comanda.id}/servir"))
    assert (await _comanda_de(d)).estado.value == "servida"


async def _atender_llamada(d: Dueno) -> None:
    token = await d.ceiba.comensal()
    llamada = await d.ceiba.cliente.post(f"{P}/llamar-mesero", headers=con_token(token))
    assert llamada.status_code in {200, 201}, llamada.text
    lid = await d.ceiba.sesion.scalar(
        select(LlamadaMesero.id).where(LlamadaMesero.mesa_id == d.ceiba.mesa_id)
    )
    _ok(await d.accion(f"/llamadas/{lid}/atender"))
    fila = await d.ceiba.sesion.get(LlamadaMesero, lid, populate_existing=True)
    assert fila is not None and fila.atendida_en is not None


async def _cerrar_cuentas(d: Dueno) -> None:
    token = await d.ceiba.comensal()
    await d.ceiba.ronda([token], cocina="servida")
    _ok(await d.en_mesa("cuentas/cerrar", token))
    assert (await _grupal(d, token)).estado == "cuenta_cerrada"
    assert (await _miembro(d, token)).cuenta_cerrada_por_usuario_id == d.usuario_id
    await _marca_del_dueno(d, token, "cuenta_cerrada_mesa")


async def _limpia(d: Dueno) -> None:
    token = await _pagada(d)
    _ok(await d.en_mesa("limpia", token))
    grupal = await _grupal(d, token)
    assert (grupal.estado, grupal.cerrada_por_usuario_id) == ("cerrada", d.usuario_id)
    assert not grupal.liberada_sin_pago
    await _marca_del_dueno(d, token, "mesa_limpia")


async def _reabrir_mesa(d: Dueno) -> None:
    token = await d.ceiba.comensal()
    await d.ceiba.ronda([token], cocina="servida")
    _ok(await d.en_mesa("cuentas/cerrar", token))
    _ok(await d.en_mesa("reabrir", token))
    assert (await _grupal(d, token)).estado not in {"cuenta_cerrada", "pagada", "cerrada"}
    await _marca_del_dueno(d, token, "mesa_reabierta")


async def _liberar(d: Dueno) -> None:
    token = await d.ceiba.comensal()
    await d.ceiba.ronda([token], cocina="servida")
    sin_permiso = await d.en_mesa("liberar", token, con_cargos=False)
    assert sin_permiso.status_code == 409, sin_permiso.text
    assert (await _grupal(d, token)).estado not in {"cerrada", "cancelada"}
    _ok(await d.en_mesa("liberar", token, con_cargos=True))
    grupal = await _grupal(d, token)
    assert (grupal.estado, grupal.liberada_sin_pago) == ("cerrada", True)
    assert grupal.cerrada_por_usuario_id == d.usuario_id
    await _marca_del_dueno(d, token, "liberada_con_cargos")


async def _todo_bien(d: Dueno) -> None:
    token = await d.ceiba.comensal()
    _ok(await d.en_mesa("todo-bien", token))
    await _marca_del_dueno(d, token, "todo_bien")
    assert not (await _grupal(d, token)).entrada_cerrada


async def _mandar_ronda(d: Dueno) -> None:
    lista, armando = await d.ceiba.comensales(2)
    await d.ceiba.agrega(lista)
    await d.ceiba.agrega(armando)
    confirmado = await d.ceiba.confirma(lista)
    assert confirmado.status_code == 200, confirmado.text
    assert (
        await d.ceiba.sesion.scalar(select(Comanda.id).where(Comanda.mesa_id == d.ceiba.mesa_id))
        is None
    )
    _ok(await d.en_mesa("mandar-ronda", lista))
    comanda = await _comanda_de(d)
    assert comanda.estado.value == "abierta"


async def _entrada(d: Dueno) -> None:
    token = await d.ceiba.comensal()
    _ok(await d.en_mesa("entrada", token, cerrada=True))
    assert (await _grupal(d, token)).entrada_cerrada
    await _marca_del_dueno(d, token, "entrada_cerrada")


async def _solicitud(d: Dueno) -> tuple[str, UUID]:
    """Desde T-4.22 `entrar` ya no crea solicitudes (A14): la crea la fábrica, como la dejaba
    un escaneo con la entrada cerrada (lo que sigue vivo hasta T-4.26)."""
    token = await d.ceiba.comensal()
    _ok(await d.en_mesa("entrada", token, cerrada=True))
    solicitud = await crear_solicitud(
        d.ceiba.sesion,
        d.ceiba.mesa_id,
        d.rid,
        sesion_id=UUID(d.ceiba.sesion_id(token)),
        alias="Mateo",
    )
    return token, solicitud.id


async def _resolver(d: Dueno, accion: str, estado: str, paso: str) -> None:
    token, sid = await _solicitud(d)
    _ok(await d.accion(f"/solicitudes/{sid}/{accion}"))
    fila = await d.ceiba.sesion.get(SolicitudEntrada, sid, populate_existing=True)
    assert fila is not None
    assert (fila.estado, fila.resuelta_por_usuario_id) == (estado, d.usuario_id)
    await _marca_del_dueno(d, token, paso)


async def _aprobar(d: Dueno) -> None:
    await _resolver(d, "aprobar", "aprobada", "solicitud_aprobada")


async def _rechazar(d: Dueno) -> None:
    await _resolver(d, "rechazar", "rechazada", "solicitud_rechazada")


async def _cerrar_cuenta(d: Dueno) -> None:
    token = await d.ceiba.comensal()
    _ok(await d.en_miembro("cuenta/cerrar", token))
    miembro = await _miembro(d, token)
    assert (miembro.estado, miembro.cuenta_cerrada_por_usuario_id) == (
        "cuenta_cerrada",
        d.usuario_id,
    )
    await _marca_del_dueno(d, token, "cuenta_cerrada_comensal")


async def _reabrir_cuenta(d: Dueno) -> None:
    token, otro = await d.ceiba.comensales(2)
    _ok(await d.en_miembro("cuenta/cerrar", token))
    _ok(await d.en_miembro("cuenta/reabrir", token))
    miembro = await _miembro(d, token)
    assert miembro.estado != "cuenta_cerrada" and miembro.cuenta_cerrada_en is None
    await _marca_del_dueno(d, token, "cuenta_reabierta_comensal")
    del otro


async def _validar_pago(d: Dueno) -> None:
    token = await d.ceiba.comensal()
    await d.ceiba.ronda([token], cocina="servida")
    _ok(await d.en_miembro("cuenta/cerrar", token))
    _ok(await d.en_miembro("pago/validar", token))
    miembro = await _miembro(d, token)
    assert (miembro.estado, miembro.pago_validado_por_usuario_id) == ("pagada", d.usuario_id)
    assert miembro.pago_validado_por_personal_id is None


async def _quitar(d: Dueno) -> None:
    queda, sale = await d.ceiba.comensales(2)
    _ok(await d.en_miembro("quitar", sale))
    assert (await _miembro(d, sale)).estado == "retirado"
    assert (await _miembro(d, queda)).estado != "retirado"
    await _marca_del_dueno(d, sale, "comensal_retirado")


async def _flotante(d: Dueno) -> None:
    token, otro = await d.ceiba.comensales(2)
    await d.ceiba.ronda([token, otro], cocina="servida")
    _ok(await d.en_miembro("flotante", token))
    assert (await _miembro(d, token)).estado == "flotante"
    await _marca_del_dueno(d, token, "comensal_flotante")


async def _pasar_cuenta(d: Dueno) -> None:
    origen, destino = await d.ceiba.comensales(2)
    await d.ceiba.ronda([origen, destino], cocina="servida")
    _ok(await d.en_miembro("pasar-cuenta", origen, destino_miembro_id=d.ceiba.miembro(destino)))
    assert (await _miembro(d, origen)).estado == "retirado"
    responden = (
        (
            await d.ceiba.sesion.execute(
                text(
                    "SELECT DISTINCT r.miembro_id FROM reparto_cargo r JOIN item_orden i "
                    "ON i.id = r.item_id JOIN orden_personal o ON o.id = i.orden_id "
                    "WHERE o.miembro_id = :m"
                ),
                {"m": UUID(d.ceiba.miembro(origen))},
            )
        )
        .scalars()
        .all()
    )
    assert responden == [UUID(d.ceiba.miembro(destino))]
    await _marca_del_dueno(d, origen, "cuenta_pasada")


async def _cancelar(d: Dueno) -> None:
    token = await d.ceiba.comensal()
    await d.ceiba.ronda([token])
    (item,) = await d.ceiba.items_de(token)
    item_id = item.id
    _ok(await d.accion(f"/items/{item_id}/cancelar", {"sesion_id": d.ceiba.sesion_id(token)}))
    fila = await d.ceiba.sesion.get(ItemOrden, item_id, populate_existing=True)
    assert fila is not None
    assert (fila.estado, fila.cancelado_por_usuario_id) == ("cancelado_personal", d.usuario_id)
    await _marca_del_dueno(d, token, "item_cancelado")


async def _dar_entrada(d: Dueno) -> None:
    """T-4.23 (AC-42.10): la llave del dueño entra a la mesa y queda a su nombre."""
    respuesta = await d.accion(f"/mesas/{d.ceiba.mesa_id}/dar-entrada", {"sesion_id": None})
    assert respuesta.status_code == 201, respuesta.text
    assert respuesta.headers["cache-control"] == SIN_CACHE
    llave = await d.ceiba.sesion.scalar(
        select(LlaveMesa)
        .where(LlaveMesa.mesa_id == d.ceiba.mesa_id, LlaveMesa.sustituida_en.is_(None))
        .execution_options(populate_existing=True)
    )
    assert llave is not None
    assert (llave.dada_por, llave.usuario_id) == ("operador", d.usuario_id)
    unida = await d.ceiba.cliente.post(
        f"{P}/sesion/entrar",
        json={"codigo_mesa": d.ceiba.codigo, "cifras": respuesta.json()["cifras"]},
    )
    assert unida.status_code == 200, unida.text


async def _regresar(d: Dueno) -> None:
    """T-4.23 (AC-42.20): la dueña libera con «No había nadie» (la marca queda a su nombre) y
    después regresa la mesa."""
    token = await d.ceiba.comensal()
    _ok(await d.en_mesa("liberar", token, motivo="no_habia_nadie"))
    mesa = await d.ceiba.sesion.get(Mesa, d.ceiba.mesa_id, populate_existing=True)
    assert mesa is not None
    assert (mesa.marcada_por_usuario_id, mesa.marcada_por_personal_id) == (d.usuario_id, None)
    regresada = _ok(await d.accion(f"/mesas/{d.ceiba.mesa_id}/regresar"))
    assert regresada["mesa"]["marcada"] is None
    mesa = await d.ceiba.sesion.get(Mesa, d.ceiba.mesa_id, populate_existing=True)
    assert mesa is not None and mesa.marcada_en is None


ESCENARIOS: dict[str, Callable[[Dueno], Awaitable[None]]] = {
    "/comandas/{comanda_id}/atender": _atender,
    "/comandas/{comanda_id}/servir": _servir,
    "/llamadas/{llamada_id}/atender": _atender_llamada,
    "/mesas/{mesa_id}/cuentas/cerrar": _cerrar_cuentas,
    "/mesas/{mesa_id}/limpia": _limpia,
    "/mesas/{mesa_id}/reabrir": _reabrir_mesa,
    "/mesas/{mesa_id}/liberar": _liberar,
    "/mesas/{mesa_id}/todo-bien": _todo_bien,
    "/mesas/{mesa_id}/mandar-ronda": _mandar_ronda,
    "/mesas/{mesa_id}/entrada": _entrada,
    "/solicitudes/{solicitud_id}/aprobar": _aprobar,
    "/solicitudes/{solicitud_id}/rechazar": _rechazar,
    "/miembros/{miembro_id}/cuenta/cerrar": _cerrar_cuenta,
    "/miembros/{miembro_id}/cuenta/reabrir": _reabrir_cuenta,
    "/miembros/{miembro_id}/pago/validar": _validar_pago,
    "/miembros/{miembro_id}/quitar": _quitar,
    "/miembros/{miembro_id}/flotante": _flotante,
    "/miembros/{miembro_id}/pasar-cuenta": _pasar_cuenta,
    "/items/{item_id}/cancelar": _cancelar,
    # T-4.23 (Spec 004): la llave de la mesa y regresar una mesa marcada.
    "/mesas/{mesa_id}/dar-entrada": _dar_entrada,
    "/mesas/{mesa_id}/regresar": _regresar,
}


def _acciones_del_panel() -> set[str]:
    prefijo = f"{A}/restaurantes/{{rid}}/pedidos"
    return {r.removeprefix(prefijo) for r, _, _ in rutas_api() if r.startswith(prefijo)}


def test_cada_accion_del_panel_tiene_su_escenario_con_datos_reales() -> None:
    assert set(ESCENARIOS) == _acciones_del_panel()


@pytest.mark.ac("AC-36.6")
@pytest.mark.parametrize("ruta", sorted(ESCENARIOS))
async def test_cada_accion_del_panel_hace_lo_suyo_a_nombre_del_dueno(
    dueno: Dueno, ruta: str
) -> None:
    await ESCENARIOS[ruta](dueno)


# ---------------------------------------------------------------------------
# B4.2 · ids reales de otro restaurante, con un dueño válido de otro
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-36.6")
async def test_el_dueno_de_otro_restaurante_con_ids_reales_de_la_ceiba_recibe_404(
    dueno: Dueno, fabrica_restaurante: Fabrica, fabrica_operador: Fabrica
) -> None:
    """La dueña de «Otra Fonda», con su token y **su** `rid`, y los ids reales de La Ceiba (mesa,
    sesión, comanda, llamada, miembro, solicitud e ítem): el 404 de siempre en cada acción y en el
    detalle, con la envoltura, y nada cambia en La Ceiba."""
    c = dueno.ceiba
    otro = await c.comensal()
    await c.ronda([otro])
    llamada = await c.cliente.post(f"{P}/llamar-mesero", headers=con_token(otro))
    assert llamada.status_code in {200, 201}
    token, sid = await _solicitud(dueno)
    ids = {
        "mesa_id": str(c.mesa_id),
        "comanda_id": str((await _comanda_de(dueno)).id),
        "llamada_id": str(
            await c.sesion.scalar(
                select(LlamadaMesero.id).where(LlamadaMesero.mesa_id == c.mesa_id)
            )
        ),
        "miembro_id": c.miembro(otro),
        "solicitud_id": str(sid),
        "item_id": str((await c.items_de(otro))[0].id),
    }
    sesion_id = c.sesion_id(token)
    ajena = await fabrica_restaurante(nombre="Otra Fonda")
    intrusa = await _dueno_de(c, fabrica_operador, ajena)
    base = f"{A}/restaurantes/{ajena.id}"
    antes = await c.sesion.scalar(text("SELECT count(*) FROM marca_ciclo"))
    for ruta in sorted(ESCENARIOS):
        url = base + "/pedidos" + re.sub(r"\{(\w+)\}", lambda m: ids[m.group(1)], ruta)
        cuerpo: dict[str, Any] | None = None if "solicitudes" in ruta else {"sesion_id": sesion_id}
        if cuerpo is not None and ruta.endswith("/entrada"):
            cuerpo["cerrada"] = False
        if cuerpo is not None and ruta.endswith("/liberar"):
            cuerpo["con_cargos"] = True
        if cuerpo is not None and ruta.endswith("/pasar-cuenta"):
            cuerpo["destino_miembro_id"] = c.miembro(token)
        respuesta = await c.cliente.post(url, headers=intrusa.cabecera, json=cuerpo)
        assert respuesta.status_code == 404, (ruta, respuesta.text)
        error = respuesta.json()["error"]
        # La envoltura de siempre; cada servicio nombra lo que no encontró (como en `/op`).
        assert set(error) == {"codigo", "mensaje", "detalles", "request_id"}, ruta
        assert re.fullmatch(r"[A-Z_]+_NO_ENCONTRAD[OA]", error["codigo"]), (ruta, error)
    detalle = await c.cliente.get(f"{base}/mesas-vivo/{c.mesa_id}", headers=intrusa.cabecera)
    assert detalle.status_code == 404
    assert await c.sesion.scalar(text("SELECT count(*) FROM marca_ciclo")) == antes
    assert (await _comanda_de(dueno)).estado.value == "abierta"
    fila = await c.sesion.get(SolicitudEntrada, sid, populate_existing=True)
    assert fila is not None and fila.estado == "pendiente"
    assert (await _grupal(dueno, token)).entrada_cerrada


async def test_la_sesion_de_una_mesa_con_la_mesa_id_de_otra_es_404(
    dueno: Dueno, fabrica_mesa: Fabrica
) -> None:
    """Dentro del mismo restaurante: «mesa limpia» con la sesión pagada de la mesa 7 y la
    `mesa_id` de la 8 (sin `_de_esta_mesa` se limpiaría la 7): 404 y la 7 sigue pagada."""
    token = await _pagada(dueno)
    otra = await fabrica_mesa(dueno.ceiba.restaurante, numero=8)
    for accion in ("limpia", "todo-bien", "reabrir"):
        respuesta = await dueno.accion(
            f"/mesas/{otra.id}/{accion}", {"sesion_id": dueno.ceiba.sesion_id(token)}
        )
        assert respuesta.status_code == 404, (accion, respuesta.text)
    assert (await _grupal(dueno, token)).estado == "pagada"


# ---------------------------------------------------------------------------
# B4.3 · el candado de servir y de atender una llamada
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("cambio", ["activo = false", "rol = 'gerente'"], ids=["baja", "gerente"])
@pytest.mark.parametrize("metodo", ["atender", "servir", "atender_llamada"])
async def test_el_candado_de_comandas_y_llamadas_revalida_al_dueno(
    dueno: Dueno, cambio: str, metodo: str
) -> None:
    c = dueno.ceiba
    token = await c.comensal()
    await c.ronda([token])
    llamada = await c.cliente.post(f"{P}/llamar-mesero", headers=con_token(token))
    assert llamada.status_code in {200, 201}
    comanda_id = (await _comanda_de(dueno)).id
    llamada_id = await c.sesion.scalar(
        select(LlamadaMesero.id).where(LlamadaMesero.mesa_id == c.mesa_id)
    )
    assert llamada_id is not None
    rid, uid = dueno.rid, dueno.usuario_id
    await c.sesion.execute(
        text(f"UPDATE operador_restaurante SET {cambio} WHERE usuario_id = :u"), {"u": uid}
    )
    await c.sesion.commit()
    objetivo = llamada_id if metodo == "atender_llamada" else comanda_id
    with pytest.raises(ErrorCarta) as error:
        await getattr(servicio_comanda, metodo)(c.sesion, rid, objetivo, None, usuario_id=uid)
    assert error.value.http == 404
    await c.sesion.rollback()
    fila = await c.sesion.get(Comanda, comanda_id, populate_existing=True)
    assert fila is not None and fila.estado.value == "abierta"
    hecha = await c.sesion.get(LlamadaMesero, llamada_id, populate_existing=True)
    assert hecha is not None and hecha.atendida_en is None


# ---------------------------------------------------------------------------
# B4.5 · `GET …/comandas` con `ETag`
# ---------------------------------------------------------------------------


async def test_las_comandas_del_panel_responden_304_y_cambian_con_una_llamada(
    dueno: Dueno,
) -> None:
    c = dueno.ceiba
    token = await c.comensal()
    url = f"{A}/restaurantes/{dueno.rid}/comandas"
    primera = await c.cliente.get(url, headers=dueno.cabecera)
    assert primera.status_code == 200
    etag = primera.headers["etag"]
    igual = await c.cliente.get(url, headers={**dueno.cabecera, "If-None-Match": etag})
    assert igual.status_code == 304
    assert (igual.headers["etag"], igual.headers["cache-control"]) == (etag, SIN_CACHE)
    llamada = await c.cliente.post(f"{P}/llamar-mesero", headers=con_token(token))
    assert llamada.status_code in {200, 201}
    nueva = await c.cliente.get(url, headers={**dueno.cabecera, "If-None-Match": etag})
    assert nueva.status_code == 200
    assert nueva.headers["etag"] != etag
    assert len(nueva.json()["llamadas"]) == 1
