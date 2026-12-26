"""T-4.108 (AC-48.1 a AC-48.4): buscar y quitar los datos de quien comió, con el comando de verdad.

Lo que cambia se compara fila por fila contra **toda** la base de antes: así se ve también lo que no
debía tocarse, de esa persona y de las demás de su mesa.
"""

from __future__ import annotations

import asyncio
import re
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

from app.services import correcciones, derechos
from app.services.derechos import Clase, Numero
from app.services.entrada import AutorPersonal
from scripts import derechos as guion
from tests.bd_pruebas import alembic, base_desechable
from tests.carreras_pruebas import conexion, corre, espera_a, terminan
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
)

MEXICO = ZoneInfo("America/Mexico_City")
NOTA_DE_ANA = "soy alérgica al cacahuate"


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
La Prueba, mesa 7, 3 de enero de 2026. Ese día la mesa tuvo 2 grupos.

Persona 1 de 2
  Número:        {_numero(noche.ana)}
  Apodo:         Ana
  Mesa:          7
  Llegó:         3 de enero de 2026, 14:02
  Se fue:        3 de enero de 2026, 15:30
  Entró:         con el QR que le enseñaron
  Cuenta:        $385.00, propina $50.00, pagada el 3 de enero de 2026, 15:30
  Llamadas:      0 veces al mesero
  Uso:           3 veces abrió el menú, 4 platillos vistos, 1 búsqueda, 0 veces usó un filtro, \
6 minutos con el menú antes de entrar
  Navegador:     safari
  Pidió:
    14:10  1 × Mole negro, $385.00. Nota: «{NOTA_DE_ANA}»

Para quitar los datos de esta persona, corre otra vez el comando con esto después de «derechos.py»:

quitar {_numero(noche.ana)}

Persona 2 de 2
  Número:        {_numero(noche.otra_ana)}
  Apodo:         ANA 🌮
  Mesa:          7
  Llegó:         3 de enero de 2026, 21:00
  Se fue:        3 de enero de 2026, 22:00
  Entró:         con el QR que le enseñaron
  Cuenta:        $770.00, propina $50.00, pagada el 3 de enero de 2026, 22:00
  Llamadas:      0 veces al mesero
  Uso:           0 veces abrió el menú, 0 platillos vistos, 0 búsquedas, 0 veces usó un filtro, \
6 minutos con el menú antes de entrar
  Navegador:     sin registro
  Pidió:
    21:09  1 × Mole negro, $385.00. Nota: «término medio»
    21:09  1 × Mole negro, $385.00

Para quitar los datos de esta persona, corre otra vez el comando con esto después de «derechos.py»:

quitar {_numero(noche.otra_ana)}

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
        assert "nadie con ese apodo. Ese día la mesa tuvo 0 grupos." in otra_mesa.stderr
    finally:
        await quitar_local(noche.fabrica, ajeno)


@pytest.mark.ac("AC-48.1")
async def test_si_no_coincide_no_dice_quien_mas_estuvo(
    noche: Noche, url_bd: str, tmp_path: Path
) -> None:
    r = await comando(tmp_path, url_bd, *_buscar(noche, "--apodo", "Anabel"))
    assert (r.returncode, r.stdout) == (1, "")
    assert "nadie con ese apodo. Ese día la mesa tuvo 2 grupos." in r.stderr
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
    """Lo que leen las pantallas después de quitarla, con lo de Beto como estaba."""
    from app.services import comanda as servicio_comanda

    async with noche.fabrica() as s:
        mesa = await abrir_mesa(s, noche.local, hace(0))
        ana = await sentar(s, noche.local, mesa, "Ana", (NOTA_DE_ANA,))
        beto = await sentar(s, noche.local, mesa, "Beto", ("sin sal",))
        await comandar(s, noche.local, ana, beto, total=770)
        await s.commit()
    async with noche.fabrica() as s:
        await derechos.quitar(
            s,
            Numero(Clase.comensal, ana.miembro_id),
            hoy=datetime.now(UTC).date(),
            de_todos_modos=True,
        )
    async with noche.fabrica() as s:
        detalle = await servicio_comanda.detalle_de_mesa(s, noche.local.id, noche.local.mesa_id)
    dicho = detalle.model_dump_json()
    assert "Ana" not in dicho and NOTA_DE_ANA not in dicho
    assert '"alias":"Comensal"' in dicho and '"alias":"Beto"' in dicho and "sin sal" in dicho


