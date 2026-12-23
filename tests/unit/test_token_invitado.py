"""T-2.1 y T-3.12: token de invitado (AC-01.2, AC-30.1, AC-30.5). JWT HS256 en la cookie
`carta_invitado` que caduca tras 24 h **sin usarse** (se renueva al usarlo, ADR-017 punto 4);
nada personal dentro; cualquier manipulación es 401 con la envoltura y sin pistas."""

from __future__ import annotations

import base64
import json
import warnings
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import jwt
import pytest
from fastapi import Request, Response

from app.core import seguridad
from app.core.config import settings
from app.core.errores import ErrorCarta
from app.core.seguridad import (
    CONSERVAR_PASE_CADUCADO,
    COOKIE_INVITADO,
    RENOVAR_PASE_TRAS,
    Invitado,
    emitir_token_invitado,
    invitado_actual,
    olvidar_anterior,
    pase_caducado,
    poner_cookie_invitado,
    renovar_pase,
    verificar_token_invitado,
    vigencia_invitado,
)

INVITADO = Invitado(miembro_id=uuid4(), sesion_id=uuid4(), restaurante_id=uuid4())


def _carga(token: str) -> dict[str, object]:
    return jwt.decode(token, options={"verify_signature": False})


def _codigo(token: str) -> str:
    with pytest.raises(ErrorCarta) as error:
        verificar_token_invitado(token)
    assert error.value.http == 401
    return error.value.codigo


@pytest.mark.ac("AC-01.2", "AC-30.5")
def test_el_token_identifica_al_invitado_y_aguanta_24_h_sin_usarse() -> None:
    """`iat` es el último uso; `exp` = 24 h más el margen de renovación (5 min): un pase usado
    a las T nunca caduca antes de T + 24 h."""
    ahora = datetime.now(UTC)
    token = emitir_token_invitado(INVITADO, ahora=ahora)
    invitado = verificar_token_invitado(token)
    assert invitado == INVITADO
    assert invitado.usado_en == datetime.fromtimestamp(int(ahora.timestamp()), UTC)
    carga = _carga(token)
    # Literal del ADR-017 punto 4 (24 h) más el margen de renovación (5 min): comparar con las
    # constantes del código no detectaría que cambien (ronda de la maestra, C4).
    vida = timedelta(hours=24, minutes=5)
    assert carga["exp"] - carga["iat"] == int(vida.total_seconds())  # type: ignore[operator]
    assert jwt.get_unverified_header(token)["alg"] == "HS256"


@pytest.mark.ac("AC-01.2")
def test_el_token_no_lleva_datos_personales() -> None:
    """Sólo ids opacos, emisor, audiencia y vigencia (regla dura 10)."""
    assert set(_carga(emitir_token_invitado(INVITADO))) == {
        "iss",
        "aud",
        "sub",
        "sid",
        "rid",
        "iat",
        "exp",
    }


