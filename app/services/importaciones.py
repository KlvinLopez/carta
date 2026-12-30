"""Importaciones del menú: subir, consultar, reintentar y confirmar (US-25, T-1.9). Sin FastAPI.

La extracción la hace `app.services.importacion_menu` (T-1.8) y la corre el procesador en
segundo plano (`app.services.procesador`); aquí vive lo que piden las rutas.

**Subir** (`crear_importacion`, AC-25.1). El tipo sale del contenido (firma), nunca del
nombre ni del `Content-Type` de la parte: PDF, JPEG o PNG; lo demás es 415. Se rechaza antes
del 202 todo lo que el servicio de extracción rechazaría: un PDF de más de 30 páginas es 413
y uno cifrado, ilegible o sin páginas, 422 (`ArchivoNoValido.motivo`). Una imagen que pase de
`LADO_MAXIMO` px de lado largo, de 5 MB (el límite de la API por imagen) o que venga girada
por EXIF se reescala con Pillow a ≤ 2576 px y se guarda como JPEG: es la resolución que
aprovecha el modelo, y así una foto de 20 MB cabe (AC-25.1). Más de 50 MP es 413 antes de
decodificar (el tope de `assets`); una imagen que no decodifica, 422. Pillow corre en un hilo
con el semáforo de las fotos (`assets`: el presupuesto de memoria es por proceso). Lo que se
guarda en el bucket privado (`importaciones/<restaurante>/<id>.<ext>`) es exactamente lo que
leerá el modelo; `archivo_url` lleva esa **clave**, no una URL. Primero el almacén y después
la fila: al revés, el procesador encontraría una importación sin archivo. Si la fila no llega a
escribirse, el archivo se borra ahí mismo: sin fila, la purga (`purga_importaciones`) no lo ve y la
carta se quedaría guardada para siempre (T-4.72).

**Una sola vez** (`dar_de_alta`, T-4.141): con la clave de un intento, repetirlo devuelve la importación que ya creó
y no paga otra lectura. La ruta la busca **antes de leer el archivo**, y aquí se busca otra vez con la fila del
restaurante tomada. Si la primera petición todavía está subiendo cuando llega la segunda, las dos suben y las dos
guardan **su** archivo (el nombre lleva el id de cada una); crea la fila la que llega antes a la del restaurante, sea
cual sea, y la otra borra sólo el suyo y devuelve ésa. **Límite aceptado:** si el almacén no deja borrarlo queda,
como en cualquier rechazo, un archivo que ninguna fila nombra; la línea del registro lleva su clave.
`crear_importacion` es lo mismo sin clave de intento.

**Cupo**: a lo sumo `MAX_EN_CURSO` importaciones `pendiente`/`procesando` por restaurante
(409 `IMPORTACION_EN_CURSO`), comprobado antes de leer el cuerpo y otra vez con la fila del
restaurante bloqueada al crear la importación. **Cuota diaria** (T-4.1, revisión A7): cada
corrida paga una llamada a la API de Claude, así que se cuentan corridas, no filas
(`_corridas_en_la_ventana`): a lo sumo `CUOTA_IMPORTACIONES_DIA` por restaurante y
`CUOTA_IMPORTACIONES_CUENTA_DIA` por cuenta de su dueño en las últimas 24 h (hora de la base),
antes de subir (antes de leer el cuerpo y otra vez bajo candado) y al reintentar; 429
`CUOTA_DE_IMPORTACIONES` con `Retry-After`. Sin corte global: el servidor sólo avisa en el log
(`exigir_cuota_del_dia`). pypdf y Pillow comparten el semáforo de las fotos (revisión A1).

**Reintentar** sólo una importación `fallido` y con menos de `MAX_CORRIDAS` corridas
(`intentos`, `ck_importacion_intentos`): vuelve a `pendiente`. Si no, 409.

**Confirmar** (AC-25.3, INV-9): en una transacción, con la fila de la importación bloqueada
(`FOR UPDATE`: dos confirmaciones a la vez no crean dos menús; la segunda ve `confirmado` y
recibe 409). Sólo se confirma una importación `listo`: a los 30 días de subida la purga se la lleva, y
quien tenía la revisión abierta recibe `MENSAJE_YA_NO_ESTA` (T-4.80). El cuerpo es el borrador revisado:
precios como en el alta de platillos (T-1.3), todos con precio, nombres de categoría sin
repetir en la importación y nombres de platillo sin repetir dentro de su categoría (422 con
el campo), a lo sumo `MAX_PLATILLOS_POR_CONFIRMACION` platillos. Cada categoría se crea al
final de las del restaurante, salvo que ya exista una **activa** con el mismo nombre, aunque se
esté creando a mano en ese momento: entonces sus platillos se agregan al final de ésa. Si dos
nombres son la misma categoría lo decide siempre la base, con la expresión de su índice
(`lower(btrim(nombre))`, `uq_categoria_activa_por_nombre`): Python no baja igual «İSKENDER» o una
sigma final, y lo que baja PostgreSQL depende del `LC_CTYPE`. Si sólo la base ve iguales dos
categorías de la misma carta, sus platillos se juntan en la primera. Los platillos salen con
`imagen_tipo = 'ilustracion_categoria'` y la `ilustracion_clave` de su categoría; los alérgenos y
etiquetas sugeridos pasan a ser los del platillo (el operador ya los revisó). `platillo` no tiene variantes (03 §2): se agregan como
una línea al final de la descripción («Chica $45 · Grande $65»), recortada a 1000 caracteres.
La importación guarda en `resultado` el borrador revisado (lo que entró al menú). Al final,
`menu.confirmar` (commit e invalidar la caché del menú).
"""

from __future__ import annotations

import asyncio
import contextlib
import io
import logging
import math
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

