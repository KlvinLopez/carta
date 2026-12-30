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

from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.idempotencia import CABECERA_REPETICION
from app.core.seguridad import Invitado, emitir_token_invitado, verificar_token_invitado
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

    async def unirse(
        self,
        token: str | None,
        clave: str | None = None,
        *,
        ve: Sequence[str] = (),
        **cuerpo: Any,
    ) -> Response:
        """`POST /p/sesion/entrar` tal cual: el cliente de pruebas no pone ninguna llave. `ve`: los
        valores de `X-Carta-Sesion`, uno por cabecera; vacío, sin ella."""
        cabeceras = [*con_token(token).items(), (SIN_LLAVE, "1")]
        if clave is not None:
            cabeceras.append(("Idempotency-Key", clave))
        cabeceras += [("X-Carta-Sesion", v) for v in ve]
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

    async def usar(self, token: str) -> str:
        """El teléfono lee su mesa con ese pase y se queda con la cookie que le devuelvan."""
        respuesta = await estado(self.cliente, token)
        assert respuesta.status_code == 200, respuesta.text
        return valor_de(respuesta, "carta_invitado") or token

    async def soy_comensal(self, token: str | None, cual: str) -> bool:
        vista = await self.cliente.post(
            f"{P}/mesa/ver", json={"codigo_mesa": self.codigos[cual]}, headers=con_token(token)
        )
        return bool(vista.json()["soy_comensal"])

    async def cambios_anotados(self) -> set[str]:
        """De qué miembros se sabe todavía a quién pasaron."""
        return {m for m, respuesta in (await self.registros_del_cambio()).items() if respuesta}

    async def registros_del_cambio(self) -> dict[str, Any]:
        """Todos, también los ya vacíos: dicen que alguien se cambió y no a quién."""
        filas = await self.sesion.execute(
            text("SELECT ambito, respuesta FROM clave_idempotencia WHERE ambito LIKE 'cambio:%'")
        )
        return {f[0].removeprefix("cambio:"): f[1] for f in filas.all()}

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
        "faro2": await fabrica_mesa(faro, numero=2),  # ídem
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


async def _ventana_cerrada(m: Mundo) -> dict[str, Any]:
    """Variante cómoda, pero la 8 lleva abierta más de 20 min (AC-42.13)."""
    await m.sql(
        "UPDATE restaurante SET variante_entrada = 'comoda' WHERE id = :r", r=m.restaurante_id
    )
    await m.sql(
        "UPDATE sesion_grupal SET inicio = now() - interval '21 minutes' WHERE id = :s",
        s=de(m.carla).sesion_id,
    )
    return {"codigo_mesa": m.codigos["ocho"]}


async def _mesa_de_baja(m: Mundo) -> dict[str, Any]:
    dada = await m.llave()
    await m.sql("UPDATE mesa SET activa = false WHERE id = :m", m=m.mesas["ocho"])
    return {"llave": dada.token}


async def _mesa_de_baja_por_su_qr(m: Mundo) -> dict[str, Any]:
    dada = await m.llave()
    await m.sql("UPDATE mesa SET activa = false WHERE id = :m", m=m.mesas["ocho"])
    return {"codigo_mesa": m.codigos["ocho"], "cifras": dada.cifras}


async def _restaurante_de_baja(m: Mundo) -> dict[str, Any]:
    dada = await m.llave("faro")
    await m.sql(
        "UPDATE restaurante SET activo = false WHERE id = "
        "(SELECT restaurante_id FROM mesa WHERE id = :m)",
        m=m.mesas["faro"],
    )
    return {"llave": dada.token}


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
    "ventana_cerrada": (_ventana_cerrada, 409, "LLAVE_NECESARIA"),
    "mesa_de_baja": (_mesa_de_baja, 409, "LLAVE_VENCIDA"),
    "mesa_de_baja_por_su_qr": (_mesa_de_baja_por_su_qr, 404, "MESA_NO_ENCONTRADA"),
    "restaurante_de_baja": (_restaurante_de_baja, 409, "LLAVE_VENCIDA"),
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
    # Con cualquier rechazo le dice en qué mesa sigue: el teléfono no lo da por hecho.
    assert respuesta.json()["error"]["detalles"]["sigue_en_mesa"] == 3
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


