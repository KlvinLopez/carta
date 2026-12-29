"""T-3.13 · permisos por rol en un solo punto del servidor (Spec 001 §5, ADR-017 punto 7).

- **Toda** ruta de `/op` está clasificada aquí (`CLASIFICACION`): si una tarea añade una ruta
  sin pasarla por el punto de permisos, `test_toda_ruta_de_op_esta_clasificada` falla. T-3.11
  y T-3.7 añaden las suyas a esta parametrización.
- La prueba parametrizada recorre cada ruta con mesero y capitán: con el valor sembrado de §5 y
  con la fila **invertida** en la base, para demostrar que se lee la tabla y no el rol. El
  permiso se comprueba antes de validar la ruta y el cuerpo: con un id sin forma de UUID, quien
  tiene el permiso recibe 422 (o 200) y quien no, el 404 de una ruta inexistente. Así también
  se ve en las rutas de contrato que T-3.11 todavía no implementa.
- El dueño no entra a `/op` (opera desde su panel, T-3.7): su permiso se prueba en el servicio.
- Un solo valor de la tabla se mueve, y sólo lo mueve el dueño: que el capitán libere con consumo
  sin cobrar (AC-36.8, T-4.46). Aquí, por HTTP; los cruces con dos conexiones y la línea del
  capitán, en `test_permisos_carreras.py`.
"""

from __future__ import annotations

import ast
import functools
import inspect
import json
import logging
import re
from collections import Counter
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

from app.api.operacion.dependencias import aparato_autorizado
from app.core.errores import ErrorCarta
from app.core.registro import CAMPOS_EXTRA, FormateadorJson
from app.core.seguridad import verificar_token_personal
from app.db.models import (
    Mesa,
    OperadorRestaurante,
    PersonalRestaurante,
    Restaurante,
    RolOperador,
    Usuario,
)
from app.main import app
from app.services import avisos, comanda, permisos
from app.services import sesion as servicio_sesion
from app.services.telefonos_dueno import obtener_mensajero
from tests.auth_pruebas import cabecera_de as cabecera_operador_de
from tests.bd_pruebas import alembic, base_desechable
from tests.conftest import Fabrica
from tests.integration.test_auth_admin import rutas_api
from tests.op_mesa_pruebas import Ceiba, ceiba, codigo
from tests.personal_pruebas import cabecera_de, fijar_permiso, token_de
from tests.push_pruebas import Navegador, ServicioFalso

__all__ = ["ceiba"]

OP = "/api/v1/op"
A = "/api/v1/admin"
PERMISOS_SIMULADOS = Path(__file__).parents[2] / "frontend/src/mocks/permisos.json"
SIN_FORMA = "no-es-un-uuid"
SESION_X = "00000000-0000-4000-8000-0000000000aa"

# Spec 001 §5 copiada a mano (regla 12 del skill `/pruebas`): permiso → (mesero, capitán). El
# dueño puede todo. `ver_resumen_turno` es la opción del capitán de ADR-013 punto 3 (`0005`).
TABLA_SPEC_001: dict[str, tuple[bool, bool]] = {
    "cerrar_cuenta_comensal": (True, True),
    "cerrar_cuentas_mesa": (True, True),
    "validar_pago": (True, True),
    "mesa_limpia": (True, True),
    "reabrir": (True, True),
    "cancelar_item": (True, True),
    "pasar_cuenta": (True, True),
    "quitar_comensal": (True, True),
    "resolver_solicitud": (True, True),
    "cambiar_entrada": (False, True),
    "liberar_con_cargos": (False, False),
    "regenerar_codigo": (False, False),
    "marcar_agotado": (True, True),
    "ver_resumen_turno": (False, True),
    "editar_orden": (True, True),
    "cambiar_permisos_meseros": (False, False),
}
ROLES = ("mesero", "capitan")

PUBLICA = "pública"  # sin cookie de la persona, con aparato (entrar, lista de nombres, salir)
# T-3.27 y T-4.64: sin aparato autorizado (es lo que vienen a conseguir, ADR-019 punto 2).
CODIGO_APARATO = "código del aparato"
# T-4.70: el worker acusa un aviso también con la sesión terminada; quién lo enseñó va firmado dentro.
ACUSE = "acuse de un aviso"
SIN_APARATO_NI_PERSONA = (CODIGO_APARATO, ACUSE)
PERSONAL = "personal"  # todo el personal: no está en la tabla de §5

# (método, ruta bajo /op) → permiso de §5, `PERSONAL` o `PUBLICA`. Lista cerrada.
CLASIFICACION: dict[tuple[str, str], str] = {
    ("POST", "/aparatos/codigo"): CODIGO_APARATO,
    ("GET", "/aparatos/codigo"): CODIGO_APARATO,
    # T-4.64: el teléfono que abrió «Usar este teléfono» tampoco lo tiene todavía.
    ("POST", "/aparatos/pase/mirar"): CODIGO_APARATO,
    ("POST", "/aparatos/pase/canjear"): CODIGO_APARATO,
    ("POST", "/entrar"): PUBLICA,
    ("GET", "/personal/{slug}"): PUBLICA,
    ("GET", "/personal/{slug}/aviso"): PUBLICA,  # T-4.115: el aviso de privacidad del personal
    ("POST", "/salir"): PUBLICA,
    ("GET", "/eventos"): PERSONAL,
    ("GET", "/mesas"): PERSONAL,
    ("GET", "/mesas/{mesa_id}"): PERSONAL,
    ("GET", "/comandas"): PERSONAL,
    ("POST", "/comandas/{comanda_id}/atender"): PERSONAL,
    ("POST", "/comandas/{comanda_id}/servir"): PERSONAL,
    ("POST", "/llamadas/{llamada_id}/atender"): PERSONAL,
    ("GET", "/platillos"): PERSONAL,
    ("POST", "/platillos/{platillo_id}/disponible"): "marcar_agotado",
    ("GET", "/resumen"): "ver_resumen_turno",
    ("POST", "/mesas/{mesa_id}/cuentas/cerrar"): "cerrar_cuentas_mesa",
    ("POST", "/mesas/{mesa_id}/limpia"): "mesa_limpia",
    ("POST", "/mesas/{mesa_id}/reabrir"): "reabrir",
    # Sin cargos la libera cualquiera; con cargos sin pagar, sólo con el permiso (AC-29.12).
    ("POST", "/mesas/{mesa_id}/liberar"): "liberar_con_cargos",
    ("POST", "/mesas/{mesa_id}/todo-bien"): PERSONAL,
    # Mandar la ronda (AC-12.6) no está en la tabla de §5: todo el personal (T-3.11).
    ("POST", "/mesas/{mesa_id}/mandar-ronda"): PERSONAL,
    ("POST", "/mesas/{mesa_id}/entrada"): "cambiar_entrada",
    ("POST", "/miembros/{miembro_id}/cuenta/cerrar"): "cerrar_cuenta_comensal",
    ("POST", "/miembros/{miembro_id}/cuenta/reabrir"): "reabrir",
    ("POST", "/miembros/{miembro_id}/pago/validar"): "validar_pago",
    ("POST", "/miembros/{miembro_id}/quitar"): "quitar_comensal",
    ("POST", "/miembros/{miembro_id}/flotante"): "quitar_comensal",
    ("POST", "/miembros/{miembro_id}/pasar-cuenta"): "pasar_cuenta",
    ("POST", "/items/{item_id}/cancelar"): "cancelar_item",
    # «Dar entrada» (T-4.23, Spec 004): todo el personal, como «Todo bien» (no está en la tabla
    # de la Spec 001 §5); quien está en la sala da la llave (AC-42.4, AC-42.10).
    ("POST", "/mesas/{mesa_id}/dar-entrada"): PERSONAL,
    # Los avisos de este aparato (T-4.70): los activa quien esté en él, sea mesero o capitán.
    ("POST", "/avisos/este"): PERSONAL,
    ("POST", "/avisos/activar"): PERSONAL,
    ("POST", "/avisos/prueba"): PERSONAL,
    ("POST", "/avisos/quitar"): PERSONAL,
    ("POST", "/avisos/acuse"): ACUSE,
}

# Las que la prueba HTTP no recorre: la línea es un flujo (sus reglas, en `test_op_linea.py`).
NO_POR_HTTP = {("GET", "/eventos")}
# Contestan otra cosa que 200 con una cookie que no pasó por el PIN (`cabecera_de`): el aparato no tiene su
# sesión abierta ni avisos activados. El recorrido entero, en `test_avisos_personal.py`.
SIN_AVISOS = {
    "/avisos/activar": (409, "AVISOS_PIDEN_TU_PIN"),
    "/avisos/prueba": (409, "AVISOS_SIN_ACTIVAR"),
}


