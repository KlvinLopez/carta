"""T-3.4: entrar con PIN, la cookie del personal y sus límites (US-26, ADR-013).

`POST /op/entrar` comprueba el restaurante, los topes de intentos (dirección y restaurante) y
el bloqueo de la persona **antes** del hash (un espía sobre `verificar_pin` lo vigila); el
mismo 401 para nombre o PIN equivocados; la cookie vale 12 h sólo para `/api/v1/op` y se
revoca dando de baja a la persona o reasignándole el PIN (sello `sesiones_desde`).
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from http.cookies import SimpleCookie
from typing import Any
from uuid import UUID, uuid4

import jwt
import pytest
from httpx import AsyncClient, Response
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.operacion import limites as limites_op
from app.core.config import settings
from app.core.errores import ErrorCarta, servicio_ocupado
from app.core.seguridad import (
    COOKIE_PERSONAL,
    CredencialPersonal,
    Invitado,
    emitir_token_invitado,
    emitir_token_personal,
    verificar_token_personal,
)
from app.db.models import Mesa, PersonalRestaurante, Restaurante
from app.services import comanda, personal
from tests import fabricas
from tests.aparato_pruebas import cabecera_aparato
from tests.conftest import Fabrica
from tests.personal_pruebas import aparato_del_valor, cabecera_de, con_cookie_personal

OP = "/api/v1/op"
IP_PRUEBAS = "127.0.0.1"  # el par de la conexión de `ASGITransport` (sin secreto del borde)


async def _entrar(
    cliente: AsyncClient, slug: str, personal_id: UUID | str, pin: str = "1234"
) -> Response:
    return await cliente.post(
        f"{OP}/entrar", json={"slug": slug, "personal_id": str(personal_id), "pin": pin}
    )


def _cookie(respuesta: Response) -> SimpleCookie:
    galleta: SimpleCookie = SimpleCookie()
    for valor in respuesta.headers.get_list("set-cookie"):
        galleta.load(valor)
    return galleta


def _token(respuesta: Response) -> str:
    return _cookie(respuesta)[COOKIE_PERSONAL].value


async def _fila(sesion: AsyncSession, persona: PersonalRestaurante) -> PersonalRestaurante:
    fila = await sesion.scalar(
        select(PersonalRestaurante)
        .where(PersonalRestaurante.id == persona.id)
        .execution_options(populate_existing=True)
    )
    assert fila is not None
    return fila


@pytest.fixture
def espia(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Cada llamada a `verificar_pin` (el hash de Argon2id) queda anotada."""
    llamadas: list[str] = []
    original = personal.verificar_pin

    async def verificar(hash_guardado: str, pin: str) -> bool:
        llamadas.append(pin)
        return await original(hash_guardado, pin)

    monkeypatch.setattr(personal, "verificar_pin", verificar)
    return llamadas


# ---------------------------------------------------------------------------
# Pantalla de entrada
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-26.1")
async def test_la_pantalla_de_entrada_lista_solo_los_nombres_activos(
    cliente: AsyncClient, restaurante: Restaurante, fabrica_personal: Fabrica
) -> None:
    beto = await fabrica_personal(restaurante, nombre="Beto")
    ana = await fabrica_personal(restaurante, nombre="ana", rol="capitan")
    await fabrica_personal(restaurante, nombre="Carla", activo=False)
    respuesta = await cliente.get(f"{OP}/personal/{restaurante.slug}")
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.headers["cache-control"] == "private, no-store"
    assert respuesta.json() == {
        "restaurante_nombre": restaurante.nombre,
        "personas": [
            {"id": str(ana.id), "nombre": "ana"},
            {"id": str(beto.id), "nombre": "Beto"},
        ],
    }
    assert "pin" not in respuesta.text and "rol" not in respuesta.text


@pytest.mark.ac("AC-26.1")
@pytest.mark.ac("AC-41.3")
async def test_un_restaurante_inexistente_o_inactivo_no_abre_la_entrada(
    cliente: AsyncClient, fabrica_restaurante: Fabrica, fabrica_personal: Fabrica
) -> None:
    """Desde T-3.27 ningún aparato está autorizado para un restaurante inexistente o inactivo:
    el mismo 403 del aparato que cualquier otro (antes, 404)."""
    inactivo = await fabrica_restaurante(activo=False)
    persona = await fabrica_personal(inactivo)
    for slug in ("no-existe", inactivo.slug, "x" * 300):
        respuesta = await cliente.get(f"{OP}/personal/{slug}")
        assert respuesta.status_code == 403, respuesta.text
        assert respuesta.json()["error"]["codigo"] == "APARATO_NO_AUTORIZADO"
    respuesta = await _entrar(cliente, inactivo.slug, persona.id)
    assert respuesta.status_code == 403


