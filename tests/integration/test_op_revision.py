"""T-3.4, ronda de revisión de la maestra: la versión de `/op/mesas` cubre todo lo que cambia
(B1), `slug` mal formado (B2), origen de las escrituras (B3), `iat` con la base adelantada
(B4), caducidad en la línea (B5), límites de `/op` (B6), ids ajenos en su estado final,
restaurante y persona inactivos y tokens de otra audiencia (B7), mesas de baja (C1) y las
pruebas menores de C3.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from urllib.parse import quote
from uuid import uuid4

import jwt
import pytest
from httpx import AsyncClient
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.operacion import limites as limites_op
from app.api.publico.limites import DIRECTO
from app.core.config import settings
from app.core.seguridad import (
    CredencialPersonal,
    emitir_token_personal,
    verificar_token_personal,
)
from app.db.models import Comanda, Mesa, PersonalRestaurante, Platillo, Restaurante
from app.services import avisos, ciclo, entrada, orden
from app.services import comanda as servicio
from tests import fabricas
from tests.aparato_pruebas import aparatos_de_prueba, autorizar
from tests.borde import activar as activar_borde
from tests.borde import via_borde
from tests.ciclo_pruebas import de_personal, mesa_con_ronda
from tests.conftest import Fabrica
from tests.orden_pruebas import comensal
from tests.personal_pruebas import aparato_del_valor, cabecera_de, con_cookie_personal, token_de

OP = "/api/v1/op"
IP = "127.0.0.1"


async def _etag(cliente: AsyncClient, cabecera: dict[str, str]) -> str:
    respuesta = await cliente.get(f"{OP}/mesas", headers=cabecera)
    assert respuesta.status_code == 200, respuesta.text
    return respuesta.headers["etag"]


async def _cambia(cliente: AsyncClient, cabecera: dict[str, str], previo: str) -> str:
    respuesta = await cliente.get(f"{OP}/mesas", headers={**cabecera, "If-None-Match": previo})
    assert respuesta.status_code == 200, "la versión no cambió"
    assert respuesta.headers["etag"] != previo
    return respuesta.headers["etag"]


# ---------------------------------------------------------------------------
# B1 · la versión cambia con todo lo que sirven /op/mesas y /op/comandas
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-40.1")
@pytest.mark.ac("AC-13.4")
async def test_la_version_cambia_con_cada_evento_del_piso(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    platillo: Platillo,
    fabrica_mesa: Fabrica,
    fabrica_personal: Fabrica,
) -> None:
    persona = await fabrica_personal(restaurante)
    cabecera = await cabecera_de(sesion, persona)
    mesa = await fabrica_mesa(restaurante)
    otra_mesa = await fabrica_mesa(restaurante)
    etag = await _etag(cliente, cabecera)

    # Comanda nueva (ronda 1) y otra en la misma mesa (ronda 2).
    ronda = await mesa_con_ronda(sesion, mesa, platillo.id, cuantos=1, servir=False)
    etag = await _cambia(cliente, cabecera, etag)
    invitado = ronda.comensales[0]
    await orden.agregar(sesion, invitado, platillo.id)
    await orden.confirmar(sesion, invitado)
    etag = await _cambia(cliente, cabecera, etag)
    primera, segunda = (
        await sesion.scalars(
            select(Comanda.id)
            .where(Comanda.sesion_id == ronda.sesion_id)
            .order_by(Comanda.secuencia)
        )
    ).all()

    # Atender y servir la que no es la última.
    await cliente.post(f"{OP}/comandas/{primera}/atender", headers=cabecera)
    etag = await _cambia(cliente, cabecera, etag)
    await cliente.post(f"{OP}/comandas/{primera}/servir", headers=cabecera)
    etag = await _cambia(cliente, cabecera, etag)
    await cliente.post(f"{OP}/comandas/{segunda}/servir", headers=cabecera)
    etag = await _cambia(cliente, cabecera, etag)

    # Llamada nueva, y la A atendida mientras llega la B (el conteo no cambia).
    a = await fabricas.crear_llamada(sesion, ronda.sesion_id)
    etag = await _cambia(cliente, cabecera, etag)
    await fabricas.crear_llamada(sesion, ronda.sesion_id)
    await sesion.execute(
        text("UPDATE llamada_mesero SET atendida_en = now() WHERE id = :l"), {"l": a.id}
    )
    await sesion.commit()
    etag = await _cambia(cliente, cabecera, etag)

    # Solicitud de entrada.
    await entrada.cambiar_entrada(
        sesion, restaurante.id, ronda.sesion_id, True, de_personal(persona.id)
    )
    etag = await _cambia(cliente, cabecera, etag)
    # Una solicitud de entrada que quedó en la base (la fábrica; ya nadie las crea, T-4.22) ya no
    # es del piso desde T-4.26: no cambia la versión.
    await fabricas.crear_solicitud(sesion, mesa.id, mesa.restaurante_id, alias="Luis")
    igual = await cliente.get(f"{OP}/mesas", headers={**cabecera, "If-None-Match": etag})
    assert igual.status_code == 304, "una solicitud guardada cambió la versión del piso"

    # «Ya pagué» en otra mesa.
    otra = await mesa_con_ronda(sesion, otra_mesa, platillo.id, cuantos=2)
    etag = await _cambia(cliente, cabecera, etag)
    await ciclo.cerrar_cuentas_de_la_mesa(
        sesion, restaurante.id, otra.sesion_id, de_personal(persona.id)
    )
    etag = await _cambia(cliente, cabecera, etag)
    await ciclo.avisar_pago(sesion, otra.comensales[0])
    etag = await _cambia(cliente, cabecera, etag)
    await ciclo.avisar_pago(sesion, otra.comensales[1])  # mismo conteo de mesas, otro id
    etag = await _cambia(cliente, cabecera, etag)

    # Ajuste y permiso.
    await sesion.execute(
        text("UPDATE ajuste_restaurante SET estatus_rojo_min = 45 WHERE restaurante_id = :r"),
        {"r": restaurante.id},
    )
    await sesion.commit()
    etag = await _cambia(cliente, cabecera, etag)
    await sesion.execute(
        text(
            "UPDATE permiso_rol SET permitido = NOT permitido "
            "WHERE restaurante_id = :r AND rol = 'mesero' AND permiso = 'reabrir'"
        ),
        {"r": restaurante.id},
    )
    await sesion.commit()
    await _cambia(cliente, cabecera, etag)


@pytest.mark.ac("AC-13.1")
async def test_atender_la_comanda_de_una_mesa_cerrada_no_cambia_la_version(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    mesa: Mesa,
    platillo: Platillo,
    fabrica_personal: Fabrica,
) -> None:
    cabecera = await cabecera_de(sesion, await fabrica_personal(restaurante))
    capitan = await cabecera_de(sesion, await fabrica_personal(restaurante, rol="capitan"))

    async def servidas_del_turno() -> int:
        resumen = await cliente.get(f"{OP}/resumen", headers=capitan)
        assert resumen.status_code == 200, resumen.text
        return int(resumen.json()["comandas_servidas"])

    ronda = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    await sesion.execute(
        text("UPDATE sesion_grupal SET estado = 'cerrada', fin = now() WHERE id = :s"),
        {"s": ronda.sesion_id},
    )
    await sesion.commit()
    etag = await _etag(cliente, cabecera)
    comanda_id = await sesion.scalar(select(Comanda.id).where(Comanda.sesion_id == ronda.sesion_id))
    atendida = await cliente.post(f"{OP}/comandas/{comanda_id}/atender", headers=cabecera)
    assert atendida.status_code == 200, atendida.text
    # Esa ronda ya no la enseña ninguna pantalla (T-4.78): atenderla por id la cambia en la
    # base y nada en el piso, así que la versión es la misma.
    estado = text("SELECT estado FROM comanda WHERE id = :c")
    assert await sesion.scalar(estado, {"c": comanda_id}) == "atendida"
    igual = await cliente.get(f"{OP}/mesas", headers={**cabecera, "If-None-Match": etag})
    assert igual.status_code == 304

    # Servirla sí mueve el resumen del turno y la versión sigue igual: quien tenga Turno abierto
    # ve la cuenta nueva hasta el siguiente cambio del piso. Se acepta.
    assert await servidas_del_turno() == 0
    servida = await cliente.post(f"{OP}/comandas/{comanda_id}/servir", headers=cabecera)
    assert servida.status_code == 200, servida.text
    assert await servidas_del_turno() == 1
    igual = await cliente.get(f"{OP}/mesas", headers={**cabecera, "If-None-Match": etag})
    assert igual.status_code == 304


# ---------------------------------------------------------------------------
# B2 · slug mal formado
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-26.1")
@pytest.mark.parametrize("slug", ["a\x00b", "A B", "a\nb", "ñandú", "../etc"])
async def test_un_slug_mal_formado_no_consulta_el_restaurante(
    cliente: AsyncClient, slug: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    consultas: list[str] = []
    original = AsyncSession.scalar

    async def espia(self: AsyncSession, *args: object, **kwargs: object) -> object:
        consultas.append(str(args[0]))
        return await original(self, *args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(AsyncSession, "scalar", espia)
    entrar = await cliente.post(
        f"{OP}/entrar", json={"slug": slug, "personal_id": str(uuid4()), "pin": "1234"}
    )
    # Desde T-3.27 ningún aparato está autorizado para un `slug` sin forma: el rechazo del
    # aparato (antes, 404), igual sin consultar el restaurante.
    assert entrar.status_code == 403, entrar.text
    lista = await cliente.get(f"{OP}/personal/{quote(slug, safe='')}")
    # Con una barra (`../etc`) ninguna ruta casa: el 404 de una ruta inexistente.
    assert lista.status_code == (404 if "/" in slug else 403), lista.text
    assert not [c for c in consultas if "restaurante" in c]


# ---------------------------------------------------------------------------
# B3 · origen de las escrituras
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-13.3")
async def test_una_escritura_desde_otro_subdominio_es_403(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    mesa: Mesa,
    platillo: Platillo,
    fabrica_personal: Fabrica,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "DOMINIO", "carta.cooking")
    cabecera = await cabecera_de(sesion, await fabrica_personal(restaurante))
    ronda = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    comanda_id = await sesion.scalar(select(Comanda.id).where(Comanda.sesion_id == ronda.sesion_id))
    ajeno = {
        "Origin": "https://staging.carta.cooking",
        "Sec-Fetch-Site": "same-site",
        "Content-Type": "text/plain",
    }
    for ruta in (f"/comandas/{comanda_id}/servir", "/salir"):
        respuesta = await cliente.post(f"{OP}{ruta}", headers={**cabecera, **ajeno})
        assert respuesta.status_code == 403, (ruta, respuesta.text)
        assert respuesta.json()["error"]["codigo"] == "ORIGEN_NO_PERMITIDO"
    solo_origen = await cliente.post(
        f"{OP}/comandas/{comanda_id}/servir",
        headers={**cabecera, "Origin": "https://evil.example"},
    )
    assert solo_origen.status_code == 403
    estado = await sesion.scalar(
        text("SELECT estado::text FROM comanda WHERE id = :c"), {"c": comanda_id}
    )
    assert estado == "abierta"
    propio = {"Origin": "https://carta.cooking", "Sec-Fetch-Site": "same-origin"}
    bien = await cliente.post(f"{OP}/comandas/{comanda_id}/servir", headers={**cabecera, **propio})
    assert bien.status_code == 200, bien.text
    # Las lecturas no se frenan (una navegación a la API no escribe nada).
    lectura = await cliente.get(f"{OP}/mesas", headers={**cabecera, **ajeno})
    assert lectura.status_code == 200


# ---------------------------------------------------------------------------
# B4 y B5 · horas del token
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-26.3")
async def test_con_la_base_adelantada_la_cookie_vale(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_personal: Fabrica,
) -> None:
    persona = await fabrica_personal(restaurante)
    base = await sesion.scalar(text("SELECT clock_timestamp()"))
    token = await token_de(sesion, persona, emitida_en=base + timedelta(seconds=2))
    assert verificar_token_personal(token).emitida_en == base + timedelta(seconds=2)
    respuesta = await cliente.get(f"{OP}/mesas", headers=con_cookie_personal(token))
    assert respuesta.status_code == 200, respuesta.text


@pytest.mark.ac("AC-40.11")
async def test_la_version_da_sin_acceso_con_la_cookie_vencida_o_de_otro_restaurante(
    sesion: AsyncSession, restaurante: Restaurante, fabrica_personal: Fabrica
) -> None:
    persona = await fabrica_personal(restaurante)
    aparato, _ = await autorizar(sesion, restaurante.id)
    foto = await servicio.leer_foto(sesion, restaurante.id)
    ahora = datetime.now(UTC)
    vigente = CredencialPersonal(persona.id, restaurante.id, ahora, aparato.id)
    assert servicio.version_para(foto, vigente, aparato.id).startswith('"')
    vencida = CredencialPersonal(
        persona.id, restaurante.id, ahora - timedelta(hours=12, seconds=1), aparato.id
    )
    with pytest.raises(avisos.SinAcceso) as error:
        servicio.version_para(foto, vencida, aparato.id)
    assert error.value.motivo == "sesion_revocada"
    ajena = CredencialPersonal(persona.id, uuid4(), ahora, aparato.id)
    with pytest.raises(avisos.SinAcceso) as error:
        servicio.version_para(foto, ajena, aparato.id)
    assert error.value.motivo == "restaurante_inactivo"
    # T-3.27: sin aparato, o con uno que no es de los autorizados del restaurante.
    for otro in (None, uuid4()):
        with pytest.raises(avisos.SinAcceso) as error:
            servicio.version_para(foto, vigente, otro)
        assert error.value.motivo == "aparato_no_autorizado"


# ---------------------------------------------------------------------------
# B6 · límites de /op
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-26.2")
async def test_limites_por_persona_por_ip_directo_y_techo(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_personal: Fabrica,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ana = await fabrica_personal(restaurante)
    beto = await fabrica_personal(restaurante)
    de_ana = await cabecera_de(sesion, ana)
    de_beto = await cabecera_de(sesion, beto)
    # El cubo es de la persona con la autorización del aparato de su cookie (T-4.15).
    apa = aparato_del_valor(await aparatos_de_prueba.de(sesion, restaurante.id))
    for _ in range(limites_op.LIMITE_POR_PERSONA):
        assert limites_op.por_persona.intentar(f"{ana.id}:{apa}") is None
    agotada = await cliente.get(f"{OP}/mesas", headers=de_ana)
    assert agotada.status_code == 429
    assert int(agotada.headers["retry-after"]) >= 1
    assert (await cliente.get(f"{OP}/mesas", headers=de_beto)).status_code == 200
    # Sin cookie válida (también una con la firma falsa) cuenta la IP.
    for _ in range(limites_op.LIMITE_POR_IP):
        assert limites_op.por_ip.intentar(IP) is None
    assert (await cliente.get(f"{OP}/personal/{restaurante.slug}")).status_code == 429
    falsa = jwt.encode({"sub": str(beto.id)}, "otra-llave-de-32-bytes-cualquiera!", "HS256")
    con_falsa = await cliente.get(f"{OP}/mesas", headers=con_cookie_personal(falsa))
    assert con_falsa.status_code == 429
    assert (await cliente.get(f"{OP}/mesas", headers=de_beto)).status_code == 200
    # Con el borde activo, una petición sin su cabecera cae en DIRECTO y cuenta por IP aunque
    # traiga cookie.
    activar_borde(monkeypatch)
    limites_op.vaciar()
    for _ in range(limites_op.LIMITE_POR_IP):
        assert limites_op.por_ip.intentar(DIRECTO) is None
    assert (await cliente.get(f"{OP}/mesas", headers=de_beto)).status_code == 429
    assert (
        await cliente.get(f"{OP}/mesas", headers={**de_beto, **via_borde("203.0.113.9")})
    ).status_code == 200
    # Techo por IP con cookie válida.
    while limites_op.techo_por_ip.intentar("203.0.113.9") is None:
        pass  # lo llena: ya contó la petición anterior
    techo = await cliente.get(f"{OP}/mesas", headers={**de_beto, **via_borde("203.0.113.9")})
    assert techo.status_code == 429


@pytest.mark.ac("AC-26.2")
async def test_el_429_por_el_restaurante_no_deja_un_intento_en_vuelo(
    cliente: AsyncClient, restaurante: Restaurante, fabrica_personal: Fabrica
) -> None:
    persona = await fabrica_personal(restaurante)
    for _ in range(limites_op.LIMITE_FALLOS_POR_RESTAURANTE):
        limites_op.fallos_por_restaurante.anotar(str(restaurante.id))
    respuesta = await cliente.post(
        f"{OP}/entrar",
        json={"slug": restaurante.slug, "personal_id": str(persona.id), "pin": "1234"},
    )
    assert respuesta.status_code == 429
    assert dict(limites_op.en_vuelo) == {}
    limites_op.fallos_por_restaurante.vaciar()
    respuesta = await cliente.post(
        f"{OP}/entrar",
        json={"slug": restaurante.slug, "personal_id": str(persona.id), "pin": "1234"},
    )
    assert respuesta.status_code == 200
    assert dict(limites_op.en_vuelo) == {}


@pytest.mark.ac("AC-26.2")
async def test_el_bloqueo_tiene_tope_de_30_minutos(
    cliente: AsyncClient, sesion: AsyncSession, restaurante: Restaurante, fabrica_personal: Fabrica
) -> None:
    persona = await fabrica_personal(restaurante)
    await sesion.execute(
        text("UPDATE personal_restaurante SET intentos_fallidos = 40 WHERE id = :p"),
        {"p": persona.id},
    )
    await sesion.commit()
    respuesta = await cliente.post(
        f"{OP}/entrar",
        json={"slug": restaurante.slug, "personal_id": str(persona.id), "pin": "0000"},
    )
    assert respuesta.status_code == 401
    fila = (
        await sesion.execute(
            text(
                "SELECT bloqueado_hasta - clock_timestamp() AS resta, intentos_fallidos "
                "FROM personal_restaurante WHERE id = :p"
            ),
            {"p": persona.id},
        )
    ).one()
    assert timedelta(minutes=29) < fila.resta <= timedelta(minutes=30)
    assert fila.intentos_fallidos == 41


# ---------------------------------------------------------------------------
# B7 · ids ajenos en su estado final, inactivos y tokens de otra audiencia
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-26.3")
async def test_ids_ajenos_ya_terminados_son_404(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_personal: Fabrica,
) -> None:
    cabecera = await cabecera_de(sesion, await fabrica_personal(restaurante))
    ajeno = await fabricas.crear_restaurante(sesion)
    categoria = await fabricas.crear_categoria(sesion, ajeno)
    platillo = await fabricas.crear_platillo(sesion, ajeno, categoria)
    atendida = await mesa_con_ronda(
        sesion, await fabricas.crear_mesa(sesion, ajeno), platillo.id, servir=False
    )
    servida = await mesa_con_ronda(sesion, await fabricas.crear_mesa(sesion, ajeno), platillo.id)
    await sesion.execute(
        text("UPDATE comanda SET estado = 'atendida', atendida_en = now() WHERE sesion_id = :s"),
        {"s": atendida.sesion_id},
    )
    llamada = await fabricas.crear_llamada(sesion, atendida.sesion_id)
    await sesion.execute(
        text("UPDATE llamada_mesero SET atendida_en = now() WHERE id = :l"), {"l": llamada.id}
    )
    await sesion.commit()
    c_atendida = await sesion.scalar(
        select(Comanda.id).where(Comanda.sesion_id == atendida.sesion_id)
    )
    c_servida = await sesion.scalar(
        select(Comanda.id).where(Comanda.sesion_id == servida.sesion_id)
    )
    pedidos = [
        (f"/comandas/{c_atendida}/atender", None),
        (f"/comandas/{c_atendida}/servir", None),
        (f"/comandas/{c_servida}/atender", None),
        (f"/comandas/{c_servida}/servir", None),
        (f"/llamadas/{llamada.id}/atender", None),
        (f"/platillos/{platillo.id}/disponible", {"disponible": True}),
    ]
    for ruta, cuerpo in pedidos:
        respuesta = await cliente.post(f"{OP}{ruta}", json=cuerpo, headers=cabecera)
        assert respuesta.status_code == 404, (ruta, respuesta.text)
        assert respuesta.json()["error"]["codigo"] == "RECURSO_NO_ENCONTRADO"


RUTAS_CON_COOKIE = [
    ("get", "/mesas", None),
    ("get", "/comandas", None),
    ("get", "/platillos", None),
    ("post", "/comandas/{comanda}/atender", None),
    ("post", "/comandas/{comanda}/servir", None),
    ("post", "/platillos/{platillo}/disponible", {"disponible": False}),
    ("get", "/eventos", None),
]


@pytest.mark.ac("AC-26.3")
@pytest.mark.parametrize("como", ["restaurante_inactivo", "persona_inactiva_directo"])
async def test_sin_acceso_en_todas_las_rutas(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    mesa: Mesa,
    platillo: Platillo,
    fabrica_personal: Fabrica,
    como: str,
) -> None:
    persona = await fabrica_personal(restaurante)
    cabecera = await cabecera_de(sesion, persona)
    ronda = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    comanda_id = await sesion.scalar(select(Comanda.id).where(Comanda.sesion_id == ronda.sesion_id))
    if como == "restaurante_inactivo":
        await sesion.execute(
            text("UPDATE restaurante SET activo = false WHERE id = :r"), {"r": restaurante.id}
        )
    else:  # sin tocar `sesiones_desde`: sólo `activo`
        await sesion.execute(
            text("UPDATE personal_restaurante SET activo = false WHERE id = :p"), {"p": persona.id}
        )
    await sesion.commit()
    for metodo, ruta, cuerpo in RUTAS_CON_COOKIE:
        url = OP + ruta.format(comanda=comanda_id, platillo=platillo.id)
        respuesta = await cliente.request(metodo, url, json=cuerpo, headers=cabecera)
        # Un restaurante inactivo no autoriza ningún aparato (T-3.27): lo frena antes el
        # aparato, con su 403; una persona de baja, su cookie (401).
        esperado = 403 if como == "restaurante_inactivo" else 401
        assert respuesta.status_code == esperado, (como, ruta, respuesta.text)
    estado = await sesion.scalar(
        text("SELECT estado::text FROM comanda WHERE id = :c"), {"c": comanda_id}
    )
    assert estado == "abierta"


@pytest.mark.ac("AC-26.3")
async def test_un_token_con_la_llave_buena_pero_otra_audiencia_o_emisor_no_vale(
    cliente: AsyncClient, sesion: AsyncSession, restaurante: Restaurante, fabrica_personal: Fabrica
) -> None:
    persona = await fabrica_personal(restaurante)
    aparato = await aparatos_de_prueba.de(sesion, restaurante.id)
    ahora = datetime.now(UTC)
    base = {
        "iss": "carta",
        "aud": "carta:personal",
        "sub": str(persona.id),
        "rid": str(restaurante.id),
        "apa": aparato.partition(".")[0],
        "emi": int(ahora.timestamp() * 1_000_000),
        "iat": int(ahora.timestamp()) - 1,
        "exp": int(ahora.timestamp()) + 3600,
    }
    buena = jwt.encode(base, settings.SECRET_KEY, algorithm=settings.JWT_ALGORITMO)
    assert (await cliente.get(f"{OP}/mesas", headers=con_cookie_personal(buena))).status_code == 200
    for cambio in ({"aud": "carta:invitado"}, {"iss": "otro"}, {"emi": "123"}, {"emi": True}):
        token = jwt.encode(
            {**base, **cambio}, settings.SECRET_KEY, algorithm=settings.JWT_ALGORITMO
        )
        respuesta = await cliente.get(f"{OP}/mesas", headers=con_cookie_personal(token))
        assert respuesta.status_code == 401, cambio
        assert respuesta.json()["error"]["codigo"] == "TOKEN_INVALIDO"
    _ = emitir_token_personal


# ---------------------------------------------------------------------------
# C1 · mesa de baja
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-14.1")
async def test_la_llamada_de_una_mesa_de_baja_no_se_lista_ni_se_atiende(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    mesa: Mesa,
    platillo: Platillo,
    fabrica_personal: Fabrica,
) -> None:
    cabecera = await cabecera_de(sesion, await fabrica_personal(restaurante))
    ronda = await mesa_con_ronda(sesion, mesa, platillo.id, servir=False)
    llamada = await fabricas.crear_llamada(sesion, ronda.sesion_id)
    mesa.activa = False
    await sesion.commit()
    lista = (await cliente.get(f"{OP}/comandas", headers=cabecera)).json()
    assert lista["llamadas"] == []
    assert len(lista["comandas"]) == 1  # regla dura 8: la comanda sigue
    respuesta = await cliente.post(f"{OP}/llamadas/{llamada.id}/atender", headers=cabecera)
    assert respuesta.status_code == 404


# ---------------------------------------------------------------------------
# C3 · pruebas menores
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-28.1")
async def test_la_llamada_atendida_vuelve_a_cero(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    mesa: Mesa,
    fabrica_personal: Fabrica,
) -> None:
    persona = await fabrica_personal(restaurante)
    cabecera = await cabecera_de(sesion, persona)
    invitado = await comensal(sesion, mesa)
    llamada = await fabricas.crear_llamada(sesion, invitado.sesion_id)
    vista = {
        m["id"]: m for m in (await cliente.get(f"{OP}/mesas", headers=cabecera)).json()["mesas"]
    }
    assert vista[str(mesa.id)]["llamadas_pendientes"] == 1
    await cliente.post(f"{OP}/llamadas/{llamada.id}/atender", headers=cabecera)
    vista = {
        m["id"]: m for m in (await cliente.get(f"{OP}/mesas", headers=cabecera)).json()["mesas"]
    }
    assert vista[str(mesa.id)]["llamadas_pendientes"] == 0


@pytest.mark.ac("AC-13.1")
async def test_las_servidas_son_las_50_mas_recientes_en_orden_ascendente(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    mesa: Mesa,
    fabrica_personal: Fabrica,
) -> None:
    cabecera = await cabecera_de(sesion, await fabrica_personal(restaurante))
    invitado = await comensal(sesion, mesa)
    await sesion.execute(
        text(
            "INSERT INTO comanda (restaurante_id, mesa_id, sesion_id, secuencia, estado, "
            "creada_en, atendida_en, servida_en) "
            "SELECT :r, :m, :s, g, 'servida', now() - (60 - g) * interval '1 min', "
            "now() - (60 - g) * interval '1 min', now() - (60 - g) * interval '1 min' "
            "FROM generate_series(1, 55) g"
        ),
        {"r": restaurante.id, "m": mesa.id, "s": invitado.sesion_id},
    )
    await sesion.commit()
    servidas = (await cliente.get(f"{OP}/comandas?estado=servida", headers=cabecera)).json()
    secuencias = [c["secuencia"] for c in servidas["comandas"]]
    assert secuencias == list(range(6, 56))


@pytest.mark.ac("AC-26.4")
async def test_el_resumen_cuenta_solo_hoy_y_lo_propio(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    mesa: Mesa,
    fabrica_personal: Fabrica,
) -> None:
    capitan = await fabrica_personal(restaurante, rol="capitan")
    cabecera = await cabecera_de(sesion, capitan)
    invitado = await comensal(sesion, mesa)
    ajena = await fabricas.crear_restaurante(sesion)
    mesa_ajena = await fabricas.crear_mesa(sesion, ajena)
    otro = await comensal(sesion, mesa_ajena)
    desde = servicio.inicio_del_dia(
        await sesion.scalar(text("SELECT clock_timestamp()")), restaurante.zona_horaria
    )
    filas = [
        # (restaurante, mesa, sesión, secuencia, creada, atendida a los s, servida)
        (restaurante.id, mesa.id, invitado.sesion_id, 1, desde + timedelta(minutes=5), 60, True),
        (restaurante.id, mesa.id, invitado.sesion_id, 2, desde + timedelta(minutes=6), 180, False),
        (restaurante.id, mesa.id, invitado.sesion_id, 3, desde - timedelta(minutes=5), 10, True),
        (ajena.id, mesa_ajena.id, otro.sesion_id, 1, desde + timedelta(minutes=5), 10, True),
    ]
    for rid, mid, sid, secuencia, creada, segundos, servida in filas:
        atendida = creada + timedelta(seconds=segundos)
        await sesion.execute(
            text(
                "INSERT INTO comanda (restaurante_id, mesa_id, sesion_id, secuencia, estado, "
                "creada_en, atendida_en, servida_en) VALUES (:r, :m, :s, :q, :e, :c, :a, :v)"
            ),
            {
                "r": rid,
                "m": mid,
                "s": sid,
                "q": secuencia,
                "e": "servida" if servida else "atendida",
                "c": creada,
                "a": atendida,
                "v": atendida if servida else None,
            },
        )
    await fabricas.crear_llamada(sesion, invitado.sesion_id)
    await fabricas.crear_llamada(sesion, otro.sesion_id)
    respuesta = await cliente.get(f"{OP}/resumen", headers=cabecera)
    assert respuesta.status_code == 200, respuesta.text
    cuerpo = respuesta.json()
    assert (cuerpo["comandas"], cuerpo["comandas_servidas"], cuerpo["mesas_atendidas"]) == (2, 1, 1)
    assert cuerpo["llamadas"] == 1
    assert cuerpo["atencion_media_s"] == 120


async def test_la_fila_de_la_persona_no_guarda_el_pin(
    sesion: AsyncSession, restaurante: Restaurante, fabrica_personal: Fabrica
) -> None:
    persona = await fabrica_personal(restaurante)
    fila = await sesion.get(PersonalRestaurante, persona.id)
    assert fila is not None and "1234" not in fila.pin_hash
    _ = token_de


@pytest.mark.ac("AC-26.1")
@pytest.mark.parametrize(
    ("entorno", "origen", "esperado"),
    [
        ("desarrollo", "http://localhost:5173", 401),
        ("desarrollo", "http://127.0.0.1:8040", 401),
        ("desarrollo", "http://localhost", 401),
        ("desarrollo", "http://evil.example:5173", 403),
        ("desarrollo", "http://localhost.evil.example", 403),
        ("produccion", "http://localhost:5173", 403),
        ("produccion", "https://staging.carta.cooking", 403),
        ("produccion", "https://carta.cooking", 401),
    ],
)
async def test_el_origen_de_la_propia_app_en_desarrollo_y_en_produccion(
    cliente: AsyncClient,
    restaurante: Restaurante,
    monkeypatch: pytest.MonkeyPatch,
    entorno: str,
    origen: str,
    esperado: int,
) -> None:
    """Segunda ronda de T-3.4, B1: en desarrollo la PWA corre en cualquier puerto local
    (uvicorn, Vite en el 5173); fuera, sólo `https://{DOMINIO}`. 401 = pasó el origen y falló
    el PIN."""
    monkeypatch.setattr(settings, "ENTORNO", entorno)
    monkeypatch.setattr(
        settings, "DOMINIO", "localhost" if entorno == "desarrollo" else "carta.cooking"
    )
    respuesta = await cliente.post(
        f"{OP}/entrar",
        json={"slug": restaurante.slug, "personal_id": str(uuid4()), "pin": "1234"},
        headers={"Origin": origen},
    )
    assert respuesta.status_code == esperado, respuesta.text


# ---------------------------------------------------------------------------
# Tercera ronda de la maestra (A1, A2)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-26.2")
async def test_un_503_del_pool_de_argon2_no_cuenta_como_fallo(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_personal: Fabrica,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.core.errores import ErrorCarta
    from app.services import personal

    persona = await fabrica_personal(restaurante)
    original = personal.verificar_pin

    async def ocupado(_hash: str, _pin: str) -> bool:
        raise ErrorCarta("SERVICIO_OCUPADO", "ocupado", 503)

    monkeypatch.setattr(personal, "verificar_pin", ocupado)
    cuerpo = {"slug": restaurante.slug, "personal_id": str(persona.id), "pin": "1234"}
    for _ in range(6):
        respuesta = await cliente.post(f"{OP}/entrar", json=cuerpo)
        assert respuesta.status_code == 503, respuesta.text
    fila = (
        await sesion.execute(
            text(
                "SELECT intentos_fallidos, bloqueado_hasta FROM personal_restaurante WHERE id = :p"
            ),
            {"p": persona.id},
        )
    ).one()
    assert (fila.intentos_fallidos, fila.bloqueado_hasta) == (0, None)
    assert limites_op.fallos_por_direccion.espera(f"{restaurante.id}:{IP}") is None
    assert dict(limites_op.en_vuelo) == {}
    monkeypatch.setattr(personal, "verificar_pin", original)
    assert (await cliente.post(f"{OP}/entrar", json=cuerpo)).status_code == 200


@pytest.mark.ac("AC-26.2")
async def test_muchos_fallos_no_desbordan_el_bloqueo(
    cliente: AsyncClient, sesion: AsyncSession, restaurante: Restaurante, fabrica_personal: Fabrica
) -> None:
    persona = await fabrica_personal(restaurante)
    await sesion.execute(
        text(
            "UPDATE personal_restaurante SET intentos_fallidos = 1100, "
            "bloqueado_hasta = now() - interval '1 second' WHERE id = :p"
        ),
        {"p": persona.id},
    )
    await sesion.commit()
    cuerpo = {"slug": restaurante.slug, "personal_id": str(persona.id), "pin": "0000"}
    malo = await cliente.post(f"{OP}/entrar", json=cuerpo)
    assert malo.status_code == 401, malo.text
    resta = await sesion.scalar(
        text("SELECT bloqueado_hasta - clock_timestamp() FROM personal_restaurante WHERE id = :p"),
        {"p": persona.id},
    )
    assert timedelta(minutes=29) < resta <= timedelta(minutes=servicio.BLOQUEO_MAXIMO_MIN)
    await sesion.execute(
        text(
            "UPDATE personal_restaurante SET bloqueado_hasta = now() - interval '1 second' WHERE id = :p"
        ),
        {"p": persona.id},
    )
    await sesion.commit()
    limites_op.vaciar()
    bueno = await cliente.post(f"{OP}/entrar", json={**cuerpo, "pin": "1234"})
    assert bueno.status_code == 200, bueno.text
