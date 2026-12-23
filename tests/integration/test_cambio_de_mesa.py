"""T-4.45: «Cambiarme a esta mesa» en un solo paso (Spec 001, US-34; AC-34.6).

Ana está en la mesa 3 de La Ceiba con dos tacos confirmados y sin enviar (Beto, su compañero de
mesa, todavía arma lo suyo). Carla está en la 8. Ana manda `cambiarme` con la llave de la 8:

- si la 8 la acepta y nada la detiene en la 3, sale de la 3 y entra a la 8 en una transacción;
- si no, **no cambia nada**: ni sus mesas, ni su orden, ni la llave, ni su cookie. Lo único que
  puede quedar es el intento de cifras equivocado, que se cuenta como siempre (AC-42.8);
- si la respuesta se pierde, su pase de antes encuentra el lugar nuevo, con la misma
  `Idempotency-Key` o con otra.

Las carreras con dos conexiones de verdad están en `test_cambio_de_mesa_carreras.py`.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.idempotencia import CABECERA_REPETICION
from app.core.seguridad import Invitado, verificar_token_invitado
from app.db.models import EstadoComanda, LlaveMesa, Mesa, MiembroSesion, Restaurante, SesionGrupal
from app.services import ciclo, entrada, llaves, tope_entradas
from app.services import sesion as servicio_sesion
from tests.cambio_de_mesa_pruebas import (
    como_quedo_la_mesa,
    foto_de_las_mesas,
    intentos,
    sin_los_intentos,
)
from tests.comanda_pruebas import agregar, codigo, comandas_de, confirmar, deshacer
from tests.entrada_pruebas import (
    escanear,
    poner_estado_miembro,
    poner_estado_sesion,
    valor_de,
)
from tests.invitado_pruebas import P, con_token, estado
from tests.llave_pruebas import SIN_LLAVE, llave_del_personal, llaves_de_prueba


@dataclass
class Mundo:
    cliente: AsyncClient
    sesion: AsyncSession
    restaurante_id: UUID
    mesas: dict[str, UUID]
    codigos: dict[str, str]
    tacos: UUID
    ana: str = ""
    beto: str = ""
    carla: str = ""

    async def mesa(self, cual: str) -> Mesa:
        mesa = await self.sesion.get(Mesa, self.mesas[cual], populate_existing=True)
        assert mesa is not None
        return mesa

    async def llave(self, cual: str = "ocho", **valores: Any) -> llaves.LlaveDada:
        return await llave_del_personal(self.sesion, await self.mesa(cual), **valores)

    async def sentar(self, cual: str) -> str:
        respuesta = await escanear(self.cliente, self.codigos[cual])
        assert respuesta.status_code == 200, respuesta.text
        token = valor_de(respuesta, "carta_invitado")
        assert token
        return token

    async def unirse(self, token: str | None, clave: str | None = None, **cuerpo: Any) -> Response:
        """`POST /p/sesion/entrar` tal cual: el cliente de pruebas no pone ninguna llave."""
        cabeceras = {**con_token(token), SIN_LLAVE: "1"}
        if clave is not None:
            cabeceras["Idempotency-Key"] = clave
        return await self.cliente.post(f"{P}/sesion/entrar", json=cuerpo, headers=cabeceras)

    async def cambiar(self, token: str | None, clave: str | None = None, **cuerpo: Any) -> Response:
        return await self.unirse(token, clave, cambiarme=True, **cuerpo)

    async def foto(self) -> Any:
        return await foto_de_las_mesas(self.sesion, *self.mesas.values())

    async def versiones(self) -> list[str]:
        """El ETag de `GET /p/sesion` de cada quien, leído de la base y no de la memoria."""
        servicio_sesion.cache_estados.vaciar()
        etags = []
        for token in (self.ana, self.beto, self.carla):
            respuesta = await estado(self.cliente, token)
            etags.append(respuesta.headers.get("etag") or str(respuesta.status_code))
        return etags

    async def miembro(self, token: str) -> MiembroSesion:
        fila = await self.sesion.get(MiembroSesion, de(token).miembro_id, populate_existing=True)
        assert fila is not None
        return fila

    async def fila_llave(self, llave_id: UUID) -> LlaveMesa:
        fila = await self.sesion.get(LlaveMesa, llave_id, populate_existing=True)
        assert fila is not None
        return fila

    async def orden_de(self, token: str) -> tuple[str, int] | None:
        """El estado de su orden y cuántos ítems tiene."""
        fila = (
            await self.sesion.execute(
                text(
                    "SELECT o.estado::text, (SELECT count(*) FROM item_orden i "
                    "WHERE i.orden_id = o.id) FROM orden_personal o WHERE o.miembro_id = :m"
                ),
                {"m": de(token).miembro_id},
            )
        ).first()
        return None if fila is None else (fila[0], int(fila[1]))

    async def en_lugar(self, cual: str) -> int:
        return int(
            await self.sesion.scalar(
                text(
                    "SELECT count(*) FROM miembro_sesion m JOIN sesion_grupal g "
                    "ON g.id = m.sesion_id WHERE g.mesa_id = :m AND g.estado <> 'cerrada' "
                    "AND m.estado NOT IN ('retirado', 'flotante')"
                ),
                {"m": self.mesas[cual]},
            )
            or 0
        )

    async def sql(self, consulta: str, **valores: Any) -> None:
        await self.sesion.execute(text(consulta), valores)
        await self.sesion.commit()


def de(token: str) -> Invitado:
    return verificar_token_invitado(token)


@pytest.fixture
async def mundo(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_restaurante: Any,
    fabrica_mesa: Any,
    fabrica_categoria: Any,
    fabrica_platillo: Any,
) -> Mundo:
    ceiba = await fabrica_restaurante(nombre="La Ceiba")
    faro = await fabrica_restaurante(nombre="El Faro")
    mesas = {
        "tres": await fabrica_mesa(ceiba, numero=3),
        "ocho": await fabrica_mesa(ceiba, numero=8),
        "nueve": await fabrica_mesa(ceiba, numero=9),  # libre
        "faro": await fabrica_mesa(faro, numero=1),  # libre, de otro restaurante
    }
    categoria = await fabrica_categoria(ceiba)
    tacos = await fabrica_platillo(ceiba, categoria, nombre="Tacos")
    m = Mundo(
        cliente,
        sesion,
        ceiba.id,
        {k: v.id for k, v in mesas.items()},
        {k: v.codigo_publico for k, v in mesas.items()},
        tacos.id,
    )
    m.ana, m.beto = await m.sentar("tres"), await m.sentar("tres")
    m.carla = await m.sentar("ocho")
    assert (await agregar(cliente, m.ana, m.tacos, 2)).status_code == 201
    assert (await agregar(cliente, m.beto, m.tacos)).status_code == 201
    assert (await confirmar(cliente, m.ana)).status_code == 200  # falta Beto: no sale nada
    return m


# ---------------------------------------------------------------------------
# El cambio
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-34.6")
@pytest.mark.parametrize("via", ["qr", "cifras"])
async def test_sale_de_la_tres_y_entra_a_la_ocho_en_el_mismo_toque(mundo: Mundo, via: str) -> None:
    dada = await mundo.llave()
    con = (
        {"llave": dada.token}
        if via == "qr"
        else {"codigo_mesa": mundo.codigos["ocho"], "cifras": dada.cifras}
    )
    # Quien se queda y quien la recibe ya tienen su foto en la memoria del worker: si el cambio no
    # invalida las dos sesiones, abajo leerían la de antes.
    for token in (mundo.beto, mundo.carla):
        assert (await estado(mundo.cliente, token)).status_code == 200

    respuesta = await mundo.cambiar(
        mundo.ana, **con, orden=[{"platillo_id": str(mundo.tacos), "cantidad": 1}]
    )
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["sesion"]["mesa"]["numero"] == 8
    assert CABECERA_REPETICION not in respuesta.headers
    nueva = valor_de(respuesta, "carta_invitado")
    assert nueva and de(nueva).miembro_id != de(mundo.ana).miembro_id
    assert de(nueva).sesion_id == de(mundo.carla).sesion_id

    antes, ahora = await mundo.miembro(mundo.ana), await mundo.miembro(nueva)
    assert antes.estado == "retirado" and antes.retirado_en is not None
    assert ahora.estado == "activo" and ahora.via_entrada == via
    assert await mundo.orden_de(mundo.ana) == ("armando", 1)  # lo confirmado no se lo lleva
    assert await mundo.orden_de(nueva) == ("armando", 1)  # lo armado sí sube
    fila = await mundo.fila_llave(dada.id)
    assert fila.entradas_qr + fila.entradas_cifras == 1

    # Las dos mesas ya lo saben.
    en_la_tres = (await estado(mundo.cliente, mundo.beto)).json()["miembros"]
    en_la_ocho = (await estado(mundo.cliente, mundo.carla)).json()["miembros"]
    assert [m["id"] for m in en_la_tres] == [str(de(mundo.beto).miembro_id)]
    assert str(de(nueva).miembro_id) in [m["id"] for m in en_la_ocho]
    # Su pase de antes ya no es de la 3 (AC-31.1); el nuevo es de la 8.
    assert codigo(await estado(mundo.cliente, mundo.ana)) == (403, "FUERA_DE_LA_MESA")
    assert (await estado(mundo.cliente, nueva)).status_code == 200


@pytest.mark.ac("AC-34.6")
@pytest.mark.parametrize("destino", ["nueve", "faro"])
async def test_a_una_mesa_libre_o_de_otro_restaurante(mundo: Mundo, destino: str) -> None:
    dada = await mundo.llave(destino)
    respuesta = await mundo.cambiar(mundo.ana, llave=dada.token)
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["miembro"]["rol"] == "host"  # abre la mesa (AC-42.7)
    assert await mundo.en_lugar(destino) == 1
    assert await mundo.en_lugar("tres") == 1  # Beto
    assert (await mundo.miembro(mundo.ana)).estado == "retirado"


@pytest.mark.ac("AC-34.6", "AC-42.13")
async def test_por_la_ventana_de_la_variante_comoda_tambien(mundo: Mundo) -> None:
    await mundo.sql(
        "UPDATE restaurante SET variante_entrada = 'comoda' WHERE id = :r", r=mundo.restaurante_id
    )
    respuesta = await mundo.cambiar(mundo.ana, codigo_mesa=mundo.codigos["ocho"])
    assert respuesta.status_code == 200, respuesta.text
    assert await mundo.en_lugar("ocho") == 2 and await mundo.en_lugar("tres") == 1


@pytest.mark.ac("AC-34.6")
async def test_quien_esta_libre_entra_normal(mundo: Mundo) -> None:
    """`cambiarme` no estorba a quien no está en ninguna mesa, ni saca de la suya a quien usa la
    llave de su propia mesa (la reanuda y no gasta lugar, AC-01.4)."""
    dada = await mundo.llave()
    assert (await mundo.cambiar(None, llave=dada.token)).status_code == 200
    await poner_estado_miembro(mundo.sesion, de(mundo.beto).miembro_id, "retirado")
    assert (await mundo.cambiar(mundo.beto, llave=dada.token)).status_code == 200
    assert (await mundo.fila_llave(dada.id)).entradas_qr == 2

    propia = await mundo.cambiar(mundo.carla, llave=dada.token)
    assert propia.status_code == 200
    assert propia.json()["miembro"]["id"] == str(de(mundo.carla).miembro_id)
    assert (await mundo.fila_llave(dada.id)).entradas_qr == 2


@pytest.mark.ac("AC-34.1", "AC-34.6")
@pytest.mark.parametrize("extra", [{}, {"cambiarme": False}])
async def test_sin_el_campo_responde_como_hoy(mundo: Mundo, extra: dict[str, Any]) -> None:
    """ADR-016: el teléfono de antes no lo manda y recibe el mismo 409, sin que nada cambie."""
    dada = await mundo.llave()
    foto = await mundo.foto()
    respuesta = await mundo.unirse(mundo.ana, llave=dada.token, **extra)
    assert codigo(respuesta) == (409, "YA_EN_OTRA_MESA")
    detalles = respuesta.json()["error"]["detalles"]
    assert detalles["mesa_numero"] == 3 and detalles["puede_cambiarse"] is True
    assert await mundo.foto() == foto


@pytest.mark.ac("AC-34.6")
@pytest.mark.parametrize("valor", ["true", 1, None])
async def test_cambiarme_es_un_booleano_y_nada_mas(mundo: Mundo, valor: Any) -> None:
    dada = await mundo.llave()
    respuesta = await mundo.unirse(mundo.ana, llave=dada.token, cambiarme=valor)
    assert codigo(respuesta) == (422, "PAYLOAD_INVALIDO")


# ---------------------------------------------------------------------------
# Un rechazo no deja rastro
# ---------------------------------------------------------------------------

Preparar = Callable[[Mundo], Awaitable[dict[str, Any]]]


async def _llena(m: Mundo) -> dict[str, Any]:
    dada = await m.llave()
    await m.sql(
        "UPDATE ajuste_restaurante SET max_comensales = 1 WHERE restaurante_id = :r",
        r=m.restaurante_id,
    )
    return {"llave": dada.token}


def _con_la_mesa(como: str) -> Preparar:
    async def preparar(m: Mundo) -> dict[str, Any]:
        dada = await m.llave()
        await poner_estado_sesion(m.sesion, de(m.carla).sesion_id, como)
        return {"llave": dada.token}

    return preparar


async def _vencida(m: Mundo) -> dict[str, Any]:
    dada = await m.llave()
    await m.sql(
        "UPDATE llave_mesa SET creada_en = now() - interval '1 hour', "
        "vence_en = now() - interval '57 minutes' WHERE id = :l",
        l=dada.id,
    )
    return {"llave": dada.token}


async def _vencida_de_mesa_libre(m: Mundo) -> dict[str, Any]:
    dada = await m.llave("nueve")
    await m.sql(
        "UPDATE llave_mesa SET creada_en = now() - interval '1 hour', "
        "vence_en = now() - interval '57 minutes' WHERE id = :l",
        l=dada.id,
    )
    return {"llave": dada.token}


async def _sin_lugares(m: Mundo) -> dict[str, Any]:
    dada = await m.llave(cupo=1)
    assert (await m.unirse(None, llave=dada.token)).status_code == 200
    return {"llave": dada.token}


async def _sustituida(m: Mundo) -> dict[str, Any]:
    vieja = await m.llave()
    await m.llave()
    return {"codigo_mesa": m.codigos["ocho"], "cifras": vieja.cifras}


async def _cifras_malas(m: Mundo) -> dict[str, Any]:
    dada = await m.llave()
    malas = f"{(int(dada.cifras) + 1) % 10**6:06d}"
    return {"codigo_mesa": m.codigos["ocho"], "cifras": malas}


async def _entrada_cerrada(m: Mundo) -> dict[str, Any]:
    """La llave de un compañero no abre una mesa con la entrada cerrada (lectura 8)."""
    dada = await llaves.dar_del_comensal(m.sesion, de(m.carla))
    autor = await llaves_de_prueba.dueno(m.sesion, await m.mesa("ocho"))
    await entrada.cambiar_entrada(m.sesion, m.restaurante_id, de(m.carla).sesion_id, True, autor)
    return {"llave": dada.token}


async def _dador_de_baja(m: Mundo) -> dict[str, Any]:
    dada = await m.llave()
    await m.sql(
        "UPDATE operador_restaurante SET activo = false WHERE restaurante_id = :r",
        r=m.restaurante_id,
    )
    return {"llave": dada.token}


async def _mesa_liberada(m: Mundo) -> dict[str, Any]:
    """La llave se dio para el grupo que ya se fue: la 8 está libre y no se vuelve a abrir."""
    dada = await m.llave()
    autor = await llaves_de_prueba.dueno(m.sesion, await m.mesa("ocho"))
    await ciclo.liberar(m.sesion, m.restaurante_id, de(m.carla).sesion_id, autor)
    return {"llave": dada.token}


async def _sin_llave(m: Mundo) -> dict[str, Any]:
    return {"codigo_mesa": m.codigos["ocho"]}


async def _mesa_que_no_existe(m: Mundo) -> dict[str, Any]:
    return {"codigo_mesa": "x" * 22, "cifras": "482913"}


def _con_cargos(cocina: EstadoComanda, destino: str) -> Preparar:
    """La ronda de la 3 ya salió: Ana responde por sus tacos y no puede irse (AC-34.4)."""

    async def preparar(m: Mundo) -> dict[str, Any]:
        assert (await confirmar(m.cliente, m.beto)).status_code == 200
        if cocina is not EstadoComanda.abierta:
            await m.sql(
                "UPDATE comanda SET estado = 'atendida', atendida_en = now() WHERE sesion_id = :s",
                s=de(m.ana).sesion_id,
            )
        return {"llave": (await m.llave(destino)).token}

    return preparar


async def _llena_y_con_cargos(m: Mundo) -> dict[str, Any]:
    await _con_cargos(EstadoComanda.abierta, "ocho")(m)
    return await _llena(m)


RECHAZOS: dict[str, tuple[Preparar, int, str]] = {
    "llena": (_llena, 409, "SESION_LLENA"),
    "cuenta_cerrada": (_con_la_mesa("cuenta_cerrada"), 409, "MESA_CERRANDO_CUENTA"),
    "pagada": (_con_la_mesa("pagada"), 409, "MESA_CERRANDO_CUENTA"),
    "llave_vencida": (_vencida, 409, "LLAVE_VENCIDA"),
    "llave_vencida_mesa_libre": (_vencida_de_mesa_libre, 409, "LLAVE_VENCIDA"),
    "llave_sin_lugares": (_sin_lugares, 409, "LLAVE_VENCIDA"),
    "cifras_sustituidas": (_sustituida, 409, "LLAVE_VENCIDA"),
    "cifras_malas": (_cifras_malas, 409, "CODIGO_INCORRECTO"),
    "entrada_cerrada": (_entrada_cerrada, 409, "LLAVE_VENCIDA"),
    "dador_de_baja": (_dador_de_baja, 409, "LLAVE_VENCIDA"),
    "mesa_liberada": (_mesa_liberada, 409, "LLAVE_VENCIDA"),
    "sin_llave": (_sin_llave, 409, "LLAVE_NECESARIA"),
    "mesa_que_no_existe": (_mesa_que_no_existe, 404, "MESA_NO_ENCONTRADA"),
    "por_servir": (_con_cargos(EstadoComanda.abierta, "ocho"), 409, "CARGOS_SIN_PAGAR"),
    "por_pagar": (_con_cargos(EstadoComanda.atendida, "ocho"), 409, "CARGOS_SIN_PAGAR"),
    "por_pagar_mesa_libre": (_con_cargos(EstadoComanda.atendida, "nueve"), 409, "CARGOS_SIN_PAGAR"),
    "por_pagar_otro_restaurante": (
        _con_cargos(EstadoComanda.atendida, "faro"),
        409,
        "CARGOS_SIN_PAGAR",
    ),
    # Si fallan las dos cosas manda la mesa nueva: se comprueba primero (AC-34.6).
    "llena_y_con_cargos": (_llena_y_con_cargos, 409, "SESION_LLENA"),
}


@pytest.mark.ac("AC-34.6")
@pytest.mark.parametrize("motivo", list(RECHAZOS))
async def test_un_rechazo_no_cambia_nada(mundo: Mundo, motivo: str) -> None:
    preparar, http, esperado = RECHAZOS[motivo]
    cuerpo = await preparar(mundo)
    foto, versiones = await mundo.foto(), await mundo.versiones()

    respuesta = await mundo.cambiar(
        mundo.ana,
        str(uuid4()),
        **cuerpo,
        orden=[{"platillo_id": str(mundo.tacos), "cantidad": 1}],
    )

    assert codigo(respuesta) == (http, esperado), respuesta.text
    assert respuesta.headers.get_list("set-cookie") == []
    despues = await mundo.foto()
    if motivo == "cifras_malas":
        assert sum(intentos(despues)) == sum(intentos(foto)) + 1  # AC-42.8: se cuenta, una vez
        assert sin_los_intentos(despues) == sin_los_intentos(foto)
    else:
        assert despues == foto
    assert await mundo.versiones() == versiones
    # Sigue en la 3 y su mesa le contesta con su pase de siempre.
    vuelve = await mundo.unirse(mundo.ana, codigo_mesa=mundo.codigos["tres"])
    assert vuelve.status_code == 200
    assert vuelve.json()["miembro"]["id"] == str(de(mundo.ana).miembro_id)


@pytest.mark.ac("AC-34.6")
async def test_el_escenario_de_la_spec(mundo: Mundo) -> None:
    """Ana en la 3 con dos tacos confirmados y la 8 llena: lee que la 8 está llena, sigue en la 3
    y sus tacos siguen confirmados; con lugar, se cambia **con la misma llave**."""
    cuerpo = await _llena(mundo)
    respuesta = await mundo.cambiar(mundo.ana, **cuerpo)
    error = respuesta.json()["error"]
    assert error["codigo"] == "SESION_LLENA"
    # Quien llega por el QR de una llave no sabe a qué mesa lo mandaba: se la dice.
    assert error["detalles"]["mesa_numero"] == 8
    assert await mundo.orden_de(mundo.ana) == ("confirmada", 1)
    mia = (await estado(mundo.cliente, mundo.ana)).json()
    assert mia["mi_orden"]["estado"] == "confirmada"
    assert mia["mi_orden"]["items"][0]["cantidad"] == 2

    await poner_estado_miembro(mundo.sesion, de(mundo.carla).miembro_id, "retirado")
    servicio_sesion.cache_estados.vaciar()
    assert (await mundo.cambiar(mundo.ana, **cuerpo)).status_code == 200


@pytest.mark.ac("AC-34.6")
async def test_la_cuenta_cerrada_tambien_dice_que_mesa_es(mundo: Mundo) -> None:
    cuerpo = await _con_la_mesa("cuenta_cerrada")(mundo)
    con = (await mundo.cambiar(mundo.ana, **cuerpo)).json()["error"]["detalles"]
    assert con["mesa_numero"] == 8
    sin = (await mundo.unirse(None, **cuerpo)).json()["error"]["detalles"]
    assert "mesa_numero" not in sin  # a quien no se cambia, lo de siempre


@pytest.mark.ac("AC-34.6", "AC-42.3")
async def test_unas_cifras_malas_responden_lo_mismo_con_la_mesa_libre_abierta_o_cerrada(
    mundo: Mundo,
) -> None:
    respuestas = []
    for cual in ("nueve", "ocho"):
        respuestas.append(
            await mundo.cambiar(mundo.ana, codigo_mesa=mundo.codigos[cual], cifras="000000")
        )
    await poner_estado_sesion(mundo.sesion, de(mundo.carla).sesion_id, "cuenta_cerrada")
    respuestas.append(
        await mundo.cambiar(mundo.ana, codigo_mesa=mundo.codigos["ocho"], cifras="000000")
    )
    errores = [r.json()["error"] for r in respuestas]
    assert {e["codigo"] for e in errores} == {"CODIGO_INCORRECTO"}
    assert all(e["detalles"] == {} for e in errores)


@pytest.mark.ac("AC-34.6", "AC-33.9")
async def test_un_rechazo_por_la_ventana_devuelve_su_lugar_en_el_tope_por_red(
    mundo: Mundo,
) -> None:
    """El tope vive en la memoria del worker, no en la foto: también queda como estaba."""
    await mundo.sql(
        "UPDATE restaurante SET variante_entrada = 'comoda' WHERE id = :r", r=mundo.restaurante_id
    )
    await _con_cargos(EstadoComanda.abierta, "ocho")(mundo)
    antes = len(tope_entradas.tope)
    respuesta = await mundo.cambiar(mundo.ana, codigo_mesa=mundo.codigos["ocho"])
    assert codigo(respuesta) == (409, "CARGOS_SIN_PAGAR")
    assert len(tope_entradas.tope) == antes


# ---------------------------------------------------------------------------
# La mesa de la que se va: lo mismo que «salir de la mesa»
# ---------------------------------------------------------------------------


async def _sin_mas(m: Mundo) -> None:
    """Ana confirmada, Beto armando: su orden vuelve a `armando` y no sale nada."""


async def _solo_faltaba_ana(m: Mundo) -> None:
    assert (await deshacer(m.cliente, m.ana)).status_code == 200
    assert (await confirmar(m.cliente, m.beto)).status_code == 200


async def _las_demas_cuentas_cerradas(m: Mundo) -> None:
    # Ana vuelve a armar: si no, al cerrar Beto la ronda sale con sus tacos y ya no puede irse.
    assert (await deshacer(m.cliente, m.ana)).status_code == 200
    await ciclo.cerrar_mi_cuenta(m.sesion, de(m.beto), pendientes="descartar")


async def _con_su_cuenta_cerrada(m: Mundo) -> None:
    await ciclo.cerrar_mi_cuenta(m.sesion, de(m.ana), pendientes="descartar")


SALIDAS = {
    "sin_mas": _sin_mas,
    "solo_faltaba_ana": _solo_faltaba_ana,
    "las_demas_cuentas_cerradas": _las_demas_cuentas_cerradas,
    "con_su_cuenta_cerrada": _con_su_cuenta_cerrada,
}


@pytest.fixture
async def gemelo(mundo: Mundo, fabrica_mesa: Any, sesion: AsyncSession) -> Mundo:
    """Otra mesa igual a la 3 de `mundo` (Ana y Beto otra vez), para la salida de siempre."""
    ceiba = await sesion.get(Restaurante, mundo.restaurante_id)
    otra = await fabrica_mesa(ceiba, numero=30)
    g = Mundo(
        mundo.cliente,
        sesion,
        mundo.restaurante_id,
        {**mundo.mesas, "tres": otra.id},
        {**mundo.codigos, "tres": otra.codigo_publico},
        mundo.tacos,
    )
    g.ana, g.beto, g.carla = await g.sentar("tres"), await g.sentar("tres"), mundo.carla
    assert (await agregar(g.cliente, g.ana, g.tacos, 2)).status_code == 201
    assert (await agregar(g.cliente, g.beto, g.tacos)).status_code == 201
    assert (await confirmar(g.cliente, g.ana)).status_code == 200
    return g


@pytest.mark.ac("AC-34.4", "AC-34.6")
@pytest.mark.parametrize("caso", list(SALIDAS))
async def test_la_mesa_anterior_queda_igual_que_si_hubiera_salido(
    mundo: Mundo, gemelo: Mundo, caso: str
) -> None:
    for m in (mundo, gemelo):
        await SALIDAS[caso](m)
    assert await como_quedo_la_mesa(mundo.sesion, mundo.mesas["tres"]) == await como_quedo_la_mesa(
        gemelo.sesion, gemelo.mesas["tres"]
    )
    dada = await mundo.llave()
    assert (await mundo.cambiar(mundo.ana, llave=dada.token)).status_code == 200
    salir = await gemelo.cliente.post(f"{P}/mesa/salir", headers=con_token(gemelo.ana))
    assert salir.status_code == 204
    con_cambio = await como_quedo_la_mesa(mundo.sesion, mundo.mesas["tres"])
    con_salir = await como_quedo_la_mesa(gemelo.sesion, gemelo.mesas["tres"])
    assert con_cambio == con_salir
    assert ("comensal_retirado", "comensal", False) in con_cambio["marcas"]


@pytest.mark.ac("AC-34.6", "AC-12.1")
async def test_si_solo_faltaba_ana_la_ronda_de_la_tres_sale_al_irse(mundo: Mundo) -> None:
    await _solo_faltaba_ana(mundo)
    tres = de(mundo.ana).sesion_id
    assert await comandas_de(mundo.sesion, tres) == []
    dada = await mundo.llave()
    assert (await mundo.cambiar(mundo.ana, llave=dada.token)).status_code == 200
    (comanda,) = await comandas_de(mundo.sesion, tres)
    assert comanda.secuencia == 1
    assert await mundo.orden_de(mundo.beto) == ("enviada", 1)
    assert await mundo.orden_de(mundo.ana) == ("armando", 1)


@pytest.mark.ac("AC-34.6", "AC-29.4")
async def test_si_las_demas_cuentas_estan_cerradas_la_tres_avanza(mundo: Mundo) -> None:
    await _las_demas_cuentas_cerradas(mundo)
    dada = await mundo.llave()
    assert (await mundo.cambiar(mundo.ana, llave=dada.token)).status_code == 200
    tres = await mundo.sesion.get(SesionGrupal, de(mundo.ana).sesion_id, populate_existing=True)
    assert tres is not None and tres.estado == "cuenta_cerrada"


# ---------------------------------------------------------------------------
# La respuesta que se pierde
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-34.6", "AC-42.6")
@pytest.mark.parametrize(
    "como", ["misma_clave", "otra_clave", "sin_clave", "sin_campo", "sin_llave"]
)
async def test_si_la_respuesta_se_pierde_repetir_da_la_misma_entrada(
    mundo: Mundo, como: str
) -> None:
    """El teléfono conserva el pase de la 3. La llave era de una persona y ya no tiene lugares:
    sin la repetición, Ana quedaría fuera de las dos mesas y su lugar en la 8 sería un fantasma
    que detiene la ronda."""
    dada = await mundo.llave(cupo=1)
    armado = [
        {"platillo_id": str(mundo.tacos), "cantidad": 1},
        {"platillo_id": str(uuid4()), "cantidad": 1},  # ya no existe: no sube
    ]
    primera = await mundo.cambiar(mundo.ana, "clave-1", llave=dada.token, orden=armado)
    assert primera.status_code == 200
    foto = await mundo.foto()

    clave = {"misma_clave": "clave-1", "sin_clave": None}.get(como, "clave-2")
    if como == "sin_llave":  # recargó y volvió a escanear la 8
        otra = await mundo.unirse(mundo.ana, clave, codigo_mesa=mundo.codigos["ocho"])
    elif como == "sin_campo":
        otra = await mundo.unirse(mundo.ana, clave, llave=dada.token, orden=armado)
    else:
        otra = await mundo.cambiar(mundo.ana, clave, llave=dada.token, orden=armado)

    assert otra.status_code == 200, otra.text
    assert otra.json() == primera.json()  # el mismo comensal y lo mismo que no subió
    assert otra.headers[CABECERA_REPETICION] == "true"
    nueva = valor_de(otra, "carta_invitado")
    assert nueva and str(de(nueva).miembro_id) == primera.json()["miembro"]["id"]
    assert await mundo.foto() == foto  # ni otro lugar, ni otra salida, ni otra fila


@pytest.mark.ac("AC-34.6")
async def test_al_escanear_la_mesa_nueva_con_el_pase_de_antes_ya_es_suya(mundo: Mundo) -> None:
    """Quien recargó la página no conserva la llave: `ver` le dice que ya es comensal de la 8 y
    el teléfono reanuda sin pedirle otra."""
    dada = await mundo.llave()

    async def soy_comensal(token: str | None) -> bool:
        vista = await mundo.cliente.post(
            f"{P}/mesa/ver", json={"codigo_mesa": mundo.codigos["ocho"]}, headers=con_token(token)
        )
        return bool(vista.json()["soy_comensal"])

    assert await soy_comensal(mundo.ana) is False
    assert (await mundo.cambiar(mundo.ana, llave=dada.token)).status_code == 200
    assert await soy_comensal(mundo.ana) is True
    assert await soy_comensal(mundo.beto) is False


@pytest.mark.ac("AC-34.1", "AC-34.6")
async def test_con_el_pase_de_antes_sigue_en_una_sola_mesa(mundo: Mundo) -> None:
    """La respuesta de 3 → 8 se perdió y Ana va a otra: su pase de la 3 la encuentra en la 8. Sin
    pedir el cambio es el 409 de siempre (con la 8); pidiéndolo, deja la 8."""
    assert (await mundo.cambiar(mundo.ana, llave=(await mundo.llave()).token)).status_code == 200
    faro = await mundo.llave("faro")
    sin_pedirlo = await mundo.unirse(mundo.ana, llave=faro.token)
    assert codigo(sin_pedirlo) == (409, "YA_EN_OTRA_MESA")
    assert sin_pedirlo.json()["error"]["detalles"]["mesa_numero"] == 8

    al_faro = await mundo.cambiar(mundo.ana, llave=faro.token)
    assert al_faro.status_code == 200
    assert [await mundo.en_lugar(c) for c in ("tres", "ocho", "faro")] == [1, 1, 1]
    # Y si también ésa se pierde, dos saltos después sigue siendo la misma.
    otra_vez = await mundo.cambiar(mundo.ana, llave=faro.token)
    assert otra_vez.json() == al_faro.json()


@pytest.mark.ac("AC-34.6", "AC-31.1")
async def test_si_la_quitaron_de_la_nueva_el_pase_de_antes_no_la_devuelve(mundo: Mundo) -> None:
    dada = await mundo.llave(cupo=1)
    primera = await mundo.cambiar(mundo.ana, "clave-1", llave=dada.token)
    nueva = valor_de(primera, "carta_invitado")
    assert nueva
    await poner_estado_miembro(mundo.sesion, de(nueva).miembro_id, "retirado")
    for clave in ("clave-1", "clave-2"):
        assert codigo(await mundo.cambiar(mundo.ana, clave, llave=dada.token)) == (
            409,
            "LLAVE_VENCIDA",
        )
    # Con una llave buena entra como persona nueva: ya está libre.
    entra = await mundo.cambiar(mundo.ana, "clave-3", llave=(await mundo.llave()).token)
    assert entra.status_code == 200
    assert entra.json()["miembro"]["id"] != primera.json()["miembro"]["id"]


@pytest.mark.ac("AC-34.4", "AC-34.6")
async def test_quien_solo_salio_no_deja_ningun_rastro_de_cambio(mundo: Mundo) -> None:
    """«Salir de la mesa» no es un cambio: después entra como persona nueva y gasta su lugar."""
    salir = await mundo.cliente.post(f"{P}/mesa/salir", headers=con_token(mundo.ana))
    assert salir.status_code == 204
    dada = await mundo.llave()
    primera = await mundo.unirse(mundo.ana, llave=dada.token)
    segunda = await mundo.unirse(mundo.ana, llave=dada.token)
    assert primera.json()["miembro"]["id"] != segunda.json()["miembro"]["id"]
    ids = await mundo.sesion.scalars(select(LlaveMesa.entradas_qr).where(LlaveMesa.id == dada.id))
    assert ids.all() == [2]