from PIL import Image, ImageOps
from sqlalchemy import Text, case, cast, func, or_, select, text
from sqlalchemy.dialects.postgresql import ARRAY, insert
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import idempotencia
from app.core.config import settings
from app.core.errores import RETRY_AFTER_COLA_S, ErrorCarta, mensaje_por_http, servicio_ocupado
from app.db.models import (
    CategoriaMenu,
    EstadoImportacion,
    ImportacionMenu,
    Platillo,
    Restaurante,
    TipoImagen,
)
from app.schemas.importacion import (
    MAX_PLATILLOS_TOTAL,
    NoLoLlevaImportado,
    PlatilloImportado,
    QueLlevaImportado,
    ResultadoImportacion,
    propuestas_de_la_lectura,
)
from app.schemas.menu import MAX_NO_LO_LLEVA, _sin_claves_repetidas
from app.services import assets, menu, operadores
from app.services.assets import Almacen, ErrorAlmacen
from app.services.cache_menu import CacheMenu
from app.services.ilustraciones import clave_para_categoria
from app.services.importacion_menu import (
    MAXIMO_PAGINAS,
    TAMANO_MAXIMO_IMAGEN,
    TAMANO_MAXIMO_PDF,
    ArchivoNoValido,
    contar_paginas,
)

log = logging.getLogger("carta.importaciones")

MAX_BYTES = TAMANO_MAXIMO_PDF
"""AC-25.1: hasta 20 MB, PDF o imagen (la imagen se reescala antes de guardarla)."""

LADO_MAXIMO = 2576  # px de lado largo: la resolución que aprovecha el modelo
CALIDAD_JPEG = 85
OPERACION_SUBIR = "subir_carta"  # el ámbito de sus claves: `subir_carta:<restaurante_id>`
MAX_CORRIDAS = 3  # `ck_importacion_intentos` (0–3): veces que el procesador la toma
MAX_EN_CURSO = 3  # `pendiente` + `procesando` por restaurante (cada una cuesta y ocupa memoria)
MAX_PLATILLOS_POR_CONFIRMACION = MAX_PLATILLOS_TOTAL  # 1000; el esquema ya lo comprueba antes
MAX_DESCRIPCION = 1000  # como `Descripcion` del alta de platillos (T-1.3)
ORIENTACION_EXIF = 0x0112

MENSAJE_TIPO = "Sube tu carta en PDF, JPG o PNG."
MENSAJE_IMAGEN = "No pudimos leer la imagen; puede estar dañada. Prueba con otra foto o un PDF."
MENSAJE_PIXELES = "La imagen tiene demasiados píxeles; sube una foto de hasta 50 megapíxeles."
MENSAJE_ALMACEN = "No pudimos guardar tu carta en este momento. Inténtalo de nuevo."
MENSAJE_YA_CONFIRMADA = "Esta carta ya se confirmó; sus platillos ya están en tu menú."
MENSAJE_NO_LISTA = "Esta carta todavía no está lista para confirmar."
# Lo mismo si se borró (`purga_importaciones.PLAZO_SIN_CONFIRMAR_DIAS`), si es ajena o si nunca existió.
MENSAJE_YA_NO_ESTA = (
    "Ya no tenemos esta carta: las que nadie confirma se borran a los 30 días de subirlas. "
    "Sube tu archivo otra vez."
)
MOTIVO_YA_NO_ESTA = "carta_borrada"  # lo busca `PasoConfirmar.tsx`
MENSAJE_MENU_CAMBIANDO = (
    "Tu menú está cambiando en este momento y no agregamos nada. Intenta confirmar otra vez."
)
MENSAJE_RESPUESTA_SIN_PLATILLO = "Una de tus respuestas ya no corresponde a ningún platillo. Recarga la página y vuelve a intentarlo."
MENSAJE_NO_REINTENTABLE = "Sólo se puede reintentar una lectura que falló."
MENSAJE_EN_CURSO = "Ya tienes cartas leyéndose. Espera a que terminen antes de subir otra."
MENSAJE_CUOTA = "Ya subiste muchas cartas hoy. Podrás subir otra más tarde."
VENTANA_CUOTA = timedelta(hours=24)
PLAZO_CANDADO_CUOTA = "5s"  # [supuesto] lo que espera una subida a otra operación del restaurante
MENSAJE_RESTAURANTE_OCUPADO = (
    "Hay otra operación en curso en tu restaurante; inténtalo en un momento."
)
MENSAJE_SIN_CORRIDAS = (
    "Ya intentamos leer esta carta 3 veces. Sube otro archivo o captura el menú a mano."
)


# ---------------------------------------------------------------------------
# Archivo (síncrono; corre en un hilo)
# ---------------------------------------------------------------------------


# Con qué extensión se guarda cada tipo. La purga (T-4.72) vuelve a armar la clave con esto y el
# `archivo_tipo` de la fila: un tipo que deje de estar aquí deja sus archivos sin borrar.
EXTENSIONES = {
    "application/pdf": "pdf",
    assets.JPEG.tipo_mime: assets.JPEG.extension,
    assets.PNG.tipo_mime: assets.PNG.extension,
}


@dataclass(frozen=True)
class ArchivoPreparado:
    """Lo que se guarda y leerá el modelo."""

    datos: bytes
    tipo_mime: str
    paginas: int

    @property
    def extension(self) -> str:
        return EXTENSIONES[self.tipo_mime]


def _error_tipo() -> ErrorCarta:
    return ErrorCarta("TIPO_NO_SOPORTADO", MENSAJE_TIPO, 415)


def _error_imagen() -> ErrorCarta:
    return ErrorCarta("ARCHIVO_NO_VALIDO", MENSAJE_IMAGEN, 422)


def _error_pixeles() -> ErrorCarta:
    return ErrorCarta(
        "ARCHIVO_EXCEDE_LIMITE", MENSAJE_PIXELES, 413, {"max_pixeles": assets.MAX_PIXELES}
    )


def traducir_archivo_no_valido(error: ArchivoNoValido) -> ErrorCarta:
    """Tamaño o páginas → 413; contenido (vacío, firma, cifrado, ilegible) → 422."""
    if error.motivo == "paginas":
        return ErrorCarta("ARCHIVO_EXCEDE_LIMITE", str(error), 413, {"max_paginas": MAXIMO_PAGINAS})
    if error.motivo == "tamano":
        return ErrorCarta("ARCHIVO_EXCEDE_LIMITE", str(error), 413, {"max_bytes": MAX_BYTES})
    return ErrorCarta("ARCHIVO_NO_VALIDO", str(error), 422)


def _sobre_blanco(imagen: Image.Image) -> Image.Image:
    """RGB para el JPEG; la transparencia queda sobre blanco (papel)."""
    imagen = assets._a_rgb(imagen)
    if imagen.mode != "RGBA":
        return imagen
    fondo = Image.new("RGB", imagen.size, "white")
    fondo.paste(imagen, mask=imagen.getchannel("A"))
    return fondo


