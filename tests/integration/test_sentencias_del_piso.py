"""T-4.30: la foto del piso lee **una sentencia por tabla** para todo el restaurante.

Sobre un restaurante escrito directo en la base con las fases de la mesa (libre, armando, enviada,
servida, cuenta cerrada, dudas y llave, atendida por el dueño, marcada…), la foto manda el mismo
número de sentencias con 6 mesas ocupadas que con 40: sin esto, un N+1 vuelve sin que nadie lo
note. T-4.32 retiró la comparación con el código de antes de T-4.30 (`tests/piso_de_antes.py`):
cambió a propósito lo que ve el piso (las tres horas), y esta cuenta es lo que se queda.
"""

from __future__ import annotations

import itertools
from collections.abc import Awaitable, Callable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from sqlalchemy import event, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Mesa, PersonalRestaurante, Restaurante, Usuario
from app.services import comanda as servicio_comanda
from tests import fabricas

# ---------------------------------------------------------------------------
# Un restaurante con las fases de la mesa, escrito directo en la base
# ---------------------------------------------------------------------------

_contador = itertools.count(1)


async def _uno(sesion: AsyncSession, sql: str, **parametros: Any) -> Any:
    return await sesion.scalar(text(sql), parametros)


async def _hacer(sesion: AsyncSession, sql: str, **parametros: Any) -> None:
    await sesion.execute(text(sql), parametros)


