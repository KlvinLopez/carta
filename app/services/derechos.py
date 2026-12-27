"""Quitar los datos de una persona que lo pide, y vaciar las notas a los 30 días (T-4.108, Spec 010,
ADR-026; AC-48.1 a AC-48.7). Sin FastAPI. Lo usan `scripts/derechos.py`, que corre alguien de Carta
dentro del contenedor (05 §11), y `sesion.TrabajoPeriodico`.

**La puerta.** Vaciar la nota de un pedido confirmado es lo único que la base deja cambiar además de
cancelarlo (INV-3, `0027`), y sólo con `carta.vaciar_notas` abierta. `_puerta_de_las_notas` es el
**único** sitio de `app/` que la abre (`tests/unit/test_derechos_vigilancia.py`): dentro de la
transacción y para una sola sentencia.

**Se quita lo que dice quién es y se conserva lo que pasó.** De quien comió: el apodo, sus notas, los
minutos que vio el menú, su conteo de uso y lo que se guardó para repetir un pedido. Quedan los
platillos, los precios, la cuenta, la propina y las horas: su lugar se lee «Comensal». También se puede
borrar **sólo su conteo de uso** (`uso-…`, AC-48.13), que es lo que promete el aviso. Del personal y
del dueño: el nombre, con qué entraban y cómo encontrarlos; cada acción conserva su hora y su autor,
sin nombre. Qué tabla guarda qué está en 03 §5.2, y una prueba falla con una columna sin clasificar.

**De quién es un aparato** lo decide quien lee: su nombre lo escribe el dueño como quiere, y ninguna
regla acierta con todos. La ficha los enseña todos, se renombran solos los que no dejan duda y los demás
se incluyen a mano, con su código.

**Corregir** (AC-48.14): sólo el apodo de quien comió, cuando su mesa ya se liberó. Nunca le pone uno a
quien ya se le quitó.

**De una en una.** Se busca, se elige un número y se quita. Nada se quita por apodo: dos personas se
pueden llamar igual. Las búsquedas no escriben, y ni el apodo ni el nombre viajan a la base: se comparan
aquí. **De una persona este módulo no registra nada**: lo que lee sale sólo por lo que regresa, y sus
clases no enseñan su contenido al imprimirse.

**La constancia** dice qué fila se quitó y qué día, nunca de quién era. Vive fuera de la base porque su
trabajo es sobrevivirla: al restaurar una copia de antes, `repetir` vuelve a quitar lo mismo.

**Candados.** De quien comió, los de `orden.py`: la sesión `FOR UPDATE`, el miembro y sus ítems. Del
personal, los de `personal.py`: el restaurante y la persona. Del dueño, sus restaurantes por id y su
cuenta: en ese orden, porque cambiar `firebase_uid` la toma entera y quien ya tiene un restaurante pide
la cuenta por su llave foránea. Todo con plazo. **La tanda de las notas no espera a nadie**: se salta lo
que otro tenga tomado y vuelve por ello en la vuelta siguiente, así que no puede abrazarse con quien
cancela o sirve ese platillo.
"""

from __future__ import annotations

import hashlib
import logging
import unicodedata
from collections import Counter
from collections.abc import AsyncIterator, Iterator, Mapping, Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from enum import StrEnum
from time import monotonic
from typing import Any
from uuid import UUID

from pydantic import TypeAdapter, ValidationError
from sqlalchemy import and_, delete, exists, func, or_, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core import idempotencia
from app.db.models import (
    SIN_PIN,
    AparatoPersonal,
    ClaveIdempotencia,
    Comanda,
    ComandaOrden,
    ComprobacionCorreo,
    EventoAnalitica,
    ItemOrden,
    LlamadaMesero,
    LlaveMesa,
    LoteAnalitica,
    MarcaCiclo,
    Mesa,
    MiembroSesion,
    OperadorRestaurante,
    OrdenPersonal,
    PersonalRestaurante,
    Platillo,
    Restaurante,
    SesionGrupal,
    SolicitudEntrada,
    SuscripcionAviso,
    Usuario,
    VisitaAnalitica,
)
from app.schemas.sesion import MAX_ALIAS, Alias
from app.services import aparatos as servicio_aparatos
from app.services import avisos, orden, permisos
from app.services import sesion as servicio_sesion
from app.services.analitica import ZONA_POR_OMISION, zona_de
from app.services.ciclo import ESTADOS_COMANDA_NO_TERMINAL
from app.services.listas_fijas import en_fijos, no_en_fijos
from app.services.metricas import limites

log = logging.getLogger("carta.derechos")

# AC-48.6 [supuesto de la Spec 010]. Lo repiten el aviso de privacidad y el inventario
# (`docs/legal/`): es una promesa y no un ajuste, así que cambian juntos.
DIAS_DE_NOTAS = 30
PLAZO_DE_NOTAS = timedelta(days=DIAS_DE_NOTAS)

# [supuestos] Una tanda de 500 tarda menos de 0.2 s (04 §11, fila T-4.108).
# La vuelta va antes que G1 en el mismo trabajo: con la base
# atorada lo atrasa como mucho los dos plazos juntos, 15 s.
PLAZO_TANDA_MS = 5_000
PLAZO_VUELTA_S = 10.0
PLAZO_CANDADO_MS = 5_000
PLAZO_SENTENCIA_MS = 15_000
# AC-48.1 [supuesto]: cuánto se puede equivocar quien dice a qué hora fue.
MARGEN_DE_LA_HORA = timedelta(hours=2)

NOMBRE_NEUTRO = "Alguien que ya no trabaja aquí"
APARATO_NEUTRO = "Aparato"
LETRAS_DE_UN_NOMBRE = 3  # con menos («Li») puede ser otra cosa
# Sin acentos, como las deja `_palabras`: partículas, tratamientos y modelos («iPhone 15 Pro Max»).
PALABRAS_DE_NADIE = frozenset(
    {
        "de", "la", "el", "del", "las", "los", "san", "dos", "das", "von", "van", "der",
        "don", "dona", "sr", "sra", "srta", "senor", "senora", "chef", "jefe", "jefa",
        "max", "pro", "plus", "mini", "ultra", "lite",
    }
)  # fmt: skip
# Hay quien se apellida así, y así se llama también lo que está en la barra.
PALABRAS_DE_UN_LUGAR = frozenset(
    {
        "bar", "barra", "bodega", "caja", "capitan", "celular", "centro", "cocina", "entrada",
        "fondo", "jardin", "mesa", "mesero", "norte", "patio", "piso", "puerta", "sala", "salon", "sur",
        "tableta", "telefono", "terraza",
    }
)  # fmt: skip

OTRA_ALTA = (
    "Su restaurante está dado de baja: si se vuelve a abrir y esta persona sigue ahí, hay que darla de "
    "alta otra vez."
)

SIN_DUENO = "se queda sin dueño: si se vuelve a abrir, antes hay que darle otro"

MESA_ABIERTA = "la mesa sigue abierta"
FALTA_LA_COCINA = (
    "la cocina todavía necesita una nota suya. Pide al restaurante que sirva ese platillo (si la ronda "
    "no ha salido, que la mande antes), o que libere la mesa, y corre otra vez la misma línea."
)
# El restaurante no puede mandar una ronda que nadie ha confirmado (409 `SIN_ORDENES_CONFIRMADAS`).
TODAVIA_LO_ARMA = (
    "esa persona sigue en la mesa y todavía no pide un platillo con una nota suya. Dile que borre la "
    "nota en su teléfono, o espera a que el restaurante libere la mesa, y corre otra vez la misma línea."
)


class Rechazo(Exception):
    """No se hizo nada; el mensaje es para quien corre el comando y no lleva datos de nadie.
    `se_puede_insistir`: si `de_todos_modos` lo salta."""

    def __init__(self, mensaje: str, *, se_puede_insistir: bool = False) -> None:
        super().__init__(mensaje)
        self.se_puede_insistir = se_puede_insistir


# ---------------------------------------------------------------------------
# De quién se habla: el número y la constancia
# ---------------------------------------------------------------------------


class Clase(StrEnum):
    comensal = "comensal"
    uso = "uso"  # sólo el conteo de uso de quien comió: el id es el de su lugar
    personal = "personal"
    dueno = "dueno"


