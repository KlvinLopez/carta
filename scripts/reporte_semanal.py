"""Reporte semanal del piloto (T-4.6, AC-24.3, 05 §10): M1–M4 y G1 de un restaurante en una semana
ISO, los platillos y las horas pico, en Markdown.

    uv run python scripts/reporte_semanal.py --restaurante la-ceiba [--semana 2026-W47] \\
        [--mesas-servidas 120]

Sin `--semana` es la última que ya terminó, en la zona del restaurante.

**Imprime y no escribe ningún archivo**: el reporte son datos de un negocio ajeno y este repositorio
es público. Quien lo corre lo guarda fuera de él. Contra producción se corre **dentro** del contenedor
de la API (05 §10): la URL de la base no sale de Railway.

Los números salen de `app/services/metricas.py`, que dice qué se cuenta y qué se eligió donde una
definición admite dos lecturas. Aquí sólo se escriben, cada uno con su definición en una línea; el
que no tiene datos lo dice con palabras, nunca con un 0. **Nada de una persona**: ni alias, ni nombres
del personal, ni ids. Con menos de `MESAS_PARA_LAS_VISTAS` mesas con visita tampoco dice qué se miró
(M2 y las dos listas de vistas): quien atendió esas mesas sabría de quién habla. Lo demás sale igual,
porque es la operación que el restaurante ya ve.

**No compite con la API.** Abre una sola conexión propia, fuera del pool, de sólo lectura y con plazo,
y la suelta al terminar. Todo el reporte sale de una misma foto de la base (`REPEATABLE READ`), así
que sus números cuadran entre sí aunque la sala esté trabajando.

Sale con 0 si imprimió el reporte; con 1 si el restaurante no existe, la base no respondió o faltan
variables de la API; con 2 si los argumentos no valen (también una semana que todavía no empieza).
"""

from __future__ import annotations

import argparse
import asyncio
import re
import sys
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path

from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

RAIZ = Path(__file__).resolve().parents[1]
if str(RAIZ) not in sys.path:  # `python scripts/reporte_semanal.py` no pone la raíz en el path
    sys.path.insert(0, str(RAIZ))

PATRON_VARIABLE = re.compile(r"\b(?:[A-Z][A-Z0-9]*_[A-Z0-9_]+|DOMINIO)\b")
try:
    from app.core.config import settings
except ValidationError as error:
    # Los nombres y nada más: el mensaje de una variable que no vale puede traer su valor. El de las
    # comprobaciones que miran varias a la vez no trae `loc`: las nombra antes de decir el entorno.
    _nombres: set[str] = set()
    for _e in error.errors():
        _antes = _e["msg"].partition("ENTORNO")[0]
        _nombres |= {str(_e["loc"][0])} if _e["loc"] else set(PATRON_VARIABLE.findall(_antes))
    raise SystemExit(
        f"Faltan variables de la API o no valen: {', '.join(sorted(_nombres))}. "
        "El guion las toma del servicio donde corre (05 §10)."
    ) from None

from app.core.errores import ErrorCarta  # noqa: E402
from app.db.models import Restaurante  # noqa: E402
from app.services import metricas  # noqa: E402
from app.services.alertas import sin_enlaces  # noqa: E402
from app.services.analitica import dia_del_restaurante  # noqa: E402
from app.services.metricas import Metricas, PlatilloDelRango, Reporte  # noqa: E402

EN_LA_LISTA = 10  # platillos por lista [supuesto: lo que se lee de un vistazo]
HORAS_PICO = 3
# Con menos mesas con visita que estas no se dice qué se miró [supuesto].
MESAS_PARA_LAS_VISTAS = 5
CONEXION_TIMEOUT_S = 10
PLAZO_SENTENCIA_MS = 10_000  # nadie espera una pantalla: más holgado que el de la ruta [supuesto]
AJUSTES_DE_LA_CONEXION = {
    "application_name": "carta-reporte-semanal",  # para reconocerla en `pg_stat_activity`
    "default_transaction_read_only": "on",
    "statement_timeout": str(PLAZO_SENTENCIA_MS),
}
PATRON_SEMANA = re.compile(r"^(\d{4})-W(\d{2})$")
MESES = (
    "enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre",
    "octubre", "noviembre", "diciembre",
)  # fmt: skip
SIN_DATOS = "sin datos"
POCAS_MESAS = "muy pocas mesas con visita para mostrarlo sin señalar a nadie"
SIN_VISTAS = f"{SIN_DATOS.capitalize()}: no se registró que alguien abriera un platillo."
# Desde la Spec 004 el menú se mira antes de unirse, y sin pase esos eventos no llegan al servidor.
ANTES_DE_ENTRAR = "Lo que se mira antes de entrar a la mesa no se registra."


