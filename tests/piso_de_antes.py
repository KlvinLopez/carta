"""El código del piso **de antes de T-4.30**, copiado tal cual de `app/services/comanda.py` en el
commit c873060 (la base de la tarea): la prueba de igualdad (`test_foto_del_piso_igual.py`)
compara la lectura nueva contra lo que daba éste, no contra una copia de la nueva. Sólo cambian
las importaciones: lo que no tocó T-4.30 (la foto, la huella, los estados, los esquemas) se toma
del módulo vigente. No se edita: si el piso cambia a propósito, la prueba de igualdad deja de
tener sentido y se retira con su tarea (04 §11)."""

# ruff: noqa
# mypy: ignore-errors

from __future__ import annotations

from collections import Counter, defaultdict
from collections.abc import Sequence
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import and_, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import (
    AjusteRestaurante,
    Comanda,
    ComandaOrden,
    EstadoComanda,
    ItemOrden,
    LlamadaMesero,
    LlaveMesa,
    Mesa,
    MiembroSesion,
    OperadorRestaurante,
    OrdenPersonal,
    PersonalRestaurante,
    Platillo,
    SesionGrupal,
    Usuario,
)
from app.db.models import Restaurante as RestauranteFila
from app.schemas.personal_op import ComandasOp, MesaDetalleOp, MesaOp, MiembroOp
from app.services import aparatos, avisos, ciclo, entrada
from app.services import permisos as permisos_rol
from app.services import sesion as servicio_sesion
from app.services.comanda import (
    ESTADOS_ABIERTOS,
    ESTADOS_PENDIENTES,
    ESTADOS_PIDEN,
    ESTADOS_SIN_LUGAR,
    ESTADOS_VIVOS,
    MAX_SERVIDAS,
    PIEZAS_CONFIRMA_EN_LA_MESA,
    FotoRestaurante,
    _huella,
    _iso,
    _no_encontrado,
    _valor,
    _yo,
    etag_de,
)


def _estado_de_mesa(grupal: SesionGrupal | None) -> str:
    if grupal is None:
        return "libre"
    if grupal.estado in ESTADOS_ABIERTOS:
        return "abierta"
    return grupal.estado  # `cuenta_cerrada` o `pagada`


async def estados_de_orden(sesion: AsyncSession, sesion_ids: Sequence[UUID]) -> dict[UUID, str]:
    """El estado de la orden de cada comensal de estas sesiones que **sigue pidiendo**
    (`activo` o `desconectado`), para el piso (decisión de Calvin del 13 de diciembre, T-3.11):
    `armando` con platillos vigentes, `armando_vacia`, `lista`, `no_va_a_pedir` o `enviada`. Sin
    ninguna orden, no sale. Tres consultas por índice para todo el restaurante."""
    if not sesion_ids:
        return {}
    ordenes = (
        await sesion.execute(
            select(OrdenPersonal.id, OrdenPersonal.miembro_id, OrdenPersonal.estado)
            .join(MiembroSesion, MiembroSesion.id == OrdenPersonal.miembro_id)
            .where(
                OrdenPersonal.sesion_id.in_(sesion_ids),
                MiembroSesion.estado.in_(ESTADOS_PIDEN),
            )
        )
    ).all()
    if not ordenes:
        return {}
    ids = [o for o, _, _ in ordenes]
    con_items = set(
        (
            await sesion.scalars(
                select(ItemOrden.orden_id)
                .where(ItemOrden.orden_id.in_(ids), ItemOrden.estado == "vigente")
                .distinct()
            )
        ).all()
    )
    en_comanda = set(
        (
            await sesion.scalars(
                select(ComandaOrden.orden_id).where(ComandaOrden.orden_id.in_(ids))
            )
        ).all()
    )
    vivas: dict[UUID, str] = {}
    enviadas: dict[UUID, str] = {}
    for oid, miembro, estado in ordenes:
        if estado == "armando":
            vivas[miembro] = "armando" if oid in con_items else "armando_vacia"
        elif estado == "confirmada":
            vivas[miembro] = "lista" if oid in con_items else "no_va_a_pedir"
        elif estado == "enviada":
            # Una `enviada` sin comanda es un «No voy a pedir» de la ronda 1 (T-3.23).
            if oid in en_comanda:
                enviadas[miembro] = "enviada"
            else:
                enviadas.setdefault(miembro, "no_va_a_pedir")
    return {**enviadas, **vivas}


