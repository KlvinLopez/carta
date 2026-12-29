"""¿Alguna sentencia legítima se acerca al plazo de la base? (T-4.94)

    .venv/bin/python docs/plan/perf/2026-12-26-conexiones-muertas/sentencias.py <quieta|cargada>

Todo lo que pasa por `async_session` lleva `statement_timeout` e `idle_in_transaction_session_timeout`.
Este guion llena una base desechable con 30,000 comensales con historial y con lo vencido de dos años,
y corre lo más pesado que hace la aplicación: el trabajo de cada 5 minutos entero (todas las purgas),
confirmar una importación de 1,000 platillos, el resumen y el reporte de 92 días, el CSV, la baja y
volver a abrir. De cada sentencia anota cuánto tarda, y de cada transacción, cuánto pasa callada entre
una sentencia y la siguiente.

`cargada`: con dos procesos dando vueltas por cada núcleo. Los plazos van apagados para ver el tiempo
entero de cada una, no dónde se corta. Escribe `salidas/sentencias-<cómo>.json`.
"""

from __future__ import annotations

import asyncio
import dataclasses
import json
import logging
import os
import re
import subprocess
import sys
import tempfile
import time
from collections.abc import Awaitable, Callable
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

AQUI = Path(__file__).resolve().parent
RAIZ = AQUI.parents[3]
sys.path.insert(0, str(RAIZ))

import reparto  # noqa: E402
from sqlalchemy import event, text  # noqa: E402
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker  # noqa: E402

from tests.bd_pruebas import alembic, base_desechable, url_de_pruebas  # noqa: E402

COMENSALES = 30_000
RESTAURANTES = 30
MESAS = 40
PLATILLOS = 50
POR_MESA = 3
PLATILLOS_POR_PERSONA = 3
DIAS = 90
HUERFANAS = 1_000
PLATILLOS_IMPORTADOS = 1_000
IMPORTACIONES_VENCIDAS = 300
FOTOS = 500
POR_NUCLEO = 2

