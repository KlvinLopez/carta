"""T-2.3 y T-2.8: IP del cliente detrás de Cloudflare, y la ventana móvil en memoria.

La IP decide el cubo del límite de quien no trae cookie, el tope de líneas por IP y el
`ip_hash` de la analítica. Un cliente puede escribir lo que quiera en `X-Forwarded-For` y en
`CF-Connecting-IP`; sólo la cabecera `X-Carta-Borde` con el secreto (que pone la regla de
Cloudflare) hace creíble `CF-Connecting-IP`. Sin ella todo va al cubo `DIRECTO`.
"""

from __future__ import annotations

import asyncio
import secrets
from typing import Any

import pytest
from fastapi import HTTPException
from pydantic import SecretStr
from starlette.datastructures import Headers
from starlette.requests import Request

from app.api.publico import limites
from app.api.publico.limites import DESCONOCIDA, DIRECTO, VentanaMovil, ip_del_cliente
from app.core.config import settings

SECRETO = "s" * 40
PUBLICA = "203.0.114.7"
OTRA = "198.51.101.9"


class Reloj:
    def __init__(self) -> None:
        self.ahora = 1000.0

    def __call__(self) -> float:
        return self.ahora


def _ip(cabeceras: dict[str, str], par: str | None, secreto: str = SECRETO) -> str:
    return ip_del_cliente(Headers(headers=cabeceras), par, secreto)


def _borde(ip: str, valor: str = SECRETO) -> dict[str, str]:
    return {"x-carta-borde": valor, "cf-connecting-ip": ip}


@pytest.mark.parametrize(
    ("cabeceras", "par", "esperada"),
    [
        # Con la cabecera del borde: manda CF-Connecting-IP; el par y XFF no cuentan.
        (_borde(OTRA), "10.0.0.2", OTRA),
        ({**_borde(OTRA), "x-forwarded-for": PUBLICA}, PUBLICA, OTRA),
        (_borde("2001:db8:1:2:ffff::1"), None, "2001:db8:1:2::/64"),
        (_borde(f"::ffff:{PUBLICA}"), None, PUBLICA),
        (_borde("[2001:db8:1:2::1]:443"), None, "2001:db8:1:2::/64"),
        # Del borde pero sin CF-Connecting-IP útil: un cubo compartido, nunca el par.
        (_borde("no-es-ip"), PUBLICA, DESCONOCIDA),
        (_borde(""), PUBLICA, DESCONOCIDA),
        (_borde("fe80::1%eth0"), PUBLICA, DESCONOCIDA),
        ({"x-carta-borde": SECRETO}, PUBLICA, DESCONOCIDA),
        # Sin la cabecera, o con otro valor: DIRECTO, digan lo que digan las demás.
        ({}, PUBLICA, DIRECTO),
        ({"cf-connecting-ip": OTRA}, PUBLICA, DIRECTO),
        ({"x-forwarded-for": f"9.9.9.9, {PUBLICA}", "cf-connecting-ip": OTRA}, PUBLICA, DIRECTO),
        (_borde(OTRA, valor=SECRETO[:-1]), PUBLICA, DIRECTO),
        (_borde(OTRA, valor=SECRETO + "s"), PUBLICA, DIRECTO),
        (_borde(OTRA, valor=SECRETO.upper()), PUBLICA, DIRECTO),
        (_borde(OTRA, valor=""), PUBLICA, DIRECTO),
        (_borde(OTRA, valor="ñ" * 40), PUBLICA, DIRECTO),
    ],
)
def test_ip_del_cliente_con_secreto(
    cabeceras: dict[str, str], par: str | None, esperada: str
) -> None:
    assert _ip(cabeceras, par) == esperada


@pytest.mark.parametrize(
    ("cabeceras", "par", "esperada"),
    [
        # Sin secreto (desarrollo y pruebas): el par de la conexión y nada más.
        ({}, "127.0.0.1", "127.0.0.1"),
        ({}, None, DESCONOCIDA),
        ({}, "no-es-ip", DESCONOCIDA),
        ({"x-forwarded-for": PUBLICA, "cf-connecting-ip": OTRA}, "127.0.0.1", "127.0.0.1"),
        (_borde(OTRA), "127.0.0.1", "127.0.0.1"),
        ({}, "2001:db8:1:2::abcd", "2001:db8:1:2::/64"),
    ],
)
def test_ip_del_cliente_sin_secreto(
    cabeceras: dict[str, str], par: str | None, esperada: str
) -> None:
    assert _ip(cabeceras, par, secreto="") == esperada


