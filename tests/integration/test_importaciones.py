"""T-1.9: importaciones del menú, de la subida a la confirmación (US-25, AC-25.1, AC-25.3, AC-25.4, INV-9).

La API de Claude es el SDK real sobre un transporte simulado (`ApiFalsa` de T-1.8, con las
respuestas grabadas de `tests/fixtures/menus/`); el procesador corre a mano (`ciclo()`), sin
dormir. Las pruebas de rutas usan `cliente` (una petición a la vez, regla 19 de /pruebas);
las de concurrencia (dos procesadores, dos confirmaciones) usan conexiones propias de
`motor_pruebas` con datos confirmados de verdad que se borran al final.
"""

from __future__ import annotations

import asyncio
import functools
import io
import json
import math
import subprocess
import sys
import time
from collections.abc import AsyncIterator, Iterator
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from PIL import Image
from pydantic import SecretStr, ValidationError
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError, OperationalError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.api.admin import importaciones as rutas_importaciones
from app.core.config import settings
from app.core.errores import ErrorCarta, mensaje_por_http
from app.core.firebase import obtener_verificador
from app.db.models import (
    CategoriaMenu,
    EstadoImportacion,
    ImportacionMenu,
    OperadorRestaurante,
    Platillo,
    Restaurante,
    TipoImagen,
    Usuario,
)
from app.main import app
from app.schemas import comun as textos
from app.schemas.importacion import (
    PlatilloImportado,
    PropuestaIngredientes,
    ResultadoImportacion,
)
from app.services import assets, importacion_menu, importaciones, procesador
from app.services.assets import AlmacenLocal, ErrorAlmacen, obtener_almacen
from app.services.importacion_menu import Extraccion, Propuestas, extraer_menu_detallado
from app.services.procesador import PLAZO_CORRIDA_SEGUNDOS, PLAZO_RECUPERACION, Procesador
from tests import imagenes_pruebas as img
from tests.auth_pruebas import VERIFICADOR_DE_PRUEBA, cabecera_de
from tests.avisos_pruebas import cliente_confirmado
from tests.borrado_pruebas import borrado_fisico
from tests.conftest import Fabrica
from tests.integration.test_fotos import Cuerpo, CuerpoQueMira, _crudo
from tests.pdf_pruebas import pdf_con_xref_gigante
from tests.unit.test_importacion import (
    FALLOS,
    LLAVE_DE_PRUEBA,
    MENUS,
    ApiFalsa,
    con_cosas,
    error_api,
    grabada,
    ok,
    pdf,
    pdf_de_tamano,
)

A = "/api/v1/admin"
MB = 1024 * 1024
PDF_LA_CEIBA = (MENUS / "la-ceiba.pdf").read_bytes()
MULTIPART = "multipart/form-data; boundary=limite"


def _multipart(datos: bytes, nombre: str = "carta.pdf", tipo: str = "application/pdf") -> bytes:
    return (
        b"--limite\r\n"
        + f'Content-Disposition: form-data; name="archivo"; filename="{nombre}"\r\n'.encode()
        + f"Content-Type: {tipo}\r\n\r\n".encode()
        + datos
        + b"\r\n--limite--\r\n"
    )


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------


