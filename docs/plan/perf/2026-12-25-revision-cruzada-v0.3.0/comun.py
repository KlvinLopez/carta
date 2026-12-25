"""Lo que comparten los guiones de la revisión cruzada de v0.3.0 (T-4.73).

Corren con el Python del repositorio (`uv run python <guion>`), en Linux, contra el PostgreSQL local
de `DATABASE_URL`. Cada guion crea su base (`carta_test_cruce_…`) y la deja: aquí no se borra ninguna.

- `ANTES` es el árbol de `v0.2.0` con sus propias dependencias (`preparar.sh`); `HOY`, este.
- `Api` es un uvicorn de verdad de cualquiera de los dos árboles sobre una base.
- `Dueno` y `Comensal` hablan por HTTP, con la cookie o el token que les toca.
"""

from __future__ import annotations

import asyncio
import contextlib
import itertools
import os
import re
import signal
import socket
import subprocess
import sys
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit, urlunsplit

import asyncpg
import httpx

AQUI = Path(__file__).resolve().parent
HOY = AQUI.parents[3]
TRABAJO = Path(os.environ.get("CRUCE_TRABAJO", "/tmp/carta-t473")).resolve()
ANTES = TRABAJO / "v020"
REV_ANTES = "0004_ciclo_de_la_mesa"
CARTA, PANEL = "pruebas", "panel.pruebas"
_del_panel = ("/admin", "/api/v1/admin", "/panel-assets")
_serie = itertools.count(1)


# ── La base ──────────────────────────────────────────────────────────────────────────────────


def _url_local() -> str:
    url = os.environ.get("DATABASE_URL", "")
    if urlsplit(url).hostname not in {"localhost", "127.0.0.1"}:
        raise SystemExit("DATABASE_URL tiene que ser la de PostgreSQL de esta máquina")
    return url


def llana(url: str) -> str:
    return url.replace("postgresql+asyncpg://", "postgresql://", 1)


async def _con(url: str, hacer: Any) -> Any:
    conexion = await asyncpg.connect(llana(url))
    try:
        return await hacer(conexion)
    finally:
        await conexion.close()


def filas(url: str, sql: str, *p: Any) -> list[asyncpg.Record]:
    return asyncio.run(_con(url, lambda c: c.fetch(sql, *p)))


def valor(url: str, sql: str, *p: Any) -> Any:
    return asyncio.run(_con(url, lambda c: c.fetchval(sql, *p)))


def ejecutar(url: str, sql: str, *p: Any) -> None:
    """Una sentencia, o varias en una transacción si no llevan parámetros."""
    asyncio.run(_con(url, lambda c: c.execute(sql, *p)))


def base_nueva(sufijo: str, plantilla: str = "template0") -> str:
    """Una base vacía (o copia de otra que nadie está usando). Regresa su URL de asyncpg."""
    raiz = urlsplit(_url_local())
    nombre = f"carta_test_cruce_{sufijo}_{int(time.time())}_{next(_serie)}_{os.getpid()}"
    if plantilla != "template0":
        plantilla = urlsplit(plantilla).path.strip("/")
    ejecutar(_url_local(), f'CREATE DATABASE "{nombre}" TEMPLATE "{plantilla}"')
    return urlunsplit(raiz._replace(path=f"/{nombre}"))


# ── Los dos árboles ──────────────────────────────────────────────────────────────────────────


def python_de(arbol: Path) -> str:
    """El Python con las dependencias de ese árbol."""
    if arbol == HOY:
        return sys.executable
    ruta = arbol / ".venv" / "bin" / "python"
    if not ruta.exists():
        raise SystemExit(f"falta {ruta}: corre antes preparar.sh")
    return str(ruta)


def entorno(arbol: Path, url: str, **mas: str) -> dict[str, str]:
    limpio = {k: v for k, v in os.environ.items() if k not in {"TEST_DATABASE_URL", "VIRTUAL_ENV"}}
    return {
        **limpio,
        "PYTHONPATH": f"{arbol}:{AQUI}",
        "CRUCE_ARBOL": str(arbol),
        "DATABASE_URL": url,
        "ENTORNO": "pruebas",
        "SECRET_KEY": "clave-de-guion-" + "x" * 40,  # la misma en las dos, como en Railway
        "DOMINIO": CARTA,
        "DOMINIO_PANEL": PANEL,
        "FRONTEND_DIST": "/no-existe",
        "ALMACEN_LOCAL_RUTA": str(TRABAJO / "almacen"),
        # La importación queda disponible y su llamada a la API de Claude falla en esta máquina.
        "ANTHROPIC_API_KEY": "ninguna",
        "ANTHROPIC_BASE_URL": "http://127.0.0.1:9",
        **mas,
    }


