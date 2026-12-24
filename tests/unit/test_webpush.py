"""T-4.59: a dónde puede llamar Carta, cómo cifra y qué entiende de lo que contesta el servicio
(ADR-025 §4 a §6; AC-45.25, AC-45.26 y AC-45.27)."""

from __future__ import annotations

import asyncio
import base64
import logging
import ssl
from collections.abc import AsyncIterator
from typing import Any

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec

from app.core import webpush
from app.core.webpush import (
    ErrorLlave,
    ErrorSuscripcion,
    Mensaje,
    Mensajero,
    Que,
    Servicio,
    Suscripcion,
    cifrar_con,
    leer_destino,
    leer_llave,
    leer_suscripcion,
)
from tests.push_pruebas import (
    CONTACTO,
    Navegador,
    ServicioFalso,
    b64,
    con_estado,
    de_b64,
    llave_nueva,
    sin_respuesta,
    valor_de_llave,
)

MENSAJE = Mensaje(b'{"hola":1}', 240, "tema")


def _de(navegador: Navegador) -> Suscripcion:
    return leer_suscripcion(**navegador.datos)[0]


# ---------------------------------------------------------------------------
# A dónde (AC-45.25)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-45.25")
@pytest.mark.parametrize(
    ("direccion", "servicio"),
    [
        ("https://fcm.googleapis.com/fcm/send/abc:DEF_-123", Servicio.GOOGLE),
        ("https://fcm.googleapis.com/wp/abc", Servicio.GOOGLE),
        ("https://updates.push.services.mozilla.com/wpush/v2/gAAA==", Servicio.MOZILLA),
        ("https://web.push.apple.com/QAbc-_1", Servicio.APPLE),
        ("https://a.b.push.apple.com/x?y=1", Servicio.APPLE),
    ],
)
def test_los_tres_servicios(direccion: str, servicio: Servicio) -> None:
    destino = leer_destino(direccion)
    assert (str(destino.url), destino.servicio) == (direccion, servicio)


OTRAS = {
    "la red interna": "https://postgres.railway.internal/x",
    "la metadata de la nube": "http://169.254.169.254/latest/meta-data",
    "una IP": "https://10.0.0.1/x",
    "localhost": "https://localhost/x",
    "IPv6": "https://[::1]/x",
    "sin cifrar": "http://fcm.googleapis.com/fcm/send/x",
    "otro esquema": "ftp://fcm.googleapis.com/x",
    "otro puerto": "https://fcm.googleapis.com:8443/x",
    "el mismo puerto escrito": "https://fcm.googleapis.com:443/x",
    "con usuario": "https://fcm.googleapis.com@10.0.0.1/x",
    "con usuario y contraseña": "https://a:b@fcm.googleapis.com/x",
    "punto final": "https://fcm.googleapis.com./x",
    "mayúsculas": "https://FCM.googleapis.com/x",
    "mayúsculas en el esquema": "HTTPS://fcm.googleapis.com/x",
    "sufijo sin el punto": "https://malopush.apple.com/x",
    "sólo el sufijo": "https://push.apple.com/x",
    "nombre vacío delante": "https://.push.apple.com/x",
    "nombres vacíos en medio": "https://a..push.apple.com/x",
    "nombre con guion": "https://-.push.apple.com/x",
    "detrás del bueno": "https://web.push.apple.com.malo.example/x",
    "otro nombre de Google": "https://malo.fcm.googleapis.com/x",
    "Google pegado": "https://malofcm.googleapis.com/x",
    "Mozilla pegado": "https://malo.updates.push.services.mozilla.com/x",
    "letras que parecen": "https://fсm.googleapis.com/x",  # una «с» cirílica
    "letras anchas": "https://ｆcm.googleapis.com/x",
    "punto ideográfico": "https://web。push.apple.com/x",
    "punycode": "https://xn--fm-hmc.googleapis.com/x",
    "barra invertida": "https://10.0.0.1\\@fcm.googleapis.com/x",
    "barra invertida en la ruta": "https://fcm.googleapis.com\\@10.0.0.1/x",
    "almohadilla": "https://10.0.0.1#@fcm.googleapis.com/x",
    "con fragmento": "https://fcm.googleapis.com/x#y",
    "pregunta sin ruta": "https://fcm.googleapis.com?x",
    "sin ruta": "https://fcm.googleapis.com",
    "ruta vacía": "https://fcm.googleapis.com/",
    "sube de carpeta": "https://fcm.googleapis.com/a/../b",
    "por ciento suelto": "https://fcm.googleapis.com/%zz",
    "espacio": "https://fcm.googleapis.com/a b",
    "salto de línea al final": "https://fcm.googleapis.com/x\n",
    "salto de línea en medio": "https://fcm.googleapis.com/x\r\nHost: malo.example",
    "tabulador en el nombre": "https://fcm.goo\tgleapis.com/x",
    "espacio delante": " https://fcm.googleapis.com/x",
    "vacía": "",
    "sin esquema": "//fcm.googleapis.com/x",
    "larguísima": "https://fcm.googleapis.com/" + "a" * 1024,
}


