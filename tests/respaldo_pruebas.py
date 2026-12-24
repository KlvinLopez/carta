"""R2 y reloj de mentira para correr `deploy/respaldo/respaldar.sh` de verdad (T-0.6, T-4.50).

Hay **dos relojes**, porque la poda depende de no confundirlos:

- el del **contenedor** (`RELOJ_CONTENEDOR`), con el que el guion pone nombre al archivo (`date -u`);
- el de **R2** (`RELOJ_R2`), la hora con la que el servidor sella cada objeto. Aquí es la fecha de
  modificación del archivo del «bucket».

El `rclone` de mentira es un guion de Python: entiende sólo las órdenes que el guion usa, y sin
`--use-server-modtime` contesta la hora que escribió el cliente (la del nombre), como hace el de
verdad con los metadatos que él mismo sube. Una subida es todo o nada, como en S3. Sin
`--time-format` escribe la hora en la zona del contenedor, como el de verdad.
"""

from __future__ import annotations

import os
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
RESPALDAR = RAIZ / "deploy" / "respaldo" / "respaldar.sh"
CLAVE_PUBLICA = "age1qyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpq8ykpqp"
AHORA = datetime(2026, 12, 27, 5, 0, 0, tzinfo=UTC)

ENTORNO_BASE = {
    "DATABASE_URL": "postgresql+asyncpg://carta:s%40cr3t%3Ao@postgres:5432/carta_db?ssl=require",
    "RESPALDO_CLAVE_AGE": CLAVE_PUBLICA,
    "R2_ENDPOINT": "https://0123.r2.cloudflarestorage.com",
    "R2_ACCESS_KEY_ID": "id-de-prueba",
    "R2_SECRET_ACCESS_KEY": "secreto-de-prueba",
    "R2_BUCKET_PRIVADO": "carta-privado",
    "ENTORNO": "staging",
}

STUB_PG_DUMP = """#!/bin/sh
printf 'pg_dump %s\\n' "$*" >> "$REGISTRO"
printf 'PGPASSWORD=%s PGHOST=%s PGPORT=%s PGUSER=%s PGDATABASE=%s PGSSLMODE=%s\\n' \\
  "${PGPASSWORD:-}" "${PGHOST:-}" "${PGPORT:-}" "${PGUSER:-}" "${PGDATABASE:-}" "${PGSSLMODE:-}" >> "$ENTORNO_VISTO"
[ "${PG_DUMP_FALLA:-}" = "1" ] && exit 3
salida=""
while [ $# -gt 0 ]; do case "$1" in --file=*) salida="${1#--file=}";; esac; shift; done
printf '%s' "${VOLCADO:-PGDMP volcado de mentira}" > "$salida"
"""

STUB_AGE = """#!/bin/sh
printf 'age %s\\n' "$*" >> "$REGISTRO"
salida=""; entrada=""
while [ $# -gt 0 ]; do
  case "$1" in --output) salida="$2"; shift;; --recipient) shift;; *) entrada="$1";; esac
  shift
done
{ printf 'age-encryption.org/v1\\n'; cat "$entrada"; } > "$salida"
"""

STUB_DATE = """#!/bin/sh
if [ "$1" = "-u" ] && [ "$2" = "+%Y-%m-%dT%H%M%SZ" ] && [ -n "${RELOJ_CONTENEDOR:-}" ]; then
  exec /bin/date -u -d "@$RELOJ_CONTENEDOR" "$2"
fi
exec /bin/date "$@"
"""

# Anota cada plazo aparte y, con `PLAZO_VENCE`, hace como que esa orden no terminó a tiempo.
STUB_TIMEOUT = """#!/bin/sh
printf '%s\\n' "$*" >> "$PLAZOS"
shift
if [ -n "${PLAZO_VENCE:-}" ]; then
  case "$*" in "$PLAZO_VENCE "*) exit 124 ;; esac
fi
exec "$@"
"""

