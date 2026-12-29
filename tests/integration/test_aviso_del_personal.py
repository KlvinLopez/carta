"""El aviso de privacidad de quien atiende, con los datos de su restaurante (T-4.115, AC-49.13 a
AC-49.15): el corto con la lista de nombres, el completo al tocarlo y la vista del dueño. Sólo un
aparato autorizado recibe el domicilio y el correo; con los textos apagados nada cambia."""

from __future__ import annotations

import logging
from collections.abc import Iterator
from datetime import date
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from httpx import AsyncClient
from pydantic import SecretStr
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import aviso_del_personal, textos_legales
from app.core.config import settings
from app.core.errores import mensaje_por_http
from app.db.models import Restaurante, RolOperador, Usuario
from app.services import aviso_del_equipo
from scripts.congelar_texto import congelar
from tests import fabricas
from tests.aparato_pruebas import SIN_APARATO, autorizar, con_cookie_aparato
from tests.auth_pruebas import cabecera_de as cabecera_del_token
from tests.sitios_pruebas import SITIO_CARTA
from tests.textos_pruebas import DATOS, carpeta_legal, congelar_todo, poner_numero

OP = "/api/v1/op/personal"
A = "/api/v1/admin/restaurantes"
DOMICILIO = "Avenida Inventada 12, Barrio de Ejemplo"
CORREO = "privacidad@ceiba.example"
FRASES = textos_legales.secciones_de_frases(
    (textos_legales.RAIZ_LEGAL / "frases-de-las-pantallas.md").read_text(encoding="utf-8")
)


def frase(clave: str, nombre: str) -> str:
    return FRASES[textos_legales.FRASES[clave]].replace("[NOMBRE DEL RESTAURANTE]", nombre)


def poner(monkeypatch: pytest.MonkeyPatch, interruptor: str | None, **datos: str | None) -> None:
    monkeypatch.setattr(settings, "LEGAL_PUBLICAR", interruptor)
    for variable, valor in {**DATOS, **datos}.items():
        monkeypatch.setattr(settings, variable, None if valor is None else SecretStr(valor))


