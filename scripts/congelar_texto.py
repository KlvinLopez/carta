"""Congela una versión de un texto legal (ADR-027 §5): copia `docs/legal/<texto>.md` a
`docs/legal/versiones/<texto>/<n>.md` y la anota en `versiones/indice.json`.

    uv run python scripts/congelar_texto.py --texto terminos --desde 2027-02-08 \
        --motivo cambio --que-cambia "…"

**Congelar no publica**: eso es el PR que lo lleva a producción, con el interruptor encendido.
Se niega, sin escribir nada, si el texto no se puede leer entero, si con él no se arma alguna página,
aviso corto o correo (dice qué le falta: «## Anexo 2.», «Asunto:»…), si no dice el número con que se
congela («Versión 2.», en su segundo renglón) o si rompe una regla (30 días de anticipación, números
seguidos…). Nunca reescribe una versión ya congelada.

Sale con 0 si la congeló y con 2 si algo no vale.
"""

from __future__ import annotations

import argparse
import sys
from collections.abc import Sequence
from dataclasses import replace
from datetime import date
from pathlib import Path

from app.core import versiones_legales as v
from app.core.markdown_legal import ErrorTexto
from app.core.textos_legales import RAIZ_LEGAL, Biblioteca, Documento, comprobar_ese_dia

# Sólo para leer el texto de punta a punta: lo que llena los huecos de Carta.
_DATOS_DE_MUESTRA = {
    "NOMBRE DEL RESPONSABLE": "-",
    "DOMICILIO": "-",
    "CIUDAD Y ESTADO": "-",
}


def congelar(
    carpeta: Path,
    *,
    texto: str,
    desde: date,
    motivo: str,
    anunciada_el: date,
    que_cambia: str | None = None,
    urgente: str | None = None,
    pide_aceptar: bool = False,
) -> v.Version:
    """La versión nueva, ya escrita en `carpeta`. Con algo que no vale, `ErrorTexto` y nada
    escrito."""
    indice = carpeta / v.CARPETA_DE_VERSIONES / v.INDICE
    anteriores = v.leer_indice(indice.read_text(encoding="utf-8"))
    contenido = (carpeta / f"{texto}.md").read_bytes()
    numero = len(v.de(anteriores, texto)) + 1
    nueva = v.Version(
        texto=texto,
        version=numero,
        desde=desde,
        anunciada_el=anunciada_el,
        huella=v.huella(contenido),
        motivo=motivo,
        urgente=urgente or None,
        # La primera de los términos siempre se acepta (ADR-027 §6).
        pide_aceptar=pide_aceptar or (texto == v.TERMINOS and numero == 1),
        que_cambia=que_cambia or None,
    )
    escrito = contenido.decode("utf-8")
    if mal := v.version_mal_escrita(texto, numero, escrito):
        raise ErrorTexto(f"{texto}.md: {mal}. Corrígelo ahí y vuelve a congelar")
    documento = Documento(texto, numero, desde, escrito)
    comprobar_ese_dia(Biblioteca(carpeta), documento, desde, _DATOS_DE_MUESTRA)
    archivo = carpeta / nueva.archivo
    archivo.parent.mkdir(parents=True, exist_ok=True)
    try:
        with archivo.open("xb") as salida:  # nunca sobre una que ya existe
            salida.write(contenido)
    except FileExistsError:
        raise ErrorTexto(f"{nueva.archivo} ya existe: una versión congelada no cambia") from None
    todas = (*anteriores, nueva)
    if problemas := v.problemas(todas, carpeta):
        archivo.unlink()  # el que se acaba de crear
        raise ErrorTexto("; ".join(problemas))
    indice.write_text(v.escribir_indice(todas), encoding="utf-8")
    return replace(nueva)


def _fecha(valor: str) -> date:
    try:
        return date.fromisoformat(valor)
    except ValueError:
        raise argparse.ArgumentTypeError("la fecha va como AAAA-MM-DD") from None


def main(argumentos: Sequence[str] | None = None, *, carpeta: Path = RAIZ_LEGAL) -> int:
    analizador = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    analizador.add_argument("--texto", required=True, choices=v.TEXTOS)
    analizador.add_argument("--desde", required=True, type=_fecha, help="primer día que vale")
    analizador.add_argument("--motivo", required=True, choices=v.MOTIVOS)
    analizador.add_argument("--anunciada-el", type=_fecha, default=None, help="por omisión, hoy")
    analizador.add_argument("--que-cambia", help="obligatorio desde la versión 2")
    analizador.add_argument("--urgente", help="por qué un cambio de proveedor no puede avisarse")
    analizador.add_argument("--pide-aceptar", action="store_true", help="sólo los términos")
    a = analizador.parse_args(argumentos)
    try:
        nueva = congelar(
            carpeta,
            texto=a.texto,
            desde=a.desde,
            motivo=a.motivo,
            anunciada_el=a.anunciada_el or v.hoy(),
            que_cambia=a.que_cambia,
            urgente=a.urgente,
            pide_aceptar=a.pide_aceptar,
        )
    except (ErrorTexto, OSError, UnicodeError) as error:
        print(f"No se congeló: {error}", file=sys.stderr)
        return 2
    print(f"Congelada {nueva.texto} {nueva.version}, vale desde {nueva.desde.isoformat()}.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