def _dependencias(dependant: Any) -> list[Any]:
    llamadas = []
    for sub in dependant.dependencies:
        llamadas.append(sub.call)
        llamadas.extend(_dependencias(sub))
    return llamadas


def _rutas_op() -> dict[tuple[str, str], tuple[set[str], bool, bool]]:
    """(método, ruta) → (permisos que declara, ¿exige la cookie del personal?, ¿exige el
    aparato autorizado **antes** que todo lo demás?, T-3.27)."""
    vistas: dict[tuple[str, str], tuple[set[str], bool, bool]] = {}
    for ruta, api, heredadas in _iterar():
        primeras = [d.dependency for d in heredadas]
        llamadas = _dependencias(api.dependant) + primeras
        declarados = {p for c in llamadas if (p := getattr(c, "permiso", None))}
        con_cookie = any(getattr(c, "__name__", "") == "personal_actual" for c in llamadas)
        # La del aparato es la primera que hereda del `include_router`: FastAPI la resuelve
        # antes que las de la ruta.
        con_aparato = bool(primeras) and primeras[0] is aparato_autorizado
        for metodo in api.methods:
            vistas[(metodo, ruta.removeprefix(OP))] = (declarados, con_cookie, con_aparato)
    return vistas


def _iterar() -> list[tuple[str, Any, tuple[Any, ...]]]:
    return [(r, a, d) for r, a, d in rutas_api() if r.startswith(OP + "/")]


def _url(ruta: str, relleno: str) -> str:
    return OP + re.sub(r"\{[^}]+\}", relleno, ruta)


def _cuerpo(ruta: str) -> dict[str, Any] | None:
    """Un cuerpo válido de cada acción (el id sin forma de la ruta da el 422)."""
    if ruta.endswith("/disponible"):
        return {"disponible": False}
    if ruta.endswith("/entrada"):
        return {"sesion_id": SESION_X, "cerrada": True}
    if ruta.endswith("/liberar"):
        return {"sesion_id": SESION_X, "con_cargos": True}
    if ruta.endswith("/pasar-cuenta"):
        return {"sesion_id": SESION_X, "destino_miembro_id": SESION_X}
    if ruta.startswith(("/mesas/{mesa_id}/", "/miembros/", "/items/")):
        return {"sesion_id": SESION_X}
    if ruta.startswith("/avisos/"):
        return Navegador.nuevo().datos if ruta.endswith("/activar") else {}
    return None


async def _pedir(
    cliente: AsyncClient, metodo: str, url: str, cabecera: dict[str, str], cuerpo: Any
) -> Any:
    if metodo == "GET":
        return await cliente.get(url, headers=cabecera)
    return await cliente.post(url, headers=cabecera, json=cuerpo)


async def _ruta_inexistente(cliente: AsyncClient, cabecera: dict[str, str]) -> dict[str, Any]:
    respuesta = await cliente.post(f"{OP}/no-existe", headers=cabecera, json={})
    assert respuesta.status_code == 404
    return _sin_id(respuesta.json())


def _sin_id(cuerpo: dict[str, Any]) -> dict[str, Any]:
    error = dict(cuerpo["error"])
    error.pop("request_id", None)
    return error


async def _actual(sesion: AsyncSession, persona: PersonalRestaurante) -> comanda.PersonaActual:
    credencial = verificar_token_personal(await token_de(sesion, persona))
    return await comanda.persona_actual(sesion, credencial)


# ---------------------------------------------------------------------------
# AC-36.3 · un solo punto, contra la tabla, para toda ruta de /op
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-36.3")
def test_toda_ruta_de_op_esta_clasificada() -> None:
    """Ninguna ruta de `/op` queda fuera: la que exige un permiso lo declara con
    `permiso_requerido` (o `liberar_permitido`) y nadie decide por su cuenta (`capitan_requerido`
    ya no existe)."""
    vistas = _rutas_op()
    assert set(vistas) == set(CLASIFICACION), "ruta de /op sin clasificar o que ya no existe"
    for clave, (declarados, con_cookie, con_aparato) in vistas.items():
        esperado = CLASIFICACION[clave]
        assert con_aparato is (esperado not in SIN_APARATO_NI_PERSONA), clave
        if esperado in SIN_APARATO_NI_PERSONA:
            assert (declarados, con_cookie) == (set(), False), clave
        elif esperado == PUBLICA:
            assert (declarados, con_cookie) == (set(), False), clave
        elif esperado == PERSONAL:
            assert (declarados, con_cookie) == (set(), True), clave
        else:
            assert (declarados, con_cookie) == ({esperado}, True), clave
    from app.api.operacion import dependencias

    assert not hasattr(dependencias, "capitan_requerido")
    # Nada que invite a decidir por rol fuera del punto único (ronda de la maestra, C1).
    assert not hasattr(comanda.PersonaActual, "es_capitan")


CASOS = [
    (metodo, ruta, rol)
    for (metodo, ruta), clase in CLASIFICACION.items()
    if clase not in (PUBLICA, *SIN_APARATO_NI_PERSONA) and (metodo, ruta) not in NO_POR_HTTP
    for rol in ROLES
]


@pytest.mark.ac("AC-36.3")
@pytest.mark.ac("AC-36.4")
@pytest.mark.parametrize(
    ("metodo", "ruta", "rol"), CASOS, ids=[f"{m} {r} {o}" for m, r, o in CASOS]
)
async def test_cada_ruta_de_op_obedece_la_tabla_de_la_spec(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_personal: Fabrica,
    monkeypatch: pytest.MonkeyPatch,
    metodo: str,
    ruta: str,
    rol: str,
) -> None:
    """Con el restaurante recién creado (los valores de §5, AC-36.4) y con la fila invertida
    en la base: sin permiso, el mismo 404 que una ruta que no existe; con él, la ruta sigue
    (422 por el id sin forma, o 200)."""
    push = ServicioFalso()
    mensajero = push.mensajero()
    monkeypatch.setitem(app.dependency_overrides, obtener_mensajero, lambda: mensajero)
    persona = await fabrica_personal(restaurante, rol=rol)
    cabecera = await cabecera_de(sesion, persona)
    inexistente = await _ruta_inexistente(cliente, cabecera)
    clase = CLASIFICACION[(metodo, ruta)]
    tiene_id = "{" in ruta
    url = _url(ruta, SIN_FORMA)
    cuerpo = _cuerpo(ruta)

    async def comprobar(permitido: bool) -> None:
        respuesta = await _pedir(cliente, metodo, url, cabecera, cuerpo)
        if permitido and ruta in SIN_AVISOS:
            dijo = (respuesta.status_code, respuesta.json()["error"]["codigo"])
            assert dijo == SIN_AVISOS[ruta] and push.llegaron == []
        elif permitido:
            assert respuesta.status_code == (422 if tiene_id else 200), respuesta.text
        else:
            assert respuesta.status_code == 404, respuesta.text
            assert _sin_id(respuesta.json()) == inexistente

    if clase == PERSONAL:
        await comprobar(True)
        return
    sembrado = TABLA_SPEC_001[clase][ROLES.index(rol)]
    await comprobar(sembrado)
    await fijar_permiso(sesion, restaurante.id, rol, clase, not sembrado)
    await comprobar(not sembrado)


@pytest.mark.ac("AC-36.3")
async def test_marisol_sin_permiso_de_liberar_con_cargos_recibe_404(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    mesa: Mesa,
    fabrica_personal: Fabrica,
) -> None:
    """Escenario de AC-36.3. Sin cargos, liberar no pide permiso (llega a la ruta: 422 con el
    id sin forma); con cargos, ni la mesera ni el capitán lo tienen de nacimiento (al capitán
    se lo da el dueño, AC-36.8)."""
    for rol in ROLES:
        marisol = await fabrica_personal(restaurante, nombre=f"Marisol {rol}", rol=rol)
        cabecera = await cabecera_de(sesion, marisol)
        inexistente = await _ruta_inexistente(cliente, cabecera)
        con_cargos = {"sesion_id": str(uuid4()), "con_cargos": True}
        respuesta = await cliente.post(
            f"{OP}/mesas/{mesa.id}/liberar", headers=cabecera, json=con_cargos
        )
        assert respuesta.status_code == 404
        assert _sin_id(respuesta.json()) == inexistente
        respuesta = await cliente.post(
            f"{OP}/mesas/{SIN_FORMA}/liberar", headers=cabecera, json=con_cargos
        )
        assert respuesta.status_code == 404  # antes de validar la ruta
        sin_cargos = {"sesion_id": str(uuid4()), "con_cargos": False}
        respuesta = await cliente.post(
            f"{OP}/mesas/{SIN_FORMA}/liberar", headers=cabecera, json=sin_cargos
        )
        assert respuesta.status_code == 422
        assert not await permisos.puede(
            sesion, await _actual(sesion, marisol), "liberar_con_cargos"
        )