@dataclass(frozen=True)
class Numero:
    """Una persona, sin decir quién es: qué fila es la suya. `comensal-3f1c…`."""

    clase: Clase
    id: UUID

    def __str__(self) -> str:
        return f"{self.clase.value}-{self.id}"

    @classmethod
    def leer(cls, valor: str) -> Numero:
        clase, _, resto = valor.strip().lower().partition("-")
        try:
            numero = cls(Clase(clase), UUID(resto))
        except ValueError:
            numero = None
        if numero is None or str(numero) != valor.strip().lower():
            raise Rechazo(
                "Ese número no está completo. Cópialo entero de la búsqueda: empieza con "
                "«comensal-», «uso-», «personal-» o «dueno-»."
            )
        return numero


@dataclass(frozen=True)
class Constancia:
    """Lo que se guarda fuera de la base para volver a quitar tras restaurar una copia (AC-48.4)."""

    numero: Numero
    dia: date

    def _suma(self) -> str:
        """Seis cifras para notar un renglón mal copiado; no protegen de nada más."""
        return hashlib.sha256(f"{self.numero}-{self.dia:%Y%m%d}".encode()).hexdigest()[:6]

    def __str__(self) -> str:
        return f"constancia-{self.numero}-{self.dia:%Y%m%d}-{self._suma()}"

    @classmethod
    def leer(cls, valor: str) -> Constancia:
        limpio = valor.strip().lower()
        try:
            inicio, dia, _ = limpio.rsplit("-", 2)
            constancia = cls(
                Numero.leer(inicio.removeprefix("constancia-")),
                datetime.strptime(dia, "%Y%m%d").replace(tzinfo=UTC).date(),
            )
        except (ValueError, Rechazo):
            constancia = None
        if constancia is None or str(constancia) != limpio:
            raise Rechazo("Esa constancia no está completa. Cópiala entera, en una sola línea.")
        return constancia


@dataclass(frozen=True)
class Quitado:
    """Qué cambió: cuántos, nunca qué decían. `avisos` es lo que queda por hacer a mano."""

    constancia: Constancia
    cuentas: tuple[tuple[str, int], ...]
    avisos: tuple[str, ...] = ()
    aparatos: tuple[str, ...] = ()  # los códigos que se incluyeron a mano

    @property
    def para_guardar(self) -> str:
        """La constancia, y con ella lo que se incluyó a mano: en una copia nadie lo volvería a decir."""
        return " ".join([str(self.constancia), *(f"--aparato {c}" for c in self.aparatos)])

    @property
    def habia(self) -> bool:
        return any(cuantos for _, cuantos in self.cuentas)


# ---------------------------------------------------------------------------
# La puerta de las notas
# ---------------------------------------------------------------------------


@asynccontextmanager
async def _puerta_de_las_notas(sesion: AsyncSession) -> AsyncIterator[None]:
    """Deja vaciar notas confirmadas en esta transacción, sólo dentro del bloque. Si el bloque lanza no
    se cierra a mano: la transacción quedó rota y al deshacerla vuelve el valor que tenía."""
    await sesion.execute(text("SELECT set_config('carta.vaciar_notas', 'si', true)"))
    yield
    await sesion.execute(text("SELECT set_config('carta.vaciar_notas', '', true)"))


# ---------------------------------------------------------------------------
# Las notas, solas a los 30 días (AC-48.6)
# ---------------------------------------------------------------------------

# Los 30 días corren desde que se confirmó. La de un pedido que nadie confirmó se borra con él al liberar
# la mesa; las que aun así quedan cuentan desde que se fue (quien salió de una mesa que sigue abierta), desde
# que dejó su cuenta en ella (`flotante`) o desde que terminó (una mesa que cerró
# `deploy/rollback/v0.1.0.sql`). Una que arma alguien que sigue en una mesa abierta no se toca nunca:
# acaba de escribirla.
#
# Parte de los ítems **con nota** (`idx_item_con_nota`), así que cuesta lo que las notas que hay y no los
# 24 meses de pedidos. Cómo cruza sus órdenes lo decide el planeador: obligarlo a buscarlas una por una
# (`LATERAL … OFFSET 0`) las leía todas por cada nota con la base casi vacía. Lo que otro tenga tomado se
# salta. La CTE va `MATERIALIZED`: un `LIMIT` dentro de `IN` se reevaluaría (lección de `cerrar_huerfanas`).
_SQL_TANDA = text(
    "WITH viejas AS MATERIALIZED ("
    "  SELECT i.id FROM item_orden i JOIN orden_personal o ON o.id = i.orden_id"
    "  WHERE i.notas IS NOT NULL AND coalesce(o.confirmada_en, ("
    "    SELECT coalesce(m.retirado_en, CASE m.estado WHEN 'flotante' THEN ("
    "      SELECT max(k.ocurrido_en) FROM marca_ciclo k"
    "      WHERE k.miembro_id = m.id AND k.paso = 'comensal_flotante') END, s.fin) FROM miembro_sesion m"
    "    JOIN sesion_grupal s ON s.id = m.sesion_id WHERE m.id = o.miembro_id)) < :corte"
    "  LIMIT :lote FOR UPDATE OF i SKIP LOCKED) "
    "UPDATE item_orden i SET notas = NULL FROM viejas WHERE i.id = viejas.id"
)


async def vaciar_una_tanda(sesion: AsyncSession, *, lote: int, ahora: datetime) -> int:
    """Vacía hasta `lote` notas de pedidos confirmados hace más de `PLAZO_DE_NOTAS`, también las de un
    platillo cancelado y las de una mesa que nadie ha liberado. Confirma; regresa cuántas."""
    await _plazos(sesion, sentencia_ms=PLAZO_TANDA_MS)
    async with _puerta_de_las_notas(sesion):
        resultado = await sesion.execute(
            _SQL_TANDA, {"corte": ahora - PLAZO_DE_NOTAS, "lote": lote}
        )
    await sesion.commit()
    return _filas(resultado)


async def vaciar_notas_viejas(
    fabrica: async_sessionmaker[AsyncSession], *, lote: int, ahora: datetime
) -> int:
    """El paso de `TrabajoPeriodico`: por tandas, cada una en su transacción y con su conexión, hasta
    que no quede nada o pase `PLAZO_VUELTA_S`; lo demás, en la vuelta siguiente. La primera vez
    encuentra de golpe todo lo atrasado. Dos workers a la vez se lo reparten."""
    total = 0
    limite = monotonic() + PLAZO_VUELTA_S
    while monotonic() < limite:
        async with fabrica() as sesion:
            vaciadas = await vaciar_una_tanda(sesion, lote=lote, ahora=ahora)
        total += vaciadas
        if vaciadas < lote:
            break
    if total:
        log.info("notas vaciadas a los %d días: %d", DIAS_DE_NOTAS, total)
    return total


# ---------------------------------------------------------------------------
# Lo común
# ---------------------------------------------------------------------------


def _filas(resultado: Any) -> int:
    return int(getattr(resultado, "rowcount", 0) or 0)


async def _plazos(sesion: AsyncSession, *, sentencia_ms: int = PLAZO_SENTENCIA_MS) -> None:
    await sesion.execute(text(f"SET LOCAL lock_timeout = '{PLAZO_CANDADO_MS}ms'"))
    await sesion.execute(text(f"SET LOCAL statement_timeout = '{sentencia_ms}ms'"))


def _palabras(valor: str) -> list[str]:
    """Las palabras de un nombre sin acentos, mayúsculas ni adornos: «José 🌮» → `["jose"]`."""
    sin_marcas = "".join(
        c for c in unicodedata.normalize("NFKD", valor) if not unicodedata.combining(c)
    ).casefold()
    return "".join(c if c.isalnum() else " " for c in sin_marcas).split()


def se_llaman_igual(uno: str, otro: str) -> bool:
    """Dos apodos o nombres, como los compararía una persona. Uno sin letras ni cifras (sólo
    emojis) se compara tal cual."""
    a, b = _palabras(uno), _palabras(otro)
    return a == b if a or b else uno.strip() == otro.strip()


async def _restaurante(sesion: AsyncSession, slug: str) -> Any:
    """También uno dado de baja: sus personas pueden pedir lo mismo."""
    fila = (
        await sesion.execute(
            select(Restaurante.id, Restaurante.nombre, Restaurante.zona_horaria).where(
                Restaurante.slug == slug.strip().lower()
            )
        )
    ).one_or_none()
    if fila is None:
        raise Rechazo(
            "No hay ningún restaurante con esa dirección. Es lo que sigue a «/staff/» en el enlace del "
            "personal, en Ajustes."
        )
    return fila