@dataclass
class Piso:
    """Lo que se escribe para un restaurante: sus mesas, su menú, su personal y su dueño."""

    sesion: AsyncSession
    restaurante: Restaurante
    persona: PersonalRestaurante
    usuario: Usuario
    platillos: list[UUID]
    mesas: list[Mesa]

    async def abrir(
        self, mesa: Mesa, estado: str = "activa", entrada_cerrada: bool = False
    ) -> UUID:
        return await _uno(
            self.sesion,
            "INSERT INTO sesion_grupal (mesa_id, restaurante_id, estado, entrada_cerrada, "
            "cuenta_cerrada_en, pagada_en) VALUES (:m, :r, CAST(:e AS text), :c, "
            "CASE WHEN CAST(:e AS text) IN ('cuenta_cerrada', 'pagada') THEN now() END, "
            "CASE WHEN CAST(:e AS text) = 'pagada' THEN now() END) RETURNING id",
            m=mesa.id,
            r=self.restaurante.id,
            e=estado,
            c=entrada_cerrada,
        )

    async def comensal(
        self, sesion_id: UUID, alias: str | None, hace_s: int, estado: str = "activo"
    ) -> UUID:
        """Un comensal que entró hace `hace_s` segundos, con las marcas que su estado exige."""
        return await _uno(
            self.sesion,
            "INSERT INTO miembro_sesion (sesion_id, alias, color_avatar, estado, unido_en, "
            "retirado_en, cuenta_cerrada_en, pago_validado_en) VALUES (:s, :a, '#B8860B', CAST(:e AS text), "
            "now() - make_interval(secs => CAST(:h AS integer)), CASE WHEN CAST(:e AS text) = 'retirado' THEN now() END, "
            "CASE WHEN CAST(:e AS text) IN ('cuenta_cerrada', 'pagada') THEN now() END, "
            "CASE WHEN CAST(:e AS text) = 'pagada' THEN now() END) RETURNING id",
            s=sesion_id,
            a=alias,
            e=estado,
            h=hace_s,
        )

    async def orden(
        self,
        sesion_id: UUID,
        miembro_id: UUID,
        estado: str = "armando",
        items: tuple[tuple[int, int, str | None, bool], ...] = (),
    ) -> UUID:
        """Una orden con sus ítems `(platillo, cantidad, notas, cancelado)`; se escribe armando
        y después pasa a su estado (una bloqueada no admite ítems nuevos)."""
        orden = await _uno(
            self.sesion,
            "INSERT INTO orden_personal (sesion_id, miembro_id) VALUES (:s, :m) RETURNING id",
            s=sesion_id,
            m=miembro_id,
        )
        cancelar = []
        for platillo, cantidad, notas, cancelado in items:
            item = await _uno(
                self.sesion,
                "INSERT INTO item_orden (orden_id, platillo_id, cantidad, precio_unitario, "
                "subtotal, pedido_por_miembro_id, notas) VALUES (:o, :p, :c, 60, "
                "60 * CAST(:c AS integer), :m, :n) RETURNING id",
                o=orden,
                p=self.platillos[platillo],
                c=cantidad,
                m=miembro_id,
                n=notas,
            )
            if cancelado:
                cancelar.append(item)
        if estado != "armando":
            await _hacer(
                self.sesion,
                "UPDATE orden_personal SET estado = :e, bloqueada = true, "
                "confirmada_en = now() WHERE id = :o",
                e=estado,
                o=orden,
            )
        for item in cancelar:  # INV-3: un ítem nace vigente y se cancela ya confirmado
            await _hacer(
                self.sesion,
                "UPDATE item_orden SET estado = 'cancelado_personal', cancelado_en = now(), "
                "cancelado_por_personal_id = :pr WHERE id = :i",
                pr=self.persona.id,
                i=item,
            )
        return orden

    async def comanda(
        self,
        mesa: Mesa,
        sesion_id: UUID,
        ordenes: list[UUID],
        secuencia: int,
        estado: str = "abierta",
        hace_s: int = 0,
        por: str = "personal",
    ) -> UUID:
        autor_p = str(self.persona.id) if por == "personal" else None
        autor_u = str(self.usuario.id) if por == "dueno" else None
        atendida = estado in ("atendida", "servida", "cancelada")
        comanda = await _uno(
            self.sesion,
            "INSERT INTO comanda (restaurante_id, mesa_id, sesion_id, secuencia, estado, "
            "creada_en, atendida_en, servida_en, atendida_por_personal_id, "
            "atendida_por_usuario_id, servida_por_personal_id, servida_por_usuario_id, "
            "total_estimado, num_comensales) VALUES (:r, :m, :s, :q, :e, "
            "now() - make_interval(secs => CAST(:h AS integer)), "
            "CASE WHEN CAST(:a AS boolean) THEN now() - make_interval(secs => CAST(:h AS integer)) + interval '1 min' END, "
            "CASE WHEN CAST(:sv AS boolean) THEN now() - make_interval(secs => CAST(:h AS integer)) + interval '2 min' END, "
            "CASE WHEN CAST(:a AS boolean) THEN CAST(:ap AS uuid) END, CASE WHEN CAST(:a AS boolean) THEN CAST(:au AS uuid) END, "
            "CASE WHEN CAST(:sv AS boolean) THEN CAST(:ap AS uuid) END, CASE WHEN CAST(:sv AS boolean) THEN CAST(:au AS uuid) END, "
            "120.50, :nc) RETURNING id",
            r=self.restaurante.id,
            m=mesa.id,
            s=sesion_id,
            q=secuencia,
            e=estado,
            h=hace_s,
            a=atendida and estado != "cancelada",
            sv=estado == "servida",
            ap=autor_p,
            au=autor_u,
            nc=len(ordenes),
        )
        for orden in ordenes:
            await _hacer(
                self.sesion,
                "INSERT INTO comanda_orden (comanda_id, orden_id) VALUES (:c, :o)",
                c=comanda,
                o=orden,
            )
        return comanda

    async def llamada(
        self,
        mesa: Mesa,
        sesion_id: UUID,
        hace_s: int,
        motivo: str = "atencion",
        atendida: bool = False,
    ) -> None:
        await _hacer(
            self.sesion,
            "INSERT INTO llamada_mesero (restaurante_id, mesa_id, sesion_id, motivo, creada_en, "
            "atendida_en) VALUES (:r, :m, :s, :mo, now() - make_interval(secs => CAST(:h AS integer)), "
            "CASE WHEN CAST(:a AS boolean) THEN now() END)",
            r=self.restaurante.id,
            m=mesa.id,
            s=sesion_id,
            mo=motivo,
            h=hace_s,
            a=atendida,
        )

    async def duda(self, sesion_id: UUID, sobre: UUID, por: UUID, resuelta: bool = False) -> None:
        await _hacer(
            self.sesion,
            "INSERT INTO duda_mesa (sesion_id, sobre_miembro_id, por_miembro_id, resuelta_en) "
            "VALUES (:s, :so, :po, CASE WHEN CAST(:x AS boolean) THEN now() END)",
            s=sesion_id,
            so=sobre,
            po=por,
            x=resuelta,
        )

    async def llave(
        self,
        mesa: Mesa,
        sesion_id: UUID | None,
        *,
        dada_por: str = "personal",
        vence_min: int = 5,
        miembro_id: UUID | None = None,
        entradas: int = 1,
        cupo: int = 4,
        sustituida: bool = False,
    ) -> None:
        n = next(_contador)
        await _hacer(
            self.sesion,
            "INSERT INTO llave_mesa (restaurante_id, mesa_id, sesion_id, dada_por, personal_id, "
            "usuario_id, miembro_id, cupo, entradas_cifras, cifras_hash, token_hash, creada_en, "
            "vence_en, sustituida_en) VALUES (:r, :m, :s, CAST(:d AS text), CASE WHEN CAST(:d AS text) = 'personal' THEN CAST(:p AS uuid) "
            "END, CASE WHEN CAST(:d AS text) = 'operador' THEN CAST(:u AS uuid) END, :mb, :cu, :en, "
            "md5(:k) || md5(:k), md5(:t) || md5(:t), now() - interval '20 min', "
            "now() + make_interval(mins => CAST(:v AS integer)), "
            "CASE WHEN CAST(:x AS boolean) THEN now() - interval '10 min' END)",
            r=self.restaurante.id,
            m=mesa.id,
            s=sesion_id,
            d=dada_por,
            p=str(self.persona.id),
            u=str(self.usuario.id),
            mb=miembro_id,
            en=entradas,
            cu=cupo,
            x=sustituida,
            k=f"cifras-{n}",
            t=f"token-{n}",
            v=vence_min,
        )

    async def marcar(self, mesa: Mesa, por: str) -> None:
        await _hacer(
            self.sesion,
            "UPDATE mesa SET marcada_en = now() - interval '3 min', "
            "marcada_por_personal_id = :p, marcada_por_usuario_id = :u WHERE id = :m",
            p=self.persona.id if por == "personal" else None,
            u=self.usuario.id if por == "dueno" else None,
            m=mesa.id,
        )


