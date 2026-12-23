"""T-3.8: hora y autor de cada paso del ciclo (Spec 001 US-35).

Las marcas no se sobrescriben (AC-35.1, AC-35.2), dan las medidas de la mesa (AC-35.3), una mesa
liberada sin pago no entra en los promedios (AC-35.4) y no llevan nada del comensal (AC-35.5).
`marca_ciclo.ocurrido_en` lo fija la base con la hora de la transacción: en una prueba (una sola
transacción) todas las marcas tienen la misma hora, así que las medidas se prueban con `tiempos`
sobre horas dadas y el orden con `historial`, que desempata por el orden del ciclo.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import inspect
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import MarcaCiclo, Mesa, Platillo, Restaurante
from app.services import ciclo
from tests.ciclo_pruebas import de_operador, de_personal, marcas, mesa_con_ronda
from tests.conftest import Fabrica


def _h(hora: str) -> datetime:
    horas, minutos = (int(x) for x in hora.split(":"))
    return datetime(2026, 11, 20, horas, minutos, tzinfo=UTC)


@pytest.mark.ac("AC-35.1", "AC-35.2")
async def test_la_mesa_7_guarda_cada_paso_con_su_autor_sin_sobrescribir(
    sesion: AsyncSession,
    mesa: Mesa,
    platillo: Platillo,
    fabrica_personal: Fabrica,
    restaurante: Restaurante,
) -> None:
    marisol = await fabrica_personal(restaurante, nombre="Marisol")
    autor = de_personal(marisol.id)
    m7 = await mesa_con_ronda(sesion, mesa, platillo.id, 2)
    ana, beto = m7.comensales
    await ciclo.cerrar_mi_cuenta(sesion, ana)
    await ciclo.cerrar_mi_cuenta(sesion, beto)
    # Marisol reabre la de Beto (pidió otro café) y él la vuelve a cerrar: la primera
    # «cuenta cerrada» de la mesa queda en la historia y la definitiva es la segunda.
    await ciclo.reabrir_cuenta(sesion, m7.restaurante_id, m7.sesion_id, beto.miembro_id, autor)
    await ciclo.cerrar_mi_cuenta(sesion, beto)
    for invitado in (ana, beto):
        await ciclo.validar_pago(
            sesion, m7.restaurante_id, m7.sesion_id, invitado.miembro_id, autor
        )
    await ciclo.mesa_limpia(sesion, m7.restaurante_id, m7.sesion_id, autor)
    historial = await ciclo.historial(sesion, m7.sesion_id, restaurante_id=m7.restaurante_id)
    pasos = [(h.paso, h.autor.tipo, h.autor.nombre) for h in historial]
    assert pasos[0] == ("primer_escaneo", "comensal", None)
    assert ("comanda", "comensal", None) in pasos
    assert [p for p, _, _ in pasos].count("cuenta_cerrada_comensal") == 3
    assert [p for p, _, _ in pasos].count("cuenta_cerrada_mesa") == 2
    assert ("cuenta_reabierta_comensal", "personal", "Marisol") in pasos
    assert ("mesa_reabierta", "personal", "Marisol") in pasos
    assert pasos[-2:] == [
        ("mesa_pagada", "personal", "Marisol"),
        ("mesa_limpia", "personal", "Marisol"),
    ]
    validados = [h for h in historial if h.paso == "pago_validado"]
    assert {h.miembro_id for h in validados} == {ana.miembro_id, beto.miembro_id}
    assert all(h.ocurrido_en is not None for h in historial)


@pytest.mark.ac("AC-35.3")
def test_las_medidas_de_la_mesa_7() -> None:
    """De las 20:58 a las 23:50: total 2 h 52, consumo 2 h 12, cobro 25 min, preparación 15."""
    medidas = ciclo.tiempos(
        [
            ("primer_escaneo", _h("20:58")),
            ("comanda", _h("21:05")),
            ("cuenta_cerrada_mesa", _h("23:10")),
            ("mesa_pagada", _h("23:35")),
            ("mesa_limpia", _h("23:50")),
        ]
    )
    assert medidas.total == timedelta(hours=2, minutes=52)
    assert medidas.consumo == timedelta(hours=2, minutes=12)
    assert medidas.cobro == timedelta(minutes=25)
    assert medidas.preparacion == timedelta(minutes=15)
    assert medidas.checkout_a_limpia == timedelta(minutes=40)
    assert medidas.en_promedios


@pytest.mark.ac("AC-35.2", "AC-35.3")
def test_tras_reabrir_cuenta_el_cierre_definitivo() -> None:
    """Marisol reabrió a las 23:12: el cierre de las 23:10 queda en la historia y el
    definitivo es el de las 23:20."""
    medidas = ciclo.tiempos(
        [
            ("primer_escaneo", _h("20:58")),
            ("cuenta_cerrada_mesa", _h("23:10")),
            ("mesa_reabierta", _h("23:12")),
            ("cuenta_cerrada_mesa", _h("23:20")),
            ("mesa_pagada", _h("23:35")),
            ("mesa_limpia", _h("23:50")),
        ]
    )
    assert medidas.consumo == timedelta(hours=2, minutes=22)
    assert medidas.cobro == timedelta(minutes=15)


@pytest.mark.ac("AC-35.3")
def test_sin_un_paso_su_medida_no_existe() -> None:
    medidas = ciclo.tiempos([("primer_escaneo", _h("20:58"))])
    assert (medidas.total, medidas.consumo, medidas.cobro, medidas.preparacion) == (None,) * 4
    assert medidas.checkout_a_limpia is None


@pytest.mark.ac("AC-35.4")
async def test_una_liberacion_forzada_no_entra_en_promedios(
    sesion: AsyncSession,
    mesa: Mesa,
    platillo: Platillo,
    fabrica_operador: Fabrica,
    restaurante: Restaurante,
) -> None:
    lupe = await fabrica_operador(restaurante)
    m7 = await mesa_con_ronda(sesion, mesa, platillo.id, 1)
    await ciclo.liberar(
        sesion, m7.restaurante_id, m7.sesion_id, de_operador(lupe.usuario_id), con_cargos=True
    )
    assert not (
        await ciclo.tiempos_de_la_mesa(sesion, m7.sesion_id, restaurante_id=m7.restaurante_id)
    ).en_promedios
    assert ciclo.tiempos([("liberada_con_cargos", _h("23:00"))]).en_promedios is False
    assert ciclo.tiempos([("liberada_sin_cargos", _h("23:00"))]).en_promedios is True


@pytest.mark.ac("AC-35.5")
async def test_ninguna_marca_lleva_datos_del_comensal(
    sesion: AsyncSession, mesa: Mesa, platillo: Platillo
) -> None:
    columnas = {c.key for c in inspect(MarcaCiclo).columns}
    assert columnas == {
        "id",
        "restaurante_id",
        "sesion_id",
        "miembro_id",
        "comanda_id",
        "paso",
        "autor",
        "autor_personal_id",
        "autor_usuario_id",
        "ocurrido_en",
    }
    m7 = await mesa_con_ronda(sesion, mesa, platillo.id, 1)
    ana = m7.comensales[0]
    await ciclo.cerrar_mi_cuenta(sesion, ana, propina_centavos=500)
    await ciclo.avisar_pago(sesion, ana)
    del_comensal = [m for m in await marcas(sesion, m7.sesion_id) if m.autor == "comensal"]
    assert {m.paso for m in del_comensal} >= {
        "primer_escaneo",
        "cuenta_cerrada_comensal",
        "pago_avisado",
    }
    for marca in del_comensal:
        assert (marca.autor_personal_id, marca.autor_usuario_id) == (None, None)
    for paso in await ciclo.historial(sesion, m7.sesion_id, restaurante_id=m7.restaurante_id):
        assert paso.autor.nombre is None
        assert "Comensal" not in paso.model_dump_json()