def orden_para_el_personal(estado: str | None) -> str | None:
    """`armando_vacia` se ve como `armando` (`EstadoOrdenOp`)."""
    return "armando" if estado == "armando_vacia" else estado


async def _mesas(
    sesion: AsyncSession, restaurante_id: UUID, *, mesa_id: UUID | None = None
) -> tuple[list[dict[str, Any]], dict[UUID, SesionGrupal], dict[UUID, str]]:
    """Cada mesa activa con su sesión viva (si la hay) y lo que el personal ve de ella
    (AC-28.1). Devuelve también la sesión viva de cada mesa y el estado de la orden de cada
    comensal que sigue pidiendo (`estados_de_orden`)."""
    consulta = select(Mesa).where(Mesa.restaurante_id == restaurante_id, Mesa.activa.is_(True))
    if mesa_id is not None:
        consulta = consulta.where(Mesa.id == mesa_id)
    # `populate_existing`: la marca de «No había nadie» se escribe con un `UPDATE` sin sincronizar
    # la sesión (`ciclo.marcar_mesa`), y el detalle que responde «Liberar» se lee en la misma.
    mesas = (
        await sesion.scalars(
            consulta.order_by(Mesa.numero, Mesa.id).execution_options(populate_existing=True)
        )
    ).all()
    if not mesas:
        return [], {}, {}
    ids_mesa = [m.id for m in mesas]
    vivas = (
        await sesion.scalars(
            select(SesionGrupal).where(
                SesionGrupal.restaurante_id == restaurante_id,
                SesionGrupal.mesa_id.in_(ids_mesa),
                SesionGrupal.estado.in_(ESTADOS_VIVOS),
            )
        )
    ).all()
    por_mesa = {g.mesa_id: g for g in vivas}
    ids_sesion = [g.id for g in vivas]
    comensales: Counter[UUID] = Counter()
    avisos_pagado: Counter[UUID] = Counter()
    listos: Counter[UUID] = Counter()
    llamadas: Counter[UUID] = Counter()
    ultima: dict[UUID, dict[str, Any]] = {}
    sin_confirmar: set[UUID] = set()
    estados_orden = await estados_de_orden(sesion, ids_sesion)
    if ids_sesion:
        en_lugar: set[UUID] = set()
        for mid, sid, estado, aviso, validado in (
            await sesion.execute(
                select(
                    MiembroSesion.id,
                    MiembroSesion.sesion_id,
                    MiembroSesion.estado,
                    MiembroSesion.aviso_pagado_en,
                    MiembroSesion.pago_validado_en,
                ).where(MiembroSesion.sesion_id.in_(ids_sesion))
            )
        ).all():
            if estado not in ESTADOS_SIN_LUGAR:
                comensales[sid] += 1
                en_lugar.add(mid)
            if aviso is not None and validado is None and estado != "retirado":
                avisos_pagado[sid] += 1
            if estados_orden.get(mid) == "armando":
                sin_confirmar.add(sid)
        for sid, miembro in (
            await sesion.execute(
                select(OrdenPersonal.sesion_id, OrdenPersonal.miembro_id).where(
                    OrdenPersonal.sesion_id.in_(ids_sesion),
                    OrdenPersonal.estado == "confirmada",
                )
            )
        ).all():
            if miembro in en_lugar:
                listos[sid] += 1
        for sid, cuantas in (
            await sesion.execute(
                select(LlamadaMesero.sesion_id, func.count())
                .where(
                    LlamadaMesero.sesion_id.in_(ids_sesion),
                    LlamadaMesero.atendida_en.is_(None),
                    servicio_sesion.llamada_de_un_comensal(),
                )
                .group_by(LlamadaMesero.sesion_id)
            )
        ).all():
            llamadas[sid] = cuantas
        ultimas = (
            select(Comanda.sesion_id, func.max(Comanda.secuencia).label("secuencia"))
            .where(Comanda.sesion_id.in_(ids_sesion))
            .group_by(Comanda.sesion_id)
            .subquery()
        )
        for cid, sid, secuencia, estado, creada_en in (
            await sesion.execute(
                select(
                    Comanda.id,
                    Comanda.sesion_id,
                    Comanda.secuencia,
                    Comanda.estado,
                    Comanda.creada_en,
                ).join(
                    ultimas,
                    and_(
                        ultimas.c.sesion_id == Comanda.sesion_id,
                        ultimas.c.secuencia == Comanda.secuencia,
                    ),
                )
            )
        ).all():
            ultima[sid] = {
                "id": str(cid),
                "secuencia": secuencia,
                "estado": _valor(estado),
                "creada_en": _iso(creada_en),
            }
    # La última acción de cada mesa (T-3.12): la pone el servidor, avisa y entra en la huella;
    # los minutos, el color y el recordatorio los calcula el teléfono (AC-30.6, AC-40.9).
    acciones = await servicio_sesion.ultimas_acciones(sesion, ids_sesion)
    llaves_en_curso = await _llaves_en_curso(sesion, restaurante_id, ids_mesa, por_mesa)
    marcas = await _marcas_de_mesa(sesion, mesas)
    # Comensales de los que alguien dijo «No lo conozco» y siguen en la mesa (AC-42.16).
    dudas: Counter[UUID] = Counter(
        sid
        for sid, _ in {
            (d.sesion_id, d.sobre_miembro_id)
            for d in await servicio_sesion.dudas_pendientes(sesion, ids_sesion)
        }
    )
    resultado = []
    for m in mesas:
        g = por_mesa.get(m.id)
        resultado.append(
            {
                "id": str(m.id),
                "numero": m.numero,
                "capacidad": m.capacidad,
                "estado": _estado_de_mesa(g),
                "sesion_id": str(g.id) if g else None,
                "abierta_en": _iso(g.inicio) if g else None,
                "ultima_accion_en": _iso(acciones.get(g.id)) if g else None,
                "comensales": comensales[g.id] if g else 0,
                "listos": listos[g.id] if g else 0,
                "entrada_cerrada": bool(g.entrada_cerrada) if g else False,
                "avisos_pagado": avisos_pagado[g.id] if g else 0,
                "llamadas_pendientes": llamadas[g.id] if g else 0,
                "ultima_comanda": ultima.get(g.id) if g else None,
                "platillos_sin_confirmar": g.id in sin_confirmar if g else False,
                "llave_en_curso": llaves_en_curso.get(m.id),
                "marcada": marcas.get(m.id),
                "dudas": dudas[g.id] if g else 0,
            }
        )
    return resultado, por_mesa, estados_orden