# ---------------------------------------------------------------------------
# Entrar
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-26.3")
async def test_entrar_pone_la_cookie_de_12_h_solo_para_op(
    cliente: AsyncClient, sesion: AsyncSession, restaurante: Restaurante, fabrica_personal: Fabrica
) -> None:
    persona = await fabrica_personal(restaurante, nombre="Marisol")
    respuesta = await _entrar(cliente, restaurante.slug, persona.id)
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.headers["cache-control"] == "private, no-store"
    morsel = _cookie(respuesta)[COOKIE_PERSONAL]
    assert morsel["path"] == "/api/v1/op"
    assert morsel["httponly"] and morsel["secure"]
    assert morsel["samesite"].lower() == "lax"
    assert int(morsel["max-age"]) == 12 * 3600
    cuerpo = respuesta.json()
    assert cuerpo["persona"] == {"id": str(persona.id), "nombre": "Marisol", "rol": "mesero"}
    assert cuerpo["restaurante"]["slug"] == restaurante.slug
    assert "validar_pago" in cuerpo["permisos"]
    assert "liberar_con_cargos" not in cuerpo["permisos"]  # sólo el capitán (Spec 001 §5)
    # El token no lleva rol ni nombre; su hora es la de la base, con microsegundos.
    carga = jwt.decode(_token(respuesta), options={"verify_signature": False})
    assert set(carga) == {"iss", "aud", "sub", "rid", "apa", "emi", "iat", "exp"}
    credencial = verificar_token_personal(_token(respuesta))
    # La autorización del aparato con la que se emitió (AC-41.13, T-4.15).
    aparato = (await cabecera_aparato(sesion, restaurante.id))["Cookie"].partition("=")[2]
    assert credencial.aparato_id == aparato_del_valor(aparato)
    fila = await _fila(sesion, persona)
    assert credencial.emitida_en >= fila.sesiones_desde
    assert fila.ultimo_acceso_en is not None
    assert "1234" not in fila.pin_hash
    # La cookie sirve para el resto de `/op`.
    mesas = await cliente.get(f"{OP}/mesas", headers=con_cookie_personal(_token(respuesta)))
    assert mesas.status_code == 200, mesas.text


@pytest.mark.ac("AC-26.2")
async def test_nombre_o_pin_equivocados_dan_el_mismo_mensaje(
    cliente: AsyncClient,
    restaurante: Restaurante,
    fabrica_restaurante: Fabrica,
    fabrica_personal: Fabrica,
    espia: list[str],
) -> None:
    persona = await fabrica_personal(restaurante)
    baja = await fabrica_personal(restaurante, activo=False)
    ajena = await fabrica_personal(await fabrica_restaurante())
    respuestas = [
        await _entrar(cliente, restaurante.slug, persona.id, "9999"),
        await _entrar(cliente, restaurante.slug, uuid4(), "1234"),
        await _entrar(cliente, restaurante.slug, baja.id, "1234"),
        await _entrar(cliente, restaurante.slug, ajena.id, "1234"),
    ]
    for respuesta in respuestas:
        assert respuesta.status_code == 401, respuesta.text
        error = respuesta.json()["error"]
        assert (error["codigo"], error["mensaje"]) == (
            "CREDENCIALES_INVALIDAS",
            "Nombre o PIN incorrectos.",
        )
        assert "set-cookie" not in respuesta.headers
    # También sin persona se gasta el hash (con el de relleno): el tiempo no lo delata.
    assert len(espia) == 4


@pytest.mark.ac("AC-26.2")
async def test_el_sexto_intento_fallido_en_un_minuto_es_429(
    cliente: AsyncClient, restaurante: Restaurante, fabrica_personal: Fabrica, espia: list[str]
) -> None:
    personas = [await fabrica_personal(restaurante) for _ in range(6)]
    for persona in personas[:5]:  # personas distintas: no es el bloqueo de una sola
        respuesta = await _entrar(cliente, restaurante.slug, persona.id, "0000")
        assert respuesta.status_code == 401
    sexto = await _entrar(cliente, restaurante.slug, personas[5].id, "1234")
    assert sexto.status_code == 429, sexto.text
    assert sexto.json()["error"]["codigo"] == "DEMASIADOS_INTENTOS"
    assert 1 <= int(sexto.headers["retry-after"]) <= 60
    assert len(espia) == 5  # el sexto no calculó el hash