@pytest.mark.ac("AC-36.4")
async def test_marisol_en_un_restaurante_recien_creado_puede_lo_de_la_spec(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_restaurante: Fabrica,
    fabrica_personal: Fabrica,
) -> None:
    """Escenario de AC-36.4: sin configurar nada, Marisol (mesera) llega a «mesa limpia» de la
    mesa 7 y a cada acción que §5 le da; las que no, 404."""
    nuevo = await fabrica_restaurante()
    marisol = await fabrica_personal(nuevo, nombre="Marisol")
    actual = await _actual(sesion, marisol)
    for permiso, (mesero, _) in TABLA_SPEC_001.items():
        assert await permisos.puede(sesion, actual, permiso) is mesero, permiso
    cabecera = await cabecera_de(sesion, marisol)
    respuesta = await cliente.post(
        f"{OP}/mesas/{SIN_FORMA}/limpia", headers=cabecera, json={"sesion_id": SESION_X}
    )
    assert respuesta.status_code == 422  # pasó el permiso; el id no tiene forma
    respuesta = await cliente.get(f"{OP}/resumen", headers=cabecera)
    assert respuesta.status_code == 404


@pytest.mark.ac("AC-36.3")
async def test_la_app_ve_los_mismos_permisos_que_aplica_el_servidor(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_personal: Fabrica,
) -> None:
    """`yo.permisos` sale del mismo punto (`permisos.concedidos_por_rol`), en el orden de §5."""
    for rol in ROLES:
        persona = await fabrica_personal(restaurante, rol=rol)
        respuesta = await cliente.get(f"{OP}/mesas", headers=await cabecera_de(sesion, persona))
        assert respuesta.status_code == 200
        esperados = [p for p, valores in TABLA_SPEC_001.items() if valores[ROLES.index(rol)]]
        assert respuesta.json()["yo"]["permisos"] == esperados


@pytest.mark.ac("AC-36.4")
async def test_el_servidor_simulado_del_telefono_da_los_permisos_de_la_siembra(
    sesion: AsyncSession, restaurante: Restaurante
) -> None:
    """Las pantallas se prueban contra `frontend/src/mocks/`: un simulado que da un permiso que
    la siembra niega deja pasar un texto que manda a alguien a algo que no puede (T-4.32). Lo
    sembrado se lee de la base migrada, no de otra lista escrita a mano."""
    simulado = json.loads(PERMISOS_SIMULADOS.read_text(encoding="utf-8"))
    sembrados = await permisos.concedidos_por_rol(sesion, restaurante.id)
    # El dueño no tiene filas: puede todo (AC-36.6).
    assert simulado == {**sembrados, "dueno": list(permisos.PERMISOS)}


# ---------------------------------------------------------------------------
# El punto único: dueño, tabla incompleta, permiso desconocido
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-36.6")
async def test_el_dueno_puede_todo_aunque_no_tenga_filas(
    sesion: AsyncSession, restaurante: Restaurante
) -> None:
    """El dueño no tiene filas en `permiso_rol` y puede todo, también lo que ningún rol del
    personal tiene (T-3.7 lo usa desde su panel)."""
    await sesion.execute(
        text("DELETE FROM permiso_rol WHERE restaurante_id = :r"), {"r": restaurante.id}
    )
    dueno = permisos.Dueno(restaurante.id)
    for permiso in TABLA_SPEC_001:
        assert await permisos.puede(sesion, dueno, permiso), permiso
    await permisos.exigir(sesion, dueno, "liberar_con_cargos")


@pytest.mark.ac("AC-36.3")
async def test_sin_fila_el_personal_no_puede_y_un_permiso_desconocido_es_un_error(
    sesion: AsyncSession, restaurante: Restaurante, fabrica_personal: Fabrica
) -> None:
    capitan = await _actual(sesion, await fabrica_personal(restaurante, rol="capitan"))
    assert await permisos.puede(sesion, capitan, "cambiar_entrada")
    await sesion.execute(
        text("DELETE FROM permiso_rol WHERE restaurante_id = :r AND permiso = 'cambiar_entrada'"),
        {"r": restaurante.id},
    )
    assert not await permisos.puede(sesion, capitan, "cambiar_entrada")
    with pytest.raises(ErrorCarta) as error:
        await permisos.exigir(sesion, capitan, "cambiar_entrada")
    assert (error.value.http, error.value.codigo) == (404, "RECURSO_NO_ENCONTRADO")
    with pytest.raises(ValueError):
        await permisos.puede(sesion, capitan, "cobrar_propina")
    with pytest.raises(ValueError):
        await permisos.puede(sesion, permisos.Dueno(restaurante.id), "cobrar_propina")


@pytest.mark.ac("AC-36.3")
async def test_los_permisos_de_otro_restaurante_no_cuentan(
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_restaurante: Fabrica,
    fabrica_personal: Fabrica,
) -> None:
    """Un mesero del restaurante A no hereda lo que la tabla de B le da a su rol (regla dura 5).
    Sólo existe la fila de B: sin el filtro por restaurante, `puede` la leería (ronda de la
    maestra, A1; con las dos filas, el orden físico escondía la falta del filtro)."""
    otro = await fabrica_restaurante()
    mesero = await _actual(sesion, await fabrica_personal(restaurante))
    await fijar_permiso(sesion, otro.id, "mesero", "cambiar_entrada", True)
    await sesion.execute(
        text(
            "DELETE FROM permiso_rol WHERE restaurante_id = :r AND rol = 'mesero' "
            "AND permiso = 'cambiar_entrada'"
        ),
        {"r": restaurante.id},
    )
    assert not await permisos.puede(sesion, mesero, "cambiar_entrada")


# ---------------------------------------------------------------------------
# AC-36.8 · el interruptor del dueño: «El capitán puede liberar mesas con consumo sin cobrar»
# ---------------------------------------------------------------------------


def _interruptor(restaurante_id: Any) -> str:
    return f"{A}/restaurantes/{restaurante_id}/capitan-libera-con-cargos"


async def _operador(sesion: AsyncSession, operador: OperadorRestaurante) -> dict[str, str]:
    usuario = await sesion.get(Usuario, operador.usuario_id)
    assert usuario is not None
    return cabecera_operador_de(usuario.firebase_uid)


@pytest.fixture
async def lupe(ceiba: Ceiba, fabrica_operador: Fabrica) -> dict[str, str]:
    """Doña Lupe, la dueña de La Ceiba: su cabecera en el panel."""
    return await _operador(ceiba.sesion, await fabrica_operador(ceiba.restaurante))


async def _tabla(sesion: AsyncSession) -> dict[tuple[str, str, str], tuple[bool, str]]:
    """Toda la tabla de permisos, de todos los restaurantes, con el `xmin` de cada fila: una
    escritura se nota aunque deje el mismo valor."""
    filas = await sesion.execute(
        text(
            "SELECT restaurante_id::text, rol::text, permiso, permitido, xmin::text FROM permiso_rol"
        )
    )
    return {(r, rol, p): (permitido, xmin) for r, rol, p, permitido, xmin in filas.all()}


def _cambios(antes: dict[Any, Any], despues: dict[Any, Any]) -> dict[Any, bool]:
    assert set(antes) == set(despues)
    return {clave: despues[clave][0] for clave in antes if antes[clave] != despues[clave]}


async def _permisos_en_la_app(ceiba: Ceiba, cabecera: dict[str, str]) -> list[str]:
    respuesta = await ceiba.cliente.get(f"{OP}/mesas", headers=cabecera)
    assert respuesta.status_code == 200, respuesta.text
    permisos_: list[str] = respuesta.json()["yo"]["permisos"]
    return permisos_


