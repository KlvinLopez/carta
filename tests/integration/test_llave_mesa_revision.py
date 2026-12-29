"""T-4.22 · ronda 1 de revisión: lo que se arregló en unirse con la llave, con la transacción
por prueba (las carreras con dos conexiones reales están en `test_llave_mesa_carreras.py`).

- B1, I5 y M1: lo armado sube en la transacción de la entrada; nada de lo armado deja a la
  persona sin su pase.
- I1: la misma `Idempotency-Key` repite la entrada sin gastar otro lugar.
- I2: quien ya está dentro reanuda aunque su llave ya no valga.
- I3: las cifras de una llave que ya no vale no apagan las de la nueva.
- M2: un pase de otra mesa no toma el candado de la sesión.
- Huecos de criterios de la lente de pruebas (I11).
"""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.publico import limites
from app.core.errores import ErrorCarta
from app.core.seguridad import verificar_token_invitado
from app.db.models import (
    AparatoPersonal,
    ClaveIdempotencia,
    Comanda,
    ConteoPlatilloDia,
    EntradaPorRed,
    EventoAnalitica,
    LlaveMesa,
    LoteAnalitica,
    MiembroSesion,
    RolOperador,
    SesionGrupal,
    Usuario,
    VisitaAnalitica,
)
from app.services import entrada, llaves, orden
from app.services import sesion as servicio_sesion
from app.services.analitica import hash_ip
from tests.aparato_pruebas import autorizar, galleta
from tests.auth_pruebas import cabecera_de as cabecera_de_operador
from tests.borde import activar, via_borde
from tests.fabricas import crear_operador, crear_restaurante
from tests.integration.test_llave_mesa import (
    TABLAS_QUE_NO_TOCA_VER,
    _cerrado_ahora,
    _codigo,
    _comoda,
    _dar,
    _llave,
    _sentar,
    _sql,
    ceiba,
    ver,
)
from tests.invitado_pruebas import P, con_token, sin_request_id, token_de
from tests.llave_pruebas import SIN_LLAVE
from tests.personal_pruebas import cabecera_de

__all__ = ["ceiba"]  # la fixture se usa por nombre


async def unirse(
    cliente: AsyncClient,
    token: str | None = None,
    *,
    clave: str | None = None,
    **cuerpo: Any,
) -> tuple[Response, str | None]:
    cabeceras = {SIN_LLAVE: "1", **con_token(token)}
    if clave is not None:
        cabeceras["Idempotency-Key"] = clave
    respuesta = await cliente.post(f"{P}/sesion/entrar", json=cuerpo, headers=cabeceras)
    return respuesta, token_de(respuesta) if respuesta.status_code == 200 else None


async def _miembros(sesion: AsyncSession, mesa_id: UUID) -> int:
    return int(
        await sesion.scalar(
            select(func.count())
            .select_from(MiembroSesion)
            .join(SesionGrupal, SesionGrupal.id == MiembroSesion.sesion_id)
            .where(SesionGrupal.mesa_id == mesa_id)
        )
        or 0
    )


async def _platillos(
    sesion: AsyncSession, ceiba: dict[str, Any], fabrica_categoria: Any, fabrica_platillo: Any
) -> dict[str, Any]:
    categoria = await fabrica_categoria(ceiba["restaurante"])
    otro = await crear_restaurante(sesion, nombre="Otro")
    categoria_otro = await fabrica_categoria(otro)
    return {
        "tacos": await fabrica_platillo(ceiba["restaurante"], categoria, nombre="Tacos"),
        "agotado": await fabrica_platillo(ceiba["restaurante"], categoria, disponible=False),
        "ajeno": await fabrica_platillo(otro, categoria_otro, nombre="Ajeno"),
    }


# ---------------------------------------------------------------------------
# B1, I5 y M1: lo armado
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-42.6")
@pytest.mark.parametrize(
    "armado",
    [
        ["agotado", "tacos"],
        ["malo", "malo", "tacos"],
        ["ajeno", "tacos"],
        ["cantidad_cero", "tacos"],
        ["cantidad_enorme", "tacos"],
        ["nota_sucia", "tacos"],
        ["nota_larga", "tacos"],
    ],
)
async def test_lo_que_no_sube_nunca_deja_a_la_persona_sin_su_pase(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: dict[str, Any],
    fabrica_categoria: Any,
    fabrica_platillo: Any,
    armado: list[str],
) -> None:
    """B1 y M1: un platillo que no sube antes de otro (agotado, que no existe, de otro
    restaurante, con una cantidad o una nota que no se pueden pedir) va a `no_subieron`, la
    persona entra con su pase, un solo comensal, un solo lugar gastado y los tacos en su orden."""
    platillos = await _platillos(sesion, ceiba, fabrica_categoria, fabrica_platillo)
    tacos = platillos["tacos"]
    malo = uuid4()
    items: list[dict[str, Any]] = []
    esperados: list[str] = []
    for nombre in armado:
        if nombre == "tacos":
            items.append({"platillo_id": str(tacos.id), "cantidad": 2})
            continue
        if nombre == "malo":
            item = {"platillo_id": str(malo)}
        elif nombre in ("agotado", "ajeno"):
            item = {"platillo_id": str(platillos[nombre].id)}
        elif nombre == "cantidad_cero":
            item = {"platillo_id": str(tacos.id), "cantidad": 0}
        elif nombre == "cantidad_enorme":
            item = {"platillo_id": str(tacos.id), "cantidad": 5000}
        elif nombre == "nota_sucia":
            item = {"platillo_id": str(tacos.id), "notas": "sin\u0000cebolla"}
        else:
            item = {"platillo_id": str(tacos.id), "notas": "x" * 141}
        items.append(item)
        esperados.append(item["platillo_id"])
    dada = await _dar(sesion, ceiba)
    respuesta, ana = await unirse(
        cliente, codigo_mesa=ceiba["siete"].codigo_publico, cifras=dada.cifras, orden=items
    )
    assert respuesta.status_code == 200, respuesta.text
    assert ana is not None
    assert respuesta.json()["no_subieron"] == esperados
    assert "Otro" not in respuesta.text and "Ajeno" not in respuesta.text
    assert await _miembros(sesion, ceiba["siete"].id) == 1
    assert (await _llave(sesion, dada.id)).entradas_cifras == 1
    mia = await orden.mi_orden(sesion, verificar_token_invitado(ana))
    assert mia is not None and [(i.platillo_id, i.cantidad) for i in mia.items] == [(tacos.id, 2)]