@pytest.mark.ac("AC-34.6", "AC-34.3")
@pytest.mark.parametrize("como", ["liberada", "pagada", "la_quitaron", "sin_pase"])
@pytest.mark.parametrize("motivo", [m for m in RECHAZOS if "por_" not in m and "cargos" not in m])
async def test_un_rechazo_a_quien_ya_no_esta_en_su_mesa_no_le_dice_que_sigue(
    mundo: Mundo, motivo: str, como: str
) -> None:
    """Mientras miraba «ya estás en la mesa 3» la liberaron, validaron su pago o la quitaron. El
    rechazo de la nueva es el mismo y no afirma lo que ya no es."""
    preparar, http, esperado = RECHAZOS[motivo]
    cuerpo = await preparar(mundo)
    ana = de(mundo.ana)
    if como == "liberada":
        await mundo.sql("UPDATE sesion_grupal SET estado='cerrada' WHERE id=:s", s=ana.sesion_id)
    elif como in ("pagada", "la_quitaron"):
        estado_nuevo = "pagada" if como == "pagada" else "retirado"
        await poner_estado_miembro(mundo.sesion, ana.miembro_id, estado_nuevo)
    respuesta = await mundo.cambiar(None if como == "sin_pase" else mundo.ana, **cuerpo)
    assert codigo(respuesta) == (http, esperado)
    assert "sigue_en_mesa" not in respuesta.json()["error"]["detalles"]


@pytest.mark.ac("AC-34.6", "AC-42.3")
async def test_donde_sigue_se_dice_solo_a_quien_pide_cambiarse_y_sale_de_su_pase(
    mundo: Mundo,
) -> None:
    """Con el pase de la 3, cuya respuesta del cambio a la 8 se perdió, y unas cifras malas para la
    de El Faro: sigue en la 8, no en la 3. Sin `cambiarme`, el 409 de siempre."""
    await _se_cambia(mundo, mundo.ana, "ocho")
    malas = await mundo.cambiar(mundo.ana, codigo_mesa=mundo.codigos["faro"], cifras="000000")
    assert codigo(malas) == (409, "CODIGO_INCORRECTO")
    assert malas.json()["error"]["detalles"] == {"sigue_en_mesa": 8}
    sin = await mundo.unirse(mundo.ana, codigo_mesa=mundo.codigos["faro"], cifras="000000")
    assert codigo(sin) == (409, "YA_EN_OTRA_MESA")
    assert "sigue_en_mesa" not in sin.json()["error"]["detalles"]


@pytest.mark.ac("AC-34.6")
@pytest.mark.parametrize("motivo", ["llena", "cuenta_cerrada"])
async def test_el_rechazo_dice_que_mesa_es_solo_a_quien_se_cambia(
    mundo: Mundo, motivo: str
) -> None:
    preparar, _, esperado = RECHAZOS[motivo]
    cuerpo = await preparar(mundo)
    con, sin = await mundo.cambiar(mundo.ana, **cuerpo), await mundo.unirse(None, **cuerpo)
    assert codigo(con) == codigo(sin) == (409, esperado)
    assert con.json()["error"]["detalles"]["mesa_numero"] == 8
    assert "mesa_numero" not in sin.json()["error"]["detalles"]  # lo de siempre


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
    # Lo único que añade sale de su pase: de la mesa nueva, ni si está abierta.
    assert all(e["detalles"] == {"sigue_en_mesa": 3} for e in errores)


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
    assert await mundo.soy_comensal(mundo.ana, "ocho") is False
    assert (await mundo.cambiar(mundo.ana, llave=dada.token)).status_code == 200
    assert await mundo.soy_comensal(mundo.ana, "ocho") is True
    assert await mundo.soy_comensal(mundo.beto, "ocho") is False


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


@pytest.mark.ac("AC-34.6")
async def test_pasadas_24_horas_el_registro_ya_no_recupera_nada(mundo: Mundo) -> None:
    assert (await mundo.cambiar(mundo.ana, llave=(await mundo.llave()).token)).status_code == 200
    for horas, sigue in ((23, True), (25, False)):
        await mundo.sql(
            "UPDATE clave_idempotencia SET creada_en = now() - make_interval(hours => :h)", h=horas
        )
        assert await mundo.soy_comensal(mundo.ana, "ocho") is sigue


@pytest.mark.ac("AC-34.6")
async def test_la_respuesta_perdida_entre_restaurantes(mundo: Mundo) -> None:
    """De la 3 de La Ceiba a la 1 de El Faro (se pierde) y, con el pase de La Ceiba, a la 2 de El
    Faro: el registro dice de qué restaurante es el lugar nuevo, no el que dejó."""
    a_la_uno, a_la_dos = await mundo.llave("faro"), await mundo.llave("faro2")
    assert (await mundo.cambiar(mundo.ana, llave=a_la_uno.token)).status_code == 200
    assert (await mundo.cambiar(mundo.ana, llave=a_la_dos.token)).status_code == 200
    assert [await mundo.en_lugar(c) for c in ("tres", "faro", "faro2")] == [1, 0, 1]