# Sin disparadores ni llaves foráneas mientras se llena: lo que se mide es lo de después.
SIEMBRA = f"""
insert into usuario (firebase_uid, provider) values ('sentencias', 'google');
insert into restaurante (nombre, slug, activo)
  select 'Restaurante ' || n, 'sentencias-' || n, n <= {RESTAURANTES} from generate_series(1, {RESTAURANTES + 1}) n;
insert into operador_restaurante (usuario_id, restaurante_id, rol)
  select u.id, r.id, 'propietario' from usuario u, restaurante r;
set session_replication_role = replica;
insert into mesa (restaurante_id, numero, codigo_publico)
  select r.id, n, md5(r.id::text || n) from restaurante r,
    generate_series(1, case when r.activo then {MESAS} else {HUERFANAS} end) n;
insert into categoria_menu (restaurante_id, nombre, orden)
  select r.id, 'Categoría ' || n, n from restaurante r, generate_series(1, 5) n;
insert into platillo (restaurante_id, categoria_id, nombre, precio, orden)
  select c.restaurante_id, c.id, c.nombre || ' ' || n, 100 + n, n
  from categoria_menu c, generate_series(1, {PLATILLOS // 5}) n;
create temp table una_sesion as
  select gen_random_uuid() id, m.id mesa_id, m.restaurante_id,
         now() - (random() * {DIAS}) * interval '1 day' inicio
  from generate_series(1, {COMENSALES // POR_MESA}) n
  join (select m.id, restaurante_id, row_number() over (order by r.slug <> 'sentencias-1', r.id, numero) k
        from mesa m join restaurante r on r.id = m.restaurante_id where r.activo) m
    on m.k = 1 + (case when n % 2 = 0 then n % {MESAS} else n % {RESTAURANTES * MESAS} end);
insert into sesion_grupal (id, mesa_id, restaurante_id, estado, inicio, fin, ultima_actividad_en, ultima_accion_en)
  select id, mesa_id, restaurante_id, 'cerrada', inicio, inicio + interval '1 hour', inicio + interval '1 hour',
         inicio + interval '1 hour' from una_sesion;
insert into miembro_sesion (sesion_id, alias, estado, unido_en, cuenta_cerrada_en, pago_validado_en)
  select s.id, 'Comensal ' || n, case when n = 1 then 'activo' else 'pagada' end, s.inicio + n * interval '1 second',
         s.inicio + interval '50 minutes', s.inicio + interval '55 minutes'
  from una_sesion s, generate_series(1, {POR_MESA}) n;
insert into orden_personal (sesion_id, miembro_id, estado, bloqueada, total, creada_en, confirmada_en)
  select sesion_id, id, 'enviada', true, 300, unido_en, unido_en from miembro_sesion;
insert into item_orden (orden_id, platillo_id, cantidad, precio_unitario, subtotal, pedido_por_miembro_id)
  select o.id, p.id, 1, p.precio, p.precio, o.miembro_id
  from orden_personal o join sesion_grupal s on s.id = o.sesion_id
  cross join generate_series(1, {PLATILLOS_POR_PERSONA}) n
  join (select id, precio, restaurante_id, row_number() over (partition by restaurante_id order by id) k from platillo) p
    on p.restaurante_id = s.restaurante_id and p.k = 1 + (abs(hashtext(o.id::text || n)) % {PLATILLOS});
insert into reparto_cargo (item_id, sesion_id, miembro_id)
  select i.id, o.sesion_id, o.miembro_id from item_orden i join orden_personal o on o.id = i.orden_id;
insert into comanda (restaurante_id, mesa_id, sesion_id, secuencia, estado, creada_en, atendida_en, servida_en)
  select restaurante_id, mesa_id, id, 1, 'servida', inicio + interval '5 minutes', inicio + interval '8 minutes',
         inicio + interval '20 minutes' from una_sesion;
insert into comanda_orden (comanda_id, orden_id)
  select c.id, o.id from comanda c join orden_personal o on o.sesion_id = c.sesion_id;
insert into marca_ciclo (restaurante_id, sesion_id, paso, autor, ocurrido_en)
  select s.restaurante_id, s.id, p.paso, 'sistema', s.inicio
  from una_sesion s, unnest(array['primer_escaneo', 'comanda', 'mesa_pagada', 'mesa_limpia']) p(paso);
-- Lo vivo de un restaurante apagado: lo cierra el trabajo de fondo.
insert into sesion_grupal (mesa_id, restaurante_id, estado)
  select m.id, m.restaurante_id, 'activa' from mesa m join restaurante r on r.id = m.restaurante_id where not r.activo;
-- Lo vencido, como si nadie hubiera purgado en mucho tiempo.
insert into visita_analitica (miembro_id, dia, veces_menu, veces_platillo, veces_busqueda, veces_filtro)
  select id, d.dia, 1, 2, 0, 0 from miembro_sesion, (values (current_date - 800), (current_date - 3)) d(dia);
insert into conteo_platillo_dia (platillo_id, dia, restaurante_id, vistas)
  select p.id, current_date - n, p.restaurante_id, 5 from platillo p,
    (select generate_series(740, 800) n union all select generate_series(0, {DIAS})) d;
insert into lote_analitica (miembro_id, lote_id, recibido_en)
  select id, gen_random_uuid(), now() - interval '3 days' from miembro_sesion, generate_series(1, 2);
insert into solicitud_entrada (restaurante_id, mesa_id, alias, motivo, estado, creada_en, vence_en, resuelta_en)
  select restaurante_id, mesa_id, 'Comensal', 'rojo', 'vencida', inicio - interval '5 days', inicio - interval '4 days', inicio
  from una_sesion;
insert into codigo_aparato (restaurante_id, codigo_hash, secreto_hash, creado_en, vence_en)
  select r.id, md5(r.id::text || n) || md5(n::text), md5(n::text) || md5(r.id::text || n), now() - interval '5 days',
         now() - interval '4 days' from restaurante r, generate_series(1, 200) n;
insert into pase_aparato (restaurante_id, usuario_id, secreto_hash, creado_en, vence_en)
  select r.id, u.id, md5(r.id::text || n) || md5(n::text), now() - interval '5 days', now() - interval '4 days'
  from restaurante r, usuario u, generate_series(1, 200) n;
insert into comprobacion_correo (restaurante_id, usuario_id, motivo, huella, huella_buzon, pedida_en)
  select r.id, u.id, 'comprobacion', md5(r.id::text || n), md5(n::text), now() - interval '200 days'
  from restaurante r, usuario u, generate_series(1, 200) n;
insert into clave_idempotencia (ambito, clave, estado_http, respuesta, creada_en)
  select 'confirmar:' || id, md5(id::text), 200, '{{}}', now() - interval '3 days' from miembro_sesion;
insert into foto_por_borrar (bucket, clave, restaurante_id, desde)
  select 'publico', 'platillos/' || r.id || '/' || md5(n::text) || '.webp', r.id, now() - interval '60 days'
  from restaurante r, generate_series(1, {FOTOS}) n where r.slug = 'sentencias-1';
set session_replication_role = origin;
"""