def test_dos_lineas_de_la_cabecera_del_borde_no_valen() -> None:
    """La regla de Cloudflare fija la cabecera (la sustituye): dos líneas significan que una la
    escribió el cliente, y no se elige cuál creer."""
    for orden in ((SECRETO, "x"), ("x", SECRETO), (SECRETO, SECRETO)):
        cabeceras = Headers(
            raw=[(b"x-carta-borde", v.encode()) for v in orden]
            + [(b"cf-connecting-ip", OTRA.encode())]
        )
        assert ip_del_cliente(cabeceras, PUBLICA, SECRETO) == DIRECTO


def test_un_cliente_directo_que_rota_las_cabeceras_no_elige_su_cubo() -> None:
    """Directo al dominio de la plataforma (sin Cloudflare), rotar `X-Forwarded-For` y
    `CF-Connecting-IP` y probar valores de la cabecera del borde deja todo en `DIRECTO`."""
    cubos = {
        _ip(
            {
                "x-forwarded-for": f"{n}.{n}.{n}.{n}, 10.0.0.{n}",
                "cf-connecting-ip": f"5.5.5.{n}",
                "x-carta-borde": f"{n:040d}",
            },
            f"{n}.1.1.1",
        )
        for n in range(1, 60)
    }
    assert cubos == {DIRECTO}


def test_la_comparacion_es_en_tiempo_constante(monkeypatch: pytest.MonkeyPatch) -> None:
    """La cabecera se compara con `hmac.compare_digest`, nunca con `==`."""
    llamadas: list[tuple[bytes, bytes]] = []
    original = limites.hmac.compare_digest

    def espia(a: bytes, b: bytes) -> bool:
        llamadas.append((a, b))
        return original(a, b)

    monkeypatch.setattr(limites.hmac, "compare_digest", espia)
    assert _ip(_borde(OTRA), None) == OTRA
    assert _ip(_borde(OTRA, valor="x" * 40), None) == DIRECTO
    assert llamadas == [(SECRETO.encode(), SECRETO.encode()), (b"x" * 40, SECRETO.encode())]


def test_ip_de_peticion_lee_el_secreto_de_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    alcance: dict[str, Any] = {
        "type": "http",
        "method": "GET",
        "path": "/",
        "headers": [(b"cf-connecting-ip", OTRA.encode())],
        "client": (PUBLICA, 1234),
    }
    monkeypatch.setattr(settings, "SECRETO_DEL_BORDE", None)
    assert limites.ip_de_peticion(Request(alcance)) == PUBLICA
    monkeypatch.setattr(settings, "SECRETO_DEL_BORDE", SecretStr(SECRETO))
    assert limites.ip_de_peticion(Request(alcance)) == DIRECTO
    alcance["headers"].append((b"x-carta-borde", SECRETO.encode()))
    assert limites.ip_de_peticion(Request(alcance)) == OTRA


def test_ya_no_hay_rangos_de_cloudflare_ni_saltos_de_x_forwarded_for() -> None:
    """T-2.8: la confianza viene sólo del secreto; una lista de rangos que se desactualiza o un
    recorrido de `X-Forwarded-For` serían otra puerta."""
    assert not hasattr(limites, "RANGOS_CLOUDFLARE")
    assert not hasattr(limites, "RANGOS_INTERNOS")


# ---------------------------------------------------------------------------
# Ventana móvil
# ---------------------------------------------------------------------------


def test_la_peticion_121_dentro_de_cualquier_minuto_es_rechazada() -> None:
    reloj = Reloj()
    ventana = VentanaMovil(120, 60, reloj=reloj)
    for _ in range(120):
        assert ventana.intentar("a") is None
        reloj.ahora += 0.25  # 120 en 30 s
    espera = ventana.intentar("a")
    assert espera == pytest.approx(30)
    # Al vencer la primera marca cabe una más, no 120 de golpe (no es ventana fija).
    reloj.ahora = 1000.0 + 60.0
    assert ventana.intentar("a") is None
    assert ventana.intentar("a") is not None