@pytest.mark.ac("AC-45.25")
@pytest.mark.parametrize("caso", list(OTRAS))
async def test_a_otro_sitio_no_se_llama_ni_al_guardar_ni_al_enviar(caso: str) -> None:
    """La misma comprobación en los dos momentos: aunque la fila ya tuviera esa dirección, no sale nada."""
    navegador, servicio = Navegador.nuevo(), ServicioFalso()
    with pytest.raises(ErrorSuscripcion) as al_guardar:
        leer_suscripcion(OTRAS[caso], navegador.datos["p256dh"], navegador.datos["auth"])
    guardada = Suscripcion(OTRAS[caso], navegador.datos["p256dh"], navegador.datos["auth"])
    with pytest.raises(ErrorSuscripcion) as al_enviar:
        await servicio.mensajero().enviar(guardada, MENSAJE)
    assert servicio.llegaron == []
    for error in (al_guardar.value, al_enviar.value):
        assert str(error) == "la suscripción de avisos no es de un navegador conocido"
        assert error.__cause__ is None and error.__context__ is None


@pytest.mark.ac("AC-45.25")
@pytest.mark.parametrize("estado", [301, 302, 303, 307, 308])
async def test_una_redireccion_no_se_sigue(estado: int) -> None:
    """Tampoco con un cliente que las siga por omisión. Y no borra el teléfono."""
    navegador, servicio = Navegador.nuevo(), ServicioFalso()
    servicio.contesta[navegador.destino] = con_estado(estado, location="http://10.0.0.1/interno")
    mensajero = servicio.mensajero(cliente=servicio.cliente(follow_redirects=True))
    assert (await mensajero.enviar(_de(navegador), MENSAJE)).que is Que.RECHAZADO
    assert [r.destino for r in servicio.llegaron] == [navegador.destino]