class SinReporte(Exception):
    """No hay reporte que dar; el mensaje es para quien lo pidió."""

    def __init__(self, mensaje: str, salida: int = 1) -> None:
        super().__init__(mensaje)
        self.salida = salida


@dataclass(frozen=True)
class Semana:
    nombre: str
    lunes: date

    @classmethod
    def ultima_completa(cls, hoy: date) -> Semana:
        lunes = metricas.lunes_de(hoy) - timedelta(days=7)
        anio, numero, _ = lunes.isocalendar()
        return cls(f"{anio}-W{numero:02d}", lunes)

    @property
    def domingo(self) -> date:
        return self.lunes + timedelta(days=6)


def leer_semana(valor: str) -> Semana:
    """`2026-W47` → su lunes. Una semana que ese año no tiene (`2027-W53`) no vale."""
    partes = PATRON_SEMANA.match(valor)
    try:
        if partes is None:
            raise ValueError
        lunes = date.fromisocalendar(int(partes[1]), int(partes[2]), 1)
        lunes + timedelta(days=7)  # la última del calendario no tiene lunes siguiente
    except (ValueError, OverflowError):
        raise argparse.ArgumentTypeError(f"{valor!r} no es una semana ISO como 2026-W47") from None
    return Semana(valor, lunes)


def _mesas_servidas(valor: str) -> int:
    if not valor.isascii() or not valor.isdigit() or int(valor) < 1:
        raise argparse.ArgumentTypeError("son las mesas que sirvió el restaurante: 1 o más")
    return int(valor)


# ---------------------------------------------------------------------------
# Escribirlo
# ---------------------------------------------------------------------------


def _texto(valor: str) -> str:
    """Un nombre que escribió el restaurante, en una línea, sin nada que se vuelva enlace y sin que
    Markdown lo interprete: tampoco como otra lista (`- `, `+ `, `1. `, `1) `) si empieza así."""
    limpio = re.sub(r"([\\`*_\[\]<>#|~&])", r"\\\1", sin_enlaces(valor))
    return re.sub(r"^(\d*)([-+.)])(?=\s|$)", r"\1\\\2", limpio)


def _fechas(desde: date, hasta: date) -> str:
    """«del lunes 16 al domingo 22 de noviembre de 2026»; el mes y el año, una vez si son iguales."""
    mes = "" if desde.month == hasta.month else f" de {MESES[desde.month - 1]}"
    anio = "" if desde.year == hasta.year else f" de {desde.year}"
    return (
        f"del lunes {desde.day}{mes}{anio} "
        f"al domingo {hasta.day} de {MESES[hasta.month - 1]} de {hasta.year}"
    )


def _tasa(valor: float, parte: int, total: int) -> str:
    return f"{100 * valor:.1f}".removesuffix(".0") + f" % ({parte:,} de {total:,})"


def _duracion(segundos: float) -> str:
    if segundos < 60:
        return f"{round(segundos)} s"
    minutos = round(segundos / 60)
    if minutos < 60:
        return f"{minutos} min"
    return f"{minutos // 60} h {minutos % 60:02d} min"


def _de_las_mesas(m: Metricas) -> list[str]:
    sin_mesas = f"{SIN_DATOS}: ninguna mesa empezó en Carta esta semana"
    if m.mesas_servidas is None or m.m1_tasa_de_escaneo is None:
        m1 = f"{SIN_DATOS}: falta cuántas mesas sirvió el restaurante, que sólo sabe él"
    else:
        m1 = _tasa(m.m1_tasa_de_escaneo, m.mesas, m.mesas_servidas)
        if m.m1_tasa_de_escaneo > 1:
            m1 += (
                ", más de 100 %: o el dato de las mesas servidas se queda corto, o alguien se cambió "
                "de mesa, que cuenta como dos"
            )
    if 0 < m.mesas_con_visita < MESAS_PARA_LAS_VISTAS:
        m2 = POCAS_MESAS
    elif m.m2_exploracion is not None:
        m2 = _tasa(m.m2_exploracion, m.mesas_que_exploraron, m.mesas)
    elif m.mesas:
        m2 = f"{SIN_DATOS}: no se registró ninguna visita de esas mesas"
    else:
        m2 = sin_mesas
    m3 = (
        sin_mesas
        if m.m3_tasa_de_orden is None
        else _tasa(m.m3_tasa_de_orden, m.mesas_que_ordenaron, m.mesas)
    )
    m4 = (
        f"{SIN_DATOS}: ninguna mesa pidió desde Carta"
        if m.m4_segundos_hasta_comanda is None
        else _duracion(m.m4_segundos_hasta_comanda)
    )
    g1 = (
        f"{SIN_DATOS}: no salió ninguna comanda"
        if m.g1_comandas_sin_atender is None
        else f"{m.g1_comandas_sin_atender:,} de {m.comandas:,}"
    )
    return [
        f"- **M1 · Mesas que usaron Carta:** {m1}. Mesas en Carta entre las mesas que sirvió el "
        "restaurante.",
        f"- **M2 · Mesas que exploraron:** {m2}. Las que abrieron platillos "
        f"{metricas.PLATILLOS_PARA_EXPLORAR} veces o más, sumando lo de todos sus comensales. {ANTES_DE_ENTRAR}",
        f"- **M3 · Mesas que ordenaron:** {m3}. Las que enviaron al menos una comanda.",
        f"- **M4 · Tiempo hasta la comanda:** {m4}. La mediana desde que entra la primera persona "
        "hasta la primera comanda, sólo de las mesas que pidieron.",
        f"- **G1 · Comandas sin atender:** {g1}. Las que pasaron más de {m.g1_umbral_minutos} minutos "
        "sin que nadie las atendiera, aunque se atendieran después. La meta es 0.",
    ]


