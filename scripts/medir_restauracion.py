"""Cuánto tarda volver a un respaldo, por MB (T-4.37, para el RTO de `docs/plan/05_Operacion.md` §4).

    uv run python scripts/medir_restauracion.py [--visitas 9000 36000] [--ida-y-vuelta-ms 100]

Por cada tamaño crea una base local nueva (`carta_carga_restaura_…`), la llena con el historial de
`docs/research/2026-11-14-disco-e-historial-generador.sql` (lo que pesa es el historial: `sembrar_carga.py`
sólo siembra restaurantes, mesas y menús), la respalda como `respaldar.sh` con una llave desechable y mide:
descifrar, restaurar en esta máquina y restaurar pasando por un intermediario que retrasa cada mensaje, como
si la base estuviera lejos. El intermediario cuenta además los bytes que suben y las vueltas que espera
`pg_restore`: con eso se calcula el tiempo desde otra casa, con su latencia y su velocidad de subida.

Imprime la tabla en Markdown para `docs/plan/perf/restauraciones.md` §5: ninguna cifra a mano. Las bases
nuevas se quedan. Sólo contra un PostgreSQL de esta máquina (`DATABASE_URL_SYNC`). No la corras con otra
cosa pesada al lado: mide el disco y el procesador.
"""

from __future__ import annotations

import argparse
import asyncio
import os
import subprocess
import sys
import tempfile
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import unquote, urlsplit

RAIZ = Path(__file__).resolve().parents[1]
GENERADOR = RAIZ / "docs/research/2026-11-14-disco-e-historial-generador.sql"
RESTAURANTES = 10
MB = 1_000_000


@dataclass
class Medida:
    base_mb: float
    archivo_mb: float
    suben_mb: float
    vueltas: int
    descifrar_s: float
    restaurar_s: float
    lejos_s: float


class Lejos:
    """Un intermediario TCP que entrega cada mensaje media ida y vuelta después."""

    def __init__(self, destino: tuple[str, int], ida_y_vuelta_s: float) -> None:
        self.destino, self.medio = destino, ida_y_vuelta_s / 2
        self.suben, self.vueltas, self.puerto = 0, 0, 0
        self._ultimo_fue_respuesta = True
        listo = threading.Event()
        threading.Thread(target=lambda: asyncio.run(self._servir(listo)), daemon=True).start()
        listo.wait(10)

    async def _servir(self, listo: threading.Event) -> None:
        servidor = await asyncio.start_server(self._atender, "127.0.0.1", 0)
        self.puerto = servidor.sockets[0].getsockname()[1]
        listo.set()
        await servidor.serve_forever()

    async def _atender(
        self, del_cliente: asyncio.StreamReader, al_cliente: asyncio.StreamWriter
    ) -> None:
        de_la_base, a_la_base = await asyncio.open_connection(*self.destino)
        await asyncio.gather(
            self._pasar(del_cliente, a_la_base, sube=True),
            self._pasar(de_la_base, al_cliente, sube=False),
        )

    async def _pasar(
        self, entra: asyncio.StreamReader, sale: asyncio.StreamWriter, *, sube: bool
    ) -> None:
        cola: asyncio.Queue[tuple[float, bytes]] = asyncio.Queue(maxsize=256)

        async def entregar() -> None:
            while True:
                hora, datos = await cola.get()
                await asyncio.sleep(max(0.0, hora - time.monotonic()))
                if not datos:
                    sale.close()
                    return
                sale.write(datos)
                await sale.drain()

        entrega = asyncio.create_task(entregar())
        while True:
            try:
                datos = await entra.read(1 << 16)
            except ConnectionError:
                datos = b""
            if sube and datos:
                self.suben += len(datos)
                self.vueltas += self._ultimo_fue_respuesta
            self._ultimo_fue_respuesta = not sube
            await cola.put((time.monotonic() + self.medio, datos))
            if not datos:
                await entrega
                return


def correr(*orden: str, entrada: str | None = None, **entorno: str) -> float:
    """Corre un programa desde la raíz y devuelve cuánto tardó. Si falla, su error y fuera."""
    inicio = time.monotonic()
    r = subprocess.run(
        orden,
        cwd=RAIZ,
        env=os.environ | entorno,
        input=entrada,
        text=True,
        capture_output=True,
        check=False,
    )
    if r.returncode != 0:
        raise SystemExit(
            f"medir_restauracion: {orden[0]} salió con {r.returncode}\n{r.stderr[-1500:]}"
        )
    return time.monotonic() - inicio


def consulta(base: str, sql: str) -> str:
    return subprocess.run(
        ("psql", "-XAtq", "-d", base, "-c", sql), check=True, capture_output=True, text=True
    ).stdout.strip()