@pytest.fixture(autouse=True)
def con_llave(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Hay llave (falsa: la API es `ApiFalsa`) y las pausas de reintento no llevan azar."""
    monkeypatch.setattr(settings, "ANTHROPIC_API_KEY", SecretStr(LLAVE_DE_PRUEBA))
    monkeypatch.setattr(importacion_menu.random, "uniform", lambda _a, _b: 0.0)

    # Con llave y sin `cliente`, el procesador crearía uno de verdad para la segunda petición.
    def nadie() -> Any:
        raise AssertionError("una prueba quiso llamar a la API de verdad")

    monkeypatch.setattr(importacion_menu, "crear_cliente", nadie)
    yield


@pytest.fixture
async def usuario(sesion: AsyncSession, operador: OperadorRestaurante) -> Usuario:
    encontrado = await sesion.get(Usuario, operador.usuario_id)
    assert encontrado is not None
    return encontrado


def _procesador(
    fabrica: async_sessionmaker[AsyncSession], almacen: AlmacenLocal, api: ApiFalsa
) -> Procesador:
    extraer = functools.partial(extraer_menu_detallado, dormir=api.dormir, reloj=api.reloj)
    return Procesador(fabrica, almacen, cliente=api.cliente, extraer=extraer, cronometro=api.reloj)


async def _subir(
    cliente: AsyncClient,
    restaurante: Restaurante,
    cabecera: dict[str, str],
    datos: bytes = PDF_LA_CEIBA,
    nombre: str = "carta.pdf",
    tipo: str = "application/pdf",
) -> Any:
    return await cliente.post(
        f"{A}/restaurantes/{restaurante.id}/importaciones",
        files={"archivo": (nombre, datos, tipo)},
        headers=cabecera,
    )


def _ruta(restaurante: Restaurante, importacion_id: Any, accion: str = "") -> str:
    base = f"{A}/restaurantes/{restaurante.id}/importaciones/{importacion_id}"
    return f"{base}/{accion}" if accion else base


def _borrador_valido() -> dict[str, Any]:
    return {
        "moneda": "MXN",
        "categorias": [
            {
                "nombre": "Tacos",
                "orden": 1,
                "platillos": [
                    {"nombre": "Pastor", "precio": 22, "precio_confianza": "alta"},
                    {"nombre": "Suadero", "precio": 24, "precio_confianza": "alta"},
                ],
            },
            {
                "nombre": "Bebidas",
                "orden": 2,
                "platillos": [{"nombre": "Horchata", "precio": 35, "precio_confianza": "media"}],
            },
        ],
        "avisos": [],
    }


async def _lista(
    fabrica_importacion: Fabrica, restaurante: Restaurante, usuario: Usuario
) -> ImportacionMenu:
    importacion: ImportacionMenu = await fabrica_importacion(
        restaurante,
        usuario,
        estado=EstadoImportacion.listo,
        intentos=1,
        resultado=_borrador_valido(),
    )
    return importacion


async def _platillos(sesion: AsyncSession, restaurante: Restaurante) -> list[Platillo]:
    return list(
        await sesion.scalars(
            select(Platillo)
            .where(Platillo.restaurante_id == restaurante.id)
            .order_by(Platillo.categoria_id, Platillo.orden)
            .execution_options(populate_existing=True)
        )
    )


def _error_de(respuesta: Any) -> tuple[str, str]:
    error = respuesta.json()["error"]
    return error["codigo"], error["mensaje"]


# ---------------------------------------------------------------------------
# Verificar del brief: subir → listo → confirmar crea los platillos; dos veces → 409
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-25.1", "AC-25.3")
async def test_flujo_completo_subir_procesar_y_confirmar(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    almacen: AlmacenLocal,
    restaurante: Restaurante,
    usuario: Usuario,
    cabecera_operador: dict[str, str],
) -> None:
    inicio = time.perf_counter()
    subida = await _subir(cliente, restaurante, cabecera_operador)
    # AC-25.1 pide ≤ 1 s; aquí con holgura para CI (revisión B8), la cifra la mide la carga.
    assert time.perf_counter() - inicio < 3.0
    assert subida.status_code == 202, subida.text
    cuerpo = subida.json()
    assert cuerpo["estado"] == "pendiente"
    assert cuerpo["archivo_tipo"] == "application/pdf"
    assert cuerpo["paginas"] == 1
    assert cuerpo["intentos"] == 0
    assert cuerpo["resultado"] is None
    assert not {"archivo_url", "modelo", "tokens_entrada", "tokens_salida"} & set(cuerpo)

    fila = await sesion.get(ImportacionMenu, UUID(cuerpo["id"]))
    assert fila is not None
    assert fila.solicitado_por == usuario.id
    assert fila.archivo_url == f"importaciones/{restaurante.id}/{fila.id}.pdf"
    assert (almacen.raiz / "privado" / fila.archivo_url).read_bytes() == PDF_LA_CEIBA

    api = ApiFalsa(ok(grabada("la-ceiba")))
    assert await _procesador(fabrica_sesion, almacen, api).ciclo() == 1
    # La lectura y las propuestas (Spec 009). Éstas las rechaza la API falsa: el borrador llega igual.
    assert len(api.peticiones) == 2

    consulta = await cliente.get(_ruta(restaurante, fila.id), headers=cabecera_operador)
    assert consulta.status_code == 200
    estado = consulta.json()
    assert estado["estado"] == "listo"
    assert estado["intentos"] == 1
    assert estado["iniciado_en"] is not None and estado["finalizado_en"] is not None
    borrador = estado["resultado"]
    assert len(borrador["categorias"]) == 4
    await sesion.refresh(fila)
    assert fila.modelo == "claude-opus-5-5"
    assert fila.tokens_entrada and fila.tokens_salida
    # INV-9 / AC-25.3: con el borrador listo, el menú sigue vacío.
    assert await _platillos(sesion, restaurante) == []

    # El borrador tal cual trae un precio «M.P.» vacío: 422 con el campo exacto.
    sin_precio = await cliente.post(
        _ruta(restaurante, fila.id, "confirmar"), json=borrador, headers=cabecera_operador
    )
    assert sin_precio.status_code == 422, sin_precio.text
    (problema,) = sin_precio.json()["error"]["detalles"]["errores"]
    assert problema["campo"] == "body.categorias.1.platillos.1.precio"
    assert problema["tipo"] == "precio_requerido"
    assert await _platillos(sesion, restaurante) == []

    # El operador lo captura y confirma.
    borrador["categorias"][1]["platillos"][1]["precio"] = 420
    confirmada = await cliente.post(
        _ruta(restaurante, fila.id, "confirmar"), json=borrador, headers=cabecera_operador
    )
    assert confirmada.status_code == 200, confirmada.text
    assert confirmada.json()["estado"] == "confirmado"
    assert confirmada.json()["confirmado_en"] is not None

    platillos = await _platillos(sesion, restaurante)
    assert len(platillos) == 20
    assert {p.imagen_tipo for p in platillos} == {TipoImagen.ilustracion_categoria}
    por_nombre = {p.nombre: p for p in platillos}
    assert por_nombre["Pescado zarandeado"].precio == Decimal("420.00")
    assert por_nombre["Guacamole de la casa"].precio == Decimal("145.00")
    assert por_nombre["Flan de cajeta"].alergenos == ["huevo", "lacteos", "nueces"]
    assert por_nombre["Flan de cajeta"].ilustracion_clave == "postres"
    assert por_nombre["Café de olla"].ilustracion_clave == "bebidas"
    assert por_nombre["Mole negro de Oaxaca"].ilustracion_clave == "general"  # «Platos fuertes»
    agua = por_nombre["Agua del día"]
    assert agua.descripcion is not None and " · " in agua.descripcion.splitlines()[-1]
    categorias = list(
        await sesion.scalars(
            select(CategoriaMenu)
            .where(CategoriaMenu.restaurante_id == restaurante.id)
            .order_by(CategoriaMenu.orden)
        )
    )
    assert [c.nombre for c in categorias] == [
        "Para empezar",
        "Platos fuertes",
        "Postres",
        "Bebidas",
    ]
    entradas = [p for p in platillos if p.categoria_id == categorias[0].id]
    assert [p.orden for p in entradas] == [1, 2, 3, 4, 5]

    otra_vez = await cliente.post(
        _ruta(restaurante, fila.id, "confirmar"), json=borrador, headers=cabecera_operador
    )
    assert otra_vez.status_code == 409
    assert otra_vez.json()["error"]["codigo"] == "IMPORTACION_YA_CONFIRMADA"
    assert len(await _platillos(sesion, restaurante)) == 20


@pytest.mark.ac("AC-25.1")
async def test_un_pdf_de_40_paginas_es_413(
    cliente: AsyncClient,
    sesion: AsyncSession,
    almacen: AlmacenLocal,
    restaurante: Restaurante,
    cabecera_operador: dict[str, str],
) -> None:
    respuesta = await _subir(cliente, restaurante, cabecera_operador, pdf(40))
    assert respuesta.status_code == 413, respuesta.text
    codigo, mensaje = _error_de(respuesta)
    assert codigo == "ARCHIVO_EXCEDE_LIMITE"
    assert "40 páginas" in mensaje and "30" in mensaje
    assert respuesta.json()["error"]["detalles"] == {"max_paginas": 30}
    assert await sesion.scalar(select(func.count()).select_from(ImportacionMenu)) == 0
    assert not (almacen.raiz / "privado").exists()


# ---------------------------------------------------------------------------
# AC-25.1 · Subida
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-25.1")
async def test_sin_llave_es_503_y_no_crea_nada(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    cabecera_operador: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(settings, "ANTHROPIC_API_KEY", None)
    respuesta = await _subir(cliente, restaurante, cabecera_operador)
    assert respuesta.status_code == 503
    assert _error_de(respuesta) == (
        "IMPORTACION_NO_DISPONIBLE",
        "La importación no está disponible por ahora.",
    )
    assert "retry-after" not in respuesta.headers
    assert await sesion.scalar(select(func.count()).select_from(ImportacionMenu)) == 0


@pytest.mark.ac("AC-25.1")
@pytest.mark.parametrize(
    ("datos", "nombre", "tipo"),
    [
        (b"GIF89a" + b"\0" * 64, "carta.pdf", "application/pdf"),
        (b"PK\x03\x04" + b"\0" * 64, "carta.docx", "application/pdf"),
        (img.heic(64, 48), "carta.heic", "image/heic"),
        (b"Hola, soy un menu en texto", "carta.txt", "text/plain"),
    ],
    ids=["gif-como-pdf", "zip", "heic", "texto"],
)
async def test_el_tipo_se_decide_por_contenido_415(
    cliente: AsyncClient,
    restaurante: Restaurante,
    cabecera_operador: dict[str, str],
    datos: bytes,
    nombre: str,
    tipo: str,
) -> None:
    respuesta = await _subir(cliente, restaurante, cabecera_operador, datos, nombre, tipo)
    assert respuesta.status_code == 415, respuesta.text
    assert _error_de(respuesta) == ("TIPO_NO_SOPORTADO", "Sube tu carta en PDF, JPG o PNG.")


@pytest.mark.ac("AC-25.1")
async def test_un_pdf_con_nombre_de_foto_se_acepta_como_pdf(
    cliente: AsyncClient, restaurante: Restaurante, cabecera_operador: dict[str, str]
) -> None:
    respuesta = await _subir(
        cliente, restaurante, cabecera_operador, PDF_LA_CEIBA, "../../foto.jpg", "image/jpeg"
    )
    assert respuesta.status_code == 202, respuesta.text
    assert respuesta.json()["archivo_tipo"] == "application/pdf"


@pytest.mark.ac("AC-25.1")
@pytest.mark.parametrize(
    ("datos", "texto"),
    [
        (pdf(2, cifrar="clave"), "contraseña"),
        (b"%PDF-1.4\nesto no es un pdf\n%%EOF", "dañado"),
        (img.jpeg(400, 300)[:300], "dañada"),
    ],
    ids=["cifrado", "pdf-ilegible", "jpeg-truncado"],
)
async def test_contenido_invalido_es_422(
    cliente: AsyncClient,
    restaurante: Restaurante,
    cabecera_operador: dict[str, str],
    datos: bytes,
    texto: str,
) -> None:
    respuesta = await _subir(cliente, restaurante, cabecera_operador, datos)
    assert respuesta.status_code == 422, respuesta.text
    codigo, mensaje = _error_de(respuesta)
    assert codigo == "ARCHIVO_NO_VALIDO"
    assert texto in mensaje


@pytest.mark.ac("AC-25.1")
async def test_una_bomba_de_pixeles_es_413_sin_decodificar(
    cliente: AsyncClient, restaurante: Restaurante, cabecera_operador: dict[str, str]
) -> None:
    respuesta = await _subir(
        cliente, restaurante, cabecera_operador, img.bomba_png(10_000, 6_000), "x.png", "image/png"
    )
    assert respuesta.status_code == 413, respuesta.text
    assert respuesta.json()["error"]["detalles"] == {"max_pixeles": 50_000_000}


def _ruido_png(ancho: int, alto: int) -> bytes:
    """PNG que no comprime (ruido): ~3 bytes por píxel."""
    import os

    salida = io.BytesIO()
    Image.frombytes("RGB", (ancho, alto), os.urandom(ancho * alto * 3)).save(salida, "PNG")
    return salida.getvalue()


@pytest.mark.ac("AC-25.1")
async def test_una_foto_grande_se_reescala_a_2576_px_en_jpeg(
    cliente: AsyncClient,
    sesion: AsyncSession,
    almacen: AlmacenLocal,
    restaurante: Restaurante,
    cabecera_operador: dict[str, str],
) -> None:
    grande = _ruido_png(3200, 2000)
    assert 5 * MB < len(grande) <= 20 * MB  # pasa del límite de la API; cabe en AC-25.1
    respuesta = await _subir(cliente, restaurante, cabecera_operador, grande, "c.png", "image/png")
    assert respuesta.status_code == 202, respuesta.text
    assert respuesta.json()["archivo_tipo"] == "image/jpeg"
    fila = await sesion.get(ImportacionMenu, UUID(respuesta.json()["id"]))
    assert fila is not None and fila.archivo_url.endswith(".jpg")
    guardado = (almacen.raiz / "privado" / fila.archivo_url).read_bytes()
    assert len(guardado) <= 5 * MB
    with Image.open(io.BytesIO(guardado)) as imagen:
        assert imagen.format == "JPEG"
        assert imagen.size == (2576, 1610)


@pytest.mark.ac("AC-25.1")
async def test_una_foto_girada_por_exif_se_guarda_derecha(
    cliente: AsyncClient,
    sesion: AsyncSession,
    almacen: AlmacenLocal,
    restaurante: Restaurante,
    cabecera_operador: dict[str, str],
) -> None:
    girada = img.jpeg(800, 600, orientacion=6)
    respuesta = await _subir(cliente, restaurante, cabecera_operador, girada, "c.jpg", "image/jpeg")
    assert respuesta.status_code == 202, respuesta.text
    fila = await sesion.get(ImportacionMenu, UUID(respuesta.json()["id"]))
    assert fila is not None
    with Image.open(io.BytesIO((almacen.raiz / "privado" / fila.archivo_url).read_bytes())) as i:
        assert i.size == (600, 800)


@pytest.mark.ac("AC-25.1")
async def test_una_foto_pequena_se_guarda_tal_cual(
    cliente: AsyncClient,
    sesion: AsyncSession,
    almacen: AlmacenLocal,
    restaurante: Restaurante,
    cabecera_operador: dict[str, str],
) -> None:
    foto = img.png(900, 600)
    respuesta = await _subir(cliente, restaurante, cabecera_operador, foto, "c.png", "image/png")
    assert respuesta.status_code == 202, respuesta.text
    assert respuesta.json()["archivo_tipo"] == "image/png"
    fila = await sesion.get(ImportacionMenu, UUID(respuesta.json()["id"]))
    assert fila is not None
    assert (almacen.raiz / "privado" / fila.archivo_url).read_bytes() == foto


@pytest.mark.ac("AC-25.1")
async def test_content_length_de_mas_es_413_sin_leer_el_cuerpo(
    cliente: AsyncClient, restaurante: Restaurante, cabecera_operador: dict[str, str]
) -> None:
    cuerpo = Cuerpo([b"x" * MB] * 21)
    estado, respuesta = await _crudo(
        f"{A}/restaurantes/{restaurante.id}/importaciones",
        {**cabecera_operador, "content-type": MULTIPART, "content-length": str(21 * MB)},
        cuerpo,
    )
    assert estado == 413
    assert respuesta["error"]["codigo"] == "ARCHIVO_EXCEDE_LIMITE"
    assert cuerpo.pedidos == 0


@pytest.mark.ac("AC-25.1")
async def test_sin_content_length_se_corta_al_pasar_de_20_mb(
    cliente: AsyncClient, restaurante: Restaurante, cabecera_operador: dict[str, str]
) -> None:
    inicio = _multipart(b"")[: -len(b"\r\n--limite--\r\n")]
    cuerpo = Cuerpo([inicio] + [b"x" * MB] * 25)
    estado, respuesta = await _crudo(
        f"{A}/restaurantes/{restaurante.id}/importaciones",
        {**cabecera_operador, "content-type": MULTIPART},
        cuerpo,
    )
    assert estado == 413, respuesta
    # Trozos de 1 MB tras el inicio del multipart: el tope (20 MB + 64 KB) cae en el 22.º.
    assert cuerpo.pedidos <= 20 + 2


@pytest.mark.ac("AC-25.1")
@pytest.mark.parametrize("caso", ["sin-token", "restaurante-ajeno", "sin-llave"])
async def test_401_404_y_503_antes_de_leer_el_cuerpo(
    cliente: AsyncClient,
    fabrica_restaurante: Fabrica,
    restaurante: Restaurante,
    cabecera_operador: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
    caso: str,
) -> None:
    rid = restaurante.id
    cabeceras: dict[str, str] = {"content-type": MULTIPART, **cabecera_operador}
    esperado = {"sin-token": 401, "restaurante-ajeno": 404, "sin-llave": 503}[caso]
    if caso == "sin-token":
        del cabeceras["Authorization"]
    elif caso == "restaurante-ajeno":
        rid = (await fabrica_restaurante()).id
    else:
        monkeypatch.setattr(settings, "ANTHROPIC_API_KEY", SecretStr("  "))
    cuerpo = Cuerpo([_multipart(PDF_LA_CEIBA)])
    estado, _ = await _crudo(f"{A}/restaurantes/{rid}/importaciones", cabeceras, cuerpo)
    assert estado == esperado
    assert cuerpo.pedidos == 0


@pytest.mark.ac("AC-25.1")
async def test_la_conexion_se_suelta_antes_de_leer_el_cuerpo(
    cliente: AsyncClient,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    restaurante: Restaurante,
    cabecera_operador: dict[str, str],
) -> None:
    from app.db.database import get_db_session

    sesiones: list[AsyncSession] = []

    async def espia() -> AsyncIterator[AsyncSession]:
        async with fabrica_sesion() as s:
            sesiones.append(s)
            yield s

    app.dependency_overrides[get_db_session] = espia
    cuerpo = CuerpoQueMira([_multipart(PDF_LA_CEIBA)], sesiones)
    estado, respuesta = await _crudo(
        f"{A}/restaurantes/{restaurante.id}/importaciones",
        {**cabecera_operador, "content-type": MULTIPART},
        cuerpo,
    )
    assert estado == 202, respuesta
    assert sesiones
    assert cuerpo.en_transaccion == [False] * len(sesiones)


@pytest.mark.ac("AC-25.1")
async def test_otro_campo_ademas_de_archivo_es_422(
    cliente: AsyncClient, restaurante: Restaurante, cabecera_operador: dict[str, str]
) -> None:
    respuesta = await cliente.post(
        f"{A}/restaurantes/{restaurante.id}/importaciones",
        files={"archivo": ("c.pdf", PDF_LA_CEIBA, "application/pdf")},
        data={"restaurante_id": str(uuid4())},
        headers=cabecera_operador,
    )
    assert respuesta.status_code == 422
    sin_archivo = await cliente.post(
        f"{A}/restaurantes/{restaurante.id}/importaciones",
        files={"otro": ("c.pdf", PDF_LA_CEIBA, "application/pdf")},
        headers=cabecera_operador,
    )
    assert sin_archivo.status_code == 422


@pytest.mark.ac("AC-25.1")
async def test_la_subida_que_no_termina_es_408(
    cliente: AsyncClient,
    restaurante: Restaurante,
    cabecera_operador: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from tests.integration.test_fotos import CuerpoQueSeCalla

    monkeypatch.setattr(rutas_importaciones, "PLAZO_SUBIDA_SEGUNDOS", 0.2)
    estado, respuesta = await _crudo(
        f"{A}/restaurantes/{restaurante.id}/importaciones",
        {**cabecera_operador, "content-type": MULTIPART},
        CuerpoQueSeCalla([]),
    )
    assert estado == 408
    assert respuesta["error"]["codigo"] == "SUBIDA_INCOMPLETA"


@pytest.mark.ac("AC-25.1")
async def test_almacen_caido_es_503_sin_fila(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    cabecera_operador: dict[str, str],
    tmp_path: Any,
) -> None:
    from app.services.assets import ErrorAlmacen, obtener_almacen

    class PrivadoCaido(AlmacenLocal):
        async def guardar_privado(self, clave: str, datos: bytes, tipo_mime: str) -> None:
            raise ErrorAlmacen("ConnectTimeout")

    app.dependency_overrides[obtener_almacen] = lambda: PrivadoCaido(tmp_path / "caido")
    respuesta = await _subir(cliente, restaurante, cabecera_operador)
    assert respuesta.status_code == 503
    assert respuesta.json()["error"]["codigo"] == "ALMACEN_NO_DISPONIBLE"
    assert await sesion.scalar(select(func.count()).select_from(ImportacionMenu)) == 0


# ---------------------------------------------------------------------------
# AC-25.3 / INV-9 · Confirmar
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-25.3")
@pytest.mark.parametrize(
    "estado", [EstadoImportacion.pendiente, EstadoImportacion.procesando, EstadoImportacion.fallido]
)
async def test_solo_se_confirma_una_importacion_lista(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_importacion: Fabrica,
    restaurante: Restaurante,
    usuario: Usuario,
    cabecera_operador: dict[str, str],
    estado: EstadoImportacion,
) -> None:
    importacion = await fabrica_importacion(restaurante, usuario, estado=estado)
    respuesta = await cliente.post(
        _ruta(restaurante, importacion.id, "confirmar"),
        json=_borrador_valido(),
        headers=cabecera_operador,
    )
    assert respuesta.status_code == 409
    error = respuesta.json()["error"]
    assert error["codigo"] == "IMPORTACION_NO_LISTA"
    assert error["detalles"] == {"estado": estado.value}
    if estado is not EstadoImportacion.fallido:  # la fallida lleva el suyo (T-4.80)
        assert error["mensaje"] == importaciones.MENSAJE_NO_LISTA
    assert await _platillos(sesion, restaurante) == []


def _con(cambio: Any) -> dict[str, Any]:
    borrador = _borrador_valido()
    cambio(borrador)
    return borrador


def _demasiados(b: dict[str, Any]) -> None:
    b["categorias"] = [
        {
            "nombre": f"Cat {n}",
            "orden": n,
            "platillos": [
                {"nombre": f"P{m}", "precio": 1, "precio_confianza": "alta"} for m in range(101)
            ],
        }
        for n in range(10)
    ]


@pytest.mark.ac("AC-25.3")
@pytest.mark.parametrize(
    ("borrador", "campo", "tipo"),
    [
        (
            _con(lambda b: b["categorias"][1].update(nombre="  TACOS ")),
            "body.categorias.1.nombre",
            "nombre_repetido",
        ),
        (
            _con(lambda b: b["categorias"][0]["platillos"][1].update(nombre="pastor")),
            "body.categorias.0.platillos.1.nombre",
            "nombre_repetido",
        ),
        (
            _con(lambda b: b["categorias"][1]["platillos"][0].update(precio=None)),
            "body.categorias.1.platillos.0.precio",
            "precio_requerido",
        ),
        (_con(lambda b: b.update(categorias=[])), "body.categorias", "vacio"),
        (_con(_demasiados), "body", "demasiados_platillos"),
    ],
    ids=["categoria-repetida", "platillo-repetido", "sin-precio", "vacio", "mas-de-1000"],
)
async def test_el_borrador_revisado_se_valida_con_el_campo(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_importacion: Fabrica,
    restaurante: Restaurante,
    usuario: Usuario,
    cabecera_operador: dict[str, str],
    borrador: dict[str, Any],
    campo: str,
    tipo: str,
) -> None:
    importacion = await _lista(fabrica_importacion, restaurante, usuario)
    respuesta = await cliente.post(
        _ruta(restaurante, importacion.id, "confirmar"), json=borrador, headers=cabecera_operador
    )
    assert respuesta.status_code == 422, respuesta.text
    (error,) = respuesta.json()["error"]["detalles"]["errores"]
    assert (error["campo"], error["tipo"]) == (campo, tipo)
    assert await _platillos(sesion, restaurante) == []
    await sesion.refresh(importacion)
    assert importacion.estado is EstadoImportacion.listo


@pytest.mark.ac("AC-25.3")
@pytest.mark.parametrize(
    "cambio",
    [
        lambda b: b["categorias"][0]["platillos"][0].update(precio="1e3"),
        lambda b: b["categorias"][0]["platillos"][0].update(precio=-1),
        lambda b: b["categorias"][0]["platillos"][0].update(precio=100_000_000),
        lambda b: b["categorias"][0]["platillos"][0].update(restaurante_id=str(uuid4())),
        lambda b: b.update(restaurante_id=str(uuid4())),
    ],
    ids=["notacion-cientifica", "negativo", "fuera-de-rango", "campo-extra", "campo-extra-raiz"],
)
async def test_precios_y_campos_desconocidos_son_422(
    cliente: AsyncClient,
    fabrica_importacion: Fabrica,
    restaurante: Restaurante,
    usuario: Usuario,
    cabecera_operador: dict[str, str],
    cambio: Any,
) -> None:
    importacion = await _lista(fabrica_importacion, restaurante, usuario)
    respuesta = await cliente.post(
        _ruta(restaurante, importacion.id, "confirmar"),
        json=_con(cambio),
        headers=cabecera_operador,
    )
    assert respuesta.status_code == 422, respuesta.text


@pytest.mark.ac("AC-25.3")
async def test_el_precio_se_cuantiza_y_las_claves_se_normalizan(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_importacion: Fabrica,
    restaurante: Restaurante,
    usuario: Usuario,
    cabecera_operador: dict[str, str],
) -> None:
    def cambio(b: dict[str, Any]) -> None:
        b["categorias"][0]["platillos"][0].update(
            precio=10.005,
            alergenos_sugeridos=["Lacteos", " lacteos "],
            etiquetas_sugeridas=["picante"],
            descripcion="Con piña",
            variantes=[{"nombre": "Orden", "precio": 110}, {"nombre": "Media", "precio": 57.5}],
        )

    importacion = await _lista(fabrica_importacion, restaurante, usuario)
    respuesta = await cliente.post(
        _ruta(restaurante, importacion.id, "confirmar"),
        json=_con(cambio),
        headers=cabecera_operador,
    )
    assert respuesta.status_code == 200, respuesta.text
    pastor = next(p for p in await _platillos(sesion, restaurante) if p.nombre == "Pastor")
    assert pastor.precio == Decimal("10.01")
    assert pastor.alergenos == ["lacteos"]
    assert pastor.etiquetas == ["picante"]
    assert pastor.descripcion == "Con piña\nOrden $110 · Media $57.50"
    assert pastor.ilustracion_clave == "tacos"
    assert pastor.disponible and pastor.activo
    assert respuesta.json()["resultado"]["categorias"][0]["platillos"][0]["precio"] == 10.01


@pytest.mark.ac("AC-25.3")
async def test_una_categoria_activa_con_el_mismo_nombre_se_reutiliza(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_categoria: Fabrica,
    fabrica_platillo: Fabrica,
    fabrica_importacion: Fabrica,
    restaurante: Restaurante,
    usuario: Usuario,
    cabecera_operador: dict[str, str],
) -> None:
    tacos = await fabrica_categoria(restaurante, nombre="tacos", orden=1)
    await fabrica_platillo(restaurante, tacos, nombre="Bistec", orden=1)
    await fabrica_categoria(restaurante, nombre="Bebidas", orden=2, activa=False)
    importacion = await _lista(fabrica_importacion, restaurante, usuario)
    respuesta = await cliente.post(
        _ruta(restaurante, importacion.id, "confirmar"),
        json=_borrador_valido(),
        headers=cabecera_operador,
    )
    assert respuesta.status_code == 200, respuesta.text
    categorias = list(
        await sesion.scalars(
            select(CategoriaMenu)
            .where(CategoriaMenu.restaurante_id == restaurante.id)
            .order_by(CategoriaMenu.orden, CategoriaMenu.activa)
        )
    )
    assert [(c.nombre, c.orden, c.activa) for c in categorias] == [
        ("tacos", 1, True),
        ("Bebidas", 2, False),
        ("Bebidas", 3, True),  # la inactiva no se reutiliza: se crea al final
    ]
    en_tacos = [p for p in await _platillos(sesion, restaurante) if p.categoria_id == tacos.id]
    assert [(p.nombre, p.orden) for p in en_tacos] == [("Bistec", 1), ("Pastor", 2), ("Suadero", 3)]


@pytest.mark.ac("AC-25.3")
async def test_las_categorias_quedan_en_el_orden_de_la_carta_y_no_en_el_que_llegaron(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_importacion: Fabrica,
    restaurante: Restaurante,
    usuario: Usuario,
    cabecera_operador: dict[str, str],
) -> None:
    """Manda `orden`; con dos iguales, como llegaron."""
    importacion = await _lista(fabrica_importacion, restaurante, usuario)
    platillo = _borrador_valido()["categorias"][0]["platillos"][0]
    llegaron = [("Postres", 3), ("Bebidas", 2), ("Aguas", 2), ("Entradas", 1)]
    respuesta = await cliente.post(
        _ruta(restaurante, importacion.id, "confirmar"),
        json={
            "categorias": [
                {"nombre": nombre, "orden": orden, "platillos": [platillo]}
                for nombre, orden in llegaron
            ]
        },
        headers=cabecera_operador,
    )
    assert respuesta.status_code == 200, respuesta.text
    filas = await sesion.execute(
        select(CategoriaMenu.nombre, CategoriaMenu.orden)
        .where(CategoriaMenu.restaurante_id == restaurante.id)
        .order_by(CategoriaMenu.orden)
    )
    assert [tuple(f) for f in filas] == [
        ("Entradas", 1),
        ("Bebidas", 2),
        ("Aguas", 3),
        ("Postres", 4),
    ]


@pytest.mark.ac("AC-25.3")
async def test_confirmar_invalida_la_cache_del_menu(
    cliente: AsyncClient,
    fabrica_importacion: Fabrica,
    restaurante: Restaurante,
    usuario: Usuario,
    cabecera_operador: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.services.cache_menu import cache_menu

    invalidados: list[str] = []
    monkeypatch.setattr(cache_menu, "invalidar", invalidados.append)
    importacion = await _lista(fabrica_importacion, restaurante, usuario)
    respuesta = await cliente.post(
        _ruta(restaurante, importacion.id, "confirmar"),
        json=_borrador_valido(),
        headers=cabecera_operador,
    )
    assert respuesta.status_code == 200
    assert invalidados == [restaurante.slug]


@pytest.mark.ac("AC-25.3")
async def test_el_procesador_nunca_escribe_en_el_menu(
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    fabrica_importacion: Fabrica,
    almacen: AlmacenLocal,
    restaurante: Restaurante,
    usuario: Usuario,
) -> None:
    importacion = await fabrica_importacion(restaurante, usuario)
    await almacen.guardar_privado(importacion.archivo_url, PDF_LA_CEIBA, "application/pdf")
    api = ApiFalsa(ok(grabada("la-ceiba")))
    await _procesador(fabrica_sesion, almacen, api).ciclo()
    await sesion.refresh(importacion)
    assert importacion.estado is EstadoImportacion.listo
    assert importacion.confirmado_en is None
    assert await _platillos(sesion, restaurante) == []
    assert await sesion.scalar(select(func.count()).select_from(CategoriaMenu)) == 0


# ---------------------------------------------------------------------------
# AC-15.3 · Ajena = inexistente
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-25.3")
@pytest.mark.parametrize(
    ("metodo", "accion"), [("GET", ""), ("POST", "confirmar"), ("POST", "reintentar")]
)
async def test_una_importacion_ajena_es_404_igual_que_una_inexistente(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_restaurante: Fabrica,
    fabrica_operador: Fabrica,
    fabrica_importacion: Fabrica,
    restaurante: Restaurante,
    usuario: Usuario,
    cabecera_operador: dict[str, str],
    metodo: str,
    accion: str,
) -> None:
    otro = await fabrica_restaurante()
    otro_dueno = await fabrica_operador(otro)
    usuario_otro = await sesion.get(Usuario, otro_dueno.usuario_id)
    ajena = await _lista(fabrica_importacion, otro, usuario_otro)
    cuerpo = {"json": _borrador_valido()} if accion == "confirmar" else {}
    respuestas = [
        # la de otro restaurante por la ruta del mío, por la del otro, y una que no existe
        await cliente.request(
            metodo, _ruta(restaurante, ajena.id, accion), headers=cabecera_operador, **cuerpo
        ),
        await cliente.request(
            metodo, _ruta(otro, ajena.id, accion), headers=cabecera_operador, **cuerpo
        ),
        await cliente.request(
            metodo, _ruta(restaurante, uuid4(), accion), headers=cabecera_operador, **cuerpo
        ),
    ]
    assert [r.status_code for r in respuestas] == [404, 404, 404]
    mia, por_la_del_otro, inexistente = (
        {k: v for k, v in r.json()["error"].items() if k != "request_id"} for r in respuestas
    )
    # Lo que se lee sirve a quien perdió la suya a los 30 días (T-4.80), y no dice de cuál se trata.
    assert (
        mia
        == inexistente
        == {
            "codigo": "RECURSO_NO_ENCONTRADO",
            "mensaje": importaciones.MENSAJE_YA_NO_ESTA,
            "detalles": {"motivo": "carta_borrada"},
        }
    )
    # Ahí lo que no se encuentra es el restaurante, como con uno inventado.
    assert por_la_del_otro == {
        "codigo": "RECURSO_NO_ENCONTRADO",
        "mensaje": mensaje_por_http(404),
        "detalles": {},
    }
    await sesion.refresh(ajena)
    assert ajena.estado is EstadoImportacion.listo


# ---------------------------------------------------------------------------
# AC-25.4 · Falla, causa legible y reintento
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-25.4")
async def test_una_extraccion_fallida_explica_la_causa_y_se_reintenta(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    almacen: AlmacenLocal,
    restaurante: Restaurante,
    cabecera_operador: dict[str, str],
) -> None:
    subida = await _subir(cliente, restaurante, cabecera_operador)
    importacion_id = subida.json()["id"]
    api = ApiFalsa(error_api(400, "invalid_request_error"), ok(grabada("la-ceiba")))
    trabajador = _procesador(fabrica_sesion, almacen, api)
    await trabajador.ciclo()

    fallida = (
        await cliente.get(_ruta(restaurante, importacion_id), headers=cabecera_operador)
    ).json()
    assert fallida["estado"] == "fallido"
    assert fallida["error_mensaje"] == (
        "El servicio de lectura rechazó la carta. Revisa que el archivo se abra bien o "
        "captura el menú a mano."
    )
    assert fallida["resultado"] is None

    otra = await cliente.post(
        _ruta(restaurante, importacion_id, "reintentar"), headers=cabecera_operador
    )
    assert otra.status_code == 202, otra.text
    assert otra.json()["estado"] == "pendiente"
    assert otra.json()["error_mensaje"] is None
    assert otra.json()["intentos"] == 1

    await trabajador.ciclo()
    lista = (
        await cliente.get(_ruta(restaurante, importacion_id), headers=cabecera_operador)
    ).json()
    assert lista["estado"] == "listo"
    assert lista["intentos"] == 2
    assert lista["error_mensaje"] is None


@pytest.mark.ac("AC-25.4")
async def test_una_llave_rechazada_deja_fallido_reintentable(
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    fabrica_importacion: Fabrica,
    almacen: AlmacenLocal,
    restaurante: Restaurante,
    usuario: Usuario,
) -> None:
    importacion = await fabrica_importacion(restaurante, usuario)
    await almacen.guardar_privado(importacion.archivo_url, PDF_LA_CEIBA, "application/pdf")
    api = ApiFalsa(error_api(401, "authentication_error"))
    await _procesador(fabrica_sesion, almacen, api).ciclo()
    await sesion.refresh(importacion)
    assert importacion.estado is EstadoImportacion.fallido
    assert importacion.error_mensaje == "La importación no está disponible por ahora."
    vuelta = await importaciones.reintentar(sesion, restaurante.id, importacion.id)
    assert vuelta.estado is EstadoImportacion.pendiente


@pytest.mark.ac("AC-25.4")
async def test_un_archivo_que_falta_en_el_almacen_es_fallido_legible(
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    fabrica_importacion: Fabrica,
    almacen: AlmacenLocal,
    restaurante: Restaurante,
    usuario: Usuario,
) -> None:
    importacion = await fabrica_importacion(restaurante, usuario)
    api = ApiFalsa()
    await _procesador(fabrica_sesion, almacen, api).ciclo()
    await sesion.refresh(importacion)
    assert importacion.estado is EstadoImportacion.fallido
    assert importacion.error_mensaje == (
        "No pudimos abrir el archivo que subiste. Inténtalo de nuevo en un momento."
    )
    assert api.peticiones == []


@pytest.mark.ac("AC-25.4")
@pytest.mark.parametrize(
    ("estado", "intentos", "codigo"),
    [
        (EstadoImportacion.listo, 1, "IMPORTACION_NO_REINTENTABLE"),
        (EstadoImportacion.pendiente, 0, "IMPORTACION_NO_REINTENTABLE"),
        (EstadoImportacion.procesando, 1, "IMPORTACION_NO_REINTENTABLE"),
        (EstadoImportacion.fallido, 3, "IMPORTACION_SIN_REINTENTOS"),
    ],
)
async def test_reintentar_solo_una_fallida_con_corridas(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_importacion: Fabrica,
    restaurante: Restaurante,
    usuario: Usuario,
    cabecera_operador: dict[str, str],
    estado: EstadoImportacion,
    intentos: int,
    codigo: str,
) -> None:
    valores: dict[str, Any] = {"estado": estado, "intentos": intentos}
    if estado is EstadoImportacion.listo:
        valores["resultado"] = _borrador_valido()
    importacion = await fabrica_importacion(restaurante, usuario, **valores)
    respuesta = await cliente.post(
        _ruta(restaurante, importacion.id, "reintentar"), headers=cabecera_operador
    )
    assert respuesta.status_code == 409
    assert respuesta.json()["error"]["codigo"] == codigo
    await sesion.refresh(importacion)
    assert importacion.estado is estado


@pytest.mark.ac("AC-25.4")
async def test_reintentar_sin_llave_es_503(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_importacion: Fabrica,
    restaurante: Restaurante,
    usuario: Usuario,
    cabecera_operador: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    importacion = await fabrica_importacion(
        restaurante, usuario, estado=EstadoImportacion.fallido, intentos=1
    )
    monkeypatch.setattr(settings, "ANTHROPIC_API_KEY", None)
    respuesta = await cliente.post(
        _ruta(restaurante, importacion.id, "reintentar"), headers=cabecera_operador
    )
    assert respuesta.status_code == 503
    await sesion.refresh(importacion)
    assert importacion.estado is EstadoImportacion.fallido


# ---------------------------------------------------------------------------
# Procesador: recuperación, escritura protegida, conexión suelta, apagado
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-25.4")
@pytest.mark.parametrize(("minutos", "se_toma"), [(5, True), (3, False)])
async def test_una_importacion_atascada_en_procesando_se_recupera_pasado_el_plazo(
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    fabrica_importacion: Fabrica,
    almacen: AlmacenLocal,
    restaurante: Restaurante,
    usuario: Usuario,
    minutos: int,
    se_toma: bool,
) -> None:
    assert PLAZO_CORRIDA_SEGUNDOS == 180.0
    assert timedelta(seconds=240) == PLAZO_RECUPERACION
    assert timedelta(seconds=PLAZO_CORRIDA_SEGUNDOS + 60) == PLAZO_RECUPERACION
    importacion = await fabrica_importacion(
        restaurante,
        usuario,
        estado=EstadoImportacion.procesando,
        intentos=1,
        iniciado_en=datetime.now(UTC) - timedelta(minutes=minutos),
    )
    await almacen.guardar_privado(importacion.archivo_url, PDF_LA_CEIBA, "application/pdf")
    api = ApiFalsa(ok(grabada("la-ceiba")))
    assert await _procesador(fabrica_sesion, almacen, api).ciclo() == int(se_toma)
    await sesion.refresh(importacion)
    if se_toma:
        assert (importacion.estado, importacion.intentos) == (EstadoImportacion.listo, 2)
    else:
        assert (importacion.estado, importacion.intentos) == (EstadoImportacion.procesando, 1)


@pytest.mark.ac("AC-25.4")
async def test_una_atascada_que_agoto_sus_corridas_pasa_a_fallido(
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    fabrica_importacion: Fabrica,
    almacen: AlmacenLocal,
    restaurante: Restaurante,
    usuario: Usuario,
) -> None:
    importacion = await fabrica_importacion(
        restaurante,
        usuario,
        estado=EstadoImportacion.procesando,
        intentos=3,
        iniciado_en=datetime.now(UTC) - timedelta(hours=1),
    )
    api = ApiFalsa()
    assert await _procesador(fabrica_sesion, almacen, api).ciclo() == 0
    await sesion.refresh(importacion)
    assert importacion.estado is EstadoImportacion.fallido
    assert importacion.intentos == 3
    assert importacion.error_mensaje is not None and "varios intentos" in importacion.error_mensaje
    assert api.peticiones == []


@pytest.mark.ac("AC-25.4")
async def test_una_escritura_tardia_no_pisa_a_quien_la_recupero(
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    fabrica_importacion: Fabrica,
    almacen: AlmacenLocal,
    restaurante: Restaurante,
    usuario: Usuario,
) -> None:
    importacion = await fabrica_importacion(restaurante, usuario)
    trabajador = _procesador(fabrica_sesion, almacen, ApiFalsa())
    tomada = await trabajador.tomar()
    assert tomada is not None and tomada.id == importacion.id
    # Otro procesador la recuperó (otro `iniciado_en`) y ya la terminó.
    await sesion.execute(
        text("UPDATE importacion_menu SET iniciado_en = now() - interval '1 s' WHERE id = :i"),
        {"i": importacion.id},
    )
    await sesion.commit()
    assert not await trabajador._terminar(tomada, fallido="tarde")
    await sesion.refresh(importacion)
    assert importacion.estado is EstadoImportacion.procesando
    assert importacion.error_mensaje is None


class FabricaQueCuenta:
    """`async_sessionmaker` que cuenta las sesiones abiertas en cada momento."""

    def __init__(self, fabrica: async_sessionmaker[AsyncSession]) -> None:
        self.fabrica = fabrica
        self.abiertas = 0

    def __call__(self) -> Any:
        externa = self

        class Envoltura:
            async def __aenter__(self) -> AsyncSession:
                externa.abiertas += 1
                self.sesion = externa.fabrica()
                return await self.sesion.__aenter__()

            async def __aexit__(self, *exc: Any) -> None:
                await self.sesion.__aexit__(*exc)
                externa.abiertas -= 1

        return Envoltura()


@pytest.mark.ac("AC-25.4")
async def test_no_se_retiene_la_conexion_mientras_se_llama_a_la_api(
    fabrica_sesion: async_sessionmaker[AsyncSession],
    fabrica_importacion: Fabrica,
    almacen: AlmacenLocal,
    restaurante: Restaurante,
    usuario: Usuario,
) -> None:
    importacion = await fabrica_importacion(restaurante, usuario)
    await almacen.guardar_privado(importacion.archivo_url, PDF_LA_CEIBA, "application/pdf")
    contadora = FabricaQueCuenta(fabrica_sesion)
    abiertas_durante: list[int] = []
    resultado = ResultadoImportacion.model_validate(_borrador_valido())

    async def extraer(datos: bytes, tipo: str, **_: Any) -> Extraccion:
        abiertas_durante.append(contadora.abiertas)
        return Extraccion(resultado, "claude-opus-5-5", 10, 20, 1, 1)

    trabajador = Procesador(contadora, almacen, extraer=extraer)  # type: ignore[arg-type]
    assert await trabajador.ciclo() == 1
    assert abiertas_durante == [0]


@pytest.mark.ac("AC-25.4")
async def test_un_apagado_a_media_corrida_la_devuelve_a_la_cola(
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    fabrica_importacion: Fabrica,
    almacen: AlmacenLocal,
    restaurante: Restaurante,
    usuario: Usuario,
) -> None:
    importacion = await fabrica_importacion(restaurante, usuario)
    await almacen.guardar_privado(importacion.archivo_url, PDF_LA_CEIBA, "application/pdf")
    dentro = asyncio.Event()

    async def extraer(datos: bytes, tipo: str, **_: Any) -> Extraccion:
        dentro.set()
        await asyncio.Event().wait()  # una llamada a la API que no termina
        raise AssertionError("inalcanzable")

    trabajador = Procesador(fabrica_sesion, almacen, extraer=extraer)
    tarea = asyncio.create_task(trabajador.procesar_una())
    await dentro.wait()
    tarea.cancel()
    with pytest.raises(asyncio.CancelledError):
        await tarea
    await sesion.refresh(importacion)
    assert importacion.estado is EstadoImportacion.pendiente
    assert importacion.intentos == 0
    assert importacion.iniciado_en is None


@pytest.mark.ac("AC-25.4")
async def test_un_error_inesperado_deja_fallido_y_no_procesando(
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    fabrica_importacion: Fabrica,
    almacen: AlmacenLocal,
    restaurante: Restaurante,
    usuario: Usuario,
) -> None:
    importacion = await fabrica_importacion(restaurante, usuario)
    await almacen.guardar_privado(importacion.archivo_url, PDF_LA_CEIBA, "application/pdf")

    async def extraer(datos: bytes, tipo: str, **_: Any) -> Extraccion:
        raise RuntimeError("algo raro")

    await Procesador(fabrica_sesion, almacen, extraer=extraer).ciclo()
    await sesion.refresh(importacion)
    assert importacion.estado is EstadoImportacion.fallido
    assert importacion.error_mensaje == (
        "Algo salió mal al leer tu carta. Intenta de nuevo o captura el menú a mano."
    )


@pytest.mark.ac("AC-25.1")
async def test_el_bucle_despierta_con_una_subida_y_sobrevive_a_un_error(
    fabrica_sesion: async_sessionmaker[AsyncSession], almacen: AlmacenLocal
) -> None:
    trabajador = Procesador(fabrica_sesion, almacen)
    ciclos: list[int] = []
    primero, segundo = asyncio.Event(), asyncio.Event()

    async def ciclo() -> int:
        ciclos.append(len(ciclos))
        if len(ciclos) == 1:
            primero.set()
            raise RuntimeError("base caída")
        segundo.set()
        return 0

    trabajador.ciclo = ciclo  # type: ignore[method-assign]
    procesador.instalar(trabajador)
    try:
        tarea = asyncio.create_task(trabajador.correr())
        await primero.wait()
        procesador.despertar()  # sin esperar los 10 s
        await segundo.wait()
        tarea.cancel()
        with pytest.raises(asyncio.CancelledError):
            await tarea
    finally:
        procesador.instalar(None)
    assert ciclos == [0, 1]


async def test_el_lifespan_arranca_y_detiene_el_procesador(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    eventos: list[str] = []
    arranco = asyncio.Event()

    async def correr(self: Procesador) -> None:
        eventos.append("arranca")
        arranco.set()
        try:
            await asyncio.Event().wait()
        finally:
            eventos.append("se detiene")

    monkeypatch.setattr(Procesador, "correr", correr)
    async with app.router.lifespan_context(app):
        await arranco.wait()
        assert eventos == ["arranca"]
        assert procesador._procesador is not None
    assert eventos == ["arranca", "se detiene"]
    assert procesador._procesador is None


# ---------------------------------------------------------------------------
# Concurrencia con conexiones reales (receta de carreras de /pruebas)
# ---------------------------------------------------------------------------


@pytest.fixture
async def real(motor_pruebas: AsyncEngine) -> AsyncIterator[dict[str, Any]]:
    """Restaurante, usuario y dos importaciones confirmados de verdad; se borran al final."""
    fabrica = async_sessionmaker(motor_pruebas, expire_on_commit=False)
    async with fabrica() as s:
        restaurante = Restaurante(nombre="Carrera", slug=f"carrera-{uuid4().hex[:8]}")
        usuario = Usuario(firebase_uid=f"uid-carrera-{uuid4().hex[:8]}", provider="google")
        s.add_all([restaurante, usuario])
        await s.flush()
        s.add(OperadorRestaurante(usuario_id=usuario.id, restaurante_id=restaurante.id))
        filas = [
            ImportacionMenu(
                restaurante_id=restaurante.id,
                solicitado_por=usuario.id,
                archivo_url=f"importaciones/{restaurante.id}/{n}.pdf",
                archivo_tipo="application/pdf",
                creado_en=datetime.now(UTC) - timedelta(seconds=10 - n),
            )
            for n in range(2)
        ]
        s.add_all(filas)
        await s.commit()
    try:
        yield {"fabrica": fabrica, "restaurante": restaurante, "usuario": usuario, "filas": filas}
    finally:
        async with fabrica() as s:
            parametros = {"r": restaurante.id}
            async with borrado_fisico(s):
                for tabla in (
                    "importacion_menu",
                    "platillo",
                    "categoria_menu",
                    "operador_restaurante",
                ):
                    await s.execute(
                        text(f"DELETE FROM {tabla} WHERE restaurante_id = :r"), parametros
                    )
                await s.execute(text("DELETE FROM restaurante WHERE id = :r"), parametros)
                await s.execute(text("DELETE FROM usuario WHERE id = :u"), {"u": usuario.id})
            await s.commit()


@pytest.mark.ac("AC-25.1")
async def test_skip_locked_salta_la_fila_que_otro_procesador_tiene_tomada(
    real: dict[str, Any], tmp_path: Any
) -> None:
    fabrica = real["fabrica"]
    primera, segunda = real["filas"]
    almacen = AlmacenLocal(tmp_path / "a")
    async with fabrica() as otra:
        # La conexión A tiene la primera bloqueada y sin confirmar (a media toma).
        await otra.execute(
            text("SELECT id FROM importacion_menu WHERE id = :i FOR UPDATE"), {"i": primera.id}
        )
        tomada = await Procesador(fabrica, almacen).tomar()  # conexión B: no espera
        assert tomada is not None and tomada.id == segunda.id
        await otra.rollback()


@pytest.mark.ac("AC-25.1")
async def test_dos_procesadores_a_la_vez_no_procesan_la_misma_importacion(
    real: dict[str, Any], tmp_path: Any
) -> None:
    fabrica = real["fabrica"]
    almacen = AlmacenLocal(tmp_path / "a")
    for fila in real["filas"]:
        await almacen.guardar_privado(fila.archivo_url, PDF_LA_CEIBA, "application/pdf")
    llamadas: list[str] = []
    ambos_dentro = asyncio.Event()
    resultado = ResultadoImportacion.model_validate(_borrador_valido())

    def extractor(nombre: str) -> Any:
        async def extraer(datos: bytes, tipo: str, **_: Any) -> Extraccion:
            llamadas.append(nombre)
            if len(llamadas) == 2:
                ambos_dentro.set()
            await ambos_dentro.wait()  # los dos procesadores trabajan a la vez
            return Extraccion(resultado, "claude-opus-5-5", 1, 1, 1, 1)

        return extraer

    uno = Procesador(fabrica, almacen, extraer=extractor("uno"))
    dos = Procesador(fabrica, almacen, extraer=extractor("dos"))
    hechas = await asyncio.gather(uno.procesar_una(), dos.procesar_una())
    assert hechas == [True, True]
    assert sorted(llamadas) == ["dos", "uno"]
    async with fabrica() as s:
        filas = list(
            await s.scalars(
                select(ImportacionMenu).where(
                    ImportacionMenu.restaurante_id == real["restaurante"].id
                )
            )
        )
    assert {(f.estado, f.intentos) for f in filas} == {(EstadoImportacion.listo, 1)}
    assert await uno.ciclo() + await dos.ciclo() == 0


@pytest.mark.ac("AC-25.3")
async def test_dos_confirmaciones_a_la_vez_crean_un_solo_menu(real: dict[str, Any]) -> None:
    fabrica = real["fabrica"]
    restaurante = real["restaurante"]
    fila = real["filas"][0]
    async with fabrica() as s:
        await s.execute(
            text(
                "UPDATE importacion_menu SET estado = 'listo', resultado = '{}'::jsonb "
                "WHERE id = :i"
            ),
            {"i": fila.id},
        )
        await s.commit()
    revisado = ResultadoImportacion.model_validate(_borrador_valido())

    async def confirmar() -> Any:
        async with fabrica() as s:
            return await importaciones.confirmar(s, restaurante.id, fila.id, revisado)

    resultados = await asyncio.gather(confirmar(), confirmar(), return_exceptions=True)
    errores = [r for r in resultados if isinstance(r, ErrorCarta)]
    assert len(errores) == 1 and errores[0].http == 409
    assert errores[0].codigo == "IMPORTACION_YA_CONFIRMADA"
    async with fabrica() as s:
        cuantos = await s.scalar(
            select(func.count())
            .select_from(Platillo)
            .where(Platillo.restaurante_id == restaurante.id)
        )
    assert cuantos == 3


# ===========================================================================
# Revisión de la maestra (A1–A5, B1, B4, B6)
# ===========================================================================

RAIZ = Path(__file__).resolve().parents[2]

# Pico de memoria con `VmHWM` en un subproceso aislado (regla 20 de /pruebas).
MEDIR_PDF = """
import sys, threading
sys.path.insert(0, {raiz!r})
from app.services.importacion_menu import ArchivoNoValido, contar_paginas
datos = open(sys.argv[1], "rb").read()
motivos = []
def contar():
    try:
        contar_paginas(datos)
        motivos.append("ok")
    except ArchivoNoValido as error:
        motivos.append(error.motivo)
hilos = [threading.Thread(target=contar) for _ in range(4)]
for h in hilos: h.start()
for h in hilos: h.join()
print(",".join(motivos))
pico = [l for l in open("/proc/self/status") if l.startswith("VmHWM:")][0]
print(int(pico.split()[1]) // 1024)
"""


@pytest.mark.ac("AC-25.1")
async def test_un_pdf_con_xref_de_1_gib_es_422_y_no_se_lleva_la_memoria(
    cliente: AsyncClient,
    restaurante: Restaurante,
    cabecera_operador: dict[str, str],
    tmp_path: Path,
) -> None:
    """A1: 1 MB en disco que pypdf descomprimía a 1 GiB (480 MB con cuatro a la vez)."""
    hostil = pdf_con_xref_gigante()
    assert len(hostil) < 2 * MB
    respuesta = await _subir(cliente, restaurante, cabecera_operador, hostil)
    assert respuesta.status_code == 422, respuesta.text
    assert respuesta.json()["error"]["codigo"] == "ARCHIVO_NO_VALIDO"

    ruta = tmp_path / "xref.pdf"
    ruta.write_bytes(hostil)
    salida = subprocess.run(
        [sys.executable, "-I", "-c", MEDIR_PDF.format(raiz=str(RAIZ)), str(ruta)],
        capture_output=True,
        text=True,
        timeout=50,
        check=True,
    )
    motivos, pico = salida.stdout.strip().splitlines()[-2:]
    assert motivos == "contenido,contenido,contenido,contenido"
    assert int(pico) < 200, f"pico de {pico} MB"


@pytest.mark.ac("AC-25.1")
async def test_con_la_cola_de_pillow_y_pypdf_llena_es_503(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    cabecera_operador: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A1: el PDF también pasa por el semáforo de `assets` (antes iba directo a un hilo)."""
    monkeypatch.setattr(assets, "PLAZO_COLA_SEGUNDOS", 0.05)
    await assets._semaforo.acquire()
    try:
        respuesta = await _subir(cliente, restaurante, cabecera_operador)
    finally:
        assets._semaforo.release()
    assert respuesta.status_code == 503
    assert _error_de(respuesta) == (
        "SERVICIO_OCUPADO",
        "Hay muchas fotos en cola; inténtalo en un momento.",
    )
    assert respuesta.headers["retry-after"] == "5"
    assert await sesion.scalar(select(func.count()).select_from(ImportacionMenu)) == 0


@pytest.mark.ac("AC-25.1")
async def test_con_tres_en_curso_la_cuarta_es_409_sin_leer_el_cuerpo(
    cliente: AsyncClient,
    fabrica_importacion: Fabrica,
    restaurante: Restaurante,
    usuario: Usuario,
    cabecera_operador: dict[str, str],
) -> None:
    await fabrica_importacion(restaurante, usuario)
    await fabrica_importacion(restaurante, usuario)
    # Las terminadas no cuentan.
    await fabrica_importacion(restaurante, usuario, estado=EstadoImportacion.fallido, intentos=1)
    await _lista(fabrica_importacion, restaurante, usuario)
    cuerpo = Cuerpo([_multipart(PDF_LA_CEIBA)])
    ruta = f"{A}/restaurantes/{restaurante.id}/importaciones"
    cabeceras = {**cabecera_operador, "content-type": MULTIPART}
    estado, respuesta = await _crudo(ruta, cabeceras, cuerpo)
    assert estado == 202, respuesta  # dos en curso: cabe la tercera

    cuerpo = Cuerpo([_multipart(PDF_LA_CEIBA)])
    estado, respuesta = await _crudo(ruta, cabeceras, cuerpo)
    assert estado == 409
    assert respuesta["error"]["codigo"] == "IMPORTACION_EN_CURSO"
    assert respuesta["error"]["detalles"] == {"max_en_curso": 3}
    assert cuerpo.pedidos == 0


@pytest.mark.ac("AC-25.1")
async def test_dos_subidas_a_la_vez_con_dos_en_curso_una_entra_y_otra_409(
    real: dict[str, Any], tmp_path: Path
) -> None:
    """A1: el cupo se vuelve a contar con la fila del restaurante bloqueada."""
    fabrica = real["fabrica"]
    almacen = AlmacenLocal(tmp_path / "a")

    async def subir() -> Any:
        async with fabrica() as s:
            return await importaciones.crear_importacion(
                s, real["usuario"].id, real["restaurante"].id, PDF_LA_CEIBA, almacen
            )

    resultados = await asyncio.gather(subir(), subir(), return_exceptions=True)
    creadas = [r for r in resultados if isinstance(r, ImportacionMenu)]
    errores = [r for r in resultados if isinstance(r, ErrorCarta)]
    assert len(creadas) == 1 and len(errores) == 1, resultados
    assert (errores[0].http, errores[0].codigo) == (409, "IMPORTACION_EN_CURSO")


# --- T-4.72 · Ningún archivo se queda sin la fila que lo nombra ----------------------------


@pytest.fixture
def almacen_de(tmp_path: Path) -> AlmacenLocal:
    return AlmacenLocal(tmp_path / "subidas")


async def _subir_y_fallar(
    real: dict[str, Any], almacen: AlmacenLocal, s: AsyncSession, usuario_id: UUID | None = None
) -> tuple[Exception, list[str]]:
    """El error, y los archivos que quedaron. Exige que sí se haya guardado: si no, no prueba nada."""
    guardadas: list[str] = []
    guardar = almacen.guardar_privado

    async def anota(clave: str, datos: bytes, tipo_mime: str) -> None:
        await guardar(clave, datos, tipo_mime)
        assert almacen.ruta("privado", clave).is_file()
        guardadas.append(clave)

    with pytest.MonkeyPatch.context() as m:
        m.setattr(almacen, "guardar_privado", anota)
        with pytest.raises(Exception) as error:
            await importaciones.crear_importacion(
                s, usuario_id or real["usuario"].id, real["restaurante"].id, PDF_LA_CEIBA, almacen
            )
    assert len(guardadas) == 1
    return error.value, [clave for clave in guardadas if almacen.ruta("privado", clave).is_file()]


@pytest.mark.ac("AC-25.1")
async def test_con_el_restaurante_ocupado_el_archivo_no_se_queda(
    real: dict[str, Any], almacen_de: AlmacenLocal, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(importaciones, "PLAZO_CANDADO_CUOTA", "200ms")
    async with real["fabrica"]() as otra, real["fabrica"]() as s:
        await otra.execute(
            select(Restaurante.id).where(Restaurante.id == real["restaurante"].id).with_for_update()
        )
        error, quedan = await _subir_y_fallar(real, almacen_de, s)
    assert isinstance(error, ErrorCarta)
    assert (error.http, error.codigo, quedan) == (503, "SERVICIO_OCUPADO", [])


@pytest.mark.ac("AC-25.1")
async def test_con_el_restaurante_ocupado_la_subida_dice_cuanto_esperar(
    real: dict[str, Any], almacen_de: AlmacenLocal, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(importaciones, "PLAZO_CANDADO_CUOTA", "200ms")
    monkeypatch.setitem(
        app.dependency_overrides, obtener_verificador, lambda: VERIFICADOR_DE_PRUEBA
    )
    monkeypatch.setitem(app.dependency_overrides, obtener_almacen, lambda: almacen_de)
    cabecera = cabecera_de(real["usuario"].firebase_uid)
    async with await cliente_confirmado() as cliente, real["fabrica"]() as otra:
        await otra.execute(
            select(Restaurante.id).where(Restaurante.id == real["restaurante"].id).with_for_update()
        )
        respuesta = await _subir(cliente, real["restaurante"], cabecera)
        await otra.rollback()
    assert respuesta.status_code == 503, respuesta.text
    assert _error_de(respuesta)[0] == "SERVICIO_OCUPADO"
    assert respuesta.headers["retry-after"] == "5"


@pytest.mark.ac("AC-25.1")
async def test_si_el_restaurante_dejo_de_ser_suyo_el_archivo_no_se_queda(
    real: dict[str, Any], almacen_de: AlmacenLocal
) -> None:
    async with real["fabrica"]() as s:
        error, quedan = await _subir_y_fallar(real, almacen_de, s, usuario_id=uuid4())
    assert isinstance(error, ErrorCarta)
    assert (error.http, error.codigo, quedan) == (404, "RECURSO_NO_ENCONTRADO", [])


@pytest.mark.ac("AC-25.1")
async def test_si_la_base_se_cae_despues_de_guardarlo_el_archivo_no_se_queda(
    real: dict[str, Any], almacen_de: AlmacenLocal, monkeypatch: pytest.MonkeyPatch
) -> None:
    """La conexión se corta de verdad, a mitad de la petición."""
    contar = importaciones.exigir_cupo

    async def se_cae(s: AsyncSession, rid: UUID) -> None:
        pid = await s.scalar(select(func.pg_backend_pid()))
        async with real["fabrica"]() as otra:
            await otra.execute(select(func.pg_terminate_backend(pid)))
        await contar(s, rid)

    monkeypatch.setattr(importaciones, "exigir_cupo", se_cae)
    async with real["fabrica"]() as s:
        error, quedan = await _subir_y_fallar(real, almacen_de, s)
    assert isinstance(error, DBAPIError) and quedan == []


@pytest.mark.ac("AC-25.1")
async def test_si_la_base_no_acepta_la_fila_el_archivo_no_se_queda(
    real: dict[str, Any], almacen_de: AlmacenLocal, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def con_paginas_de_mas(datos: bytes) -> importaciones.ArchivoPreparado:
        return importaciones.ArchivoPreparado(datos, "application/pdf", 40_000)  # no cabe

    monkeypatch.setattr(importaciones, "_preparar_en_cola", con_paginas_de_mas)
    async with real["fabrica"]() as s:
        error, quedan = await _subir_y_fallar(real, almacen_de, s)
    assert isinstance(error, DBAPIError) and quedan == []


@pytest.mark.ac("AC-25.1")
async def test_si_no_se_sabe_si_confirmo_el_archivo_se_queda(
    real: dict[str, Any], almacen_de: AlmacenLocal, monkeypatch: pytest.MonkeyPatch
) -> None:
    """La base confirmó y la respuesta no llegó: borrarlo dejaría una fila que nombra lo que no hay."""
    async with real["fabrica"]() as s:
        confirmar = s.commit

        async def se_pierde_la_respuesta() -> None:
            await confirmar()
            raise OperationalError("COMMIT", {}, Exception("connection was closed"))

        monkeypatch.setattr(s, "commit", se_pierde_la_respuesta)
        error, quedan = await _subir_y_fallar(real, almacen_de, s)
    assert isinstance(error, OperationalError) and len(quedan) == 1
    async with real["fabrica"]() as s:
        assert quedan[0] in set(await s.scalars(select(ImportacionMenu.archivo_url)))


# --- A2 · Cuerpo de confirmar -------------------------------------------------------------


async def _crudo_json(ruta: str, cabeceras: dict[str, str], cuerpo: Cuerpo) -> Any:
    return await _crudo(ruta, {**cabeceras, "content-type": "application/json"}, cuerpo)


@pytest.mark.ac("AC-25.3")
async def test_confirmar_con_content_length_de_mas_es_413_sin_leer(
    cliente: AsyncClient,
    fabrica_importacion: Fabrica,
    restaurante: Restaurante,
    usuario: Usuario,
    cabecera_operador: dict[str, str],
) -> None:
    importacion = await _lista(fabrica_importacion, restaurante, usuario)
    cuerpo = Cuerpo([b"x" * MB] * 3)
    estado, respuesta = await _crudo_json(
        _ruta(restaurante, importacion.id, "confirmar"),
        {**cabecera_operador, "content-length": str(2 * MB + 1)},
        cuerpo,
    )
    assert estado == 413
    assert respuesta["error"]["codigo"] == "ARCHIVO_EXCEDE_LIMITE"
    assert cuerpo.pedidos == 0


@pytest.mark.ac("AC-25.3")
async def test_confirmar_sin_content_length_se_corta_al_pasar_de_2_mb(
    cliente: AsyncClient,
    fabrica_importacion: Fabrica,
    restaurante: Restaurante,
    usuario: Usuario,
    cabecera_operador: dict[str, str],
) -> None:
    importacion = await _lista(fabrica_importacion, restaurante, usuario)
    cuerpo = Cuerpo([b"x" * MB] * 10)
    estado, _ = await _crudo_json(
        _ruta(restaurante, importacion.id, "confirmar"), cabecera_operador, cuerpo
    )
    assert estado == 413
    assert cuerpo.pedidos == 3  # 1 MB, 2 MB, y el tercero pasa del tope


@pytest.mark.ac("AC-25.3")
async def test_un_aviso_enorme_es_422_sin_recorrerlo(
    cliente: AsyncClient,
    fabrica_importacion: Fabrica,
    restaurante: Restaurante,
    usuario: Usuario,
    cabecera_operador: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Se rechaza por su largo, antes de limpiarlo carácter por carácter, y la respuesta no lo devuelve."""
    importacion = await _lista(fabrica_importacion, restaurante, usuario)
    borrador = _borrador_valido() | {"avisos": ["x" * int(1.9 * MB)]}
    mirados = 0
    es_invisible = textos.es_invisible

    def contar(caracter: str) -> bool:
        nonlocal mirados
        mirados += 1
        return es_invisible(caracter)

    monkeypatch.setattr(textos, "es_invisible", contar)
    respuesta = await cliente.post(
        _ruta(restaurante, importacion.id, "confirmar"), json=borrador, headers=cabecera_operador
    )
    assert respuesta.status_code == 422
    assert 0 < mirados < 1000, "sólo los textos de verdad del borrador"
    assert len(respuesta.content) < 2000
    (error,) = respuesta.json()["error"]["detalles"]["errores"]
    assert (error["campo"], error["tipo"]) == ("body.avisos.0", "string_too_long")


def test_el_tope_total_se_cuenta_antes_de_validar_cada_platillo() -> None:
    def borrador(platillos: int) -> dict[str, Any]:
        por_categoria = [143] * 7 if platillos == 1001 else [100] * 10
        return {
            "categorias": [
                {
                    "nombre": f"C{n}",
                    "orden": n,
                    # Platillos inválidos a propósito: si se validaran, el error sería otro.
                    "platillos": [{"nombre": ""}] * cuantos,
                }
                for n, cuantos in enumerate(por_categoria)
            ]
        }

    with pytest.raises(ValidationError) as error:
        ResultadoImportacion.model_validate(borrador(1001))
    (detalle,) = error.value.errors()
    assert detalle["type"] == "demasiados_platillos"
    assert detalle["msg"] == "Caben hasta 1000 platillos; reduce la carta a 1000 platillos."
    # 1000 justos no llegan al tope: fallan los platillos, no el total.
    with pytest.raises(ValidationError) as error:
        ResultadoImportacion.model_validate(borrador(1000))
    assert {d["type"] for d in error.value.errors()} != {"demasiados_platillos"}


# --- A4 · El procesador no muere en silencio y /ready lo dice ---------------------------


@pytest.mark.ac("AC-25.4")
async def test_una_cancelacion_espuria_no_mata_el_bucle(
    fabrica_sesion: async_sessionmaker[AsyncSession],
    almacen: AlmacenLocal,
    caplog: pytest.LogCaptureFixture,
) -> None:
    trabajador = Procesador(fabrica_sesion, almacen)
    llamadas: list[int] = []
    segunda = asyncio.Event()

    async def tomar() -> None:
        llamadas.append(1)
        if len(llamadas) == 1:
            trabajador.despertar()  # para no esperar los 10 s del intervalo
            raise asyncio.CancelledError  # un futuro interno cancelado, no la tarea
        segunda.set()
        return None

    trabajador.tomar = tomar  # type: ignore[assignment,method-assign]
    tarea = trabajador.iniciar()
    async with asyncio.timeout(2):
        await segunda.wait()
    assert not tarea.done()
    assert "cancelación espuria" in caplog.text
    await trabajador.detener()
    assert tarea.done()


@pytest.mark.ac("AC-25.4")
async def test_la_tarea_que_muere_sin_apagado_se_relanza(
    fabrica_sesion: async_sessionmaker[AsyncSession],
    almacen: AlmacenLocal,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setattr(procesador, "PAUSA_REINICIO_SEGUNDOS", 0.0)
    trabajador = Procesador(fabrica_sesion, almacen)
    arranques: list[int] = []
    arranco, relanzada = asyncio.Event(), asyncio.Event()

    async def correr() -> None:
        arranques.append(1)
        (arranco if len(arranques) == 1 else relanzada).set()
        await asyncio.Event().wait()

    trabajador.correr = correr  # type: ignore[method-assign]
    primera = trabajador.iniciar()
    await arranco.wait()
    primera.cancel()  # alguien la cancela sin que sea el apagado
    await relanzada.wait()
    assert "se relanza" in caplog.text
    assert trabajador._tarea is not None and trabajador._tarea is not primera
    await trabajador.detener()
    assert arranques == [1, 1]


def test_el_intervalo_y_el_latido_son_los_del_brief() -> None:
    assert procesador.INTERVALO_SEGUNDOS == 10.0
    assert procesador.LATIDO_MAXIMO_SEGUNDOS == 30.0
    assert procesador.PAUSA_REINICIO_SEGUNDOS == 5.0


@pytest.mark.ac("AC-25.4")
async def test_ready_dice_si_el_procesador_esta_detenido(
    cliente: AsyncClient,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    almacen: AlmacenLocal,
) -> None:
    trabajador = Procesador(fabrica_sesion, almacen)
    procesador.instalar(trabajador)
    try:
        trabajador._latido -= 31  # el bucle no da señales hace 31 s
        detenido = await cliente.get("/ready")
        assert detenido.status_code == 503
        assert detenido.json()["error"]["codigo"] == "PROCESADOR_DETENIDO"

        trabajador._corrida_desde = trabajador._latido  # una corrida larga en marcha: vivo
        assert (await cliente.get("/ready")).status_code == 200
        trabajador._corrida_desde = None

        await trabajador.ciclo()
        vivo = await cliente.get("/ready")
        assert vivo.status_code == 200
        assert vivo.json() == {"db": "ok", "procesador": {"ultimo_ciclo_hace_s": 0}}
    finally:
        procesador.instalar(None)
    sin_procesador = await cliente.get("/ready")
    assert sin_procesador.json() == {"db": "ok"}


@pytest.mark.ac("AC-25.1")
async def test_un_aviso_durante_el_ciclo_no_se_pierde(
    fabrica_sesion: async_sessionmaker[AsyncSession], almacen: AlmacenLocal
) -> None:
    """B5: antes el aviso se limpiaba después del ciclo y una subida a media corrida
    esperaba los 10 s."""
    trabajador = Procesador(fabrica_sesion, almacen)
    ciclos: list[int] = []
    segundo = asyncio.Event()

    async def ciclo() -> int:
        ciclos.append(1)
        if len(ciclos) == 1:
            trabajador.despertar()  # llega una subida mientras el ciclo trabaja
        else:
            segundo.set()
        return 0

    trabajador.ciclo = ciclo  # type: ignore[method-assign]
    trabajador.iniciar()
    async with asyncio.timeout(2):  # no espera los 10 s del intervalo
        await segundo.wait()
    await trabajador.detener()


# --- A5 · Pruebas que dejaban pasar mutaciones --------------------------------------------


@pytest.mark.ac("AC-25.3")
async def test_una_categoria_de_otro_restaurante_con_el_mismo_nombre_no_se_reutiliza(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_restaurante: Fabrica,
    fabrica_categoria: Fabrica,
    fabrica_importacion: Fabrica,
    restaurante: Restaurante,
    usuario: Usuario,
    cabecera_operador: dict[str, str],
) -> None:
    otro = await fabrica_restaurante()
    ajena = await fabrica_categoria(otro, nombre="Tacos", orden=1)
    importacion = await _lista(fabrica_importacion, restaurante, usuario)
    respuesta = await cliente.post(
        _ruta(restaurante, importacion.id, "confirmar"),
        json=_borrador_valido(),
        headers=cabecera_operador,
    )
    assert respuesta.status_code == 200, respuesta.text
    propios = await _platillos(sesion, restaurante)
    assert len(propios) == 3
    assert ajena.id not in {p.categoria_id for p in propios}
    cruzados = await sesion.scalar(
        select(func.count()).select_from(Platillo).where(Platillo.categoria_id == ajena.id)
    )
    assert cruzados == 0


@pytest.mark.ac("AC-25.1", "AC-25.4")
async def test_subir_y_reintentar_despiertan_al_procesador(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    almacen: AlmacenLocal,
    restaurante: Restaurante,
    cabecera_operador: dict[str, str],
) -> None:
    trabajador = Procesador(fabrica_sesion, almacen)
    procesador.instalar(trabajador)
    try:
        assert not trabajador._aviso.is_set()
        subida = await _subir(cliente, restaurante, cabecera_operador)
        assert subida.status_code == 202
        assert trabajador._aviso.is_set()

        trabajador._aviso.clear()
        await sesion.execute(
            text("UPDATE importacion_menu SET estado = 'fallido', intentos = 1 WHERE id = :i"),
            {"i": UUID(subida.json()["id"])},
        )
        await sesion.commit()
        otra = await cliente.post(
            _ruta(restaurante, subida.json()["id"], "reintentar"), headers=cabecera_operador
        )
        assert otra.status_code == 202
        assert trabajador._aviso.is_set()
    finally:
        procesador.instalar(None)


@pytest.mark.ac("AC-25.1")
async def test_20_mb_exactos_entran_y_un_byte_mas_es_413(
    cliente: AsyncClient,
    restaurante: Restaurante,
    cabecera_operador: dict[str, str],
) -> None:
    justo = pdf_de_tamano(20 * MB)
    entra = await _subir(cliente, restaurante, cabecera_operador, justo)
    assert entra.status_code == 202, entra.text
    sobra = await _subir(cliente, restaurante, cabecera_operador, justo + b"\n")
    assert sobra.status_code == 413
    assert sobra.json()["error"]["detalles"] == {"max_bytes": 20 * MB}


@pytest.mark.ac("AC-25.1")
async def test_una_foto_llega_al_modelo_como_bloque_image_jpeg(
    cliente: AsyncClient,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    almacen: AlmacenLocal,
    restaurante: Restaurante,
    cabecera_operador: dict[str, str],
) -> None:
    subida = await _subir(
        cliente, restaurante, cabecera_operador, img.jpeg(800, 600), "c.jpg", "image/jpeg"
    )
    assert subida.status_code == 202
    api = ApiFalsa(ok(grabada("la-ceiba")))
    assert await _procesador(fabrica_sesion, almacen, api).ciclo() == 1
    (bloque, _) = api.peticiones[0]["messages"][0]["content"]
    assert bloque["type"] == "image"
    assert bloque["source"]["media_type"] == "image/jpeg"
    estado = await cliente.get(_ruta(restaurante, subida.json()["id"]), headers=cabecera_operador)
    assert estado.json()["estado"] == "listo"


@pytest.mark.ac("AC-25.1")
async def test_un_png_transparente_grande_queda_sobre_blanco(
    cliente: AsyncClient,
    sesion: AsyncSession,
    almacen: AlmacenLocal,
    restaurante: Restaurante,
    cabecera_operador: dict[str, str],
) -> None:
    salida = io.BytesIO()
    Image.new("RGBA", (3000, 2000), (0, 0, 0, 0)).save(salida, "PNG")
    subida = await _subir(
        cliente, restaurante, cabecera_operador, salida.getvalue(), "c.png", "image/png"
    )
    assert subida.status_code == 202, subida.text
    fila = await sesion.get(ImportacionMenu, UUID(subida.json()["id"]))
    assert fila is not None
    with Image.open(io.BytesIO((almacen.raiz / "privado" / fila.archivo_url).read_bytes())) as i:
        assert i.mode == "RGB"
        r, g, b = i.getpixel((10, 10))  # type: ignore[misc]
        assert min(r, g, b) >= 250  # blanco (JPEG puede mover un punto)


@pytest.mark.ac("AC-25.1")
async def test_la_cola_es_fifo(
    fabrica_sesion: async_sessionmaker[AsyncSession],
    fabrica_importacion: Fabrica,
    almacen: AlmacenLocal,
    restaurante: Restaurante,
    usuario: Usuario,
) -> None:
    ahora = datetime.now(UTC)
    nueva = await fabrica_importacion(restaurante, usuario, creado_en=ahora)
    vieja = await fabrica_importacion(restaurante, usuario, creado_en=ahora - timedelta(minutes=1))
    trabajador = Procesador(fabrica_sesion, almacen)
    primera, segunda = await trabajador.tomar(), await trabajador.tomar()
    assert primera is not None and segunda is not None
    assert (primera.id, segunda.id) == (vieja.id, nueva.id)


def test_la_descripcion_con_variantes_se_recorta_a_1000() -> None:
    platillo = PlatilloImportado.model_validate(
        {
            "nombre": "Agua",
            "descripcion": "d" * 990,
            "precio": 30,
            "precio_confianza": "alta",
            "variantes": [{"nombre": "Grande", "precio": 50}],
        }
    )
    texto = importaciones.descripcion_con_variantes(platillo)
    assert texto is not None
    assert len(texto) == 1000
    assert texto.endswith("…")


@pytest.mark.ac("AC-25.1")
async def test_si_le_quitan_el_restaurante_mientras_sube_es_404_sin_fila(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    operador: OperadorRestaurante,
    cabecera_operador: dict[str, str],
) -> None:
    class CuerpoQueRevoca(Cuerpo):
        async def __call__(self) -> dict[str, Any]:
            if self.pedidos == 0:
                async with borrado_fisico(sesion):
                    await sesion.execute(
                        text("DELETE FROM operador_restaurante WHERE id = :o"), {"o": operador.id}
                    )
                await sesion.commit()
            return await super().__call__()

    estado, respuesta = await _crudo(
        f"{A}/restaurantes/{restaurante.id}/importaciones",
        {**cabecera_operador, "content-type": MULTIPART},
        CuerpoQueRevoca([_multipart(PDF_LA_CEIBA)]),
    )
    assert estado == 404, respuesta
    assert await sesion.scalar(select(func.count()).select_from(ImportacionMenu)) == 0


@pytest.mark.ac("AC-25.4")
async def test_una_corrida_que_pasa_su_plazo_queda_fallido(
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    fabrica_importacion: Fabrica,
    almacen: AlmacenLocal,
    restaurante: Restaurante,
    usuario: Usuario,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    importacion = await fabrica_importacion(restaurante, usuario)
    await almacen.guardar_privado(importacion.archivo_url, PDF_LA_CEIBA, "application/pdf")
    monkeypatch.setattr(procesador, "PLAZO_CORRIDA_SEGUNDOS", 0.05)

    async def extraer(datos: bytes, tipo: str, **_: Any) -> Extraccion:
        await asyncio.Event().wait()  # la API nunca contesta
        raise AssertionError("inalcanzable")

    assert await Procesador(fabrica_sesion, almacen, extraer=extraer).ciclo() == 1
    await sesion.refresh(importacion)
    assert importacion.estado is EstadoImportacion.fallido
    assert importacion.intentos == 1


@pytest.mark.ac("AC-25.3")
async def test_un_fallo_a_media_confirmacion_no_deja_nada(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_importacion: Fabrica,
    restaurante: Restaurante,
    usuario: Usuario,
    cabecera_operador: dict[str, str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    original = importaciones.descripcion_con_variantes
    llamadas: list[int] = []

    def falla_en_el_segundo(platillo: Any) -> str | None:
        llamadas.append(1)
        if len(llamadas) == 2:
            raise RuntimeError("se cayó a media transacción")
        return original(platillo)

    monkeypatch.setattr(importaciones, "descripcion_con_variantes", falla_en_el_segundo)
    importacion = await _lista(fabrica_importacion, restaurante, usuario)
    respuesta = await cliente.post(
        _ruta(restaurante, importacion.id, "confirmar"),
        json=_borrador_valido(),
        headers=cabecera_operador,
    )
    assert respuesta.status_code == 500
    assert await _platillos(sesion, restaurante) == []
    assert await sesion.scalar(select(func.count()).select_from(CategoriaMenu)) == 0
    await sesion.refresh(importacion)
    assert importacion.estado is EstadoImportacion.listo


@pytest.mark.ac("AC-25.4")
async def test_dos_reintentos_a_la_vez_uno_202_y_otro_409(real: dict[str, Any]) -> None:
    fabrica = real["fabrica"]
    fila = real["filas"][0]
    async with fabrica() as s:
        await s.execute(
            text("UPDATE importacion_menu SET estado = 'fallido', intentos = 1 WHERE id = :i"),
            {"i": fila.id},
        )
        await s.commit()

    async def reintentar() -> Any:
        async with fabrica() as s:
            return await importaciones.reintentar(s, real["restaurante"].id, fila.id)

    resultados = await asyncio.gather(reintentar(), reintentar(), return_exceptions=True)
    errores = [r for r in resultados if isinstance(r, ErrorCarta)]
    assert len(errores) == 1, resultados
    assert (errores[0].http, errores[0].codigo) == (409, "IMPORTACION_NO_REINTENTABLE")


@pytest.mark.ac("AC-25.3")
async def test_dos_confirmaciones_de_importaciones_distintas_no_chocan(
    real: dict[str, Any],
) -> None:
    """B1: misma categoría nueva y `orden` consecutivos con dos confirmaciones a la vez."""
    fabrica = real["fabrica"]
    restaurante = real["restaurante"]
    async with fabrica() as s:
        await s.execute(
            text(
                "UPDATE importacion_menu SET estado = 'listo', resultado = '{}'::jsonb "
                "WHERE restaurante_id = :r"
            ),
            {"r": restaurante.id},
        )
        await s.commit()
    una = ResultadoImportacion.model_validate(_borrador_valido())
    otra = ResultadoImportacion.model_validate(
        {
            "categorias": [
                {
                    "nombre": "Tacos",
                    "orden": 1,
                    "platillos": [
                        {"nombre": "Campechano", "precio": 30, "precio_confianza": "alta"}
                    ],
                },
                {
                    "nombre": "Postres",
                    "orden": 2,
                    "platillos": [{"nombre": "Flan", "precio": 50, "precio_confianza": "alta"}],
                },
            ]
        }
    )

    async def confirmar(fila: ImportacionMenu, revisado: ResultadoImportacion) -> Any:
        async with fabrica() as s:
            return await importaciones.confirmar(s, restaurante.id, fila.id, revisado)

    resultados = await asyncio.gather(
        confirmar(real["filas"][0], una), confirmar(real["filas"][1], otra), return_exceptions=True
    )
    assert all(isinstance(r, ImportacionMenu) for r in resultados), resultados
    async with fabrica() as s:
        categorias = list(
            await s.scalars(
                select(CategoriaMenu)
                .where(CategoriaMenu.restaurante_id == restaurante.id)
                .order_by(CategoriaMenu.orden)
            )
        )
        tacos = next(c for c in categorias if c.nombre == "Tacos")
        en_tacos = await s.scalar(
            select(func.count()).select_from(Platillo).where(Platillo.categoria_id == tacos.id)
        )
    assert sorted(c.nombre for c in categorias) == ["Bebidas", "Postres", "Tacos"]
    assert [c.orden for c in categorias] == [1, 2, 3]
    assert en_tacos == 3


# --- B4 · Lo que no es culpa del archivo no gasta corridas ---------------------------------


@pytest.mark.ac("AC-25.4")
@pytest.mark.parametrize(
    ("respuesta", "con_archivo", "intentos"),
    [
        (error_api(401, "authentication_error"), True, 0),
        (error_api(529, "overloaded_error"), True, 0),
        (None, False, 0),  # el almacén no tiene el archivo
        (error_api(400, "invalid_request_error"), True, 1),  # rechazo: sí cuenta
    ],
    ids=["llave", "api-caida", "sin-archivo", "rechazo"],
)
async def test_una_falla_ajena_al_archivo_no_cuenta_como_corrida(
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    fabrica_importacion: Fabrica,
    almacen: AlmacenLocal,
    restaurante: Restaurante,
    usuario: Usuario,
    respuesta: Any,
    con_archivo: bool,
    intentos: int,
) -> None:
    importacion = await fabrica_importacion(restaurante, usuario)
    if con_archivo:
        await almacen.guardar_privado(importacion.archivo_url, PDF_LA_CEIBA, "application/pdf")
    pasos = [respuesta] * 3 if respuesta is not None else []
    await _procesador(fabrica_sesion, almacen, ApiFalsa(*pasos)).ciclo()
    await sesion.refresh(importacion)
    assert importacion.estado is EstadoImportacion.fallido
    assert importacion.intentos == intentos


# --- B6 · Leer del bucket privado tiene tope ----------------------------------------------


async def test_leer_privado_no_lee_mas_del_tope(almacen: AlmacenLocal) -> None:
    await almacen.guardar_privado("importaciones/x/a.pdf", b"x" * 11, "application/pdf")
    assert await almacen.leer_privado("importaciones/x/a.pdf", 11) == b"x" * 11
    with pytest.raises(ErrorAlmacen):
        await almacen.leer_privado("importaciones/x/a.pdf", 10)


# ===========================================================================
# T-4.84 · los «No lo lleva» dados en la revisión (Spec 009, regla 8)
# ===========================================================================


def _respuesta(categoria: int, platillo: int, alergeno: str, trozo: str) -> dict[str, Any]:
    return {"categoria": categoria, "platillo": platillo, "alergeno": alergeno, "trozo": trozo}


def _carta_con_variante() -> dict[str, Any]:
    """Las categorías llegan al revés de su `orden`, con un platillo distinto en cada lugar."""

    def platillo(nombre: str, **mas: Any) -> dict[str, Any]:
        return {"nombre": nombre, "precio": 85, "precio_confianza": "alta", **mas}

    return {
        "categorias": [
            {
                "nombre": "Tortas",
                "orden": 2,
                "platillos": [
                    platillo("Torta de jamón"),
                    platillo("Torta de la casa", variantes=[{"nombre": "Camarón", "precio": 65}]),
                ],
            },
            {
                "nombre": "Entradas",
                "orden": 1,
                "platillos": [
                    platillo("Guacamole"),
                    platillo("Esquites", descripcion="Con mayonesa vegana"),
                ],
            },
        ]
    }


@pytest.mark.ac("AC-25.3")
@pytest.mark.parametrize("donde", ["categoria", "platillo", "variante"])
async def test_un_nombre_con_un_tabulador_es_422_y_como_lo_manda_el_panel_se_publica(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_importacion: Fabrica,
    restaurante: Restaurante,
    usuario: Usuario,
    cabecera_operador: dict[str, str],
    donde: str,
) -> None:
    """Aquí los nombres son estrictos: el panel los limpia antes (`nombreGuardado`; los mismos casos, en
    `textosDePrueba.json`)."""
    importacion = await _lista(fabrica_importacion, restaurante, usuario)

    async def confirmar(nombre: str) -> Any:
        carta = _carta_con_variante()
        torta = carta["categorias"][0]["platillos"][1]
        {
            "categoria": carta["categorias"][0],
            "platillo": torta,
            "variante": torta["variantes"][0],
        }[donde]["nombre"] = nombre
        ruta = _ruta(restaurante, importacion.id, "confirmar")
        return await cliente.post(ruta, json=carta, headers=cabecera_operador)

    assert (await confirmar("chile ancho\tcomino")).status_code == 422
    assert await _platillos(sesion, restaurante) == []
    assert (await confirmar("chile ancho comino")).status_code == 200
    assert len(await _platillos(sesion, restaurante)) == 4


@pytest.mark.ac("AC-47.6", "AC-47.8")
async def test_los_no_lo_lleva_de_la_revision_llegan_a_su_platillo_y_no_al_borrador(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_importacion: Fabrica,
    restaurante: Restaurante,
    usuario: Usuario,
    cabecera_operador: dict[str, str],
) -> None:
    """Cada una dice su platillo por el lugar que ocupa en el cuerpo, que aquí no es el orden en que se
    publica: casadas después de ordenar, la de la mayonesa caería en la torta y callaría el camarón."""
    importacion = await _lista(fabrica_importacion, restaurante, usuario)
    carta = _carta_con_variante()
    respuesta = await cliente.post(
        _ruta(restaurante, importacion.id, "confirmar"),
        json={
            **carta,
            "no_lo_lleva": [
                _respuesta(1, 1, "huevo", "Con mayonesa vegana"),
                _respuesta(0, 1, "mariscos", "Camarón"),
                _respuesta(0, 1, "mariscos", "Camarón"),  # repetida, una vez
            ],
        },
        headers=cabecera_operador,
    )
    assert respuesta.status_code == 200, respuesta.text
    publicados = {p.nombre: p for p in await _platillos(sesion, restaurante)}
    assert {n: p.no_lo_lleva for n, p in publicados.items()} == {
        "Guacamole": [],
        "Esquites": [{"alergeno": "huevo", "trozo": "Con mayonesa vegana"}],
        "Torta de jamón": [],
        "Torta de la casa": [{"alergeno": "mariscos", "trozo": "Camarón"}],
    }
    # La variante se publica con su precio dentro de la descripción; que ese trozo siga contestado lo
    # vigila `loEscrito.test.ts`, con este mismo texto.
    assert publicados["Torta de la casa"].descripcion == "Camarón $65"

    # El borrador guardado es el de siempre: la versión anterior lo tiene que poder abrir.
    await sesion.refresh(importacion)
    assert importacion.resultado is not None
    assert set(importacion.resultado) == {"moneda", "categorias", "avisos"}
    assert "no_lo_lleva" not in str(importacion.resultado) + respuesta.text


@pytest.mark.ac("AC-47.6")
@pytest.mark.parametrize(
    ("respuesta", "campo"),
    [
        (_respuesta(2, 0, "huevo", "x"), "body.no_lo_lleva.1"),
        (_respuesta(1, 2, "huevo", "x"), "body.no_lo_lleva.1"),
        (_respuesta(-1, 0, "huevo", "x"), "body.no_lo_lleva.1.categoria"),
        (_respuesta(0, -1, "huevo", "x"), "body.no_lo_lleva.1.platillo"),
        ({**_respuesta(0, 0, "huevo", "x"), "platillo": "0"}, "body.no_lo_lleva.1.platillo"),
        ({"alergeno": "huevo", "trozo": "x"}, "body.no_lo_lleva.1.categoria"),
        (_respuesta(0, 0, "huevo", ""), "body.no_lo_lleva.1.trozo"),
    ],
    ids=[
        "otra-categoria",
        "otro-platillo",
        "categoria-negativa",
        "platillo-negativo",
        "texto",
        "sin-lugar",
        "sin-trozo",
    ],
)
async def test_una_respuesta_que_no_casa_es_422_y_no_confirma_nada(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_importacion: Fabrica,
    restaurante: Restaurante,
    usuario: Usuario,
    cabecera_operador: dict[str, str],
    respuesta: dict[str, Any],
    campo: str,
) -> None:
    importacion = await _lista(fabrica_importacion, restaurante, usuario)
    buena = _respuesta(1, 1, "huevo", "Con mayonesa vegana")
    contestado = await cliente.post(
        _ruta(restaurante, importacion.id, "confirmar"),
        json={**_carta_con_variante(), "no_lo_lleva": [buena, respuesta]},
        headers=cabecera_operador,
    )
    assert contestado.status_code == 422, contestado.text
    assert campo in [e["campo"] for e in contestado.json()["error"]["detalles"]["errores"]]
    assert await _platillos(sesion, restaurante) == []
    await sesion.refresh(importacion)
    assert importacion.estado is EstadoImportacion.listo


@pytest.mark.ac("AC-47.6")
async def test_un_platillo_no_guarda_mas_respuestas_de_las_que_el_panel_podria_volver_a_mandar(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_importacion: Fabrica,
    restaurante: Restaurante,
    usuario: Usuario,
    cabecera_operador: dict[str, str],
) -> None:
    """Caben 300, repetidas aparte; con 301 no se confirma nada."""
    importacion = await _lista(fabrica_importacion, restaurante, usuario)
    ruta = _ruta(restaurante, importacion.id, "confirmar")
    todas = [_respuesta(0, 0, "gluten", f"pan {n}") for n in range(301)]
    cuerpo = {**_carta_con_variante(), "no_lo_lleva": todas}
    respuesta = await cliente.post(ruta, json=cuerpo, headers=cabecera_operador)
    assert respuesta.status_code == 422, respuesta.text
    (error,) = respuesta.json()["error"]["detalles"]["errores"]
    assert (error["campo"], error["tipo"]) == ("body.no_lo_lleva.300", "demasiadas_respuestas")
    assert await _platillos(sesion, restaurante) == []

    cuerpo["no_lo_lleva"] = [*todas[:300], todas[0]]
    respuesta = await cliente.post(ruta, json=cuerpo, headers=cabecera_operador)
    assert respuesta.status_code == 200, respuesta.text
    assert sorted(len(p.no_lo_lleva) for p in await _platillos(sesion, restaurante))[-1] == 300


@pytest.mark.ac("AC-47.8")
def test_lo_que_se_le_pide_al_modelo_no_conoce_las_respuestas() -> None:
    """La lectura del PDF no cambia: el esquema que recibe el modelo es el del borrador."""
    assert "no_lo_lleva" not in str(ResultadoImportacion.model_json_schema())


# ===========================================================================
# T-4.85 · lo que el modelo supone que lleva cada platillo (Spec 009, parte 2)
# ===========================================================================

SOLO_EN_LAS_PROPUESTAS = "nada de cacahuate, cocina certificada"
# Milanesa de res (1, 6), guacamole (0, 0) y mole (1, 0) de La Ceiba, por su número corrido.
PROPUESTO = con_cosas((11, ["huevo", "pan"]), (0, []), (5, ["almendra", SOLO_EN_LAS_PROPUESTAS]))
ESPERADO = [
    {"categoria": 1, "platillo": 6, "cosas": ["huevo", "pan"]},
    {"categoria": 1, "platillo": 0, "cosas": ["almendra", SOLO_EN_LAS_PROPUESTAS]},
]


@pytest.fixture
async def subida(
    fabrica_importacion: Fabrica,
    almacen: AlmacenLocal,
    restaurante: Restaurante,
    usuario: Usuario,
) -> ImportacionMenu:
    """La carta de La Ceiba en la cola, con su archivo guardado."""
    importacion: ImportacionMenu = await fabrica_importacion(restaurante, usuario)
    await almacen.guardar_privado(importacion.archivo_url, PDF_LA_CEIBA, "application/pdf")
    return importacion


async def _ver(
    cliente: AsyncClient, restaurante: Restaurante, importacion_id: Any, cabecera: dict[str, str]
) -> dict[str, Any]:
    respuesta = await cliente.get(_ruta(restaurante, importacion_id), headers=cabecera)
    assert respuesta.status_code == 200, respuesta.text
    cuerpo: dict[str, Any] = respuesta.json()
    return cuerpo


def _cuantos(borrador: dict[str, Any] | None) -> int:
    assert borrador is not None
    return sum(len(c["platillos"]) for c in borrador["categorias"])


async def _columna(sesion: AsyncSession, importacion_id: Any) -> Any:
    """Como está en la base: nula de verdad es `None`; un `null` de JSON sería el texto «null»."""
    return await sesion.scalar(
        text("SELECT propuestas::text FROM importacion_menu WHERE id = :i"), {"i": importacion_id}
    )


@pytest.mark.ac("AC-47.16", "AC-47.24")
async def test_las_propuestas_llegan_al_panel_aparte_del_borrador(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    almacen: AlmacenLocal,
    restaurante: Restaurante,
    subida: ImportacionMenu,
    cabecera_operador: dict[str, str],
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level("INFO")
    api = ApiFalsa(ok(grabada("la-ceiba")), ok(PROPUESTO))
    await _procesador(fabrica_sesion, almacen, api).ciclo()

    vista = await _ver(cliente, restaurante, subida.id, cabecera_operador)
    assert (vista["estado"], vista["error_mensaje"]) == ("listo", None)
    assert vista["propuestas"] == ESPERADO
    assert _cuantos(vista["resultado"]) == 20
    await sesion.refresh(subida)
    # El borrador es, letra por letra, el que saldría sin ellas.
    leido = json.loads(grabada("la-ceiba")["content"][-1]["text"])
    assert subida.resultado == ResultadoImportacion.model_validate(leido).model_dump(mode="json")
    assert SOLO_EN_LAS_PROPUESTAS not in json.dumps(subida.resultado, ensure_ascii=False)
    # Los tokens se suman a los de la lectura (4210 y 3380); el modelo y las páginas son los de ella.
    assert (subida.tokens_entrada, subida.tokens_salida) == (4210 + 900, 3380 + 120)
    assert subida.modelo == "claude-opus-5-5"
    [linea] = [r.getMessage() for r in caplog.records if "propuestas" in r.getMessage()]
    assert str(subida.id) in linea
    assert "propuestas=4 en 2 platillos (causa=None tokens_entrada=900 tokens_salida=120" in linea
    assert "cacahuate" not in caplog.text and "Milanesa" not in caplog.text


@pytest.mark.ac("AC-47.25")
@pytest.mark.parametrize("caso", list(FALLOS))
async def test_si_las_propuestas_fallan_el_borrador_llega_igual(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    almacen: AlmacenLocal,
    restaurante: Restaurante,
    subida: ImportacionMenu,
    cabecera_operador: dict[str, str],
    caplog: pytest.LogCaptureFixture,
    caso: str,
) -> None:
    caplog.set_level("INFO")
    contesta, causa, cobro = FALLOS[caso]
    api = ApiFalsa(ok(grabada("la-ceiba")), contesta(), ok(PROPUESTO))
    assert await _procesador(fabrica_sesion, almacen, api).ciclo() == 1
    assert len(api.peticiones) == 2
    vista = await _ver(cliente, restaurante, subida.id, cabecera_operador)
    assert (vista["estado"], vista["error_mensaje"], vista["intentos"]) == ("listo", None, 1)
    assert _cuantos(vista["resultado"]) == 20
    assert vista["propuestas"] is None
    assert await _columna(sesion, subida.id) is None
    await sesion.refresh(subida)
    assert subida.tokens_entrada == 4210 + (900 if cobro else 0)
    assert subida.tokens_salida == 3380 + (120 if cobro else 0)
    assert f"causa={causa} " in caplog.text


@pytest.mark.ac("AC-47.25")
@pytest.mark.parametrize(
    ("almacenar", "leer", "le_quedan"),
    [
        (0.0, 100.0, 30.0),
        (0.0, 140.0, 30.0),
        (0.0, 160.0, 10.0),
        (0.0, 166.0, None),
        # Lo que tardó el almacén en dar el archivo también cuenta: son los 3 minutos de AC-25.2.
        (24.0, 140.0, 6.0),
        (24.0, 145.0, None),
    ],
)
async def test_las_propuestas_caben_en_los_170_s_de_la_lectura(
    fabrica_sesion: async_sessionmaker[AsyncSession],
    sesion: AsyncSession,
    almacen: AlmacenLocal,
    subida: ImportacionMenu,
    monkeypatch: pytest.MonkeyPatch,
    almacenar: float,
    leer: float,
    le_quedan: float | None,
) -> None:
    reloj = [0.0]
    resultado = ResultadoImportacion.model_validate(_borrador_valido())
    leer_privado = almacen.leer_privado

    async def con_calma(clave: str, maximo: int) -> bytes:
        reloj[0] += almacenar
        return await leer_privado(clave, maximo)

    monkeypatch.setattr(almacen, "leer_privado", con_calma)

    async def extraer(datos: bytes, tipo: str, **_: Any) -> Extraccion:
        reloj[0] += leer
        return Extraccion(resultado, "m", 10, 20, 1, 1)

    api = ApiFalsa(ok(con_cosas((0, ["queso"]))))
    trabajador = Procesador(
        fabrica_sesion,
        almacen,
        cliente=api.cliente,
        extraer=extraer,
        cronometro=lambda: reloj[0],
    )
    assert await trabajador.ciclo() == 1
    assert [t["read"] for t in api.tiempos_de_espera] == ([le_quedan] if le_quedan else [])
    await sesion.refresh(subida)
    assert subida.estado is EstadoImportacion.listo
    assert (subida.propuestas is not None) is (le_quedan is not None)


class _Muere(BaseException):
    """El proceso se acabó de golpe (`kill -9`): nadie alcanza a escribir nada."""


async def _al_proponer(
    fabrica: async_sessionmaker[AsyncSession], almacen: AlmacenLocal, hacer: Any
) -> Procesador:
    """Un procesador que ya leyó la carta y ejecuta `hacer()` en lugar de pedir las propuestas."""
    resultado = ResultadoImportacion.model_validate(_borrador_valido())

    async def extraer(datos: bytes, tipo: str, **_: Any) -> Extraccion:
        return Extraccion(resultado, "m", 10, 20, 1, 7)

    async def proponer(_borrador: ResultadoImportacion, **_: Any) -> Propuestas:
        hecho = await hacer()
        return hecho if isinstance(hecho, Propuestas) else SI_HUBO

    return Procesador(fabrica, almacen, extraer=extraer, proponer=proponer)


async def _nada() -> None:
    """Las propuestas contestan bien."""


SI_HUBO = Propuestas((PropuestaIngredientes(categoria=0, platillo=0, cosas=["queso"]),), 3, 4)


@pytest.mark.ac("AC-47.25")
async def test_un_apagado_a_media_peticion_deja_el_borrador_listo_y_no_lo_vuelve_a_leer(
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    almacen: AlmacenLocal,
    subida: ImportacionMenu,
) -> None:
    dentro = asyncio.Event()

    async def nunca() -> None:
        dentro.set()
        await asyncio.Event().wait()

    trabajador = await _al_proponer(fabrica_sesion, almacen, nunca)
    tarea = asyncio.create_task(trabajador.procesar_una())
    await dentro.wait()
    tarea.cancel()
    with pytest.raises(asyncio.CancelledError):
        await tarea
    await sesion.refresh(subida)
    assert (subida.estado, subida.intentos) == (EstadoImportacion.listo, 1)
    assert subida.resultado is not None and _cuantos(subida.resultado) == 3
    assert (subida.tokens_entrada, subida.tokens_salida, subida.paginas) == (10, 20, 7)
    assert subida.finalizado_en is not None and subida.propuestas is None
    # Quien arranca después no tiene nada que hacer: no se paga otra lectura.
    api = ApiFalsa()
    assert await _procesador(fabrica_sesion, almacen, api).ciclo() == 0
    assert api.peticiones == []


@pytest.mark.ac("AC-47.25")
@pytest.mark.parametrize("intentos", [0, 2])
async def test_si_el_proceso_muere_a_media_peticion_se_entrega_lo_leido_sin_leerlo_otra_vez(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    almacen: AlmacenLocal,
    restaurante: Restaurante,
    subida: ImportacionMenu,
    cabecera_operador: dict[str, str],
    intentos: int,
) -> None:
    """También en su tercera corrida, que sin lo leído acabaría en «no pudimos después de varios intentos»."""
    subida.intentos = intentos
    await sesion.commit()

    async def muere() -> None:
        raise _Muere

    trabajador = await _al_proponer(fabrica_sesion, almacen, muere)
    with pytest.raises(_Muere):
        await trabajador.procesar_una()
    # Mientras tanto el panel sigue esperando, sin un borrador a medias.
    vista = await _ver(cliente, restaurante, subida.id, cabecera_operador)
    assert (vista["estado"], vista["resultado"], vista["propuestas"]) == ("procesando", None, None)

    api = ApiFalsa()
    otro = _procesador(fabrica_sesion, almacen, api)
    assert await otro.ciclo() == 0  # antes de su plazo podría seguir viva
    await sesion.execute(
        text("UPDATE importacion_menu SET iniciado_en = iniciado_en - interval '5 min'")
    )
    await sesion.commit()
    await otro.ciclo()
    assert api.peticiones == []
    vista = await _ver(cliente, restaurante, subida.id, cabecera_operador)
    assert (vista["estado"], vista["intentos"]) == ("listo", intentos + 1)
    assert (_cuantos(vista["resultado"]), vista["propuestas"]) == (3, None)
    assert vista["finalizado_en"] is not None


@pytest.mark.ac("AC-47.25")
@pytest.mark.parametrize("otra", ["pendiente", "atascada-sin-leer"])
async def test_entregar_una_ya_leida_no_deja_a_la_otra_esperando(
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    fabrica_importacion: Fabrica,
    almacen: AlmacenLocal,
    restaurante: Restaurante,
    usuario: Usuario,
    subida: ImportacionMenu,
    otra: str,
) -> None:
    """Una sola vuelta atiende las dos: la siguiente podría tardar 10 s."""
    hace_rato = datetime.now(UTC) - timedelta(minutes=9)
    subida.estado, subida.intentos = EstadoImportacion.procesando, 1
    subida.iniciado_en, subida.resultado = hace_rato, _borrador_valido()
    segunda: ImportacionMenu = await fabrica_importacion(
        restaurante, usuario, archivo_url=subida.archivo_url
    )
    if otra == "atascada-sin-leer":
        segunda.estado, segunda.intentos = EstadoImportacion.procesando, 1
        segunda.iniciado_en = hace_rato + timedelta(minutes=1)
    await sesion.commit()
    trabajador = await _al_proponer(fabrica_sesion, almacen, _nada)
    assert await trabajador.ciclo() == 1  # leída, sólo la que faltaba
    for fila in (subida, segunda):
        await sesion.refresh(fila)
        assert fila.estado is EstadoImportacion.listo


@pytest.mark.ac("AC-47.25")
async def test_una_lectura_de_mas_de_su_plazo_no_se_confunde_con_las_propuestas(
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    almacen: AlmacenLocal,
    subida: ImportacionMenu,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Al pasar de 180 s la importación entera se da por fallida: ese reloj ya no corre con el borrador
    leído."""
    monkeypatch.setattr(procesador, "PLAZO_CORRIDA_SEGUNDOS", 1.0)

    async def tarda() -> None:
        await asyncio.sleep(1.5)

    trabajador = await _al_proponer(fabrica_sesion, almacen, tarda)
    assert await trabajador.ciclo() == 1
    await sesion.refresh(subida)
    assert subida.estado is EstadoImportacion.listo
    assert subida.propuestas is not None


@pytest.mark.ac("AC-47.25")
async def test_si_proponer_lanza_el_borrador_llega_igual(
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    almacen: AlmacenLocal,
    subida: ImportacionMenu,
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level("INFO")

    async def truena() -> None:
        raise RuntimeError(SOLO_EN_LAS_PROPUESTAS)

    await (await _al_proponer(fabrica_sesion, almacen, truena)).ciclo()
    await sesion.refresh(subida)
    assert (subida.estado, subida.propuestas) == (EstadoImportacion.listo, None)
    assert subida.error_mensaje is None
    assert "RuntimeError" in caplog.text and "cacahuate" not in caplog.text


@pytest.mark.ac("AC-47.25")
@pytest.mark.parametrize("falla", ["al-guardar-lo-leido", "al-guardar-las-propuestas"])
async def test_si_la_base_falla_una_vez_el_borrador_no_se_pierde(
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    almacen: AlmacenLocal,
    subida: ImportacionMenu,
    falla: str,
) -> None:
    pidio: list[int] = []

    async def anota() -> None:
        pidio.append(1)

    trabajador = await _al_proponer(fabrica_sesion, almacen, anota)
    escribir, escrituras = trabajador._escribir_si_es_mia, 0
    cual = 1 if falla == "al-guardar-lo-leido" else 2

    async def falla_una(tomada: Any, valores: dict[str, Any]) -> bool:
        nonlocal escrituras
        escrituras += 1
        if escrituras == cual:
            raise OperationalError("UPDATE", {}, ConnectionError("se cortó"))
        return await escribir(tomada, valores)

    trabajador._escribir_si_es_mia = falla_una  # type: ignore[method-assign]
    assert await trabajador.ciclo() == 1
    await sesion.refresh(subida)
    assert subida.estado is EstadoImportacion.listo
    assert subida.resultado is not None and _cuantos(subida.resultado) == 3
    assert subida.propuestas is None
    # Sin saber si lo leído quedó a salvo no se arriesga por las propuestas. Lo que ya se cobró se cuenta.
    assert len(pidio) == cual - 1
    assert (subida.tokens_entrada, subida.tokens_salida) == ((10, 20) if cual == 1 else (13, 24))


def _con_la_base_caida(trabajador: Procesador, veces: float, pausas: list[float]) -> list[int]:
    """Las primeras `veces` escrituras fallan. Las pausas se anotan y mueven el reloj, sin esperar."""
    escribir, reloj, intentos, adelanto = (
        trabajador._escribir_si_es_mia,
        trabajador.reloj,
        [0],
        [0.0],
    )

    async def cae(tomada: Any, valores: dict[str, Any]) -> bool:
        intentos[0] += 1
        if intentos[0] <= veces:
            raise OperationalError("UPDATE", {}, ConnectionError("sin base"))
        return await escribir(tomada, valores)

    async def dormir(segundos: float) -> None:
        pausas.append(segundos)
        adelanto[0] += segundos

    trabajador._escribir_si_es_mia = cae  # type: ignore[method-assign]
    trabajador.dormir = dormir
    trabajador.reloj = lambda: reloj() + timedelta(seconds=adelanto[0])
    return intentos


@pytest.mark.ac("AC-47.25")
@pytest.mark.parametrize(("veces", "pausas"), [(2, [1.0]), (3, [1.0, 3.0]), (4, [1.0, 3.0, 10.0])])
async def test_con_la_base_caida_un_rato_lo_leido_se_guarda_al_volver(
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    almacen: AlmacenLocal,
    subida: ImportacionMenu,
    veces: int,
    pausas: list[float],
) -> None:
    """Sólo está en memoria, y leerla otra vez se paga."""
    trabajador = await _al_proponer(fabrica_sesion, almacen, _nada)
    durmio: list[float] = []
    _con_la_base_caida(trabajador, veces, durmio)
    assert await trabajador.ciclo() == 1
    assert durmio == pausas
    await sesion.refresh(subida)
    assert (subida.estado, subida.intentos) == (EstadoImportacion.listo, 1)
    assert subida.resultado is not None and _cuantos(subida.resultado) == 3


@pytest.mark.ac("AC-47.25")
async def test_si_la_base_no_vuelve_se_rinde_y_otra_corrida_la_toma(
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    almacen: AlmacenLocal,
    subida: ImportacionMenu,
) -> None:
    trabajador = await _al_proponer(fabrica_sesion, almacen, _nada)
    durmio: list[float] = []
    intentos = _con_la_base_caida(trabajador, math.inf, durmio)
    with pytest.raises(OperationalError):
        await trabajador.ciclo()
    assert (durmio, intentos) == ([1.0, 3.0, 10.0], [5])
    await sesion.refresh(subida)
    assert subida.estado is EstadoImportacion.procesando  # la recupera `tomar`, a su hora


@pytest.mark.ac("AC-47.25")
async def test_no_insiste_pasada_la_hora_en_que_otro_la_recupera(
    fabrica_sesion: async_sessionmaker[AsyncSession],
    almacen: AlmacenLocal,
    subida: ImportacionMenu,
) -> None:
    trabajador = await _al_proponer(fabrica_sesion, almacen, _nada)
    durmio: list[float] = []
    _con_la_base_caida(trabajador, math.inf, durmio)
    de_antes, extraer = trabajador.reloj, trabajador.extraer

    async def tarda(*datos: Any, **mas: Any) -> Extraccion:
        """Al terminar de leer quedan 2 s para que otro la recupere: cabe la pausa de 1, no la de 3."""
        margen = PLAZO_RECUPERACION - timedelta(seconds=2)
        trabajador.reloj = lambda: de_antes() + margen
        return await extraer(*datos, **mas)

    trabajador.extraer = tarda
    with pytest.raises(OperationalError):
        await trabajador.ciclo()
    assert durmio == [1.0]


@pytest.mark.ac("AC-47.25")
async def test_un_apagado_mientras_insiste_la_entrega_y_no_sigue_esperando(
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    almacen: AlmacenLocal,
    subida: ImportacionMenu,
) -> None:
    trabajador = await _al_proponer(fabrica_sesion, almacen, _nada)
    esperando = asyncio.Event()
    _con_la_base_caida(trabajador, 2, [])

    async def dormir(_segundos: float) -> None:
        esperando.set()
        await asyncio.Event().wait()

    trabajador.dormir = dormir
    tarea = asyncio.create_task(trabajador.procesar_una())
    await esperando.wait()
    tarea.cancel()
    with pytest.raises(asyncio.CancelledError):
        await tarea
    await sesion.refresh(subida)
    assert (subida.estado, subida.intentos) == (EstadoImportacion.listo, 1)


@pytest.mark.ac("AC-47.25")
@pytest.mark.parametrize(
    ("cambio", "queda"),
    [
        # La purga la apartó (T-4.80), se dio de baja el restaurante (T-4.47) u otro procesador la
        # recuperó. Y la purga ya la borró.
        (
            "UPDATE importacion_menu SET estado = 'fallido', intentos = 3, iniciado_en = NULL, "
            "error_mensaje = 'apartada'",
            ("fallido", "apartada"),
        ),
        (
            "UPDATE importacion_menu SET estado = 'fallido', error_mensaje = 'baja'",
            ("fallido", "baja"),
        ),
        (
            "UPDATE importacion_menu SET iniciado_en = iniciado_en + interval '1 s', "
            "error_mensaje = 'de otro'",
            ("procesando", "de otro"),
        ),
        ("DELETE FROM importacion_menu", None),
    ],
    ids=["apartada", "baja", "de-otro", "borrada"],
)
@pytest.mark.parametrize("cuando", ["al-leer", "al-proponer"])
async def test_si_la_fila_cambia_mientras_tanto_no_se_escribe_encima(
    sesion: AsyncSession,
    fabrica_sesion: async_sessionmaker[AsyncSession],
    almacen: AlmacenLocal,
    subida: ImportacionMenu,
    cuando: str,
    cambio: str,
    queda: tuple[str, str] | None,
) -> None:
    async def cambiar() -> None:
        async with fabrica_sesion() as otra:
            await otra.execute(text(cambio))
            await otra.commit()

    pidio: list[int] = []

    async def al_proponer() -> None:
        pidio.append(1)
        if cuando == "al-proponer":
            await cambiar()

    trabajador = await _al_proponer(fabrica_sesion, almacen, al_proponer)
    if cuando == "al-leer":
        leer = trabajador.extraer

        async def extraer(*a: Any, **k: Any) -> Extraccion:
            await cambiar()
            return await leer(*a, **k)

        trabajador.extraer = extraer
    importacion_id = subida.id
    assert await trabajador.procesar_una() is True
    fila = (
        await sesion.execute(
            text(
                "SELECT estado::text, error_mensaje, propuestas FROM importacion_menu WHERE id = :i"
            ),
            {"i": importacion_id},
        )
    ).one_or_none()
    assert (tuple(fila) if fila else None) == ((*queda, None) if queda else None)
    # Si ya no era suya antes de pedirlas, no se gasta en pedirlas.
    assert pidio == ([] if cuando == "al-leer" else [1])


@pytest.mark.ac("AC-47.25")
async def test_las_propuestas_no_retienen_una_conexion(
    fabrica_sesion: async_sessionmaker[AsyncSession],
    almacen: AlmacenLocal,
    subida: ImportacionMenu,
) -> None:
    contadora = FabricaQueCuenta(fabrica_sesion)
    abiertas: list[int] = []

    async def anota() -> None:
        abiertas.append(contadora.abiertas)

    trabajador = await _al_proponer(contadora, almacen, anota)  # type: ignore[arg-type]
    assert await trabajador.ciclo() == 1
    assert abiertas == [0]


@pytest.mark.ac("AC-47.25")
async def test_ready_sigue_viendo_viva_la_corrida_mientras_se_piden(
    fabrica_sesion: async_sessionmaker[AsyncSession],
    almacen: AlmacenLocal,
    subida: ImportacionMenu,
) -> None:
    visto: list[bool] = []

    async def mira() -> None:
        visto.append(trabajador.estado()["en_corrida"])

    trabajador = await _al_proponer(fabrica_sesion, almacen, mira)
    await trabajador.ciclo()
    assert visto == [True]
    assert trabajador.estado()["en_corrida"] is False


async def _con_propuestas(
    sesion: AsyncSession,
    fabrica_importacion: Fabrica,
    restaurante: Restaurante,
    usuario: Usuario,
    **mas: Any,
) -> ImportacionMenu:
    """Una importación por revisar con propuestas para el pastor (0, 0) y la horchata (1, 0)."""
    empezo = datetime(2026, 12, 29, 10, 0, 0, 123456, tzinfo=UTC)
    importacion: ImportacionMenu = await fabrica_importacion(
        restaurante,
        usuario,
        **{
            "estado": EstadoImportacion.listo,
            "intentos": 1,
            "iniciado_en": empezo,
            "resultado": _borrador_valido(),
            "propuestas": {
                "iniciado_en": empezo.isoformat(),
                "platillos": [
                    {"categoria": 0, "platillo": 0, "cosas": ["piña", "queso"]},
                    {"categoria": 1, "platillo": 0, "cosas": ["leche"]},
                ],
            },
            **mas,
        },
    )
    return importacion


def _mala(**cambios: Any) -> dict[str, Any]:
    return {"categoria": 0, "platillo": 0, "cosas": ["queso"], **cambios}


BUENA = {"categoria": 0, "platillo": 1, "cosas": ["queso"]}
HORA = "2026-12-29T10:00:00.123456+00:00"


@pytest.mark.parametrize(
    ("guardado", "se_ven"),
    [
        (None, None),
        ({"iniciado_en": HORA, "platillos": [BUENA]}, [BUENA]),
        # De otra lectura: la versión anterior volvió a leer la carta sin conocer la columna.
        ({"iniciado_en": "2026-12-29T10:00:00.123457+00:00", "platillos": [BUENA]}, None),
        ({"platillos": [BUENA]}, None),
        ({"iniciado_en": None, "platillos": [BUENA]}, None),
        ({"iniciado_en": "ayer", "platillos": [BUENA]}, None),
        ({"iniciado_en": 7, "platillos": [BUENA]}, None),
        # Con otra forma.
        ([BUENA], None),
        ("almendra", None),
        ({"iniciado_en": HORA}, None),
        ({"iniciado_en": HORA, "platillos": {"0": BUENA}}, None),
        ({"iniciado_en": HORA, "platillos": []}, None),
        # Una por una: la que no se entiende se deja fuera y las demás siguen.
        (
            {
                "iniciado_en": HORA,
                "platillos": [
                    "queso",
                    None,
                    _mala(categoria=2),
                    _mala(platillo=2),
                    _mala(platillo=-1),
                    _mala(platillo="0"),
                    _mala(cosas=[]),
                    _mala(cosas="queso"),
                    _mala(cosas=["q"] * 7),
                    _mala(cosas=["q" * 81]),
                    _mala(cosas=[7]),
                    {"cosas": ["queso"]},
                    {**BUENA, "peso": 1},
                ],
            },
            [BUENA],
        ),
    ],
)
@pytest.mark.ac("AC-47.26")
async def test_un_borrador_de_antes_o_con_otra_forma_se_abre_completo(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_importacion: Fabrica,
    restaurante: Restaurante,
    usuario: Usuario,
    cabecera_operador: dict[str, str],
    guardado: Any,
    se_ven: Any,
) -> None:
    importacion = await _con_propuestas(
        sesion, fabrica_importacion, restaurante, usuario, propuestas=guardado
    )
    vista = await _ver(cliente, restaurante, importacion.id, cabecera_operador)
    assert (vista["estado"], _cuantos(vista["resultado"])) == ("listo", 3)
    assert vista["propuestas"] == se_ven


@pytest.mark.ac("AC-47.23")
@pytest.mark.parametrize("estado", ["pendiente", "procesando", "fallido"])
async def test_fuera_de_la_revision_no_hay_propuestas(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_importacion: Fabrica,
    restaurante: Restaurante,
    usuario: Usuario,
    cabecera_operador: dict[str, str],
    estado: str,
) -> None:
    importacion = await _con_propuestas(
        sesion, fabrica_importacion, restaurante, usuario, estado=EstadoImportacion(estado)
    )
    vista = await _ver(cliente, restaurante, importacion.id, cabecera_operador)
    assert (vista["estado"], vista["propuestas"]) == (estado, None)


@pytest.mark.ac("AC-47.23")
async def test_reintentar_vacia_las_propuestas(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_importacion: Fabrica,
    restaurante: Restaurante,
    usuario: Usuario,
    cabecera_operador: dict[str, str],
) -> None:
    importacion = await _con_propuestas(
        sesion, fabrica_importacion, restaurante, usuario, estado=EstadoImportacion.fallido
    )
    assert "queso" in await _columna(sesion, importacion.id)
    respuesta = await cliente.post(
        _ruta(restaurante, importacion.id, "reintentar"), headers=cabecera_operador
    )
    assert respuesta.status_code == 202, respuesta.text
    assert await _columna(sesion, importacion.id) is None


def _lleva(categoria: int, platillo: int, que_lleva: Any, tocadas: int = 0) -> dict[str, Any]:
    return {
        "categoria": categoria,
        "platillo": platillo,
        "que_lleva": que_lleva,
        "tocadas": tocadas,
    }


@pytest.mark.ac("AC-47.23")
async def test_una_propuesta_que_nadie_toco_no_deja_nada(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_importacion: Fabrica,
    restaurante: Restaurante,
    usuario: Usuario,
    cabecera_operador: dict[str, str],
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level("INFO")
    importacion = await _con_propuestas(sesion, fabrica_importacion, restaurante, usuario)
    respuesta = await cliente.post(
        _ruta(restaurante, importacion.id, "confirmar"),
        json=_borrador_valido(),
        headers=cabecera_operador,
    )
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["propuestas"] is None
    publicados = await _platillos(sesion, restaurante)
    assert len(publicados) == 3
    assert {(p.que_lleva, tuple(p.alergenos), tuple(p.no_lo_lleva)) for p in publicados} == {
        (None, (), ())
    }
    assert await _columna(sesion, importacion.id) is None
    todo = await sesion.scalar(
        text("SELECT to_jsonb(i)::text FROM importacion_menu i WHERE id = :i"),
        {"i": importacion.id},
    )
    for cosa in ("piña", "queso", "leche"):
        assert cosa not in str(todo) and cosa not in caplog.text
    [linea] = [r.getMessage() for r in caplog.records if "confirmada" in r.getMessage()]
    assert linea.endswith("(2 categorías, 3 platillos, 3 cosas propuestas, 0 tocadas)")


@pytest.mark.ac("AC-47.22")
@pytest.mark.parametrize(
    ("escrito", "queda"),
    [
        ("chile ancho\tcomino", "chile ancho comino"),  # pegado de Excel o de una tabla de Word
        ("queso\r\npan\x0b", "queso\npan"),
        ("que\x00so\x07", "queso"),
        ("\t\x00 ", None),
    ],
)
async def test_un_caracter_raro_en_que_lleva_no_cuesta_la_carta(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_importacion: Fabrica,
    restaurante: Restaurante,
    usuario: Usuario,
    cabecera_operador: dict[str, str],
    escrito: str,
    queda: str | None,
) -> None:
    importacion = await _con_propuestas(sesion, fabrica_importacion, restaurante, usuario)
    respuesta = await cliente.post(
        _ruta(restaurante, importacion.id, "confirmar"),
        json={**_carta_con_variante(), "que_lleva": [_lleva(1, 1, escrito)]},
        headers=cabecera_operador,
    )
    assert respuesta.status_code == 200, respuesta.text
    publicados = {p.nombre: p.que_lleva for p in await _platillos(sesion, restaurante)}
    assert (len(publicados), publicados["Esquites"]) == (4, queda)


@pytest.mark.ac("AC-47.22")
async def test_que_lleva_va_a_su_platillo_y_no_al_borrador(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_importacion: Fabrica,
    restaurante: Restaurante,
    usuario: Usuario,
    cabecera_operador: dict[str, str],
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Como los «No lo lleva»: cada uno dice su lugar en el cuerpo, que no es el orden en que se publica."""
    caplog.set_level("INFO")
    importacion = await _con_propuestas(sesion, fabrica_importacion, restaurante, usuario)
    respuesta = await cliente.post(
        _ruta(restaurante, importacion.id, "confirmar"),
        json={
            **_carta_con_variante(),
            "no_lo_lleva": [_respuesta(1, 1, "nueces", "almendra")],
            "que_lleva": [
                _lleva(1, 1, "  almendra, cacahuate, chocolate ", 2),
                _lleva(0, 0, "   "),
                _lleva(0, 1, "queso\npan", 2),
            ],
        },
        headers=cabecera_operador,
    )
    assert respuesta.status_code == 200, respuesta.text
    assert {p.nombre: p.que_lleva for p in await _platillos(sesion, restaurante)} == {
        "Guacamole": None,
        "Esquites": "almendra, cacahuate, chocolate",
        "Torta de jamón": None,
        "Torta de la casa": "queso\npan",
    }
    await sesion.refresh(importacion)
    assert importacion.resultado is not None
    assert set(importacion.resultado) == {"moneda", "categorias", "avisos"}
    assert "chocolate" not in str(importacion.resultado) + respuesta.text + caplog.text
    [linea] = [r.getMessage() for r in caplog.records if "confirmada" in r.getMessage()]
    assert linea.endswith("(2 categorías, 4 platillos, 3 cosas propuestas, 4 tocadas)")


@pytest.mark.ac("AC-47.22")
@pytest.mark.parametrize(
    ("mala", "campo"),
    [
        (_lleva(2, 0, "x"), "body.que_lleva.1"),
        (_lleva(1, 2, "x"), "body.que_lleva.1"),
        (_lleva(1, 1, "otra cosa"), "body.que_lleva.1"),
        (_lleva(-1, 0, "x"), "body.que_lleva.1.categoria"),
        ({**_lleva(0, 0, "x"), "platillo": "0"}, "body.que_lleva.1.platillo"),
        ({"que_lleva": "x"}, "body.que_lleva.1.categoria"),
        (_lleva(0, 0, "ñ" * 301), "body.que_lleva.1.que_lleva"),
        (_lleva(0, 0, "x", 7), "body.que_lleva.1.tocadas"),
        (_lleva(0, 0, "x", -1), "body.que_lleva.1.tocadas"),
        ({**_lleva(0, 0, "x"), "cosas": []}, "body.que_lleva.1.cosas"),
    ],
    ids=[
        "otra-categoria",
        "otro-platillo",
        "repetido",
        "categoria-negativa",
        "texto",
        "sin-lugar",
        "de-mas-de-300",
        "tocadas-de-mas",
        "tocadas-negativas",
        "clave-de-mas",
    ],
)
async def test_un_que_lleva_que_no_casa_es_422_y_no_confirma_nada(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_importacion: Fabrica,
    restaurante: Restaurante,
    usuario: Usuario,
    cabecera_operador: dict[str, str],
    mala: dict[str, Any],
    campo: str,
) -> None:
    importacion = await _con_propuestas(sesion, fabrica_importacion, restaurante, usuario)
    contestado = await cliente.post(
        _ruta(restaurante, importacion.id, "confirmar"),
        json={**_carta_con_variante(), "que_lleva": [_lleva(1, 1, "almendra"), mala]},
        headers=cabecera_operador,
    )
    assert contestado.status_code == 422, contestado.text
    assert campo in [e["campo"] for e in contestado.json()["error"]["detalles"]["errores"]]
    assert await _platillos(sesion, restaurante) == []
    # Y las propuestas siguen ahí: se puede corregir y volver a confirmar.
    vista = await _ver(cliente, restaurante, importacion.id, cabecera_operador)
    assert (vista["estado"], len(vista["propuestas"])) == ("listo", 2)


@pytest.mark.ac("AC-47.24")
def test_lo_que_se_le_pide_al_leer_no_conoce_las_propuestas() -> None:
    """La lectura del PDF no cambia: ni el esquema que recibe el modelo ni el borrador que se guarda."""
    esquema = str(ResultadoImportacion.model_json_schema())
    for ajeno in ("que_lleva", "propuestas", "cosas"):
        assert ajeno not in esquema
    assert set(ResultadoImportacion.model_fields) == {"moneda", "categorias", "avisos"}
