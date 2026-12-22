"""T-4.30: la foto del piso y sus comandas con menos consultas dan **lo mismo que antes**.

La lectura nueva (`comanda.leer_foto` por restaurante, sus comandas pendientes de la misma
lectura y la lectura compartida entre peticiones) se compara contra el código de antes de la
tarea, copiado tal cual en `tests/piso_de_antes.py`, no contra una copia de la nueva:

- **Servicio:** la foto entera (contenido, huella, personal, permisos, aparatos, dueños y
  `caduca_en`), las comandas pendientes con su `ETag`, los filtros por estado, la mesa y el
  detalle de cada mesa.
- **HTTP:** cuerpo y `ETag` de `GET /op/mesas` (también el 304), `GET /op/comandas` con y sin
  filtro, `GET /op/mesas/{id}`, `mesas-vivo`, su detalle y las comandas del panel, con el código
  nuevo y con el de antes puesto en su lugar. El `hola` de las líneas lleva la versión, que es la
  misma porque la huella lo es (`version_para`, `version_del_dueno`).

Sobre la semilla (`scripts/seed.py`) con comensales que entran con la llave, piden, confirman y
llaman, y sobre un restaurante de 40 mesas con todas las fases de la mesa (escrito directo en la
base: libre, armando con y sin platillos, lista, «No voy a pedir», enviada, atendida, servida,
cancelada, cuenta cerrada, pagada, flotantes, retirados, llamadas, avisos de pago, dudas, llaves
en curso, mesas marcadas, la comanda pendiente de una mesa ya cerrada y la sesión viva de una mesa
de baja), con otro restaurante al lado: nada de uno sale en el otro. Una mutación de la lectura
nueva hace fallar la comparación (`test_una_mutacion_de_la_lectura_nueva_se_nota`).
"""

from __future__ import annotations

import itertools
from collections.abc import Awaitable, Callable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID

import pytest
from httpx import AsyncClient
from sqlalchemy import event, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Mesa, PersonalRestaurante, Restaurante, Usuario
from app.services import assets
from app.services import comanda as servicio_comanda
from scripts import seed
from tests import fabricas
from tests import piso_de_antes as antes
from tests.auth_pruebas import cabecera_de as cabecera_admin
from tests.comanda_pruebas import agregar, comensales, confirmar, no_voy_a_pedir
from tests.invitado_pruebas import P, con_token
from tests.personal_pruebas import cabecera_de

OP = "/api/v1/op"
A = "/api/v1/admin"

# ---------------------------------------------------------------------------
# La comparación
# ---------------------------------------------------------------------------


async def _comandas_del_piso_de_antes(sesion: AsyncSession, rid: UUID) -> Any:
    return await antes.comandas_del_piso(sesion, rid)