@pytest.mark.ac("AC-34.6", "AC-30.1")
async def test_el_pase_de_un_cambio_recuerda_al_miembro_de_antes_y_al_renovarlo_tambien(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """T-4.45: `ant` sólo está si lo hay, no cuenta para saber quién es y pasa al pase renovado
    hasta que la lectura de la mesa lo olvida (`olvidar_anterior`), que reemite aunque sea
    reciente."""
    anterior = uuid4()
    emitido = datetime.now(UTC).replace(microsecond=0) - RENOVAR_PASE_TRAS
    monkeypatch.setattr(seguridad, "_ahora", lambda: emitido + timedelta(seconds=1))
    token = emitir_token_invitado(replace(INVITADO, anterior=anterior), ahora=emitido)
    leido = verificar_token_invitado(token)
    assert leido == INVITADO and leido.anterior == anterior

    async def renovado(*, olvida: bool) -> Invitado | None:
        peticion, respuesta = _peticion(token), Response()
        invitado = await invitado_actual(peticion)
        if olvida:
            olvidar_anterior(peticion, invitado)
        renovar_pase(peticion, respuesta)
        cookie = respuesta.headers.get("set-cookie")
        if cookie is None:
            return None
        return verificar_token_invitado(cookie.split(";")[0].split("=", 1)[1])

    assert await renovado(olvida=False) is None  # reciente y sin nada que olvidar
    sin = await renovado(olvida=True)
    assert sin == INVITADO and sin.anterior is None
    monkeypatch.setattr(seguridad, "_ahora", lambda: emitido + RENOVAR_PASE_TRAS)
    con = await renovado(olvida=False)
    assert con == INVITADO and con.anterior == anterior


@pytest.mark.ac("AC-01.2", "AC-30.5")
def test_un_pase_sin_usar_25_horas_es_token_expirado() -> None:
    hace_25_horas = datetime.now(UTC) - timedelta(hours=25)
    assert _codigo(emitir_token_invitado(INVITADO, ahora=hace_25_horas)) == "TOKEN_EXPIRADO"


@pytest.mark.ac("AC-01.2", "AC-30.1")
def test_un_pase_de_hace_23_h_59_sigue_valiendo_ya_no_hay_tope_de_seis_horas() -> None:
    for antiguedad in (timedelta(hours=6, seconds=1), timedelta(hours=23, minutes=59)):
        token = emitir_token_invitado(INVITADO, ahora=datetime.now(UTC) - antiguedad)
        assert verificar_token_invitado(token) == INVITADO


def _con_carga(token: str, **cambios: object) -> str:
    """El mismo token con la carga cambiada y la firma original (manipulación)."""
    cabecera, carga, firma = token.split(".")
    datos = json.loads(base64.urlsafe_b64decode(carga + "=" * (-len(carga) % 4)))
    datos.update(cambios)
    nueva = base64.urlsafe_b64encode(json.dumps(datos).encode()).rstrip(b"=").decode()
    return f"{cabecera}.{nueva}.{firma}"


@pytest.mark.ac("AC-01.2")
def test_un_token_manipulado_es_401() -> None:
    token = emitir_token_invitado(INVITADO)
    assert _codigo(_con_carga(token, sid=str(uuid4()))) == "TOKEN_INVALIDO"
    assert _codigo(_con_carga(token, rid=str(uuid4()))) == "TOKEN_INVALIDO"
    cabecera, carga, firma = token.split(".")
    otra_firma = ("A" if firma[0] != "A" else "B") + firma[1:]
    assert _codigo(f"{cabecera}.{carga}.{otra_firma}") == "TOKEN_INVALIDO"


@pytest.mark.parametrize(
    "token",
    ["", "basura", "a.b.c", "x" * 2000, "eyJhbGciOiJIUzI1NiJ9.e30."],
    ids=["vacio", "basura", "tres-partes", "enorme", "sin-firma"],
)
def test_un_token_mal_formado_es_401(token: str) -> None:
    assert _codigo(token) == "TOKEN_INVALIDO"


def _firmar(carga: dict[str, object], llave: str | None = None, alg: str = "HS256") -> str:
    return jwt.encode(carga, llave or settings.SECRET_KEY, algorithm=alg)


def _carga_valida(**cambios: object) -> dict[str, object]:
    ahora = int(datetime.now(UTC).timestamp())
    carga: dict[str, object] = {
        "iss": "carta",
        "aud": "carta:invitado",
        "sub": str(INVITADO.miembro_id),
        "sid": str(INVITADO.sesion_id),
        "rid": str(INVITADO.restaurante_id),
        "iat": ahora,
        "exp": ahora + 3600,
    }
    carga.update(cambios)
    return {k: v for k, v in carga.items() if v is not None}


def test_la_carga_de_referencia_es_valida() -> None:
    """Contraprueba: las variantes de abajo fallan por su cambio, no por la carga base."""
    assert verificar_token_invitado(_firmar(_carga_valida())) == INVITADO


@pytest.mark.parametrize(
    "cambios",
    [
        {"aud": "carta:personal"},
        # Las audiencias de las cookies que retiró T-4.26 (la solicitud y la espera de la mesa
        # por limpiar): un token viejo de ésas, firmado con la misma llave, no es un pase.
        {"aud": "carta:solicitud"},
        {"aud": "carta:espera"},
        {"aud": None},
        {"iss": "otro"},
        {"sub": None},
        {"sid": None},
        {"rid": None},
        {"exp": None},
        {"iat": None},
        {"sub": "no-es-uuid"},
        {"rid": 7},
        {"ant": "no-es-uuid"},
    ],
    ids=lambda c: ",".join(f"{k}={v}" for k, v in c.items()),
)
@pytest.mark.ac("AC-01.2")
def test_un_token_de_otra_audiencia_o_incompleto_es_401(cambios: dict[str, object]) -> None:
    assert _codigo(_firmar(_carga_valida(**cambios))) == "TOKEN_INVALIDO"


def test_un_token_firmado_con_otra_llave_es_401() -> None:
    otra = "otra-llave-de-al-menos-treinta-y-dos-caracteres"
    assert _codigo(_firmar(_carga_valida(), llave=otra)) == "TOKEN_INVALIDO"


@pytest.mark.ac("AC-01.2")
def test_alg_none_u_otro_algoritmo_es_401() -> None:
    sin_firma = jwt.encode(_carga_valida(), key=None, algorithm="none")
    assert _codigo(sin_firma) == "TOKEN_INVALIDO"
    with warnings.catch_warnings():  # la llave de pruebas es corta para HS512; da igual aquí
        warnings.simplefilter("ignore")
        otro_algoritmo = _firmar(_carga_valida(), alg="HS512")
    assert _codigo(otro_algoritmo) == "TOKEN_INVALIDO"


@pytest.mark.ac("AC-01.2", "AC-01.5", "AC-30.5")
def test_la_cookie_es_httponly_secure_lax_y_vive_mas_que_el_pase() -> None:
    """El navegador conserva el pase caducado `CONSERVAR_PASE_CADUCADO` más: `entrar` lo lee
    para dejar flotante la cuenta anterior (AC-30.5)."""
    respuesta = Response()
    poner_cookie_invitado(respuesta, "tok")
    cookie = respuesta.headers["set-cookie"]
    partes = {p.strip().split("=")[0].lower(): p.strip() for p in cookie.split(";")}
    assert partes["carta_invitado"] == "carta_invitado=tok"
    vive = timedelta(hours=24, minutes=5) + timedelta(days=7)  # literales, no las constantes
    assert partes["max-age"] == f"Max-Age={int(vive.total_seconds())}"
    assert partes["path"] == "Path=/api/v1/p"
    assert partes["samesite"].lower() == "samesite=lax"
    assert "httponly" in partes
    assert "secure" in partes
    assert "domain" not in partes  # de primera parte, sólo este host (AC-01.5)


def test_el_invitado_es_inmutable() -> None:
    with pytest.raises(AttributeError):
        INVITADO.sesion_id = UUID(int=0)  # type: ignore[misc]


@pytest.mark.ac("AC-01.2")
def test_un_token_bien_firmado_de_mas_de_1_kb_es_401() -> None:
    """B3d: el tope de largo se aplica antes de decodificar, aun con firma válida."""
    largo = _firmar(_carga_valida(relleno="x" * 1100))
    assert len(largo) > 1024
    assert _codigo(largo) == "TOKEN_INVALIDO"
    justo = _firmar(_carga_valida(relleno="x" * 300))
    assert len(justo) <= 1024
    assert verificar_token_invitado(justo) == INVITADO


# ---------------------------------------------------------------------------
# Fronteras exactas (ronda de la maestra, parte 3, B7)
# ---------------------------------------------------------------------------


def _peticion(token: str) -> Request:
    return Request(
        {"type": "http", "headers": [(b"cookie", f"{COOKIE_INVITADO}={token}".encode())]}
    )


@pytest.mark.ac("AC-30.5")
def test_pase_caducado_fronteras_exactas() -> None:
    """Vigente hasta un segundo antes de `exp`; caducado desde `exp` y hasta 7 días después."""
    emitido = datetime(2026, 12, 1, 12, 0, tzinfo=UTC)
    vence = emitido + vigencia_invitado()
    req = _peticion(emitir_token_invitado(INVITADO, ahora=emitido))
    assert pase_caducado(req, ahora=vence - timedelta(seconds=1)) is None
    assert pase_caducado(req, ahora=vence) == INVITADO
    assert pase_caducado(req, ahora=vence + CONSERVAR_PASE_CADUCADO) is not None
    tarde = vence + CONSERVAR_PASE_CADUCADO + timedelta(seconds=1)
    assert pase_caducado(req, ahora=tarde) is None


@pytest.mark.ac("AC-30.1")
async def test_renovacion_justo_a_los_5_minutos(monkeypatch: pytest.MonkeyPatch) -> None:
    emitido = datetime.now(UTC).replace(microsecond=0)
    token = emitir_token_invitado(INVITADO, ahora=emitido)
    antes, justo = _peticion(token), _peticion(token)
    monkeypatch.setattr(
        seguridad, "_ahora", lambda: emitido + RENOVAR_PASE_TRAS - timedelta(seconds=1)
    )
    await invitado_actual(antes)
    assert seguridad._RENOVAR not in antes.scope.get("state", {})
    monkeypatch.setattr(seguridad, "_ahora", lambda: emitido + RENOVAR_PASE_TRAS)
    await invitado_actual(justo)
    assert seguridad._RENOVAR in justo.scope["state"]