def _lista(
    titulo: str, definicion: str, filas: Sequence[tuple[PlatilloDelRango, int]], vacia: str
) -> list[str]:
    lineas = [f"## {titulo}", "", definicion, ""]
    if not filas:
        return [*lineas, vacia, ""]
    for lugar, (p, cuantos) in enumerate(filas, start=1):
        categoria = f" ({_texto(p.categoria)})" if p.categoria else ""
        lineas.append(f"{lugar}. {_texto(p.nombre)}{categoria}: {cuantos:,}")
    return [*lineas, ""]


def _primeros(
    platillos: Sequence[PlatilloDelRango], campo: str
) -> list[tuple[PlatilloDelRango, int]]:
    """Los que más tienen de `campo`; los empates, en el orden en que llegan (por nombre)."""
    con_valor = [(p, int(getattr(p, campo))) for p in platillos if getattr(p, campo) > 0]
    return sorted(con_valor, key=lambda par: -par[1])[:EN_LA_LISTA]


def _horas(entradas: Sequence[tuple[int, int]]) -> list[str]:
    pico = sorted(entradas, key=lambda par: (-par[1], par[0]))[:HORAS_PICO]
    if not pico:
        return [f"{SIN_DATOS.capitalize()}: nadie entró a una mesa esta semana."]
    return [
        f"{lugar}. De {hora}:00 a {(hora + 1) % 24}:00: {cuantos:,}"
        for lugar, (hora, cuantos) in enumerate(pico, start=1)
    ]


def escribir(nombre: str, semana: Semana, r: Reporte) -> str:
    """El reporte entero en Markdown. `r.platillos` llega ordenado por nombre."""
    en_curso = r.hoy <= semana.domingo
    # Qué dicen las dos listas de vistas si no pueden decir nada; `None` si sí pueden.
    hay_vistas = any(p.vistas for p in r.platillos)
    pocas = r.metricas.mesas_con_visita < MESAS_PARA_LAS_VISTAS
    callan = None
    if pocas and (hay_vistas or r.metricas.mesas_con_visita):
        callan = f"{POCAS_MESAS.capitalize()}."
    elif not hay_vistas:
        callan = SIN_VISTAS
    no_pedidos = [p for p in r.platillos if not p.pedido]
    lineas = [
        f"# Reporte semanal de {_texto(nombre)}",
        "",
        f"Semana {semana.nombre}: {_fechas(semana.lunes, semana.domingo)}. "
        f"Los días y las horas son los de `{r.zona_horaria}`.",
        "",
        *(
            ["**La semana todavía no termina:** estos números van a cambiar.", ""]
            if en_curso
            else []
        ),
        "## La semana en cuentas",
        "",
        f"- **Mesas:** {r.cuentas.mesas:,}. Grupos que empezaron una mesa en Carta. También "
        "cuentan las mesas que el personal liberó con «No había nadie».",
        f"- **Comensales que entraron:** {r.cuentas.comensales:,}. Quien sale de la mesa y vuelve "
        "cuenta dos veces.",
        f"- **Comandas:** {r.cuentas.comandas:,}. Las que salieron a la cocina, también las que se "
        "cancelaron.",
        "",
        "## Las métricas del piloto",
        "",
        *_de_las_mesas(r.metricas),
        "",
        *_lista(
            "Los más vistos",
            f"Veces que alguien abrió el platillo en su teléfono. {ANTES_DE_ENTRAR}",
            [] if callan else _primeros(r.platillos, "vistas"),
            callan or SIN_VISTAS,
        ),
        *_lista(
            "Los más pedidos",
            "Piezas que salieron en una comanda, sin las canceladas.",
            _primeros(r.platillos, "piezas"),
            f"{SIN_DATOS.capitalize()}: ninguna comanda dejó piezas.",
        ),
        *_lista(
            "Los más vistos que nadie pidió",
            f"Veces que se abrieron los platillos que no salieron en ninguna comanda. {ANTES_DE_ENTRAR}",
            [] if callan else _primeros(no_pedidos, "vistas"),
            callan or "Ninguno: todo lo que alguien abrió, alguien lo pidió.",
        ),
        "## Las horas pico",
        "",
        "Las horas en que más comensales entraron a una mesa, sumando los siete días.",
        "",
        *_horas(r.entradas_por_hora),
        "",
        "## Los errores de la semana",
        "",
        "No están en la base de Carta, así que aquí no hay una cifra. Se ven en Sentry, en los "
        "proyectos de la API y de la PWA, con las fechas de esta semana y la etiqueta "
        "`restaurante_id`.",
    ]
    return "\n".join(lineas) + "\n"