STUB_RCLONE = r"""
import json, os, re, subprocess, sys, time
from datetime import UTC, datetime
from pathlib import Path

with open(os.environ["REGISTRO"], "a", encoding="utf-8") as registro:
    registro.write("rclone " + " ".join(sys.argv[1:]) + "\n")

orden, resto = sys.argv[1], sys.argv[2:]
opciones, rutas = {}, []
while resto:
    parte = resto.pop(0)
    if parte in ("--retries", "--format", "--separator", "--time-format"):
        opciones[parte] = resto.pop(0)
    elif parte.startswith("--"):
        opciones[parte] = True
    else:
        rutas.append(parte)


def local(ruta):
    return Path(os.environ["BUCKET"]) / ruta[3:] if ruta.startswith("r2:") else Path(ruta)


def reloj_r2():
    return float(os.environ.get("RELOJ_R2") or time.time())


def sellar(archivo):
    os.utime(archivo, (reloj_r2(), reloj_r2()))


if orden == "copyto":
    origen, destino = local(rutas[0]), local(rutas[1])
    destino.parent.mkdir(parents=True, exist_ok=True)
    destino.write_bytes(origen.read_bytes())
    sellar(destino)
    if os.environ.get("ENCIMADA"):
        # Otra corrida entera empieza y termina mientras ésta sigue subiendo.
        otra = dict(os.environ, RELOJ_CONTENEDOR=os.environ["ENCIMADA"], RELOJ_R2=os.environ["ENCIMADA"])
        del otra["ENCIMADA"]
        hecho = subprocess.run(["sh", os.environ["RESPALDAR"]], env=otra, capture_output=True, text=True)
        Path(os.environ["SALIDA_ENCIMADA"]).write_text(f"{hecho.returncode}\n{hecho.stdout}{hecho.stderr}")
elif orden == "size":
    bytes_ = local(rutas[0]).stat().st_size
    bytes_ = int(os.environ.get("TAMANO_REMOTO_FALSO") or bytes_)
    print(json.dumps({"count": 1, "bytes": bytes_, "sizeless": 0}))
elif orden == "lsf":
    with open(os.environ["REGISTRO"], encoding="utf-8") as registro:
        cuantas = sum(linea.startswith("rclone lsf ") for linea in registro)
    if os.environ.get("LSF_FALLA") or (os.environ.get("SEGUNDA_LSF_FALLA") and cuantas > 1):
        sys.exit("rclone: 500 Internal Server Error")
    carpeta = local(rutas[0])
    lineas = []
    if not os.environ.get("LSF_VACIA") and carpeta.is_dir():
        for archivo in sorted(a for a in carpeta.iterdir() if a.is_file()):
            campos = opciones.get("--format", "p")
            separador = opciones.get("--separator", ";")
            momento = archivo.stat().st_mtime
            con_nombre = re.match(r"(\d{4}-\d\d-\d\dT\d{6})Z", archivo.name)
            if "--use-server-modtime" not in opciones and con_nombre:
                leido = datetime.strptime(con_nombre[1], "%Y-%m-%dT%H%M%S").replace(tzinfo=UTC)
                momento = leido.timestamp()
            if opciones.get("--time-format") == "unix":
                hora = str(int(momento))
            else:
                hora = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(momento))
            valores = {
                "t": hora,
                "s": str(archivo.stat().st_size),
                "p": archivo.name,
            }
            lineas.append(separador.join(valores[c] for c in campos))
    if os.environ.get("LSF_A_MEDIAS"):
        print("\n".join(lineas[: int(os.environ["LSF_A_MEDIAS"])]))
        sys.exit("rclone: connection reset by peer")
    if os.environ.get("LSF_SIN_LAS_PRIMERAS"):
        print("\n".join(lineas[int(os.environ["LSF_SIN_LAS_PRIMERAS"]) :]))
        sys.exit("rclone: connection reset by peer")
    for linea in lineas:
        print(linea)
elif orden == "deletefile":
    archivo = local(rutas[0])
    if os.environ.get("BORRADO_FALLA") == archivo.name:
        sys.exit("rclone: 500 Internal Server Error")
    if os.environ.get("OTRO_BORRA_ANTES"):
        archivo.unlink(missing_ok=True)
    if not archivo.exists():
        print("rclone: object not found", file=sys.stderr)
        sys.exit(4)
    archivo.unlink()
else:
    sys.exit(f"rclone de mentira: orden desconocida {orden}")
"""


def preparar(tmp_path: Path) -> dict[str, str]:
    """El entorno con el que corre el guion: sustitutos en el PATH y un «bucket» vacío."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    for nombre, cuerpo in (
        ("pg_dump", STUB_PG_DUMP),
        ("age", STUB_AGE),
        ("date", STUB_DATE),
        ("timeout", STUB_TIMEOUT),
        ("rclone", f"#!{sys.executable}\n{STUB_RCLONE}"),
    ):
        stub = bin_dir / nombre
        stub.write_text(cuerpo, encoding="utf-8")
        stub.chmod(0o755)
    (tmp_path / "bucket").mkdir()
    return {
        **ENTORNO_BASE,
        "PATH": f"{bin_dir}:{os.environ['PATH']}",
        "REGISTRO": str(tmp_path / "registro.txt"),
        "ENTORNO_VISTO": str(tmp_path / "entorno.txt"),
        "PLAZOS": str(tmp_path / "plazos.txt"),
        "BUCKET": str(tmp_path / "bucket"),
        "TMPDIR": str(tmp_path),
        "RESPALDAR": str(RESPALDAR),
    }


def a_las(entorno: dict[str, str], contenedor: datetime, r2: datetime | None = None) -> dict:
    """El mismo entorno con los dos relojes puestos; sin `r2`, los dos van igual."""
    return {
        **entorno,
        "RELOJ_CONTENEDOR": str(int(contenedor.timestamp())),
        "RELOJ_R2": str(int((r2 or contenedor).timestamp())),
    }


def correr(entorno: dict[str, str], guion: Path = RESPALDAR) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["sh", str(guion)], env=entorno, capture_output=True, text=True, timeout=60, check=False
    )


def registro(entorno: dict[str, str]) -> list[str]:
    ruta = Path(entorno["REGISTRO"])
    return ruta.read_text(encoding="utf-8").splitlines() if ruta.exists() else []


def carpeta(entorno: dict[str, str]) -> Path:
    return Path(entorno["BUCKET"]) / "carta-privado" / "respaldos" / entorno["ENTORNO"]


def nombre(momento: datetime) -> str:
    return momento.astimezone(UTC).strftime("%Y-%m-%dT%H%M%SZ") + ".dump.age"


def guardados(entorno: dict[str, str]) -> set[str]:
    return {a.name for a in carpeta(entorno).iterdir() if a.is_file()}


def sembrar(
    entorno: dict[str, str],
    archivo: str | datetime,
    subido: datetime | None = None,
    contenido: bytes = b"age-encryption.org/v1\nviejo",
) -> str:
    """Deja un objeto en el bucket, sellado por R2 a las `subido` (por omisión, 15 s después de la
    hora de su nombre: lo que tarda en llegar)."""
    if isinstance(archivo, datetime):
        subido = subido or archivo + timedelta(seconds=15)
        archivo = nombre(archivo)
    assert subido is not None, "con un nombre suelto hay que decir cuándo llegó"
    ruta = carpeta(entorno) / archivo
    ruta.parent.mkdir(parents=True, exist_ok=True)
    ruta.write_bytes(contenido)
    os.utime(ruta, (subido.timestamp(), subido.timestamp()))
    return archivo