def _preparar_imagen(datos: bytes, formato: assets.Formato) -> ArchivoPreparado:
    try:
        with Image.open(io.BytesIO(datos), formats=[formato.pillow]) as imagen:
            ancho, alto = imagen.size
            if ancho * alto > assets.MAX_PIXELES:
                raise _error_pixeles()
            girada = imagen.getexif().get(ORIENTACION_EXIF, 1) not in (1, None)
            if max(ancho, alto) <= LADO_MAXIMO and len(datos) <= TAMANO_MAXIMO_IMAGEN:
                if not girada:
                    imagen.load()  # decodifica entera: una imagen rota es 422 antes del 202
                    return ArchivoPreparado(datos, formato.tipo_mime, 1)
            if formato is assets.JPEG:
                imagen.draft("RGB", (LADO_MAXIMO, LADO_MAXIMO))
            imagen.load()
            pequena = assets._reducir_en_sitio(imagen, LADO_MAXIMO)
            derecha = ImageOps.exif_transpose(pequena)
            salida = io.BytesIO()
            _sobre_blanco(derecha).save(salida, "JPEG", quality=CALIDAD_JPEG, optimize=True)
    except ErrorCarta:
        raise
    except (Image.DecompressionBombError, Image.DecompressionBombWarning) as error:
        raise _error_pixeles() from error
    except Exception as error:  # truncada, basura tras la firma, perfil roto…
        log.info("importacion: imagen ilegible (%s)", type(error).__name__)
        raise _error_imagen() from error
    jpeg = salida.getvalue()
    if len(jpeg) > TAMANO_MAXIMO_IMAGEN:  # pragma: no cover - 2576² en JPEG 85 ronda 2 MB
        raise _error_imagen()
    return ArchivoPreparado(jpeg, assets.JPEG.tipo_mime, 1)


def preparar_archivo(datos: bytes) -> ArchivoPreparado:
    """Valida por contenido y deja el archivo listo para el modelo. Lanza `ErrorCarta`
    413/415/422. Síncrona: pypdf y Pillow corren en un hilo."""
    if len(datos) > MAX_BYTES:
        raise ErrorCarta(
            "ARCHIVO_EXCEDE_LIMITE",
            "Tu carta pasa de 20 MB; súbela más ligera.",
            413,
            {"max_bytes": MAX_BYTES},
        )
    if datos.startswith(b"%PDF-"):
        try:
            paginas = contar_paginas(datos)
        except ArchivoNoValido as error:
            raise traducir_archivo_no_valido(error) from error
        return ArchivoPreparado(datos, "application/pdf", paginas)
    formato = assets.formato_por_firma(datos)
    if formato not in (assets.JPEG, assets.PNG):  # HEIC no: la API no lo lee
        raise _error_tipo()
    assert formato is not None
    return _preparar_imagen(datos, formato)


async def _preparar_en_cola(datos: bytes) -> ArchivoPreparado:
    """En un hilo, con el semáforo de las fotos (`assets`): el presupuesto de memoria de Pillow
    y de pypdf es por proceso (revisión A1: ocho PDF hostiles a la vez fuera del semáforo
    subían el proceso a 1,3 GB). Quien espera más de `PLAZO_COLA_SEGUNDOS`, 503."""
    try:
        async with asyncio.timeout(assets.PLAZO_COLA_SEGUNDOS):
            await assets._semaforo.acquire()
    except TimeoutError as error:
        raise servicio_ocupado(assets.MENSAJE_OCUPADO, RETRY_AFTER_COLA_S) from error
    try:
        return await asyncio.to_thread(preparar_archivo, datos)
    finally:
        assets._semaforo.release()


# ---------------------------------------------------------------------------
# Subir, consultar y reintentar
# ---------------------------------------------------------------------------


def _no_encontrada() -> ErrorCarta:
    return ErrorCarta("RECURSO_NO_ENCONTRADO", mensaje_por_http(404), 404)


def _ya_no_esta() -> ErrorCarta:
    """El mismo 404, con lo que la pantalla necesita para dar por perdido lo que la persona editó:
    ningún otro 404 lleva este motivo. Es igual para la borrada, la ajena y la que nunca existió."""
    return ErrorCarta(
        "RECURSO_NO_ENCONTRADO", MENSAJE_YA_NO_ESTA, 404, {"motivo": MOTIVO_YA_NO_ESTA}
    )


def _en_curso_error() -> ErrorCarta:
    return ErrorCarta("IMPORTACION_EN_CURSO", MENSAJE_EN_CURSO, 409, {"max_en_curso": MAX_EN_CURSO})


async def contar_en_curso(sesion: AsyncSession, restaurante_id: UUID) -> int:
    cuantas = await sesion.scalar(
        select(func.count())
        .select_from(ImportacionMenu)
        .where(
            ImportacionMenu.restaurante_id == restaurante_id,
            ImportacionMenu.estado.in_([EstadoImportacion.pendiente, EstadoImportacion.procesando]),
        )
    )
    return int(cuantas or 0)


def _corridas_en_la_ventana() -> Any:
    """Corridas que cuestan una llamada a la API de Claude en las últimas 24 h (revisión A7).

    Sin migración no hay una fila por corrida, así que se cuentan las importaciones tocadas en
    la ventana (creadas o tomadas por el procesador en ella) con sus `intentos` (cada corrida
    que llegó a la API; las que fallaron sin culpa del archivo, `api_no_disponible` incluida, se
    devuelven: `procesador.CAUSAS_QUE_NO_CUENTAN`) más una por cada `pendiente`, que va a
    correr (una subida nueva o un `reintentar`). El error es casi siempre hacia el lado seguro: una
    importación vieja reintentada hoy cuenta también sus corridas de antes. La excepción es una que la
    purga aparta (T-4.80): sale de la ventana con las corridas que haya gastado hoy. Se acepta: son tres
    por carta como mucho, y cada carta tuvo que subirse 30 días antes, dentro de su propia cuota."""
    return func.coalesce(
        func.sum(
            ImportacionMenu.intentos
            + case((ImportacionMenu.estado == EstadoImportacion.pendiente, 1), else_=0)
        ),
        0,
    )


