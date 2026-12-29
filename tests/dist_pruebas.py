"""Un `frontend/dist` mínimo para las pruebas que sirven la PWA (T-0.6).

Las pruebas no construyen el frontend: arman este dist en `tmp_path`, apuntan
`settings.FRONTEND_DIST` ahí y crean la aplicación con `create_app()`. Tiene la misma forma
que deja `vite build`: `index.html` (la carta) y `panel.html` (el panel del dueño), cada uno con
su `<div id="app">` y su marca, `assets/` y `panel-assets/` con nombres con hash, `fonts/`, `sw.js`,
`manifest.webmanifest`, un ícono y `compartir.png` en la raíz; y «Carta Avisos»: `avisos.html` y, en `admin/avisos/`,
su worker y su manifiesto (T-4.60).
"""

from __future__ import annotations

from pathlib import Path

INDEX_HTML = '<!doctype html><html lang="es"><body><div id="app"></div></body></html>'
MARCA_PANEL = 'data-entrada="panel"'
PANEL_HTML = (
    f'<!doctype html><html lang="es"><body {MARCA_PANEL}><div id="app"></div></body></html>'
)
SW = "self.addEventListener('install', () => {});\n"
JS = "export const area = 'comensal';\n"
CSS = "body{background:#FEF9F1}\n"
FUENTE = b"wOF2" + bytes(16)
MANIFEST = '{"name": "Carta", "start_url": "/"}'
SVG = '<svg xmlns="http://www.w3.org/2000/svg"></svg>'
PNG = b"\x89PNG\r\n\x1a\n" + bytes(16)

MARCA_AVISOS = 'data-entrada="avisos"'
AVISOS_HTML = (
    f'<!doctype html><html lang="es"><body {MARCA_AVISOS}><div id="app"></div></body></html>'
)
SW_AVISOS = "(function () {})(); // avisos\n"
MANIFEST_AVISOS = '{"name": "Carta Avisos", "scope": "/admin/avisos/"}'

ASSET_JS = "assets/Area-a1b2c3d4.js"
ASSET_CSS = "assets/index-e5f6a7b8.css"
PANEL_JS = "panel-assets/panel-c9d0e1f2.js"
FUENTE_WOFF2 = "fonts/DMSans-variable-latin.woff2"


def construir_dist(raiz: Path) -> Path:
    (raiz / "assets").mkdir(parents=True)
    (raiz / "panel-assets").mkdir()
    (raiz / "fonts").mkdir()
    (raiz / "index.html").write_text(INDEX_HTML, encoding="utf-8")
    (raiz / "panel.html").write_text(PANEL_HTML, encoding="utf-8")
    (raiz / "sw.js").write_text(SW, encoding="utf-8")
    (raiz / ASSET_JS).write_text(JS, encoding="utf-8")
    (raiz / ASSET_CSS).write_text(CSS, encoding="utf-8")
    (raiz / PANEL_JS).write_text(JS, encoding="utf-8")
    (raiz / FUENTE_WOFF2).write_bytes(FUENTE)
    (raiz / "manifest.webmanifest").write_text(MANIFEST, encoding="utf-8")
    (raiz / "icono.svg").write_text(SVG, encoding="utf-8")
    (raiz / "compartir.png").write_bytes(PNG)
    (raiz / "admin" / "avisos").mkdir(parents=True)
    (raiz / "avisos.html").write_text(AVISOS_HTML, encoding="utf-8")
    (raiz / "admin" / "avisos" / "sw.js").write_text(SW_AVISOS, encoding="utf-8")
    (raiz / "admin" / "avisos" / "app.webmanifest").write_text(MANIFEST_AVISOS, encoding="utf-8")
    return raiz
