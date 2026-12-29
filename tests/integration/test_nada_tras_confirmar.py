"""T-4.94 · las rutas cuyo 503 el panel lee como «no se hizo» no usan la base después de confirmar (AC-40.5).

Una sentencia que pasa de su plazo sale como 503 `SERVICIO_OCUPADO`: la base la deshizo. Si la ruta ya había
confirmado y sólo leía algo para armar su respuesta, ese 503 diría «no se hizo» de algo que sí quedó. Quien
necesite leer ahí lo hace antes del `commit()`.

Son las que distinguen `noSeAplico` (el alta y el PIN de una persona), `PantallaCorreo` (el sí y el no del
correo) y `constaQueNo` (la baja de un restaurante y volver a abrirlo). Una ruta nueva que el panel lea así
entra en `RUTAS`. También aprobar un aparato: el dueño leería un error, y al repetir, que el código no sirve.
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from app.db.models import ComprobacionCorreo, OperadorRestaurante, PersonalRestaurante, Restaurante
from app.main import app
from app.services.aviso_de_baja import AvisadorDeBajas, obtener_avisador
from app.services.correo_comprobado import huellas, pase_de
from tests.auth_pruebas import cabecera_de
from tests.conftest import Fabrica
from tests.fabricas import crear_usuario

ADMIN = "/api/v1/admin"
CORREO = "hola@laceiba.example"


class Escena:
    """Un restaurante con su dueño, una persona y un correo por comprobar. Cada método es una ruta."""

    def __init__(
        self,
        cliente: AsyncClient,
        rid: Any,
        slug: str,
        cabecera: dict[str, str],
        persona: Any,
        pase: str,
    ) -> None:
        self.cliente, self.rid, self.slug, self.cabecera = cliente, rid, slug, cabecera
        self.persona, self.pase = persona, pase

    async def pide(self, metodo: str, ruta: str, cuerpo: Any = None) -> Response:
        respuesta = await self.cliente.request(
            metodo, ADMIN + ruta, json=cuerpo, headers=self.cabecera
        )
        assert respuesta.is_success, respuesta.text
        return respuesta

    async def alta(self) -> None:
        datos = {"nombre": "Rosa Gil", "rol": "mesero", "pin": "4829"}
        await self.pide("POST", f"/restaurantes/{self.rid}/personal", datos)

    async def pin(self) -> None:
        await self.pide("POST", f"/personal/{self.persona}/pin", {"pin": "4829"})

    async def aceptar(self) -> None:
        await self.pide("POST", "/correo/aceptar", {"pase": self.pase})

    async def rechazar(self) -> None:
        await self.pide("POST", "/correo/rechazar", {"pase": self.pase})

    async def baja(self) -> str:
        respuesta = await self.pide(
            "POST", f"/restaurantes/{self.rid}/baja", {"nombre": "La Ceiba"}
        )
        return str(respuesta.json()["id"])

    async def editar(self) -> None:
        await self.pide("PATCH", f"/personal/{self.persona}", {"nombre": "Luis Ortega"})

    async def aprobar(self) -> None:
        pedido = await self.cliente.post("/api/v1/op/aparatos/codigo", json={"slug": self.slug})
        datos = {"codigo": pedido.json()["codigo"], "nombre": "Barra"}
        await self.pide("POST", f"/restaurantes/{self.rid}/aparatos", datos)


RUTAS: dict[str, Callable[[Escena], Awaitable[Any]]] = {
    "el alta de una persona": Escena.alta,
    "su PIN": Escena.pin,
    "el sí del correo": Escena.aceptar,
    "el no del correo": Escena.rechazar,
    "la baja del restaurante": Escena.baja,
    "aprobar un aparato": Escena.aprobar,
}


@pytest.fixture
async def escena(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_restaurante: Fabrica,
    fabrica_personal: Fabrica,
) -> AsyncIterator[Escena]:
    restaurante: Restaurante = await fabrica_restaurante(nombre="La Ceiba", email=CORREO)
    usuario = await crear_usuario(sesion)
    sesion.add(
        OperadorRestaurante(usuario_id=usuario.id, restaurante_id=restaurante.id, rol="propietario")
    )
    persona: PersonalRestaurante = await fabrica_personal(restaurante, nombre="Luis")
    suyas = huellas(CORREO)
    assert suyas is not None
    envio = ComprobacionCorreo(
        restaurante_id=restaurante.id,
        usuario_id=usuario.id,
        motivo="comprobacion",
        huella=suyas.exacta,
        huella_buzon=suyas.buzon,
    )
    sesion.add(envio)
    await sesion.commit()
    app.dependency_overrides[obtener_avisador] = lambda: AvisadorDeBajas(None, None)
    try:
        yield Escena(
            cliente,
            restaurante.id,
            restaurante.slug,
            cabecera_de(usuario.firebase_uid),
            persona.id,
            pase_de(envio.id, restaurante.id, suyas.exacta),
        )
    finally:
        app.dependency_overrides.pop(obtener_avisador, None)


@pytest.fixture
def lo_que_pasa(conexion_pruebas: AsyncConnection) -> Any:
    """Cada sentencia y cada `COMMIT`, en orden. En las pruebas confirmar es soltar un savepoint."""
    pasos: list[str] = []

    def anota(_c: Any, _cur: Any, sentencia: str, *_: Any) -> None:
        if sentencia.startswith("RELEASE SAVEPOINT"):
            pasos.append("COMMIT")
        elif not sentencia.startswith(("SAVEPOINT", "ROLLBACK TO")):
            pasos.append(sentencia)

    conexion = conexion_pruebas.sync_connection
    event.listen(conexion, "before_cursor_execute", anota)
    yield pasos
    event.remove(conexion, "before_cursor_execute", anota)


@pytest.mark.ac("AC-40.5")
@pytest.mark.parametrize("ruta", RUTAS)
async def test_lo_ultimo_que_le_pide_a_la_base_es_confirmar(
    escena: Escena, lo_que_pasa: list[str], ruta: str
) -> None:
    lo_que_pasa.clear()
    await RUTAS[ruta](escena)
    assert len(lo_que_pasa) > 1 and lo_que_pasa[-1] == "COMMIT", lo_que_pasa[-1]


@pytest.mark.ac("AC-40.5")
async def test_volver_a_abrirlo_tambien(escena: Escena, lo_que_pasa: list[str]) -> None:
    baja = await escena.baja()
    lo_que_pasa.clear()
    await escena.pide("POST", f"/bajas/{baja}/reabrir")
    assert len(lo_que_pasa) > 1 and lo_que_pasa[-1] == "COMMIT", lo_que_pasa[-1]


async def test_control_una_ruta_que_si_lee_despues_se_nota(
    escena: Escena, lo_que_pasa: list[str]
) -> None:
    """Editar a una persona relee su fila tras confirmar (`cambiar_personal`). El panel no lee su 503 como
    un «no»: sólo enseña el mensaje. Si un día deja de releerla, hace falta otro control."""
    lo_que_pasa.clear()
    await escena.editar()
    assert "COMMIT" in lo_que_pasa and lo_que_pasa[-1].startswith("SELECT")
