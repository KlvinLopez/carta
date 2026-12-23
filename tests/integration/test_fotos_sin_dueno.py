"""T-4.44, punto 7: `scripts/fotos_sin_dueno.py` cuenta y no borra, ni tiene con qué."""

from __future__ import annotations

import ast
import os
import re
import subprocess
import sys
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import uuid4

import boto3
import pytest
from moto.server import ThreadedMotoServer
from pydantic import SecretStr
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from app.core.config import settings
from app.db.models import FotoPorBorrar, Platillo, Restaurante
from app.services.fotos_sin_uso import Archivo, Uso
from scripts import fotos_sin_dueno
from scripts.fotos_sin_dueno import Libro, Objeto, cliente_que_solo_lista, contar, escribir
from tests.bd_pruebas import RAIZ
from tests.comanda_pruebas import borrar_restaurante

GUION = RAIZ / "scripts" / "fotos_sin_dueno.py"
AHORA = datetime(2026, 12, 23, 18, 0, tzinfo=UTC)
RID = uuid4()


def _var(nombre: str) -> Archivo:
    return Archivo("publico", f"platillos/{RID}/{nombre}.webp")


def _ori(nombre: str) -> Archivo:
    return Archivo("privado", f"originales/{RID}/p/{nombre}.jpg")


def _libro(nombra: set[Archivo], pendientes: set[Archivo]) -> Libro:
    return Libro(Uso({RID: "\n".join(a.clave for a in nombra)}, ""), frozenset(pendientes))


def _objeto(archivo: Archivo, megas: float, dias: float = 1) -> Objeto:
    return Objeto(archivo, int(megas * 1_000_000), AHORA - timedelta(days=dias))


def test_la_cuenta_entera(monkeypatch: pytest.MonkeyPatch) -> None:
    """La base se lee antes y después de la lista: lo que cambió mientras tanto (`…-mientras`) no
    cuenta ni como sin dueño ni como perdido."""
    monkeypatch.setattr(settings, "ENTORNO", "staging")
    objetos = [
        _objeto(_var("usada"), 0.1),
        _objeto(_ori("usada"), 3),
        _objeto(_var("espera"), 0.2),
        _objeto(_var("huerfana"), 0.3, dias=40),
        _objeto(_ori("huerfana"), 5, dias=40),
        _objeto(_ori("reciente"), 4, dias=2),
        _objeto(_var("se-quito-mientras"), 0.4),
        _objeto(_var("se-borro-mientras"), 0.4),
        _objeto(_var("en-los-dos"), 0.5),
    ]
    antes = _libro(
        {
            _var("usada"),
            _ori("usada"),
            _var("perdida"),
            _var("se-quito-mientras"),
            _var("se-quito-y-ya-no-estaba"),
        },
        {_var("espera"), _var("en-los-dos"), _var("se-borro-mientras")},
    )
    despues = _libro(
        {
            _var("usada"),
            _ori("usada"),
            _var("perdida"),
            _var("subida-mientras"),
            _var("en-los-dos"),
        },
        {_var("espera"), _var("en-los-dos")},
    )
    assert (
        escribir(objetos, antes, despues, AHORA)
        == """\
# Fotos en el almacén de staging, 2026-12-23 18:00 UTC

| Archivos | Variantes (público) | Originales (privado) | Los dos |
|---|---|---|---|
| En uso: los nombra un platillo o un logo | 2 · 0.6 MB | 1 · 3.0 MB | 3 · 3.6 MB |
| Esperan sus 35 días para borrarse | 1 · 0.2 MB | 0 · 0.0 MB | 1 · 0.2 MB |
| **Sin dueño: nadie los nombra ni los espera** | 1 · 0.3 MB | 2 · 9.0 MB | 3 · 9.3 MB |
| — de ellos, guardados hace más de 35 días | 1 · 0.3 MB | 1 · 5.0 MB | 2 · 5.3 MB |
| Todos | 6 · 1.9 MB | 3 · 12.0 MB | 9 · 13.9 MB |

**Faltan 1:** un platillo o un logo los nombra y no están.

Sólo es una cuenta: no se borró nada.
"""
    )


@pytest.fixture
def r2(monkeypatch: pytest.MonkeyPatch) -> Iterator[Any]:
    """Un S3 en 127.0.0.1 en los `Settings`, con el cliente que sí puede escribir en él."""
    servidor = ThreadedMotoServer(ip_address="127.0.0.1", port=0, verbose=False)
    servidor.start()
    host, puerto = servidor.get_host_and_port()
    admin = boto3.client(
        "s3",
        endpoint_url=f"http://{host}:{puerto}",
        aws_access_key_id="prueba",
        aws_secret_access_key="prueba",
        region_name="us-east-1",
    )
    for nombre, valor in {
        "R2_ENDPOINT": f"http://{host}:{puerto}",
        "R2_ACCESS_KEY_ID": "prueba",
        "R2_SECRET_ACCESS_KEY": SecretStr("prueba"),
        "R2_BUCKET_PUBLICO": "cuenta-publico",
        "R2_BUCKET_PRIVADO": "cuenta-privado",
        "R2_URL_PUBLICA": "https://fotos.pruebas",
    }.items():
        monkeypatch.setattr(settings, nombre, valor)
    for bucket in ("cuenta-publico", "cuenta-privado"):
        admin.create_bucket(Bucket=bucket)
    try:
        yield admin
    finally:
        servidor.stop()