async def _llaves_en_curso(
    sesion: AsyncSession,
    restaurante_id: UUID,
    ids_mesa: Sequence[UUID],
    por_mesa: dict[UUID, SesionGrupal],
) -> dict[UUID, dict[str, Any]]:
    """La llave del personal (o del dueño) que hoy mete a cada mesa, sin cifras ni QR (AC-42.4,
    AC-42.11): «Entraron N de M» mientras vive. Una por mesa (`uq_llave_mesa_del_personal`). La
    de una sesión que ya terminó no sale: no mete a nadie a la siguiente (I8 de T-4.22)."""
    filas = (
        await sesion.scalars(
            select(LlaveMesa)
            .where(
                LlaveMesa.restaurante_id == restaurante_id,
                LlaveMesa.mesa_id.in_(ids_mesa),
                LlaveMesa.dada_por != "comensal",
                LlaveMesa.sustituida_en.is_(None),
                LlaveMesa.vence_en > func.clock_timestamp(),
            )
            .execution_options(populate_existing=True)
        )
    ).all()
    en_curso: dict[UUID, dict[str, Any]] = {}
    for llave in filas:
        viva = por_mesa.get(llave.mesa_id)
        if llave.sesion_id is not None and (viva is None or llave.sesion_id != viva.id):
            continue
        en_curso[llave.mesa_id] = {
            "cupo": llave.cupo,
            "entradas": llave.entradas_cifras + llave.entradas_qr,
            "vence_en": _iso(llave.vence_en),
            "dada_por": llave.dada_por,
        }
    return en_curso


async def _marcas_de_mesa(
    sesion: AsyncSession, mesas: Sequence[Mesa]
) -> dict[UUID, dict[str, Any]]:
    """La marca de «No había nadie» de cada mesa marcada, con quién la puso (AC-42.20)."""
    marcadas = [m for m in mesas if m.marcada_en is not None]
    if not marcadas:
        return {}
    personas = await _nombres_personal(
        sesion, {m.marcada_por_personal_id for m in marcadas if m.marcada_por_personal_id}
    )
    usuarios = {u for m in marcadas if (u := m.marcada_por_usuario_id)}
    visibles: dict[UUID, str | None] = {}
    if usuarios:
        filas = await sesion.execute(
            select(Usuario.id, Usuario.nombre_display).where(Usuario.id.in_(usuarios))
        )
        visibles = {uid: nombre for uid, nombre in filas.all()}
    return {
        m.id: {
            "marcada_en": _iso(m.marcada_en),
            "por": "personal" if m.marcada_por_personal_id else "dueno",
            "por_nombre": (
                personas.get(m.marcada_por_personal_id)
                if m.marcada_por_personal_id
                else visibles.get(m.marcada_por_usuario_id)
                if m.marcada_por_usuario_id
                else None
            ),
        }
        for m in marcadas
    }


