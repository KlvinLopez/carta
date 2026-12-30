"""T-4.141: agregar un platillo, una categoría o subir la carta dos veces con la misma `Idempotency-Key` lo hace
una sola vez (AC-16.1, AC-25.1).

Basta un toque para que lleguen dos peticiones: Chromium reenvía solo un `POST` cuya conexión se cae sin contestar
(04 §11, filas T-4.134 y T-4.141). Aquí la primera respuesta llega y la prueba la ignora, que para el servidor es lo
mismo. Los cruces entre dos conexiones, en `test_crear_una_sola_vez_menu_carreras.py`; la red cortada de verdad, en
`frontend/scripts/verificar-panel.mjs`.
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from httpx import AsyncClient, Response
from pydantic import SecretStr
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.admin import importaciones as rutas_importaciones
from app.core.config import settings
from app.core.errores import ErrorCarta
from app.db.models import (
    CategoriaMenu,
    ClaveIdempotencia,
    EstadoImportacion,
    ImportacionMenu,
    OperadorRestaurante,
    Platillo,
    Restaurante,
    Usuario,
)
from app.services import importacion_menu, importaciones
from app.services.assets import AlmacenLocal, ErrorAlmacen
from tests import fabricas
from tests.auth_pruebas import cabecera_de
from tests.integration.test_fotos import Cuerpo, _crudo
from tests.unit.test_importacion import LLAVE_DE_PRUEBA, MENUS

R = "/api/v1/admin/restaurantes"
UNA, OTRA = "intento-7f3a9e2b", "intento-0c1d2e3f"
CARTA = (MENUS / "la-ceiba.pdf").read_bytes()
OTRA_CARTA = (MENUS / "taqueria-el-paso.pdf").read_bytes()
SIN_ARCHIVO = b"--limite--\r\n"
COSAS = ("platillos", "categorias", "importaciones")
MODELOS: dict[str, Any] = {
    "platillos": Platillo,
    "categorias": CategoriaMenu,
    "importaciones": ImportacionMenu,
}
GRINGA = {"nombre": "Gringa", "precio": 60}


@dataclass
class Escena:
    """Lupe con su restaurante."""

    cliente: AsyncClient
    s: AsyncSession
    almacen: AlmacenLocal
    r: Restaurante
    lupe: Usuario

    def _cabeceras(self, clave: str | None, quien: Usuario | None = None) -> dict[str, str]:
        con_clave = {} if clave is None else {"Idempotency-Key": clave}
        return {**cabecera_de((quien or self.lupe).firebase_uid), **con_clave}

    async def crear(
        self,
        que: str,
        clave: str | None = UNA,
        *,
        en: Restaurante | None = None,
        quien: Usuario | None = None,
        **datos: Any,
    ) -> Response:
        """Un platillo, una categoría o una carta. `datos` cambia lo que se pide."""
        cuerpo: dict[str, Any] = {
            "platillos": {"json": {**GRINGA, **datos}},
            "categorias": {"json": {"nombre": "Postres", **datos}},
            "importaciones": {
                "files": {"archivo": ("carta.pdf", datos.get("archivo", CARTA), "application/pdf")}
            },
        }[que]
        ruta = f"{R}/{(en or self.r).id}/{que}"
        return await self.cliente.post(ruta, headers=self._cabeceras(clave, quien), **cuerpo)

    async def preguntar(self, clave: str | None = UNA) -> tuple[int, dict[str, Any], int]:
        """La clave sin el archivo, y cuántas veces se leyó el cuerpo."""
        cuerpo = Cuerpo([SIN_ARCHIVO])
        cabeceras = {
            **self._cabeceras(clave),
            "content-type": "multipart/form-data; boundary=limite",
        }
        estado, datos = await _crudo(f"{R}/{self.r.id}/importaciones", cabeceras, cuerpo)
        return estado, datos, cuerpo.pedidos

    async def cuantos(self, que: str, en: Restaurante | None = None) -> int:
        modelo = MODELOS[que]
        consulta = (
            select(func.count())
            .select_from(modelo)
            .where(modelo.restaurante_id == (en or self.r).id)
        )
        return int(await self.s.scalar(consulta) or 0)

    def archivos(self) -> list[Path]:
        return [a for a in (self.almacen.raiz / "privado").rglob("*") if a.is_file()]

    async def guardadas(self) -> list[ClaveIdempotencia]:
        return list(
            await self.s.scalars(
                select(ClaveIdempotencia)
                .where(ClaveIdempotencia.ambito.like(f"%:{self.r.id}"))
                .order_by(ClaveIdempotencia.creada_en)
                .execution_options(populate_existing=True)
            )
        )


@pytest.fixture(autouse=True)
def con_llave(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Subir está disponible. Nadie lee la carta aquí, y si alguien quisiera, no hay con qué llamar."""

    def nadie() -> Any:
        raise AssertionError("una prueba quiso llamar a la API de verdad")

    monkeypatch.setattr(settings, "ANTHROPIC_API_KEY", SecretStr(LLAVE_DE_PRUEBA))
    monkeypatch.setattr(importacion_menu, "crear_cliente", nadie)
    yield