@pytest.mark.ac("AC-48.3")
@pytest.mark.parametrize(
    ("abierta", "pagada", "motivo"),
    [
        (True, False, "la mesa sigue abierta y su cuenta no está pagada"),
        (True, True, "la mesa sigue abierta"),
        (False, False, "su cuenta no está pagada"),
    ],
)
async def test_no_se_quita_con_la_mesa_abierta_o_sin_pagar_salvo_que_se_insista(
    noche: Noche, url_bd: str, tmp_path: Path, abierta: bool, pagada: bool, motivo: str
) -> None:
    async with noche.fabrica() as s:
        mesa = await abrir_mesa(s, noche.local, hace(0))
        v = await sentar(s, noche.local, mesa, "Eva", ("sin gluten",))
        if pagada:
            await ejecutar(
                s,
                "UPDATE miembro_sesion SET estado = 'pagada', cuenta_cerrada_en = now(), "
                "pago_validado_en = now() WHERE id = :m",
                m=v.miembro_id,
            )
        if not abierta:
            await ejecutar(
                s, "UPDATE sesion_grupal SET estado = 'cerrada', fin = now() WHERE id = :s", s=mesa
            )
        await s.commit()
    antes = await _foto(noche)
    ver = await comando(tmp_path, url_bd, "quitar", _numero(v))
    assert (ver.returncode, ver.stderr) == (0, "")
    assert f"\nTodavía no se puede quitar: {motivo}.\n" in ver.stdout
    r = await comando(tmp_path, url_bd, "quitar", _numero(v), "--confirmo", "QUITAR")
    assert (r.returncode, r.stdout) == (1, "")
    assert r.stderr.startswith(f"No se quitó nada: {motivo}.\n")
    insistir = f"quitar {_numero(v)} --de-todos-modos --confirmo QUITAR"
    assert insistir in r.stderr.splitlines() and insistir in ver.stdout.splitlines()
    assert await _foto(noche) == antes
    r = await comando(tmp_path, url_bd, *insistir.split())
    assert (r.returncode, r.stderr) == (0, "")
    assert await noche.notas(v) == [None]
    assert ("Su mesa sigue abierta" in r.stdout) is abierta


@pytest.mark.ac("AC-48.3")
async def test_lo_que_lo_impide_se_mira_con_la_mesa_ya_tomada(noche: Noche) -> None:
    """Alguien libera la mesa mientras el comando espera su turno: lo que cuenta es cómo quedó."""
    async with noche.fabrica() as s:
        mesa = await abrir_mesa(s, noche.local, hace(0))
        v = await sentar(s, noche.local, mesa, "Eva", ("sin gluten",))
        await s.commit()
    numero = Numero(Clase.comensal, v.miembro_id)

    async def quitar(s: AsyncSession) -> derechos.Quitado:
        return await derechos.quitar(s, numero, hoy=datetime.now(UTC).date())

    async with conexion(noche) as quien_libera:
        await pagar_y_liberar(quien_libera.s, mesa)
        async with corre(noche, quitar) as quita:
            await espera_a(noche, quita.c, quien_libera)
            await quien_libera.s.commit()
            (hecho,) = await terminan(quita)
    assert isinstance(hecho, derechos.Quitado) and hecho.habia


async def test_quitar_y_cancelar_a_la_vez_no_se_abrazan(noche: Noche) -> None:
    """Los dos toman la mesa primero (`orden.py`): el segundo espera y quedan las dos cosas."""
    async with noche.fabrica() as s:
        mesa = await abrir_mesa(s, noche.local, hace(0))
        v = await sentar(s, noche.local, mesa, "Eva", ("sin gluten", "sin sal"))
        await comandar(s, noche.local, v, total=770)
        await s.commit()
    dueno = AutorPersonal(usuario_id=noche.local.dueno_id)
    numero = Numero(Clase.comensal, v.miembro_id)

    async def quitar() -> None:
        async with noche.fabrica() as s:
            await derechos.quitar(s, numero, hoy=datetime.now(UTC).date(), de_todos_modos=True)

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
    assert r.stderr == "Ese número no es de nadie en esta base. No se quitó nada.\n"


def test_lo_que_hay_de_un_dia_no_depende_de_cuando_corre() -> None:
    assert _a_las(14) < datetime.now(UTC) - timedelta(days=30)