@pytest.mark.ac("AC-36.8", "AC-29.12")
async def test_dona_lupe_deja_que_ernesto_libere_y_marisol_sigue_sin_poder(
    ceiba: Ceiba, lupe: dict[str, str]
) -> None:
    """El escenario de AC-36.8 completo, con las **mismas** cookies de principio a fin (nadie
    vuelve a escribir su PIN): nace apagado; encendido, Ernesto libera la mesa de Beto y queda
    «liberada sin pago verificado» a su nombre, y Marisol no puede; apagado, a Ernesto se le niega
    la siguiente y la mesa sigue como estaba."""
    url = _interruptor(ceiba.restaurante.id)
    beto = await ceiba.comensal()
    await ceiba.ronda([beto], cocina="servida")

    nace = await ceiba.cliente.get(url, headers=lupe)
    assert (nace.status_code, nace.json()) == (200, {"activo": False})
    assert nace.headers["cache-control"] == "private, no-store"
    antes = await ceiba.en_mesa("liberar", beto, quien=ceiba.ernesto, con_cargos=True)
    assert codigo(antes) == (404, "RECURSO_NO_ENCONTRADO")

    encendido = await ceiba.cliente.put(url, headers=lupe, json={"activo": True})
    assert (encendido.status_code, encendido.json()) == (200, {"activo": True})
    assert (await ceiba.cliente.get(url, headers=lupe)).json() == {"activo": True}
    assert "liberar_con_cargos" in await _permisos_en_la_app(ceiba, ceiba.ernesto)
    assert "liberar_con_cargos" not in await _permisos_en_la_app(ceiba, ceiba.marisol)
    de_marisol = await ceiba.en_mesa("liberar", beto, con_cargos=True)
    assert codigo(de_marisol) == (404, "RECURSO_NO_ENCONTRADO")
    # Sin decir que va con cargos, el 409 de siempre: el permiso no libera a escondidas.
    sin_decirlo = await ceiba.en_mesa("liberar", beto, quien=ceiba.ernesto, con_cargos=False)
    assert codigo(sin_decirlo) == (409, "CARGOS_SIN_PAGAR")
    liberada = await ceiba.en_mesa("liberar", beto, quien=ceiba.ernesto, con_cargos=True)
    assert liberada.status_code == 200, liberada.text
    assert liberada.json()["mesa"]["estado"] == "libre"
    marca = await ceiba.sesion.execute(
        text(
            "SELECT p.nombre, m.paso, s.estado::text, s.liberada_sin_pago FROM marca_ciclo m "
            "JOIN personal_restaurante p ON p.id = m.autor_personal_id "
            "JOIN sesion_grupal s ON s.id = m.sesion_id "
            "WHERE m.sesion_id = :s AND m.paso LIKE 'liberada%'"
        ),
        {"s": ceiba.sesion_id(beto)},
    )
    assert [tuple(f) for f in marca.all()] == [("Ernesto", "liberada_con_cargos", "cerrada", True)]

    carla = await ceiba.comensal()
    await ceiba.ronda([carla], cocina="servida")
    apagado = await ceiba.cliente.put(url, headers=lupe, json={"activo": False})
    assert (apagado.status_code, apagado.json()) == (200, {"activo": False})
    for quien in (ceiba.ernesto, ceiba.marisol):
        negada = await ceiba.en_mesa("liberar", carla, quien=quien, con_cargos=True)
        assert codigo(negada) == (404, "RECURSO_NO_ENCONTRADO")
        assert "liberar_con_cargos" not in await _permisos_en_la_app(ceiba, quien)
    assert (await ceiba.detalle())["mesa"]["sesion_id"] == ceiba.sesion_id(carla)


async def _como_quedo(ceiba: Ceiba, token: str) -> tuple[str, bool, list[str]]:
    """(estado de la mesa, «sin pago verificado», con qué paso se liberó)."""
    fila = (
        await ceiba.sesion.execute(
            text(
                "SELECT s.estado::text, s.liberada_sin_pago, ARRAY(SELECT m.paso FROM marca_ciclo m "
                "WHERE m.sesion_id = s.id AND m.paso LIKE 'liberada%') "
                "FROM sesion_grupal s WHERE s.id = :s"
            ),
            {"s": ceiba.sesion_id(token)},
        )
    ).one()
    return fila[0], fila[1], list(fila[2])


def _liberar_desde_el_panel(ceiba: Ceiba, lupe: dict[str, str], token: str) -> Any:
    return ceiba.cliente.post(
        f"{A}/restaurantes/{ceiba.restaurante.id}/pedidos/mesas/{ceiba.mesa_id}/liberar",
        headers=lupe,
        json={"sesion_id": ceiba.sesion_id(token), "con_cargos": True},
    )


@pytest.mark.ac("AC-36.8", "AC-29.12")
@pytest.mark.parametrize("cocina", [None, "atendida"], ids=["abierta", "atendida"])
async def test_sin_nada_por_cobrar_el_permiso_del_capitan_no_salta_la_ronda_sin_servir(
    ceiba: Ceiba, lupe: dict[str, str], cocina: str | None
) -> None:
    """El permiso es para «una mesa con cargos sin pagar» (AC-36.8). Ana pagó su ronda, que sigue en
    la cocina, y Beto no pidió: con `con_cargos`, a Ernesto le toca lo mismo que a Marisol sin él. La
    dueña puede todo (AC-36.6) y la libera como siempre (decisión C1)."""
    ana = await ceiba.comensal()
    await ceiba.ronda([ana], cocina=cocina)
    await ceiba.comensal()  # Beto: sin él la mesa quedaría «pagada»
    assert (await ceiba.en_miembro("cuenta/cerrar", ana)).status_code == 200
    assert (await ceiba.en_miembro("pago/validar", ana)).status_code == 200
    url = _interruptor(ceiba.restaurante.id)
    assert (await ceiba.cliente.put(url, headers=lupe, json={"activo": True})).status_code == 200
    antes = await _como_quedo(ceiba, ana)
    assert antes[1:] == (False, [])

    negada = await ceiba.en_mesa("liberar", ana, quien=ceiba.ernesto, con_cargos=True)
    assert codigo(negada) == (409, "MESA_CON_PENDIENTES")
    (comanda_sin_servir,) = negada.json()["error"]["detalles"]["comandas"]
    assert comanda_sin_servir["estado"] == (cocina or "abierta")
    assert await _como_quedo(ceiba, ana) == antes

    liberada = await _liberar_desde_el_panel(ceiba, lupe, ana)
    assert liberada.status_code == 200, liberada.text
    assert await _como_quedo(ceiba, ana) == ("cerrada", False, ["liberada_sin_cargos"])


@pytest.mark.ac("AC-36.8", "AC-29.12")
async def test_sin_nada_por_cobrar_y_todo_servido_el_capitan_la_libera_sin_cargos(
    ceiba: Ceiba, lupe: dict[str, str]
) -> None:
    """Pedirlo con `con_cargos` cuando ya no se debe nada no la marca como «sin pago»."""
    ana = await ceiba.comensal()
    await ceiba.ronda([ana], cocina="servida")
    await ceiba.comensal()
    assert (await ceiba.en_miembro("cuenta/cerrar", ana)).status_code == 200
    assert (await ceiba.en_miembro("pago/validar", ana)).status_code == 200
    url = _interruptor(ceiba.restaurante.id)
    assert (await ceiba.cliente.put(url, headers=lupe, json={"activo": True})).status_code == 200
    liberada = await ceiba.en_mesa("liberar", ana, quien=ceiba.ernesto, con_cargos=True)
    assert liberada.status_code == 200, liberada.text
    assert await _como_quedo(ceiba, ana) == ("cerrada", False, ["liberada_sin_cargos"])


@pytest.mark.ac("AC-36.8", "AC-29.12")
@pytest.mark.parametrize("quien", ["Ernesto", "Doña Lupe"])
async def test_con_consumo_por_cobrar_la_ronda_sin_servir_no_detiene_a_quien_tiene_el_permiso(
    ceiba: Ceiba, lupe: dict[str, str], quien: str
) -> None:
    """El grupo se fue antes de que saliera su ronda, y nadie pagó."""
    ana = await ceiba.comensal()
    await ceiba.ronda([ana])
    url = _interruptor(ceiba.restaurante.id)
    assert (await ceiba.cliente.put(url, headers=lupe, json={"activo": True})).status_code == 200
    if quien == "Ernesto":
        liberada = await ceiba.en_mesa("liberar", ana, quien=ceiba.ernesto, con_cargos=True)
    else:
        liberada = await _liberar_desde_el_panel(ceiba, lupe, ana)
    assert liberada.status_code == 200, liberada.text
    assert await _como_quedo(ceiba, ana) == ("cerrada", True, ["liberada_con_cargos"])