def carta(platillos: int) -> Any:
    from app.schemas.importacion import ResultadoImportacion

    por_categoria = 50
    return ResultadoImportacion.model_validate(
        {
            "moneda": "MXN",
            "categorias": [
                {
                    "nombre": f"Importada {c}",
                    "orden": c,
                    "platillos": [
                        {
                            "nombre": f"Platillo importado {c}-{n}",
                            "descripcion": "Una descripción como las de una carta de verdad. " * 3,
                            "precio": "145.00",
                            "precio_confianza": "alta",
                        }
                        for n in range(por_categoria)
                    ],
                }
                for c in range(platillos // por_categoria)
            ],
        }
    )


@dataclasses.dataclass
class Cronometro:
    """Lo que tarda cada sentencia, y lo que cada transacción pasa callada."""

    paso: str = ""
    sentencias: list[tuple[str, float, str]] = dataclasses.field(default_factory=list)
    calladas: list[tuple[str, float, str]] = dataclasses.field(default_factory=list)
    _ultima: dict[int, tuple[float, str]] = dataclasses.field(default_factory=dict)

    def poner(self, motor: AsyncEngine) -> None:
        interno = motor.sync_engine

        @event.listens_for(interno, "before_cursor_execute")
        def antes(conexion: Any, _c: Any, _s: str, _p: Any, contexto: Any, _m: bool) -> None:
            self._callada(conexion)
            contexto.empezo_en = time.perf_counter()

        @event.listens_for(interno, "after_cursor_execute")
        def despues(conexion: Any, _c: Any, sql: str, _p: Any, contexto: Any, _m: bool) -> None:
            ahora = time.perf_counter()
            corto = re.sub(r"\s+", " ", sql).strip()[:110]
            self.sentencias.append((self.paso, ahora - contexto.empezo_en, corto))
            self._ultima[id(conexion)] = (ahora, corto)

        def acabar(conexion: Any) -> None:
            self._callada(conexion)

        event.listen(interno, "commit", acabar)
        event.listen(interno, "rollback", acabar)

    def _callada(self, conexion: Any) -> None:
        if (ultima := self._ultima.pop(id(conexion), None)) is not None:
            self.calladas.append((self.paso, time.perf_counter() - ultima[0], ultima[1]))

    def resumen(self) -> dict[str, dict[str, Any]]:
        salida: dict[str, dict[str, Any]] = {}
        for paso in dict.fromkeys(p for p, _, _ in self.sentencias):
            suyas = [(s, q) for p, s, q in self.sentencias if p == paso]
            calladas = [(s, q) for p, s, q in self.calladas if p == paso]
            tarda, cual = max(suyas)
            callada, tras = max(calladas, default=(0.0, ""))
            salida[paso] = {
                "sentencias": len(suyas),
                "la_mas_larga_ms": round(tarda * 1000, 1),
                "cual": cual,
                "la_mas_callada_ms": round(callada * 1000, 1),
                "tras": tras,
            }
        return salida


async def medir(url: str, como: str, carga: list[int]) -> dict[str, Any]:
    from app.core.config import settings

    settings.DATABASE_URL = url  # antes de importar nada que cree el motor
    from app.core import idempotencia
    from app.db import conexion
    from app.db.database import crear_motor
    from app.db.models import EstadoImportacion, ImportacionMenu
    from app.services import (
        alertas,
        bajas,
        carta_csv,
        importaciones,
        metricas,
        purga_importaciones,
        sesion,
    )
    from app.services.assets import AlmacenLocal

    sin_plazos = dataclasses.replace(
        conexion.PLAZOS, sentencia_base_s=0, sentencia_s=600, transaccion_quieta_s=0
    )
    motor = crear_motor(url, pool=2, de_mas=0, plazos=sin_plazos)
    fabrica = async_sessionmaker(motor, expire_on_commit=False)
    reloj = Cronometro()
    try:
        async with motor.connect() as c:
            aislada = await c.execution_options(isolation_level="AUTOCOMMIT")
            for sentencia in SIEMBRA.split(";\n"):
                if sentencia.strip():
                    await aislada.exec_driver_sql(sentencia)
        async with fabrica() as s:
            uno = (
                await s.execute(
                    text("select id, nombre from restaurante where slug = 'sentencias-1'")
                )
            ).one()
            usuario = (await s.execute(text("select id from usuario"))).scalar_one()
            grande = carta(PLATILLOS_IMPORTADOS)
            borrador = grande.model_dump(mode="json")
            hace = datetime.now(UTC) - timedelta(days=200)
            pendiente = ImportacionMenu(
                restaurante_id=uno.id,
                solicitado_por=usuario,
                archivo_url="x",
                archivo_tipo="application/pdf",
                estado=EstadoImportacion.listo,
                resultado=borrador,
            )
            s.add(pendiente)
            await s.flush()
            pendiente.archivo_url = importaciones.clave_del_archivo(uno.id, pendiente.id, "pdf")
            for _ in range(IMPORTACIONES_VENCIDAS):
                vieja = ImportacionMenu(
                    restaurante_id=uno.id,
                    solicitado_por=usuario,
                    archivo_url="x",
                    archivo_tipo="application/pdf",
                    estado=EstadoImportacion.confirmado,
                    resultado=borrador,
                    creado_en=hace,
                    confirmado_en=hace,
                )
                s.add(vieja)
                await s.flush()
                vieja.archivo_url = importaciones.clave_del_archivo(uno.id, vieja.id, "pdf")
            await s.commit()
            importacion_id = pendiente.id
        async with motor.connect() as c:
            aislada = await c.execution_options(isolation_level="AUTOCOMMIT")
            await aislada.exec_driver_sql("vacuum analyze")
            tabla = (
                "select (select count(*) from miembro_sesion), (select count(*) from item_orden), "
                "(select count(*) from sesion_grupal), pg_database_size(current_database())"
            )
            filas = (await aislada.exec_driver_sql(tabla)).one()

        reloj.poner(motor)
        hoy = date.today()
        rango = (hoy - timedelta(days=metricas.MAX_DIAS_RANGO - 1), hoy)

        async def en(paso: str, hacer: Callable[[], Awaitable[Any]]) -> None:
            reloj.paso = paso
            suya, ajena = _cpu(reparto.de_postgresql()), _cpu(carga)
            empezo = time.perf_counter()
            await hacer()
            tardo = time.perf_counter() - empezo
            enteros[paso] = round(tardo, 2)
            cpu["segundos"] += tardo
            cpu["postgresql"] += _de_mas(suya, _cpu(reparto.de_postgresql()))
            cpu["carga"] += _de_mas(ajena, _cpu(carga))

        enteros: dict[str, float] = {}
        cpu = {"segundos": 0.0, "postgresql": 0.0, "carga": 0.0}

        async def con_sesion(hacer: Callable[[Any], Awaitable[Any]]) -> Any:
            async with fabrica() as s:
                return await hacer(s)

        with tempfile.TemporaryDirectory() as carpeta:
            trabajo = sesion.TrabajoPeriodico(
                fabrica, almacen=AlmacenLocal(Path(carpeta)), vigilante=None
            )
            for paso, nombre in (
                (trabajo._cerrar_huerfanas, "cerrar mesas huérfanas"),
                (trabajo._purgar_solicitudes, "purga de solicitudes"),
                (trabajo._baja_de_aparatos_sin_recoger, "aparatos sin recoger"),
                (trabajo._purgar_codigos, "purga de códigos de aparato"),
                (trabajo._purgar_pases, "purga de pases de aparato"),
                (trabajo._purgar_comprobaciones, "purga de comprobaciones de correo"),
                (trabajo._purgar_telefonos, "purga de teléfonos del dueño"),
                (trabajo._purgar_avisos_del_personal, "purga de avisos del personal"),
                (trabajo._purgar_visitas, "purga de visitas de la analítica"),
                (trabajo._purgar_conteos, "purga de conteos de la analítica"),
                (trabajo._purgar_lotes, "purga de lotes de la analítica"),
                (trabajo._borrar_fotos_sin_uso, "borrado de fotos sin uso"),
                (trabajo._purgar_importaciones, "purga de importaciones"),
            ):
                await en(nombre, paso)
            assert purga_importaciones  # la usa el último paso

            vigilante = alertas.Vigilante.desde_settings(fabrica, settings)
            await en("revisión de G1", vigilante.revisar)
            await vigilante.soltar()

        async def purgar_claves() -> None:
            async with fabrica() as s:
                while await idempotencia.purgar(s, lote=idempotencia.LOTE_PURGA):
                    pass

        await en("purga de idempotencia", purgar_claves)
        await en(
            "confirmar 1,000 platillos",
            lambda: con_sesion(
                lambda s: importaciones.confirmar(s, uno.id, importacion_id, grande)
            ),
        )
        await en(
            "resumen del panel, 92 días",
            lambda: con_sesion(
                lambda s: metricas.resumen(s, uno.id, None, desde=rango[0], hasta=rango[1])
            ),
        )
        await en(
            "mesas liberadas sin cobrar",
            lambda: con_sesion(lambda s: metricas.liberadas_sin_pago(s, uno.id, None, usuario)),
        )
        await en(
            "reporte semanal, 92 días",
            lambda: con_sesion(
                lambda s: metricas.reporte(s, uno.id, None, *rango, plazo_ms=600_000)
            ),
        )
        await en("CSV de la carta", lambda: con_sesion(lambda s: carta_csv.carta_en_csv(s, uno.id)))
        ahora = datetime.now(UTC)
        baja: list[Any] = []

        async def dar_de_baja(s: Any) -> None:
            hecha, _ = await bajas.dar_de_baja(
                s, usuario, uno.id, nombre=uno.nombre, entro_en=ahora
            )
            baja.append(hecha)

        await en("baja del restaurante", lambda: con_sesion(dar_de_baja))
        await en(
            "volver a abrir", lambda: con_sesion(lambda s: bajas.reabrir(s, usuario, baja[0].id))
        )
        quedan = "select (select count(*) from lote_analitica), (select count(*) from clave_idempotencia)"
        async with motor.connect() as c:
            assert tuple((await c.exec_driver_sql(quedan)).one()) == (0, 0)  # sí purgaron
    finally:
        await motor.dispose()
    pasos = reloj.resumen()
    for paso, entero in enteros.items():
        pasos.setdefault(paso, {"sentencias": 0})["entero_s"] = entero
    return {
        "como": como,
        "nucleos": os.cpu_count(),
        "procesos_de_carga": 0 if como == "quieta" else POR_NUCLEO * (os.cpu_count() or 1),
        "plazo_de_sentencia_ms": int(conexion.PLAZOS.sentencia_base_s * 1000),
        "plazo_callada_ms": int(conexion.PLAZOS.transaccion_quieta_s * 1000),
        "base": {
            "comensales": filas[0],
            "platillos_pedidos": filas[1],
            "sesiones": filas[2],
            "mb": round(filas[3] / 2**20),
        },
        "nucleos_mientras_corren": {
            quien: round(cpu[quien] / cpu["segundos"], 2) for quien in ("postgresql", "carga")
        },
        "pasos": pasos,
    }


def _cpu(pids: list[int]) -> dict[int, float]:
    return {pid: reparto.cpu_s([pid]) for pid in pids}


def _de_mas(antes: dict[int, float], despues: dict[int, float]) -> float:
    return sum(x - antes.get(pid, 0.0) for pid, x in despues.items())


async def principal(como: str) -> None:
    logging.disable(logging.CRITICAL)
    carga: list[subprocess.Popen[bytes]] = []
    async with base_desechable(url_de_pruebas(), "sentencias") as url:
        await asyncio.to_thread(alembic, "upgrade", "head", url=url)
        try:
            if como == "cargada":
                # Cada uno en su sesión: el núcleo reparte la CPU por sesión (`sched_autogroup`) y cada
                # proceso de PostgreSQL es una. Todos en la misma contarían como uno y no estorbarían.
                vueltas = [sys.executable, "-c", "while True: pass"]
                for _ in range(POR_NUCLEO * (os.cpu_count() or 1)):
                    carga.append(subprocess.Popen(vueltas, start_new_session=True))
            salida = await medir(url, como, [p.pid for p in carga])
        finally:
            for proceso in carga:
                proceso.kill()
                proceso.wait()
    destino = AQUI / "salidas" / f"sentencias-{como}.json"
    destino.write_text(json.dumps(salida, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(json.dumps(salida["base"], ensure_ascii=False))
    for paso, d in salida["pasos"].items():
        print(
            f"{paso:38} {d['sentencias']:>5} sent. "
            f"{d.get('la_mas_larga_ms', 0):>8} ms  callada {d.get('la_mas_callada_ms', 0):>7} ms  "
            f"entero {d.get('entero_s', '-')} s"
        )


if __name__ == "__main__":
    if len(sys.argv) != 2 or sys.argv[1] not in ("quieta", "cargada"):
        raise SystemExit("Uso: sentencias.py <quieta|cargada>")
    asyncio.run(principal(sys.argv[1]))
