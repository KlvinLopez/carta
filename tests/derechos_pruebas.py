"""Ayudantes de las pruebas de T-4.108 (los datos de una persona, Spec 010): la puerta de las notas
escrita a mano, como la escribiría quien no usa el servicio, y mesas ya terminadas con SQL directo.

En `app/` la puerta la abre sólo `app/services/derechos.py`; lo vigila
`tests/unit/test_derechos_vigilancia.py`, que lista también los archivos de `tests/` que la nombran.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import subprocess
import sys
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, AsyncSession, async_sessionmaker

from app.db.models import Base
from tests.borrado_pruebas import borrado_fisico

RAIZ = Path(__file__).resolve().parents[1]
Conexion = AsyncSession | AsyncConnection

ABRIR = "SET LOCAL carta.vaciar_notas = 'si'"
# Lo que no hay que escribir: `SET` a secas dura lo que la conexión.
ABRIR_MAL = "SET carta.vaciar_notas = 'si'"
PIN_HASH = "$argon2id$v=19$m=65536,t=3,p=4$abc$def"
CUENTA = "uid-derechos-"  # así empieza el `firebase_uid` de toda cuenta de estas pruebas


async def uno(sesion: Conexion, sql: str, **p: object) -> Any:
    return (await sesion.execute(text(sql), p)).scalar_one()


async def ejecutar(sesion: Conexion, sql: str, **p: object) -> None:
    await sesion.execute(text(sql), p)


@dataclass
class Local:
    """Un restaurante con una mesa, un platillo, su dueño y una persona del personal."""

    id: UUID
    slug: str
    mesa_id: UUID
    platillo_id: UUID
    dueno_id: UUID
    persona_id: UUID
    sesiones: list[UUID] = field(default_factory=list)
    otros_usuarios: list[UUID] = field(default_factory=list)  # para quitarlos al terminar


async def local(sesion: Conexion, *, zona: str = "America/Mexico_City", numero: int = 7) -> Local:
    marca = uuid4().hex
    slug = f"derechos-{marca[:12]}"
    r = await uno(
        sesion,
        "INSERT INTO restaurante (nombre, slug, zona_horaria) VALUES ('La Prueba', :s, :z) "
        "RETURNING id",
        s=slug,
        z=zona,
    )
    m = await uno(
        sesion,
        "INSERT INTO mesa (restaurante_id, numero, codigo_publico) VALUES (:r, :n, :c) RETURNING id",
        r=r,
        n=numero,
        c=marca,
    )
    p = await uno(
        sesion,
        "WITH c AS (INSERT INTO categoria_menu (restaurante_id, nombre) VALUES (:r, 'Fuertes') "
        "RETURNING id) INSERT INTO platillo (restaurante_id, categoria_id, nombre, precio) "
        "SELECT :r, c.id, 'Mole negro', 385 FROM c RETURNING id",
        r=r,
    )
    u = await uno(
        sesion,
        "INSERT INTO usuario (firebase_uid, provider, nombre_display) "
        "VALUES (:f, 'google', 'Dueña de prueba') RETURNING id",
        f=f"{CUENTA}{marca}",
    )
    await ejecutar(
        sesion,
        "INSERT INTO operador_restaurante (usuario_id, restaurante_id, rol) "
        "VALUES (:u, :r, 'propietario')",
        u=u,
        r=r,
    )
    q = await uno(
        sesion,
        "INSERT INTO personal_restaurante (restaurante_id, nombre, pin_hash) "
        "VALUES (:r, 'Marisol', :h) RETURNING id",
        r=r,
        h=PIN_HASH,
    )
    return Local(r, slug, m, p, u, q)


@dataclass
class Visita:
    """Una persona en una mesa: su fila, su orden y sus ítems, en el orden de sus notas."""

    sesion_id: UUID
    miembro_id: UUID
    orden_id: UUID
    items: list[UUID]


async def abrir_mesa(sesion: Conexion, donde: Local, inicio: datetime) -> UUID:
    s: UUID = await uno(
        sesion,
        "INSERT INTO sesion_grupal (mesa_id, restaurante_id, inicio, ultima_actividad_en) "
        "VALUES (:m, :r, :i, :i) RETURNING id",
        m=donde.mesa_id,
        r=donde.id,
        i=inicio,
    )
    donde.sesiones.append(s)
    return s


async def sentar(
    sesion: Conexion,
    donde: Local,
    sesion_id: UUID,
    alias: str | None,
    notas: tuple[str | None, ...] = ("sin cebolla",),
    *,
    llego: datetime | None = None,
    confirmada: datetime | None = None,
    estado: str = "enviada",
    agregados: tuple[datetime, ...] | None = (),
) -> Visita:
    """Alguien que pide un platillo por cada nota y confirma. La orden nace armándose: un ítem no
    entra en una confirmada (INV-3). `agregados`: a qué hora agregó cada uno; sin decirla quedan
    sin hora, como los de antes de T-4.132, y su texto no depende del reloj. `None` no nombra la
    columna: en una base de antes de la `0030` no existe."""
    llego = llego or datetime.now(UTC)
    m = await uno(
        sesion,
        "INSERT INTO miembro_sesion (sesion_id, alias, color_avatar, unido_en, via_entrada, "
        "minutos_menu) VALUES (:s, :a, '#B8860B', :u, 'qr', 6) RETURNING id",
        s=sesion_id,
        a=alias,
        u=llego,
    )
    o = await uno(
        sesion,
        "INSERT INTO orden_personal (sesion_id, miembro_id, total) VALUES (:s, :m, :t) RETURNING id",
        s=sesion_id,
        m=m,
        t=385 * len(notas),
    )
    columna, valor = ("", "") if agregados is None else (", agregado_en", ", :a")
    horas = [{} if agregados is None else {"a": hora} for hora in agregados or [None] * len(notas)]
    items = [
        await uno(
            sesion,
            "WITH i AS (INSERT INTO item_orden (orden_id, platillo_id, precio_unitario, subtotal, "
            f"notas, pedido_por_miembro_id{columna}) VALUES (:o, :p, 385, 385, :n, :m{valor}) "
            "RETURNING id) "
            "INSERT INTO reparto_cargo (item_id, sesion_id, miembro_id) SELECT i.id, :s, :m FROM i "
            "RETURNING item_id",
            o=o,
            p=donde.platillo_id,
            n=nota,
            m=m,
            s=sesion_id,
            **hora,
        )
        for nota, hora in zip(notas, horas, strict=True)
    ]
    if estado != "armando":
        await ejecutar(
            sesion,
            "UPDATE orden_personal SET estado = :e, bloqueada = true, confirmada_en = :c WHERE id = :o",
            e=estado,
            c=confirmada or llego,
            o=o,
        )
    return Visita(sesion_id, m, o, items)


async def pagar_y_liberar(
    sesion: Conexion, sesion_id: UUID, *, fin: datetime | None = None
) -> None:
    """Todas las cuentas pagadas, con $50 de propina, y la mesa limpia."""
    fin = fin or datetime.now(UTC)
    await ejecutar(
        sesion,
        "UPDATE miembro_sesion SET estado = 'pagada', cuenta_cerrada_en = :f, pago_validado_en = :f, "
        "propina_centavos = 5000 WHERE sesion_id = :s",
        f=fin,
        s=sesion_id,
    )
    await ejecutar(
        sesion,
        "UPDATE sesion_grupal SET estado = 'cerrada', fin = :f WHERE id = :s",
        f=fin,
        s=sesion_id,
    )


async def nota(sesion: Conexion, item_id: UUID) -> str | None:
    valor: str | None = await uno(sesion, "SELECT notas FROM item_orden WHERE id = :i", i=item_id)
    return valor


def hace(dias: float) -> datetime:
    return datetime.now(UTC) - timedelta(days=dias)


async def comandar(sesion: Conexion, donde: Local, *visitas: Visita, total: int = 385) -> UUID:
    """Una comanda abierta con las órdenes de esas personas."""
    c: UUID = await uno(
        sesion,
        "INSERT INTO comanda (restaurante_id, mesa_id, sesion_id, total_estimado) "
        "VALUES (:r, :m, :s, :t) RETURNING id",
        r=donde.id,
        m=donde.mesa_id,
        s=visitas[0].sesion_id,
        t=total,
    )
    for v in visitas:
        await ejecutar(
            sesion,
            "INSERT INTO comanda_orden (comanda_id, orden_id) VALUES (:c, :o)",
            c=c,
            o=v.orden_id,
        )
    return c


@dataclass
class Escena:
    """Un restaurante confirmado de verdad en la base, para lo que cruza conexiones."""

    motor: AsyncEngine
    fabrica: async_sessionmaker[AsyncSession]
    local: Local

    async def mesa_vieja(
        self, dias: float, *notas: str | None, alias: str = "Ana", cerrada: bool = True
    ) -> tuple[Visita, UUID]:
        """Una persona que confirmó hace `dias` y su comanda; con la mesa ya libre, o no."""
        async with self.fabrica() as s:
            cuando = hace(dias)
            mesa = await abrir_mesa(s, self.local, cuando)
            v = await sentar(s, self.local, mesa, alias, notas, llego=cuando, confirmada=cuando)
            comanda = await comandar(s, self.local, v)
            if cerrada:
                await pagar_y_liberar(s, mesa, fin=cuando + timedelta(hours=1))
            await s.commit()
        return v, comanda

    async def leer(self, sql: str, **p: object) -> Any:
        async with self.fabrica() as s:
            return await uno(s, sql, **p)

    async def notas(self, v: Visita) -> list[str | None]:
        async with self.fabrica() as s:
            return [await nota(s, i) for i in v.items]


@asynccontextmanager
async def escena(motor: AsyncEngine, *, zona: str = "America/Mexico_City") -> AsyncIterator[Escena]:
    fabrica = async_sessionmaker(motor, expire_on_commit=False)
    await _limpiar_lo_de_una_corrida_cortada(fabrica)
    async with fabrica() as s:
        donde = await local(s, zona=zona)
        await s.commit()
    _EN_USO.add(donde.id)
    try:
        yield Escena(motor, fabrica, donde)
    finally:
        await quitar_local(fabrica, donde)
        _EN_USO.discard(donde.id)


_EN_USO: set[UUID] = set()  # las escenas de esta corrida que siguen abiertas: pueden ser varias


async def _limpiar_lo_de_una_corrida_cortada(fabrica: async_sessionmaker[AsyncSession]) -> None:
    """Estas pruebas confirman y miran la base entera: lo que dejó una corrida que alguien cortó las
    pondría en rojo hasta borrarlo a mano."""
    if _EN_USO:
        return
    async with fabrica() as s:
        restos = (
            await s.execute(text("SELECT id, slug FROM restaurante WHERE slug LIKE 'derechos-%'"))
        ).all()
    nadie = UUID(int=0)
    for fila in restos:
        await quitar_local(fabrica, Local(fila.id, fila.slug, nadie, nadie, nadie, nadie))
    async with fabrica() as s:
        async with borrado_fisico(s):
            await ejecutar(
                s,
                "DELETE FROM usuario WHERE firebase_uid LIKE :c OR firebase_uid = 'retirado:' || id",
                c=f"{CUENTA}%",
            )
        await s.commit()


async def quitar_local(fabrica: async_sessionmaker[AsyncSession], donde: Local) -> None:
    async with fabrica() as s:
        # Las claves de idempotencia no cuelgan de nada: se borran por sus miembros.
        await ejecutar(
            s,
            "DELETE FROM clave_idempotencia WHERE split_part(ambito, ':', 2) IN (SELECT m.id::text "
            "FROM miembro_sesion m JOIN sesion_grupal g ON g.id = m.sesion_id "
            "WHERE g.restaurante_id = :r)",
            r=donde.id,
        )
        async with borrado_fisico(s):
            await ejecutar(s, "DELETE FROM sesion_grupal WHERE restaurante_id = :r", r=donde.id)
            await ejecutar(
                s, "DELETE FROM aceptacion_terminos WHERE restaurante_id = :r", r=donde.id
            )
            await ejecutar(s, "DELETE FROM restaurante WHERE id = :r", r=donde.id)
            for usuario in (donde.dueno_id, *donde.otros_usuarios):
                await ejecutar(s, "DELETE FROM usuario WHERE id = :u", u=usuario)
        await s.commit()


HEX = "encode(sha256(random()::text::bytea), 'hex')"


async def llenar_lo_de_todos(s: Conexion, donde: Local, v: Visita) -> None:
    """Lo que falta para que cada tabla y cada columna con un dato de esas tres personas lleve algo:
    quien comió (`v`), la del personal y el dueño."""
    m, texto = v.miembro_id, str(v.miembro_id)
    p: dict[str, object] = {"r": donde.id, "u": donde.dueno_id, "q": donde.persona_id, "m": m}
    p |= {"t": texto, "s": v.sesion_id, "mesa": donde.mesa_id, "o": v.orden_id}
    for sql in (
        "INSERT INTO visita_analitica (miembro_id, dia, veces_menu, veces_platillo, veces_busqueda, "
        "veces_filtro, familia_navegador) VALUES (:m, '2026-01-03', 3, 4, 1, 0, 'safari')",
        "INSERT INTO lote_analitica (miembro_id, lote_id) VALUES (:m, gen_random_uuid())",
        "INSERT INTO evento_analitica (restaurante_id, sesion_id, miembro_id, tipo) "
        "VALUES (:r, :s, :m, 'menu_view')",
        "INSERT INTO clave_idempotencia (ambito, clave, estado_http, respuesta) SELECT "
        "'orden_confirmar:' || :t, md5(:t), 200, jsonb_build_object('items', jsonb_agg(notas)) "
        "FROM item_orden WHERE orden_id = :o",
        "INSERT INTO solicitud_entrada (restaurante_id, mesa_id, sesion_id, miembro_id, alias, motivo, "
        "estado, resuelta_en, vence_en) VALUES (:r, :mesa, :s, :m, 'Ana', 'entrada_cerrada', 'aprobada', "
        "now(), now() + interval '10 minutes')",
        "UPDATE personal_restaurante SET ultimo_acceso_en = now() WHERE id = :q",
        "INSERT INTO aparato_personal (restaurante_id, nombre, secreto_hash) "
        f"VALUES (:r, 'Teléfono de Marisol', {HEX})",
        "UPDATE usuario SET ultimo_login = now() + interval '1 hour' WHERE id = :u",
        "UPDATE restaurante SET email = 'quien@ejemplo.test', telefono = '555 0100', "
        "direccion = 'Calle Falsa 123', correo_comprobado_huella = repeat('a', 64), "
        "correo_comprobado_usuario_id = :u WHERE id = :r",
        "INSERT INTO suscripcion_aviso (usuario_id, clase, destino, destino_huella, p256dh, auth, "
        f"llave_huella, conectada_en) VALUES (:u, 'android', 'd', {HEX}, 'p', 'a', {HEX}, now())",
        "INSERT INTO comprobacion_correo (restaurante_id, usuario_id, motivo, huella, huella_buzon) "
        f"VALUES (:r, :u, 'comprobacion', {HEX}, {HEX})",
    ):
        await s.execute(text(sql), {k: x for k, x in p.items() if re.search(rf":{k}\b", sql)})


# ---------------------------------------------------------------------------
# La base entera, antes y después
# ---------------------------------------------------------------------------

Foto = dict[tuple[str, str], dict[str, Any]]


async def foto(sesion: Conexion) -> Foto:
    """Cada fila de cada tabla: (tabla, llave) → sus columnas."""
    todo: Foto = {}
    for tabla in Base.metadata.sorted_tables:
        llave = [c.name for c in tabla.primary_key]
        for fila in (
            await sesion.execute(text(f'SELECT to_jsonb(t) FROM "{tabla.name}" t'))
        ).scalars():
            todo[tabla.name, "/".join(str(fila[c]) for c in llave)] = fila
    return todo


def cambios(antes: Foto, despues: Foto) -> dict[tuple[str, str], Any]:
    """Qué cambió: las columnas nuevas de cada fila, `"borrada"` o `"nueva"`."""
    que: dict[tuple[str, str], Any] = {}
    for llave in antes.keys() | despues.keys():
        if llave not in despues:
            que[llave] = "borrada"
        elif llave not in antes:
            que[llave] = "nueva"
        elif antes[llave] != despues[llave]:
            que[llave] = {c: v for c, v in despues[llave].items() if v != antes[llave][c]}
    return que


def donde_dice(lo_que_hay: Foto, *palabras: str) -> set[str]:
    """`tabla.columna` de todo lo que lleva alguna de esas palabras, también dentro de un JSON."""
    return {
        f"{tabla}.{columna}"
        for (tabla, _), fila in lo_que_hay.items()
        for columna, valor in fila.items()
        if any(p in json.dumps(valor, ensure_ascii=False) for p in palabras)
    }


# ---------------------------------------------------------------------------
# El comando, como lo corre una persona
# ---------------------------------------------------------------------------


async def comando(
    donde: Path, url: str, *argumentos: str, entrada: str = "", **entorno: str
) -> subprocess.CompletedProcess[str]:
    """`scripts/derechos.py` desde otra carpeta, como dentro del contenedor (05 §11)."""
    return await asyncio.to_thread(
        subprocess.run,
        [sys.executable, str(RAIZ / "scripts" / "derechos.py"), *argumentos],
        cwd=donde,
        env=dict(os.environ) | {"DATABASE_URL": url, "ENTORNO": "pruebas"} | entorno,
        input=entrada,
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=60,
        check=False,
    )