# ---------------------------------------------------------------------------
# Quien comió (AC-48.1 a AC-48.4)
# ---------------------------------------------------------------------------


@dataclass(frozen=True, repr=False)
class LoQuePidio:
    cuando: datetime | None  # `None`: todavía lo arma
    cantidad: int
    platillo: str
    subtotal_centavos: int
    nota: str | None
    cancelado: bool


@dataclass(frozen=True, repr=False)
class FichaComensal:
    """Lo que Carta guarda de una persona que comió. Nada de las demás de su mesa."""

    numero: Numero
    apodo: str | None
    mesa: int
    zona_horaria: str
    llego: datetime
    se_fue: datetime | None
    via: str | None
    minutos_menu: int | None
    pidio: tuple[LoQuePidio, ...]
    cuenta_centavos: int
    propina_centavos: int | None
    cerrada_en: datetime | None  # su cuenta
    aviso_en: datetime | None  # «Ya pagué»
    pagada_en: datetime | None
    llamadas: int
    entradas: int  # las llaves de la mesa que dio a otros
    veces: dict[str, int]  # su conteo de uso, sumados sus días
    navegadores: tuple[str, ...]
    eventos: int  # su conteo de antes de T-4.28
    impedimentos: tuple[str, ...]  # los que se saltan insistiendo
    por_que_se_queda_la_nota: str | None  # éste, no
    se_le_sigue_guardando: bool  # sigue en una mesa abierta: su teléfono escribe y cuenta

    @property
    def con_uso(self) -> bool:
        return bool(any(self.veces.values()) or self.navegadores or self.eventos) or (
            self.minutos_menu is not None
        )


@dataclass(frozen=True, repr=False)
class Busqueda:
    restaurante: str
    fichas: tuple[FichaComensal, ...]
    grupos: int  # cuántos grupos tuvo esa mesa ese día: ayuda a notar una mesa o un día equivocado
    # Mesa y cuántas personas más con ese apodo hubo ese día: quien cambió de mesa, o salió y volvió,
    # tiene un lugar en cada una. Sólo se cuentan.
    otras: tuple[tuple[int, int], ...]


async def buscar_comensal(
    sesion: AsyncSession,
    *,
    slug: str,
    dia: date,
    mesa: int,
    apodo: str,
    hora: time | None = None,
) -> Busqueda:
    """Quienes estuvieron en esa mesa ese día (en la zona del restaurante) con ese apodo. No escribe.

    Vale cualquiera que haya estado en algún momento del día: quien llegó a las 23:50 sale en los dos.
    Con `hora` (la del reloj del restaurante), quien estuvo a dos horas o menos de ella, también si eso
    cruza la medianoche."""
    restaurante = await _restaurante(sesion, slug)
    dia_desde, dia_hasta = limites(restaurante.zona_horaria, dia, dia)
    desde, hasta = dia_desde, dia_hasta
    if hora is not None:
        # Al atrasar el reloj hay una hora que pasa dos veces, y valen las dos.
        local = datetime.combine(dia, hora, zona_de(restaurante.zona_horaria))
        puntos = [local.replace(fold=f).astimezone(UTC) for f in (0, 1)]
        desde, hasta = min(puntos) - MARGEN_DE_LA_HORA, max(puntos) + MARGEN_DE_LA_HORA
    se_fue = func.coalesce(MiembroSesion.retirado_en, SesionGrupal.fin, func.now())
    filas = (
        await sesion.execute(
            select(
                MiembroSesion.id,
                MiembroSesion.sesion_id,
                MiembroSesion.alias,
                Mesa.numero,
                and_(Mesa.numero == mesa, MiembroSesion.unido_en < hasta, se_fue >= desde).label(
                    "aqui"
                ),
            )
            .join(SesionGrupal, SesionGrupal.id == MiembroSesion.sesion_id)
            .join(Mesa, Mesa.id == SesionGrupal.mesa_id)
            .where(
                SesionGrupal.restaurante_id == restaurante.id,
                MiembroSesion.unido_en < max(hasta, dia_hasta),
                se_fue >= min(desde, dia_desde),
            )
            .order_by(MiembroSesion.unido_en, MiembroSesion.id)
        )
    ).all()
    suyas = [f for f in filas if f.alias is not None and se_llaman_igual(f.alias, apodo)]
    fichas = [await _ficha_comensal(sesion, f.id) for f in suyas if f.aqui]
    return Busqueda(
        restaurante=restaurante.nombre,
        fichas=tuple(f for f in fichas if f is not None),
        grupos=len({f.sesion_id for f in filas if f.aqui}),
        otras=tuple(
            sorted(
                Counter(f.numero for f in suyas if not f.aqui).items(),
                key=lambda otra: (otra[0] != mesa, otra[0]),
            )
        ),
    )


def _lo_que_pidio(miembro_id: UUID) -> Any:
    """Sus ítems: los que pidió, o los de su orden si no consta quién (la regla de `ciclo._cuentas`)."""
    return func.coalesce(ItemOrden.pedido_por_miembro_id, OrdenPersonal.miembro_id) == miembro_id


async def _ficha_comensal(sesion: AsyncSession, miembro_id: UUID) -> FichaComensal | None:
    fila = (
        await sesion.execute(
            select(MiembroSesion, SesionGrupal.estado, SesionGrupal.fin, Mesa.numero, Restaurante)
            .join(SesionGrupal, SesionGrupal.id == MiembroSesion.sesion_id)
            .join(Mesa, Mesa.id == SesionGrupal.mesa_id)
            .join(Restaurante, Restaurante.id == SesionGrupal.restaurante_id)
            .where(MiembroSesion.id == miembro_id)
            .execution_options(populate_existing=True)
        )
    ).one_or_none()
    if fila is None:
        return None
    miembro, estado, fin, mesa, restaurante = fila
    pidio = (
        await sesion.execute(
            select(
                OrdenPersonal.confirmada_en,
                ItemOrden.cantidad,
                Platillo.nombre,
                ItemOrden.subtotal,
                ItemOrden.notas,
                ItemOrden.estado,
            )
            .join(OrdenPersonal, OrdenPersonal.id == ItemOrden.orden_id)
            .join(Platillo, Platillo.id == ItemOrden.platillo_id)
            .where(OrdenPersonal.sesion_id == miembro.sesion_id, _lo_que_pidio(miembro_id))
            .order_by(
                OrdenPersonal.confirmada_en.nulls_last(),
                Platillo.nombre,
                ItemOrden.notas.nulls_last(),  # dos iguales salen siempre en el mismo orden
                ItemOrden.id,
            )
        )
    ).all()
    llamadas = await sesion.scalar(
        select(func.count())
        .select_from(LlamadaMesero)
        .where(
            LlamadaMesero.miembro_id == miembro_id,
            servicio_sesion.llamada_de_un_comensal(),
        )
    )
    entradas = await sesion.scalar(select(func.count()).where(LlaveMesa.miembro_id == miembro_id))
    eventos = await sesion.scalar(
        select(func.count()).where(EventoAnalitica.miembro_id == miembro_id)
    )
    veces = (
        await sesion.execute(
            select(
                func.coalesce(func.sum(VisitaAnalitica.veces_menu), 0),
                func.coalesce(func.sum(VisitaAnalitica.veces_platillo), 0),
                func.coalesce(func.sum(VisitaAnalitica.veces_busqueda), 0),
                func.coalesce(func.sum(VisitaAnalitica.veces_filtro), 0),
            ).where(VisitaAnalitica.miembro_id == miembro_id)
        )
    ).one()
    navegadores = await sesion.scalars(
        select(VisitaAnalitica.familia_navegador)
        .where(
            VisitaAnalitica.miembro_id == miembro_id,
            VisitaAnalitica.familia_navegador.is_not(None),
        )
        .distinct()
        .order_by(VisitaAnalitica.familia_navegador)
    )
    cuenta = (await orden.consumo_por_miembro(sesion, miembro.sesion_id)).por_miembro.get(
        miembro_id, 0
    )
    return FichaComensal(
        numero=Numero(Clase.comensal, miembro_id),
        apodo=miembro.alias,
        mesa=mesa,
        zona_horaria=restaurante.zona_horaria,
        llego=miembro.unido_en,
        se_fue=miembro.retirado_en or fin,
        via=miembro.via_entrada,
        minutos_menu=miembro.minutos_menu,
        pidio=tuple(
            LoQuePidio(
                p.confirmada_en,
                p.cantidad,
                p.nombre,
                round(p.subtotal * 100),
                p.notas,
                p.estado != "vigente",
            )
            for p in pidio
        ),  # fmt: skip
        cuenta_centavos=cuenta,
        propina_centavos=miembro.propina_centavos,
        cerrada_en=miembro.cuenta_cerrada_en,
        aviso_en=miembro.aviso_pagado_en,
        pagada_en=miembro.pago_validado_en,
        llamadas=llamadas or 0,
        entradas=entradas or 0,
        veces=dict(zip(("menu", "platillo", "busqueda", "filtro"), map(int, veces), strict=True)),
        navegadores=tuple(n for n in navegadores.all() if n),
        eventos=eventos or 0,
        impedimentos=_impedimentos(estado, cuenta, miembro.pago_validado_en),
        por_que_se_queda_la_nota=await _por_que_se_queda_la_nota(
            sesion, miembro.sesion_id, miembro_id
        )
        if estado in servicio_sesion.ESTADOS_VIVOS
        else None,
        # Quien dejó su cuenta (`flotante`) todavía lee la mesa y su teléfono cuenta (`analitica`).
        se_le_sigue_guardando=estado in servicio_sesion.ESTADOS_VIVOS
        and miembro.estado != "retirado",
    )