def migrar_a(url: str, revision: str = "head", arbol: Path = HOY) -> None:
    subprocess.run(
        [python_de(arbol), "-m", "alembic", "upgrade", revision],
        cwd=arbol, env=entorno(arbol, url), check=True, capture_output=True,
    )


def predespliegue(url: str, arbol: Path = HOY, **mas: str) -> tuple[int, float, str]:
    """`scripts/predespliegue.py` de ese árbol: código de salida, segundos y registro."""
    inicio = time.monotonic()
    r = subprocess.run(
        [python_de(arbol), "scripts/predespliegue.py"],
        cwd=arbol, env=entorno(arbol, url, **mas), capture_output=True, text=True,
    )
    return r.returncode, time.monotonic() - inicio, r.stdout + r.stderr


def base_de_antes(sufijo: str) -> str:
    """Una base en la última migración de `v0.2.0`, puesta por el propio código de `v0.2.0`."""
    url = base_nueva(sufijo)
    migrar_a(url, "head", ANTES)
    if (rev := valor(url, "SELECT version_num FROM alembic_version")) != REV_ANTES:
        raise SystemExit(f"la base quedó en {rev}")
    return url


# ── El servidor ──────────────────────────────────────────────────────────────────────────────


def puerto_libre() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def host_de(ruta: str) -> str:
    limpia = ruta.split("?", 1)[0]
    return PANEL if any(limpia == p or limpia.startswith(p + "/") for p in _del_panel) else CARTA


class Api:
    """Un uvicorn del árbol dado, con su arranque y sus trabajos de fondo."""

    def __init__(self, arbol: Path, url: str, *, workers: int = 1, **mas: str) -> None:
        self.arbol, self.url, self.puerto = arbol, url, puerto_libre()
        TRABAJO.mkdir(parents=True, exist_ok=True)
        self.registro = TRABAJO / f"api_{arbol.name}_{self.puerto}.log"
        orden = [
            python_de(arbol), "-m", "uvicorn", "arranque:app", "--host", "127.0.0.1",
            "--port", str(self.puerto), "--workers", str(workers), "--no-access-log",
            "--timeout-graceful-shutdown", "3",
        ]  # fmt: skip
        with self.registro.open("ab") as salida:
            self.proceso = subprocess.Popen(
                orden, cwd=TRABAJO, env=entorno(arbol, url, **mas), stdout=salida, stderr=salida,
                start_new_session=True,
            )

    @property
    def raiz(self) -> str:
        return f"http://127.0.0.1:{self.puerto}"

    def lista(self, plazo: float = 40) -> Api:
        limite = time.monotonic() + plazo
        while True:
            if self.proceso.poll() is not None or time.monotonic() > limite:
                raise SystemExit(f"no arrancó: {self.registro}\n{self.texto()[-3000:]}")
            with contextlib.suppress(httpx.HTTPError):
                if httpx.get(f"{self.raiz}/ready", timeout=2, trust_env=False).status_code == 200:
                    return self
            time.sleep(0.1)

    def texto(self) -> str:
        return self.registro.read_text(encoding="utf-8", errors="replace")

    def apagar(self) -> None:
        if self.proceso.poll() is None:
            self.proceso.send_signal(signal.SIGTERM)
            try:
                self.proceso.wait(20)
            except subprocess.TimeoutExpired:
                os.killpg(self.proceso.pid, signal.SIGKILL)  # su grupo: lo creó este guion


@contextlib.contextmanager
def api(arbol: Path, url: str, *, workers: int = 1, **mas: str) -> Iterator[Api]:
    servidor = Api(arbol, url, workers=workers, **mas)
    try:
        yield servidor.lista()
    finally:
        servidor.apagar()


# ── Quien habla con el servidor ──────────────────────────────────────────────────────────────


