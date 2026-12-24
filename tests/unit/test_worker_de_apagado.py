"""T-4.39 · Qué hace el `/sw.js` del panel (`app/core/worker_de_apagado.js`, ADR-023 §4).

Se ejecuta con Node y un navegador de mentira que sólo apunta lo que se le pide. Que baste en uno de
verdad, con la versión anterior instalada, lo comprueba `frontend/scripts/verificar-panel.mjs`
(T-4.41); que la dirección lo entregue, `tests/integration/test_sitios.py`.
"""

from __future__ import annotations

import json
import subprocess
from typing import Any

import pytest

from app.core.estaticos import WORKER_DE_APAGADO

PANEL = "https://panel.carta.cooking"
# Como llega del correo: Firebase añade los parámetros a la dirección que pidió el panel.
ENLACE = f"{PANEL}/admin/acceso?apiKey=x&mode=signIn&oobCode=de-un-solo-uso&lang=es"

NAVEGADOR = """
const { codigo, paginas } = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
const hecho = [];
const oyentes = {};
const cliente = (url) => ({
  url,
  // La primera falla, como cuando la red se corta: las demás se recargan igual.
  navigate: (a) => (hecho.push(['recarga', a]) && a === paginas[0]
    ? Promise.reject(new TypeError('sin red')) : Promise.resolve(null)),
});
const self = {
  addEventListener: (nombre, oyente) => { oyentes[nombre] = oyente; },
  skipWaiting: async () => { hecho.push(['releva']); },
  registration: { unregister: async () => { hecho.push(['se da de baja']); return true; } },
  clients: { matchAll: async () => paginas.map(cliente) },
};
const caches = {
  keys: async () => ['con-fallo', 'menu'],
  delete: async (nombre) => {
    hecho.push(['borra', nombre]);
    if (nombre === 'con-fallo') throw new Error('disco');
    return true;
  },
};
require('node:vm').runInNewContext(codigo, { self, caches, URL });
(async () => {
  for (const nombre of ['install', 'activate']) {
    const esperas = [];
    oyentes[nombre]({ waitUntil: (promesa) => esperas.push(promesa) });
    await Promise.all(esperas);
  }
  // Una promesa rechazada que nadie recoge tumba el proceso, y con él la prueba.
  setImmediate(() => console.log(JSON.stringify(hecho)));
})();
"""


def _lo_que_hace(*paginas: str) -> list[Any]:
    """Lo que el worker le pide al navegador, en orden, con esas páginas abiertas."""
    entrada = json.dumps({"codigo": WORKER_DE_APAGADO, "paginas": paginas})
    # Sin Node esto es un error, no una prueba saltada.
    proceso = subprocess.run(
        ["node", "-e", NAVEGADOR],
        input=entrada,
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=30,
        check=False,
    )
    assert proceso.returncode == 0, proceso.stderr
    hecho: list[Any] = json.loads(proceso.stdout)
    return hecho


SE_VA = [["releva"], ["se da de baja"], ["borra", "con-fallo"], ["borra", "menu"]]


@pytest.mark.ac("AC-43.14")
def test_releva_se_da_de_baja_borra_las_copias_y_recarga_las_paginas() -> None:
    paginas = [f"{PANEL}/admin/menu?a=1#b", f"{PANEL}/admin/acceso", f"{PANEL}/admin"]
    assert _lo_que_hace(*paginas) == [*SE_VA, *(["recarga", p] for p in paginas)]


@pytest.mark.ac("AC-43.14")
def test_no_recarga_la_pagina_que_nacio_de_un_enlace_de_acceso() -> None:
    """`Client.url` es la dirección con la que nació la página, aunque el panel ya la haya limpiado
    de la barra: recargarla manda otra vez un código ya gastado y deja al dueño fuera."""
    otra = f"{PANEL}/admin/pedidos"
    assert _lo_que_hace(ENLACE, otra) == [*SE_VA, ["recarga", otra]]
    # Aunque sea la única abierta, el worker se quita: la siguiente carga ya es la de hoy.
    assert _lo_que_hace(ENLACE) == SE_VA