def _en_la_ventana() -> Any:
    """Las importaciones que cuentan: tocadas en las últimas 24 h, y **toda** `pendiente` o
    `procesando` sea cual sea su fecha (revisión F1: `reintentar` deja `iniciado_en` en `NULL`,
    y una importación de hace días reintentada salía de la ventana con su corrida por venir)."""
    desde = func.now() - VENTANA_CUOTA
    return or_(
        ImportacionMenu.creado_en > desde,
        ImportacionMenu.iniciado_en > desde,
        ImportacionMenu.estado.in_([EstadoImportacion.pendiente, EstadoImportacion.procesando]),
    )


def _espera(mas_vieja: datetime | None, ahora: datetime) -> str:
    segundos = (mas_vieja + VENTANA_CUOTA - ahora).total_seconds() if mas_vieja else 60.0
    return str(max(1, math.ceil(segundos)))


def _cuota_pasada(cuota: int, vieja: datetime | None, ahora: datetime) -> ErrorCarta:
    return ErrorCarta(
        "CUOTA_DE_IMPORTACIONES",
        MENSAJE_CUOTA,
        429,
        {"cuota_diaria": cuota},
        cabeceras={"Retry-After": _espera(vieja, ahora)},
    )


async def exigir_cuota_del_dia(sesion: AsyncSession, restaurante_id: UUID) -> None:
    """Antes de una corrida nueva (subir o reintentar), con la hora de la base: 429
    `CUOTA_DE_IMPORTACIONES` con `Retry-After` hasta que vence la más vieja si el restaurante
    ya gastó `CUOTA_IMPORTACIONES_DIA` corridas en 24 h, o si **la cuenta** de su dueño (la
    suma de los restaurantes donde es `propietario`) gastó `CUOTA_IMPORTACIONES_CUENTA_DIA`
    (revisión E1: así crear tres restaurantes no triplica la cuota).

    No hay corte global (revisión E1: un tope del servidor dejaba que unas cuantas cuentas
    gratuitas agotaran las corridas de todos durante 24 h). Si las corridas de todo el servidor
    pasan de `UMBRAL_CORRIDAS_DIA`, un `log.error` con el código fijo
    `CORRIDAS_DEL_SERVIDOR_ALTAS`, sin cortar nada; el techo duro del gasto es el tope mensual
    de la consola de Claude (paso de panel de Calvin, lista básica §3)."""
    # La más vieja de la ventana (una `pendiente` vieja cuenta como de ahora: vence al correr).
    mas_vieja = func.min(
        func.greatest(
            ImportacionMenu.creado_en,
            ImportacionMenu.iniciado_en,
            case(
                (
                    ImportacionMenu.estado.in_(
                        [EstadoImportacion.pendiente, EstadoImportacion.procesando]
                    ),
                    func.now(),
                ),
                else_=None,
            ),
        )
    )
    propias, vieja, ahora = (
        await sesion.execute(
            select(_corridas_en_la_ventana(), mas_vieja, func.now()).where(
                ImportacionMenu.restaurante_id == restaurante_id, _en_la_ventana()
            )
        )
    ).one()
    if int(propias) + 1 > settings.CUOTA_IMPORTACIONES_DIA:
        raise _cuota_pasada(settings.CUOTA_IMPORTACIONES_DIA, vieja, ahora)
    de_la_cuenta = operadores.restaurantes_de_la_misma_cuenta(restaurante_id)
    cuenta, vieja, ahora = (
        await sesion.execute(
            select(_corridas_en_la_ventana(), mas_vieja, func.now()).where(
                ImportacionMenu.restaurante_id.in_(de_la_cuenta), _en_la_ventana()
            )
        )
    ).one()
    if int(cuenta) + 1 > settings.CUOTA_IMPORTACIONES_CUENTA_DIA:
        raise _cuota_pasada(settings.CUOTA_IMPORTACIONES_CUENTA_DIA, vieja, ahora)
    todas = await sesion.scalar(select(_corridas_en_la_ventana()).where(_en_la_ventana()))
    if int(todas or 0) + 1 > settings.UMBRAL_CORRIDAS_DIA:
        log.error(
            "importacion: CORRIDAS_DEL_SERVIDOR_ALTAS: %d corridas en 24 h (umbral %d)",
            int(todas or 0) + 1,
            settings.UMBRAL_CORRIDAS_DIA,
        )


async def bloquear_cuota(sesion: AsyncSession, restaurante_id: UUID) -> None:
    """Candados para recontar la cuota sin carreras, en el orden de siempre: la fila del
    restaurante (`FOR NO KEY UPDATE`, como confirmar) y después un consultivo **por cuenta** (sus
    restaurantes comparten la cuota, así que el candado de uno no basta); la importación, si
    hace falta, va después (revisión F2: un candado del servidor tomado antes de la fila dejaba
    a todos esperando detrás de un restaurante ocupado). Con `lock_timeout` de
    `PLAZO_CANDADO_CUOTA`: si otra operación larga retiene el restaurante, 503
    `SERVICIO_OCUPADO` con `Retry-After` en vez de esperar sin plazo."""
    anterior = await sesion.scalar(text("SHOW lock_timeout"))
    await sesion.execute(text(f"SET LOCAL lock_timeout = '{PLAZO_CANDADO_CUOTA}'"))
    try:
        await sesion.execute(
            select(Restaurante.id)
            .where(Restaurante.id == restaurante_id)
            .with_for_update(key_share=True)
        )
        cuenta = await sesion.scalar(operadores.cuenta_del_restaurante(restaurante_id))
        if cuenta is not None:
            await sesion.execute(
                select(func.pg_advisory_xact_lock(func.hashtextextended(f"cuota:{cuenta}", 0)))
            )
    except DBAPIError as error:
        if getattr(error.orig, "sqlstate", None) != "55P03":
            raise
        await sesion.rollback()
        raise servicio_ocupado(MENSAJE_RESTAURANTE_OCUPADO, 5) from None
    await sesion.execute(text("SELECT set_config('lock_timeout', :v, true)"), {"v": anterior})


