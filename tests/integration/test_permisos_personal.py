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
"""

from __future__ import annotations

import json
import re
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
from app.core.seguridad import verificar_token_personal
from app.db.models import Mesa, PersonalRestaurante, Restaurante
from app.services import comanda, permisos
from tests.bd_pruebas import alembic, base_desechable
from tests.conftest import Fabrica
from tests.integration.test_auth_admin import rutas_api
from tests.personal_pruebas import cabecera_de, token_de

OP = "/api/v1/op"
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
# T-3.27: las únicas sin aparato autorizado (es lo que vienen a conseguir, ADR-019 punto 2).
CODIGO_APARATO = "código del aparato"
PERSONAL = "personal"  # todo el personal: no está en la tabla de §5

# (método, ruta bajo /op) → permiso de §5, `PERSONAL` o `PUBLICA`. Lista cerrada.
CLASIFICACION: dict[tuple[str, str], str] = {
    ("POST", "/aparatos/codigo"): CODIGO_APARATO,
    ("GET", "/aparatos/codigo"): CODIGO_APARATO,
    ("POST", "/entrar"): PUBLICA,
    ("GET", "/personal/{slug}"): PUBLICA,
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
}

# Las que la prueba HTTP no recorre: la línea es un flujo (sus reglas, en `test_op_linea.py`).
NO_POR_HTTP = {("GET", "/eventos")}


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
    return None


async def _pedir(
    cliente: AsyncClient, metodo: str, url: str, cabecera: dict[str, str], cuerpo: Any
) -> Any:
    if metodo == "GET":
        return await cliente.get(url, headers=cabecera)
    return await cliente.post(url, headers=cabecera, json=cuerpo)


async def _fijar(sesion: AsyncSession, restaurante_id: Any, rol: str, permiso: str, valor: bool):
    await sesion.execute(
        text(
            "UPDATE permiso_rol SET permitido = :v "
            "WHERE restaurante_id = :r AND rol = CAST(:rol AS rol_personal) AND permiso = :p"
        ),
        {"v": valor, "r": restaurante_id, "rol": rol, "p": permiso},
    )
    await sesion.commit()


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
        assert con_aparato is (esperado != CODIGO_APARATO), clave
        if esperado == CODIGO_APARATO:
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
    if clase not in (PUBLICA, CODIGO_APARATO) and (metodo, ruta) not in NO_POR_HTTP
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
    metodo: str,
    ruta: str,
    rol: str,
) -> None:
    """Con el restaurante recién creado (los valores de §5, AC-36.4) y con la fila invertida
    en la base: sin permiso, el mismo 404 que una ruta que no existe; con él, la ruta sigue
    (422 por el id sin forma, o 200)."""
    persona = await fabrica_personal(restaurante, rol=rol)
    cabecera = await cabecera_de(sesion, persona)
    inexistente = await _ruta_inexistente(cliente, cabecera)
    clase = CLASIFICACION[(metodo, ruta)]
    tiene_id = "{" in ruta
    url = _url(ruta, SIN_FORMA)
    cuerpo = _cuerpo(ruta)

    async def comprobar(permitido: bool) -> None:
        respuesta = await _pedir(cliente, metodo, url, cabecera, cuerpo)
        if permitido:
            assert respuesta.status_code == (422 if tiene_id else 200), respuesta.text
        else:
            assert respuesta.status_code == 404, respuesta.text
            assert _sin_id(respuesta.json()) == inexistente

    if clase == PERSONAL:
        await comprobar(True)
        return
    sembrado = TABLA_SPEC_001[clase][ROLES.index(rol)]
    await comprobar(sembrado)
    await _fijar(sesion, restaurante.id, rol, clase, not sembrado)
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
    id sin forma); con cargos, ni la mesera ni el capitán lo tienen en la v1."""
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
    await _fijar(sesion, otro.id, "mesero", "cambiar_entrada", True)
    await sesion.execute(
        text(
            "DELETE FROM permiso_rol WHERE restaurante_id = :r AND rol = 'mesero' "
            "AND permiso = 'cambiar_entrada'"
        ),
        {"r": restaurante.id},
    )
    assert not await permisos.puede(sesion, mesero, "cambiar_entrada")


# ---------------------------------------------------------------------------
# AC-36.7 · no existe ruta para editar permisos
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-36.7")
async def test_no_existe_ruta_para_cambiar_un_permiso(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_personal: Fabrica,
    cabecera_operador: dict[str, str],
) -> None:
    escrituras = [
        (metodo, ruta)
        for ruta, api, _ in rutas_api()
        for metodo in api.methods
        if metodo != "GET" and "permis" in ruta.lower()
    ]
    assert escrituras == []
    for ruta, operaciones in cliente_openapi_paths().items():
        if "permis" in ruta.lower():
            assert set(operaciones) <= {"get"}, ruta
    capitan = await fabrica_personal(restaurante, rol="capitan")
    cabecera = await cabecera_de(sesion, capitan)
    rid = restaurante.id
    for metodo in ("POST", "PUT", "PATCH", "DELETE"):
        for url, cabeceras in (
            (f"{OP}/permisos", cabecera),
            (f"{OP}/permisos/mesero/cambiar_entrada", cabecera),
            (f"/api/v1/admin/restaurantes/{rid}/permisos", cabecera_operador),
        ):
            respuesta = await cliente.request(
                metodo, url, headers=cabeceras, json={"permitido": True}
            )
            assert respuesta.status_code in (404, 405), (metodo, url)
    assert await permisos.puede(sesion, await _actual(sesion, capitan), "cambiar_entrada")
    assert not [n for n in dir(permisos) if n.startswith(("cambiar", "editar", "fijar"))]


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

A = "/api/v1/admin"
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
        and clase not in (PUBLICA, CODIGO_APARATO)
        and ruta not in {"/salir", "/platillos/{platillo_id}/disponible"}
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