async def leer_foto(sesion: AsyncSession, restaurante_id: UUID) -> FotoRestaurante:
    """La foto desde la base. `avisos.SinAcceso("restaurante_inactivo")` si el restaurante no
    existe o está inactivo: cierra todas sus líneas."""
    restaurante = await sesion.get(RestauranteFila, restaurante_id, populate_existing=True)
    if restaurante is None or not restaurante.activo:
        raise avisos.SinAcceso("restaurante_inactivo")
    ajustes = await sesion.get(AjusteRestaurante, restaurante_id, populate_existing=True)
    personas = {
        p.id: (p.nombre, _valor(p.rol), p.sesiones_desde)
        for p in (
            await sesion.scalars(
                select(PersonalRestaurante)
                .where(
                    PersonalRestaurante.restaurante_id == restaurante_id,
                    PersonalRestaurante.activo.is_(True),
                )
                .execution_options(populate_existing=True)
            )
        ).all()
    }
    permisos = await permisos_rol.concedidos_por_rol(sesion, restaurante_id)
    mesas, _, estados_orden = await _mesas(sesion, restaurante_id)
    contenido = {
        "ajustes": {
            "amarillo_min": ajustes.estatus_amarillo_min if ajustes else 20,
            "rojo_min": ajustes.estatus_rojo_min if ajustes else 40,
            "recordatorio_min": ajustes.recordatorio_min if ajustes else 30,
            # «Cerrar primero» una sesión 2 h en rojo al «Dar entrada» (AC-42.18, T-4.23).
            "cerrar_primero_min": entrada.minutos_para_cerrar_primero(
                ajustes.estatus_rojo_min if ajustes else 40,
                ajustes.rojo_aprobacion_min if ajustes else 120,
            ),
        },
        "mesas": mesas,
    }
    datos_restaurante = {
        "id": str(restaurante.id),
        "nombre": restaurante.nombre,
        "slug": restaurante.slug,
    }
    huella = _huella(
        {
            "c": contenido,
            "r": datos_restaurante,
            "p": permisos,
            "x": await _lo_que_cambia_el_piso(sesion, restaurante_id),
            # El estado de la orden de cada comensal (T-3.11): el detalle lo muestra
            # (`MiembroOp.orden`) y la pantalla sólo relee con un `cambio`.
            "o": sorted([str(m), e] for m, e in estados_orden.items()),
        }
    )
    vigentes, vence_aparato = await aparatos.vigentes_y_primer_vencimiento(sesion, restaurante_id)
    vencimientos = [
        datetime.fromisoformat(m["llave_en_curso"]["vence_en"])
        for m in mesas
        if m.get("llave_en_curso") and m["llave_en_curso"].get("vence_en")
    ]
    if vence_aparato is not None:
        vencimientos.append(vence_aparato)
    return FotoRestaurante(
        restaurante_id=restaurante_id,
        restaurante=datos_restaurante,
        contenido=contenido,
        huella=huella,
        caduca_en=min(vencimientos) if vencimientos else None,
        personas=personas,
        permisos=permisos,
        aparatos=vigentes,
        duenos=frozenset(
            (
                await sesion.scalars(
                    select(OperadorRestaurante.usuario_id).where(
                        OperadorRestaurante.restaurante_id == restaurante_id,
                        OperadorRestaurante.activo.is_(True),
                        OperadorRestaurante.rol.in_(permisos_rol.ROLES_DUENO),
                    )
                )
            ).all()
        ),
    )


