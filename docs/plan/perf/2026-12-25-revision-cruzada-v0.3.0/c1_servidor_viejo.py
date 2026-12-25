"""Cruce 1a. El servidor de v0.2.0 sigue atendiendo mientras `predespliegue.py` migra, y después.

    uv run python c1_servidor_viejo.py recorridos
    uv run python c1_servidor_viejo.py trafico [vueltas]

`recorridos`: base en `0004` y el servidor de v0.2.0 con dos workers. Se hace todo lo que hace su
aplicación (`recorrido_v020`), que deja el pool caliente y sus sentencias preparadas; migra
`scripts/predespliegue.py` de hoy; el mismo servidor, sin reiniciarlo, lo vuelve a hacer; y lo hace
también un proceso nuevo de v0.2.0 (lo que arranca el Rollback).

`trafico`: lo mismo con 20 comensales y el dueño pidiendo cada par de segundos, cada vuelta con su
base y su servidor, y qué contestó cada operación antes, durante y después de migrar.
"""

from __future__ import annotations

import collections
import random
import sys
import threading
import time
from uuid import uuid4

import httpx

from comun import ANTES, HOY, Api, Comensal, Dueno, api, base_de_antes, codigo, predespliegue, restaurante, valor
from recorrido_v020 import recorrer, tabla


class Trafico:
    """Hilos que repiten lo de siempre y anotan (instante, qué, código, segundos)."""

    def __init__(self, servidor: Api, mesas: int = 10) -> None:
        self.servidor, self.alto = servidor, threading.Event()
        self.notas: list[tuple[float, str, str, float]] = []
        dueno = Dueno(servidor, "trafico")
        self.local = restaurante(dueno, "Con gente", mesas=mesas)
        gente = [m for m in self.local["mesas"] for _ in range(2)]
        self.hilos = [threading.Thread(target=self._mesa, args=(m,)) for m in gente]
        self.hilos.append(threading.Thread(target=self._dueno, args=(dueno,)))

    def _anota(self, que: str, hacer) -> httpx.Response | None:
        inicio = time.monotonic()
        try:
            r = hacer()
            c = codigo(r)
        except httpx.HTTPError as error:
            r, c = None, type(error).__name__
        self.notas.append((inicio, que, c, time.monotonic() - inicio))
        return r

    def _mesa(self, mesa) -> None:
        c = Comensal(self.servidor)
        c.bien("POST", "/sesion/entrar", {"codigo_mesa": mesa["codigo_publico"]})
        plat, i = self.local["platillos"], 0
        while not self.alto.is_set():
            i += 1
            self._anota("GET sesion", lambda: c.pedir("GET", "/sesion"))
            self._anota("GET menu", lambda: c.pedir("GET", f"/menu/{self.local['slug']}"))
            self._anota("POST item", lambda: c.pedir("POST", "/orden/items", {"platillo_id": plat[i % len(plat)]}))
            clave = {"Idempotency-Key": str(uuid4())}
            self._anota("POST confirmar", lambda: c.pedir("POST", "/orden/confirmar", cabeceras=clave))
            self._anota("POST eventos", lambda: c.pedir("POST", "/eventos", {"eventos": [{"tipo": "menu_view"}]}))
            self._anota("POST deshacer", lambda: c.pedir("POST", "/orden/deshacer"))
            # Seis peticiones cada 3 a 4 s: por debajo del límite de 120 por minuto por comensal.
            time.sleep(random.uniform(3, 4))

    def _dueno(self, dueno) -> None:
        i = 0
        while not self.alto.is_set():
            i += 1
            pid = self.local["platillos"][i % 6]
            self._anota("PATCH platillo", lambda: dueno.pedir("PATCH", f"/platillos/{pid}", {"disponible": bool(i % 5)}))
            self._anota("GET platillos", lambda: dueno.pedir("GET", f"/restaurantes/{self.local['id']}/platillos"))
            time.sleep(0.25)

    def __enter__(self):
        for h in self.hilos:
            h.start()
        return self

    def __exit__(self, *_):
        self.alto.set()
        for h in self.hilos:
            h.join(40)

    def resumen(self, desde: float, hasta: float) -> str:
        """Por operación: cuántas y con qué código, y la más lenta de las que se cruzan con el tramo."""
        cuenta: dict[str, collections.Counter] = {}
        lenta: dict[str, float] = {}
        for t, que, c, s in self.notas:
            if t + s >= desde and t <= hasta:
                cuenta.setdefault(que, collections.Counter())[c] += 1
                lenta[que] = max(lenta.get(que, 0), s)
        return "\n".join(f"    {q:15} {dict(n)}  la más lenta {lenta[q]:.2f} s" for q, n in sorted(cuenta.items()))


def recorridos() -> None:
    url = base_de_antes("c1")
    corridas = {}
    with api(ANTES, url, workers=2) as viejo:
        corridas["antes de migrar (0004)"] = recorrer(viejo, "uno")
        salida, segundos, _ = predespliegue(url)
        print(f"predespliegue.py: código {salida}, {segundos:.1f} s; base en", valor(url, "SELECT version_num FROM alembic_version"))
        corridas["el mismo servidor, ya migrada"] = recorrer(viejo, "dos")
        print("trazas en el registro de v0.2.0:", viejo.texto().count("Traceback"))
    with api(ANTES, url, workers=2) as otro:
        corridas["v0.2.0 arrancado sobre la migrada"] = recorrer(otro, "tres")
    print(tabla(corridas))


def una_vuelta(n: int, salida_de: list[str]) -> None:
    url = base_de_antes(f"c1t{n}")
    with api(ANTES, url, workers=2) as viejo, Trafico(viejo) as gente:
        time.sleep(8)
        t0 = time.monotonic()
        salida, segundos, registro = predespliegue(url)
        t1 = time.monotonic()
        time.sleep(8)
        texto = [f"vuelta {n}: predespliegue.py con gente pidiendo: código {salida}, {segundos:.1f} s (todo el proceso)"]
        if salida:
            texto.append(registro[-1500:])
        texto.append("  antes:\n" + gente.resumen(t0 - 60, t0 - 0.01))
        texto.append("  durante:\n" + gente.resumen(t0, t1))
        texto.append("  después, el mismo servidor:\n" + gente.resumen(t1 + 0.01, t1 + 60))
        texto.append(f"  trazas en el registro: {viejo.texto().count('Traceback')} ({viejo.registro})")
    salida_de.append("\n".join(texto))


def trafico(vueltas: int) -> None:
    textos: list[str] = []
    hilos = [threading.Thread(target=una_vuelta, args=(n, textos)) for n in range(1, vueltas + 1)]
    for h in hilos:
        h.start()
        time.sleep(1)
    for h in hilos:
        h.join()
    print("\n".join(sorted(textos)))


if __name__ == "__main__":
    if sys.argv[1:2] == ["recorridos"]:
        recorridos()
    elif sys.argv[1:2] == ["trafico"]:
        trafico(int(sys.argv[2]) if len(sys.argv) > 2 else 3)
    else:
        raise SystemExit(__doc__)
