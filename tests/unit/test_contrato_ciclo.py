"""T-3.0: `/openapi.json` publica el contrato completo de la Fase 3 desde el primer día.

Contrato primero (04 §2): los carriles E y H generan sus tipos con
`npm --prefix frontend run sincronizar` y trabajan con datos simulados validados con Ajv
mientras el backend pone las rutas reales. Aquí se fija:

- que cada ruta de la fase está en el contrato con sus esquemas (`CONTRATO_FASE_3`); la tarea
  que la implementa conserva método, ruta y esquema;
- lo que **no** existe: editar permisos (AC-36.7), salvo el interruptor del dueño para que el
  capitán libere con cargos (AC-36.8, T-4.46), cobrar, repartir o reportar propinas
  (AC-37.9) y capturar descuentos o cualquier monto (AC-37.11);
- que las marcas de tiempo y la propina no llevan nada del comensal (AC-35.5);
- que, con la fase completa (T-3.7), no queda ni vuelve sin decirlo ninguna ruta de contrato.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterator
from typing import Any

import pytest
from httpx import ASGITransport, AsyncClient
from pydantic import ValidationError

from app.core.config import LATIDO_ADR_S, Settings
from app.main import app
from tests.sitios_pruebas import SITIO_CARTA

P, OP, A = "/api/v1/p", "/api/v1/op", "/api/v1/admin"
R = "/restaurantes/{rid}"
UUID_X = "00000000-0000-4000-8000-0000000000aa"

# (método, ruta, esquema 2xx; `None` sin cuerpo; `evento:` para las líneas text/event-stream)
ACCIONES_MESA = [
    ("post", "/mesas/{mesa_id}/cuentas/cerrar"),
    ("post", "/mesas/{mesa_id}/limpia"),
    ("post", "/mesas/{mesa_id}/reabrir"),
    ("post", "/mesas/{mesa_id}/liberar"),
    ("post", "/mesas/{mesa_id}/todo-bien"),
    ("post", "/mesas/{mesa_id}/mandar-ronda"),
    ("post", "/mesas/{mesa_id}/entrada"),
    ("post", "/miembros/{miembro_id}/cuenta/cerrar"),
    ("post", "/miembros/{miembro_id}/cuenta/reabrir"),
    ("post", "/miembros/{miembro_id}/pago/validar"),
    ("post", "/miembros/{miembro_id}/quitar"),
    ("post", "/miembros/{miembro_id}/flotante"),
    ("post", "/miembros/{miembro_id}/pasar-cuenta"),
    ("post", "/items/{item_id}/cancelar"),
    # Aprobar y rechazar una solicitud de entrada los retiró T-4.26 (Spec 004, A14).
]
ACCIONES_PISO = [
    ("post", "/comandas/{comanda_id}/atender", "ComandaOp"),
    ("post", "/comandas/{comanda_id}/servir", "ComandaOp"),
    ("post", "/llamadas/{llamada_id}/atender", "LlamadaOp"),
]
CONTRATO_FASE_3 = [
    # Comensal
    ("get", f"{P}/sesion", "SesionEstado"),
    ("get", f"{P}/sesion/eventos", "evento:MensajeLinea"),
    # `GET /p/solicitud` (T-3.10) la retiró T-4.26 con las solicitudes de entrada.
    ("post", f"{P}/orden/items", "MiOrden"),
    ("patch", f"{P}/orden/items/{{item_id}}", "MiOrden"),
    ("delete", f"{P}/orden/items/{{item_id}}", "MiOrden"),
    ("post", f"{P}/orden/confirmar", "MiOrden"),
    ("post", f"{P}/orden/deshacer", "MiOrden"),
    ("post", f"{P}/orden/no-voy-a-pedir", "MiOrden"),
    ("post", f"{P}/llamar-mesero", "LlamadaRespuesta"),
    ("get", f"{P}/cuenta", "CuentaComensal"),
    ("post", f"{P}/cuenta/cerrar", "CuentaComensal"),
    ("put", f"{P}/cuenta/propina", "CuentaComensal"),
    ("post", f"{P}/cuenta/ya-pague", "CuentaComensal"),
    ("post", f"{P}/mesa/salir", None),
    # Personal
    ("get", f"{OP}/personal/{{slug}}", "PersonalDelRestaurante"),
    ("post", f"{OP}/entrar", "SesionPersonal"),
    ("post", f"{OP}/salir", None),
    ("get", f"{OP}/eventos", "evento:MensajeLinea"),
    ("get", f"{OP}/mesas", "MesasOp"),
    ("get", f"{OP}/mesas/{{mesa_id}}", "MesaDetalleOp"),
    ("get", f"{OP}/comandas", "ComandasOp"),
    ("get", f"{OP}/platillos", "PlatilloOp[]"),
    ("post", f"{OP}/platillos/{{platillo_id}}/disponible", "PlatilloOp"),
    ("get", f"{OP}/resumen", "ResumenTurno"),
    *((m, f"{OP}{r}", e) for m, r, e in ACCIONES_PISO),
    *((m, f"{OP}{r}", "MesaDetalleOp") for m, r in ACCIONES_MESA),
    # Aparatos autorizados del personal (T-3.27, Spec 003): el aparato y el dueño.
    ("post", f"{OP}/aparatos/codigo", "CodigoAparatoRespuesta"),
    ("get", f"{OP}/aparatos/codigo", "EstadoCodigoAparato"),
    ("post", f"{OP}/aparatos/pase/mirar", "PaseMiradoRespuesta"),  # T-4.64
    ("post", f"{OP}/aparatos/pase/canjear", "PaseCanjeadoRespuesta"),
    ("post", f"{A}{R}/aparatos/pase", "PaseAparatoRespuesta"),
    ("get", f"{A}{R}/aparatos", "AparatosRespuesta"),
    ("post", f"{A}{R}/aparatos", "AparatoRespuesta"),
    ("patch", f"{A}{R}/aparatos/{{aparato_id}}", "AparatoRespuesta"),
    ("post", f"{A}{R}/aparatos/{{aparato_id}}/baja", None),
    ("post", f"{A}{R}/aparatos/codigos/descartar", None),
    # Dueño desde su panel (T-3.7)
    ("get", f"{A}{R}/mesas-vivo", "MesasDueno"),
    ("get", f"{A}{R}/mesas-vivo/{{mesa_id}}", "MesaDetalleOp"),
    ("get", f"{A}{R}/comandas", "ComandasOp"),
    ("post", f"{A}{R}/linea", None),
    ("get", f"{A}/eventos/{{rid}}", "evento:MensajeLinea"),  # un pase por restaurante (B1)
    *((m, f"{A}{R}/pedidos{r}", e) for m, r, e in ACCIONES_PISO),
    *((m, f"{A}{R}/pedidos{r}", "MesaDetalleOp") for m, r in ACCIONES_MESA),
]


@pytest.fixture(scope="module")
async def openapi() -> dict[str, Any]:
    async with AsyncClient(transport=ASGITransport(app=app), base_url=f"http://{SITIO_CARTA}") as c:
        respuesta = await c.get("/openapi.json")
    assert respuesta.status_code == 200
    documento: dict[str, Any] = respuesta.json()
    return documento


def _esquema_2xx(operacion: dict[str, Any]) -> str | None:
    for codigo, respuesta in operacion["responses"].items():
        if not codigo.startswith("2"):
            continue
        contenido = respuesta.get("content", {})
        if "text/event-stream" in contenido:
            return "evento:" + contenido["text/event-stream"]["schema"]["$ref"].rsplit("/", 1)[-1]
        esquema = contenido.get("application/json", {}).get("schema")
        if not esquema:
            return None
        if esquema.get("type") == "array":
            return esquema["items"]["$ref"].rsplit("/", 1)[-1] + "[]"
        return str(esquema["$ref"].rsplit("/", 1)[-1])
    return None


@pytest.mark.parametrize(
    ("metodo", "ruta", "esquema"),
    CONTRATO_FASE_3,
    ids=[f"{m.upper()} {r}" for m, r, _ in CONTRATO_FASE_3],
)
def test_cada_ruta_de_la_fase_3_esta_en_el_contrato(
    openapi: dict[str, Any], metodo: str, ruta: str, esquema: str | None
) -> None:
    assert ruta in openapi["paths"], ruta
    assert metodo in openapi["paths"][ruta], (metodo, ruta)
    assert _esquema_2xx(openapi["paths"][ruta][metodo]) == esquema


def _esquemas(openapi: dict[str, Any]) -> dict[str, Any]:
    esquemas: dict[str, Any] = openapi["components"]["schemas"]
    return esquemas


def _propiedades(openapi: dict[str, Any], nombre: str, vistos: set[str] | None = None) -> set[str]:
    """Todos los nombres de propiedad de un esquema, siguiendo sus `$ref`."""
    vistos = set() if vistos is None else vistos
    if nombre in vistos:
        return set()
    vistos.add(nombre)
    nombres: set[str] = set()

    def recorrer(nodo: Any) -> None:
        if isinstance(nodo, dict):
            if "$ref" in nodo:
                nombres.update(_propiedades(openapi, nodo["$ref"].rsplit("/", 1)[-1], vistos))
            for clave, valor in nodo.get("properties", {}).items():
                nombres.add(clave)
                recorrer(valor)
            for clave, valor in nodo.items():
                if clave != "properties":
                    recorrer(valor)
        elif isinstance(nodo, list):
            for valor in nodo:
                recorrer(valor)

    recorrer(_esquemas(openapi)[nombre])
    return nombres


def _cuerpos(openapi: dict[str, Any]) -> Iterator[tuple[str, str, str]]:
    """(método, ruta, esquema) de cada cuerpo de entrada JSON del contrato."""
    for ruta, operaciones in openapi["paths"].items():
        for metodo, operacion in operaciones.items():
            contenido = operacion.get("requestBody", {}).get("content", {})
            esquema = contenido.get("application/json", {}).get("schema", {})
            if "$ref" in esquema:
                yield metodo, ruta, esquema["$ref"].rsplit("/", 1)[-1]


# ---------------------------------------------------------------------------
# Lo que no existe en la v1
# ---------------------------------------------------------------------------


# El único valor de `permiso_rol` que se mueve (T-4.46, AC-36.8): leerlo y cambiarlo, el dueño.
INTERRUPTOR = f"{A}/restaurantes/{{rid}}/capitan-libera-con-cargos"
RUTAS_T_4_46 = {("get", INTERRUPTOR), ("put", INTERRUPTOR)}
# T-4.52 (AC-31.14): un comensal se queda con la cuenta que quedó en la mesa.
TOMAR_CUENTA = f"{P}/miembros/{{miembro_id}}/tomar-cuenta"
RUTAS_T_4_52 = {("post", TOMAR_CUENTA)}
# T-4.47 (US-44): el dueño da de baja su restaurante, lo vuelve a abrir y descarga su carta.
RUTAS_T_4_47 = {
    ("post", f"{A}/restaurantes/{{rid}}/baja"),
    ("get", f"{A}/restaurantes/{{rid}}/carta.csv"),
    ("get", f"{A}/bajas"),
    ("post", f"{A}/bajas/{{baja_id}}/reabrir"),
    ("get", f"{A}/bajas/{{baja_id}}/carta.csv"),
}
# T-4.58 (US-45): el dueño ve y comprueba el correo del restaurante; las tres últimas las abre, sin
# cuenta, quien recibe el correo.
RUTAS_T_4_58 = {
    ("get", f"{A}/restaurantes/{{rid}}/correo"),
    ("post", f"{A}/restaurantes/{{rid}}/correo/comprobacion"),
    ("post", f"{A}/correo/ver"),
    ("post", f"{A}/correo/aceptar"),
    ("post", f"{A}/correo/rechazar"),
}
# T-4.59 (US-45): los teléfonos del dueño; las cuatro últimas las usan, sin cuenta, la página de avisos del
# iPhone y su worker.
RUTAS_T_4_59 = {
    ("get", f"{A}/avisos"),
    ("post", f"{A}/avisos/{{rid}}/telefonos"),
    ("post", f"{A}/avisos/{{rid}}/telefonos/codigo"),
    ("post", f"{A}/avisos/{{rid}}/telefonos/{{telefono_id}}/numero"),
    ("post", f"{A}/avisos/{{rid}}/telefonos/{{telefono_id}}/prueba"),
    ("delete", f"{A}/avisos/telefonos/{{telefono_id}}"),
    ("post", f"{A}/avisos/este"),
    ("post", f"{A}/avisos/salir"),
    ("get", f"{A}/avisos/llave"),
    ("post", f"{A}/avisos/codigo"),
    ("post", f"{A}/avisos/sigo"),
    ("post", f"{A}/avisos/acuse"),
}


@pytest.mark.ac("AC-36.7")
def test_no_existe_ruta_para_editar_permisos_salvo_el_interruptor(openapi: dict[str, Any]) -> None:
    """Ninguna ruta de permisos y ningún cuerpo que nombre un permiso, un rol (salvo el alta y la
    edición de una persona) o «permitido». Quién escribe en la tabla lo vigila, módulo por módulo,
    `test_permisos_personal.test_solo_el_interruptor_escribe_en_la_tabla_de_permisos`."""
    for ruta, operaciones in openapi["paths"].items():
        if "permis" in ruta:
            assert set(operaciones) <= {"get"}, ruta
    con_rol = set()
    for metodo, ruta, esquema in _cuerpos(openapi):
        propiedades = _propiedades(openapi, esquema)
        assert not {"permiso", "permisos", "permitido"} & propiedades, (metodo, ruta)
        if "rol" in propiedades:
            con_rol.add((metodo, ruta))
    assert con_rol == {
        ("post", f"{A}/restaurantes/{{rid}}/personal"),
        ("patch", f"{A}/personal/{{personal_id}}"),
    }


@pytest.mark.ac("AC-36.7", "AC-36.8")
def test_el_interruptor_solo_recibe_un_booleano(openapi: dict[str, Any]) -> None:
    """Ni el nombre del permiso ni el rol viajan: la ruta es de ese valor, el único parámetro es
    el restaurante y el cuerpo es un booleano, obligatorio y sin campos de más."""
    operaciones = openapi["paths"][INTERRUPTOR]
    assert set(operaciones) == {"get", "put"}
    for operacion in operaciones.values():
        assert [(p["in"], p["name"]) for p in operacion.get("parameters", [])] == [("path", "rid")]
    cuerpo = operaciones["put"]["requestBody"]
    assert cuerpo["required"] is True
    esquema = _resolver_esquema(openapi, cuerpo["content"]["application/json"]["schema"])
    assert {n: c["type"] for n, c in esquema["properties"].items()} == {"activo": "boolean"}
    assert esquema["required"] == ["activo"]
    assert esquema["additionalProperties"] is False
    for operacion in operaciones.values():
        salida = operacion["responses"]["200"]["content"]["application/json"]["schema"]
        propiedades = _resolver_esquema(openapi, salida)["properties"]
        assert {n: c["type"] for n, c in propiedades.items()} == {"activo": "boolean"}


def _resolver_esquema(openapi: dict[str, Any], esquema: dict[str, Any]) -> dict[str, Any]:
    ref = esquema.get("$ref")
    resuelto: dict[str, Any] = _esquemas(openapi)[ref.rsplit("/", 1)[1]] if ref else esquema
    return resuelto


@pytest.mark.ac("AC-36.7")
def test_quien_entra_lee_sus_permisos_sin_poder_cambiarlos(openapi: dict[str, Any]) -> None:
    """Los permisos sólo salen (para no mostrar lo que no puede hacer), nunca entran."""
    permisos = _esquemas(openapi)["SesionPersonal"]["properties"]["permisos"]
    valores = set(
        _esquemas(openapi)["Permiso"]["enum"]
        if "$ref" in permisos["items"]
        else permisos["items"]["enum"]
    )
    assert {"mesa_limpia", "liberar_con_cargos", "cambiar_entrada"} <= valores
    assert "cambiar_permisos_meseros" in valores  # sembrado (v1.1) pero sin ruta que lo use


PALABRAS_PROHIBIDAS_PROPINA = ("cobr", "repart", "report", "liquid", "pagar", "propinas")


@pytest.mark.ac("AC-37.9")
def test_no_existe_ruta_que_cobre_reparta_o_reporte_propinas(openapi: dict[str, Any]) -> None:
    for ruta, operaciones in openapi["paths"].items():
        minuscula = ruta.lower()
        assert not [p for p in PALABRAS_PROHIBIDAS_PROPINA if p in minuscula], ruta
        if "propina" in minuscula:
            # Sólo declarar la propia propina, como dato (AC-37.5, AC-37.8).
            assert (ruta, set(operaciones)) == (f"{P}/cuenta/propina", {"put"})


@pytest.mark.ac("AC-37.9")
def test_la_propina_declarada_es_solo_un_dato_en_centavos(openapi: dict[str, Any]) -> None:
    propina = _esquemas(openapi)["PropinaDeclarada"]
    assert set(propina["properties"]) == {"propina_centavos"}
    assert propina["properties"]["propina_centavos"]["minimum"] == 0
    assert propina["properties"]["propina_centavos"]["type"] == "integer"
    cuenta = _esquemas(openapi)["CuentaComensal"]["properties"]
    assert {"consumo_centavos", "propina_centavos", "total_a_cobrar_centavos"} <= set(cuenta)


RUTAS_VALIDAR_PAGO = {
    f"{base}/miembros/{{miembro_id}}/pago/validar" for base in (OP, f"{A}{R}/pedidos")
}
PALABRAS_DESCUENTO = ("descuent", "cupon", "cupón", "cortesia", "promocion", "bonific")
# Ningún cuerpo de entrada lleva dinero salvo la propina declarada (regla dura 4, AC-37.11).
CAMPOS_DE_DINERO = {
    "precio",
    "precio_unitario",
    "monto",
    "importe",
    "total",
    "subtotal",
    "descuento",
}


@pytest.mark.ac("AC-37.11")
def test_no_hay_forma_de_capturar_un_descuento(openapi: dict[str, Any]) -> None:
    for ruta in openapi["paths"]:
        assert not [p for p in PALABRAS_DESCUENTO if p in ruta.lower()], ruta
    for nombre in _esquemas(openapi):
        assert not [p for p in PALABRAS_DESCUENTO if p in nombre.lower()], nombre
    for metodo, ruta, esquema in _cuerpos(openapi):
        if not (ruta.startswith(P) or ruta.startswith(OP) or "/pedidos/" in ruta):
            continue  # el operador sí fija el precio de su menú en `/admin` (US-16)
        campos = _propiedades(openapi, esquema)
        assert not campos & CAMPOS_DE_DINERO, (metodo, ruta, campos & CAMPOS_DE_DINERO)
        # `total_visto_centavos` (T-4.31, AC-29.16) no es un monto que entre a la cuenta: el servicio
        # sólo lo compara con el total que él calcula, y sólo existe al validar el pago y al quedarse
        # con la cuenta de quien ya no está (T-4.52, AC-31.14).
        admitidos = {"propina_centavos"}
        if ruta in RUTAS_VALIDAR_PAGO or ruta == TOMAR_CUENTA:
            admitidos = {"total_visto_centavos"}
        assert not [c for c in campos if "centavos" in c and c not in admitidos], ruta


@pytest.mark.ac("AC-29.16")
def test_validar_el_pago_admite_el_total_que_se_vio_con_la_cota_del_total(
    openapi: dict[str, Any],
) -> None:
    """Las dos rutas gemelas, con el mismo cuerpo: opcional durante una versión (ADR-016) y con la
    cota de `total_a_cobrar_centavos` (todo total que se enseña se puede mandar)."""
    total = _esquemas(openapi)["CuentaComensal"]["properties"]["total_a_cobrar_centavos"]
    cotas = {"minimum": total["minimum"], "maximum": total["maximum"]}
    for ruta in RUTAS_VALIDAR_PAGO:
        assert _esquema_de_entrada("post", ruta) == "ValidarPago"
    cuerpo = _esquemas(openapi)["ValidarPago"]
    assert cuerpo["required"] == ["sesion_id"]
    (entero,) = [
        x
        for x in cuerpo["properties"]["total_visto_centavos"]["anyOf"]
        if x.get("type") == "integer"
    ]
    assert {k: entero[k] for k in cotas} == cotas


@pytest.mark.ac("AC-31.14")
def test_tomar_una_cuenta_solo_lleva_el_total_que_se_vio(openapi: dict[str, Any]) -> None:
    """De quién es va en la ruta y quién la toma sale del pase: el cuerpo es un número que sólo se
    compara, y es obligatorio. Sin destinatario: nadie le pasa una cuenta a otro (B20)."""
    assert _esquema_de_entrada("post", TOMAR_CUENTA) == "TomarCuenta"
    cuerpo = _esquemas(openapi)["TomarCuenta"]
    assert cuerpo["required"] == ["total_visto_centavos"] == list(cuerpo["properties"])
    assert cuerpo["additionalProperties"] is False
    respuestas = openapi["paths"][TOMAR_CUENTA]["post"]["responses"]
    assert set(respuestas) == {
        *("200", "400", "401", "403", "404", "408", "409", "410", "413", "422", "429", "500", "503")
    }


@pytest.mark.ac("AC-31.13")
def test_la_cuenta_que_quedo_en_la_mesa_no_lleva_nada_mas_de_quien_se_fue(
    openapi: dict[str, Any],
) -> None:
    """Qué comió, cuánto suma y el nombre y el color que la mesa ya veía. Ni la nota para la cocina,
    ni una propina, ni quién lo movió."""
    esquemas = _esquemas(openapi)
    assert set(esquemas["CuentaEnLaMesa"]["properties"]) == {
        *("miembro_id", "alias", "color_avatar", "platillos", "total_centavos")
    }
    assert set(esquemas["PlatilloEnLaMesa"]["properties"]) == {
        *("platillo_id", "nombre", "cantidad", "importe_centavos")
    }
    campo = esquemas["SesionEstado"]["properties"]["cuentas_en_la_mesa"]
    # Sin `default` publicado y fuera de `required`: un simulador o un cliente de antes no lo trae.
    assert "default" not in campo
    assert "cuentas_en_la_mesa" not in esquemas["SesionEstado"]["required"]


# Dónde puede salir un autor hacia el comensal (AC-29.17). Un esquema nuevo con `Autor` en `/p` tiene
# que pasar por `ciclo._Nombres` con `para_el_comensal` y añadirse aquí con su prueba.
ESQUEMAS_CON_AUTOR_PARA_EL_COMENSAL = {"CuentaComensal"}
# Nombres de quien atiende fuera de `Autor`: sólo los lee el personal (`ComandaOp`, `MesaOp`…).
CAMPOS_CON_NOMBRE_DE_QUIEN_ATIENDE = {
    "atendida_por",
    "servida_por",
    "no_disponible_por",
    "por_nombre",
    "nombre_display",
    "persona",
}


@pytest.mark.ac("AC-29.17")
def test_al_comensal_solo_le_llega_un_autor_en_su_cuenta(openapi: dict[str, Any]) -> None:
    """Recorre lo que responde cada ruta de `/p`: sólo la cuenta lleva autores y ninguna trae el
    nombre de quien atiende por otro campo."""
    con_autor = set()
    for ruta, operaciones in openapi["paths"].items():
        if not ruta.startswith(f"{P}/"):
            continue
        for metodo, operacion in operaciones.items():
            esquema = (_esquema_2xx(operacion) or "").removesuffix("[]").removeprefix("evento:")
            if not esquema:
                continue
            vistos: set[str] = set()
            campos = _propiedades(openapi, esquema, vistos)
            assert not campos & CAMPOS_CON_NOMBRE_DE_QUIEN_ATIENDE, (metodo, ruta)
            if "Autor" in vistos:
                con_autor.add(esquema)
    assert con_autor == ESQUEMAS_CON_AUTOR_PARA_EL_COMENSAL


@pytest.mark.ac("AC-37.11")
def test_el_total_a_cobrar_nunca_baja_del_consumo_por_contrato(openapi: dict[str, Any]) -> None:
    """Sin descuentos, la única pieza que se suma al consumo es la propina, nunca negativa."""
    cuenta = _esquemas(openapi)["CuentaComensal"]["properties"]
    for campo in ("consumo_centavos", "total_a_cobrar_centavos"):
        assert cuenta[campo]["minimum"] == 0
    propina = cuenta["propina_centavos"]["anyOf"]
    assert {"type": "null"} in propina
    assert [p["minimum"] for p in propina if p.get("type") == "integer"] == [0]


# ---------------------------------------------------------------------------
# AC-35.5 · nada del comensal en las marcas ni en la propina
# ---------------------------------------------------------------------------

DATOS_DEL_COMENSAL = {
    "alias",
    "ip",
    "ip_hash",
    "cookie",
    "user_agent",
    "user_agent_fam",
    "color_avatar",
}
ESQUEMAS_SIN_DATOS_DEL_COMENSAL = (
    "MarcaTiempo",
    "PropinaDeclarada",
    "CerrarMiCuenta",
    "CuentaComensal",
    "Partida",
    "Responsable",
    "AccionRegistrada",
    "Autor",
)


@pytest.mark.ac("AC-35.5")
@pytest.mark.parametrize("esquema", ESQUEMAS_SIN_DATOS_DEL_COMENSAL)
def test_marcas_y_propina_sin_datos_del_comensal(openapi: dict[str, Any], esquema: str) -> None:
    campos = _propiedades(openapi, esquema)
    assert not campos & DATOS_DEL_COMENSAL, campos & DATOS_DEL_COMENSAL
    assert not [c for c in campos if "cookie" in c or c.startswith("ip")]


@pytest.mark.ac("AC-35.5")
def test_el_autor_de_un_paso_es_un_tipo_y_nunca_el_alias(openapi: dict[str, Any]) -> None:
    autor = _esquemas(openapi)["Autor"]["properties"]
    assert set(autor) == {"tipo", "nombre"}
    assert set(autor["tipo"]["enum"]) == {"comensal", "personal", "operador", "sistema"}


# ---------------------------------------------------------------------------
# Líneas de avisos (ADR-018) y acciones por sesión (ADR-017 punto 11)
# ---------------------------------------------------------------------------


def test_las_lineas_de_avisos_no_llevan_datos_del_negocio(openapi: dict[str, Any]) -> None:
    esquemas = _esquemas(openapi)
    assert set(esquemas["Hola"]["properties"]) == {"evento", "etag", "ventana_reconexion_s"}
    assert set(esquemas["Cambio"]["properties"]) == {"evento", "etag"}
    assert set(esquemas["Latido"]["properties"]) == {"evento", "etag"}
    assert set(esquemas["Fin"]["properties"]) == {"evento", "motivo"}
    assert esquemas["MensajeLinea"]["discriminator"]["propertyName"] == "evento"
    for ruta in (f"{P}/sesion/eventos", f"{OP}/eventos", f"{A}/eventos/{{rid}}"):
        assert set(openapi["paths"][ruta]) == {"get"}
        # La mesa o el restaurante salen del token: sin parámetros de consulta, y de ruta sólo el
        # `rid` de la línea del panel, que elige la cookie y debe coincidir con el pase (B1).
        parametros = openapi["paths"][ruta]["get"].get("parameters") or []
        esperados = [("rid", "path")] if ruta.startswith(A) else []
        assert [(x["name"], x["in"]) for x in parametros] == esperados, ruta


@pytest.mark.ac("AC-40.13")
@pytest.mark.ac("AC-40.3")
def test_el_contrato_publica_cada_cuanto_late_una_linea(openapi: dict[str, Any]) -> None:
    """El teléfono da por caída una línea que calla más que esto y 15 s (T-4.89). El otro lado lo
    ata `canal.test.ts`: si el latido cambia sin el plazo del teléfono, uno de los dos falla."""
    assert _esquemas(openapi)["Latido"]["x-tras-silencio-s"] == LATIDO_ADR_S
    # Lo publicado es lo que corre: fuera de las pruebas el servidor no arranca con otro latido.
    with pytest.raises(ValidationError, match="LINEA_LATIDO_S"):
        Settings(_env_file=None, ENTORNO="desarrollo", LINEA_LATIDO_S=LATIDO_ADR_S - 1)  # type: ignore[call-arg]


@pytest.mark.parametrize(("metodo", "ruta"), ACCIONES_MESA, ids=[r for _, r in ACCIONES_MESA])
def test_las_acciones_sobre_la_mesa_llevan_la_sesion_que_se_ve(
    openapi: dict[str, Any], metodo: str, ruta: str
) -> None:
    for prefijo in (OP, f"{A}{R}/pedidos"):
        operacion = openapi["paths"][prefijo + ruta][metodo]
        cuerpo = operacion.get("requestBody")
        esquema = cuerpo["content"]["application/json"]["schema"]["$ref"].rsplit("/", 1)[-1]
        assert "sesion_id" in _esquemas(openapi)[esquema]["required"], (prefijo, ruta)
        assert "409" in operacion["responses"], (prefijo, ruta)


def test_los_errores_de_la_fase_usan_la_envoltura(openapi: dict[str, Any]) -> None:
    for metodo, ruta, _ in CONTRATO_FASE_3:
        for codigo, respuesta in openapi["paths"][ruta][metodo]["responses"].items():
            if codigo[0] in "45":
                esquema = respuesta["content"]["application/json"]["schema"]
                assert esquema == {"$ref": "#/components/schemas/ErrorRespuesta"}, (ruta, codigo)


def test_el_pin_es_de_4_a_6_digitos(openapi: dict[str, Any]) -> None:
    pin = _esquemas(openapi)["EntrarPersonal"]["properties"]["pin"]
    assert re.fullmatch(pin["pattern"], "1234") and re.fullmatch(pin["pattern"], "123456")
    assert not re.fullmatch(pin["pattern"], "123") and not re.fullmatch(pin["pattern"], "１２３４")


# ---------------------------------------------------------------------------
# Una ruta de contrato no responde datos ni abre nada sin autenticación
# ---------------------------------------------------------------------------


def _llenar(ruta: str) -> str:
    return re.sub(r"\{(\w+)\}", lambda m: "la-ceiba" if m.group(1) == "slug" else UUID_X, ruta)


# Las de `/op` que implementó T-3.4 (`app/api/operacion/piso.py`).
RUTAS_OP_T34 = {
    f"{OP}/personal/{{slug}}",
    f"{OP}/entrar",
    f"{OP}/salir",
    f"{OP}/eventos",
    f"{OP}/mesas",
    f"{OP}/mesas/{{mesa_id}}",
    f"{OP}/comandas",
    f"{OP}/platillos",
    f"{OP}/platillos/{{platillo_id}}/disponible",
    f"{OP}/resumen",
    *(f"{OP}{r}" for _, r, _ in ACCIONES_PISO),
}

RUTAS_DE_CONTRATO = [
    (m, r)
    for m, r, _ in CONTRATO_FASE_3
    # Ya implementadas: cada tarea saca aquí la suya (y la prueba con datos reales).
    if r not in {f"{P}/sesion", f"{P}/sesion/eventos"}  # T-2.1, T-3.20
    and not r.startswith(f"{P}/orden/")  # T-3.2
    and r != f"{P}/llamar-mesero"  # T-3.3
    and r != f"{P}/mesa/salir"  # T-3.10
    and not r.startswith(f"{P}/cuenta")  # T-3.8
    and r not in RUTAS_OP_T34  # T-3.4
    and not r.startswith(OP)  # T-3.11: en `/op` ya no queda ninguna ruta de contrato
    and "/aparatos" not in r  # T-3.27: nacen reales (`test_aparatos_personal.py`)
    and not r.startswith(A)  # T-3.7: en `/admin` ya no queda ninguna ruta de contrato
]


# Un cuerpo **válido** por esquema de entrada de la fase (ronda de revisión, B10): con `{}`
# FastAPI respondería 422 antes de llegar al manejador y una ruta que devolviera datos de
# ejemplo con un cuerpo bueno pasaría desapercibida. Un esquema de entrada nuevo sin su cuerpo
# aquí rompe `test_cada_cuerpo_de_la_fase_tiene_su_ejemplo_valido`.
CUERPOS_VALIDOS: dict[str, dict[str, Any]] = {
    "SobreSesion": {"sesion_id": UUID_X},
    "LiberarMesa": {"sesion_id": UUID_X, "con_cargos": True},
    "EntradaMesa": {"sesion_id": UUID_X, "cerrada": True},
    "PasarCuenta": {"sesion_id": UUID_X, "destino_miembro_id": UUID_X},
    "ValidarPago": {"sesion_id": UUID_X, "total_visto_centavos": 52800},
}


def _esquema_de_entrada(metodo: str, ruta: str) -> str | None:
    cuerpo = app.openapi()["paths"][ruta][metodo].get("requestBody")
    if cuerpo is None:
        return None
    return str(cuerpo["content"]["application/json"]["schema"]["$ref"].rsplit("/", 1)[-1])


def _cuerpo(metodo: str, ruta: str) -> dict[str, Any] | None:
    esquema = _esquema_de_entrada(metodo, ruta)
    return None if esquema is None else CUERPOS_VALIDOS[esquema]


def test_cada_cuerpo_de_la_fase_tiene_su_ejemplo_valido() -> None:
    from pydantic import TypeAdapter

    import app.schemas.ciclo as ciclo
    import app.schemas.orden as orden
    import app.schemas.personal_op as personal_op

    # Desde T-3.7 no queda ninguna ruta de contrato: los cuerpos se atan a las acciones reales
    # de `/op` y del panel del dueño, que los usan todos (C9: la guarda no pasa en vacío).
    acciones = [
        (m, f"{base}{r}")
        for base in (OP, f"{A}{R}/pedidos")
        for m, r in [*ACCIONES_MESA, *((m, r) for m, r, _ in ACCIONES_PISO)]
    ]
    usados = {_esquema_de_entrada(m, r) for m, r in acciones} - {None}
    assert usados == set(CUERPOS_VALIDOS), usados
    for nombre, cuerpo in CUERPOS_VALIDOS.items():
        modelo = next(getattr(m, nombre) for m in (ciclo, orden, personal_op) if hasattr(m, nombre))
        TypeAdapter(modelo).validate_python(cuerpo)  # el cuerpo de la prueba es válido


# La llave de la mesa (Spec 004): las rutas de T-4.22 y las del contrato que T-4.22 publicó para
# T-4.23, ya reales (T-4.23 las sacó de `CONTRATO_SPEC_004`, que queda vacío).
RUTAS_SPEC_004 = {
    ("post", f"{P}/mesa/ver"),
    ("post", f"{P}/mesa/agregar"),
    ("post", f"{P}/miembros/{{miembro_id}}/no-lo-conozco"),
    ("post", f"{OP}/mesas/{{mesa_id}}/dar-entrada"),
    ("post", f"{A}/restaurantes/{{rid}}/pedidos/mesas/{{mesa_id}}/dar-entrada"),
    ("post", f"{A}/restaurantes/{{rid}}/pedidos/mesas/{{mesa_id}}/regresar"),
}
CONTRATO_SPEC_004: set[tuple[str, str]] = set()


def test_toda_la_fase_3_esta_implementada_y_no_queda_ruta_de_contrato() -> None:
    """Ronda de la maestra de T-3.7, C9: con T-3.7 la lista de rutas de contrato quedó vacía.
    Antes, dos pruebas la recorrían (sin credencial 401; con credencial el 404 de una ruta que no
    existe); con la lista vacía pasaban sin comprobar nada y se borraron. Lo que guardaban lo
    prueba ahora cada tarea con datos reales; aquí queda que **no vuelva** una ruta de contrato
    sin decirlo: ni en las listas de `app/api/publico/contrato.py` ni registrada en la app (la
    infraestructura de `app/api/contrato.py` se conserva para la fase siguiente, contrato primero)."""
    from app.api.publico import contrato as contrato_publico
    from tests.integration.test_auth_admin import rutas_api

    assert RUTAS_DE_CONTRATO == []
    # Con T-4.23 tampoco queda el de la Spec 004 (`CONTRATO_SPEC_004` vacío).
    assert {(r.metodo, f"{P}{r.ruta}") for r in contrato_publico.RUTAS} <= CONTRATO_SPEC_004
    registradas = {
        (metodo.lower(), ruta)
        for ruta, api, _ in rutas_api()
        if str(api.name).startswith("contrato:")
        for metodo in api.methods
    }
    assert registradas == CONTRATO_SPEC_004


def _dependencias(dependant: Any) -> set[str]:
    nombres: set[str] = set()
    for sub in dependant.dependencies:
        nombres.add(getattr(sub.call, "__name__", ""))
        nombres |= _dependencias(sub)
    return nombres


def test_las_rutas_del_dueno_comprueban_su_restaurante() -> None:
    """B11: toda ruta de contrato bajo `/admin/restaurantes/{rid}` depende de
    `restaurante_del_operador` (un `{rid}` ajeno da 404 antes del manejador, regla dura 6).
    Por HTTP no se distingue (toda ruta de contrato da 404): la prueba de «restaurante ajeno →
    404» con datos reales la pone T-3.7 al implementarlas."""
    from tests.integration.test_auth_admin import rutas_api

    del_dueno = {r for _, r, _ in CONTRATO_FASE_3 if r.startswith(f"{A}/restaurantes/")}
    vistas: set[str] = set()
    for ruta, api, heredadas in rutas_api():
        if ruta not in del_dueno:
            continue
        vistas.add(ruta)
        nombres = _dependencias(api.dependant) | {
            getattr(d.dependency, "__name__", "") for d in heredadas
        }
        # Las de aparatos (T-3.27), sólo del `propietario`: la versión estricta (AC-41.10).
        # Las de pedidos (T-3.7), sólo del dueño (`permisos.ROLES_DUENO`).
        assert nombres & {
            "restaurante_del_operador",
            "restaurante_del_propietario",
            "dueno_del_restaurante",
        }, ruta
    assert vistas == del_dueno


# El resumen del restaurante (T-4.6, AC-24.3): sólo cuentas, sin importes ni propinas.
RUTAS_T_4_6 = {("get", f"{A}/restaurantes/{{rid}}/resumen")}

# T-4.54 (AC-29.18): el dueño ve las mesas que se liberaron sin pago. Sólo lectura.
RUTAS_T_4_54 = {("get", f"{A}/restaurantes/{{rid}}/liberadas-sin-pago")}
# T-4.70: los avisos de un aparato del personal (US-45). Sin gemela en el panel.
RUTAS_T_4_70 = {
    ("post", f"{OP}/avisos/{accion}") for accion in ("este", "activar", "prueba", "quitar", "acuse")
}

# T-4.116 (US-49): el dueño acepta los términos por su restaurante.
RUTAS_T_4_116 = {("post", f"{A}/restaurantes/{{rid}}/aceptacion")}

# T-4.117 (US-49): lo que falta leer o aceptar de los textos, en la franja del panel. Sólo lectura.
RUTAS_T_4_117 = {("get", f"{A}/restaurantes/{{rid}}/avisos-legales")}

# T-4.112 (ADR-027): los textos legales, sin sesión. Sólo lectura.
RUTAS_T_4_112 = {("get", f"{P}/textos"), ("get", f"{A}/textos")}
# T-4.115 (AC-49.13 a .15): el aviso completo del personal y el que ve quien administra. Sólo lectura;
# llevan el correo y el domicilio del restaurante: con aparato autorizado o con token.
RUTAS_T_4_115 = {
    ("get", f"{OP}/personal/{{slug}}/aviso"),
    ("get", f"{A}/restaurantes/{{rid}}/aviso-del-equipo"),
}

# ---------------------------------------------------------------------------
# B13 · listas cerradas: ni rutas ni campos de entrada de más
# ---------------------------------------------------------------------------

# Lo que ya existía antes de la Fase 3 (Fases 1 y 2), escrito a mano.
RUTAS_ANTERIORES = {
    ("post", f"{P}/sesion/entrar"),
    ("get", f"{P}/sesion"),
    ("patch", f"{P}/miembro"),
    ("get", f"{P}/menu/{{slug}}"),
    ("get", f"{P}/platillos/{{platillo_id}}"),
    ("post", f"{P}/eventos"),
    ("get", f"{A}/restaurantes"),
    ("post", f"{A}/restaurantes"),
    ("get", f"{A}/restaurantes/{{rid}}"),
    ("patch", f"{A}/restaurantes/{{rid}}"),
    ("get", f"{A}/restaurantes/{{rid}}/categorias"),
    ("post", f"{A}/restaurantes/{{rid}}/categorias"),
    ("post", f"{A}/restaurantes/{{rid}}/categorias/reordenar"),
    ("patch", f"{A}/categorias/{{categoria_id}}"),
    ("delete", f"{A}/categorias/{{categoria_id}}"),
    ("get", f"{A}/restaurantes/{{rid}}/platillos"),
    ("post", f"{A}/restaurantes/{{rid}}/platillos"),
    ("post", f"{A}/restaurantes/{{rid}}/platillos/reordenar"),
    ("patch", f"{A}/platillos/{{platillo_id}}"),
    ("delete", f"{A}/platillos/{{platillo_id}}"),
    ("post", f"{A}/platillos/{{platillo_id}}/foto"),
    ("delete", f"{A}/platillos/{{platillo_id}}/foto"),
    ("get", f"{A}/restaurantes/{{rid}}/mesas"),
    ("post", f"{A}/restaurantes/{{rid}}/mesas"),
    ("post", f"{A}/mesas/{{mesa_id}}/regenerar-codigo"),
    ("get", f"{A}/restaurantes/{{rid}}/mesas/qr.pdf"),
    ("post", f"{A}/restaurantes/{{rid}}/importaciones"),
    ("get", f"{A}/restaurantes/{{rid}}/importaciones/{{importacion_id}}"),
    ("post", f"{A}/restaurantes/{{rid}}/importaciones/{{importacion_id}}/reintentar"),
    ("post", f"{A}/restaurantes/{{rid}}/importaciones/{{importacion_id}}/confirmar"),
    ("get", f"{A}/restaurantes/{{rid}}/personal"),
    ("post", f"{A}/restaurantes/{{rid}}/personal"),
    ("patch", f"{A}/personal/{{personal_id}}"),
    ("post", f"{A}/personal/{{personal_id}}/pin"),
}


@pytest.mark.ac("AC-36.7")
@pytest.mark.ac("AC-37.9")
@pytest.mark.ac("AC-37.11")
def test_el_contrato_de_la_fase_no_tiene_rutas_de_mas(openapi: dict[str, Any]) -> None:
    """Ninguna ruta para editar permisos (salvo el interruptor de AC-36.8), cobrar, repartir o reportar propinas ni capturar
    descuentos puede colarse con otro nombre: la API es exactamente lo de antes más la fase."""
    publicadas = {
        (metodo, ruta)
        for ruta, operaciones in openapi["paths"].items()
        if ruta.startswith(("/api/v1/p/", "/api/v1/op/", "/api/v1/admin/"))
        for metodo in operaciones
    }
    esperadas = (
        RUTAS_ANTERIORES
        | {(m, r) for m, r, _ in CONTRATO_FASE_3}
        | RUTAS_SPEC_004
        | CONTRATO_SPEC_004
        | RUTAS_T_4_6
        | RUTAS_T_4_46
        | RUTAS_T_4_52
        | RUTAS_T_4_47
        | RUTAS_T_4_58
        | RUTAS_T_4_59
        | RUTAS_T_4_54
        | RUTAS_T_4_70
        | RUTAS_T_4_112
        | RUTAS_T_4_116
        | RUTAS_T_4_117
        | RUTAS_T_4_115
    )
    assert publicadas - esperadas == set(), "rutas de más"
    assert esperadas - publicadas == set(), "rutas que faltan"


# Campos de cada cuerpo de entrada de la fase, escritos a mano: un `descuento` o una `rebaja`
# en `CerrarMiCuenta` (o un permiso que se cuele en un cuerpo) rompe esto.
CAMPOS_DE_ENTRADA = {
    "ItemCrear": {"platillo_id", "cantidad", "notas"},
    "ItemCambios": {"cantidad", "notas"},
    "CerrarMiCuenta": {"propina_centavos", "pendientes"},
    "PropinaDeclarada": {"propina_centavos"},
    "EntrarPersonal": {"slug", "personal_id", "pin"},
    "DisponibleCuerpo": {"disponible"},
    "SobreSesion": {"sesion_id"},
    "LiberarMesa": {"sesion_id", "con_cargos", "motivo"},  # `motivo`: AC-42.20 (T-4.23)
    "EntradaMesa": {"sesion_id", "cerrada"},
    "PasarCuenta": {"sesion_id", "destino_miembro_id"},
    "ValidarPago": {"sesion_id", "total_visto_centavos"},  # AC-29.16 (T-4.31): sólo se compara
    # T-3.27: el aparato pide su código con el `slug`; el dueño aprueba con código y nombre.
    "PedirCodigoAparato": {"slug"},
    "AprobarAparato": {"codigo", "nombre"},
    "RenombrarAparato": {"nombre"},
    "PresentarPase": {"pase", "slug"},  # T-4.64: el restaurante sale del pase
}


@pytest.mark.ac("AC-36.7")
@pytest.mark.ac("AC-37.11")
def test_los_cuerpos_de_entrada_son_los_esperados(openapi: dict[str, Any]) -> None:
    # Toda ruta de la fase, también las ya implementadas: la real conserva su cuerpo.
    usados = {_esquema_de_entrada(m, r) for m, r, _ in CONTRATO_FASE_3} - {None}
    assert usados == set(CAMPOS_DE_ENTRADA)
    for nombre, campos in CAMPOS_DE_ENTRADA.items():
        assert set(_esquemas(openapi)[nombre]["properties"]) == campos, nombre


# ---------------------------------------------------------------------------
# Ronda de revisión de T-3.0 (B1, B3, B4, B5)
# ---------------------------------------------------------------------------


def test_la_foto_compartida_de_la_mesa_no_lleva_la_cuenta_de_nadie(openapi: dict[str, Any]) -> None:
    """B1: `GET /p/sesion` se cachea por sesión y se comparte entre sus miembros; la cuenta
    con la propina es de uno solo y vive en `GET /p/cuenta`, con su propio `ETag`."""
    sesion = _esquemas(openapi)["SesionEstado"]["properties"]
    assert "mi_cuenta" not in sesion
    assert not {"propina_centavos", "consumo_centavos"} & _propiedades(openapi, "SesionEstado")
    assert "304" in openapi["paths"][f"{P}/cuenta"]["get"]["responses"]


@pytest.mark.ac("AC-35.5")
@pytest.mark.parametrize("tipo", ["comensal", "sistema"])
def test_el_comensal_y_el_sistema_no_llevan_nombre(tipo: str) -> None:
    """B3: «no hay alias, nombre, IP ni cookie» en una marca del comensal."""
    from pydantic import ValidationError

    from app.schemas.ciclo import Autor

    with pytest.raises(ValidationError):
        Autor(tipo=tipo, nombre="Ana")  # type: ignore[arg-type]
    assert Autor(tipo=tipo).nombre is None  # type: ignore[arg-type]
    assert Autor(tipo="personal", nombre="Marisol").nombre == "Marisol"


GRANDE = b"{" + b'"x": "' + b"a" * (32 * 1024) + b'"}'


@pytest.mark.parametrize(
    "ruta",
    [
        f"{OP}/entrar",
        f"{OP}/mesas/{UUID_X}/liberar",
        f"{A}/restaurantes/{UUID_X}/pedidos/mesas/{UUID_X}/limpia",
    ],
)
async def test_un_cuerpo_grande_es_413_antes_de_leerlo(cliente: AsyncClient, ruta: str) -> None:
    """B4: tope de 16 KiB por `Content-Length` en los routers de contrato de `/op` y `/admin`
    (sin token: el tope va antes de la autenticación y de la validación)."""
    respuesta = await cliente.post(
        ruta, content=GRANDE, headers={"Content-Type": "application/json"}
    )
    assert respuesta.status_code == 413, respuesta.text


def test_los_parametros_de_consulta_tienen_cota(openapi: dict[str, Any]) -> None:
    """B5: la tarea que implemente la ruta hereda la cota del contrato."""
    comandas = {p["name"]: p for p in openapi["paths"][f"{OP}/comandas"]["get"]["parameters"]}
    estado = next(e for e in comandas["estado"]["schema"]["anyOf"] if "enum" in e)
    assert set(estado["enum"]) == {"abierta", "atendida", "servida"}
    platillos = {p["name"]: p for p in openapi["paths"][f"{OP}/platillos"]["get"]["parameters"]}
    q = next(e for e in platillos["q"]["schema"]["anyOf"] if e.get("type") == "string")
    assert q["maxLength"] == 80


def test_la_propina_declarada_cabe_en_el_total(openapi: dict[str, Any]) -> None:
    """D2: consumo + propina nunca pasa del tope del total (la respuesta daría 500)."""
    propina = _esquemas(openapi)["PropinaDeclarada"]["properties"]["propina_centavos"]
    total = _esquemas(openapi)["CuentaComensal"]["properties"]["total_a_cobrar_centavos"]
    assert propina["maximum"] * 2 <= total["maximum"]


# ---------------------------------------------------------------------------
# Ronda 3 de revisión (C5)
# ---------------------------------------------------------------------------


def test_la_zona_horaria_se_valida_contra_iana_una_sola_vez() -> None:
    """C5: el conjunto de zonas se lee del disco una vez por proceso."""
    from pydantic import ValidationError

    from app.schemas import horario
    from app.schemas.horario import HorarioCambios

    assert HorarioCambios(zona_horaria="America/Mexico_City").zona_horaria == "America/Mexico_City"
    with pytest.raises(ValidationError):
        HorarioCambios(zona_horaria="Marte/Olympus")
    antes = horario._zonas_iana.cache_info().misses
    HorarioCambios(zona_horaria="Europe/Madrid")
    assert horario._zonas_iana.cache_info().misses == antes


def test_horario_cambios_rechaza_nulos_en_la_zona_y_zonas_que_no_son_un_lugar() -> None:
    """Revisión de T-3.19 (B1, B3): lo salva el esquema, no sólo el NOT NULL de la base."""
    from pydantic import ValidationError

    from app.schemas.horario import HorarioCambios

    for malo in (
        {"zona_horaria": None},
        {"zona_horaria": "localtime"},
        {"zona_horaria": "Factory"},
        {"horario": {"dias": {}}},
        {"horario": {"dias": {"lun": []}}},
    ):
        with pytest.raises(ValidationError):
            HorarioCambios.model_validate(malo)
    assert HorarioCambios.model_validate({"horario": None}).horario is None
    assert HorarioCambios.model_validate({"zona_horaria": "UTC"}).zona_horaria == "UTC"


@pytest.mark.ac("AC-38.2")
def test_el_ajuste_fuera_de_horario_ya_no_se_acepta_ni_se_publica(openapi: dict[str, Any]) -> None:
    """T-4.26 (tarjeta A15): fuera de horario escanear no mete a nadie y la llave vale, así que el
    ajuste «fuera de horario» (pedir aprobación o rechazar) ya no decide nada y sale de la API: ni
    se publica en el restaurante ni se acepta en el `PATCH` (422 por campo de más). El horario y
    la zona se quedan."""
    from pydantic import ValidationError

    from app.schemas.horario import HorarioCambios

    for valor in ("pedir_aprobacion", "rechazar", None):
        with pytest.raises(ValidationError):
            HorarioCambios.model_validate({"fuera_de_horario": valor})
    esquemas = _esquemas(openapi)
    assert set(esquemas["HorarioRestaurante"]["properties"]) == {"horario", "zona_horaria"}
    assert set(esquemas["HorarioCambios"]["properties"]) == {"horario", "zona_horaria"}


# T-4.26 (Spec 004, A14): las solicitudes de entrada y la espera de la mesa por limpiar ya no
# existen en la API, ni con otro nombre.
def test_no_existe_ruta_ni_esquema_de_solicitudes_ni_de_la_espera(openapi: dict[str, Any]) -> None:
    rutas = [r for r in openapi["paths"] if "solicitud" in r or "espera" in r or "limpiar" in r]
    assert rutas == []
    esquemas = _esquemas(openapi)
    assert not {"SolicitudEstado", "SolicitudOp", "AvisoPorLimpiarOp"} & set(esquemas)
    assert not {"solicitudes_pendientes", "aviso_por_limpiar"} & set(
        esquemas["MesaOp"]["properties"]
    )
    # Sólo queda `MesaDetalleOp.solicitudes`, vacío y obsoleto una versión más (ronda 1, A1).
    detalle = esquemas["MesaDetalleOp"]
    assert {c for c in detalle["properties"] if "solicitud" in c} == {"solicitudes"}
    assert "solicitudes" not in detalle.get("required", [])
    # Una llamada sólo es de un comensal: el aviso `mesa_por_limpiar` ya no se lee (T-3.25).
    assert esquemas["LlamadaOp"]["properties"]["motivo"]["const"] == "atencion"


def test_las_solicitudes_del_detalle_quedan_vacias_y_obsoletas_una_version(
    openapi: dict[str, Any],
) -> None:
    """Ronda 1 de la maestra en T-4.26 (A1): un teléfono con el JS de antes que siga abierto
    durante el despliegue hace `detalle.solicitudes.length` sin comprobar el campo. El detalle lo
    sigue mandando una versión más: opcional en el contrato, marcado `deprecated`, y siempre vacío
    (`maxItems: 0`; el esquema rechaza cualquier elemento)."""
    from pydantic import ValidationError

    from app.schemas.personal_op import MesaDetalleOp

    campo = _esquemas(openapi)["MesaDetalleOp"]["properties"]["solicitudes"]
    assert campo["deprecated"] is True
    assert campo["maxItems"] == 0 and campo["type"] == "array"
    assert "default" not in campo
    assert "Obsoleto" in campo["description"]
    assert MesaDetalleOp.model_fields["solicitudes"].default_factory is not None
    with pytest.raises(ValidationError):
        MesaDetalleOp.model_validate(
            {
                "mesa": {},
                "miembros": [],
                "comandas": [],
                "llamadas": [],
                "historial": [],
                "solicitudes": [{"id": "x"}],
            }
        )


# T-4.22 (Spec 004): los cuerpos de la llave de la mesa, escritos a mano. Unirse nunca lleva el
# precio (regla dura 4) ni nada del comensal (regla dura 10). `cambiarme` es de T-4.45 (AC-34.6).
CAMPOS_DE_ENTRADA_SPEC_004 = {
    "VerMesa": {"codigo_mesa"},
    "EntrarCuerpo": {"codigo_mesa", "cifras", "llave", "minutos_menu", "orden", "cambiarme"},
    "ItemArmado": {"platillo_id", "cantidad", "notas"},
    "DarEntrada": {"sesion_id", "cupo"},
}


def test_los_cuerpos_de_la_llave_de_la_mesa_son_los_esperados(openapi: dict[str, Any]) -> None:
    for nombre, campos in CAMPOS_DE_ENTRADA_SPEC_004.items():
        assert set(_esquemas(openapi)[nombre]["properties"]) == campos, nombre


# T-4.22 (C1 de la ronda 1): los campos de respuesta de la Spec 004, declarados como el contrato
# de T-3.0, que T-4.23 llena. Siguen opcionales en el contrato (sin `default` publicado): los
# tipos generados no cambian de forma y los datos simulados de antes siguen valiendo.
CAMPOS_DE_RESPUESTA_SPEC_004 = {
    "MesaOp": {"llave_en_curso", "marcada", "dudas"},
    "ComandaOp": {"telefonos_en_la_mesa", "confirma_en_la_mesa"},
    "MiembroOp": {"no_lo_conocen"},
    # `revisar_min` y `sonidos` son de T-4.55 (registro A4), opcionales por lo mismo.
    "AjustesEstatus": {"cerrar_primero_min", "revisar_min", "sonidos"},
    "MiembroDeSesion": {"unido_en"},
    "SesionEstado": {"dudas"},
}
ESQUEMAS_SPEC_004 = {
    "LlaveEnCursoOp": {"cupo", "entradas", "vence_en", "dada_por"},
    "MarcaMesaOp": {"marcada_en", "por", "por_nombre"},
    "DudaDeLaMesa": {"sobre_miembro_id", "por_miembro_id", "creada_en"},
    "NoLoConozcoRespuesta": {"resultado"},
}


def test_el_contrato_de_la_spec_004_para_t_4_23_esta_lleno(openapi: dict[str, Any]) -> None:
    """T-4.23 llenó cada campo: ninguno dice ya «Lo llena T-4.23», y su forma no cambió (siguen
    opcionales, sin `default` publicado)."""
    esquemas = _esquemas(openapi)
    for nombre, campos in CAMPOS_DE_RESPUESTA_SPEC_004.items():
        propiedades = esquemas[nombre]["properties"]
        assert campos <= set(propiedades), nombre
        for campo in campos:
            assert campo not in esquemas[nombre].get("required", []), (nombre, campo)
            assert "default" not in propiedades[campo], (nombre, campo)
            assert "T-4.23" not in propiedades[campo].get("description", ""), (nombre, campo)
    for nombre in ("LiberarMesa", "NoLoConozcoRespuesta", "DarEntrada", "DudaDeLaMesa"):
        assert "T-4.23" not in json.dumps(esquemas[nombre], ensure_ascii=False), nombre
    for nombre, campos in ESQUEMAS_SPEC_004.items():
        assert set(esquemas[nombre]["properties"]) == campos, nombre
    # Ni las cifras ni el QR de la llave salen en el piso (AC-42.11).
    assert not {"cifras", "token", "enlace"} & set(esquemas["LlaveEnCursoOp"]["properties"])


# Lo que un aparato autorizado recibe antes del PIN (T-4.115): lista cerrada. El domicilio y el
# correo del restaurante salen sólo dentro del texto del aviso, nunca como campo.
ANTES_DEL_PIN = {
    "PersonalDelRestaurante": {"restaurante_nombre", "personas", "aviso"},
    "PersonaParaEntrar": {"id", "nombre"},
    "AvisoPersonal": {"version", "en_revision", "bloques"},
}


@pytest.mark.ac("AC-49.13")
@pytest.mark.parametrize("esquema", list(ANTES_DEL_PIN))
def test_lo_que_sale_antes_del_pin_es_una_lista_cerrada(
    openapi: dict[str, Any], esquema: str
) -> None:
    assert set(_esquemas(openapi)[esquema]["properties"]) == ANTES_DEL_PIN[esquema]
