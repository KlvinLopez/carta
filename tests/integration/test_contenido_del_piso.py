"""T-4.32 (ronda de revisión): **qué** dice la foto del piso, con valores concretos.

T-4.30 comparaba la foto con el código de antes; al retirar la comparación quedó sólo la cuenta
de sentencias. Aquí se fija, fase por fase, lo que ve el personal y lo que entra en la versión de
la línea, sin comparar un código con otro: sobre el restaurante de `test_sentencias_del_piso`.
"""

from __future__ import annotations

from collections import Counter
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Mesa
from app.services import comanda as servicio_comanda
from tests.integration.test_sentencias_del_piso import FASES, Piso, armar_piso


async def _armando_vacia(p: Piso, m: Mesa) -> None:
    """Sólo una orden «armándose» sin un platillo: nadie tiene nada sin confirmar."""
    s = await p.abrir(m)
    a = await p.comensal(s, "Xime", 500)
    await p.orden(s, a)


async def _llave_de_la_anterior(p: Piso, m: Mesa) -> None:
    """La llave de la sesión anterior, sin vencer: no mete a nadie a la de ahora."""
    anterior = await p.abrir(m)
    await p.llave(m, anterior, vence_min=9)
    await p.sesion.execute(
        text("UPDATE sesion_grupal SET estado = 'cerrada', fin = now() WHERE id = :s"),
        {"s": anterior},
    )
    s = await p.abrir(m)
    await p.comensal(s, "Yael", 100)


FASES_PROPIAS = (*FASES, _armando_vacia, _llave_de_la_anterior)

# Mesa (su número es el lugar de la fase en `FASES_PROPIAS`): estado, comensales, listos, avisos
# de pago, llamadas, platillos sin confirmar, dudas y la última comanda (secuencia, estado).
FilaEsperada = tuple[str, int, int, int, int, bool, int, tuple[int, str] | None]
MESAS: dict[int, FilaEsperada] = {
    1: ("libre", 0, 0, 0, 0, False, 0, None),  # _libre
    2: ("abierta", 2, 0, 0, 1, True, 0, None),  # _armando: la flotante no cuenta
    3: ("abierta", 2, 2, 0, 0, False, 0, None),  # _lista: ni retirados ni órdenes cerradas
    4: ("abierta", 2, 0, 0, 1, True, 0, (1, "abierta")),  # _enviada
    5: ("abierta", 2, 0, 0, 0, False, 0, (1, "atendida")),  # _atendida
    6: ("abierta", 2, 1, 0, 0, False, 0, (2, "abierta")),  # _servida_y_otra
    7: ("abierta", 1, 0, 0, 0, False, 0, (1, "cancelada")),  # _cancelada
    8: ("cuenta_cerrada", 2, 0, 1, 1, False, 0, (1, "servida")),  # _cuenta_cerrada
    9: ("pagada", 1, 0, 0, 0, False, 0, (1, "servida")),  # _pagada: el aviso ya se validó
    10: ("abierta", 3, 0, 0, 0, False, 2, None),  # _dudas_y_llave: dos comensales, tres votos
    11: ("abierta", 1, 1, 1, 0, False, 0, None),  # _avisos_de_pago: el retirado no suma
    12: ("libre", 0, 0, 0, 0, False, 0, None),  # _libre_con_llave
    13: ("libre", 0, 0, 0, 0, False, 0, None),  # _libre_llave_vencida
    14: ("libre", 0, 0, 0, 0, False, 0, None),  # _marcada_personal
    15: ("libre", 0, 0, 0, 0, False, 0, None),  # _marcada_dueno
    16: ("libre", 0, 0, 0, 0, False, 0, None),  # _cerrada_con_pendiente
    17: ("abierta", 1, 0, 0, 0, True, 0, None),  # _reutilizada: la comanda era de la anterior
    18: ("abierta", 1, 0, 0, 0, False, 0, None),  # _llave_sustituida
    19: ("abierta", 1, 0, 0, 0, False, 0, (1, "atendida")),  # _atendida_por_dueno
    20: ("abierta", 1, 0, 0, 0, False, 0, None),  # _armando_vacia
    21: ("abierta", 1, 0, 0, 0, False, 0, None),  # _llave_de_la_anterior
}
DE_BAJA = len(FASES_PROPIAS) + 1  # la mesa de baja con la sesión aún viva


