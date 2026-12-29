"""Cuándo están publicados los textos, qué versión vale y las reglas de las versiones
(ADR-027 §3 y §5, T-4.112)."""

from __future__ import annotations

import json
import logging
import shutil
import subprocess
import sys
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import pytest
from pydantic import SecretStr

from app.core import paginas_legales, textos_legales, versiones_legales
from app.core.config import settings
from app.core.datos_legales import VARIABLES_DE_LOS_DATOS, tachar_datos
from app.core.markdown_legal import ErrorTexto
from app.core.versiones_legales import TEXTOS, Version, anteriores, por_venir, vigente
from scripts.congelar_texto import congelar
from scripts.congelar_texto import main as congelar_por_consola
from tests.textos_pruebas import (
    DATOS,
    ajustes,
    carpeta_legal,
    congelar_todo,
    de_produccion,
    indice,
    poner_numero,
)

HOY = date(2027, 3, 1)
RAIZ = Path(__file__).resolve().parents[2]


@pytest.fixture
def carpeta(tmp_path: Path) -> Path:
    return carpeta_legal(tmp_path)


def estado(carpeta: Path, dia: date = HOY, **cambios: object) -> textos_legales.Publicacion:
    textos_legales.olvidar()
    return textos_legales.publicacion(de_produccion(**cambios), dia, carpeta=carpeta)


# ── El interruptor y los datos ──────────────────────────────────────────────────────────────────


@pytest.mark.ac("AC-49.5")
@pytest.mark.parametrize("interruptor", [None, "", "no", "SI", "sí", "true", "1"])
def test_apagados_no_se_lee_ningun_archivo(interruptor: str | None, tmp_path: Path) -> None:
    textos_legales.olvidar()
    # La carpeta no existe: si algo la leyera, saldría en los motivos.
    publicacion = textos_legales.publicacion(
        ajustes(LEGAL_PUBLICAR=interruptor), HOY, carpeta=tmp_path / "no-hay"
    )
    assert not publicacion.publicados
    assert publicacion.motivos == () and publicacion.documentos == {}
    assert textos_legales.biblioteca.cache_info().currsize == 0


@pytest.mark.ac("AC-49.6")
@pytest.mark.parametrize("falta", sorted(DATOS))
def test_con_dos_de_los_tres_datos_no_se_publica(carpeta: Path, falta: str) -> None:
    congelar_todo(carpeta, HOY)
    assert estado(carpeta).publicados

    for vacio in (None, "", "   \n  ", ",,,"):
        publicacion = estado(carpeta, **{falta: vacio})
        assert not publicacion.publicados
        assert publicacion.motivos == (f"falta {falta}",)
        assert publicacion.datos == {} and publicacion.documentos == {}


@pytest.mark.ac("AC-49.6")
@pytest.mark.parametrize(
    "valor",
    [
        "x" * 10_000,
        "x" * 301,
        "abcd",
        "[DOMICILIO]",
        "[NOMBRE DEL RESPONSABLE]",
        "[tu calle y número]",
        "<tu domicilio>",
        "Calle <número> 4",
        "{lugar}",
    ],
)
def test_un_dato_que_no_vale_no_se_publica_y_se_dice_cual(carpeta: Path, valor: str) -> None:
    congelar_todo(carpeta, HOY)
    publicacion = estado(carpeta, LEGAL_DOMICILIO=valor)
    assert not publicacion.publicados
    assert publicacion.motivos == ("no vale LEGAL_DOMICILIO",)
    assert valor not in " ".join(publicacion.motivos)