async def _lo_que_cambia_el_piso(sesion: AsyncSession, restaurante_id: UUID) -> dict[str, Any]:
    """Lo que sirven `GET /op/mesas` y `GET /op/comandas` y no siempre cambia el contenido de
    las mesas (revisión de T-3.4, B1): atender la comanda 1 con la 2 abierta en la misma mesa,
    la comanda de una mesa ya cerrada, la llamada A atendida mientras llega la B. Entra en la
    huella (la versión de la línea); T-3.6 lee las dos rutas en cada aviso."""
    pendientes = (
        await sesion.execute(
            select(Comanda.id, Comanda.estado)
            .where(Comanda.restaurante_id == restaurante_id, Comanda.estado.in_(ESTADOS_PENDIENTES))
            .order_by(Comanda.id)
        )
    ).all()
    items = (
        (
            await sesion.execute(
                select(ItemOrden.id, ItemOrden.estado, ItemOrden.cantidad, ItemOrden.notas)
                .join(ComandaOrden, ComandaOrden.orden_id == ItemOrden.orden_id)
                .where(ComandaOrden.comanda_id.in_([cid for cid, _ in pendientes]))
                .order_by(ItemOrden.id)
            )
        ).all()
        if pendientes
        else []
    )
    llamadas = (
        await sesion.scalars(
            select(LlamadaMesero.id)
            .join(SesionGrupal, SesionGrupal.id == LlamadaMesero.sesion_id)
            .join(Mesa, Mesa.id == LlamadaMesero.mesa_id)
            .where(
                LlamadaMesero.restaurante_id == restaurante_id,
                LlamadaMesero.atendida_en.is_(None),
                servicio_sesion.llamada_de_un_comensal(),
                SesionGrupal.estado.in_(ESTADOS_VIVOS),
                Mesa.activa.is_(True),
            )
            .order_by(LlamadaMesero.id)
        )
    ).all()
    pagos = (
        await sesion.scalars(
            select(MiembroSesion.id)
            .join(SesionGrupal, SesionGrupal.id == MiembroSesion.sesion_id)
            .where(
                SesionGrupal.restaurante_id == restaurante_id,
                SesionGrupal.estado.in_(ESTADOS_VIVOS),
                MiembroSesion.aviso_pagado_en.is_not(None),
                MiembroSesion.pago_validado_en.is_(None),
            )
            .order_by(MiembroSesion.id)
        )
    ).all()
    # «No lo conozco» (T-4.23): el detalle lo cuenta por comensal (`MiembroOp.no_lo_conocen`) y
    # el piso sólo por mesa; una segunda duda sobre el mismo comensal no cambia el piso.
    vivas = (
        await sesion.scalars(
            select(SesionGrupal.id).where(
                SesionGrupal.restaurante_id == restaurante_id,
                SesionGrupal.estado.in_(ESTADOS_VIVOS),
            )
        )
    ).all()
    dudas = await servicio_sesion.dudas_pendientes(sesion, vivas)
    return {
        "comandas": [[str(cid), _valor(estado)] for cid, estado in pendientes],
        "items": [[str(i), e, c, n] for i, e, c, n in items],
        "llamadas": [str(x) for x in llamadas],
        "pagos": [str(x) for x in pagos],
        "dudas": sorted([str(d.sobre_miembro_id), str(d.por_miembro_id)] for d in dudas),
    }


async def _nombres_personal(sesion: AsyncSession, ids: set[UUID]) -> dict[UUID, str]:
    if not ids:
        return {}
    filas = await sesion.execute(
        select(PersonalRestaurante.id, PersonalRestaurante.nombre).where(
            PersonalRestaurante.id.in_(ids)
        )
    )
    return {pid: nombre for pid, nombre in filas.all()}


async def _nombres_de_autores(
    sesion: AsyncSession, comandas: Sequence[Comanda]
) -> dict[UUID, str | None]:
    """Nombre de quien atendió o sirvió cada comanda (T-4.19, AC-13.6): la persona por su
    `nombre` y el dueño por su `nombre_display`, como el historial del detalle de la mesa
    (`ciclo._nombres`). Los ids de persona y de usuario son UUID distintos: un solo mapa."""
    personas = {
        p for c in comandas for p in (c.atendida_por_personal_id, c.servida_por_personal_id) if p
    }
    usuarios = {
        u for c in comandas for u in (c.atendida_por_usuario_id, c.servida_por_usuario_id) if u
    }
    nombres: dict[UUID, str | None] = dict(await _nombres_personal(sesion, personas))
    if usuarios:
        filas = await sesion.execute(
            select(Usuario.id, Usuario.nombre_display).where(Usuario.id.in_(usuarios))
        )
        nombres.update((uid, visible) for uid, visible in filas.all())
    return nombres