@pytest.mark.ac("AC-34.3", "AC-34.6")
async def test_ya_pago_en_la_nueva_y_con_el_pase_de_antes_va_a_otra(mundo: Mundo) -> None:
    """Su lugar en la 8 sigue ahí, pagado: ya está libre. Ir a la 9 no es repetir la entrada a
    la 8."""
    primera = await mundo.cambiar(mundo.ana, llave=(await mundo.llave()).token)
    nueva = valor_de(primera, "carta_invitado")
    assert nueva
    await poner_estado_miembro(mundo.sesion, de(nueva).miembro_id, "pagada")
    en_la_nueve = await mundo.cambiar(mundo.ana, llave=(await mundo.llave("nueve")).token)
    assert en_la_nueve.status_code == 200, en_la_nueve.text
    assert en_la_nueve.json()["sesion"]["mesa"]["numero"] == 9
    assert en_la_nueve.json()["miembro"]["id"] != primera.json()["miembro"]["id"]
    assert await mundo.en_lugar("nueve") == 1


@pytest.mark.ac("AC-34.6")
async def test_se_siguen_tres_respuestas_perdidas_seguidas_y_no_una_cuarta(
    mundo: Mundo, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level("INFO", logger="carta.entrada")
    for cual in ("ocho", "nueve", "faro"):
        dada = await mundo.llave(cual)
        assert (await mundo.cambiar(mundo.ana, llave=dada.token)).status_code == 200
    anterior = f"cambio de mesa: el pase del miembro {de(mundo.ana).miembro_id} vale por el "
    assert len([m for m in caplog.messages if m.startswith(anterior)]) == 2  # a la 9 y a El Faro
    caplog.clear()
    assert await mundo.soy_comensal(mundo.ana, "faro") is True
    assert len([m for m in caplog.messages if m.startswith("cambio de mesa: ")]) == 3

    dada = await mundo.llave("faro2")
    assert (await mundo.cambiar(mundo.ana, llave=dada.token)).status_code == 200
    assert await mundo.en_lugar("faro") == 0 and await mundo.en_lugar("faro2") == 1
    assert await mundo.soy_comensal(mundo.ana, "faro2") is False


# ---------------------------------------------------------------------------
# El pase de antes deja de valer en cuanto se usa el nuevo (ronda de la maestra, punto 1)
# ---------------------------------------------------------------------------


async def _se_cambia(m: Mundo, pase: str, cual: str) -> str:
    """Se cambia y le llega la respuesta: el pase nuevo, todavía sin usar."""
    respuesta = await m.cambiar(pase, llave=(await m.llave(cual)).token)
    assert respuesta.status_code == 200, respuesta.text
    nuevo = valor_de(respuesta, "carta_invitado")
    assert nuevo
    return nuevo


@pytest.mark.ac("AC-34.6", "AC-01.2")
async def test_tras_usar_el_pase_nuevo_una_copia_del_de_antes_no_dice_ni_mueve_nada(
    mundo: Mundo,
) -> None:
    """Quien copió la cookie de Ana en la 3 no la sigue a la 8: ni sabe dónde está, ni entra como
    ella, ni la saca de ahí."""
    en_la_ocho = await mundo.usar(await _se_cambia(mundo, mundo.ana, "ocho"))
    # La fila se queda, vacía: una petición que esté esperando sabrá que se cambió, no a dónde.
    assert await mundo.registros_del_cambio() == {str(de(mundo.ana).miembro_id): {}}
    foto = await mundo.foto()

    # Escanea el QR de otro restaurante: antes leía «Ya estás en la mesa 8».
    ajeno = await mundo.unirse(mundo.ana, codigo_mesa=mundo.codigos["faro"])
    assert codigo(ajeno) == (409, "LLAVE_NECESARIA")
    assert "mesa_numero" not in ajeno.json()["error"]["detalles"]
    # Escanea el de la 8: no es comensal y necesita la llave.
    assert await mundo.soy_comensal(mundo.ana, "ocho") is False
    suya = await mundo.unirse(mundo.ana, codigo_mesa=mundo.codigos["ocho"])
    assert codigo(suya) == (409, "LLAVE_NECESARIA")
    assert await mundo.foto() == foto

    # Con una llave de otro restaurante y `cambiarme` entra allá como persona nueva; Ana sigue.
    al_faro = await mundo.cambiar(mundo.ana, llave=(await mundo.llave("faro")).token)
    assert al_faro.status_code == 200
    assert (await mundo.miembro(en_la_ocho)).estado == "activo"
    assert await mundo.en_lugar("ocho") == 2 and await mundo.en_lugar("faro") == 1


@pytest.mark.ac("AC-34.6", "AC-01.2")
async def test_en_una_cadena_ningun_pase_de_antes_alcanza_al_ultimo(mundo: Mundo) -> None:
    en_la_ocho = await mundo.usar(await _se_cambia(mundo, mundo.ana, "ocho"))
    en_el_faro = await mundo.usar(await _se_cambia(mundo, en_la_ocho, "faro"))
    assert await mundo.cambios_anotados() == set()
    for viejo in (mundo.ana, en_la_ocho):
        assert await mundo.soy_comensal(viejo, "faro") is False
        assert codigo(await mundo.unirse(viejo, codigo_mesa=mundo.codigos["faro"])) == (
            409,
            "LLAVE_NECESARIA",
        )
    assert (await mundo.miembro(en_el_faro)).estado == "activo"


@pytest.mark.ac("AC-34.6")
async def test_si_la_primera_respuesta_de_la_cadena_se_perdio_se_olvidan_las_dos(
    mundo: Mundo,
) -> None:
    await _se_cambia(mundo, mundo.ana, "ocho")  # se pierde: sigue con el pase de la 3
    en_el_faro = await _se_cambia(mundo, mundo.ana, "faro")
    assert len(await mundo.cambios_anotados()) == 2
    await mundo.usar(en_el_faro)
    assert await mundo.cambios_anotados() == set()


@pytest.mark.ac("AC-34.6", "AC-30.1")
async def test_hasta_que_lee_su_mesa_el_pase_nuevo_recuerda_el_de_antes(mundo: Mundo) -> None:
    """Pedir algo o recargar la página no es leerla: el pase que se renueva sigue recordando a quién
    olvidar, y la lectura lo olvida una sola vez."""
    nuevo = await _se_cambia(mundo, mundo.ana, "ocho")
    anterior = de(mundo.ana).miembro_id
    assert de(nuevo).anterior == anterior

    viejo = emitir_token_invitado(de(nuevo), ahora=datetime.now(UTC) - timedelta(minutes=6))
    pedido = await agregar(mundo.cliente, viejo, mundo.tacos)
    assert pedido.status_code == 201
    renovado = valor_de(pedido, "carta_invitado")
    assert renovado and de(renovado).anterior == anterior
    recargo = await mundo.unirse(renovado, codigo_mesa=mundo.codigos["ocho"])
    reanudado = valor_de(recargo, "carta_invitado")
    assert reanudado and de(reanudado).anterior == anterior
    assert await mundo.cambios_anotados() == {str(anterior)}

    lee = await estado(mundo.cliente, reanudado)
    limpio = valor_de(lee, "carta_invitado")
    assert limpio and de(limpio) == de(nuevo) and de(limpio).anterior is None
    assert await mundo.cambios_anotados() == set()

    # Otra lectura con el pase que recuerda (la respuesta se perdió) no falla ni escribe.
    foto = await mundo.foto()
    otra = await estado(mundo.cliente, reanudado, **{"If-None-Match": lee.headers["etag"]})
    assert otra.status_code == 304
    assert (otro := valor_de(otra, "carta_invitado")) and de(otro).anterior is None
    assert await mundo.foto() == foto
    # Y con el pase limpio y reciente ya no se manda ninguna cookie.
    assert (await estado(mundo.cliente, limpio)).headers.get_list("set-cookie") == []


@pytest.mark.ac("AC-34.6")
async def test_una_lectura_tardia_no_olvida_el_cambio_siguiente(mundo: Mundo) -> None:
    """Se cambió a la 8, y a El Faro antes de leer la 8; esa respuesta se perdió. La lectura de la 8
    que llega tarde no puede borrar lo único que la lleva a su lugar."""
    en_la_ocho = await _se_cambia(mundo, mundo.ana, "ocho")
    faro = await mundo.llave("faro", cupo=1)
    primera = await mundo.cambiar(en_la_ocho, llave=faro.token)
    assert primera.status_code == 200
    assert codigo(await estado(mundo.cliente, en_la_ocho)) == (403, "FUERA_DE_LA_MESA")
    assert await mundo.cambios_anotados() == {str(de(en_la_ocho).miembro_id)}
    otra = await mundo.cambiar(en_la_ocho, llave=faro.token)
    assert otra.json() == primera.json()


@pytest.mark.ac("AC-34.6", "AC-34.3")
async def test_quien_solo_venia_de_otra_mesa_no_tiene_nada_que_olvidar(mundo: Mundo) -> None:
    """El pase nuevo también recuerda al anterior si aquél ya estaba libre: leer no escribe nada."""
    await poner_estado_miembro(mundo.sesion, de(mundo.ana).miembro_id, "retirado")
    respuesta = await mundo.unirse(mundo.ana, llave=(await mundo.llave()).token)
    nuevo = valor_de(respuesta, "carta_invitado")
    assert nuevo
    foto = await mundo.foto()
    assert de(await mundo.usar(nuevo)).anterior is None
    assert await mundo.foto() == foto


# ---------------------------------------------------------------------------
# «Cambiarme a esta mesa» desde una pantalla que decía otra mesa (T-4.146)
# ---------------------------------------------------------------------------


def _sesion_de(token: str) -> str:
    return str(de(token).sesion_id)


@pytest.mark.ac("AC-34.1", "AC-34.7")
async def test_ya_en_otra_mesa_dice_de_que_sesion_habla(mundo: Mundo) -> None:
    """La de quien pregunta, la misma que ya recibe en `GET /p/sesion`: con ella «Llamar a mi
    mesero» y «Cambiarme» dicen qué mesa se veía."""
    dada = await mundo.llave()
    error = (await mundo.unirse(mundo.ana, llave=dada.token)).json()["error"]
    assert error["codigo"] == "YA_EN_OTRA_MESA"
    suya = (await estado(mundo.cliente, mundo.ana)).json()
    assert error["detalles"]["sesion_id"] == suya["id"] == _sesion_de(mundo.ana)
    assert set(error["detalles"]) == {
        "mesa_numero",
        "restaurante",
        "puede_cambiarse",
        "puede_llamar",
        "sesion_id",
    }


@pytest.mark.ac("AC-34.6", "AC-34.7")
@pytest.mark.parametrize("via", ["qr", "cifras", "cifras malas", "llave vencida"])
async def test_cambiarse_viendo_otra_mesa_no_la_saca_de_la_suya(mundo: Mundo, via: str) -> None:
    """Ana está en la 3 y toca «Cambiarme» en una pantalla que decía «Ya estás en la mesa 8»: no pierde
    su lugar, y se le dice en qué mesa está. Lo mismo diga lo que diga la cabecera, sin gastar la
    llave ni contar un intento."""
    con: dict[str, Any]
    if via == "llave vencida":
        con = await _vencida(mundo)
    else:
        dada = await mundo.llave("nueve")
        con = {
            "qr": {"llave": dada.token},
            "cifras": {"codigo_mesa": mundo.codigos["nueve"], "cifras": dada.cifras},
            "cifras malas": {"codigo_mesa": mundo.codigos["nueve"], "cifras": "000000"},
        }[via]
    antes = await mundo.foto()
    suya = _sesion_de(mundo.ana)
    que_no_son = {
        "de otra mesa": [_sesion_de(mundo.carla)],
        "inventada": [str(uuid4())],
        "sin forma": ["no-es-una-sesion"],
        "vacía": [""],
        "la suya en mayúsculas": [suya.upper()],
        "repetida": [suya, suya],
    }
    respuestas = set()
    for ve in que_no_son.values():
        r = await mundo.cambiar(mundo.ana, "clave-1", ve=ve, **con)
        assert "set-cookie" not in r.headers
        respuestas.add((r.status_code, r.text.replace(r.headers["x-request-id"], "")))
        error = r.json()["error"]
        assert error["codigo"] == "YA_EN_OTRA_MESA"
        assert error["detalles"]["mesa_numero"] == error["detalles"]["sigue_en_mesa"] == 3
        assert error["detalles"]["sesion_id"] == suya
        assert error["detalles"]["puede_cambiarse"] is True
    assert len(respuestas) == 1
    assert await mundo.foto() == antes


@pytest.mark.ac("AC-34.6", "AC-34.7")
@pytest.mark.parametrize("como", ["con la suya", "sin la cabecera"])
async def test_viendo_la_suya_se_cambia_como_siempre(mundo: Mundo, como: str) -> None:
    """El control, y la app de antes. Un rechazo de antes no gastó la clave ni la llave."""
    dada = await mundo.llave(cupo=1)
    no = await mundo.cambiar(mundo.ana, "clave-1", ve=[str(uuid4())], llave=dada.token)
    assert no.status_code == 409
    ve = [_sesion_de(mundo.ana)] if como == "con la suya" else []
    si = await mundo.cambiar(mundo.ana, "clave-1", ve=ve, llave=dada.token)
    assert si.status_code == 200, si.text
    assert si.json()["sesion"]["mesa"]["numero"] == 8
    assert (await mundo.miembro(mundo.ana)).estado == "retirado"


@pytest.mark.ac("AC-34.6", "AC-34.7")
@pytest.mark.parametrize("clave", ["la misma", "otra", "ninguna"])
@pytest.mark.parametrize("cookie", ["la de antes", "la nueva", "la nueva, ya leída"])
async def test_la_respuesta_perdida_se_recupera_diciendo_la_mesa_que_se_veia(
    mundo: Mundo, cookie: str, clave: str
) -> None:
    """La pantalla repite el mismo intento con la sesión que veía, la 3, que ya dejó: si el cambio se
    hizo, está en la 8 y no hay nada que comparar."""
    veia = [_sesion_de(mundo.ana)]
    dada = await mundo.llave(cupo=1)
    primera = await mundo.cambiar(mundo.ana, "clave-1", ve=veia, llave=dada.token)
    assert primera.status_code == 200, primera.text
    nueva = valor_de(primera, "carta_invitado")
    assert nueva
    pase = mundo.ana if cookie == "la de antes" else nueva
    if cookie == "la nueva, ya leída":
        pase = await mundo.usar(nueva)
    foto = await mundo.foto()
    foto.pop("sesion_grupal")  # con la cookie nueva se reanuda, que mueve la hora de actividad

    con = {"la misma": "clave-1", "otra": "clave-2", "ninguna": None}[clave]
    otra = await mundo.cambiar(pase, con, ve=veia, llave=dada.token)
    assert otra.status_code == 200, otra.text
    assert otra.json()["miembro"]["id"] == primera.json()["miembro"]["id"]
    despues = await mundo.foto()
    despues.pop("sesion_grupal")
    assert despues == foto


@pytest.mark.ac("AC-34.6", "AC-34.7")
async def test_se_compara_con_la_mesa_en_la_que_esta_y_no_con_la_de_su_pase(mundo: Mundo) -> None:
    """Se cambió a la 8 sin que llegara la respuesta, y con el pase de la 3 toca «Cambiarme» a la 9: la
    pantalla decía la 3, pero está en la 8."""
    dada = await mundo.llave("ocho")
    assert (await mundo.cambiar(mundo.ana, "clave-1", llave=dada.token)).status_code == 200
    a_la_nueve = await mundo.llave("nueve")
    antes = await mundo.foto()
    r = await mundo.cambiar(
        mundo.ana, "clave-2", ve=[_sesion_de(mundo.ana)], llave=a_la_nueve.token
    )
    error = r.json()["error"]
    assert (r.status_code, error["codigo"]) == (409, "YA_EN_OTRA_MESA")
    assert error["detalles"]["mesa_numero"] == 8
    assert error["detalles"]["sesion_id"] == _sesion_de(mundo.carla)
    assert await mundo.foto() == antes
    # Con lo que acaba de leer, sí.
    r = await mundo.cambiar(
        mundo.ana, "clave-2", ve=[error["detalles"]["sesion_id"]], llave=a_la_nueve.token
    )
    assert r.json()["sesion"]["mesa"]["numero"] == 9, r.text


@pytest.mark.ac("AC-34.6", "AC-34.7")
async def test_a_quien_ya_no_tiene_mesa_no_se_le_compara_nada(mundo: Mundo) -> None:
    """La mesa que veía se cerró mientras miraba la pantalla: no hay ninguna que dejar, y entra."""
    veia = [_sesion_de(mundo.ana)]
    await mundo.sql(
        "UPDATE sesion_grupal SET estado = 'cerrada', fin = now() WHERE id = :s", s=veia[0]
    )
    dada = await mundo.llave()
    r = await mundo.cambiar(mundo.ana, ve=[str(uuid4())], llave=dada.token)
    assert r.status_code == 200, r.text
    assert r.json()["sesion"]["mesa"]["numero"] == 8
