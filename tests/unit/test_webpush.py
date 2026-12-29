"""T-4.59: a dónde puede llamar Carta, cómo cifra y qué entiende de lo que contesta el servicio
(ADR-025 §4 a §6; AC-45.25, AC-45.26 y AC-45.27)."""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import socket
import ssl
import threading
import time
from collections.abc import AsyncIterator
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec

from app.core import observabilidad, webpush
from app.core.registro import FormateadorJson
from app.core.webpush import (
    ErrorLlave,
    ErrorSuscripcion,
    Mensaje,
    Mensajero,
    Que,
    Resultado,
    Servicio,
    Suscripcion,
    carga_declarativa,
    cifrar_con,
    leer_destino,
    leer_llave,
    leer_suscripcion,
    tachar_destinos,
)
from tests.push_pruebas import (
    CONTACTO,
    Navegador,
    ServicioFalso,
    b64,
    con_estado,
    de_b64,
    llave_nueva,
    rechazo_de,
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
    "punycode de Apple": "https://xn--fm-hmc.push.apple.com/x",
    "punycode mal formado": "https://xn--a.push.apple.com/x",
    "punycode vacío": "https://xn--.push.apple.com/x",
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
    assert servicio.llegaron == servicio.rechazados == []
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
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    for variable in ("HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"):
        monkeypatch.setenv(variable, "http://10.0.0.1:3128")
    url = httpx.URL("https://fcm.googleapis.com/x")
    assert httpx.AsyncClient()._transport_for_url(url) is not httpx.AsyncClient()._transport
    monkeypatch.setenv("SSL_CERT_FILE", str(tmp_path / "otras-autoridades.pem"))
    with pytest.raises(FileNotFoundError):  # quien mira el entorno la lee, y no está
        httpx.AsyncClient()
    clientes = Mensajero(llave_nueva(), CONTACTO)._http
    assert set(clientes) == set(Servicio)
    for cliente in clientes.values():
        assert cliente._transport_for_url(url) is cliente._transport
        assert cliente.follow_redirects is False
        tls = cliente._transport._pool._ssl_context  # type: ignore[attr-defined]
        assert tls.verify_mode is ssl.CERT_REQUIRED and tls.check_hostname is True
        assert (cliente.timeout.read, cliente.timeout.connect) == (5.0, 2.5)
    # Uno lento llena sus conexiones y no las de los otros.
    assert len({id(c._transport._pool) for c in clientes.values()}) == 3  # type: ignore[attr-defined]


@pytest.fixture
def red(monkeypatch: pytest.MonkeyPatch) -> Red:
    return Red(monkeypatch)


class Red:
    """El DNS y las conexiones, sin salir: `dns[nombre]` son sus direcciones, con las `caidas` no hay
    conexión, y con `corte` se abre y falla después."""

    def __init__(self, parche: pytest.MonkeyPatch) -> None:
        self.dns: dict[str, list[str] | threading.Event] = {}
        self.tarda_el_dns = 0.0
        self.caidas: set[str] = set()
        self.corte: httpx.TransportError | None = None
        self.peticiones: list[httpx.Request] = []
        parche.setattr(webpush, "preguntar_al_dns", self._resolver)
        parche.setattr(httpx.AsyncHTTPTransport, "handle_async_request", self._conectar)

    def _resolver(self, host: str) -> list[str]:
        dicho = self.dns.get(host)
        time.sleep(self.tarda_el_dns)
        if isinstance(dicho, threading.Event):
            dicho.wait(10)  # no contesta
            return []
        if dicho is None:
            raise socket.gaierror("no existe")
        return dicho

    async def _conectar(self, peticion: httpx.Request) -> httpx.Response:
        self.peticiones.append(peticion)
        if peticion.url.host in self.caidas:
            raise httpx.ConnectTimeout("nadie")
        if self.corte is not None:
            raise self.corte
        return httpx.Response(201)

    async def enviar(self, clase: str, mensajero: Mensajero | None = None) -> Resultado:
        # Con el plazo de verdad: uno corto se vence en una máquina ocupada y se lee como otro fallo.
        mensajero = mensajero or Mensajero(llave_nueva(), CONTACTO)
        return await mensajero.enviar(_de(Navegador.nuevo(clase)), MENSAJE)


@pytest.mark.ac("AC-45.25")
async def test_se_conecta_a_la_direccion_que_resolvio_y_pide_el_certificado_del_nombre(
    red: Red,
) -> None:
    red.dns["fcm.googleapis.com"] = ["142.250.0.95", "142.250.0.94"]
    red.caidas = {"142.250.0.94"}
    assert (await red.enviar("android")).que is Que.SALIO
    assert [p.url.host for p in red.peticiones] == ["142.250.0.94", "142.250.0.95"]
    for peticion in red.peticiones:
        assert peticion.url.path.startswith("/fcm/send/") and peticion.url.port is None
        assert peticion.headers["host"] == "fcm.googleapis.com"
        assert peticion.extensions["sni_hostname"] == "fcm.googleapis.com"


@pytest.mark.parametrize(
    "corte",
    [
        httpx.ReadError("cortó"),
        httpx.ReadTimeout("nada"),
        httpx.WriteError("a medias"),
        httpx.RemoteProtocolError("cerró"),
    ],
    ids=lambda e: type(e).__name__,
)
async def test_un_corte_despues_de_mandar_no_lo_repite_en_la_otra_direccion(
    red: Red, corte: httpx.TransportError
) -> None:
    """Quizá ya salió: mandarlo otra vez haría sonar el teléfono dos veces."""
    red.dns["fcm.googleapis.com"] = ["142.250.0.94", "142.250.0.95"]
    red.corte = corte
    resultado = await red.enviar("android")
    assert (resultado.que, resultado.detalle) == (Que.QUIZA, type(corte).__name__)
    assert [p.url.host for p in red.peticiones] == ["142.250.0.94"]


@pytest.mark.ac("AC-45.25")
@pytest.mark.parametrize(
    "direcciones",
    [["10.0.0.1"], ["127.0.0.1"], ["169.254.169.254"], ["100.64.0.1"], ["224.0.1.1"], [], None],
)
async def test_si_el_nombre_lleva_a_la_red_interna_no_se_abre_ninguna_conexion(
    red: Red, direcciones: list[str] | None
) -> None:
    if direcciones is not None:
        red.dns["fcm.googleapis.com"] = list(direcciones)
    resultado = await red.enviar("android")
    assert (resultado.que, red.peticiones) == (Que.QUIZA, [])


async def test_un_dns_que_no_contesta_no_le_quita_hilos_a_nadie(red: Red) -> None:
    """Ni al proceso, que comparte el ejecutor de asyncio con la base, ni a los otros dos servicios."""
    bucle, calla = asyncio.get_running_loop(), threading.Event()
    uno = ThreadPoolExecutor(1)
    bucle.set_default_executor(uno)
    red.dns = {"web.push.apple.com": calla, "fcm.googleapis.com": ["142.250.0.95"]}
    mensajero = Mensajero(llave_nueva(), CONTACTO, plazo_s=0.3)
    try:
        apple = await asyncio.gather(
            *(red.enviar("iphone", mensajero) for _ in range(webpush.HILOS_DNS + 1))
        )
        assert {(r.que, r.detalle) for r in apple} == {(Que.QUIZA, "TimeoutError")}
        assert (await red.enviar("android", mensajero)).que is Que.SALIO
        assert await asyncio.wait_for(bucle.run_in_executor(None, lambda: "libre"), 1) == "libre"
    finally:
        calla.set()
        # El bucle es el de toda la sesión de pytest: con un solo hilo se quedaban las que siguen.
        bucle.set_default_executor(ThreadPoolExecutor())
        uno.shutdown()


@pytest.fixture
def dns_impaciente(red: Red, monkeypatch: pytest.MonkeyPatch) -> Red:
    """Con dos direcciones, una de ellas interna, y sin esperar un segundo de verdad."""
    monkeypatch.setattr(webpush, "ESPERA_DNS_S", 0.05)
    red.dns["fcm.googleapis.com"] = ["10.0.0.1", "142.250.0.95"]
    return red


@pytest.mark.ac("AC-45.25")
async def test_si_el_dns_se_cuelga_se_usan_las_ultimas_direcciones_buenas(
    dns_impaciente: Red,
) -> None:
    red, calla = dns_impaciente, threading.Event()
    mensajero = Mensajero(llave_nueva(), CONTACTO, plazo_s=2)
    assert (await red.enviar("android", mensajero)).que is Que.SALIO
    red.dns["fcm.googleapis.com"] = calla
    try:
        # Los primeros dejan colgados todos los hilos; los demás ni llegan a preguntar.
        envios = [red.enviar("android", mensajero) for _ in range(webpush.HILOS_DNS + 20)]
        assert {r.que for r in await asyncio.gather(*envios)} == {Que.SALIO}
        assert {p.url.host for p in red.peticiones} == {"142.250.0.95"}  # nunca la interna
        # Lo que se sabe de un nombre no sirve para otro.
        red.dns["updates.push.services.mozilla.com"] = calla
        mozilla = await red.enviar("firefox", Mensajero(llave_nueva(), CONTACTO, plazo_s=0.2))
        assert (mozilla.que, mozilla.detalle) == (Que.QUIZA, "TimeoutError")
    finally:
        calla.set()


@pytest.mark.ac("AC-45.25")
async def test_si_el_dns_falla_tambien_y_si_contesta_vale_lo_que_diga(dns_impaciente: Red) -> None:
    red, mensajero = dns_impaciente, Mensajero(llave_nueva(), CONTACTO, plazo_s=2)
    nombre = "fcm.googleapis.com"

    async def a_donde() -> str | None:
        antes = len(red.peticiones)
        await red.enviar("android", mensajero)
        return red.peticiones[-1].url.host if len(red.peticiones) > antes else None

    red.tarda_el_dns = webpush.ESPERA_DNS_S * 3
    assert await a_donde() == "142.250.0.95"  # sin ninguna que recordar, se espera
    red.tarda_el_dns = 0
    red.dns.pop(nombre)  # `gaierror`
    assert await a_donde() == "142.250.0.95"
    red.dns[nombre] = ["142.250.0.96"]
    assert await a_donde() == "142.250.0.96"
    red.dns.pop(nombre)
    assert await a_donde() == "142.250.0.96"  # las últimas, no las primeras
    red.dns[nombre] = ["10.0.0.1"]
    assert await a_donde() is None
    red.dns.pop(nombre)
    assert await a_donde() is None  # dijo que no hay ninguna pública: se olvidan


async def test_las_direcciones_se_recuerdan_un_rato_y_de_unos_cuantos_nombres(
    dns_impaciente: Red, monkeypatch: pytest.MonkeyPatch
) -> None:
    red, reloj = dns_impaciente, [1000.0]
    monkeypatch.setattr(webpush, "time", SimpleNamespace(monotonic=lambda: reloj[0]))
    transporte = webpush._ConSuDNS(httpx.create_ssl_context())
    assert await transporte._direcciones("fcm.googleapis.com") == ["142.250.0.95"]
    red.dns.pop("fcm.googleapis.com")
    reloj[0] += webpush.DIRECCIONES_VALEN_S - 1
    assert await transporte._direcciones("fcm.googleapis.com") == ["142.250.0.95"]
    reloj[0] += 1
    with pytest.raises(socket.gaierror):
        await transporte._direcciones("fcm.googleapis.com")
    for i in range(webpush.NOMBRES_EN_MEMORIA + 3):
        red.dns[f"n{i}.push.apple.com"] = ["17.0.0.1"]
        await transporte._direcciones(f"n{i}.push.apple.com")
    assert len(transporte._ultimas) == webpush.NOMBRES_EN_MEMORIA


# ---------------------------------------------------------------------------
# Lo que se tacha del registro
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-45.27")
@pytest.mark.parametrize("clase", ["android", "firefox", "iphone"])
def test_una_direccion_se_tacha_entera_del_texto(clase: str) -> None:
    destino = Navegador.nuevo(clase).destino
    con_la_ip = httpx.URL(destino).copy_with(host="142.250.0.95")  # como sale la petición
    for texto, queda in (
        (f"POST {con_la_ip} dio 410", "POST <aviso> dio 410"),
        (repr(con_la_ip), "URL('<aviso>')"),
        ("la 142.250.0.95 no contesta", "la 142.250.0.95 no contesta"),
        (f"POST {destino} dio 410", "POST <aviso> dio 410"),
        (f"URL('{destino}')", "URL('<aviso>')"),
        (f'{{"a":"{destino.removeprefix("https://")}","b":1}}', '{"a":"<aviso>","b":1}'),
        (destino.upper(), "<aviso>"),
        (f"{destino}\n{destino}", "<aviso>\n<aviso>"),
        ("GET /p/menu/la-ceiba", "GET /p/menu/la-ceiba"),
    ):
        assert tachar_destinos(texto) == queda


@pytest.mark.parametrize(
    "en_medio", ["", "fcm.googleapis.com", "push.apple.com" * 100, "https://1.2.3.4/x"]
)
def test_tachar_tarda_lo_que_mide_el_texto(en_medio: str) -> None:
    """Corre en cada línea del registro, y una ruta de 16,000 letras sin espacios la escribe cualquiera: con
    una expresión cuadrática congelaba el proceso tres segundos."""
    largo = "a" * 50_000
    linea = logging.LogRecord("carta", logging.INFO, "", 0, f"{largo}{en_medio}{largo}", None, None)
    antes = time.perf_counter()
    dicho = json.loads(FormateadorJson().format(linea))["mensaje"]
    assert observabilidad.tachar_texto(dicho) == dicho
    assert time.perf_counter() - antes < 1
    assert dicho == ("<aviso>" if en_medio else largo * 2)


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


def test_el_aviso_vuelve_a_sonar_aunque_sustituya_a_otro() -> None:
    """Sin `renotify`, el segundo con la misma etiqueta llegaría en silencio."""
    aviso = json.loads(
        carga_declarativa(titulo="t", cuerpo="c", abre="https://p/", etiqueta="e", datos={})
    )["notification"]
    assert (aviso["tag"], aviso["renotify"], aviso["silent"]) == ("e", True, False)


@pytest.mark.parametrize(
    ("tema", "cambia", "estado"),
    [
        ("tema", {}, None),
        ("con espacio", {}, 400),
        ("x" * 33, {}, 400),
        ("", {}, 400),
        ("tema", {"reloj": -12 * 3600}, 403),  # dura más de un día
        ("tema", {"reloj": 14 * 3600}, 403),  # venció
        ("tema", {"k": True}, 403),  # la firmó otra llave
        ("tema", {"url": "https://updates.push.services.mozilla.com/x"}, 403),  # es para otro
        ("tema", {"authorization": "vapid"}, 403),
    ],
)
async def test_el_servicio_de_mentira_rechaza_lo_que_rechaza_uno_de_verdad(
    tema: str, cambia: dict[str, Any], estado: int | None
) -> None:
    servicio, navegador = ServicioFalso(), Navegador.nuevo()
    vistas: list[httpx.Request] = []
    cliente = httpx.AsyncClient(
        transport=httpx.MockTransport(lambda p: vistas.append(p) or httpx.Response(201))  # type: ignore[func-returns-value]
    )
    mensaje = Mensaje(MENSAJE.carga, 240, tema)
    await servicio.mensajero(cliente=cliente).enviar(_de(navegador), mensaje)
    [peticion] = vistas
    if "k" in cambia:
        firma = peticion.headers["authorization"].partition(", k=")[0]
        peticion.headers["authorization"] = f"{firma}, k={llave_nueva().publica}"
    if "authorization" in cambia:
        peticion.headers["authorization"] = cambia["authorization"]
    if "url" in cambia:
        peticion.url = httpx.URL(cambia["url"])
    assert rechazo_de(peticion, time.time() + cambia.get("reloj", 0)) == estado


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
        ("²", 300),  # `isdigit` dice que sí e `int` lanza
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
