"""La suite del servidor en grupos a la vez, cada uno en su base (T-4.35).

    uv run python scripts/pruebas_en_grupos.py                 # la puerta en local
    uv run python scripts/pruebas_en_grupos.py --cobertura     # como la CI

Qué hace:

1. **Recoge** con pytest la suite entera una vez: esa lista manda. Ningún archivo se escribe a
   mano, así que uno nuevo entra solo.
2. **Reparte** los archivos en grupos por lo que tardan (`tiempos_de_pruebas.json`; un archivo sin
   dato pesa según su tamaño). Lo que no aguanta compañía corre **solo y al final**
   (`MARCAS_EN_SOLITARIO` y `EN_SOLITARIO`, cada uno con su motivo).
3. Crea **una base nueva por grupo** junto a la de pruebas (no borra ninguna), la migra y corre los
   grupos a la vez, cada uno con su salida, su carpeta temporal y su archivo de cobertura.
4. **Comprueba** que cada grupo corrió justo lo que se recogió de sus archivos, contando por
   archivo y función (los ids con parámetros al azar cambian de una recogida a otra).
5. Combina la cobertura y termina con el resumen de fallos.

Sale con **0** sólo si todo pasó y la suma cuadra; con **1** ante cualquier otra cosa (una prueba
que falla, un grupo que no arranca o que muere por una señal, una base que no se pudo crear, un
grupo sin pruebas, una prueba que no corrió); con **2** por uso incorrecto. No reintenta nada.

Las rutas opcionales (`scripts/pruebas_en_grupos.py tests/unit`) acotan la corrida, como en pytest.
Este módulo es además el complemento de pytest (`-p`) que anota qué corrió cada grupo: por eso
arriba sólo importa la biblioteca estándar.
"""

from __future__ import annotations

import argparse
import asyncio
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

# Un archivo de pruebas cuyo texto traiga la marca corre solo (también uno nuevo).
MARCAS_EN_SOLITARIO: dict[str, str] = {
    "alguien_espera_un_candado": (
        "cuenta en pg_locks los candados de todo el servidor, no sólo de su base: con otros "
        "grupos al lado seguiría antes de que su rival espere"
    ),
}
# Archivo → por qué no aguanta la máquina compartida.
EN_SOLITARIO: dict[str, str] = {}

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


def corre_solo(raiz: Path, archivo: str) -> bool:
    if archivo in EN_SOLITARIO:
        return True
    texto = (raiz / archivo).read_text(encoding="utf-8")
    return any(marca in texto for marca in MARCAS_EN_SOLITARIO)


# ---------------------------------------------------------------------------
# Procesos
# ---------------------------------------------------------------------------


def _entorno(raiz: Path, registro: Path, **extra: str) -> dict[str, str]:
    entorno = {**os.environ, "ENTORNO": "pruebas", VARIABLE_REGISTRO: str(registro), **extra}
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
        )


def revisar(grupo: Grupo, con_cobertura: bool) -> None:
    """Todo lo que, en un grupo que ya terminó, pone el paso en rojo."""
    eventos = leer_registro(grupo.registro)
    grupo.corridas = Counter(clave(e[1]) for e in eventos if e[0] == "fin")
    codigo = grupo.codigo
    if codigo is not None and codigo < 0:
        grupo.problemas.append(f"murió por la señal {signal.Signals(-codigo).name}")
    elif codigo != 0:
        grupo.problemas.append(f"pytest terminó con código {codigo}")
    a_medias = Counter(e[1] for e in eventos if e[0] == "inicio")
    a_medias -= Counter(e[1] for e in eventos if e[0] == "fin")
    for nodeid in a_medias:
        grupo.problemas.append(f"estaba corriendo {nodeid}")
    if not grupo.corridas:
        grupo.problemas.append("no corrió ninguna prueba")
    for rotulo, diferencia in (
        ("faltan {} prueba(s) que pytest recogió", grupo.esperadas - grupo.corridas),
        ("sobran {} prueba(s) que pytest no recogió", grupo.corridas - grupo.esperadas),
    ):
        if diferencia:
            nombres = sorted(diferencia)
            resto = f" y {len(nombres) - 5} más" if len(nombres) > 5 else ""
            cuantas = rotulo.format(sum(diferencia.values()))
            grupo.problemas.append(f"{cuantas}: {', '.join(nombres[:5])}{resto}")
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


