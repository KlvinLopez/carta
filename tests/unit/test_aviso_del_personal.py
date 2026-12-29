"""El aviso del personal con lo que el restaurante escribió y con lo que no (Spec 011, T-4.113 y
T-4.115): cada frase de `frases-de-las-pantallas.md` entra en el lugar de la que no se puede llenar."""

from __future__ import annotations

import re
from collections.abc import Iterator
from dataclasses import replace

import pytest

from app.core import aviso_del_personal, textos_legales
from app.core.aviso_del_personal import Restaurante
from app.core.markdown_legal import Elemento, ErrorTexto, Titulo
from app.core.textos_legales import Publicacion
from app.schemas.textos import bloques_de
from tests.textos_pruebas import DATOS, ajustes, plano

ENTERO = Restaurante("La Ceiba", "Avenida Dos 2", "hola@ceiba.example")


@pytest.fixture
def publicacion() -> Iterator[Publicacion]:
    textos_legales.olvidar()
    yield textos_legales.publicacion(ajustes())
    textos_legales.olvidar()


def titulos(elementos: tuple[Elemento, ...]) -> list[tuple[int, str]]:
    return [(e.nivel, plano((e,))) for e in elementos if isinstance(e, Titulo)]


def enlaces(elementos: tuple[Elemento, ...]) -> list[str]:
    return re.findall(r"'enlace': '([^']+)'", str([b.model_dump() for b in bloques_de(elementos)]))


@pytest.mark.ac("AC-49.3")
def test_con_todo_escrito_no_cambia_ninguna_palabra(publicacion: Publicacion) -> None:
    datos = {
        "NOMBRE DEL RESTAURANTE": ENTERO.nombre,
        "DOMICILIO DEL RESTAURANTE": "Avenida Dos 2",
        "CORREO DEL RESTAURANTE": "hola@ceiba.example",
    }
    entero = plano(publicacion.texto("aviso-del-personal", datos))
    inicio, resto = entero.split("Aviso corto\n")
    corto, completo = resto.split("\nAviso completo\n")
    assert plano(aviso_del_personal.corto(publicacion, ENTERO)) == corto
    assert plano(aviso_del_personal.completo(publicacion, ENTERO)) == (
        f"{inicio}Aviso completo\n{completo}"
    )


@pytest.mark.ac("AC-49.3")
def test_sin_domicilio_ni_correo_entran_sus_frases_y_lo_demas_sigue(
    publicacion: Publicacion,
) -> None:
    corto = plano(aviso_del_personal.corto(publicacion, Restaurante("La Ceiba")))
    assert corto.startswith(
        "Tus datos en este aparato\n"
        "La Ceiba es responsable de tus datos. Su domicilio te lo da el dueño. "
        "Carta los guarda por encargo del restaurante.\nQué se usa:"
    )
    completo = plano(aviso_del_personal.completo(publicacion, Restaurante("La Ceiba")))
    assert (
        "La Ceiba decide a quién da de alta y con qué nombre, y es responsable de tus datos. "
        f"Su domicilio te lo da el dueño. {DATOS['LEGAL_NOMBRE']}, con domicilio en "
        f"{DATOS['LEGAL_DOMICILIO']}, opera Carta" in completo
    )
    assert "Pídelo al restaurante, en persona con el dueño. Ahí te conocen" in completo
    assert "[" not in corto + completo


@pytest.mark.ac("AC-49.3")
def test_cada_dato_falta_por_su_cuenta(publicacion: Publicacion) -> None:
    sin_correo = plano(aviso_del_personal.completo(publicacion, replace(ENTERO, correo=None)))
    assert "La Ceiba, con domicilio en Avenida Dos 2, decide" in sin_correo
    assert "en persona con el dueño. Ahí" in sin_correo
    sin_domicilio = plano(aviso_del_personal.completo(publicacion, replace(ENTERO, domicilio=None)))
    assert "La Ceiba decide" in sin_domicilio
    assert "en persona con el dueño o en hola@ceiba.example. Ahí" in sin_domicilio


