"""T-4.108 (AC-48.1 a AC-48.4): buscar y quitar los datos de quien comió, con el comando de verdad.

Lo que cambia se compara fila por fila contra **toda** la base de antes: así se ve también lo que no
debía tocarse, de esa persona y de las demás de su mesa.
"""

from __future__ import annotations

import asyncio
import re
from collections.abc import AsyncIterator
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

from app.db.models import MiembroSesion
from app.services import correcciones, derechos, sesion
from app.services.derechos import Clase, Constancia, Numero, Rechazo
from app.services.entrada import AutorPersonal
from scripts import derechos as guion
from tests.bd_pruebas import alembic, base_desechable
from tests.carreras_pruebas import corre, espera_a, terminan
from tests.carreras_pruebas import testigo as con_candado
from tests.derechos_pruebas import (
    Escena,
    Visita,
    abrir_mesa,
    cambios,
    comandar,
    comando,
    donde_dice,
    ejecutar,
    escena,
    foto,
    hace,
    local,
    pagar_y_liberar,
    quitar_local,
    sentar,
    uno,
)

MEXICO = ZoneInfo("America/Mexico_City")
NOTA_DE_ANA = "soy alérgica al cacahuate"
ATENDER = "UPDATE comanda SET estado = 'atendida', atendida_en = now() WHERE sesion_id = :s"
SERVIR = (
    "UPDATE comanda SET estado = 'servida', atendida_en = now(), servida_en = now() "
    "WHERE sesion_id = :s"
)
CANCELAR = (
    "UPDATE item_orden SET estado = 'cancelado_personal', cancelado_en = now(), "
    "cancelado_por_usuario_id = (SELECT o.usuario_id FROM operador_restaurante o "
    "JOIN sesion_grupal g ON g.restaurante_id = o.restaurante_id WHERE g.id = :s) "
    "WHERE orden_id IN (SELECT id FROM orden_personal WHERE sesion_id = :s)"
)
COCINA = {"atendida": ATENDER, "servida": SERVIR, "cancelado": CANCELAR}


def _a_las(hora: int, minuto: int = 0, *, dia: int = 3) -> datetime:
    return datetime(2026, 1, dia, hora, minuto, tzinfo=MEXICO)


@dataclass
class Noche(Escena):
    """El 3 de enero en la mesa 7: Ana con Beto a las 14:00 y otra Ana a las 21:00."""

    ana: Visita
    beto: Visita
    otra_ana: Visita
    comanda: object


@pytest.fixture
async def noche(motor_pruebas: AsyncEngine) -> AsyncIterator[Noche]:
    async with escena(motor_pruebas) as e:
        async with e.fabrica() as s:
            yield await _la_noche(s, e)


async def _la_noche(s: AsyncSession, e: Escena) -> Noche:
    tarde = await abrir_mesa(s, e.local, _a_las(14))
    ana = await sentar(
        s, e.local, tarde, "Ana", (NOTA_DE_ANA,), llego=_a_las(14, 2), confirmada=_a_las(14, 10)
    )
    beto = await sentar(
        s,
        e.local,
        tarde,
        "Beto",
        ("la mía sin sal",),
        llego=_a_las(14, 5),
        confirmada=_a_las(14, 12),
    )
    comanda = await comandar(s, e.local, ana, beto, total=770)
    await _uso(s, e, ana, beto)
    await pagar_y_liberar(s, tarde, fin=_a_las(15, 30))
    cena = await abrir_mesa(s, e.local, _a_las(21))
    otra = await sentar(
        s,
        e.local,
        cena,
        "ANA 🌮",
        ("término medio", None),
        llego=_a_las(21),
        confirmada=_a_las(21, 9),
    )
    await pagar_y_liberar(s, cena, fin=_a_las(22))
    await s.commit()
    return Noche(e.motor, e.fabrica, e.local, ana, beto, otra, comanda)


async def _uso(s: AsyncSession, e: Escena, *visitas: Visita) -> None:
    """Lo demás que se guarda de cada quien: su conteo, sus lotes, lo que repite su orden, el apodo con
    que pidió entrar."""
    for v in visitas:
        for sql in (
            "INSERT INTO visita_analitica (miembro_id, dia, veces_menu, veces_platillo, veces_busqueda, "
            "veces_filtro, familia_navegador) VALUES (:m, '2026-01-03', 3, 4, 1, 0, 'safari')",
            "INSERT INTO lote_analitica (miembro_id, lote_id) VALUES (:m, gen_random_uuid())",
            "INSERT INTO clave_idempotencia (ambito, clave, estado_http, respuesta) "
            "SELECT 'orden_confirmar:' || :m, md5(:m), 200, jsonb_build_object('items', jsonb_agg(notas)) FROM item_orden WHERE orden_id = :o",
            "INSERT INTO clave_idempotencia (ambito, clave, estado_http, respuesta) "
            "VALUES ('orden_no_pedir:' || :m, md5(:m), 200, '{}')",
            "INSERT INTO clave_idempotencia (ambito, clave, estado_http, respuesta) "
            "VALUES ('llamar_mesero:' || :m, md5(:m), 200, '{}')",
            "INSERT INTO solicitud_entrada (restaurante_id, mesa_id, sesion_id, miembro_id, alias, "
            "motivo, estado, resuelta_en, vence_en) SELECT :r, :mesa, :s, id, alias, 'entrada_cerrada', "
            "'aprobada', now(), now() + interval '10 minutes' FROM miembro_sesion WHERE id = CAST(:m AS uuid)",
        ):
            valores = {
                "m": str(v.miembro_id) if "||" in sql or "CAST" in sql else v.miembro_id,
                "r": e.local.id,
                "o": v.orden_id,
                "s": v.sesion_id,
                "mesa": e.local.mesa_id,
            }
            usados = {k: x for k, x in valores.items() if re.search(rf":{k}\b", sql)}
            await s.execute(text(sql), usados)


async def _foto(e: Escena) -> dict[tuple[str, str], dict[str, object]]:
    async with e.fabrica() as s:
        return await foto(s)


def _numero(v: Visita) -> str:
    return f"comensal-{v.miembro_id}"


def _buscar(e: Escena, *mas: str) -> tuple[str, ...]:
    return ("buscar", "--restaurante", e.local.slug, "--dia", "2026-01-03", "--mesa", "7", *mas)


# ---------------------------------------------------------------------------
# Buscar (AC-48.1)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-48.1")
async def test_dos_con_el_mismo_apodo_salen_por_separado_y_nadie_mas(
    noche: Noche, url_bd: str, tmp_path: Path
) -> None:
    antes = await _foto(noche)
    r = await comando(tmp_path, url_bd, *_buscar(noche, "--apodo", "ana"))
    assert (r.returncode, r.stderr) == (0, "")
    assert (
        r.stdout
        == f"""\
En «La Prueba», mesa 7, 3 de enero de 2026.
Ese día la mesa tuvo 2 grupos.

Persona 1 de 2
  Número:        {_numero(noche.ana)}
  Apodo:         Ana
  Mesa:          7
  Llegó:         3 de enero de 2026, 14:02
  Se fue:        3 de enero de 2026, 15:30
  Entró:         con el QR que le enseñaron
  Cuenta:        $385.00, propina $50.00
  Cerrada:       3 de enero de 2026, 15:30
  Avisó el pago: sin registro
  Pagada:        3 de enero de 2026, 15:30
  Llamadas:      0 veces al mesero
  Dio entrada:   0 veces a alguien más
  Uso:           3 veces abrió el menú, 4 platillos vistos, 1 búsqueda, 0
                 veces usó un filtro, 6 minutos con el menú antes de entrar
  Navegador:     safari
  Pidió:
    14:10  1 × Mole negro, $385.00. Nota: «{NOTA_DE_ANA}»

Para quitar los datos de esta persona, corre otra vez el comando con esto después de «derechos.py»:

quitar {_numero(noche.ana)}

Para borrar sólo su conteo de uso, corre otra vez el comando con esto después de «derechos.py»:

quitar uso-{noche.ana.miembro_id}

Persona 2 de 2
  Número:        {_numero(noche.otra_ana)}
  Apodo:         ANA 🌮
  Mesa:          7
  Llegó:         3 de enero de 2026, 21:00
  Se fue:        3 de enero de 2026, 22:00
  Entró:         con el QR que le enseñaron
  Cuenta:        $770.00, propina $50.00
  Cerrada:       3 de enero de 2026, 22:00
  Avisó el pago: sin registro
  Pagada:        3 de enero de 2026, 22:00
  Llamadas:      0 veces al mesero
  Dio entrada:   0 veces a alguien más
  Uso:           0 veces abrió el menú, 0 platillos vistos, 0 búsquedas, 0
                 veces usó un filtro, 6 minutos con el menú antes de entrar
  Navegador:     sin registro
  Pidió:
    21:09  1 × Mole negro, $385.00. Nota: «término medio»
    21:09  1 × Mole negro, $385.00

Para quitar los datos de esta persona, corre otra vez el comando con esto después de «derechos.py»:

quitar {_numero(noche.otra_ana)}

Para borrar sólo su conteo de uso, corre otra vez el comando con esto después de «derechos.py»:

quitar uso-{noche.otra_ana.miembro_id}

No se cambió nada.
"""
    )
    assert await _foto(noche) == antes
    assert list(tmp_path.iterdir()) == []


