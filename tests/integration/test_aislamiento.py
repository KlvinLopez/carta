"""T-4.1: aislamiento entre restaurantes en **todas** las rutas de `/op`, `/admin` y `/p`.

Regla dura 6 (AC-15.3, 05 §6): un recurso de otro restaurante responde 404, el mismo que uno
que no existe. Las rutas salen del contrato (`app.openapi()`), no de una lista a mano: una ruta
nueva entra sola en la parametrización y, si no hay cómo armar su caso (un parámetro o un id
del cuerpo que el escenario no conoce, o una ruta sin id que no está en `SIN_ID`), la prueba
falla.

**Escenario.** El restaurante A tiene de todo (categoría, platillo, mesa con una sesión viva,
comensal, ítem, comanda, llamada, personal, aparato e importación). El restaurante B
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
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.admin import limites as limites_admin
from app.api.operacion import limites as limites_op
from app.api.operacion import mesa as op_mesa
from app.api.publico import limites
from app.core.errores import ErrorCarta
from app.core.seguridad import COOKIE_LINEA_PANEL, verificar_token_invitado
from app.db.models import (
    BajaRestaurante,
    ItemOrden,
    Mesa,
    OrdenPersonal,
    Restaurante,
    SesionGrupal,
    Usuario,
)
from app.main import app
from app.services import avisos, ciclo, entrada
from app.services import sesion as servicio_sesion
from app.services.cache_menu import cache_menu
from app.services.telefonos_dueno import obtener_mensajero
from tests import fabricas
from tests.aparato_pruebas import autorizar
from tests.auth_pruebas import cabecera_de as cabecera_operador
from tests.comanda_pruebas import comandas_de, pedir_y_confirmar
from tests.huella_pruebas import huella
from tests.invitado_pruebas import con_token, entrar
from tests.llave_pruebas import SIN_LLAVE
from tests.personal_pruebas import cabecera_de as cabecera_personal
from tests.push_pruebas import ServicioFalso, conectado, llave_nueva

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
    # Los avisos del personal (T-4.70) son del aparato de la cookie; nadie pide el de otro. Uno de otro
    # restaurante, y un acuse ajeno o inventado: `test_avisos_personal.py`.
    ("POST", f"{API}/op/avisos/este"): ("propia", "el aparato de la credencial"),
    ("POST", f"{API}/op/avisos/activar"): ("propia", "el aparato de la credencial"),
    ("POST", f"{API}/op/avisos/prueba"): ("propia", "el aparato de la credencial"),
    ("POST", f"{API}/op/avisos/quitar"): ("propia", "el aparato de la credencial"),
    ("POST", f"{API}/op/avisos/acuse"): ("propia", "el aparato del acuse, que va firmado"),
    ("GET", f"{API}/admin/restaurantes"): (LISTADO, "los restaurantes del token"),
    ("GET", f"{API}/admin/bajas"): (LISTADO, "las bajas de los restaurantes del token (T-4.47)"),
    ("POST", f"{API}/admin/restaurantes"): ("propia", "crea uno nuevo del token"),
    # Sin sesión (T-4.58): el restaurante sale del pase del correo, que va firmado. Uno de otro
    # restaurante, inventado o purgado: `test_correo_comprobado.py`.
    ("POST", f"{API}/admin/correo/ver"): ("propia", "el envío del pase; no escribe nada"),
    ("POST", f"{API}/admin/correo/aceptar"): ("propia", "el envío del pase"),
    ("POST", f"{API}/admin/correo/rechazar"): ("propia", "el envío del pase"),
    # Los avisos al teléfono (T-4.59) son de la persona, no de un restaurante.
    ("GET", f"{API}/admin/avisos"): (LISTADO, "los teléfonos de la persona del token"),
    ("POST", f"{API}/admin/avisos/este"): ("propia", "el navegador que pregunta"),
    ("POST", f"{API}/admin/avisos/salir"): ("propia", "el navegador que sale"),
    # Sin sesión: la página de avisos del iPhone y su worker. Un acuse o una dirección ajenos o inventados:
    # `test_avisos_dueno.py`.
    ("GET", f"{API}/admin/avisos/llave"): ("propia", "la llave pública de Carta"),
    ("GET", f"{API}/p/textos"): ("propia", "los textos legales, iguales para todos (T-4.112)"),
    ("GET", f"{API}/admin/textos"): ("propia", "los textos legales, iguales para todos (T-4.112)"),
    ("POST", f"{API}/admin/avisos/codigo"): ("propia", "el navegador que lo pide"),
    ("POST", f"{API}/admin/avisos/sigo"): ("propia", "el navegador que pregunta"),
    ("POST", f"{API}/admin/avisos/acuse"): ("propia", "el teléfono del acuse, que va firmado"),
    ("POST", f"{API}/p/sesion/entrar"): (
        "propia",
        "se une con la llave de la mesa (T-4.22): su secreto o sus cifras contra el código "
        "de la mesa escaneada; sin llave, sólo reanuda la mesa del pase",
    ),
    ("POST", f"{API}/p/mesa/ver"): (
        "propia",
        "el código de mesa sólo enseña el menú de su restaurante y no escribe nada (AC-42.1)",
    ),
    ("POST", f"{API}/p/mesa/agregar"): ("propia", "la llave de la mesa del pase (AC-42.5)"),
    ("GET", f"{API}/p/sesion"): ("propia", "la sesión del pase"),
    ("GET", f"{API}/p/sesion/eventos"): ("propia", "la línea del pase"),
    ("PATCH", f"{API}/p/miembro"): ("propia", "el alias del pase"),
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
    # Un aparato nuevo pide su código con el `slug` público del restaurante (Spec 003): no abre
    # nada hasta que el dueño de ese restaurante lo aprueba.
    ("POST", f"{API}/op/aparatos/codigo"),
}
# Ajeno = inexistente, pero con otro estado, documentado en su spec.
NO_404: dict[tuple[str, str], tuple[int, str]] = {
    # Spec 003 (T-3.27): con el aparato de otro restaurante, un `slug` ajeno o inexistente da el
    # mismo 403 `APARATO_NO_AUTORIZADO` que no traer aparato (no revela qué `slug` existe).
    ("GET", f"{API}/op/personal/{{slug}}"): (403, "APARATO_NO_AUTORIZADO"),
    ("GET", f"{API}/op/personal/{{slug}}/aviso"): (403, "APARATO_NO_AUTORIZADO"),
    # `entrar` con el `slug` y la persona de A desde el aparato de B: el mismo 403 del aparato.
    # Con el `slug` de B y la persona de A (variante «sólo `personal_id` de A») responde lo
    # mismo que con una persona que no existe: «nombre o PIN incorrectos».
    ("POST", f"{API}/op/entrar"): (403, "APARATO_NO_AUTORIZADO"),
    # T-4.64: el restaurante sale del enlace; el `slug` sólo tiene que coincidir. Uno ajeno, con un
    # enlace de verdad de otro restaurante: `test_aparatos_personal.py`.
    ("POST", f"{API}/op/aparatos/pase/mirar"): (410, "ENLACE_NO_VALIDO"),
    ("POST", f"{API}/op/aparatos/pase/canjear"): (410, "ENLACE_NO_VALIDO"),
}
# Las líneas son flujos (SSE): la del panel se prueba aparte (`test_linea_del_panel_ajena`).
FLUJOS = {("GET", f"{API}/admin/eventos/{{rid}}")}
LLAVE_DE_AVISOS = llave_nueva()


@dataclass
class Lado:
    """Un restaurante con de todo y las tres credenciales de su gente."""

    ids: dict[str, str]  # nombre del parámetro o del campo → id (o `slug`)
    admin: dict[str, str]  # su dueño
    op: dict[str, str]  # su capitán con todos los permisos, en su aparato autorizado
    comensal: dict[str, str]  # el comensal sentado que pidió (dueño de `item_id`)
    textos: set[str] = field(default_factory=set)  # lo que nadie de otro restaurante puede ver


@dataclass
class Escenario:
    a: Lado
    b: Lado


async def _lado(cliente: AsyncClient, sesion: AsyncSession, nombre: str) -> Lado:
    r = await fabricas.crear_restaurante(sesion, nombre=nombre)
    dueno = await fabricas.crear_operador(sesion, r)
    usuario = await sesion.get(Usuario, dueno.usuario_id)
    assert usuario is not None
    categoria = await fabricas.crear_categoria(sesion, r)
    platillo = await fabricas.crear_platillo(sesion, r, categoria)
    mesa = await fabricas.crear_mesa(sesion, r)
    persona = await fabricas.crear_personal(sesion, r)
    capitan = await fabricas.crear_personal(sesion, r, rol="capitan")
    await sesion.execute(
        text("UPDATE permiso_rol SET permitido = true WHERE restaurante_id = :r"), {"r": r.id}
    )
    await sesion.commit()
    aparato, _ = await autorizar(sesion, r.id)
    importacion = await fabricas.crear_importacion(sesion, r, usuario)
    respuesta, token = await entrar(cliente, mesa.codigo_publico)
    assert respuesta.status_code == 200, respuesta.text
    assert token is not None
    pase = verificar_token_invitado(token)
    confirmada = await pedir_y_confirmar(cliente, token, platillo.id)
    assert confirmada.status_code == 200, confirmada.text
    # Un segundo comensal en la misma mesa: el destino de «pasar la cuenta» de este lado.
    respuesta, token_2 = await entrar(cliente, mesa.codigo_publico)
    assert respuesta.status_code == 200, respuesta.text
    assert token_2 is not None
    comanda = (await comandas_de(sesion, pase.sesion_id))[0]
    item = await sesion.scalar(
        select(ItemOrden.id)
        .join(OrdenPersonal, OrdenPersonal.id == ItemOrden.orden_id)
        .where(OrdenPersonal.miembro_id == pase.miembro_id)
    )
    llamada = await fabricas.crear_llamada(sesion, pase.sesion_id)
    # Una baja que ya se deshizo: el restaurante está abierto (T-4.47).
    baja = BajaRestaurante(
        restaurante_id=r.id,
        pedida_en=datetime.now(UTC) - timedelta(days=9),
        deshecha_en=datetime.now(UTC) - timedelta(days=8),
    )
    sesion.add(baja)
    await sesion.commit()
    _, telefono_id = await conectado(sesion, usuario.id, LLAVE_DE_AVISOS)
    ids = {
        "rid": str(r.id),
        "slug": r.slug,
        "categoria_id": str(categoria.id),
        "platillo_id": str(platillo.id),
        "mesa_id": str(mesa.id),
        "importacion_id": str(importacion.id),
        "personal_id": str(persona.id),
        "aparato_id": str(aparato.id),
        "telefono_id": str(telefono_id),
        "baja_id": str(baja.id),
        "comanda_id": str(comanda.id),
        "llamada_id": str(llamada.id),
        "miembro_id": str(pase.miembro_id),
        "destino_miembro_id": str(verificar_token_invitado(token_2).miembro_id),
        "item_id": str(item),
        "sesion_id": str(pase.sesion_id),
        "_usuario": str(usuario.id),  # para las pruebas de servicio, no es un campo de ruta
    }
    return Lado(
        ids=ids,
        admin=cabecera_operador(usuario.firebase_uid),
        op=await cabecera_personal(sesion, capitan),
        comensal=con_token(token),
        textos={v for k, v in ids.items() if k != "slug"} | {r.slug, nombre},
    )


@pytest.fixture
async def escenario(cliente: AsyncClient, sesion: AsyncSession) -> AsyncIterator[Escenario]:
    a = await _lado(cliente, sesion, "Aislada A")
    b = await _lado(cliente, sesion, "Aislada B")
    # Sin llave todas las rutas de avisos contestan 503 y no se probaría nada.
    push = ServicioFalso()
    mensajero = push.mensajero(LLAVE_DE_AVISOS)
    app.dependency_overrides[obtener_mensajero] = lambda: mensajero
    try:
        yield Escenario(a=a, b=b)
    finally:
        app.dependency_overrides.pop(obtener_mensajero, None)
    assert push.llegaron == []  # nadie recibió nada en el teléfono de otro


_NOMBRES_DE_ID = (
    "rid categoria_id platillo_id mesa_id importacion_id personal_id aparato_id comanda_id "
    "llamada_id miembro_id destino_miembro_id item_id sesion_id baja_id telefono_id"
).split()


# ---------------------------------------------------------------------------
# Cuerpos a partir del contrato
# ---------------------------------------------------------------------------


def _resolver(esquema: dict[str, Any]) -> dict[str, Any]:
    while "$ref" in esquema:
        esquema = ESQUEMAS[esquema["$ref"].rsplit("/", 1)[1]]
    return esquema


def _ejemplo(
    esquema: dict[str, Any], nombre: str, ids: dict[str, str], usados: set[str], si: bool = False
) -> Any:
    esquema = _resolver(esquema)
    for clave in ("anyOf", "oneOf", "allOf"):
        if clave in esquema:
            opciones = [o for o in esquema[clave] if _resolver(o).get("type") != "null"]
            return _ejemplo(opciones[0], nombre, ids, usados, si)
    if "const" in esquema:
        return esquema["const"]
    if "enum" in esquema:
        return esquema["enum"][0]
    tipo = esquema.get("type")
    if tipo == "object":
        propiedades = esquema.get("properties", {})
        return {
            campo: _ejemplo(propiedades[campo], campo, ids, usados, si)
            for campo in esquema.get("required", [])
        }
    if tipo == "array":
        minimo = (
            max(1, esquema.get("minItems", 0)) if nombre == "ids" else esquema.get("minItems", 0)
        )
        return [_ejemplo(esquema.get("items", {}), nombre, ids, usados, si) for _ in range(minimo)]
    if tipo == "string" and esquema.get("format") == "uuid":
        assert nombre in ids, f"el escenario no tiene un id de A para el campo `{nombre}`"
        usados.add(nombre)
        return ids[nombre]
    if tipo == "string" and nombre == "slug":
        usados.add("slug")
        return ids["slug"]
    if "examples" in esquema:
        return esquema["examples"][0]
    if tipo == "string":
        return "x" * max(1, esquema.get("minLength", 1))
    if tipo in ("integer", "number"):
        return max(1, esquema.get("minimum", 1))
    if tipo == "boolean":
        usados.add("<booleano>")
        return si
    raise AssertionError(f"tipo de esquema sin ejemplo: {esquema}")


def _cuerpo(metodo: str, ruta: str, ids: dict[str, str], si: bool = False) -> tuple[Any, set[str]]:
    """(cuerpo JSON o `None`, campos con id que lleva). Las subidas multipart van sin cuerpo:
    la ruta da el 401/404 antes de leerlo (T-1.4, T-1.9)."""
    operacion = CONTRATO["paths"][ruta][metodo.lower()]
    contenido = operacion.get("requestBody", {}).get("content", {})
    if "application/json" not in contenido:
        return None, set()
    usados: set[str] = set()
    # `reordenar` lleva la lista de ids de lo que reordena (T-1.3).
    ids = {**ids, "ids": ids["categoria_id" if "/categorias/" in ruta else "platillo_id"]}
    return _ejemplo(contenido["application/json"]["schema"], "", ids, usados, si), usados


def _en_query(metodo: str, ruta: str) -> list[str]:
    """Parámetros de la consulta con forma de id (`?categoria_id=`)."""
    parametros = CONTRATO["paths"][ruta][metodo.lower()].get("parameters", [])
    return [
        p["name"]
        for p in parametros
        if p.get("in") == "query"
        and any(
            _resolver(o).get("format") == "uuid"
            for o in [p.get("schema", {}), *p.get("schema", {}).get("anyOf", [])]
        )
    ]


def _ids_de(metodo: str, ruta: str) -> list[str]:
    """Todos los ids que lleva la petición: ruta, consulta y cuerpo."""
    ids = {k: k for k in _NOMBRES_DE_ID + ["slug"]}
    _, usados = _cuerpo(metodo, ruta, ids)
    del ids
    if "ids" in usados:  # `reordenar`: la lista es de categorías o de platillos (`_cuerpo`)
        usados = (usados - {"ids"}) | {"categoria_id" if "/categorias/" in ruta else "platillo_id"}
    return sorted(set(_parametros(ruta)) | set(_en_query(metodo, ruta)) | (usados - {"<booleano>"}))


def _con_booleanos(metodo: str, ruta: str) -> list[bool]:
    ids = {k: k for k in _NOMBRES_DE_ID + ["slug"]}
    return [False, True] if "<booleano>" in _cuerpo(metodo, ruta, ids)[1] else [False]


def _parametros(ruta: str) -> list[str]:
    return PARAMETRO.findall(ruta)


def _con_id(metodo: str, ruta: str) -> bool:
    return bool(_ids_de(metodo, ruta))


def _inexistentes(ids: dict[str, str]) -> dict[str, str]:
    return {k: ("no-existe-" + uuid4().hex[:8]) if k == "slug" else str(uuid4()) for k in ids}


async def _pedir(
    cliente: AsyncClient,
    metodo: str,
    ruta: str,
    ids: dict[str, str],
    cabeceras: dict[str, str],
    si: bool = False,
) -> Response:
    url = PARAMETRO.sub(lambda m: ids[m.group(1)], ruta)
    consulta = {nombre: ids[nombre] for nombre in _en_query(metodo, ruta)}
    cuerpo, _ = _cuerpo(metodo, ruta, ids, si)
    return await cliente.request(metodo, url, headers=cabeceras, json=cuerpo, params=consulta)


def _codigo(respuesta: Response) -> tuple[int, str | None]:
    try:
        return respuesta.status_code, respuesta.json()["error"]["codigo"]
    except (ValueError, KeyError, TypeError):
        return respuesta.status_code, None


def _variantes(
    metodo: str, ruta: str, escenario: Escenario
) -> list[tuple[str, dict[str, str], dict[str, str]]]:
    """(nombre, ids con lo ajeno, los mismos con lo ajeno cambiado por lo que no existe).

    - «todo de A»: quien ataca pide el recurso de otro restaurante.
    - Con más de un id, una variante por id: todo de B (sus propios recursos, que su credencial
      sí abre) salvo ese id, que va de A (revisión A4): así se prueba cada compuerta, no sólo la
      primera."""
    a, b = escenario.a.ids, escenario.b.ids
    nadie = _inexistentes(a)
    casos = [("todo de A", dict(a), nadie)]
    ids = _ids_de(metodo, ruta)
    if len(ids) > 1:
        for nombre in ids:
            casos.append(
                (f"sólo `{nombre}` de A", {**b, nombre: a[nombre]}, {**b, nombre: nadie[nombre]})
            )
    return casos


# ---------------------------------------------------------------------------
# Las pruebas
# ---------------------------------------------------------------------------


def test_el_recorrido_cubre_el_contrato() -> None:
    """Las tres audiencias tienen rutas (si FastAPI cambia cómo publica el contrato, esto falla
    en vez de dejar la parametrización vacía) y toda ruta sin id está explicada."""
    # T-4.26 retiró aprobar y rechazar una solicitud (en `/op` y en el panel) y `GET /p/solicitud`.
    assert len(RUTAS_OP) >= 30 and len(RUTAS_ADMIN) >= 62 and len(RUTAS_P) >= 20
    assert len(CON_ID) >= 80
    sin_id = {
        clave
        for clave in RUTAS_OP + RUTAS_ADMIN + RUTAS_P
        if clave not in PUBLICAS and not _con_id(*clave)
    }
    assert sin_id == set(SIN_ID), (
        "una ruta sin id de recurso tiene que estar en SIN_ID con su motivo (o salir de ahí)",
        sin_id ^ set(SIN_ID),
    )


def _credencial(ruta: str, lado: Lado) -> dict[str, str]:
    if ruta.startswith(f"{API}/admin/"):
        return lado.admin
    if ruta.startswith(f"{API}/op/"):
        return lado.op
    return lado.comensal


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
    """Credenciales de B con ids de A: la misma respuesta (estado y código) que con ids que no
    existen, ningún texto de A en el cuerpo y, con todo de A, 404 salvo lo documentado en
    `NO_404`. Cada booleano del cuerpo va con sus dos valores (revisión A5: con `False` una
    fuga en `disponible` la frenaba la FK por accidente)."""
    esperado = NO_404.get((metodo, ruta))
    cabeceras = _credencial(ruta, escenario.b)
    for nombre, ajenos, nadie in _variantes(metodo, ruta, escenario):
        for si in _con_booleanos(metodo, ruta):
            ajena = await _pedir(cliente, metodo, ruta, ajenos, cabeceras, si)
            inexistente = await _pedir(cliente, metodo, ruta, nadie, cabeceras, si)
            detalle = f"{nombre} ({si}): {ajena.text[:300]} | {inexistente.text[:300]}"
            # El código puede ser del dominio (`SESION_NO_ENCONTRADA`…): lo que no puede es
            # distinguir lo ajeno de lo que no existe.
            assert _codigo(ajena) == _codigo(inexistente), detalle
            for texto in escenario.a.textos:
                assert texto not in ajena.text, (detalle, texto)
            if 200 <= ajena.status_code < 300:
                # Un listado filtrado por un id ajeno puede salir vacío, igual que con uno que
                # no existe; una acción no.
                assert metodo == "GET" and ajena.json() == inexistente.json(), detalle
            if nombre == "todo de A":
                if esperado is None:
                    assert ajena.status_code == 404, detalle
                else:
                    assert _codigo(ajena) == esperado, detalle


@pytest.mark.ac("AC-15.3")
@pytest.mark.parametrize(
    "ruta",
    [
        "/admin/restaurantes/{rid}",
        "/admin/restaurantes/{rid}/importaciones/{importacion_id}",
        "/admin/restaurantes/{rid}/mesas-vivo/{mesa_id}",
        "/op/mesas/{mesa_id}",
        "/admin/restaurantes/{rid}/platillos",
    ],
)
async def test_control_positivo_con_las_credenciales_propias(
    cliente: AsyncClient, escenario: Escenario, ruta: str
) -> None:
    """La misma lectura con las credenciales de A sí abre lo de A: el 404 de arriba no es de una
    petición mal armada."""
    completa = f"{API}{ruta}"
    respuesta = await _pedir(
        cliente, "GET", completa, escenario.a.ids, _credencial(completa, escenario.a)
    )
    assert respuesta.status_code == 200, respuesta.text


LISTADOS = [clave for clave, (clase, _) in SIN_ID.items() if clase == LISTADO]


@pytest.mark.ac("AC-15.3")
@pytest.mark.parametrize(("metodo", "ruta"), LISTADOS, ids=[f"{m} {r}" for m, r in LISTADOS])
async def test_un_listado_no_trae_nada_ajeno(
    cliente: AsyncClient, escenario: Escenario, metodo: str, ruta: str
) -> None:
    respuesta = await cliente.request(metodo, ruta, headers=_credencial(ruta, escenario.b))
    assert respuesta.status_code == 200, respuesta.text
    for texto in escenario.a.textos:
        assert texto not in respuesta.text, (ruta, texto)


@pytest.mark.ac("AC-15.3")
async def test_linea_del_panel_ajena(cliente: AsyncClient, escenario: Escenario) -> None:
    """`GET /admin/eventos/{rid}` (T-3.7, ADR-018 §9): el pase de la línea de B no abre la de
    A; responde el mismo 401 que no traer pase."""
    canje = await cliente.post(
        f"{API}/admin/restaurantes/{escenario.b.ids['rid']}/linea", headers=escenario.b.admin
    )
    assert canje.status_code in (200, 204), canje.text
    pase = canje.cookies.get(COOKIE_LINEA_PANEL)
    assert pase, canje.headers
    cliente.cookies.clear()
    ruta = f"{API}/admin/eventos/{escenario.a.ids['rid']}"
    # La cookie es de la ruta de B (`Path=/api/v1/admin/eventos/<rid de B>`): se manda a mano.
    con_pase_ajeno = await cliente.get(ruta, headers={"Cookie": f"{COOKIE_LINEA_PANEL}={pase}"})
    sin_pase = await cliente.get(ruta)
    assert _codigo(con_pase_ajeno) == _codigo(sin_pase)
    assert con_pase_ajeno.status_code == 401


@pytest.mark.ac("AC-15.3")
async def test_las_compuertas_de_servicio_tambien_aislan(
    escenario: Escenario, sesion: AsyncSession
) -> None:
    """Las rutas de `/op` comprueban la mesa de la sesión antes de llamar al servicio, así que la
    comprobación del servicio no se ve por HTTP (revisión A4: quitarla no hacía fallar nada).
    Cada capa aísla por su cuenta: la de la ruta (`_de_esta_mesa`) y la del servicio
    (`ciclo._de_este_restaurante`, que usan todas las transiciones del personal y las lecturas
    del detalle)."""
    a, b = escenario.a.ids, escenario.b.ids
    rid_b, sesion_a = UUID(b["rid"]), UUID(a["sesion_id"])
    autor_b = entrada.AutorPersonal(usuario_id=UUID(b["_usuario"]))
    llamadas: list[Callable[[], Awaitable[object]]] = [
        lambda: ciclo.cuentas_de_la_sesion(sesion, sesion_a, restaurante_id=rid_b),
        lambda: ciclo.historial(sesion, sesion_a, restaurante_id=rid_b),
        lambda: ciclo.tiempos_de_la_mesa(sesion, sesion_a, restaurante_id=rid_b),
        lambda: ciclo.mesa_limpia(sesion, rid_b, sesion_a, autor_b),
        lambda: op_mesa._de_esta_mesa(sesion, rid_b, UUID(a["mesa_id"]), sesion_a),
    ]
    for llamada in llamadas:
        with pytest.raises(ErrorCarta) as error:
            await llamada()
        assert error.value.http == 404, error.value.codigo


# ---------------------------------------------------------------------------
# Con el restaurante apagado (T-4.47, ADR-024 §3)
# ---------------------------------------------------------------------------


async def _apagar(sesion: AsyncSession, lado: Lado, *, con_gente: bool) -> None:
    """`con_gente`: como lo haría Carta, con la mesa abierta, que es el caso que más ids vivos tiene. Sin
    ella, como queda tras la baja del dueño, que exige las mesas cerradas."""
    if not con_gente:
        await sesion.execute(
            update(SesionGrupal)
            .where(SesionGrupal.id == UUID(lado.ids["sesion_id"]))
            .values(estado="cerrada", fin=datetime.now(UTC))
        )
    await sesion.execute(
        update(Restaurante).where(Restaurante.id == UUID(lado.ids["rid"])).values(activo=False)
    )
    await sesion.commit()
    # Lo que en los demás workers hace el aviso del disparador de `restaurante`.
    cache_menu.invalidar(lado.ids["slug"])
    avisos.memoria_piso.invalidar(UUID(lado.ids["rid"]))
    servicio_sesion.cache_estados.invalidar(UUID(lado.ids["sesion_id"]))


DE_LA_CUENTA = {  # no son de un restaurante: siguen abiertas para su dueño
    ("GET", f"{API}/admin/restaurantes"),
    ("POST", f"{API}/admin/restaurantes"),
    ("GET", f"{API}/admin/bajas"),
    ("GET", f"{API}/admin/avisos"),
}
# Quitar un teléfono propio funciona aunque su restaurante esté apagado: es de la persona (T-4.59).
DE_LA_PERSONA = {("DELETE", f"{API}/admin/avisos/telefonos/{{telefono_id}}")}
CON_OTRA_RESPUESTA: dict[tuple[str, str], tuple[int, str | None]] = {
    ("POST", f"{API}/admin/avisos/este"): (200, None),
    ("POST", f"{API}/admin/avisos/salir"): (204, None),
    ("GET", f"{API}/admin/avisos/llave"): (200, None),
    ("GET", f"{API}/p/textos"): (200, None),
    ("GET", f"{API}/admin/textos"): (200, None),
    ("POST", f"{API}/admin/avisos/codigo"): (409, "SUSCRIPCION_NO_VALIDA"),
    ("POST", f"{API}/admin/avisos/sigo"): (200, None),
    ("POST", f"{API}/admin/avisos/acuse"): (204, None),
    ("POST", f"{API}/op/avisos/acuse"): (204, None),
    ("POST", f"{API}/op/aparatos/codigo"): (404, "RECURSO_NO_ENCONTRADO"),
    ("GET", f"{API}/op/aparatos/codigo"): (410, "CODIGO_VENCIDO"),
    # Con un enlace de verdad, pedido antes de apagarlo: `test_aparatos_personal.py`.
    ("POST", f"{API}/op/aparatos/pase/mirar"): (410, "ENLACE_NO_VALIDO"),
    ("POST", f"{API}/op/aparatos/pase/canjear"): (410, "ENLACE_NO_VALIDO"),
    ("POST", f"{API}/p/eventos"): (202, None),
}
# Dos contestan aquí lo mismo que con el restaurante abierto, así que de ellas sólo se comprueba que no
# escriben ni enseñan nada: `POST /p/eventos` (la analítica acepta siempre) y `GET /admin/bajas/{id}/
# carta.csv`, porque la baja del escenario ya se deshizo. La de una viva: `test_bajas.py`.
DE_LA_MESA_ESCANEADA = {("POST", f"{API}/p/sesion/entrar"), ("POST", f"{API}/p/mesa/ver")}

DE_LA_MESA = {(404, "RECURSO_NO_ENCONTRADO"), (404, "MESA_NO_ENCONTRADA"), (410, "SESION_CERRADA")}
# La analítica cuenta la visita de quien sigue sentado cuando Carta suspende un restaurante. Tras una baja
# no hay nadie sentado y no escribe nada.
ANALITICA = {"visita_analitica", "conteo_platillo_dia", "lote_analitica"}


@pytest.mark.ac("AC-44.1", "AC-44.12")
@pytest.mark.parametrize(
    ("rutas", "respuestas", "con_gente"),
    [
        (RUTAS_ADMIN, {(404, "RECURSO_NO_ENCONTRADO")}, True),
        (RUTAS_OP, {(403, "APARATO_NO_AUTORIZADO")}, True),
        (RUTAS_P, DE_LA_MESA, True),
        (RUTAS_P, DE_LA_MESA, False),
    ],
    ids=["admin", "op", "p", "p-tras-la-baja"],
)
async def test_con_el_restaurante_apagado_ninguna_ruta_lo_alcanza_ni_cambia_nada(
    cliente: AsyncClient,
    escenario: Escenario,
    sesion: AsyncSession,
    rutas: list[tuple[str, str]],
    respuestas: set[tuple[int, str | None]],
    con_gente: bool,
) -> None:
    """Todas las rutas, también las de escritura, con las credenciales y los ids **de su propia
    gente**. El panel y el personal reciben lo mismo que con un restaurante que no existe; el comensal,
    que su mesa se cerró. Ninguna escribe una fila ni enseña un dato suyo: por eso basta un escenario
    para todas."""
    a = escenario.a
    # Sin esto, tres rutas contestarían igual con el restaurante abierto: hace falta un platillo que todavía
    # se pueda cambiar o quitar, y el código que espera una tablet.
    agregado = await cliente.post(
        f"{API}/p/orden/items",
        json={"platillo_id": a.ids["platillo_id"], "cantidad": 1},
        headers=a.comensal,
    )
    assert agregado.status_code == 201, agregado.text
    [sin_enviar] = [i["id"] for i in agregado.json()["items"]]
    ids = {**a.ids, "item_id": sin_enviar} if rutas is RUTAS_P else a.ids
    pedido = await cliente.post(f"{API}/op/aparatos/codigo", json={"slug": a.ids["slug"]})
    assert pedido.status_code in (200, 201), pedido.text
    la_tablet = {"Cookie": "; ".join(f"{k}={v}" for k, v in pedido.cookies.items())}
    cliente.cookies.clear()
    pendiente = await cliente.get(f"{API}/op/aparatos/codigo", headers=la_tablet)
    assert pendiente.json()["estado"] == "pendiente"
    await _apagar(sesion, a, con_gente=con_gente)
    codigo = await sesion.scalar(
        select(Mesa.codigo_publico).where(Mesa.id == UUID(a.ids["mesa_id"]))
    )
    textos = a.textos - {a.ids["telefono_id"]}  # el teléfono es de la persona, no del restaurante
    sin = ANALITICA if con_gente else set()
    antes = await huella(sesion, sin=sin)
    recorridas = 0
    for metodo, ruta in rutas:
        clave = (metodo, ruta)
        if clave in FLUJOS | DE_LA_PERSONA or clave == ("POST", f"{API}/admin/restaurantes"):
            continue
        recorridas += 1
        cabeceras = _credencial(ruta, a)
        if clave == ("GET", f"{API}/op/aparatos/codigo"):
            cabeceras = la_tablet
        for si in _con_booleanos(metodo, ruta):
            for limite in (limites, limites_op, limites_admin):
                limite.vaciar()
            if clave in DE_LA_MESA_ESCANEADA:  # su cuerpo de ejemplo no trae un código de verdad
                cuerpo = {"codigo_mesa": codigo}
                respuesta = await cliente.post(
                    ruta, json=cuerpo, headers={**cabeceras, SIN_LLAVE: "1"}
                )
            else:
                respuesta = await _pedir(cliente, metodo, ruta, ids, cabeceras, si)
            detalle = f"{metodo} {ruta} ({si}): {respuesta.status_code} {respuesta.text[:300]}"
            if clave in DE_LA_CUENTA:
                assert respuesta.status_code == 200, detalle
            elif clave in CON_OTRA_RESPUESTA:
                assert _codigo(respuesta) == CON_OTRA_RESPUESTA[clave], detalle
            else:
                assert _codigo(respuesta) in respuestas, detalle
            suyo = textos
            if clave == ("GET", f"{API}/p/sesion"):
                # De qué mesa habla: la que trae el pase de quien pregunta, y nada más (AC-34.7). No sale de
                # la base: el teléfono olvida ésa y ninguna otra.
                assert respuesta.json()["error"]["detalles"] == {"sesion_id": a.ids["sesion_id"]}
                suyo = textos - {a.ids["sesion_id"]}
            assert not [t for t in suyo if t in respuesta.text], detalle
        assert await huella(sesion, sin=sin) == antes, f"{metodo} {ruta} cambió algo"
    assert recorridas >= 20
