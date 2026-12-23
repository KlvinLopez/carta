"""T-3.7 · el dueño opera desde su panel (`/admin/restaurantes/{rid}/...`, US-36, AC-36.6).

Doña Lupe, sin personal, atiende, valida pagos y limpia mesas ella sola por HTTP con su token;
lo que hace queda a su nombre (`*_por_usuario_id`). Un restaurante ajeno da el mismo 404 que una
ruta que no existe (reglas duras 5 y 6), y un operador que no cuenta como dueño
(`permisos.ROLES_DUENO`, decisión de la maestra pendiente de Calvin: sólo `propietario`)
también.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, replace
from typing import Any
from uuid import UUID

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.seguridad import verificar_token_invitado
from app.db.models import (
    Comanda,
    LlamadaMesero,
    MiembroSesion,
    OperadorRestaurante,
    Restaurante,
    RolOperador,
    SesionGrupal,
    Usuario,
)
from app.services import bajas, entrada, permisos
from app.services import comanda as servicio_comanda
from app.services import sesion as servicio_sesion
from tests.auth_pruebas import cabecera_de
from tests.comanda_pruebas import pedir_y_confirmar
from tests.conftest import Fabrica
from tests.integration.test_auth_admin import rutas_api
from tests.invitado_pruebas import con_token, entrar

A = "/api/v1/admin"
SIN_FORMA = "no-es-un-uuid"


@dataclass
class Lupe:
    """El restaurante de Doña Lupe: una mesa, un platillo, ella como dueña y nadie más."""

    cliente: AsyncClient
    sesion: AsyncSession
    restaurante: Restaurante
    mesa_id: UUID
    codigo: str
    platillo_id: UUID
    usuario_id: UUID
    cabecera: dict[str, str]

    @property
    def base(self) -> str:
        return f"{A}/restaurantes/{self.restaurante.id}"

    async def comensal_con_ronda(self) -> str:
        respuesta, token = await entrar(self.cliente, self.codigo)
        assert respuesta.status_code == 200, respuesta.text
        assert token is not None
        await pedir_y_confirmar(self.cliente, token, self.platillo_id)
        return token

    async def pedidos(self, ruta: str, cuerpo: dict[str, Any] | None = None) -> Response:
        return await self.cliente.post(
            f"{self.base}/pedidos{ruta}", headers=self.cabecera, json=cuerpo
        )


@pytest.fixture
async def lupe(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_restaurante: Fabrica,
    fabrica_mesa: Fabrica,
    fabrica_operador: Fabrica,
    fabrica_categoria: Fabrica,
    fabrica_platillo: Fabrica,
) -> Lupe:
    restaurante = await fabrica_restaurante(nombre="Fonda Doña Lupe")
    mesa = await fabrica_mesa(restaurante, numero=3)
    categoria = await fabrica_categoria(restaurante)
    platillo = await fabrica_platillo(restaurante, categoria)
    operador = await fabrica_operador(restaurante)
    usuario = await sesion.get(Usuario, operador.usuario_id)
    assert usuario is not None
    return Lupe(
        cliente=cliente,
        sesion=sesion,
        restaurante=restaurante,
        mesa_id=mesa.id,
        codigo=mesa.codigo_publico,
        platillo_id=platillo.id,
        usuario_id=usuario.id,
        cabecera=cabecera_de(usuario.firebase_uid),
    )


def _sesion_de(token: str) -> str:
    return str(verificar_token_invitado(token).sesion_id)


def _miembro_de(token: str) -> str:
    return str(verificar_token_invitado(token).miembro_id)


def _sin_id(respuesta: Response) -> dict[str, Any]:
    error = dict(respuesta.json()["error"])
    error.pop("request_id", None)
    return error


# ---------------------------------------------------------------------------
# AC-36.6 · Doña Lupe sola
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-36.6")
async def test_dona_lupe_sola_atiende_valida_el_pago_y_limpia_la_mesa(lupe: Lupe) -> None:
    """Dado un restaurante con sólo la dueña, cuando abre su panel, atiende la comanda, la
    sirve, cierra la cuenta, valida el pago y limpia la mesa: todo con su token, y cerrar y
    validar quedan a su nombre (su propina validada es suya, AC-37.7)."""
    token = await lupe.comensal_con_ronda()
    sesion_id, miembro_id = _sesion_de(token), _miembro_de(token)

    vivo = await lupe.cliente.get(f"{lupe.base}/mesas-vivo", headers=lupe.cabecera)
    assert vivo.status_code == 200, vivo.text
    cuerpo = vivo.json()
    assert cuerpo["yo"]["persona"] is None
    assert cuerpo["yo"]["permisos"] == list(permisos.PERMISOS)
    assert [m["numero"] for m in cuerpo["mesas"]] == [3]

    comandas = await lupe.cliente.get(f"{lupe.base}/comandas", headers=lupe.cabecera)
    assert comandas.status_code == 200, comandas.text
    (pendiente,) = comandas.json()["comandas"]
    atendida = await lupe.pedidos(f"/comandas/{pendiente['id']}/atender")
    assert atendida.status_code == 200, atendida.text
    assert atendida.json()["estado"] == "atendida"
    servida = await lupe.pedidos(f"/comandas/{pendiente['id']}/servir")
    assert servida.json()["estado"] == "servida"

    cerrada = await lupe.pedidos(f"/miembros/{miembro_id}/cuenta/cerrar", {"sesion_id": sesion_id})
    assert cerrada.status_code == 200, cerrada.text
    validada = await lupe.pedidos(f"/miembros/{miembro_id}/pago/validar", {"sesion_id": sesion_id})
    assert validada.status_code == 200, validada.text
    assert validada.json()["mesa"]["estado"] == "pagada"

    miembro = await lupe.sesion.get(MiembroSesion, UUID(miembro_id), populate_existing=True)
    assert miembro is not None
    assert miembro.cuenta_cerrada_por_usuario_id == lupe.usuario_id
    assert miembro.pago_validado_por_usuario_id == lupe.usuario_id
    assert miembro.pago_validado_por_personal_id is None

    limpia = await lupe.pedidos(f"/mesas/{lupe.mesa_id}/limpia", {"sesion_id": sesion_id})
    assert limpia.status_code == 200, limpia.text
    grupal = await lupe.sesion.get(SesionGrupal, UUID(sesion_id), populate_existing=True)
    assert grupal is not None
    assert grupal.cerrada_por_usuario_id == lupe.usuario_id
    servicio_sesion.cache_estados.vaciar()
    assert (await lupe.cliente.get("/api/v1/p/sesion", headers=con_token(token))).status_code in {
        401,
        403,
        410,
    }


@pytest.mark.ac("AC-36.6")
async def test_atiende_la_llamada_y_el_detalle_es_el_del_personal(lupe: Lupe) -> None:
    token = await lupe.comensal_con_ronda()
    llamada = await lupe.cliente.post("/api/v1/p/llamar-mesero", headers=con_token(token))
    assert llamada.status_code in {200, 201}, llamada.text
    lista = (await lupe.cliente.get(f"{lupe.base}/comandas", headers=lupe.cabecera)).json()
    (pendiente,) = lista["llamadas"]
    hecha = await lupe.pedidos(f"/llamadas/{pendiente['id']}/atender")
    assert hecha.status_code == 200, hecha.text
    assert hecha.json()["atendida_en"] is not None
    fila = await lupe.sesion.get(LlamadaMesero, UUID(pendiente["id"]), populate_existing=True)
    assert fila is not None and fila.atendida_en is not None

    detalle = await lupe.cliente.get(
        f"{lupe.base}/mesas-vivo/{lupe.mesa_id}", headers=lupe.cabecera
    )
    assert detalle.status_code == 200, detalle.text
    assert detalle.headers["cache-control"] == "private, no-store"
    assert detalle.json()["mesa"]["id"] == str(lupe.mesa_id)


async def test_mesas_vivo_responde_304_con_su_etag_y_cambia_con_el_piso(lupe: Lupe) -> None:
    primera = await lupe.cliente.get(f"{lupe.base}/mesas-vivo", headers=lupe.cabecera)
    etag = primera.headers["etag"]
    otra = await lupe.cliente.get(
        f"{lupe.base}/mesas-vivo", headers={**lupe.cabecera, "If-None-Match": etag}
    )
    assert otra.status_code == 304
    await lupe.comensal_con_ronda()
    nueva = await lupe.cliente.get(
        f"{lupe.base}/mesas-vivo", headers={**lupe.cabecera, "If-None-Match": etag}
    )
    assert nueva.status_code == 200
    assert nueva.headers["etag"] != etag


async def test_la_version_del_dueno_revalida_al_dueno_y_su_restaurante(
    lupe: Lupe, fabrica_operador: Fabrica, fabrica_personal: Fabrica
) -> None:
    """Ronda de la maestra, C3: `version_del_dueno` exige que el usuario sea dueño activo
    (`acceso_revocado`) y que la foto sea de **su** restaurante (`restaurante_inactivo`); dos
    dueños del mismo restaurante ven el mismo cuerpo y la misma versión, que nunca es la de una
    persona del personal."""
    from app.core.seguridad import CredencialPersonal
    from app.services.avisos import SinAcceso

    otro = await fabrica_operador(lupe.restaurante)
    persona = await fabrica_personal(lupe.restaurante)
    foto = await servicio_comanda.leer_foto(lupe.sesion, lupe.restaurante.id)
    rid = lupe.restaurante.id
    propia = servicio_comanda.version_del_dueno(foto, rid, lupe.usuario_id)
    assert propia == servicio_comanda.version_del_dueno(foto, rid, otro.usuario_id)
    credencial = CredencialPersonal(
        personal_id=persona.id,
        restaurante_id=rid,
        emitida_en=persona.sesiones_desde,
        aparato_id=persona.id,
    )
    foto_personal = replace(foto, aparatos=frozenset({persona.id}))
    assert propia != servicio_comanda.version_para(foto_personal, credencial, persona.id)
    with pytest.raises(SinAcceso) as revocado:
        servicio_comanda.version_del_dueno(foto, rid, UUID("00000000-0000-4000-8000-0000000000bb"))
    assert revocado.value.motivo == "acceso_revocado"
    with pytest.raises(SinAcceso) as ajeno:
        servicio_comanda.version_del_dueno(
            foto, UUID("00000000-0000-4000-8000-0000000000cc"), lupe.usuario_id
        )
    assert ajeno.value.motivo == "restaurante_inactivo"


# ---------------------------------------------------------------------------
# Reglas duras 5 y 6 · otro restaurante y otro rol → el 404 de siempre
# ---------------------------------------------------------------------------


def _rutas_del_panel() -> list[tuple[str, str]]:
    prefijo = f"{A}/restaurantes/{{rid}}"
    vistas = []
    for ruta, api, _ in rutas_api():
        resto = ruta.removeprefix(prefijo)
        if ruta.startswith(prefijo) and resto.startswith(
            ("/pedidos/", "/mesas-vivo", "/comandas", "/linea")
        ):
            vistas.extend((metodo, ruta) for metodo in sorted(api.methods))
    return sorted(vistas)


RUTAS_DEL_PANEL = _rutas_del_panel()


def _cuerpo(ruta: str, sesion_id: str) -> dict[str, Any] | None:
    if ruta.endswith("/entrada"):
        return {"sesion_id": sesion_id, "cerrada": True}
    if ruta.endswith("/liberar"):
        return {"sesion_id": sesion_id, "con_cargos": False}
    if ruta.endswith("/pasar-cuenta"):
        return {"sesion_id": sesion_id, "destino_miembro_id": sesion_id}
    if "/pedidos/mesas/" in ruta or "/pedidos/miembros/" in ruta or "/pedidos/items/" in ruta:
        return {"sesion_id": sesion_id}
    return None


async def _ids_reales(lupe: Lupe, token: str) -> dict[str, str]:
    comanda = await lupe.sesion.scalar(select(Comanda).where(Comanda.mesa_id == lupe.mesa_id))
    assert comanda is not None
    llamada = await lupe.cliente.post("/api/v1/p/llamar-mesero", headers=con_token(token))
    assert llamada.status_code in {200, 201}
    llamada_id = await lupe.sesion.scalar(
        select(LlamadaMesero.id).where(LlamadaMesero.mesa_id == lupe.mesa_id)
    )
    item_id = await lupe.sesion.scalar(
        text(
            "SELECT i.id FROM item_orden i JOIN orden_personal o ON o.id = i.orden_id "
            "WHERE o.miembro_id = :m"
        ),
        {"m": _miembro_de(token)},
    )
    return {
        "rid": str(lupe.restaurante.id),
        "mesa_id": str(lupe.mesa_id),
        "comanda_id": str(comanda.id),
        "llamada_id": str(llamada_id),
        "miembro_id": _miembro_de(token),
        "item_id": str(item_id),
    }


@pytest.mark.ac("AC-36.6")
@pytest.mark.parametrize("quien", ["dueño de otro restaurante", "gerente", "carta_ops"])
async def test_quien_no_es_dueno_de_este_restaurante_recibe_el_404_de_siempre(
    lupe: Lupe,
    fabrica_restaurante: Fabrica,
    fabrica_operador: Fabrica,
    quien: str,
) -> None:
    """Con ids **reales** del restaurante de Lupe (su mesa, su comanda, su llamada, su
    comensal): el dueño de otro restaurante, un `gerente` y `carta_ops` de éste reciben en
    **todas** las rutas del panel exactamente el 404 de una ruta que no existe, y nada cambia en
    la base."""
    token = await lupe.comensal_con_ronda()
    ids = await _ids_reales(lupe, token)
    if quien == "dueño de otro restaurante":
        ajeno = await fabrica_restaurante(nombre="Otra Fonda")
        operador = await fabrica_operador(ajeno)
    else:
        operador = await fabrica_operador(lupe.restaurante, rol=RolOperador(quien))
    usuario = await lupe.sesion.get(Usuario, operador.usuario_id)
    assert usuario is not None
    cabecera = cabecera_de(usuario.firebase_uid)
    inexistente = await lupe.cliente.get(f"{A}/no-existe", headers=cabecera)
    assert inexistente.status_code == 404
    esperado = _sin_id(inexistente)
    for metodo, ruta in RUTAS_DEL_PANEL:
        url = re.sub(r"\{(\w+)\}", lambda m: ids[m.group(1)], ruta)
        respuesta = await lupe.cliente.request(
            metodo, url, headers=cabecera, json=_cuerpo(ruta, _sesion_de(token))
        )
        assert respuesta.status_code == 404, (metodo, ruta, respuesta.text)
        assert _sin_id(respuesta) == esperado, (metodo, ruta)
        assert "set-cookie" not in respuesta.headers, (metodo, ruta)
    comanda = await lupe.sesion.get(Comanda, UUID(ids["comanda_id"]), populate_existing=True)
    assert comanda is not None and comanda.estado.value == "abierta"


async def test_admitir_otro_rol_es_cambiar_la_lista_en_un_solo_sitio(
    lupe: Lupe, fabrica_operador: Fabrica, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`permisos.ROLES_DUENO` es el único sitio: con `gerente` en la lista, el gerente lee
    `mesas-vivo`, canjea el pase y actúa como autor (la comprobación tras el candado lo
    admite)."""
    gerente = await fabrica_operador(lupe.restaurante, rol=RolOperador.gerente)
    usuario = await lupe.sesion.get(Usuario, gerente.usuario_id)
    assert usuario is not None
    cabecera = cabecera_de(usuario.firebase_uid)
    url = f"{lupe.base}/mesas-vivo"
    assert (await lupe.cliente.get(url, headers=cabecera)).status_code == 404
    con_gerente = frozenset({RolOperador.propietario, RolOperador.gerente})
    for modulo in (
        "app.services.permisos",
        "app.services.operadores",
        "app.services.entrada",
        "app.services.llaves",
        "app.services.bajas",
    ):
        monkeypatch.setattr(f"{modulo}.ROLES_DUENO", con_gerente)
    vivo = await lupe.cliente.get(url, headers=cabecera)
    assert vivo.status_code == 200, vivo.text
    assert (await lupe.cliente.post(f"{lupe.base}/linea", headers=cabecera)).status_code == 204
    autor = entrada.AutorPersonal(usuario_id=usuario.id)
    assert await entrada.autor_activo(lupe.sesion, lupe.restaurante.id, autor)
    assert await bajas.es_propietario(lupe.sesion, usuario.id, lupe.restaurante.id)


