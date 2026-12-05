"""Arma `index.html` de «Historia de una mesa» incrustando el JSON del generador en la plantilla. No escribe ninguna cifra: la página
las formatea en el navegador desde ese JSON y `comprobar.mjs` verifica que cada una coincida.

Uso (desde la raíz del repositorio):  python3 -I docs/informes/2026-12-05-historia-de-una-mesa/generar.py
"""

import json
from pathlib import Path

AQUI = Path(__file__).resolve().parent
DATOS = AQUI.parents[1] / "research" / "2026-12-05-historia-de-una-mesa.json"


def adelgazar(d):
    """Quita de cada columna medida su valor y su tipo (uuid y fechas sintéticas que la página no muestra); las rutas no cambian."""
    if isinstance(d, dict):
        if set(d) >= {"nombre", "tipo", "valor", "bytes"}:
            return {"nombre": d["nombre"], "bytes": d["bytes"]}
        return {k: adelgazar(v) for k, v in d.items()}
    if isinstance(d, list):
        return [adelgazar(x) for x in d]
    return d


def main():
    datos = adelgazar(json.loads(DATOS.read_text()))
    # Escapes para incrustar en <script>: `<` (cierra el script), y los separadores de línea de JS.
    texto = json.dumps(datos, ensure_ascii=False, separators=(",", ":"))
    texto = texto.replace("<", "\\u003c").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
    plantilla = (AQUI / "plantilla.html").read_text()
    if plantilla.count("/*DATOS*/null") != 1:
        raise SystemExit("La plantilla debe tener exactamente un /*DATOS*/null")
    (AQUI / "index.html").write_text(plantilla.replace("/*DATOS*/null", texto))
    print(f"index.html: {len(texto)} caracteres de datos")


main()
