"""La suite del servidor en grupos a la vez, cada uno en su base (T-4.35).

    uv run python scripts/pruebas_en_grupos.py                 # la puerta en local
    uv run python scripts/pruebas_en_grupos.py --cobertura     # con cobertura, como la CI

Qué hace:

1. **Recoge** con pytest la suite entera una vez: esa lista manda. Ningún archivo se escribe a
   mano, así que uno nuevo entra solo.
2. **Reparte** los archivos en grupos por lo que tardan (`tiempos_de_pruebas.json`; un archivo sin
   dato pesa según su tamaño). Lo que no aguanta compañía corre **solo y al final**
   (`EN_SOLITARIO`, cada archivo con su motivo).
3. Crea **una base nueva por grupo** junto a la de pruebas (no borra ninguna), la migra y corre los
   grupos a la vez, cada uno con su salida, su carpeta temporal, su archivo de cobertura y un
   plazo: el que lo pasa se detiene y su salida se imprime entera.
4. **Comprueba** que cada grupo corrió justo lo que se recogió de sus archivos, **por id**: un
   `parametrize` con valores al azar o con la hora necesita `ids=` fijos.
5. Combina la cobertura y termina con el resumen de fallos.

Sale con **0** sólo si todo pasó y la suma cuadra; con **1** ante cualquier otra cosa (una prueba
que falla, un grupo que no arranca, que pasa su plazo o que muere por una señal, una base que no
se pudo crear, un grupo sin pruebas, una prueba que no corrió o una cobertura que no se pudo
combinar); con **2** por uso incorrecto. No reintenta nada.

**En la CI la suite va en partes**, una por máquina (T-4.74): `--parte K/N` recoge la suite
entera, corre sólo la parte K de los archivos (con sus grupos, como arriba) y deja `parte.json` en
su carpeta. `--reunir CARPETA` junta los informes de las N partes y sale con **0** sólo si están
todas, recogieron lo mismo, ninguna falló, la unión de lo corrido es lo recogido, **por id**, y la
cobertura sumada se pudo calcular.

Los archivos o carpetas opcionales (`scripts/pruebas_en_grupos.py tests/unit`) acotan la corrida;
una prueba suelta (`ruta::prueba`) se corre con `uv run pytest`.
Este módulo es además el complemento de pytest (`-p`) que anota qué corrió cada grupo: por eso
arriba sólo importa la biblioteca estándar.
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import json
import os
import secrets
import signal
import statistics
import subprocess
import sys
import tempfile
import time
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

RAIZ = Path(__file__).resolve().parents[1]
COMPLEMENTO = "scripts.pruebas_en_grupos"
VARIABLE_REGISTRO = "CARTA_REGISTRO_DE_PRUEBAS"
TIEMPOS = RAIZ / "scripts" / "tiempos_de_pruebas.json"

# Los `ubuntu-latest` de GitHub y las sesiones de nube tienen 4 CPU.
GRUPOS = 4

# Archivo → por qué no aguanta la máquina compartida.
EN_SOLITARIO: dict[str, str] = {
    "tests/integration/test_avisos_dos_workers.py": (
        "arranca uvicorn de verdad con 30 s de plazo: en compañía su preparación pasó de 6.5-9 s "
        "a 17.7-29.5 s (medido en la revisión de T-4.35)"
    ),
}

# Plazo de cada grupo, para que uno colgado no se lleve su salida cuando GitHub corta el trabajo.
# Supuestos a partir de lo medido en la CI (04 §11, 23 de diciembre, 22 corridas): el grupo más
# lento tardó de 479 a 861 s según la máquina, y dos veces pasó de 900 sin que fallara ninguna
# prueba. 1200 + 240 + 95 s de todo lo demás caben en los 30 min del trabajo (lo comprueba una
# prueba).
PLAZO_GRUPO_S = 1200.0
PLAZO_SOLITARIO_S = 240.0
# Entre el SIGINT (pytest desmonta y dice dónde estaba) y el SIGKILL. GitHub, al cancelar, da
# 7.5 s antes de su propio SIGTERM.
_GRACIA_S = 3.0

_AVISO_CADA_S = 60.0


class Fallo(Exception):
    """Algo que pone el paso en rojo antes o fuera de las pruebas."""


# ---------------------------------------------------------------------------
# El complemento de pytest: anota en `VARIABLE_REGISTRO` lo que pasa
# ---------------------------------------------------------------------------


def _anotar(evento: str, *valores: object) -> None:
    ruta = os.environ.get(VARIABLE_REGISTRO)
    if ruta:
        with open(ruta, "a", encoding="utf-8") as registro:
            registro.write(json.dumps([evento, *valores]) + "\n")


def pytest_collection_finish(session: Any) -> None:
    for prueba in session.items:
        _anotar("recogida", prueba.nodeid)


def pytest_runtest_logstart(nodeid: str, location: Any) -> None:
    _anotar("inicio", nodeid)


def pytest_runtest_logreport(report: Any) -> None:
    _anotar("duracion", report.nodeid, report.duration)
    if report.failed:
        _anotar("fallo", report.nodeid)


def pytest_runtest_logfinish(nodeid: str, location: Any) -> None:
    _anotar("fin", nodeid)


def leer_registro(ruta: Path) -> list[list[Any]]:
    """Las anotaciones; la última línea puede quedar a medias si el proceso murió."""
    if not ruta.is_file():
        return []
    eventos = []
    for linea in ruta.read_text(encoding="utf-8").split("\n"):
        try:
            eventos.append(json.loads(linea))
        except ValueError:
            continue
    return eventos


# ---------------------------------------------------------------------------
# Reparto
# ---------------------------------------------------------------------------


def archivo_de(nodeid: str) -> str:
    return nodeid.split("::", 1)[0]


def clave(nodeid: str) -> str:
    """Archivo y función, sin los parámetros."""
    return nodeid.split("[", 1)[0]


def pesar(raiz: Path, archivos: list[str], tiempos: dict[str, float]) -> dict[str, float]:
    """Segundos de cada archivo; sin dato, su tamaño a razón de la mediana de los medidos."""
    tamanos = {a: float((raiz / a).stat().st_size) for a in archivos}
    medidos = [tiempos[a] / tamanos[a] for a in archivos if a in tiempos and tamanos[a]]
    por_byte = statistics.median(medidos) if medidos else 1.0
    return {a: tiempos.get(a, tamanos[a] * por_byte) for a in archivos}


def repartir(archivos: list[str], pesos: dict[str, float], grupos: int) -> list[list[str]]:
    """Del más pesado al más ligero, cada uno al grupo menos cargado; dentro, en orden alfabético
    (el de una corrida en serie)."""
    reparto: list[list[str]] = [[] for _ in range(grupos)]
    carga = [0.0] * grupos
    for archivo in sorted(archivos, key=lambda a: (-pesos[a], a)):
        menor = carga.index(min(carga))
        reparto[menor].append(archivo)
        carga[menor] += pesos[archivo]
    return [sorted(grupo) for grupo in reparto]


# ---------------------------------------------------------------------------
# Procesos
# ---------------------------------------------------------------------------


def _entorno(raiz: Path, registro: Path, **extra: str) -> dict[str, str]:
    entorno = {
        **os.environ,
        "ENTORNO": "pruebas",
        # Sin búfer: si un grupo muere o se detiene, lo que escribió ya está en su archivo.
        "PYTHONUNBUFFERED": "1",
        VARIABLE_REGISTRO: str(registro),
        **extra,
    }
    if raiz != RAIZ:  # el complemento vive en este repositorio
        rutas = [str(RAIZ), entorno.get("PYTHONPATH", "")]
        entorno["PYTHONPATH"] = os.pathsep.join(r for r in rutas if r)
    return entorno


def _pytest(*argumentos: str) -> list[str]:
    return [
        sys.executable,
        "-m",
        "pytest",
        "-p",
        COMPLEMENTO,
        "-p",
        "no:cacheprovider",
        *argumentos,
    ]


def recoger(raiz: Path, rutas: list[str], carpeta: Path) -> list[str]:
    registro = carpeta / "recogida.jsonl"
    registro.unlink(missing_ok=True)
    proceso = subprocess.run(
        _pytest("--collect-only", "-q", *rutas),
        cwd=raiz,
        env=_entorno(raiz, registro),
        capture_output=True,
        text=True,
        stdin=subprocess.DEVNULL,
    )
    ids = [e[1] for e in leer_registro(registro) if e[0] == "recogida"]
    if proceso.returncode != 0 or not ids:
        print(proceso.stdout + proceso.stderr)
        if proceso.returncode not in (0, 5):
            raise Fallo(f"pytest no pudo recoger las pruebas (código {proceso.returncode})")
        raise Fallo("pytest no recogió ninguna prueba")
    return ids


def preparar_base(raiz: Path, nombre_grupo: str) -> str:
    """Una base nueva y migrada junto a la de pruebas. Nunca borra ninguna."""
    import asyncpg
    from sqlalchemy.engine import make_url

    if str(RAIZ) not in sys.path:
        sys.path.insert(0, str(RAIZ))
    import pytest

    from tests.bd_pruebas import url_de_pruebas

    try:
        servidor = make_url(url_de_pruebas())  # mismas salvaguardas que la suite
    except pytest.exit.Exception as error:
        raise Fallo(f"no se pudo crear la base del grupo {nombre_grupo}: {error.msg}") from None

    sufijo = f"_{time.strftime('%m%d_%H%M%S')}_{secrets.token_hex(2)}_g{nombre_grupo}"
    nombre = f"{servidor.database}"[: 63 - len(sufijo)] + sufijo  # 63: tope de PostgreSQL

    async def crear() -> None:
        conexion = await asyncpg.connect(
            servidor.set(drivername="postgresql").render_as_string(hide_password=False),
            timeout=10,
        )
        try:
            await conexion.execute(f'CREATE DATABASE "{nombre}" TEMPLATE template0')
        finally:
            await conexion.close()

    try:
        asyncio.run(crear())
    except Exception as error:
        raise Fallo(
            f"no se pudo crear la base {nombre} en {servidor.host}:{servidor.port}: "
            f"{type(error).__name__}: {error}"
        ) from None

    url = servidor.set(database=nombre).render_as_string(hide_password=False)
    migracion = subprocess.run(
        [sys.executable, "-m", "alembic", "upgrade", "head"],
        cwd=raiz,
        env={**os.environ, "ENTORNO": "pruebas", "DATABASE_URL": url},
        capture_output=True,
        text=True,
        stdin=subprocess.DEVNULL,
    )
    if migracion.returncode != 0:
        print(migracion.stdout + migracion.stderr)
        raise Fallo(f"no se pudo migrar la base {nombre}")
    return url


@dataclass
class Grupo:
    nombre: str
    titulo: str
    archivos: list[str]
    esperadas: Counter[str]
    carpeta: Path
    url: str = ""
    codigo: int | None = None
    plazo_vencido: float | None = None
    segundos: float = 0.0
    corridas: Counter[str] = field(default_factory=Counter)
    problemas: list[str] = field(default_factory=list)

    @property
    def registro(self) -> Path:
        return self.carpeta / "registro.jsonl"

    @property
    def salida(self) -> Path:
        return self.carpeta / "salida.log"

    @property
    def cobertura(self) -> Path:
        return self.carpeta / "cobertura"


def lanzar(raiz: Path, grupo: Grupo, con_cobertura: bool) -> subprocess.Popen[bytes]:
    grupo.carpeta.mkdir(parents=True, exist_ok=True)
    for viejo in (grupo.registro, grupo.cobertura):
        viejo.unlink(missing_ok=True)
    cobertura = ["--cov=app", "--cov-report="] if con_cobertura else []
    orden = _pytest(
        "-q", "-rfE", f"--basetemp={grupo.carpeta / 'tmp'}", *cobertura, *grupo.archivos
    )
    extra = {"DATABASE_URL": grupo.url, "TEST_DATABASE_URL": grupo.url}
    if con_cobertura:
        extra["COVERAGE_FILE"] = str(grupo.cobertura)
    with grupo.salida.open("wb") as salida:
        return subprocess.Popen(
            orden,
            cwd=raiz,
            env=_entorno(raiz, grupo.registro, **extra),
            stdin=subprocess.DEVNULL,
            stdout=salida,
            stderr=subprocess.STDOUT,
            start_new_session=True,  # su grupo de procesos: pytest y lo que él lance
        )


def _senalar(proceso: subprocess.Popen[bytes], senal: signal.Signals) -> None:
    """A todo el grupo de procesos, también a los uvicorn que pytest haya dejado."""
    with contextlib.suppress(ProcessLookupError):
        os.killpg(proceso.pid, senal)


def detener(procesos: list[subprocess.Popen[bytes]]) -> None:
    for proceso in procesos:
        _senalar(proceso, signal.SIGINT)
    limite = time.monotonic() + _GRACIA_S
    while time.monotonic() < limite and any(p.poll() is None for p in procesos):
        time.sleep(0.1)
    for proceso in procesos:
        _senalar(proceso, signal.SIGKILL)
        proceso.wait()


def _nombres(nodeids: list[str]) -> str:
    resto = f" y {len(nodeids) - 5} más" if len(nodeids) > 5 else ""
    return f"{', '.join(nodeids[:5])}{resto}"


def ultima_prueba(eventos: list[list[Any]]) -> str:
    for evento, *valores in reversed(eventos):
        if evento in ("inicio", "fin"):
            return f"{valores[0]} ({'terminada' if evento == 'fin' else 'sin terminar'})"
    return "ninguna"


def revisar(grupo: Grupo, con_cobertura: bool) -> None:
    """Todo lo que, en un grupo que ya terminó, pone el paso en rojo."""
    eventos = leer_registro(grupo.registro)
    grupo.corridas = Counter(e[1] for e in eventos if e[0] == "fin")
    codigo = grupo.codigo
    pasos = [e for e in eventos if e[0] in ("inicio", "fin")]
    if grupo.plazo_vencido is not None:
        grupo.problemas.append(
            f"pasó su plazo de {grupo.plazo_vencido:.0f} s y se detuvo; "
            f"última prueba anotada: {ultima_prueba(eventos)}"
        )
    else:
        if codigo is not None and codigo < 0:
            grupo.problemas.append(f"murió por la señal {signal.Signals(-codigo).name}")
        elif codigo != 0:
            grupo.problemas.append(f"pytest terminó con código {codigo}")
        a_medias = Counter(e[1] for e in pasos if e[0] == "inicio")
        a_medias -= Counter(e[1] for e in pasos if e[0] == "fin")
        for nodeid in a_medias:
            grupo.problemas.append(f"estaba corriendo {nodeid}")
    fallidas = sorted({e[1] for e in eventos if e[0] == "fallo"})
    if fallidas and codigo != 1:  # con código 1, pytest ya las lista en su resumen
        grupo.problemas.append(f"{len(fallidas)} prueba(s) fallaron: {_nombres(fallidas)}")
    if not grupo.corridas:
        grupo.problemas.append("no corrió ninguna prueba")
    faltan = grupo.esperadas - grupo.corridas
    sobran = grupo.corridas - grupo.esperadas
    for rotulo, diferencia in (
        ("faltan {} prueba(s) que pytest recogió", faltan),
        ("sobran {} prueba(s) que pytest no recogió", sobran),
    ):
        if diferencia:
            cuantas = rotulo.format(sum(diferencia.values()))
            grupo.problemas.append(f"{cuantas}: {_nombres(sorted(diferencia))}")
    cambiantes = sorted({clave(i) for i in faltan} & {clave(i) for i in sobran})
    if cambiantes:
        grupo.problemas.append(
            f"los ids de {_nombres(cambiantes)} cambian de una recogida a otra (un parámetro al "
            "azar o con la hora): dale `ids=` fijos a su `parametrize`"
        )
    if con_cobertura and not grupo.cobertura.is_file():
        grupo.problemas.append("no dejó archivo de cobertura")


def imprimir(grupo: Grupo) -> None:
    estado = "FALLÓ" if grupo.problemas else "bien"
    titulo = (
        f"{grupo.titulo} · {len(grupo.archivos)} archivo(s) · "
        f"{sum(grupo.esperadas.values())} pruebas · {grupo.segundos:.0f} s · {estado}"
    )
    # En GitHub lo verde se pliega; lo rojo queda a la vista, como hoy.
    plegar = os.environ.get("GITHUB_ACTIONS") == "true" and not grupo.problemas
    print(f"::group::{titulo}" if plegar else f"\n===== {titulo} =====")
    print(grupo.salida.read_text(encoding="utf-8", errors="replace").rstrip())
    if plegar:
        print("::endgroup::")
    for problema in grupo.problemas:
        print(f"!! {grupo.titulo}: {problema}")
    sys.stdout.flush()


def correr_a_la_vez(raiz: Path, grupos: list[Grupo], con_cobertura: bool, plazo: float) -> None:
    """Lanza los grupos y va imprimiendo cada uno entero en cuanto termina (no se mezclan)."""
    inicio = aviso = time.monotonic()
    vivos: dict[str, subprocess.Popen[bytes]] = {}
    try:
        for grupo in grupos:
            vivos[grupo.nombre] = lanzar(raiz, grupo, con_cobertura)
        while vivos:
            for grupo in grupos:
                proceso = vivos.get(grupo.nombre)
                if proceso is None:
                    continue
                if proceso.poll() is None:
                    if time.monotonic() - inicio < plazo:
                        continue
                    grupo.plazo_vencido = plazo
                    detener([proceso])
                _senalar(proceso, signal.SIGKILL)  # lo que un grupo muerto haya dejado vivo
                del vivos[grupo.nombre]
                grupo.codigo = proceso.returncode
                grupo.segundos = time.monotonic() - inicio
                revisar(grupo, con_cobertura)
                imprimir(grupo)
            if vivos:
                time.sleep(0.2)
                if time.monotonic() - aviso >= _AVISO_CADA_S:
                    aviso = time.monotonic()
                    print(f"… en curso: {', '.join(vivos)} ({aviso - inicio:.0f} s)", flush=True)
    except KeyboardInterrupt:
        # La CI cancelada o un Ctrl-C: que quede escrito por dónde iba cada grupo. Una segunda
        # señal no corta la limpieza.
        senales = (signal.SIGINT, signal.SIGTERM)
        previos = [signal.signal(s, signal.SIG_IGN) for s in senales]
        try:
            detener(list(vivos.values()))
            for grupo in grupos:
                if grupo.nombre in vivos:
                    print(f"\n===== {grupo.titulo}: interrumpido =====")
                    print("\n".join(grupo.salida.read_text(errors="replace").splitlines()[-40:]))
                    eventos = leer_registro(grupo.registro)
                    print(f"última prueba anotada: {ultima_prueba(eventos)}")
        finally:
            for senal, previo in zip(senales, previos, strict=True):
                signal.signal(senal, previo)
        raise Fallo("interrumpido antes de terminar") from None
    finally:
        if vivos:
            detener(list(vivos.values()))


def combinar_cobertura(raiz: Path, grupos: list[Grupo], carpeta: Path) -> None:
    """La cobertura de todos los grupos en una sola tabla, completa."""
    datos = [str(g.cobertura) for g in grupos if g.cobertura.is_file()]
    if not datos:
        raise Fallo("ningún grupo dejó cobertura")
    _sumar_cobertura(raiz, datos, carpeta)


def _sumar_cobertura(raiz: Path, datos: list[str], carpeta: Path) -> None:
    total = carpeta / "cobertura_total"
    total.unlink(missing_ok=True)
    print("\n===== Cobertura combinada =====", flush=True)
    for orden in (
        ["combine", "--keep", "-q", f"--data-file={total}", *datos],
        ["report", f"--data-file={total}", "--show-missing", "--skip-covered"],
    ):
        proceso = subprocess.run(
            [sys.executable, "-m", "coverage", *orden], cwd=raiz, capture_output=True, text=True
        )
        print(proceso.stdout + proceso.stderr, end="", flush=True)
        if proceso.returncode != 0:
            raise Fallo(f"coverage {orden[0]} falló")
        # `combine` se salta un archivo ilegible con un aviso y sale con 0.
        if "Couldn't use data file" in proceso.stderr:
            raise Fallo("la cobertura de algún grupo no se pudo leer")


def resumen_de_pytest(salida: str) -> list[str]:
    """Las líneas `FAILED` y `ERROR` del «short test summary info» (`-rfE`)."""
    # El último: una prueba puede haber impreso otro (las del propio guion lo hacen).
    _, marca, resto = salida.rpartition("short test summary info")
    if not marca:
        return []
    return [r for r in resto.splitlines() if r.startswith(("FAILED ", "ERROR "))]


def resumir(recogidas: int, grupos: list[Grupo], problemas: list[str]) -> None:
    print("\n===== Resumen =====")
    corridas = sum(sum(g.corridas.values()) for g in grupos)
    print(f"Pruebas: recogidas {recogidas} · corridas {corridas}")
    for grupo in grupos:
        estado = f"FALLÓ — {'; '.join(grupo.problemas)}" if grupo.problemas else "bien"
        print(f"{grupo.titulo}: {estado} ({grupo.segundos:.0f} s)")
    for grupo in grupos:
        if not grupo.problemas or not grupo.salida.is_file():
            continue
        salida = grupo.salida.read_text(encoding="utf-8", errors="replace")
        fallos = resumen_de_pytest(salida)
        # No arrancó: su error está al final (el detenido por plazo ya salió entero arriba).
        if not fallos and (grupo.codigo or 0) > 0 and grupo.plazo_vencido is None:
            fallos = [f"  {grupo.titulo} | {r[:200]}" for r in salida.splitlines()[-8:]]
        for linea in fallos:
            print(linea)
    for problema in problemas:
        print(f"!! {problema}")
    rojo = problemas or any(g.problemas for g in grupos)
    print("FALLÓ" if rojo else "Todo en verde.", flush=True)


def guardar_tiempos(destino: Path, grupos: list[Grupo]) -> None:
    segundos: dict[str, float] = {}
    for grupo in grupos:
        for evento in leer_registro(grupo.registro):
            if evento[0] == "duracion":
                archivo = archivo_de(evento[1])
                segundos[archivo] = segundos.get(archivo, 0.0) + evento[2]
    redondeados = {a: round(s, 2) for a, s in sorted(segundos.items())}
    destino.write_text(json.dumps(redondeados, indent=1) + "\n", encoding="utf-8")


# ---------------------------------------------------------------------------
# Las partes: una máquina cada una (T-4.74)
# ---------------------------------------------------------------------------

INFORME_DE_PARTE = "parte.json"


def escribir_informe(
    destino: Path,
    parte: tuple[int, int],
    recogidas: list[str],
    corridas: Counter[str],
    codigo: int,
    con_cobertura: bool,
) -> None:
    """Lo que `--reunir` necesita saber de esta parte; `recogidas` es la suite **entera**."""
    informe = {
        "parte": parte[0],
        "de": parte[1],
        "recogidas": recogidas,
        "corridas": sorted(corridas.elements()),
        "codigo": codigo,
        "cobertura": con_cobertura,
    }
    destino.write_text(json.dumps(informe), encoding="utf-8")


def reunir(partes_en: Path, carpeta: Path, raiz: Path) -> int:
    """Junta las partes. Cualquier cosa que falte o no cuadre es un 1."""
    rutas = sorted(partes_en.rglob(INFORME_DE_PARTE))
    if not rutas:
        raise Fallo(f"no hay ningún {INFORME_DE_PARTE} en {partes_en}")
    partes = [json.loads(r.read_text(encoding="utf-8")) for r in rutas]
    problemas: list[str] = []

    de = partes[0]["de"]
    llegaron = sorted((p["parte"], p["de"]) for p in partes)
    if llegaron != [(n, de) for n in range(1, de + 1)]:
        hay = ", ".join(f"{n}/{total}" for n, total in llegaron)
        problemas.append(f"las partes no son de la 1 a la {de}, una vez cada una: llegaron {hay}")

    recogidas = Counter(partes[0]["recogidas"])
    if not recogidas:
        problemas.append("no se recogió ninguna prueba")
    if any(Counter(p["recogidas"]) != recogidas for p in partes):
        problemas.append("las partes no recogieron las mismas pruebas")
    corridas = sum((Counter(p["corridas"]) for p in partes), Counter())
    for rotulo, diferencia in (
        ("faltan {} prueba(s) que se recogieron", recogidas - corridas),
        ("sobran {} prueba(s) sobre las recogidas", corridas - recogidas),
    ):
        if diferencia:
            cuantas = rotulo.format(sum(diferencia.values()))
            problemas.append(f"{cuantas}: {_nombres(sorted(diferencia))}")
    for informe in partes:
        if informe["codigo"] != 0:
            problemas.append(f"la parte {informe['parte']} terminó en rojo")

    if any(p["cobertura"] for p in partes):
        datos = [r.parent / "cobertura_total" for r in rutas]
        try:
            if not all(d.is_file() for d in datos):
                raise Fallo("alguna parte no dejó su cobertura")
            _sumar_cobertura(raiz, [str(d) for d in datos], carpeta)
        except Fallo as error:
            problemas.append(str(error))

    print("\n===== Resumen =====")
    print(f"Pruebas: recogidas {sum(recogidas.values())} · corridas {sum(corridas.values())}")
    for problema in problemas:
        print(f"!! {problema}")
    print("FALLÓ" if problemas else "Todo en verde.", flush=True)
    return 1 if problemas else 0


def correr(
    opciones: argparse.Namespace,
    carpeta: Path,
    raiz: Path,
    base: Callable[[Path, str], str],
) -> int:
    ids = recoger(raiz, opciones.rutas, carpeta)
    archivos = sorted({archivo_de(i) for i in ids})
    ausentes = sorted(set(EN_SOLITARIO) - set(archivos))
    if ausentes and not opciones.rutas:  # un archivo renombrado perdería su trato
        raise Fallo(f"EN_SOLITARIO nombra archivos sin pruebas: {', '.join(ausentes)}")

    solos = [a for a in archivos if a in EN_SOLITARIO]
    juntos = [a for a in archivos if a not in EN_SOLITARIO]
    tiempos = json.loads(TIEMPOS.read_text(encoding="utf-8")) if TIEMPOS.is_file() else {}
    suite = ids
    if opciones.parte:
        # Cada máquina recoge todo y reparte igual: mismo código, mismos tiempos, mismas partes.
        numero, de = opciones.parte
        suyos = repartir(archivos, pesar(raiz, archivos, tiempos), de)[numero - 1]
        if not suyos:
            raise Fallo(f"la parte {numero} de {de} no tiene ningún archivo")
        ids = [i for i in suite if archivo_de(i) in set(suyos)]
        solos = [a for a in solos if a in suyos]
        juntos = [a for a in juntos if a in suyos]
        archivos = suyos
        print(f"Parte {numero} de {de}: {len(ids)} de {len(suite)} pruebas", flush=True)
    cuantos = min(opciones.grupos, len(juntos))
    reparto = repartir(juntos, pesar(raiz, juntos, tiempos), cuantos) if cuantos else []
    # Un grupo sin archivos lanzaría la suite entera (pasa si los pesos son 0).
    reparto = [g for g in reparto if g]
    cuantos = len(reparto)

    def grupo(nombre: str, titulo: str, suyos: list[str]) -> Grupo:
        esperadas = Counter(i for i in ids if archivo_de(i) in set(suyos))
        return Grupo(nombre, titulo, suyos, esperadas, carpeta / f"grupo_{nombre}")

    a_la_vez = [grupo(str(n), f"Grupo {n} de {cuantos}", g) for n, g in enumerate(reparto, 1)]
    al_final = [grupo("solo", "En solitario", solos)] if solos else []
    grupos = a_la_vez + al_final

    repartidos = Counter(a for g in grupos for a in g.archivos)
    if repartidos != Counter(archivos):
        sin_grupo = sorted(set(archivos) - set(repartidos))
        raise Fallo(f"el reparto no cubre cada archivo una vez (sin grupo: {sin_grupo})")

    print(
        f"{len(ids)} pruebas en {len(archivos)} archivos: {cuantos} grupo(s) a la vez"
        f"{f' y {len(solos)} archivo(s) en solitario' if solos else ''}. Salidas en {carpeta}",
        flush=True,
    )
    for g in grupos:
        g.url = base(raiz, g.nombre)
    # Con menos grupos que de costumbre cada uno lleva más suite: el plazo crece en proporción.
    plazo_a_la_vez = opciones.plazo or PLAZO_GRUPO_S * max(1.0, GRUPOS / max(cuantos, 1))
    for tanda, plazo in (
        (a_la_vez, plazo_a_la_vez),
        (al_final, opciones.plazo or PLAZO_SOLITARIO_S),
    ):
        if tanda:
            correr_a_la_vez(raiz, tanda, opciones.cobertura, plazo)

    problemas: list[str] = []
    if opciones.cobertura:
        try:
            combinar_cobertura(raiz, grupos, carpeta)
        except Fallo as error:
            problemas.append(str(error))
    if sum((g.corridas for g in grupos), Counter()) != Counter(ids):
        problemas.append("lo que corrieron los grupos no es lo que pytest recogió")
    resumir(len(ids), grupos, problemas)
    codigo = 1 if problemas or any(g.problemas for g in grupos) else 0
    if opciones.parte:
        corridas = sum((g.corridas for g in grupos), Counter())
        escribir_informe(
            carpeta / INFORME_DE_PARTE, opciones.parte, suite, corridas, codigo, opciones.cobertura
        )
    if codigo:
        return codigo
    if opciones.guardar_tiempos:
        guardar_tiempos(opciones.guardar_tiempos, grupos)
    return 0


def _interrumpir(numero: int, marco: object) -> None:
    raise KeyboardInterrupt


def _parte(texto: str) -> tuple[int, int]:
    numero, _, de = texto.partition("/")
    if numero.isdigit() and de.isdigit() and 1 <= int(numero) <= int(de):
        return int(numero), int(de)
    raise argparse.ArgumentTypeError(f"se esperaba K/N con 1 ≤ K ≤ N, no {texto!r}")


def main(
    argv: list[str] | None = None,
    *,
    raiz: Path = RAIZ,
    preparar_base: Callable[[Path, str], str] = preparar_base,
) -> int:
    analizador = argparse.ArgumentParser(description=(__doc__ or "").split("\n", 1)[0])
    analizador.add_argument("rutas", nargs="*", help="archivos o carpetas para acotar (sin `::`)")
    analizador.add_argument("--grupos", type=int, default=GRUPOS, help="grupos a la vez")
    analizador.add_argument("--cobertura", action="store_true", help="medir y combinar")
    analizador.add_argument("--carpeta", type=Path, help="dónde dejar salidas (temporal nueva)")
    analizador.add_argument("--parte", type=_parte, help="K/N: correr sólo la parte K de N")
    analizador.add_argument("--reunir", type=Path, help="juntar los informes de las partes")
    analizador.add_argument(
        "--plazo", type=float, help="segundos que puede tardar cada grupo antes de detenerlo"
    )
    analizador.add_argument(
        "--guardar-tiempos",
        type=Path,
        nargs="?",
        const=TIEMPOS,
        help="si todo pasa, escribir lo que tardó cada archivo (para el reparto)",
    )
    opciones = analizador.parse_args(argv)
    if opciones.reunir and (opciones.rutas or opciones.parte):
        analizador.error("--reunir sólo junta informes: ni rutas ni --parte")
    if opciones.parte and opciones.rutas:
        analizador.error("--parte reparte la suite entera: sin rutas")
    if opciones.parte and opciones.guardar_tiempos:
        # Una parte sólo sabe lo que tardó la mitad: reescribiría la tabla sin la otra.
        analizador.error("--guardar-tiempos necesita la suite entera: sin --parte")
    if opciones.grupos < 1:
        analizador.error("--grupos debe ser 1 o más")
    if opciones.plazo is not None and opciones.plazo <= 0:
        analizador.error("--plazo debe ser mayor que 0")
    if any("::" in ruta for ruta in opciones.rutas):
        analizador.error(
            "sólo archivos o carpetas; una prueba suelta se corre con `uv run pytest ruta::prueba`"
        )
    if opciones.guardar_tiempos and opciones.guardar_tiempos.suffix != ".json":
        analizador.error(
            f"--guardar-tiempos escribe un .json y sobrescribiría {opciones.guardar_tiempos}; "
            "pon las rutas de las pruebas antes de esa opción"
        )
    carpeta = (opciones.carpeta or Path(tempfile.mkdtemp(prefix="carta-pruebas-"))).resolve()
    carpeta.mkdir(parents=True, exist_ok=True)
    try:
        if opciones.reunir:
            return reunir(opciones.reunir, carpeta, raiz.resolve())
        return correr(opciones, carpeta, raiz.resolve(), preparar_base)
    except Fallo as error:
        print(f"\n===== Resumen =====\n!! {error}\nFALLÓ", flush=True)
        return 1


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, _interrumpir)
    sys.exit(main())