async def exigir_cupo(sesion: AsyncSession, restaurante_id: UUID) -> None:
    """409 `IMPORTACION_EN_CURSO` si el restaurante ya tiene `MAX_EN_CURSO` en la cola y la
    cuota de corridas (`exigir_cuota_del_dia`). La ruta lo llama **antes** de leer el cuerpo;
    `crear_importacion` lo repite bajo los candados de `bloquear_cuota`."""
    if await contar_en_curso(sesion, restaurante_id) >= MAX_EN_CURSO:
        raise _en_curso_error()
    await exigir_cuota_del_dia(sesion, restaurante_id)


async def _exigir_abierto(sesion: AsyncSession, restaurante_id: UUID) -> None:
    """El 404 de siempre si el restaurante se dio de baja mientras esta petición esperaba (T-4.47,
    AC-44.8). Va **después** de tomar su fila: la ruta lo había visto abierto, y la baja la suelta ya
    apagada. Es otra sentencia porque la que espera el candado no relee lo demás."""
    if not await sesion.scalar(select(Restaurante.activo).where(Restaurante.id == restaurante_id)):
        await sesion.rollback()
        raise _no_encontrada()


async def _borrar_huerfano(almacen: Almacen, clave: str) -> None:
    try:
        async with asyncio.timeout(assets.PLAZO_ALMACEN_SEGUNDOS):
            await almacen.borrar_privado(clave)
    except (ErrorAlmacen, TimeoutError) as error:
        # Se queda en el bucket y ninguna fila lo nombra: la purga de T-4.72 no lo alcanza (03 §7). Su clave, que
        # son dos ids, es lo único con que se le encuentra.
        log.warning(
            "importacion: no se pudo borrar un archivo huérfano: %s (%s)",
            clave,
            type(error).__name__,
        )


def clave_del_archivo(restaurante_id: UUID, importacion_id: UUID, extension: str) -> str:
    return f"importaciones/{restaurante_id}/{importacion_id}.{extension}"


@dataclass(frozen=True)
class Alta:
    importacion: ImportacionMenu
    repetida: bool  # el intento ya la había creado: ahora no se escribió nada


async def la_de_ese_intento(
    sesion: AsyncSession, restaurante_id: UUID, clave: str
) -> ImportacionMenu | None:
    """La importación que ya creó ese intento en ese restaurante, como está ahora; `None` si no creó ninguna."""
    guardada = await idempotencia.buscar(
        sesion, idempotencia.ambito(OPERACION_SUBIR, restaurante_id), clave
    )
    if guardada is None:
        return None
    return await sesion.scalar(
        select(ImportacionMenu).where(
            ImportacionMenu.id == UUID(guardada.respuesta["importacion_id"]),
            ImportacionMenu.restaurante_id == restaurante_id,
        )
    )


async def crear_importacion(
    sesion: AsyncSession,
    usuario_id: UUID,
    restaurante_id: UUID,
    datos: bytes,
    almacen: Almacen,
) -> ImportacionMenu:
    """`dar_de_alta` sin la clave de un intento: la semilla y las pruebas. Llamarla dos veces lee dos veces."""
    return (
        await dar_de_alta(sesion, usuario_id, restaurante_id, datos, almacen, clave=None)
    ).importacion


async def dar_de_alta(
    sesion: AsyncSession,
    usuario_id: UUID,
    restaurante_id: UUID,
    datos: bytes,
    almacen: Almacen,
    *,
    clave: str | None,
) -> Alta:
    """Valida, guarda el archivo y crea la importación `pendiente` (AC-25.1), o devuelve la que ya creó la
    misma `clave`.

    Llega **sin conexión retenida** (la ruta soltó la sesión antes de leer el cuerpo): la
    validación y el almacén corren sin ella y sólo al final se vuelve a comprobar que el
    restaurante siga siendo del operador (404 si no) y se escribe la fila.

    Desde que el archivo se guarda hasta que su fila se escribe, **cualquier** fallo lo borra: sin
    fila, nada más sabe que existe (la purga de T-4.72 parte de las filas). El `commit()` queda fuera
    a propósito: si falla no se sabe si confirmó, y borrarlo podría dejar una fila sin su archivo.

    La clave se busca después de comprobar que el restaurante siga siendo suyo (la de otro no se enseña) y antes
    del cupo: con su propia importación contada, el rechazo le diría al panel que no se hizo."""
    archivo = await _preparar_en_cola(datos)
    importacion_id = uuid4()
    suyo = clave_del_archivo(restaurante_id, importacion_id, archivo.extension)
    try:
        async with asyncio.timeout(assets.PLAZO_ALMACEN_SEGUNDOS):
            await almacen.guardar_privado(suyo, archivo.datos, archivo.tipo_mime)
    except (ErrorAlmacen, TimeoutError) as error:
        log.error("importacion: no se pudo guardar el archivo: %s", type(error).__name__)
        raise ErrorCarta("ALMACEN_NO_DISPONIBLE", MENSAJE_ALMACEN, 503) from error
    try:
        if await operadores.restaurante_del_usuario(sesion, usuario_id, restaurante_id) is None:
            raise _no_encontrada()
        # Candados: dos subidas a la vez no saltan el cupo ni la cuota (la segunda espera y
        # cuenta la fila de la primera).
        await bloquear_cuota(sesion, restaurante_id)
        hecha = await la_de_ese_intento(sesion, restaurante_id, clave) if clave else None
        if hecha is not None:
            await sesion.commit()  # suelta el restaurante antes de esperar al almacén
            await _borrar_huerfano(almacen, suyo)
            return Alta(hecha, repetida=True)
        await _exigir_abierto(sesion, restaurante_id)
        await exigir_cupo(sesion, restaurante_id)
        importacion = ImportacionMenu(
            id=importacion_id,
            restaurante_id=restaurante_id,
            solicitado_por=usuario_id,
            archivo_url=suyo,
            archivo_tipo=archivo.tipo_mime,
            paginas=archivo.paginas,
            estado=EstadoImportacion.pendiente,
        )
        sesion.add(importacion)
        await sesion.flush()
        if clave:
            await idempotencia.guardar(
                sesion,
                idempotencia.ambito(OPERACION_SUBIR, restaurante_id),
                clave,
                202,
                {"importacion_id": str(importacion_id)},
            )
    except Exception:
        # Antes que el archivo: el almacén se espera sin candado ni conexión.
        with contextlib.suppress(Exception):  # con la base caída tampoco hay qué deshacer
            await sesion.rollback()
        await _borrar_huerfano(almacen, suyo)
        raise
    await sesion.commit()
    await sesion.refresh(importacion)
    log.info(
        "importacion: creada %s (%s, %d páginas, %d bytes)",
        importacion.id,
        archivo.tipo_mime,
        archivo.paginas,
        len(archivo.datos),
    )
    return Alta(importacion, repetida=False)