def _autor(
    nombres: dict[UUID, str | None], persona_id: UUID | None, usuario_id: UUID | None
) -> str | None:
    autor = persona_id or usuario_id
    return nombres.get(autor) if autor else None


async def _numeros_de_mesa(sesion: AsyncSession, ids: set[UUID]) -> dict[UUID, int]:
    filas = await sesion.execute(select(Mesa.id, Mesa.numero).where(Mesa.id.in_(ids)))
    return {mid: numero for mid, numero in filas.all()}


async def _comandas_op(sesion: AsyncSession, comandas: Sequence[Comanda]) -> list[dict[str, Any]]:
    """Cada comanda con su mesa y sus ítems por comensal (AC-13.1)."""
    if not comandas:
        return []
    ids = [c.id for c in comandas]
    numeros = await _numeros_de_mesa(sesion, {c.mesa_id for c in comandas})
    filas = (
        await sesion.execute(
            select(
                ComandaOrden.comanda_id,
                MiembroSesion.id,
                MiembroSesion.alias,
                ItemOrden,
                Platillo.nombre,
            )
            .join(OrdenPersonal, OrdenPersonal.id == ComandaOrden.orden_id)
            .join(MiembroSesion, MiembroSesion.id == OrdenPersonal.miembro_id)
            .join(ItemOrden, ItemOrden.orden_id == OrdenPersonal.id)
            .join(Platillo, Platillo.id == ItemOrden.platillo_id)
            .where(ComandaOrden.comanda_id.in_(ids))
            .order_by(MiembroSesion.unido_en, MiembroSesion.id, ItemOrden.id)
        )
    ).all()
    por_comanda: dict[UUID, dict[UUID, dict[str, Any]]] = defaultdict(dict)
    # «Confirma en la mesa» (AC-42.21): quiénes tienen ítems vigentes y cuántas piezas.
    con_items: dict[UUID, set[UUID]] = defaultdict(set)
    piezas: Counter[UUID] = Counter()
    for comanda_id, miembro_id, alias, item, nombre in filas:
        if item.estado == "vigente":
            con_items[comanda_id].add(miembro_id)
            piezas[comanda_id] += item.cantidad
        comensal = por_comanda[comanda_id].setdefault(
            miembro_id,
            {"miembro_id": str(miembro_id), "alias": alias or "Comensal", "items": []},
        )
        comensal["items"].append(
            {
                "item_id": str(item.id),
                "nombre": nombre,
                "cantidad": item.cantidad,
                "notas": item.notas,
                "estado": item.estado,
            }
        )
    nombres = await _nombres_de_autores(sesion, comandas)
    telefonos = await _telefonos_en_la_mesa(sesion, {c.sesion_id for c in comandas})
    return [
        {
            "id": str(c.id),
            "mesa_id": str(c.mesa_id),
            "mesa_numero": numeros.get(c.mesa_id, 0),
            "sesion_id": str(c.sesion_id),
            "secuencia": c.secuencia,
            "estado": _valor(c.estado),
            "creada_en": _iso(c.creada_en),
            "atendida_en": _iso(c.atendida_en),
            "servida_en": _iso(c.servida_en),
            "atendida_por": _autor(nombres, c.atendida_por_personal_id, c.atendida_por_usuario_id),
            "servida_por": _autor(nombres, c.servida_por_personal_id, c.servida_por_usuario_id),
            "total_estimado": str(c.total_estimado),
            "num_comensales": max(1, c.num_comensales),
            "por_comensal": list(por_comanda.get(c.id, {}).values()),
            "telefonos_en_la_mesa": telefonos.get(c.sesion_id),
            "confirma_en_la_mesa": (
                c.secuencia > 1
                and len(con_items[c.id]) == 1
                and piezas[c.id] > PIEZAS_CONFIRMA_EN_LA_MESA
            ),
        }
        for c in comandas
    ]