async def diferencias_de_servicio(sesion: AsyncSession, rid: UUID) -> list[str]:
    """Lo que la lectura nueva da distinto de la de antes, en el servicio."""
    fallos: list[str] = []
    nueva = await servicio_comanda.leer_foto(sesion, rid)
    vieja = await antes.leer_foto(sesion, rid)
    for campo in (
        "restaurante_id",
        "restaurante",
        "contenido",
        "huella",
        "personas",
        "permisos",
        "aparatos",
        "duenos",
        "caduca_en",
    ):
        if getattr(nueva, campo) != getattr(vieja, campo):
            fallos.append(f"foto.{campo}")
    guardadas = servicio_comanda._comandas_de_la_foto(nueva)
    assert guardadas is not None
    cuerpo, etag = guardadas
    viejo, etag_viejo = await _comandas_del_piso_de_antes(sesion, rid)
    if cuerpo.model_dump_json() != viejo.model_dump_json():
        fallos.append("comandas.cuerpo")
    if etag != etag_viejo:
        fallos.append("comandas.etag")
    nuevo_del_piso, etag_del_piso = await servicio_comanda.comandas_del_piso(sesion, rid)
    if (nuevo_del_piso.model_dump_json(), etag_del_piso) != (viejo.model_dump_json(), etag_viejo):
        fallos.append("comandas_del_piso")
    for estado in (None, "abierta", "atendida", "servida"):
        a = await servicio_comanda.comandas_pendientes(sesion, rid, estado)
        b = await antes.comandas_pendientes(sesion, rid, estado)
        if a.model_dump_json() != b.model_dump_json():
            fallos.append(f"comandas_pendientes({estado})")
    for mesa_id in await _mesas_de(sesion, rid):
        m_nueva, vivas_nueva, estados_nueva = await servicio_comanda._mesas(
            sesion, rid, mesa_id=mesa_id
        )
        m_vieja, vivas_vieja, estados_vieja = await antes._mesas(sesion, rid, mesa_id=mesa_id)
        if m_nueva != m_vieja or estados_nueva != estados_vieja:
            fallos.append(f"_mesas({mesa_id})")
        if {k: v.id for k, v in vivas_nueva.items()} != {k: v.id for k, v in vivas_vieja.items()}:
            fallos.append(f"_mesas({mesa_id}).vivas")
        try:
            d_nuevo = (
                await servicio_comanda.detalle_de_mesa(sesion, rid, mesa_id)
            ).model_dump_json()
        except Exception as error:  # noqa: BLE001 - el 404 de una mesa de baja, en los dos
            d_nuevo = type(error).__name__
        try:
            d_viejo = (await antes.detalle_de_mesa(sesion, rid, mesa_id)).model_dump_json()
        except Exception as error:  # noqa: BLE001
            d_viejo = type(error).__name__
        if d_nuevo != d_viejo:
            fallos.append(f"detalle({mesa_id})")
    return fallos


async def _mesas_de(sesion: AsyncSession, rid: UUID) -> list[UUID]:
    """Todas las mesas del restaurante, también las de baja (su detalle da 404 en los dos)."""
    filas = await sesion.execute(
        text("SELECT id FROM mesa WHERE restaurante_id = :r ORDER BY numero, id"), {"r": rid}
    )
    return [fila.id for fila in filas]


@dataclass
class Visitas:
    """Las cabeceras con las que se lee un restaurante por HTTP."""

    rid: UUID
    personal: dict[str, str]
    dueno: dict[str, str]
    mesas: list[UUID] = field(default_factory=list)


async def lecturas_http(cliente: AsyncClient, visitas: Visitas) -> dict[str, Any]:
    """Cuerpo y `ETag` de cada lectura del piso, como las ven el personal y el dueño."""
    vistas: dict[str, Any] = {}

    async def leer(clave: str, url: str, cabeceras: dict[str, str]) -> None:
        r = await cliente.get(url, headers=cabeceras)
        vistas[clave] = (r.status_code, r.text, r.headers.get("etag"))
        if r.headers.get("etag"):
            r304 = await cliente.get(url, headers={**cabeceras, "If-None-Match": r.headers["etag"]})
            vistas[f"{clave} 304"] = (r304.status_code, r304.headers.get("etag"))

    await leer("op mesas", f"{OP}/mesas", visitas.personal)
    await leer("op comandas", f"{OP}/comandas", visitas.personal)
    for estado in ("abierta", "atendida", "servida"):
        await leer(f"op comandas {estado}", f"{OP}/comandas?estado={estado}", visitas.personal)
    base = f"{A}/restaurantes/{visitas.rid}"
    await leer("admin mesas-vivo", f"{base}/mesas-vivo", visitas.dueno)
    await leer("admin comandas", f"{base}/comandas", visitas.dueno)
    for mesa_id in visitas.mesas:
        await leer(f"op detalle {mesa_id}", f"{OP}/mesas/{mesa_id}", visitas.personal)
        await leer(f"admin detalle {mesa_id}", f"{base}/mesas-vivo/{mesa_id}", visitas.dueno)
    return vistas