async def obtener(
    sesion: AsyncSession, restaurante_id: UUID, importacion_id: UUID, *, bloquear: bool = False
) -> ImportacionMenu:
    """La importación si es de ese restaurante; 404 idéntico si no existe, es ajena o ya se borró."""
    consulta = select(ImportacionMenu).where(
        ImportacionMenu.id == importacion_id, ImportacionMenu.restaurante_id == restaurante_id
    )
    if bloquear:
        consulta = consulta.with_for_update().execution_options(populate_existing=True)
    importacion = await sesion.scalar(consulta)
    if importacion is None:
        raise _ya_no_esta()
    return importacion


async def reintentar(
    sesion: AsyncSession, restaurante_id: UUID, importacion_id: UUID
) -> ImportacionMenu:
    """`fallido` → `pendiente` (AC-25.4). 409 si no falló o ya agotó sus corridas, 409
    `IMPORTACION_EN_CURSO` con el cupo de en curso lleno (revisión F1); la corrida nueva cuenta
    en la cuota del día (revisión A7: el 429 de `exigir_cuota_del_dia`)."""
    await bloquear_cuota(sesion, restaurante_id)
    await _exigir_abierto(sesion, restaurante_id)
    importacion = await obtener(sesion, restaurante_id, importacion_id, bloquear=True)
    if await contar_en_curso(sesion, restaurante_id) >= MAX_EN_CURSO:
        # Revisión F1: reintentar también respeta el cupo de en curso.
        await sesion.rollback()
        raise _en_curso_error()
    if importacion.estado is not EstadoImportacion.fallido:
        await sesion.rollback()
        raise ErrorCarta("IMPORTACION_NO_REINTENTABLE", MENSAJE_NO_REINTENTABLE, 409)
    if importacion.intentos >= MAX_CORRIDAS:
        await sesion.rollback()
        raise ErrorCarta(
            "IMPORTACION_SIN_REINTENTOS", MENSAJE_SIN_CORRIDAS, 409, {"intentos": MAX_CORRIDAS}
        )
    try:
        await exigir_cuota_del_dia(sesion, restaurante_id)
    except ErrorCarta:
        await sesion.rollback()
        raise
    importacion.estado = EstadoImportacion.pendiente
    importacion.error_mensaje = None
    importacion.resultado = None
    importacion.propuestas = None
    importacion.iniciado_en = None
    importacion.finalizado_en = None
    await sesion.commit()
    await sesion.refresh(importacion)
    return importacion


# ---------------------------------------------------------------------------
# Confirmar
# ---------------------------------------------------------------------------


def _invalido(campo: str, mensaje: str, tipo: str) -> ErrorCarta:
    return ErrorCarta(
        "PAYLOAD_INVALIDO",
        mensaje,
        422,
        {"errores": [{"campo": campo, "mensaje": mensaje, "tipo": tipo}]},
    )


def _llave_nombre(nombre: str) -> str:
    """«  Tacos  al Pastor» y «tacos al pastor» son el mismo nombre."""
    return " ".join(nombre.split()).casefold()


def validar_revisado(revisado: ResultadoImportacion) -> None:
    """Lo que el esquema no puede decir: precio presente, nombres sin repetir, tope total.
    El primer problema sale como 422 con el campo (`body.categorias.<i>…`)."""
    total = sum(len(c.platillos) for c in revisado.categorias)
    if total == 0:
        raise _invalido(
            "body.categorias", "El borrador no tiene ningún platillo que confirmar.", "vacio"
        )
    if total > MAX_PLATILLOS_POR_CONFIRMACION:
        raise _invalido(
            "body.categorias",
            f"Caben hasta {MAX_PLATILLOS_POR_CONFIRMACION} platillos; reduce la carta a "
            f"{MAX_PLATILLOS_POR_CONFIRMACION} platillos.",
            "demasiados_platillos",
        )
    categorias_vistas: set[str] = set()
    for i, categoria in enumerate(revisado.categorias):
        llave = _llave_nombre(categoria.nombre)
        if llave in categorias_vistas:
            raise _invalido(
                f"body.categorias.{i}.nombre",
                f"La categoría «{categoria.nombre}» está repetida; únelas o cambia el nombre.",
                "nombre_repetido",
            )
        categorias_vistas.add(llave)
        platillos_vistos: set[str] = set()
        for j, platillo in enumerate(categoria.platillos):
            base = f"body.categorias.{i}.platillos.{j}"
            if platillo.precio is None:
                raise _invalido(
                    f"{base}.precio",
                    f"Falta el precio de «{platillo.nombre}».",
                    "precio_requerido",
                )
            llave = _llave_nombre(platillo.nombre)
            if llave in platillos_vistos:
                raise _invalido(
                    f"{base}.nombre",
                    f"«{platillo.nombre}» está repetido en «{categoria.nombre}».",
                    "nombre_repetido",
                )
            platillos_vistos.add(llave)


def _platillo_en(
    revisado: ResultadoImportacion, lugar: NoLoLlevaImportado | QueLlevaImportado, campo: str
) -> PlatilloImportado:
    """El platillo que ocupa ese lugar **en el cuerpo**; 422 si no hay ninguno."""
    categorias = revisado.categorias
    if lugar.categoria < len(categorias):
        platillos = categorias[lugar.categoria].platillos
        if lugar.platillo < len(platillos):
            return platillos[lugar.platillo]
    raise _invalido(campo, MENSAJE_RESPUESTA_SIN_PLATILLO, "respuesta_sin_platillo")


def casar_que_lleva(
    revisado: ResultadoImportacion, entradas: Sequence[QueLlevaImportado]
) -> dict[int, str | None]:
    """El «¿Qué lleva?» de cada platillo, por `id()`, casado como `casar_respuestas`. Dos para el mismo son
    422: no hay forma de saber cuál dejó el dueño."""
    casados: dict[int, str | None] = {}
    for n, entrada in enumerate(entradas):
        campo = f"body.que_lleva.{n}"
        platillo = _platillo_en(revisado, entrada, campo)
        if id(platillo) in casados:
            raise _invalido(campo, MENSAJE_RESPUESTA_SIN_PLATILLO, "respuesta_repetida")
        casados[id(platillo)] = entrada.que_lleva
    return casados