async def _telefonos_en_la_mesa(sesion: AsyncSession, sesion_ids: set[UUID]) -> dict[UUID, int]:
    """«N teléfonos en la mesa» (AC-42.19): los comensales en la mesa **al leer** (ni retirados
    ni flotantes), por sesión viva; una comanda de una sesión que ya terminó no lleva el dato
    (nadie está ya en esa mesa). Lectura de la maestra del 18 de diciembre (04 §11)."""
    if not sesion_ids:
        return {}
    filas = await sesion.execute(
        select(MiembroSesion.sesion_id, func.count())
        .join(SesionGrupal, SesionGrupal.id == MiembroSesion.sesion_id)
        .where(
            MiembroSesion.sesion_id.in_(sesion_ids),
            SesionGrupal.estado.in_(ESTADOS_VIVOS),
            MiembroSesion.estado.not_in(ESTADOS_SIN_LUGAR),
        )
        .group_by(MiembroSesion.sesion_id)
    )
    cuantos = {sid: int(n) for sid, n in filas.all()}
    vivas = (
        await sesion.scalars(
            select(SesionGrupal.id).where(
                SesionGrupal.id.in_(sesion_ids), SesionGrupal.estado.in_(ESTADOS_VIVOS)
            )
        )
    ).all()
    return {sid: cuantos.get(sid, 0) for sid in vivas}


async def _llamadas_op(
    sesion: AsyncSession, llamadas: Sequence[LlamadaMesero]
) -> list[dict[str, Any]]:
    if not llamadas:
        return []
    numeros = await _numeros_de_mesa(sesion, {ll.mesa_id for ll in llamadas})
    return [
        {
            "id": str(ll.id),
            "mesa_id": str(ll.mesa_id),
            "mesa_numero": numeros.get(ll.mesa_id, 0),
            "motivo": ll.motivo,
            "creada_en": _iso(ll.creada_en),
            "atendida_en": _iso(ll.atendida_en),
        }
        for ll in llamadas
    ]


async def comandas_pendientes(
    sesion: AsyncSession, restaurante_id: UUID, estado: str | None = None
) -> ComandasOp:
    """`GET /op/comandas` (AC-13.1, AC-14.1): las comandas de la más antigua a la más nueva
    (sin `estado`, las `abierta` y `atendida` de todo el restaurante, también las de una mesa
    ya cerrada: ninguna se pierde) y las llamadas sin atender de las mesas vivas, aparte (una
    llamada se distingue de una comanda)."""
    consulta = select(Comanda).where(Comanda.restaurante_id == restaurante_id)
    if estado is None:
        consulta = consulta.where(Comanda.estado.in_(ESTADOS_PENDIENTES)).order_by(
            Comanda.creada_en, Comanda.id
        )
        comandas = list((await sesion.scalars(consulta)).all())
    elif estado == EstadoComanda.servida.value:
        recientes = (
            await sesion.scalars(
                consulta.where(Comanda.estado == EstadoComanda.servida)
                .order_by(Comanda.servida_en.desc(), Comanda.id)
                .limit(MAX_SERVIDAS)
            )
        ).all()
        comandas = sorted(recientes, key=lambda c: (c.creada_en, str(c.id)))
    else:
        comandas = list(
            (
                await sesion.scalars(
                    consulta.where(Comanda.estado == EstadoComanda(estado)).order_by(
                        Comanda.creada_en, Comanda.id
                    )
                )
            ).all()
        )
    llamadas = (
        await sesion.scalars(
            select(LlamadaMesero)
            .join(SesionGrupal, SesionGrupal.id == LlamadaMesero.sesion_id)
            .join(Mesa, Mesa.id == LlamadaMesero.mesa_id)
            .where(
                LlamadaMesero.restaurante_id == restaurante_id,
                LlamadaMesero.atendida_en.is_(None),
                servicio_sesion.llamada_de_un_comensal(),
                SesionGrupal.estado.in_(ESTADOS_VIVOS),
                Mesa.activa.is_(True),
            )
            .order_by(LlamadaMesero.creada_en, LlamadaMesero.id)
        )
    ).all()
    return ComandasOp.model_validate(
        {
            "comandas": await _comandas_op(sesion, comandas),
            "llamadas": await _llamadas_op(sesion, llamadas),
        }
    )


