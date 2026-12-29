"""Ayudantes de las pruebas del rollback (T-3.22, T-4.62): `deploy/rollback/<etiqueta>.sql`.

Railway vuelve al código de una etiqueta y deja la base como está. Estas pruebas corren **el código
de esa etiqueta** en otro proceso contra el esquema de hoy:

- `codigo_de` saca `app/` de la etiqueta con `git archive`, después de comprobar que apunta al
  commit que se publicó (una etiqueta se puede mover).
- `servidor` levanta su uvicorn de verdad (o el de hoy, con `raiz=RAIZ`) sobre una base, y
  `Telefono` es un comensal que le habla por HTTP con su cookie, como el navegador.
- `correr_sql` pega el archivo tal cual, en su propia conexión, como lo haría Calvin.

Qué estados admite cada etiqueta no se escribe a mano: se lee de los CHECK de la última migración
que conoce (`Etiqueta.migracion`), en la misma base antes de subirla a `head`.
"""

from __future__ import annotations

import contextlib
import os
import re
import signal
import socket
import subprocess
import sys
import time
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from app.core.config import settings
from app.core.seguridad import COOKIE_INVITADO, Invitado, emitir_token_invitado
from tests.bd_pruebas import RAIZ
from tests.sitios_pruebas import VARIABLES_DE_LOS_SITIOS, poner_host


@dataclass(frozen=True)
class Etiqueta:
    """Una versión publicada a la que Calvin puede volver."""

    nombre: str
    commit: str  # el que se publicó: el mismo que comprueban la CI y el hook de sesión
    migracion: str  # la última que conoce
    publicada: bool = True  # todavía sin etiqueta: se busca por su commit

    @property
    def archivo(self) -> Path:
        return RAIZ / "deploy" / "rollback" / f"{self.nombre}.sql"


V010 = Etiqueta(
    "v0.1.0", "e80a39d882bd057c412bd838130e2b3c6fbfd298", "0003_personal_sesiones_desde"
)
V020 = Etiqueta("v0.2.0", "cf12d50be36fa42a5a607c0669bac1c4377067af", "0004_ciclo_de_la_mesa")
# Lo que había en `master` el 29 de diciembre de 2026. **Al publicarse la v0.3.0 se cambia por el commit de su
# etiqueta**, aquí, en `ci.yml` y en el hook de sesión, y se quita `publicada`. No tiene archivo en
# `deploy/rollback/`: nada de lo que trae la versión siguiente lo necesita (T-4.116).
V030 = Etiqueta(
    "v0.3.0",
    "4b1c1c4afc2846d745cbe0eb9138b6614d7aaf3d",
    "0022_avisos_del_personal",
    publicada=False,
)


# ---------------------------------------------------------------------------
# Lectura del catálogo y de las filas
# ---------------------------------------------------------------------------


async def checks(conexion: AsyncConnection) -> dict[tuple[str, str], str]:
    """(tabla, restricción) → expresión del CHECK, tal como la guarda PostgreSQL."""
    filas = (
        await conexion.execute(
            text(
                "SELECT conrelid::regclass::text, conname, pg_get_constraintdef(oid) "
                "FROM pg_constraint WHERE contype = 'c' "
                "AND connamespace = 'public'::regnamespace"
            )
        )
    ).all()
    salida = {}
    for tabla, nombre, definicion in filas:
        expresion = re.fullmatch(r"CHECK \((.*)\)( NOT VALID)?", definicion, re.DOTALL)
        assert expresion, definicion
        salida[(tabla, nombre)] = expresion.group(1)
    return salida


def valores(expresion: str) -> set[str]:
    """Los literales de una lista `estado IN (...)` (PostgreSQL la guarda como `= ANY (ARRAY[...])`)."""
    return set(re.findall(r"'([^']*)'::", expresion))


async def enumerados(conexion: AsyncConnection) -> dict[str, list[str]]:
    filas = (
        await conexion.execute(
            text(
                "SELECT t.typname, e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid "
                "ORDER BY t.typname, e.enumsortorder"
            )
        )
    ).all()
    salida: dict[str, list[str]] = {}
    for tipo, valor in filas:
        salida.setdefault(tipo, []).append(valor)
    return salida