Fase = Callable[[Piso, Mesa], Awaitable[None]]


async def _libre(p: Piso, m: Mesa) -> None:
    return None


async def _armando(p: Piso, m: Mesa) -> None:
    s = await p.abrir(m)
    a = await p.comensal(s, "Ana", 900)
    b = await p.comensal(s, "Beto", 800)
    await p.comensal(s, "Flor", 700, estado="flotante")
    await p.orden(s, a, items=((0, 2, "sin cebolla", False), (1, 1, None, False)))
    await p.orden(s, b)  # armando y vacía
    await p.llamada(m, s, 120)


async def _lista(p: Piso, m: Mesa) -> None:
    s = await p.abrir(m, "lista_para_enviar", entrada_cerrada=True)
    a = await p.comensal(s, "Ana", 900)
    b = await p.comensal(s, "Ana", 850)  # mismo alias
    c = await p.comensal(s, None, 800, estado="retirado")
    await p.orden(s, a, "confirmada", items=((2, 1, None, False),))
    await p.orden(s, b, "confirmada")  # «No voy a pedir»
    await p.orden(s, c, "cerrada")
    # Sin lugar y con la orden todavía confirmada: no cuentan en «N de M listos» (ronda 1).
    d = await p.comensal(s, "Dora", 780, estado="retirado")
    e = await p.comensal(s, "Elsa", 760, estado="flotante")
    await p.orden(s, d, "confirmada", items=((0, 1, None, False),))
    await p.orden(s, e, "confirmada", items=((1, 1, None, False),))


async def _enviada(p: Piso, m: Mesa) -> None:
    s = await p.abrir(m)
    a = await p.comensal(s, "Ana", 1800)
    b = await p.comensal(s, "Beto", 1700, estado="desconectado")
    o1 = await p.orden(s, a, "enviada", items=((0, 1, None, False), (1, 3, "bien cocido", True)))
    o2 = await p.orden(s, b, "enviada", items=((2, 2, None, False),))
    await p.comanda(m, s, [o1, o2], 1, "abierta", hace_s=600)
    await p.orden(s, a, items=((3, 1, None, False),))  # la ronda 2, armando
    await p.llamada(m, s, 300)
    await p.llamada(m, s, 200, atendida=True)
    await p.llamada(m, s, 100, motivo="mesa_por_limpiar")


async def _atendida(p: Piso, m: Mesa) -> None:
    s = await p.abrir(m)
    a = await p.comensal(s, "Carla", 2000)
    b = await p.comensal(s, "Dani", 1900)
    o1 = await p.orden(s, a, "enviada", items=((1, 1, None, False),))
    await p.orden(s, b, "enviada")  # «No voy a pedir» de la ronda 1: sin comanda
    await p.comanda(m, s, [o1], 1, "atendida", hace_s=900)


