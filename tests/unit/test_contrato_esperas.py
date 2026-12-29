"""T-4.98: el contrato dice que cualquier ruta puede pedir que esperes.

Un 503 con `Retry-After` sale de cualquier ruta que use la base (02 §10.4, `app/core/errores.py`), y
una escritura que pierde la conexión contesta 500 `BASE_NO_DISPONIBLE`. Ninguna ruta lo escribe: lo
pone `app.api.esperas` a todas las de las tres audiencias, menos las de estas listas cerradas.
"""

from __future__ import annotations

from typing import Any

import pytest
from fastapi.dependencies.models import Dependant
from fastapi.routing import iter_route_contexts

from app.api.admin.avisos import avisos_encendidos as avisos_del_panel
from app.api.operacion.avisos import avisos_encendidos as avisos_del_personal
from app.db import get_db_session
from app.main import app, create_app
from app.schemas.comun import errores

AUDIENCIAS = ("/api/v1/p/", "/api/v1/op/", "/api/v1/admin/")
METODOS = ("get", "head", "post", "put", "patch", "delete")
LECTURAS = ("GET", "HEAD")
DE_LA_BASE = ("SERVICIO_OCUPADO", "BASE_NO_DISPONIBLE")

# Las que no llevan lo de la base, cada una con su motivo. Una que entre o salga se decide aquí.
NO_TOCAN_LA_BASE = {
    "GET /api/v1/admin/avisos/llave": "sólo devuelve la llave pública de `Settings`",
    "GET /api/v1/admin/textos": "los textos legales salen de los archivos de la imagen (T-4.112)",
    "GET /api/v1/p/textos": "los textos legales salen de los archivos de la imagen (T-4.112)",
}
NO_FALLAN_POR_LA_BASE = {
    "POST /api/v1/p/eventos": "`registrar_lote` atrapa todo y contesta 202 (04_API_Spec §2.6)",
}
LINEAS = {
    "GET /api/v1/p/sesion/eventos": "línea de avisos: se queda como estaba (T-4.98)",
    "GET /api/v1/op/eventos": "línea de avisos: se queda como estaba (T-4.98)",
    "GET /api/v1/admin/eventos/{rid}": "línea de avisos: se queda como estaba (T-4.98)",
}
SIN_LO_DE_LA_BASE = {**NO_TOCAN_LA_BASE, **NO_FALLAN_POR_LA_BASE, **LINEAS}

# El 503 propio que ya declaraban: se conserva y se suma el de la base.
P = "/api/v1/admin"
PROPIOS = {
    f"POST {P}/platillos/{{platillo_id}}/foto": ("ALMACEN_NO_DISPONIBLE",),
    f"POST {P}/restaurantes/{{rid}}/importaciones": (
        "IMPORTACION_NO_DISPONIBLE",
        "ALMACEN_NO_DISPONIBLE",
    ),
    f"POST {P}/restaurantes/{{rid}}/importaciones/{{importacion_id}}/reintentar": (
        "IMPORTACION_NO_DISPONIBLE",
    ),
    f"POST {P}/restaurantes/{{rid}}/correo/comprobacion": ("SIN_CORREO", "CORREO_NO_SALIO"),
}


# Las que además se ocupan solas (una cola llena o una carrera, no la base) y dicen su motivo delante
# del texto de la base. Se hallan por quién llama a quien lo lanza.
SE_OCUPAN_SOLAS = {
    f"POST {P}/platillos/{{platillo_id}}/foto": "`assets._procesar_en_cola`",
    f"GET {P}/restaurantes/{{rid}}/mesas/qr.pdf": "`qr_pdf`, un PDF a la vez",
    f"POST {P}/restaurantes/{{rid}}/importaciones": "`importaciones._preparar_en_cola`",
    f"POST {P}/restaurantes/{{rid}}/personal": "`personal.hashear_pin`",
    f"POST {P}/personal/{{personal_id}}/pin": "`personal.hashear_pin`",
    "POST /api/v1/op/entrar": "`personal.verificar_pin` y `comanda.hash_de_relleno`",
    "POST /api/v1/p/sesion/entrar": "`entrada._ocupado`",
}