async def comandas_del_piso(sesion: AsyncSession, restaurante_id: UUID) -> tuple[ComandasOp, str]:
    """`GET /op/comandas` sin `estado` (las pendientes) y su `ETag`, calculadas una vez por foto
    del piso (T-4.4: se armaban enteras en cada petición, también para el 304, y cada pantalla
    las lee tras cada aviso; su costo, en el informe de T-4.4). Viven lo que la foto en
    `avisos.memoria_piso`: el mismo aviso que invalida la foto las invalida. Sin la foto en
    memoria (la pantalla lee antes `GET /op/mesas`, que la deja), se calculan como antes, sin leer
    la foto entera. Una foto de otro restaurante cuenta como si no hubiera foto (revisión de
    T-4.4, B1: es la única lectura de la memoria que no pasa por `version_para`).

    **Lo que no avisa** (revisión de T-4.4, M3; `EXCEPCIONES` de
    `tests/integration/test_disparador_avisos.py`): el nombre de un platillo (`platillo`) y el
    `nombre_display` del dueño que atendió o sirvió (`usuario`; en la foto, también el de quien
    marcó «No había nadie»). Renombrarlos no avisa al piso: el nombre viejo se sirve, con el mismo
    `ETag`, hasta el siguiente aviso del restaurante o hasta que la foto venza (60 s)."""
    foto: FotoRestaurante | None = avisos.memoria_piso.obtener(restaurante_id)
    if foto is not None and foto.restaurante_id != restaurante_id:
        foto = None
    guardadas = None if foto is None else foto.extras.get("comandas")
    if guardadas is None:
        cuerpo = await comandas_pendientes(sesion, restaurante_id, None)
        guardadas = (cuerpo, etag_de(cuerpo))
        if foto is not None:
            foto.extras["comandas"] = guardadas
    return guardadas


async def detalle_de_mesa(
    sesion: AsyncSession, restaurante_id: UUID, mesa_id: UUID
) -> MesaDetalleOp:
    """`GET /op/mesas/{mesa_id}`: la mesa, sus comensales con su cuenta, sus comandas y
    llamadas y el historial del ciclo. 404 si la mesa es de otro
    restaurante o está de baja. Sin sesión viva, las listas vienen vacías."""
    mesas, vivas, estados_orden = await _mesas(sesion, restaurante_id, mesa_id=mesa_id)
    if not mesas:
        raise _no_encontrado()
    grupal = vivas.get(mesa_id)
    miembros: list[dict[str, Any]] = []
    comandas: list[dict[str, Any]] = []
    llamadas: list[dict[str, Any]] = []
    historial: list[Any] = []
    if grupal is not None:
        cuentas = await ciclo.cuentas_de_la_sesion(sesion, grupal.id, restaurante_id=restaurante_id)
        filas = (
            await sesion.scalars(
                select(MiembroSesion)
                .where(MiembroSesion.sesion_id == grupal.id, MiembroSesion.estado != "retirado")
                .order_by(MiembroSesion.unido_en, MiembroSesion.id)
            )
        ).all()
        repetidos = Counter((m.alias or "Comensal").casefold() for m in filas)
        vistos: Counter[str] = Counter()
        no_lo_conocen = Counter(
            d.sobre_miembro_id for d in await servicio_sesion.dudas_pendientes(sesion, [grupal.id])
        )
        for m in filas:
            if m.id not in cuentas:
                continue
            alias = m.alias or "Comensal"
            clave = alias.casefold()
            numero = None
            if repetidos[clave] > 1:
                vistos[clave] += 1
                numero = vistos[clave]
            miembros.append(
                {
                    "id": m.id,
                    "alias": alias,
                    "color_avatar": (m.color_avatar or servicio_sesion.COLORES[0]).upper(),
                    "numero_alias": numero,
                    "orden": orden_para_el_personal(estados_orden.get(m.id)),
                    "cuenta": cuentas[m.id],
                    "no_lo_conocen": no_lo_conocen[m.id],
                }
            )
        comandas = await _comandas_op(
            sesion,
            (
                await sesion.scalars(
                    select(Comanda)
                    .where(Comanda.sesion_id == grupal.id)
                    .order_by(Comanda.secuencia)
                )
            ).all(),
        )
        llamadas = await _llamadas_op(
            sesion,
            (
                await sesion.scalars(
                    select(LlamadaMesero)
                    .where(
                        LlamadaMesero.sesion_id == grupal.id,
                        servicio_sesion.llamada_de_un_comensal(),
                    )
                    .order_by(LlamadaMesero.creada_en, LlamadaMesero.id)
                )
            ).all(),
        )
        historial = await ciclo.historial(sesion, grupal.id, restaurante_id=restaurante_id)
    return MesaDetalleOp.model_validate(
        {
            "mesa": MesaOp.model_validate(mesas[0]),
            "miembros": [MiembroOp.model_validate(m) for m in miembros],
            "comandas": comandas,
            "llamadas": llamadas,
            "historial": historial,
        }
    )
