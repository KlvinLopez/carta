"""La llave de la mesa (T-4.22, Spec 004, US-42, ADR-021): ver no es entrar, la llave y unirse.

Escenarios de la Spec 004 §5 sobre La Ceiba (mesa 7 de 4 lugares, Marisol mesera, Doña Lupe
dueña, variante segura salvo que se diga). Todas las peticiones de unirse van con la cabecera
`SIN_LLAVE` (el `cliente` no pone la llave de pruebas: cada prueba dice con qué entra).
"""

from __future__ import annotations

import json
import logging
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID
from zoneinfo import ZoneInfo

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.publico import limites
from app.core.peticion import ruta_para_log
from app.core.seguridad import verificar_token_invitado
from app.db.models import (
    AparatoPersonal,
    Comanda,
    EntradaPorRed,
    LlamadaMesero,
    LlaveMesa,
    MarcaCiclo,
    MiembroSesion,
    Restaurante,
    SesionGrupal,
    SolicitudEntrada,
)
from app.services import aparatos, entrada, llaves, orden
from app.services.analitica import hash_ip
from app.services.entrada import AutorPersonal
from tests.aparato_pruebas import autorizar
from tests.fabricas import crear_mesa, crear_operador, crear_personal, crear_restaurante
from tests.invitado_pruebas import P, con_token, sin_request_id, token_de
from tests.llave_pruebas import SIN_LLAVE

CDMX = ZoneInfo("America/Mexico_City")
TODOS = ("lun", "mar", "mie", "jue", "vie", "sab", "dom")
TABLAS_QUE_NO_TOCA_VER = (
    SesionGrupal,
    MiembroSesion,
    SolicitudEntrada,
    LlamadaMesero,
    MarcaCiclo,
    LlaveMesa,
    EntradaPorRed,
)


# ---------------------------------------------------------------------------
# Escenario y ayudantes
# ---------------------------------------------------------------------------


@pytest.fixture
async def ceiba(sesion: AsyncSession) -> dict[str, Any]:
    restaurante = await crear_restaurante(sesion, nombre="La Ceiba")
    siete = await crear_mesa(sesion, restaurante, numero=7, capacidad=4)
    ocho = await crear_mesa(sesion, restaurante, numero=8, capacidad=4)
    marisol = await crear_personal(sesion, restaurante, nombre="Marisol")
    lupe = await crear_operador(sesion, restaurante)
    return {
        "restaurante": restaurante,
        "siete": siete,
        "ocho": ocho,
        "marisol": marisol,
        "lupe": lupe,
    }


def _marisol(ceiba: dict[str, Any]) -> AutorPersonal:
    return AutorPersonal(personal_id=ceiba["marisol"].id)


async def _dar(sesion: AsyncSession, ceiba: dict[str, Any], mesa: str = "siete", **valores: Any):
    return await llaves.dar_del_personal(
        sesion, ceiba["restaurante"].id, ceiba[mesa].id, _marisol(ceiba), **valores
    )


async def ver(cliente: AsyncClient, codigo: str, token: str | None = None) -> Response:
    return await cliente.post(
        f"{P}/mesa/ver", json={"codigo_mesa": codigo}, headers=con_token(token)
    )


async def unirse(
    cliente: AsyncClient, token: str | None = None, **cuerpo: Any
) -> tuple[Response, str | None]:
    respuesta = await cliente.post(
        f"{P}/sesion/entrar", json=cuerpo, headers={SIN_LLAVE: "1", **con_token(token)}
    )
    return respuesta, token_de(respuesta) if respuesta.status_code == 200 else None


def _codigo(respuesta: Response) -> str:
    return str(respuesta.json()["error"]["codigo"])


async def _cuantas(sesion: AsyncSession) -> dict[str, int]:
    return {
        tabla.__tablename__: int(await sesion.scalar(select(func.count()).select_from(tabla)) or 0)
        for tabla in TABLAS_QUE_NO_TOCA_VER
    }


async def _llave(sesion: AsyncSession, llave_id: UUID) -> LlaveMesa:
    fila = await sesion.scalar(
        select(LlaveMesa).where(LlaveMesa.id == llave_id).execution_options(populate_existing=True)
    )
    assert fila is not None
    return fila


async def _sql(sesion: AsyncSession, consulta: str, **parametros: Any) -> None:
    await sesion.execute(text(consulta), parametros)
    await sesion.commit()


def _cerrado_ahora() -> dict[str, Any]:
    """Abre dentro de 2 h y cierra dentro de 3 h, todos los días: ahora está cerrado."""
    local = datetime.now(CDMX)
    abre, cierra = local + timedelta(hours=2), local + timedelta(hours=3)
    tramo = {"abre": abre.strftime("%H:%M"), "cierra": cierra.strftime("%H:%M")}
    return {"version": 1, "dias": {d: [tramo] for d in TODOS}}


async def _comoda(sesion: AsyncSession, ceiba: dict[str, Any]) -> None:
    await _sql(
        sesion,
        "UPDATE restaurante SET variante_entrada = 'comoda' WHERE id = :r",
        r=ceiba["restaurante"].id,
    )
    await sesion.refresh(ceiba["restaurante"])  # las pruebas por el servicio usan esta sesión


async def _sentar(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any], mesa: str = "siete"
) -> str:
    """Una persona que entra con una llave nueva de Marisol; regresa su pase."""
    dada = await _dar(sesion, ceiba, mesa)
    respuesta, token = await unirse(cliente, llave=dada.token)
    assert respuesta.status_code == 200, respuesta.text
    assert token is not None
    return token