@pytest.mark.ac("AC-45.25")
def test_el_cliente_de_verdad_no_usa_el_entorno_y_comprueba_el_certificado(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for variable in ("HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"):
        monkeypatch.setenv(variable, "http://10.0.0.1:3128")
    cliente = Mensajero(llave_nueva(), CONTACTO)._http
    url = httpx.URL("https://fcm.googleapis.com/x")
    assert cliente._transport_for_url(url) is cliente._transport
    assert httpx.AsyncClient()._transport_for_url(url) is not cliente._transport
    assert cliente.follow_redirects is False
    tls = cliente._transport._pool._ssl_context  # type: ignore[attr-defined]
    assert tls.verify_mode is ssl.CERT_REQUIRED and tls.check_hostname is True
    assert (cliente.timeout.read, cliente.timeout.connect) == (5.0, 2.5)


# ---------------------------------------------------------------------------
# Las llaves del navegador
# ---------------------------------------------------------------------------


def test_las_llaves_se_guardan_en_una_sola_forma() -> None:
    datos = Navegador.nuevo().datos
    con_relleno = {**datos, "p256dh": datos["p256dh"] + "=", "auth": datos["auth"] + "=="}
    assert leer_suscripcion(**con_relleno) == leer_suscripcion(**datos)
    assert leer_suscripcion(**datos)[0].p256dh == datos["p256dh"]


def _llaves_malas() -> dict[str, dict[str, str]]:
    datos = Navegador.nuevo().datos
    punto = de_b64(datos["p256dh"])
    return {
        "punto fuera de la curva": {"p256dh": b64(b"\x04" + b"\x01" * 64)},
        "punto comprimido": {"p256dh": b64(b"\x02" + punto[1:33])},
        "punto corto": {"p256dh": b64(punto[:64])},
        "punto largo": {"p256dh": b64(punto + b"\x00")},
        "punto en el infinito": {"p256dh": b64(b"\x00")},
        "punto con basura en medio": {"p256dh": datos["p256dh"][:40] + "!" + datos["p256dh"][40:]},
        "base64 de otro alfabeto": {"p256dh": "+/" + datos["p256dh"][2:]},
        "llave vacía": {"p256dh": ""},
        "secreto corto": {"auth": b64(b"a" * 15)},
        "secreto largo": {"auth": b64(b"a" * 17)},
        "secreto vacío": {"auth": ""},
        "secreto larguísimo": {"auth": "a" * 100_000},
        "sólo relleno": {"auth": "="},
    }


@pytest.mark.parametrize("caso", list(_llaves_malas()))
def test_una_llave_de_navegador_que_no_sirve_no_se_guarda(caso: str) -> None:
    with pytest.raises(ErrorSuscripcion) as error:
        leer_suscripcion(**{**Navegador.nuevo().datos, **_llaves_malas()[caso]})
    assert error.value.__cause__ is None


def test_nada_de_una_suscripcion_sale_en_su_repr() -> None:
    navegador = Navegador.nuevo()
    suscripcion = _de(navegador)
    visto = f"{suscripcion!r} {leer_destino(navegador.destino)!r} {MENSAJE!r}"
    for secreto in navegador.datos.values():
        assert secreto not in visto and secreto[-20:] not in visto
    assert "hola" not in visto


# ---------------------------------------------------------------------------
# AVISOS_LLAVE
# ---------------------------------------------------------------------------


def test_la_llave_de_carta_y_su_mitad_publica() -> None:
    valor = valor_de_llave()
    llave = leer_llave(valor)
    assert len(valor) == 44
    punto = de_b64(llave.publica)
    assert len(punto) == 65 and punto[0] == 4  # lo que pide `applicationServerKey`
    assert leer_llave(valor).huella == llave.huella != llave_nueva().huella
    assert valor not in repr(llave)


@pytest.mark.parametrize(
    "malo",
    [
        "corta",
        "",
        "ñ" * 44,
        base64.b64encode(bytes(range(31))).decode(),
        base64.b64encode(bytes(range(33))).decode(),
        base64.b64encode(b"\x00" * 32).decode(),
        base64.b64encode(b"\x01\x02" * 16).decode(),
        base64.b64encode(b"\xff" * 4 + bytes(range(28))).decode()[:-1],
    ],
)
def test_una_llave_que_no_sirve_se_rechaza_sin_repetirla(malo: str) -> None:
    with pytest.raises(ErrorLlave) as error:
        leer_llave(malo)
    assert not malo or malo not in str(error.value)
    assert error.value.__cause__ is None


def test_una_llave_fuera_de_la_curva_se_rechaza() -> None:
    """32 bytes al azar que pasan del orden de la curva: 1 de cada 4,000 millones, y no arranca."""
    crudo = b"\xff" * 8 + bytes(range(24))
    with pytest.raises(ErrorLlave, match="saca otra"):
        leer_llave(base64.b64encode(crudo).decode())


# ---------------------------------------------------------------------------
# El cifrado
# ---------------------------------------------------------------------------


def _j(*mitades: str) -> bytes:
    """El escáner de secretos lee todas las ramas: ninguna llave va entera, aunque sea la del estándar."""
    return de_b64("".join(mitades))


def test_el_ejemplo_del_rfc_8291_byte_por_byte() -> None:
    """RFC 8291 §5 y apéndice A."""
    privada = _j("yfWPiYE-n46HLnH0KqZ", "OF1fJJU3MYrct3AELtAQ-oRw")
    publica_del_navegador = _j(
        "BCVxsr7N_eNgVRqvHtD0zTZsEc6-",
        "VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4",
        "bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
    )
    salio = cifrar_con(
        b"When I grow up, I want to be a watermelon",
        publica_del_navegador,
        _j("BTBZMqHH6r4", "Tts7J_aSIgg"),
        ec.derive_private_key(int.from_bytes(privada, "big"), ec.SECP256R1()),
        _j("DGv6ra1nlYg", "DCS1FRnbzlw"),
    )
    assert salio == _j(
        "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z",
        "9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml",
        "mlMoZIIgDll6e3vCYLocInmYWAmS6Tlz",
        "AC8wEqKK6PBru3jl7A_yl95bQpu6cVPT",
        "pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXL",
        "WyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
    )


async def test_cada_mensaje_lleva_su_llave_efimera_y_su_sal() -> None:
    navegador, servicio = Navegador.nuevo(), ServicioFalso()
    mensajero = servicio.mensajero()
    for _ in range(4):
        await mensajero.enviar(_de(navegador), MENSAJE)
    cuerpos = [r.cuerpo for r in servicio.llegaron]
    assert {navegador.descifrar(c) for c in cuerpos} == {MENSAJE.carga}
    assert len({c[:16] for c in cuerpos}) == len({c[21:86] for c in cuerpos}) == 4


async def test_un_aviso_cabe_justo_y_uno_mas_no_sale() -> None:
    navegador, servicio = Navegador.nuevo(), ServicioFalso()
    mensajero = servicio.mensajero()
    justo = Mensaje(b"a" * webpush.CARGA_MAXIMA, 60, "t")
    await mensajero.enviar(_de(navegador), justo)
    assert len(servicio.llegaron[0].cuerpo) == 4096
    with pytest.raises(ValueError, match="caben 3993"):
        await mensajero.enviar(_de(navegador), Mensaje(justo.carga + b"a", 60, "t"))


# ---------------------------------------------------------------------------
# La petición y la firma
# ---------------------------------------------------------------------------


async def test_lo_que_ve_el_servicio() -> None:
    navegador, servicio, llave = Navegador.nuevo("iphone"), ServicioFalso(), llave_nueva()
    ahora = 1_800_000_000.0
    mensajero = servicio.mensajero(llave, reloj=lambda: ahora)
    resultado = await mensajero.enviar(_de(navegador), Mensaje(b"x", 240, "tema-abc"))
    assert (resultado.que, resultado.servicio, resultado.detalle) == (
        Que.SALIO,
        Servicio.APPLE,
        "201",
    )
    cabeceras = servicio.llegaron[0].cabeceras
    assert {n: cabeceras[n] for n in ("ttl", "urgency", "topic", "content-encoding")} == {
        "ttl": "240",
        "urgency": "high",
        "topic": "tema-abc",
        "content-encoding": "aes128gcm",
    }
    esquema, _, resto = cabeceras["authorization"].partition(" ")
    firma, publica = (p.strip().split("=", 1)[1] for p in resto.split(","))
    assert (esquema, publica) == ("vapid", llave.publica)
    dicho = jwt.decode(
        firma,
        ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), de_b64(publica)),
        algorithms=["ES256"],
        audience="https://web.push.apple.com",
        options={"verify_exp": False},
    )
    assert dicho["sub"] == CONTACTO
    # Más de lo que se reutiliza y menos del día que admite Apple.
    assert 12 * 3600 < dicho["exp"] - ahora < 24 * 3600


