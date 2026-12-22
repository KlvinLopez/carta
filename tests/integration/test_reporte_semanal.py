"""T-4.6 (AC-24.3): `scripts/reporte_semanal.py`, el Markdown del piloto.

El reporte se compara **entero**, renglón por renglón, sobre la semilla (`scripts/seed.py`) con la
semana de `tests/metricas_pruebas.py` encima (sus cuentas a mano están en `sembrar_semana`), y otra
vez sin nada que contar, corriendo el guion como lo corre una persona."""

from __future__ import annotations

import asyncio
import os
import subprocess
import sys
from collections.abc import AsyncIterator
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import func, select, text, update
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.config import VARIABLES_R2
from app.db.models import PersonalRestaurante, Platillo, Restaurante
from app.services import assets, metricas
from scripts import reporte_semanal, seed
from scripts.reporte_semanal import Semana, SinReporte, leer_semana
from tests.comanda_pruebas import MesaReal, mesa_confirmada
from tests.conftest import Fabrica
from tests.fabricas import crear_personal, crear_platillo
from tests.metricas_pruebas import LUNES, MIERCOLES, VIERNES, Sala, sembrar_semana

pytestmark = pytest.mark.ac("AC-24.3")

RAIZ = Path(__file__).resolve().parents[2]
SEMANA = leer_semana("2026-W47")

DE_LA_SEMILLA = """\
# Reporte semanal de La Ceiba

Semana 2026-W47: del lunes 16 al domingo 22 de noviembre de 2026. Los días y las horas son los de `America/Mexico_City`.

**La semana todavía no termina:** estos números van a cambiar.

## La semana en cuentas

- **Mesas:** 5. Grupos que empezaron una mesa en Carta. También cuentan las mesas que el personal liberó con «No había nadie».
- **Comensales que entraron:** 8. Quien sale de la mesa y vuelve cuenta dos veces.
- **Comandas:** 7. Las que salieron a la cocina, también las que se cancelaron.

## Las métricas del piloto

- **M1 · Mesas que usaron Carta:** 25 % (5 de 20). Mesas en Carta entre las mesas que sirvió el restaurante.
- **M2 · Mesas que exploraron:** 40 % (2 de 5). Las que abrieron platillos 3 veces o más, sumando lo de todos sus comensales. Lo que se mira antes de entrar a la mesa no se registra.
- **M3 · Mesas que ordenaron:** 80 % (4 de 5). Las que enviaron al menos una comanda.
- **M4 · Tiempo hasta la comanda:** 25 min. La mediana desde que entra la primera persona hasta la primera comanda, sólo de las mesas que pidieron.
- **G1 · Comandas sin atender:** 3 de 7. Las que pasaron más de 10 minutos sin que nadie las atendiera, aunque se atendieran después. La meta es 0.

## Los más vistos

Veces que alguien abrió el platillo en su teléfono. Lo que se mira antes de entrar a la mesa no se registra.

1. Limonada (Bebidas): 1,200
2. Agua del día (Bebidas): 8
3. Café de olla (Bebidas): 8
4. Flan de cajeta (Postres): 4

## Los más pedidos

Piezas que salieron en una comanda, sin las canceladas.

1. Agua del día (Bebidas): 5
2. Café de olla (Bebidas): 4

## Los más vistos que nadie pidió

Veces que se abrieron los platillos que no salieron en ninguna comanda. Lo que se mira antes de entrar a la mesa no se registra.

1. Limonada (Bebidas): 1,200

## Las horas pico

Las horas en que más comensales entraron a una mesa, sumando los siete días.

1. De 0:00 a 1:00: 3
2. De 13:00 a 14:00: 2
3. De 14:00 a 15:00: 1

## Los errores de la semana

No están en la base de Carta, así que aquí no hay una cifra. Se ven en Sentry, en los proyectos de la API y de la PWA, con las fechas de esta semana y la etiqueta `restaurante_id`.
"""