async def estados(conexion: AsyncConnection, tabla: str) -> dict[Any, str]:
    filas = (await conexion.execute(text(f"SELECT id, estado FROM {tabla}"))).all()
    return {fila[0]: fila[1] for fila in filas}


async def foto(
    conexion: AsyncConnection, tablas: tuple[str, ...] = ("sesion_grupal", "miembro_sesion")
) -> set[tuple[str, ...]]:
    """Cada fila de las tablas con su `xmin`: si el SQL reescribe una fila, cambia."""
    filas: set[tuple[str, ...]] = set()
    for tabla in tablas:
        consulta = f"SELECT '{tabla}', to_jsonb(t)::text, xmin::text FROM {tabla} t"
        filas |= {tuple(f) for f in (await conexion.execute(text(consulta))).all()}
    return filas


async def insertar(conexion: AsyncConnection, sql: str, **p: object) -> Any:
    return (await conexion.execute(text(sql + " RETURNING id"), p)).scalar_one()


async def correr_sql(motor: AsyncEngine, etiqueta: Etiqueta) -> dict[str, int]:
    """El archivo tal cual, en su propia conexión y transacción, como lo pegaría Calvin."""
    sql = etiqueta.archivo.read_text(encoding="utf-8")
    async with motor.begin() as conexion:
        fila = (await conexion.exec_driver_sql(sql)).mappings().one()
    return {clave: int(valor) for clave, valor in fila.items()}


# ---------------------------------------------------------------------------
# El código de la etiqueta, en otro proceso
# ---------------------------------------------------------------------------


def codigo_de(etiqueta: Etiqueta, destino: Path) -> Path:
    """Extrae `app/` de la etiqueta (sin red: la etiqueta ya debe estar en el clon)."""
    nombre = etiqueta.nombre if etiqueta.publicada else etiqueta.commit
    commit = subprocess.run(
        ["git", "rev-parse", "--verify", "--quiet", f"{nombre}^{{commit}}"],
        cwd=RAIZ,
        capture_output=True,
        text=True,
    ).stdout.strip()
    if not commit:
        traer = f"tag {nombre}" if etiqueta.publicada else f"--depth=1 {nombre}"
        orden = f"git fetch --no-tags origin {traer}"
        pytest.fail(
            f"Falta {etiqueta.nombre} en el clon: `{orden}`. La CI y el hook de sesión la traen.",
            pytrace=False,
        )
    assert commit == etiqueta.commit, f"{etiqueta.nombre} no apunta al commit que se publicó"
    archivo = subprocess.run(
        ["git", "archive", "--format=tar", etiqueta.commit, "app"],
        cwd=RAIZ,
        capture_output=True,
        check=True,
    ).stdout
    destino.mkdir()
    subprocess.run(["tar", "-x", "-C", str(destino)], input=archivo, check=True)
    return destino


def _puerto_libre() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


@contextlib.contextmanager
def servidor(
    raiz: Path,
    url_bd: str,
    registro: Path,
    *,
    dueno: UUID | None = None,
    cuentas: bool = False,
) -> Iterator[httpx.Client]:
    """El uvicorn del código de `raiz` sobre `url_bd`, con su arranque y sus trabajos de fondo.
    Regresa un cliente sin cookies (cada `Telefono` lleva la suya). Con `dueno`, `/admin` lo da por
    identificado: la única pieza sustituida es la llamada a Firebase. Con `cuentas` (desde la `v0.3.0`), el
    token de cada petición a `/admin` es el `firebase_uid` de quien llama, que acaba de entrar. El registro queda en `registro`."""
    puerto = _puerto_libre()
    entorno = {
        **os.environ,
        "PYTHONPATH": str(raiz),
        "DATABASE_URL": url_bd,
        "ENTORNO": "pruebas",
        "SECRET_KEY": settings.SECRET_KEY,  # los dos códigos firman con la misma, como en Railway
        "FRONTEND_DIST": "/nonexistente",
        # También a la versión vieja: en Railway `DOMINIO_PANEL` sigue puesta después del Rollback.
        **VARIABLES_DE_LOS_SITIOS,
    }

    def por_su_direccion(peticion: httpx.Request) -> None:
        poner_host(peticion.headers, peticion.url.path)

    orden = [
        sys.executable,
        "-c",
        _ARRANQUE,
        str(raiz),
        str(puerto),
        "cuentas" if cuentas else str(dueno or ""),
    ]
    with registro.open("ab") as salida:
        # `cwd` fuera del repositorio: ninguna de las dos versiones lee el `.env` de quien prueba.
        proceso = subprocess.Popen(
            orden, cwd=registro.parent, env=entorno, stdout=salida, stderr=salida
        )
        try:
            with httpx.Client(
                base_url=f"http://127.0.0.1:{puerto}",
                timeout=20,
                event_hooks={"request": [por_su_direccion]},
            ) as cliente:
                limite = time.monotonic() + 40
                while True:
                    assert proceso.poll() is None, registro.read_text(encoding="utf-8")
                    assert time.monotonic() < limite, registro.read_text(encoding="utf-8")
                    with contextlib.suppress(httpx.HTTPError):
                        if cliente.get("/ready", timeout=2).status_code == 200:
                            break
                    time.sleep(0.1)
                yield cliente
        finally:
            if proceso.poll() is None:
                proceso.send_signal(signal.SIGTERM)
                try:
                    proceso.wait(15)
                except subprocess.TimeoutExpired:
                    proceso.kill()
                    proceso.wait(5)


