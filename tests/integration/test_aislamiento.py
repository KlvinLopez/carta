"""T-4.1: aislamiento entre restaurantes en **todas** las rutas de `/op`, `/admin` y `/p`.

Regla dura 6 (AC-15.3, 05 §6): un recurso de otro restaurante responde 404, el mismo que uno
que no existe. Las rutas salen del contrato (`app.openapi()`), no de una lista a mano: una ruta
nueva entra sola en la parametrización y, si no hay cómo armar su caso (un parámetro o un id
del cuerpo que el escenario no conoce, o una ruta sin id que no está en `SIN_ID`), la prueba
falla.

**Escenario.** El restaurante A tiene de todo (categoría, platillo, mesa con una sesión viva,
comensal, ítem, comanda, llamada, solicitud, personal, aparato e importación). El restaurante B
tiene su dueño, un capitán **con todos los permisos** (si no, una acción sin permiso daría el
404 de una ruta inexistente sin llegar a mirar el id) en un aparato autorizado de B, y un
comensal sentado en una mesa de B. Cada ruta se llama con las credenciales de B y los ids de A,
y otra vez con ids que no existen: las dos respuestas deben ser iguales (estado y código) y,
salvo las excepciones documentadas de `NO_404`, un 404. Con `{rid}` además se prueba el `rid`
de B con los demás ids de A (la gemela del panel del dueño, T-3.7).

Los cuerpos se arman del esquema del contrato (`examples` si los hay, si no el mínimo válido)
con los ids de A en los campos con formato `uuid`: así la petición llega hasta la comprobación
del recurso y un 422 no tapa una fuga.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.seguridad import COOKIE_LINEA_PANEL, verificar_token_invitado
from app.db.models import MOTIVOS_SOLICITUD, ItemOrden, OrdenPersonal, SolicitudEntrada, Usuario
from app.main import app
from tests import fabricas
from tests.aparato_pruebas import autorizar
from tests.auth_pruebas import cabecera_de as cabecera_operador
from tests.comanda_pruebas import comandas_de, pedir_y_confirmar
from tests.invitado_pruebas import con_token, entrar
from tests.personal_pruebas import cabecera_de as cabecera_personal

API = "/api/v1"
CONTRATO: dict[str, Any] = app.openapi()
ESQUEMAS: dict[str, Any] = CONTRATO["components"]["schemas"]
METODOS = ("get", "post", "put", "patch", "delete")
PARAMETRO = re.compile(r"\{([^}]+)\}")


def _rutas(prefijo: str) -> list[tuple[str, str]]:
    return sorted(
        (metodo.upper(), ruta)
        for ruta, operaciones in CONTRATO["paths"].items()
        if ruta.startswith(f"{API}{prefijo}/")
        for metodo in operaciones
        if metodo in METODOS
    )


RUTAS_OP = _rutas("/op")
RUTAS_ADMIN = _rutas("/admin")
RUTAS_P = _rutas("/p")

# Rutas sin ningún id de recurso (ni en la ruta ni en el cuerpo): todo sale de la credencial.
# `listado`: la respuesta no puede traer ningún id de A. `propia`: no hay recurso ajeno que
# pedir (el motivo va al lado). Una ruta nueva sin id que no esté aquí hace fallar la prueba.
LISTADO = "listado"
SIN_ID: dict[tuple[str, str], tuple[str, str]] = {
    ("GET", f"{API}/op/mesas"): (LISTADO, "el piso de la credencial"),
    ("GET", f"{API}/op/comandas"): (LISTADO, "las comandas de la credencial"),
    ("GET", f"{API}/op/platillos"): (LISTADO, "los platillos de la credencial"),
    ("GET", f"{API}/op/resumen"): (LISTADO, "el turno de la credencial"),
    ("GET", f"{API}/op/eventos"): ("propia", "la línea de la credencial (test_linea_personal)"),
    ("POST", f"{API}/op/salir"): ("propia", "borra la cookie propia"),
    ("GET", f"{API}/op/aparatos/codigo"): ("propia", "el código de la cookie de este aparato"),
    ("POST", f"{API}/op/aparatos/codigo"): ("propia", "pide un código nuevo; el slug es público"),
    ("GET", f"{API}/admin/restaurantes"): (LISTADO, "los restaurantes del token"),
    ("POST", f"{API}/admin/restaurantes"): ("propia", "crea uno nuevo del token"),
    ("POST", f"{API}/p/sesion/entrar"): (
        "propia",
        "el código de mesa es la credencial de entrada (128 bits): con él se entra a esa mesa",
    ),
    ("GET", f"{API}/p/sesion"): ("propia", "la sesión del pase"),
    ("GET", f"{API}/p/sesion/eventos"): ("propia", "la línea del pase"),
    ("PATCH", f"{API}/p/miembro"): ("propia", "el alias del pase"),
    ("GET", f"{API}/p/solicitud"): ("propia", "la solicitud de la cookie"),
    ("POST", f"{API}/p/mesa/salir"): ("propia", "sale de la mesa del pase"),
    ("POST", f"{API}/p/eventos"): ("propia", "analítica del pase"),
    ("POST", f"{API}/p/orden/confirmar"): ("propia", "la orden del pase"),
    ("POST", f"{API}/p/orden/no-voy-a-pedir"): ("propia", "la orden del pase"),
    ("POST", f"{API}/p/orden/deshacer"): ("propia", "la orden del pase"),
    ("POST", f"{API}/p/llamar-mesero"): ("propia", "la mesa del pase"),
    ("GET", f"{API}/p/cuenta"): ("propia", "la cuenta del pase"),
    ("POST", f"{API}/p/cuenta/cerrar"): ("propia", "la cuenta del pase"),
    ("PUT", f"{API}/p/cuenta/propina"): ("propia", "la cuenta del pase"),
    ("POST", f"{API}/p/cuenta/ya-pague"): ("propia", "la cuenta del pase"),
}
# Públicas por diseño: cualquiera las lee sin credencial (menú por QR, 02 §5.1).
PUBLICAS = {
    ("GET", f"{API}/p/menu/{{slug}}"),
    ("GET", f"{API}/p/platillos/{{platillo_id}}"),
}
# Ajeno = inexistente, pero con otro estado, documentado en su spec.
NO_404: dict[tuple[str, str], tuple[int, str]] = {
    # Spec 003 (T-3.27): con el aparato de otro restaurante, un `slug` ajeno o inexistente da el
    # mismo 403 `APARATO_NO_AUTORIZADO` que no traer aparato (no revela qué `slug` existe).
    ("GET", f"{API}/op/personal/{{slug}}"): (403, "APARATO_NO_AUTORIZADO"),
    # El PIN se comprueba contra la persona de ese restaurante: una ajena o inexistente da el
    # mismo «nombre o PIN incorrectos» (con el `slug` de B; con el de A, el 403 del aparato).
    ("POST", f"{API}/op/entrar"): (401, "CREDENCIALES_INVALIDAS"),
}
# Las líneas son flujos (SSE): la del panel se prueba aparte (`test_linea_del_panel_ajena`).
FLUJOS = {("GET", f"{API}/admin/eventos/{{rid}}")}


@dataclass
class Escenario:
    ids_a: dict[str, str]  # nombre del parámetro o del campo → id (o `slug`) de A
    rid_b: str
    slug_b: str
    admin_b: dict[str, str]
    op_b: dict[str, str]
    comensal_b: dict[str, str]
    textos_a: set[str] = field(default_factory=set)  # lo que un listado de B no puede traer


@pytest.fixture
async def escenario(cliente: AsyncClient, sesion: AsyncSession) -> Escenario:
    # --- A: de todo ---
    a = await fabricas.crear_restaurante(sesion, nombre="Aislada A")
    dueno_a = await fabricas.crear_operador(sesion, a)
    usuario_a = await sesion.get(Usuario, dueno_a.usuario_id)
    assert usuario_a is not None
    categoria = await fabricas.crear_categoria(sesion, a)
    platillo = await fabricas.crear_platillo(sesion, a, categoria)
    mesa = await fabricas.crear_mesa(sesion, a)
    persona_a = await fabricas.crear_personal(sesion, a)
    aparato_a, _ = await autorizar(sesion, a.id)
    importacion = await fabricas.crear_importacion(sesion, a, usuario_a)
    respuesta, token_a = await entrar(cliente, mesa.codigo_publico)
    assert respuesta.status_code == 200, respuesta.text
    assert token_a is not None
    pase = verificar_token_invitado(token_a)
    confirmada = await pedir_y_confirmar(cliente, token_a, platillo.id)
    assert confirmada.status_code == 200, confirmada.text
    comanda = (await comandas_de(sesion, pase.sesion_id))[0]
    item = await sesion.scalar(
        select(ItemOrden.id)
        .join(OrdenPersonal, OrdenPersonal.id == ItemOrden.orden_id)
        .where(OrdenPersonal.miembro_id == pase.miembro_id)
    )
    llamada = await fabricas.crear_llamada(sesion, pase.sesion_id)
    solicitud = SolicitudEntrada(
        restaurante_id=a.id,
        mesa_id=mesa.id,
        sesion_id=pase.sesion_id,
        alias="Luis",
        motivo=MOTIVOS_SOLICITUD[0],
        vence_en=datetime.now(UTC) + timedelta(minutes=10),
    )
    sesion.add(solicitud)
    await sesion.commit()

    # --- B: su dueño, un capitán con todos los permisos y un comensal ---
    b = await fabricas.crear_restaurante(sesion, nombre="Aislada B")
    dueno_b = await fabricas.crear_operador(sesion, b)
    usuario_b = await sesion.get(Usuario, dueno_b.usuario_id)
    assert usuario_b is not None
    capitan = await fabricas.crear_personal(sesion, b, rol="capitan")
    await sesion.execute(
        text("UPDATE permiso_rol SET permitido = true WHERE restaurante_id = :r"), {"r": b.id}
    )
    await sesion.commit()
    mesa_b = await fabricas.crear_mesa(sesion, b)
    respuesta, token_b = await entrar(cliente, mesa_b.codigo_publico)
    assert respuesta.status_code == 200, respuesta.text
    assert token_b is not None

    ids_a = {
        "rid": str(a.id),
        "slug": a.slug,
        "categoria_id": str(categoria.id),
        "platillo_id": str(platillo.id),
        "mesa_id": str(mesa.id),
        "importacion_id": str(importacion.id),
        "personal_id": str(persona_a.id),
        "aparato_id": str(aparato_a.id),
        "comanda_id": str(comanda.id),
        "llamada_id": str(llamada.id),
        "solicitud_id": str(solicitud.id),
        "miembro_id": str(pase.miembro_id),
        "destino_miembro_id": str(pase.miembro_id),
        "item_id": str(item),
        "sesion_id": str(pase.sesion_id),
    }
    return Escenario(
        ids_a=ids_a,
        rid_b=str(b.id),
        slug_b=b.slug,
        admin_b=cabecera_operador(usuario_b.firebase_uid),
        op_b=await cabecera_personal(sesion, capitan),
        comensal_b=con_token(token_b),
        textos_a={v for k, v in ids_a.items() if k != "slug"} | {a.slug, "Aislada A"},
    )


# ---------------------------------------------------------------------------
# Cuerpos a partir del contrato
# ---------------------------------------------------------------------------


def _resolver(esquema: dict[str, Any]) -> dict[str, Any]:
    while "$ref" in esquema:
        esquema = ESQUEMAS[esquema["$ref"].rsplit("/", 1)[1]]
    return esquema


def _ejemplo(esquema: dict[str, Any], nombre: str, ids: dict[str, str], usados: set[str]) -> Any:
    esquema = _resolver(esquema)
    for clave in ("anyOf", "oneOf", "allOf"):
        if clave in esquema:
            opciones = [o for o in esquema[clave] if _resolver(o).get("type") != "null"]
            return _ejemplo(opciones[0], nombre, ids, usados)
    if "const" in esquema:
        return esquema["const"]
    if "enum" in esquema:
        return esquema["enum"][0]
    tipo = esquema.get("type")
    if tipo == "object":
        propiedades = esquema.get("properties", {})
        return {
            campo: _ejemplo(propiedades[campo], campo, ids, usados)
            for campo in esquema.get("required", [])
        }
    if tipo == "array":
        minimo = (
            max(1, esquema.get("minItems", 0)) if nombre == "ids" else esquema.get("minItems", 0)
        )
        return [_ejemplo(esquema.get("items", {}), nombre, ids, usados) for _ in range(minimo)]
    if tipo == "string" and esquema.get("format") == "uuid":
        assert nombre in ids, f"el escenario no tiene un id de A para el campo `{nombre}`"
        usados.add(nombre)
        return ids[nombre]
    if tipo == "string" and nombre == "slug":
        return ids["slug"]
    if "examples" in esquema:
        return esquema["examples"][0]
    if tipo == "string":
        return "x" * max(1, esquema.get("minLength", 1))
    if tipo in ("integer", "number"):
        return max(1, esquema.get("minimum", 1))
    if tipo == "boolean":
        return False
    raise AssertionError(f"tipo de esquema sin ejemplo: {esquema}")


def _cuerpo(metodo: str, ruta: str, ids: dict[str, str]) -> tuple[Any, set[str]]:
    """(cuerpo JSON o `None`, campos con id que lleva). Las subidas multipart van sin cuerpo:
    la ruta da el 401/404 antes de leerlo (T-1.4, T-1.9)."""
    operacion = CONTRATO["paths"][ruta][metodo.lower()]
    contenido = operacion.get("requestBody", {}).get("content", {})
    if "application/json" not in contenido:
        return None, set()
    usados: set[str] = set()
    # `reordenar` lleva la lista de ids de lo que reordena (T-1.3).
    ids = {**ids, "ids": ids["categoria_id" if "/categorias/" in ruta else "platillo_id"]}
    return _ejemplo(contenido["application/json"]["schema"], "", ids, usados), usados


def _parametros(ruta: str) -> list[str]:
    return PARAMETRO.findall(ruta)


def _con_id(metodo: str, ruta: str, ids: dict[str, str]) -> bool:
    return bool(_parametros(ruta)) or bool(_cuerpo(metodo, ruta, ids)[1])


def _inexistentes(ids: dict[str, str]) -> dict[str, str]:
    return {k: ("no-existe-" + uuid4().hex[:8]) if k == "slug" else str(uuid4()) for k in ids}


async def _pedir(
    cliente: AsyncClient,
    metodo: str,
    ruta: str,
    ids: dict[str, str],
    cabeceras: dict[str, str],
) -> Response:
    url = PARAMETRO.sub(lambda m: ids[m.group(1)], ruta)
    cuerpo, _ = _cuerpo(metodo, ruta, ids)
    return await cliente.request(metodo, url, headers=cabeceras, json=cuerpo)


def _codigo(respuesta: Response) -> tuple[int, str | None]:
    try:
        return respuesta.status_code, respuesta.json()["error"]["codigo"]
    except (ValueError, KeyError, TypeError):
        return respuesta.status_code, None


def _variantes(ruta: str, escenario: Escenario) -> list[tuple[str, dict[str, str], dict[str, str]]]:
    """(nombre, ids de A, ids inexistentes) de cada caso de la ruta."""
    ajenos = dict(escenario.ids_a)
    nadie = _inexistentes(escenario.ids_a)
    casos = [("todo de A", ajenos, nadie)]
    if "{rid}" in ruta and len(_parametros(ruta)) > 1:
        # La gemela del panel (T-3.7) o un sub-recurso: el `rid` propio no abre lo ajeno.
        casos.append(
            ("rid de B", {**ajenos, "rid": escenario.rid_b}, {**nadie, "rid": escenario.rid_b})
        )
    if ruta.endswith("/op/entrar"):
        # Con el `slug` de A el aparato de B ya no vale (`NO_404` de la ruta del slug); con el
        # de B, la persona de A no entra.
        casos = [
            (
                "persona de A",
                {**ajenos, "slug": escenario.slug_b},
                {**nadie, "slug": escenario.slug_b},
            )
        ]
    return casos


# ---------------------------------------------------------------------------
# Las pruebas
# ---------------------------------------------------------------------------


def test_el_recorrido_cubre_el_contrato() -> None:
    """Las tres audiencias tienen rutas (si FastAPI cambia cómo publica el contrato, esto falla
    en vez de dejar la parametrización vacía) y toda ruta sin id está explicada."""
    assert len(RUTAS_OP) > 20 and len(RUTAS_ADMIN) > 40 and len(RUTAS_P) > 15
    ids = {nombre: str(uuid4()) for nombre in _NOMBRES_DE_ID}
    ids["slug"] = "un-slug"
    sin_id = {
        clave
        for clave in RUTAS_OP + RUTAS_ADMIN + RUTAS_P
        if clave not in PUBLICAS and not _con_id(*clave, ids)
    }
    assert sin_id == set(SIN_ID), (
        "una ruta sin id de recurso tiene que estar en SIN_ID con su motivo (o salir de ahí)",
        sin_id ^ set(SIN_ID),
    )


_NOMBRES_DE_ID = (
    "rid categoria_id platillo_id mesa_id importacion_id personal_id aparato_id comanda_id "
    "llamada_id solicitud_id miembro_id destino_miembro_id item_id sesion_id"
).split()


def _credencial(ruta: str, escenario: Escenario) -> dict[str, str]:
    if ruta.startswith(f"{API}/admin/"):
        return escenario.admin_b
    if ruta.startswith(f"{API}/op/"):
        return escenario.op_b
    return escenario.comensal_b


CON_ID = [
    clave
    for clave in RUTAS_OP + RUTAS_ADMIN + RUTAS_P
    if clave not in SIN_ID and clave not in PUBLICAS and clave not in FLUJOS
]


@pytest.mark.ac("AC-15.3")
@pytest.mark.parametrize(("metodo", "ruta"), CON_ID, ids=[f"{m} {r}" for m, r in CON_ID])
async def test_lo_ajeno_es_inexistente(
    cliente: AsyncClient, escenario: Escenario, metodo: str, ruta: str
) -> None:
    """Credenciales de B con los ids de A: la misma respuesta (estado y código) que con ids que
    no existen, y 404 salvo lo documentado en `NO_404`."""
    for parametro in _parametros(ruta):
        assert parametro in escenario.ids_a, f"el escenario no tiene un `{parametro}` de A"
    esperado = NO_404.get((metodo, ruta))
    cabeceras = _credencial(ruta, escenario)
    for nombre, ajenos, nadie in _variantes(ruta, escenario):
        ajena = await _pedir(cliente, metodo, ruta, ajenos, cabeceras)
        inexistente = await _pedir(cliente, metodo, ruta, nadie, cabeceras)
        detalle = f"{nombre}: {ajena.text[:300]} | {inexistente.text[:300]}"
        # El código puede ser del dominio (`SESION_NO_ENCONTRADA`…): lo que no puede es
        # distinguir lo ajeno de lo que no existe.
        assert _codigo(ajena) == _codigo(inexistente), detalle
        if esperado is None:
            assert ajena.status_code == 404, detalle
        else:
            assert _codigo(ajena) == esperado, detalle


LISTADOS = [clave for clave, (clase, _) in SIN_ID.items() if clase == LISTADO]


@pytest.mark.ac("AC-15.3")
@pytest.mark.parametrize(("metodo", "ruta"), LISTADOS, ids=[f"{m} {r}" for m, r in LISTADOS])
async def test_un_listado_no_trae_nada_ajeno(
    cliente: AsyncClient, escenario: Escenario, metodo: str, ruta: str
) -> None:
    respuesta = await cliente.request(metodo, ruta, headers=_credencial(ruta, escenario))
    assert respuesta.status_code == 200, respuesta.text
    for texto in escenario.textos_a:
        assert texto not in respuesta.text, (ruta, texto)


@pytest.mark.ac("AC-15.3")
async def test_linea_del_panel_ajena(cliente: AsyncClient, escenario: Escenario) -> None:
    """`GET /admin/eventos/{rid}` (T-3.7, ADR-018 §9): el pase de la línea de B no abre la de
    A; responde el mismo 401 que no traer pase."""
    canje = await cliente.post(
        f"{API}/admin/restaurantes/{escenario.rid_b}/linea", headers=escenario.admin_b
    )
    assert canje.status_code in (200, 204), canje.text
    pase = canje.cookies.get(COOKIE_LINEA_PANEL)
    assert pase, canje.headers
    cliente.cookies.clear()
    ruta = f"{API}/admin/eventos/{escenario.ids_a['rid']}"
    # La cookie es de la ruta de B (`Path=/api/v1/admin/eventos/<rid de B>`): se manda a mano.
    con_pase_ajeno = await cliente.get(ruta, headers={"Cookie": f"{COOKIE_LINEA_PANEL}={pase}"})
    sin_pase = await cliente.get(ruta)
    assert _codigo(con_pase_ajeno) == _codigo(sin_pase)
    assert con_pase_ajeno.status_code == 401