# Lo que cambia con una mesa con visita menos.
CON_POCAS_MESAS = {
    "- **M2 · Mesas que exploraron:** 40 % (2 de 5). ": "- **M2 · Mesas que exploraron:** muy pocas mesas con visita para mostrarlo sin señalar a nadie. ",
    """\
1. Limonada (Bebidas): 1,200
2. Agua del día (Bebidas): 8
3. Café de olla (Bebidas): 8
4. Flan de cajeta (Postres): 4

## Los más pedidos""": """\
Muy pocas mesas con visita para mostrarlo sin señalar a nadie.

## Los más pedidos""",
    """\
1. Limonada (Bebidas): 1,200

## Las horas pico""": """\
Muy pocas mesas con visita para mostrarlo sin señalar a nadie.

## Las horas pico""",
}

VACIO = """\
# Reporte semanal de Carrera comanda

Semana 2026-W47: del lunes 16 al domingo 22 de noviembre de 2026. Los días y las horas son los de `America/Mexico_City`.

## La semana en cuentas

- **Mesas:** 0. Grupos que empezaron una mesa en Carta. También cuentan las mesas que el personal liberó con «No había nadie».
- **Comensales que entraron:** 0. Quien sale de la mesa y vuelve cuenta dos veces.
- **Comandas:** 0. Las que salieron a la cocina, también las que se cancelaron.

## Las métricas del piloto

- **M1 · Mesas que usaron Carta:** sin datos: falta cuántas mesas sirvió el restaurante, que sólo sabe él. Mesas en Carta entre las mesas que sirvió el restaurante.
- **M2 · Mesas que exploraron:** sin datos: ninguna mesa empezó en Carta esta semana. Las que abrieron platillos 3 veces o más, sumando lo de todos sus comensales. Lo que se mira antes de entrar a la mesa no se registra.
- **M3 · Mesas que ordenaron:** sin datos: ninguna mesa empezó en Carta esta semana. Las que enviaron al menos una comanda.
- **M4 · Tiempo hasta la comanda:** sin datos: ninguna mesa pidió desde Carta. La mediana desde que entra la primera persona hasta la primera comanda, sólo de las mesas que pidieron.
- **G1 · Comandas sin atender:** sin datos: no salió ninguna comanda. Las que pasaron más de 10 minutos sin que nadie las atendiera, aunque se atendieran después. La meta es 0.

## Los más vistos

Veces que alguien abrió el platillo en su teléfono. Lo que se mira antes de entrar a la mesa no se registra.

Sin datos: no se registró que alguien abriera un platillo.

## Los más pedidos

Piezas que salieron en una comanda, sin las canceladas.

Sin datos: ninguna comanda dejó piezas.

## Los más vistos que nadie pidió

Veces que se abrieron los platillos que no salieron en ninguna comanda. Lo que se mira antes de entrar a la mesa no se registra.

Sin datos: no se registró que alguien abriera un platillo.

## Las horas pico

Las horas en que más comensales entraron a una mesa, sumando los siete días.

Sin datos: nadie entró a una mesa esta semana.

## Los errores de la semana

No están en la base de Carta, así que aquí no hay una cifra. Se ven en Sentry, en los proyectos de la API y de la PWA, con las fechas de esta semana y la etiqueta `restaurante_id`.
"""