def _impedimentos(estado_mesa: str, cuenta: int, pagada_en: datetime | None) -> tuple[str, ...]:
    """AC-48.3: por qué todavía no se quita, si algo lo impide. Una mesa ya liberada no impide nada,
    aunque haya quedado sin cobrar: esa cuenta ya no va a cambiar y esperar no sirve."""
    if estado_mesa not in servicio_sesion.ESTADOS_VIVOS:
        return ()
    if cuenta > 0 and pagada_en is None:
        return (MESA_ABIERTA, "su cuenta no está pagada")
    return (MESA_ABIERTA,)


async def _por_que_se_queda_la_nota(
    sesion: AsyncSession, sesion_id: UUID, miembro_id: UUID
) -> str | None:
    """Si un platillo suyo con nota no se ha servido, qué hay que hacer antes. En la cocina, también ya
    atendido (la pantalla enseña la nota hasta «Servida»); confirmado y esperando a que salga la ronda; o
    en una orden que alguien que sigue pidiendo todavía arma. Quitar un «soy alérgica» antes hace daño, y
    la persona no lo sabría."""
    con_nota = (
        exists()
        .where(ItemOrden.orden_id == OrdenPersonal.id)
        .where(
            OrdenPersonal.sesion_id == sesion_id,
            ItemOrden.notas.is_not(None),
            ItemOrden.estado == "vigente",
            _lo_que_pidio(miembro_id),
        )
    )
    en_la_cocina = con_nota.where(
        or_(
            OrdenPersonal.estado == "confirmada",
            OrdenPersonal.id.in_(
                select(ComandaOrden.orden_id)
                .join(Comanda, Comanda.id == ComandaOrden.comanda_id)
                .where(
                    Comanda.sesion_id == sesion_id,
                    en_fijos(Comanda.estado, ESTADOS_COMANDA_NO_TERMINAL),
                )
            ),
        )
    )
    la_arma = con_nota.where(
        OrdenPersonal.estado == "armando",
        OrdenPersonal.miembro_id.in_(
            select(MiembroSesion.id).where(
                MiembroSesion.sesion_id == sesion_id,
                no_en_fijos(MiembroSesion.estado, servicio_sesion.ESTADOS_MIEMBRO_SIN_LUGAR),
            )
        ),
    )
    cocina, armando = (await sesion.execute(select(en_la_cocina, la_arma))).one()
    if cocina:
        return FALTA_LA_COCINA
    return TODAVIA_LO_ARMA if armando else None


async def _tomar_su_lugar(sesion: AsyncSession, miembro_id: UUID) -> tuple[UUID, FichaComensal]:
    """La mesa y después la persona (`orden.py`), una sentencia para cada candado; lo que decide se lee
    al final: al despertar de una espera, PostgreSQL relee la fila que tomó y no las que cruza con ella.
    Regresa la mesa (su sesión) y lo que hay."""
    sesion_id = await sesion.scalar(
        select(MiembroSesion.sesion_id).where(MiembroSesion.id == miembro_id)
    )
    if sesion_id is None:
        raise _no_esta()
    await sesion.scalar(
        select(SesionGrupal.id).where(SesionGrupal.id == sesion_id).with_for_update()
    )
    await sesion.scalar(
        select(MiembroSesion.id).where(MiembroSesion.id == miembro_id).with_for_update()
    )
    ficha = await _ficha_comensal(sesion, miembro_id)
    assert ficha is not None  # la base no deja borrar un miembro (INV-4)
    return sesion_id, ficha


async def _confirmar_y_avisar(sesion: AsyncSession, sesion_id: UUID) -> None:
    """Las memorias de este proceso; en los de la API lo hace el aviso de la base."""
    restaurante_id = await sesion.scalar(
        select(SesionGrupal.restaurante_id).where(SesionGrupal.id == sesion_id)
    )
    await sesion.commit()
    servicio_sesion.cache_estados.invalidar(sesion_id)
    if restaurante_id is not None:
        avisos.memoria_piso.invalidar(restaurante_id)


async def _borrar_su_uso(sesion: AsyncSession, miembro_id: UUID) -> int:
    """Su conteo, en el orden de siempre: el lote y después las visitas (`registrar_lote`)."""
    await sesion.execute(delete(LoteAnalitica).where(LoteAnalitica.miembro_id == miembro_id))
    visitas = await sesion.execute(
        delete(VisitaAnalitica).where(VisitaAnalitica.miembro_id == miembro_id)
    )
    eventos = await sesion.execute(  # de antes de T-4.28: ya nadie los escribe
        delete(EventoAnalitica).where(EventoAnalitica.miembro_id == miembro_id)
    )
    return _filas(visitas) + _filas(eventos)


async def _quitar_uso(sesion: AsyncSession, numero: Numero, constancia: Constancia) -> Quitado:
    """AC-48.13: sólo cómo usó el menú. Nada lo impide: ni la cuenta ni la cocina lo miran."""
    sesion_id, ficha = await _tomar_su_lugar(sesion, numero.id)
    con_minutos = ficha.minutos_menu is not None
    if con_minutos:
        await sesion.execute(
            update(MiembroSesion)
            .where(MiembroSesion.id == numero.id)
            .values(minutos_menu=None)
            .execution_options(synchronize_session=False)
        )
    filas = await _borrar_su_uso(sesion, numero.id)
    await _confirmar_y_avisar(sesion, sesion_id)
    return Quitado(
        constancia,
        (("minutos que vio el menú", int(con_minutos)), ("filas de su conteo de uso", filas)),
        (_se_vuelve_a("vea del menú desde ahora se vuelve a contar"),)
        if ficha.se_le_sigue_guardando
        else (),
    )