@pytest.mark.ac("AC-36.7", "AC-36.8")
async def test_el_interruptor_solo_mueve_su_fila(
    ceiba: Ceiba, lupe: dict[str, str], fabrica_restaurante: Fabrica
) -> None:
    """Encender y apagar toca **una** fila de toda la tabla: la del capitán y «liberar con cargos»
    de este restaurante. Los demás permisos del capitán, los del mesero y los de otro restaurante
    ni se reescriben; y guardar lo que ya estaba no escribe nada (ni avisa al piso)."""
    await fabrica_restaurante(nombre="Otra Fonda")
    url = _interruptor(ceiba.restaurante.id)
    la_fila = (str(ceiba.restaurante.id), "capitan", "liberar_con_cargos")
    antes = await _tabla(ceiba.sesion)
    assert len({r for r, _, _ in antes}) >= 2
    for valor, esperado in (
        (False, {}),
        (True, {la_fila: True}),
        (True, {}),
        (False, {la_fila: False}),
    ):
        respuesta = await ceiba.cliente.put(url, headers=lupe, json={"activo": valor})
        assert (respuesta.status_code, respuesta.json()) == (200, {"activo": valor})
        despues = await _tabla(ceiba.sesion)
        assert _cambios(antes, despues) == esperado
        antes = despues


@pytest.mark.ac("AC-36.8")
async def test_cada_dueno_lee_lo_de_su_restaurante(
    ceiba: Ceiba, lupe: dict[str, str], fabrica_restaurante: Fabrica, fabrica_operador: Fabrica
) -> None:
    """Dos restaurantes con valores opuestos, y luego al revés: cada quien lee el suyo, y ninguna
    copia intermedia lo guarda."""
    fonda = await fabrica_restaurante(nombre="Otra Fonda")
    chayo = await _operador(ceiba.sesion, await fabrica_operador(fonda))
    las_dos = ((_interruptor(ceiba.restaurante.id), lupe), (_interruptor(fonda.id), chayo))
    for valores in ((True, False), (False, True)):
        for (url, cabecera), valor in zip(las_dos, valores, strict=True):
            guardado = await ceiba.cliente.put(url, headers=cabecera, json={"activo": valor})
            assert (guardado.status_code, guardado.json()) == (200, {"activo": valor})
            assert guardado.headers["cache-control"] == "private, no-store"
        for (url, cabecera), valor in zip(las_dos, valores, strict=True):
            leido = await ceiba.cliente.get(url, headers=cabecera)
            assert (leido.status_code, leido.json()) == (200, {"activo": valor})
            assert leido.headers["cache-control"] == "private, no-store"


CUERPOS_QUE_NO_VALEN = [
    pytest.param({"activo": True, "permiso": "cambiar_entrada"}, id="con el nombre de un permiso"),
    pytest.param({"activo": True, "rol": "mesero"}, id="con un rol"),
    pytest.param({"activo": True, "permitido": True}, id="con permitido"),
    pytest.param({"activo": True, "restaurante_id": SESION_X}, id="con un restaurante"),
    pytest.param({"activo": "true"}, id="un texto"),
    pytest.param({"activo": 1}, id="un número"),
    pytest.param({"activo": None}, id="nulo"),
    pytest.param({"activo": [True]}, id="una lista"),
    pytest.param({"permitido": True}, id="con otro nombre"),
    pytest.param({}, id="vacío"),
    pytest.param([{"activo": True}], id="varios"),
    pytest.param(True, id="suelto"),
    pytest.param(None, id="sin cuerpo"),
]


@pytest.mark.ac("AC-36.7", "AC-36.8")
@pytest.mark.parametrize("cuerpo", CUERPOS_QUE_NO_VALEN)
async def test_un_cuerpo_que_no_es_solo_el_booleano_da_422_y_no_escribe(
    ceiba: Ceiba, lupe: dict[str, str], cuerpo: Any
) -> None:
    antes = await _tabla(ceiba.sesion)
    respuesta = await ceiba.cliente.put(
        _interruptor(ceiba.restaurante.id), headers=lupe, json=cuerpo
    )
    assert respuesta.status_code == 422, respuesta.text
    assert await _tabla(ceiba.sesion) == antes


@pytest.mark.ac("AC-36.8")
@pytest.mark.parametrize(
    "quien",
    [
        "gerente",
        "carta_ops",
        "dueño de otro restaurante",
        "dueño dado de baja",
        "restaurante inactivo",
    ],
)
async def test_solo_el_dueno_activo_de_ese_restaurante_lee_y_mueve_el_interruptor(
    ceiba: Ceiba,
    lupe: dict[str, str],
    fabrica_restaurante: Fabrica,
    fabrica_operador: Fabrica,
    quien: str,
) -> None:
    """A cualquier otro, leer y cambiar le dan lo mismo que las rutas de pedidos del panel: el 404
    de una ruta que no existe, sin escribir nada."""
    rid = ceiba.restaurante.id
    cabecera = lupe
    if quien in ("gerente", "carta_ops"):
        cabecera = await _operador(
            ceiba.sesion, await fabrica_operador(ceiba.restaurante, rol=RolOperador(quien))
        )
    elif quien == "dueño de otro restaurante":
        otro = await fabrica_restaurante(nombre="Otra Fonda")
        cabecera = await _operador(ceiba.sesion, await fabrica_operador(otro))
    elif quien == "dueño dado de baja":
        await ceiba.sesion.execute(
            text("UPDATE operador_restaurante SET activo = false WHERE restaurante_id = :r"),
            {"r": rid},
        )
        await ceiba.sesion.commit()
    else:
        await ceiba.sesion.execute(
            text("UPDATE restaurante SET activo = false WHERE id = :r"), {"r": rid}
        )
        await ceiba.sesion.commit()
    inexistente = await ceiba.cliente.get(f"{A}/no-existe", headers=cabecera)
    antes = await _tabla(ceiba.sesion)
    respuestas = [
        await ceiba.cliente.get(_interruptor(rid), headers=cabecera),
        await ceiba.cliente.put(_interruptor(rid), headers=cabecera, json={"activo": True}),
        await ceiba.cliente.get(f"{A}/restaurantes/{rid}/mesas-vivo", headers=cabecera),
    ]
    for respuesta in respuestas:
        assert respuesta.status_code == inexistente.status_code == 404
        assert _sin_id(respuesta.json()) == _sin_id(inexistente.json())
    assert await _tabla(ceiba.sesion) == antes


@pytest.mark.ac("AC-36.8")
async def test_ni_el_capitan_ni_nadie_sin_token_llega_al_interruptor(ceiba: Ceiba) -> None:
    """Ernesto no se lo enciende solo: su cookie no vale en `/admin` y en `/op` no hay ruta."""
    antes = await _tabla(ceiba.sesion)
    url = _interruptor(ceiba.restaurante.id)
    for cabecera in ({}, ceiba.ernesto):
        assert (await ceiba.cliente.get(url, headers=cabecera)).status_code == 401
        respuesta = await ceiba.cliente.put(url, headers=cabecera, json={"activo": True})
        assert respuesta.status_code == 401
    for metodo in ("GET", "PUT", "POST"):
        respuesta = await ceiba.cliente.request(
            metodo,
            f"{OP}/capitan-libera-con-cargos",
            headers=ceiba.ernesto,
            json={"activo": True},
        )
        assert respuesta.status_code == 404
    assert await _tabla(ceiba.sesion) == antes


@pytest.mark.ac("AC-36.8")
@pytest.mark.parametrize("valor", [True, False])
async def test_si_falta_la_fila_se_crea(ceiba: Ceiba, lupe: dict[str, str], valor: bool) -> None:
    """Un restaurante sin esa fila (una tabla incompleta niega, nunca concede) lee «apagado» y
    guardar la crea con el valor pedido, sin tocar otra."""
    url = _interruptor(ceiba.restaurante.id)
    completa = await _tabla(ceiba.sesion)
    await ceiba.sesion.execute(
        text(
            "DELETE FROM permiso_rol WHERE restaurante_id = :r AND rol = 'capitan' "
            "AND permiso = 'liberar_con_cargos'"
        ),
        {"r": ceiba.restaurante.id},
    )
    await ceiba.sesion.commit()
    assert (await ceiba.cliente.get(url, headers=lupe)).json() == {"activo": False}
    respuesta = await ceiba.cliente.put(url, headers=lupe, json={"activo": valor})
    assert (respuesta.status_code, respuesta.json()) == (200, {"activo": valor})
    la_fila = (str(ceiba.restaurante.id), "capitan", "liberar_con_cargos")
    despues = await _tabla(ceiba.sesion)
    assert _cambios(completa, despues) == {la_fila: valor}
    assert ("liberar_con_cargos" in await _permisos_en_la_app(ceiba, ceiba.ernesto)) is valor