async def test_el_reporte_de_la_semilla_renglon_por_renglon(
    sesion: AsyncSession, almacen: assets.AlmacenLocal, fabrica_restaurante: Fabrica
) -> None:
    resumen = await seed.sembrar(sesion, almacen)
    restaurante = await sesion.get(Restaurante, resumen.restaurante_id)
    assert restaurante is not None
    persona = await sesion.scalar(
        select(PersonalRestaurante.id).where(PersonalRestaurante.restaurante_id == restaurante.id)
    )
    assert persona is not None
    por_nombre = {
        nombre: pid
        for nombre, pid in (
            await sesion.execute(
                select(Platillo.nombre, Platillo.id).where(
                    Platillo.restaurante_id == restaurante.id
                )
            )
        ).all()
    }
    agua, cafe, limonada, flan = (
        por_nombre[n] for n in ("Agua del día", "Café de olla", "Limonada", "Flan de cajeta")
    )
    rid = restaurante.id
    # Ya no está en la carta, y su semana sigue contando.
    await sesion.execute(update(Platillo).where(Platillo.id == flan).values(activo=False))
    await sesion.commit()

    sala = Sala.de(sesion, restaurante, persona)
    fer = await sembrar_semana(sala, tacos=agua, sopa=cafe, flan=flan)
    antes, despues = LUNES - timedelta(days=1), LUNES + timedelta(days=7)
    await sala.vistas(agua, {antes: 100, LUNES: 5, LUNES + timedelta(days=6): 3, despues: 50})
    await sala.vistas(cafe, {MIERCOLES: 8})
    await sala.vistas(limonada, {MIERCOLES: 700, VIERNES: 500})
    await sala.vistas(flan, {VIERNES: 4})
    await _el_otro_a_las_mismas_horas(sesion, fabrica_restaurante)

    # Cuatro mesas con visita: no se dice qué se miró. Con cinco, sí, y nada más cambia.
    esperado = DE_LA_SEMILLA
    for con, sin in CON_POCAS_MESAS.items():
        assert esperado.count(con) == 1
        esperado = esperado.replace(con, sin)
    ahora = sala.hora(VIERNES, "20:00")
    texto = await reporte_semanal.armar(sesion, seed.SLUG, SEMANA, 20, ahora=ahora)
    assert texto.splitlines() == esperado.splitlines()
    await sesion.rollback()

    await sala.visita(fer, VIERNES)
    texto = await reporte_semanal.armar(sesion, seed.SLUG, SEMANA, 20, ahora=ahora)
    assert texto.splitlines() == DE_LA_SEMILLA.splitlines()
    # Nada de una persona: ni los alias, ni el personal, ni un id.
    nombres = await sesion.scalars(
        select(PersonalRestaurante.nombre).where(PersonalRestaurante.restaurante_id == rid)
    )
    for palabra in ("Comensal ", *nombres, str(rid)):
        assert palabra not in texto
    await sesion.rollback()


async def _el_otro_a_las_mismas_horas(sesion: AsyncSession, fabrica_restaurante: Fabrica) -> None:
    """Otro restaurante, con un platillo que se llama igual, más visto y más pedido que ninguno."""
    ajeno: Restaurante = await fabrica_restaurante(nombre="Ajeno")
    persona = await crear_personal(sesion, ajeno)
    limonada = (await crear_platillo(sesion, ajeno, nombre="Limonada")).id
    sala = Sala.de(sesion, ajeno, persona.id)
    await sala.vistas(limonada, {MIERCOLES: 9_000})
    mesa = await sala.mesa(sala.hora(MIERCOLES, "21:00"))
    for _ in range(9):
        quien = await sala.comensal(mesa, sala.hora(MIERCOLES, "21:00"), {MIERCOLES: 9})
    await sala.comanda(mesa, quien, sala.hora(MIERCOLES, "21:05"), [(limonada, 90)])


# ---------------------------------------------------------------------------
# El guion, como lo corre una persona
# ---------------------------------------------------------------------------


def _correr(donde: Path, url: str, *argumentos: str) -> subprocess.CompletedProcess[str]:
    """Desde otra carpeta y con la ruta completa, como dentro del contenedor (05 §10)."""
    return _lanzar(
        donde, dict(os.environ) | {"DATABASE_URL": url, "ENTORNO": "pruebas"}, *argumentos
    )


def _lanzar(
    donde: Path, entorno: dict[str, str], *argumentos: str
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(RAIZ / "scripts" / "reporte_semanal.py"), *argumentos],
        cwd=donde,
        env=entorno,
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=60,
        check=False,
    )


@pytest.fixture
async def mesa_real(motor_pruebas: AsyncEngine) -> AsyncIterator[MesaReal]:
    async with mesa_confirmada(motor_pruebas) as mesa:
        yield mesa


async def test_el_guion_imprime_y_no_deja_archivos(
    mesa_real: MesaReal, url_bd: str, tmp_path: Path
) -> None:
    async with mesa_real.fabrica() as s:
        slug = await s.scalar(
            select(Restaurante.slug).where(Restaurante.id == mesa_real.restaurante_id)
        )
    r = _correr(tmp_path, url_bd, "--restaurante", str(slug), "--semana", "2026-W47")
    assert (r.returncode, r.stderr) == (0, "")
    assert r.stdout.splitlines() == VACIO.splitlines()
    # Sin decir la semana, una que ya terminó, con la hora de la base.
    r = _correr(tmp_path, url_bd, "--restaurante", str(slug))
    assert (r.returncode, r.stderr) == (0, "")
    assert r.stdout.startswith("# Reporte semanal de Carrera comanda\n\nSemana 20")
    assert "todavía no termina" not in r.stdout
    assert list(tmp_path.iterdir()) == []