@pytest.fixture
async def escena(
    cliente: AsyncClient,
    sesion: AsyncSession,
    almacen: AlmacenLocal,
    restaurante: Restaurante,
    operador: OperadorRestaurante,
) -> Escena:
    lupe = await sesion.get(Usuario, operador.usuario_id)
    assert lupe is not None
    return Escena(cliente, sesion, almacen, restaurante, lupe)


def _codigo(r: Response) -> tuple[int, str]:
    return r.status_code, r.json()["error"]["codigo"]


# --- Lo mismo en los tres ------------------------------------------------------------------


@pytest.mark.ac("AC-16.1", "AC-25.1")
@pytest.mark.parametrize("que", COSAS)
async def test_repetir_el_intento_devuelve_lo_que_ya_creo(escena: Escena, que: str) -> None:
    una = await escena.crear(que)
    otra = await escena.crear(que)
    esperado = 202 if que == "importaciones" else 201
    assert (una.status_code, otra.status_code) == (esperado, esperado), otra.text
    assert otra.json() == una.json()
    assert "idempotent-replay" not in una.headers
    assert otra.headers["idempotent-replay"] == "true"
    assert await escena.cuantos(que) == 1


@pytest.mark.ac("AC-16.1", "AC-25.1")
@pytest.mark.parametrize("que", COSAS)
async def test_sin_la_clave_sigue_como_hoy(escena: Escena, que: str) -> None:
    """El panel de antes. Es también el control: lo que evita el doble es la clave."""
    una = await escena.crear(que, None)
    otra = await escena.crear(que, None)
    assert una.is_success
    if que == "categorias":
        assert _codigo(otra) == (409, "CONFLICTO")
    else:
        assert otra.is_success and otra.json()["id"] != una.json()["id"]
    assert await escena.cuantos(que) == (1 if que == "categorias" else 2)
    assert await escena.guardadas() == []


@pytest.mark.ac("AC-16.1", "AC-25.1")
@pytest.mark.parametrize("que", COSAS)
async def test_se_guarda_solo_el_id(escena: Escena, que: str) -> None:
    creado = (await escena.crear(que)).json()
    [fila] = await escena.guardadas()
    campo = "importacion_id" if que == "importaciones" else "id"
    assert fila.respuesta == {campo: creado["id"]}
    assert UNA not in json.dumps([fila.ambito, fila.clave])


@pytest.mark.ac("AC-16.1", "AC-25.1")
@pytest.mark.parametrize("que", COSAS)
async def test_la_clave_de_otro_restaurante_no_encuentra_nada(
    escena: Escena, que: str, sesion: AsyncSession
) -> None:
    """Ni en otro suyo ni en el de otra persona: ahí la misma clave es una clave nueva."""
    suya = (await escena.crear(que)).json()["id"]
    otro, ajeno = [await fabricas.crear_restaurante(sesion) for _ in range(2)]
    beto = await fabricas.crear_usuario(sesion)
    await fabricas.crear_operador(sesion, otro, escena.lupe)
    await fabricas.crear_operador(sesion, ajeno, beto)
    for en, quien in ((otro, escena.lupe), (ajeno, beto)):
        r = await escena.crear(que, en=en, quien=quien)
        assert r.is_success and "idempotent-replay" not in r.headers, r.text
        assert r.json()["id"] != suya
        assert await escena.cuantos(que, en) == 1
    # Y en el de Lupe, Beto recibe el 404 de siempre aunque sepa la clave.
    assert _codigo(await escena.crear(que, quien=beto)) == (404, "RECURSO_NO_ENCONTRADO")


@pytest.mark.ac("AC-16.1", "AC-25.1")
@pytest.mark.parametrize("que", COSAS)
async def test_a_las_24_horas_la_clave_se_olvida(escena: Escena, que: str) -> None:
    await escena.crear(que)
    await escena.s.execute(
        update(ClaveIdempotencia).values(creada_en=func.now() - timedelta(hours=24, minutes=1))
    )
    otra = await escena.crear(que, **({"nombre": "Otra"} if que != "importaciones" else {}))
    assert otra.is_success and "idempotent-replay" not in otra.headers
    assert await escena.cuantos(que) == 2