def test_la_lista_de_roles_de_dueno_vive_en_un_solo_sitio() -> None:
    """Quien decide «es dueño» importa `ROLES_DUENO` de `permisos`: ningún módulo repite el
    rol a mano para eso (la prueba de arriba parchea exactamente esos módulos)."""
    from pathlib import Path

    raiz = Path(__file__).resolve().parents[2] / "app"
    importan = sorted(
        str(p.relative_to(raiz))
        for p in raiz.rglob("*.py")
        if "import ROLES_DUENO" in p.read_text(encoding="utf-8")
    )
    # `comanda.py` lo lee como `permisos_rol.ROLES_DUENO` (lo cubre el parche de `permisos`).
    assert importan == [
        "services/bajas.py",
        "services/entrada.py",
        "services/llaves.py",
        "services/operadores.py",
    ]
    roles_a_mano = sorted(
        str(p.relative_to(raiz))
        for p in raiz.rglob("*.py")
        if "RolOperador.propietario" in p.read_text(encoding="utf-8")
    )
    # Los otros usos del rol son de T-3.27 (aparatos, sólo el propietario: AC-41.10), del alta
    # de un restaurante y de la propia lista.
    assert roles_a_mano == [
        "services/aparatos.py",
        "services/operadores.py",
        "services/permisos.py",
    ]
    assert permisos.ROLES_DUENO == frozenset({RolOperador.propietario})


