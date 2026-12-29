"""Los textos legales publicados y con fecha, para las pruebas de la aceptación (T-4.116).

`Terminos` los publica en una carpeta propia: `docs/legal/` no se toca y los tres datos son inventados. El día
es el que diga la prueba, no el del reloj:

    textos.publicar()                                 # vale la versión 1 de todo
    textos.version(2, desde=…, pide_aceptar=True)     # la anuncia 30 días antes
    textos.hoy = date(2027, 3, 22)                    # llegó
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path

import pytest
from pydantic import SecretStr

from app.core import textos_legales, versiones_legales
from app.core.config import settings
from scripts.congelar_texto import congelar
from tests.textos_pruebas import DATOS, carpeta_legal, congelar_todo, indice, poner_numero

PRIMER_DIA = date(2027, 2, 8)


@dataclass
class TextosDePrueba:
    carpeta: Path
    _parche: pytest.MonkeyPatch
    hoy: date = PRIMER_DIA

    def encender(self) -> None:
        self._parche.setattr(settings, "LEGAL_PUBLICAR", "si")
        for variable, valor in DATOS.items():
            self._parche.setattr(settings, variable, SecretStr(valor))

    def apagar(self) -> None:
        for variable in ("LEGAL_PUBLICAR", *DATOS):
            self._parche.setattr(settings, variable, None)

    def publicar(self) -> None:
        """La versión 1 de todos los textos, desde `PRIMER_DIA`, y el interruptor encendido."""
        congelar_todo(self.carpeta, PRIMER_DIA)
        textos_legales.olvidar()
        self.encender()

    def version(self, numero: int, *, desde: date, pide_aceptar: bool = False) -> None:
        """La siguiente de los términos, con un renglón de más, anunciada 30 días antes."""
        archivo = self.carpeta / "terminos.md"
        archivo.write_text(archivo.read_text("utf-8") + f"\nRenglón de prueba {numero}.\n", "utf-8")
        poner_numero(self.carpeta, versiones_legales.TERMINOS, numero)
        nueva = congelar(
            self.carpeta,
            texto=versiones_legales.TERMINOS,
            desde=desde,
            motivo="cambio",
            anunciada_el=desde - timedelta(days=versiones_legales.DIAS_DE_AVISO),
            que_cambia="Cambia un renglón de prueba.",
            pide_aceptar=pide_aceptar,
        )
        assert nueva.version == numero
        textos_legales.olvidar()

    def huella(self, numero: int) -> str:
        suyas = versiones_legales.de(indice(self.carpeta), versiones_legales.TERMINOS)
        return suyas[numero - 1].huella


@contextmanager
def textos_de_prueba(parche: pytest.MonkeyPatch, carpeta: Path) -> Iterator[TextosDePrueba]:
    """Empieza apagado, sin importar lo que haya en el entorno."""
    textos = TextosDePrueba(carpeta_legal(carpeta), parche)
    parche.setattr(textos_legales, "RAIZ_LEGAL", textos.carpeta)

    def hoy(ahora: datetime | None = None) -> date:
        return textos.hoy

    parche.setattr(versiones_legales, "hoy", hoy)
    textos.apagar()
    textos_legales.olvidar()
    try:
        yield textos
    finally:
        textos_legales.olvidar()


def acepta(version: int | str) -> dict[str, str]:
    """La cabecera con que el panel dice qué versión enseñó."""
    return {"X-Carta-Acepto": f"terminos/{version}"}