async def _piso(sesion: AsyncSession) -> Piso:
    return await armar_piso(sesion, mesas=len(FASES_PROPIAS), fases=FASES_PROPIAS)


async def _alias(sesion: AsyncSession, restaurante_id: UUID) -> dict[UUID, str]:
    filas = await sesion.execute(
        text(
            "SELECT m.id, m.alias FROM miembro_sesion m "
            "JOIN sesion_grupal s ON s.id = m.sesion_id WHERE s.restaurante_id = :r"
        ),
        {"r": restaurante_id},
    )
    return {fila.id: fila.alias for fila in filas}


async def _lo_de_la_version(sesion: AsyncSession, restaurante_id: UUID) -> dict[str, Any]:
    lectura = await servicio_comanda._leer_piso(sesion, restaurante_id, con_pendientes=True)
    return servicio_comanda._lo_que_cambia_el_piso(lectura, lectura.pendientes, lectura.items)


async def test_cada_mesa_del_piso_dice_lo_suyo(sesion: AsyncSession) -> None:
    piso = await _piso(sesion)

    foto = await servicio_comanda.leer_foto(sesion, piso.restaurante.id)

    mesas = {m["numero"]: m for m in foto.contenido["mesas"]}
    assert sorted(mesas) == list(MESAS)  # la mesa de baja no sale en el piso
    for numero, esperada in MESAS.items():
        m = mesas[numero]
        ultima = m["ultima_comanda"]
        assert (
            m["estado"],
            m["comensales"],
            m["listos"],
            m["avisos_pagado"],
            m["llamadas_pendientes"],
            m["platillos_sin_confirmar"],
            m["dudas"],
            None if ultima is None else (ultima["secuencia"], ultima["estado"]),
        ) == esperada, f"mesa {numero}"
    assert [n for n, m in mesas.items() if m["entrada_cerrada"]] == [3]

    llaves = {
        n: (ll["cupo"], ll["entradas"], ll["dada_por"])
        for n, m in mesas.items()
        if (ll := m["llave_en_curso"]) is not None
    }
    # Ni la del comensal, ni la sustituida, ni la vencida, ni la de una sesión que ya terminó.
    assert llaves == {10: (4, 2, "personal"), 12: (4, 1, "operador")}
    marcas = {
        n: (marca["por"], marca["por_nombre"])
        for n, m in mesas.items()
        if (marca := m["marcada"]) is not None
    }
    assert marcas == {14: ("personal", "Marisol"), 15: ("dueno", "Doña Rosa")}


async def test_las_pendientes_salen_de_la_mas_antigua_a_la_mas_nueva(sesion: AsyncSession) -> None:
    """Se escriben en otro orden que el de sus horas; las empatadas van juntas."""
    piso = await _piso(sesion)
    foto = await servicio_comanda.leer_foto(sesion, piso.restaurante.id)
    armadas = servicio_comanda._comandas_de_la_foto(foto)
    assert armadas is not None
    numeros = dict(
        (
            await sesion.execute(
                text("SELECT id, numero FROM mesa WHERE restaurante_id = :r"),
                {"r": piso.restaurante.id},
            )
        ).all()
    )

    orden = [numeros[c.mesa_id] for c in armadas[0].comandas]

    # La de la mesa 16 (hace 100 min) es de una mesa ya cerrada: no es pendiente (T-4.78).
    assert set(orden[:2]) == {5, 19}  # hace 15 min
    assert set(orden[2:4]) == {4, 6}  # hace 10 min
    assert orden[4:] == [DE_BAJA]  # hace 8 min