@pytest.mark.ac("AC-49.6")
@pytest.mark.ac("AC-49.7")
def test_el_dato_mas_corto_que_se_publica_tambien_se_tacha(
    carpeta: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    congelar_todo(carpeta, HOY)
    assert estado(carpeta, LEGAL_LUGAR="Zzyzx").publicados
    monkeypatch.setattr(settings, "LEGAL_LUGAR", SecretStr("Zzyzx"))
    assert tachar_datos("en Zzyzx hoy") == "en <dato> hoy"


@pytest.mark.ac("AC-49.6")
def test_al_arrancar_dice_que_falta_por_su_nombre_y_nada_mas(
    caplog: pytest.LogCaptureFixture, carpeta: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(textos_legales, "RAIZ_LEGAL", carpeta)
    congelar_todo(carpeta, versiones_legales.hoy())
    textos_legales.olvidar()
    with caplog.at_level(logging.DEBUG, logger="carta.textos"):
        textos_legales.registrar_estado(de_produccion(LEGAL_DOMICILIO=None))
    assert [r.getMessage() for r in caplog.records] == [
        "textos legales: sin publicar; falta LEGAL_DOMICILIO"
    ]


@pytest.mark.ac("AC-49.5")
def test_sin_el_interruptor_el_arranque_no_escribe_nada(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.DEBUG):
        textos_legales.registrar_estado(ajustes(LEGAL_PUBLICAR=None))
    assert caplog.records == []


@pytest.mark.ac("AC-49.7")
def test_un_interruptor_mal_escrito_se_dice_sin_su_valor(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.DEBUG, logger="carta.textos"):
        textos_legales.registrar_estado(ajustes(LEGAL_PUBLICAR="Calle de Ejemplo 404"))
    (registro,) = caplog.records
    assert registro.getMessage() == "textos legales: sin publicar; LEGAL_PUBLICAR sólo vale «si»"


# ── Qué versión vale ────────────────────────────────────────────────────────────────────────────


@pytest.mark.ac("AC-49.6")
def test_en_produccion_un_texto_sin_version_no_publica_ninguno(carpeta: Path) -> None:
    congelar_todo(carpeta, HOY, menos=("acerca",))
    publicacion = estado(carpeta)
    assert not publicacion.publicados
    assert publicacion.motivos == ("falta una versión en vigor de acerca",)


@pytest.mark.ac("AC-49.6")
def test_fuera_de_produccion_sale_la_copia_de_trabajo_en_revision(carpeta: Path) -> None:
    textos_legales.olvidar()
    publicacion = textos_legales.publicacion(ajustes(), HOY, carpeta=carpeta)
    assert publicacion.publicados and publicacion.en_revision
    assert all(d.desde is None and d.version == 1 for d in publicacion.documentos.values())


@pytest.mark.ac("AC-49.6")
def test_fuera_de_produccion_sale_la_primera_que_va_a_empezar(carpeta: Path) -> None:
    """Quien la acepta en staging queda con la huella de una versión que existe, no con la de una
    «versión 2» que nadie congeló."""
    empieza = HOY + timedelta(days=20)
    congelar_todo(carpeta, empieza, menos=("acerca",))
    for desde, que in ((empieza, "Una corrección"), (empieza + timedelta(days=60), "Otra cosa")):
        siguiente = len(versiones_legales.de(indice(carpeta), "terminos")) + 1
        poner_numero(carpeta, "terminos", siguiente)
        congelar(
            carpeta,
            texto="terminos",
            desde=desde,
            motivo="cambio",
            anunciada_el=HOY - timedelta(days=40),
            que_cambia=que,
        )
    # Lo que se esté escribiendo encima no sale mientras haya algo congelado.
    (carpeta / "aviso-de-privacidad.md").write_text("# Otro\n\nVersión 2.\n", encoding="utf-8")
    textos_legales.olvidar()
    fuera = textos_legales.publicacion(ajustes(), HOY, carpeta=carpeta)
    assert fuera.publicados

    congeladas = {(v.texto, v.version): v for v in indice(carpeta)}
    for texto, documento in fuera.documentos.items():
        if texto == "acerca":  # nada congelado: la copia de trabajo, que será la 1
            assert (documento.version, documento.desde) == (1, None)
            continue
        # En los términos, la 2 corrigió a la 1 para el mismo día: la 1 no llegará a valer.
        assert documento.version == (2 if texto == "terminos" else 1), texto
        assert documento.desde == empieza
        la_congelada = congeladas[texto, documento.version]
        assert versiones_legales.huella(documento.markdown.encode("utf-8")) == la_congelada.huella
    # En producción todavía no vale ninguna.
    assert not estado(carpeta).publicados


@pytest.mark.ac("AC-49.23")
def test_una_version_con_fecha_de_manana_no_se_sirve_hoy(carpeta: Path) -> None:
    congelar_todo(carpeta, HOY)
    (carpeta / "acerca.md").write_text(
        "# Acerca de Carta\n\nVersión 2.\n\nLo nuevo.\n", encoding="utf-8"
    )
    congelar(
        carpeta,
        texto="acerca",
        desde=HOY + timedelta(days=1),
        motivo="cambio",
        anunciada_el=HOY,
        que_cambia="Todo",
    )
    hoy = estado(carpeta, HOY)
    assert hoy.publicados and not hoy.en_revision
    assert hoy.documentos["acerca"].version == 1
    assert "Lo nuevo." not in hoy.documentos["acerca"].markdown
    manana = estado(carpeta, HOY + timedelta(days=1))
    assert manana.documentos["acerca"].version == 2
    assert [v.version for v in por_venir(indice(carpeta), "acerca", HOY)] == [2]
    assert anteriores(indice(carpeta), "acerca", HOY) == []
    ((anterior, ultimo_dia),) = anteriores(indice(carpeta), "acerca", HOY + timedelta(days=1))
    assert (anterior.version, anterior.desde, ultimo_dia) == (1, HOY, HOY)


@pytest.mark.ac("AC-49.23")
@pytest.mark.parametrize(
    ("ahora", "dia"),
    [
        # A las 05:59 UTC en la Ciudad de México todavía es el día anterior.
        (datetime(2027, 3, 2, 5, 59, tzinfo=UTC), date(2027, 3, 1)),
        (datetime(2027, 3, 2, 6, 0, tzinfo=UTC), date(2027, 3, 2)),
        (datetime(2027, 3, 1, 23, 59, tzinfo=UTC), date(2027, 3, 1)),
        (datetime(2027, 3, 2, 0, 1, tzinfo=UTC), date(2027, 3, 1)),
    ],
)
def test_el_dia_es_el_del_centro_de_mexico(ahora: datetime, dia: date) -> None:
    assert versiones_legales.hoy(ahora) == dia


@pytest.mark.ac("AC-49.23")
def test_la_version_vigente_cambia_con_la_fecha_sin_reiniciar(
    carpeta: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    congelar_todo(carpeta, HOY)
    poner_numero(carpeta, "acerca", 2)
    congelar(
        carpeta,
        texto="acerca",
        desde=HOY + timedelta(days=1),
        motivo="cambio",
        anunciada_el=HOY,
        que_cambia="Nada",
    )
    textos_legales.olvidar()
    reloj = [HOY]
    monkeypatch.setattr(versiones_legales, "hoy", lambda ahora=None: reloj[0])
    los_ajustes = de_produccion()
    antes = textos_legales.publicacion(los_ajustes, carpeta=carpeta)
    reloj[0] = HOY + timedelta(days=1)
    despues = textos_legales.publicacion(los_ajustes, carpeta=carpeta)
    assert (antes.documentos["acerca"].version, despues.documentos["acerca"].version) == (1, 2)


# ── Las reglas de las versiones ─────────────────────────────────────────────────────────────────


def _nueva(carpeta: Path, texto: str, dias: int, motivo: str = "cambio", **mas: object) -> Version:
    poner_numero(carpeta, texto, len(versiones_legales.de(indice(carpeta), texto)) + 1)
    return congelar(
        carpeta,
        texto=texto,
        desde=HOY + timedelta(days=dias),
        motivo=motivo,
        anunciada_el=HOY,
        que_cambia="Un punto",
        **mas,  # type: ignore[arg-type]
    )


def _foto(carpeta: Path) -> dict[str, bytes]:
    return {
        p.relative_to(carpeta).as_posix(): p.read_bytes() for p in carpeta.rglob("*") if p.is_file()
    }


@pytest.mark.ac("AC-49.24")
@pytest.mark.parametrize(
    ("texto", "motivo"),
    [("terminos", "cambio"), ("terminos", "proveedor"), ("aviso-del-personal", "proveedor")],
)
def test_a_29_dias_no_se_congela_y_a_30_si(carpeta: Path, texto: str, motivo: str) -> None:
    congelar_todo(carpeta, HOY)
    poner_numero(carpeta, texto, 2)
    antes = _foto(carpeta)
    with pytest.raises(ErrorTexto, match="menos de 30 días"):
        _nueva(carpeta, texto, 29, motivo)
    assert _foto(carpeta) == antes  # nada escrito
    assert _nueva(carpeta, texto, 30, motivo).version == 2


@pytest.mark.ac("AC-49.27")
def test_un_proveedor_urgente_vale_el_mismo_dia_y_los_terminos_nunca(carpeta: Path) -> None:
    congelar_todo(carpeta, HOY)
    version = _nueva(carpeta, "aviso-de-privacidad", 0, "proveedor", urgente="Falló el de antes")
    assert version.urgente == "Falló el de antes" and not version.pide_30_dias
    with pytest.raises(ErrorTexto, match="urgente"):
        _nueva(carpeta, "terminos", 0, "proveedor", urgente="Porque sí")
    with pytest.raises(ErrorTexto, match="urgente"):
        _nueva(carpeta, "acerca", 0, "cambio", urgente="Porque sí")


@pytest.mark.ac("AC-49.26")
@pytest.mark.ac("AC-49.27")
@pytest.mark.parametrize(
    ("texto", "motivo", "otro"),
    [
        ("aviso-del-personal", "proveedor", "cambio"),
        ("aviso-del-personal", "proveedor", "uso_nuevo"),
        ("aviso-del-dueno", "uso_nuevo", "cambio"),
    ],
)
def test_corregir_una_anunciada_para_el_mismo_dia_no_borra_su_anuncio(
    carpeta: Path, texto: str, motivo: str, otro: str
) -> None:
    congelar_todo(carpeta, HOY)
    _nueva(carpeta, texto, 40, motivo)
    antes = _foto(carpeta)
    salidas = f"«{motivo}», y su plazo, o que empiece al día siguiente"
    with pytest.raises(ErrorTexto, match=f"{texto} 3: sustituye a la 2 .*{salidas}"):
        _nueva(carpeta, texto, 40, otro)
    poner_numero(carpeta, texto, 2)
    assert _foto(carpeta) == antes  # nada escrito

    # Las dos salidas, y la primera vale también para corregir la corrección.
    assert _nueva(carpeta, texto, 40, motivo).version == 3
    with pytest.raises(ErrorTexto, match=f"{texto} 4: sustituye a la 3 "):
        _nueva(carpeta, texto, 40, otro)
    assert _nueva(carpeta, texto, 40, motivo).version == 4
    assert _nueva(carpeta, texto, 41, otro).version == 5
    # Lo que no se anuncia por su motivo se corrige como siempre, y con otro motivo si resulta que era eso.
    _nueva(carpeta, texto, 80, "cambio")
    assert _nueva(carpeta, texto, 80, motivo).version == 7


@pytest.mark.ac("AC-49.27")
def test_un_indice_que_ya_trae_esa_correccion_se_nota(carpeta: Path) -> None:
    """Lo mira la CI, aunque nadie haya usado el comando."""
    congelar_todo(carpeta, HOY)
    for _ in range(2):
        _nueva(carpeta, "aviso-del-personal", 40, "proveedor")
    versiones = [
        replace(v, motivo="cambio") if (v.texto, v.version) == ("aviso-del-personal", 3) else v
        for v in indice(carpeta)
    ]
    [problema] = versiones_legales.problemas(versiones, carpeta)
    assert problema.startswith("aviso-del-personal 3: sustituye a la 2 el mismo día")


@pytest.mark.ac("AC-49.23")
def test_una_version_congelada_que_cambia_una_letra_se_nota(carpeta: Path) -> None:
    congelar_todo(carpeta, HOY)
    assert versiones_legales.problemas(indice(carpeta), carpeta) == []
    archivo = carpeta / "versiones" / "terminos" / "1.md"
    archivo.write_bytes(archivo.read_bytes().replace(b"Carta", b"Carte", 1))
    assert versiones_legales.problemas(indice(carpeta), carpeta) == [
        "terminos 1: el texto congelado cambió (no coincide su huella)"
    ]


@pytest.mark.ac("AC-49.23")
def test_no_se_congela_un_texto_que_dice_otro_numero(
    carpeta: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """«Versión 1.» en la 2 enseñaría en la página un número que no es el suyo, y para siempre."""
    congelar_todo(carpeta, HOY)
    antes = _foto(carpeta)
    for texto in versiones_legales.CON_PAGINA:
        dentro_de_un_mes = (HOY + timedelta(days=30)).isoformat()
        argumentos = ["--texto", texto, "--desde", dentro_de_un_mes, "--motivo", "cambio"]
        argumentos += ["--anunciada-el", HOY.isoformat(), "--que-cambia", "Un punto"]
        assert congelar_por_consola(argumentos, carpeta=carpeta) == 2
        assert capsys.readouterr().err == (
            f"No se congeló: {texto}.md: el renglón 3 dice «Versión 1.» y es la 2. "
            "Corrígelo ahí y vuelve a congelar\n"
        )
        assert _foto(carpeta) == antes, texto  # nada escrito
        poner_numero(carpeta, texto, 2)
        assert congelar_por_consola(argumentos, carpeta=carpeta) == 0
        antes = _foto(carpeta)
        capsys.readouterr()


@pytest.mark.ac("AC-49.23")
def test_el_numero_solo_lo_exige_un_texto_con_pagina(carpeta: Path) -> None:
    """Un aviso corto o las frases no dicen su versión; uno con página, siempre."""
    congelar_todo(carpeta, HOY)
    for texto in versiones_legales.TEXTOS:
        if texto in versiones_legales.CON_PAGINA:
            continue
        assert "Versión" not in (carpeta / f"{texto}.md").read_text("utf-8").split("\n\n")[1]
        assert _nueva(carpeta, texto, 1).version == 2
    acerca = carpeta / "acerca.md"
    acerca.write_text("# Acerca de Carta\n\nLo nuevo.\n", encoding="utf-8")
    with pytest.raises(ErrorTexto, match=r"^acerca\.md: en el renglón 3 falta «Versión 2\.»"):
        _nueva(carpeta, "acerca", 1)


@pytest.mark.ac("AC-49.23")
def test_una_congelada_con_otro_numero_se_nota_aunque_valga_despues(carpeta: Path) -> None:
    congelar_todo(carpeta, HOY)
    texto = "# Acerca de Carta\n\nVersión 1. Última actualización: [FECHA DE PUBLICACIÓN].\n"
    _congelar_a_mano(carpeta, "acerca", 2, HOY + timedelta(days=90), texto)
    assert versiones_legales.problemas(indice(carpeta), carpeta) == [
        "acerca 2: el renglón 3 dice «Versión 1.» y es la 2"
    ]


@pytest.mark.ac("AC-49.23")
def test_las_reglas_del_indice(carpeta: Path) -> None:
    congelar_todo(carpeta, HOY)
    base = indice(carpeta)
    (terminos,) = [v for v in base if v.texto == "terminos"]
    assert terminos.pide_aceptar and terminos.motivo == "primera"

    def mal(*cambiadas: Version) -> str:
        resto = [v for v in base if v.texto != "terminos"]
        return " | ".join(versiones_legales.problemas([*resto, *cambiadas], carpeta))

    assert mal(terminos) == ""
    assert "pide aceptarse" in mal(replace(terminos, pide_aceptar=False))
    assert "seguidos" in mal(replace(terminos, version=2, motivo="cambio", que_cambia="x"))
    assert "después de empezar" in mal(replace(terminos, anunciada_el=HOY + timedelta(days=1)))
    assert "«primera»" in mal(replace(terminos, motivo="cambio"))
    assert mal() == "versiones/terminos/1.md: está congelado pero no anotado en indice.json"


@pytest.mark.parametrize(
    "contenido",
    [
        "",
        "[]",
        "{}",
        '{"versiones": {}}',
        '{"versiones": [{}]}',
        '{"versiones": [], "otra": 1}',
    ],
)
def test_un_indice_mal_formado_no_publica(carpeta: Path, contenido: str) -> None:
    (carpeta / "versiones" / "indice.json").write_text(contenido, encoding="utf-8")
    publicacion = estado(carpeta)
    assert not publicacion.publicados
    assert publicacion.motivos[0].startswith("no se pudo leer docs/legal")


def test_congelar_no_reescribe_una_version(carpeta: Path) -> None:
    congelar_todo(carpeta, HOY)
    ruta = carpeta / "versiones" / "indice.json"
    datos = json.loads(ruta.read_text("utf-8"))
    datos["versiones"] = [v for v in datos["versiones"] if v["texto"] != "acerca"]
    ruta.write_text(json.dumps(datos), encoding="utf-8")
    antes = _foto(carpeta)
    with pytest.raises(ErrorTexto, match="ya existe"):
        congelar(carpeta, texto="acerca", desde=HOY, motivo="primera", anunciada_el=HOY)
    assert _foto(carpeta) == antes


def test_congelar_no_congela_lo_que_no_se_puede_leer(carpeta: Path) -> None:
    (carpeta / "acerca.md").write_text(
        "# Acerca\n\nVersión 1.\n\nVer [NOMBRE NUEVO].\n", encoding="utf-8"
    )
    antes = _foto(carpeta)
    with pytest.raises(ErrorTexto, match="NOMBRE NUEVO"):
        congelar(carpeta, texto="acerca", desde=HOY, motivo="primera", anunciada_el=HOY)
    assert _foto(carpeta) == antes


def test_el_comando_de_congelar(carpeta: Path, capsys: pytest.CaptureFixture[str]) -> None:
    argumentos = ["--texto", "acerca", "--desde", "2027-03-01", "--motivo", "primera"]
    assert congelar_por_consola(argumentos, carpeta=carpeta) == 0
    assert "Congelada acerca 1" in capsys.readouterr().out
    assert congelar_por_consola(argumentos, carpeta=carpeta) == 2
    assert "No se congeló" in capsys.readouterr().err


def test_el_comando_de_congelar_corre_como_se_documenta() -> None:
    ayuda = subprocess.run(
        [sys.executable, str(RAIZ / "scripts" / "congelar_texto.py"), "--help"],
        capture_output=True,
        text=True,
        timeout=60,
        cwd=RAIZ,
    )
    assert ayuda.returncode == 0 and "--desde" in ayuda.stdout


# ── Una versión que no se puede leer ────────────────────────────────────────────────────────────


def _que_no_se_leen(carpeta: Path, dia: date) -> list[str]:
    """Cada versión congelada, vigente o por venir, con la que Carta no puede armar algo. Una que ya
    no vale sólo tiene su página, y las frases de antes, ninguna."""
    biblioteca = textos_legales.Biblioteca(carpeta)
    datos = {marcador: "Dato de prueba" for marcador in VARIABLES_DE_LOS_DATOS}
    mal = []
    for version in biblioteca.versiones:
        documento = biblioteca.congelado(version)
        try:
            if version in _de_hoy_en_adelante(biblioteca, version.texto, dia):
                textos_legales.comprobar_ese_dia(
                    biblioteca, documento, max(dia, version.desde), datos
                )
            elif version.texto != textos_legales.FRASES_DE_LAS_PANTALLAS:
                textos_legales.armar(documento, datos | textos_legales._DATOS_DE_PRUEBA)
        except ErrorTexto:
            mal.append(f"{version.texto} {version.version}")
    return mal


def _de_hoy_en_adelante(
    biblioteca: textos_legales.Biblioteca, texto: str, dia: date
) -> list[Version]:
    actual = vigente(biblioteca.versiones, texto, dia)
    return [*([actual] if actual else []), *por_venir(biblioteca.versiones, texto, dia)]


def _congelar_a_mano(carpeta: Path, texto: str, numero: int, desde: date, escrito: str) -> None:
    """Como si el lector de hoy ya no entendiera algo que se congeló: `congelar` no lo dejaría."""
    archivo = carpeta / "versiones" / texto / f"{numero}.md"
    archivo.write_text(escrito, encoding="utf-8")
    nueva = Version(
        texto, numero, desde, HOY, versiones_legales.huella(archivo.read_bytes()),
        "cambio", None, False, "Algo",
    )  # fmt: skip
    (carpeta / "versiones" / "indice.json").write_text(
        versiones_legales.escribir_indice([*indice(carpeta), nueva]), encoding="utf-8"
    )


# (el texto, lo que se le quita o se le cambia, cómo queda, y qué dice Carta que le falta)
_SIN_ALGO = [
    ("aviso-del-personal", "## Aviso corto\n", "", "falta el título «## Aviso corto»"),
    ("aviso-del-personal", "## Aviso completo\n", "", "falta el título «## Aviso completo»"),
    ("terminos", "## Anexo 2.", "## Anexo B.", "falta el título «## Anexo 2.»"),
    (
        "frases-de-las-pantallas",
        "Asunto: Derechos de autor\n",
        "",
        "en «Correo ya escrito para reclamar una foto o un texto» falta el renglón «Asunto: …»",
    ),
    (
        "frases-de-las-pantallas",
        "Asunto: Derechos de autor, respuesta del restaurante\n",
        "",
        "en «Correo ya escrito para que el restaurante conteste un reclamo» falta el renglón",
    ),
    (
        "frases-de-las-pantallas",
        "(su domicilio de entonces)",
        "(su domicilio)\n\n(de entonces)",
        "«En una versión anterior, en lugar del domicilio» debe ser un solo párrafo",
    ),
    (
        "frases-de-las-pantallas",
        "Pídelo al restaurante, en persona con el dueño.",
        "Pídelo a [OTRO DATO].",
        "OTRO DATO",
    ),
]


@pytest.mark.ac("AC-49.6")
@pytest.mark.parametrize(("texto", "quitar", "poner", "falta"), _SIN_ALGO)
def test_sin_algo_que_una_pagina_necesita_ni_se_congela_ni_se_publica(
    carpeta: Path, texto: str, quitar: str, poner: str, falta: str
) -> None:
    """Antes de la revisión se publicaba y esa página contestaba 500 (T-4.113)."""
    archivo = carpeta / f"{texto}.md"
    entero = archivo.read_text("utf-8")
    roto = entero.replace(quitar, poner, 1)
    assert roto != entero
    archivo.write_text(roto, encoding="utf-8")
    antes = _foto(carpeta)
    with pytest.raises(ErrorTexto) as error:
        congelar(carpeta, texto=texto, desde=HOY, motivo="primera", anunciada_el=HOY)
    assert falta in str(error.value) and _foto(carpeta) == antes

    # Congelado sin pasar por ahí (o con el lector de antes): no se publica nada, y dice por qué.
    archivo.write_text(entero, encoding="utf-8")
    congelar_todo(carpeta, HOY)
    assert estado(carpeta).publicados
    _congelar_a_mano(carpeta, texto, 2, HOY, roto)
    textos_legales.olvidar()
    publicacion = estado(carpeta)
    assert not publicacion.publicados
    (motivo,) = [m for m in publicacion.motivos if m.startswith(f"no se pudo armar {texto} (")]
    assert falta in motivo


@pytest.mark.ac("AC-49.6")
def test_sin_su_segundo_renglon_tampoco(carpeta: Path) -> None:
    congelar_todo(carpeta, HOY)
    _congelar_a_mano(carpeta, "acerca", 2, HOY, "# Acerca de Carta\n\n## Qué es\n\nUn menú.\n")
    textos_legales.olvidar()
    assert estado(carpeta).motivos == (
        "no se pudo armar acerca (falta el título o, debajo, el renglón con la versión y su fecha)",
    )


@pytest.mark.ac("AC-49.7")
def test_un_fallo_que_nadie_previo_tampoco_se_publica_y_no_lleva_el_texto(
    carpeta: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    congelar_todo(carpeta, HOY)

    def falla(*_: object, **__: object) -> str:
        raise ValueError(f"<p>{DATOS['LEGAL_NOMBRE']}</p>")

    monkeypatch.setattr(paginas_legales, "a_html", falla)
    motivos = estado(carpeta).motivos
    assert "no se pudo armar terminos (una de sus páginas falla (ValueError))" in motivos
    assert DATOS["LEGAL_NOMBRE"] not in " ".join(motivos)


@pytest.mark.ac("AC-49.23")
def test_todas_las_versiones_congeladas_del_repositorio_se_leen() -> None:
    assert _que_no_se_leen(textos_legales.RAIZ_LEGAL, versiones_legales.hoy()) == []


@pytest.mark.ac("AC-49.23")
def test_una_version_por_venir_que_no_se_lee_se_nota_antes_de_su_dia(carpeta: Path) -> None:
    congelar_todo(carpeta, HOY)
    assert _que_no_se_leen(carpeta, HOY) == []
    manana = HOY + timedelta(days=1)
    _congelar_a_mano(carpeta, "acerca", 2, manana, "Ver *esto*.\n")
    _congelar_a_mano(carpeta, "frases-de-las-pantallas", 2, manana, "## Otro título\n\nNada.\n")
    assert _que_no_se_leen(carpeta, HOY) == ["acerca 2", "frases-de-las-pantallas 2"]


@pytest.mark.ac("AC-49.6")
def test_el_dia_que_una_version_los_apaga_sale_una_linea_y_una_sola(
    carpeta: Path, caplog: pytest.LogCaptureFixture
) -> None:
    congelar_todo(carpeta, HOY)
    _congelar_a_mano(carpeta, "acerca", 2, HOY + timedelta(days=1), "Ver *esto*.\n")
    textos_legales.olvidar()

    def mirar(dia: date) -> bool:
        return textos_legales.publicacion(de_produccion(), dia, carpeta=carpeta).publicados

    with caplog.at_level(logging.DEBUG, logger="carta.textos"):
        assert mirar(HOY) and caplog.records == []
        for _ in range(3):
            assert not mirar(HOY + timedelta(days=1))
        (registro,) = caplog.records
        assert registro.levelno == logging.WARNING
        linea = registro.getMessage()
        assert linea.startswith("textos legales: sin publicar; no se pudo armar acerca")
        assert not any(dato in linea for dato in DATOS.values())
        assert not mirar(HOY + timedelta(days=2))
    assert len(caplog.records) == 2


@pytest.mark.ac("AC-49.6")
def test_un_archivo_que_no_se_pudo_leer_una_vez_no_los_deja_apagados(carpeta: Path) -> None:
    congelar_todo(carpeta, HOY)
    textos_legales.olvidar()
    archivo = carpeta / "versiones" / "terminos" / "1.md"
    aparte = archivo.with_suffix(".aparte")
    archivo.rename(aparte)

    def mirar() -> textos_legales.Publicacion:
        return textos_legales.publicacion(de_produccion(), HOY, carpeta=carpeta)

    assert mirar().motivos == ("no se pudo leer docs/legal (FileNotFoundError)",)
    aparte.rename(archivo)
    assert mirar().publicados  # sin olvidar nada


# ── Lo que ya salió en una etiqueta ─────────────────────────────────────────────────────────────


def _git(repositorio: Path, *orden: str) -> str:
    return subprocess.run(
        ["git", "-c", "user.name=Prueba", "-c", "user.email=prueba@ejemplo.invalid", *orden],
        cwd=repositorio,
        capture_output=True,
        text=True,
        timeout=60,
        check=True,
    ).stdout


RUTA_DEL_INDICE = "docs/legal/versiones/indice.json"


def _reescritas(repositorio: Path, actual: tuple[Version, ...], dia: date) -> list[str]:
    """Lo que alguna etiqueta `v*` ya publicó y el índice de hoy cambió: otra huella, otro `desde`
    que ya había llegado, o ya no está."""
    ahora = {(v.texto, v.version): v for v in actual}
    mal = []
    for etiqueta in _git(repositorio, "tag", "--list", "v*").split():
        if not _git(repositorio, "ls-tree", "--name-only", etiqueta, "--", RUTA_DEL_INDICE):
            continue  # anterior a los textos
        # Sólo estos cuatro campos: un índice de antes puede tener menos que el de hoy.
        for antes in json.loads(_git(repositorio, "show", f"{etiqueta}:{RUTA_DEL_INDICE}"))[
            "versiones"
        ]:
            quien = f"{antes['texto']} {antes['version']} ({etiqueta})"
            hoy_esta = ahora.get((antes["texto"], antes["version"]))
            desde = date.fromisoformat(antes["desde"])
            if hoy_esta is None:
                mal.append(f"{quien}: ya no está en el índice")
            elif hoy_esta.huella != antes["huella"]:
                mal.append(f"{quien}: cambió su texto (otra huella)")
            elif desde <= dia and hoy_esta.desde != desde:
                mal.append(f"{quien}: cambió su `desde`, que ya había llegado")
    return mal


@pytest.mark.ac("AC-49.23")
def test_ninguna_version_publicada_en_una_etiqueta_se_reescribio() -> None:
    assert _git(RAIZ, "tag", "--list", "v*"), (
        "Faltan las etiquetas en el clon (la CI y el hook de sesión las traen): "
        "`git fetch --no-tags origin '+refs/tags/v*:refs/tags/v*'`"
    )
    actual = textos_legales.Biblioteca(textos_legales.RAIZ_LEGAL).versiones
    assert _reescritas(RAIZ, actual, versiones_legales.hoy()) == []


@pytest.mark.ac("AC-49.23")
def test_cambiar_la_huella_o_una_fecha_que_ya_llego_de_algo_etiquetado_se_nota(
    tmp_path: Path,
) -> None:
    ayer, manana = HOY - timedelta(days=1), HOY + timedelta(days=1)
    pasada = Version("terminos", 1, ayer, ayer, "a" * 64, "primera", None, True, None)
    futura = Version("acerca", 2, manana, ayer, "b" * 64, "cambio", None, False, "Algo")
    archivo = tmp_path / RUTA_DEL_INDICE
    archivo.parent.mkdir(parents=True)
    _git(tmp_path, "init", "--quiet")

    def etiquetar(nombre: str, *versiones: Version) -> None:
        archivo.write_text(versiones_legales.escribir_indice(versiones), encoding="utf-8")
        _git(tmp_path, "add", "-A")
        _git(
            tmp_path, "-c", "commit.gpgsign=false", "commit", "--quiet", "--allow-empty", "-m", "x"
        )
        _git(tmp_path, "-c", "tag.gpgsign=false", "tag", nombre)

    (tmp_path / "antes").write_text("sin textos\n", encoding="utf-8")
    _git(tmp_path, "add", "-A")
    _git(tmp_path, "-c", "commit.gpgsign=false", "commit", "--quiet", "-m", "antes")
    _git(tmp_path, "-c", "tag.gpgsign=false", "tag", "v0.1.0")
    etiquetar("v9.0.0", pasada, futura)
    etiquetar("otra-cosa", replace(pasada, huella="c" * 64))  # no es una versión de Carta

    def mal(*actual: Version) -> list[str]:
        return _reescritas(tmp_path, actual, HOY)

    assert mal(pasada, futura) == []
    # Lo que todavía no empieza sí se puede mover; su texto, no.
    assert mal(pasada, replace(futura, desde=manana + timedelta(days=9))) == []
    assert mal(pasada, replace(futura, huella="c" * 64)) == [
        "acerca 2 (v9.0.0): cambió su texto (otra huella)"
    ]
    assert mal(replace(pasada, huella="c" * 64), futura) == [
        "terminos 1 (v9.0.0): cambió su texto (otra huella)"
    ]
    assert mal(replace(pasada, desde=HOY), futura) == [
        "terminos 1 (v9.0.0): cambió su `desde`, que ya había llegado"
    ]
    assert mal(pasada) == ["acerca 2 (v9.0.0): ya no está en el índice"]


# ── Lo que está en el repositorio ───────────────────────────────────────────────────────────────


@pytest.mark.ac("AC-49.23")
def test_las_versiones_del_repositorio_cumplen_las_reglas() -> None:
    biblioteca = textos_legales.Biblioteca(textos_legales.RAIZ_LEGAL)
    assert versiones_legales.problemas(biblioteca.versiones, textos_legales.RAIZ_LEGAL) == []


@pytest.mark.ac("AC-49.6")
def test_en_el_repositorio_o_todos_los_textos_tienen_version_en_vigor_o_ninguno() -> None:
    """Un texto nuevo que el código pida y nadie congele apagaría todos en producción."""
    versiones = textos_legales.Biblioteca(textos_legales.RAIZ_LEGAL).versiones
    dia = versiones_legales.hoy()
    con_version = [t for t in TEXTOS if vigente(versiones, t, dia)]
    assert con_version in ([], list(TEXTOS)), (
        f"sin versión en vigor: {set(TEXTOS) - set(con_version)}"
    )


@pytest.mark.ac("AC-49.6")
def test_un_texto_nuevo_sin_version_apaga_los_demas_en_produccion(
    carpeta: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Lo que vigila la prueba de arriba: esto es lo que pasaría."""
    congelar_todo(carpeta, HOY)
    shutil.copy(carpeta / "acerca.md", carpeta / "nuevo.md")
    monkeypatch.setattr(textos_legales, "TEXTOS", (*TEXTOS, "nuevo"))
    assert estado(carpeta).motivos == ("falta una versión en vigor de nuevo",)