@pytest.mark.ac("AC-48.1")
@pytest.mark.parametrize(
    ("hora", "salen"),
    [("21:00", {"otra"}), ("13:00", {"ana"}), ("18:00", set()), ("17:30", {"ana"})],
)
async def test_con_la_hora_solo_quien_estuvo_cerca_de_ella(
    noche: Noche, url_bd: str, tmp_path: Path, hora: str, salen: set[str]
) -> None:
    r = await comando(tmp_path, url_bd, *_buscar(noche, "--apodo", "Ana", "--hora", hora))
    vistas = {
        n for n, v in (("ana", noche.ana), ("otra", noche.otra_ana)) if _numero(v) in r.stdout
    }
    assert (vistas, r.returncode) == (salen, 0 if salen else 1)


@pytest.mark.ac("AC-48.1")
async def test_dice_en_que_otras_mesas_hubo_alguien_con_ese_apodo(
    noche: Noche, url_bd: str, tmp_path: Path
) -> None:
    """Quien cambió de mesa está en dos lugares, y el comando busca en uno. Sólo cuenta: de esas
    personas no dice nada más."""
    async with noche.fabrica() as s:
        otras = {
            n: await uno(
                s,
                "INSERT INTO mesa (restaurante_id, numero, codigo_publico) "
                "VALUES (:r, :n, replace(gen_random_uuid()::text, '-', '')) RETURNING id",
                r=noche.local.id,
                n=n,
            )
            for n in (9, 12)
        }
        for mesa, alias, cuando in (
            (9, "ana", _a_las(16)),
            (9, "Ana", _a_las(19)),
            (12, "Ana", _a_las(20)),
            (12, "Anabel", _a_las(20)),
            (12, None, _a_las(20)),
            (12, "Ana", _a_las(20, dia=5)),
        ):
            en = await abrir_mesa(s, replace(noche.local, mesa_id=otras[mesa]), cuando)
            await sentar(s, noche.local, en, alias, llego=cuando)
            await pagar_y_liberar(s, en, fin=cuando + timedelta(minutes=30))
        await s.commit()
    dicho = (
        "Ese día hubo 3 personas más con ese apodo: 2 en la mesa 9 y 1 en la mesa 12. Si cambió de "
        "mesa, busca también ahí."
    )
    r = await comando(tmp_path, url_bd, *_buscar(noche, "--apodo", "Ana"))
    assert "Persona 2 de 2" in r.stdout and dicho in r.stdout
    # Con la hora, quien volvió a la misma mesa más tarde tampoco sale, y también se dice.
    r = await comando(tmp_path, url_bd, *_buscar(noche, "--apodo", "Ana", "--hora", "14:00"))
    assert "Persona 1 de 1" in r.stdout
    assert (
        "hubo 4 personas más con ese apodo: 1 en esta mesa a otra hora, 2 en la mesa 9" in r.stdout
    )
    # Y si en ésa no hubo nadie, es por donde seguir.
    buscar = ("buscar", "--restaurante", noche.local.slug, "--dia", "2026-01-03", "--apodo", "Ana")
    r = await comando(tmp_path, url_bd, *buscar, "--mesa", "8")
    assert r.returncode == 1
    assert (
        "Ese día hubo 5 personas con ese apodo: 2 en la mesa 7, 2 en la mesa 9 y 1 en la mesa 12."
        in r.stderr
    )


@pytest.mark.ac("AC-48.1")
async def test_dice_a_que_hora_agrego_cada_platillo_y_en_que_orden(
    motor_pruebas: AsyncEngine, url_bd: str, tmp_path: Path
) -> None:
    """La hora de cada platillo se guarda desde T-4.132, así que es suya y sale en su copia. Los de antes
    no la tienen y no se inventa: van primero, por su nota, como salían."""
    async with escena(motor_pruebas) as e:
        async with e.fabrica() as s:
            comida = await abrir_mesa(s, e.local, _a_las(14))
            await sentar(
                s,
                e.local,
                comida,
                "Ana",
                ("sin sal", "término medio", "a punto"),
                llego=_a_las(14, 2),
                confirmada=_a_las(14, 10),
                agregados=(_a_las(14, 5), _a_las(14, 3), _a_las(14, 8)),
            )
            await pagar_y_liberar(s, comida, fin=_a_las(15))
            cena = await abrir_mesa(s, e.local, _a_las(21))
            await sentar(
                s,
                e.local,
                cena,
                "Ana",
                ("sin sal", "a punto"),
                llego=_a_las(21, 2),
                confirmada=_a_las(21, 10),
            )
            await pagar_y_liberar(s, cena, fin=_a_las(22))
            await s.commit()
        buscar = ("buscar", "--restaurante", e.local.slug, "--dia", "2026-01-03", "--mesa", "7")
        r = await comando(tmp_path, url_bd, *buscar, "--apodo", "Ana")
    assert re.findall(r"^    \d\d:\d\d  .*(?:\n {11}.*)*", r.stdout, re.MULTILINE) == [
        "    14:10  1 × Mole negro, $385.00, agregado a las 14:03. Nota: «término\n           medio»",
        "    14:10  1 × Mole negro, $385.00, agregado a las 14:05. Nota: «sin sal»",
        "    14:10  1 × Mole negro, $385.00, agregado a las 14:08. Nota: «a punto»",
        "    21:10  1 × Mole negro, $385.00. Nota: «a punto»",
        "    21:10  1 × Mole negro, $385.00. Nota: «sin sal»",
    ]


@pytest.mark.ac("AC-48.1")
async def test_el_dia_y_las_horas_son_los_del_restaurante(
    motor_pruebas: AsyncEngine, url_bd: str, tmp_path: Path
) -> None:
    """Las 5:00 del 3 en Kiritimati son todavía el 2 en UTC y en la Ciudad de México."""
    zona = "Pacific/Kiritimati"
    llego = datetime(2026, 1, 3, 5, 0, tzinfo=ZoneInfo(zona))
    async with escena(motor_pruebas, zona=zona) as e:
        async with e.fabrica() as s:
            mesa = await abrir_mesa(s, e.local, llego)
            v = await sentar(s, e.local, mesa, "Ana", llego=llego)
            await pagar_y_liberar(s, mesa, fin=llego + timedelta(hours=1))
            await s.commit()
        buscar = ("buscar", "--restaurante", e.local.slug, "--mesa", "7", "--apodo", "Ana")
        r = await comando(tmp_path, url_bd, *buscar, "--dia", "2026-01-03", "--hora", "5:30")
        assert _numero(v) in r.stdout, r.stderr
        assert "Llegó:         3 de enero de 2026, 05:00\n" in r.stdout
        assert "    05:00  1 × Mole negro" in r.stdout
        r = await comando(tmp_path, url_bd, *buscar, "--dia", "2026-01-02")
        assert (r.returncode, r.stdout) == (1, "")