@pytest.mark.ac("AC-36.8")
async def test_el_piso_del_capitan_cambia_con_el_interruptor(
    ceiba: Ceiba, lupe: dict[str, str]
) -> None:
    """La app sólo relee si cambia la versión del piso: el interruptor la mueve (y guardar lo
    mismo, no). Con la memoria del piso viva y sin escucha, el worker que atendió al dueño
    tampoco enseña el valor viejo (`avisos.memoria_piso`)."""
    avisos.memoria_piso.vida = servicio_sesion.VIDA_ESTADO_CON_ESCUCHA_SEGUNDOS
    url = _interruptor(ceiba.restaurante.id)

    async def version(etag: str | None) -> tuple[int, str, bool]:
        cabeceras = dict(ceiba.ernesto) | ({"If-None-Match": etag} if etag else {})
        respuesta = await ceiba.cliente.get(f"{OP}/mesas", headers=cabeceras)
        puede = (
            "liberar_con_cargos" in respuesta.json()["yo"]["permisos"]
            if respuesta.status_code == 200
            else False
        )
        return respuesta.status_code, respuesta.headers["etag"], puede

    _, etag, puede = await version(None)
    assert puede is False
    for valor in (True, False):
        assert (await version(etag))[0] == 304
        await ceiba.cliente.put(url, headers=lupe, json={"activo": valor})
        estado, nuevo, puede = await version(etag)
        assert (estado, puede) == (200, valor)
        assert nuevo != etag
        await ceiba.cliente.put(url, headers=lupe, json={"activo": valor})  # lo mismo otra vez
        assert (await version(nuevo))[0] == 304
        etag = nuevo


@pytest.mark.ac("AC-36.8")
async def test_el_registro_dice_quien_movio_el_interruptor_y_a_que_valor(
    ceiba: Ceiba, fabrica_operador: Fabrica, caplog: pytest.LogCaptureFixture
) -> None:
    """Una línea por cambio real, con el id del usuario, el valor y el restaurante; guardar lo que
    ya estaba no dice que alguien lo cambió, y nada lleva nombre ni correo."""
    operador = await fabrica_operador(ceiba.restaurante)
    usuario = await ceiba.sesion.get(Usuario, operador.usuario_id)
    assert usuario is not None
    usuario.nombre = "Guadalupe Reyes"
    await ceiba.sesion.commit()
    lupe, usuario_id = cabecera_operador_de(usuario.firebase_uid), str(usuario.id)
    url = _interruptor(ceiba.restaurante.id)
    with caplog.at_level(logging.INFO, logger="carta"):
        for valor in (False, True, True, False, False):
            respuesta = await ceiba.cliente.put(url, headers=lupe, json={"activo": valor})
            assert respuesta.status_code == 200
    lineas = [r for r in caplog.records if r.name == "carta.permisos"]
    assert [(r.levelname, r.codigo, r.restaurante_id) for r in lineas] == [  # type: ignore[attr-defined]
        ("INFO", "CAPITAN_LIBERA_ENCENDIDO", str(ceiba.restaurante.id)),
        ("INFO", "CAPITAN_LIBERA_APAGADO", str(ceiba.restaurante.id)),
    ]
    for linea, palabra in zip(lineas, ("encendió", "apagó"), strict=True):
        propias = set(vars(linea)) - set(vars(logging.LogRecord("", 0, "", 0, "", (), None)))
        assert propias - {"message", "asctime"} <= {*CAMPOS_EXTRA, "request_id"}
        assert usuario_id in linea.getMessage() and palabra in linea.getMessage()
        texto = FormateadorJson().format(linea)
        for dato in ("Guadalupe", "Reyes", "@", usuario.firebase_uid, "La Ceiba"):
            assert dato not in texto


GUIA_DE_DESPLIEGUE = Path(__file__).parents[2] / "deploy/README.md"


@pytest.mark.ac("AC-36.8")
async def test_la_marcha_atras_de_la_guia_apaga_la_fila_que_mueve_el_interruptor(
    ceiba: Ceiba, lupe: dict[str, str], fabrica_restaurante: Fabrica, fabrica_operador: Fabrica
) -> None:
    """Una versión anterior respeta el permiso y no tiene dónde apagarlo: `deploy/README.md` §4 da
    el `UPDATE`. Se corre el de la guía, tal cual: apaga la fila que enciende el interruptor en
    todos los restaurantes y ninguna otra; otra vez, no cambia nada."""
    (orden,) = re.findall(r"`(UPDATE permiso_rol [^`]+;)`", GUIA_DE_DESPLIEGUE.read_text("utf-8"))
    fonda = await fabrica_restaurante(nombre="Otra Fonda")
    chayo = await _operador(ceiba.sesion, await fabrica_operador(fonda))
    las_dos = ((ceiba.restaurante.id, lupe), (fonda.id, chayo))
    apagado = await _tabla(ceiba.sesion)
    for rid, cabecera in las_dos:
        encendido = await ceiba.cliente.put(
            _interruptor(rid), headers=cabecera, json={"activo": True}
        )
        assert encendido.json() == {"activo": True}
    antes = await _tabla(ceiba.sesion)
    movidas = _cambios(apagado, antes)
    assert len(movidas) == 2
    await ceiba.sesion.execute(text(orden))
    despues = await _tabla(ceiba.sesion)
    assert _cambios(antes, despues) == dict.fromkeys(movidas, False)
    await ceiba.sesion.execute(text(orden))
    assert await _tabla(ceiba.sesion) == despues
    await ceiba.sesion.commit()
    for rid, cabecera in las_dos:
        leido = await ceiba.cliente.get(_interruptor(rid), headers=cabecera)
        assert leido.json() == {"activo": False}


# ---------------------------------------------------------------------------
# AC-36.7 · nada más se edita
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-36.7")
async def test_no_existe_ruta_para_cambiar_otro_permiso(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_personal: Fabrica,
    fabrica_operador: Fabrica,
) -> None:
    """Ni con otro nombre de ruta ni colgando el permiso o el rol de la del interruptor, y aunque
    lo pida la dueña: 404 o 405, y la tabla queda como estaba."""
    for ruta, operaciones in cliente_openapi_paths().items():
        if "permis" in ruta.lower():
            assert set(operaciones) <= {"get"}, ruta
    capitan = await fabrica_personal(restaurante, rol="capitan")
    cabecera = await cabecera_de(sesion, capitan)
    lupe = await _operador(sesion, await fabrica_operador(restaurante))
    antes = await _tabla(sesion)
    base = f"{A}/restaurantes/{restaurante.id}"
    for metodo in ("POST", "PUT", "PATCH", "DELETE"):
        for url, cabeceras in (
            (f"{OP}/permisos", cabecera),
            (f"{OP}/permisos/mesero/cambiar_entrada", cabecera),
            (f"{base}/permisos", lupe),
            (f"{base}/permisos/capitan/liberar_con_cargos", lupe),
            (f"{base}/capitan-libera-con-cargos/mesero", lupe),
            (f"{base}/mesero-libera-con-cargos", lupe),
            (f"{base}/capitan-cambia-entrada", lupe),
        ):
            for cuerpo in ({"permitido": True}, {"activo": True}):
                respuesta = await cliente.request(metodo, url, headers=cabeceras, json=cuerpo)
                assert respuesta.status_code in (404, 405), (metodo, url)
        if metodo != "PUT":
            respuesta = await cliente.request(
                metodo, f"{base}/capitan-libera-con-cargos", headers=lupe, json={"activo": True}
            )
            assert respuesta.status_code == 405, metodo
    assert await _tabla(sesion) == antes


APP = Path(__file__).parents[2] / "app"
EL_QUE_ESCRIBE = "guardar_capitan_libera_con_cargos"
EL_PUNTO = "services/permisos.py"
LA_NOMBRA = re.compile(rf"permiso_?rol|{EL_QUE_ESCRIBE}", re.IGNORECASE)
# Con qué se escribe una fila o se confirma, se pida como función, como método o con otro nombre.
ESCRITURAS = {
    *("insert", "update", "delete", "merge", "text", "exec_driver_sql", "setattr", "getattr"),
    *("add", "add_all", "bulk_save_objects", "bulk_insert_mappings", "bulk_update_mappings"),
    *("flush", "commit"),
}