# --- Platillos y categorías ----------------------------------------------------------------


@pytest.mark.ac("AC-16.1")
@pytest.mark.parametrize("que", ["platillos", "categorias"])
async def test_devuelve_lo_creado_como_esta_ahora_aunque_se_pida_otra_cosa(
    escena: Escena, que: str
) -> None:
    creado = (await escena.crear(que)).json()
    cambio = await escena.cliente.patch(
        f"/api/v1/admin/{que}/{creado['id']}",
        json={"nombre": "Corregido"},
        headers=cabecera_de(escena.lupe.firebase_uid),
    )
    assert cambio.status_code == 200, cambio.text
    otra = await escena.crear(que, nombre="Volcán")
    assert (otra.json()["id"], otra.json()["nombre"]) == (creado["id"], "Corregido")
    assert await escena.cuantos(que) == 1


@pytest.mark.ac("AC-16.1")
async def test_un_rechazo_no_se_guarda_y_el_mismo_intento_puede_crearlo_despues(
    escena: Escena, sesion: AsyncSession
) -> None:
    baja = await fabricas.crear_categoria(sesion, escena.r, activa=False)
    rechazado = await escena.crear("platillos", categoria_id=str(baja.id))
    assert _codigo(rechazado) == (422, "PAYLOAD_INVALIDO")
    assert await escena.guardadas() == []
    creado = await escena.crear("platillos")
    assert creado.status_code == 201 and "idempotent-replay" not in creado.headers
    # Y con el platillo ya creado, el mismo rechazo ya no le dice que no se hizo.
    otra = await escena.crear("platillos", categoria_id=str(baja.id))
    assert (otra.status_code, otra.json()["id"]) == (201, creado.json()["id"])


@pytest.mark.ac("AC-16.1")
async def test_una_categoria_que_ya_existia_sigue_siendo_409(escena: Escena) -> None:
    """La que hizo otra persona no es la de este intento."""
    assert (await escena.crear("categorias", None)).status_code == 201
    assert _codigo(await escena.crear("categorias")) == (409, "CONFLICTO")
    assert await escena.guardadas() == []