def test_una_marca_de_exactamente_60_s_ya_no_cuenta() -> None:
    reloj = Reloj()
    ventana = VentanaMovil(2, 60, reloj=reloj)
    assert ventana.intentar("a") is None
    assert ventana.intentar("a") is None
    reloj.ahora = 1000.0 + 59.999
    assert ventana.intentar("a") == pytest.approx(0.001, abs=1e-6)
    reloj.ahora = 1000.0 + 60.0
    assert ventana.intentar("a") is None


def test_lo_rechazado_no_cuenta_y_otra_clave_no_se_ve_afectada() -> None:
    reloj = Reloj()
    ventana = VentanaMovil(3, 60, reloj=reloj)
    for _ in range(3):
        assert ventana.intentar("a") is None
    for _ in range(50):
        assert ventana.intentar("a") is not None
    assert ventana.intentar("b") is None
    reloj.ahora += 60.001
    for _ in range(3):
        assert ventana.intentar("a") is None


def test_peso_cuenta_varios_intentos_y_no_anota_si_no_caben() -> None:
    reloj = Reloj()
    ventana = VentanaMovil(120, 60, reloj=reloj)
    assert ventana.intentar("a", 50) is None
    assert ventana.intentar("a", 50) is None
    assert ventana.intentar("a", 50) is not None  # 150 > 120
    assert ventana.intentar("a", 20) is None  # lo rechazado no se anotó
    assert ventana.intentar("a", 1) is not None
    assert ventana.intentar("b", 121) == 60


def test_las_claves_quietas_se_olvidan_y_hay_un_tope() -> None:
    reloj = Reloj()
    ventana = VentanaMovil(5, 60, max_claves=100, reloj=reloj)
    for n in range(100):
        ventana.intentar(f"k{n}")
    assert len(ventana) == 100
    ventana.intentar("otra")
    assert len(ventana) == 100  # se olvidó la más vieja
    reloj.ahora += 61
    ventana.intentar("nueva")
    assert len(ventana) < 100  # la purga va quitando las vencidas


def test_la_clave_activa_sobrevive_al_tope_de_claves() -> None:
    reloj = Reloj()
    ventana = VentanaMovil(2, 60, max_claves=3, reloj=reloj)
    for clave in ("a", "b", "c", "a"):
        assert ventana.intentar(clave) is None
    assert ventana.intentar("d") is None  # olvida la más quieta: `b`, no `a`
    assert ventana.intentar("a") is not None  # `a` conserva sus dos marcas
    assert ventana.intentar("b") is None
    assert ventana.intentar("b") is None  # `b` empezó de cero


def test_vaciar_vacia_todos_los_limitadores() -> None:
    todos = (
        limites.por_token,
        limites.por_ip,
        limites.eventos_por_token,
        limites.scan_por_miembro,
    )
    for limitador in todos:
        limitador.intentar("x")
    limites.vaciar()
    assert [len(limitador) for limitador in todos] == [0, 0, 0, 0]


def _peticion(cabeceras: list[tuple[bytes, bytes]]) -> Request:
    alcance: dict[str, Any] = {
        "type": "http",
        "method": "GET",
        "path": "/api/v1/p/menu/x",
        "headers": cabeceras,
        "client": ("10.0.0.2", 1234),
        "query_string": b"",
    }
    return Request(alcance)


async def test_rafaga_simultanea_en_un_worker_deja_pasar_exactamente_el_limite() -> None:
    async def una() -> bool:
        await asyncio.sleep(0)
        try:
            limites.contar(_peticion([(b"x-forwarded-for", PUBLICA.encode())]))
        except HTTPException as error:
            assert error.status_code == 429
            assert int(error.headers["Retry-After"]) >= 1  # type: ignore[index]
            return False
        return True

    resultados = await asyncio.gather(*(una() for _ in range(limites.LIMITE_POR_IP + 50)))
    assert sum(resultados) == 600