@pytest.mark.ac("AC-48.1")
async def test_dice_lo_que_se_cancelo_y_solo_las_llamadas_y_las_entradas_suyas(
    noche: Noche, url_bd: str, tmp_path: Path
) -> None:
    async with noche.fabrica() as s:
        mesa = await abrir_mesa(s, noche.local, _a_las(10))
        eva = await sentar(s, noche.local, mesa, "Eva", (None, "sin sal"), llego=_a_las(10))
        leo = await sentar(s, noche.local, mesa, "Leo", (None,), llego=_a_las(10))
        await ejecutar(
            s,
            "UPDATE item_orden SET estado = 'cancelado_personal', cancelado_en = now(), "
            "cancelado_por_usuario_id = :u WHERE id = :i",
            u=noche.local.dueno_id,
            i=eva.items[1],
        )
        for quien, veces in ((eva, 2), (leo, 3), (None, 1)):
            for _ in range(veces):
                await ejecutar(
                    s,
                    "INSERT INTO llamada_mesero (restaurante_id, mesa_id, sesion_id, miembro_id, "
                    "motivo) VALUES (:r, :mesa, :s, :m, 'atencion')",
                    r=noche.local.id,
                    mesa=noche.local.mesa_id,
                    s=mesa,
                    m=quien.miembro_id if quien else None,
                )
        await pagar_y_liberar(s, mesa, fin=_a_las(11))
        await s.commit()
        ficha = await derechos.ver(s, Numero(Clase.comensal, eva.miembro_id))
    assert isinstance(ficha, derechos.FichaComensal)
    assert (ficha.llamadas, ficha.entradas) == (2, 0)
    ver = await comando(tmp_path, url_bd, "quitar", _numero(eva))
    assert "Llamadas:      2 veces al mesero\n" in ver.stdout
    assert ver.stdout.count(", cancelado") == 1
    assert "1 × Mole negro, $385.00, cancelado. Nota: «sin sal»" in ver.stdout
    assert "Cuenta:        $385.00, propina $50.00\n" in ver.stdout  # lo cancelado no se debe


@pytest.mark.ac("AC-48.1")
async def test_pasada_la_medianoche_sugiere_el_dia_siguiente(
    noche: Noche, url_bd: str, tmp_path: Path
) -> None:
    """«Cené el 3, como a las doce y media» es del 4 en el calendario."""
    async with noche.fabrica() as s:
        mesa = await abrir_mesa(s, noche.local, _a_las(0, 20, dia=4))
        v = await sentar(s, noche.local, mesa, "Lía", llego=_a_las(0, 20, dia=4))
        await pagar_y_liberar(s, mesa, fin=_a_las(1, 30, dia=4))
        await s.commit()
    r = await comando(tmp_path, url_bd, *_buscar(noche, "--apodo", "Lía", "--hora", "0:30"))
    assert r.returncode == 1
    assert "las 00:30 ya son del día siguiente: prueba también con --dia 2026-01-04." in r.stderr
    buscar = ("buscar", "--restaurante", noche.local.slug, "--mesa", "7", "--apodo", "Lía")
    r = await comando(tmp_path, url_bd, *buscar, "--dia", "2026-01-04", "--hora", "0:30")
    assert _numero(v) in r.stdout
    r = await comando(tmp_path, url_bd, *_buscar(noche, "--apodo", "Lía", "--hora", "21:00"))
    assert "día siguiente" not in r.stderr


@pytest.mark.ac("AC-48.1")
@pytest.mark.parametrize(
    ("dia", "hora", "salen"),
    [
        (4, time(0, 30), {"se fue a las 23:50", "llegó a las 0:10"}),
        (3, time(23, 0), {"se fue a las 23:50", "llegó a las 0:10"}),
        (3, time(21, 30), {"se fue a las 23:50"}),
        (4, time(3, 0), set()),
    ],
)
async def test_las_dos_horas_de_margen_cruzan_la_medianoche(
    noche: Noche, dia: int, hora: time, salen: set[str]
) -> None:
    """Hacia los dos lados: la noche de alguien no termina a las 24:00."""
    quien = {}
    async with noche.fabrica() as s:
        for llego, se_fue, que in (
            (_a_las(23), _a_las(23, 50), "se fue a las 23:50"),
            (_a_las(0, 10, dia=4), _a_las(0, 20, dia=4), "llegó a las 0:10"),
        ):
            mesa = await abrir_mesa(s, noche.local, llego)
            v = await sentar(s, noche.local, mesa, "Lía", llego=llego)
            await pagar_y_liberar(s, mesa, fin=se_fue)
            quien[v.miembro_id] = que
        await s.commit()
        hallado = await derechos.buscar_comensal(
            s, slug=noche.local.slug, mesa=7, apodo="Lía", dia=_a_las(1, dia=dia).date(), hora=hora
        )
    assert {quien[f.numero.id] for f in hallado.fichas} == salen


@pytest.mark.ac("AC-48.1")
@pytest.mark.parametrize(
    ("dia", "estuvo", "hora", "sale"),
    [
        # El 8 de marzo el reloj salta de las 2:00 a las 3:00; el 1 de noviembre pasa dos veces por la 1:00.
        ((3, 8), (time(19, 10), time(19, 40)), time(21, 0), True),
        ((3, 8), (time(23, 10), time(23, 40)), time(21, 0), False),
        ((11, 1), (time(22, 20), time(22, 50)), time(21, 0), True),
        ((11, 1), (time(18, 10), time(18, 40)), time(21, 0), False),
        ((3, 7), (time(19, 10), time(19, 40)), time(21, 0), True),
    ],
)
async def test_las_dos_horas_se_cuentan_en_el_reloj_del_restaurante_tambien_si_cambia_el_horario(
    motor_pruebas: AsyncEngine,
    dia: tuple[int, int],
    estuvo: tuple[time, time],
    hora: time,
    sale: bool,
) -> None:
    """En la frontera norte el horario sigue cambiando."""
    fecha, zona = date(2026, *dia), ZoneInfo("America/Tijuana")
    llego, se_fue = (datetime.combine(fecha, h, tzinfo=zona) for h in estuvo)
    async with escena(motor_pruebas, zona=zona.key) as e, e.fabrica() as s:
        mesa = await abrir_mesa(s, e.local, llego)
        await sentar(s, e.local, mesa, "Ana", llego=llego)
        await pagar_y_liberar(s, mesa, fin=se_fue)
        await s.commit()
        hallado = await derechos.buscar_comensal(
            s, slug=e.local.slug, dia=fecha, mesa=7, apodo="Ana", hora=hora
        )
    assert bool(hallado.fichas) is sale


@pytest.mark.ac("AC-48.1")
async def test_una_hora_que_pasa_dos_veces_vale_las_dos(motor_pruebas: AsyncEngine) -> None:
    """La 1:30 del 1 de noviembre: quien estuvo a las 23:35 de la víspera y quien llegó a las 3:25."""
    zona = ZoneInfo("America/Tijuana")
    async with escena(motor_pruebas, zona=zona.key) as e, e.fabrica() as s:
        for alias, llego in (
            ("Ana", datetime(2026, 10, 31, 23, 35, tzinfo=zona)),
            ("Ana", datetime(2026, 11, 1, 3, 25, tzinfo=zona)),
        ):
            mesa = await abrir_mesa(s, e.local, llego)
            await sentar(s, e.local, mesa, alias, llego=llego)
            await pagar_y_liberar(s, mesa, fin=llego + timedelta(minutes=5))
        await s.commit()
        hallado = await derechos.buscar_comensal(
            s, slug=e.local.slug, dia=date(2026, 11, 1), mesa=7, apodo="Ana", hora=time(1, 30)
        )
    assert len(hallado.fichas) == 2


@pytest.mark.ac("AC-48.1")
@pytest.mark.parametrize(
    ("apodo", "buscado", "sale"),
    [("🌮🌮", "🌮🌮", True), ("🌮🌮", "🌶️", False), ("🌮", "Ana", False), ("Ana", "🌮", False)],
)
async def test_un_apodo_de_solo_emojis_se_busca_tal_cual(
    noche: Noche, apodo: str, buscado: str, sale: bool
) -> None:
    async with noche.fabrica() as s:
        await ejecutar(
            s,
            "UPDATE miembro_sesion SET alias = :a WHERE id = :m",
            a=apodo,
            m=noche.beto.miembro_id,
        )
        await s.commit()
        hallado = await derechos.buscar_comensal(
            s, slug=noche.local.slug, dia=_a_las(1).date(), mesa=7, apodo=buscado
        )
    assert (str(noche.beto.miembro_id) in str([f.numero for f in hallado.fichas])) is sale


