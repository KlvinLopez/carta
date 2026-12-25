"""T-4.78: las comandas pendientes son las de una **sesión viva**. Las de una mesa ya cerrada se
quedan en la base (regla dura 8) y dejan de viajar a cada teléfono del personal y del dueño
(hallazgo 2 de `docs/plan/perf/2026-12-25-revision-cruzada-v0.3.0.md`).

Los dos caminos que leen las pendientes: la foto del piso (sin `estado`) y
`comanda.comandas_pendientes` (`?estado=abierta|atendida`).
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any
from uuid import UUID

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Mesa, Platillo, Restaurante
from app.services import avisos
from app.services import comanda as servicio_comanda
from app.services import sesion as servicio_sesion
from tests.auth_pruebas import cabecera_de as cabecera_admin
from tests.ciclo_pruebas import mesa_con_ronda
from tests.conftest import Fabrica
from tests.integration.test_sentencias_del_piso import (
    FASES,
    Piso,
    _atendida_por_dueno,
    _libre,
    armar_piso,
)
from tests.personal_pruebas import cabecera_de

OP = "/api/v1/op"
A = "/api/v1/admin"
# Escritas aquí a propósito, no leídas de `sesion.ESTADOS_VIVOS`: quitar una de la constante
# tiene que poner esto en rojo.
FASES_VIVAS = ("activa", "lista_para_enviar", "cuenta_cerrada", "pagada")


@pytest.fixture
def memoria_viva() -> Iterator[None]:
    avisos.memoria_piso.vida = servicio_sesion.VIDA_ESTADO_CON_ESCUCHA_SEGUNDOS
    avisos.memoria_piso.vaciar()
    yield
    avisos.memoria_piso.vida = 0.0
    avisos.memoria_piso.vaciar()


async def _piso(sesion: AsyncSession, mesas: int) -> Piso:
    return await armar_piso(sesion, mesas=mesas, fases=(_libre,), baja=False)


async def _rondas(
    p: Piso, mesa: Mesa, sesion_id: UUID, estados: tuple[str, ...] = ("abierta", "atendida")
) -> list[str]:
    """Una ronda por estado, de la primera a la última; devuelve sus ids en ese orden."""
    ana = await p.comensal(sesion_id, "Ana", 900)
    ids = []
    for secuencia, estado in enumerate(estados, start=1):
        orden = await p.orden(sesion_id, ana, "enviada", items=((0, secuencia, None, False),))
        ids.append(
            str(
                await p.comanda(
                    mesa, sesion_id, [orden], secuencia, estado, hace_s=600 - secuencia * 10
                )
            )
        )
    return ids


async def _terminar(p: Piso, sesion_id: UUID, estado: str = "cerrada") -> None:
    await p.sesion.execute(
        text("UPDATE sesion_grupal SET estado = :e, fin = now() WHERE id = :s"),
        {"e": estado, "s": sesion_id},
    )


async def _mesa_cerrada(p: Piso, mesa: Mesa, estado: str = "cerrada") -> list[str]:
    sesion_id = await p.abrir(mesa)
    ids = await _rondas(p, mesa, sesion_id)
    await _terminar(p, sesion_id, estado)
    return ids


async def _cabeceras(p: Piso) -> tuple[dict[str, str], dict[str, str]]:
    """La de Marisol (con su aparato) y la de la dueña."""
    return await cabecera_de(p.sesion, p.persona), cabecera_admin(p.usuario.firebase_uid)


def _panel(p: Piso) -> str:
    return f"{A}/restaurantes/{p.restaurante.id}"  # las lecturas, sin `/pedidos`


def _ids(respuesta: Response) -> list[str]:
    assert respuesta.status_code == 200, respuesta.text
    return [c["id"] for c in respuesta.json()["comandas"]]


async def _las_dos_pantallas(
    cliente: AsyncClient, p: Piso, op: dict[str, str], dueno: dict[str, str]
) -> tuple[list[str], list[str]]:
    return (
        _ids(await cliente.get(f"{OP}/comandas", headers=op)),
        _ids(await cliente.get(f"{_panel(p)}/comandas", headers=dueno)),
    )


async def _estados_en_la_base(sesion: AsyncSession, ids: list[str]) -> list[str]:
    filas = await sesion.execute(
        text("SELECT id, estado::text FROM comanda WHERE id = ANY(CAST(:ids AS uuid[]))"),
        {"ids": ids},
    )
    por_id = {str(fila.id): fila.estado for fila in filas}
    return [por_id[i] for i in ids]


@pytest.mark.ac("AC-13.1")
async def test_las_rondas_de_una_mesa_cerrada_no_son_pendientes(
    cliente: AsyncClient, sesion: AsyncSession
) -> None:
    piso = await _piso(sesion, 3)
    viva, cerrada, cancelada = piso.mesas
    abierta, atendida = await _rondas(piso, viva, await piso.abrir(viva))
    vieja = await piso.abrir(cerrada)
    estados = ("abierta", "atendida", "servida", "cancelada")
    de_la_cerrada = await _rondas(piso, cerrada, vieja, estados)
    await _terminar(piso, vieja)
    await _mesa_cerrada(piso, cancelada, "cancelada")  # tampoco es una sesión viva
    op, dueno = await _cabeceras(piso)
    await sesion.commit()

    assert await _las_dos_pantallas(cliente, piso, op, dueno) == ([abierta, atendida],) * 2
    for estado, esperada in (("abierta", abierta), ("atendida", atendida)):
        respuesta = await cliente.get(f"{OP}/comandas?estado={estado}", headers=op)
        assert _ids(respuesta) == [esperada], estado
    # El historial no cambia: lo servido y lo cancelado de la mesa cerrada siguen ahí.
    servidas = await cliente.get(f"{OP}/comandas?estado=servida", headers=op)
    assert _ids(servidas) == [de_la_cerrada[2]]
    canceladas = await servicio_comanda.comandas_pendientes(
        sesion, piso.restaurante.id, "cancelada"
    )
    assert [str(c.id) for c in canceladas.comandas] == [de_la_cerrada[3]]
    # Ninguna fila se toca (regla dura 8).
    assert await _estados_en_la_base(sesion, de_la_cerrada) == list(estados)


@pytest.mark.ac("AC-13.1")
async def test_una_mesa_reutilizada_solo_ensena_lo_del_grupo_de_ahora(
    cliente: AsyncClient, sesion: AsyncSession
) -> None:
    piso = await _piso(sesion, 1)
    (mesa,) = piso.mesas
    await _mesa_cerrada(piso, mesa)
    ahora = await _rondas(piso, mesa, await piso.abrir(mesa))
    op, dueno = await _cabeceras(piso)
    await sesion.commit()

    assert await _las_dos_pantallas(cliente, piso, op, dueno) == (ahora, ahora)
    for estado, esperada in zip(("abierta", "atendida"), ahora, strict=True):
        respuesta = await cliente.get(f"{OP}/comandas?estado={estado}", headers=op)
        assert _ids(respuesta) == [esperada], estado


@pytest.mark.ac("AC-13.1")
@pytest.mark.parametrize("fase", FASES_VIVAS)
async def test_una_ronda_sin_servir_sigue_pendiente_mientras_la_mesa_viva(
    cliente: AsyncClient, sesion: AsyncSession, fase: str
) -> None:
    piso = await _piso(sesion, 2)
    viva, cerrada = piso.mesas
    rondas = await _rondas(piso, viva, await piso.abrir(viva, fase))
    await _mesa_cerrada(piso, cerrada)
    op, dueno = await _cabeceras(piso)
    await sesion.commit()

    assert await _las_dos_pantallas(cliente, piso, op, dueno) == (rondas, rondas)
    for estado, esperada in zip(("abierta", "atendida"), rondas, strict=True):
        respuesta = await cliente.get(f"{OP}/comandas?estado={estado}", headers=op)
        assert _ids(respuesta) == [esperada], estado


@pytest.mark.ac("AC-13.1")
async def test_las_rondas_viejas_no_cambian_ni_el_cuerpo_ni_la_version(
    cliente: AsyncClient, sesion: AsyncSession
) -> None:
    piso = await _piso(sesion, 3)
    viva, otra, libre = piso.mesas
    await _mesa_cerrada(piso, otra)  # una de antes, para que la mesa no estrene historia
    await _rondas(piso, viva, await piso.abrir(viva))
    op, dueno = await _cabeceras(piso)
    await sesion.commit()
    rutas = (
        (f"{OP}/comandas", op),
        (f"{_panel(piso)}/comandas", dueno),
        (f"{OP}/mesas", op),
        (f"{_panel(piso)}/mesas-vivo", dueno),
    )

    async def lecturas() -> list[tuple[bytes, str]]:
        respuestas = [await cliente.get(ruta, headers=cabecera) for ruta, cabecera in rutas]
        assert [r.status_code for r in respuestas] == [200] * len(rutas)
        return [(r.content, r.headers["etag"]) for r in respuestas]

    antes = await lecturas()
    for mesa in (viva, otra, libre):
        await _terminar_de_golpe(piso, mesa)
    await sesion.commit()

    assert await lecturas() == antes


async def _terminar_de_golpe(p: Piso, mesa: Mesa) -> None:
    """Un grupo que ya se fue y dejó dos rondas sin servir: una sesión cerrada desde que nace
    (la mesa viva ya tiene la suya: INV-1)."""
    sesion_id = await p.sesion.scalar(
        text(
            "INSERT INTO sesion_grupal (mesa_id, restaurante_id, estado, fin) "
            "VALUES (:m, :r, 'cerrada', now()) RETURNING id"
        ),
        {"m": mesa.id, "r": p.restaurante.id},
    )
    await _rondas(p, mesa, sesion_id)


@pytest.mark.ac("AC-13.1")
async def test_liberar_saca_la_ronda_y_cambia_la_version_con_la_memoria_encendida(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    platillo: Platillo,
    fabrica_mesa: Fabrica,
    fabrica_personal: Fabrica,
    fabrica_operador: Fabrica,
    memoria_viva: None,
) -> None:
    marisol = await fabrica_personal(restaurante)
    operador = await fabrica_operador(restaurante)
    uid = await sesion.scalar(
        text("SELECT firebase_uid FROM usuario WHERE id = :u"), {"u": operador.usuario_id}
    )
    siete, tres = [await fabrica_mesa(restaurante, numero=n) for n in (7, 3)]
    se_va = await mesa_con_ronda(sesion, siete, platillo.id, servir=False)
    se_queda = await mesa_con_ronda(sesion, tres, platillo.id, servir=False)
    op, dueno = await cabecera_de(sesion, marisol), cabecera_admin(uid)
    panel = f"{A}/restaurantes/{restaurante.id}"
    antes = await cliente.get(f"{OP}/comandas", headers=op)
    piso_antes = await cliente.get(f"{OP}/mesas", headers=op)
    assert len(_ids(antes)) == 2
    vieja = next(
        c["id"] for c in antes.json()["comandas"] if c["sesion_id"] == str(se_va.sesion_id)
    )

    liberada = await cliente.post(
        f"{panel}/pedidos/mesas/{siete.id}/liberar",
        headers=dueno,
        json={"sesion_id": str(se_va.sesion_id), "con_cargos": True},
    )
    assert liberada.status_code == 200, liberada.text

    despues = await cliente.get(
        f"{OP}/comandas", headers={**op, "If-None-Match": antes.headers["etag"]}
    )
    assert despues.status_code == 200
    assert [c["sesion_id"] for c in despues.json()["comandas"]] == [str(se_queda.sesion_id)]
    assert _ids(await cliente.get(f"{panel}/comandas", headers=dueno)) == _ids(despues)
    piso_despues = await cliente.get(
        f"{OP}/mesas", headers={**op, "If-None-Match": piso_antes.headers["etag"]}
    )
    assert piso_despues.status_code == 200  # cerrar una mesa cambia la versión
    # La fila sigue como estaba y por id responde lo de siempre.
    assert await _estados_en_la_base(sesion, [vieja]) == ["abierta"]
    for accion, estado in (("atender", "atendida"), ("servir", "servida")):
        respuesta = await cliente.post(f"{OP}/comandas/{vieja}/{accion}", headers=op)
        assert respuesta.status_code == 200, respuesta.text
        assert respuesta.json()["estado"] == estado


@pytest.mark.ac("AC-13.1")
async def test_una_mesa_liberada_a_mitad_de_la_lectura_no_deja_la_lista_incoherente(
    sesion: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """La liberan justo después de la sentencia de las mesas. La foto dice en sus dos partes lo
    mismo (la mesa ocupada **y** su ronda) y la siguiente lectura, la que provoca el aviso de
    esa escritura, ya no trae ninguna de las dos. Con las pendientes filtradas por otra lectura
    del estado de la sesión, la primera enseñaría la mesa con una ronda que no está en la lista."""
    piso = await _piso(sesion, 1)
    (mesa,) = piso.mesas
    sesion_id = await piso.abrir(mesa)
    (ronda,) = await _rondas(piso, mesa, sesion_id, ("abierta",))
    await sesion.commit()
    ejecutar = sesion.execute

    async def con_liberacion(sentencia: Any, *args: Any, **kwargs: Any) -> Any:
        resultado = await ejecutar(sentencia, *args, **kwargs)
        if sentencia is servicio_comanda._SQL_PISO:
            await ejecutar(
                text("UPDATE sesion_grupal SET estado = 'cerrada', fin = now() WHERE id = :s"),
                {"s": sesion_id},
            )
        return resultado

    monkeypatch.setattr(sesion, "execute", con_liberacion)
    a_medias = await servicio_comanda.leer_foto(sesion, piso.restaurante.id)
    monkeypatch.setattr(sesion, "execute", ejecutar)
    despues = await servicio_comanda.leer_foto(sesion, piso.restaurante.id)

    (vista,) = a_medias.contenido["mesas"]
    assert (vista["estado"], vista["ultima_comanda"]["id"]) == ("abierta", ronda)
    armadas = servicio_comanda._comandas_de_la_foto(a_medias)
    assert armadas is not None
    assert [(str(c.id), str(c.sesion_id)) for c in armadas[0].comandas] == [
        (ronda, vista["sesion_id"])
    ]
    (libre,) = despues.contenido["mesas"]
    assert (libre["estado"], libre["ultima_comanda"]) == ("libre", None)
    armadas = servicio_comanda._comandas_de_la_foto(despues)
    assert armadas is not None and armadas[0].comandas == []
    assert despues.huella != a_medias.huella


@pytest.mark.ac("AC-13.1")
async def test_el_nombre_del_dueno_que_atendio_sale_en_las_pendientes(
    cliente: AsyncClient, sesion: AsyncSession
) -> None:
    """La foto lee ese nombre con las mesas, y sólo sabe de quién porque antes leyó las
    pendientes. Aquí nadie ha marcado una mesa, que es la otra razón para leerlo."""
    piso = await armar_piso(sesion, mesas=1, fases=(_atendida_por_dueno,), baja=False)
    cabecera = await cabecera_de(sesion, piso.persona)

    respuesta = await cliente.get(f"{OP}/comandas", headers=cabecera)

    assert respuesta.status_code == 200, respuesta.text
    assert [(c["estado"], c["atendida_por"]) for c in respuesta.json()["comandas"]] == [
        ("atendida", "Doña Rosa")
    ]


@pytest.mark.ac("AC-13.1")
async def test_la_foto_y_la_lectura_sin_estado_dan_lo_mismo(sesion: AsyncSession) -> None:
    """Sin `estado` hay dos caminos (la foto y `comandas_pendientes`, el de un restaurante sin
    foto) y dan el mismo cuerpo, con las mesas cerradas, la reutilizada y la de baja."""
    piso = await armar_piso(sesion, mesas=len(FASES))

    foto = await servicio_comanda.leer_foto(sesion, piso.restaurante.id)
    armadas = servicio_comanda._comandas_de_la_foto(foto)
    sin_foto = await servicio_comanda.comandas_pendientes(sesion, piso.restaurante.id)

    assert armadas is not None and armadas[0].comandas
    assert armadas[0].model_dump_json() == sin_foto.model_dump_json()
