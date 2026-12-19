"""«No lo conozco» y sacar entre dos (T-4.23 y T-4.27, Spec 004 US-42, AC-42.15 a AC-42.17 y
AC-42.27). Sin FastAPI.

**Qué es.** Cuando alguien se une a una mesa, los demás comensales ven «Entró <alias>» con un
toque «No lo conozco» (AC-42.15: el teléfono compara `MiembroDeSesion.unido_en`). El **primer**
comensal que lo toca avisa al personal de esa mesa (`MesaOp.dudas`, `MiembroOp.no_lo_conocen`) y
pregunta a los demás («Ana no conoce a Comensal 3. ¿Lo sacamos?», `SesionEstado.dudas`, que no
llega a «Comensal 3»: B1 de la ronda 1); un solo comensal nunca saca a nadie (AC-42.16). El
**segundo** que lo confirma (el mismo toque, sobre la misma persona) la saca con las reglas de
«quitar» del personal (AC-31.1, AC-31.2): si responde por algo de una comanda, o ya cerró su
cuenta, no sale y la decisión queda con el personal (`con_el_personal`, AC-42.17, lectura 5).
**Sólo se duda de quien entró después** (AC-42.27, A16): los dos votos, el que avisa y el que
confirma, los da sólo quien entró a la mesa antes que la persona (`unido_en` estrictamente menor:
a la vez tampoco vale), y lo exige este servicio, no sólo el teléfono.

**Resultados** (`NoLoConozcoRespuesta.resultado`): `avisado` (el primero), `ya_avisado` (quien ya
lo dijo de esa persona, aunque el personal lo haya resuelto: un aviso por persona, Spec 004 §6),
`retirado` (el segundo confirma y la persona sale) y `con_el_personal`. Sobre sí mismo, 409
`SOBRE_TI_MISMO`; sobre alguien que ya no está en la mesa (retirado o flotante), que no existe o
que es de otra mesa, el mismo 404 `MIEMBRO_NO_ENCONTRADO`; sobre quien entró antes o a la vez,
409 `ENTRO_ANTES_QUE_TU`. Ningún 409 guarda nada ni mueve la última actividad.

**Cuánto vive una duda** (lectura de la maestra del 18 de diciembre, 04 §11): ningún reloj la
cierra (T-3.18). Deja de salir (y de contar como primer voto) cuando la persona sobre la que es
**o quien la dijo** ya no está en la mesa (sacada entre dos, quitada, salió, «perdió su lugar» o
su cuenta pasada; A1 de la ronda 1) o cuando el personal toca «Todo bien»
de esa mesa (`sesion.resolver_dudas`, desde `entrada.todo_bien`): fue, vio y decide que se queda.

**Lente de abuso** (Spec 004 §6): nadie de fuera lo provoca (hace falta ser comensal de la mesa,
y unirse pide la llave); avisa, no saca: a nadie deja fuera un solo comensal. **Sólo dudan de
alguien quienes ya estaban cuando entró** (AC-42.27, A16): un intruso que mete un segundo
teléfono suyo con «Agregar a alguien» llegó, con los dos, después de quien ya estaba, así que no
puede avisar ni confirmar sobre él (409 `ENTRO_ANTES_QUE_TU`); por lo mismo, el primer voto que
completa el par es sólo el de quien entró antes que la persona (una duda guardada antes de T-4.27
por quien llegó después ni sale ni cuenta: `sesion.dudas_pendientes`). Dos que llegaron antes que un comensal sin cargos sí pueden
sacarlo (riesgo que la spec acepta); vuelve con «Agregar a alguien» o con el mesero. Al intruso
que llegó primero lo quita el mesero (AC-31.1). **La protección es por fila de la mesa
(`miembro_sesion`), no por persona:** el comensal no tiene identidad en el servidor (regla dura
10). Quien sale y vuelve, o entra de nuevo sin su cookie o con el pase vencido, es un comensal
nuevo que llegó después, y los que ya estaban sí pueden dudar de él: si Ana sale y Marisol le da
la llave otra vez, los dos teléfonos de Beto la sacan. Es el mismo riesgo aceptado de dos que
llegaron antes que un comensal sin cargos. Cada comensal manda como mucho un aviso por
persona (`uq_duda_mesa_sobre_por`), y cada par de comensales sólo en un sentido, así que una
mesa de 12 deja como mucho 66 filas.

**Candados** (protocolo de `app.services.orden`): la sesión `FOR UPDATE` (sacar a alguien puede
completar la ronda de los demás y avanzar la mesa, como «quitar»), después los miembros en otra
sentencia y las comandas `FOR SHARE` (`correcciones._en_comandas`). Una transacción y un
`commit()`; después, `sesion.cache_estados.invalidar`. Los avisos salen por el disparador
(`tr_aviso_duda_mesa`, `0013`).
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errores import ErrorCarta
from app.core.seguridad import Invitado
from app.db.models import DudaMesa, MiembroSesion, SesionGrupal
from app.services import ciclo, correcciones
from app.services import orden as servicio_orden
from app.services import sesion as servicio_sesion
from app.services.estado_mesa import evaluar_mesa
from app.services.marcas import nueva_marca

Resultado = Literal["avisado", "ya_avisado", "retirado", "con_el_personal"]


def sobre_ti_mismo() -> ErrorCarta:
    return ErrorCarta("SOBRE_TI_MISMO", "No puedes decir eso de ti.", 409)


def entro_antes_que_tu() -> ErrorCarta:
    """AC-42.27 (A16): la persona entró a la mesa antes que quien lo dice, o a la vez."""
    return ErrorCarta(
        "ENTRO_ANTES_QUE_TU",
        "Sólo puedes decirlo de quien entró a la mesa después que tú.",
        409,
    )


def llego_despues(sobre: MiembroSesion, por: MiembroSesion) -> bool:
    """¿`sobre` entró a la mesa **después** que `por`? Sólo así puede `por` dudar de `sobre`
    (AC-42.27, A16): de quien llegó antes no, y de quien llegó a la vez (el mismo `unido_en`,
    lectura de la maestra) tampoco."""
    return sobre.unido_en > por.unido_en


async def no_lo_conozco(
    sesion: AsyncSession,
    invitado: Invitado,
    sobre_miembro_id: UUID,
    *,
    ahora: datetime | None = None,
) -> Resultado:
    """El comensal del pase dice «No lo conozco» de `sobre_miembro_id` (AC-42.16, AC-42.17).
    410 si la mesa se cerró; 401 con un pase ajeno; 403 `FUERA_DE_LA_MESA` si quien lo dice ya
    no está en la mesa. Mover la última actividad cuenta como acción de la mesa, como llamar al
    mesero. Confirma."""
    momento = ahora or servicio_sesion.hora_actual()
    try:
        grupal, yo = await ciclo._del_comensal(sesion, invitado)
        if sobre_miembro_id == yo.id:
            raise sobre_ti_mismo()
        sobre = await ciclo._miembro(sesion, grupal.id, sobre_miembro_id)
        if sobre is None or sobre.estado in servicio_sesion.ESTADOS_MIEMBRO_SIN_LUGAR:
            raise ciclo.miembro_no_encontrado()
        # AC-42.27, para los dos votos y antes de guardar nada: un intruso con dos teléfonos no
        # saca a quien ya estaba. `unido_en` no cambia nunca y se fijó con este mismo candado
        # (`entrada._hora_de_entrada`), así que su orden es el orden en que cada quien entró.
        if not llego_despues(sobre, yo):
            raise entro_antes_que_tu()
        resultado = await _decidir(sesion, grupal, yo, sobre, momento)
        if resultado == "ya_avisado":
            await sesion.rollback()
            return resultado
        grupal.ultima_actividad_en = momento
        await sesion.flush()
    except BaseException:
        await sesion.rollback()
        raise
    await sesion.commit()
    servicio_sesion.cache_estados.invalidar(grupal.id)
    return resultado


async def _decidir(
    sesion: AsyncSession,
    grupal: SesionGrupal,
    yo: MiembroSesion,
    sobre: MiembroSesion,
    momento: datetime,
) -> Resultado:
    """Con la sesión bloqueada: anota (o reabre) la duda de `yo` y, si otro comensal ya la tenía
    pendiente, intenta sacar a `sobre`."""
    mia = await sesion.scalar(
        select(DudaMesa)
        .where(DudaMesa.sobre_miembro_id == sobre.id, DudaMesa.por_miembro_id == yo.id)
        .execution_options(populate_existing=True)
    )
    # Cuenta como primer voto la duda de otro que todavía sale (`sesion.dudas_pendientes`, la
    # única definición): la de quien **sigue en la mesa** (A1 de la ronda 1 de T-4.23: la de
    # alguien que el personal quitó, que salió o que perdió su lugar ya no es de la mesa, y con
    # ella un solo comensal sacaba a otro, AC-42.16) y entró **antes** que `sobre` (AC-42.27: una
    # guardada antes de T-4.27 por quien llegó después tampoco completa el par). Con la sesión
    # bloqueada, lo que se lee es lo confirmado: quitar o salir también toman la sesión
    # `FOR UPDATE`.
    otros = any(
        d.sobre_miembro_id == sobre.id and d.por_miembro_id != yo.id
        for d in await servicio_sesion.dudas_pendientes(sesion, [grupal.id])
    )
    if mia is not None and (mia.resuelta_en is None or not otros):
        # Un aviso por persona: lo que el personal ya resolvió no se vuelve a levantar solo; sí
        # cuenta para confirmar la duda nueva de otro comensal (abajo).
        return "ya_avisado"
    if mia is None:
        sesion.add(DudaMesa(sesion_id=grupal.id, sobre_miembro_id=sobre.id, por_miembro_id=yo.id))
    else:
        mia.resuelta_en = None
    await sesion.flush()
    if not otros:
        return "avisado"
    return await _sacar(sesion, grupal, sobre, momento)


async def _sacar(
    sesion: AsyncSession, grupal: SesionGrupal, sobre: MiembroSesion, momento: datetime
) -> Resultado:
    """El segundo confirmó: sale con las reglas de «quitar» del personal (AC-31.1, AC-31.2,
    `correcciones.quitar`). Si responde por algo de una comanda o su cuenta ya no está abierta,
    no sale y lo decide el personal (las dos dudas siguen saliendo en su detalle)."""
    if sobre.estado not in servicio_orden.ESTADOS_MIEMBRO_PIDE:
        return "con_el_personal"  # cuenta cerrada o pagada: el personal la reabre o la pasa
    if await correcciones._en_comandas(sesion, sobre.id):
        return "con_el_personal"
    await correcciones._descartar_lo_no_enviado(sesion, grupal, sobre.id)
    sobre.estado = "retirado"
    sobre.retirado_en = momento
    # La marca es de los comensales (sin autor del restaurante): la mesa lo decidió entre dos.
    sesion.add(nueva_marca(grupal, "comensal_retirado", miembro_id=sobre.id))
    grupal.ultima_actividad_en = momento
    await sesion.flush()
    # Lo mismo que «quitar»: sin él la ronda de los demás puede quedar completa y la mesa avanzar.
    await servicio_orden.enviar_si_todos_listos(sesion, grupal, ahora=momento)
    await evaluar_mesa(sesion, grupal, momento, None)
    return "retirado"