async def test_contra_r2_y_la_base(
    r2: Any, motor_pruebas: AsyncEngine, url_bd: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Con más de una página, y sin contar los respaldos ni los PDF del bucket privado. El logo es de
    otro restaurante y su dirección no es la que da Carta."""
    monkeypatch.setattr(settings, "DATABASE_URL", url_bd)
    monkeypatch.setattr(fotos_sin_dueno, "PLAZO", timedelta(0))
    fabrica = async_sessionmaker(motor_pruebas, expire_on_commit=False)
    async with fabrica() as s:
        restaurante, otro = (
            Restaurante(nombre="Cuenta", slug=f"cuenta-{uuid4().hex[:12]}") for _ in range(2)
        )
        s.add_all([restaurante, otro])
        await s.flush()
        rid = restaurante.id
        s.add(
            Platillo(
                restaurante_id=rid,
                nombre="Pastor",
                precio=50,
                activo=False,  # también las de un platillo de baja tienen dueño
                foto_url=f"https://otro.dominio/platillos/{rid}/usada.webp",
                foto_original_url=f"originales/{rid}/p/usada.jpg",
            )
        )
        s.add(
            FotoPorBorrar(
                bucket="publico", clave=f"platillos/{rid}/espera.webp", restaurante_id=rid
            )
        )
        logo = "a" * 32 + "-400x300"
        otro.logo_url = f"https://img.pruebas/platillos%2F{rid}%2F{'a' * 32}%2D400x300.webp?v=2"
        await s.commit()
    try:
        for nombre in ("usada", "espera", logo, *(f"suelta-{n}" for n in range(1001))):
            r2.put_object(
                Bucket="cuenta-publico", Key=f"platillos/{rid}/{nombre}.webp", Body=b"x" * 1000
            )
        for clave in (
            f"originales/{rid}/p/usada.jpg",
            f"originales/{rid}/p/suelta.jpg",
            "respaldos/produccion/2026-12-23.dump.age",
            f"importaciones/{rid}/a.pdf",
        ):
            r2.put_object(Bucket="cuenta-privado", Key=clave, Body=b"x" * 1_000_000)
        salida = await contar()
    finally:
        await borrar_restaurante(fabrica, rid)
        await borrar_restaurante(fabrica, otro.id)
    renglones = [r for r in salida.splitlines() if r.startswith("| ")][1:]
    assert renglones == [
        "| En uso: los nombra un platillo o un logo | 2 · 0.0 MB | 1 · 1.0 MB | 3 · 1.0 MB |",
        "| Esperan sus 35 días para borrarse | 1 · 0.0 MB | 0 · 0.0 MB | 1 · 0.0 MB |",
        "| **Sin dueño: nadie los nombra ni los espera** | 1,001 · 1.0 MB | 1 · 1.0 MB "
        "| 1,002 · 2.0 MB |",
        "| — de ellos, guardados hace más de 35 días | 1,001 · 1.0 MB | 1 · 1.0 MB "
        "| 1,002 · 2.0 MB |",
        "| Todos | 1,004 · 1.0 MB | 2 · 2.0 MB | 1,006 · 3.0 MB |",
    ]
    assert "Faltan" not in salida and str(rid) not in salida and "https://" not in salida
    assert r2.list_objects_v2(Bucket="cuenta-privado")["KeyCount"] == 4  # todo sigue ahí


def test_su_cliente_de_r2_no_puede_hacer_otra_cosa_que_listar(r2: Any) -> None:
    r2.create_bucket(Bucket="cuenta-solo-lista")  # moto guarda lo suyo de una prueba a otra
    uno = {"Bucket": "cuenta-solo-lista", "Key": "platillos/a.webp"}
    r2.put_object(**uno, Body=b"x")
    cliente = cliente_que_solo_lista()
    for intento in (
        lambda: cliente.delete_object(**uno),
        lambda: cliente.delete_objects(Bucket=uno["Bucket"], Delete={"Objects": []}),
        lambda: cliente.put_object(**uno, Body=b""),
        lambda: cliente.get_object(**uno),
        lambda: cliente.delete_bucket(Bucket=uno["Bucket"]),
    ):
        with pytest.raises(PermissionError, match="sólo lista"):
            intento()
    assert cliente.list_objects_v2(Bucket=uno["Bucket"])["KeyCount"] == 1


async def test_su_conexion_a_la_base_no_puede_escribir(
    url_bd: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "DATABASE_URL", url_bd)
    real = fotos_sin_dueno.create_async_engine
    motores = []

    def espia(*a: Any, **k: Any) -> AsyncEngine:
        motores.append(real(*a, **k))
        return motores[-1]

    monkeypatch.setattr(fotos_sin_dueno, "create_async_engine", espia)
    await fotos_sin_dueno.leer_libro()
    async with motores[0].connect() as c:
        with pytest.raises(DBAPIError, match="read-only"):
            await c.exec_driver_sql("DELETE FROM foto_por_borrar")
    await motores[0].dispose()


def test_en_su_codigo_no_hay_con_que_borrar() -> None:
    """Ni el almacén de la aplicación, ni el trabajo que borra, ni nada que escriba."""
    arbol = ast.parse(GUION.read_text(encoding="utf-8"))
    importa = {
        f"{n.module}.{a.name}"
        for n in ast.walk(arbol)
        if isinstance(n, ast.ImportFrom) and (n.module or "").startswith("app.")
        for a in n.names
    }
    assert importa == {
        "app.core.config.settings",
        "app.db.models.FotoPorBorrar",
        *(
            f"app.services.fotos_sin_uso.{n}"
            for n in ("CARPETAS", "PLAZO", "PLAZO_DIAS", "Archivo", "Bucket", "Uso", "leer_uso")
        ),
    }
    nombres = {
        getattr(n, "attr", getattr(n, "id", ""))
        for n in ast.walk(arbol)
        if isinstance(n, ast.Attribute | ast.Name)
    }
    assert {
        a.name
        for n in ast.walk(arbol)
        if isinstance(n, ast.ImportFrom) and n.module == "sqlalchemy"
        for a in n.names
    } == {"select"}
    prohibidos = re.compile(r"delete|put_|copy_|upload|unlink|rmtree|write_|update|commit")
    assert {n for n in nombres if prohibidos.search(n)} == set()
    assert "generate_presigned" not in GUION.read_text(encoding="utf-8")


def _correr(tmp_path: Path, url: str, **entorno: str) -> subprocess.CompletedProcess[str]:
    # Lo de R2 va vacío y no ausente: `Settings` lee `.env` para lo que falte.
    nada = dict.fromkeys(
        (
            "R2_ENDPOINT",
            "R2_ACCESS_KEY_ID",
            "R2_SECRET_ACCESS_KEY",
            "R2_BUCKET_PUBLICO",
            "R2_BUCKET_PRIVADO",
            "R2_URL_PUBLICA",
        ),
        "",
    )
    return subprocess.run(
        [sys.executable, str(GUION)],
        cwd=tmp_path,
        env={
            **os.environ,
            "ENTORNO": "pruebas",
            "DATABASE_URL": url,
            "ALMACEN_LOCAL_RUTA": str(tmp_path / "almacen"),
            **nada,
            **entorno,
        },
        capture_output=True,
        text=True,
        timeout=60,
    )


def test_corrido_a_mano_cuenta_la_carpeta_y_no_deja_nada(tmp_path: Path, url_bd: str) -> None:
    rid = uuid4()
    suelta = tmp_path / "almacen" / "publico" / "platillos" / str(rid) / "a.webp"
    suelta.parent.mkdir(parents=True)
    suelta.write_bytes(b"x" * 200_000)
    antes = sorted(tmp_path.rglob("*"))
    salida = _correr(tmp_path, url_bd)
    assert salida.returncode == 0, salida.stderr
    sin_dueno = "nadie los nombra ni los espera** | 1 · 0.2 MB | 0 · 0.0 MB | 1 · 0.2 MB |"
    assert sin_dueno in salida.stdout and str(rid) not in salida.stdout
    assert sorted(tmp_path.rglob("*")) == antes


def test_si_algo_no_responde_dice_que_y_nada_mas(tmp_path: Path, url_bd: str) -> None:
    clave = "contra" + "sena-de-mentira"
    caida = _correr(tmp_path, f"postgresql+asyncpg://carta:{clave}@127.0.0.1:9/carta_test")
    assert (caida.returncode, caida.stdout) == (1, "")
    assert re.fullmatch(r"La base no respondió \(\w+\)\.\n", caida.stderr)
    r2 = {
        "R2_ACCESS_KEY_ID": "llave",
        "R2_SECRET_ACCESS_KEY": clave,
        "R2_BUCKET_PUBLICO": "a",
        "R2_BUCKET_PRIVADO": "b",
        "R2_URL_PUBLICA": "https://fotos.pruebas",
    }
    sin_r2 = _correr(tmp_path, url_bd, R2_ENDPOINT="http://127.0.0.1:9", **r2)
    assert (sin_r2.returncode, sin_r2.stdout) == (1, "")
    assert re.fullmatch(r"El almacén no respondió \(\w+\)\.\n", sin_r2.stderr)
    mal_escrito = _correr(tmp_path, url_bd, R2_ENDPOINT="mi-cuenta.sin-esquema", **r2)
    assert (mal_escrito.returncode, mal_escrito.stdout) == (1, "")
    assert mal_escrito.stderr == "R2_ENDPOINT o DATABASE_URL no es una dirección válida.\n"