@pytest.mark.ac("AC-26.2")
async def test_los_aciertos_no_gastan_el_tope_de_la_direccion(
    cliente: AsyncClient, restaurante: Restaurante, fabrica_personal: Fabrica
) -> None:
    """Un cambio de turno: ocho personas entran desde el wifi del local en el mismo minuto."""
    for _ in range(8):
        persona = await fabrica_personal(restaurante)
        assert (await _entrar(cliente, restaurante.slug, persona.id)).status_code == 200


@pytest.mark.ac("AC-26.2")
async def test_sin_hash_con_la_persona_bloqueada(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_personal: Fabrica,
    espia: list[str],
) -> None:
    persona = await fabrica_personal(restaurante)
    await sesion.execute(
        text(
            "UPDATE personal_restaurante SET bloqueado_hasta = now() + interval '5 minutes' "
            "WHERE id = :p"
        ),
        {"p": persona.id},
    )
    await sesion.commit()
    respuesta = await _entrar(cliente, restaurante.slug, persona.id, "1234")  # el PIN bueno
    assert respuesta.status_code == 429, respuesta.text
    assert respuesta.json()["error"]["codigo"] == "DEMASIADOS_INTENTOS"
    assert 200 <= int(respuesta.headers["retry-after"]) <= 301
    assert espia == []
    # El bloqueo no gastó el tope de la dirección: otra persona entra.
    otra = await fabrica_personal(restaurante)
    for _ in range(5):
        assert (await _entrar(cliente, restaurante.slug, persona.id)).status_code == 429
    assert (await _entrar(cliente, restaurante.slug, otra.id)).status_code == 200


@pytest.mark.ac("AC-26.2")
async def test_sin_hash_con_el_tope_de_la_ip_superado(
    cliente: AsyncClient, restaurante: Restaurante, fabrica_personal: Fabrica, espia: list[str]
) -> None:
    persona = await fabrica_personal(restaurante)
    for _ in range(limites_op.LIMITE_ENTRAR_POR_IP):
        assert limites_op.entrar_por_ip.intentar(IP_PRUEBAS) is None
    respuesta = await _entrar(cliente, restaurante.slug, persona.id)
    assert respuesta.status_code == 429, respuesta.text
    assert "retry-after" in respuesta.headers
    assert espia == []


@pytest.mark.ac("AC-26.2")
async def test_sin_hash_con_el_tope_del_restaurante_superado(
    cliente: AsyncClient, restaurante: Restaurante, fabrica_personal: Fabrica, espia: list[str]
) -> None:
    persona = await fabrica_personal(restaurante)
    for _ in range(limites_op.LIMITE_FALLOS_POR_RESTAURANTE):
        assert limites_op.fallos_por_restaurante.anotar(str(restaurante.id)) is None
    respuesta = await _entrar(cliente, restaurante.slug, persona.id)
    assert respuesta.status_code == 429, respuesta.text
    assert respuesta.json()["error"]["codigo"] == "DEMASIADOS_INTENTOS"
    assert espia == []


@pytest.mark.ac("AC-26.2")
async def test_bloqueo_progresivo_y_el_acierto_lo_limpia(
    cliente: AsyncClient, sesion: AsyncSession, restaurante: Restaurante, fabrica_personal: Fabrica
) -> None:
    persona = await fabrica_personal(restaurante)
    for intento in range(1, 5):
        assert (await _entrar(cliente, restaurante.slug, persona.id, "0000")).status_code == 401
        fila = await _fila(sesion, persona)
        assert (fila.intentos_fallidos, fila.bloqueado_hasta) == (intento, None)
    assert (await _entrar(cliente, restaurante.slug, persona.id, "0000")).status_code == 401
    fila = await _fila(sesion, persona)
    assert fila.intentos_fallidos == 5
    assert fila.bloqueado_hasta is not None
    ahora = await sesion.scalar(text("SELECT clock_timestamp()"))
    assert timedelta(seconds=50) < fila.bloqueado_hasta - ahora <= timedelta(minutes=1)
    # Desbloqueado por el tiempo (simulado) y con más fallos, el bloqueo crece.
    limites_op.vaciar()
    await sesion.execute(
        text(
            "UPDATE personal_restaurante SET bloqueado_hasta = now() - interval '1 second' "
            "WHERE id = :p"
        ),
        {"p": persona.id},
    )
    await sesion.commit()
    assert (await _entrar(cliente, restaurante.slug, persona.id, "0000")).status_code == 401
    fila = await _fila(sesion, persona)
    ahora = await sesion.scalar(text("SELECT clock_timestamp()"))
    assert fila.bloqueado_hasta is not None
    assert timedelta(minutes=1) < fila.bloqueado_hasta - ahora <= timedelta(minutes=2)
    # El acierto (ya sin bloqueo) lo limpia todo.
    await sesion.execute(
        text("UPDATE personal_restaurante SET bloqueado_hasta = NULL WHERE id = :p"),
        {"p": persona.id},
    )
    await sesion.commit()
    assert (await _entrar(cliente, restaurante.slug, persona.id)).status_code == 200
    fila = await _fila(sesion, persona)
    assert (fila.intentos_fallidos, fila.bloqueado_hasta) == (0, None)