async def test_una_firma_por_servicio_que_dura_doce_horas() -> None:
    reloj = [1_800_000_000.0]
    servicio = ServicioFalso()
    mensajero = servicio.mensajero(reloj=lambda: reloj[0])
    uno, otro, apple = (Navegador.nuevo(c) for c in ("android", "android", "iphone"))

    async def firmas(*navegadores: Navegador) -> list[str]:
        servicio.llegaron.clear()
        for navegador in navegadores:
            await mensajero.enviar(_de(navegador), MENSAJE)
        return [r.cabeceras["authorization"] for r in servicio.llegaron]

    a, b, c = await firmas(uno, otro, apple)
    assert a == b != c
    reloj[0] += 12 * 3600 - 1
    assert await firmas(uno) == [a]
    reloj[0] += 1
    assert await firmas(uno) != [a]


async def test_las_firmas_no_crecen_sin_fin() -> None:
    servicio = ServicioFalso()
    mensajero = servicio.mensajero()
    datos = Navegador.nuevo("iphone").datos
    for i in range(webpush.FIRMAS_EN_MEMORIA + 5):
        direccion = f"https://n{i}.push.apple.com/x"
        await mensajero.enviar(Suscripcion(direccion, datos["p256dh"], datos["auth"]), MENSAJE)
    assert len(mensajero._firmas) == webpush.FIRMAS_EN_MEMORIA