async def _servida_y_otra(p: Piso, m: Mesa) -> None:
    s = await p.abrir(m)
    a = await p.comensal(s, "Eva", 3000)
    b = await p.comensal(s, "Fito", 2900)
    o1 = await p.orden(s, a, "enviada", items=((0, 1, None, False),))
    await p.comanda(m, s, [o1], 1, "servida", hace_s=2400, por="dueno")
    # La ronda 2: una sola persona con más de 12 piezas («Confirma en la mesa», AC-42.21).
    o2 = await p.orden(s, a, "enviada", items=((2, 7, None, False), (3, 6, "para llevar", False)))
    await p.orden(s, b, "confirmada", items=((1, 1, None, False),))
    await p.comanda(m, s, [o2], 2, "abierta", hace_s=600)


async def _cancelada(p: Piso, m: Mesa) -> None:
    s = await p.abrir(m)
    a = await p.comensal(s, "Gil", 1500)
    o1 = await p.orden(s, a, "enviada", items=((0, 1, None, True),))
    await p.comanda(m, s, [o1], 1, "cancelada", hace_s=1200)


async def _cuenta_cerrada(p: Piso, m: Mesa) -> None:
    s = await p.abrir(m, "cuenta_cerrada")
    a = await p.comensal(s, "Hugo", 4000, estado="cuenta_cerrada")
    b = await p.comensal(s, "Iris", 3900, estado="cuenta_cerrada")
    await _hacer(
        p.sesion,
        "UPDATE miembro_sesion SET cuenta_cerrada_en = now(), propina_centavos = 1500 "
        "WHERE sesion_id = :s",
        s=s,
    )
    await _hacer(p.sesion, "UPDATE miembro_sesion SET aviso_pagado_en = now() WHERE id = :m", m=a)
    o1 = await p.orden(s, a, "cerrada", items=((0, 2, None, False),))
    o2 = await p.orden(s, b, "cerrada", items=((1, 1, None, False),))
    await p.comanda(m, s, [o1, o2], 1, "servida", hace_s=3000)
    await p.llamada(m, s, 60)


async def _pagada(p: Piso, m: Mesa) -> None:
    s = await p.abrir(m, "pagada")
    a = await p.comensal(s, "Juan", 5000, estado="pagada")
    await _hacer(
        p.sesion,
        "UPDATE miembro_sesion SET cuenta_cerrada_en = now(), aviso_pagado_en = now(), "
        "pago_validado_en = now() WHERE id = :m",
        m=a,
    )
    o1 = await p.orden(s, a, "cerrada", items=((2, 1, None, False),))
    await p.comanda(m, s, [o1], 1, "servida", hace_s=4000, por="dueno")


async def _dudas_y_llave(p: Piso, m: Mesa) -> None:
    s = await p.abrir(m)
    a = await p.comensal(s, "Kiko", 900)
    b = await p.comensal(s, "Lalo", 800)
    c = await p.comensal(s, "Mia", 700)
    d = await p.comensal(s, "Nora", 600, estado="retirado")
    await p.duda(s, b, a)  # cuenta: `a` entró antes que `b`
    await p.duda(s, c, a)
    await p.duda(s, c, b)  # la segunda sobre `c`: el piso cuenta comensales, no votos
    await p.duda(s, a, c)  # no cuenta: `c` entró después
    await p.duda(s, b, c, resuelta=True)
    await p.duda(s, d, a)  # no cuenta: `d` ya se fue
    await p.llave(m, s, entradas=2)
    await p.llave(m, s, dada_por="comensal", miembro_id=a)  # la del comensal no sale


async def _avisos_de_pago(p: Piso, m: Mesa) -> None:
    s = await p.abrir(m)
    a = await p.comensal(s, "Olga", 900)
    b = await p.comensal(s, "Pepe", 800, estado="retirado")
    for miembro in (a, b):  # el retirado cuenta en la versión, no en el número de la mesa
        await _hacer(
            p.sesion, "UPDATE miembro_sesion SET aviso_pagado_en = now() WHERE id = :m", m=miembro
        )
    await p.orden(s, a, "confirmada", items=((0, 1, None, False),))


async def _libre_con_llave(p: Piso, m: Mesa) -> None:
    await p.llave(m, None, dada_por="operador", vence_min=8)
    # La que sustituyó, sin vencer y con otro cupo, escrita después (ronda 1, punto 4b).
    await p.llave(m, None, vence_min=9, cupo=6, sustituida=True)


