"""La analítica en un caso real (6 de diciembre de 2026): cómo es hoy y cómo quedaría con cada propuesta de reducción, medido con UN servicio
de La Ceiba (el día típico del perfil «mediano» del simulador). Salida: `2026-12-06-analitica-caso-real.json`, que lee la página
`docs/informes/2026-12-06-analitica-caso-real/` (ver `2026-12-06-analitica-caso-real.md`).

Uso (desde la raíz del repositorio; PostgreSQL local, `uv` y las dependencias del proyecto):
    uv run python docs/research/2026-12-06-analitica-caso-real.py

La contraseña de la base local sale de `PGPASSWORD` o de `DATABASE_URL_SYNC`; nunca se imprime ni se escribe. La base de medición es
`carta_test_analitica_<n>` (nombre único). **No se borra**: `dropdb` puede estar bloqueado en esta sesión y una base con nombre propio
no estorba a nadie; quien quiera quitarla corre `dropdb carta_test_analitica_<n>` (el guion lo imprime al terminar).

Qué hace (el método de `2026-11-21-disco-por-registro.py` y de `2026-12-05-historia-de-una-mesa.py`, ampliado a un día y a 13 meses):

  1. Crea la base, la migra con `alembic upgrade head`, la siembra con `scripts/seed.py` («La Ceiba») y apaga el autovacuum.
  2. **Camino real (hoy).** Un subproceso del propio guion (`--servicio`) corre el día completo contra la API real, en el mismo proceso,
     con `httpx` sobre `ASGITransport`: `POST /p/sesion/entrar` (deja el `scan`), `POST /p/eventos` (lotes del teléfono), `POST /p/orden/items`
     y `POST /p/orden/confirmar`. Ningún INSERT a mano: las filas de `evento_analitica` son las que escribe producción. Lo que el teléfono
     manda lo arma la misma regla de `frontend/src/comensal/analitica/cola.ts` (un lote cada 5 s desde el primer evento en cola).
  3. **Réplica con identificadores fijos.** Con el mismo comportamiento (misma función `generar_dia`) se escribe el día en tablas de la
     base de medición con la forma de cada escenario: hoy (copia de `evento_analitica`), contar por día, la cruda de 7 días más el conteo,
     fila por visita, y fila por visita más platillo. La réplica de «hoy» se compara con las filas reales (mismo número por tipo y mismo
     tamaño de tupla): si no coinciden, el guion se detiene.
  4. **Escalas.** Los mismos escenarios se miden con 1 día, 30 días y 390 días (13 meses de 30 días) de visitas, cada día con su
     propio sorteo.
  5. **Trabajo.** Un día en régimen (el día 30) se escribe una transacción por solicitud, como lo haría el servicio; se cuentan viajes a la
     base, filas escritas y transacciones, y el WAL con `pg_walinspect`, sólo de las transacciones propias y sin imágenes de página
     completa (esas dependen de cada cuánto corra un checkpoint y no son del escenario).

Cómo se mide el espacio (determinista): tras `VACUUM FULL` y `REINDEX`, la suma de las tuplas del montón (largo de tupla redondeado a 8 más
4 del puntero de línea) y de las entradas de las hojas de cada índice (largo redondeado a 8 más 4). **No cuenta** el encabezado de las
páginas ni los nodos internos de los índices (los informes anteriores tampoco). `pg_total_relation_size` va aparte en
`2026-12-06-analitica-caso-real-medicion-bruta.json` (no se compara entre corridas).

Qué es medido y qué es supuesto: los bytes, las filas, los viajes y el WAL son medidos. **El comportamiento de los comensales** (cuántos
platillos miran, quién busca, qué visitas piden) es **supuesto** y está en `SUPUESTOS` con su origen y su forma de conseguirlo.
"""

import asyncio
import hashlib
import importlib.util
import json
import os
import random
import re
import subprocess
import sys
import uuid
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from urllib.parse import unquote, urlparse

RAIZ = Path(__file__).resolve().parents[2]
AQUI = Path(__file__).resolve().parent
VERSION = "2026-12-06-r2"
PREFIJO = "carta_test_analitica_"
SALIDA = AQUI / "2026-12-06-analitica-caso-real.json"
SALIDA_BRUTA = AQUI / "2026-12-06-analitica-caso-real-medicion-bruta.json"
MAXALIGN = 8
PUNTERO_DE_LINEA = 4
SEMILLA = 20261206
DIAS_MES = 30  # 1,800 visitas al mes = 60 al día × 30 [documento: 2026-11-14-disco-e-historial.md]
MESES_RETENCION = 13  # 03 §7: evento_analitica 13 meses
DIAS_RETENCION = DIAS_MES * MESES_RETENCION
TOLERANCIA_WAL = 0.01  # la bitácora varía algo entre repeticiones (podas de versiones viejas, cortes de página): menos de 1 %
DIA_EN_REGIMEN = DIAS_MES - 1  # el día 30: el último del primer mes, con 29 días ya guardados


# El historial del plan gratuito «a 30 días» es una propuesta APARTE (decisión pendiente de Calvin); se lee de su documento.
HISTORIAL_PROPUESTO_DIAS = int(
    re.search(
        r"a (\d+) días",
        json.loads((AQUI / "2026-11-14-recomendaciones.json").read_text())["decisiones"][5][
            "recomendacion"
        ],
    ).group(1)
)


# ---------------------------------------------------------------------------------------------------- fuentes del repositorio
def _cargar(nombre, ruta):
    espec = importlib.util.spec_from_file_location(nombre, ruta)
    mod = importlib.util.module_from_spec(espec)
    sys.modules[nombre] = mod  # los dataclass con `from __future__ import annotations` lo necesitan
    espec.loader.exec_module(mod)
    return mod


simulador = _cargar("simulador_de_uso", AQUI / "2026-11-13-simulador-de-uso.py")
PERFIL = simulador.PERFILES["mediano"]  # (mín, moda, máx) por campo; `picos` = (hora, sigma, peso)
VISITAS_DIA = PERFIL["visitas_dia"][1]
COMENSALES_POR_MESA = PERFIL["ppm"][1]
MINUTOS_POR_VISITA = PERFIL["minutos"][1]
PICOS = PERFIL["picos"]
APERTURA = PERFIL["apertura"]

# ---------------------------------------------------------------------------------------------------- supuestos del comportamiento
# Todo lo que el teléfono hace y no está medido. Cada uno dice de dónde sale y cómo se consigue el dato real.
SUPUESTOS = {
    "visitas_dia": {
        "valor": VISITAS_DIA,
        "origen": "documento: perfil «mediano» del simulador de uso (el valor más probable de visitas por día); por 30 días son 1,800 al mes, las de los informes de disco de noviembre",
        "como_conseguirlo": "contar las visitas de mesa por día del primer restaurante de paga del piloto",
    },
    "comensales_por_mesa": {
        "valor": COMENSALES_POR_MESA,
        "origen": "documento: perfil «mediano» del simulador de uso (el valor más probable de comensales por mesa); se reparte en mesas de 2 y de 3 comensales (3 de cada 5 con 3)",
        "como_conseguirlo": "promedio de comensales por visita de mesa en el piloto",
    },
    "platillos_vistos_por_comensal": {
        "valor": "1 a 3, parejo",
        "origen": "supuesto: con un escaneo y una apertura del menú por comensal da cerca de 11 anotaciones por visita, parecido a las 10 que usan los informes de disco de noviembre",
        "como_conseguirlo": "contar los platillos abiertos por comensal en los primeros días del piloto",
    },
    "busca": {
        "valor": 0.25,
        "origen": "supuesto sin fuente",
        "como_conseguirlo": "proporción de comensales que buscan al menos una vez",
    },
    "usa_filtros": {
        "valor": 0.15,
        "origen": "supuesto sin fuente",
        "como_conseguirlo": "proporción de comensales que usan algún filtro",
    },
    "visitas_que_piden": {
        "valor": 0.7,
        "origen": "supuesto sin fuente (la meta M3 del PRD es ≥ 25 %; aquí sólo hace falta que haya comandas para responder las preguntas)",
        "como_conseguirlo": "visitas con comanda entre todas las visitas, por restaurante",
    },
    "platillos_por_orden": {
        "valor": "1 a 3 por comensal, uno de cada uno",
        "origen": "supuesto",
        "como_conseguirlo": "platillos por orden en el piloto",
    },
    "popularidad_de_platillos": {
        "valor": "proporcional a 1 ÷ (puesto)",
        "origen": "supuesto: unos pocos platillos concentran las vistas (el segundo se ve la mitad que el primero, el tercero un tercio, y así); sólo para que «los más vistos» tenga un orden",
        "como_conseguirlo": "platillos abiertos por platillo en el piloto",
    },
    "tiempo_en_el_menu": {
        "valor": "de 1 a 4 minutos por comensal",
        "origen": "supuesto; sólo lo usa la fila por visita (los segundos no existen en el contrato de hoy)",
        "como_conseguirlo": "el teléfono debe medirlo: hoy no existe",
    },
    "visitas_al_dia_siguiente": {
        "valor": "los 30 días de un mes y los 390 días de 13 meses son iguales en cantidad, con un sorteo distinto cada día",
        "origen": "supuesto: sin día de la semana ni temporada",
        "como_conseguirlo": "visitas por día de la semana del primer restaurante del piloto",
    },
    "telefonos_que_alcanzan_a_mandar_la_fila": {
        "valor": 1.0,
        "origen": "supuesto optimista para las propuestas de fila por visita (el teléfono manda su fila al terminar)",
        "como_conseguirlo": "comparar las filas por visita con los comensales que entraron ese día",
    },
}

NAVEGADORES = (  # (cabecera User-Agent, familia que guarda el servidor)
    (
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
        "ios-safari",
    ),
    (
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36",
        "android-chrome",
    ),
    (
        "Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/24.0 Chrome/117.0.0.0 Mobile Safari/537.36",
        "samsung",
    ),
    (
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/125.0.0.0 Mobile/15E148 Safari/604.1",
        "ios-chrome",
    ),
)
ALIAS = (
    "Ana", "Beto", "Carla", "Dani", "Eli", "Fer", "Gael", "Hugo", "Inés", "Joel", "Kary", "Luis",
    "Mara", "Nico", "Olga", "Pablo", "Rosa", "Saúl", "Tania", "Uriel",
)  # fmt: skip
INTERVALO_COLA_S = 5  # frontend/src/comensal/analitica/cola.ts: INTERVALO_ENVIO_MS = 5000
CODIGO_TIPO = {"scan": 1, "menu_view": 2, "dish_view": 3, "search": 4, "filter": 5}
TIPO_DE = {v: k for k, v in CODIGO_TIPO.items()}
CAMPOS_FILA = ("menu_n", "menu_seg", "platillo_n", "platillo_seg", "busqueda_n", "busqueda_seg")