def test_sin_client_ni_cabecera_la_ip_es_desconocida() -> None:
    alcance: dict[str, Any] = {"type": "http", "method": "GET", "path": "/", "headers": []}
    assert limites.ip_de_peticion(Request(alcance)) == DESCONOCIDA


# ---------------------------------------------------------------------------
# Revisión de T-2.8: rotación sin caída (C3) y aviso de un borde roto (B3)
# ---------------------------------------------------------------------------

# Al azar (ronda 2, C2): un literal del repositorio pasaría la validación de `Settings`.
NUEVO = secrets.token_hex(32)


def test_durante_una_rotacion_valen_el_vigente_y_el_nuevo() -> None:
    for valor in (SECRETO, NUEVO):
        assert ip_del_cliente(Headers(headers=_borde(OTRA, valor)), None, SECRETO, NUEVO) == OTRA
    for valor in ("x" * 40, SECRETO + NUEVO, ""):
        cabeceras = Headers(headers=_borde(OTRA, valor))
        assert ip_del_cliente(cabeceras, None, SECRETO, NUEVO) == DIRECTO
    # Los vacíos no cuentan: con sólo uno, el otro no abre la puerta.
    assert ip_del_cliente(Headers(headers=_borde(OTRA, NUEVO)), None, SECRETO, "") == DIRECTO
    assert ip_del_cliente(Headers(headers=_borde(OTRA, "")), PUBLICA, "", "") == PUBLICA


def test_se_compara_con_todos_los_secretos_sin_cortar(monkeypatch: pytest.MonkeyPatch) -> None:
    llamadas: list[bytes] = []
    original = limites.hmac.compare_digest

    def espia(a: bytes, b: bytes) -> bool:
        llamadas.append(b)
        return original(a, b)

    monkeypatch.setattr(limites.hmac, "compare_digest", espia)
    assert ip_del_cliente(Headers(headers=_borde(OTRA)), None, SECRETO, NUEVO) == OTRA
    assert llamadas == [SECRETO.encode(), NUEVO.encode()]


def test_ip_de_peticion_acepta_el_nuevo_de_settings(monkeypatch: pytest.MonkeyPatch) -> None:
    alcance: dict[str, Any] = {
        "type": "http",
        "method": "GET",
        "path": "/",
        "headers": [(b"cf-connecting-ip", OTRA.encode()), (b"x-carta-borde", NUEVO.encode())],
        "client": (PUBLICA, 1234),
    }
    monkeypatch.setattr(settings, "SECRETO_DEL_BORDE", SecretStr(SECRETO))
    monkeypatch.setattr(settings, "SECRETO_DEL_BORDE_NUEVO", None)
    assert limites.ip_de_peticion(Request(alcance)) == DIRECTO
    monkeypatch.setattr(settings, "SECRETO_DEL_BORDE_NUEVO", SecretStr(NUEVO))
    assert limites.ip_de_peticion(Request(alcance)) == OTRA


def test_el_vigia_avisa_una_vez_por_periodo_sin_cabeceras_ni_ip(
    caplog: pytest.LogCaptureFixture,
) -> None:
    reloj = Reloj()
    vigia = limites.VigiaDirecto(5, 300.0, reloj=reloj)
    with caplog.at_level("WARNING", logger="carta.limites"):
        for _ in range(5):
            vigia.anotar()
        assert not caplog.records  # en el umbral, nada
        for _ in range(50):
            vigia.anotar()
        assert len(caplog.records) == 1
        reloj.ahora += 299
        for _ in range(50):
            vigia.anotar()
        assert len(caplog.records) == 1
        reloj.ahora += 2
        for _ in range(50):
            vigia.anotar()
        assert len(caplog.records) == 2
        reloj.ahora += 1000  # la ventana se vació: hacen falta otra vez más de 5
        for _ in range(5):
            vigia.anotar()
        assert len(caplog.records) == 2
    assert "cabecera del borde" in caplog.records[0].getMessage()