def medir(visitas: int, nombre: str, url: str, carpeta: Path, ida_y_vuelta_s: float) -> Medida:
    llave, archivo = carpeta / "llave.txt", carpeta / f"{nombre}.dump.age"
    consulta("postgres", f'CREATE DATABASE "{nombre}" TEMPLATE template0')
    correr(
        "uv",
        "run",
        "alembic",
        "upgrade",
        "head",
        DATABASE_URL=f"{url}/{nombre}",
        ENTORNO="desarrollo",
    )
    valores = {
        "nrest": RESTAURANTES, "visitas_mes": visitas // RESTAURANTES, "meses": 1, "ppm": 2.6,
        "items": 2.5, "eventos": 0, "platillos": 45,
    }  # fmt: skip
    variables = [t for k, v in valores.items() for t in ("-v", f"{k}={v}")]
    correr("psql", "-Xq", "-v", "ON_ERROR_STOP=1", *variables, "-d", nombre, "-f", str(GENERADOR))
    publica = subprocess.run(
        ("age-keygen", "-y", str(llave)), check=True, capture_output=True, text=True
    ).stdout.strip()
    correr("sh", "-c", f'pg_dump -Fc -d "{nombre}" | age -r "{publica}" -o "{archivo}"')
    descifrar = correr("sh", "-c", f'age -d -i "{llave}" "{archivo}" >/dev/null')

    def restaurar(destino: str, **entorno: str) -> float:
        return correr(
            "scripts/restaurar.sh", "--llave", str(llave), "--archivo", str(archivo), "--base", destino,
            "--crear", **entorno,
        )  # fmt: skip

    cerca = restaurar(f"{nombre}_test_cerca")
    lejos = Lejos((os.environ["PGHOST"], int(os.environ["PGPORT"])), ida_y_vuelta_s)
    lejos_s = restaurar(f"{nombre}_test_lejos", PGHOST="127.0.0.1", PGPORT=str(lejos.puerto))
    filas = "SELECT count(*) FROM item_orden"
    if (
        len({consulta(b, filas) for b in (nombre, f"{nombre}_test_cerca", f"{nombre}_test_lejos")})
        != 1
    ):
        raise SystemExit("medir_restauracion: las copias no traen las mismas filas")
    base_mb = int(consulta(nombre, "SELECT pg_database_size(current_database())")) / MB
    return Medida(
        base_mb,
        archivo.stat().st_size / MB,
        lejos.suben / MB,
        lejos.vueltas,
        descifrar,
        cerca,
        lejos_s,
    )


def main() -> int:
    p = argparse.ArgumentParser(description="Cuánto tarda volver a un respaldo, por MB (T-4.37)")
    p.add_argument("--visitas", type=int, nargs="+", default=[9000, 36000])
    p.add_argument("--ida-y-vuelta-ms", type=float, default=100.0)
    a = p.parse_args()
    partes = urlsplit(os.environ["DATABASE_URL_SYNC"])
    # Las tres variables llevarían a libpq a otro servidor aunque PGHOST diga `localhost`.
    desviadas = {"PGHOSTADDR", "PGSERVICE", "PGSERVICEFILE"} & set(os.environ)
    if partes.hostname not in {"localhost", "127.0.0.1"} or partes.query or desviadas:
        raise SystemExit("medir_restauracion: sólo contra un PostgreSQL de esta máquina")
    os.environ |= {
        "PGHOST": partes.hostname, "PGPORT": str(partes.port or 5432),
        "PGUSER": unquote(partes.username or ""), "PGPASSWORD": unquote(partes.password or ""),
    }  # fmt: skip
    url = f"postgresql+asyncpg://{partes.netloc}"
    medidas = []
    with tempfile.TemporaryDirectory() as temporal:
        carpeta = Path(temporal)
        correr("age-keygen", "-o", str(carpeta / "llave.txt"))
        for visitas in a.visitas:
            nombre = f"carta_carga_restaura_{os.getpid()}_{visitas}"
            medidas.append(
                (visitas, medir(visitas, nombre, url, carpeta, a.ida_y_vuelta_ms / 1000))
            )
    print(
        f"| Visitas guardadas | Base | Archivo cifrado | Sube a la base | Descifrar | Restaurar, misma máquina "
        f"| Restaurar con {a.ida_y_vuelta_ms:.0f} ms de ida y vuelta | Vueltas |"
    )
    print("|---|---|---|---|---|---|---|---|")
    for visitas, m in medidas:
        print(
            f"| {visitas:,} | {m.base_mb:.0f} MB | {m.archivo_mb:.1f} MB | {m.suben_mb:.0f} MB "
            f"| {m.descifrar_s:.2f} s | {m.restaurar_s:.1f} s | {m.lejos_s:.1f} s | {m.vueltas} |"
        )
    if len(medidas) > 1:
        (_, x), (_, y) = medidas[0], medidas[-1]
        por_mb = (y.restaurar_s - x.restaurar_s) / (y.base_mb - x.base_mb)
        fijo = max(0.0, x.restaurar_s - por_mb * x.base_mb)
        sube = (y.suben_mb - x.suben_mb) / (y.base_mb - x.base_mb)
        print(
            f"\nRestaurar en la misma máquina: {fijo:.1f} s + {por_mb * 100:.1f} s por cada 100 MB de base. Desde "
            f"lejos se suman {y.vueltas} vueltas × la ida y vuelta, y {sube * 100:.0f} MB que subir por cada 100 MB de base."
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