async def _libre_llave_vencida(p: Piso, m: Mesa) -> None:
    await p.llave(m, None, vence_min=-1)


async def _marcada_personal(p: Piso, m: Mesa) -> None:
    await p.marcar(m, "personal")


async def _marcada_dueno(p: Piso, m: Mesa) -> None:
    await p.marcar(m, "dueno")


async def _cerrada_con_pendiente(p: Piso, m: Mesa) -> None:
    """La comanda pendiente de una mesa ya cerrada: sigue en la base, pero ya no es pendiente del
    piso ni entra en su versión (T-4.78). Y la llave de esa sesión terminada, que ya no sale."""
    s = await p.abrir(m)
    a = await p.comensal(s, "Quique", 7000)
    o1 = await p.orden(s, a, "cerrada", items=((1, 2, None, False),))
    await p.comanda(m, s, [o1], 1, "atendida", hace_s=6000)
    await p.llave(m, s)
    await _hacer(
        p.sesion, "UPDATE sesion_grupal SET estado = 'cerrada', fin = now() WHERE id = :s", s=s
    )


async def _reutilizada(p: Piso, m: Mesa) -> None:
    """La mesa reutilizada (ronda 1, punto 4a): la sesión anterior cerró con dos comandas y la
    viva no tiene ninguna. `ultima_comanda` es la de la sesión, no la de la mesa."""
    s1 = await p.abrir(m)
    a = await p.comensal(s1, "Tere", 9000)
    o1 = await p.orden(s1, a, "cerrada", items=((0, 1, None, False),))
    await p.comanda(m, s1, [o1], 1, "servida", hace_s=8000)
    o2 = await p.orden(s1, a, "cerrada", items=((1, 1, None, False),))
    await p.comanda(m, s1, [o2], 2, "servida", hace_s=7000)
    await _hacer(
        p.sesion, "UPDATE sesion_grupal SET estado = 'cerrada', fin = now() WHERE id = :s", s=s1
    )
    s2 = await p.abrir(m)
    b = await p.comensal(s2, "Ulises", 300)
    await p.orden(s2, b, items=((2, 1, None, False),))


async def _llave_sustituida(p: Piso, m: Mesa) -> None:
    """Sólo una llave sustituida y sin vencer (ronda 1, punto 4b): no hay llave en curso."""
    s = await p.abrir(m)
    await p.comensal(s, "Vero", 400)
    await p.llave(m, s, vence_min=7, cupo=3, sustituida=True)


async def _atendida_por_dueno(p: Piso, m: Mesa) -> None:
    """Una comanda pendiente atendida por el dueño (ronda 1, punto 4e): su nombre se lee aunque
    nadie haya marcado una mesa."""
    s = await p.abrir(m)
    a = await p.comensal(s, "Wendy", 1200)
    o1 = await p.orden(s, a, "enviada", items=((3, 2, None, False),))
    await p.comanda(m, s, [o1], 1, "atendida", hace_s=900, por="dueno")


async def _de_baja(p: Piso, m: Mesa) -> None:
    s = await p.abrir(m)
    a = await p.comensal(s, "Rita", 900)
    b = await p.comensal(s, "Saúl", 800)
    await _hacer(p.sesion, "UPDATE miembro_sesion SET aviso_pagado_en = now() WHERE id = :m", m=a)
    await p.duda(s, b, a)
    await p.llamada(m, s, 30)
    o = await p.orden(s, a, "enviada", items=((0, 1, None, False),))
    await p.comanda(m, s, [o], 1, "abierta", hace_s=500)


FASES: tuple[Fase, ...] = (
    _libre,
    _armando,
    _lista,
    _enviada,
    _atendida,
    _servida_y_otra,
    _cancelada,
    _cuenta_cerrada,
    _pagada,
    _dudas_y_llave,
    _avisos_de_pago,
    _libre_con_llave,
    _libre_llave_vencida,
    _marcada_personal,
    _marcada_dueno,
    _cerrada_con_pendiente,
    _reutilizada,
    _llave_sustituida,
    _atendida_por_dueno,
)