@pytest.mark.ac("AC-48.1")
async def test_nada_de_otro_dia_de_otra_mesa_ni_de_otro_restaurante(
    noche: Noche, url_bd: str, tmp_path: Path
) -> None:
    """El día es el del restaurante: las 23:30 del 3 en México son las 5:30 del 4 en UTC."""
    async with noche.fabrica() as s:
        tarde = await abrir_mesa(s, noche.local, _a_las(23, 30))
        de_noche = await sentar(s, noche.local, tarde, "Ana", llego=_a_las(23, 30))
        await pagar_y_liberar(s, tarde, fin=_a_las(23, 50))
        del_4 = await abrir_mesa(s, noche.local, _a_las(0, 10, dia=4))
        manana = await sentar(s, noche.local, del_4, "Ana", llego=_a_las(0, 10, dia=4))
        await pagar_y_liberar(s, del_4, fin=_a_las(1, dia=4))
        ajeno = await local(s)
        su_mesa = await abrir_mesa(s, ajeno, _a_las(14))
        ajena = await sentar(s, ajeno, su_mesa, "Ana", llego=_a_las(14))
        await s.commit()
    try:
        r = await comando(tmp_path, url_bd, *_buscar(noche, "--apodo", "Ana"))
        assert "Persona 3 de 3" in r.stdout and _numero(de_noche) in r.stdout
        assert _numero(manana) not in r.stdout and _numero(ajena) not in r.stdout
        otra_mesa = await comando(
            tmp_path,
            url_bd,
            *("buscar", "--restaurante", noche.local.slug, "--dia", "2026-01-03"),
            *("--mesa", "8", "--apodo", "Ana"),
        )
        assert (otra_mesa.returncode, otra_mesa.stdout) == (1, "")
        assert "nadie con ese apodo.\nEse día la mesa tuvo 0 grupos." in otra_mesa.stderr
    finally:
        await quitar_local(noche.fabrica, ajeno)


@pytest.mark.ac("AC-48.1")
async def test_si_no_coincide_no_dice_quien_mas_estuvo(
    noche: Noche, url_bd: str, tmp_path: Path
) -> None:
    r = await comando(tmp_path, url_bd, *_buscar(noche, "--apodo", "Anabel"))
    assert (r.returncode, r.stdout) == (1, "")
    assert "nadie con ese apodo.\nEse día la mesa tuvo 2 grupos." in r.stderr
    assert not re.search(r"Beto|Ana\b|cacahuate", r.stderr)


@pytest.mark.ac("AC-48.1")
async def test_el_apodo_se_puede_escribir_cuando_lo_pregunta(
    noche: Noche, url_bd: str, tmp_path: Path
) -> None:
    """Como argumento se queda en el historial de la terminal."""
    r = await comando(tmp_path, url_bd, *_buscar(noche), entrada="Ana\n")
    assert (r.returncode, r.stderr) == (0, "Apodo que usó en la mesa: ")
    assert _numero(noche.ana) in r.stdout
    vacio = await comando(tmp_path, url_bd, *_buscar(noche), entrada="")
    assert (vacio.returncode, vacio.stdout) == (2, "")
    assert 'con --apodo "…"' in vacio.stderr