# ---------------------------------------------------------------------------
# Ver no es entrar (AC-42.1–AC-42.3)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-42.1")
async def test_escanear_ensena_el_menu_sin_escribir_nada(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    """Escenario de AC-42.1: Ana escanea la mesa 7 libre; ve el menú y el piso sigue con la mesa 7
    libre, sin aviso a nadie."""
    antes = await _cuantas(sesion)
    respuesta = await ver(cliente, ceiba["siete"].codigo_publico)
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json() == {
        "mesa_numero": 7,
        "restaurante": {"nombre": "La Ceiba", "slug": ceiba["restaurante"].slug},
        "abierto": True,
        "variante": "segura",
        "soy_comensal": False,
    }
    assert "set-cookie" not in respuesta.headers
    assert respuesta.headers["cache-control"] == "private, no-store"
    assert await _cuantas(sesion) == antes
    # Un código que no existe: el 404 de siempre.
    nada = await ver(cliente, "x" * 22)
    assert (nada.status_code, _codigo(nada)) == (404, "MESA_NO_ENCONTRADA")


@pytest.mark.ac("AC-42.2")
async def test_quien_solo_mira_el_menu_no_cuenta_en_la_mesa(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: dict[str, Any],
    fabrica_categoria: Any,
    fabrica_platillo: Any,
) -> None:
    """Escenario de AC-42.2: Ana y Beto unidos y Dani que sólo mira el menú: la ronda sale con
    «2 de 2 listos»."""
    categoria = await fabrica_categoria(ceiba["restaurante"])
    platillo = await fabrica_platillo(ceiba["restaurante"], categoria)
    dada = await _dar(sesion, ceiba)
    _, ana = await unirse(cliente, llave=dada.token)
    _, beto = await unirse(cliente, llave=dada.token)
    assert ana and beto
    dani = await ver(cliente, ceiba["siete"].codigo_publico)
    assert dani.status_code == 200
    for token in (ana, beto):
        agregado = await cliente.post(
            f"{P}/orden/items",
            json={"platillo_id": str(platillo.id)},
            headers=con_token(token),
        )
        assert agregado.status_code == 201, agregado.text
    estado = (await cliente.get(f"{P}/sesion", headers=con_token(ana))).json()
    assert estado["total_miembros"] == 2
    for token in (ana, beto):
        confirmada = await cliente.post(f"{P}/orden/confirmar", headers=con_token(token))
        assert confirmada.status_code == 200, confirmada.text
    comandas = await sesion.scalar(select(func.count()).select_from(Comanda))
    assert comandas == 1


@pytest.mark.ac("AC-42.3")
async def test_la_misma_pantalla_y_la_misma_respuesta_sea_cual_sea_la_mesa(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    """Escenario de AC-42.3: la mesa 7 abierta con una llave en curso y la 8 libre: escanear cada
    una y teclear «111111» da pantallas y respuestas idénticas (también con la cuenta cerrada)."""
    await _sentar(cliente, sesion, ceiba)
    await _dar(sesion, ceiba)  # una llave en curso en la 7
    siete, ocho = ceiba["siete"].codigo_publico, ceiba["ocho"].codigo_publico
    vista_7, vista_8 = (await ver(cliente, siete)).json(), (await ver(cliente, ocho)).json()
    assert vista_7.pop("mesa_numero") == 7 and vista_8.pop("mesa_numero") == 8
    assert vista_7 == vista_8
    cifras_7, _ = await unirse(cliente, codigo_mesa=siete, cifras="111111")
    cifras_8, _ = await unirse(cliente, codigo_mesa=ocho, cifras="111111")
    assert cifras_7.status_code == cifras_8.status_code == 409
    assert sin_request_id(cifras_7.json()) == sin_request_id(cifras_8.json())
    assert sin_request_id(cifras_7.json()) == {
        "error": {"codigo": "CODIGO_INCORRECTO", "mensaje": "Ese código no es.", "detalles": {}}
    }
    sin_7, _ = await unirse(cliente, codigo_mesa=siete)
    sin_8, _ = await unirse(cliente, codigo_mesa=ocho)
    assert _codigo(sin_7) == _codigo(sin_8) == "LLAVE_NECESARIA"
    assert sin_request_id(sin_7.json()) == sin_request_id(sin_8.json())
    # Con la cuenta de la mesa cerrada, lo mismo para quien no trae una llave válida.
    await _sql(
        sesion,
        "UPDATE sesion_grupal SET estado = 'cuenta_cerrada', cuenta_cerrada_en = now() "
        "WHERE mesa_id = :m",
        m=ceiba["siete"].id,
    )
    cerrada, _ = await unirse(cliente, codigo_mesa=siete, cifras="111111")
    assert sin_request_id(cerrada.json()) == sin_request_id(cifras_8.json())
    sin_cerrada, _ = await unirse(cliente, codigo_mesa=siete)
    assert sin_request_id(sin_cerrada.json()) == sin_request_id(sin_8.json())


# ---------------------------------------------------------------------------
# La llave (AC-42.4–AC-42.11)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-42.4")
async def test_dar_entrada_ensena_qr_y_seis_cifras_para_los_lugares_de_la_mesa(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Escenario de AC-42.4: Marisol toca «Dar entrada» en la mesa 7 libre: un QR y seis cifras
    por 3 min para 4; si vuelve a tocarlo, la anterior deja de valer."""
    sorteo = iter(["111111", "222222"])
    monkeypatch.setattr(llaves, "nuevas_cifras", lambda: next(sorteo))
    primera = await _dar(sesion, ceiba)
    assert llaves.FORMA_CIFRAS.fullmatch(primera.cifras)
    assert primera.enlace.endswith(f"/m/llave#{primera.token}")
    assert (primera.cupo, primera.entradas, primera.mesa_numero) == (4, 0, 7)
    fila = await _llave(sesion, primera.id)
    assert fila.vence_en - fila.creada_en == timedelta(minutes=3)
    assert (fila.dada_por, fila.personal_id, fila.sesion_id) == (
        "personal",
        ceiba["marisol"].id,
        None,
    )
    segunda = await _dar(sesion, ceiba, cupo=6)
    assert segunda.cupo == 6  # ajustada antes de enseñarla
    assert (await _llave(sesion, primera.id)).sustituida_en is not None
    vieja_qr, _ = await unirse(cliente, llave=primera.token)
    assert _codigo(vieja_qr) == "LLAVE_VENCIDA"
    vieja_cifras, _ = await unirse(
        cliente, codigo_mesa=ceiba["siete"].codigo_publico, cifras=primera.cifras
    )
    # Las cifras de la sustituida dicen que ya no vale y no cuentan como intento (I3).
    assert _codigo(vieja_cifras) == "LLAVE_VENCIDA"
    assert (await _llave(sesion, segunda.id)).intentos == 0
    nueva, token = await unirse(cliente, llave=segunda.token)
    assert nueva.status_code == 200 and token
    # Una llave de otro restaurante o de una mesa que no existe: 404.
    otro = await crear_restaurante(sesion, nombre="Otro")
    with pytest.raises(Exception) as ajena:
        await llaves.dar_del_personal(sesion, otro.id, ceiba["siete"].id, _marisol(ceiba))
    assert getattr(ajena.value, "http", None) == 404


@pytest.mark.ac("AC-42.5")
async def test_agregar_a_alguien_da_una_llave_para_una_persona(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    """Escenario de AC-42.5: Ana en la mesa 7 toca «Agregar a alguien»: un QR y seis cifras por
    2 min para una persona; una nueva sustituye la suya; con la entrada cerrada, no."""
    ana = await _sentar(cliente, sesion, ceiba)
    respuesta = await cliente.post(f"{P}/mesa/agregar", headers=con_token(ana))
    assert respuesta.status_code == 201, respuesta.text
    cuerpo = respuesta.json()
    assert cuerpo["cupo"] == 1 and cuerpo["entradas"] == 0 and cuerpo["mesa_numero"] == 7
    assert llaves.FORMA_CIFRAS.fullmatch(cuerpo["cifras"])
    assert respuesta.headers["cache-control"] == "private, no-store"
    fila = await sesion.scalar(
        select(LlaveMesa).where(LlaveMesa.dada_por == "comensal", LlaveMesa.sustituida_en.is_(None))
    )
    assert fila is not None and fila.vence_en - fila.creada_en == llaves.VIGENCIA_COMENSAL
    limites.agregar_por_miembro.vaciar()  # el enfriamiento de 10 s (M3) tiene su propia prueba
    otra = await cliente.post(f"{P}/mesa/agregar", headers=con_token(ana))
    assert otra.status_code == 201
    vieja, _ = await unirse(cliente, llave=cuerpo["enlace"].split("#", 1)[1])
    assert _codigo(vieja) == "LLAVE_VENCIDA"
    beto, token_beto = await unirse(cliente, llave=otra.json()["enlace"].split("#", 1)[1])
    assert beto.status_code == 200 and token_beto
    otro_mas, _ = await unirse(cliente, llave=otra.json()["enlace"].split("#", 1)[1])
    assert _codigo(otro_mas) == "LLAVE_VENCIDA"  # era para una persona
    await _sql(
        sesion,
        "UPDATE sesion_grupal SET entrada_cerrada = true WHERE mesa_id = :m",
        m=ceiba["siete"].id,
    )
    limites.agregar_por_miembro.vaciar()
    cerrada = await cliente.post(f"{P}/mesa/agregar", headers=con_token(ana))
    assert (cerrada.status_code, _codigo(cerrada)) == (409, "ENTRADA_CERRADA")
    sin_pase = await cliente.post(f"{P}/mesa/agregar")
    assert sin_pase.status_code == 401


@pytest.mark.ac("AC-42.6")
async def test_unirse_con_la_llave_hace_comensal_y_sube_lo_armado(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: dict[str, Any],
    fabrica_categoria: Any,
    fabrica_platillo: Any,
) -> None:
    """Escenario de AC-42.6: Ana teclea las cifras con dos tacos armados y entra con ellos;
    «Entraron 1 de 4»; Carla escaneó la mesa 8 y entra a la 7 con el QR de Marisol."""
    categoria = await fabrica_categoria(ceiba["restaurante"])
    tacos = await fabrica_platillo(ceiba["restaurante"], categoria, nombre="Tacos")
    agotado = await fabrica_platillo(ceiba["restaurante"], categoria, disponible=False)
    dada = await _dar(sesion, ceiba)
    respuesta, ana = await unirse(
        cliente,
        codigo_mesa=ceiba["siete"].codigo_publico,
        cifras=f"{dada.cifras[:3]} {dada.cifras[3:]}",
        orden=[
            {"platillo_id": str(tacos.id), "cantidad": 2},
            {"platillo_id": str(agotado.id)},
        ],
    )
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["no_subieron"] == [str(agotado.id)]
    assert ana is not None
    invitado = verificar_token_invitado(ana)
    mia = await orden.mi_orden(sesion, invitado)
    assert mia is not None and [(i.platillo_id, i.cantidad) for i in mia.items] == [(tacos.id, 2)]
    fila = await _llave(sesion, dada.id)
    assert (fila.entradas_cifras, fila.entradas_qr) == (1, 0)
    # Las cifras de la 7 tecleadas en la 8 no valen; el QR de la llave sí, desde cualquier QR.
    en_la_8, _ = await unirse(cliente, codigo_mesa=ceiba["ocho"].codigo_publico, cifras=dada.cifras)
    assert _codigo(en_la_8) == "CODIGO_INCORRECTO"
    carla, token_carla = await unirse(cliente, llave=dada.token)
    assert carla.status_code == 200 and token_carla
    assert carla.json()["sesion"]["mesa"]["numero"] == 7
    assert (await _llave(sesion, dada.id)).entradas_qr == 1


@pytest.mark.ac("AC-42.7", "AC-29.1")
async def test_la_primera_persona_abre_la_mesa_y_es_la_anfitriona(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    """Escenario de AC-42.7 (y AC-29.1 enmendado): la mesa 7 libre se abre cuando Ana, la
    primera con la llave de Marisol, entra; Ana es la anfitriona. Escanear no la abrió."""
    await ver(cliente, ceiba["siete"].codigo_publico)
    assert await sesion.scalar(select(func.count()).select_from(SesionGrupal)) == 0
    dada = await _dar(sesion, ceiba)
    respuesta, _ = await unirse(cliente, llave=dada.token)
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["miembro"]["rol"] == "host"
    grupal = await sesion.scalar(
        select(SesionGrupal).where(SesionGrupal.mesa_id == ceiba["siete"].id)
    )
    assert grupal is not None and grupal.estado == "activa"
    marca = await sesion.scalar(select(MarcaCiclo.paso).where(MarcaCiclo.sesion_id == grupal.id))
    assert marca == "primer_escaneo"  # la hora en que se abrió (AC-29.1)
    assert (await _llave(sesion, dada.id)).sesion_id == grupal.id
    segunda, _ = await unirse(cliente, llave=dada.token)
    assert segunda.json()["miembro"]["rol"] == "miembro"


@pytest.mark.ac("AC-42.7")
async def test_unirse_aplica_las_reglas_de_la_entrada(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    """AC-42.7: candado de la cuenta cerrada, máximo de comensales, una mesa a la vez y la entrada
    cerrada (sólo la llave del personal)."""
    ana = await _sentar(cliente, sesion, ceiba)
    # Entrada cerrada: la llave de un comensal ya no mete a nadie; la del personal, sí.
    agregar = (await cliente.post(f"{P}/mesa/agregar", headers=con_token(ana))).json()
    await _sql(
        sesion,
        "UPDATE sesion_grupal SET entrada_cerrada = true WHERE mesa_id = :m",
        m=ceiba["siete"].id,
    )
    de_ana, _ = await unirse(cliente, llave=agregar["enlace"].split("#", 1)[1])
    assert _codigo(de_ana) == "LLAVE_VENCIDA"
    de_ana_cifras, _ = await unirse(
        cliente, codigo_mesa=ceiba["siete"].codigo_publico, cifras=agregar["cifras"]
    )
    assert _codigo(de_ana_cifras) == "CODIGO_INCORRECTO"
    dada = await _dar(sesion, ceiba)
    con_personal, beto = await unirse(cliente, llave=dada.token)
    assert con_personal.status_code == 200 and beto
    # Una mesa a la vez: Beto, en la 7, no entra a la 8 aunque le den la llave.
    llave_8 = await _dar(sesion, ceiba, "ocho")
    otra, _ = await unirse(cliente, beto, llave=llave_8.token)
    assert _codigo(otra) == "YA_EN_OTRA_MESA"
    # Máximo de comensales: con 2 en lugar y el ajuste en 2, la mesa está llena.
    await _sql(
        sesion,
        "UPDATE ajuste_restaurante SET max_comensales = 2 WHERE restaurante_id = :r",
        r=ceiba["restaurante"].id,
    )
    llena, _ = await unirse(cliente, llave=dada.token)
    assert _codigo(llena) == "SESION_LLENA"
    # Candado: con la cuenta de la mesa cerrada, ni con una llave válida.
    await _sql(
        sesion,
        "UPDATE sesion_grupal SET estado = 'cuenta_cerrada', cuenta_cerrada_en = now() "
        "WHERE mesa_id = :m",
        m=ceiba["siete"].id,
    )
    candado, _ = await unirse(cliente, llave=dada.token)
    assert _codigo(candado) == "MESA_CERRANDO_CUENTA"
    assert candado.json()["error"]["mensaje"].startswith("Esta mesa está cerrando su cuenta")
    # Los que ya estaban siguen entrando (AC-29.5).
    vuelve, _ = await unirse(cliente, ana, codigo_mesa=ceiba["siete"].codigo_publico)
    assert vuelve.status_code == 200


@pytest.mark.ac("AC-42.8")
async def test_cinco_codigos_equivocados_apagan_las_cifras_y_no_el_qr(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    """Escenario de AC-42.8: un guion teclea cinco códigos equivocados en la mesa 7: las cifras de
    la llave de Marisol dejan de valer, Ana entra con la cámara y nadie recibe una alerta."""
    dada = await _dar(sesion, ceiba)
    siete = ceiba["siete"].codigo_publico
    equivocada = f"{(int(dada.cifras) + 1) % 10**6:06d}"
    respuestas = []
    for _ in range(llaves.INTENTOS_CIFRAS):
        respuesta, _ = await unirse(cliente, codigo_mesa=siete, cifras=equivocada)
        respuestas.append(sin_request_id(respuesta.json()))
    assert all(r == respuestas[0] for r in respuestas)
    fila = await _llave(sesion, dada.id)
    assert fila.intentos == llaves.INTENTOS_CIFRAS and fila.cifras_apagadas_en is not None
    buenas, _ = await unirse(cliente, codigo_mesa=siete, cifras=dada.cifras)
    assert sin_request_id(buenas.json()) == respuestas[0]  # la misma respuesta
    ana, token = await unirse(cliente, llave=dada.token)
    assert ana.status_code == 200 and token
    assert await sesion.scalar(select(func.count()).select_from(LlamadaMesero)) == 0
    assert await sesion.scalar(select(func.count()).select_from(SolicitudEntrada)) == 0


@pytest.mark.ac("AC-42.9")
async def test_una_llave_vencida_o_sin_lugares_ya_no_vale(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    """Escenario de AC-42.9: la foto del QR de la llave de hace una hora dice «Esta entrada ya no
    vale. Pide que te den otra»; sus cifras, «Ese código no es»."""
    dada = await _dar(sesion, ceiba, cupo=1)
    await _sql(
        sesion,
        "UPDATE llave_mesa SET creada_en = now() - interval '1 hour', "
        "vence_en = now() - interval '57 minutes' WHERE id = :l",
        l=dada.id,
    )
    vieja, _ = await unirse(cliente, llave=dada.token)
    assert sin_request_id(vieja.json()) == {
        "error": {
            "codigo": "LLAVE_VENCIDA",
            "mensaje": "Esta entrada ya no vale. Pide que te den otra.",
            "detalles": {},
        }
    }
    cifras, _ = await unirse(cliente, codigo_mesa=ceiba["siete"].codigo_publico, cifras=dada.cifras)
    assert _codigo(cifras) == "CODIGO_INCORRECTO"
    # Sin lugares: la de una persona, ya usada.
    nueva = await _dar(sesion, ceiba, cupo=1)
    primera, _ = await unirse(cliente, llave=nueva.token)
    assert primera.status_code == 200
    llena, _ = await unirse(cliente, llave=nueva.token)
    assert _codigo(llena) == "LLAVE_VENCIDA"
    # Un secreto sin forma o que no existe responde lo mismo.
    for falso in ("x", "y" * 43):
        respuesta, _ = await unirse(cliente, llave=falso)
        assert sin_request_id(respuesta.json()) == sin_request_id(vieja.json())


@pytest.mark.ac("AC-42.10")
async def test_da_la_entrada_cualquier_aparato_autorizado_o_el_panel_del_dueno(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    """Escenario de AC-42.10: Ernesto desde la tablet autorizada o Doña Lupe desde su panel:
    la mesa 7 entra igual. Si la tablet o Ernesto dejan de valer, su llave también."""
    ernesto = await crear_personal(sesion, ceiba["restaurante"], nombre="Ernesto")
    tablet, _ = await autorizar(sesion, ceiba["restaurante"].id)
    rid = ceiba["restaurante"].id
    desde_tablet = await llaves.dar_del_personal(
        sesion,
        rid,
        ceiba["siete"].id,
        AutorPersonal(personal_id=ernesto.id, aparato_id=tablet.id),
    )
    assert (await _llave(sesion, desde_tablet.id)).aparato_id == tablet.id
    uno, _ = await unirse(cliente, llave=desde_tablet.token)
    assert uno.status_code == 200
    desde_panel = await llaves.dar_del_personal(
        sesion, rid, ceiba["siete"].id, AutorPersonal(usuario_id=ceiba["lupe"].usuario_id)
    )
    assert (await _llave(sesion, desde_panel.id)).dada_por == "operador"
    dos, _ = await unirse(cliente, llave=desde_panel.token)
    assert dos.status_code == 200
    # La tablet dada de baja: su llave deja de valer al usarla (se pregunta tras el candado).
    otra = await llaves.dar_del_personal(
        sesion,
        rid,
        ceiba["ocho"].id,
        AutorPersonal(personal_id=ernesto.id, aparato_id=tablet.id),
    )
    await _sql(
        sesion,
        "UPDATE aparato_personal SET activo = false, baja_en = now(), motivo_baja = 'dueno' "
        "WHERE id = :a",
        a=tablet.id,
    )
    sin_tablet, _ = await unirse(cliente, llave=otra.token)
    assert _codigo(sin_tablet) == "LLAVE_VENCIDA"
    # Ernesto con su sello de revocación movido (cambio de PIN o baja): tampoco.
    de_marisol = await _dar(sesion, ceiba, "ocho")
    await _sql(
        sesion,
        "UPDATE personal_restaurante SET sesiones_desde = clock_timestamp() WHERE id = :p",
        p=ceiba["marisol"].id,
    )
    revocada, _ = await unirse(cliente, llave=de_marisol.token)
    assert _codigo(revocada) == "LLAVE_VENCIDA"
    # Quien da la llave se comprueba también al darla: una persona de baja no da ninguna.
    await _sql(sesion, "UPDATE personal_restaurante SET activo = false WHERE id = :p", p=ernesto.id)
    with pytest.raises(Exception) as baja:
        await llaves.dar_del_personal(
            sesion, rid, ceiba["ocho"].id, AutorPersonal(personal_id=ernesto.id)
        )
    assert getattr(baja.value, "http", None) == 404


@pytest.mark.ac("AC-42.11")
async def test_la_llave_nunca_se_guarda_ni_se_registra_en_claro(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: dict[str, Any],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Escenario de AC-42.11: tras unirse con la llave, ni la base ni los registros de la
    petición tienen las cifras ni el secreto del QR."""
    dada = await _dar(sesion, ceiba)
    caplog.set_level(logging.DEBUG)
    respuesta, _ = await unirse(
        cliente, codigo_mesa=ceiba["siete"].codigo_publico, cifras=dada.cifras
    )
    assert respuesta.status_code == 200
    con_qr, _ = await unirse(cliente, llave=dada.token)
    assert con_qr.status_code == 200
    fila = (
        await sesion.execute(
            text("SELECT row_to_json(l)::text FROM llave_mesa l WHERE id = :l"), {"l": dada.id}
        )
    ).scalar_one()
    assert dada.cifras not in fila and dada.token not in fila
    registros = "\n".join(r.getMessage() + str(r.__dict__) for r in caplog.records)
    assert dada.cifras not in registros and dada.token not in registros
    # Si una ruta llegara a ponerla en un segmento, el registro de acceso la tacha.
    assert ruta_para_log(f"/api/v1/p/llave/{dada.token}") == "/api/v1/p/llave/<llave>"
    assert ruta_para_log(f"/api/v1/p/x/{dada.cifras}") == "/api/v1/p/x/<llave>"
    assert ruta_para_log("/m/llave") == "/m/<codigo>"


# ---------------------------------------------------------------------------
# Nada de fuera llega a una persona (AC-42.12)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-42.12")
async def test_un_guion_que_escanea_y_teclea_no_avisa_ni_bloquea_a_nadie(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    """Escenario de AC-42.12: un guion escanea las 20 mesas y teclea códigos sin parar: ni el
    personal ni ningún comensal recibe un aviso, y nadie queda bloqueado para entrar con una
    llave. Tampoco con la entrada cerrada, la mesa 2 h en rojo, fuera de horario ni la mesa pagada
    sin limpiar: sin llave, la misma respuesta y nada escrito."""
    restaurante = ceiba["restaurante"]
    mesas = [await crear_mesa(sesion, restaurante, numero=20 + n) for n in range(18)]
    mesas += [ceiba["siete"], ceiba["ocho"]]
    await _sentar(cliente, sesion, ceiba)
    antes = await _cuantas(sesion)
    for n, mesa in enumerate(mesas):
        assert (await ver(cliente, mesa.codigo_publico)).status_code == 200
        respuesta, _ = await unirse(cliente, codigo_mesa=mesa.codigo_publico, cifras=f"{n:06d}")
        assert _codigo(respuesta) == "CODIGO_INCORRECTO"
        sin_llave, _ = await unirse(cliente, codigo_mesa=mesa.codigo_publico)
        assert _codigo(sin_llave) == "LLAVE_NECESARIA"
    despues = await _cuantas(sesion)
    for tabla in ("sesion_grupal", "miembro_sesion", "solicitud_entrada", "llamada_mesero"):
        assert despues[tabla] == antes[tabla], tabla
    # Entrada cerrada, 2 h en rojo, fuera de horario y mesa pagada: la misma respuesta sin llave.
    siete = ceiba["siete"]
    await _sql(
        sesion, "UPDATE sesion_grupal SET entrada_cerrada = true WHERE mesa_id = :m", m=siete.id
    )
    await _sql(
        sesion,
        "UPDATE sesion_grupal SET ultima_actividad_en = now() - interval '5 hours' "
        "WHERE mesa_id = :m",
        m=siete.id,
    )
    cerrada, _ = await unirse(cliente, codigo_mesa=siete.codigo_publico)
    await _sql(
        sesion,
        "UPDATE restaurante SET horarios = CAST(:h AS jsonb) WHERE id = :r",
        h=json.dumps(_cerrado_ahora()),
        r=restaurante.id,
    )
    fuera, _ = await unirse(cliente, codigo_mesa=siete.codigo_publico)
    await _sql(
        sesion,
        "UPDATE sesion_grupal SET estado = 'pagada', cuenta_cerrada_en = now(), pagada_en = now() "
        "WHERE mesa_id = :m",
        m=siete.id,
    )
    pagada, _ = await unirse(cliente, codigo_mesa=siete.codigo_publico)
    for respuesta in (cerrada, fuera, pagada):
        assert sin_request_id(respuesta.json()) == sin_request_id(sin_llave.json())
    assert await sesion.scalar(select(func.count()).select_from(SolicitudEntrada)) == 0
    assert await sesion.scalar(select(func.count()).select_from(LlamadaMesero)) == 0
    # Y una llave del personal sigue metiendo a la 8, que nadie bloqueó.
    dada = await _dar(sesion, ceiba, "ocho")
    entra, _ = await unirse(cliente, codigo_mesa=ceiba["ocho"].codigo_publico, cifras=dada.cifras)
    assert entra.status_code == 200, entra.text


# ---------------------------------------------------------------------------
# La variante cómoda y fuera de horario (AC-42.13, AC-42.14, AC-42.26)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-42.13")
async def test_la_variante_comoda_une_con_solo_tocar_unirme_mientras_la_mesa_es_nueva(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    """Escenario de AC-42.13: La Ceiba en la variante cómoda y la mesa 7 abierta a las 21:00:
    Beto entra a las 21:10 sin llave; a las 21:25, o tras la primera comanda atendida, se le pide."""
    await _comoda(sesion, ceiba)
    siete = ceiba["siete"]
    primero, ana = await unirse(cliente, codigo_mesa=siete.codigo_publico)
    assert primero.status_code == 200, primero.text
    assert primero.json()["miembro"]["rol"] == "host"
    grupal = await sesion.scalar(select(SesionGrupal).where(SesionGrupal.mesa_id == siete.id))
    assert grupal is not None
    await _sql(
        sesion,
        "UPDATE sesion_grupal SET inicio = now() - interval '10 minutes' WHERE id = :s",
        s=grupal.id,
    )
    beto, _ = await unirse(cliente, codigo_mesa=siete.codigo_publico)
    assert beto.status_code == 200
    via = await sesion.scalar(
        select(MiembroSesion.via_entrada).where(
            MiembroSesion.id == UUID(beto.json()["miembro"]["id"])
        )
    )
    assert via == "ventana"
    await _sql(
        sesion,
        "UPDATE sesion_grupal SET inicio = now() - interval '25 minutes' WHERE id = :s",
        s=grupal.id,
    )
    tarde, _ = await unirse(cliente, codigo_mesa=siete.codigo_publico)
    assert _codigo(tarde) == "LLAVE_NECESARIA"
    # Una comanda atendida cierra la ventana aunque no hayan pasado 20 min.
    await _sql(sesion, "UPDATE sesion_grupal SET inicio = now() WHERE id = :s", s=grupal.id)
    await _sql(
        sesion,
        "INSERT INTO comanda (restaurante_id, mesa_id, sesion_id, estado, atendida_en) "
        "VALUES (:r, :m, :s, 'atendida', now())",
        r=ceiba["restaurante"].id,
        m=siete.id,
        s=grupal.id,
    )
    atendida, _ = await unirse(cliente, codigo_mesa=siete.codigo_publico)
    assert _codigo(atendida) == "LLAVE_NECESARIA"
    # La mesa 8 libre: entrada abierta y sin marca, se entra; marcada, entrada cerrada o pasado
    # el tope por red, se pide la llave.
    ocho = ceiba["ocho"]
    await _sql(sesion, "UPDATE mesa SET marcada_en = now() WHERE id = :m", m=ocho.id)
    marcada, _ = await unirse(cliente, codigo_mesa=ocho.codigo_publico)
    assert _codigo(marcada) == "LLAVE_NECESARIA"
    await _sql(sesion, "UPDATE mesa SET marcada_en = NULL WHERE id = :m", m=ocho.id)
    abre, _ = await unirse(cliente, codigo_mesa=ocho.codigo_publico)
    assert abre.status_code == 200
    await _sql(
        sesion, "UPDATE sesion_grupal SET entrada_cerrada = true WHERE mesa_id = :m", m=ocho.id
    )
    cerrada, _ = await unirse(cliente, codigo_mesa=ocho.codigo_publico)
    assert _codigo(cerrada) == "LLAVE_NECESARIA"
    assert ana is not None


@pytest.mark.ac("AC-42.13")
async def test_en_la_variante_comoda_el_tope_por_red_pide_la_llave(
    sesion: AsyncSession, ceiba: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-42.13 (y AC-33.9 en su sentido nuevo): pasado el tope de personas nuevas desde la misma
    red en la mesa, la ventana se cierra para esa red y se pide la llave; con la llave entra."""
    from app.core.config import settings

    monkeypatch.setattr(settings, "TOPE_ENTRADAS_POR_RED", 2)
    await _comoda(sesion, ceiba)
    codigo = ceiba["siete"].codigo_publico
    dada = await _dar(sesion, ceiba)  # antes: un 409 deshace la sesión y expira el escenario
    await entrada.entrar(sesion, codigo, cubo="wifi")  # abre: no cuenta
    await entrada.entrar(sesion, codigo, cubo="wifi")
    await entrada.entrar(sesion, codigo, cubo="wifi")
    with pytest.raises(Exception) as tope:
        await entrada.entrar(sesion, codigo, cubo="wifi")
    assert getattr(tope.value, "codigo", None) == "LLAVE_NECESARIA"
    otra_red = await entrada.entrar(sesion, codigo, cubo="datos")
    assert otra_red.reanudada is False
    con_llave = await entrada.entrar(sesion, None, llave=dada.token, cubo="wifi")
    assert con_llave.reanudada is False


@pytest.mark.ac("AC-42.14")
async def test_la_variante_segura_va_por_omision_y_el_dueno_elige_la_comoda(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: dict[str, Any],
    cabecera_operador: dict[str, str],
    operador: Any,
) -> None:
    """Escenario de AC-42.14: con la segura, Doña Lupe elige «cómoda» a las 21:00; quien se une
    después sigue la cómoda y nadie que ya estaba en una mesa cambia."""
    restaurante = await sesion.get(Restaurante, operador.restaurante_id)
    assert restaurante is not None and restaurante.variante_entrada == "segura"
    mesa = await crear_mesa(sesion, restaurante, numero=3)
    leida = await cliente.get(
        f"/api/v1/admin/restaurantes/{restaurante.id}", headers=cabecera_operador
    )
    assert leida.json()["variante_entrada"] == "segura"
    antes, _ = await unirse(cliente, codigo_mesa=mesa.codigo_publico)
    assert _codigo(antes) == "LLAVE_NECESARIA"
    cambio = await cliente.patch(
        f"/api/v1/admin/restaurantes/{restaurante.id}",
        json={"variante_entrada": "comoda"},
        headers=cabecera_operador,
    )
    assert cambio.status_code == 200, cambio.text
    assert cambio.json()["variante_entrada"] == "comoda"
    despues, token = await unirse(cliente, codigo_mesa=mesa.codigo_publico)
    assert despues.status_code == 200 and token
    invalido = await cliente.patch(
        f"/api/v1/admin/restaurantes/{restaurante.id}",
        json={"variante_entrada": "abierta"},
        headers=cabecera_operador,
    )
    assert invalido.status_code == 422
    nulo = await cliente.patch(
        f"/api/v1/admin/restaurantes/{restaurante.id}",
        json={"variante_entrada": None},
        headers=cabecera_operador,
    )
    assert nulo.status_code == 422
    # De vuelta a la segura: quien ya estaba sigue en su mesa.
    await cliente.patch(
        f"/api/v1/admin/restaurantes/{restaurante.id}",
        json={"variante_entrada": "segura"},
        headers=cabecera_operador,
    )
    sigue = await cliente.get(f"{P}/sesion", headers=con_token(token))
    assert sigue.status_code == 200
    nuevo, _ = await unirse(cliente, codigo_mesa=mesa.codigo_publico)
    assert _codigo(nuevo) == "LLAVE_NECESARIA"


@pytest.mark.ac("AC-42.26")
async def test_fuera_de_horario_vale_la_llave_y_escanear_no_une_a_nadie(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    """Escenario de AC-42.26: después del cierre Doña Lupe sienta a unos amigos en la mesa 4 y
    Marisol da la entrada: entran con su llave y piden. El mismo día con la variante cómoda,
    quien escanea la mesa 9 sólo ve el menú. También vale la llave de un comensal (lectura 13)."""
    await _comoda(sesion, ceiba)
    await _sql(
        sesion,
        "UPDATE restaurante SET horarios = CAST(:h AS jsonb) WHERE id = :r",
        h=json.dumps(_cerrado_ahora()),
        r=ceiba["restaurante"].id,
    )
    vista = await ver(cliente, ceiba["ocho"].codigo_publico)
    assert vista.json()["abierto"] is False
    solo_menu, _ = await unirse(cliente, codigo_mesa=ceiba["ocho"].codigo_publico)
    assert _codigo(solo_menu) == "LLAVE_NECESARIA"
    assert solo_menu.json()["error"]["detalles"]["restaurante"]["slug"] == ceiba["restaurante"].slug
    amigo = await _sentar(cliente, sesion, ceiba)
    agregar = await cliente.post(f"{P}/mesa/agregar", headers=con_token(amigo))
    assert agregar.status_code == 201
    otro, _ = await unirse(cliente, llave=agregar.json()["enlace"].split("#", 1)[1])
    assert otro.status_code == 200


# ---------------------------------------------------------------------------
# Lo que mide el piloto (AC-42.23–AC-42.25)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-42.23")
async def test_cada_llave_guarda_quien_la_dio_cuantos_entraron_y_por_que_via(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    """Escenario de AC-42.23: con la llave de Marisol entraron 3, dos con cifras y uno con QR:
    queda cuándo la dio, que la dio Marisol, 3 entradas y sus vías, sin nada de quién entró."""
    dada = await _dar(sesion, ceiba)
    siete = ceiba["siete"].codigo_publico
    for cuerpo in (
        {"codigo_mesa": siete, "cifras": dada.cifras},
        {"codigo_mesa": siete, "cifras": dada.cifras},
        {"llave": dada.token},
    ):
        respuesta, _ = await unirse(cliente, **cuerpo)
        assert respuesta.status_code == 200, respuesta.text
    fila = await _llave(sesion, dada.id)
    assert (fila.dada_por, fila.personal_id) == ("personal", ceiba["marisol"].id)
    assert (fila.entradas_cifras, fila.entradas_qr, fila.cifras_apagadas_en) == (2, 1, None)
    assert fila.creada_en is not None and fila.miembro_id is None
    vias = (
        await sesion.scalars(
            select(MiembroSesion.via_entrada).order_by(MiembroSesion.unido_en, MiembroSesion.id)
        )
    ).all()
    assert sorted(v or "" for v in vias) == ["cifras", "cifras", "qr"]


@pytest.mark.ac("AC-42.24")
async def test_quien_abre_la_mesa_deja_los_minutos_que_miro_el_menu(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    """Escenario de AC-42.24: Ana miró el menú 6 min antes de abrir la mesa 7: queda «6 min»;
    lo que diga el teléfono se acota a [0, 120] y sólo cuenta quien abre."""
    dada = await _dar(sesion, ceiba)
    ana, _ = await unirse(cliente, llave=dada.token, minutos_menu=6)
    beto, _ = await unirse(cliente, llave=dada.token, minutos_menu=9)
    minutos = {
        fila.id: fila.minutos_menu for fila in (await sesion.scalars(select(MiembroSesion))).all()
    }
    assert minutos[UUID(ana.json()["miembro"]["id"])] == 6
    assert minutos[UUID(beto.json()["miembro"]["id"])] is None
    otra = await _dar(sesion, ceiba, "ocho")
    mucho, _ = await unirse(cliente, llave=otra.token, minutos_menu=900)
    assert mucho.status_code == 200
    assert (
        await sesion.scalar(
            select(MiembroSesion.minutos_menu).where(
                MiembroSesion.id == UUID(mucho.json()["miembro"]["id"])
            )
        )
        == 120
    )
    # Lo que diga una copia vieja del teléfono se acota; nunca deja fuera a la persona (M1).
    negativo, _ = await unirse(cliente, llave=otra.token, minutos_menu=-1)
    assert negativo.status_code == 200
    assert entrada._minutos_menu(-1) == 0 and entrada._minutos_menu(10**6) == 120


@pytest.mark.ac("AC-42.25")
async def test_cuenta_las_entradas_desde_la_red_de_los_aparatos_sin_guardar_direcciones(
    sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    """Escenario de AC-42.25: la tablet de La Ceiba en el Wi-Fi del local; Ana se une desde ese
    Wi-Fi y Beto con datos: el día de La Ceiba suma 1 de 2 y no queda ninguna dirección."""
    wifi, datos = "203.0.113.7", "198.51.100.20"
    tablet, valor = await autorizar(sesion, ceiba["restaurante"].id)
    # El aparato deja la huella de su red al renovar su último uso (como mucho cada 5 min).
    await _sql(
        sesion,
        "UPDATE aparato_personal SET ultimo_uso_en = clock_timestamp() - interval '10 minutes' "
        "WHERE id = :a",
        a=tablet.id,
    )
    from app.core.seguridad import leer_credencial_aparato

    await aparatos.comprobar(sesion, leer_credencial_aparato(valor), red=wifi)
    huella = await sesion.scalar(
        select(AparatoPersonal.red_hash).where(AparatoPersonal.id == tablet.id)
    )
    assert huella == hash_ip(wifi, dia=datetime.now(UTC).date())
    dada = await _dar(sesion, ceiba)
    await entrada.entrar(sesion, None, llave=dada.token, red=wifi)
    await entrada.entrar(sesion, None, llave=dada.token, red=datos)
    await entrada.entrar(sesion, None, llave=dada.token, red=None)  # sin IP confiable
    conteo = await sesion.scalar(
        select(EntradaPorRed).where(EntradaPorRed.restaurante_id == ceiba["restaurante"].id)
    )
    assert conteo is not None and (conteo.unidos, conteo.desde_el_local) == (3, 1)
    volcado = (
        (
            await sesion.execute(
                text(
                    "SELECT row_to_json(e)::text FROM entrada_por_red e UNION ALL "
                    "SELECT row_to_json(a)::text FROM aparato_personal a UNION ALL "
                    "SELECT row_to_json(m)::text FROM miembro_sesion m"
                )
            )
        )
        .scalars()
        .all()
    )
    assert not any(wifi in fila or datos in fila for fila in volcado)


# ---------------------------------------------------------------------------
# Una mesa a la vez, al unirse (AC-34.1 con A5)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-34.1")
async def test_ya_estas_en_otra_mesa_sale_al_unirse_y_sin_el_codigo(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    """Lectura 11 de la Spec 004 y A5: Ana, en la mesa 7, escanea la 8 y ve su menú; al unirse
    con una llave de la 8 lee «Ya estás en la mesa 7 de La Ceiba», sin el código de la 7, y
    «Seguir en la mesa 7» vuelve con su pase."""
    ana = await _sentar(cliente, sesion, ceiba)
    vista = await ver(cliente, ceiba["ocho"].codigo_publico, ana)
    assert vista.status_code == 200 and vista.json()["soy_comensal"] is False
    assert (await ver(cliente, ceiba["siete"].codigo_publico, ana)).json()["soy_comensal"] is True
    llave_8 = await _dar(sesion, ceiba, "ocho")
    otra, _ = await unirse(cliente, ana, llave=llave_8.token)
    assert otra.status_code == 409
    error = otra.json()["error"]
    assert error["codigo"] == "YA_EN_OTRA_MESA"
    assert error["mensaje"] == "Ya estás en la mesa 7 de La Ceiba."
    assert error["detalles"] == {
        "mesa_numero": 7,
        "restaurante": {"nombre": "La Ceiba", "slug": ceiba["restaurante"].slug},
        "puede_cambiarse": True,
        "puede_llamar": True,
        "sesion_id": str(verificar_token_invitado(ana).sesion_id),
    }
    assert ceiba["siete"].codigo_publico not in otra.text
    assert (await _llave(sesion, llave_8.id)).entradas_qr == 0  # no gastó la llave de la 8
    sigue = await cliente.get(f"{P}/sesion", headers=con_token(ana))
    assert sigue.status_code == 200


async def test_la_ruta_de_unirse_sin_codigo_ni_llave_es_422(cliente: AsyncClient) -> None:
    for cuerpo in ({}, {"cifras": "123456"}, {"llave": "x", "cifras": "1", "codigo_mesa": "y"}):
        respuesta = await cliente.post(f"{P}/sesion/entrar", json=cuerpo, headers={SIN_LLAVE: "1"})
        assert respuesta.status_code == 422, cuerpo