def casar_respuestas(
    revisado: ResultadoImportacion, respuestas: Sequence[NoLoLlevaImportado]
) -> dict[int, list[dict[str, str]]]:
    """Los «No lo lleva» de cada platillo, por `id()` del platillo del cuerpo. Cada respuesta dice el suyo
    por el lugar que ocupa **en el cuerpo**: se casan antes de ordenar las categorías (Spec 009). Una que
    no casa es 422: guardada en otro platillo, callaría un alérgeno que ése sí lleva."""
    casadas: dict[int, list[dict[str, str]]] = {}
    for n, respuesta in enumerate(respuestas):
        platillo = _platillo_en(revisado, respuesta, f"body.no_lo_lleva.{n}")
        suyas = casadas.setdefault(id(platillo), [])
        nueva = {"alergeno": respuesta.alergeno, "trozo": respuesta.trozo}
        if nueva not in suyas:
            suyas.append(nueva)
        if len(suyas) > MAX_NO_LO_LLEVA:
            raise _invalido(
                f"body.no_lo_lleva.{n}",
                f"Caben hasta {MAX_NO_LO_LLEVA} respuestas por platillo.",
                "demasiadas_respuestas",
            )
    return casadas


def _precio_texto(precio: Decimal) -> str:
    entero = precio == precio.to_integral_value()
    return f"${precio:,.0f}" if entero else f"${precio:,.2f}"


def descripcion_con_variantes(platillo: PlatilloImportado) -> str | None:
    """La descripción y, en otra línea, las variantes («Chica $45 · Grande $65»)."""
    texto = platillo.descripcion or ""
    if platillo.variantes:
        linea = " · ".join(f"{v.nombre} {_precio_texto(v.precio)}" for v in platillo.variantes)
        texto = f"{texto}\n{linea}" if texto else linea
    if len(texto) > MAX_DESCRIPCION:
        texto = texto[: MAX_DESCRIPCION - 1].rstrip() + "…"
    return texto or None


async def _categorias_activas(
    sesion: AsyncSession,
    restaurante_id: UUID,
    nombres: Sequence[str],
    sin_esperar: bool = False,
) -> dict[str, CategoriaMenu]:
    """Las categorías activas del restaurante con esos nombres, por el nombre **como se pidió**.
    Las dos mitades las baja la base: Python no decide si dos nombres son el mismo.

    Las toma `FOR SHARE` hasta el final de la transacción (T-4.44): si el dueño está dando de baja
    una, espera a saber cómo acabó y ya no la devuelve, y ninguna se da de baja mientras se le
    agregan platillos. Van por id, como `menu.reordenar_categorias`. `sin_esperar` es para quien ya
    tiene otras tomadas y pediría ésta fuera de ese orden: la que alguien tenga en la mano no sale."""
    pedidos = select(func.unnest(cast(list(nombres), ARRAY(Text))).label("nombre")).subquery()
    filas = await sesion.execute(
        select(pedidos.c.nombre, CategoriaMenu)
        .join(
            CategoriaMenu,
            func.lower(func.btrim(CategoriaMenu.nombre))
            == func.lower(func.btrim(pedidos.c.nombre)),
        )
        .where(CategoriaMenu.restaurante_id == restaurante_id, CategoriaMenu.activa.is_(True))
        .order_by(CategoriaMenu.id)
        .with_for_update(read=True, of=CategoriaMenu, skip_locked=sin_esperar)
        .execution_options(populate_existing=True)
    )
    return {pedido: categoria for pedido, categoria in filas}


# Cada vuelta de más pide que el dueño haya creado **y** dado de baja la misma categoría entre dos
# sentencias seguidas, o que la esté cambiando de lugar en este instante.
MAX_VUELTAS_CATEGORIA = 3


async def _crear_o_reutilizar(
    sesion: AsyncSession, restaurante_id: UUID, nombre: str, orden: int
) -> tuple[CategoriaMenu, bool]:
    """La categoría nueva y `True`, o la activa con ese nombre que apareció mientras tanto y
    `False`. `menu.crear_categoria` no toma el restaurante, así que puede estar creando la misma:
    el `INSERT` la espera en el índice del nombre y, si quedó, la lectura siguiente ya la ve. Sólo
    da otra vuelta si en medio la dieron de baja o alguien más la tiene en la mano (reordenar, que
    además puede estar esperando una de las nuestras), y a la tercera se rinde con 409 sin dejar
    nada escrito ni tomado: girar aquí detendría a todo el que cuente en este restaurante."""
    for _ in range(MAX_VUELTAS_CATEGORIA):
        creada = await sesion.scalar(
            insert(CategoriaMenu)
            .values(restaurante_id=restaurante_id, nombre=nombre, orden=orden)
            .on_conflict_do_nothing(
                index_elements=[CategoriaMenu.restaurante_id, text("lower(btrim(nombre))")],
                index_where=text("activa"),
            )
            .returning(CategoriaMenu)
        )
        if creada is not None:
            return creada, True
        ya_estaba = (await _categorias_activas(sesion, restaurante_id, [nombre], True)).get(nombre)
        if ya_estaba is not None:
            return ya_estaba, False
    await sesion.rollback()
    raise ErrorCarta("CONFLICTO", MENSAJE_MENU_CAMBIANDO, 409)


async def _siguiente_orden(sesion: AsyncSession, consulta: Any) -> int:
    ultimo = await sesion.scalar(consulta)
    return int(ultimo or 0) + 1