# ---------------------------------------------------------------------------
# Leerlo
# ---------------------------------------------------------------------------


async def armar(
    sesion: AsyncSession,
    slug: str,
    semana: Semana | None,
    mesas_servidas: int | None = None,
    *,
    ahora: datetime | None = None,
) -> str:
    """El reporte de esa semana; sin ella, el de la última que ya terminó."""
    restaurante = (
        await sesion.execute(
            select(Restaurante.id, Restaurante.nombre, Restaurante.zona_horaria).where(
                Restaurante.slug == slug
            )
        )
    ).one_or_none()
    if restaurante is None:
        raise SinReporte(f"No hay ningún restaurante con el slug {slug!r}.")
    if semana is None:
        momento = ahora or (await sesion.execute(select(func.clock_timestamp()))).scalar_one()
        semana = Semana.ultima_completa(dia_del_restaurante(momento, restaurante.zona_horaria))
    r = await metricas.reporte(
        sesion,
        restaurante.id,
        restaurante.zona_horaria,
        semana.lunes,
        semana.domingo,
        plazo_ms=PLAZO_SENTENCIA_MS,
        mesas_servidas=mesas_servidas,
        ahora=ahora,
    )
    if r.hoy < semana.lunes:
        raise SinReporte(f"La semana {semana.nombre} todavía no empieza.", salida=2)
    return escribir(restaurante.nombre, semana, r)


async def _correr(slug: str, semana: Semana | None, mesas_servidas: int | None) -> str:
    motor = create_async_engine(
        settings.DATABASE_URL,
        poolclass=NullPool,
        isolation_level="REPEATABLE READ",
        connect_args={"timeout": CONEXION_TIMEOUT_S, "server_settings": AJUSTES_DE_LA_CONEXION},
        hide_parameters=True,
    )
    try:
        async with AsyncSession(motor) as sesion:
            return await armar(sesion, slug, semana, mesas_servidas)
    finally:
        await motor.dispose()


def main(argv: Sequence[str] | None = None) -> int:
    p = argparse.ArgumentParser(
        description="Reporte semanal de un restaurante, en Markdown por la salida estándar."
    )
    p.add_argument("--restaurante", required=True, metavar="SLUG")
    p.add_argument(
        "--semana",
        type=leer_semana,
        metavar="2026-W47",
        help="semana ISO, de lunes a domingo; sin ella, la última que ya terminó",
    )
    p.add_argument(
        "--mesas-servidas",
        type=_mesas_servidas,
        metavar="N",
        help="las que sirvió el restaurante esa semana (el denominador de M1)",
    )
    a = p.parse_args(argv)
    try:
        reporte = asyncio.run(_correr(a.restaurante, a.semana, a.mesas_servidas))
    except SinReporte as error:
        print(error, file=sys.stderr)
        return error.salida
    except ErrorCarta as error:  # el plazo de una sentencia
        print(error.mensaje, file=sys.stderr)
        return 1
    except (SQLAlchemyError, OSError) as error:
        # Sólo el tipo: el mensaje de un fallo de conexión puede traer el host y el usuario.
        print(f"La base no respondió ({type(error).__name__}).", file=sys.stderr)
        return 1
    # En bytes: con otra codificación en la terminal del contenedor, un acento tumbaría el guion.
    sys.stdout.buffer.write(reporte.encode())
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())