def _dentro(nodo: ast.AST, funcion: str = "(módulo)") -> Iterator[tuple[str, ast.AST]]:
    """Cada nodo con el nombre de la función en la que está."""
    for hijo in ast.iter_child_nodes(nodo):
        es_funcion = isinstance(hijo, ast.FunctionDef | ast.AsyncFunctionDef)
        yield funcion, hijo
        yield from _dentro(hijo, hijo.name if es_funcion else funcion)  # type: ignore[attr-defined]


def _texto(nodo: ast.AST) -> str | None:
    """El texto que arma una expresión: literales pegados (los une el analizador), sumados o en
    una f-string; lo que no es constante queda como «?»."""
    if isinstance(nodo, ast.Constant):
        return nodo.value if isinstance(nodo.value, str) else None
    if isinstance(nodo, ast.FormattedValue):
        return _texto(nodo.value)
    if isinstance(nodo, ast.JoinedStr):
        return "".join(_texto(parte) or "?" for parte in nodo.values)
    if isinstance(nodo, ast.BinOp) and isinstance(nodo.op, ast.Add):
        partes = (_texto(nodo.left), _texto(nodo.right))
        return None if partes == (None, None) else "".join(parte or "?" for parte in partes)
    return None


@functools.cache
def _del_modulo(modulo: str, fuente: str) -> frozenset[tuple[tuple[str, str, str], int]]:
    """Lo que un módulo hace con la tabla de permisos: (módulo, función, qué) y cuántas veces."""
    arbol = ast.parse(fuente)
    nodos = list(_dentro(arbol))
    docstrings = {id(n.value) for _, n in nodos if isinstance(n, ast.Expr)}
    llamadas = {id(n.func) for _, n in nodos if isinstance(n, ast.Call)}
    otro_nombre = {
        alias.asname: alias.name
        for _, n in nodos
        if isinstance(n, ast.Import | ast.ImportFrom)
        for alias in n.names
        if alias.asname
    }
    visto: Counter[tuple[str, str, str]] = Counter()
    for funcion, n in nodos:
        if isinstance(n, ast.Name):
            nombre = otro_nombre.get(n.id, n.id)
        elif isinstance(n, ast.Attribute):
            nombre = n.attr
        elif isinstance(n, ast.alias):
            nombre = n.name if n.name in ("PermisoRol", EL_QUE_ESCRIBE) else ""
        else:
            escrito = None if id(n) in docstrings else _texto(n)
            if escrito is not None and LA_NOMBRA.search(escrito):
                visto[modulo, funcion, "la nombra en un texto"] += 1
            continue
        if nombre == EL_QUE_ESCRIBE:
            visto[modulo, funcion, "llama" if id(n) in llamadas else "menciona"] += 1
        elif nombre == "PermisoRol" and modulo != EL_PUNTO:
            visto[modulo, funcion, "usa el modelo"] += 1
        elif modulo == EL_PUNTO and nombre in ESCRITURAS:
            visto[modulo, funcion, nombre] += 1
        elif modulo == EL_PUNTO and nombre == "permitido" and isinstance(n.ctx, ast.Store):  # type: ignore[attr-defined]
            if isinstance(n, ast.Attribute):
                visto[modulo, funcion, "asigna permitido"] += 1
    return frozenset(visto.items())


def _quien_toca_los_permisos(fuentes: dict[str, str]) -> dict[tuple[str, str, str], int]:
    return dict(par for modulo, fuente in fuentes.items() for par in _del_modulo(modulo, fuente))


def _fuentes() -> dict[str, str]:
    modulos = {a.relative_to(APP).as_posix(): a for a in sorted(APP.rglob("*.py"))}
    del modulos["db/models.py"]  # la declara
    return {modulo: archivo.read_text(encoding="utf-8") for modulo, archivo in modulos.items()}


LO_UNICO = {
    (EL_PUNTO, EL_QUE_ESCRIBE, "insert"): 1,
    (EL_PUNTO, EL_QUE_ESCRIBE, "update"): 1,
    (EL_PUNTO, EL_QUE_ESCRIBE, "commit"): 1,
    (EL_PUNTO, "concedidos_por_rol", "add"): 1,  # a un `set` en memoria
    ("api/admin/personal.py", "cambiar_capitan_libera_con_cargos", "llama"): 1,
}


@pytest.mark.ac("AC-36.7", "AC-36.8")
def test_solo_el_interruptor_escribe_en_la_tabla_de_permisos() -> None:
    """Quien mueva `permiso_rol` por otro camino cambia este inventario del código de `app/`:

    - fuera de `db/models.py`, que la declara, ningún módulo nombra la tabla en un texto (SQL a
      mano, partido en literales, sumado o en una f-string) y sólo `permisos.py` usa su modelo;
    - en `permisos.py` se cuenta cada mención de algo que escribe (`ESCRITURAS`), como función, como
      método (`PermisoRol.__table__.update()`) o importado con otro nombre: sólo `guardar_…` las
      tiene, y no recibe ni el permiso ni el rol;
    - `guardar_…` tiene **una** llamada, la de su ruta (se cuentan llamadas, no archivos).

    **Lo que no ve:** un nombre armado al correr (`"".join(...)`, `format`, leído de la base), la
    tabla alcanzada sin nombrarla (recorrer `Base.metadata`), una función de otro módulo que reciba
    el modelo o la sentencia como argumento, y lo que está fuera de `app/` (migraciones y `scripts/`).
    Las demás pruebas de este archivo sí comprueban que ninguna ruta de hoy mueve otra fila."""
    assert _quien_toca_los_permisos(_fuentes()) == LO_UNICO
    firma = inspect.signature(permisos.guardar_capitan_libera_con_cargos)
    assert list(firma.parameters) == ["sesion", "restaurante_id", "usuario_id", "activo"]


OTRO = "services/personal.py"
LA_RUTA = "api/admin/personal.py"


@pytest.mark.ac("AC-36.7")
@pytest.mark.parametrize(
    ("modulo", "codigo_de_mas"),
    [
        pytest.param(OTRO, 'X = "UPDATE permiso_rol SET permitido = true"', id="SQL a mano"),
        pytest.param(
            OTRO, 'X = ("UPDATE permiso"\n "_rol SET permitido = true")', id="SQL partido"
        ),
        pytest.param(OTRO, 'X = "UPDATE permiso" + "_rol SET permitido = true"', id="SQL sumado"),
        pytest.param(OTRO, "X = f\"UPDATE {'permiso'}_rol SET permitido = true\"", id="f-string"),
        pytest.param(OTRO, 'X = Base.metadata.tables["permiso_rol"].update()', id="por metadata"),
        pytest.param(OTRO, "from app.db import models\nX = models.PermisoRol", id="otro modelo"),
        pytest.param(OTRO, "from app.db.models import PermisoRol as P", id="modelo con alias"),
        pytest.param(EL_PUNTO, "X = PermisoRol.__table__.update()", id="método de la tabla"),
        pytest.param(
            EL_PUNTO,
            "from sqlalchemy.dialects.postgresql import insert as upsert\nX = upsert(PermisoRol)",
            id="upsert con alias",
        ),
        pytest.param(EL_PUNTO, "cambiar = update", id="otro nombre para update"),
        pytest.param(EL_PUNTO, "def x(fila):\n    fila.permitido = True", id="asignar la fila"),
        pytest.param(EL_PUNTO, "def x(sesion, f):\n    sesion.add(f)", id="agregar una fila"),
        pytest.param(LA_RUTA, f"X = permisos.{EL_QUE_ESCRIBE}(1, 2, 3, True)", id="otra llamada"),
        pytest.param(LA_RUTA, f"X = permisos.{EL_QUE_ESCRIBE}", id="otra mención"),
        pytest.param(OTRO, f"from app.services.permisos import {EL_QUE_ESCRIBE} as g", id="alias"),
    ],
)
def test_la_guarda_ve_a_otro_que_escriba(modulo: str, codigo_de_mas: str) -> None:
    """Cada camino que la guarda dice ver, añadido al código de hoy, cambia el inventario."""
    fuentes = _fuentes()
    fuentes[modulo] += f"\n\n{codigo_de_mas}\n"
    assert _quien_toca_los_permisos(fuentes) != LO_UNICO


def cliente_openapi_paths() -> dict[str, Any]:
    from app.main import app

    paths: dict[str, Any] = app.openapi()["paths"]
    return paths


# ---------------------------------------------------------------------------
# Migración 0005: el permiso del resumen del turno, sólo de expansión
# ---------------------------------------------------------------------------


