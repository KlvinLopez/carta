"""La red que se traga los paquetes de una conexión, de verdad: `iptables` (T-4.94). Pide ser root.

Cada regla lleva los dos puertos de esa conexión y una marca: no toca a nadie más, y se quitan todas las
que la llevan. Quien la use las quita al salir, también si falla.
"""

from __future__ import annotations

import subprocess
from dataclasses import dataclass

MARCA = "carta-t494"


def _iptables(*argumentos: str) -> str:
    corrida = subprocess.run(["iptables", *argumentos], capture_output=True, text=True)
    if corrida.returncode != 0:
        raise RuntimeError(f"iptables {' '.join(argumentos)}: {corrida.stderr.strip()}")
    return corrida.stdout


@dataclass
class Red:
    puerto_de_la_base: int

    def tragarse(self, puerto_de_la_app: int) -> None:
        """Nada va ni viene entre ese puerto y la base."""
        app, base = str(puerto_de_la_app), str(self.puerto_de_la_base)
        for desde, hacia in ((app, base), (base, app)):
            regla = ["INPUT", "-i", "lo", "-p", "tcp", "--sport", desde, "--dport", hacia]
            regla += ["-m", "comment", "--comment", MARCA, "-j", "DROP"]
            _iptables("-I", *regla)

    @staticmethod
    def limpiar() -> None:
        """Todas las que llevan la marca, también las de una corrida que alguien mató."""
        for linea in _iptables("-S", "INPUT").splitlines():
            if MARCA in linea.split():
                _iptables("-D", *linea.split()[1:])
        assert MARCA not in _iptables("-S")