async def _quitar_comensal(
    sesion: AsyncSession,
    numero: Numero,
    constancia: Constancia,
    *,
    de_todos_modos: bool,
    repetir: bool,
) -> Quitado:
    miembro_id = numero.id
    sesion_id, ficha = await _tomar_su_lugar(sesion, miembro_id)
    if ficha.por_que_se_queda_la_nota and not repetir:
        raise Rechazo(f"No se quitó nada: {ficha.por_que_se_queda_la_nota}")
    if ficha.impedimentos and not de_todos_modos:
        raise Rechazo(
            f"No se quitó nada: {' y '.join(ficha.impedimentos)}.", se_puede_insistir=True
        )
    con_apodo, con_minutos = ficha.apodo is not None, ficha.minutos_menu is not None
    if con_apodo or con_minutos:
        await sesion.execute(
            update(MiembroSesion)
            .where(MiembroSesion.id == miembro_id)
            .values(alias=None, minutos_menu=None)
            .execution_options(synchronize_session=False)
        )
    suyos = (
        select(ItemOrden.id)
        .join(OrdenPersonal, OrdenPersonal.id == ItemOrden.orden_id)
        .where(
            OrdenPersonal.sesion_id == sesion_id,
            ItemOrden.notas.is_not(None),
            _lo_que_pidio(miembro_id),
        )
    )
    async with _puerta_de_las_notas(sesion):
        notas = await sesion.execute(
            update(ItemOrden)
            .where(ItemOrden.id.in_(suyos))
            .values(notas=None)
            .execution_options(synchronize_session=False)
        )
    uso = await _borrar_su_uso(sesion, miembro_id)
    # Lo que se guarda 24 h y repite el apodo o la orden con sus notas.
    await sesion.execute(delete(SolicitudEntrada).where(SolicitudEntrada.miembro_id == miembro_id))
    for operacion in orden.OPERACIONES_QUE_GUARDAN_LA_ORDEN:
        await sesion.execute(
            delete(ClaveIdempotencia).where(
                ClaveIdempotencia.ambito == idempotencia.ambito(operacion, miembro_id)
            )
        )
    await _confirmar_y_avisar(sesion, sesion_id)
    return Quitado(
        constancia,
        (
            ("apodo", int(con_apodo)),
            ("notas para la cocina", _filas(notas)),
            ("minutos que vio el menú", int(con_minutos)),
            ("filas de su conteo de uso", uso),
        ),
        (_se_vuelve_a("escriba o vea del menú desde ahora se vuelve a guardar"),)
        if ficha.se_le_sigue_guardando
        else (),
    )


def _se_vuelve_a(que: str) -> str:
    return f"Su mesa sigue abierta: lo que {que}. Cuando la liberen, corre otra vez la misma línea."


# ---------------------------------------------------------------------------
# Corregir su apodo (AC-48.14)
# ---------------------------------------------------------------------------


def exigir_que_se_corrija(numero: Numero) -> None:
    if numero.clase is not Clase.comensal:
        raise Rechazo(
            "No se corrigió nada: sólo se corrige el apodo de quien comió. Su número empieza con "
            "«comensal-»."
        )


def apodo_corregido(ficha: FichaComensal, apodo: str) -> str:
    """El apodo nuevo como lo guardaría su teléfono, con las mismas reglas. `Rechazo` si a esa persona no
    se le pone, o si no vale; el mensaje no lo repite."""
    if ficha.apodo is None:
        raise Rechazo(
            "No se corrigió nada: a esta persona ya se le quitó el apodo, y no se le pone otro."
        )
    if ficha.impedimentos:
        raise Rechazo(
            "No se corrigió nada: la mesa sigue abierta. Mientras está ahí, lo cambia en su teléfono; si "
            "ya se fue, espera a que el restaurante la libere."
        )
    try:
        nuevo = TypeAdapter(Alias).validate_python(apodo)
    except ValidationError:
        nuevo = None
    if nuevo is None or not servicio_sesion.alias_permitido(nuevo):
        raise Rechazo(
            f"No se corrigió nada: ese apodo no se puede usar. Lleva {MAX_ALIAS} letras como mucho, sin "
            "insultos ni signos que no se ven."
        )
    return nuevo


async def corregir(sesion: AsyncSession, numero: Numero, apodo: str) -> tuple[str, str]:
    """Cambia el apodo de **una** persona y confirma. Regresa el de antes y el nuevo."""
    exigir_que_se_corrija(numero)
    await _plazos(sesion)
    _, ficha = await _tomar_su_lugar(sesion, numero.id)
    nuevo = apodo_corregido(ficha, apodo)
    await sesion.execute(
        update(MiembroSesion)
        .where(MiembroSesion.id == numero.id)
        .values(alias=nuevo)
        .execution_options(synchronize_session=False)
    )
    await sesion.commit()  # sin avisar a nadie: ninguna pantalla enseña una mesa que ya se liberó
    return ficha.apodo or "", nuevo


# ---------------------------------------------------------------------------
# De quién es un aparato
# ---------------------------------------------------------------------------


@dataclass(frozen=True, repr=False)
class Aparato:
    id: UUID
    nombre: str
    vigente: bool
    lo_cambia_el_dueno: bool  # lo ve en «Personal»: está vigente y su restaurante, abierto

    @property
    def codigo(self) -> str:
        """Para nombrarlo en la línea. Ocho cifras de su id: no dice de quién es."""
        return f"aparato-{str(self.id)[:8]}"

    @property
    def dice_algo(self) -> bool:
        return _palabras(self.nombre) != _palabras(APARATO_NEUTRO)


@dataclass(frozen=True, repr=False)
class Aparatos:
    """Los de un restaurante. El dueño les pone nombre y suele usar el de alguien («Teléfono de
    Marisol»), como quiere: «iPhoneMarisol», «Cel de Carlitos». Por eso van todos, y decide quien lee."""

    suyos: tuple[Aparato, ...] = ()  # se renombran
    quiza: tuple[Aparato, ...] = ()  # sólo se dicen
    demas: tuple[Aparato, ...] = ()
    a_ciegas: bool = False  # no hay un nombre con que comparar
    a_mano: tuple[str, ...] = ()  # los códigos pedidos que son de uno de éstos

    @property
    def se_pueden_incluir(self) -> bool:
        return any(a.dice_algo for a in (*self.quiza, *self.demas))


def _juntos(varios: Sequence[Aparatos]) -> Aparatos:
    return Aparatos(
        tuple(x for a in varios for x in a.suyos),
        tuple(x for a in varios for x in a.quiza),
        tuple(x for a in varios for x in a.demas),
        any(a.a_ciegas for a in varios),
        tuple(c for a in varios for c in a.a_mano),
    )


def _de_un_nombre(valor: str | None) -> set[str]:
    """Las palabras con que se reconoce a alguien: sin partículas, tratamientos ni letras sueltas."""
    return {p for p in _palabras(valor or "") if len(p) > 1} - PALABRAS_DE_NADIE


def _se_parecen(una: str, otra: str) -> bool:
    """Dos palabras: una empieza con la otra («Mari» y «Marisol») o cambia, sobra o falta una letra."""
    corta, larga = sorted((una, otra), key=len)
    if larga.startswith(corta):
        return len(corta) >= LETRAS_DE_UN_NOMBRE
    igual = next(n for n, letra in enumerate(corta) if letra != larga[n])
    resto = corta[igual + 1 :] if len(corta) == len(larga) else corta[igual:]
    return len(corta) > LETRAS_DE_UN_NOMBRE and resto == larga[igual + 1 :]


async def _aparatos_de(
    sesion: AsyncSession,
    restaurante: Restaurante,
    nombre: str | None,
    a_mano: Sequence[str],
    *,
    persona_id: UUID | None = None,
    usuario_id: UUID | None = None,
) -> Aparatos:
    """Todos los de ese restaurante, menos los que ya no valen y no dicen nada.

    **Suyo** es el que se pidió a mano, o el que dice una palabra de su nombre que no es de un lugar ni de
    nadie más que siga ahí (del personal o del panel), y no lleva además el nombre de otra persona que
    sigue. **Quizá**, el que dice otra palabra de su nombre o una que se le parece; sin un nombre con que
    comparar, cualquiera que diga algo.

    Uno que quizá es suyo lo cambia el dueño. Si ya no lo ve, y no lleva el nombre de alguien que sigue,
    cuenta como suyo: a nadie le sirve cómo se llama."""
    suyas = _de_un_nombre(nombre)
    del_personal = select(PersonalRestaurante.nombre).where(
        PersonalRestaurante.restaurante_id == restaurante.id,
        PersonalRestaurante.activo.is_(True),
        PersonalRestaurante.id.is_distinct_from(persona_id),
    )
    del_panel = (
        select(Usuario.nombre_display)
        .join(OperadorRestaurante, OperadorRestaurante.usuario_id == Usuario.id)
        .where(
            OperadorRestaurante.restaurante_id == restaurante.id,
            OperadorRestaurante.activo.is_(True),
            Usuario.id.is_distinct_from(usuario_id),
        )
    )
    de_quien_sigue: set[str] = set()
    for otros in (del_personal, del_panel):
        de_quien_sigue.update(*map(_de_un_nombre, await sesion.scalars(otros)))
    seguras = {p for p in suyas if len(p) >= LETRAS_DE_UN_NOMBRE}
    seguras -= PALABRAS_DE_UN_LUGAR | de_quien_sigue
    filas = await sesion.execute(
        select(
            AparatoPersonal.id,
            AparatoPersonal.nombre,
            and_(*servicio_aparatos.vigente()).label("vigente"),
        )
        .where(AparatoPersonal.restaurante_id == restaurante.id)
        .order_by(AparatoPersonal.nombre, AparatoPersonal.id)
    )
    suyos, quiza, demas, pedidos = [], [], [], []
    for f in filas.all():
        a = Aparato(f.id, f.nombre, f.vigente, f.vigente and restaurante.activo)
        if a.codigo in a_mano:
            pedidos.append(a.codigo)
        palabras = _de_un_nombre(a.nombre)
        de_otro = palabras & de_quien_sigue
        if not a.dice_algo:
            if a.vigente:
                demas.append(a)
        elif a.codigo in a_mano or (seguras & palabras and de_otro <= suyas):
            suyos.append(a)
        elif not suyas:
            quiza.append(a)
        elif any(p == s or _se_parecen(p, s) for p in palabras for s in suyas):
            (quiza if a.lo_cambia_el_dueno or de_otro else suyos).append(a)
        else:
            demas.append(a)
    return Aparatos(tuple(suyos), tuple(quiza), tuple(demas), not suyas, tuple(pedidos))