# ---------------------------------------------------------------------------------------------------- el comportamiento (compartido por el camino real y la réplica)
def pesos_de_platillos(n):
    """Popularidad: el platillo de puesto k pesa 1/k (supuesto `popularidad_de_platillos`)."""
    return [1.0 / (i + 1) for i in range(n)]


def hora_de_inicio(rng):
    """Hora (segundos desde medianoche) en que empieza una visita: se elige un pico del perfil con peso ∝ peso × sigma y se sortea
    normal alrededor de su hora; se acota a la apertura del perfil."""
    areas = [w * s for _h, s, w in PICOS]
    h, s, _w = rng.choices(PICOS, weights=areas)[0]
    hora = min(max(rng.gauss(h, s), APERTURA[0]), APERTURA[1] - 0.5)
    return int(hora * 3600)


def lotes_de_la_cola(eventos):
    """Reglas de `cola.ts`: el primer evento en cola arranca un temporizador de 5 s; al vencer sale todo lo acumulado. Lo que queda al
    final sale al ocultarse la página. `eventos` = [(t, tipo, platillo_idx)] ordenados por t."""
    lotes, actual, arranque = [], [], None
    for ev in eventos:
        if arranque is not None and ev[0] >= arranque + INTERVALO_COLA_S:
            lotes.append(actual)
            actual, arranque = [], None
        if arranque is None:
            arranque = ev[0]
        actual.append(ev)
    if actual:
        lotes.append(actual)
    return lotes


def generar_dia(dia, n_platillos):
    """Un día de servicio: lista de visitas. Todo sale de `random.Random(semilla, día)`: dos corridas dan lo mismo."""
    rng = random.Random(f"{SEMILLA}-{dia}")
    pesos = pesos_de_platillos(n_platillos)
    visitas = []
    nombres_de_mesa = 8  # mesas de La Ceiba (scripts/seed.py: MESAS)
    inicios = sorted(hora_de_inicio(rng) for _ in range(VISITAS_DIA))
    for v, inicio in enumerate(inicios):
        n = (3, 2, 3, 3, 2)[v % 5]  # media 2.6 = ppm moda
        pide = rng.random() < SUPUESTOS["visitas_que_piden"]["valor"]
        miembros = []
        for m in range(n):
            llegada = 0 if m == 0 else rng.randint(20, 90)
            t = llegada + rng.randint(2, 6)
            evs = [(t, "menu_view", None)]
            vistos = rng.sample(range(n_platillos), 0)  # se llena abajo con pesos, sin repetir
            k = rng.randint(1, 3)
            while len(vistos) < k:
                p = rng.choices(range(n_platillos), weights=pesos)[0]
                if p not in vistos:
                    vistos.append(p)
            platillo_seg = 0
            for p in vistos:
                t += rng.randint(20, 70)
                evs.append((t, "dish_view", p))
                platillo_seg += rng.randint(15, 60)
            menu_seg = rng.randint(60, 240)  # supuesto `tiempo_en_el_menu`
            busca = rng.random() < SUPUESTOS["busca"]["valor"]
            filtra = rng.random() < SUPUESTOS["usa_filtros"]["valor"]
            busqueda_seg = 0
            if busca:
                busqueda_seg = rng.randint(8, 30)
                evs.append((llegada + rng.randint(8, 120), "search", None))
            if filtra:
                evs.append((llegada + rng.randint(8, 120), "filter", None))
            evs.sort(key=lambda e: (e[0], e[1]))
            ordenes = []
            if pide:
                k_items = rng.randint(1, 3)
                while len(ordenes) < k_items:
                    p = rng.choices(range(n_platillos), weights=pesos)[0]
                    if p not in ordenes:
                        ordenes.append(p)
            miembros.append(
                {
                    "alias": ALIAS[(v * 3 + m) % len(ALIAS)],
                    "navegador": rng.randrange(len(NAVEGADORES)),
                    "llegada_s": llegada,
                    "eventos": evs,
                    "lotes": lotes_de_la_cola(evs),
                    "menu_seg": menu_seg,
                    "platillo_seg": platillo_seg,
                    "busqueda_seg": busqueda_seg,
                    "pide": ordenes,
                }
            )
        visitas.append(
            {
                "visita": v,
                "mesa_idx": v % nombres_de_mesa,
                "inicio_s": inicio,
                "pide": pide,
                "miembros": miembros,
            }
        )
    return visitas


def ip_de(dia, visita, miembro):
    """IP de documentación (192.0.2.0/24 y 198.51.100.0/24 no existen en la red): una distinta por teléfono y día."""
    h = int(hashlib.sha256(f"{dia}-{visita}-{miembro}".encode()).hexdigest()[:8], 16)
    return f"198.51.{(h >> 8) & 0x63}.{h & 0xFF}"