@pytest.mark.ac("AC-42.6")
async def test_un_error_de_la_base_en_lo_armado_no_deshace_la_entrada(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: dict[str, Any],
    fabrica_categoria: Any,
    fabrica_platillo: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """B1 (lente de seguridad): un error que no es `ErrorCarta` (aquí una división entre cero
    de la base, como lo sería un 40P01 o un `statement_timeout`) en el primer platillo: la
    persona entra con su pase y el error no sale en la respuesta."""
    platillos = await _platillos(sesion, ceiba, fabrica_categoria, fabrica_platillo)
    tacos, agotado = platillos["tacos"], platillos["agotado"]
    await _sql(sesion, "UPDATE platillo SET disponible = true WHERE id = :p", p=agotado.id)
    original = orden.insertar_item

    async def falla(s: AsyncSession, contexto: Any, platillo_id: UUID, *a: Any, **k: Any) -> Any:
        if platillo_id == agotado.id:
            await s.execute(text("SELECT 1 / 0"))
        return await original(s, contexto, platillo_id, *a, **k)

    monkeypatch.setattr(orden, "insertar_item", falla)
    dada = await _dar(sesion, ceiba)
    respuesta, ana = await unirse(
        cliente,
        llave=dada.token,
        orden=[{"platillo_id": str(agotado.id)}, {"platillo_id": str(tacos.id)}],
    )
    assert respuesta.status_code == 200, respuesta.text
    assert ana is not None
    assert respuesta.json()["no_subieron"] == [str(agotado.id)]
    assert "division" not in respuesta.text.lower()
    mia = await orden.mi_orden(sesion, verificar_token_invitado(ana))
    assert mia is not None and [i.platillo_id for i in mia.items] == [tacos.id]


@pytest.mark.ac("AC-42.6")
async def test_mas_de_cincuenta_armados_suben_los_primeros_y_los_demas_no(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: dict[str, Any],
    fabrica_categoria: Any,
    fabrica_platillo: Any,
) -> None:
    """M1: 51 platillos armados no dejan fuera a la persona; el que pasa de 50 no sube."""
    categoria = await fabrica_categoria(ceiba["restaurante"])
    platillos = [await fabrica_platillo(ceiba["restaurante"], categoria) for _ in range(51)]
    await _sql(sesion, "UPDATE ajuste_restaurante SET max_comensales = max_comensales")
    dada = await _dar(sesion, ceiba)
    respuesta, _ = await unirse(
        cliente, llave=dada.token, orden=[{"platillo_id": str(p.id)} for p in platillos]
    )
    assert respuesta.status_code == 200, respuesta.text
    assert str(platillos[-1].id) in respuesta.json()["no_subieron"]


@pytest.mark.ac("AC-42.6")
async def test_quien_reanuda_con_lo_armado_no_lo_sube_otra_vez(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: dict[str, Any],
    fabrica_categoria: Any,
    fabrica_platillo: Any,
) -> None:
    """I11 (AC-42.6): recargar con la misma copia armada reanuda sin duplicar la orden."""
    tacos = (await _platillos(sesion, ceiba, fabrica_categoria, fabrica_platillo))["tacos"]
    dada = await _dar(sesion, ceiba)
    armado = [{"platillo_id": str(tacos.id), "cantidad": 2}]
    _, ana = await unirse(cliente, llave=dada.token, orden=armado)
    assert ana is not None
    otra_vez, _ = await unirse(
        cliente, ana, codigo_mesa=ceiba["siete"].codigo_publico, orden=armado
    )
    assert otra_vez.status_code == 200, otra_vez.text
    mia = await orden.mi_orden(sesion, verificar_token_invitado(ana))
    assert mia is not None and [(i.platillo_id, i.cantidad) for i in mia.items] == [(tacos.id, 2)]


@pytest.mark.ac("AC-42.6")
async def test_la_llave_con_el_codigo_de_otra_mesa_entra_a_la_de_la_llave(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    """I11 (AC-42.6): el QR de la llave de la 7 con el código de la 8 en el cuerpo entra a la 7."""
    dada = await _dar(sesion, ceiba)
    respuesta, _ = await unirse(cliente, llave=dada.token, codigo_mesa=ceiba["ocho"].codigo_publico)
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["sesion"]["mesa"]["numero"] == 7


# ---------------------------------------------------------------------------
# I1: la misma `Idempotency-Key`
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-42.6")
@pytest.mark.parametrize("via", ["qr", "cifras"])
async def test_repetir_el_intento_sin_cookie_devuelve_la_misma_entrada(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any], via: str
) -> None:
    """I1: la respuesta se perdió con mala señal y el teléfono repite el intento sin cookie con
    la misma clave: el mismo comensal, su pase otra vez, un solo lugar gastado. Con la llave de
    un comensal (cupo 1), una clave nueva ya no entra."""
    anfitriona = await _sentar(cliente, sesion, ceiba)
    dada = await llaves.dar_del_comensal(sesion, verificar_token_invitado(anfitriona))
    cuerpo: dict[str, Any] = (
        {"llave": dada.token}
        if via == "qr"
        else {"codigo_mesa": ceiba["siete"].codigo_publico, "cifras": dada.cifras}
    )
    primera, pase = await unirse(cliente, clave="intento-1", **cuerpo)
    assert primera.status_code == 200, primera.text
    otra_vez, pase_otra_vez = await unirse(cliente, clave="intento-1", **cuerpo)
    assert otra_vez.status_code == 200, otra_vez.text
    assert otra_vez.headers.get("Idempotent-Replay") == "true"
    assert otra_vez.json()["miembro"]["id"] == primera.json()["miembro"]["id"]
    assert pase and pase_otra_vez
    assert verificar_token_invitado(pase_otra_vez).miembro_id == UUID(
        primera.json()["miembro"]["id"]
    )
    fila = await _llave(sesion, dada.id)
    assert fila.entradas_qr + fila.entradas_cifras == 1
    assert await _miembros(sesion, ceiba["siete"].id) == 2
    # La fila guarda sólo ids: ni la llave ni el pase en claro.
    guardadas = (await sesion.scalars(select(ClaveIdempotencia.respuesta))).all()
    texto = json.dumps(list(guardadas))
    assert dada.token not in texto and dada.cifras not in texto and str(pase) not in texto
    nueva, _ = await unirse(cliente, clave="intento-2", **cuerpo)
    assert _codigo(nueva) == "LLAVE_VENCIDA"


# ---------------------------------------------------------------------------
# I2: quien ya está dentro reanuda
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-42.6", "AC-42.9")
@pytest.mark.parametrize("via", ["qr", "cifras"])
async def test_quien_ya_esta_dentro_reanuda_aunque_su_llave_ya_no_valga(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any], via: str
) -> None:
    """I2: Carla entró con la llave de un comensal (cupo 1) y recarga con su cookie y la misma
    llave: reanuda. Con cifras, además, no cuenta un intento en las llaves de la mesa."""
    anfitriona = await _sentar(cliente, sesion, ceiba)
    dada = await llaves.dar_del_comensal(sesion, verificar_token_invitado(anfitriona))
    cuerpo: dict[str, Any] = (
        {"llave": dada.token}
        if via == "qr"
        else {"codigo_mesa": ceiba["siete"].codigo_publico, "cifras": dada.cifras}
    )
    entra, carla = await unirse(cliente, **cuerpo)
    assert entra.status_code == 200 and carla
    del_personal = await _dar(sesion, ceiba)
    otra_vez, _ = await unirse(cliente, carla, **cuerpo)
    assert otra_vez.status_code == 200, otra_vez.text
    assert otra_vez.json()["miembro"]["id"] == entra.json()["miembro"]["id"]
    assert (await _llave(sesion, del_personal.id)).intentos == 0
    assert await _miembros(sesion, ceiba["siete"].id) == 2