def _operaciones(documento: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {
        f"{metodo.upper()} {ruta}": operacion
        for ruta, operaciones in documento["paths"].items()
        if ruta.startswith(AUDIENCIAS)
        for metodo, operacion in operaciones.items()
        if metodo in METODOS
    }


def _usa(dependencia: Dependant, funcion: object) -> bool:
    return dependencia.call is funcion or any(_usa(d, funcion) for d in dependencia.dependencies)


def _las_que_usan(*funciones: object) -> set[str]:
    halladas = set()
    for contexto in iter_route_contexts(app.routes):
        dependencia = getattr(contexto, "dependant", None)
        if dependencia is None or not str(contexto.path).startswith(AUDIENCIAS):
            continue
        if any(_usa(dependencia, funcion) for funcion in funciones):
            halladas |= {f"{metodo} {contexto.path}" for metodo in contexto.methods or ()}
    return halladas & set(_operaciones(app.openapi()))


def _descripcion(operacion: dict[str, Any], codigo: str) -> str:
    return str(operacion["responses"].get(codigo, {}).get("description", ""))


def _lleva_la_envoltura(operacion: dict[str, Any], codigo: str) -> bool:
    contenido = operacion["responses"][codigo]["content"]
    return contenido["application/json"]["schema"] == {
        "$ref": "#/components/schemas/ErrorRespuesta"
    }


CON_LO_DE_LA_BASE = sorted(set(_operaciones(app.openapi())) - set(SIN_LO_DE_LA_BASE))
ESCRITURAS = [n for n in CON_LO_DE_LA_BASE if n.split()[0] not in LECTURAS]


def test_hay_operaciones_de_las_tres_audiencias() -> None:
    for audiencia in AUDIENCIAS:
        assert any(audiencia in n for n in CON_LO_DE_LA_BASE), audiencia
        assert any(audiencia in n for n in ESCRITURAS), audiencia


@pytest.mark.parametrize("nombre", CON_LO_DE_LA_BASE)
def test_toda_operacion_dice_que_puede_pedir_que_esperes(nombre: str) -> None:
    operacion = _operaciones(app.openapi())[nombre]
    assert "503" in operacion["responses"], "no declara el 503"
    dice = _descripcion(operacion, "503")
    assert "De la base, con `Retry-After`" in dice and "`SERVICIO_OCUPADO`" in dice
    # Una escritura que pierde la conexión no es un 503: no se sabe si se hizo (02 §10.4).
    assert ("`BASE_NO_DISPONIBLE`" in dice) is (nombre.split()[0] in LECTURAS)
    assert _lleva_la_envoltura(operacion, "503")


@pytest.mark.parametrize("nombre", ESCRITURAS)
def test_una_escritura_dice_que_puede_no_saberse_si_se_hizo(nombre: str) -> None:
    operacion = _operaciones(app.openapi())[nombre]
    assert "500" in operacion["responses"], "no declara el 500"
    dice = _descripcion(operacion, "500")
    assert "`BASE_NO_DISPONIBLE`" in dice and "no se sabe si se hizo" in dice
    assert "sin `Retry-After`" in dice
    assert _lleva_la_envoltura(operacion, "500")


def test_una_lectura_no_declara_el_500() -> None:
    operaciones = _operaciones(app.openapi())
    lecturas = [n for n in operaciones if n.split()[0] in LECTURAS]
    assert lecturas
    assert [n for n in lecturas if "500" in operaciones[n]["responses"]] == []


@pytest.mark.parametrize("nombre", sorted(SIN_LO_DE_LA_BASE))
def test_las_de_la_lista_cerrada_no_lo_llevan(nombre: str) -> None:
    operacion = _operaciones(app.openapi())[nombre]  # la lista no nombra rutas que ya no existen
    assert "500" not in operacion["responses"]
    assert not any(codigo in _descripcion(operacion, "503") for codigo in DE_LA_BASE)


def test_las_que_no_tocan_la_base_son_las_de_la_lista() -> None:
    """Se lee de las dependencias de cada ruta: una nueva sin base cae aquí y alguien decide."""
    sin_base = set(_operaciones(app.openapi())) - _las_que_usan(get_db_session)
    assert sin_base == set(NO_TOCAN_LA_BASE)


@pytest.mark.parametrize(("nombre", "codigos"), sorted(PROPIOS.items()))
def test_el_503_propio_se_conserva_junto_al_de_la_base(
    nombre: str, codigos: tuple[str, ...]
) -> None:
    dice = _descripcion(_operaciones(app.openapi())[nombre], "503")
    for codigo in (*codigos, "SERVICIO_OCUPADO"):
        assert f"`{codigo}`" in dice, codigo


def test_los_avisos_apagados_los_dicen_justo_las_rutas_que_los_miran() -> None:
    operaciones = _operaciones(app.openapi())
    lo_dicen = {
        n for n, o in operaciones.items() if "`AVISOS_NO_DISPONIBLES`" in _descripcion(o, "503")
    }
    assert lo_dicen == _las_que_usan(avisos_del_panel, avisos_del_personal)
    assert lo_dicen - set(SIN_LO_DE_LA_BASE)  # y no pisa lo de la base
    for nombre in lo_dicen - set(SIN_LO_DE_LA_BASE):
        assert "`SERVICIO_OCUPADO`" in _descripcion(operaciones[nombre], "503"), nombre


def test_ninguna_operacion_nombra_un_codigo_de_otra() -> None:
    """Antes, `errores(503)` nombraba el almacén y la importación en todas las rutas."""
    for nombre, operacion in _operaciones(app.openapi()).items():
        dice = _descripcion(operacion, "503")
        for codigo in (
            "ALMACEN_NO_DISPONIBLE",
            "IMPORTACION_NO_DISPONIBLE",
            "SIN_CORREO",
            "CORREO_NO_SALIO",
        ):
            if codigo in dice:
                assert codigo in PROPIOS.get(nombre, ()), (nombre, codigo)


def test_las_que_se_ocupan_solas_dicen_su_motivo_delante() -> None:
    """El de la base ya promete la cabecera; éstas añaden por qué se ocupan sin ella."""
    operaciones = _operaciones(app.openapi())
    propios = {n: _descripcion(o, "503").split("De la base")[0] for n, o in operaciones.items()}
    assert {n for n, dice in propios.items() if "`SERVICIO_OCUPADO`" in dice} == set(
        SE_OCUPAN_SOLAS
    )
    for nombre in SE_OCUPAN_SOLAS:
        assert "`SERVICIO_OCUPADO`, con `Retry-After`: " in propios[nombre], nombre


def test_ningun_503_dice_que_va_sin_la_cabecera() -> None:
    """T-4.133: todo «inténtalo en un momento» dice cuánto esperar."""
    faltan = [
        n
        for n, o in _operaciones(app.openapi()).items()
        if "sin `Retry-After`" in _descripcion(o, "503")
    ]
    assert faltan == []


def test_el_503_no_se_escribe_a_mano_con_errores() -> None:
    with pytest.raises(KeyError):
        errores(503)


def test_una_ruta_nueva_lo_trae_sin_que_nadie_se_acuerde() -> None:
    nueva = create_app()
    nueva.openapi()  # el documento ya armado: FastAPI lo rehace al cambiar las rutas
    for metodo in ("GET", "POST"):
        nueva.add_api_route("/api/v1/op/recien-hecha", lambda: None, methods=[metodo], name=metodo)
    ruta = nueva.openapi()["paths"]["/api/v1/op/recien-hecha"]
    assert set(ruta["get"]["responses"]) == {"200", "503"}
    assert set(ruta["post"]["responses"]) == {"200", "500", "503"}


def test_pedir_el_contrato_dos_veces_no_repite_el_texto() -> None:
    primera = app.openapi()
    assert app.openapi() is primera
    for operacion in _operaciones(primera).values():
        assert _descripcion(operacion, "503").count("De la base") <= 1