async def _filas_resumen(conexion: Any, restaurante: object) -> dict[str, bool]:
    filas = await conexion.execute(
        text(
            "SELECT rol::text, permitido FROM permiso_rol "
            "WHERE restaurante_id = :r AND permiso = 'ver_resumen_turno'"
        ),
        {"r": restaurante},
    )
    return dict(filas.all())


async def _check(conexion: Any) -> str:
    return str(
        await conexion.scalar(
            text(
                "SELECT pg_get_constraintdef(oid) FROM pg_constraint "
                "WHERE conname = 'ck_permiso_rol_permiso'"
            )
        )
    )


@pytest.mark.ac("AC-36.4")
async def test_0005_siembra_el_resumen_y_baja_a_0004(url_bd: str) -> None:
    async with base_desechable(url_bd, "permisos") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", "0004_ciclo_de_la_mesa", url=url)
            async with motor.begin() as conexion:
                viejo = await conexion.scalar(
                    text(
                        "INSERT INTO restaurante (nombre, slug) VALUES ('Viejo', 'viejo') "
                        "RETURNING id"
                    )
                )
                check_0004 = await _check(conexion)
                funcion_0004 = await conexion.scalar(
                    text("SELECT prosrc FROM pg_proc WHERE proname = 'fn_restaurante_siembra'")
                )
                assert await _filas_resumen(conexion, viejo) == {}

            alembic("upgrade", "head", url=url)
            async with motor.begin() as conexion:
                assert await _filas_resumen(conexion, viejo) == {"mesero": False, "capitan": True}
                nuevo = await conexion.scalar(
                    text(
                        "INSERT INTO restaurante (nombre, slug) VALUES ('Nuevo', 'nuevo') "
                        "RETURNING id"
                    )
                )
                assert await _filas_resumen(conexion, nuevo) == {"mesero": False, "capitan": True}
                check_0005 = await _check(conexion)
                assert "'ver_resumen_turno'" in check_0005
                assert (
                    check_0005.replace(", 'ver_resumen_turno'::character varying", "") == check_0004
                )
                validado = await conexion.scalar(
                    text(
                        "SELECT convalidated FROM pg_constraint "
                        "WHERE conname = 'ck_permiso_rol_permiso'"
                    )
                )
                assert validado is True

            alembic("downgrade", "0004_ciclo_de_la_mesa", url=url)
            async with motor.begin() as conexion:
                assert await _filas_resumen(conexion, viejo) == {}
                assert await _filas_resumen(conexion, nuevo) == {}
                assert await _check(conexion) == check_0004
                assert (
                    await conexion.scalar(
                        text("SELECT prosrc FROM pg_proc WHERE proname = 'fn_restaurante_siembra'")
                    )
                    == funcion_0004
                )

            alembic("upgrade", "head", url=url)
            async with motor.begin() as conexion:
                assert await _filas_resumen(conexion, viejo) == {"mesero": False, "capitan": True}
        finally:
            await motor.dispose()


# ---------------------------------------------------------------------------
# T-3.7 · el dueño desde su panel: las mismas acciones, todas permitidas
# ---------------------------------------------------------------------------

RID = "/restaurantes/{rid}"
# (método, ruta bajo /admin/restaurantes/{rid}) → permiso de §5 o `PERSONAL` (lo de todo el
# personal). Lista cerrada: las acciones de `/op` bajo `/pedidos` más las lecturas y el canje.
CLASIFICACION_DUENO: dict[tuple[str, str], str] = {
    ("GET", "/mesas-vivo"): PERSONAL,
    ("GET", "/mesas-vivo/{mesa_id}"): PERSONAL,
    ("GET", "/comandas"): PERSONAL,
    ("POST", "/linea"): PERSONAL,
    # Contrato de T-4.22 para T-4.23: regresar una mesa marcada con «No había nadie» (AC-42.20),
    # sólo el dueño (no tiene gemela en `/op`).
    ("POST", "/pedidos/mesas/{mesa_id}/regresar"): PERSONAL,
    **{
        (metodo, f"/pedidos{ruta}"): clase
        for (metodo, ruta), clase in CLASIFICACION.items()
        if metodo == "POST"
        and clase not in (PUBLICA, *SIN_APARATO_NI_PERSONA)
        and ruta not in {"/salir", "/platillos/{platillo_id}/disponible"}
        # Los avisos de un aparato no tienen gemela (T-4.70): el dueño no opera desde un aparato autorizado y
        # tiene los de sus teléfonos en `/admin/avisos`.
        and not ruta.startswith("/avisos/")
    },
}


def _rutas_dueno() -> dict[tuple[str, str], tuple[set[str], set[str]]]:
    """(método, ruta) → (permisos que declara su guarda, nombres de sus dependencias)."""
    vistas: dict[tuple[str, str], tuple[set[str], set[str]]] = {}
    prefijo = f"{A}/restaurantes/{{rid}}"
    for ruta, api, heredadas in rutas_api():
        if not ruta.startswith(prefijo):
            continue
        resto = ruta[len(prefijo) :]
        if not resto.startswith(("/pedidos/", "/mesas-vivo", "/comandas", "/linea")):
            continue
        llamadas = _dependencias(api.dependant) + [d.dependency for d in heredadas]
        declarados = {getattr(c, "permiso", None) for c in llamadas} - {None}
        nombres = {getattr(c, "__name__", "") for c in llamadas}
        for metodo in api.methods:
            vistas[(metodo, resto)] = ({str(p) for p in declarados}, nombres)
    return vistas


@pytest.mark.ac("AC-36.6")
def test_toda_ruta_de_pedidos_del_dueno_esta_clasificada() -> None:
    """Las rutas del panel son las de `/op` (salvo entrar, salir, la lista de nombres, el
    aparato, «Agotado» y el resumen) y cada una pasa por el dueño y por el punto de permisos
    con el mismo permiso que en `/op`."""
    vistas = _rutas_dueno()
    assert set(vistas) == set(CLASIFICACION_DUENO)
    for clave, (declarados, nombres) in vistas.items():
        assert "dueno_del_restaurante" in nombres, clave
        clase = CLASIFICACION_DUENO[clave]
        assert declarados == (set() if clase == PERSONAL else {clase}), clave


def test_ninguna_ruta_de_op_construye_un_dueno() -> None:
    """`permisos.Dueno` es una capacidad pura (nota de T-3.13 en T-3.7): sólo la construye
    `dueno_del_restaurante` en `app/api/admin/dependencias.py`. Ninguna ruta de `/op` depende de
    ella y ningún módulo de `app/` fuera de ese la instancia."""
    from pathlib import Path

    for _ruta, api, heredadas in _iterar():
        nombres = {getattr(c, "__name__", "") for c in _dependencias(api.dependant)}
        nombres |= {getattr(d.dependency, "__name__", "") for d in heredadas}
        assert "dueno_del_restaurante" not in nombres
    raiz = Path(__file__).resolve().parents[2] / "app"
    construyen = sorted(
        str(p.relative_to(raiz))
        for p in raiz.rglob("*.py")
        if re.search(r"\bDueno\(", p.read_text(encoding="utf-8"))
    )
    assert construyen == ["api/admin/dependencias.py"], construyen


CASOS_DUENO = sorted(CLASIFICACION_DUENO)


@pytest.mark.ac("AC-36.6")
@pytest.mark.parametrize(("metodo", "ruta"), CASOS_DUENO, ids=[f"{m} {r}" for m, r in CASOS_DUENO])
async def test_el_dueno_llega_a_toda_ruta_de_su_panel(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    cabecera_operador: dict[str, str],
    metodo: str,
    ruta: str,
) -> None:
    """Sin ninguna fila en `permiso_rol` (el dueño no tiene filas, AC-36.6): ninguna ruta da el
    404 del permiso; con el id sin forma, 422 (la ruta siguió), y sin id, la respuesta real."""
    await sesion.execute(
        text("DELETE FROM permiso_rol WHERE restaurante_id = :r"), {"r": restaurante.id}
    )
    await sesion.commit()
    resto = ruta.removeprefix("/pedidos")
    url = f"{A}/restaurantes/{restaurante.id}" + re.sub(r"\{[^}]+\}", SIN_FORMA, ruta)
    respuesta = await _pedir(cliente, metodo, url, cabecera_operador, _cuerpo(resto))
    esperado = 422 if "{" in ruta else (204 if ruta == "/linea" else 200)
    assert respuesta.status_code == esperado, respuesta.text