def correr_a_la_vez(raiz: Path, grupos: list[Grupo], con_cobertura: bool) -> None:
    """Lanza los grupos y va imprimiendo cada uno entero en cuanto termina (no se mezclan)."""
    inicio = aviso = time.monotonic()
    vivos: dict[str, subprocess.Popen[bytes]] = {}
    try:
        for grupo in grupos:
            vivos[grupo.nombre] = lanzar(raiz, grupo, con_cobertura)
        while vivos:
            for grupo in grupos:
                proceso = vivos.get(grupo.nombre)
                if proceso is None or proceso.poll() is None:
                    continue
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
        # La CI cancelada o un Ctrl-C: que quede escrito por dónde iba cada grupo.
        for grupo in grupos:
            if grupo.nombre in vivos:
                vivos[grupo.nombre].kill()
                print(f"\n===== {grupo.titulo}: interrumpido =====")
                print("\n".join(grupo.salida.read_text(errors="replace").splitlines()[-40:]))
                for evento in leer_registro(grupo.registro)[-1:]:
                    print(f"último paso anotado: {evento[0]} {evento[1]}")
        raise Fallo("interrumpido antes de terminar") from None
    finally:
        for proceso in vivos.values():
            proceso.kill()
            proceso.wait()


def combinar_cobertura(raiz: Path, grupos: list[Grupo], carpeta: Path) -> None:
    """La cobertura de todos los grupos en una sola tabla, completa."""
    total = carpeta / "cobertura_total"
    total.unlink(missing_ok=True)
    datos = [str(g.cobertura) for g in grupos if g.cobertura.is_file()]
    if not datos:
        raise Fallo("ningún grupo dejó cobertura")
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
        if not fallos and (grupo.codigo or 0) > 0:  # no arrancó: su error está al final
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

    solos = [a for a in archivos if corre_solo(raiz, a)]
    juntos = [a for a in archivos if a not in solos]
    tiempos = json.loads(TIEMPOS.read_text(encoding="utf-8")) if TIEMPOS.is_file() else {}
    cuantos = min(opciones.grupos, len(juntos))
    reparto = repartir(juntos, pesar(raiz, juntos, tiempos), cuantos) if cuantos else []

    def grupo(nombre: str, titulo: str, suyos: list[str]) -> Grupo:
        esperadas = Counter(clave(i) for i in ids if archivo_de(i) in set(suyos))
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
    for tanda in (a_la_vez, al_final):
        if tanda:
            correr_a_la_vez(raiz, tanda, opciones.cobertura)

    problemas: list[str] = []
    if opciones.cobertura:
        try:
            combinar_cobertura(raiz, grupos, carpeta)
        except Fallo as error:
            problemas.append(str(error))
    if sum((g.corridas for g in grupos), Counter()) != Counter(clave(i) for i in ids):
        problemas.append("lo que corrieron los grupos no es lo que pytest recogió")
    resumir(len(ids), grupos, problemas)
    if problemas or any(g.problemas for g in grupos):
        return 1
    if opciones.guardar_tiempos:
        guardar_tiempos(opciones.guardar_tiempos, grupos)
    return 0


def _interrumpir(numero: int, marco: object) -> None:
    raise KeyboardInterrupt


def main(
    argv: list[str] | None = None,
    *,
    raiz: Path = RAIZ,
    preparar_base: Callable[[Path, str], str] = preparar_base,
) -> int:
    analizador = argparse.ArgumentParser(description=(__doc__ or "").split("\n", 1)[0])
    analizador.add_argument("rutas", nargs="*", help="acotar la corrida, como en pytest")
    analizador.add_argument("--grupos", type=int, default=GRUPOS, help="grupos a la vez")
    analizador.add_argument("--cobertura", action="store_true", help="medir y combinar")
    analizador.add_argument("--carpeta", type=Path, help="dónde dejar salidas (temporal nueva)")
    analizador.add_argument(
        "--guardar-tiempos",
        type=Path,
        nargs="?",
        const=TIEMPOS,
        help="si todo pasa, escribir lo que tardó cada archivo (para el reparto)",
    )
    opciones = analizador.parse_args(argv)
    if opciones.grupos < 1:
        analizador.error("--grupos debe ser 1 o más")
    carpeta = (opciones.carpeta or Path(tempfile.mkdtemp(prefix="carta-pruebas-"))).resolve()
    carpeta.mkdir(parents=True, exist_ok=True)
    try:
        return correr(opciones, carpeta, raiz.resolve(), preparar_base)
    except Fallo as error:
        print(f"\n===== Resumen =====\n!! {error}\nFALLÓ", flush=True)
        return 1


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, _interrumpir)
    sys.exit(main())
