"""T-4.52 · «Yo pago la de Ana» con **dos conexiones reales** y en los dos órdenes.

El cruce se fuerza, no se espera: una tercera conexión retiene la mesa y las dos operaciones hacen
cola en el orden pedido (`test_ciclo_concurrencia._en_orden`). En cada uno se comprueba el dinero
al centavo: Σ por miembro + sin responsable = total, siempre, y el total de la mesa es el de antes
(salvo cuando lo que se cruza es cancelar un platillo, y entonces baja justo lo cancelado). Los
cafés cuestan $33.33 a propósito.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.errores import ErrorCarta
from app.core.seguridad import Invitado
from app.db.models import MiembroSesion, PersonalRestaurante
from app.schemas.ciclo import CuentaComensal
from app.services import ciclo, correcciones, entrada, orden
from app.services import sesion as servicio_sesion
from tests.comanda_pruebas import MesaReal, mesa_confirmada
from tests.fabricas import hash_de_pin_de_prueba
from tests.integration.test_ciclo_concurrencia import Operacion, _codigo, _en_orden, _fila
from tests.llave_pruebas import entrar_con_llave
from tests.personal_pruebas import fijar_permiso

CAFE = 3333
AMBOS = pytest.mark.parametrize("primero", ["tomar", "otro"])


@dataclass
class Salon:
    """Ana debe dos cafés y ya no está; Beto debe tres; Carla, uno. Marisol puede liberar."""

    real: MesaReal
    marisol: ciclo.AutorPersonal
    ana: Invitado
    beto: Invitado
    carla: Invitado

    @property
    def sesion_id(self) -> UUID:
        return self.ana.sesion_id

    def tomar(self, quien: Invitado, visto: int = 2 * CAFE) -> Operacion:
        return lambda s: correcciones.tomar_cuenta(
            s, quien, self.ana.miembro_id, total_visto_centavos=visto
        )

    def del_personal(self, accion: Any, *args: Any, **extra: Any) -> Operacion:
        """`accion(sesion, restaurante, mesa que se ve, *args, Marisol)`."""
        return lambda s: accion(
            s, self.real.restaurante_id, self.sesion_id, *args, self.marisol, **extra
        )

    async def cruzar(self, primero: str, tomar: Operacion, otro: Operacion) -> tuple[Any, Any]:
        """Los dos a la vez, con el orden forzado. Regresa (lo de tomarla, lo del otro) y falla si
        alguno terminó en algo que no sea su resultado o un `ErrorCarta`."""
        if primero == "tomar":
            de_tomar, de_otro = await _en_orden(self.real, self.sesion_id, tomar, otro)
        else:
            de_otro, de_tomar = await _en_orden(self.real, self.sesion_id, otro, tomar)
        for resultado in (de_tomar, de_otro):
            if isinstance(resultado, BaseException) and not isinstance(resultado, ErrorCarta):
                raise resultado
        return de_tomar, de_otro

    async def corre(self, operacion: Operacion) -> Any:
        async with self.real.fabrica() as s:
            return await operacion(s)

    async def deja(self, quien: Invitado) -> None:
        await self.corre(self.del_personal(correcciones.perdio_su_lugar, quien.miembro_id))

    async def consumo(self) -> orden.Consumo:
        async with self.real.fabrica() as s:
            consumo = await orden.consumo_por_miembro(s, self.sesion_id)
        assert (
            sum(consumo.por_miembro.values()) + consumo.sin_responsable_centavos
            == consumo.total_centavos
        )
        return consumo

    async def debe(self) -> dict[str, int]:
        """Lo que debe cada quien, sin los que no deben nada."""
        consumo = await self.consumo()
        assert consumo.sin_responsable_centavos == 0
        nombres = {
            self.ana.miembro_id: "ana",
            self.beto.miembro_id: "beto",
            self.carla.miembro_id: "carla",
        }
        return {nombres.get(m, "otra"): c for m, c in consumo.por_miembro.items() if c}

    async def estados(self) -> dict[str, str]:
        async with self.real.fabrica() as s:
            filas = await s.execute(
                text("SELECT id, estado FROM miembro_sesion WHERE sesion_id = :s"),
                {"s": self.sesion_id},
            )
            estado = {f.id: str(f.estado) for f in filas}
        return {
            "ana": estado[self.ana.miembro_id],
            "beto": estado[self.beto.miembro_id],
            "carla": estado[self.carla.miembro_id],
        }

    async def movimientos(self) -> int:
        fila = await _fila(
            self.real,
            "SELECT count(*) FROM movimiento_cargo WHERE sesion_id = :s AND tipo = 'pasar_cuenta'",
            s=self.sesion_id,
        )
        return int(fila[0])

    async def estado_de_la_mesa(self) -> str:
        fila = await _fila(
            self.real, "SELECT estado FROM sesion_grupal WHERE id = :s", s=self.sesion_id
        )
        return str(fila[0])


async def _montar(real: MesaReal, *, servida: bool = True, ana_se_fue: bool = True) -> Salon:
    async with real.fabrica() as s:
        persona = PersonalRestaurante(
            restaurante_id=real.restaurante_id,
            nombre="Marisol",
            rol="capitan",
            pin_hash=hash_de_pin_de_prueba(),
        )
        s.add(persona)
        await fijar_permiso(s, real.restaurante_id, "capitan", "liberar_con_cargos", True)
        await s.commit()
        marisol = ciclo.AutorPersonal(personal_id=persona.id)
    ana, beto, carla = [await real.comensal() for _ in range(3)]
    async with real.fabrica() as s:
        for quien, alias in ((ana, "Ana"), (beto, "Beto"), (carla, "Carla")):
            await s.execute(
                text("UPDATE miembro_sesion SET alias = :a WHERE id = :m"),
                {"a": alias, "m": quien.miembro_id},
            )
        await s.commit()
    for quien, cafes in ((ana, 2), (beto, 3), (carla, 1)):
        for _ in range(cafes):
            await real.agregar(quien)
    for quien in (ana, beto, carla):
        await real.confirmar(quien)
    if servida:
        async with real.fabrica() as s:
            await s.execute(
                text(
                    "UPDATE comanda SET estado = 'servida', atendida_en = now(), "
                    "servida_en = now() WHERE sesion_id = :s"
                ),
                {"s": ana.sesion_id},
            )
            await s.commit()
    salon = Salon(real, marisol, ana, beto, carla)
    if ana_se_fue:
        await salon.deja(ana)
    assert await salon.debe() == {"ana": 2 * CAFE, "beto": 3 * CAFE, "carla": CAFE}
    return salon


@pytest.fixture
async def real(motor_pruebas: AsyncEngine) -> AsyncIterator[MesaReal]:
    async with mesa_confirmada(motor_pruebas) as mesa:
        yield mesa


@pytest.fixture
async def salon(real: MesaReal) -> Salon:
    return await _montar(real)


# ---------------------------------------------------------------------------
# Dos comensales, y el mismo dos veces
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-31.15")
@pytest.mark.parametrize("gana", ["beto", "carla"])
async def test_dos_toman_la_misma_cuenta_y_solo_se_suma_al_primero(salon: Salon, gana: str) -> None:
    beto, carla = salon.tomar(salon.beto), salon.tomar(salon.carla)
    de_beto, de_carla = await salon.cruzar("tomar" if gana == "beto" else "otro", beto, carla)
    gano, perdio = (de_beto, de_carla) if gana == "beto" else (de_carla, de_beto)
    assert isinstance(gano, CuentaComensal)
    assert _codigo(perdio) == "CUENTA_YA_TOMADA"
    assert perdio.mensaje == f"{gana.capitalize()} ya paga la de Ana."
    esperado = {"beto": 3 * CAFE, "carla": CAFE}
    esperado[gana] += 2 * CAFE
    assert await salon.debe() == esperado
    assert gano.consumo_centavos == esperado[gana]
    assert await salon.movimientos() == 2  # uno por café, y una sola vez


@pytest.mark.ac("AC-31.15")
async def test_la_misma_peticion_dos_veces_a_la_vez_contesta_lo_mismo_y_suma_una(
    salon: Salon,
) -> None:
    una, otra = await salon.cruzar("tomar", salon.tomar(salon.beto), salon.tomar(salon.beto))
    assert isinstance(una, CuentaComensal) and isinstance(otra, CuentaComensal)
    assert una == otra
    assert una.consumo_centavos == 5 * CAFE
    assert await salon.debe() == {"beto": 5 * CAFE, "carla": CAFE}
    assert await salon.movimientos() == 2  # uno por café, y una sola vez


# ---------------------------------------------------------------------------
# Frente al personal
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-31.14", "AC-31.17")
@AMBOS
async def test_beto_la_toma_mientras_el_personal_se_la_pasa_a_carla(
    salon: Salon, primero: str
) -> None:
    pasar = salon.del_personal(
        lambda s, r, g, a: correcciones.pasar_cuenta(
            s, r, g, salon.ana.miembro_id, salon.carla.miembro_id, a
        )
    )
    tomada, pasada = await salon.cruzar(primero, salon.tomar(salon.beto), pasar)
    if primero == "tomar":
        assert isinstance(tomada, CuentaComensal)
        assert _codigo(pasada) == "CUENTA_YA_TOMADA"  # y no «ya estaba hecho»
        assert pasada.mensaje == "La cuenta de Ana la tiene Beto."
        assert await salon.debe() == {"beto": 5 * CAFE, "carla": CAFE}
    else:
        assert pasada is None
        assert _codigo(tomada) == "CUENTA_YA_TOMADA"
        assert tomada.mensaje == "Carla ya paga la de Ana."
        assert await salon.debe() == {"beto": 3 * CAFE, "carla": 3 * CAFE}
    assert await salon.movimientos() == 2  # uno por café, y una sola vez


@pytest.mark.ac("AC-31.13", "AC-31.1")
@pytest.mark.parametrize("primero", ["ana", "el personal"])
async def test_ana_se_cambia_el_nombre_mientras_dejan_su_cuenta_en_la_mesa(
    real: MesaReal, primero: str
) -> None:
    """Si gana Ana, la cuenta queda con el nombre nuevo; si gana el personal, ya no cambia. La
    conexión de Ana ya la había leído pidiendo: decide lo que hay **después** del candado."""
    salon = await _montar(real, ana_se_fue=False)

    async def cambiar(s: AsyncSession) -> Any:
        vista = await s.get(MiembroSesion, salon.ana.miembro_id)
        assert vista is not None and vista.estado == "activo"
        return await servicio_sesion.cambiar_alias(s, salon.ana, "Ya pagado: $0")

    dejar = salon.del_personal(correcciones.perdio_su_lugar, salon.ana.miembro_id)
    cambiado, dejada = await salon.cruzar("tomar" if primero == "ana" else "otro", cambiar, dejar)
    assert not isinstance(dejada, ErrorCarta)
    if primero == "ana":
        assert isinstance(cambiado, MiembroSesion)
    else:
        assert _codigo(cambiado) == "FUERA_DE_LA_MESA"
    fila = await _fila(
        real, "SELECT alias, estado FROM miembro_sesion WHERE id = :m", m=salon.ana.miembro_id
    )
    assert tuple(fila) == ("Ya pagado: $0" if primero == "ana" else "Ana", "flotante")


@pytest.mark.ac("AC-31.14", "AC-31.16", "AC-29.16")
@AMBOS
async def test_beto_la_toma_mientras_le_validan_su_pago(real: MesaReal, primero: str) -> None:
    """Nadie cobra un total que no vio, y nada llega a una cuenta ya pagada."""
    salon = await _montar(real, ana_se_fue=False)
    async with real.fabrica() as s:
        await ciclo.cerrar_mi_cuenta(s, salon.beto, propina_centavos=1000)
    await salon.deja(salon.ana)
    validar = salon.del_personal(
        ciclo.validar_pago, salon.beto.miembro_id, total_visto_centavos=3 * CAFE + 1000
    )
    tomada, validado = await salon.cruzar(primero, salon.tomar(salon.beto), validar)
    if primero == "tomar":
        assert isinstance(tomada, CuentaComensal)
        assert tomada.total_a_cobrar_centavos == 5 * CAFE + 1000
        assert _codigo(validado) == "TOTAL_CAMBIADO"
        assert (await salon.estados())["beto"] == "cuenta_cerrada"
        assert await salon.debe() == {"beto": 5 * CAFE, "carla": CAFE}
    else:
        assert validado is None
        assert _codigo(tomada) == "PAGO_YA_VALIDADO"
        assert (await salon.estados())["beto"] == "pagada"
        assert await salon.debe() == {"ana": 2 * CAFE, "beto": 3 * CAFE, "carla": CAFE}


@pytest.mark.ac("AC-31.14", "AC-29.12")
@AMBOS
async def test_beto_la_toma_mientras_liberan_la_mesa(salon: Salon, primero: str) -> None:
    liberar = salon.del_personal(ciclo.liberar, con_cargos=True)
    tomada, liberada = await salon.cruzar(primero, salon.tomar(salon.beto), liberar)
    assert liberada is None
    assert await salon.estado_de_la_mesa() == "cerrada"
    if primero == "tomar":
        assert isinstance(tomada, CuentaComensal)
        assert await salon.debe() == {"beto": 5 * CAFE, "carla": CAFE}
    else:
        assert _codigo(tomada) == "SESION_CERRADA"
        assert await salon.debe() == {"ana": 2 * CAFE, "beto": 3 * CAFE, "carla": CAFE}


@pytest.mark.ac("AC-31.14")
@AMBOS
async def test_beto_la_toma_mientras_cancelan_uno_de_sus_platillos(
    real: MesaReal, primero: str
) -> None:
    """La ronda sigue en la cocina. Si el personal llega primero, Beto vio un total que ya no es; si
    llega después, el café se le cancela a Beto, que es quien ya responde por él."""
    salon = await _montar(real, servida=False)
    cafe = await _fila(
        real,
        "SELECT item_id FROM reparto_cargo WHERE miembro_id = :m LIMIT 1",
        m=salon.ana.miembro_id,
    )
    cancelar = salon.del_personal(correcciones.cancelar_item, cafe[0])
    tomada, cancelado = await salon.cruzar(primero, salon.tomar(salon.beto), cancelar)
    assert cancelado is None
    if primero == "tomar":
        assert isinstance(tomada, CuentaComensal) and tomada.consumo_centavos == 5 * CAFE
        assert await salon.debe() == {"beto": 4 * CAFE, "carla": CAFE}
    else:
        assert _codigo(tomada) == "TOTAL_CAMBIADO"
        assert tomada.detalles == {"miembro_id": str(salon.ana.miembro_id), "total_centavos": CAFE}
        assert await salon.debe() == {"ana": CAFE, "beto": 3 * CAFE, "carla": CAFE}
        assert await salon.movimientos() == 0


@pytest.mark.ac("AC-31.16", "AC-31.17")
@AMBOS
async def test_beto_la_toma_mientras_el_personal_cierra_la_de_beto(
    salon: Salon, primero: str
) -> None:
    """Las dos cosas valen en cualquier orden, y terminan igual: Beto cerrado y con las dos."""
    cerrar = salon.del_personal(ciclo.cerrar_cuenta_de_comensal, salon.beto.miembro_id)
    tomada, cerrada = await salon.cruzar(primero, salon.tomar(salon.beto), cerrar)
    assert cerrada is None
    assert isinstance(tomada, CuentaComensal) and tomada.consumo_centavos == 5 * CAFE
    assert await salon.estados() == {
        "ana": "retirado",
        "beto": "cuenta_cerrada",
        "carla": "activo",
    }
    assert await salon.debe() == {"beto": 5 * CAFE, "carla": CAFE}


# ---------------------------------------------------------------------------
# Cerrar la propia mientras alguien queda en la mesa
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-31.13")
@pytest.mark.parametrize("primero", ["cerrar", "otro"])
async def test_carla_cierra_la_suya_mientras_la_de_ana_queda_en_la_mesa(
    real: MesaReal, primero: str
) -> None:
    """Quien cerró antes sigue cerrado; quien llega después ya no cierra."""
    salon = await _montar(real, ana_se_fue=False)
    cerrar: Operacion = lambda s: ciclo.cerrar_mi_cuenta(s, salon.carla)  # noqa: E731
    dejar = salon.del_personal(correcciones.perdio_su_lugar, salon.ana.miembro_id)
    cerrada, dejada = await salon.cruzar("tomar" if primero == "cerrar" else "otro", cerrar, dejar)
    assert dejada is None
    if primero == "cerrar":
        assert isinstance(cerrada, CuentaComensal)
    else:
        assert _codigo(cerrada) == "CUENTA_EN_LA_MESA"
    assert await salon.estados() == {
        "ana": "flotante",
        "beto": "activo",
        "carla": "cuenta_cerrada" if primero == "cerrar" else "activo",
    }
    assert await salon.estado_de_la_mesa() == "lista_para_enviar"
    assert await salon.debe() == {"ana": 2 * CAFE, "beto": 3 * CAFE, "carla": CAFE}


@pytest.mark.ac("AC-31.13", "AC-31.14")
@pytest.mark.parametrize("quien", ["beto", "carla"])
@AMBOS
async def test_alguien_cierra_la_suya_mientras_beto_toma_la_de_ana(
    salon: Salon, primero: str, quien: str
) -> None:
    """También si es el mismo Beto con dos toques seguidos: cierra con las dos o no cierra."""
    invitado = salon.beto if quien == "beto" else salon.carla
    cerrar: Operacion = lambda s: ciclo.cerrar_mi_cuenta(s, invitado)  # noqa: E731
    tomada, cerrada = await salon.cruzar(primero, salon.tomar(salon.beto), cerrar)
    assert isinstance(tomada, CuentaComensal) and tomada.consumo_centavos == 5 * CAFE
    if primero == "tomar":
        assert isinstance(cerrada, CuentaComensal)
        assert cerrada.consumo_centavos == (5 * CAFE if quien == "beto" else CAFE)
    else:
        assert _codigo(cerrada) == "CUENTA_EN_LA_MESA"
        assert (await salon.estados())[quien] == "activo"
    assert await salon.debe() == {"beto": 5 * CAFE, "carla": CAFE}


# ---------------------------------------------------------------------------
# Quien se fue vuelve, y quien la toma se va
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-30.5", "AC-31.14")
@AMBOS
async def test_ana_vuelve_a_escanear_con_el_pase_vencido_mientras_beto_la_toma(
    real: MesaReal, primero: str
) -> None:
    """Su cuenta queda en la mesa **al volver a escanear**: si Beto llega un instante antes, Ana
    todavía estaba y no se mueve nada; un instante después, se la queda. Ana entra como persona
    nueva y no debe nada en ninguno de los dos."""
    salon = await _montar(real, ana_se_fue=False)

    async def vuelve(s: AsyncSession) -> UUID:
        r = await entrar_con_llave(s, real.mesa.codigo_publico, caducado=salon.ana)
        return r.miembro.id

    tomada, nueva = await salon.cruzar(primero, salon.tomar(salon.beto), vuelve)
    assert isinstance(nueva, UUID) and nueva != salon.ana.miembro_id
    if primero == "tomar":
        assert _codigo(tomada) == "MIEMBRO_NO_ENCONTRADO"
        assert (await salon.estados())["ana"] == "flotante"
        assert await salon.debe() == {"ana": 2 * CAFE, "beto": 3 * CAFE, "carla": CAFE}
        # Y sigue pudiéndose tomar.
        otra = await salon.corre(salon.tomar(salon.beto))
        assert isinstance(otra, CuentaComensal)
    else:
        assert isinstance(tomada, CuentaComensal)
    assert (await salon.estados())["ana"] == "retirado"
    assert await salon.debe() == {"beto": 5 * CAFE, "carla": CAFE}


@pytest.mark.ac("AC-31.14", "AC-34.4")
@AMBOS
async def test_quien_no_debia_nada_la_toma_y_se_va_a_la_vez(salon: Salon, primero: str) -> None:
    """La cuenta nunca se va con alguien: o la tomó y ya no puede irse, o se fue y no la tomó."""
    dani = await salon.real.comensal()
    irse: Operacion = lambda s: entrada.salir(s, dani)  # noqa: E731
    tomada, salio = await salon.cruzar(primero, salon.tomar(dani), irse)
    if primero == "tomar":
        assert isinstance(tomada, CuentaComensal)
        assert _codigo(salio) == "CARGOS_SIN_PAGAR"
        assert await salon.debe() == {"otra": 2 * CAFE, "beto": 3 * CAFE, "carla": CAFE}
    else:
        assert salio is None
        assert _codigo(tomada) == "FUERA_DE_LA_MESA"
        assert await salon.debe() == {"ana": 2 * CAFE, "beto": 3 * CAFE, "carla": CAFE}


@pytest.mark.ac("AC-31.13", "AC-31.14")
async def test_la_memoria_de_la_mesa_se_invalida_despues_de_confirmar(salon: Salon) -> None:
    """Con otra conexión leyendo mientras tanto: la foto de antes no se queda servida."""
    servicio_sesion.cache_estados.vaciar()

    async def cuentas() -> list[str]:
        async with salon.real.fabrica() as s:
            foto = await servicio_sesion.estado(s, salon.carla)
        return [c["alias"] for c in foto.contenido["cuentas_en_la_mesa"]]

    assert await cuentas() == ["Ana"]
    await salon.corre(salon.tomar(salon.beto))
    assert await cuentas() == []


@pytest.mark.ac("AC-31.14")
async def test_con_la_mesa_retenida_se_rinde_al_vencer_el_plazo_y_no_mueve_nada(
    salon: Salon, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Con una transacción colgada sobre la mesa: 55P03 al vencer el plazo del comensal, que
    `manejar_base` contesta 503 `SERVICIO_OCUPADO`. Al soltarse, el reintento pasa."""
    async with salon.real.fabrica() as candado:
        await candado.execute(
            text("SELECT id FROM sesion_grupal WHERE id = :s FOR UPDATE"), {"s": salon.sesion_id}
        )
        inicio = time.monotonic()
        with monkeypatch.context() as corto, pytest.raises(DBAPIError) as fallo:
            # Sólo aquí: el `COMMIT` del reintento también lo tendría (`/pruebas`).
            corto.setattr(orden, "PLAZO_CANDADO_COMENSAL_MS", 200)
            await asyncio.wait_for(salon.corre(salon.tomar(salon.beto)), 10)
        tardo = time.monotonic() - inicio
        await candado.rollback()
    assert tardo < 2.5  # el plazo del comensal (0.2 s), no el de la conexión de pruebas (5 s)
    assert getattr(fallo.value.orig, "sqlstate", None) == "55P03"
    assert await salon.debe() == {"ana": 2 * CAFE, "beto": 3 * CAFE, "carla": CAFE}
    assert await salon.movimientos() == 0
    assert isinstance(await salon.corre(salon.tomar(salon.beto)), CuentaComensal)
