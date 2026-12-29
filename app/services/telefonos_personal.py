"""Los aparatos que reciben los avisos del personal en turno (T-4.70, US-45, ADR-025 §10). Sin FastAPI.

**La suscripción es del aparato autorizado** (ADR-019), y le suena a quien tenga ahí su sesión abierta. Quién
es lo dice la fila del aparato, que escriben entrar con PIN y «Salir» (`aparatos.anotar_entrada` y
`anotar_salida`): por eso quien entra en una tablet que ya tenía los avisos los recibe sin activarlos.

**`a_quien` es el único sitio que arma destinatarios del personal.** Es una sola consulta y todo se comprueba en
el momento, con la hora de la base: aparato vigente, persona activa, su sello, su sesión sin vencer y el
restaurante abierto. No hay ninguna marca de «recibe» que mantener. «¿Este aparato recibe?» (`recibe`) es la
misma consulta: una pantalla no puede decir que sí y que luego Carta no se lo mande. Que el servicio de avisos lo
acepte es otra cosa: si lo rechaza (un 403), la suscripción se queda, `recibe` sigue en sí y no suena nunca. Eso
sólo lo dicen la de prueba (`Salio.NO`) y `pueden_recibir`, que no lo cuenta.

**Recibir un aviso no es usar el aparato** (AC-41.11): nada de aquí mueve `ultimo_uso_en`.

**Candados.** `personal_restaurante`, `aparato_personal` y después `suscripcion_personal`, por id. `activar` y
`quitar` toman la fila del aparato y leen lo que decide en la sentencia siguiente. Nadie espera al servicio de avisos con un candado o
una transacción abierta.

**La dirección es un secreto** (RFC 8030 §8.3): sale de aquí sólo hacia `app.core.webpush`; no va en una
respuesta, un error ni un registro.

**El acuse** va cifrado dentro del aviso y firmado: qué suscripción lo enseñó y de qué revisión. Calla sólo a ese
aparato (AC-45.31), y mientras siga abierta la sesión a la que se lo enseñó: a quien entre después sí le suena. No
marca la comanda ni le dice nada al aviso del dueño. Su firma no sirve para el del dueño
ni al revés. La de prueba no lleva.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import ColumnElement, and_, case, delete, func, or_, select, text, update
from sqlalchemy.dialects.postgresql import insert as insert_pg
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.enlaces import url_del_personal
from app.core.errores import ErrorCarta
from app.core.metricas import metricas
from app.core.seguridad import VIGENCIA_PERSONAL, CredencialPersonal
from app.core.webpush import (
    ErrorSuscripcion,
    LlaveDeCarta,
    Mensaje,
    Mensajero,
    Que,
    Resultado,
    Suscripcion,
    carga_declarativa,
    leer_suscripcion,
)
from app.db.models import AparatoPersonal, PersonalRestaurante, Restaurante, SuscripcionPersonal
from app.services import aparatos, telefonos_comun
from app.services.telefonos_comun import (
    PLAZO_CANDADO_MS,
    VIDA_DE_UN_AVISO_S,
    DatosDelNavegador,
    Salio,
    Tipo,
    como_salio,
    etiqueta_de,
    huella_destino,
    repartir,
    suscripcion_no_valida,
    texto_de_comandas,
)


def _pide_el_pin() -> ErrorCarta:
    return ErrorCarta(
        "AVISOS_PIDEN_TU_PIN",
        "Escribe tu PIN otra vez para activar los avisos en este aparato.",
        409,
    )


def _sin_activar() -> ErrorCarta:
    return ErrorCarta(
        "AVISOS_SIN_ACTIVAR", "Este aparato no recibe avisos. Actívalos otra vez.", 409
    )


# ---------------------------------------------------------------------------
# A quién
# ---------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Destinatario:
    id: UUID
    aparato_id: UUID
    confirmada_hasta: datetime | None  # `None` también si la enseñó en una sesión anterior
    suscripcion: Suscripcion = field(repr=False)


def _con_su_sesion_abierta() -> tuple[ColumnElement[bool], ...]:
    """El aparato vale y tiene abierta la sesión de alguien que hoy entraría a `/op` con ella: las mismas
    reglas que `aparatos.comprobar` y `comanda.persona_actual`, leídas de la fila y no de una cookie."""
    abierta = AparatoPersonal.sesion_emitida_en
    return (
        *aparatos.vigente(),
        PersonalRestaurante.id == AparatoPersonal.ultima_persona_id,
        PersonalRestaurante.restaurante_id == AparatoPersonal.restaurante_id,
        PersonalRestaurante.activo.is_(True),
        abierta >= PersonalRestaurante.sesiones_desde,
        abierta > func.clock_timestamp() - VIGENCIA_PERSONAL,
        Restaurante.id == AparatoPersonal.restaurante_id,
        Restaurante.activo.is_(True),
    )


def _reciben(llave: LlaveDeCarta, *donde: ColumnElement[bool]) -> tuple[ColumnElement[bool], ...]:
    return (
        SuscripcionPersonal.aparato_id == AparatoPersonal.id,
        SuscripcionPersonal.restaurante_id == AparatoPersonal.restaurante_id,
        SuscripcionPersonal.llave_huella == llave.huella,
        *_con_su_sesion_abierta(),
        *donde,
    )


async def a_quien(
    sesion: AsyncSession, llave: LlaveDeCarta, restaurante_id: UUID, *donde: ColumnElement[bool]
) -> list[Destinatario]:
    """Los aparatos de ese restaurante que pueden recibir **ahora** (AC-45.30, AC-45.32)."""
    filas = await sesion.execute(
        select(
            SuscripcionPersonal.id,
            SuscripcionPersonal.aparato_id,
            case(
                (
                    SuscripcionPersonal.confirmada_hasta >= AparatoPersonal.sesion_emitida_en,
                    SuscripcionPersonal.confirmada_hasta,
                )
            ).label("confirmada_hasta"),
            SuscripcionPersonal.destino,
            SuscripcionPersonal.p256dh,
            SuscripcionPersonal.auth,
        )
        .where(*_reciben(llave, SuscripcionPersonal.restaurante_id == restaurante_id, *donde))
        .order_by(SuscripcionPersonal.creada_en, SuscripcionPersonal.id)
    )
    return [
        Destinatario(
            f.id, f.aparato_id, f.confirmada_hasta, Suscripcion(f.destino, f.p256dh, f.auth)
        )
        for f in filas
    ]


def alguien_recibe(llave: LlaveDeCarta, restaurante_id: Any) -> ColumnElement[bool]:
    """¿`a_quien` daría alguno en ese restaurante? Como condición, para preguntarlo de muchos a la vez:
    `restaurante_id` es un id o la columna de fuera."""
    return (
        select(SuscripcionPersonal.id)
        .where(*_reciben(llave, SuscripcionPersonal.restaurante_id == restaurante_id))
        .correlate_except(SuscripcionPersonal, AparatoPersonal, PersonalRestaurante, Restaurante)
        .exists()
    )


async def alguien_recibe_hasta(
    sesion: AsyncSession, llave: LlaveDeCarta, restaurante_id: UUID
) -> datetime | None:
    """Hasta cuándo habría, si nadie hace nada, un aparato que `a_quien` daría en ese restaurante, o `None`
    si ahora no hay ninguno. La baja de un aparato por no usarse la cuenta quien pregunta."""
    ultima = await sesion.scalar(
        select(func.max(AparatoPersonal.sesion_emitida_en)).where(
            *_reciben(llave, SuscripcionPersonal.restaurante_id == restaurante_id)
        )
    )
    return None if ultima is None else ultima + VIGENCIA_PERSONAL


async def recibe(
    sesion: AsyncSession,
    llave: LlaveDeCarta,
    *,
    restaurante_id: UUID,
    aparato_id: UUID,
    destino: str | None,
) -> bool:
    """«¿Este aparato recibe?» (AC-45.35): sí sólo si `a_quien` lo daría, y por la dirección que trae ese
    navegador. Sin dirección no puede."""
    if destino is None:
        return False
    return bool(
        await a_quien(
            sesion,
            llave,
            restaurante_id,
            SuscripcionPersonal.aparato_id == aparato_id,
            SuscripcionPersonal.destino_huella == huella_destino(destino),
        )
    )


# ---------------------------------------------------------------------------
# Activar y quitar
# ---------------------------------------------------------------------------


async def _tomar_el_aparato(sesion: AsyncSession, aparato_id: UUID) -> None:
    """Sólo toma el candado: lo que decide se lee en la siguiente sentencia."""
    await sesion.execute(text(f"SET LOCAL lock_timeout = '{PLAZO_CANDADO_MS}ms'"))
    await sesion.execute(
        select(AparatoPersonal.id)
        .where(AparatoPersonal.id == aparato_id)
        .with_for_update(key_share=True)
    )


async def _tomar_las_que_toca(sesion: AsyncSession, aparato_id: UUID, huella: str) -> None:
    """La suscripción del aparato y la que ya tenga esa dirección, por id: dos aparatos que se cambian las suyas
    a la vez borran cada quien la propia y esperan la del otro, y sin este orden se abrazan."""
    await sesion.execute(
        select(SuscripcionPersonal.id)
        .where(
            or_(
                SuscripcionPersonal.aparato_id == aparato_id,
                SuscripcionPersonal.destino_huella == huella,
            )
        )
        .order_by(SuscripcionPersonal.id)
        .with_for_update()
    )


async def activar(
    sesion: AsyncSession,
    llave: LlaveDeCarta,
    *,
    credencial: CredencialPersonal,
    datos: DatosDelNavegador,
) -> None:
    """«Activar avisos» en este aparato. Sustituye la suscripción que tuviera. Confirma.

    Con la fila del aparato tomada exige que su sesión abierta sea **la de quien pide**. No lo es si salió o
    entró otra persona mientras la petición viajaba, ni si entró antes de que existiera esta función: guardarla
    haría que la pantalla dijera «este aparato te avisa» sin que sonara, así que pide el PIN (409
    `AVISOS_PIDEN_TU_PIN`). Una dirección que no sirve, o que otro aparato autorizado ya usa, es 409
    `SUSCRIPCION_NO_VALIDA`, sin decir cuál de las dos: el navegador se suscribe otra vez."""
    try:
        suscripcion, _ = leer_suscripcion(datos.destino, datos.p256dh, datos.auth)
    except ErrorSuscripcion:
        raise suscripcion_no_valida() from None
    aparato_id, restaurante_id = credencial.aparato_id, credencial.restaurante_id
    await _tomar_el_aparato(sesion, aparato_id)
    if not await aparatos.autorizacion_vigente(sesion, aparato_id, restaurante_id):
        raise aparatos.rechazo()
    es_la_suya = await sesion.scalar(
        select(AparatoPersonal.id).where(
            AparatoPersonal.id == aparato_id,
            AparatoPersonal.ultima_persona_id == credencial.personal_id,
            AparatoPersonal.sesion_emitida_en == credencial.emitida_en,
            *_con_su_sesion_abierta(),
        )
    )
    if es_la_suya is None:
        raise _pide_el_pin()
    huella = huella_destino(suscripcion.destino)
    await _tomar_las_que_toca(sesion, aparato_id, huella)
    otro = SuscripcionPersonal.aparato_id == AparatoPersonal.id
    ya_no_vale = ~select(AparatoPersonal.id).where(otro, *aparatos.vigente()).exists()
    await sesion.execute(
        delete(SuscripcionPersonal)
        .where(
            or_(
                SuscripcionPersonal.aparato_id == aparato_id,
                # El mismo navegador, de cuando estaba autorizado de otra forma o Carta tenía otra llave.
                and_(
                    SuscripcionPersonal.destino_huella == huella,
                    or_(SuscripcionPersonal.llave_huella != llave.huella, ya_no_vale),
                ),
            )
        )
        .execution_options(synchronize_session=False)
    )
    nueva = await sesion.scalar(
        insert_pg(SuscripcionPersonal)
        .values(
            id=uuid4(),
            restaurante_id=restaurante_id,
            aparato_id=aparato_id,
            destino=suscripcion.destino,
            destino_huella=huella,
            p256dh=suscripcion.p256dh,
            auth=suscripcion.auth,
            llave_huella=llave.huella,
        )
        .on_conflict_do_nothing(index_elements=[SuscripcionPersonal.destino_huella])
        .returning(SuscripcionPersonal.id)
    )
    if nueva is None:
        await sesion.rollback()
        raise suscripcion_no_valida()
    await sesion.commit()


async def quitar(sesion: AsyncSession, *, restaurante_id: UUID, aparato_id: UUID) -> None:
    """«Quitar los avisos de este aparato». Vale también sin `AVISOS_LLAVE`: si no, al volver la llave sonaría
    el que alguien quiso quitar. Repetirlo contesta lo mismo. Con la fila del aparato tomada: si no, no vería la que
    otra pestaña está activando y diría que se quitó. Confirma."""
    await _tomar_el_aparato(sesion, aparato_id)
    await sesion.execute(
        delete(SuscripcionPersonal)
        .where(
            SuscripcionPersonal.aparato_id == aparato_id,
            SuscripcionPersonal.restaurante_id == restaurante_id,
        )
        .execution_options(synchronize_session=False)
    )
    await sesion.commit()


# ---------------------------------------------------------------------------
# El acuse
# ---------------------------------------------------------------------------


def firmar_acuse(suscripcion_id: UUID, revisada_en: datetime) -> str:
    return telefonos_comun.firmar_acuse("acuse-personal", {"sus": str(suscripcion_id)}, revisada_en)


def _leer_acuse(texto: str) -> tuple[UUID, datetime] | None:
    """`None` si no lo firmó Carta para el personal o ya venció."""
    leido = telefonos_comun.leer_acuse("acuse-personal", texto)
    if leido is None:
        return None
    dicho, revisada_en = leido
    try:
        return UUID(dicho["sus"]), revisada_en
    except (KeyError, TypeError, ValueError):
        return None


async def confirmar(sesion: AsyncSession, texto: str) -> UUID | None:
    """El aparato enseñó el aviso de esa revisión: no le vuelve a sonar por esas comandas (AC-45.31). Uno que
    llega tarde no hace retroceder la marca. Devuelve de qué restaurante era, o `None` si no vale o ese
    aparato ya no está. Confirma."""
    dicho = _leer_acuse(texto)
    if dicho is None:
        return None
    suscripcion_id, revisada_en = dicho
    restaurante_id = await sesion.scalar(
        update(SuscripcionPersonal)
        .where(SuscripcionPersonal.id == suscripcion_id)
        # `greatest` se salta los nulos: la primera vez queda la de este acuse.
        .values(confirmada_hasta=func.greatest(SuscripcionPersonal.confirmada_hasta, revisada_en))
        .returning(SuscripcionPersonal.restaurante_id)
        .execution_options(synchronize_session=False)
    )
    await sesion.commit()
    if restaurante_id is not None:
        metricas.contar_avisos("personal", "confirmadas")
    return restaurante_id


# ---------------------------------------------------------------------------
# Enviar
# ---------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class Envio:
    suscripcion_id: UUID
    aparato_id: UUID
    resultado: Resultado


@dataclass(frozen=True, slots=True)
class _Aviso:
    tipo: Tipo
    titulo: str
    cuerpo: str
    abre: str
    etiqueta: str
    revisada_en: datetime | None = None  # con acuse

    def para(self, a: Destinatario) -> Mensaje:
        acuse = None if self.revisada_en is None else firmar_acuse(a.id, self.revisada_en)
        return Mensaje(
            carga_declarativa(
                titulo=self.titulo,
                cuerpo=self.cuerpo,
                abre=self.abre,
                etiqueta=self.etiqueta,
                datos={"tipo": self.tipo.value, "acuse": acuse},
            ),
            VIDA_DE_UN_AVISO_S,
            self.etiqueta,
        )


async def _enviar(
    sesion: AsyncSession, mensajero: Mensajero, aviso: _Aviso, destinatarios: Sequence[Destinatario]
) -> list[Envio]:
    """Lo manda a cada uno y quita a los que ya no existen. **Quien llama ya confirmó.**"""
    resultados = await repartir(mensajero, [(a.suscripcion, aviso.para(a)) for a in destinatarios])
    envios = [Envio(a.id, a.aparato_id, r) for a, r in zip(destinatarios, resultados, strict=True)]
    for envio in envios:
        if envio.resultado.que is Que.YA_NO_EXISTE:
            # Por su id: si mientras tanto lo activaron otra vez, la nueva es otra fila y se queda.
            await sesion.execute(
                delete(SuscripcionPersonal).where(SuscripcionPersonal.id == envio.suscripcion_id)
            )
            await sesion.commit()
    return envios


async def mandar_prueba(
    sesion: AsyncSession, mensajero: Mensajero, *, restaurante_id: UUID, aparato_id: UUID
) -> Salio:
    """«Mandar una de prueba» a este aparato. 409 `AVISOS_SIN_ACTIVAR` si no recibiría uno de verdad."""
    destinatarios = await a_quien(
        sesion, mensajero.llave, restaurante_id, SuscripcionPersonal.aparato_id == aparato_id
    )
    slug = await sesion.scalar(select(Restaurante.slug).where(Restaurante.id == restaurante_id))
    await sesion.commit()
    if not destinatarios or slug is None:
        raise _sin_activar()
    [envio] = await _enviar(
        sesion,
        mensajero,
        _Aviso(
            Tipo.PRUEBA,
            "Este aparato te avisa",
            "Así llega el aviso de una comanda sin atender.",
            url_del_personal(slug),
            etiqueta_de(f"prueba-personal:{aparato_id}"),
        ),
        destinatarios,
    )
    return como_salio(envio.resultado)


@dataclass(frozen=True, slots=True)
class SinAtender:
    """Lo que la revisión vio en un restaurante. Las horas, las de la base."""

    restaurante_id: UUID
    cuantas: int
    mesa: str  # la de la comanda más antigua, y la que abre el aviso
    mesa_id: UUID
    desde: datetime  # a qué hora pidió ésa
    # Cuándo se cumplió el plazo de la **más reciente** de ellas: a un aparato que enseñó una revisión
    # posterior no le falta ninguna (AC-45.31).
    olvidada_la_ultima_en: datetime
    revisada_en: datetime


@dataclass(frozen=True, slots=True)
class Avisados:
    # Cuántos aparatos pueden recibir ahora: los que ya la enseñaron y aquellos a los que les salió. En 0, el
    # aviso le toca al dueño en esta misma revisión (AC-45.33).
    pueden_recibir: int
    envios: list[Envio]


async def avisar_comandas(sesion: AsyncSession, mensajero: Mensajero, que: SinAtender) -> Avisados:
    """A los aparatos del personal en turno que no la hayan enseñado (AC-45.30, AC-45.31). **La llama T-4.61**,
    sin transacción abierta. Que el servicio conteste que salió no dice que alguien lo vio.

    Si no lo aceptó, o no contestó a tiempo, ese aparato **no cuenta como que puede recibir**, aunque quizá lo
    recibió: ante la duda, al dueño (AC-45.33). La suscripción se queda y en la revisión siguiente se le vuelve
    a intentar; sólo la quita un 404 o un 410."""
    restaurante = (
        await sesion.execute(
            select(Restaurante.nombre, Restaurante.slug, Restaurante.zona_horaria).where(
                Restaurante.id == que.restaurante_id
            )
        )
    ).one_or_none()
    todos = await a_quien(sesion, mensajero.llave, que.restaurante_id)
    await sesion.commit()
    if restaurante is None or not todos:
        return Avisados(0, [])
    faltan = [
        a
        for a in todos
        if a.confirmada_hasta is None or a.confirmada_hasta < que.olvidada_la_ultima_en
    ]
    titulo, cuerpo = texto_de_comandas(
        restaurante=restaurante.nombre,
        zona=restaurante.zona_horaria,
        cuantas=que.cuantas,
        mesa=que.mesa,
        desde=que.desde,
    )
    envios = await _enviar(
        sesion,
        mensajero,
        _Aviso(
            Tipo.COMANDAS,
            titulo,
            cuerpo,
            f"{url_del_personal(restaurante.slug)}/mesa/{que.mesa_id}",
            etiqueta_de(f"comandas-personal:{que.restaurante_id}"),
            que.revisada_en,
        ),
        faltan,
    )
    sin_salir = sum(e.resultado.que is not Que.SALIO for e in envios)
    return Avisados(len(todos) - sin_salir, envios)


# ---------------------------------------------------------------------------
# Purga
# ---------------------------------------------------------------------------


async def purgar(sesion: AsyncSession, *, lote: int = 500) -> int:
    """Quita hasta `lote` suscripciones de aparatos que ya no están autorizados: ninguno vuelve a estarlo, una
    autorización nueva es otra fila (03 §7). La llama `sesion.TrabajoPeriodico`. Confirma."""
    viejas = (
        await sesion.scalars(
            select(SuscripcionPersonal.id)
            .where(
                ~select(AparatoPersonal.id)
                .where(AparatoPersonal.id == SuscripcionPersonal.aparato_id, *aparatos.vigente())
                .exists()
            )
            .limit(lote)
            .with_for_update(skip_locked=True)
        )
    ).all()
    if viejas:
        await sesion.execute(delete(SuscripcionPersonal).where(SuscripcionPersonal.id.in_(viejas)))
    await sesion.commit()
    return len(viejas)