@pytest.mark.ac("AC-26.2")
async def test_un_pin_reasignado_a_mitad_del_hash_no_entra(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_personal: Fabrica,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    persona = await fabrica_personal(restaurante)
    original = personal.verificar_pin

    async def verificar_y_cambiar(hash_guardado: str, pin: str) -> bool:
        bueno = await original(hash_guardado, pin)
        await sesion.execute(
            text("UPDATE personal_restaurante SET pin_hash = :h WHERE id = :p"),
            {
                "h": fabricas.hash_de_pin_de_prueba() + "x",
                "p": persona.id,
            },
        )
        await sesion.commit()
        return bueno

    monkeypatch.setattr(personal, "verificar_pin", verificar_y_cambiar)
    respuesta = await _entrar(cliente, restaurante.slug, persona.id)
    assert respuesta.status_code == 401
    assert "set-cookie" not in respuesta.headers


async def test_el_cuerpo_cuenta_en_el_limite_antes_de_leerse(
    cliente: AsyncClient, restaurante: Restaurante
) -> None:
    for _ in range(limites_op.LIMITE_ENTRAR_POR_IP):
        respuesta = await cliente.post(
            f"{OP}/entrar", content=b"{roto", headers={"Content-Type": "application/json"}
        )
        assert respuesta.status_code == 422
    respuesta = await cliente.post(
        f"{OP}/entrar", content=b"{roto", headers={"Content-Type": "application/json"}
    )
    assert respuesta.status_code == 429


@pytest.mark.parametrize("pin", ["123", "1234567", "12a4", "١٢٣٤", 1234])
async def test_un_pin_mal_formado_es_422_sin_hash(
    cliente: AsyncClient, restaurante: Restaurante, espia: list[str], pin: Any
) -> None:
    respuesta = await cliente.post(
        f"{OP}/entrar",
        json={"slug": restaurante.slug, "personal_id": str(uuid4()), "pin": pin},
    )
    assert respuesta.status_code == 422, respuesta.text
    assert espia == []


# ---------------------------------------------------------------------------
# La cookie: revocación y audiencia (AC-26.3)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-26.3")
async def test_dar_de_baja_o_reasignar_el_pin_revoca_la_cookie(
    cliente: AsyncClient, sesion: AsyncSession, restaurante: Restaurante, fabrica_personal: Fabrica
) -> None:
    persona = await fabrica_personal(restaurante)
    cabecera = await cabecera_de(sesion, persona)
    assert (await cliente.get(f"{OP}/mesas", headers=cabecera)).status_code == 200
    await personal.reasignar_pin(sesion, persona.id, restaurante.id, "5678")
    revocada = await cliente.get(f"{OP}/mesas", headers=cabecera)
    assert revocada.status_code == 401
    assert revocada.json()["error"]["codigo"] == "SESION_REVOCADA"
    # Con el PIN nuevo entra; la baja la saca y reactivarla no resucita la cookie.
    nueva = con_cookie_personal(
        _token(await _entrar(cliente, restaurante.slug, persona.id, "5678"))
    )
    assert (await cliente.get(f"{OP}/mesas", headers=nueva)).status_code == 200
    await personal.cambiar_personal(sesion, persona.id, restaurante.id, activo=False)
    assert (await cliente.get(f"{OP}/mesas", headers=nueva)).status_code == 401
    await personal.cambiar_personal(sesion, persona.id, restaurante.id, activo=True)
    assert (await cliente.get(f"{OP}/mesas", headers=nueva)).status_code == 401


@pytest.mark.ac("AC-26.3")
async def test_un_restaurante_inactivo_deja_sin_acceso(
    cliente: AsyncClient, sesion: AsyncSession, restaurante: Restaurante, fabrica_personal: Fabrica
) -> None:
    cabecera = await cabecera_de(sesion, await fabrica_personal(restaurante))
    restaurante.activo = False
    await sesion.commit()
    # Desde T-3.27 lo frena antes el aparato (un restaurante inactivo no autoriza ninguno).
    respuesta = await cliente.get(f"{OP}/mesas", headers=cabecera)
    assert respuesta.status_code == 403
    assert respuesta.json()["error"]["codigo"] == "APARATO_NO_AUTORIZADO"


@pytest.mark.ac("AC-26.3")
async def test_una_cookie_de_otra_audiencia_o_manipulada_no_vale(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    mesa: Mesa,
    fabrica_personal: Fabrica,
) -> None:
    persona = await fabrica_personal(restaurante)
    invitado = emitir_token_invitado(Invitado(persona.id, uuid4(), restaurante.id))
    ahora = datetime.now(UTC)
    aparato = (await cabecera_aparato(sesion, restaurante.id))["Cookie"]
    apa = aparato_del_valor(aparato.partition("=")[2])
    vencida = emitir_token_personal(
        CredencialPersonal(persona.id, restaurante.id, ahora - timedelta(hours=13), apa)
    )
    falsa = jwt.encode(
        {
            "iss": "carta",
            "aud": "carta:personal",
            "sub": str(persona.id),
            "rid": str(restaurante.id),
            "apa": str(apa),
            "emi": 10**18,
            "iat": int(ahora.timestamp()),
            "exp": int(ahora.timestamp()) + 3600,
        },
        "otra-llave-cualquiera-de-32-bytes!!",
        algorithm="HS256",
    )
    # Un token bien firmado pero de otro restaurante para esa persona.
    cruzado = emitir_token_personal(CredencialPersonal(persona.id, uuid4(), ahora, apa))
    for token, estado, codigo in (
        (invitado, 401, "TOKEN_INVALIDO"),
        (vencida, 401, "TOKEN_EXPIRADO"),
        (falsa, 401, "TOKEN_INVALIDO"),
        # Otro restaurante que el del aparato: desde T-3.27, el rechazo del aparato (AC-41.9).
        (cruzado, 403, "APARATO_NO_AUTORIZADO"),
        ("x" * 2000, 401, "TOKEN_INVALIDO"),
    ):
        cookie = {"Cookie": f"{con_cookie_personal(token)['Cookie']}; {aparato}"}
        respuesta = await cliente.get(f"{OP}/mesas", headers=cookie)
        assert respuesta.status_code == estado, (codigo, respuesta.text)
        assert respuesta.json()["error"]["codigo"] == codigo
    assert settings.JWT_ALGORITMO == "HS256"
    sin = await cliente.get(f"{OP}/mesas", headers={"Cookie": aparato})
    assert sin.json()["error"]["codigo"] == "SIN_CREDENCIAL"


@pytest.mark.ac("AC-26.3")
async def test_la_hora_de_emision_conserva_los_microsegundos(
    sesion: AsyncSession, restaurante: Restaurante, fabrica_personal: Fabrica
) -> None:
    """Una cookie emitida 1 µs antes del sello no vale; en el sello, sí (nota de T-1.6)."""
    persona = await fabrica_personal(restaurante)
    sello = (await _fila(sesion, persona)).sesiones_desde
    for emitida, vale in ((sello - timedelta(microseconds=1), False), (sello, True)):
        token = emitir_token_personal(
            CredencialPersonal(persona.id, restaurante.id, emitida, uuid4())
        )
        credencial = verificar_token_personal(token)
        assert credencial.emitida_en == emitida
        assert personal.sesion_vigente(persona, credencial.emitida_en) is vale


@pytest.mark.ac("AC-26.4")
async def test_el_resumen_es_solo_del_capitan(
    cliente: AsyncClient, sesion: AsyncSession, restaurante: Restaurante, fabrica_personal: Fabrica
) -> None:
    mesero = await fabrica_personal(restaurante)
    capitan = await fabrica_personal(restaurante, rol="capitan")
    respuesta = await cliente.get(f"{OP}/resumen", headers=await cabecera_de(sesion, mesero))
    assert respuesta.status_code == 404
    assert respuesta.json()["error"]["codigo"] == "RECURSO_NO_ENCONTRADO"
    respuesta = await cliente.get(f"{OP}/resumen", headers=await cabecera_de(sesion, capitan))
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["comandas"] == 0
    # El rol sale de la fila: un mesero ascendido entra con una cookie nueva (cambiar el rol
    # revoca la vieja) y ya ve el resumen.
    await personal.cambiar_personal(sesion, mesero.id, restaurante.id, rol="capitan")
    mesero = await _fila(sesion, mesero)
    respuesta = await cliente.get(f"{OP}/resumen", headers=await cabecera_de(sesion, mesero))
    assert respuesta.status_code == 200


@pytest.mark.ac("AC-26.3")
async def test_salir_borra_la_cookie(
    cliente: AsyncClient, sesion: AsyncSession, restaurante: Restaurante, fabrica_personal: Fabrica
) -> None:
    solo_aparato = await cabecera_aparato(sesion, restaurante.id)
    assert (await cliente.post(f"{OP}/salir", headers=solo_aparato)).status_code == 401
    cabecera = await cabecera_de(sesion, await fabrica_personal(restaurante))
    respuesta = await cliente.post(f"{OP}/salir", headers=cabecera)
    assert respuesta.status_code == 204
    morsel = _cookie(respuesta)[COOKIE_PERSONAL]
    assert morsel.value in ("", '""') and morsel["path"] == "/api/v1/op"


async def test_el_hash_de_relleno_tiene_los_parametros_del_servicio() -> None:
    relleno = await comanda.hash_de_relleno()
    assert relleno.startswith(
        f"$argon2id$v=19$m={personal.MEMORIA_ARGON2},t={personal.TIEMPO_ARGON2},"
        f"p={personal.PARALELISMO_ARGON2}$"
    )


class _TopesQueAnotan:
    """Los topes de una petición: sólo dicen si el intento contó como fallo."""

    def __init__(self) -> None:
        self.fallos: list[bool] = []

    def reservar(self, restaurante_id: UUID) -> None: ...

    def soltar(self, restaurante_id: UUID, *, fallo: bool) -> None:
        self.fallos.append(fallo)


@pytest.mark.ac("AC-26.2")
async def test_ningun_hash_se_espera_con_la_transaccion_abierta(
    sesion: AsyncSession, restaurante: Restaurante, monkeypatch: pytest.MonkeyPatch
) -> None:
    """La primera vez que alguien inventa una persona en un worker se calcula además el de relleno. La
    base corta a quien calla con la transacción abierta (02 §10.4)."""
    hechos: list[tuple[str, bool]] = []

    def anotar(nombre: str) -> None:
        original = getattr(personal, nombre)

        async def espia(*args: str) -> Any:
            hechos.append((nombre, sesion.in_transaction()))
            return await original(*args)

        monkeypatch.setattr(personal, nombre, espia)

    anotar("hashear_pin")
    anotar("verificar_pin")
    monkeypatch.setattr(comanda, "_hash_de_relleno", None)
    with pytest.raises(ErrorCarta) as error:
        await comanda.entrar_con_pin(
            sesion, restaurante.slug, uuid4(), "1234", _TopesQueAnotan(), uuid4()
        )
    assert error.value.codigo == "CREDENCIALES_INVALIDAS"
    assert hechos == [("hashear_pin", False), ("verificar_pin", False)]


@pytest.mark.ac("AC-26.2")
@pytest.mark.parametrize("existe", [True, False])
async def test_sin_turno_para_el_hash_el_intento_no_cuenta_exista_o_no_la_persona(
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_personal: Fabrica,
    monkeypatch: pytest.MonkeyPatch,
    existe: bool,
) -> None:
    """Nadie comprobó el PIN: cuesta lo mismo en los dos casos."""

    async def lleno(*_: str) -> Any:
        raise servicio_ocupado("Ocupado.", 1)

    persona = (await fabrica_personal(restaurante)).id if existe else uuid4()
    monkeypatch.setattr(comanda, "_hash_de_relleno", None)
    monkeypatch.setattr(personal, "hashear_pin", lleno)
    monkeypatch.setattr(personal, "verificar_pin", lleno)
    topes = _TopesQueAnotan()
    with pytest.raises(ErrorCarta) as error:
        await comanda.entrar_con_pin(sesion, restaurante.slug, persona, "1234", topes, uuid4())
    assert error.value.codigo == "SERVICIO_OCUPADO"
    assert topes.fallos == [False]