@pytest.mark.ac("AC-16.1")
async def test_repetir_no_vuelve_a_invalidar_el_menu(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.services import menu

    invalidados: list[str] = []
    monkeypatch.setattr(menu.cache_menu, "invalidar", invalidados.append)
    await escena.crear("platillos")
    await escena.crear("platillos")
    assert invalidados == [escena.r.slug]


# --- La carta ------------------------------------------------------------------------------


@pytest.mark.ac("AC-25.1")
async def test_repetir_la_subida_no_lee_el_archivo_ni_gasta_otra_de_la_cuota(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Primero con lugar de sobra: sin él, el 429 llega antes que el cuerpo y no se sabría si lo habría leído. Después
    con una sola corrida en la cuota: si la repetición contara, no cabría."""
    una = await escena.crear("importaciones")
    estado, datos, leido = await escena.preguntar()
    assert (estado, datos["id"], leido) == (202, una.json()["id"], 0)
    monkeypatch.setattr(settings, "CUOTA_IMPORTACIONES_DIA", 1)
    estado, datos, leido = await escena.preguntar()
    assert (estado, datos["id"], leido) == (202, una.json()["id"], 0)
    assert await escena.cuantos("importaciones") == 1
    assert len(escena.archivos()) == 1
    assert _codigo(await escena.crear("importaciones", OTRA)) == (429, "CUOTA_DE_IMPORTACIONES")


@pytest.mark.ac("AC-25.1")
async def test_la_clave_sin_el_archivo_dice_si_quedo(escena: Escena) -> None:
    """Tras recargar, el panel ya no tiene el archivo: pregunta sólo con la clave."""
    estado, datos, _ = await escena.preguntar()
    assert (estado, datos["error"]["detalles"]["errores"][0]["tipo"]) == (422, "archivo_requerido")
    una = await escena.crear("importaciones")
    estado, datos, _ = await escena.preguntar()
    assert (estado, datos["id"]) == (202, una.json()["id"])


@pytest.mark.ac("AC-25.1")
async def test_con_otro_archivo_sigue_siendo_la_primera_como_esta_ahora(escena: Escena) -> None:
    una = await escena.crear("importaciones")
    await escena.s.execute(
        update(ImportacionMenu).values(
            estado=EstadoImportacion.fallido, intentos=1, error_mensaje="No se pudo leer."
        )
    )
    otra = await escena.crear("importaciones", archivo=OTRA_CARTA)
    assert (otra.json()["id"], otra.json()["estado"]) == (una.json()["id"], "fallido")
    assert len(escena.archivos()) == 1


@pytest.mark.ac("AC-25.1")
async def test_ya_sin_llave_la_repeticion_encuentra_la_que_quedo(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    una = await escena.crear("importaciones")
    monkeypatch.setattr(settings, "ANTHROPIC_API_KEY", None)
    otra = await escena.crear("importaciones")
    assert (otra.status_code, otra.json()["id"]) == (202, una.json()["id"])
    assert _codigo(await escena.crear("importaciones", OTRA)) == (503, "IMPORTACION_NO_DISPONIBLE")


@pytest.mark.ac("AC-25.1")
@pytest.mark.parametrize("donde", ["el cupo", "el cuerpo", "el almacén", "nada"])
async def test_si_la_primera_termina_a_mitad_de_la_segunda_no_hay_un_no(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, donde: str
) -> None:
    """La segunda buscó la clave antes de que la primera confirmara, y después algo suyo falla: el cupo que llenó la
    primera, una subida que no terminó, el almacén. Un «no» aquí le diría al panel que no se hizo. Con «nada» la
    segunda llega entera, y también es la misma."""
    cupo, leer, guardar = (
        importaciones.exigir_cupo,
        rutas_importaciones.subidas.leer_archivo,
        escena.almacen.guardar_privado,
    )
    primera: list[Response] = []

    async def termina_la_primera() -> None:
        monkeypatch.setattr(importaciones, "exigir_cupo", cupo)
        monkeypatch.setattr(rutas_importaciones.subidas, "leer_archivo", leer)
        monkeypatch.setattr(escena.almacen, "guardar_privado", guardar)
        primera.append(await escena.crear("importaciones"))

    async def cupo_lleno(s: AsyncSession, rid: UUID) -> None:
        await termina_la_primera()
        monkeypatch.setattr(importaciones, "MAX_EN_CURSO", 1)
        await cupo(s, rid)

    async def no_termina(*_: Any) -> bytes:
        await termina_la_primera()
        raise ErrorCarta("SUBIDA_INCOMPLETA", "La subida tardó demasiado.", 408)

    async def llega_entera(*a: Any) -> bytes:
        await termina_la_primera()
        return await leer(*a)

    async def no_guarda(*_: Any) -> None:
        await termina_la_primera()
        raise ErrorAlmacen("caído")

    if donde == "el cupo":
        monkeypatch.setattr(importaciones, "exigir_cupo", cupo_lleno)
    elif donde == "el cuerpo":
        monkeypatch.setattr(rutas_importaciones.subidas, "leer_archivo", no_termina)
    elif donde == "nada":
        monkeypatch.setattr(rutas_importaciones.subidas, "leer_archivo", llega_entera)
    else:
        monkeypatch.setattr(escena.almacen, "guardar_privado", no_guarda)
    segunda = await escena.crear("importaciones")
    assert primera[0].status_code == 202
    assert segunda.status_code == 202, segunda.text
    assert segunda.json()["id"] == primera[0].json()["id"]
    assert segunda.headers["idempotent-replay"] == "true"
    assert len(escena.archivos()) == 1


@pytest.mark.ac("AC-25.1")
async def test_a_quien_ya_no_es_suyo_no_se_le_ensena_la_que_quedo(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Le quitan el restaurante mientras la segunda sube."""
    leer = rutas_importaciones.subidas.leer_archivo

    async def le_quitan(*a: Any) -> bytes:
        monkeypatch.setattr(rutas_importaciones.subidas, "leer_archivo", leer)
        assert (await escena.crear("importaciones")).status_code == 202
        monkeypatch.setattr(importaciones.operadores, "restaurante_del_usuario", nadie)
        return CARTA

    async def nadie(*_: Any) -> None:
        return None

    monkeypatch.setattr(rutas_importaciones.subidas, "leer_archivo", le_quitan)
    assert _codigo(await escena.crear("importaciones")) == (404, "RECURSO_NO_ENCONTRADO")
    assert len(escena.archivos()) == 1


@pytest.mark.ac("AC-25.1")
async def test_un_rechazo_del_archivo_no_se_guarda(escena: Escena) -> None:
    assert _codigo(await escena.crear("importaciones", archivo=b"no es una carta")) == (
        415,
        "TIPO_NO_SOPORTADO",
    )
    assert (await escena.guardadas(), escena.archivos()) == ([], [])
    assert (await escena.crear("importaciones")).status_code == 202
