"""Límites de tasa del comensal (T-2.3, 04_API_Spec §1.5) y la IP del cliente.

**Sin Redis** (02 §9): cada worker cuenta en su memoria. Con N workers el límite efectivo de
un cliente es hasta N veces el nominal (cada worker lleva su cuenta); una conexión *keep-alive*
del teléfono suele quedarse en un worker, así que en uso normal se parece al nominal. Es una
decisión del plan (fila T-2.3 de 04 §11), no un descuido: el borde de Cloudflare pone el techo
grueso (300 peticiones por 10 s por IP) y esto el fino.

| Quién | Cubo | Límite |
|---|---|---|
| `POST /p/sesion/entrar`, traiga o no cookie | la IP del cliente | 600 por minuto |
| Otra petición con cookie de invitado válida | el miembro (`sub` del token) | 120 por minuto |
| Otra petición sin cookie válida (menú, detalle, cookie vencida o falsa) | la IP | 600 por minuto |

Las peticiones con token (salvo `entrar`) no cuentan en el cubo de la IP: todo un restaurante
sale a internet por una sola IP y 40 comensales sondeando cada 3 s ya son 800 por minuto (fila
T-2.3 de 04 §11). `entrar` acuña identidades (un miembro nuevo en cualquier mesa cuyo código
se tenga), así que paga **siempre** en el cubo de la IP, aunque traiga una cookie válida.

La cuenta se hace en la clase de ruta (`app.api.publico.tope.RutaComensal`), **antes** de leer
el cuerpo: una petición limitada no gasta lectura ni validación, y un JSON roto o un cuerpo
de más también cuentan.

Ventana **móvil** de 60 s (no fija): la petición 121 dentro de cualquier minuto es 429, sin el
doble de ráfaga en el cambio de minuto de una ventana fija. Lo rechazado no cuenta. Entre leer
y anotar no hay `await`: dentro de un worker dos peticiones simultáneas no se cuelan.

**IP del cliente** (`ip_del_cliente`, T-2.8). Nadie legítimo llega sin pasar por Cloudflare,
y una regla de transformación del borde añade a cada petición la cabecera `X-Carta-Borde` con
`SECRETO_DEL_BORDE` (uno por environment; guía en `deploy/README.md`). Sólo con esa
cabecera, comparada en tiempo constante, se cree en `CF-Connecting-IP` (que Cloudflare
sobrescribe siempre). Sin ella, o con otro valor, la petición cuenta en un único cubo
`DIRECTO`: quien entra al dominio de la plataforma sin Cloudflare comparte cubo con todos los
demás que lo hacen y no elige ni su cubo ni su `ip_hash`. **`X-Forwarded-For` no decide
nada:** el proxy de la plataforma no añade la IP que se le conecta (comprobado en staging el 11 de
noviembre, fila T-2.3 de 04 §11), así que es lo que escribe el cliente. Con el secreto vacío
(sólo desarrollo y pruebas: `Settings` lo exige fuera) la IP es el par de la conexión.
Con la cabecera buena pero `CF-Connecting-IP` inservible la IP es `DESCONOCIDA` (un cubo
compartido). IPv6 se agrupa por `/64` (un teléfono tiene un `/64` entero y cambiaría de cubo a
voluntad). La cabecera y su valor nunca van a un log ni a un `extra`.
"""

from __future__ import annotations

import hmac
import ipaddress
import logging
import math
import time
from collections import OrderedDict, deque
from collections.abc import Callable
from typing import Literal

from fastapi import HTTPException, Request
from starlette.datastructures import Headers

from app.core.config import settings
from app.core.seguridad import invitado_opcional

log = logging.getLogger("carta.limites")

