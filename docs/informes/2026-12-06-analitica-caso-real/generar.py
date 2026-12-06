"""Arma `index.html` de «La analítica en un caso real» incrustando el JSON del generador en la plantilla. No escribe ninguna cifra: la
página las formatea en el navegador desde ese JSON y `comprobar.mjs` verifica que cada una coincida.

Uso (desde la raíz del repositorio):  python3 -I docs/informes/2026-12-06-analitica-caso-real/generar.py
"""

import base64
import json
from pathlib import Path

AQUI = Path(__file__).resolve().parent
DATOS = AQUI.parents[1] / "research" / "2026-12-06-analitica-caso-real.json"
FUENTES = AQUI.parents[2] / "frontend" / "public" / "fonts"  # las del proyecto (licencia OFL al lado)
LATIN = "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD"
LATIN_EXT = "U+0100-024F, U+0259, U+1E00-1EFF, U+2020, U+20A0-20AB, U+20AD-20CF, U+2113, U+2C60-2C7F, U+A720-A7FF"


def fuentes():
    """DM Sans y DM Serif Display incrustadas como data: URI, para que la página no pida nada fuera de sí misma."""
    caras = [
        ("DM Sans", "DMSans-variable-latin.woff2", "100 1000", LATIN),
        ("DM Sans", "DMSans-variable-latin-ext.woff2", "100 1000", LATIN_EXT),
        ("DM Serif Display", "DMSerifDisplay-Regular-latin.woff2", "400", LATIN),
        ("DM Serif Display", "DMSerifDisplay-Regular-latin-ext.woff2", "400", LATIN_EXT),
    ]
    reglas = []
    for familia, archivo, peso, rango in caras:
        b64 = base64.b64encode((FUENTES / archivo).read_bytes()).decode()
        reglas.append(
            f'@font-face{{font-family:"{familia}";src:url(data:font/woff2;base64,{b64}) format("woff2");font-weight:{peso};font-display:swap;unicode-range:{rango}}}'
        )
    return "\n".join(reglas)


def main():
    datos = json.loads(DATOS.read_text())
    # Escapes para incrustar en <script>: `<` (cierra el script) y los separadores de línea de JS.
    texto = json.dumps(datos, ensure_ascii=False, separators=(",", ":"))
    texto = texto.replace("<", "\\u003c").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
    plantilla = (AQUI / "plantilla.html").read_text()
    if plantilla.count("/*FUENTES*/") != 1:
        raise SystemExit("La plantilla debe tener exactamente un /*FUENTES*/")
    plantilla = plantilla.replace("/*FUENTES*/", fuentes())
    if plantilla.count("/*DATOS*/null") != 1:
        raise SystemExit("La plantilla debe tener exactamente un /*DATOS*/null")
    (AQUI / "index.html").write_text(plantilla.replace("/*DATOS*/null", texto))
    print(f"index.html: {len(texto)} caracteres de datos")


main()