async def test_un_dueno_dado_de_baja_mientras_espera_el_candado_no_deja_nada_hecho(
    lupe: Lupe,
) -> None:
    """La comprobación tras el candado (`_aparato_tras_candado` con el dueño): si ya no es
    dueño activo cuando toma la comanda, 404 y la comanda sigue abierta."""
    await lupe.comensal_con_ronda()
    comanda = await lupe.sesion.scalar(select(Comanda).where(Comanda.mesa_id == lupe.mesa_id))
    assert comanda is not None
    comanda_id, rid, uid = comanda.id, lupe.restaurante.id, lupe.usuario_id
    await lupe.sesion.execute(
        text("UPDATE operador_restaurante SET activo = false WHERE usuario_id = :u"),
        {"u": uid},
    )
    await lupe.sesion.commit()
    from app.core.errores import ErrorCarta

    with pytest.raises(ErrorCarta) as error:
        await servicio_comanda.atender(lupe.sesion, rid, comanda_id, None, usuario_id=uid)
    assert error.value.http == 404
    fila = await lupe.sesion.get(Comanda, comanda_id, populate_existing=True)
    assert fila is not None and fila.estado.value == "abierta"
    with pytest.raises(ValueError, match="no ambos"):
        await servicio_comanda.atender(lupe.sesion, rid, comanda_id, comanda_id, usuario_id=uid)