@pytest.fixture(autouse=True)
def limpio(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Cada prueba empieza apagada, sin importar lo que haya en el entorno."""
    poner(monkeypatch, None, LEGAL_NOMBRE=None, LEGAL_DOMICILIO=None, LEGAL_LUGAR=None)
    textos_legales.olvidar()
    yield
    textos_legales.olvidar()


@pytest.fixture
def encendidos(monkeypatch: pytest.MonkeyPatch, tmp_path_factory: pytest.TempPathFactory) -> None:
    """Publicados y sin ninguna versión congelada, también cuando el repositorio ya las tenga."""
    carpeta = carpeta_legal(tmp_path_factory.mktemp("legal"))
    monkeypatch.setattr(textos_legales, "RAIZ_LEGAL", carpeta)
    poner(monkeypatch, "si")


async def ceiba(sesion: AsyncSession, **valores: Any) -> Restaurante:
    datos: dict[str, Any] = {"nombre": "La Ceiba", "direccion": DOMICILIO, "email": CORREO}
    datos.update(valores)
    restaurante = await fabricas.crear_restaurante(sesion, **datos)
    await fabricas.crear_personal(sesion, restaurante, nombre="Marisol")
    return restaurante


def renglones(bloques: list[dict[str, Any]]) -> list[str]:
    """Lo que se lee, un renglón por título, párrafo o punto de lista."""
    salida: list[str] = []
    for bloque in bloques:
        grupos = bloque["elementos"] if bloque["tipo"] == "lista" else [bloque["trozos"]]
        salida += ["".join(t["texto"] for t in trozos) for trozos in grupos]
    return salida


async def del_operador(
    sesion: AsyncSession, r: Restaurante, rol: RolOperador = RolOperador.propietario
) -> dict[str, str]:
    operador = await fabricas.crear_operador(sesion, r, rol=rol)
    usuario = await sesion.get(Usuario, operador.usuario_id)
    assert usuario is not None
    return cabecera_del_token(usuario.firebase_uid)


async def lista(cliente: AsyncClient, r: Restaurante) -> Any:
    respuesta = await cliente.get(f"{OP}/{r.slug}")
    assert respuesta.status_code == 200, respuesta.text
    return respuesta


async def los_dos(cliente: AsyncClient, r: Restaurante) -> tuple[list[str], list[str]]:
    """El corto y el completo, como renglones."""
    corto = (await lista(cliente, r)).json()["aviso"]
    completo = await cliente.get(f"{OP}/{r.slug}/aviso")
    assert completo.status_code == 200, completo.text
    return renglones(corto["bloques"]), renglones(completo.json()["bloques"])


# ── Con los textos apagados, nada cambia ──────────────────────────────────────────────────────


@pytest.mark.ac("AC-49.5")
@pytest.mark.parametrize("interruptor", [None, "no"])
async def test_apagados_la_lista_de_nombres_es_la_de_hoy_byte_por_byte(
    cliente: AsyncClient,
    sesion: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    interruptor: str | None,
) -> None:
    poner(monkeypatch, interruptor)
    r = await ceiba(sesion)
    persona = (await lista(cliente, r)).json()["personas"][0]
    respuesta = await lista(cliente, r)
    hoy = (
        f'{{"restaurante_nombre":"La Ceiba","personas":[{{"id":"{persona["id"]}",'
        f'"nombre":"Marisol"}}]}}'
    )
    assert respuesta.content == hoy.encode()
    assert textos_legales.biblioteca.cache_info().currsize == 0  # no se leyó ningún archivo


@pytest.mark.ac("AC-49.5")
async def test_apagados_no_hay_completo_ni_vista_del_dueno(
    cliente: AsyncClient,
    sesion: AsyncSession,
    cabecera_operador: dict[str, str],
    restaurante: Restaurante,
) -> None:
    r = await ceiba(sesion)
    completo = await cliente.get(f"{OP}/{r.slug}/aviso")
    assert completo.status_code == 404
    # El 404 de siempre, sin decir por qué.
    error = completo.json()["error"]
    assert error["codigo"] == "RECURSO_NO_ENCONTRADO"
    assert error["mensaje"] == mensaje_por_http(404)
    assert CORREO not in completo.text and DOMICILIO not in completo.text

    vista = await cliente.get(f"{A}/{restaurante.id}/aviso-del-equipo", headers=cabecera_operador)
    assert vista.status_code == 200, vista.text
    assert vista.json() == {
        "publicados": False,
        "en_revision": False,
        "corto": None,
        "completo": None,
        "falta": [],
    }


# ── Encendidos: el corto con la lista y el completo al tocarlo ────────────────────────────────


@pytest.mark.ac("AC-49.13")
async def test_con_la_lista_llega_el_aviso_corto_de_su_restaurante(
    cliente: AsyncClient, sesion: AsyncSession, encendidos: None
) -> None:
    r = await ceiba(sesion)
    respuesta = await lista(cliente, r)
    cuerpo = respuesta.json()

    assert [p["nombre"] for p in cuerpo["personas"]] == ["Marisol"]
    aviso = cuerpo["aviso"]
    assert aviso["version"] == 1 and aviso["en_revision"] is True
    leido = renglones(aviso["bloques"])
    assert leido[0] == "Tus datos en este aparato"
    assert leido[1] == (
        f"La Ceiba, con domicilio en {DOMICILIO}, es responsable de tus datos. "
        "Carta los guarda por encargo del restaurante."
    )
    assert leido[-1].startswith("Aviso completo y tus derechos")
    assert "Quién es responsable" not in "\n".join(leido)
    assert not [t for t in leido if "[" in t or "]" in t]
    assert CORREO not in respuesta.text  # el corto no lo necesita
    assert respuesta.headers["cache-control"] == "private, no-store"


@pytest.mark.ac("AC-49.13")
async def test_el_completo_trae_titulo_version_y_sus_secciones(
    cliente: AsyncClient, sesion: AsyncSession, encendidos: None
) -> None:
    r = await ceiba(sesion)
    respuesta = await cliente.get(f"{OP}/{r.slug}/aviso")
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.headers["cache-control"] == "private, no-store"
    cuerpo = respuesta.json()
    assert cuerpo["version"] == 1 and cuerpo["en_revision"] is True
    leido = renglones(cuerpo["bloques"])

    assert leido[0] == "Aviso de privacidad para el personal del restaurante"
    assert leido[1] == "Versión 1. Última actualización: sin fecha."
    assert leido[2] == "Aviso completo"
    assert "1. Quién es responsable" in leido and "9. Si este aviso cambia" in leido
    entero = "\n".join(leido)
    assert "Tus datos en este aparato" not in entero  # el corto ya se leyó en la pantalla
    assert DOMICILIO in entero and CORREO in entero and DATOS["LEGAL_NOMBRE"] in entero
    assert "[" not in entero and "]" not in entero


@pytest.mark.ac("AC-49.13")
async def test_un_restaurante_no_recibe_los_datos_de_otro(
    cliente: AsyncClient, sesion: AsyncSession, encendidos: None
) -> None:
    una = await ceiba(sesion)
    otra = await ceiba(
        sesion, nombre="El Sauz", direccion="Camino Otro 9", email="otro@sauz.example"
    )
    corto, completo = await los_dos(cliente, otra)
    entero = "\n".join(corto + completo)
    assert "El Sauz" in entero and "Camino Otro 9" in entero and "otro@sauz.example" in entero
    assert una.nombre not in entero and DOMICILIO not in entero and CORREO not in entero


# ── Sin domicilio o sin correo ────────────────────────────────────────────────────────────────


@pytest.mark.ac("AC-49.14")
@pytest.mark.parametrize("sin_domicilio", [None, "", "  \n ", ","])
async def test_sin_domicilio_la_frase_completa_y_nunca_un_hueco(
    cliente: AsyncClient, sesion: AsyncSession, encendidos: None, sin_domicilio: str | None
) -> None:
    r = await ceiba(sesion, direccion=sin_domicilio)
    corto, completo = await los_dos(cliente, r)

    assert corto[1] == frase("personal_corto_sin_domicilio", "La Ceiba")
    assert sum("por encargo del restaurante" in t for t in corto) == 1
    primero = completo[completo.index("1. Quién es responsable") + 1]
    assert primero == (
        f"{frase('personal_sin_domicilio', 'La Ceiba')} {DATOS['LEGAL_NOMBRE']}, con domicilio en "
        f"{DATOS['LEGAL_DOMICILIO']}, opera Carta y los guarda por encargo del restaurante, "
        "siguiendo sus instrucciones."
    )
    assert any(f"o en {CORREO}." in t for t in completo)
    assert not [t for t in corto + completo if "en ," in t or "  " in t or "[" in t]


@pytest.mark.ac("AC-49.14")
@pytest.mark.parametrize("sin_correo", [None, "", "   "])
async def test_sin_correo_se_pide_en_persona_y_el_resto_sigue(
    cliente: AsyncClient, sesion: AsyncSession, encendidos: None, sin_correo: str | None
) -> None:
    r = await ceiba(sesion, email=sin_correo)
    corto, completo = await los_dos(cliente, r)

    derechos = completo[completo.index("7. Qué puedes pedir") + 2]
    assert derechos.startswith(
        f"{frase('personal_sin_correo', 'La Ceiba')} Ahí te conocen, así que no hace falta que "
        "mandes tu identificación."
    )
    assert derechos.endswith("le pasamos tu solicitud al restaurante y te avisamos.")
    assert not [t for t in corto + completo if " o en ." in t or "  " in t or "[" in t]
    assert DOMICILIO in corto[1]


@pytest.mark.ac("AC-49.14")
async def test_sin_ninguno_se_arma_entero_y_se_puede_entrar(
    cliente: AsyncClient, sesion: AsyncSession, encendidos: None
) -> None:
    r = await ceiba(sesion, direccion=None, email=None)
    corto, completo = await los_dos(cliente, r)
    assert not [t for t in corto + completo if "[" in t]

    persona = (await lista(cliente, r)).json()["personas"][0]
    entrada = await cliente.post(
        "/api/v1/op/entrar",
        json={"slug": r.slug, "personal_id": persona["id"], "pin": "1234"},
        headers={"Origin": f"http://{SITIO_CARTA}"},
    )
    assert entrada.status_code == 200, entrada.text


# ── Lo que escribe el dueño entra como texto ──────────────────────────────────────────────────

HOSTIL = 'Plaza Norte\n2. Piso <b>local</b> "B" [NOMBRE DEL RESPONSABLE] **x** {a}'


@pytest.mark.ac("AC-49.13")
async def test_un_domicilio_de_dos_renglones_y_con_signos_sale_como_texto(
    cliente: AsyncClient, sesion: AsyncSession, encendidos: None
) -> None:
    r = await ceiba(sesion, direccion=HOSTIL, nombre="Casa [DOMICILIO] <i>")
    corto, completo = await los_dos(cliente, r)
    esperado = 'Plaza Norte, 2. Piso <b>local</b> "B" [NOMBRE DEL RESPONSABLE] **x** {a}'

    assert corto[1].startswith(f"Casa [DOMICILIO] <i>, con domicilio en {esperado}, es ")
    assert any(esperado in t for t in completo)
    aviso = (await lista(cliente, r)).json()["aviso"]["bloques"]
    trozos = [t for b in aviso for t in b.get("trozos", [])]
    assert not [t for t in trozos if t["enlace"] is not None]
    assert not [t for t in trozos if t["negrita"] and "local" in t["texto"]]


@pytest.mark.ac("AC-49.13")
async def test_un_domicilio_larguisimo_llega_entero(
    cliente: AsyncClient, sesion: AsyncSession, encendidos: None
) -> None:
    largo = "Calle " + "W" * 300
    r = await ceiba(sesion, direccion=largo)
    corto, _ = await los_dos(cliente, r)
    assert largo in corto[1]


# ── Si no se puede armar, la lista sale igual ─────────────────────────────────────────────────


def _falla(*_: object, **__: object) -> None:
    raise ValueError(f"no debe salir: {DATOS['LEGAL_NOMBRE']} {DOMICILIO}")


@pytest.mark.ac("AC-49.13")
async def test_si_el_aviso_no_se_puede_armar_salen_los_nombres_como_hoy(
    cliente: AsyncClient,
    sesion: AsyncSession,
    encendidos: None,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    r = await ceiba(sesion)
    monkeypatch.setattr(aviso_del_equipo, "armar_aviso", _falla)
    with caplog.at_level(logging.ERROR):
        respuesta = await lista(cliente, r)
    assert set(respuesta.json()) == {"restaurante_nombre", "personas"}
    assert [p["nombre"] for p in respuesta.json()["personas"]] == ["Marisol"]

    registros = [x for x in caplog.records if x.name == aviso_del_equipo.__name__]
    assert len(registros) == 1 and "ValueError" in registros[0].getMessage()
    dicho = caplog.text
    assert DATOS["LEGAL_NOMBRE"] not in dicho and DOMICILIO not in dicho

    completo = await cliente.get(f"{OP}/{r.slug}/aviso")
    assert completo.status_code == 404 and DOMICILIO not in completo.text


@pytest.mark.ac("AC-49.13")
async def test_si_al_texto_le_falta_una_parte_salen_los_nombres_y_queda_una_linea(
    cliente: AsyncClient,
    sesion: AsyncSession,
    encendidos: None,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    r = await ceiba(sesion)
    assert textos_legales.publicacion(settings).publicados  # después ya no se vuelve a comprobar
    monkeypatch.setattr(aviso_del_personal, "COMPLETO", "## Un título que el texto no tiene")
    with caplog.at_level(logging.ERROR):
        respuesta = await lista(cliente, r)
    assert set(respuesta.json()) == {"restaurante_nombre", "personas"}

    registros = [x for x in caplog.records if x.name == aviso_del_equipo.__name__]
    assert len(registros) == 1 and "ErrorTexto" in registros[0].getMessage()
    dicho = caplog.text
    for dato in (*DATOS.values(), DOMICILIO, CORREO):
        assert dato not in dicho


@pytest.mark.ac("AC-49.13")
async def test_con_un_texto_al_que_le_falta_una_parte_no_se_publica_nada_y_se_entra_igual(
    cliente: AsyncClient,
    sesion: AsyncSession,
    encendidos: None,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """La primera defensa (T-4.113): se comprueba al publicar, antes de que nadie lo pida."""
    r = await ceiba(sesion)
    monkeypatch.setattr(aviso_del_personal, "COMPLETO", "## Un título que el texto no tiene")
    with caplog.at_level(logging.WARNING):
        respuesta = await lista(cliente, r)
        completo = await cliente.get(f"{OP}/{r.slug}/aviso")
    assert set(respuesta.json()) == {"restaurante_nombre", "personas"}
    assert completo.status_code == 404

    dicho = [x.getMessage() for x in caplog.records if x.name == "carta.textos"]
    assert len(dicho) == 1 and aviso_del_personal.TEXTO in dicho[0]
    for dato in (*DATOS.values(), DOMICILIO, CORREO):
        assert dato not in caplog.text


# ── Sólo un aparato autorizado ────────────────────────────────────────────────────────────────


async def _vencer(sesion: AsyncSession, aparato_id: UUID) -> None:
    await sesion.execute(
        text(
            "UPDATE aparato_personal SET ultimo_uso_en = now() - interval '3 days 1 second' "
            "WHERE id = :id"
        ),
        {"id": aparato_id},
    )
    await sesion.commit()


@pytest.mark.ac("AC-49.13")
@pytest.mark.parametrize("ruta", ["", "/aviso"])
async def test_sin_aparato_de_ese_restaurante_no_sale_ni_una_letra(
    cliente: AsyncClient, sesion: AsyncSession, encendidos: None, ruta: str
) -> None:
    r = await ceiba(sesion)
    otro = await ceiba(sesion, nombre="El Sauz")
    _, ajeno = await autorizar(sesion, otro.id)
    propio, valor = await autorizar(sesion, r.id)
    url = f"{OP}/{r.slug}{ruta}"

    sin = await cliente.get(url, headers={SIN_APARATO: "1"})
    de_otro = await cliente.get(url, headers=con_cookie_aparato(ajeno))
    no_existe = await cliente.get(f"{OP}/no-existe{ruta}", headers=con_cookie_aparato(ajeno))
    assert (await cliente.get(url, headers=con_cookie_aparato(valor))).status_code == 200
    await _vencer(sesion, propio.id)
    vencido = await cliente.get(url, headers=con_cookie_aparato(valor))

    respuestas = [sin, de_otro, no_existe, vencido]
    assert {x.status_code for x in respuestas} == {403}
    errores = [x.json()["error"] for x in respuestas]
    for error in errores:
        error.pop("request_id", None)
    assert errores[0]["codigo"] == "APARATO_NO_AUTORIZADO"
    assert all(e == errores[0] for e in errores)
    for x in respuestas:
        assert CORREO not in x.text and DOMICILIO not in x.text and "La Ceiba" not in x.text


# ── La vista del dueño ────────────────────────────────────────────────────────────────────────


@pytest.mark.ac("AC-49.15")
@pytest.mark.parametrize("rol", [RolOperador.propietario, RolOperador.gerente])
async def test_quien_administra_lee_lo_mismo_que_leera_su_equipo(
    cliente: AsyncClient, sesion: AsyncSession, encendidos: None, rol: RolOperador
) -> None:
    r = await ceiba(sesion)
    cabecera = await del_operador(sesion, r, rol)

    vista = await cliente.get(f"{A}/{r.id}/aviso-del-equipo", headers=cabecera)
    assert vista.status_code == 200, vista.text
    cuerpo = vista.json()
    assert cuerpo["publicados"] is True and cuerpo["en_revision"] is True and cuerpo["falta"] == []

    corto = (await lista(cliente, r)).json()["aviso"]["bloques"]
    completo = (await cliente.get(f"{OP}/{r.slug}/aviso")).json()["bloques"]
    assert cuerpo["corto"] == corto and cuerpo["completo"] == completo


@pytest.mark.ac("AC-49.14")
@pytest.mark.parametrize(
    ("valores", "falta"),
    [
        ({"direccion": None}, ["domicilio"]),
        ({"email": ""}, ["correo"]),
        ({"direccion": " \n ", "email": None}, ["domicilio", "correo"]),
        # Lo que `.strip()` daría por escrito y en un renglón no queda nada.
        ({"direccion": ",\n , "}, ["domicilio"]),
        ({"direccion": "\u200b,\u2066"}, ["domicilio"]),
    ],
)
async def test_el_dueno_sabe_que_le_falta(
    cliente: AsyncClient,
    sesion: AsyncSession,
    encendidos: None,
    valores: dict[str, str | None],
    falta: list[str],
) -> None:
    r = await ceiba(sesion, **valores)
    cabecera = await del_operador(sesion, r)
    cuerpo = (await cliente.get(f"{A}/{r.id}/aviso-del-equipo", headers=cabecera)).json()
    assert cuerpo["falta"] == falta
    assert cuerpo["corto"] and cuerpo["completo"]


@pytest.mark.ac("AC-49.15")
async def test_la_vista_del_dueno_es_solo_de_su_restaurante(
    cliente: AsyncClient,
    sesion: AsyncSession,
    encendidos: None,
    cabecera_operador: dict[str, str],
) -> None:
    ajeno = await ceiba(sesion)
    negada = await cliente.get(f"{A}/{ajeno.id}/aviso-del-equipo", headers=cabecera_operador)
    assert negada.status_code == 404
    assert CORREO not in negada.text and DOMICILIO not in negada.text
    sin_token = await cliente.get(f"{A}/{ajeno.id}/aviso-del-equipo")
    assert sin_token.status_code == 401
    en_la_carta = await cliente.get(
        f"{A}/{ajeno.id}/aviso-del-equipo", headers={**cabecera_operador, "Host": SITIO_CARTA}
    )
    assert en_la_carta.status_code == 410


# ── La versión con fecha ──────────────────────────────────────────────────────────────────────


@pytest.mark.ac("AC-49.13")
async def test_con_una_version_en_vigor_dice_su_numero_y_no_dice_en_revision(
    cliente: AsyncClient,
    sesion: AsyncSession,
    encendidos: None,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    carpeta = carpeta_legal(tmp_path)
    congelar_todo(carpeta, date(2020, 1, 1))
    texto = carpeta / f"{aviso_del_personal.TEXTO}.md"
    texto.write_text(texto.read_text(encoding="utf-8") + "\nUna línea más.\n", encoding="utf-8")
    poner_numero(carpeta, aviso_del_personal.TEXTO, 2)
    congelar(
        carpeta,
        texto=aviso_del_personal.TEXTO,
        desde=date(2021, 1, 1),
        motivo="cambio",
        anunciada_el=date(2020, 12, 1),
        que_cambia="Una línea más.",
    )
    monkeypatch.setattr(textos_legales, "RAIZ_LEGAL", carpeta)
    textos_legales.olvidar()
    r = await ceiba(sesion)
    cabecera = await del_operador(sesion, r)

    corto = (await lista(cliente, r)).json()["aviso"]
    completo = (await cliente.get(f"{OP}/{r.slug}/aviso")).json()
    for aviso in (corto, completo):
        assert aviso["version"] == 2 and aviso["en_revision"] is False
    vista = (await cliente.get(f"{A}/{r.id}/aviso-del-equipo", headers=cabecera)).json()
    assert vista["publicados"] is True and vista["en_revision"] is False


# ── El nombre del restaurante ─────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("nombre", [",", " , , ", "\u200b,"])
async def test_un_nombre_que_queda_vacio_en_un_renglon_no_se_puede_guardar(
    cliente: AsyncClient,
    sesion: AsyncSession,
    cabecera_operador: dict[str, str],
    nombre: str,
) -> None:
    creado = await cliente.post(A, json={"nombre": "La Ceiba"}, headers=cabecera_operador)
    assert creado.status_code == 201, creado.text
    rid = creado.json()["id"]
    antes = (await cliente.get(A, headers=cabecera_operador)).json()

    nuevo = await cliente.post(A, json={"nombre": nombre}, headers=cabecera_operador)
    cambiado = await cliente.patch(f"{A}/{rid}", json={"nombre": nombre}, headers=cabecera_operador)

    for respuesta in (nuevo, cambiado):
        assert respuesta.status_code == 422, respuesta.text
        (error,) = respuesta.json()["error"]["detalles"]["errores"]
        assert error["campo"] == "body.nombre"
        assert error["mensaje"] == (
            "Escribe el nombre de tu restaurante: con sólo comas se queda vacío."
        )
    assert (await cliente.get(A, headers=cabecera_operador)).json() == antes