VENTANA_SEGUNDOS = 60.0
LIMITE_POR_TOKEN = 120  # 04_API_Spec §1.5
LIMITE_POR_IP = 600  # 04_API_Spec §1.5, sólo peticiones sin token válido
# Eventos de analítica por miembro: el teléfono manda lotes de vez en cuando; lo que pase de
# esto se descarta en silencio (202 igual, 04_API_Spec §2.6) para que un cliente no llene la
# tabla (50 por lote × 120 lotes por minuto serían 6000 filas por minuto y teléfono).
LIMITE_EVENTOS_POR_TOKEN = 120
DESCONOCIDA = "desconocida"
# Cubo de toda petición que no trae la cabecera del borde (T-2.8). No es una IP: la analítica
# no lo convierte en `ip_hash`.
DIRECTO = "directo"
CABECERA_DEL_BORDE = "x-carta-borde"
# [supuesto] Peticiones por minuto y worker sin la cabecera del borde a partir de las cuales se
# avisa en el log (revisión de T-2.8, B3). Nadie legítimo entra directo, así que el umbral sólo
# separa el ruido de sondeos sueltos de un borde roto; se ajusta con el tráfico real de staging
# (dato por conseguir: los logs de staging tras una semana con T-2.8 desplegada; 04 §11).
UMBRAL_DIRECTO_POR_MINUTO = 100
AVISO_DIRECTO_CADA_S = 300.0
MAX_CLAVES = 50_000  # por limitador y worker; al pasarlo se olvida la más vieja
_PURGA_POR_PETICION = 64

Direccion = ipaddress.IPv4Address | ipaddress.IPv6Address


def _direccion(texto: str | None) -> Direccion | None:
    """La dirección de `CF-Connecting-IP` o del par de la conexión, o `None`.

    Acepta `1.2.3.4:5678` y `[2001:db8::1]:443`; descarta zonas (`fe80::1%eth0`) y basura."""
    if not texto:
        return None
    valor = texto.strip()
    if valor.startswith("[") and "]" in valor:
        valor = valor[1 : valor.index("]")]
    elif valor.count(":") == 1:
        valor = valor.split(":", 1)[0]
    if "%" in valor or len(valor) > 45:
        return None
    try:
        direccion = ipaddress.ip_address(valor)
    except ValueError:
        return None
    if isinstance(direccion, ipaddress.IPv6Address) and direccion.ipv4_mapped is not None:
        return direccion.ipv4_mapped
    return direccion


def ip_del_cliente(cabeceras: Headers, par: str | None, *secretos: str) -> str:
    """La IP del cliente como texto (IPv6 ya agrupada por `/64`), `DIRECTO` o `DESCONOCIDA`.

    `cabeceras` son las de la petición; `par` es el `client.host` del `scope`, que sólo se usa
    sin ningún secreto (desarrollo y pruebas). `secretos`: el vigente y, durante una rotación,
    el nuevo (los vacíos no cuentan)."""
    validos = tuple(s for s in secretos if s)
    if validos:
        if not viene_del_borde(cabeceras, *validos):
            return DIRECTO
        real = _direccion(cabeceras.get("cf-connecting-ip"))
    else:
        real = _direccion(par)
    return DESCONOCIDA if real is None else cubo_de(real)


def viene_del_borde(cabeceras: Headers, *secretos: str) -> bool:
    """`True` si la petición trae **una** cabecera `X-Carta-Borde` igual a uno de `secretos`.

    Comparación en tiempo constante sobre bytes (`compare_digest` con `str` no ASCII lanza
    `TypeError`) y con todos los secretos, sin cortar al primero; dos líneas de la cabecera no
    valen: la regla del borde la fija, no la añade."""
    valores = cabeceras.getlist(CABECERA_DEL_BORDE)
    if len(valores) != 1:
        return False
    recibido = valores[0].encode("latin-1")
    coincide = False
    for secreto in secretos:
        coincide |= hmac.compare_digest(recibido, secreto.encode("utf-8"))
    return coincide


def secreto_que_casa(cabeceras: Headers) -> Literal["vigente", "nuevo"] | None:
    """Qué secreto del borde trae la petición: `"vigente"` (`SECRETO_DEL_BORDE`), `"nuevo"`
    (`SECRETO_DEL_BORDE_NUEVO`, durante una rotación) o `None` (ninguno, otro valor, dos
    líneas de la cabecera o sin secretos configurados). Lo publica `GET /health` como la
    comprobación positiva de la regla de Cloudflare (revisión de T-2.8, ronda 3, B1): sin ella
    una regla ausente o un valor mal tecleado pasaban por buenos. No es un oráculo útil: son
    64 caracteres hexadecimales comparados en tiempo constante, los dos siempre."""
    casan = [
        secreto is not None and viene_del_borde(cabeceras, secreto.get_secret_value())
        for secreto in (settings.SECRETO_DEL_BORDE, settings.SECRETO_DEL_BORDE_NUEVO)
    ]
    if casan[0]:
        return "vigente"
    return "nuevo" if casan[1] else None