async def _categorias_de_la_carta(
    sesion: AsyncSession, restaurante_id: UUID, nombres: Sequence[str]
) -> tuple[list[CategoriaMenu], list[CategoriaMenu]]:
    """La categoría de cada nombre, en el orden de la carta, y cuáles se crearon aquí.

    Las que ya estaban no se mueven y las nuevas van al final, en el orden de la carta. Su `orden`
    se vuelve a contar cuando ya están todas: si el dueño creó una mientras tanto, tiene el número
    que aquí se había calculado al empezar, y con un empate el listado desempata por nombre."""
    existentes = await _categorias_activas(sesion, restaurante_id, nombres)
    ultimo = select(func.max(CategoriaMenu.orden)).where(
        CategoriaMenu.restaurante_id == restaurante_id
    )
    primera = await _siguiente_orden(sesion, ultimo)
    categorias: list[CategoriaMenu] = []
    nuevas: list[CategoriaMenu] = []
    for nombre in nombres:
        categoria = existentes.get(nombre)
        if categoria is None:
            categoria, creada = await _crear_o_reutilizar(
                sesion, restaurante_id, nombre, primera + len(nuevas)
            )
            if creada:
                nuevas.append(categoria)
        categorias.append(categoria)
    if nuevas:
        ajenas = ultimo.where(CategoriaMenu.id.not_in([c.id for c in nuevas]))
        for posicion, nueva in enumerate(nuevas, start=await _siguiente_orden(sesion, ajenas)):
            nueva.orden = posicion  # sin cambio no hay `UPDATE`
    return categorias, nuevas


async def confirmar(
    sesion: AsyncSession,
    restaurante_id: UUID,
    importacion_id: UUID,
    revisado: ResultadoImportacion,
    cache: CacheMenu | None = None,
    ahora: datetime | None = None,
    no_lo_lleva: Sequence[NoLoLlevaImportado] = (),
    que_lleva: Sequence[QueLlevaImportado] = (),
) -> ImportacionMenu:
    """Crea categorías y platillos del borrador revisado en una transacción (AC-25.3).

    `no_lo_lleva` son las respuestas del dueño en la revisión (`casar_respuestas`) y `que_lleva` lo que puso en
    ese renglón (`casar_que_lleva`): van a su platillo y **no** al borrador guardado, que rechaza las claves
    que no conoce. Lo que el modelo propuso y nadie tocó se borra aquí (AC-47.23); el registro sólo cuenta
    cuántas eran y cuántas quedaron tocadas.

    Bloquea primero la fila del restaurante (revisión B1): dos confirmaciones de importaciones
    distintas no repiten `orden` ni chocan al crear la misma categoría nueva; la segunda
    espera y ve la categoría de la primera (y la reutiliza). Orden de candados: restaurante y
    después importación, el mismo que al crear una (`crear_importacion`).

    El candado es `FOR NO KEY UPDATE`: nadie espera para entrar a una mesa mientras se confirma
    (T-4.49). El menú que se edita a mano tampoco: ver `_crear_o_reutilizar`."""
    await sesion.execute(
        select(Restaurante.id)
        .where(Restaurante.id == restaurante_id)
        .with_for_update(key_share=True)
    )
    await _exigir_abierto(sesion, restaurante_id)
    importacion = await obtener(sesion, restaurante_id, importacion_id, bloquear=True)
    if importacion.estado is EstadoImportacion.confirmado:
        await sesion.rollback()
        raise ErrorCarta("IMPORTACION_YA_CONFIRMADA", MENSAJE_YA_CONFIRMADA, 409)
    if importacion.estado is not EstadoImportacion.listo:
        estado = importacion.estado.value  # antes del `rollback()`, que lo expira
        # Una `listo` sólo pasa a `fallido` si la purga la apartó (T-4.80): su mensaje dice qué hacer.
        mensaje = importacion.error_mensaje or MENSAJE_NO_LISTA
        await sesion.rollback()
        raise ErrorCarta("IMPORTACION_NO_LISTA", mensaje, 409, {"estado": estado})
    try:
        validar_revisado(revisado)
        respuestas = casar_respuestas(revisado, no_lo_lleva)
        renglones = casar_que_lleva(revisado, que_lleva)
    except ErrorCarta:
        await sesion.rollback()
        raise

    # Orden de la carta: por `orden` y, a igual `orden`, como vinieron.
    carta = sorted(revisado.categorias, key=lambda c: c.orden)
    categorias, nuevas = await _categorias_de_la_carta(
        sesion, restaurante_id, [c.nombre for c in carta]
    )
    siguiente_platillo = dict.fromkeys((c.id for c in nuevas), 1)
    for importada, categoria in zip(carta, categorias, strict=True):
        orden_platillo = siguiente_platillo.get(categoria.id) or await _siguiente_orden(
            sesion, select(func.max(Platillo.orden)).where(Platillo.categoria_id == categoria.id)
        )
        ilustracion = clave_para_categoria(categoria.nombre)
        for platillo in importada.platillos:
            assert platillo.precio is not None  # `validar_revisado`
            sesion.add(
                Platillo(
                    restaurante_id=restaurante_id,
                    categoria_id=categoria.id,
                    nombre=platillo.nombre,
                    descripcion=descripcion_con_variantes(platillo),
                    precio=platillo.precio,
                    imagen_tipo=TipoImagen.ilustracion_categoria,
                    ilustracion_clave=ilustracion,
                    alergenos=_sin_claves_repetidas(list(platillo.alergenos_sugeridos)),
                    etiquetas=_sin_claves_repetidas(list(platillo.etiquetas_sugeridas)),
                    no_lo_lleva=respuestas.get(id(platillo), []),
                    que_lleva=renglones.get(id(platillo)),
                    orden=orden_platillo,
                )
            )
            orden_platillo += 1
        siguiente_platillo[categoria.id] = orden_platillo

    importacion.estado = EstadoImportacion.confirmado
    importacion.confirmado_en = ahora or datetime.now(UTC)
    # Sólo los campos del borrador: el cuerpo de `confirmar` trae más, y con una clave que no conoce la
    # versión anterior no podría abrirlo (Spec 009, «Marcha atrás»).
    importacion.resultado = revisado.model_dump(
        mode="json", include=set(ResultadoImportacion.model_fields)
    )
    propuestas = propuestas_de_la_lectura(importacion.propuestas, importacion.iniciado_en)
    importacion.propuestas = None
    await menu.confirmar(sesion, restaurante_id, cache)
    await sesion.refresh(importacion)
    log.info(
        "importacion: confirmada %s (%d categorías, %d platillos, %d cosas propuestas, %d tocadas)",
        importacion.id,
        len(revisado.categorias),
        sum(len(c.platillos) for c in revisado.categorias),
        sum(len(p.cosas) for p in propuestas),
        sum(e.tocadas for e in que_lleva),
    )
    return importacion
