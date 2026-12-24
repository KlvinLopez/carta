"""T-2.3 (revisión de la maestra, A1): con las tablas de la analítica bloqueadas la analítica
no tumba al comensal ni por latencia ni por agotar el pool. Desde T-4.28 (ADR-022) son la
visita, el conteo y los lotes recientes.

Dos conexiones reales (receta de carreras de `/pruebas` §3): el restaurante y la mesa se
confirman de verdad, la aplicación usa su propio pool (sin la transacción de la prueba) y
otra conexión toma `ACCESS EXCLUSIVE` sobre las tablas (lo que haría una migración o un
`VACUUM FULL`). Mientras tanto 40 lotes de eventos simultáneos, el sondeo y una entrada nueva
responden a tiempo: cada escritura de analítica espera como mucho `lock_timeout` (1 s) y sólo
`MAX_ESCRITURAS_SIMULTANEAS` ocupan conexión; las demás se descartan en silencio.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import AsyncIterator
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import ASGITransport, AsyncClient, Response
from sqlalchemy import delete, func, select, text
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from app.db.models import (
    ConteoPlatilloDia,
    LoteAnalitica,
    Mesa,
    Platillo,
    Restaurante,
    VisitaAnalitica,
)
from app.main import app
from app.services import analitica
from app.services.sesion import cache_estados
from tests.borrado_pruebas import borrado_fisico
from tests.fabricas import codigo_de_mesa
from tests.invitado_pruebas import P, con_token, token_de
from tests.llave_pruebas import llave_confirmada
from tests.sitios_pruebas import SITIO_CARTA

# Aperturas repetidas del mismo platillo, a lo largo de la comida (la ventana de un minuto
# se prueba en `test_analitica.py`).
pytestmark = pytest.mark.usefixtures("vistas_espaciadas")


@pytest.fixture
async def mesa_real(motor_pruebas: AsyncEngine) -> AsyncIterator[dict[str, Any]]:
    """Restaurante, dos mesas y un platillo confirmados de verdad; al final se borra el
    restaurante (arrastra mesas, platillos, sesiones, miembros y su analítica)."""
    fabrica = async_sessionmaker(motor_pruebas, expire_on_commit=False)
    async with fabrica() as s:
        restaurante = Restaurante(nombre="Bloqueo", slug=f"bloqueo-{uuid4().hex[:8]}")
        s.add(restaurante)
        await s.flush()
        mesas = [
            Mesa(restaurante_id=restaurante.id, numero=n, codigo_publico=codigo_de_mesa())
            for n in (1, 2)
        ]
        platillo = Platillo(restaurante_id=restaurante.id, nombre="Tlayuda", precio=120, orden=1)
        s.add_all([*mesas, platillo])
        await s.commit()
    try:
        yield {"fabrica": fabrica, "restaurante": restaurante, "mesas": mesas, "platillo": platillo}
    finally:
        cache_estados.vaciar()
        async with fabrica() as s:
            async with borrado_fisico(s):
                await s.execute(delete(Restaurante).where(Restaurante.id == restaurante.id))
            await s.commit()


async def _cronometrado(peticion: Any) -> tuple[Response, float]:
    inicio = time.perf_counter()
    respuesta = await peticion
    return respuesta, time.perf_counter() - inicio


async def test_con_la_tabla_bloqueada_el_comensal_sigue_respondiendo_a_tiempo(
    motor_pruebas: AsyncEngine, mesa_real: dict[str, Any]
) -> None:
    mesa, otra = mesa_real["mesas"]
    transporte = ASGITransport(app=app, raise_app_exceptions=False)
    async with AsyncClient(transport=transporte, base_url=f"http://{SITIO_CARTA}") as c:
        platillo_id = str(mesa_real["platillo"].id)
        entrada = await c.post(
            f"{P}/sesion/entrar",
            json={"llave": await llave_confirmada(mesa.codigo_publico)},  # T-4.22
        )
        assert entrada.status_code == 200
        cookie = con_token(token_de(entrada))
        miembro = UUID(entrada.json()["miembro"]["id"])
        llave_otra = await llave_confirmada(otra.codigo_publico)  # antes de bloquear la tabla

        async with motor_pruebas.connect() as candado:
            await candado.begin()
            await candado.execute(
                text(
                    "LOCK TABLE visita_analitica, conteo_platillo_dia, lote_analitica "
                    "IN ACCESS EXCLUSIVE MODE"
                )
            )
            try:
                eventos = [{"tipo": "menu_view"}, {"tipo": "dish_view", "platillo_id": platillo_id}]
                inicio = time.perf_counter()
                # Sin plazos ni cupo, esto esperaba al candado: el `wait_for` lo hace fallar
                # en vez de colgar la suite.
                resultados = await asyncio.wait_for(
                    asyncio.gather(
                        *(
                            _cronometrado(
                                c.post(
                                    f"{P}/eventos",
                                    # La mitad con `lote_id` (se detiene en el lote) y la
                                    # mitad sin él (en la visita).
                                    json={"eventos": eventos}
                                    if n % 2
                                    else {"lote_id": str(uuid4()), "eventos": eventos},
                                    headers=cookie,
                                )
                            )
                            for n in range(40)
                        ),
                        _cronometrado(c.get(f"{P}/sesion", headers=cookie)),
                        _cronometrado(c.post(f"{P}/sesion/entrar", json={"llave": llave_otra})),
                    ),
                    timeout=10,
                )
                total = time.perf_counter() - inicio
            finally:
                await candado.rollback()

    eventos, (sondeo, t_sondeo), (nueva, t_nueva) = resultados[:40], resultados[40], resultados[41]
    assert [r.status_code for r, _ in eventos] == [202] * 40
    assert max(t for _, t in eventos) < 3
    assert sondeo.status_code == 200 and t_sondeo < 3, (sondeo.status_code, t_sondeo)
    assert nueva.status_code == 200 and t_nueva < 3, (nueva.status_code, t_nueva)
    assert total < 4
    assert analitica.turnos.en_curso == 0
    # Nada de lo que llegó con las tablas bloqueadas quedó a medias: ni una visita, ni un
    # conteo, ni un lote apuntado sin su suma.
    async with mesa_real["fabrica"]() as s:
        visitas = await s.scalar(select(func.count()).where(VisitaAnalitica.miembro_id == miembro))
        conteos = await s.scalar(
            select(func.count()).where(
                ConteoPlatilloDia.restaurante_id == mesa_real["restaurante"].id
            )
        )
        lotes = await s.scalar(select(func.count()).where(LoteAnalitica.miembro_id == miembro))
    assert (visitas, conteos, lotes) == (0, 0, 0)