def cubo_de(direccion: Direccion) -> str:
    if isinstance(direccion, ipaddress.IPv6Address):
        return str(ipaddress.IPv6Network((direccion, 64), strict=False))
    return str(direccion)


def red_confiable(cubo: str) -> str | None:
    """El cubo como red pública **sólo si es una IP confiable** (T-4.22, AC-42.25): ni el cubo
    `DIRECTO` (sin la cabecera del borde) ni `DESCONOCIDA` (sin `CF-Connecting-IP`) son una red;
    si se contaran, un aparato y un comensal sin IP compartirían huella y sumarían «desde el
    local» (I9 de la ronda 1)."""
    return None if cubo in (DIRECTO, DESCONOCIDA) else cubo


def ip_de_peticion(request: Request) -> str:
    """La IP de la petición para todo lo que decide por IP (límite, tope de líneas, `ip_hash`).
    Si cae en `DIRECTO` lo anota el vigía (revisión de T-2.8, ronda 2, C1), una sola vez por
    petición: así avisa también cuando sólo llegan líneas o eventos, no sólo peticiones
    contadas en el límite."""
    ip = ip_del_cliente(
        request.headers,
        request.client.host if request.client else None,
        *(
            secreto.get_secret_value()
            for secreto in (settings.SECRETO_DEL_BORDE, settings.SECRETO_DEL_BORDE_NUEVO)
            if secreto is not None
        ),
    )
    # Una vez por petición (ronda 3, C1): una petición sin cookie pasa por aquí dos veces
    # (`contar` y la ruta: `registro.abrir`, `origen_de`) y el vigía contaba llamadas. La marca
    # vive en el `scope` de la petición, que comparten todos sus `Request`.
    if ip == DIRECTO and not getattr(request.state, "vigia_directo_anotado", False):
        request.state.vigia_directo_anotado = True
        vigia_directo.anotar()
    return ip


class VigiaDirecto:
    """Avisa en el log si llegan demasiadas peticiones sin la cabecera del borde (revisión de
    T-2.8, B3): con la regla de Cloudflare rota o con otro valor, todos los comensales caen en
    `DIRECTO` y, sin esto, nada lo distinguiría de un atacante. Un `warning` como mucho cada
    `cada` segundos por worker, con el número y nada más (ni cabeceras ni IP)."""

    def __init__(
        self,
        umbral: int = UMBRAL_DIRECTO_POR_MINUTO,
        cada: float = AVISO_DIRECTO_CADA_S,
        *,
        reloj: Callable[[], float] = time.monotonic,
    ) -> None:
        self.umbral = umbral
        self.cada = cada
        self.reloj = reloj
        self._ventana = VentanaMovil(umbral, max_claves=1, reloj=reloj)
        self._ultimo_aviso: float | None = None

    def vaciar(self) -> None:
        self._ventana.vaciar()
        self._ultimo_aviso = None

    def anotar(self) -> None:
        if self._ventana.intentar(DIRECTO) is None:
            return
        ahora = self.reloj()
        if self._ultimo_aviso is not None and ahora - self._ultimo_aviso < self.cada:
            return
        self._ultimo_aviso = ahora
        log.warning(
            "límites: más de %d peticiones por minuto sin la cabecera del borde en este worker; "
            "o la regla de Cloudflare no llega (o su valor no es SECRETO_DEL_BORDE) o alguien "
            "entra directo a la plataforma",
            self.umbral,
        )