async def armar_piso(
    sesion: AsyncSession,
    mesas: int = 40,
    nombre: str = "Fonda Cuarenta",
    fases: Sequence[Fase] = FASES,
    baja: bool = True,
) -> Piso:
    restaurante = await fabricas.crear_restaurante(sesion, nombre=nombre)
    categoria = await fabricas.crear_categoria(sesion, restaurante)
    platillos = [
        (await fabricas.crear_platillo(sesion, restaurante, categoria, nombre=n)).id
        for n in ("Tacos", "Pozole", "Flan", "Agua de jamaica")
    ]
    persona = await fabricas.crear_personal(sesion, restaurante, nombre="Marisol")
    await fabricas.crear_personal(sesion, restaurante, nombre="Ernesto", rol="capitan")
    operador = await fabricas.crear_operador(sesion, restaurante)
    usuario = await sesion.get(Usuario, operador.usuario_id)
    assert usuario is not None
    await _hacer(
        sesion, "UPDATE usuario SET nombre_display = 'Doña Rosa' WHERE id = :u", u=usuario.id
    )
    lista = [await fabricas.crear_mesa(sesion, restaurante, numero=n) for n in range(1, mesas + 1)]
    piso = Piso(sesion, restaurante, persona, usuario, platillos, lista)
    for i, mesa in enumerate(lista):
        await fases[i % len(fases)](piso, mesa)
    if baja:
        # Una mesa de baja con la sesión todavía viva (`cerrar_huerfanas` la cierra después):
        # su aviso de pago, su duda y su comanda pendiente entran en la versión; su llamada no
        # sale.
        de_baja = await fabricas.crear_mesa(sesion, restaurante, numero=mesas + 1)
        await _de_baja(piso, de_baja)
        await _hacer(sesion, "UPDATE mesa SET activa = false WHERE id = :m", m=de_baja.id)
    await sesion.commit()
    return piso


# ---------------------------------------------------------------------------
# El número de sentencias (ronda 1, punto 4d): el entregable de la tarea
# ---------------------------------------------------------------------------

# Las de `comanda.leer_foto` con todas las clases de fila (medido con esta prueba): una por
# tabla, más la de los nombres de los dueños, que sólo corre si hace falta. La ruta entera,
# `GET /op/mesas` en frío, suma las de la credencial (`pruebas/carga/explicar.py --fase` y
# `docs/plan/perf/2026-12-19-carga-local.md`, sección de T-4.30: allí sin nombres que leer).
SENTENCIAS_DE_LA_FOTO = 14

FASES_OCUPADAS: tuple[Fase, ...] = (
    _armando,
    _enviada,
    _servida_y_otra,
    _cuenta_cerrada,
    _dudas_y_llave,
    _atendida_por_dueno,
)


@contextmanager
def contar_sentencias(sesion: AsyncSession) -> Iterator[list[str]]:
    sentencias: list[str] = []
    motor = sesion.bind.sync_engine  # type: ignore[union-attr]

    def anotar(*args: Any) -> None:
        # Los SAVEPOINT de la transacción de la prueba (`tests/conftest.py`) no son lecturas.
        if not args[2].lstrip().upper().startswith(("SAVEPOINT", "RELEASE", "ROLLBACK")):
            sentencias.append(args[2])

    event.listen(motor, "before_cursor_execute", anotar)
    try:
        yield sentencias
    finally:
        event.remove(motor, "before_cursor_execute", anotar)


async def test_la_foto_lee_las_mismas_sentencias_con_6_y_con_40_mesas_ocupadas(
    sesion: AsyncSession,
) -> None:
    """Una sentencia por tabla para todo el restaurante: sin esto, un N+1 vuelve sin que nadie
    lo note. Los dos restaurantes tienen lo mismo (todas las clases de fila que la foto lee,
    también una mesa marcada por el dueño y una libre con llave); sólo cambia cuántas mesas."""
    extras: tuple[Fase, ...] = (_marcada_dueno, _libre_con_llave)
    pisos = []
    for ocupadas, nombre in ((6, "Fonda chica"), (40, "Fonda grande")):
        fases = [FASES_OCUPADAS[i % len(FASES_OCUPADAS)] for i in range(ocupadas)] + list(extras)
        pisos.append(await armar_piso(sesion, mesas=len(fases), nombre=nombre, fases=fases))
    chico, grande = pisos
    cuentas = []
    for piso in (chico, grande):
        with contar_sentencias(sesion) as sentencias:
            foto = await servicio_comanda.leer_foto(sesion, piso.restaurante.id)
        assert foto.contenido["mesas"]
        cuentas.append(len(sentencias))
    assert cuentas == [SENTENCIAS_DE_LA_FOTO, SENTENCIAS_DE_LA_FOTO], cuentas