@pytest.mark.ac("AC-49.3")
@pytest.mark.parametrize("vacio", ["", "  \n ", "\u200b", ",\n,"])
def test_un_dato_en_blanco_es_uno_que_falta(publicacion: Publicacion, vacio: str) -> None:
    con = Restaurante("La Ceiba", vacio, vacio)
    assert aviso_del_personal.completo(publicacion, con) == aviso_del_personal.completo(
        publicacion, Restaurante("La Ceiba")
    )


@pytest.mark.ac("AC-49.3")
@pytest.mark.parametrize(
    "raro",
    [
        Restaurante("La [Ceiba](https://malo.example)", "Plaza Norte\n2. Piso *A*", "a@b.example"),
        Restaurante("<b>La Ceiba</b>", "[DOMICILIO] <script>1</script>", "<i>@b.example"),
        Restaurante("Fonda St. Mary. La 2.", "- Interior 4. Col. Centro", "[CORREO]"),
        Restaurante("N" * 300, "D" * 300, "C" * 300),
    ],
    ids=["enlace", "etiquetas", "puntos", "300 letras"],
)
@pytest.mark.parametrize("faltan", [(), ("domicilio",), ("correo",), ("domicilio", "correo")])
def test_lo_que_escribio_una_persona_sale_como_texto(
    publicacion: Publicacion, raro: Restaurante, faltan: tuple[str, ...]
) -> None:
    """Con los mismos trozos que un restaurante cualquiera: ni un enlace, título o punto de más."""
    raro = replace(raro, **dict.fromkeys(faltan))
    normal = replace(ENTERO, **dict.fromkeys(faltan))
    for armado in (aviso_del_personal.corto, aviso_del_personal.completo):
        esperado = plano(armado(publicacion, normal))
        for campo in ("nombre", "domicilio", "correo"):
            if valor := getattr(normal, campo):
                suyo = ", ".join(getattr(raro, campo).splitlines())
                esperado = esperado.replace(valor, suyo)
        elementos = armado(publicacion, raro)
        assert plano(elementos) == esperado
        assert enlaces(elementos) == enlaces(armado(publicacion, normal))


def test_el_nombre_abre_la_oracion_cuando_falta_el_domicilio(publicacion: Publicacion) -> None:
    """La página pone ahí «El restaurante donde trabajas», con mayúscula: a media frase no cabe."""
    armado = plano(aviso_del_personal.completo(publicacion, Restaurante("Zzyzx Ceiba")))
    antes = re.findall(r"(.{0,2})Zzyzx Ceiba", armado, flags=re.DOTALL)
    assert antes and all(a.endswith((". ", "\n")) for a in antes)


@pytest.mark.ac("AC-49.3")
def test_el_completo_conserva_sus_titulos_y_no_trae_el_corto(publicacion: Publicacion) -> None:
    leidos = titulos(aviso_del_personal.completo(publicacion, ENTERO))
    assert leidos[0] == (1, "Aviso de privacidad para el personal del restaurante")
    assert leidos[1] == (2, "Aviso completo")
    assert [t for n, t in leidos if n == 3][0] == "1. Quién es responsable"
    assert "Aviso corto" not in [t for _, t in leidos]
    # Lo que sólo es cierto en la pantalla del PIN.
    assert "en esta misma pantalla" not in plano(aviso_del_personal.completo(publicacion, ENTERO))


def test_si_el_aviso_pierde_una_de_sus_partes_se_dice(publicacion: Publicacion) -> None:
    documento = publicacion.documentos["aviso-del-personal"]
    roto = replace(documento, markdown=documento.markdown.replace("## Aviso completo", "## Otro"))
    with pytest.raises(ErrorTexto, match="Aviso completo"):
        aviso_del_personal.completo(publicacion, ENTERO, documento=roto)