@pytest.mark.ac("AC-24.2")
def test_ip_de_peticion_en_rotacion_acepta_vigente_y_nuevo(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Ronda 2, B1: en plena rotación valen los dos. Con `(NUEVO or VIEJO,)` el viejo caería en
    el cubo directo y todo el borde, que aún manda el viejo, compartiría un cubo."""
    monkeypatch.setattr(settings, "SECRETO_DEL_BORDE", SecretStr(SECRETO))
    monkeypatch.setattr(settings, "SECRETO_DEL_BORDE_NUEVO", SecretStr(NUEVO))

    def ip(valor: str, real: str) -> str:
        alcance: dict[str, Any] = {
            "type": "http",
            "method": "GET",
            "path": "/",
            "headers": [(b"cf-connecting-ip", real.encode()), (b"x-carta-borde", valor.encode())],
            "client": (PUBLICA, 1234),
        }
        return limites.ip_de_peticion(Request(alcance))

    assert ip(SECRETO, OTRA) == OTRA
    assert ip(NUEVO, "198.51.101.10") == "198.51.101.10"
    assert ip(secrets.token_hex(32), OTRA) == DIRECTO


def test_vaciar_reinicia_el_vigia(monkeypatch: pytest.MonkeyPatch) -> None:
    """Ronda 2, C4 (M12): `limites.vaciar()` olvida la cuenta y el último aviso del vigía."""
    reloj = Reloj()
    vigia = limites.VigiaDirecto(2, 300.0, reloj=reloj)
    monkeypatch.setattr(limites, "vigia_directo", vigia)
    for _ in range(5):
        vigia.anotar()
    assert vigia._ultimo_aviso is not None and len(vigia._ventana) == 1
    limites.vaciar()
    assert vigia._ultimo_aviso is None and len(vigia._ventana) == 0


def test_ip_de_peticion_anota_en_el_vigia_solo_el_cubo_directo(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Ronda 2, C1: el vigía cuenta en `ip_de_peticion`, el único sitio donde se decide."""
    anotadas: list[int] = []
    monkeypatch.setattr(limites.vigia_directo, "anotar", lambda: anotadas.append(1))
    monkeypatch.setattr(settings, "SECRETO_DEL_BORDE", SecretStr(SECRETO))
    monkeypatch.setattr(settings, "SECRETO_DEL_BORDE_NUEVO", None)
    alcance: dict[str, Any] = {
        "type": "http",
        "method": "GET",
        "path": "/",
        "headers": [(b"cf-connecting-ip", OTRA.encode())],
        "client": (PUBLICA, 1234),
    }
    assert limites.ip_de_peticion(Request(alcance)) == DIRECTO
    assert anotadas == [1]
    alcance["headers"].append((b"x-carta-borde", SECRETO.encode()))
    assert limites.ip_de_peticion(Request(alcance)) == OTRA
    assert anotadas == [1]


def test_el_vigia_cuenta_una_vez_por_peticion(monkeypatch: pytest.MonkeyPatch) -> None:
    """Ronda 3, C1: una petición sin cookie pasa por `ip_de_peticion` en `contar` y otra vez
    en la ruta (`origen_de`, `registro.abrir`), a veces con otro `Request` sobre el mismo
    `scope`. El vigía cuenta peticiones, no llamadas; una petición nueva sí vuelve a contar."""
    anotadas: list[int] = []
    monkeypatch.setattr(limites.vigia_directo, "anotar", lambda: anotadas.append(1))
    monkeypatch.setattr(settings, "SECRETO_DEL_BORDE", SecretStr(SECRETO))
    monkeypatch.setattr(settings, "SECRETO_DEL_BORDE_NUEVO", None)

    def alcance() -> dict[str, Any]:
        return {
            "type": "http",
            "method": "GET",
            "path": "/",
            "headers": [(b"cf-connecting-ip", OTRA.encode())],
            "client": (PUBLICA, 1234),
        }

    una = alcance()
    peticion = Request(una)
    assert limites.ip_de_peticion(peticion) == DIRECTO
    assert limites.ip_de_peticion(peticion) == DIRECTO
    assert limites.ip_de_peticion(Request(una)) == DIRECTO  # otro `Request`, el mismo `scope`
    assert anotadas == [1]
    assert limites.ip_de_peticion(Request(alcance())) == DIRECTO
    assert anotadas == [1, 1]