def test_un_restaurante_que_no_existe_sale_con_1(esquema_migrado: str, tmp_path: Path) -> None:
    r = _correr(tmp_path, esquema_migrado, "--restaurante", "no-existe", "--semana", "2026-W47")
    assert (r.returncode, r.stdout) == (1, "")
    assert r.stderr == "No hay ningún restaurante con el slug 'no-existe'.\n"


def test_si_la_base_no_responde_no_dice_adonde_iba(tmp_path: Path) -> None:
    url = "postgresql+asyncpg://quien:nadie@127.0.0.1:9/carta_test"
    r = _correr(tmp_path, url, "--restaurante", "la-ceiba", "--semana", "2026-W47")
    assert (r.returncode, r.stdout) == (1, "")
    assert r.stderr.startswith("La base no respondió (")
    assert "quien" not in r.stderr and "127.0.0.1" not in r.stderr


async def test_el_guion_corre_con_su_plazo_sin_poder_escribir_y_con_una_sola_foto(
    mesa_real: MesaReal, url_bd: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Por `_correr`, que es quien abre la conexión: al abrirla y también al final, con el plazo del
    guion y no con el de la ruta."""
    async with mesa_real.fabrica() as s:
        slug = await s.scalar(
            select(Restaurante.slug).where(Restaurante.id == mesa_real.restaurante_id)
        )
    ajustes = text(
        "SELECT current_setting('transaction_read_only'), current_setting('statement_timeout'), "
        "current_setting('transaction_isolation'), current_setting('application_name')"
    )
    vistos: list[tuple[str, ...]] = []
    armar = reporte_semanal.armar

    async def espia(sesion: AsyncSession, *args: Any) -> str:
        vistos.append(tuple((await sesion.execute(ajustes)).one()))
        texto = await armar(sesion, *args)
        vistos.append(tuple((await sesion.execute(ajustes)).one()))
        return texto

    monkeypatch.setattr(reporte_semanal, "armar", espia)
    monkeypatch.setattr(reporte_semanal.settings, "DATABASE_URL", url_bd)
    assert (await reporte_semanal._correr(str(slug), SEMANA, None)).splitlines() == (
        VACIO.splitlines()
    )
    assert vistos == [("on", "10s", "repeatable read", "carta-reporte-semanal")] * 2


async def test_pasado_su_plazo_lo_dice_y_sale_con_1(
    mesa_real: MesaReal,
    url_bd: str,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    async with mesa_real.fabrica() as s:
        slug = await s.scalar(
            select(Restaurante.slug).where(Restaurante.id == mesa_real.restaurante_id)
        )
    monkeypatch.setattr(reporte_semanal.settings, "DATABASE_URL", url_bd)
    monkeypatch.setattr(reporte_semanal, "PLAZO_SENTENCIA_MS", 50)
    monkeypatch.setattr(metricas, "consulta_platillos", lambda *_: select(func.pg_sleep(5)))
    # En otro hilo: `main` abre su propio bucle.
    assert await asyncio.to_thread(reporte_semanal.main, ["--restaurante", str(slug)]) == 1
    salida = capsys.readouterr()
    assert (salida.out, salida.err) == (
        "",
        "No pudimos calcular el resumen a tiempo; inténtalo en un momento.\n",
    )


@pytest.mark.parametrize(
    ("entorno", "nombres"),
    [
        # Como una sesión de `railway ssh` que no trajera las del servicio: la imagen fija la primera.
        ({"ENTORNO": "produccion"}, VARIABLES_R2),
        ({"ENTORNO": "pruebas", "G1_UMBRAL_MINUTOS": "novalgo"}, ("G1_UMBRAL_MINUTOS",)),
    ],
    ids=["ninguna", "una_que_no_vale"],
)
def test_sin_las_variables_dice_cuales_y_ningun_valor(
    tmp_path: Path, entorno: dict[str, str], nombres: tuple[str, ...]
) -> None:
    r = _lanzar(tmp_path, {"PATH": os.environ["PATH"]} | entorno, "--restaurante", "la-ceiba")
    assert (r.returncode, r.stdout) == (1, "")
    assert r.stderr == (
        f"Faltan variables de la API o no valen: {', '.join(sorted(nombres))}. "
        "El guion las toma del servicio donde corre (05 §10).\n"
    )


@pytest.mark.parametrize(
    "argumentos",
    [
        ("--semana", "2026-47"),
        ("--semana", "2027-W53"),  # 2027 tiene 52
        ("--semana", "2026-W00"),
        ("--semana", "9999-W52"),
        ("--semana", "2026-W47", "--mesas-servidas", "0"),
        ("--semana", "2026-W47", "--mesas-servidas", "-3"),
        ("--semana", "2026-W47", "--mesas-servidas", "muchas"),
        ("--semana",),
    ],
)
def test_argumentos_que_no_valen_salen_con_2(
    argumentos: tuple[str, ...], capsys: pytest.CaptureFixture[str]
) -> None:
    with pytest.raises(SystemExit) as salida:
        reporte_semanal.main(["--restaurante", "la-ceiba", *argumentos])
    assert salida.value.code == 2
    assert capsys.readouterr().out == ""


async def test_una_semana_que_no_empieza_no_tiene_reporte(
    sesion: AsyncSession, restaurante: Restaurante
) -> None:
    ahora = Sala.de(sesion, restaurante, restaurante.id).hora(LUNES, "00:00")
    slug = restaurante.slug
    with pytest.raises(SinReporte, match="2026-W47 todavía no empieza") as fallo:
        await reporte_semanal.armar(sesion, slug, SEMANA, ahora=ahora - timedelta(microseconds=1))
    assert fallo.value.salida == 2
    # Está en curso desde la medianoche del lunes en su zona hasta el último instante del domingo.
    fin = ahora + timedelta(days=7)
    for momento, en_curso in (
        (ahora, True),
        (fin - timedelta(microseconds=1), True),
        (fin, False),
    ):
        texto = await reporte_semanal.armar(sesion, slug, SEMANA, ahora=momento)
        assert ("todavía no termina" in texto) is en_curso
    await sesion.rollback()


async def test_sin_semana_es_la_ultima_que_ya_termino_en_su_zona(
    sesion: AsyncSession, fabrica_restaurante: Fabrica
) -> None:
    restaurante: Restaurante = await fabrica_restaurante(zona_horaria="America/Tijuana")
    sala, slug = Sala.de(sesion, restaurante, restaurante.id), restaurante.slug
    lunes = sala.hora(LUNES + timedelta(days=7), "00:00")
    for momento, semana in ((lunes - timedelta(microseconds=1), "2026-W46"), (lunes, "2026-W47")):
        texto = await reporte_semanal.armar(sesion, slug, None, ahora=momento)
        assert f"\nSemana {semana}: " in texto
        assert "todavía no termina" not in texto
    await sesion.rollback()
    # El año de la semana ISO no siempre es el de su lunes ni el de hoy.
    assert Semana.ultima_completa(date(2027, 1, 4)) == leer_semana("2026-W53")
    assert Semana.ultima_completa(date(2025, 1, 6)) == leer_semana("2025-W01")


# ---------------------------------------------------------------------------
# Cómo se escribe
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("semana", "texto"),
    [
        ("2026-W47", "del lunes 16 al domingo 22 de noviembre de 2026"),
        ("2026-W49", "del lunes 30 de noviembre al domingo 6 de diciembre de 2026"),
        ("2026-W53", "del lunes 28 de diciembre de 2026 al domingo 3 de enero de 2027"),
    ],
)
def test_las_fechas_de_la_semana(semana: str, texto: str) -> None:
    s = leer_semana(semana)
    assert (s.domingo - s.lunes).days == 6
    assert reporte_semanal._fechas(s.lunes, s.domingo) == texto


@pytest.mark.parametrize(
    ("segundos", "texto"),
    [(0.0, "0 s"), (59.4, "59 s"), (60.0, "1 min"), (1500.0, "25 min"), (3599.0, "1 h 00 min"),
     (4210.5, "1 h 10 min")],
)  # fmt: skip
def test_la_duracion(segundos: float, texto: str) -> None:
    assert reporte_semanal._duracion(segundos) == texto


@pytest.mark.parametrize(
    ("nombre", "texto"),
    [
        ("Mole\n# *Rico* [aquí](http://x) <b>", r"Mole \# \*Rico\* \[aquí\](http x) \<b\>"),
        ("Mole https://evil.com/a", "Mole https evil. com/a"),
        ("www.evil.com", "www. evil. com"),
        ("yo@evil.com", "yo@evil. com"),
        ("- Mole", r"\- Mole"),
        ("+ Mole", r"\+ Mole"),
        ("1. Mole", r"1\. Mole"),
        ("12) Mole", r"12\) Mole"),
        ("1.Mole", r"1\. Mole"),
        ("Tacos 3 x 2 S.A.", "Tacos 3 x 2 S.A."),  # lo que no molesta se queda como está
        ("Café-crema", "Café-crema"),
    ],
)
def test_un_nombre_no_cambia_el_reporte(nombre: str, texto: str) -> None:
    """Los nombres los escribe el restaurante: van en un renglón, sin enlaces, y Markdown no los
    interpreta."""
    assert reporte_semanal._texto(nombre) == texto


async def test_diez_por_lista(sesion: AsyncSession, restaurante: Restaurante) -> None:
    persona = await crear_personal(sesion, restaurante)
    sala, slug = Sala.de(sesion, restaurante, persona.id), restaurante.slug
    hora = sala.hora(LUNES, "14:00")
    for _ in range(5):
        mesa = await sala.mesa(hora)
        quien = await sala.comensal(mesa, hora, {LUNES: 1})
    pide = []
    for n in range(1, 12):
        for familia in ("Pedido", "Visto"):
            platillo = (await crear_platillo(sesion, restaurante, nombre=f"{familia} {n:02d}")).id
            await sala.vistas(platillo, {LUNES: n if familia == "Pedido" else 100 + n})
            if familia == "Pedido":
                pide.append((platillo, n))
    await sala.comanda(mesa, quien, hora, pide)
    texto = await reporte_semanal.armar(
        sesion, slug, SEMANA, ahora=sala.hora(date(2026, 12, 1), "10:00")
    )
    secciones = {
        titulo: [linea for linea in cuerpo.splitlines() if linea[:1].isdigit()]
        for titulo, _, cuerpo in (parte.partition("\n") for parte in texto.split("\n## "))
    }
    vistos = [f"{lugar}. Visto {n:02d}: {100 + n}" for lugar, n in enumerate(range(11, 1, -1), 1)]
    assert secciones["Los más vistos"] == vistos
    assert secciones["Los más vistos que nadie pidió"] == vistos
    assert secciones["Los más pedidos"] == [
        f"{lugar}. Pedido {n:02d}: {n}" for lugar, n in enumerate(range(11, 1, -1), 1)
    ]
    await sesion.rollback()


async def test_mas_mesas_que_las_servidas_avisa_que_el_dato_no_cuadra(
    sesion: AsyncSession, restaurante: Restaurante
) -> None:
    sala = Sala.de(sesion, restaurante, restaurante.id)
    slug = restaurante.slug
    for reloj in ("13:00", "14:00", "15:00"):
        await sala.mesa(sala.hora(LUNES, reloj))
    texto = await reporte_semanal.armar(
        sesion, slug, SEMANA, 2, ahora=sala.hora(date(2026, 12, 1), "10:00")
    )
    assert (
        "**M1 · Mesas que usaron Carta:** 150 % (3 de 2), más de 100 %: o el dato de las mesas "
        "servidas se queda corto, o alguien se cambió de mesa, que cuenta como dos." in texto
    )
    assert "**M2 · Mesas que exploraron:** sin datos: no se registró ninguna visita" in texto
    assert "**M3 · Mesas que ordenaron:** 0 % (0 de 3)" in texto
    assert "todavía no termina" not in texto
    await sesion.rollback()
