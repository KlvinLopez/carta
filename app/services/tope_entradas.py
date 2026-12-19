"""Tope de personas nuevas por red y mesa (T-4.13, AC-33.9). Sin FastAPI (regla dura 2).

Sin el cierre de 3 h (T-3.18) nada libera sola una mesa: quien tenga su código podría llenarla
con entradas sin cookie. Desde la Spec 004 (T-4.22) el tope sólo cierra **la ventana de la
variante cómoda** (AC-33.9 reescrito, AC-42.13): pasado el tope, la persona nueva no recibe un
429 ni deja una solicitud (las solicitudes las retiró T-4.26), sino el `LLAVE_NECESARIA` de
siempre, así que un grupo real en el wifi del restaurante entra con la llave del mesero y un
ataque no llena la mesa sin él (AC-42.12).

**Qué cuenta:** sólo una entrada por la ventana que crea un miembro nuevo (`entrada._entrar`).
Reanudar, entrar con una llave y quien abre la mesa no cuentan.

**Cubo:** el de `app.api.publico.limites.ip_de_peticion` (T-2.8); la ruta lo pasa como texto.
Sin la cabecera del borde todo cae en `DIRECTO` y el tope se aplica a ese cubo. **Nada va a la
base** (regla dura 10): ni la IP ni su hash.

**Dónde se cuenta:** en la memoria de cada worker, como los límites de T-2.3. **Con `WORKERS` = N
el tope efectivo llega a N × `TOPE_ENTRADAS_POR_RED` personas contadas por red y mesa** (cada
worker lleva su cuenta, y cada persona abre su propia conexión). Medido (revisión de la maestra del 17 de diciembre de 2026, `uvicorn --workers 2` real: de 20 `POST /p/sesion/entrar` desde una misma IP, cada uno en una conexión nueva, 9 entraron directo, cuando con un solo worker entran 7). Con los 2 workers
de la imagen (`WORKERS` del `Dockerfile`) son 12 contadas más quien abre: **una sola red
que reintenta puede llenar una mesa de 12** por la ventana (quien cae en el worker lleno recibe
`LLAVE_NECESARIA` sin efecto y vuelve a intentar hasta caer en el otro). Con un worker AC-33.9
se cumple entero. Compartir la cuenta entre workers es decisión pendiente de Calvin (04 §11, fila de
T-4.13): repartir el tope entre workers o contar fuera de la memoria, que choca con «ni la IP
ni su hash en la base».

**Cuándo se apunta:** `reservar` comprueba y anota en una sola llamada síncrona (sin `await` en
medio): dentro de un worker dos entradas simultáneas no pasan las dos el borde. Se llama con la
sesión de la mesa ya bloqueada, justo cuando la entrada decidió crear un miembro. Si la entrada
falla después (mesa llena, cuenta cerrada al soltar un pase caducado, el `commit()`), quien la
reservó la devuelve con `soltar`: una entrada que no creó a nadie no gasta el tope. Mientras
la reserva vive, otra entrada simultánea la ve ocupada (y necesita la llave): se prefiere pedir
la llave de más a dejar pasar a dos.
"""

from __future__ import annotations

import time
from collections import OrderedDict, deque
from collections.abc import Callable
from dataclasses import dataclass
from uuid import UUID

from app.core.config import settings

# Claves (cubo, mesa) por worker; al pasarlo se olvida la que lleva más tiempo quieta. Con
# 50 000 mesas distintas por worker no hay restaurante real que lo alcance.
MAX_CLAVES = 50_000
_PURGA_POR_LLAMADA = 64

Clave = tuple[str, UUID]


@dataclass(frozen=True)
class Reserva:
    clave: Clave
    marca: float


class TopeEntradas:
    """`TOPE_ENTRADAS_POR_RED` personas nuevas por (cubo, mesa) en cualquier ventana de
    `TOPE_ENTRADAS_VENTANA_S` segundos. Lee las cifras de `Settings` en cada llamada."""

    def __init__(
        self, *, reloj: Callable[[], float] = time.monotonic, max_claves: int = MAX_CLAVES
    ) -> None:
        self.reloj = reloj
        self.max_claves = max_claves
        self._marcas: OrderedDict[Clave, deque[float]] = OrderedDict()

    def __len__(self) -> int:
        return len(self._marcas)

    def vaciar(self) -> None:
        self._marcas.clear()

    def _vigentes(self, clave: Clave, ahora: float) -> deque[float] | None:
        ventana = float(settings.TOPE_ENTRADAS_VENTANA_S)
        for _ in range(_PURGA_POR_LLAMADA):
            if not self._marcas:
                break
            primera = next(iter(self._marcas.values()))
            if primera and primera[-1] > ahora - ventana:
                break
            self._marcas.popitem(last=False)
        marcas = self._marcas.get(clave)
        if marcas is None:
            return None
        while marcas and marcas[0] <= ahora - ventana:
            marcas.popleft()
        return marcas

    def excedido(self, cubo: str, mesa_id: UUID) -> bool:
        """¿Ya no cabe otra persona nueva de `cubo` en la mesa? No anota nada."""
        marcas = self._vigentes((cubo, mesa_id), self.reloj())
        return marcas is not None and len(marcas) >= settings.TOPE_ENTRADAS_POR_RED

    def reservar(self, cubo: str, mesa_id: UUID) -> Reserva | None:
        """Anota una persona nueva y devuelve su reserva, o `None` si el tope ya está lleno
        (sin anotar nada). Comprobar y anotar van sin `await` en medio."""
        clave = (cubo, mesa_id)
        ahora = self.reloj()
        marcas = self._vigentes(clave, ahora)
        if marcas is not None and len(marcas) >= settings.TOPE_ENTRADAS_POR_RED:
            return None
        if marcas is None:
            marcas = deque()
        marcas.append(ahora)
        self._marcas[clave] = marcas
        self._marcas.move_to_end(clave)
        while len(self._marcas) > self.max_claves:
            self._marcas.popitem(last=False)
        return Reserva(clave, ahora)

    def soltar(self, reserva: Reserva) -> None:
        """Devuelve una reserva cuya entrada no creó a nadie (una sola vez por reserva)."""
        marcas = self._marcas.get(reserva.clave)
        if marcas is None:
            return
        try:
            marcas.remove(reserva.marca)
        except ValueError:
            return
        if not marcas:
            del self._marcas[reserva.clave]


tope = TopeEntradas()


def vaciar() -> None:
    """Olvida todas las cuentas de este worker (pruebas)."""
    tope.vaciar()