@pytest.mark.ac("AC-48.1")
async def test_buscar_abre_la_base_de_solo_lectura(
    url_bd: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Y un error de la base no trae lo que se le mandó, por si alguien lo registra."""
    monkeypatch.setattr(guion.settings, "DATABASE_URL", url_bd)
    async with guion._base(escribe=False) as s:
        with pytest.raises(DBAPIError, match="read-only transaction") as fallo:
            await ejecutar(s, "UPDATE restaurante SET nombre = :n", n="Zurisadai")
    assert "Zurisadai" not in str(fallo.value)


async def test_lo_que_escribio_otro_no_mueve_la_terminal(
    noche: Noche, url_bd: str, tmp_path: Path
) -> None:
    """La nota la escribe cualquiera: ni secuencias de la terminal ni renglones de más."""
    async with noche.fabrica() as s:
        mesa = await abrir_mesa(s, noche.local, _a_las(18))
        await sentar(
            s,
            noche.local,
            mesa,
            "Lía\x1b[2J",
            ("a\nquitar comensal-1\x1b]0;x\x07",),
            llego=_a_las(18),
        )
        await s.commit()
    r = await comando(tmp_path, url_bd, *_buscar(noche, "--apodo", "Lía [2J"))
    assert r.returncode == 0
    assert not re.search(r"[\x00-\x09\x0b-\x1f\x7f]", r.stdout)
    assert "Nota: «a quitar comensal-1]0;x»" in r.stdout


# ---------------------------------------------------------------------------
# Quitar (AC-48.2, AC-48.3)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-48.2")
async def test_quita_solo_lo_suyo_y_deja_la_cuenta(
    noche: Noche, url_bd: str, tmp_path: Path
) -> None:
    antes = await _foto(noche)
    ver = await comando(tmp_path, url_bd, "quitar", _numero(noche.ana))
    assert (ver.returncode, ver.stderr) == (0, "")
    assert ver.stdout.endswith(
        f"\nquitar {_numero(noche.ana)} --confirmo QUITAR\n\nNo se cambió nada.\n"
    )
    assert await _foto(noche) == antes, "enseñar no quita"

    r = await comando(tmp_path, url_bd, "quitar", _numero(noche.ana), "--confirmo", "QUITAR")
    assert (r.returncode, r.stderr) == (0, "")
    assert r.stdout.startswith(
        "Listo. Se quitó: apodo (1), notas para la cocina (1), minutos que vio el menú (1), "
        "filas de su conteo de uso (1).\n"
    )
    despues = await _foto(noche)
    suyo = str(noche.ana.miembro_id)
    lotes = {k for k in antes if k[0] == "lote_analitica" and suyo in k[1]}
    solicitudes = {
        k for k, f in antes.items() if k[0] == "solicitud_entrada" and f["miembro_id"] == suyo
    }
    claves = {
        k
        for k, f in antes.items()
        if k[0] == "clave_idempotencia"
        and f["ambito"] in (f"orden_confirmar:{suyo}", f"orden_no_pedir:{suyo}")
    }
    assert (len(lotes), len(solicitudes), len(claves)) == (1, 1, 2)
    visita = next(k for k in antes if k[0] == "visita_analitica" and suyo in k[1])
    assert cambios(antes, despues) == {
        ("miembro_sesion", suyo): {"alias": None, "minutos_menu": None},
        ("item_orden", str(noche.ana.items[0])): {"notas": None},
        **dict.fromkeys({visita} | lotes | solicitudes | claves, "borrada"),
    }
    # Lo que se quedó es la cuenta: el platillo, su precio, la propina y las horas.
    item = despues["item_orden", str(noche.ana.items[0])]
    persona = despues["miembro_sesion", suyo]
    assert (item["precio_unitario"], item["subtotal"], item["cantidad"]) == (385, 385, 1)
    assert (persona["propina_centavos"], persona["estado"]) == (5000, "pagada")
    assert donde_dice(despues, NOTA_DE_ANA) == set()

    otra_vez = await comando(tmp_path, url_bd, "quitar", _numero(noche.ana), "--confirmo", "QUITAR")
    assert otra_vez.stdout.startswith("Ya no quedaba nada que quitar de esta persona.\n")
    assert otra_vez.stdout.splitlines()[-1] == r.stdout.splitlines()[-1], "la misma constancia"
    assert await _foto(noche) == despues


@pytest.mark.ac("AC-48.2")
async def test_lo_suyo_es_lo_que_pidio_aunque_este_en_la_orden_de_otra_persona(
    noche: Noche,
) -> None:
    """La regla de la cuenta: quien lo pidió y, si no consta, de quien es la orden."""
    async with noche.fabrica() as s:
        mesa = await abrir_mesa(s, noche.local, _a_las(18))
        beto = await sentar(s, noche.local, mesa, "Beto", (None,), llego=_a_las(18))
        ana = await sentar(
            s, noche.local, mesa, "Ana", ("de nadie", "de Beto"), llego=_a_las(18), estado="armando"
        )
        for item, quien in zip(ana.items, (None, beto.miembro_id), strict=True):
            await ejecutar(
                s,
                "UPDATE item_orden SET pedido_por_miembro_id = :m WHERE id = :i",
                m=quien,
                i=item,
            )
        await ejecutar(
            s,
            "UPDATE orden_personal SET estado = 'enviada', bloqueada = true, confirmada_en = :c "
            "WHERE id = :o",
            c=_a_las(18),
            o=ana.orden_id,
        )
        await pagar_y_liberar(s, mesa)
        await s.commit()
    async with noche.fabrica() as s:
        de_beto = await derechos.ver(s, Numero(Clase.comensal, beto.miembro_id))
        assert isinstance(de_beto, derechos.FichaComensal)
        assert [p.nota for p in de_beto.pidio] == ["de Beto", None]
        await derechos.quitar(s, Numero(Clase.comensal, ana.miembro_id), hoy=_a_las(18).date())
    assert await noche.notas(ana) == [None, "de Beto"]


@pytest.mark.ac("AC-48.2")
async def test_en_una_mesa_abierta_su_lugar_dice_comensal(noche: Noche) -> None:
    """Lo que leen las pantallas de una copia después de repetir, con lo de Beto como estaba."""
    from app.services import comanda as servicio_comanda

    async with noche.fabrica() as s:
        mesa = await abrir_mesa(s, noche.local, hace(0))
        ana = await sentar(s, noche.local, mesa, "Ana", (NOTA_DE_ANA,))
        beto = await sentar(s, noche.local, mesa, "Beto", ("sin sal",))
        await comandar(s, noche.local, ana, beto, total=770)
        await ejecutar(s, SERVIR, s=mesa)
        await s.commit()
    async with noche.fabrica() as s:
        await _repetir(s, ana)
    async with noche.fabrica() as s:
        detalle = await servicio_comanda.detalle_de_mesa(s, noche.local.id, noche.local.mesa_id)
    dicho = detalle.model_dump_json()
    assert "Ana" not in dicho and NOTA_DE_ANA not in dicho
    assert '"alias":"Comensal"' in dicho and '"alias":"Beto"' in dicho and "sin sal" in dicho


MARCAS = {
    "activa": "",
    "lista_para_enviar": "",
    "cuenta_cerrada": ", cuenta_cerrada_en = now()",
    "pagada": ", cuenta_cerrada_en = now(), pagada_en = now()",
}


async def _en_una_mesa(noche: Noche, estado: str = "activa", *, cuenta: str = "debe") -> Visita:
    async with noche.fabrica() as s:
        mesa = await abrir_mesa(s, noche.local, hace(0))
        v = await sentar(s, noche.local, mesa, "Eva", () if cuenta == "de $0" else ("sin gluten",))
        if cuenta == "pagada":
            await ejecutar(
                s,
                "UPDATE miembro_sesion SET estado = 'pagada', cuenta_cerrada_en = now(), "
                "pago_validado_en = now() WHERE id = :m",
                m=v.miembro_id,
            )
        await ejecutar(
            s,
            f"UPDATE sesion_grupal SET estado = :e {MARCAS[estado]} WHERE id = :s",
            e=estado,
            s=mesa,
        )
        await s.commit()
    return v


async def _liberar_sin_cobrar(noche: Noche, v: Visita) -> None:
    async with noche.fabrica() as s:
        await ejecutar(
            s,
            "UPDATE sesion_grupal SET estado = 'cerrada', fin = now() WHERE id = :s",
            s=v.sesion_id,
        )
        await s.commit()


async def _quitar(s: AsyncSession, v: Visita, clase: Clase = Clase.comensal) -> derechos.Quitado:
    return await derechos.quitar(s, Numero(clase, v.miembro_id), hoy=_a_las(1).date())


async def _repetir(s: AsyncSession, v: Visita, clase: Clase = Clase.comensal) -> derechos.Quitado:
    return await derechos.repetir(s, Constancia(Numero(clase, v.miembro_id), _a_las(1).date()))


async def _se_niega(noche: Noche, v: Visita, clase: Clase) -> None:
    """Lo dice y no cambia nada en toda la base."""
    antes = await _foto(noche)
    async with noche.fabrica() as s:
        with pytest.raises(Rechazo) as fallo:
            await _quitar(s, v, clase)
    assert str(fallo.value) == f"No se quitó nada: {SIGUE_ABIERTA}"
    assert await _foto(noche) == antes


SIGUE_ABIERTA = (
    "la mesa sigue abierta. Espera a que el restaurante la libere, cuando terminen, y corre otra vez la "
    "misma línea."
)
DE_QUIEN_COMIO = [Clase.comensal, Clase.uso]


@pytest.mark.ac("AC-48.3", "AC-48.13")
@pytest.mark.parametrize("estado", MARCAS)
@pytest.mark.parametrize("cuenta", ["debe", "pagada", "de $0"])
async def test_con_la_mesa_abierta_no_se_quita_nada_de_quien_comio(
    noche: Noche, estado: str, cuenta: str
) -> None:
    """Abierta es también con la cuenta cerrada o pagada: hasta que el personal la libera. Cómo va su
    cuenta no cambia nada, ni el motivo."""
    assert set(MARCAS) == set(sesion.ESTADOS_VIVOS)
    v = await _en_una_mesa(noche, estado, cuenta=cuenta)
    for clase in DE_QUIEN_COMIO:
        await _se_niega(noche, v, clase)


@pytest.mark.ac("AC-48.3", "AC-48.13")
@pytest.mark.parametrize("clase", DE_QUIEN_COMIO)
@pytest.mark.parametrize("estado", ["flotante", "retirado"])
async def test_a_quien_ya_se_fue_tambien_lo_detiene_su_mesa_abierta(
    noche: Noche, clase: Clase, estado: str
) -> None:
    """Lo que cuenta es la mesa: se fue, y Beto sigue ahí."""
    async with noche.fabrica() as s:
        mesa = await abrir_mesa(s, noche.local, hace(0))
        v = await sentar(s, noche.local, mesa, "Eva")
        await sentar(s, noche.local, mesa, "Beto")
        await _se_va(s, v, estado)
        await s.commit()
    await _se_niega(noche, v, clase)
    await _liberar_sin_cobrar(noche, v)
    async with noche.fabrica() as s:
        hecho = await _quitar(s, v, clase)
    assert hecho.habia and not hecho.avisos


async def _se_va(s: AsyncSession, v: Visita, estado: str) -> None:
    se_fue = "now()" if estado == "retirado" else "NULL"
    await ejecutar(
        s,
        f"UPDATE miembro_sesion SET estado = :e, retirado_en = {se_fue} WHERE id = :m",
        e=estado,
        m=v.miembro_id,
    )


@pytest.mark.ac("AC-48.3", "AC-48.13")
@pytest.mark.parametrize("clase", DE_QUIEN_COMIO)
async def test_el_comando_dice_que_la_mesa_sigue_abierta_y_que_hacer(
    noche: Noche, url_bd: str, tmp_path: Path, clase: Clase
) -> None:
    v = await _en_una_mesa(noche)
    linea = ("quitar", f"{clase}-{v.miembro_id}")
    antes = await _foto(noche)
    ver = await comando(tmp_path, url_bd, *linea)
    assert (ver.returncode, ver.stderr) == (0, "")
    # La línea que quita no se da, así que nadie la copia.
    assert " ".join(ver.stdout.split()).endswith(
        f" Todavía no se puede quitar: {SIGUE_ABIERTA} No se cambió nada."
    )
    r = await comando(tmp_path, url_bd, *linea, "--confirmo", "QUITAR")
    assert (r.returncode, r.stdout) == (1, "")
    assert r.stderr == f"No se quitó nada: {SIGUE_ABIERTA}\n"
    # Y no hay con qué insistir: la opción no existe.
    r = await comando(tmp_path, url_bd, *linea, "--de-todos-modos", "--confirmo", "QUITAR")
    assert (r.returncode, r.stdout) == (2, "")
    assert await _foto(noche) == antes

    await _liberar_sin_cobrar(noche, v)
    r = await comando(tmp_path, url_bd, *linea, "--confirmo", "QUITAR")
    assert (r.returncode, r.stderr) == (0, ""), "la misma línea, ya con la mesa libre"
    assert await noche.notas(v) == [None if clase is Clase.comensal else "sin gluten"]


@pytest.mark.ac("AC-48.3")
@pytest.mark.parametrize("notas", [("sin gluten",), ()], ids=["debe", "cuenta de $0"])
async def test_una_mesa_liberada_sin_cobrar_no_pide_esperar(
    noche: Noche, url_bd: str, tmp_path: Path, notas: tuple[str, ...]
) -> None:
    """Esa cuenta ya no va a cambiar: esperar no serviría de nada."""
    v = await _en_una_mesa(noche, cuenta="debe" if notas else "de $0")
    await _liberar_sin_cobrar(noche, v)
    ver = await comando(tmp_path, url_bd, "quitar", _numero(v))
    assert (
        "Pagada:        no\n" if notas else "Pagada:        no había nada que pagar"
    ) in ver.stdout
    assert f"\nquitar {_numero(v)} --confirmo QUITAR\n" in ver.stdout
    r = await comando(tmp_path, url_bd, "quitar", _numero(v), "--confirmo", "QUITAR")
    assert (r.returncode, r.stderr) == (0, "")
    assert await noche.notas(v) == [None] * len(notas)
    assert "Su mesa sigue abierta" not in r.stdout


@pytest.mark.ac("AC-48.3", "AC-48.4")
@pytest.mark.parametrize(
    "orden", ["armando", "confirmada", "abierta", "atendida", "servida", "cancelado"]
)
async def test_una_nota_para_la_cocina_se_queda_mientras_la_mesa_siga_abierta(
    noche: Noche, orden: str
) -> None:
    """«Soy alérgica»: mientras la arma, ya confirmada y esperando a los demás, sin atender, en la cocina
    y también con el platillo ya servido o cancelado. `repetir` no espera: esa nota ya se quitó una vez."""
    async with noche.fabrica() as s:
        mesa = await abrir_mesa(s, noche.local, hace(0))
        como = orden if orden in ("armando", "confirmada") else "enviada"
        v = await sentar(s, noche.local, mesa, "Eva", (NOTA_DE_ANA, None), estado=como)
        if como == "enviada":
            await comandar(s, noche.local, v)
        if orden in COCINA:
            await ejecutar(s, COCINA[orden], s=mesa)
        await s.commit()
    await _se_niega(noche, v, Clase.comensal)
    async with noche.fabrica() as s:
        assert (await _repetir(s, v)).habia
    assert await noche.notas(v) == [None, None]


@pytest.mark.ac("AC-48.4", "AC-48.13")
@pytest.mark.parametrize("clase", DE_QUIEN_COMIO)
@pytest.mark.parametrize("estado", ["activo", "flotante", "retirado"])
async def test_la_constancia_no_espera_y_avisa_si_se_le_sigue_guardando(
    noche: Noche, clase: Clase, estado: str
) -> None:
    """En una copia con la mesa todavía abierta. Quien dejó su cuenta aún lee la mesa y su teléfono
    cuenta (`analitica`); quien salió, no."""
    v = await _en_una_mesa(noche)
    async with noche.fabrica() as s:
        await _se_va(s, v, estado)
        await s.commit()
        hecho = await _repetir(s, v, clase)
    assert hecho.habia
    que = {
        Clase.comensal: "escriba o vea del menú desde ahora se vuelve a guardar",
        Clase.uso: "vea del menú desde ahora se vuelve a contar",
    }[clase]
    aviso = (
        f"Su mesa sigue abierta: lo que {que}. Cuando la liberen, corre otra vez la misma línea."
    )
    assert hecho.avisos == (() if estado == "retirado" else (aviso,))
    assert await noche.notas(v) == [None if clase is Clase.comensal else "sin gluten"]


@pytest.mark.ac("AC-48.3", "AC-48.13")
@pytest.mark.parametrize("clase", DE_QUIEN_COMIO)
@pytest.mark.parametrize("que", ["se libera", "se abre"])
async def test_la_mesa_se_mira_cuando_ya_esta_tomada(noche: Noche, clase: Clase, que: str) -> None:
    """Cambia mientras el comando espera su turno: lo que cuenta es cómo quedó. Ninguna pantalla vuelve a
    abrir una mesa liberada; quien arregla algo a mano en la base, sí."""
    v = await _en_una_mesa(noche)
    if que == "se abre":
        await _liberar_sin_cobrar(noche, v)
    antes = await _foto(noche)

    async def quitar(s: AsyncSession) -> derechos.Quitado:
        return await _quitar(s, v, clase)

    async with con_candado(
        noche,
        "UPDATE sesion_grupal SET estado = 'cerrada', fin = now() WHERE id = :s"
        if que == "se libera"
        else "UPDATE sesion_grupal SET estado = 'activa', fin = NULL WHERE id = :s",
        s=v.sesion_id,
    ) as otro:
        async with corre(noche, quitar) as quita:
            await espera_a(noche, quita.c, otro)
            await otro.s.commit()
            if que == "se libera":
                (hecho,) = await terminan(quita)
                assert isinstance(hecho, derechos.Quitado) and hecho.habia
            else:
                with pytest.raises(Rechazo, match="la mesa sigue abierta"):
                    await terminan(quita)
                cambio = cambios(antes, await _foto(noche))
                assert {t for t, _ in cambio} == {"sesion_grupal"}, "no se quitó nada"


async def test_quitar_y_cancelar_a_la_vez_no_se_abrazan(noche: Noche) -> None:
    """Los dos toman la mesa primero (`orden.py`): el segundo espera y quedan las dos cosas."""
    async with noche.fabrica() as s:
        mesa = await abrir_mesa(s, noche.local, hace(0))
        v = await sentar(s, noche.local, mesa, "Eva", ("sin gluten", "sin sal"))
        await comandar(s, noche.local, v, total=770)
        await s.commit()
    dueno = AutorPersonal(usuario_id=noche.local.dueno_id)
    numero = Numero(Clase.comensal, v.miembro_id)

    async def quitar() -> None:  # `repetir`: con la mesa abierta, `quitar` se niega
        async with noche.fabrica() as s:
            await derechos.repetir(s, Constancia(numero, datetime.now(UTC).date()))

    async def cancelar(item: object) -> None:
        async with noche.fabrica() as s:
            await correcciones.cancelar_item(s, noche.local.id, mesa, item, dueno)  # type: ignore[arg-type]

    await asyncio.wait_for(asyncio.gather(cancelar(v.items[0]), quitar(), cancelar(v.items[1])), 10)
    assert await noche.notas(v) == [None, None]
    assert (
        await noche.leer(
            "SELECT count(*) FROM item_orden WHERE orden_id = :o AND estado = 'cancelado_personal'",
            o=v.orden_id,
        )
        == 2
    )


@pytest.mark.ac("AC-48.2")
@pytest.mark.parametrize("clase", [Clase.comensal, Clase.uso])
async def test_toma_la_mesa_y_despues_a_la_persona_y_quita_lo_que_haya_entonces(
    noche: Noche, clase: Clase
) -> None:
    """En ese orden, como todo lo que cambia una mesa. Lo que otro acaba de escribir también se quita."""
    async with noche.fabrica() as s:
        mesa = await abrir_mesa(s, noche.local, hace(0))
        v = await sentar(s, noche.local, mesa, None, (None,))
        await ejecutar(
            s, "UPDATE miembro_sesion SET minutos_menu = NULL WHERE id = :m", m=v.miembro_id
        )
        await pagar_y_liberar(s, mesa)
        await s.commit()

    async def quitar(s: AsyncSession) -> derechos.Quitado:
        return await _quitar(s, v, clase)

    async with con_candado(
        noche,
        "UPDATE miembro_sesion SET alias = 'Ana', minutos_menu = 4 WHERE id = :m",
        m=v.miembro_id,
    ) as otro:
        async with corre(noche, quitar) as quita:
            await espera_a(noche, quita.c, otro)
            async with noche.fabrica() as s:  # mientras espera, la mesa ya es suya
                with pytest.raises(DBAPIError, match="could not obtain lock"):
                    await ejecutar(
                        s, "SELECT 1 FROM sesion_grupal WHERE id = :s FOR UPDATE NOWAIT", s=mesa
                    )
            await otro.s.commit()
            (hecho,) = await terminan(quita)
    assert dict(hecho.cuentas)["minutos que vio el menú"] == 1
    queda = await noche.leer(
        "SELECT jsonb_build_array(alias, minutos_menu) FROM miembro_sesion WHERE id = :m",
        m=v.miembro_id,
    )
    assert queda == ([None, None] if clase is Clase.comensal else ["Ana", None])


# ---------------------------------------------------------------------------
# Volver a quitar tras restaurar una copia (AC-48.4)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-48.4")
async def test_tras_restaurar_una_copia_se_vuelve_a_quitar_con_la_constancia(
    url_bd: str, tmp_path: Path
) -> None:
    """La copia es la base entera de antes, sacada con la mesa todavía abierta: es el caso en que
    `quitar` se negaría. Al final, la copia y la original dicen lo mismo de esa persona."""
    async with base_desechable(url_bd, "derechos") as url:
        await asyncio.to_thread(alembic, "upgrade", "head", url=url)
        motor = create_async_engine(url, poolclass=NullPool)
        async with AsyncSession(motor) as s:
            donde = await local(s)
            mesa = await abrir_mesa(s, donde, _a_las(14))
            v = await sentar(s, donde, mesa, "Ana", (NOTA_DE_ANA,), llego=_a_las(14))
            await _uso(s, Escena(motor, None, donde), v)  # type: ignore[arg-type]
            await s.commit()
        async with base_desechable(url_bd, "copia", plantilla=make_url(url).database) as copia:
            async with AsyncSession(motor) as s:
                await pagar_y_liberar(s, mesa, fin=_a_las(15))
                await s.commit()
            r = await comando(tmp_path, url, "quitar", _numero(v), "--confirmo", "QUITAR")
            assert r.returncode == 0, r.stderr
            constancia = r.stdout.splitlines()[-1]
            assert re.fullmatch(
                rf"constancia-{_numero(v)}-\d{{8}}-[0-9a-f]{{6}}", constancia, re.ASCII
            )

            de_la_copia = create_async_engine(copia, poolclass=NullPool)
            async with AsyncSession(de_la_copia) as s:
                assert NOTA_DE_ANA in str(await foto(s)), "la copia la trae de vuelta"
            mal = await comando(tmp_path, copia, "repetir", constancia[:-1])
            assert (mal.returncode, mal.stdout) == (1, "")
            assert mal.stderr.startswith("Esa constancia no está completa.")

            r = await comando(tmp_path, copia, "repetir", constancia)
            assert (r.returncode, r.stderr) == (0, "")
            assert r.stdout.startswith("Listo. Se quitó: apodo (1), notas para la cocina (1)")
            assert r.stdout.splitlines()[-1] == constancia
            async with AsyncSession(de_la_copia) as s:
                en_la_copia = await foto(s)
            async with AsyncSession(motor) as s:
                en_la_original = await foto(s)
            assert donde_dice(en_la_copia, "Ana", NOTA_DE_ANA) == set()
            de_su_vida = {"miembro_sesion", "sesion_grupal"}  # pagó y se fue después de la copia
            assert {t for t, _ in cambios(en_la_copia, en_la_original)} == de_su_vida
            await de_la_copia.dispose()
        await motor.dispose()


@pytest.mark.ac("AC-48.4")
async def test_la_constancia_lleva_el_dia_del_restaurante_y_no_el_utc(
    motor_pruebas: AsyncEngine, url_bd: str, tmp_path: Path
) -> None:
    """La copia se llama en UTC: por eso la guía manda repetir desde el día anterior al de la copia. A
    cualquier hora, una de estas dos zonas está en otro día que UTC."""
    ahora = datetime.now(UTC)
    zona = "Pacific/Kiritimati" if ahora.hour >= 11 else "Pacific/Pago_Pago"
    async with escena(motor_pruebas, zona=zona) as e:
        v, _ = await e.mesa_vieja(1, "sin sal")
        r = await comando(tmp_path, url_bd, "quitar", _numero(v), "--confirmo", "QUITAR")
    dia = Constancia.leer(r.stdout.splitlines()[-1]).dia
    assert dia == datetime.now(ZoneInfo(zona)).date() != ahora.date()


# ---------------------------------------------------------------------------
# Sólo su conteo de uso (AC-48.13)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-48.13")
async def test_se_borra_solo_su_conteo_y_se_puede_repetir(
    noche: Noche, url_bd: str, tmp_path: Path
) -> None:
    """Lo que promete el aviso: el conteo se va, y su apodo, sus notas y su cuenta se quedan."""
    async with noche.fabrica() as s:
        await ejecutar(
            s,
            "INSERT INTO evento_analitica (restaurante_id, sesion_id, miembro_id, tipo) "
            "SELECT :r, sesion_id, id, 'menu_view' FROM miembro_sesion WHERE sesion_id = :s",
            r=noche.local.id,
            s=noche.ana.sesion_id,
        )
        await s.commit()
    uso, suyo = f"uso-{noche.ana.miembro_id}", str(noche.ana.miembro_id)
    antes = await _foto(noche)
    visto = await comando(tmp_path, url_bd, *_buscar(noche, "--apodo", "Ana"))
    assert f"\nquitar {uso}\n" in visto.stdout
    ver = await comando(tmp_path, url_bd, "quitar", uso)
    assert (ver.returncode, ver.stderr) == (0, "")
    assert "Se borra sólo su conteo de uso." in ver.stdout
    assert f"\nquitar {uso} --confirmo QUITAR\n" in ver.stdout
    assert await _foto(noche) == antes, "enseñar no quita"

    r = await comando(tmp_path, url_bd, "quitar", uso, "--confirmo", "QUITAR")
    assert (r.returncode, r.stderr) == (0, "")
    assert r.stdout.startswith(
        "Listo. Se quitó: minutos que vio el menú (1), filas de su conteo de uso (2).\n"
    )
    despues = await _foto(noche)
    borradas = {
        k
        for k, f in antes.items()
        if k[0] in ("visita_analitica", "lote_analitica", "evento_analitica")
        and f["miembro_id"] == suyo
    }
    assert {t for t, _ in borradas} == {"visita_analitica", "lote_analitica", "evento_analitica"}
    assert cambios(antes, despues) == {
        ("miembro_sesion", suyo): {"minutos_menu": None},
        **dict.fromkeys(borradas, "borrada"),
    }
    constancia = r.stdout.splitlines()[-1]
    assert constancia.startswith(f"constancia-{uso}-")

    # En una copia de antes vuelve a borrar lo mismo, y nada más.
    async with noche.fabrica() as s:
        await ejecutar(
            s, "UPDATE miembro_sesion SET minutos_menu = 6 WHERE id = :m", m=noche.ana.miembro_id
        )
        await ejecutar(
            s,
            "INSERT INTO visita_analitica (miembro_id, dia, veces_menu, veces_platillo, "
            "veces_busqueda, veces_filtro) VALUES (:m, '2026-01-03', 1, 1, 0, 0)",
            m=noche.ana.miembro_id,
        )
        await s.commit()
    r = await comando(tmp_path, url_bd, "repetir", constancia)
    assert r.stdout.startswith("Listo. Se quitó: minutos que vio el menú (1), filas de su")
    assert r.stdout.splitlines()[-1] == constancia
    assert await _foto(noche) == despues


# ---------------------------------------------------------------------------
# Corregir su apodo después de irse (AC-48.14)
# ---------------------------------------------------------------------------

CORREGIR = ("--confirmo", "CORREGIR")


@pytest.mark.ac("AC-48.14")
@pytest.mark.parametrize(
    "nuevo",
    ["Ana María 🌮", "O'Brien", "Ana' WHERE true; --", "'; DELETE FROM mesa; --", '":m" %s \\'],
)
async def test_corregir_cambia_el_apodo_de_una_sola_persona(
    noche: Noche, url_bd: str, tmp_path: Path, nuevo: str
) -> None:
    """Con cualquier signo: la receta de SQL que había en la guía cambiaba con uno de éstos los de toda
    la base."""
    antes = await _foto(noche)
    ver = await comando(tmp_path, url_bd, "corregir", _numero(noche.ana), entrada=f"  {nuevo}  \n")
    assert (ver.returncode, ver.stderr) == (0, "Apodo nuevo: ")
    assert f"Su apodo pasa de «Ana» a «{nuevo}». Lo demás se queda igual." in ver.stdout
    assert ver.stdout.endswith(
        f"\ncorregir {_numero(noche.ana)} --confirmo CORREGIR\n\n"
        "Te vuelve a preguntar el apodo.\n\nNo se cambió nada.\n"
    )
    assert await _foto(noche) == antes, "enseñar no corrige"

    r = await comando(
        tmp_path, url_bd, "corregir", _numero(noche.ana), *CORREGIR, entrada=f"{nuevo}\n"
    )
    assert (r.returncode, r.stderr) == (0, "Apodo nuevo: ")
    assert r.stdout.startswith(f"Listo. Su apodo pasó de «Ana» a «{nuevo}».\n")
    despues = await _foto(noche)
    assert cambios(antes, despues) == {
        ("miembro_sesion", str(noche.ana.miembro_id)): {"alias": nuevo}
    }
    # Lo que se apunta en la hoja no dice cómo se llama.
    hoja = r.stdout.splitlines()[-1]
    hoy = guion._dia(datetime.now(MEXICO).date())
    assert hoja == f"corregido {_numero(noche.ana)}, {hoy}"
    otra_vez = await comando(
        tmp_path, url_bd, "corregir", _numero(noche.ana), *CORREGIR, entrada=f"{nuevo}\n"
    )
    assert otra_vez.stdout.startswith(f"Listo. Su apodo pasó de «{nuevo}» a «{nuevo}».\n")
    assert await _foto(noche) == despues


@pytest.mark.ac("AC-48.14")
async def test_no_se_le_pone_apodo_a_quien_ya_se_le_quito(
    noche: Noche, url_bd: str, tmp_path: Path
) -> None:
    async with noche.fabrica() as s:
        await derechos.quitar(s, Numero(Clase.comensal, noche.ana.miembro_id), hoy=_a_las(1).date())
    antes = await _foto(noche)
    for confirmo in ((), CORREGIR):
        r = await comando(
            tmp_path, url_bd, "corregir", _numero(noche.ana), *confirmo, entrada="Ana\n"
        )
        assert (r.returncode, r.stdout) == (1, "")
        assert r.stderr.endswith(
            "No se corrigió nada: a esta persona ya se le quitó el apodo, y no se le pone otro.\n"
        )
    assert await _foto(noche) == antes


@pytest.mark.ac("AC-48.14")
async def test_si_se_lo_quitan_mientras_tanto_tampoco_se_le_pone(noche: Noche) -> None:
    async def corregir(s: AsyncSession) -> object:
        return await derechos.corregir(s, Numero(Clase.comensal, noche.ana.miembro_id), "Anita")

    async with con_candado(
        noche, "UPDATE miembro_sesion SET alias = NULL WHERE id = :m", m=noche.ana.miembro_id
    ) as otro:
        async with corre(noche, corregir) as corrige:
            await espera_a(noche, corrige.c, otro)
            await otro.s.commit()
            with pytest.raises(Rechazo, match="ya se le quitó el apodo"):
                await terminan(corrige)
    assert donde_dice(await _foto(noche), "Anita") == set()


@pytest.mark.ac("AC-48.14")
async def test_corregir_no_se_queda_con_el_apodo_que_ya_leyo(noche: Noche) -> None:
    """Se lo quitan entre enseñar y corregir, y la sesión todavía tiene a la persona cargada: cuenta lo
    que hay en la base. Hoy el comando la suelta al terminar `ver`, así que aquí se conserva a propósito:
    sin eso la prueba pasa también sin `populate_existing`."""
    ana = Numero(Clase.comensal, noche.ana.miembro_id)
    async with noche.fabrica() as s, noche.fabrica() as otra:
        cargada = await s.get_one(MiembroSesion, ana.id)
        ficha = await derechos.ver(s, ana)
        assert isinstance(ficha, derechos.FichaComensal) and ficha.apodo == "Ana"
        await derechos.quitar(otra, ana, hoy=_a_las(1).date())
        with pytest.raises(Rechazo, match="ya se le quitó el apodo"):
            await derechos.corregir(s, ana, "Anita")
        assert cargada.alias is None
    assert donde_dice(await _foto(noche), "Anita") == set()


@pytest.mark.ac("AC-48.14")
@pytest.mark.parametrize("estado", MARCAS)
async def test_con_la_mesa_abierta_lo_cambia_en_su_telefono(
    noche: Noche, url_bd: str, tmp_path: Path, estado: str
) -> None:
    """Y si ya salió, su nombre es el de la cuenta que los demás ven (AC-31.13): se espera."""
    v = await _en_una_mesa(noche, estado)
    antes = await _foto(noche)
    for confirmo in ((), CORREGIR):
        r = await comando(tmp_path, url_bd, "corregir", _numero(v), *confirmo, entrada="Evita\n")
        assert (r.returncode, r.stdout) == (1, "")
        assert r.stderr.endswith(
            "No se corrigió nada: la mesa sigue abierta. Mientras está ahí, lo cambia en su teléfono; si "
            "ya se fue, espera a que el restaurante la libere.\n"
        )
    assert await _foto(noche) == antes


@pytest.mark.ac("AC-48.14")
@pytest.mark.parametrize("malo", ["a" * 25, "●", "   ", "p u t o", "Ana\x1b[2J"], ids=ascii)
async def test_el_apodo_nuevo_sigue_las_reglas_del_telefono(noche: Noche, malo: str) -> None:
    antes = await _foto(noche)
    async with noche.fabrica() as s:
        with pytest.raises(Rechazo) as fallo:
            await derechos.corregir(s, Numero(Clase.comensal, noche.ana.miembro_id), malo)
    assert str(fallo.value) == (
        "No se corrigió nada: ese apodo no se puede usar. Lleva 24 letras como mucho, sin insultos ni "
        "signos que no se ven."
    )
    assert await _foto(noche) == antes


@pytest.mark.ac("AC-48.14")
@pytest.mark.parametrize("clase", [Clase.uso, Clase.personal, Clase.dueno])
async def test_solo_se_corrige_el_apodo_de_quien_comio(noche: Noche, clase: Clase) -> None:
    quien = {
        Clase.uso: noche.ana.miembro_id,
        Clase.personal: noche.local.persona_id,
        Clase.dueno: noche.local.dueno_id,
    }[clase]
    antes = await _foto(noche)
    async with noche.fabrica() as s:
        with pytest.raises(Rechazo, match="empieza con «comensal-»"):
            await derechos.corregir(s, Numero(clase, quien), "Ana")
    assert await _foto(noche) == antes


# ---------------------------------------------------------------------------
# Lo que enseña no sale por otro lado
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-48.1")
async def test_un_fallo_de_la_base_no_dice_nada_de_la_persona(url_bd: str, tmp_path: Path) -> None:
    """Un error de verdad, con la fila entera en su mensaje, como los que da PostgreSQL."""
    async with base_desechable(url_bd, "fallo") as url:
        await asyncio.to_thread(alembic, "upgrade", "head", url=url)
        motor = create_async_engine(url, poolclass=NullPool)
        async with AsyncSession(motor) as s:
            donde = await local(s)
            mesa = await abrir_mesa(s, donde, _a_las(14))
            v = await sentar(s, donde, mesa, "Ana", (NOTA_DE_ANA,), llego=_a_las(14))
            await pagar_y_liberar(s, mesa, fin=_a_las(15))
            await ejecutar(
                s,
                "CREATE FUNCTION falla() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN "
                "RAISE EXCEPTION 'no se pudo: %', OLD USING DETAIL = OLD::text; END $$",
            )
            await ejecutar(
                s,
                "CREATE TRIGGER falla BEFORE UPDATE ON item_orden FOR EACH ROW "
                "EXECUTE FUNCTION falla()",
            )
            await s.commit()
        r = await comando(tmp_path, url, "quitar", _numero(v), "--confirmo", "QUITAR")
        assert (r.returncode, r.stdout) == (1, "")
        assert r.stderr == (
            "No se pudo terminar (DBAPIError).\n"
            "Quizá sí se quitó: corre otra vez la misma línea. Repetirla no quita nada de más.\n"
        )
        async with AsyncSession(motor) as s:
            assert "Ana" in str(await foto(s)), "o todo o nada"
        await motor.dispose()
    assert list(tmp_path.iterdir()) == []


async def test_si_la_base_no_responde_no_dice_adonde_iba(tmp_path: Path) -> None:
    url = "postgresql+asyncpg://quien:nadie@127.0.0.1:9/carta_test"
    r = await comando(tmp_path, url, "quitar", f"comensal-{'0' * 8}-0000-4000-8000-{'0' * 12}")
    assert (r.returncode, r.stdout) == (1, "")
    assert re.fullmatch(
        r"No se pudo terminar \(\w+\)\.\nNo se cambió nada\. Espera unos minutos y corre otra vez la "
        r"misma línea\.\n",
        r.stderr,
    )


async def test_un_numero_que_no_es_de_nadie(
    url_bd: str, esquema_migrado: str, tmp_path: Path
) -> None:
    nadie = f"comensal-{'0' * 8}-0000-4000-8000-{'0' * 12}"
    r = await comando(tmp_path, url_bd, "quitar", nadie, "--confirmo", "QUITAR")
    assert (r.returncode, r.stdout) == (1, "")
    assert r.stderr == "Ese número no es de nadie en esta base. No se cambió nada.\n"


def test_lo_que_hay_de_un_dia_no_depende_de_cuando_corre() -> None:
    assert _a_las(14) < datetime.now(UTC) - timedelta(days=30)