class VentanaMovil:
    """`limite` intentos por clave en cualquier ventana de `ventana` segundos, en memoria.

    Las claves se guardan por orden de su último intento aceptado: la primera es la que lleva
    más tiempo quieta, y se olvida en cuanto su ventana pasa (o si hay más de `max_claves`)."""

    def __init__(
        self,
        limite: int,
        ventana: float = VENTANA_SEGUNDOS,
        *,
        max_claves: int = MAX_CLAVES,
        reloj: Callable[[], float] = time.monotonic,
    ) -> None:
        self.limite = limite
        self.ventana = ventana
        self.max_claves = max_claves
        self.reloj = reloj
        self._marcas: OrderedDict[str, deque[float]] = OrderedDict()

    def __len__(self) -> int:
        return len(self._marcas)

    def vaciar(self) -> None:
        self._marcas.clear()

    def _purgar(self, ahora: float) -> None:
        for _ in range(_PURGA_POR_PETICION):
            if not self._marcas:
                return
            marcas = next(iter(self._marcas.values()))
            if marcas and marcas[-1] > ahora - self.ventana:
                return
            self._marcas.popitem(last=False)

    def espera(self, clave: str, peso: int = 1) -> float | None:
        """`None` si caben `peso` intentos más; si no, los segundos que faltan para que quepan.
        No anota nada (para comprobar varios cubos antes de gastar en ninguno, T-4.1)."""
        ahora = self.reloj()
        self._purgar(ahora)
        if peso > self.limite:
            return self.ventana
        marcas = self._marcas.get(clave)
        if marcas is None:
            return None
        while marcas and marcas[0] <= ahora - self.ventana:
            marcas.popleft()
        exceso = len(marcas) + peso - self.limite
        if exceso > 0:
            # Cabrán cuando venzan las `exceso` marcas más viejas.
            return max(marcas[exceso - 1] + self.ventana - ahora, 0.001)
        return None

    def anotar(self, clave: str, peso: int = 1) -> None:
        """Anota `peso` intentos sin comprobar (después de `espera`, sin `await` en medio)."""
        ahora = self.reloj()
        marcas = self._marcas.get(clave)
        if marcas is None:
            marcas = deque()
        marcas.extend([ahora] * peso)
        self._marcas[clave] = marcas
        self._marcas.move_to_end(clave)
        while len(self._marcas) > self.max_claves:
            self._marcas.popitem(last=False)

    def intentar(self, clave: str, peso: int = 1) -> float | None:
        """`None` si caben `peso` intentos más (y los anota); si no, los segundos que faltan
        para que quepan (sin anotar nada)."""
        espera = self.espera(clave, peso)
        if espera is None:
            self.anotar(clave, peso)
        return espera


por_token = VentanaMovil(LIMITE_POR_TOKEN)
por_ip = VentanaMovil(LIMITE_POR_IP)
eventos_por_token = VentanaMovil(LIMITE_EVENTOS_POR_TOKEN)
# Un `scan` por miembro y minuto: recargar la bienvenida no escribe una fila cada vez.
scan_por_miembro = VentanaMovil(1)
# «Agregar a alguien» (T-4.22, M3 de la ronda 1): una llave por comensal cada
# `AGREGAR_CADA_S` segundos. [supuesto] El teléfono la pide al tocar el botón y dura 2 min, así
# que nadie la pide más seguido; sin esto un comensal llenaba `llave_mesa` con el límite general
# (unas 7200 filas por hora).
AGREGAR_CADA_S = 10.0
agregar_por_miembro = VentanaMovil(1, AGREGAR_CADA_S)
vigia_directo = VigiaDirecto()


def vaciar() -> None:
    """Olvida todas las cuentas de este worker (pruebas)."""
    por_token.vaciar()
    por_ip.vaciar()
    eventos_por_token.vaciar()
    scan_por_miembro.vaciar()
    agregar_por_miembro.vaciar()
    vigia_directo.vaciar()


def demasiadas(espera: float) -> HTTPException:
    """429 `DEMASIADAS_PETICIONES` con la envoltura (`manejar_http_exception`) y `Retry-After`
    en segundos enteros, hacia arriba."""
    return HTTPException(429, headers={"Retry-After": str(max(1, math.ceil(espera)))})


def contar(request: Request, *, solo_ip: bool = False) -> None:
    """Cuenta la petición en el cubo del miembro (cookie válida) o en el de la IP (sin cookie
    válida, o siempre con `solo_ip`) y lanza 429 al pasarse. La llama `RutaComensal` antes
    de leer el cuerpo.

    Verifica la firma del token sin tocar la base (`invitado_opcional`); un token falso,
    vencido o de otra audiencia cuenta como anónimo."""
    invitado = None if solo_ip else invitado_opcional(request)
    if invitado is not None:
        espera = por_token.intentar(str(invitado.miembro_id))
    else:
        espera = por_ip.intentar(ip_de_peticion(request))
    if espera is not None:
        raise demasiadas(espera)