def _revisar_a_mano(
    a_mano: Sequence[str], aparatos: Aparatos, *, repetir: bool = False
) -> tuple[str, ...]:
    """Cada código pedido es de un aparato suyo, y de uno solo. En una copia de antes puede no estar: se
    autorizó después, y eso se dice sin detener lo demás."""
    faltan = []
    for codigo in a_mano:
        cuantos = aparatos.a_mano.count(codigo)
        if cuantos == 0 and repetir:
            faltan.append(f"En esta copia no está {codigo}: no había nada que cambiarle.")
        elif cuantos != 1:
            raise Rechazo(
                f"No se quitó nada: {codigo} no es de un solo aparato de su restaurante. Cópialo de la "
                "ficha."
            )
    return tuple(faltan)


def _avisos_de_aparatos(aparatos: Aparatos) -> Iterator[str]:
    if aparatos.suyos:
        el_dueno = any(a.lo_cambia_el_dueno for a in aparatos.suyos)
        yield (
            f"Los aparatos que llevaban su nombre ahora se llaman «{APARATO_NEUTRO}»"
            + (": el dueño les pone otro en «Personal»." if el_dueno else ".")
        )
    if aparatos.quiza:
        cuales = ", ".join(f"«{a.nombre}» ({a.codigo})" for a in aparatos.quiza)
        el_dueno = all(a.lo_cambia_el_dueno for a in aparatos.quiza)
        yield (
            (
                "Por su nombre no se sabe qué aparatos son suyos"
                if aparatos.a_ciegas
                else "Quizá otros aparatos también llevan su nombre"
            )
            + f", y no se tocaron: {cuales}. Pregunta de quién son. Si alguno es suyo, "
            + ("el dueño le pone otro en «Personal», o " if el_dueno else "")
            + "corre otra vez la línea con --aparato y su código."
        )


async def _renombrar(sesion: AsyncSession, aparatos: Sequence[Aparato]) -> None:
    if aparatos:
        await sesion.execute(
            update(AparatoPersonal)
            .where(AparatoPersonal.id.in_([a.id for a in aparatos]))
            .values(nombre=APARATO_NEUTRO)
            .execution_options(synchronize_session=False)
        )


# ---------------------------------------------------------------------------
# El personal (AC-48.5)
# ---------------------------------------------------------------------------


@dataclass(frozen=True, repr=False)
class FichaPersonal:
    numero: Numero
    nombre: str
    restaurante: str
    rol: str
    zona_horaria: str
    activo: bool
    abierto: bool  # su restaurante
    alta_en: datetime
    ultimo_acceso_en: datetime | None
    hizo: dict[str, int]
    aparatos: Aparatos
    impedimentos: tuple[str, ...]

    @property
    def avisos(self) -> tuple[str, ...]:
        """Lo que conviene saber antes, y se repite al terminar."""
        return (OTRA_ALTA,) if self.activo and not self.abierto else ()


async def buscar_personal(
    sesion: AsyncSession, *, slug: str, nombre: str
) -> tuple[FichaPersonal, ...]:
    """Las personas del personal de ese restaurante que se llaman así, activas o no. No escribe."""
    restaurante = await _restaurante(sesion, slug)
    filas = await sesion.execute(
        select(PersonalRestaurante.id, PersonalRestaurante.nombre)
        .where(PersonalRestaurante.restaurante_id == restaurante.id)
        .order_by(PersonalRestaurante.creado_en, PersonalRestaurante.id)
    )
    fichas = [
        await _ficha_personal(sesion, f.id)
        for f in filas.all()
        if se_llaman_igual(f.nombre, nombre)
    ]
    return tuple(f for f in fichas if f is not None)


async def _ficha_personal(
    sesion: AsyncSession, persona_id: UUID, a_mano: Sequence[str] = ()
) -> FichaPersonal | None:
    persona = await sesion.get(PersonalRestaurante, persona_id, populate_existing=True)
    if persona is None:
        return None
    restaurante = await sesion.get_one(Restaurante, persona.restaurante_id, populate_existing=True)
    return FichaPersonal(
        numero=Numero(Clase.personal, persona_id),
        nombre=persona.nombre,
        restaurante=restaurante.nombre,
        rol="capitán" if persona.rol.value == "capitan" else persona.rol.value,
        zona_horaria=restaurante.zona_horaria,
        activo=persona.activo,
        abierto=restaurante.activo,
        alta_en=persona.creado_en,
        ultimo_acceso_en=persona.ultimo_acceso_en,
        hizo=await _lo_que_hizo(
            sesion,
            persona_id,
            {
                "comandas que atendió": Comanda.atendida_por_personal_id,
                "comandas que sirvió": Comanda.servida_por_personal_id,
                "llamadas que atendió": LlamadaMesero.atendida_por_personal_id,
                "platillos que canceló": ItemOrden.cancelado_por_personal_id,
                "pasos de la mesa": MarcaCiclo.autor_personal_id,
            },
        ),
        aparatos=await _aparatos_de(
            sesion,
            restaurante,
            None if persona.datos_quitados else persona.nombre,  # si no, el neutro
            a_mano,
            persona_id=persona_id,
        ),
        # En un restaurante dado de baja el panel no abre: ya nadie podría darla de baja.
        impedimentos=("sigue de alta (primero el dueño la da de baja en «Personal»)",)
        if persona.activo and restaurante.activo
        else (),
    )


async def _lo_que_hizo(
    sesion: AsyncSession, quien: UUID, firmas: Mapping[str, Any]
) -> dict[str, int]:
    """Cuánto hay firmado por esa persona, columna por columna: se conserva, sin su nombre."""
    return {
        que: (await sesion.scalar(select(func.count()).where(columna == quien))) or 0
        for que, columna in firmas.items()
    }