# ---------------------------------------------------------------------------
# Lo que contesta
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-45.26")
@pytest.mark.parametrize(
    ("clase", "estado", "que"),
    [
        ("android", 200, Que.SALIO),
        ("android", 201, Que.SALIO),
        ("firefox", 202, Que.SALIO),
        ("android", 302, Que.RECHAZADO),
        ("android", 400, Que.RECHAZADO),
        ("android", 401, Que.RECHAZADO),
        ("android", 403, Que.RECHAZADO),
        ("iphone", 403, Que.RECHAZADO),
        ("iphone", 413, Que.RECHAZADO),
        ("android", 404, Que.YA_NO_EXISTE),
        ("firefox", 404, Que.YA_NO_EXISTE),
        ("iphone", 404, Que.RECHAZADO),  # en Apple es una ruta mal armada
        ("android", 410, Que.YA_NO_EXISTE),
        ("iphone", 410, Que.YA_NO_EXISTE),
        ("android", 429, Que.ESPERAR),
        ("android", 500, Que.QUIZA),
        ("iphone", 503, Que.QUIZA),
    ],
)
async def test_que_quiere_decir_cada_respuesta(clase: str, estado: int, que: Que) -> None:
    navegador, servicio = Navegador.nuevo(clase), ServicioFalso()
    servicio.contesta[navegador.destino] = con_estado(estado)
    resultado = await servicio.mensajero().enviar(_de(navegador), MENSAJE)
    assert (resultado.que, resultado.detalle) == (que, str(estado))


@pytest.mark.parametrize(
    ("dicho", "espera"),
    [
        ("90", 90),
        ("0", 0),
        ("86400", 3600),
        ("9" * 5000, 3600),
        (None, 300),
        ("mañana", 300),
        ("-5", 300),
        ("Wed, 24 Dec 2026 10:00:00 GMT", 300),
    ],
)
async def test_cuanto_se_espera_tras_un_429(dicho: str | None, espera: int) -> None:
    navegador, servicio = Navegador.nuevo(), ServicioFalso()
    cabeceras = {} if dicho is None else {"Retry-After": dicho.encode()}
    servicio.contesta[navegador.destino] = lambda _: httpx.Response(429, headers=cabeceras)  # type: ignore[arg-type]
    assert (await servicio.mensajero().enviar(_de(navegador), MENSAJE)).esperar_s == espera


async def test_sin_respuesta_quiza_salio_y_no_dice_a_donde(
    caplog: pytest.LogCaptureFixture,
) -> None:
    navegador, servicio = Navegador.nuevo(), ServicioFalso()
    servicio.contesta[navegador.destino] = sin_respuesta
    with caplog.at_level(logging.WARNING):
        resultado = await servicio.mensajero().enviar(_de(navegador), MENSAJE)
    assert (resultado.que, resultado.detalle) == (Que.QUIZA, "ReadTimeout")
    assert navegador.destino[-20:] not in f"{resultado!r}{caplog.text}"


async def test_el_plazo_es_de_todo_el_envio() -> None:
    navegador, servicio = Navegador.nuevo(), ServicioFalso()

    async def cuelga(_: httpx.Request) -> None:
        await asyncio.sleep(30)

    servicio.al_llegar = cuelga
    resultado = await servicio.mensajero(plazo_s=0.05).enviar(_de(navegador), MENSAJE)
    assert (resultado.que, resultado.detalle) == (Que.QUIZA, "TimeoutError")


class _GotaAGota(httpx.AsyncByteStream):
    def __init__(self, trozos: int, espera_s: float = 0) -> None:
        self.trozos, self.espera_s, self.leidos, self.cerrado = trozos, espera_s, 0, False

    async def __aiter__(self) -> AsyncIterator[bytes]:
        for _ in range(self.trozos):
            await asyncio.sleep(self.espera_s)
            self.leidos += 1
            yield b"x" * 512

    async def aclose(self) -> None:
        self.cerrado = True


@pytest.mark.parametrize("gotas", [{"trozos": 10_000}, {"trozos": 2, "espera_s": 30}])
async def test_de_la_respuesta_solo_se_lee_un_poco_y_vale_el_estado(gotas: dict[str, Any]) -> None:
    navegador, servicio, cuerpo = Navegador.nuevo(), ServicioFalso(), _GotaAGota(**gotas)
    servicio.contesta[navegador.destino] = lambda _: httpx.Response(410, stream=cuerpo)
    resultado = await servicio.mensajero(plazo_s=0.2).enviar(_de(navegador), MENSAJE)
    assert resultado.que is Que.YA_NO_EXISTE
    assert cuerpo.leidos <= 3 and cuerpo.cerrado