class Cliente:
    """Un navegador: guarda sus cookies y las manda. Sin seguir redirecciones."""

    prefijo = ""

    def __init__(self, servidor: Api, **cabeceras: str) -> None:
        self.servidor, self.cookies, self.cabeceras = servidor, {}, cabeceras
        self.http = httpx.Client(timeout=30, trust_env=False)

    def pedir(self, metodo: str, ruta: str, cuerpo: Any = None, **mas: Any) -> httpx.Response:
        completa = f"{self.prefijo}{ruta}"
        cabeceras = {"Host": host_de(completa), **self.cabeceras, **mas.pop("cabeceras", {})}
        if self.cookies:
            cabeceras["Cookie"] = "; ".join(f"{k}={v}" for k, v in self.cookies.items())
        if cuerpo is not None:
            mas["json"] = cuerpo
        r = self.http.request(metodo, self.servidor.raiz + completa, headers=cabeceras, **mas)
        for puesta in r.headers.get_list("set-cookie"):
            nombre, _, resto = puesta.partition("=")
            self.cookies[nombre] = resto.partition(";")[0]
        self.http.cookies.clear()
        return r

    def bien(self, metodo: str, ruta: str, cuerpo: Any = None, **mas: Any) -> Any:
        r = self.pedir(metodo, ruta, cuerpo, **mas)
        if not r.is_success:
            raise SystemExit(f"{metodo} {ruta}: {r.status_code} {r.text[:400]}")
        return r.json() if r.content and "json" in r.headers.get("content-type", "") else r


class Dueno(Cliente):
    prefijo = "/api/v1/admin"

    def __init__(self, servidor: Api, uid: str = "duena", *, ahora: bool = False) -> None:
        token = f"dueno:{uid}" + (":ahora" if ahora else "")
        super().__init__(servidor, Authorization=f"Bearer {token}")


class Comensal(Cliente):
    prefijo = "/api/v1/p"


class Personal(Cliente):
    prefijo = "/api/v1/op"


def codigo(r: httpx.Response) -> str:
    """`200`, o `409 LLAVE_NECESARIA`."""
    if r.is_success or r.status_code == 304:
        return str(r.status_code)
    with contextlib.suppress(Exception):
        return f"{r.status_code} {r.json()['error']['codigo']}"
    return f"{r.status_code} {r.text[:60]!r}"


# ── Un restaurante puesto por la API ─────────────────────────────────────────────────────────


def restaurante(dueno: Dueno, nombre: str, *, mesas: int = 6, platillos: int = 6) -> dict[str, Any]:
    """Restaurante, dos categorías, platillos, mesas y dos personas, con las rutas del panel (son
    las mismas en las dos versiones)."""
    r = dueno.bien("POST", "/restaurantes", {"nombre": nombre})
    rid = r["id"]
    cats = [
        dueno.bien("POST", f"/restaurantes/{rid}/categorias", {"nombre": n})["id"]
        for n in ("Tacos", "Bebidas")
    ]
    plats = [
        dueno.bien(
            "POST", f"/restaurantes/{rid}/platillos",
            {"nombre": f"Platillo {i}", "precio": f"{35 + 5 * i}.00", "categoria_id": cats[i % 2]},
        )["id"]
        for i in range(platillos)
    ]  # fmt: skip
    dueno.bien("POST", f"/restaurantes/{rid}/mesas", {"cantidad": mesas})
    lista = dueno.bien("GET", f"/restaurantes/{rid}/mesas")
    lista = lista["mesas"] if isinstance(lista, dict) else lista
    gente = [
        dueno.bien(
            "POST", f"/restaurantes/{rid}/personal", {"nombre": n, "pin": "4826", "rol": rol}
        )["id"]
        for n, rol in (("Marisol", "mesero"), ("Tomás", "capitan"))
    ]
    codigos = filas(
        dueno.servidor.url,
        "SELECT id::text, numero, codigo_publico FROM mesa WHERE restaurante_id = $1::uuid ORDER BY numero",
        rid,
    )
    return {
        "id": rid, "slug": r["slug"], "categorias": cats, "platillos": plats, "personal": gente,
        "mesas": [dict(m) for m in codigos],
    }  # fmt: skip


def pg(url: str) -> str:
    return re.sub(r"://[^@]*@", "://***@", url)


def entrar_al_piso(dueno: Dueno, local: dict[str, Any], cual: int = 0, pin: str = "4826") -> Personal:
    """Un teléfono del personal como lo hace la gente: pide su código, el dueño lo aprueba, recoge
    la credencial y entra con el PIN."""
    p = Personal(dueno.servidor)
    codigo_ = p.bien("POST", "/aparatos/codigo", {"slug": local["slug"]})["codigo"]
    dueno.bien("POST", f"/restaurantes/{local['id']}/aparatos", {"codigo": codigo_, "nombre": f"Teléfono {cual}"})
    p.bien("GET", "/aparatos/codigo")
    p.bien("POST", "/entrar", {"slug": local["slug"], "personal_id": local["personal"][cual], "pin": pin})
    return p