async def test_lo_que_entra_en_la_version_de_la_linea(sesion: AsyncSession) -> None:
    """Llamadas, avisos de pago, dudas, ítems y el estado de cada orden: lo que no cambia el
    contenido de una mesa y aun así debe avisar."""
    piso = await _piso(sesion)
    rid = piso.restaurante.id
    alias = await _alias(sesion, rid)
    mesa_de_la_llamada = dict(
        (
            await sesion.execute(
                text(
                    "SELECT ll.id, m.numero FROM llamada_mesero ll "
                    "JOIN mesa m ON m.id = ll.mesa_id WHERE ll.restaurante_id = :r"
                ),
                {"r": rid},
            )
        ).all()
    )

    version = await _lo_de_la_version(sesion, rid)

    # La de la mesa de baja no la sirve `GET /op/comandas`, así que tampoco cuenta.
    assert sorted(mesa_de_la_llamada[UUID(i)] for i in version["llamadas"]) == [2, 4, 8]
    # Todo «ya pagué» sin validar, también el de un retirado y el de la mesa de baja.
    assert sorted(alias[UUID(i)] for i in version["pagos"]) == ["Hugo", "Olga", "Pepe", "Rita"]
    # Quién lo dijo y de quién: cambiar sólo quién lo dijo también cambia la versión.
    assert sorted((alias[UUID(sobre)], alias[UUID(por)]) for sobre, por in version["dudas"]) == [
        ("Lalo", "Kiko"),
        ("Mia", "Kiko"),
        ("Mia", "Lalo"),
        ("Saúl", "Rita"),
    ]
    # La atendida de la mesa 16, ya cerrada, no cuenta (T-4.78); su fila sigue en la base.
    assert len(version["comandas"]) == 5
    assert Counter(estado for _, estado in version["comandas"]) == {"abierta": 3, "atendida": 2}
    assert (
        await sesion.scalar(
            text(
                "SELECT c.estado::text FROM comanda c JOIN mesa m ON m.id = c.mesa_id "
                "WHERE c.restaurante_id = :r AND m.numero = 16"
            ),
            {"r": rid},
        )
        == "atendida"
    )
    assert Counter(
        (estado, cantidad, notas) for _, estado, cantidad, notas in version["items"]
    ) == Counter(
        [
            ("vigente", 1, None),  # mesa 4, Ana
            ("cancelado_personal", 3, "bien cocido"),  # mesa 4, Ana
            ("vigente", 2, None),  # mesa 4, Beto
            ("vigente", 1, None),  # mesa 5
            ("vigente", 7, None),  # mesa 6
            ("vigente", 6, "para llevar"),  # mesa 6
            ("vigente", 2, None),  # mesa 19
            ("vigente", 1, None),  # la de baja
        ]
    )


async def test_el_estado_de_cada_orden(sesion: AsyncSession) -> None:
    """Una orden vacía no es «armando» (entra en la versión y el detalle la distingue)."""
    piso = await _piso(sesion)
    de_quien = {
        fila.id: (fila.numero, fila.alias)
        for fila in await sesion.execute(
            text(
                "SELECT m.id, me.numero, m.alias FROM miembro_sesion m "
                "JOIN sesion_grupal s ON s.id = m.sesion_id JOIN mesa me ON me.id = s.mesa_id "
                "WHERE s.restaurante_id = :r"
            ),
            {"r": piso.restaurante.id},
        )
    }

    lectura = await servicio_comanda._leer_piso(sesion, piso.restaurante.id)

    estados = Counter((*de_quien[m], e) for m, e in lectura.estados_orden.items())
    assert {k: v for k, v in estados.items() if k[0] in (2, 3, 5, 6, 20)} == {
        (2, "Ana", "armando"): 1,
        (2, "Beto", "armando_vacia"): 1,  # la flotante no sigue pidiendo
        (3, "Ana", "lista"): 1,
        (3, "Ana", "no_va_a_pedir"): 1,  # confirmada sin platillos
        (5, "Carla", "enviada"): 1,
        (5, "Dani", "no_va_a_pedir"): 1,  # enviada sin comanda
        (6, "Eva", "enviada"): 1,
        (6, "Fito", "lista"): 1,
        (20, "Xime", "armando_vacia"): 1,
    }


async def test_cada_cambio_de_lo_que_no_se_ve_en_la_mesa_cambia_la_version(
    sesion: AsyncSession,
) -> None:
    """La huella, no sólo la lista: cancelar un platillo de una ronda que sigue en la cocina no
    cambia la mesa, y el teléfono tiene que volver a leer las comandas."""
    piso = await _piso(sesion)
    rid = piso.restaurante.id
    antes = await servicio_comanda.leer_foto(sesion, rid)

    await sesion.execute(
        text(
            "UPDATE item_orden SET estado = 'cancelado_personal', cancelado_en = now(), "
            "cancelado_por_personal_id = :p WHERE cantidad = 7"
        ),
        {"p": piso.persona.id},
    )
    despues = await servicio_comanda.leer_foto(sesion, rid)

    assert despues.contenido == antes.contenido
    assert despues.huella != antes.huella