# Comprueba que corre el código de la copia y no el de hoy antes de atender nada.
_ARRANQUE = """
import sys
from datetime import UTC, datetime
from pathlib import Path

import app
import uvicorn

raiz, puerto, dueno = Path(sys.argv[1]).resolve(), int(sys.argv[2]), sys.argv[3]
assert Path(app.__file__).resolve().is_relative_to(raiz), app.__file__

from fastapi import Depends
from app.api.admin.dependencias import operador_actual
from app.core.firebase import IdentidadFirebase, obtener_verificador
from app.db.models import Usuario
from app.db import get_db_session
from app.main import app as aplicacion


class PorSuToken:
    async def verificar(self, token):
        ahora = datetime.now(UTC)
        return IdentidadFirebase(uid=token, proveedor="google", entro_en=ahora)


async def el_dueno(sesion=Depends(get_db_session)):
    return await sesion.get(Usuario, dueno)


if dueno == "cuentas":
    aplicacion.dependency_overrides[obtener_verificador] = PorSuToken
elif dueno:
    aplicacion.dependency_overrides[operador_actual] = el_dueno
uvicorn.run(aplicacion, host="127.0.0.1", port=puerto, access_log=False,
            timeout_graceful_shutdown=3)
"""


@dataclass
class Telefono:
    """Un comensal con su navegador: guarda la cookie que le dan y la manda en cada petición."""

    api: httpx.Client
    cookie: str | None = None
    sesion_id: str | None = None

    @classmethod
    def de(cls, api: httpx.Client, invitado: Invitado) -> Telefono:
        """El teléfono de quien ya estaba en la mesa: su cookie la firmó el código de hoy."""
        return cls(api, emitir_token_invitado(invitado), str(invitado.sesion_id))

    def pedir(self, metodo: str, ruta: str, cuerpo: Any = None, **cabeceras: str) -> httpx.Response:
        if self.cookie is not None:
            cabeceras["cookie"] = f"{COOKIE_INVITADO}={self.cookie}"
        nombres = {k.replace("_", "-"): v for k, v in cabeceras.items()}
        r = self.api.request(metodo, f"/api/v1/p{ruta}", json=cuerpo, headers=nombres)
        for puesta in r.headers.get_list("set-cookie"):
            nombre, _, resto = puesta.partition("=")
            if nombre == COOKIE_INVITADO:
                self.cookie = resto.partition(";")[0]
        self.api.cookies.clear()
        assert r.status_code < 500, f"{metodo} {ruta}: {r.status_code} {r.text}"
        return r

    def entrar(self, codigo: str, **mas: Any) -> httpx.Response:
        r = self.pedir("POST", "/sesion/entrar", {"codigo_mesa": codigo, **mas})
        if r.status_code == 200:
            self.sesion_id = r.json()["sesion"]["id"]
        return r


def codigo(r: httpx.Response) -> tuple[int, str]:
    """(HTTP, código del error), o (HTTP, "") si salió bien."""
    if r.is_success:
        return r.status_code, ""
    return r.status_code, str(r.json()["error"]["codigo"])
