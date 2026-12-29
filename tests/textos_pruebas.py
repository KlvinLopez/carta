"""Carpetas de textos legales para las pruebas (T-4.112): los de `docs/legal/`, copiados, con las
versiones que la prueba congele. Los tres datos son inventados y evidentes."""

from __future__ import annotations

import re
import shutil
from datetime import date
from pathlib import Path
from typing import Any

from app.core import textos_legales, versiones_legales
from app.core.config import Settings
from app.core.markdown_legal import Elemento
from app.core.versiones_legales import TEXTOS
from app.schemas.textos import bloques_de
from scripts.congelar_texto import congelar

DATOS = {
    "LEGAL_NOMBRE": "Persona de Prueba Zzyzx",
    "LEGAL_DOMICILIO": "Calle de Ejemplo 404, Colonia Inventada",
    "LEGAL_LUGAR": "Ciudad Ficticia, Estado Imaginario",
}


def ajustes(**cambios: Any) -> Settings:
    """`Settings` de pruebas con los textos encendidos; un valor `None` quita la variable."""
    valores: dict[str, Any] = {"ENTORNO": "pruebas", "LEGAL_PUBLICAR": "si", **DATOS, **cambios}
    return Settings(_env_file=None, **{k: v for k, v in valores.items() if v is not None})


def de_produccion(**cambios: Any) -> Settings:
    """Los mismos ajustes como se ven en producción: sólo lo que leen los textos."""
    base = ajustes(**cambios)
    return base.model_copy(update={"ENTORNO": "produccion"})


def carpeta_legal(destino: Path) -> Path:
    """Una copia de los textos publicables, sin ninguna versión. Dicen que son la 1 aunque los del
    repositorio ya vayan en otra."""
    for texto in TEXTOS:
        shutil.copy(textos_legales.RAIZ_LEGAL / f"{texto}.md", destino / f"{texto}.md")
        poner_numero(destino, texto, 1)
    versiones = destino / versiones_legales.CARPETA_DE_VERSIONES
    versiones.mkdir()
    (versiones / versiones_legales.INDICE).write_text('{"versiones": []}\n', encoding="utf-8")
    return destino


def poner_numero(carpeta: Path, texto: str, numero: int) -> None:
    """Lo que hace quien edita un texto antes de congelarlo; si no lo hace, `congelar` se niega."""
    archivo = carpeta / f"{texto}.md"
    escrito = archivo.read_bytes().decode("utf-8")
    escrito = re.sub(r"^Versión \d+\.", f"Versión {numero}.", escrito, count=1, flags=re.M)
    archivo.write_bytes(escrito.encode("utf-8"))


def congelar_todo(carpeta: Path, desde: date, *, menos: tuple[str, ...] = ()) -> None:
    for texto in TEXTOS:
        if texto not in menos:
            congelar(carpeta, texto=texto, desde=desde, motivo="primera", anunciada_el=desde)


def indice(carpeta: Path) -> tuple[versiones_legales.Version, ...]:
    ruta = carpeta / versiones_legales.CARPETA_DE_VERSIONES / versiones_legales.INDICE
    return versiones_legales.leer_indice(ruta.read_text(encoding="utf-8"))


def plano(elementos: tuple[Elemento, ...]) -> str:
    """Todo lo que se lee, en orden: un renglón por párrafo, punto de lista o celda."""
    partes: list[str] = []
    for bloque in bloques_de(elementos):
        volcado = bloque.model_dump()
        grupos = (
            volcado.get("elementos")
            or [*volcado.get("encabezado", []), *[c for f in volcado.get("filas", []) for c in f]]
            or [volcado["trozos"]]
        )
        partes += ["".join(t["texto"] for t in trozos) for trozos in grupos]
    return "\n".join(partes)
