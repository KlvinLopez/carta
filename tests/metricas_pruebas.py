"""Ayudantes de las pruebas de las métricas (T-4.6): una sala sembrada fila por fila, con la hora de
cada cosa elegida a mano. El camino real (`entrar`, `confirmar`, `atender`) pone la hora de ahora, y
aquí lo que se prueba es justo en qué día y en qué minuto cae cada fila."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import (
    Comanda,
    ComandaOrden,
    ConteoPlatilloDia,
    EstadoComanda,
    ItemOrden,
    Mesa,
    MiembroSesion,
    OrdenPersonal,
    Restaurante,
    SesionGrupal,
    VisitaAnalitica,
)
from tests.fabricas import codigo_de_mesa


def minutos(n: float) -> timedelta:
    return timedelta(minutes=n)


@dataclass
class Sala:
    """Un restaurante con su zona y quién cancela. Cada mesa sembrada es una mesa física nueva."""

    sesion: AsyncSession
    restaurante_id: UUID
    zona: str
    personal_id: UUID
    siguiente_mesa: int = 900

    @classmethod
    def de(cls, sesion: AsyncSession, restaurante: Restaurante, personal_id: UUID) -> Sala:
        return cls(sesion, restaurante.id, restaurante.zona_horaria, personal_id)

    def hora(self, dia: date, reloj: str) -> datetime:
        """`dia` a las `reloj` (`HH:MM[:SS[.ffffff]]`) en la zona del restaurante, en UTC."""
        local = datetime.combine(dia, time.fromisoformat(reloj), tzinfo=ZoneInfo(self.zona))
        return local.astimezone(UTC)

    async def mesa(self, inicio: datetime, *, viva: bool = False) -> UUID:
        """Una mesa que nació a esa hora; cerrada tres horas después, o `viva`."""
        self.siguiente_mesa += 1
        mesa = Mesa(
            restaurante_id=self.restaurante_id,
            numero=self.siguiente_mesa,
            codigo_publico=codigo_de_mesa(),
        )
        self.sesion.add(mesa)
        await self.sesion.flush()
        grupal = SesionGrupal(
            mesa_id=mesa.id,
            restaurante_id=self.restaurante_id,
            inicio=inicio,
            ultima_actividad_en=inicio,
            estado="activa" if viva else "cerrada",
            fin=None if viva else inicio + timedelta(hours=3),
        )
        self.sesion.add(grupal)
        await self.sesion.commit()
        return grupal.id

    async def comensal(
        self,
        sesion_id: UUID,
        unido_en: datetime,
        visitas: Mapping[date, int] | None = None,
        *,
        se_fue: bool = False,
        alias: str = "Comensal",
    ) -> UUID:
        """Un comensal y cuántos platillos abrió cada día (0 es que sólo vio el menú)."""
        miembro = MiembroSesion(
            sesion_id=sesion_id,
            alias=alias,
            unido_en=unido_en,
            estado="retirado" if se_fue else "activo",
            retirado_en=unido_en + minutos(5) if se_fue else None,
        )
        self.sesion.add(miembro)
        await self.sesion.flush()
        await self.sesion.commit()
        for dia, platillos in (visitas or {}).items():
            await self.visita(miembro.id, dia, platillos)
        return miembro.id

    async def comanda(
        self,
        sesion_id: UUID,
        miembro_id: UUID,
        creada_en: datetime,
        pide: Sequence[tuple[UUID, int]],
        *,
        atendida_a_los: timedelta | None = None,
        cancela: Sequence[timedelta | None] = (),
    ) -> UUID:
        """La comanda con lo que pidió un comensal. `cancela` dice, platillo por platillo, a cuánto de
        salir lo canceló el personal (`None`: no lo canceló); con todos, la comanda queda cancelada."""
        s = self.sesion
        orden = OrdenPersonal(sesion_id=sesion_id, miembro_id=miembro_id, creada_en=creada_en)
        s.add(orden)
        await s.flush()
        items = [
            ItemOrden(
                orden_id=orden.id,
                platillo_id=platillo,
                cantidad=cantidad,
                precio_unitario=Decimal(10),
                subtotal=Decimal(10) * cantidad,
                pedido_por_miembro_id=miembro_id,
            )
            for platillo, cantidad in pide
        ]
        s.add_all(items)
        await s.flush()
        await s.execute(
            update(OrdenPersonal)
            .where(OrdenPersonal.id == orden.id)
            .values(estado="enviada", bloqueada=True, confirmada_en=creada_en)
        )
        secuencia = await s.scalar(
            select(func.coalesce(func.max(Comanda.secuencia), 0) + 1).where(
                Comanda.sesion_id == sesion_id
            )
        )
        mesa_id = await s.scalar(select(SesionGrupal.mesa_id).where(SesionGrupal.id == sesion_id))
        comanda = Comanda(
            restaurante_id=self.restaurante_id,
            mesa_id=mesa_id,
            sesion_id=sesion_id,
            secuencia=secuencia,
            creada_en=creada_en,
        )
        s.add(comanda)
        await s.flush()
        s.add(ComandaOrden(comanda_id=comanda.id, orden_id=orden.id))
        await s.flush()
        cancelados = [(i, t) for i, t in zip(items, cancela, strict=False) if t is not None]
        for item, a_los in cancelados:
            await s.execute(
                update(ItemOrden)
                .where(ItemOrden.id == item.id)
                .values(
                    estado="cancelado_personal",
                    cancelado_en=creada_en + a_los,
                    cancelado_por_personal_id=self.personal_id,
                )
            )
        if len(cancelados) == len(items):
            comanda.estado = EstadoComanda.cancelada
        elif atendida_a_los is not None:
            comanda.estado = EstadoComanda.atendida
            comanda.atendida_en = creada_en + atendida_a_los
        await s.commit()
        return comanda.id

    async def visita(self, miembro_id: UUID, dia: date, platillos: int = 0) -> None:
        """Lo que un comensal abrió ese día (0 es que sólo vio el menú)."""
        self.sesion.add(
            VisitaAnalitica(
                miembro_id=miembro_id,
                dia=dia,
                veces_menu=1,
                veces_platillo=platillos,
                veces_busqueda=0,
                veces_filtro=0,
            )
        )
        await self.sesion.commit()

    async def vistas(self, platillo_id: UUID, por_dia: Mapping[date, int]) -> None:
        for dia, vistas in por_dia.items():
            self.sesion.add(
                ConteoPlatilloDia(
                    platillo_id=platillo_id,
                    dia=dia,
                    restaurante_id=self.restaurante_id,
                    vistas=vistas,
                )
            )
        await self.sesion.commit()


# ---------------------------------------------------------------------------
# La semana 2026-W47 de una sala de Tijuana, con sus cuentas a mano
# ---------------------------------------------------------------------------

LUNES = date(2026, 11, 16)
MIERCOLES = date(2026, 11, 18)
JUEVES = date(2026, 11, 19)
VIERNES = date(2026, 11, 20)
DOMINGO = date(2026, 11, 22)


async def sembrar_semana(sala: Sala, tacos: UUID, sopa: UUID, flan: UUID) -> UUID:
    """La semana del 16 al 22 de noviembre de 2026, vista el viernes 20 a las 20:00 (UTC−8):

    | mesa | nace | comensales (platillos que abrieron) | comandas: espera, quién la vio |
    |---|---|---|---|
    | A | domingo 15, 23:59:59.999999 | uno el domingo (9); otro el lunes 0:30 (0) | lunes 0:40, a los 11 min |
    | B | lunes 16, 0:00:00 | dos (2 y 1) | a los 10 min, vista a los 10 exactos; a la hora, vista a los 5; a las 2 h, cancelada a los 12 |
    | C | miércoles 18, 23:50 | uno (2 el miércoles y 1 el jueves) | jueves 0:10, a los 60 s |
    | D | jueves 19, 14:00 | uno (2) | 14:30, cancelada a los 5 min |
    | E | viernes 20, 13:00 | uno que sale (1) y vuelve (1) | ninguna |
    | F | viernes 20, 19:00 (viva) | uno, sin visita | 19:30, nadie la ha visto |

    - Mesas: B, C, D, E, F = **5** (la A nació el domingo). Hoy: E y F = **2**.
    - Entraron: A 1 + B 2 + C 1 + D 1 + E 2 + F 1 = **8**. Hoy: E 2 + F 1 = **3**.
    - Comandas: A 1 + B 3 + C 1 + D 1 + F 1 = **7**. Hoy: **1**.
    - M2: B (3) y C (3) = 2 de 5 = **0.4**. M3: B, C, D, F = 4 de 5 = **0.8**.
    - M4: 10, 20, 30 y 30 min → mediana **25 min** = 1500 s.
    - G1: la de A (11 min), la cancelada a los 12 y la de F (30 min) = **3**.
    - Piezas: tacos 2 + 1 + 1 + 1 = 5 (y 3 canceladas); sopa 4 (y 1 cancelada); flan, 2 canceladas:
      pedido, con 0 piezas.

    Regresa al comensal de la F: con una visita suya, las mesas con visita pasan de 4 a 5."""
    a = await sala.mesa(sala.hora(date(2026, 11, 15), "23:59:59.999999"))
    await sala.comensal(a, sala.hora(date(2026, 11, 15), "23:59:59.999999"), {LUNES: 9})
    tarde = await sala.comensal(a, sala.hora(LUNES, "00:30"), {LUNES: 0})
    await sala.comanda(
        a, tarde, sala.hora(LUNES, "00:40"), [(tacos, 2)], atendida_a_los=minutos(11)
    )

    b = await sala.mesa(sala.hora(LUNES, "00:00"))
    ana = await sala.comensal(b, sala.hora(LUNES, "00:00"), {LUNES: 2})
    await sala.comensal(b, sala.hora(LUNES, "00:05"), {LUNES: 1})
    await sala.comanda(
        b,
        ana,
        sala.hora(LUNES, "00:10"),
        [(sopa, 1), (tacos, 1)],
        atendida_a_los=minutos(10),
        cancela=[minutos(1)],
    )
    await sala.comanda(b, ana, sala.hora(LUNES, "01:00"), [(sopa, 4)], atendida_a_los=minutos(5))
    await sala.comanda(b, ana, sala.hora(LUNES, "02:00"), [(tacos, 3)], cancela=[minutos(12)])

    c = await sala.mesa(sala.hora(MIERCOLES, "23:50"))
    carla = await sala.comensal(c, sala.hora(MIERCOLES, "23:50"), {MIERCOLES: 2, JUEVES: 1})
    await sala.comanda(
        c, carla, sala.hora(JUEVES, "00:10"), [(tacos, 1)], atendida_a_los=minutos(1)
    )

    d = await sala.mesa(sala.hora(JUEVES, "14:00"))
    dani = await sala.comensal(d, sala.hora(JUEVES, "14:00"), {JUEVES: 2})
    await sala.comanda(d, dani, sala.hora(JUEVES, "14:30"), [(flan, 2)], cancela=[minutos(5)])

    e = await sala.mesa(sala.hora(VIERNES, "13:00"))
    await sala.comensal(e, sala.hora(VIERNES, "13:00"), {VIERNES: 1}, se_fue=True)
    await sala.comensal(e, sala.hora(VIERNES, "13:20"), {VIERNES: 1})

    f = await sala.mesa(sala.hora(VIERNES, "19:00"), viva=True)
    fer = await sala.comensal(f, sala.hora(VIERNES, "19:00"))
    await sala.comanda(f, fer, sala.hora(VIERNES, "19:30"), [(tacos, 1)])
    return fer