# ---------------------------------------------------------------------------------------------------- camino real: la API en el mismo proceso
async def servicio_real(base_url_bd, salida):
    """Corre el día 0 contra la API real. Escribe `salida` (JSON) con lo que hizo y lo que costó cada solicitud de analítica."""
    os.environ["DATABASE_URL"] = base_url_bd
    os.environ["ENTORNO"] = "desarrollo"
    sys.path.insert(0, str(RAIZ))
    import asyncpg
    from httpx import ASGITransport, AsyncClient
    from sqlalchemy import event, select

    from app.api.publico import limites
    from app.db import async_session, engine
    from app.db.models import CategoriaMenu as Categoria
    from app.db.models import (
        Comanda,
        Mesa,
        MiembroSesion,
        PersonalRestaurante,
        Platillo,
        Restaurante,
        SesionGrupal,
    )
    from app.main import app
    from app.services import analitica, ciclo
    from app.services import comanda as servicio_comanda
    from app.services.entrada import AutorPersonal
    from app.services.sesion import ESTADOS_VIVOS

    url_cruda = base_url_bd.replace("postgresql+asyncpg://", "postgresql://")
    ctl = await asyncpg.connect(url_cruda)

    contador = {
        "viajes": 0,
        "filas": 0,
        "commits": 0,
        "set_local": 0,
        "lecturas": 0,
        "escrituras": 0,
    }
    activo = {"ambito": None}
    acumulado = {}

    def antes(_c, _cur, statement, parameters, _ctx, executemany):
        if activo["ambito"] is None:
            return
        contador["viajes"] += 1
        sql = statement.lstrip().upper()
        if sql.startswith("SET LOCAL"):
            contador["set_local"] += 1
        elif sql.startswith("SELECT"):
            contador["lecturas"] += 1
        elif sql.startswith("INSERT"):
            contador["escrituras"] += 1
            contador["filas"] += len(parameters) if executemany else 1

    def confirma(_c):
        if activo["ambito"] is not None:
            contador["commits"] += 1

    event.listen(engine.sync_engine, "before_cursor_execute", antes)
    event.listen(engine.sync_engine, "commit", confirma)

    def envolver(nombre):
        original = getattr(analitica, nombre)

        async def envuelta(*a, **k):
            for c in contador:
                contador[c] = 0
            activo["ambito"] = nombre
            try:
                r = await original(*a, **k)
            finally:
                activo["ambito"] = None
            ficha = acumulado.setdefault(nombre, {"solicitudes": 0, **{c: 0 for c in contador}})
            ficha["solicitudes"] += 1
            for c in contador:
                ficha[c] += contador[c]
            return r

        setattr(analitica, nombre, envuelta)

    envolver("registrar_scan")
    envolver("registrar_lote")

    async with async_session() as s:
        rest = (
            await s.execute(select(Restaurante).where(Restaurante.slug == "la-ceiba"))
        ).scalar_one()
        mesas = list(
            (
                await s.scalars(
                    select(Mesa)
                    .where(Mesa.restaurante_id == rest.id, Mesa.activa)
                    .order_by(Mesa.numero)
                )
            ).all()
        )
        platillos = list(
            (
                await s.execute(
                    select(Platillo.id, Platillo.nombre)
                    .join(Categoria, Categoria.id == Platillo.categoria_id)
                    .where(
                        Platillo.restaurante_id == rest.id,
                        Platillo.activo,
                        Platillo.disponible,
                        Categoria.activa,
                    )
                    .order_by(Categoria.orden, Platillo.orden)
                )
            ).all()
        )
        codigos = [m.codigo_publico for m in mesas]
        mesero_id = await s.scalar(
            select(PersonalRestaurante.id)
            .where(
                PersonalRestaurante.restaurante_id == rest.id,
                PersonalRestaurante.activo,
                PersonalRestaurante.rol == "mesero",
            )
            .order_by(PersonalRestaurante.nombre)
            .limit(1)
        )

    async def el_personal_cierra_la_mesa(restaurante_id, personal_id, codigo_mesa):
        """Lo que el mesero hace hoy entre dos visitas (T-3.18: ningún reloj cierra una mesa), con los servicios reales y
        el camino de una mesa que sí pagó: sirve las rondas que quedaron abiertas (`comanda.servir`), cierra la cuenta de
        cada comensal que sigue pidiendo (`ciclo.cerrar_cuentas_de_la_mesa`, sin propina), valida el pago de cada cuenta
        (`ciclo.validar_pago`: con la última la mesa queda «pagada») y toca «mesa limpia» (`ciclo.mesa_limpia`), que
        termina la sesión y libera la mesa para la visita siguiente. Se eligió ése y no `liberar` porque es el recorrido
        de la mesa que paga (AC-29.8, AC-29.9) y deja las marcas del ciclo completas; `liberar` es la salida de la mesa
        que se va sin pagar. Autor: una persona del personal activa del restaurante (la semilla trae tres), sin aparato:
        el aparato (ADR-019) lo comprueba la ruta de `/op`, no estos servicios."""
        autor = AutorPersonal(personal_id=personal_id)
        async with async_session() as s:
            sesion_id = await s.scalar(
                select(SesionGrupal.id)
                .join(Mesa, Mesa.id == SesionGrupal.mesa_id)
                .where(
                    Mesa.codigo_publico == codigo_mesa,
                    SesionGrupal.estado.in_(ESTADOS_VIVOS),
                )
            )
            if sesion_id is None:
                raise RuntimeError(f"la visita no dejó una sesión viva en la mesa {codigo_mesa}")
            comandas = (
                await s.scalars(select(Comanda.id).where(Comanda.sesion_id == sesion_id))
            ).all()
        for comanda_id in comandas:
            async with async_session() as s:
                await servicio_comanda.servir(s, restaurante_id, comanda_id, personal_id)
        async with async_session() as s:
            await ciclo.cerrar_cuentas_de_la_mesa(s, restaurante_id, sesion_id, autor)
        async with async_session() as s:
            miembros = (
                await s.scalars(
                    select(MiembroSesion.id).where(
                        MiembroSesion.sesion_id == sesion_id,
                        MiembroSesion.estado == "cuenta_cerrada",
                    )
                )
            ).all()
        for miembro_id in miembros:
            async with async_session() as s:
                await ciclo.validar_pago(s, restaurante_id, sesion_id, miembro_id, autor)
        async with async_session() as s:
            await ciclo.mesa_limpia(s, restaurante_id, sesion_id, autor)

    visitas = generar_dia(0, len(platillos))
    ahora = datetime.now(UTC)
    peticiones = {"entrar": 0, "eventos": 0, "items": 0, "confirmar": 0}
    fallos = []
    base = "https://carta.test/api/v1/p"
    for vis in visitas:
        clientes = []
        for m, mi in enumerate(vis["miembros"]):
            ip = ip_de(0, vis["visita"], m)
            transporte = ASGITransport(app=app, client=(ip, 40000 + m))
            cli = AsyncClient(
                transport=transporte,
                base_url=base,
                headers={"User-Agent": NAVEGADORES[mi["navegador"]][0]},
            )
            clientes.append(cli)
            limites.scan_por_miembro.vaciar()
            r = await cli.post(
                "/sesion/entrar",
                json={"codigo_mesa": codigos[vis["mesa_idx"]], "alias": mi["alias"]},
            )
            peticiones["entrar"] += 1
            if r.status_code != 200:
                fallos.append(("entrar", r.status_code, r.text[:200]))
        for cli, mi in zip(clientes, vis["miembros"], strict=True):
            limites.eventos_por_token.vaciar()
            limites.por_token.vaciar()
            for lote in mi["lotes"]:
                cuerpo = {"eventos": []}
                for t, tipo, p in lote:
                    e = {
                        "tipo": tipo,
                        "ocurrido_en": (ahora - timedelta(seconds=3600 - t)).isoformat(),
                    }
                    if tipo == "dish_view":
                        e["platillo_id"] = str(platillos[p].id)
                    cuerpo["eventos"].append(e)
                r = await cli.post("/eventos", json=cuerpo)
                peticiones["eventos"] += 1
                if r.status_code != 202:
                    fallos.append(("eventos", r.status_code, r.text[:200]))
        if vis["pide"]:
            for cli, mi in zip(clientes, vis["miembros"], strict=True):
                limites.por_token.vaciar()
                for p in mi["pide"]:
                    r = await cli.post(
                        "/orden/items", json={"platillo_id": str(platillos[p].id), "cantidad": 1}
                    )
                    peticiones["items"] += 1
                    if r.status_code != 201:
                        fallos.append(("items", r.status_code, r.text[:200]))
            for m, cli in enumerate(clientes):
                limites.por_token.vaciar()
                r = await cli.post(
                    "/orden/confirmar",
                    headers={"Idempotency-Key": f"caso-real-{vis['visita']}-{m}"},
                )
                peticiones["confirmar"] += 1
                if r.status_code != 200:
                    fallos.append(("confirmar", r.status_code, r.text[:200]))
        for cli in clientes:
            await cli.aclose()
        await el_personal_cierra_la_mesa(rest.id, mesero_id, codigos[vis["mesa_idx"]])
    await ctl.close()
    await engine.dispose()
    Path(salida).write_text(
        json.dumps(
            {
                "peticiones": peticiones,
                "fallos": fallos,
                "costo_de_la_analitica": acumulado,
                "platillos": [{"id": str(p.id), "nombre": p.nombre} for p in platillos],
                "mesas": [str(m.id) for m in mesas],
                "restaurante": str(rest.id),
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__" and len(sys.argv) > 1 and sys.argv[1] == "--servicio":
    asyncio.run(servicio_real(sys.argv[2], sys.argv[3]))
    sys.exit(0)


# ====================================================================================================================================
# El orquestador: base nueva, camino real, réplicas con identificadores fijos, escalas y trabajo
# ====================================================================================================================================
import asyncpg  # noqa: E402

_espec = importlib.util.spec_from_file_location(
    "entorno", AQUI / "2026-11-21-disco-por-registro-entorno.py"
)
entorno = importlib.util.module_from_spec(_espec)
_espec.loader.exec_module(entorno)

ESPACIO = uuid.UUID("5d1e7c0a-0000-4000-8000-20261206a0a0")
CERO = uuid.UUID(int=0)
DIA0 = date(2026, 12, 6)
INSTANTES = (1, 7, DIAS_MES, DIAS_RETENCION)  # días acumulados en que se mide

FORMAS = (
    "hoy",
    "contar_por_dia",
    "cruda_7_dias_y_conteo",
    "fila_por_visita",
    "fila_por_visita_y_platillo",
)
TABLAS_DE_FORMA = {  # tabla → forma que la usa (la cruda de 7 días usa la misma `ev_hoy`, recortada)
    "hoy": ("ev_hoy",),
    "contar_por_dia": ("evento_dia",),
    "cruda_7_dias_y_conteo": ("ev_hoy", "evento_dia"),
    "fila_por_visita": ("visita_comensal", "filtro_dia"),
    "fila_por_visita_y_platillo": ("visita_comensal", "platillo_dia"),
    "contar_por_dia_con_ids": (
        "evento_dia",
        "lote_reciente",
    ),  # variante de «contar por día» a prueba de reintentos
}
DDL = {
    "ev_hoy": "create table ev_hoy (like evento_analitica including all)",
    "evento_dia": """create table evento_dia (restaurante_id uuid not null, dia date not null, tipo smallint not null, platillo_id uuid not null, n integer not null,
        primary key (restaurante_id, dia, tipo, platillo_id))""",
    "visita_comensal": """create table visita_comensal (restaurante_id uuid not null, dia date not null, miembro_id uuid not null,
        menu_n smallint not null, menu_seg smallint not null, platillo_n smallint not null, platillo_seg smallint not null,
        busqueda_n smallint not null, busqueda_seg smallint not null, primary key (restaurante_id, dia, miembro_id))""",
    "filtro_dia": "create table filtro_dia (restaurante_id uuid not null, dia date not null, n integer not null, primary key (restaurante_id, dia))",
    "lote_reciente": "create table lote_reciente (lote_id uuid primary key, recibido_en timestamptz not null default now())",
    "platillo_dia": """create table platillo_dia (restaurante_id uuid not null, dia date not null, tipo smallint not null, platillo_id uuid not null, n integer not null,
        primary key (restaurante_id, dia, tipo, platillo_id))""",
}


def contrasena():
    if os.environ.get("PGPASSWORD"):
        return os.environ["PGPASSWORD"]
    url = os.environ.get("DATABASE_URL_SYNC") or os.environ.get("DATABASE_URL")
    if not url:
        sys.exit("Defina PGPASSWORD (la contraseña de la base LOCAL) en el entorno.")
    return unquote(urlparse(url.replace("+asyncpg", "").replace("+psycopg", "")).password or "")


async def conectar(base):
    if base != "postgres" and not base.startswith(PREFIJO):
        sys.exit(f"Base {base!r} rechazada: este guion sólo toca bases {PREFIJO}* locales")
    return await asyncpg.connect(
        host="127.0.0.1", port=5432, user="carta", password=CLAVE, database=base
    )


def alinear(x, a=MAXALIGN):
    return (x + a - 1) // a * a


# ------------------------------------------------------------------ medición determinista del espacio
async def bytes_de_tabla(con, tabla):
    """Filas, bytes de las tuplas del montón y bytes de las entradas de las hojas de cada índice (tras VACUUM FULL y REINDEX)."""
    await con.execute(f"vacuum full {tabla}")
    await con.execute(f"reindex table {tabla}")
    filas = await con.fetchval(f"select count(*) from {tabla}")
    bloques = await con.fetchval("select pg_relation_size($1::regclass) / 8192", tabla)
    montón = await con.fetchval(
        f"""select coalesce(sum(((lp_len + 7) / 8) * 8 + 4), 0)::bigint
            from generate_series(0, {bloques} - 1) b, lateral heap_page_items(get_raw_page('{tabla}', b::int)) where lp_flags = 1"""
    )
    indices = {}
    for r in await con.fetch(
        """select c.relname as nombre from pg_index i join pg_class c on c.oid = i.indexrelid
           where i.indrelid = $1::regclass order by 1""",
        tabla,
    ):
        n = await con.fetchval("select pg_relation_size($1::regclass) / 8192", r["nombre"])
        indices[r["nombre"]] = await con.fetchval(
            f"""select coalesce(sum(((i.itemlen + 7) / 8) * 8 + 4), 0)::bigint
                from generate_series(1, {n} - 1) b,
                     lateral bt_page_stats('{r["nombre"]}', b::int) s,
                     lateral bt_page_items('{r["nombre"]}', b::int) i
                where s.btpo_level = 0 and not (s.btpo_next <> 0 and i.itemoffset = 1)"""
        )
    bruta = await con.fetchrow(
        "select pg_relation_size($1::regclass) as monton, pg_indexes_size($1::regclass) as indices, pg_total_relation_size($1::regclass) as total",
        tabla,
    )
    return {
        "filas": filas,
        "bytes_montón": montón,
        "bytes_indices": sum(indices.values()),
        "bytes": montón + sum(indices.values()),
        "indices": indices,
        "_bruta": dict(bruta),
    }


# ------------------------------------------------------------------ las filas de cada forma, a partir del comportamiento
def ids_de(dia, vis, m=None):
    s = uuid.uuid5(ESPACIO, f"s{dia}-{vis['visita']}")
    return (s, None if m is None else uuid.uuid5(ESPACIO, f"m{dia}-{vis['visita']}-{m}"))


def hash_ip(dia, v, m):
    return hashlib.sha256(
        ip_de(dia, v, m).encode()
    ).hexdigest()  # misma estructura de coincidencias que el camino real


def solicitudes_del_dia(dia, platillos, mesas, rest):
    """Todo lo que el servidor ve en un día, en orden de hora: `scan` al entrar, cada lote del teléfono y la fila de la visita al terminar.
    Cada solicitud: dict con `hora` (segundos), `clase` ('scan' | 'lote' | 'fila'), el miembro y, según la clase, sus eventos o su fila."""
    base = datetime(DIA0.year, DIA0.month, DIA0.day, tzinfo=UTC) + timedelta(days=dia)
    out = []
    for vis in generar_dia(dia, len(platillos)):
        sesion, _ = ids_de(dia, vis)
        mesa = mesas[vis["mesa_idx"]]
        for m, mi in enumerate(vis["miembros"]):
            _, miembro = ids_de(dia, vis, m)
            comun = {
                "dia": dia,
                "visita": vis["visita"],
                "restaurante": rest,
                "mesa": mesa,
                "sesion": sesion,
                "miembro": miembro,
                "ip_hash": hash_ip(dia, vis["visita"], m),
                "familia": NAVEGADORES[mi["navegador"]][1],
            }
            h0 = vis["inicio_s"] + mi["llegada_s"]
            out.append(
                {**comun, "hora": h0, "clase": "scan", "ocurrido_en": base + timedelta(seconds=h0)}
            )
            for k_lote, lote in enumerate(mi["lotes"]):
                evs = [
                    (
                        base + timedelta(seconds=vis["inicio_s"] + t),
                        tipo,
                        None if p is None else platillos[p],
                    )
                    for t, tipo, p in lote
                ]
                out.append(
                    {
                        **comun,
                        "hora": vis["inicio_s"] + lote[-1][0] + 0.5,
                        "clase": "lote",
                        "eventos": evs,
                        "lote_id": uuid.uuid5(ESPACIO, f"l{dia}-{vis['visita']}-{m}-{k_lote}"),
                    }
                )
            n_dish = sum(1 for e in mi["eventos"] if e[1] == "dish_view")
            n_busca = sum(1 for e in mi["eventos"] if e[1] == "search")
            n_filtro = sum(1 for e in mi["eventos"] if e[1] == "filter")
            platillos_vistos = [platillos[e[2]] for e in mi["eventos"] if e[1] == "dish_view"]
            out.append(
                {
                    **comun,
                    "hora": vis["inicio_s"] + MINUTOS_POR_VISITA * 60,
                    "clase": "fila",
                    "fecha": base.date(),
                    "visita_fila": (
                        1,
                        mi["menu_seg"],
                        n_dish,
                        mi["platillo_seg"],
                        n_busca,
                        mi["busqueda_seg"],
                    ),
                    "filtros": n_filtro,
                    "platillos_vistos": platillos_vistos,
                }
            )
    out.sort(key=lambda s: (s["hora"], s["clase"], str(s["miembro"])))
    return out


def eventos_de_hoy(sol):
    """Filas de `evento_analitica` que dejan una solicitud `scan` o `lote` (las mismas columnas que escribe el servicio)."""
    comun = (sol["restaurante"], sol["mesa"], sol["sesion"], sol["miembro"])
    if sol["clase"] == "scan":
        return [(*comun, None, "scan", sol["ip_hash"], sol["familia"], sol["ocurrido_en"])]
    return [(*comun, p, tipo, sol["ip_hash"], sol["familia"], t) for t, tipo, p in sol["eventos"]]


COLS_HOY = "restaurante_id, mesa_id, sesion_id, miembro_id, platillo_id, tipo, ip_hash, user_agent_fam, ocurrido_en"


def claves_del_conteo(sol):
    """Cuántas veces suma cada (tipo, platillo) una solicitud de `scan` o `lote`."""
    cuenta = {}
    if sol["clase"] == "scan":
        cuenta[(1, CERO)] = 1
    else:
        for _t, tipo, p in sol["eventos"]:
            k = (CODIGO_TIPO[tipo], CERO if p is None else p)
            cuenta[k] = cuenta.get(k, 0) + 1
    return cuenta


def conteos_del_dia(solicitudes, con_platillo):
    """Contadores del día en el orden en que aparece cada llave. `con_platillo`: sólo dish_view y filter (platillo_dia)."""
    cuenta = {}
    for sol in solicitudes:
        if sol["clase"] == "fila":
            continue
        for k, n in claves_del_conteo(sol).items():
            if con_platillo and k[0] not in (3, 5):
                continue
            cuenta[k] = cuenta.get(k, 0) + n
    return cuenta


# ------------------------------------------------------------------ carga masiva (los días que sólo hacen volumen)
async def cargar_dia(con, dia, formas, platillos, mesas, rest):
    sols = solicitudes_del_dia(dia, platillos, mesas, rest)
    fecha = DIA0 + timedelta(days=dia)
    if "hoy" in formas or "cruda_7_dias_y_conteo" in formas:
        filas = [f for s in sols if s["clase"] != "fila" for f in eventos_de_hoy(s)]
        filas.sort(key=lambda f: f[-1])
        await con.copy_records_to_table(
            "ev_hoy",
            records=[(r, m, s, mi, p, t, ip, ua, ocu) for r, m, s, mi, p, t, ip, ua, ocu in filas],
            columns=[c.strip() for c in COLS_HOY.split(",")],
        )
    if "contar_por_dia" in formas or "cruda_7_dias_y_conteo" in formas:
        cuenta = conteos_del_dia(sols, False)
        await con.copy_records_to_table(
            "evento_dia",
            records=[(rest, fecha, t, p, n) for (t, p), n in cuenta.items()],
            columns=["restaurante_id", "dia", "tipo", "platillo_id", "n"],
        )
    if "fila_por_visita" in formas or "fila_por_visita_y_platillo" in formas:
        filas = [s for s in sols if s["clase"] == "fila"]
        await con.copy_records_to_table(
            "visita_comensal",
            records=[(rest, fecha, s["miembro"], *s["visita_fila"]) for s in filas],
            columns=[
                "restaurante_id",
                "dia",
                "miembro_id",
                "menu_n",
                "menu_seg",
                "platillo_n",
                "platillo_seg",
                "busqueda_n",
                "busqueda_seg",
            ],
        )
        if "fila_por_visita" in formas:
            await con.copy_records_to_table(
                "filtro_dia",
                records=[(rest, fecha, sum(s["filtros"] for s in filas))],
                columns=["restaurante_id", "dia", "n"],
            )
        if "fila_por_visita_y_platillo" in formas:
            cuenta = {}
            for s in filas:
                for p in s["platillos_vistos"]:
                    cuenta[(3, p)] = cuenta.get((3, p), 0) + 1
                if s["filtros"]:
                    cuenta[(5, CERO)] = cuenta.get((5, CERO), 0) + s["filtros"]
            await con.copy_records_to_table(
                "platillo_dia",
                records=[(rest, fecha, t, p, n) for (t, p), n in cuenta.items()],
                columns=["restaurante_id", "dia", "tipo", "platillo_id", "n"],
            )


# ------------------------------------------------------------------ el día en régimen, una transacción por solicitud
class Tx:
    """Cuenta lo que hace una forma en un día: viajes a la base (un `executemany` es un viaje), filas escritas, transacciones y las
    actualizaciones de contadores que dejan una versión vieja."""

    def __init__(self, con):
        self.con = con
        self.viajes = 0
        self.filas = 0
        self.transacciones = 0
        self.actualizadas = 0
        self.insertadas = 0
        self.xids = []
        self.solicitudes = 0

    async def correr(self, solicitud_fn):
        self.solicitudes += 1
        async with self.con.transaction():
            self.xids.append(
                int(await self.con.fetchval("select pg_current_xact_id()::xid::text::bigint"))
            )
            await solicitud_fn(self)
        self.transacciones += 1

    async def set_local(self):
        await self.con.execute("set local lock_timeout = '1s'")
        await self.con.execute("set local statement_timeout = '1500ms'")
        self.viajes += 2

    async def leer(self, sql, *args):
        self.viajes += 1
        return await self.con.fetch(sql, *args)

    async def insertar_varias(self, sql, filas):
        self.viajes += 1
        self.filas += len(filas)
        await self.con.executemany(sql, filas)

    async def insertar(self, sql, *args):
        self.viajes += 1
        self.filas += 1
        await self.con.execute(sql, *args)

    async def contar(self, tabla, filas):
        """Un solo INSERT … ON CONFLICT DO UPDATE con todas las llaves de la solicitud (ya sumadas). Cuenta cuántas llaves eran nuevas."""
        self.viajes += 1
        valores = ", ".join(
            f"(${i * 5 + 1}, ${i * 5 + 2}, ${i * 5 + 3}, ${i * 5 + 4}, ${i * 5 + 5})"
            for i in range(len(filas))
        )
        plano = [x for f in filas for x in f]
        r = await self.con.fetch(
            f"""insert into {tabla} (restaurante_id, dia, tipo, platillo_id, n) values {valores}
                on conflict (restaurante_id, dia, tipo, platillo_id) do update set n = {tabla}.n + excluded.n
                returning (xmax = 0) as nueva""",
            *plano,
        )
        self.filas += len(r)
        self.insertadas += sum(1 for x in r if x["nueva"])
        self.actualizadas += sum(1 for x in r if not x["nueva"])


SQL_MESA = "select mesa_id from sesion_grupal where id = $1 and restaurante_id = $2"
SQL_PLATILLOS = "select id from platillo where restaurante_id = $1 and id = any($2::uuid[])"
SQL_HOY = f"insert into ev_hoy ({COLS_HOY}) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)"


async def dia_en_regimen(con, forma, dia, platillos, mesas, rest, sesiones_reales):
    """Escribe el día `dia` con la forma `forma` como lo haría el servicio y devuelve lo que costó. Antes hace CHECKPOINT: el WAL se mide
    sin imágenes de página completa, así que la hora del checkpoint no cambia nada."""
    sols = solicitudes_del_dia(dia, platillos, mesas, rest)
    fecha = DIA0 + timedelta(days=dia)
    # `sesion_grupal` de la réplica no existe: la consulta de la mesa se hace contra la tabla real con la sesión real más cercana
    # (el costo de esa lectura no depende de qué sesión sea). `sesiones_reales` = [(id, restaurante)].
    sesion_real = sesiones_reales[0]
    tx = Tx(con)
    por_clase = {
        "scan": {"viajes": 0, "filas": 0, "n": 0},
        "lote": {"viajes": 0, "filas": 0, "n": 0},
        "fila": {"viajes": 0, "filas": 0, "n": 0},
    }
    await con.execute("checkpoint")
    lsn0 = await con.fetchval("select pg_current_wal_insert_lsn()::text")
    for sol in sols:
        v0, f0 = tx.viajes, tx.filas
        clase = sol["clase"]
        escribe_hoy = forma in ("hoy", "cruda_7_dias_y_conteo")
        cuenta_dia = forma in ("contar_por_dia", "cruda_7_dias_y_conteo", "contar_por_dia_con_ids")
        if clase == "fila" and forma not in ("fila_por_visita", "fila_por_visita_y_platillo"):
            continue
        if clase != "fila" and forma in ("fila_por_visita", "fila_por_visita_y_platillo"):
            continue  # el teléfono no manda lotes ni el servidor escribe `scan`: la fila trae todo

        async def una(t, sol=sol, clase=clase, escribe_hoy=escribe_hoy, cuenta_dia=cuenta_dia):
            await t.set_local()
            if clase == "scan":
                if escribe_hoy:
                    await t.insertar(SQL_HOY, *eventos_de_hoy(sol)[0])
                if cuenta_dia:
                    await t.contar(
                        "evento_dia",
                        [(rest, fecha, k[0], k[1], n) for k, n in claves_del_conteo(sol).items()],
                    )
            elif clase == "lote":
                await t.leer(SQL_MESA, *sesion_real)
                pedidos = [p for _t, tp, p in sol["eventos"] if tp == "dish_view"]
                if pedidos:
                    await t.leer(SQL_PLATILLOS, rest, pedidos)
                if escribe_hoy:
                    await t.insertar_varias(SQL_HOY, eventos_de_hoy(sol))
                if forma == "contar_por_dia_con_ids":
                    # el teléfono manda un identificador por lote: si ya estaba, el lote es un reintento y no se suma otra vez
                    t.viajes += 1
                    t.filas += 1
                    await t.con.fetch(
                        "insert into lote_reciente (lote_id) values ($1) on conflict do nothing returning lote_id",
                        sol["lote_id"],
                    )
                if cuenta_dia:
                    await t.contar(
                        "evento_dia",
                        [(rest, fecha, k[0], k[1], n) for k, n in claves_del_conteo(sol).items()],
                    )
            else:  # fila de la visita
                await t.leer(SQL_MESA, *sesion_real)
                await t.insertar(
                    """insert into visita_comensal (restaurante_id, dia, miembro_id, menu_n, menu_seg, platillo_n, platillo_seg, busqueda_n, busqueda_seg)
                       values ($1, $2, $3, $4, $5, $6, $7, $8, $9) on conflict do nothing""",
                    rest,
                    sol["fecha"],
                    sol["miembro"],
                    *sol["visita_fila"],
                )
                if forma == "fila_por_visita":
                    if sol["filtros"]:
                        await _filtro(t, rest, fecha, sol["filtros"])
                else:
                    cuenta = {}
                    for p in sol["platillos_vistos"]:
                        cuenta[(3, p)] = cuenta.get((3, p), 0) + 1
                    if sol["filtros"]:
                        cuenta[(5, CERO)] = sol["filtros"]
                    if cuenta:
                        if sol["platillos_vistos"]:
                            await t.leer(SQL_PLATILLOS, rest, sol["platillos_vistos"])
                        await t.contar(
                            "platillo_dia",
                            [(rest, fecha, k[0], k[1], n) for k, n in cuenta.items()],
                        )

        await tx.correr(una)
        por_clase[clase]["viajes"] += tx.viajes - v0
        por_clase[clase]["filas"] += tx.filas - f0
        por_clase[clase]["n"] += 1
    lsn1 = await con.fetchval("select pg_current_wal_flush_lsn()::text")
    wal = await con.fetchrow(
        """select count(*) as registros, coalesce(sum(record_length - fpi_length), 0)::bigint as bytes
           from pg_get_wal_records_info($1::text::pg_lsn, $2::text::pg_lsn) where xid::text::bigint = any($3::bigint[])""",
        lsn0,
        lsn1,
        tx.xids,
    )
    return {
        "solicitudes": tx.solicitudes,
        "transacciones": tx.transacciones,
        "viajes": tx.viajes,
        "filas_escritas": tx.filas,
        "contadores_nuevos": tx.insertadas,
        "contadores_actualizados": tx.actualizadas,
        "wal_registros": wal["registros"],
        "wal_bytes": wal["bytes"],
        "por_clase": por_clase,
    }


async def _filtro(t, rest, fecha, n):
    t.viajes += 1
    r = await t.con.fetch(
        """insert into filtro_dia (restaurante_id, dia, n) values ($1, $2, $3)
           on conflict (restaurante_id, dia) do update set n = filtro_dia.n + excluded.n returning (xmax = 0) as nueva""",
        rest,
        fecha,
        n,
    )
    t.filas += 1
    t.insertadas += sum(1 for x in r if x["nueva"])
    t.actualizadas += sum(1 for x in r if not x["nueva"])


# ------------------------------------------------------------------ las preguntas, contestadas con SQL contra las tablas de cada forma
SQL_PREGUNTAS = {
    "platillos_mas_vistos": {
        "hoy": "select platillo_id, count(*) from ev_hoy where tipo = 'dish_view' and ocurrido_en::date = $1 group by 1",
        "contar_por_dia": "select platillo_id, n from evento_dia where tipo = 3 and dia = $1",
        "fila_por_visita_y_platillo": "select platillo_id, n from platillo_dia where tipo = 3 and dia = $1",
    },
    "mesas_que_escanean": {
        "hoy": "select count(distinct sesion_id) from ev_hoy where tipo = 'scan' and ocurrido_en::date = $1"
    },
    "comensales_que_escanean": {
        "hoy": "select count(distinct miembro_id) from ev_hoy where tipo = 'scan' and ocurrido_en::date = $1",
        "contar_por_dia": "select coalesce(sum(n), 0) from evento_dia where tipo = 1 and dia = $1",
        "fila_por_visita": "select count(*) from visita_comensal where dia = $1",
    },
    "comensales_que_buscan": {
        "hoy": "select count(distinct miembro_id) from ev_hoy where tipo = 'search' and ocurrido_en::date = $1",
        "contar_por_dia": "select coalesce(sum(n), 0) from evento_dia where tipo = 4 and dia = $1",
        "fila_por_visita": "select count(*) from visita_comensal where dia = $1 and busqueda_n > 0",
    },
    "veces_que_se_usaron_filtros": {
        "hoy": "select count(*) from ev_hoy where tipo = 'filter' and ocurrido_en::date = $1",
        "contar_por_dia": "select coalesce(sum(n), 0) from evento_dia where tipo = 5 and dia = $1",
        "fila_por_visita": "select coalesce(sum(n), 0) from filtro_dia where dia = $1",
        "fila_por_visita_y_platillo": "select coalesce(sum(n), 0) from platillo_dia where tipo = 5 and dia = $1",
    },
    "platillos_vistos_por_comensal": {
        "hoy": "select count(*) filter (where tipo = 'dish_view')::float8 / count(distinct miembro_id) from ev_hoy where ocurrido_en::date = $1",
        "contar_por_dia": "select (select sum(n) from evento_dia where tipo = 3 and dia = $1)::float8 / (select sum(n) from evento_dia where tipo = 1 and dia = $1)",
        "fila_por_visita": "select avg(platillo_n)::float8 from visita_comensal where dia = $1",
    },
    "hora_de_mas_escaneos": {
        "hoy": "select extract(hour from ocurrido_en)::int as hora, count(*) from ev_hoy where tipo = 'scan' and ocurrido_en::date = $1 group by 1",
    },
    "segundos_en_el_menu": {
        "fila_por_visita": "select avg(menu_seg)::float8 from visita_comensal where dia = $1"
    },
    "navegadores": {
        "hoy": "select user_agent_fam, count(*) from ev_hoy where tipo = 'scan' and ocurrido_en::date = $1 group by 1"
    },
    "comensales_que_miran_un_platillo": {
        "hoy": "select count(distinct miembro_id) from ev_hoy where tipo = 'dish_view' and ocurrido_en::date = $1",
        "fila_por_visita": "select count(*) from visita_comensal where dia = $1 and platillo_n > 0",
    },
    "comensales_que_miran_y_piden": {
        "hoy": """select count(distinct e.miembro_id) from ev_hoy e where e.tipo = 'dish_view' and e.ocurrido_en::date = $1
                  and exists (select 1 from mapa_ids k join orden_personal o on o.miembro_id = k.real join item_orden i on i.orden_id = o.id
                              where k.clase = 'miembro' and k.determinista = e.miembro_id)""",
        "fila_por_visita": """select count(*) from visita_comensal v where v.dia = $1 and v.platillo_n > 0
                  and exists (select 1 from mapa_ids k join orden_personal o on o.miembro_id = k.real join item_orden i on i.orden_id = o.id
                              where k.clase = 'miembro' and k.determinista = v.miembro_id)""",
    },
}
# Formas que contestan igual que otra porque guardan lo mismo para esa pregunta
IGUAL_A = {"cruda_7_dias_y_conteo": "hoy", "fila_por_visita_y_platillo": "fila_por_visita"}


async def contestar(con, nombre_de, idx_de):
    """Corre cada pregunta contra cada forma que pueda contestarla (día 0). Devuelve {pregunta: {forma: valor | None}}."""
    out = {}
    for q, por_forma in SQL_PREGUNTAS.items():
        out[q] = {}
        for forma in FORMAS:
            sql = por_forma.get(forma)
            if sql is None and forma in IGUAL_A:
                sql = por_forma.get(IGUAL_A[forma])
            if sql is None:
                out[q][forma] = None
                continue
            filas = await con.fetch(sql, DIA0)
            if q == "platillos_mas_vistos":
                v = sorted(
                    ((nombre_de[r[0]], int(r[1]), idx_de[r[0]]) for r in filas),
                    key=lambda x: (-x[1], x[2]),
                )[:3]
                out[q][forma] = [{"nombre": n, "veces": c} for n, c, _ in v]
            elif q == "hora_de_mas_escaneos":
                hora, n = sorted(((r[0], int(r[1])) for r in filas), key=lambda x: (-x[1], x[0]))[0]
                out[q][forma] = {"hora": hora, "escaneos": n}
            elif q == "navegadores":
                out[q][forma] = [
                    {"familia": f, "escaneos": int(c)}
                    for f, c in sorted(((r[0], r[1]) for r in filas), key=lambda x: (-x[1], x[0]))
                ]
            else:
                x = filas[0][0]
                out[q][forma] = float(x) if isinstance(x, float) else int(x)
    return out


def leer_retencion():
    """03 §7: meses de `evento_analitica` y de sesiones, órdenes y comandas, leídos del documento."""
    texto = (RAIZ / "docs/plan/03_Datos_v1.md").read_text()
    ana = re.search(r"\|\s*`evento_analitica`\s*\|\s*(\d+) meses\s*\|\s*([^|]+)\|", texto)
    ses = re.search(r"\|\s*sesiones, órdenes, comandas\s*\|\s*(\d+) meses", texto)
    if not (ana and ses):
        sys.exit("No se encontró la retención de 03 §7")
    return {
        "analitica_meses": int(ana.group(1)),
        "analitica_accion": ana.group(2).strip(),
        "sesiones_meses": int(ses.group(1)),
    }


def leer_tipos_de_evento():
    """Los 14 tipos de 01 §7 (en el orden del documento)."""
    texto = (RAIZ / "docs/plan/01_Alcance_v1.md").read_text()
    bloque = texto.split("## 7. Eventos de analítica de la v1")[1].split("## 8.")[0]
    return re.findall(r"`([a-z_]+)`", bloque.split("Sin `model_view`")[0])


def bytes_publicos(m):
    return {k: v for k, v in m.items() if not k.startswith("_")}


async def main():
    entorno.entorno_de_la_app(
        os.environ, ""
    )  # aborta antes de crear nada si hay R2_* o CLOUDFLARE_* definidas
    # ---------------------------------------------------------------------------------------------- base nueva
    pg = await conectar("postgres")
    n = 1
    while await pg.fetchval("select 1 from pg_database where datname = $1", f"{PREFIJO}{n}"):
        n += 1
    BASE = f"{PREFIJO}{n}"
    await pg.execute(f"create database {BASE}")
    await pg.close()
    url = entorno.url_de_la_base(CLAVE, BASE)
    entorno_app = entorno.entorno_de_la_app(os.environ, url)
    for cmd in (
        ["uv", "run", "alembic", "upgrade", "head"],
        ["uv", "run", "python", "scripts/seed.py"],
    ):
        r = subprocess.run(cmd, cwd=RAIZ, env=entorno_app, capture_output=True, text=True)
        if r.returncode:
            sys.exit(
                f"{' '.join(cmd)} falló con código {r.returncode}"
            )  # sin la salida: el seed imprime el PIN de desarrollo
    con = await conectar(BASE)
    for ext in ("pageinspect", "pg_walinspect"):
        await con.execute(f"create extension if not exists {ext}")
    cabeza = await con.fetchval("select version_num from alembic_version")
    version_pg = await con.fetchval("show server_version")
    for (t,) in await con.fetch("select tablename from pg_tables where schemaname = 'public'"):
        await con.execute(f'alter table "{t}" set (autovacuum_enabled = false)')

    # ---------------------------------------------------------------------------------------------- camino real
    tmp = Path(os.environ.get("TMPDIR", "/tmp")) / f"{BASE}-servicio.json"
    r = subprocess.run(
        [sys.executable, str(Path(__file__).resolve()), "--servicio", url, str(tmp)],
        cwd=RAIZ,
        env=entorno_app,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    if r.returncode or not tmp.exists():
        sys.exit(f"El camino real falló con código {r.returncode}")
    real = json.loads(tmp.read_text())
    tmp.unlink()
    if real["fallos"]:
        sys.exit(f"El camino real tuvo respuestas inesperadas: {real['fallos'][:3]}")
    REST_REAL = uuid.UUID(real["restaurante"])
    MESAS_REAL = [uuid.UUID(m) for m in real["mesas"]]
    PLATILLOS_REAL = [uuid.UUID(p["id"]) for p in real["platillos"]]
    # La réplica usa identificadores fijos (uuid5) para todo, también el día 0: los de la base real son al azar y cambiarían el orden de
    # las llaves en los índices, y con él el WAL. `mapa_ids` los une para comparar con lo que escribió la API y con la operación.
    REST = uuid.uuid5(ESPACIO, "restaurante")
    MESAS = [uuid.uuid5(ESPACIO, f"mesa{i}") for i in range(len(MESAS_REAL))]
    PLATILLOS = [uuid.uuid5(ESPACIO, f"platillo{i}") for i in range(len(PLATILLOS_REAL))]
    NOMBRES = {PLATILLOS[i]: p["nombre"] for i, p in enumerate(real["platillos"])}
    IDX = {p: i for i, p in enumerate(PLATILLOS)}

    scans = await con.fetch(
        "select sesion_id, miembro_id from evento_analitica where tipo = 'scan' order by id"
    )
    visitas0 = generar_dia(0, len(PLATILLOS))
    esperados = [(v["visita"], m) for v in visitas0 for m in range(len(v["miembros"]))]
    if len(scans) != len(esperados):
        sys.exit(f"El camino real dejó {len(scans)} scans y se esperaban {len(esperados)}")
    REALES = {k: (s["sesion_id"], s["miembro_id"]) for k, s in zip(esperados, scans, strict=True)}
    await con.execute(
        "create table mapa_ids (clase text not null, determinista uuid not null, real uuid not null)"
    )
    mapa = [("restaurante", REST, REST_REAL)]
    mapa += [("mesa", d, r) for d, r in zip(MESAS, MESAS_REAL, strict=True)]
    mapa += [("platillo", d, r) for d, r in zip(PLATILLOS, PLATILLOS_REAL, strict=True)]
    for (v, m), (s_real, m_real) in REALES.items():
        if m == 0:
            mapa.append(("sesion", uuid.uuid5(ESPACIO, f"s0-{v}"), s_real))
        mapa.append(("miembro", uuid.uuid5(ESPACIO, f"m0-{v}-{m}"), m_real))
    await con.executemany("insert into mapa_ids values ($1, $2, $3)", mapa)

    # ---------------------------------------------------------------------------------------------- lo real, medido
    tipos_reales = {
        r["tipo"]: r["n"]
        for r in await con.fetch(
            "select tipo, count(*) as n from evento_analitica group by 1 order by 1"
        )
    }
    hoy_real = await bytes_de_tabla(con, "evento_analitica")
    operacion = {}
    for tabla in (
        "sesion_grupal",
        "miembro_sesion",
        "orden_personal",
        "item_orden",
        "reparto_cargo",
        "comanda",
        "comanda_orden",
        "llamada_mesero",
        "marca_ciclo",  # las marcas del ciclo completo (entrada, comanda, cuentas, pagos, mesa pagada y limpia), que el guion recorre con el personal (T-3.8)
    ):
        if await con.fetchval(f"select count(*) from {tabla}"):
            operacion[tabla] = await bytes_de_tabla(con, tabla)
    # `clave_idempotencia` (la guarda confirmar y llamar al mesero) se purga a las 24 h: pesa un día, no crece con los meses
    idempotencia = await bytes_de_tabla(con, "clave_idempotencia")
    marca_ciclo_filas = await con.fetchval("select count(*) from marca_ciclo")
    metricas = dict(
        await con.fetchrow(
            """select (select count(*) from sesion_grupal) as sesiones,
                      (select count(*) from miembro_sesion) as comensales,
                      (select count(distinct sesion_id) from comanda) as sesiones_con_comanda,
                      (select count(*) from comanda) as comandas,
                      (select coalesce(sum(total_estimado), 0)::float8 from comanda) as total_de_comandas,
                      (select count(*) from orden_personal o where exists (select 1 from item_orden i where i.orden_id = o.id)) as ordenes_con_platillos"""
        )
    )
    muestra_real = [
        dict(r)
        for r in await con.fetch(
            """select e.id, e.tipo, m.numero as mesa, e.sesion_id, e.miembro_id, p.nombre as platillo, e.user_agent_fam as navegador,
                      length(e.ip_hash) as largo_ip_hash, e.propiedades::text as propiedades
               from evento_analitica e join mesa m on m.id = e.mesa_id left join platillo p on p.id = e.platillo_id
               where e.sesion_id = $1 order by e.id""",
            REALES[(0, 0)][0],
        )
    ]
    {
        r["id"]: r["alias"]
        for r in await con.fetch(
            "select id, alias from miembro_sesion where sesion_id = $1 order by id",
            REALES[(0, 0)][0],
        )
    }
    orden_miembros = [REALES[(0, m)][1] for m in range(len(visitas0[0]["miembros"]))]
    etiqueta_miembro = {mid: f"comensal {i + 1}" for i, mid in enumerate(orden_miembros)}
    for f in muestra_real:
        f["comensal"] = etiqueta_miembro[f.pop("miembro_id")]
        f["sesion"] = "visita 1"
        f.pop("sesion_id")

    metricas["tasa_de_orden"] = metricas["sesiones_con_comanda"] / metricas["sesiones"]
    metricas["ticket_por_mesa"] = metricas["total_de_comandas"] / metricas["sesiones_con_comanda"]

    # ---------------------------------------------------------------------------------------------- tablas de las formas y carga por días
    for ddl in DDL.values():
        await con.execute(ddl)
    for t in DDL:
        await con.execute(f"alter table {t} set (autovacuum_enabled = false)")
    cumple_replica = None
    snapshots, brutas, regimen, preguntas = {}, {}, {}, None
    for dia in range(DIAS_RETENCION):
        if dia == DIA_EN_REGIMEN:
            # el día en régimen se escribe una transacción por solicitud, sobre una copia de lo ya cargado (días 0 a 28), una forma a la vez
            sesion_real = (
                await con.fetchval(
                    "select id from public.sesion_grupal order by inicio, id limit 1"
                ),
                REST_REAL,
            )
            for forma in (*FORMAS, "contar_por_dia_con_ids"):
                for vuelta in (
                    1,
                    2,
                ):  # dos veces sobre copias iguales: la bitácora varía un poco entre ellas
                    esquema = f"ensayo_{forma}_{vuelta}"
                    await con.execute(f"create schema {esquema}")
                    for t in TABLAS_DE_FORMA[forma]:
                        await con.execute(
                            f"create table {esquema}.{t} (like public.{t} including all)"
                        )
                        await con.execute(f"insert into {esquema}.{t} select * from public.{t}")
                    await con.execute(f"set search_path to {esquema}, public")
                    r = await dia_en_regimen(con, forma, dia, PLATILLOS, MESAS, REST, [sesion_real])
                    await con.execute("set search_path to public")
                    if vuelta == 1:
                        regimen[forma] = r
                    else:
                        regimen[forma]["wal_bytes_repeticion"] = r["wal_bytes"]
                        regimen[forma]["wal_variacion"] = (
                            abs(r["wal_bytes"] - regimen[forma]["wal_bytes"])
                            / regimen[forma]["wal_bytes"]
                        )
                        if regimen[forma]["wal_variacion"] >= TOLERANCIA_WAL or any(
                            r[k] != regimen[forma][k]
                            for k in ("viajes", "filas_escritas", "transacciones")
                        ):
                            sys.exit(
                                f"{forma}: las dos repeticiones del día en régimen difieren más de lo esperado"
                            )
        await cargar_dia(con, dia, FORMAS, PLATILLOS, MESAS, REST)
        cargados = dia + 1
        if dia == 0:
            ids_lote = [
                s["lote_id"]
                for s in solicitudes_del_dia(0, PLATILLOS, MESAS, REST)
                if s["clase"] == "lote"
            ]
            await con.executemany(
                "insert into lote_reciente (lote_id) values ($1)", [(x,) for x in ids_lote]
            )
        if cargados == 1:
            # la réplica de «hoy» debe ser lo que escribió la API: mismas filas por tipo, mismo tamaño de tupla y mismas llaves
            replica = {
                r["tipo"]: r["n"]
                for r in await con.fetch(
                    "select tipo, count(*) as n from ev_hoy group by 1 order by 1"
                )
            }
            columnas = """s.determinista as s, m.determinista as m, p.determinista as p, e.tipo, me.determinista as mesa, re.determinista as rest,
                          e.user_agent_fam as nav, length(e.ip_hash) as largo, e.propiedades::text as prop"""
            reales = f"""select {columnas}
                          from evento_analitica e
                          join mapa_ids s on s.clase = 'sesion' and s.real = e.sesion_id
                          join mapa_ids m on m.clase = 'miembro' and m.real = e.miembro_id
                          join mapa_ids me on me.clase = 'mesa' and me.real = e.mesa_id
                          join mapa_ids re on re.clase = 'restaurante' and re.real = e.restaurante_id
                          left join mapa_ids p on p.clase = 'platillo' and p.real = e.platillo_id"""
            replica_sql = """select sesion_id, miembro_id, platillo_id, tipo, mesa_id, restaurante_id, user_agent_fam, length(ip_hash), propiedades::text from ev_hoy"""
            iguales = await con.fetchval(
                f"""select count(*) = 0 from (({reales} except all {replica_sql}) union all ({replica_sql} except all {reales})) d"""
            )
            ips_real = await con.fetchval("select count(distinct ip_hash) from evento_analitica")
            ips_replica = await con.fetchval("select count(distinct ip_hash) from ev_hoy")
            rep = await bytes_de_tabla(con, "ev_hoy")
            cumple_replica = {
                "filas_reales": hoy_real["filas"],
                "filas_replica": rep["filas"],
                "bytes_montón_real": hoy_real["bytes_montón"],
                "bytes_montón_replica": rep["bytes_montón"],
                "mismos_tipos": replica == tipos_reales,
                "mismas_llaves": bool(iguales),
                "ips_distintas_real": ips_real,
                "ips_distintas_replica": ips_replica,
                "columnas_comparadas": [
                    "visita",
                    "comensal",
                    "platillo",
                    "qué hizo",
                    "mesa",
                    "restaurante",
                    "navegador",
                    "largo de la huella de red",
                    "propiedades",
                    "cuántas huellas de red distintas hay",
                ],
            }
            if not (
                cumple_replica["filas_reales"] == cumple_replica["filas_replica"]
                and cumple_replica["bytes_montón_real"] == cumple_replica["bytes_montón_replica"]
                and cumple_replica["mismos_tipos"]
                and cumple_replica["mismas_llaves"]
                and ips_real == ips_replica
            ):
                sys.exit(
                    f"La réplica de «hoy» no coincide con lo que escribió la API: {cumple_replica}"
                )
            preguntas = await contestar(con, NOMBRES, IDX)
        if cargados in INSTANTES:
            medidas = {t: await bytes_de_tabla(con, t) for t in DDL}
            snapshots[cargados] = {t: bytes_publicos(m) for t, m in medidas.items()}
            brutas[cargados] = {t: m["_bruta"] for t, m in medidas.items()}

    # ---------------------------------------------------------------------------------------------- armado de los escenarios
    visitas = VISITAS_DIA
    comensales = metricas["comensales"]

    def medida(forma, instante):
        partes = {}
        for t in TABLAS_DE_FORMA[forma]:
            dias = (
                min(instante, 7)
                if (forma == "cruda_7_dias_y_conteo" and t == "ev_hoy")
                else instante
            )
            partes[t] = snapshots[dias][t]
        return {
            "filas": sum(p["filas"] for p in partes.values()),
            "bytes": sum(p["bytes"] for p in partes.values()),
            "por_tabla": partes,
        }

    escenarios = {}
    for forma in FORMAS:
        por_instante = {str(i): medida(forma, i) for i in (1, DIAS_MES, DIAS_RETENCION)}
        escenarios[forma] = {
            "por_instante": por_instante,
            "bytes_por_visita": por_instante["1"]["bytes"] / visitas,
            "bytes_por_comensal": por_instante["1"]["bytes"] / comensales,
            "filas_por_visita": por_instante["1"]["filas"] / visitas,
            "frente_a_hoy": {
                i: por_instante[i]["bytes"] / medida("hoy", int(i))["bytes"] - 1
                for i in por_instante
            },
        }
    trabajo = {}
    for forma, x in regimen.items():
        hoy_r = regimen["hoy"]
        trabajo[forma] = {
            "viajes_frente_a_hoy": x["viajes"] / hoy_r["viajes"] - 1,
            "wal_frente_a_hoy": x["wal_bytes"] / hoy_r["wal_bytes"] - 1,
            "filas_frente_a_hoy": x["filas_escritas"] / hoy_r["filas_escritas"] - 1,
            **x,
            "viajes_por_visita": x["viajes"] / visitas,
            "filas_por_visita": x["filas_escritas"] / visitas,
            "transacciones_por_visita": x["transacciones"] / visitas,
            "wal_bytes_por_visita": x["wal_bytes"] / visitas,
            "wal_bytes_por_mes": x["wal_bytes"] * DIAS_MES,
        }
    real_costo = real["costo_de_la_analitica"]
    scan_real = real_costo["registrar_scan"]
    if scan_real["viajes"] != 3 * scan_real["solicitudes"]:
        sys.exit(f"El scan real no costó 3 viajes por solicitud: {scan_real}")

    # operación: lo que dejan los mismos comensales en las tablas que no cambian (un día medido; mes y años son múltiplos)
    op_dia = sum(t["bytes"] for t in operacion.values())
    idem_dia = idempotencia["bytes"]

    capacidad_in = {
        "operacion_mb_mes": op_dia * DIAS_MES / 1e6,
        "idempotencia_mb": idem_dia / 1e6,
        "meses_sesiones": leer_retencion()["sesiones_meses"],
        "meses_analitica": leer_retencion()["analitica_meses"],
        "formas": {
            f: {
                "mb_13_meses": escenarios[f]["por_instante"][str(DIAS_RETENCION)]["bytes"] / 1e6,
                "mb_1_mes": escenarios[f]["por_instante"][str(DIAS_MES)]["bytes"] / 1e6,
            }
            for f in FORMAS
        },
    }
    cd_hoy = snapshots[1]["evento_dia"]
    capacidad_in["contar_por_dia"] = {
        "bytes_por_fila": cd_hoy["bytes"] / cd_hoy["filas"],
        "vistas_de_platillo_al_dia": tipos_reales["dish_view"],
        "tipos_sin_platillo": 4,  # scan, menu_view, search y filter
    }
    capacidad_in["dias_mes"] = DIAS_MES
    capacidad_in["dias_13_meses"] = DIAS_RETENCION
    cap = subprocess.run(
        ["node", str(AQUI / "2026-12-06-analitica-caso-real-capacidad.mjs")],
        input=json.dumps(capacidad_in),
        capture_output=True,
        text=True,
        cwd=RAIZ,
    )
    if cap.returncode:
        sys.exit(f"El modelo de capacidad falló: {cap.stderr[-400:]}")
    capacidad = json.loads(cap.stdout)

    # las mismas visitas (la primera) en la forma de cada propuesta, con lo que pesa en promedio una fila de cada tabla (día 1)
    sols0 = [s for s in solicitudes_del_dia(0, PLATILLOS, MESAS, REST) if s["visita"] == 0]
    nombre_de = {p: NOMBRES[p] for p in PLATILLOS}
    etiqueta = {
        s["miembro"]: f"comensal {i + 1}"
        for i, s in enumerate(x for x in sols0 if x["clase"] == "scan")
    }
    pro_fila = {
        t: snapshots[1][t]["bytes"] / snapshots[1][t]["filas"]
        for t in DDL
        if snapshots[1][t]["filas"]
    }
    visita1 = [s for s in sols0 if s["clase"] != "fila"]
    cuenta1 = {}
    for s in visita1:
        for k, n in claves_del_conteo(s).items():
            cuenta1[k] = cuenta1.get(k, 0) + n
    muestra_formas = {
        "contar_por_dia": [
            {"tipo": TIPO_DE[k[0]], "platillo": None if k[1] == CERO else nombre_de[k[1]], "n": n}
            for k, n in sorted(cuenta1.items(), key=lambda kv: (kv[0][0], IDX.get(kv[0][1], -1)))
        ],
        "fila_por_visita": [
            {
                "comensal": etiqueta[s["miembro"]],
                **dict(zip(CAMPOS_FILA, s["visita_fila"], strict=True)),
            }
            for s in sorted(
                (x for x in sols0 if x["clase"] == "fila"), key=lambda x: etiqueta[x["miembro"]]
            )
        ],
        "filtros_de_la_visita": sum(s["filtros"] for s in sols0 if s["clase"] == "fila"),
        "platillo_dia": [
            {"tipo": TIPO_DE[k[0]], "platillo": None if k[1] == CERO else nombre_de[k[1]], "n": n}
            for k, n in sorted(
                ((k, n) for k, n in cuenta1.items() if k[0] in (3, 5)),
                key=lambda kv: (kv[0][0], IDX.get(kv[0][1], -1)),
            )
        ],
        "bytes_por_fila": pro_fila,
    }
    comparacion_previa = json.loads((AQUI / "2026-11-21-disco-por-registro.json").read_text())[
        "comparacion"
    ]
    lotes_real = real_costo["registrar_lote"]
    por_visita_real = {
        "solicitudes_de_analitica": (scan_real["solicitudes"] + lotes_real["solicitudes"])
        / visitas,
        "viajes": (scan_real["viajes"] + lotes_real["viajes"]) / visitas,
        "filas_escritas": (scan_real["filas"] + lotes_real["filas"]) / visitas,
        "transacciones": (scan_real["commits"] + lotes_real["commits"]) / visitas,
        "eventos_por_lote": lotes_real["filas"] / lotes_real["solicitudes"],
        "eventos_por_comensal": hoy_real["filas"] / comensales,
        "eventos_por_visita": hoy_real["filas"] / visitas,
    }

    # lo que hace el código de hoy con la tabla (comprobado leyendo `app/`, no de memoria)
    codigo = {
        "archivos_que_nombran_la_tabla": [],
        "borra_filas": False,
        "lee_filas": False,
        "endpoint_de_metricas": False,
    }
    for f in sorted((RAIZ / "app").rglob("*.py")):
        texto = f.read_text()
        rel = str(f.relative_to(RAIZ))
        if re.search(r"EventoAnalitica|evento_analitica", texto) and rel not in (
            "app/db/models.py",
            "app/db/__init__.py",
        ):
            codigo["archivos_que_nombran_la_tabla"].append(rel)
        if re.search(r"delete\(\s*EventoAnalitica|DELETE FROM evento_analitica", texto, re.I):
            codigo["borra_filas"] = True
        if re.search(r"select\([^)]*EventoAnalitica", texto) and rel != "app/services/analitica.py":
            codigo["lee_filas"] = True
        if re.search(r"m[eé]tricas?", rel + texto[:0]) or re.search(
            r"/metricas|def metricas", texto
        ):
            codigo["endpoint_de_metricas"] = True
    tipos_telefono = re.findall(
        r"'([a-z_]+)'",
        re.search(
            r"type TipoEvento =([^;]+);",
            (RAIZ / "frontend/src/comensal/analitica/cola.ts").read_text(),
        ).group(1),
    )
    codigo["tipos_que_manda_el_telefono"] = tipos_telefono
    codigo["tipos_que_escribe_el_servidor"] = ["scan"]
    codigo["tipos_que_se_escriben"] = len(tipos_telefono) + 1
    op_mb_mes = capacidad_in["operacion_mb_mes"]
    for f in FORMAS:
        cf = capacidad["formas"][f]
        cf["mb_analitica_13_meses"] = capacidad_in["formas"][f]["mb_13_meses"]
        cf["mb_operacion_vigente"] = (
            op_mb_mes * capacidad_in["meses_sesiones"] + capacidad_in["idempotencia_mb"]
        )
        cf["parte_analitica_vigente"] = (
            cf["mb_analitica_13_meses"] / cf["mb_por_restaurante_vigente"]
        )
    capacidad["operacion_mb_mes"] = op_mb_mes
    capacidad["crecimiento_de_hoy_por_mes_mb"] = capacidad_in["formas"]["hoy"]["mb_1_mes"]
    resumen = {
        "parte_analitica_del_dia": escenarios["hoy"]["por_instante"]["1"]["bytes"]
        / (escenarios["hoy"]["por_instante"]["1"]["bytes"] + op_dia + idem_dia),
        "pilotos_de_la_meta_del_prd": int(
            re.search(
                r"\d+ a (\d+) restaurantes piloto", (RAIZ / "docs/mvp/01_PRD.md").read_text()
            ).group(1)
        ),  # PRD §3.1: «5 a 10 restaurantes piloto» (el tope)
    }
    resumen["disco_de_10_restaurantes_como_la_ceiba_hoy_mb"] = (
        resumen["pilotos_de_la_meta_del_prd"]
        * capacidad["formas"]["hoy"]["mb_por_restaurante_vigente"]
    )

    rp = json.loads((AQUI / "2026-11-14-recursos-y-palancas.json").read_text())["recursos"][2]
    referencia_28 = {
        "restaurantes": rp["limite_hoy"]["restaurantes"],
        "mb_por_restaurante": rp["consumo_por_restaurante"]["valor"],
    }
    salida = {
        "version": VERSION,
        "medido_con": f"PostgreSQL {version_pg}, esquema {cabeza}, base desechable creada y migrada por este guion; Python {sys.version_info.major}.{sys.version_info.minor}",
        "caso": {
            "restaurante": "La Ceiba (datos de desarrollo de scripts/seed.py)",
            "platillos_en_el_menu": len(PLATILLOS),
            "mesas": len(MESAS),
            "visitas": visitas,
            "comensales": comensales,
            "comensales_por_visita": comensales / visitas,
            "visitas_por_mesa": visitas / len(MESAS),
            "minutos_por_visita": MINUTOS_POR_VISITA,
            "dias_por_mes": DIAS_MES,
            "meses_de_retencion": MESES_RETENCION,
            "dias_de_retencion": DIAS_RETENCION,
            "dia_en_regimen": DIA_EN_REGIMEN + 1,
            "dias_cruda": 7,
            "fuente_de_las_visitas": "Perfil «mediano» del simulador de uso del repositorio (visitas por día y comensales por mesa, el valor más probable)",
            "segundos_del_temporizador": INTERVALO_COLA_S,
            "dias_historial_propuesto": HISTORIAL_PROPUESTO_DIAS,
        },
        "supuestos": SUPUESTOS,
        "camino_real": {
            "peticiones": real["peticiones"],
            "tipos_de_evento_que_deja": tipos_reales,
            "costo": real_costo,
            "filas_en_la_base": hoy_real["filas"],
            "ips_distintas": await con.fetchval(
                "select count(distinct ip_hash) from evento_analitica"
            ),
            "muestra": muestra_real,
            "replica": cumple_replica,
        },
        "tipos_de_evento_de_la_v1": leer_tipos_de_evento(),
        "retencion_de_03": leer_retencion(),
        "formas": list(FORMAS),
        "escenarios": escenarios,
        "trabajo_de_un_dia": trabajo,
        "determinismo": {
            "tolerancia_wal": TOLERANCIA_WAL,
            "variacion_maxima_wal": max(x["wal_variacion"] for x in trabajo.values()),
        },
        "referencias_capacidad": referencia_28,
        "idempotencia_de_contadores": {
            "lotes_al_dia": regimen["contar_por_dia_con_ids"]["por_clase"]["lote"]["n"],
            "filas_que_se_guardan": snapshots[1]["lote_reciente"]["filas"],
            "bytes_que_se_guardan": snapshots[1]["lote_reciente"]["bytes"],
            "bytes_por_lote": snapshots[1]["lote_reciente"]["bytes"]
            / snapshots[1]["lote_reciente"]["filas"],
            "viajes_de_mas_por_dia": trabajo["contar_por_dia_con_ids"]["viajes"]
            - trabajo["contar_por_dia"]["viajes"],
            "viajes_de_mas_frente_a_contar": trabajo["contar_por_dia_con_ids"]["viajes"]
            / trabajo["contar_por_dia"]["viajes"]
            - 1,
            "bitacora_de_mas_frente_a_contar": trabajo["contar_por_dia_con_ids"]["wal_bytes"]
            / trabajo["contar_por_dia"]["wal_bytes"]
            - 1,
            "bitacora_bytes_por_dia": trabajo["contar_por_dia_con_ids"]["wal_bytes"],
            "retencion_horas": 24,
        },
        "operacion": {
            "bytes_por_dia": op_dia,
            "bytes_por_visita": op_dia / visitas,
            "idempotencia_bytes_por_dia": idem_dia,
            "idempotencia_filas": idempotencia["filas"],
            "marca_ciclo_filas": marca_ciclo_filas,
            "por_tabla": {
                t: {"filas": m["filas"], "bytes": m["bytes"]} for t, m in operacion.items()
            },
        },
        "metricas_del_dia": metricas,
        "preguntas": preguntas,
        "preguntas_sql": SQL_PREGUNTAS,
        "capacidad": capacidad,
        "codigo_de_hoy": codigo,
        "resumen": resumen,
        "camino_real_por_visita": por_visita_real,
        "muestra_de_las_formas": muestra_formas,
        "comparacion_del_21_de_noviembre": comparacion_previa,
        "tablas_de_la_base_de_medicion": {t: DDL[t] for t in DDL},
    }
    SALIDA.write_text(json.dumps(salida, indent=1, ensure_ascii=False) + "\n")
    SALIDA_BRUTA.write_text(
        json.dumps(
            {
                "nota": "Tamaños físicos (relación y total) y base usada; NO se comparan entre corridas.",
                "base": BASE,
                "instantes": brutas,
            },
            indent=1,
        )
        + "\n"
    )
    print(f"Listo. Base de medición {BASE} (no se borró: dropdb -h 127.0.0.1 -U carta {BASE}).")
    await con.close()


def comparar(a, b):
    """Dos corridas: el JSON debe ser idéntico salvo la bitácora (WAL), que varía menos de TOLERANCIA_WAL. Sale con 1 si no."""
    A, B = json.loads(Path(a).read_text()), json.loads(Path(b).read_text())
    difs = []

    def ir(x, y, ruta):
        if isinstance(x, dict) and isinstance(y, dict):
            if x.keys() != y.keys():
                difs.append(f"{ruta}: claves distintas")
                return
            for k in x:
                ir(x[k], y[k], f"{ruta}.{k}")
        elif isinstance(x, list) and isinstance(y, list) and len(x) == len(y):
            for i, (p, q) in enumerate(zip(x, y, strict=True)):
                ir(p, q, f"{ruta}[{i}]")
        elif x != y:
            clave = ruta.split(".")[-1]
            if "variacion" in clave and isinstance(x, (int, float)) and abs(x - y) < TOLERANCIA_WAL:
                return
            if ruta.split(".")[-1].startswith("wal_") or "bitacora" in ruta.split(".")[-1]:
                if isinstance(x, (int, float)) and x and abs(x - y) / abs(x) < TOLERANCIA_WAL:
                    return
            difs.append(f"{ruta}: {x!r} frente a {y!r}")

    ir(A, B, "")
    for d in difs[:20]:
        print(d)
    print(
        "IGUALES salvo la bitácora (dentro de la tolerancia)"
        if not difs
        else f"{len(difs)} diferencias"
    )
    return 1 if difs else 0


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] == "--comparar":
        sys.exit(comparar(sys.argv[2], sys.argv[3]))
    CLAVE = contrasena()
    asyncio.run(main())