# ---------------------------------------------------------------------------
# I3: cifras de una llave que ya no vale
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-42.8", "AC-42.9")
async def test_los_digitos_de_la_llave_sustituida_no_apagan_la_nueva(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """I3: Marisol toca «Dar entrada» dos veces; cinco comensales teclean las cifras de la
    primera: «Esa entrada ya no vale» y la nueva sigue con sus cifras encendidas."""
    sorteo = iter(["111111", "222222"])
    monkeypatch.setattr(llaves, "nuevas_cifras", lambda: next(sorteo))
    primera = await _dar(sesion, ceiba)
    segunda = await _dar(sesion, ceiba)
    for _ in range(llaves.INTENTOS_CIFRAS + 1):
        vieja, _ = await unirse(
            cliente, codigo_mesa=ceiba["siete"].codigo_publico, cifras=primera.cifras
        )
        assert _codigo(vieja) == "LLAVE_VENCIDA"
    fila = await _llave(sesion, segunda.id)
    assert (fila.intentos, fila.cifras_apagadas_en) == (0, None)
    entra, _ = await unirse(
        cliente, codigo_mesa=ceiba["siete"].codigo_publico, cifras=segunda.cifras
    )
    assert entra.status_code == 200, entra.text


@pytest.mark.ac("AC-42.8")
async def test_un_guion_sin_llave_vigente_no_apaga_las_cifras_de_la_siguiente_llave(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    """I3: un guion teclea cinco códigos en la mesa 7 sin ninguna llave en curso; la llave que
    Marisol da después nace con sus cifras encendidas."""
    for n in range(llaves.INTENTOS_CIFRAS):
        respuesta, _ = await unirse(
            cliente, codigo_mesa=ceiba["siete"].codigo_publico, cifras=f"{n:06d}"
        )
        assert _codigo(respuesta) == "CODIGO_INCORRECTO"
    dada = await _dar(sesion, ceiba)
    assert (await _llave(sesion, dada.id)).intentos == 0
    entra, _ = await unirse(cliente, codigo_mesa=ceiba["siete"].codigo_publico, cifras=dada.cifras)
    assert entra.status_code == 200, entra.text


@pytest.mark.ac("AC-42.8")
async def test_cuatro_equivocadas_y_la_buena_entra_la_quinta_apaga(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    """I11 (AC-42.8): cuatro equivocadas y la correcta entra; la quinta equivocada apaga las
    cifras (el QR sigue); en la 8 nadie cuenta un intento; la llave de un comensal también."""
    dada = await _dar(sesion, ceiba)
    ocho = await _dar(sesion, ceiba, "ocho")
    codigo = ceiba["siete"].codigo_publico
    malas = [c for c in (f"{n:06d}" for n in range(20)) if c != dada.cifras]
    for mala in malas[:4]:
        assert _codigo((await unirse(cliente, codigo_mesa=codigo, cifras=mala))[0]) == (
            "CODIGO_INCORRECTO"
        )
    buena, ana = await unirse(cliente, codigo_mesa=codigo, cifras=dada.cifras)
    assert buena.status_code == 200 and ana
    del_comensal = await llaves.dar_del_comensal(sesion, verificar_token_invitado(ana))
    assert _codigo((await unirse(cliente, codigo_mesa=codigo, cifras=malas[4]))[0]) == (
        "CODIGO_INCORRECTO"
    )
    personal = await _llave(sesion, dada.id)
    assert personal.cifras_apagadas_en is not None
    comensal = await _llave(sesion, del_comensal.id)
    assert comensal.intentos == 1 and comensal.cifras_apagadas_en is None
    assert (await _llave(sesion, ocho.id)).intentos == 0
    apagada, _ = await unirse(cliente, codigo_mesa=codigo, cifras=dada.cifras)
    assert _codigo(apagada) == "CODIGO_INCORRECTO"
    por_qr, _ = await unirse(cliente, llave=dada.token)
    assert por_qr.status_code == 200, por_qr.text
    for mala in malas[5:9]:
        await unirse(cliente, codigo_mesa=codigo, cifras=mala)
    assert (await _llave(sesion, del_comensal.id)).cifras_apagadas_en is not None


# ---------------------------------------------------------------------------
# M2: un pase de otra mesa no toma candados
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-42.12")
async def test_un_pase_de_otra_mesa_no_toma_el_candado_de_la_sesion(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """M2: Ana salió de la mesa 8 y escanea la 7 (abierta) sin llave: «pide la entrada» sin
    tomar el candado de ninguna sesión."""
    await _sentar(cliente, sesion, ceiba)  # la 7 abierta
    ana = await _sentar(cliente, sesion, ceiba, "ocho")
    salir = await cliente.post(f"{P}/mesa/salir", headers=con_token(ana))
    assert salir.status_code == 204, salir.text
    llamadas: list[Any] = []
    original = entrada._sesion_de_la_mesa

    async def contar(*a: Any, **k: Any) -> Any:
        llamadas.append(a)
        return await original(*a, **k)

    monkeypatch.setattr(entrada, "_sesion_de_la_mesa", contar)
    respuesta, _ = await unirse(cliente, ana, codigo_mesa=ceiba["siete"].codigo_publico)
    assert _codigo(respuesta) == "LLAVE_NECESARIA"
    assert llamadas == []


# ---------------------------------------------------------------------------
# I11: huecos de criterios
# ---------------------------------------------------------------------------


async def _estado_de_la_7(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any], estado: str
) -> None:
    siete = ceiba["siete"]
    if estado == "libre":
        return
    if estado == "llave_en_curso":
        await _dar(sesion, ceiba)
        return
    await _sentar(cliente, sesion, ceiba)
    if estado == "cuenta_cerrada":
        await _sql(
            sesion,
            "UPDATE sesion_grupal SET estado = 'cuenta_cerrada', cuenta_cerrada_en = now() "
            "WHERE mesa_id = :m",
            m=siete.id,
        )
    elif estado == "pagada":
        await _sql(
            sesion,
            "UPDATE sesion_grupal SET estado = 'pagada', cuenta_cerrada_en = now(), "
            "pagada_en = now() WHERE mesa_id = :m",
            m=siete.id,
        )


@pytest.mark.ac("AC-42.1", "AC-42.3")
@pytest.mark.parametrize(
    "estado", ["libre", "llave_en_curso", "abierta", "cuenta_cerrada", "pagada"]
)
async def test_ver_responde_lo_mismo_en_todos_los_estados_y_no_escribe(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any], estado: str
) -> None:
    """I11 (AC-42.1, AC-42.3): `ver` de la 7 en cada estado da el mismo cuerpo que el de la 8
    libre (salvo el número), sin `request_id` y sin ninguna cookie; no escribe ni la analítica
    ni una clave de idempotencia, y la versión del piso no cambia."""
    marisol = await cabecera_de(sesion, ceiba["marisol"])
    await _estado_de_la_7(cliente, sesion, ceiba, estado)
    tablas = (
        *TABLAS_QUE_NO_TOCA_VER,
        EventoAnalitica,
        VisitaAnalitica,
        ConteoPlatilloDia,
        LoteAnalitica,
        ClaveIdempotencia,
    )

    async def contar() -> dict[str, Any]:
        return {
            t.__tablename__: await sesion.scalar(select(func.count()).select_from(t))
            for t in tablas
        }

    antes = await contar()
    piso_antes = (await cliente.get("/api/v1/op/mesas", headers=marisol)).headers.get("ETag")
    siete = await ver(cliente, ceiba["siete"].codigo_publico)
    ocho = await ver(cliente, ceiba["ocho"].codigo_publico)
    for respuesta in (siete, ocho):
        assert respuesta.status_code == 200, respuesta.text
        assert "set-cookie" not in respuesta.headers
    cuerpo_siete = dict(siete.json())
    cuerpo_ocho = dict(ocho.json())
    assert (cuerpo_siete.pop("mesa_numero"), cuerpo_ocho.pop("mesa_numero")) == (7, 8)
    assert cuerpo_siete == cuerpo_ocho
    assert await contar() == antes
    piso = (await cliente.get("/api/v1/op/mesas", headers=marisol)).headers.get("ETag")
    assert piso == piso_antes


async def _condicion(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any], condicion: str
) -> None:
    siete = ceiba["siete"]
    if condicion == "fuera_de_horario":
        await _sql(
            sesion,
            "UPDATE restaurante SET horarios = CAST(:h AS jsonb) WHERE id = :r",
            h=json.dumps(_cerrado_ahora()),
            r=ceiba["restaurante"].id,
        )
        await sesion.refresh(ceiba["restaurante"])
        return
    await _sentar(cliente, sesion, ceiba)
    if condicion == "entrada_cerrada":
        consulta = "UPDATE sesion_grupal SET entrada_cerrada = true WHERE mesa_id = :m"
    elif condicion == "rojo":
        consulta = (
            "UPDATE sesion_grupal SET ultima_actividad_en = now() - interval '5 hours', "
            "ultima_accion_en = now() - interval '5 hours', inicio = now() - interval '5 hours' "
            "WHERE mesa_id = :m"
        )
    else:  # pagada sin limpiar
        consulta = (
            "UPDATE sesion_grupal SET estado = 'pagada', cuenta_cerrada_en = now(), "
            "pagada_en = now() WHERE mesa_id = :m"
        )
    await _sql(sesion, consulta, m=siete.id)


@pytest.mark.ac("AC-42.12")
@pytest.mark.parametrize("variante", ["segura", "comoda"])
@pytest.mark.parametrize("condicion", ["entrada_cerrada", "rojo", "fuera_de_horario", "pagada"])
async def test_cada_condicion_pide_la_llave_sin_escribir_nada(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: dict[str, Any],
    condicion: str,
    variante: str,
) -> None:
    """I11 (AC-42.12): cada condición por separado, en las dos variantes: sin llave, la misma
    respuesta `LLAVE_NECESARIA`, sin solicitud, sin aviso y sin comensal nuevo."""
    if variante == "comoda":
        await _comoda(sesion, ceiba)
    await _condicion(cliente, sesion, ceiba, condicion)
    antes = {
        t.__tablename__: await sesion.scalar(select(func.count()).select_from(t))
        for t in TABLAS_QUE_NO_TOCA_VER
    }
    respuesta, _ = await unirse(cliente, codigo_mesa=ceiba["siete"].codigo_publico)
    assert _codigo(respuesta) == "LLAVE_NECESARIA", respuesta.text
    referencia, _ = await unirse(cliente, codigo_mesa=ceiba["ocho"].codigo_publico)
    if variante == "segura" or condicion == "fuera_de_horario":
        assert sin_request_id(respuesta.json()) == sin_request_id(referencia.json())
    despues = {
        t.__tablename__: await sesion.scalar(select(func.count()).select_from(t))
        for t in TABLAS_QUE_NO_TOCA_VER
    }
    if variante == "segura" or condicion == "fuera_de_horario":
        assert despues == antes
    else:  # en la cómoda la 8 libre abre por la ventana: sólo la 7 se queda igual
        for tabla in ("solicitud_entrada", "llamada_mesero", "llave_mesa"):
            assert despues[tabla] == antes[tabla], tabla


@pytest.mark.ac("AC-42.11")
async def test_ni_las_cifras_ni_el_secreto_quedan_en_la_base_ni_en_la_respuesta(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """I11 (AC-42.11): unirse con el QR y con las cifras no las repite en la respuesta ni en
    `Set-Cookie`; ninguna fila de ninguna tabla las guarda (como valor entero o como subcadena,
    el secreto); un 422 con una llave real no la devuelve."""
    sorteo = iter(["739164", "582047"])
    monkeypatch.setattr(llaves, "nuevas_cifras", lambda: next(sorteo))
    dada = await _dar(sesion, ceiba)
    otra = await _dar(sesion, ceiba, "ocho")
    por_qr, _ = await unirse(cliente, llave=dada.token)
    por_cifras, _ = await unirse(
        cliente, codigo_mesa=ceiba["ocho"].codigo_publico, cifras=otra.cifras
    )
    for respuesta, secreto in ((por_qr, dada.token), (por_cifras, otra.cifras)):
        assert respuesta.status_code == 200, respuesta.text
        assert secreto not in respuesta.text
        assert all(secreto not in c for c in respuesta.headers.get_list("set-cookie"))
    tablas = (
        await sesion.scalars(
            text(
                "SELECT tablename FROM pg_tables WHERE schemaname = 'public' "
                "AND tablename <> 'alembic_version'"
            )
        )
    ).all()
    for tabla in tablas:
        filas = (await sesion.execute(text(f'SELECT row_to_json(t)::text FROM "{tabla}" t'))).all()
        for (fila,) in filas:
            assert dada.token not in fila and otra.token not in fila, tabla
            for cifras in (dada.cifras, otra.cifras):
                assert f'"{cifras}"' not in fila and f":{cifras}," not in fila, tabla
    invalido = await cliente.post(
        f"{P}/sesion/entrar",
        json={"llave": dada.token, "minutos_menu": "muchos"},
        headers={SIN_LLAVE: "1"},
    )
    assert invalido.status_code == 422
    assert dada.token not in invalido.text


@pytest.mark.ac("AC-42.5")
async def test_agregar_a_alguien_pide_un_comensal_que_sigue_pidiendo(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    """I11 (AC-42.5) y S2: «Agregar a alguien» con la cuenta propia cerrada o la de la mesa
    cerrada da 409 `CUENTA_CERRADA`; fuera de la mesa, 403 `FUERA_DE_LA_MESA`; con la mesa
    cerrada, 410. La llave de un comensal que cerró su
    cuenta ya no mete a nadie."""
    ana = await _sentar(cliente, sesion, ceiba)
    beto = await _sentar(cliente, sesion, ceiba)
    dada_de_beto = await cliente.post(f"{P}/mesa/agregar", headers=con_token(beto))
    assert dada_de_beto.status_code == 201, dada_de_beto.text
    beto_id = verificar_token_invitado(beto).miembro_id
    await _sql(
        sesion,
        "UPDATE miembro_sesion SET estado = 'cuenta_cerrada', cuenta_cerrada_en = now() "
        "WHERE id = :m",
        m=beto_id,
    )
    limites.agregar_por_miembro.vaciar()  # el enfriamiento (M3) tiene su propia prueba
    cerrada = await cliente.post(f"{P}/mesa/agregar", headers=con_token(beto))
    assert (cerrada.status_code, cerrada.json()["error"]["codigo"]) == (409, "CUENTA_CERRADA")
    secreto = dada_de_beto.json()["enlace"].split("#", 1)[1]
    ya_no, _ = await unirse(cliente, llave=secreto)
    assert _codigo(ya_no) == "LLAVE_VENCIDA"
    # Un comensal fuera de la mesa.
    await _sql(
        sesion,
        "UPDATE miembro_sesion SET estado = 'retirado', retirado_en = now() WHERE id = :m",
        m=beto_id,
    )
    fuera = await cliente.post(f"{P}/mesa/agregar", headers=con_token(beto))
    assert (fuera.status_code, fuera.json()["error"]["codigo"]) == (403, "FUERA_DE_LA_MESA")
    # La cuenta de la mesa cerrada.
    await _sql(
        sesion,
        "UPDATE sesion_grupal SET estado = 'cuenta_cerrada', cuenta_cerrada_en = now() "
        "WHERE mesa_id = :m",
        m=ceiba["siete"].id,
    )
    mesa_cerrada = await cliente.post(f"{P}/mesa/agregar", headers=con_token(ana))
    assert mesa_cerrada.json()["error"]["codigo"] == "CUENTA_CERRADA"
    # La mesa ya terminó.
    await _sql(
        sesion,
        "UPDATE sesion_grupal SET estado = 'cerrada', fin = now() WHERE mesa_id = :m",
        m=ceiba["siete"].id,
    )
    terminada = await cliente.post(f"{P}/mesa/agregar", headers=con_token(ana))
    assert terminada.status_code == 410, terminada.text


@pytest.mark.ac("AC-42.5", "AC-42.10")
async def test_la_del_personal_y_la_de_cada_comensal_conviven(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    """I11 (lectura 2): una vigente del personal y una por comensal en la misma mesa; dar otra
    sólo sustituye la suya."""
    ana = await _sentar(cliente, sesion, ceiba)
    beto = await _sentar(cliente, sesion, ceiba)
    del_personal = await _dar(sesion, ceiba)
    de_ana = await llaves.dar_del_comensal(sesion, verificar_token_invitado(ana))
    de_beto = await llaves.dar_del_comensal(sesion, verificar_token_invitado(beto))
    otra_de_ana = await llaves.dar_del_comensal(sesion, verificar_token_invitado(ana))
    assert (await _llave(sesion, de_ana.id)).sustituida_en is not None
    for vigente in (del_personal, de_beto, otra_de_ana):
        assert (await _llave(sesion, vigente.id)).sustituida_en is None
    otra_del_personal = await _dar(sesion, ceiba)
    assert (await _llave(sesion, del_personal.id)).sustituida_en is not None
    for vigente in (de_beto, otra_de_ana, otra_del_personal):
        assert (await _llave(sesion, vigente.id)).sustituida_en is None


@pytest.mark.ac("AC-42.4", "AC-42.5", "AC-42.9")
async def test_las_vigencias_son_tres_y_dos_minutos_y_un_segundo_tarde_ya_no_vale(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    """I11 (AC-42.4, AC-42.5, AC-42.9): la del personal dura 3 min y la de un comensal 2 min,
    contra la hora de la base; vencida por un segundo, ya no vale."""
    ana = await _sentar(cliente, sesion, ceiba)
    del_personal = await _dar(sesion, ceiba)
    fila = await _llave(sesion, del_personal.id)
    assert fila.vence_en - fila.creada_en == timedelta(minutes=3)
    de_ana = await llaves.dar_del_comensal(sesion, verificar_token_invitado(ana))
    fila = await _llave(sesion, de_ana.id)
    assert fila.vence_en - fila.creada_en == timedelta(minutes=2)
    await _sql(
        sesion,
        "UPDATE llave_mesa SET creada_en = clock_timestamp() - interval '181 seconds', "
        "vence_en = clock_timestamp() - interval '1 second' WHERE id = :l",
        l=del_personal.id,
    )
    vencida, _ = await unirse(cliente, llave=del_personal.token)
    assert _codigo(vencida) == "LLAVE_VENCIDA"


@pytest.mark.ac("AC-42.13")
async def test_la_ventana_comoda_dura_veinte_minutos_y_la_cierra_la_cocina(
    sesion: AsyncSession,
    ceiba: dict[str, Any],
    fabrica_categoria: Any,
    fabrica_platillo: Any,
) -> None:
    """I11 (AC-42.13): con la cómoda, a los 19 min 59 s de abierta se entra sin llave y a los
    20 min ya no; una comanda `abierta` no cierra la ventana, una atendida sí; con la cuenta
    cerrada se pide la llave."""
    await _comoda(sesion, ceiba)
    categoria = await fabrica_categoria(ceiba["restaurante"])
    tacos = await fabrica_platillo(ceiba["restaurante"], categoria)
    codigo = ceiba["siete"].codigo_publico  # el objeto expira con cada `rollback()`
    inicio = servicio_sesion.hora_actual()
    ana = await entrada.entrar(sesion, codigo, ahora=inicio)
    sesion_id = ana.sesion.id  # un `rollback()` de los errores esperados expira la fila
    await orden.agregar(sesion, ana.invitado, tacos.id)
    await orden.confirmar(sesion, ana.invitado)
    assert await sesion.scalar(select(Comanda.estado).where(Comanda.sesion_id == sesion_id)) == (
        "abierta"
    )
    casi = await entrada.entrar(sesion, codigo, ahora=inicio + timedelta(minutes=19, seconds=59))
    assert not casi.reanudada
    with pytest.raises(ErrorCarta) as tarde:
        await entrada.entrar(sesion, codigo, ahora=inicio + timedelta(minutes=20))
    assert tarde.value.codigo == "LLAVE_NECESARIA"
    await _sql(
        sesion,
        "UPDATE comanda SET estado = 'atendida', atendida_en = now() WHERE sesion_id = :s",
        s=sesion_id,
    )
    with pytest.raises(ErrorCarta) as atendida:
        await entrada.entrar(sesion, codigo, ahora=inicio + timedelta(minutes=1))
    assert atendida.value.codigo == "LLAVE_NECESARIA"
    await _sql(
        sesion,
        "UPDATE sesion_grupal SET estado = 'cuenta_cerrada', cuenta_cerrada_en = now() "
        "WHERE id = :s",
        s=sesion_id,
    )
    with pytest.raises(ErrorCarta) as cerrada:
        await entrada.entrar(sesion, codigo, ahora=inicio)
    assert cerrada.value.codigo == "LLAVE_NECESARIA"


# ---------------------------------------------------------------------------
# I9: la red del local por HTTP
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-42.25")
async def test_la_red_del_local_se_cuenta_por_http_sin_guardar_direcciones(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """I9: la tablet de La Ceiba pide algo de `/op` desde el Wi-Fi del local (por el borde) y
    deja la huella de su red; Ana se une desde ese Wi-Fi y suma «desde el local»; Beto, con
    datos, no; una petición sin la cabecera del borde (cubo `DIRECTO`) tampoco, y una con el
    borde pero sin `CF-Connecting-IP` (cubo `DESCONOCIDA`) no deja ni compara huella."""
    activar(monkeypatch)
    wifi, datos = "203.0.113.7", "198.51.100.20"
    tablet, valor = await autorizar(sesion, ceiba["restaurante"].id)

    async def renovar(cabeceras: dict[str, str]) -> None:
        await _sql(
            sesion,
            "UPDATE aparato_personal SET ultimo_uso_en = clock_timestamp() - interval "
            "'10 minutes', red_hash = NULL WHERE id = :a",
            a=tablet.id,
        )
        await cliente.get("/api/v1/op/mesas", headers={**cabeceras, "Cookie": galleta(valor)})

    sin_ip = {"X-Carta-Borde": via_borde(wifi)["X-Carta-Borde"]}
    await renovar(sin_ip)
    assert (
        await sesion.scalar(select(AparatoPersonal.red_hash).where(AparatoPersonal.id == tablet.id))
        is None
    )
    await renovar(via_borde(wifi))
    assert await sesion.scalar(
        select(AparatoPersonal.red_hash).where(AparatoPersonal.id == tablet.id)
    ) == hash_ip(wifi, dia=datetime.now(UTC).date())
    dada = await _dar(sesion, ceiba, cupo=6)
    for cabeceras in (via_borde(wifi), via_borde(datos), {}, sin_ip):
        respuesta = await cliente.post(
            f"{P}/sesion/entrar",
            json={"llave": dada.token},
            headers={SIN_LLAVE: "1", **cabeceras},
        )
        assert respuesta.status_code == 200, respuesta.text
    conteo = await sesion.scalar(
        select(EntradaPorRed).where(EntradaPorRed.restaurante_id == ceiba["restaurante"].id)
    )
    assert conteo is not None and (conteo.unidos, conteo.desde_el_local) == (4, 1)


@pytest.mark.ac("AC-42.25")
async def test_la_huella_de_ayer_sigue_reconociendo_la_red_al_cambiar_el_dia(
    sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    """I9: la tablet guardó su huella con la sal del día UTC anterior (antes de las 18:00 en
    México) y no la ha renovado: quien se une desde ese Wi-Fi después de medianoche UTC sigue
    contando «desde el local»."""
    wifi = "203.0.113.7"
    tablet, _ = await autorizar(sesion, ceiba["restaurante"].id)
    ayer = datetime.now(UTC).date() - timedelta(days=1)
    await _sql(
        sesion,
        "UPDATE aparato_personal SET red_hash = :h WHERE id = :a",
        h=hash_ip(wifi, dia=ayer),
        a=tablet.id,
    )
    dada = await _dar(sesion, ceiba)
    await entrada.entrar(sesion, None, llave=dada.token, red=wifi)
    conteo = await sesion.scalar(
        select(EntradaPorRed).where(EntradaPorRed.restaurante_id == ceiba["restaurante"].id)
    )
    assert conteo is not None and conteo.desde_el_local == 1


@pytest.mark.ac("AC-42.5")
async def test_agregar_a_alguien_tiene_un_enfriamiento_corto(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    """M3: una segunda llave del mismo comensal antes de 10 s da 429 con `Retry-After` y no
    crea fila; otro comensal no espera."""
    ana = await _sentar(cliente, sesion, ceiba)
    beto = await _sentar(cliente, sesion, ceiba)
    primera = await cliente.post(f"{P}/mesa/agregar", headers=con_token(ana))
    assert primera.status_code == 201, primera.text
    antes = await sesion.scalar(select(func.count()).select_from(LlaveMesa))
    segunda = await cliente.post(f"{P}/mesa/agregar", headers=con_token(ana))
    assert segunda.status_code == 429
    assert segunda.json()["error"]["codigo"] == "DEMASIADAS_PETICIONES"
    assert 1 <= int(segunda.headers["Retry-After"]) <= 10
    assert await sesion.scalar(select(func.count()).select_from(LlaveMesa)) == antes
    de_beto = await cliente.post(f"{P}/mesa/agregar", headers=con_token(beto))
    assert de_beto.status_code == 201, de_beto.text


@pytest.mark.ac("AC-42.14")
async def test_solo_el_dueno_elige_la_variante_de_entrada(
    cliente: AsyncClient, sesion: AsyncSession, ceiba: dict[str, Any]
) -> None:
    """S1: un gerente no pasa el restaurante a la cómoda (el 404 de siempre, nada cambia); sí
    cambia lo demás de los ajustes, y el dueño sí elige la variante."""
    restaurante = ceiba["restaurante"]
    gerente = await crear_operador(sesion, restaurante, rol=RolOperador.gerente)
    usuario_gerente = await sesion.get(Usuario, gerente.usuario_id)
    assert usuario_gerente is not None
    url = f"/api/v1/admin/restaurantes/{restaurante.id}"
    del_gerente = cabecera_de_operador(usuario_gerente.firebase_uid)
    cambio = await cliente.patch(url, json={"variante_entrada": "comoda"}, headers=del_gerente)
    assert cambio.status_code == 404, cambio.text
    await sesion.refresh(restaurante)
    assert restaurante.variante_entrada == "segura"
    otro = await cliente.patch(url, json={"telefono": "5550001111"}, headers=del_gerente)
    assert otro.status_code == 200, otro.text
    dueno = await sesion.get(Usuario, ceiba["lupe"].usuario_id)
    assert dueno is not None
    del_dueno = cabecera_de_operador(dueno.firebase_uid)
    elegido = await cliente.patch(url, json={"variante_entrada": "comoda"}, headers=del_dueno)
    assert elegido.status_code == 200, elegido.text
    assert elegido.json()["variante_entrada"] == "comoda"


@pytest.mark.ac("AC-42.4")
async def test_sin_seis_cifras_libres_el_503_dice_cuanto_esperar(
    cliente: AsyncClient,
    sesion: AsyncSession,
    ceiba: dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """T-4.133. Con 13 llaves vigentes como mucho por mesa, agotar las vueltas no pasa con datos:
    se deja al sorteo sin ninguna."""
    monkeypatch.setattr(llaves, "_VUELTAS_CIFRAS", 0)
    respuesta = await cliente.post(
        f"/api/v1/op/mesas/{ceiba['siete'].id}/dar-entrada",
        headers=await cabecera_de(sesion, ceiba["marisol"]),
        json={"sesion_id": None},
    )
    assert respuesta.status_code == 503, respuesta.text
    assert _codigo(respuesta) == "SERVICIO_OCUPADO"
    assert respuesta.headers["retry-after"] == "2"