async def diferencias_http(
    cliente: AsyncClient, visitas: Visitas, monkeypatch: pytest.MonkeyPatch
) -> list[str]:
    """Lo que las rutas responden distinto con el código nuevo y con el de antes en su lugar."""
    nuevas = await lecturas_http(cliente, visitas)
    with monkeypatch.context() as m:
        m.setattr(servicio_comanda, "leer_foto", antes.leer_foto)
        m.setattr(servicio_comanda, "comandas_del_piso", antes.comandas_del_piso)
        m.setattr(servicio_comanda, "comandas_pendientes", antes.comandas_pendientes)
        m.setattr(servicio_comanda, "detalle_de_mesa", antes.detalle_de_mesa)
        viejas = await lecturas_http(cliente, visitas)
    assert nuevas.keys() == viejas.keys()
    for clave, (estado, *_resto) in nuevas.items():
        assert estado in (200, 304), (clave, nuevas[clave])
    return [clave for clave in nuevas if nuevas[clave] != viejas[clave]]


# ---------------------------------------------------------------------------
# Un restaurante de 40 mesas con todas las fases, escrito directo en la base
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
    """La comanda pendiente de una mesa ya cerrada: ninguna se pierde. Y la llave de esa sesión
    terminada, que ya no sale."""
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

# El restaurante de al lado: sin ninguna mesa marcada, así que el nombre del dueño que atendió
# una comanda pendiente sólo llega por esa comanda (ronda 1, punto 4e).
FASES_SIN_MARCAS: tuple[Fase, ...] = (
    _libre,
    _armando,
    _atendida_por_dueno,
    _enviada,
    _reutilizada,
    _servida_y_otra,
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


async def visitas_de(sesion: AsyncSession, rid: UUID) -> Visitas:
    restaurante = await sesion.get(Restaurante, rid)
    assert restaurante is not None
    persona = await sesion.scalar(
        text(
            "SELECT id FROM personal_restaurante WHERE restaurante_id = :r AND activo "
            "ORDER BY nombre LIMIT 1"
        ),
        {"r": rid},
    )
    fila = await sesion.get(PersonalRestaurante, persona)
    assert fila is not None
    operador = await fabricas.crear_operador(sesion, restaurante)
    usuario = await sesion.get(Usuario, operador.usuario_id)
    assert usuario is not None
    return Visitas(
        rid=rid,
        personal=await cabecera_de(sesion, fila),
        dueno=cabecera_admin(usuario.firebase_uid),
        # Las de baja dan 404 en los dos (lo compara `diferencias_de_servicio`); por HTTP su
        # cuerpo lleva un `request_id` distinto en cada petición.
        mesas=[
            fila.id
            for fila in await sesion.execute(
                text("SELECT id FROM mesa WHERE restaurante_id = :r AND activa ORDER BY numero"),
                {"r": rid},
            )
        ],
    )


# ---------------------------------------------------------------------------
# Las pruebas
# ---------------------------------------------------------------------------


async def test_cuarenta_mesas_en_todas_las_fases_dan_lo_mismo_que_antes(
    cliente: AsyncClient, sesion: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    piso = await armar_piso(sesion)
    otro = await armar_piso(sesion, mesas=6, nombre="Fonda de al lado", fases=FASES_SIN_MARCAS)
    # El de al lado sin fila de ajustes: los valores por omisión de la foto.
    await _hacer(
        sesion, "DELETE FROM ajuste_restaurante WHERE restaurante_id = :r", r=otro.restaurante.id
    )
    await sesion.commit()
    for rid in (piso.restaurante.id, otro.restaurante.id):
        assert await diferencias_de_servicio(sesion, rid) == [], rid
    visitas = await visitas_de(sesion, piso.restaurante.id)
    assert await diferencias_http(cliente, visitas, monkeypatch) == []
    # Nada de un restaurante sale en el otro (la foto, sus comandas y sus llamadas).
    foto = await servicio_comanda.leer_foto(sesion, otro.restaurante.id)
    propias = {str(m.id) for m in otro.mesas}
    assert {m["id"] for m in foto.contenido["mesas"]} <= propias
    cuerpo, _ = await servicio_comanda.comandas_del_piso(sesion, otro.restaurante.id)
    assert {c.mesa_id for c in cuerpo.comandas} | {ll.mesa_id for ll in cuerpo.llamadas} <= {
        UUID(x) for x in propias
    } | {m.id for m in await _mesas_de_baja(sesion, otro.restaurante.id)}


async def _mesas_de_baja(sesion: AsyncSession, rid: UUID) -> list[Any]:
    return list(
        (
            await sesion.execute(
                text("SELECT id FROM mesa WHERE restaurante_id = :r AND NOT activa"), {"r": rid}
            )
        ).all()
    )


async def test_la_semilla_con_comensales_da_lo_mismo_que_antes(
    cliente: AsyncClient,
    sesion: AsyncSession,
    almacen: assets.AlmacenLocal,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    resumen = await seed.sembrar(sesion, almacen)
    rid = resumen.restaurante_id
    assert await diferencias_de_servicio(sesion, rid) == []  # recién sembrada: todo libre
    mesas = (
        await sesion.scalars(
            text("SELECT codigo_publico FROM mesa WHERE restaurante_id = :r ORDER BY numero"),
            {"r": rid},
        )
    ).all()
    platillo = await sesion.scalar(
        text(
            "SELECT id FROM platillo WHERE restaurante_id = :r AND disponible AND activo "
            "ORDER BY nombre LIMIT 1"
        ),
        {"r": rid},
    )
    uno, dos = await comensales(cliente, mesas[0], 2)
    assert (await agregar(cliente, uno, platillo, 2, notas="sin chile")).status_code == 201
    assert (await confirmar(cliente, uno)).status_code == 200
    assert (await no_voy_a_pedir(cliente, dos)).status_code == 200  # sale la ronda 1
    (tres,) = await comensales(cliente, mesas[1], 1)
    assert (await agregar(cliente, tres, platillo)).status_code == 201  # armando
    llamada = await cliente.post(f"{P}/llamar-mesero", headers=con_token(tres))
    assert llamada.status_code in (200, 201), llamada.text
    await sesion.commit()
    assert await diferencias_de_servicio(sesion, rid) == []
    visitas = await visitas_de(sesion, rid)
    assert await diferencias_http(cliente, visitas, monkeypatch) == []


async def test_una_mutacion_de_la_lectura_nueva_se_nota(
    sesion: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """La comparación no es ciega: si la lectura nueva deja de contar los avisos de pago de un
    retirado, o lee «armando» donde antes había una orden vacía, la foto ya no es la de antes; y
    si las comandas dejan de llevar el nombre de quien atendió, su cuerpo y su `ETag` tampoco."""
    piso = await armar_piso(sesion, mesas=len(FASES))
    rid = piso.restaurante.id
    assert await diferencias_de_servicio(sesion, rid) == []
    original = servicio_comanda._lo_que_cambia_el_piso

    def sin_pagos(lectura: Any, pendientes: Any, items: Any) -> dict[str, Any]:
        return {**original(lectura, pendientes, items), "pagos": []}

    with monkeypatch.context() as m:
        m.setattr(servicio_comanda, "_lo_que_cambia_el_piso", sin_pagos)
        assert "foto.huella" in await diferencias_de_servicio(sesion, rid)
    estados = servicio_comanda._estados_de_orden

    def sin_vacias(filas: Any, sesiones: Any) -> dict[UUID, str]:
        return {
            k: ("armando" if v == "armando_vacia" else v)
            for k, v in estados(filas, sesiones).items()
        }

    with monkeypatch.context() as m:
        m.setattr(servicio_comanda, "_estados_de_orden", sin_vacias)
        diferencias = await diferencias_de_servicio(sesion, rid)
    armar = servicio_comanda._armar_comandas

    def sin_autor(*args: Any, **kwargs: Any) -> Any:
        return [{**c, "atendida_por": None} for c in armar(*args, **kwargs)]

    with monkeypatch.context() as m:
        m.setattr(servicio_comanda, "_armar_comandas", sin_autor)
        sin_autores = await diferencias_de_servicio(sesion, rid)
    assert "comandas.cuerpo" in sin_autores and "comandas.etag" in sin_autores
    # La orden vacía sólo cambia la versión (clave `o`) y el estado de la orden en la mesa.
    assert "foto.huella" in diferencias
    assert any(d.startswith("_mesas(") for d in diferencias)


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