async def _quitar_personal(
    sesion: AsyncSession,
    numero: Numero,
    constancia: Constancia,
    a_mano: Sequence[str],
    *,
    repetir: bool,
) -> Quitado:
    """`repetir`: la copia restaurada puede tenerla de alta todavía. Ya se había ido cuando se le quitó
    el nombre, así que también se da de baja."""
    restaurante_id = await sesion.scalar(
        select(PersonalRestaurante.restaurante_id).where(PersonalRestaurante.id == numero.id)
    )
    if restaurante_id is None:
        raise _no_esta()
    # El restaurante y después la persona, como todo lo que cambia al equipo (`personal.py`).
    await _tomar_restaurantes(sesion, [restaurante_id])
    persona = await sesion.scalar(
        select(PersonalRestaurante)
        .where(PersonalRestaurante.id == numero.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    ficha = await _ficha_personal(sesion, numero.id, a_mano)
    if persona is None or ficha is None:
        raise _no_esta()
    if ficha.impedimentos and not repetir:
        raise Rechazo(
            "No se quitó nada: esa persona sigue de alta. Primero el dueño la da de baja en «Personal»."
        )
    faltan = _revisar_a_mano(a_mano, ficha.aparatos, repetir=repetir)
    con_nombre = not persona.datos_quitados
    if con_nombre or persona.activo:
        await sesion.execute(
            update(PersonalRestaurante)
            .where(PersonalRestaurante.id == persona.id)
            .values(
                nombre=NOMBRE_NEUTRO,
                pin_hash=SIN_PIN,  # y con eso nadie más la usa (`personal.py`)
                activo=False,
                intentos_fallidos=0,
                bloqueado_hasta=None,
                ultimo_acceso_en=None,
                sesiones_desde=func.clock_timestamp(),
            )
            .execution_options(synchronize_session=False)
        )
    await _renombrar(sesion, ficha.aparatos.suyos)
    await sesion.commit()
    avisos.memoria_piso.invalidar(restaurante_id)
    return Quitado(
        constancia,
        (("nombre", int(con_nombre)), ("aparatos con su nombre", len(ficha.aparatos.suyos))),
        (
            *faltan,
            *_avisos_de_aparatos(ficha.aparatos),
            *ficha.avisos,
        ),
        tuple(a_mano),
    )


# ---------------------------------------------------------------------------
# El dueño (AC-48.5)
# ---------------------------------------------------------------------------


@dataclass(frozen=True, repr=False)
class SuRestaurante:
    id: UUID
    nombre: str
    zona_horaria: str
    rol: str
    abierto: bool
    unico_dueno: bool
    con_otro_dueno: bool
    con_contacto: bool  # tiene correo, teléfono o dirección
    aparatos: Aparatos
    tocayos: int  # filas de «Personal» que se llaman como esta persona

    @property
    def se_queda_sin_dueno(self) -> bool:
        return self.abierto and self.unico_dueno

    @property
    def se_limpia(self) -> bool:
        """Sus datos de contacto eran los de esta persona: ya cerró y nadie más es su dueño. Se queda
        sin dueño, y si alguien lo vuelve a abrir (quizá sólo estaba suspendido) nadie lo administra."""
        return not self.abierto and self.unico_dueno

    @property
    def por_que_se_queda_su_contacto(self) -> str | None:
        """Ya cerró y aun así no se tocan: lo dice, porque quizá sí eran de esta persona."""
        if self.abierto or self.unico_dueno or not self.con_contacto:
            return None
        return "tiene otro dueño" if self.con_otro_dueno else "esta persona no era su dueña"


@dataclass(frozen=True, repr=False)
class FichaDueno:
    numero: Numero
    nombre: str | None
    firebase_uid: str
    zona_horaria: str
    alta_en: datetime
    ultimo_acceso_en: datetime
    restaurantes: tuple[SuRestaurante, ...]
    telefonos: int  # los que reciben sus avisos
    hizo: dict[str, int]  # lo que se queda, sin su nombre
    impedimentos: tuple[str, ...]

    @property
    def aparatos(self) -> Aparatos:
        return _juntos([r.aparatos for r in self.restaurantes])


_CON_CONTACTO = or_(
    Restaurante.email.is_not(None),
    Restaurante.telefono.is_not(None),
    Restaurante.direccion.is_not(None),
)


async def buscar_dueno(
    sesion: AsyncSession, *, slug: str | None = None, uid: str | None = None
) -> tuple[FichaDueno, ...]:
    """Quienes administran o administraron ese restaurante. No escribe. Carta no guarda su correo: se
    reconocen por su `firebase_uid`, que en la consola de Firebase está junto al correo. Con `uid` sale
    sólo esa cuenta, también si nunca llegó a crear un restaurante."""
    if slug is None:
        cuenta = await sesion.scalar(select(Usuario.id).where(Usuario.firebase_uid == uid))
        ficha = await _ficha_dueno(sesion, cuenta) if cuenta is not None else None
        return (ficha,) if ficha is not None else ()
    restaurante = await _restaurante(sesion, slug)
    usuarios = await sesion.scalars(
        select(OperadorRestaurante.usuario_id)
        .where(OperadorRestaurante.restaurante_id == restaurante.id)
        .order_by(OperadorRestaurante.creado_en, OperadorRestaurante.id)
    )
    fichas = [await _ficha_dueno(sesion, u) for u in dict.fromkeys(usuarios.all())]
    return tuple(f for f in fichas if f is not None)


async def _tocayos(sesion: AsyncSession, restaurante_id: UUID, nombre: str | None) -> int:
    """Cuántas filas de «Personal» se llaman como esa persona: todo el nombre de una está en el de la
    otra («Ramona» y «Ramona Pérez»). Un apellido en común no basta."""
    suyo = set(_palabras(nombre or ""))
    if not suyo:
        return 0
    otros = await sesion.scalars(
        select(PersonalRestaurante.nombre).where(
            PersonalRestaurante.restaurante_id == restaurante_id,
            PersonalRestaurante.pin_hash != SIN_PIN,
        )
    )
    return sum(1 for otro in otros if (o := set(_palabras(otro))) and (o <= suyo or suyo <= o))


async def _sus_restaurantes(
    sesion: AsyncSession, usuario_id: UUID, nombre: str | None, a_mano: Sequence[str]
) -> tuple[SuRestaurante, ...]:
    otro = OperadorRestaurante.__table__.alias("otro")
    con_otro_dueno = exists().where(
        otro.c.restaurante_id == Restaurante.id,
        otro.c.usuario_id != usuario_id,
        otro.c.activo.is_(True),
        otro.c.rol.in_(permisos.ROLES_DUENO),
    )
    filas = await sesion.execute(
        select(
            Restaurante,
            OperadorRestaurante.rol,
            OperadorRestaurante.activo.label("sigue"),
            con_otro_dueno.label("con_otro"),
            _CON_CONTACTO.label("con_contacto"),
        )
        .join(OperadorRestaurante, OperadorRestaurante.restaurante_id == Restaurante.id)
        .where(OperadorRestaurante.usuario_id == usuario_id)
        .order_by(Restaurante.id)
        .execution_options(populate_existing=True)
    )
    suyos = []
    for f in filas.all():
        r: Restaurante = f.Restaurante
        suyos.append(
            SuRestaurante(
                id=r.id,
                nombre=r.nombre,
                zona_horaria=r.zona_horaria,
                rol=f.rol.value,
                abierto=r.activo,
                unico_dueno=f.rol in permisos.ROLES_DUENO and f.sigue and not f.con_otro,
                con_otro_dueno=f.con_otro,
                con_contacto=f.con_contacto,
                aparatos=await _aparatos_de(sesion, r, nombre, a_mano, usuario_id=usuario_id),
                tocayos=await _tocayos(sesion, r.id, nombre),
            )
        )
    return tuple(suyos)


async def _ficha_dueno(
    sesion: AsyncSession, usuario_id: UUID, a_mano: Sequence[str] = ()
) -> FichaDueno | None:
    usuario = await sesion.get(Usuario, usuario_id, populate_existing=True)
    if usuario is None:
        return None
    restaurantes = await _sus_restaurantes(sesion, usuario_id, usuario.nombre_display, a_mano)
    telefonos = await sesion.scalar(
        select(func.count()).where(SuscripcionAviso.usuario_id == usuario_id)
    )
    return FichaDueno(
        numero=Numero(Clase.dueno, usuario_id),
        nombre=usuario.nombre_display,
        firebase_uid=usuario.firebase_uid,
        zona_horaria=restaurantes[0].zona_horaria if restaurantes else ZONA_POR_OMISION,
        alta_en=usuario.creado_en,
        ultimo_acceso_en=usuario.ultimo_login,
        restaurantes=restaurantes,
        telefonos=telefonos or 0,
        hizo=await _lo_que_hizo(
            sesion,
            usuario_id,
            {  # sin las llamadas: de ésas no se apunta si las atendió el dueño
                "comandas que atendió": Comanda.atendida_por_usuario_id,
                "comandas que sirvió": Comanda.servida_por_usuario_id,
                "platillos que canceló": ItemOrden.cancelado_por_usuario_id,
                "pasos de la mesa": MarcaCiclo.autor_usuario_id,
            },
        ),
        impedimentos=tuple(
            f"«{r.nombre}» sigue abierto y no tiene otro dueño (primero se da de baja, en Ajustes)"
            for r in restaurantes
            if r.se_queda_sin_dueno
        ),
    )


async def _donde_esta(sesion: AsyncSession, usuario_id: UUID) -> list[UUID]:
    return list(
        await sesion.scalars(
            select(OperadorRestaurante.restaurante_id)
            .where(OperadorRestaurante.usuario_id == usuario_id)
            .order_by(OperadorRestaurante.restaurante_id)
        )
    )


async def _tomar_restaurantes(sesion: AsyncSession, ids: Sequence[UUID]) -> None:
    """De menor a mayor y sin estorbar a las llaves foráneas (T-4.49)."""
    await sesion.execute(
        select(Restaurante.id)
        .where(Restaurante.id.in_(ids))
        .order_by(Restaurante.id)
        .with_for_update(key_share=True)
    )


async def _quitar_dueno(
    sesion: AsyncSession,
    numero: Numero,
    constancia: Constancia,
    a_mano: Sequence[str],
    *,
    repetir: bool,
) -> Quitado:
    usuario_id = numero.id
    vistos = await _donde_esta(sesion, usuario_id)
    await _tomar_restaurantes(sesion, vistos)
    usuario = await sesion.scalar(
        select(Usuario)
        .where(Usuario.id == usuario_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if usuario is None:
        raise _no_esta()
    restaurantes = await _sus_restaurantes(sesion, usuario_id, usuario.nombre_display, a_mano)
    if [r.id for r in restaurantes] != vistos:
        raise Rechazo(
            "No se quitó nada: sus restaurantes cambiaron mientras tanto. Repite la línea."
        )
    if any(r.se_queda_sin_dueno for r in restaurantes):
        raise Rechazo(
            "No se quitó nada: es la única dueña o el único dueño de un restaurante que sigue abierto. "
            "Primero da de baja el restaurante (panel, Ajustes)."
        )
    aparatos = _juntos([r.aparatos for r in restaurantes])
    faltan = _revisar_a_mano(a_mano, aparatos, repetir=repetir)
    retirado = f"retirado:{usuario_id}"
    ya = usuario.firebase_uid == retirado and usuario.nombre_display is None
    await sesion.execute(
        update(Usuario)
        .where(Usuario.id == usuario_id)
        # Con otro `firebase_uid` ninguna cuenta de Firebase vuelve a ser esta fila.
        .values(nombre_display=None, firebase_uid=retirado, ultimo_login=Usuario.creado_en)
        .execution_options(synchronize_session=False)
    )
    # Todas, también las que ya no estaban activas: es lo que avisa a las pantallas abiertas de cada
    # restaurante que el nombre cambió (`usuario` no avisa).
    await sesion.execute(
        update(OperadorRestaurante)
        .where(OperadorRestaurante.usuario_id == usuario_id)
        .values(activo=False)
        .execution_options(synchronize_session=False)
    )
    telefonos = await sesion.execute(
        delete(SuscripcionAviso).where(SuscripcionAviso.usuario_id == usuario_id)
    )
    por_limpiar = [r.id for r in restaurantes if r.se_limpia]
    contacto = await sesion.execute(
        update(Restaurante)
        .where(Restaurante.id.in_(por_limpiar), _CON_CONTACTO)
        .values(email=None, telefono=None, direccion=None)
        .execution_options(synchronize_session=False)
    )
    await sesion.execute(
        update(Restaurante)
        .where(
            or_(
                Restaurante.id.in_(por_limpiar),
                Restaurante.correo_comprobado_usuario_id == usuario_id,
            ),
            Restaurante.correo_comprobado_huella.is_not(None),
        )
        .values(correo_comprobado_huella=None, correo_comprobado_usuario_id=None)
        .execution_options(synchronize_session=False)
    )
    # Un rechazo se queda sus 90 días: lo pidió quien recibe ese correo, para que no le escriban más.
    await sesion.execute(
        delete(ComprobacionCorreo).where(
            and_(
                or_(
                    ComprobacionCorreo.usuario_id == usuario_id,
                    ComprobacionCorreo.restaurante_id.in_(por_limpiar),
                ),
                ComprobacionCorreo.rechazada_en.is_(None),
            )
        )
    )
    await _renombrar(sesion, aparatos.suyos)
    await sesion.commit()
    for r in restaurantes:
        avisos.memoria_piso.invalidar(r.id)
    return Quitado(
        constancia,
        (
            ("nombre y cuenta", int(not ya)),
            ("teléfonos con avisos", _filas(telefonos)),
            ("restaurantes sin sus datos de contacto", _filas(contacto)),
            ("aparatos con su nombre", len(aparatos.suyos)),
        ),
        (
            *faltan,
            *_avisos_de_aparatos(aparatos),
            *_avisos_del_dueno(restaurantes),
        ),
        tuple(a_mano),
    )


def _avisos_del_dueno(restaurantes: Sequence[SuRestaurante]) -> Iterator[str]:
    """Lo que quizá también es de esta persona y no se tocó: lo decide quien lee."""
    for r in restaurantes:
        if r.se_limpia:
            yield f"«{r.nombre}» {SIN_DUENO}."
        if r.abierto:
            yield (
                f"«{r.nombre}» sigue abierto con otro dueño: si su correo o su teléfono eran de esta "
                "persona, se cambian en Ajustes."
            )
        elif porque := r.por_que_se_queda_su_contacto:
            yield (
                f"«{r.nombre}» está dado de baja, pero su correo, su teléfono y su dirección se quedan: "
                f"{porque}{' y quizá son suyos' if r.con_otro_dueno else ''}."
            )
        if r.tocayos:
            yield (
                f"En «{r.nombre}» hay {r.tocayos} persona{'s' if r.tocayos > 1 else ''} de «Personal» que "
                f"se llama{'n' if r.tocayos > 1 else ''} como ella. No se tocó: si es la misma, búscala "
                "con buscar-personal y quítala también."
            )


# ---------------------------------------------------------------------------
# Quitar y volver a quitar
# ---------------------------------------------------------------------------


Ficha = FichaComensal | FichaPersonal | FichaDueno


def _no_esta() -> Rechazo:
    return Rechazo("Ese número no es de nadie en esta base. No se cambió nada.")


async def ver(sesion: AsyncSession, numero: Numero, aparatos: Sequence[str] = ()) -> Ficha:
    """Lo que se va a quitar, antes de quitarlo. No escribe. `aparatos`: los códigos de los que se
    incluyen a mano, sólo del personal y del dueño."""
    ficha: Ficha | None
    if numero.clase in (Clase.comensal, Clase.uso):
        ficha = await _ficha_comensal(sesion, numero.id)
    elif numero.clase is Clase.personal:
        ficha = await _ficha_personal(sesion, numero.id, aparatos)
    else:
        ficha = await _ficha_dueno(sesion, numero.id, aparatos)
    if ficha is None:
        raise _no_esta()
    if not isinstance(ficha, FichaComensal):
        _revisar_a_mano(aparatos, ficha.aparatos)
    return ficha


async def _quitar(
    sesion: AsyncSession,
    constancia: Constancia,
    aparatos: Sequence[str],
    *,
    de_todos_modos: bool,
    repetir: bool,
) -> Quitado:
    numero = constancia.numero
    await _plazos(sesion)
    if numero.clase is Clase.comensal:
        return await _quitar_comensal(
            sesion, numero, constancia, de_todos_modos=de_todos_modos, repetir=repetir
        )
    if numero.clase is Clase.uso:
        return await _quitar_uso(sesion, numero, constancia)
    if numero.clase is Clase.personal:
        return await _quitar_personal(sesion, numero, constancia, aparatos, repetir=repetir)
    return await _quitar_dueno(sesion, numero, constancia, aparatos, repetir=repetir)


async def quitar(
    sesion: AsyncSession,
    numero: Numero,
    *,
    hoy: date,
    de_todos_modos: bool = False,
    aparatos: Sequence[str] = (),
) -> Quitado:
    """Quita los datos de **una** persona y confirma (AC-48.2, AC-48.5). `Rechazo` si no se puede, sin
    cambiar nada. Repetirlo no cambia nada más y regresa la misma constancia, con la fecha de hoy."""
    return await _quitar(
        sesion, Constancia(numero, hoy), aparatos, de_todos_modos=de_todos_modos, repetir=False
    )


async def repetir(
    sesion: AsyncSession, constancia: Constancia, aparatos: Sequence[str] = ()
) -> Quitado:
    """Vuelve a quitar lo mismo en una copia restaurada (AC-48.4). Ya se decidió la primera vez, así que
    no se detiene porque en la copia la mesa siga abierta, ni por una nota que ya se había quitado."""
    return await _quitar(sesion, constancia, aparatos, de_todos_modos=True, repetir=True)