async def test_el_operador_queda_registrado_como_dueno(lupe: Lupe) -> None:
    fila = await lupe.sesion.scalar(
        select(OperadorRestaurante).where(OperadorRestaurante.usuario_id == lupe.usuario_id)
    )
    assert fila is not None and fila.rol in permisos.ROLES_DUENO


@pytest.mark.parametrize("rol", ["gerente", "carta_ops"])
async def test_un_dueno_degradado_mientras_espera_el_candado_no_deja_nada_hecho(
    lupe: Lupe, rol: str
) -> None:
    """Ronda de la maestra, B3: la comprobación tras el candado mira también el **rol**
    (`permisos.ROLES_DUENO` en `entrada.autor_activo`), no sólo la baja. Si deja de ser dueño
    mientras su petición espera, 404 y nada queda hecho, por los dos caminos: el de las comandas
    (`comanda._aparato_tras_candado`) y el del ciclo (`ciclo._del_personal`, aquí con validar el
    pago, y `entrada.todo_bien`)."""
    token = await lupe.comensal_con_ronda()
    comanda = await lupe.sesion.scalar(select(Comanda).where(Comanda.mesa_id == lupe.mesa_id))
    assert comanda is not None
    comanda_id, rid, uid = comanda.id, lupe.restaurante.id, lupe.usuario_id
    sesion_id, miembro_id = UUID(_sesion_de(token)), UUID(_miembro_de(token))
    # La cuenta queda cerrada (por la dueña) para que validar el pago tenga sentido.
    cerrada = await lupe.pedidos(
        f"/miembros/{miembro_id}/cuenta/cerrar", {"sesion_id": str(sesion_id)}
    )
    assert cerrada.status_code == 200, cerrada.text
    await lupe.sesion.execute(
        text(
            "UPDATE operador_restaurante SET rol = CAST(:r AS rol_operador) WHERE usuario_id = :u"
        ),
        {"r": rol, "u": uid},
    )
    await lupe.sesion.commit()
    from app.core.errores import ErrorCarta
    from app.services import ciclo

    autor = entrada.AutorPersonal(usuario_id=uid)
    intentos = [
        lambda: servicio_comanda.atender(lupe.sesion, rid, comanda_id, None, usuario_id=uid),
        lambda: ciclo.validar_pago(lupe.sesion, rid, sesion_id, miembro_id, autor),
        lambda: entrada.todo_bien(lupe.sesion, rid, sesion_id, autor),
    ]
    for intento in intentos:
        with pytest.raises(ErrorCarta) as error:
            await intento()
        assert error.value.http == 404
        await lupe.sesion.rollback()
    fila = await lupe.sesion.get(Comanda, comanda_id, populate_existing=True)
    assert fila is not None and fila.estado.value == "abierta"
    miembro = await lupe.sesion.get(MiembroSesion, miembro_id, populate_existing=True)
    assert miembro is not None and miembro.pago_validado_en is None
