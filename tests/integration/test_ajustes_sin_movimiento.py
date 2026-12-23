"""T-4.55 · «Mesas sin movimiento» en los ajustes del restaurante (registro A4; AC-30.6, AC-30.9,
AC-30.15): `PATCH /admin/restaurantes/{rid}` guarda los tiempos y los sonidos, la lectura los trae y
el piso los sirve en cuanto se guardan.

Con dos personas guardando a la vez y con las líneas abiertas, `test_ajustes_sin_movimiento_carreras.py`;
entre dos workers de verdad, `test_avisos_dos_workers.py`.
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any
from uuid import uuid4

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import OperadorRestaurante, Restaurante, RolOperador, Usuario
from app.services import avisos, sin_movimiento
from app.services import sesion as servicio_sesion
from tests.auth_pruebas import cabecera_de as cabecera_admin
from tests.borrado_pruebas import borrado_fisico
from tests.conftest import Fabrica
from tests.personal_pruebas import cabecera_de

OP = "/api/v1/op"
A = "/api/v1/admin"

SOLO_REVISAR = {"amarillo": False, "rojo": False, "revisar": True, "cerrar_primero": False}
DE_FABRICA = {
    "amarillo_min": 20,
    "rojo_min": 40,
    "revisar_min": 80,
    "cerrar_primero_min": 120,
    "sonidos": SOLO_REVISAR,
}
MINUTOS_FUERA = "Escribe los minutos con un número entero, de 1 a 720."


class Lupe:
    """Doña Lupe en sus ajustes."""

    def __init__(self, cliente: AsyncClient, rid: object, cabecera: dict[str, str]) -> None:
        self.cliente, self.cabecera = cliente, cabecera
        self.url = f"{A}/restaurantes/{rid}"

    async def pone(self, mas: dict[str, Any] | None = None, **tiempos: Any) -> Response:
        cuerpo = {"mesas_sin_movimiento": tiempos, **(mas or {})}
        return await self.cliente.patch(self.url, headers=self.cabecera, json=cuerpo)

    async def ve(self) -> dict[str, Any]:
        respuesta = await self.cliente.get(self.url, headers=self.cabecera)
        assert respuesta.status_code == 200, respuesta.text
        visto: dict[str, Any] = respuesta.json()["mesas_sin_movimiento"]
        return visto


@pytest.fixture
def lupe(cliente: AsyncClient, restaurante: Restaurante, cabecera_operador: dict[str, str]) -> Lupe:
    return Lupe(cliente, restaurante.id, cabecera_operador)


def errores_de(respuesta: Response) -> list[tuple[str, str]]:
    assert respuesta.status_code == 422, respuesta.text
    error = respuesta.json()["error"]
    assert error["codigo"] == "PAYLOAD_INVALIDO"
    return [(e["campo"], e["mensaje"]) for e in error["detalles"]["errores"]]


# ---------------------------------------------------------------------------
# Leer y guardar
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-30.6", "AC-30.15")
async def test_un_restaurante_nuevo_trae_los_valores_de_fabrica_en_toda_lectura(
    cliente: AsyncClient, lupe: Lupe
) -> None:
    """20, 40, 80 y 120, y sólo suena revisar: al crearlo, en la lista y al verlo."""
    creado = await cliente.post(
        f"{A}/restaurantes", headers=lupe.cabecera, json={"nombre": "La Ceiba"}
    )
    assert creado.status_code == 201, creado.text
    assert creado.json()["mesas_sin_movimiento"] == DE_FABRICA
    assert await lupe.ve() == DE_FABRICA
    lista = await cliente.get(f"{A}/restaurantes", headers=lupe.cabecera)
    assert [r["mesas_sin_movimiento"] for r in lista.json()] == [DE_FABRICA, DE_FABRICA]


@pytest.mark.ac("AC-30.15")
async def test_el_escenario_de_dona_lupe(lupe: Lupe) -> None:
    """Revisar en 60 y el sonido del rojo encendido se guardan; revisar en 30 con el rojo en 40 le
    dice que revisar va después del rojo, y no guarda nada."""
    respuesta = await lupe.pone(revisar_min=60, sonidos={"rojo": True})
    assert respuesta.status_code == 200, respuesta.text
    quedo = {**DE_FABRICA, "revisar_min": 60, "sonidos": {**SOLO_REVISAR, "rojo": True}}
    assert respuesta.json()["mesas_sin_movimiento"] == quedo
    assert await lupe.ve() == quedo

    malo = await lupe.pone(
        {"nombre": "Otro nombre"}, revisar_min=30, sonidos={"amarillo": True, "revisar": False}
    )
    assert errores_de(malo) == [
        (
            "body.mesas_sin_movimiento.revisar_min",
            "Revisar va después del rojo, que está en 40 min.",
        )
    ]
    assert malo.json()["error"]["mensaje"] == "Revisar va después del rojo, que está en 40 min."
    assert await lupe.ve() == quedo
    leido = await lupe.cliente.get(lupe.url, headers=lupe.cabecera)
    assert leido.json()["nombre"] != "Otro nombre"  # todo o nada, también lo que venía al lado


@pytest.mark.ac("AC-30.15")
async def test_se_pueden_guardar_los_cuatro_tiempos_y_los_cuatro_sonidos_de_una_vez(
    lupe: Lupe,
) -> None:
    todo = {
        "amarillo_min": 717,
        "rojo_min": 718,
        "revisar_min": 719,
        "cerrar_primero_min": 720,
        "sonidos": {"amarillo": True, "rojo": True, "revisar": False, "cerrar_primero": True},
    }
    assert (await lupe.pone(**todo)).json()["mesas_sin_movimiento"] == todo
    abajo = {"amarillo_min": 1, "rojo_min": 2, "revisar_min": 3, "cerrar_primero_min": 4}
    respuesta = await lupe.pone(**abajo)
    assert respuesta.json()["mesas_sin_movimiento"] == {**todo, **abajo}


@pytest.mark.ac("AC-30.15")
@pytest.mark.parametrize(
    ("cambio", "esperados"),
    [
        ({"rojo_min": 20}, [("rojo_min", "Rojo va después del amarillo, que está en 20 min.")]),
        ({"amarillo_min": 40}, [("rojo_min", "Rojo va después del amarillo, que está en 40 min.")]),
        (
            {"revisar_min": 40},
            [("revisar_min", "Revisar va después del rojo, que está en 40 min.")],
        ),
        ({"rojo_min": 80}, [("revisar_min", "Revisar va después del rojo, que está en 80 min.")]),
        (
            {"cerrar_primero_min": 80},
            [("cerrar_primero_min", "Cerrar primero va después de revisar, que está en 80 min.")],
        ),
        (
            {"revisar_min": 120},
            [("cerrar_primero_min", "Cerrar primero va después de revisar, que está en 120 min.")],
        ),
        (
            {"amarillo_min": 200, "revisar_min": 200},
            [
                ("rojo_min", "Rojo va después del amarillo, que está en 200 min."),
                (
                    "cerrar_primero_min",
                    "Cerrar primero va después de revisar, que está en 200 min.",
                ),
            ],
        ),
    ],
)
async def test_el_orden_es_estricto_y_el_error_va_en_la_zona_que_quedo_antes(
    lupe: Lupe, cambio: dict[str, int], esperados: list[tuple[str, str]]
) -> None:
    """Dos iguales tampoco valen. El error es siempre de la zona que va después, la cambie el dueño
    a ella o a la de antes: es el renglón donde lo pinta la pantalla."""
    assert errores_de(await lupe.pone(**cambio)) == [
        (f"body.mesas_sin_movimiento.{campo}", mensaje) for campo, mensaje in esperados
    ]
    assert await lupe.ve() == DE_FABRICA


@pytest.mark.ac("AC-30.15")
@pytest.mark.parametrize("valor", [0, -5, 721, 32768, 10**30, 30.5, "30", True, None])
async def test_unos_minutos_que_no_valen_dan_el_mensaje_de_la_pantalla(
    lupe: Lupe, valor: object
) -> None:
    assert errores_de(await lupe.pone(cerrar_primero_min=valor)) == [
        ("body.mesas_sin_movimiento.cerrar_primero_min", MINUTOS_FUERA)
    ]
    assert await lupe.ve() == DE_FABRICA


@pytest.mark.ac("AC-30.15")
@pytest.mark.parametrize(
    "cuerpo",
    [
        {"mesas_sin_movimiento": None},
        {"mesas_sin_movimiento": {"sonidos": None}},
        {"mesas_sin_movimiento": {"sonidos": {"rojo": None}}},
        {"mesas_sin_movimiento": {"sonidos": {"rojo": "true"}}},
        {"mesas_sin_movimiento": {"sonidos": {"rojo": 1}}},
        {"mesas_sin_movimiento": {"sonidos": {"verde": True}}},  # el verde nunca suena
        {"mesas_sin_movimiento": {"recordatorio_min": 15}},  # de Calvin, no del dueño
        {"mesas_sin_movimiento": {"estatus_rojo_min": 50}},
    ],
)
async def test_lo_demas_que_no_vale_es_422_y_no_cambia_nada(
    lupe: Lupe, cuerpo: dict[str, Any]
) -> None:
    respuesta = await lupe.cliente.patch(lupe.url, headers=lupe.cabecera, json=cuerpo)
    assert respuesta.status_code == 422, respuesta.text
    assert await lupe.ve() == DE_FABRICA


@pytest.mark.ac("AC-30.15")
async def test_lo_cambia_quien_edita_los_ajustes_y_nadie_de_otro_restaurante(
    lupe: Lupe,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_operador: Fabrica,
    fabrica_restaurante: Fabrica,
) -> None:
    """También un gerente, que ya edita el resto de los ajustes. El dueño de otro restaurante recibe
    el 404 de siempre, igual que con un id inventado."""

    async def cabecera(de: OperadorRestaurante) -> dict[str, str]:
        usuario = await sesion.get(Usuario, de.usuario_id)
        assert usuario is not None
        return cabecera_admin(usuario.firebase_uid)

    gerente = await cabecera(await fabrica_operador(restaurante, rol=RolOperador.gerente))
    respuesta = await Lupe(lupe.cliente, restaurante.id, gerente).pone(revisar_min=70)
    assert respuesta.status_code == 200, respuesta.text
    assert (await lupe.ve())["revisar_min"] == 70

    ajeno = await cabecera(await fabrica_operador(await fabrica_restaurante()))
    for rid in (restaurante.id, uuid4()):
        negado = await Lupe(lupe.cliente, rid, ajeno).pone(revisar_min=75)
        assert (negado.status_code, negado.json()["error"]["codigo"]) == (
            404,
            "RECURSO_NO_ENCONTRADO",
        )
    assert (await lupe.ve())["revisar_min"] == 70


@pytest.mark.ac("AC-30.15")
async def test_la_lista_trae_los_tiempos_de_cada_restaurante(
    cliente: AsyncClient, lupe: Lupe
) -> None:
    """Doña Lupe tiene dos y los puso distintos: el panel los lee de la lista, al abrir."""
    otro = await cliente.post(
        f"{A}/restaurantes", headers=lupe.cabecera, json={"nombre": "La Ceiba"}
    )
    rid_otro = otro.json()["id"]
    assert (await lupe.pone(revisar_min=60)).status_code == 200
    en_el_otro = await Lupe(cliente, rid_otro, lupe.cabecera).pone(
        revisar_min=100, sonidos={"rojo": True}
    )
    assert en_el_otro.status_code == 200, en_el_otro.text
    lista = (await cliente.get(f"{A}/restaurantes", headers=lupe.cabecera)).json()
    assert {r["id"]: r["mesas_sin_movimiento"] for r in lista} == {
        lupe.url.rsplit("/", 1)[1]: {**DE_FABRICA, "revisar_min": 60},
        rid_otro: {**DE_FABRICA, "revisar_min": 100, "sonidos": {**SOLO_REVISAR, "rojo": True}},
    }


@pytest.mark.ac("AC-30.15")
async def test_con_un_slug_ocupado_tampoco_se_guardan_los_tiempos(
    lupe: Lupe, fabrica_restaurante: Fabrica
) -> None:
    """Todo o nada también cuando lo que falla es lo de al lado, que se sabe al confirmar."""
    ocupado = await fabrica_restaurante()
    respuesta = await lupe.pone(
        {"slug": ocupado.slug}, revisar_min=60, sonidos={"rojo": True, "revisar": False}
    )
    assert (respuesta.status_code, respuesta.json()["error"]["codigo"]) == (409, "CONFLICTO")
    assert await lupe.ve() == DE_FABRICA


@pytest.mark.ac("AC-30.15")
async def test_guardar_lo_mismo_no_escribe_la_fila(
    lupe: Lupe, sesion: AsyncSession, restaurante: Restaurante
) -> None:
    """Si la escribiera, la base avisaría y todos los aparatos releerían el piso para nada. `xmin` es
    la transacción que escribió la versión de la fila que se ve."""

    async def version() -> str:
        fila = await sesion.execute(
            text("SELECT xmin::text FROM ajuste_restaurante WHERE restaurante_id = :r"),
            {"r": restaurante.id},
        )
        return str(fila.scalar_one())

    cambio: dict[str, Any] = {"revisar_min": 60, "sonidos": {"rojo": True}}
    de_antes = await version()
    assert (await lupe.pone(**cambio)).status_code == 200
    escrita = await version()
    assert escrita != de_antes
    assert (await lupe.pone(**cambio)).status_code == 200
    assert (await lupe.pone(**{**DE_FABRICA, **cambio, "sonidos": {"rojo": True}})).is_success
    assert await version() == escrita


@pytest.mark.ac("AC-30.15")
async def test_sin_la_fila_de_ajustes_se_ven_los_de_fabrica_y_guardar_la_crea(
    lupe: Lupe,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_mesa: Fabrica,
    fabrica_personal: Fabrica,
) -> None:
    """La siembra la base en el alta (`tr_restaurante_siembra`): sólo falta si alguien la quitó. El
    piso también los da."""
    await fabrica_mesa(restaurante)
    marisol = await cabecera_de(sesion, await fabrica_personal(restaurante))
    async with borrado_fisico(sesion):
        await sesion.execute(
            text("DELETE FROM ajuste_restaurante WHERE restaurante_id = :r"), {"r": restaurante.id}
        )
    await sesion.commit()
    assert await lupe.ve() == DE_FABRICA == sin_movimiento.de_fabrica()
    piso = await lupe.cliente.get(f"{OP}/mesas", headers=marisol)
    assert piso.status_code == 200, piso.text
    assert piso.json()["ajustes"] == {**DE_FABRICA, "recordatorio_min": 30}
    assert (await lupe.pone(revisar_min=60)).status_code == 200
    assert await lupe.ve() == {**DE_FABRICA, "revisar_min": 60}


# ---------------------------------------------------------------------------
# Llega solo al piso (con la memoria del piso como en producción)
# ---------------------------------------------------------------------------


@pytest.fixture
def memoria_viva() -> Iterator[None]:
    avisos.memoria_piso.vida = servicio_sesion.VIDA_ESTADO_CON_ESCUCHA_SEGUNDOS
    avisos.memoria_piso.vaciar()
    yield
    avisos.memoria_piso.vida = 0.0
    avisos.memoria_piso.vaciar()


@pytest.mark.ac("AC-30.15", "AC-30.9")
async def test_al_guardar_cambia_la_version_del_piso_y_la_memoria_no_sirve_lo_viejo(
    lupe: Lupe,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_mesa: Fabrica,
    fabrica_personal: Fabrica,
    memoria_viva: None,
) -> None:
    """El teléfono de Marisol y los pedidos en vivo de Doña Lupe leen de la misma foto, que en
    producción vive 60 s en la memoria del worker. Aquí no sale el aviso de la base (la prueba no
    confirma): lo que se ve es que quien guarda ya no la lee de ahí. Guardar lo mismo no cambia
    nada."""
    await fabrica_mesa(restaurante)
    marisol = await cabecera_de(sesion, await fabrica_personal(restaurante))
    pantallas = ((f"{OP}/mesas", marisol), (f"{lupe.url}/mesas-vivo", lupe.cabecera))
    recordatorio = {"recordatorio_min": 30}

    async def leen(etags: tuple[str, ...] = ()) -> tuple[list[Response], tuple[str, ...]]:
        condiciones = [{"If-None-Match": e} for e in etags] or [{}, {}]
        leido = [
            await lupe.cliente.get(ruta, headers={**quien, **condicion})
            for (ruta, quien), condicion in zip(pantallas, condiciones, strict=True)
        ]
        return leido, tuple(r.headers["etag"] for r in leido)

    antes, etags = await leen()
    assert [r.json()["ajustes"] for r in antes] == [{**DE_FABRICA, **recordatorio}] * 2
    assert [r.status_code for r in (await leen(etags))[0]] == [304, 304]
    assert avisos.memoria_piso.obtener(restaurante.id) is not None  # la foto, caliente

    cambios: tuple[dict[str, Any], ...] = (
        {"revisar_min": 60},
        {"cerrar_primero_min": 90},
        {"amarillo_min": 10},
        {"rojo_min": 30},
        *({"sonidos": {zona: zona != "revisar"}} for zona in SOLO_REVISAR),
    )
    for cambio in cambios:
        guardado = await lupe.pone(**cambio)
        assert guardado.status_code == 200, guardado.text
        despues, nuevos = await leen(etags)
        assert [r.status_code for r in despues] == [200, 200], cambio
        esperado = {**guardado.json()["mesas_sin_movimiento"], **recordatorio}
        assert [r.json()["ajustes"] for r in despues] == [esperado] * 2, cambio
        etags = nuevos
        assert (await lupe.pone(**cambio)).status_code == 200
        assert [r.status_code for r in (await leen(etags))[0]] == [304, 304], cambio
