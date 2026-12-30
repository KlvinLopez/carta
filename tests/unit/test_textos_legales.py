"""Lo que prometen los textos legales sale del código (T-4.101): plazos, cookies y proveedores.

Los borradores de antes caducaron en ocho días: decían tres cosas que el producto ya no hacía. Si una
prueba de aquí falla, cambian a la vez el código, el aviso y `docs/legal/inventario-de-datos.md`.
"""

from __future__ import annotations

import re
from datetime import timedelta
from pathlib import Path

import pytest

from app.core import seguridad
from app.services import (
    aceptaciones,
    alertas,
    analitica,
    aparatos,
    derechos,
    fotos_sin_uso,
    purga_importaciones,
)

RAIZ = Path(__file__).resolve().parents[2]
LEGAL = RAIZ / "docs" / "legal"


def leer(nombre: str) -> str:
    return (LEGAL / nombre).read_text(encoding="utf-8")


AVISO = leer("aviso-de-privacidad.md")
TERMINOS = leer("terminos.md")


def test_el_aviso_nombra_todas_las_cookies_y_ninguna_mas() -> None:
    puestas = {v for k, v in vars(seguridad).items() if k.startswith("COOKIE_")}
    assert set(re.findall(r"(?m)^\| (carta_\w+) \|", AVISO)) == puestas


@pytest.mark.parametrize(
    ("cookie", "plazos"),
    [
        ("carta_invitado", (timedelta(hours=24), timedelta(days=8))),
        ("carta_personal", (seguridad.VIGENCIA_PERSONAL,)),
        ("carta_aparato", (aparatos.SIN_USO, seguridad.VIDA_COOKIE_APARATO)),
        ("carta_aparato_codigo", (seguridad.VIDA_COOKIE_CODIGO,)),
        ("carta_linea_panel", (seguridad.VIDA_PASE_LINEA,)),
    ],
)
def test_cada_cookie_dura_lo_que_dice_el_aviso(cookie: str, plazos: tuple[timedelta, ...]) -> None:
    fila = next(f for f in AVISO.splitlines() if f.startswith(f"| {cookie} |"))
    unidad = {"días": 86400, "horas": 3600, "minutos": 60}
    leidos = [
        timedelta(seconds=int(n) * unidad[u])
        for n, u in re.findall(r"(\d+) (días|horas|minutos)", fila)
    ]
    assert leidos == list(plazos)


def test_el_pase_del_comensal_dura_lo_que_dice_el_aviso() -> None:
    """Los 5 min de margen del pase no se dicen: son para que renovarlo no cueste una cabecera."""
    pase = seguridad.vigencia_invitado() - seguridad.RENOVAR_PASE_TRAS
    assert pase == timedelta(hours=24)
    assert pase + seguridad.CONSERVAR_PASE_CADUCADO == timedelta(days=8)


def test_los_borrados_automaticos_ocurren_cuando_dicen_los_textos() -> None:
    pdf = (purga_importaciones.PLAZO_DIAS, purga_importaciones.PLAZO_SIN_CONFIRMAR_DIAS)
    fotos = fotos_sin_uso.PLAZO_DIAS
    assert f"a los {pdf[0]} días de que la confirmas, o a los {pdf[1]} días de subirla" in AVISO
    assert f"a los {pdf[0]} días de confirmarla o a los {pdf[1]} de subirla" in TERMINOS
    assert f"Una foto que quitas o cambias se borra sola a los {fotos} días" in AVISO
    assert f"las fotos que quitaste o cambiaste, a los {fotos} días" in TERMINOS
    meses = analitica.MESES_DE_HISTORIA
    assert f"El conteo de uso del menú se borra solo a los {meses} meses" in AVISO


@pytest.mark.ac("AC-48.6")
def test_las_notas_duran_lo_que_dicen_los_textos() -> None:
    dias = derechos.DIAS_DE_NOTAS
    assert f"Tus notas para la cocina se borran solas {dias} días después de que confirmas" in AVISO
    inventario = leer("inventario-de-datos.md")
    fila = next(f for f in inventario.splitlines() if f.startswith("| **Nota para la cocina**"))
    assert f"| **{dias} días** desde que se confirmó el pedido" in fila
    assert f"la nota, {dias} días" in inventario
    assert f"se borran solas a los {dias} días" in leer("hoja-para-revisar.md")


@pytest.mark.ac("AC-49.21")
def test_la_aceptacion_de_los_terminos_dura_lo_que_dicen_los_textos() -> None:
    anios = f"{aceptaciones.ANIOS_QUE_SE_GUARDA} años"
    assert f"Qué términos aceptaste se guarda {anios}" in AVISO
    fila = next(
        x for x in leer("inventario-de-datos.md").splitlines() if "`aceptacion_terminos`" in x
    )
    assert anios in fila


def test_a_que_hora_se_aviso_de_una_comanda_dura_lo_que_dicen_los_textos() -> None:
    horas = f"{alertas.SE_PURGA_A_LAS_HORAS} horas"
    assert f"A qué hora te avisamos de cada comanda se borra sola a las {horas}" in AVISO
    fila = next(x for x in leer("inventario-de-datos.md").splitlines() if "`aviso_comanda`" in x)
    assert f"| {horas} |" in fila


def test_las_copias_de_seguridad_duran_lo_que_dicen_los_textos() -> None:
    guion = (RAIZ / "deploy" / "respaldo" / "respaldar.sh").read_text(encoding="utf-8")
    dias = re.search(r'RESPALDO_DIAS="\$\{RESPALDO_DIAS:-(\d+)\}"', guion)
    assert dias
    assert f"hasta {dias[1]} días en las copias de seguridad" in AVISO
    assert f"hasta el [fecha + {dias[1]} días naturales]" in leer("como-contestar-una-solicitud.md")
    assert f"copias de seguridad duran hasta {dias[1]} días" in TERMINOS


def test_ningun_texto_dice_que_lo_de_la_mesa_ya_se_borra_solo() -> None:
    """La purga de 24 meses no existe. Cuando exista, cambian los textos y esta prueba."""
    for texto in (AVISO, leer("aviso-del-personal.md")):
        assert "ningún registro ha llegado todavía a ese límite" in texto
        assert not re.search(r"(mesa|pedidos?|órdenes)[^.]{0,60}se borran? sol", texto)
