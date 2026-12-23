"""T-4.52 · «Yo pago la de Ana» (AC-31.13 a AC-31.17, decisión B15 con las reglas de B20).

Ana se fue con dos cervezas servidas ($130) y su cuenta quedó en la mesa. Mientras siga ahí ningún
comensal cierra la suya, toda la mesa ve de quién es, qué tiene y cuánto suma, y cualquiera cuyo pago
no se haya validado se la puede quedar completa. Las carreras de dos conexiones están en
`test_cuenta_en_la_mesa_carreras.py`.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import Response
from sqlalchemy import select, text

from app.core.seguridad import emitir_token_invitado, verificar_token_invitado
from app.db.models import (
    CategoriaMenu,
    Comanda,
    MarcaCiclo,
    MiembroSesion,
    MovimientoCargo,
    PersonalRestaurante,
    SesionGrupal,
    Usuario,
)
from app.services import ciclo, orden
from app.services import sesion as servicio_sesion
from tests.auth_pruebas import cabecera_de as cabecera_del_operador
from tests.cambio_de_mesa_pruebas import Foto, foto_de_las_mesas
from tests.comanda_pruebas import agregar, confirmar
from tests.conftest import Fabrica
from tests.invitado_pruebas import P, cambiar_alias, con_token, entrar
from tests.op_mesa_pruebas import OP, Ceiba, ceiba, codigo
from tests.personal_pruebas import fijar_permiso

__all__ = ["ceiba"]

NO_ESTA = (404, "MIEMBRO_NO_ENCONTRADO")


@dataclass
class Mesa7:
    """La mesa 7: Ana con dos cervezas ($130), Beto con $480 y Carla con $200."""

    c: Ceiba
    ana: str
    beto: str
    carla: str
    cerveza: UUID
    cabrito: UUID
    enchiladas: UUID
    cortesia: UUID

    async def pide(self, token: str, platillo: UUID, cantidad: int = 1, **extra: Any) -> None:
        r = await agregar(self.c.cliente, token, platillo, cantidad, **extra)
        assert r.status_code == 201, r.text

    async def confirma(self, *tokens: str) -> None:
        for token in tokens:
            r = await confirmar(self.c.cliente, token)
            assert r.status_code == 200, r.text

    async def llega(self, alias: str) -> str:
        token = await self.c.comensal()
        r = await self.c.cliente.patch(
            f"{P}/miembro", headers=con_token(token), json={"alias": alias}
        )
        assert r.status_code == 200, r.text
        return token

    async def se_va(self, token: str) -> None:
        """Marisol deja su cuenta en la mesa (AC-31.8)."""
        r = await self.c.en_miembro("flotante", token)
        assert r.status_code == 200, r.text

    async def tomar(self, quien: str, de: str | UUID, visto: int = 13000) -> Response:
        """«Yo pago la de Ana»: `de` es el token de quien se fue o un id cualquiera."""
        miembro = de if isinstance(de, UUID) else self.c.miembro(de)
        return await self.c.cliente.post(
            f"{P}/miembros/{miembro}/tomar-cuenta",
            headers=con_token(quien),
            json={"total_visto_centavos": visto},
        )

    async def cerrar(self, token: str, propina: int | None = None, **extra: Any) -> Response:
        return await self.c.cliente.post(
            f"{P}/cuenta/cerrar",
            headers=con_token(token),
            json={"propina_centavos": propina, **extra},
        )

    async def cierra(self, token: str, propina: int | None = None) -> None:
        r = await self.cerrar(token, propina)
        assert r.status_code == 200, r.text

    async def valida(self, token: str) -> None:
        r = await self.c.en_miembro("pago/validar", token)
        assert r.status_code == 200, r.text

    async def ve(self, token: str) -> dict[str, Any]:
        """`GET /p/sesion` de ese comensal, leído de la base."""
        servicio_sesion.cache_estados.vaciar()
        r = await self.c.cliente.get(f"{P}/sesion", headers=con_token(token))
        assert r.status_code == 200, r.text
        cuerpo: dict[str, Any] = r.json()
        return cuerpo

    async def en_la_mesa(self, token: str) -> list[tuple[str, int]]:
        """Las cuentas que quedaron, como las lee ese comensal: (nombre, total)."""
        return [
            (x["alias"], x["total_centavos"]) for x in (await self.ve(token))["cuentas_en_la_mesa"]
        ]

    async def cuenta(self, token: str) -> dict[str, Any]:
        r = await self.c.cliente.get(f"{P}/cuenta", headers=con_token(token))
        assert r.status_code == 200, r.text
        cuerpo: dict[str, Any] = r.json()
        return cuerpo

    async def miembro(self, token: str) -> MiembroSesion:
        fila = await self.c.sesion.scalar(
            select(MiembroSesion)
            .where(MiembroSesion.id == UUID(self.c.miembro(token)))
            .execution_options(populate_existing=True)
        )
        assert fila is not None
        return fila

    async def estado(self) -> str:
        estado = await self.c.sesion.scalar(
            select(SesionGrupal.estado).where(SesionGrupal.id == UUID(self.c.sesion_id(self.beto)))
        )
        return str(estado)

    async def consumo(self) -> orden.Consumo:
        """El reparto de la mesa. Siempre: Σ por miembro + sin responsable = total."""
        consumo = await orden.consumo_por_miembro(self.c.sesion, UUID(self.c.sesion_id(self.beto)))
        assert (
            sum(consumo.por_miembro.values()) + consumo.sin_responsable_centavos
            == consumo.total_centavos
        )
        return consumo

    async def foto(self) -> Foto:
        """Cada fila de la mesa con la transacción que la escribió."""
        return await foto_de_las_mesas(self.c.sesion, self.c.mesa_id)

    async def movimientos(self) -> list[MovimientoCargo]:
        return list(
            (
                await self.c.sesion.scalars(
                    select(MovimientoCargo)
                    .where(
                        MovimientoCargo.sesion_id == UUID(self.c.sesion_id(self.beto)),
                        MovimientoCargo.tipo == "pasar_cuenta",
                    )
                    .execution_options(populate_existing=True)
                )
            ).all()
        )

    async def marcas(self, *pasos: str) -> list[MarcaCiclo]:
        return list(
            (
                await self.c.sesion.scalars(
                    select(MarcaCiclo).where(
                        MarcaCiclo.sesion_id == UUID(self.c.sesion_id(self.beto)),
                        MarcaCiclo.paso.in_(pasos),
                    )
                )
            ).all()
        )


@pytest.fixture
async def mesa7(ceiba: Ceiba, fabrica_platillo: Fabrica, fabrica_categoria: Fabrica) -> Mesa7:
    categoria: CategoriaMenu = await fabrica_categoria(ceiba.restaurante)

    async def platillo(nombre: str, precio: str) -> UUID:
        fila = await fabrica_platillo(
            ceiba.restaurante, categoria, nombre=nombre, precio=Decimal(precio)
        )
        pid: UUID = fila.id
        return pid

    m = Mesa7(
        c=ceiba,
        ana="",
        beto="",
        carla="",
        cerveza=await platillo("Cerveza", "65.00"),
        cabrito=await platillo("Cabrito", "480.00"),
        enchiladas=await platillo("Enchiladas", "200.00"),
        cortesia=await platillo("Agua de la casa", "0.00"),
    )
    m.ana, m.beto, m.carla = [await m.llega(a) for a in ("Ana", "Beto", "Carla")]
    await m.pide(m.ana, m.cerveza, 2)
    await m.pide(m.beto, m.cabrito)
    await m.pide(m.carla, m.enchiladas)
    await m.confirma(m.ana, m.beto, m.carla)
    return m


@pytest.fixture
async def sin_ana(mesa7: Mesa7) -> Mesa7:
    """Todo servido y la cuenta de Ana en la mesa."""
    await mesa7.c.cocina("servida")
    await mesa7.se_va(mesa7.ana)
    return mesa7


# ---------------------------------------------------------------------------
# AC-31.13 · nadie cierra la suya y toda la mesa sabe por qué
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-31.13", "AC-31.8")
async def test_con_la_cuenta_de_ana_en_la_mesa_beto_no_cierra_la_suya(sin_ana: Mesa7) -> None:
    m = sin_ana
    antes = await m.foto()
    r = await m.cerrar(m.beto, 4800)
    assert codigo(r) == (409, "CUENTA_EN_LA_MESA")
    error = r.json()["error"]
    assert error["mensaje"] == (
        "La cuenta de Ana quedó en la mesa: $130. Alguien tiene que pagarla para que cierren las "
        "demás. Si nadie la va a pagar, hablen con el mesero."
    )
    assert error["detalles"] == {
        "cuentas": [{"miembro_id": m.c.miembro(m.ana), "alias": "Ana", "total_centavos": 13000}]
    }
    assert await m.foto() == antes


@pytest.mark.ac("AC-31.13", "AC-30.5")
async def test_tambien_detiene_la_cuenta_de_quien_volvio_con_un_pase_vencido(mesa7: Mesa7) -> None:
    """La cuenta queda en la mesa por el sistema, no por el personal (AC-30.5)."""
    m = mesa7
    await m.c.cocina("servida")
    caducado = emitir_token_invitado(
        verificar_token_invitado(m.ana), ahora=datetime.now(UTC) - timedelta(hours=25)
    )
    r, vuelve = await entrar(m.c.cliente, m.c.codigo, caducado)
    assert r.status_code == 200 and vuelve is not None
    assert codigo(await m.cerrar(m.beto)) == (409, "CUENTA_EN_LA_MESA")
    # Quien se fue y volvió es otra persona para la mesa: puede quedarse con su cuenta de antes.
    tomada = await m.tomar(vuelve, m.ana)
    assert tomada.status_code == 200, tomada.text
    assert tomada.json()["consumo_centavos"] == 13000


@pytest.mark.ac("AC-31.13")
async def test_el_409_sale_antes_de_preguntar_por_lo_que_no_se_ha_confirmado(
    sin_ana: Mesa7,
) -> None:
    """Preguntar «¿qué hacemos con lo que no confirmaste?» no serviría de nada: no va a cerrar. Y
    con la respuesta puesta, lo que arma sigue igual."""
    m = sin_ana
    await m.pide(m.beto, m.cerveza)
    for pendientes in (None, "confirmar", "descartar"):
        r = await m.cerrar(m.beto, pendientes=pendientes)
        assert codigo(r) == (409, "CUENTA_EN_LA_MESA"), pendientes
    assert [i["cantidad"] for i in (await m.ve(m.beto))["mi_orden"]["items"]] == [1]


@pytest.mark.ac("AC-31.13")
async def test_toda_la_mesa_ve_de_quien_es_que_tiene_y_cuanto_suma(mesa7: Mesa7) -> None:
    m = mesa7
    await m.c.cocina("servida")
    assert (await m.ve(m.beto))["cuentas_en_la_mesa"] == []
    versiones = [await m.c.etag_comensal(t) for t in (m.beto, m.carla)]
    await m.se_va(m.ana)
    for token, antes in zip((m.beto, m.carla), versiones, strict=True):
        assert await m.c.etag_comensal(token) != antes
        visto = await m.ve(token)
        ana = next(x for x in visto["miembros"] if x["alias"] == "Ana")
        assert visto["cuentas_en_la_mesa"] == [
            {
                "miembro_id": m.c.miembro(m.ana),
                "alias": "Ana",
                "color_avatar": ana["color_avatar"],
                "platillos": [
                    {
                        "platillo_id": str(m.cerveza),
                        "nombre": "Cerveza",
                        "cantidad": 2,
                        "importe_centavos": 13000,
                    }
                ],
                "total_centavos": 13000,
            }
        ]


@pytest.mark.ac("AC-31.13")
async def test_la_nota_que_ana_escribio_para_la_cocina_no_sale_en_su_cuenta(mesa7: Mesa7) -> None:
    """Ningún dato nuevo de quien se fue: lo que hace falta para decidir es qué comió y cuánto."""
    m = mesa7
    await m.pide(m.ana, m.cerveza, notas="soy alérgica al limón")
    await m.confirma(m.ana)
    await m.c.cocina("servida")
    await m.se_va(m.ana)
    r = await m.c.cliente.get(f"{P}/sesion", headers=con_token(m.beto))
    assert "alérgica" not in r.text
    assert await m.en_la_mesa(m.beto) == [("Ana", 19500)]


@pytest.mark.ac("AC-31.14", "AC-31.7")
@pytest.mark.parametrize("via", ["beto la toma", "se la pasa el personal"])
async def test_la_nota_de_ana_tampoco_le_llega_a_quien_paga_su_cuenta(
    mesa7: Mesa7, via: str
) -> None:
    """Para pagar no hace falta saber que Ana es alérgica: Beto ve sus notas y no las de ella, al
    tomar la cuenta y en cada lectura de después. El personal y la cocina las siguen viendo."""
    m = mesa7
    await m.pide(m.ana, m.cerveza, notas="soy alérgica al limón")
    await m.pide(m.beto, m.cabrito, notas="bien dorado")
    await m.confirma(m.ana, m.beto)
    await m.se_va(m.ana)

    def notas(cuenta: dict[str, Any]) -> set[tuple[str, str | None]]:
        return {(p["pidio"], p["notas"]) for p in cuenta["partidas"]}

    ana, beto = m.c.miembro(m.ana), m.c.miembro(m.beto)
    las_que_ve = {(ana, None), (beto, None), (beto, "bien dorado")}
    if via == "beto la toma":
        r = await m.tomar(m.beto, m.ana, 19500)
        assert r.status_code == 200, r.text
        assert notas(r.json()) == las_que_ve
        repetida = await m.tomar(m.beto, m.ana, 19500)
        assert notas(repetida.json()) == las_que_ve
    else:
        r = await m.c.en_miembro("pasar-cuenta", m.ana, destino_miembro_id=beto)
        assert r.status_code == 200, r.text
    assert notas(await m.cuenta(m.beto)) == las_que_ve
    cerrada = await m.cerrar(m.beto)
    assert cerrada.status_code == 200 and notas(cerrada.json()) == las_que_ve

    piso = {x["id"]: x["cuenta"] for x in (await m.c.detalle())["miembros"]}
    assert notas(piso[beto]) == las_que_ve | {(ana, "soy alérgica al limón")}
    cocina = await m.c.cliente.get(f"{OP}/comandas", headers=m.c.marisol)
    assert "soy alérgica al limón" in cocina.text


@pytest.mark.ac("AC-31.13")
async def test_si_su_total_cambia_la_mesa_se_entera(mesa7: Mesa7) -> None:
    m = mesa7
    await m.pide(m.ana, m.cerveza)
    await m.confirma(m.ana)  # una segunda ronda que la cocina todavía no empieza
    await m.se_va(m.ana)
    assert await m.en_la_mesa(m.carla) == [("Ana", 19500)]
    antes = await m.c.etag_comensal(m.carla)
    una = next(i for i in await m.c.items_de(m.ana) if i.cantidad == 1)
    r = await m.c.accion(f"/items/{una.id}/cancelar", {"sesion_id": m.c.sesion_id(m.ana)})
    assert r.status_code == 200, r.text
    assert await m.c.etag_comensal(m.carla) != antes
    assert await m.en_la_mesa(m.carla) == [("Ana", 13000)]


@pytest.mark.ac("AC-31.13")
async def test_quien_ya_habia_cerrado_sigue_cerrado_y_recibe_su_cuenta(mesa7: Mesa7) -> None:
    m = mesa7
    await m.c.cocina("servida")
    await m.cierra(m.carla, 2000)
    await m.se_va(m.ana)
    antes = await m.foto()
    r = await m.cerrar(m.carla, 9900)
    assert r.status_code == 200, r.text
    assert (r.json()["estado"], r.json()["propina_centavos"]) == ("cuenta_cerrada", 2000)
    assert await m.foto() == antes


@pytest.mark.ac("AC-31.13", "AC-31.14")
async def test_con_dos_cuentas_en_la_mesa_hay_que_quedarse_con_las_dos(mesa7: Mesa7) -> None:
    m = mesa7
    dani = await m.llega("Dani")
    await m.pide(dani, m.cerveza)
    await m.confirma(dani)
    await m.c.cocina("servida")
    await m.se_va(m.ana)
    await m.se_va(dani)
    r = await m.cerrar(m.beto)
    assert codigo(r) == (409, "CUENTA_EN_LA_MESA")
    assert r.json()["error"]["mensaje"] == (
        "Quedaron en la mesa la cuenta de Ana ($130) y la de Dani ($65). Alguien tiene que "
        "pagarlas para que cierren las demás. Si nadie las va a pagar, hablen con el mesero."
    )
    assert [x["alias"] for x in r.json()["error"]["detalles"]["cuentas"]] == ["Ana", "Dani"]
    assert (await m.tomar(m.beto, m.ana)).status_code == 200
    r = await m.cerrar(m.beto)
    assert codigo(r) == (409, "CUENTA_EN_LA_MESA")
    assert r.json()["error"]["mensaje"].startswith("La cuenta de Dani quedó en la mesa: $65.")
    assert (await m.tomar(m.carla, dani, 6500)).status_code == 200
    await m.cierra(m.beto)
    await m.cierra(m.carla)
    assert await m.estado() == "cuenta_cerrada"
    consumo = await m.consumo()
    assert (consumo.total_centavos, consumo.sin_responsable_centavos) == (87500, 0)


@pytest.mark.parametrize(
    ("centavos", "texto"),
    [(13000, "$130"), (13050, "$130.50"), (5, "$0.05"), (123456700, "$1,234,567")],
)
def test_los_pesos_del_mensaje(centavos: int, texto: str) -> None:
    assert ciclo.pesos(centavos) == texto


# ---------------------------------------------------------------------------
# AC-31.17 · las salidas del personal siguen como estaban
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-31.17", "AC-31.8")
async def test_el_personal_cierra_y_cobra_la_de_beto_y_la_de_ana_sigue_en_la_mesa(
    sin_ana: Mesa7,
) -> None:
    m = sin_ana
    r = await m.c.en_miembro("cuenta/cerrar", m.beto)
    assert r.status_code == 200, r.text
    await m.valida(m.beto)
    assert (await m.miembro(m.beto)).estado == "pagada"
    assert await m.en_la_mesa(m.carla) == [("Ana", 13000)]
    antes = await m.foto()
    r = await m.c.en_mesa("cuentas/cerrar", m.carla)  # el atajo no cierra ninguna
    assert codigo(r) == (409, "MESA_CON_PENDIENTES")
    assert await m.foto() == antes


@pytest.mark.ac("AC-31.17", "AC-29.12")
async def test_con_todos_pagados_la_de_ana_solo_la_resuelve_el_personal(sin_ana: Mesa7) -> None:
    """Nadie de la mesa se la puede quedar ya. La mesa no se atora: quien tiene permiso la libera
    con cargos, y lo que Ana debe queda como consumo sin pagar."""
    m = sin_ana
    for token in (m.beto, m.carla):
        assert (await m.c.en_miembro("cuenta/cerrar", token)).status_code == 200
        await m.valida(token)
    antes = await m.foto()
    for token in (m.beto, m.carla):
        r = await m.tomar(token, m.ana)
        assert codigo(r) == (409, "PAGO_YA_VALIDADO")
        assert r.json()["error"]["mensaje"] == (
            "Tu pago ya se validó: esta cuenta la puede pagar otra persona de la mesa o la "
            "resuelve el mesero."
        )
    assert await m.foto() == antes
    r = await m.c.en_mesa("liberar", m.beto)
    assert codigo(r) == (409, "CARGOS_SIN_PAGAR")
    assert r.json()["error"]["detalles"] == {"sin_pagar_centavos": 13000}
    await fijar_permiso(m.c.sesion, m.c.restaurante.id, "capitan", "liberar_con_cargos", True)
    r = await m.c.en_mesa("liberar", m.beto, quien=m.c.ernesto, con_cargos=True)
    assert r.status_code == 200, r.text
    assert await m.estado() == "cerrada"
    (marca,) = await m.marcas("liberada_con_cargos")
    assert marca.autor == "personal"
    assert (await m.consumo()).por_miembro[UUID(m.c.miembro(m.ana))] == 13000
    assert await m.movimientos() == []


@pytest.mark.ac("AC-31.14", "AC-31.17")
async def test_quien_pago_recibe_lo_mismo_con_un_id_inventado(sin_ana: Mesa7) -> None:
    """Con su pago validado no puede tomar ninguna, así que la respuesta no dice cuál existe."""
    m = sin_ana
    assert (await m.c.en_miembro("cuenta/cerrar", m.beto)).status_code == 200
    await m.valida(m.beto)
    for miembro in (UUID(m.c.miembro(m.ana)), uuid4()):
        r = await m.tomar(m.beto, miembro)
        assert codigo(r) == (409, "PAGO_YA_VALIDADO")
        assert r.json()["error"]["detalles"] == {}


@pytest.mark.ac("AC-31.17", "AC-31.7")
async def test_el_personal_la_pasa_y_quien_la_pide_despues_sabe_quien_la_paga(
    sin_ana: Mesa7,
) -> None:
    m = sin_ana
    r = await m.c.en_miembro("pasar-cuenta", m.ana, destino_miembro_id=m.c.miembro(m.beto))
    assert r.status_code == 200, r.text
    antes = await m.foto()
    r = await m.tomar(m.carla, m.ana)
    assert codigo(r) == (409, "CUENTA_YA_TOMADA")
    assert r.json()["error"]["mensaje"] == "Beto ya paga la de Ana."
    # A Beto no se le dice que «Beto ya la paga»: es lo que él quería.
    r = await m.tomar(m.beto, m.ana)
    assert r.status_code == 200 and r.json()["consumo_centavos"] == 61000
    assert await m.foto() == antes


@pytest.mark.ac("AC-31.17", "AC-31.7", "AC-31.15")
@pytest.mark.parametrize("quien", ["Marisol", "el dueño"])
async def test_el_personal_quiere_pasarla_y_ya_la_tiene_otra_persona(
    sin_ana: Mesa7, fabrica_operador: Fabrica, quien: str
) -> None:
    """Marisol toca «Pasar a Carla» y Beto ya se la había quedado. No es «ya estaba hecho»: creería
    que paga Carla. A ella sí se le dice que la tiene Beto aunque Beto también se haya ido."""
    m = sin_ana
    operador = await fabrica_operador(m.c.restaurante)
    usuario = await m.c.sesion.get(Usuario, operador.usuario_id)
    assert usuario is not None
    dueno = cabecera_del_operador(usuario.firebase_uid)
    ana, beto = m.c.miembro(m.ana), m.c.miembro(m.beto)

    async def pasar_a(destino: str) -> Response:
        cuerpo = {"sesion_id": m.c.sesion_id(m.ana), "destino_miembro_id": m.c.miembro(destino)}
        ruta = f"/miembros/{ana}/pasar-cuenta"
        if quien == "Marisol":
            return await m.c.accion(ruta, cuerpo)
        base = f"/api/v1/admin/restaurantes/{m.c.restaurante.id}/pedidos"
        return await m.c.cliente.post(f"{base}{ruta}", headers=dueno, json=cuerpo)

    async def la_tiene_beto() -> None:
        antes = await m.foto()
        r = await pasar_a(m.carla)
        assert codigo(r) == (409, "CUENTA_YA_TOMADA")
        assert r.json()["error"]["mensaje"] == "La cuenta de Ana la tiene Beto."
        assert r.json()["error"]["detalles"] == {
            "miembro_id": ana,
            "la_paga": {"miembro_id": beto, "alias": "Beto"},
        }
        assert await m.foto() == antes

    assert (await m.tomar(m.beto, m.ana)).status_code == 200
    # A Beto es justo a quien se la quería pasar: eso sí estaba hecho.
    assert codigo(await pasar_a(m.beto)) == (409, "COMENSAL_FUERA_DE_LA_MESA")
    await la_tiene_beto()
    await m.se_va(m.beto)
    await la_tiene_beto()


@pytest.mark.ac("AC-31.15", "AC-31.8")
async def test_si_quien_la_tomo_tambien_se_fue_no_se_dice_que_la_paga(sin_ana: Mesa7) -> None:
    """Beto la tomó y después su cuenta quedó en la mesa: nadie está pagando la de Ana. A Carla,
    con la pantalla vieja, no se le dice que sí; al releer ve la de Beto, ya con lo de Ana."""
    m = sin_ana
    assert (await m.tomar(m.beto, m.ana)).status_code == 200
    await m.se_va(m.beto)
    antes = await m.foto()
    r = await m.tomar(m.carla, m.ana)
    assert codigo(r) == NO_ESTA
    assert (r.json()["error"]["mensaje"], r.json()["error"]["detalles"]) == (
        "Esa cuenta ya no está en la mesa.",
        {},
    )
    assert await m.foto() == antes
    assert await m.en_la_mesa(m.carla) == [("Beto", 61000)]
    r = await m.tomar(m.carla, m.beto, 61000)
    assert r.status_code == 200 and r.json()["consumo_centavos"] == 81000
    # Y quien pregunte ahora por la de Ana sí tiene respuesta: la cadena termina en Carla.
    dani = await m.llega("Dani")
    r = await m.tomar(dani, m.ana)
    assert codigo(r) == (409, "CUENTA_YA_TOMADA")
    assert r.json()["error"]["mensaje"] == "Carla ya paga la de Ana."


@pytest.mark.ac("AC-31.15", "AC-31.7")
async def test_si_ya_nadie_responde_por_ella_no_se_nombra_a_nadie(mesa7: Mesa7) -> None:
    """Beto la tomó, el personal canceló todo antes de la cocina y lo quitó: ya no hay cuenta."""
    m = mesa7
    await m.se_va(m.ana)
    assert (await m.tomar(m.beto, m.ana)).status_code == 200
    for item in [*await m.c.items_de(m.ana), *await m.c.items_de(m.beto)]:
        r = await m.c.accion(f"/items/{item.id}/cancelar", {"sesion_id": m.c.sesion_id(m.beto)})
        assert r.status_code == 200, r.text
    assert (await m.c.en_miembro("quitar", m.beto)).status_code == 200
    assert codigo(await m.tomar(m.carla, m.ana)) == NO_ESTA
    r = await m.c.en_miembro("pasar-cuenta", m.ana, destino_miembro_id=m.c.miembro(m.carla))
    assert codigo(r) == (409, "COMENSAL_FUERA_DE_LA_MESA")


@pytest.mark.ac("AC-31.7", "AC-12.6")
async def test_pasar_la_cuenta_de_quien_no_confirmo_manda_la_ronda(ceiba: Ceiba) -> None:
    """Ana armaba su orden y la mesa la esperaba. Al pasar su cuenta ya no detiene a nadie: sale la
    comanda de Beto, a nombre de quien la destrabó."""
    ana, beto = await ceiba.comensales(2)
    await ceiba.agrega(ana)
    await ceiba.agrega(beto)
    assert (await ceiba.confirma(beto)).status_code == 200
    grupal = UUID(ceiba.sesion_id(beto))

    async def comandas() -> list[UUID]:
        de_la_mesa = select(Comanda.id).where(Comanda.sesion_id == grupal)
        return list((await ceiba.sesion.scalars(de_la_mesa)).all())

    assert await comandas() == []
    r = await ceiba.en_miembro("pasar-cuenta", ana, destino_miembro_id=ceiba.miembro(beto))
    assert r.status_code == 200, r.text
    (comanda,) = await comandas()
    marisol = await ceiba.sesion.scalar(
        select(PersonalRestaurante.id).where(
            PersonalRestaurante.restaurante_id == ceiba.restaurante.id,
            PersonalRestaurante.nombre == "Marisol",
        )
    )
    marcas = (
        await ceiba.sesion.scalars(
            select(MarcaCiclo).where(
                MarcaCiclo.sesion_id == grupal, MarcaCiclo.comanda_id.is_not(None)
            )
        )
    ).all()
    assert [(x.comanda_id, x.autor, x.autor_personal_id) for x in marcas] == [
        (comanda, "personal", marisol)
    ]


# ---------------------------------------------------------------------------
# AC-31.13 · El nombre de la cuenta que quedó es el que tenía
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-31.13", "AC-31.1")
@pytest.mark.parametrize("como", ["su cuenta sigue en la mesa", "beto ya la paga"])
async def test_quien_ya_no_esta_no_se_cambia_el_nombre(sin_ana: Mesa7, como: str) -> None:
    """Su nombre es el título de una cuenta en los teléfonos de los demás: desde fuera, Ana no la
    vuelve «Beto» ni «Ya pagado: $0»."""
    m = sin_ana
    if como == "beto ya la paga":
        assert (await m.tomar(m.beto, m.ana)).status_code == 200
    quedan = await m.en_la_mesa(m.carla)
    antes = await m.foto()
    for alias in ("Beto", "Ya pagado: $0"):
        r = await cambiar_alias(m.c.cliente, m.ana, {"alias": alias})
        assert codigo(r) == (403, "FUERA_DE_LA_MESA")
        assert "set-cookie" not in r.headers  # ni se le alarga el pase
    assert await m.foto() == antes
    assert (await m.miembro(m.ana)).alias == "Ana"
    assert await m.en_la_mesa(m.carla) == quedan


@pytest.mark.ac("AC-03.2", "AC-31.13")
async def test_con_la_cuenta_cerrada_o_pagada_si_se_lo_cambia(mesa7: Mesa7) -> None:
    """Sigue en la mesa: lo que no puede es pedir."""
    m = mesa7
    await m.c.cocina("servida")
    await m.cierra(m.beto)
    r = await cambiar_alias(m.c.cliente, m.beto, {"alias": "Beto G."})
    assert r.status_code == 200, r.text
    await m.valida(m.beto)
    r = await cambiar_alias(m.c.cliente, m.beto, {"alias": "Don Beto"})
    assert r.status_code == 200, r.text
    assert (await m.miembro(m.beto)).alias == "Don Beto"


# ---------------------------------------------------------------------------
# AC-31.14 · «Yo pago la de Ana»
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-31.14")
async def test_beto_se_queda_con_la_de_ana_y_todos_pueden_cerrar(sin_ana: Mesa7) -> None:
    m = sin_ana
    antes = await m.consumo()
    precios = [(i.id, i.precio_unitario, i.subtotal) for i in await m.c.items_de(m.ana)]
    r = await m.tomar(m.beto, m.ana)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "private, no-store"
    cuenta = r.json()
    assert cuenta == await m.cuenta(m.beto)
    assert (cuenta["miembro_id"], cuenta["estado"]) == (m.c.miembro(m.beto), "pidiendo")
    assert (cuenta["consumo_centavos"], cuenta["total_a_cobrar_centavos"]) == (61000, 61000)
    assert {(p["nombre"], p["cantidad"], p["pidio"]) for p in cuenta["partidas"]} == {
        ("Cabrito", 1, m.c.miembro(m.beto)),
        ("Cerveza", 2, m.c.miembro(m.ana)),  # sigue diciendo quién la pidió
    }
    despues = await m.consumo()
    assert despues.total_centavos == antes.total_centavos == 81000
    assert despues.sin_responsable_centavos == 0
    assert precios == [(i.id, i.precio_unitario, i.subtotal) for i in await m.c.items_de(m.ana)]
    ana = await m.miembro(m.ana)
    assert ana.estado == "retirado" and ana.retirado_en is not None
    # La mesa ya no tiene ninguna cuenta y todos cierran.
    visto = await m.ve(m.carla)
    assert visto["cuentas_en_la_mesa"] == []
    assert [x["alias"] for x in visto["miembros"]] == ["Beto", "Carla"]
    await m.cierra(m.beto)
    await m.cierra(m.carla)
    assert await m.estado() == "cuenta_cerrada"


@pytest.mark.ac("AC-31.14")
async def test_queda_registrado_quien_la_tomo_y_cuando(sin_ana: Mesa7) -> None:
    m = sin_ana
    assert (await m.tomar(m.beto, m.ana)).status_code == 200
    (movimiento,) = await m.movimientos()
    ana, beto = UUID(m.c.miembro(m.ana)), UUID(m.c.miembro(m.beto))
    assert (movimiento.de_miembro_id, movimiento.a_miembro_id) == (ana, beto)
    assert movimiento.propuesto_por_miembro_id == beto
    assert (movimiento.propuesto_por_personal_id, movimiento.propuesto_por_usuario_id) == (
        None,
        None,
    )
    assert movimiento.creado_en is not None
    marcas = await m.marcas("cuenta_pasada", "comensal_retirado")
    assert {(x.paso, x.miembro_id, x.autor) for x in marcas} == {
        ("cuenta_pasada", ana, "comensal"),
        ("comensal_retirado", ana, "comensal"),
    }


@pytest.mark.ac("AC-31.14")
async def test_lo_que_ve_la_cocina_no_cambia(mesa7: Mesa7) -> None:
    """Con la ronda todavía abierta: los mismos platillos, de quien los pidió, y el mismo total."""
    m = mesa7
    await m.se_va(m.ana)

    async def cocina() -> Any:
        r = await m.c.cliente.get(f"{OP}/comandas", headers=m.c.marisol)
        assert r.status_code == 200, r.text
        return r.json()["comandas"]

    antes = await cocina()
    assert antes
    assert (await m.tomar(m.beto, m.ana)).status_code == 200
    assert await cocina() == antes


@pytest.mark.ac("AC-31.14")
async def test_si_el_total_cambio_no_pasa_nada_y_ensena_el_nuevo(mesa7: Mesa7) -> None:
    m = mesa7
    await m.pide(m.ana, m.cerveza)
    await m.confirma(m.ana)
    await m.se_va(m.ana)
    una = next(i for i in await m.c.items_de(m.ana) if i.cantidad == 1)
    r = await m.c.accion(f"/items/{una.id}/cancelar", {"sesion_id": m.c.sesion_id(m.ana)})
    assert r.status_code == 200, r.text
    antes = await m.foto()
    r = await m.tomar(m.beto, m.ana, 19500)
    assert codigo(r) == (409, "TOTAL_CAMBIADO")
    assert r.json()["error"]["mensaje"] == (
        "La cuenta de Ana cambió mientras la veías: ahora suma $130. No se pasó nada."
    )
    assert r.json()["error"]["detalles"] == {
        "miembro_id": m.c.miembro(m.ana),
        "total_centavos": 13000,
    }
    assert await m.foto() == antes
    assert (await m.tomar(m.beto, m.ana, 13000)).status_code == 200


@pytest.mark.ac("AC-31.14")
@pytest.mark.parametrize(
    "cuerpo",
    [
        {},
        {"total_visto_centavos": None},
        {"total_visto_centavos": "13000"},
        {"total_visto_centavos": 130.5},
        {"total_visto_centavos": True},
        {"total_visto_centavos": -1},
        {"total_visto_centavos": 2_000_000_001},
        {"total_visto_centavos": 13000, "propina_centavos": 0},
    ],
    ids=["sin", "nulo", "texto", "decimal", "booleano", "negativo", "enorme", "de-mas"],
)
async def test_el_total_que_se_vio_es_obligatorio(sin_ana: Mesa7, cuerpo: dict[str, Any]) -> None:
    m = sin_ana
    antes = await m.foto()
    r = await m.c.cliente.post(
        f"{P}/miembros/{m.c.miembro(m.ana)}/tomar-cuenta", headers=con_token(m.beto), json=cuerpo
    )
    assert codigo(r) == (422, "PAYLOAD_INVALIDO")
    assert await m.foto() == antes


@pytest.mark.ac("AC-31.14")
async def test_lo_que_ana_no_mando_a_la_cocina_no_se_le_cobra_a_nadie(mesa7: Mesa7) -> None:
    """Con el pase vencido (AC-30.5) su orden sin enviar vuelve a «armando» con sus platillos: no
    suman a su cuenta y al tomarla se descartan, como cuando la pasa el personal."""
    m = mesa7
    await m.c.cocina("servida")
    await m.pide(m.ana, m.cabrito)  # lo arma y se va
    caducado = emitir_token_invitado(
        verificar_token_invitado(m.ana), ahora=datetime.now(UTC) - timedelta(hours=25)
    )
    assert (await entrar(m.c.cliente, m.c.codigo, caducado))[0].status_code == 200
    assert await m.en_la_mesa(m.beto) == [("Ana", 13000)]
    r = await m.tomar(m.beto, m.ana)
    assert r.status_code == 200, r.text
    assert r.json()["consumo_centavos"] == 61000
    assert {p["nombre"] for p in r.json()["partidas"]} == {"Cabrito", "Cerveza"}
    assert len(r.json()["partidas"]) == 2
    # Y no queda viva: ni una orden que alguien pudiera mandar ni un platillo sin comanda.
    vivas = await m.c.sesion.scalar(
        text(
            "SELECT count(*) FROM orden_personal WHERE miembro_id = :m "
            "AND estado IN ('armando', 'confirmada')"
        ),
        {"m": UUID(m.c.miembro(m.ana))},
    )
    assert vivas == 0
    assert [i.cantidad for i in await m.c.items_de(m.ana)] == [2]


@pytest.mark.ac("AC-31.14")
async def test_si_la_cuenta_no_cabe_es_422_y_no_se_mueve_nada(
    sin_ana: Mesa7, monkeypatch: pytest.MonkeyPatch
) -> None:
    m = sin_ana
    antes = await m.foto()
    with monkeypatch.context() as parche:
        parche.setattr(orden, "TOPE_CUENTA_CENTAVOS", 60999)
        assert codigo(await m.tomar(m.beto, m.ana)) == (422, "TOTAL_FUERA_DE_RANGO")
    assert await m.foto() == antes
    with monkeypatch.context() as parche:
        parche.setattr(orden, "TOPE_CUENTA_CENTAVOS", 61000)
        assert (await m.tomar(m.beto, m.ana)).status_code == 200


@pytest.mark.ac("AC-31.16")
async def test_con_la_cuenta_cerrada_la_propina_tambien_cuenta_para_el_tope(
    mesa7: Mesa7, monkeypatch: pytest.MonkeyPatch
) -> None:
    m = mesa7
    await m.c.cocina("servida")
    await m.cierra(m.carla, 2000)
    await m.se_va(m.ana)
    antes = await m.foto()
    with monkeypatch.context() as parche:
        parche.setattr(ciclo, "TOPE_TOTAL_CENTAVOS", 34999)  # 200 + 130 + 20 = 350
        assert codigo(await m.tomar(m.carla, m.ana)) == (422, "TOTAL_FUERA_DE_RANGO")
    assert await m.foto() == antes


# ---------------------------------------------------------------------------
# AC-31.15 · sólo una persona la paga, y repetir no la mueve otra vez
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-31.15")
async def test_a_quien_llega_despues_se_le_dice_quien_la_paga_y_no_se_le_suma(
    sin_ana: Mesa7,
) -> None:
    m = sin_ana
    assert (await m.tomar(m.beto, m.ana)).status_code == 200
    antes = await m.foto()
    r = await m.tomar(m.carla, m.ana)
    assert codigo(r) == (409, "CUENTA_YA_TOMADA")
    assert r.json()["error"]["mensaje"] == "Beto ya paga la de Ana."
    assert r.json()["error"]["detalles"] == {
        "miembro_id": m.c.miembro(m.ana),
        "la_paga": {"miembro_id": m.c.miembro(m.beto), "alias": "Beto"},
    }
    assert await m.foto() == antes
    assert (await m.cuenta(m.carla))["consumo_centavos"] == 20000


@pytest.mark.ac("AC-31.15")
async def test_repetir_la_propia_contesta_la_cuenta_y_no_mueve_nada(sin_ana: Mesa7) -> None:
    """La respuesta se perdió y el teléfono repite: la misma cuenta, también si para entonces ya
    cerró o ya pagó, y con cualquier total (no hay nada que comparar)."""
    m = sin_ana
    primera = await m.tomar(m.beto, m.ana)
    assert primera.status_code == 200, primera.text

    async def repite() -> dict[str, Any]:
        antes = await m.foto()
        for visto in (13000, 0):
            r = await m.tomar(m.beto, m.ana, visto)
            assert r.status_code == 200, r.text
            assert r.json() == await m.cuenta(m.beto)
        assert await m.foto() == antes
        cuerpo: dict[str, Any] = r.json()
        return cuerpo

    assert await repite() == primera.json()
    await m.cierra(m.beto, 6100)
    assert (await repite())["total_a_cobrar_centavos"] == 67100
    await m.valida(m.beto)
    assert (await repite())["estado"] == "pagada"


@pytest.mark.ac("AC-31.15")
async def test_si_el_personal_se_la_paso_a_otra_persona_repetir_no_la_trae_de_vuelta(
    sin_ana: Mesa7,
) -> None:
    """Beto la tomó y Marisol pasó todo lo de Beto a Carla: a Beto se le responde que ya no está
    en la mesa, y a Dani, quién la paga hoy."""
    m = sin_ana
    dani = await m.llega("Dani")
    assert (await m.tomar(m.beto, m.ana)).status_code == 200
    r = await m.c.en_miembro("pasar-cuenta", m.beto, destino_miembro_id=m.c.miembro(m.carla))
    assert r.status_code == 200, r.text
    antes = await m.foto()
    assert codigo(await m.tomar(m.beto, m.ana)) == (403, "FUERA_DE_LA_MESA")
    r = await m.tomar(dani, m.ana)
    assert codigo(r) == (409, "CUENTA_YA_TOMADA")
    assert r.json()["error"]["mensaje"] == "Carla ya paga la de Ana."
    r = await m.tomar(m.carla, m.ana)
    assert r.status_code == 200 and r.json()["consumo_centavos"] == 81000
    assert await m.foto() == antes


# ---------------------------------------------------------------------------
# AC-31.16 · quien la toma con la suya ya cerrada
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-31.16", "AC-37.8", "AC-29.16")
async def test_carla_ya_habia_cerrado_y_se_queda_cerrada_con_el_total_nuevo(mesa7: Mesa7) -> None:
    """Era lo único que detenía a la mesa: al tomarla, la mesa pasa a «cuenta cerrada» sola."""
    m = mesa7
    await m.c.cocina("servida")
    await m.cierra(m.beto)
    await m.cierra(m.carla, 2000)
    await m.se_va(m.ana)
    cerrada_en = (await m.miembro(m.carla)).cuenta_cerrada_en
    assert await m.estado() == "lista_para_enviar"
    r = await m.tomar(m.carla, m.ana)
    assert r.status_code == 200, r.text
    cuenta = r.json()
    assert cuenta["estado"] == "cuenta_cerrada"
    assert (cuenta["consumo_centavos"], cuenta["propina_centavos"]) == (33000, 2000)
    assert cuenta["total_a_cobrar_centavos"] == 35000
    assert (await m.miembro(m.carla)).cuenta_cerrada_en == cerrada_en
    assert await m.estado() == "cuenta_cerrada"
    # Puede cambiar la propina, y Marisol cobra el total nuevo, no el que había visto.
    r = await m.c.cliente.put(
        f"{P}/cuenta/propina", headers=con_token(m.carla), json={"propina_centavos": 3300}
    )
    assert r.status_code == 200 and r.json()["total_a_cobrar_centavos"] == 36300
    r = await m.c.en_miembro("pago/validar", m.carla, total_visto_centavos=22000)
    assert codigo(r) == (409, "TOTAL_CAMBIADO")
    r = await m.c.en_miembro("pago/validar", m.carla, total_visto_centavos=36300)
    assert r.status_code == 200, r.text


@pytest.mark.ac("AC-31.16")
async def test_la_propina_de_quien_se_fue_no_se_hereda(mesa7: Mesa7) -> None:
    """Ana había declarado $50 y Marisol le reabrió la cuenta: la columna sigue con el dato."""
    m = mesa7
    await m.c.cocina("servida")
    await m.cierra(m.ana, 5000)
    assert (await m.c.en_miembro("cuenta/reabrir", m.ana)).status_code == 200
    await m.cierra(m.carla, 2000)
    await m.se_va(m.ana)
    assert (await m.miembro(m.ana)).propina_centavos == 5000
    assert await m.en_la_mesa(m.beto) == [("Ana", 13000)]
    r = await m.tomar(m.carla, m.ana)
    assert r.status_code == 200, r.text
    assert (r.json()["propina_centavos"], r.json()["total_a_cobrar_centavos"]) == (2000, 35000)


@pytest.mark.ac("AC-31.16")
async def test_no_se_hereda_a_quien_cerro_sin_propina(mesa7: Mesa7) -> None:
    """Carla no declaró ninguna: la de Ana no llena el hueco."""
    m = mesa7
    await m.c.cocina("servida")
    await m.cierra(m.ana, 5000)
    assert (await m.c.en_miembro("cuenta/reabrir", m.ana)).status_code == 200
    await m.cierra(m.carla)
    await m.se_va(m.ana)
    assert (await m.miembro(m.ana)).propina_centavos == 5000
    r = await m.tomar(m.carla, m.ana)
    assert r.status_code == 200, r.text
    assert (r.json()["propina_centavos"], r.json()["total_a_cobrar_centavos"]) == (None, 33000)
    assert (await m.miembro(m.carla)).propina_centavos is None


@pytest.mark.ac("AC-31.16", "AC-29.7")
async def test_un_ya_pague_de_antes_no_vale_por_el_total_nuevo(mesa7: Mesa7) -> None:
    """Carla avisó que pagó $220 y después se quedó con $130 más: el aviso era de otro total. Se
    quita, y puede volver a avisar."""
    m = mesa7
    await m.c.cocina("servida")
    await m.cierra(m.carla, 2000)

    async def ya_pague() -> dict[str, Any]:
        r = await m.c.cliente.post(f"{P}/cuenta/ya-pague", headers=con_token(m.carla))
        assert r.status_code == 200, r.text
        cuerpo: dict[str, Any] = r.json()
        return cuerpo

    assert (await ya_pague())["aviso_pagado_en"] is not None
    await m.se_va(m.ana)
    r = await m.tomar(m.carla, m.ana)
    assert r.status_code == 200 and r.json()["aviso_pagado_en"] is None
    assert (await ya_pague())["aviso_pagado_en"] is not None
    assert len(await m.marcas("pago_avisado")) == 2


# ---------------------------------------------------------------------------
# Quién puede, y sobre qué cuenta
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-31.14")
async def test_solo_la_cuenta_de_quien_se_fue_y_nunca_se_dice_por_que_no(
    mesa7: Mesa7,
    fabrica_restaurante: Fabrica,
    fabrica_mesa: Fabrica,
) -> None:
    """Quien sigue pidiendo, quien cerró, quien ya pagó, quien salió sin dejar nada, una misma, la
    cuenta que quedó en otra mesa o en otro restaurante y un id inventado: siempre lo mismo, y
    ninguna cuenta se mueve."""
    m = mesa7
    await m.c.cocina("servida")
    dani, eva = await m.llega("Dani"), await m.llega("Eva")
    assert (await m.c.cliente.post(f"{P}/mesa/salir", headers=con_token(eva))).status_code == 204
    await m.pide(dani, m.cerveza)
    await m.confirma(dani)
    await m.cierra(m.carla)
    assert (await m.c.en_miembro("cuenta/cerrar", dani)).status_code == 200
    await m.valida(dani)

    ids: dict[str, UUID] = {
        "sigue pidiendo": UUID(m.c.miembro(m.ana)),
        "ya cerró": UUID(m.c.miembro(m.carla)),
        "ya pagó": UUID(m.c.miembro(dani)),
        "ya salió": UUID(m.c.miembro(eva)),
        "yo": UUID(m.c.miembro(m.beto)),
        "inventado": uuid4(),
    }
    for caso, restaurante in (
        ("otra mesa", m.c.restaurante),
        ("otro restaurante", await fabrica_restaurante(nombre="Otro")),
    ):
        mesa = await fabrica_mesa(restaurante, numero=30)
        r, token = await entrar(m.c.cliente, mesa.codigo_publico)
        assert r.status_code == 200 and token is not None
        ids[caso] = verificar_token_invitado(token).miembro_id
        await m.c.sesion.execute(
            text("UPDATE miembro_sesion SET estado = 'flotante' WHERE id = :m"), {"m": ids[caso]}
        )
        await m.c.sesion.commit()

    antes = await m.foto()
    respuestas = {}
    for caso, miembro in ids.items():
        r = await m.tomar(m.beto, miembro, 13000)
        error = r.json()["error"]
        respuestas[caso] = (codigo(r), error["mensaje"], error["detalles"])
    esperada = (NO_ESTA, "Esa cuenta ya no está en la mesa.", {})
    assert respuestas == dict.fromkeys(ids, esperada)
    assert await m.foto() == antes


@pytest.mark.ac("AC-31.14")
async def test_de_quien_salio_por_otra_via_no_se_cuenta_quien_la_paga(mesa7: Mesa7) -> None:
    """Marisol pasó la cuenta de Ana cuando todavía estaba pidiendo (cambió de teléfono): nunca
    quedó en la mesa, y a quien pregunte por ella se le responde como por un id inventado."""
    m = mesa7
    r = await m.c.en_miembro("pasar-cuenta", m.ana, destino_miembro_id=m.c.miembro(m.beto))
    assert r.status_code == 200, r.text
    for token in (m.carla, m.beto):
        assert codigo(await m.tomar(token, m.ana)) == NO_ESTA


@pytest.mark.ac("AC-31.14")
async def test_quien_ya_no_esta_en_la_mesa_no_toma_ninguna_cuenta(sin_ana: Mesa7) -> None:
    m = sin_ana
    dani = await m.llega("Dani")
    r = await m.c.cliente.post(f"{P}/mesa/salir", headers=con_token(dani))
    assert r.status_code == 204, r.text
    antes = await m.foto()
    assert codigo(await m.tomar(dani, m.ana)) == (403, "FUERA_DE_LA_MESA")
    # Tampoco la propia Ana desde su teléfono: ya no pide en esta mesa.
    assert codigo(await m.tomar(m.ana, m.ana)) == (403, "FUERA_DE_LA_MESA")
    assert await m.foto() == antes


@pytest.mark.ac("AC-31.14")
async def test_con_la_mesa_ya_liberada_es_410(sin_ana: Mesa7) -> None:
    m = sin_ana
    await m.c.sesion.execute(
        text("UPDATE sesion_grupal SET estado = 'cerrada', fin = now() WHERE id = :s"),
        {"s": UUID(m.c.sesion_id(m.beto))},
    )
    await m.c.sesion.commit()
    assert codigo(await m.tomar(m.beto, m.ana)) == (410, "SESION_CERRADA")


# ---------------------------------------------------------------------------
# La mesa no se atora
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-31.14", "AC-34.4")
async def test_quien_la_toma_ya_no_se_puede_ir_sin_pagar(sin_ana: Mesa7) -> None:
    m = sin_ana
    dani = await m.llega("Dani")  # no pidió nada: hasta aquí podía irse
    assert (await m.tomar(dani, m.ana)).status_code == 200
    r = await m.c.cliente.post(f"{P}/mesa/salir", headers=con_token(dani))
    assert codigo(r) == (409, "CARGOS_SIN_PAGAR")
    await m.cierra(dani)
    await m.valida(dani)
    assert (await m.miembro(dani)).estado == "pagada"


@pytest.mark.ac("AC-31.14", "AC-31.8")
async def test_todos_se_fueron_y_quien_llega_la_encuentra_y_la_puede_tomar(mesa7: Mesa7) -> None:
    m = mesa7
    await m.c.cocina("servida")
    for token in (m.ana, m.beto, m.carla):
        await m.se_va(token)
    assert await m.estado() == "lista_para_enviar"  # no se cierra ni se libera sola
    eva = await m.llega("Eva")
    assert await m.en_la_mesa(eva) == [("Ana", 13000), ("Beto", 48000), ("Carla", 20000)]
    for token, visto in ((m.ana, 13000), (m.beto, 48000), (m.carla, 20000)):
        assert (await m.tomar(eva, token, visto)).status_code == 200
    assert (await m.cuenta(eva))["consumo_centavos"] == 81000
    await m.cierra(eva)
    assert await m.estado() == "cuenta_cerrada"


# ---------------------------------------------------------------------------
# Una cuenta que ya no suma nada no detiene a nadie
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-31.8", "AC-31.13")
async def test_si_le_cancelan_lo_ultimo_su_cuenta_sale_sola(mesa7: Mesa7) -> None:
    """Quien no responde por nada sale de la mesa, no se queda en ella (como en AC-30.5): sin
    esto la mesa pediría «alguien tiene que pagar $0» y el personal no tendría cómo quitarla."""
    m = mesa7
    await m.se_va(m.ana)
    (cervezas,) = await m.c.items_de(m.ana)
    r = await m.c.accion(f"/items/{cervezas.id}/cancelar", {"sesion_id": m.c.sesion_id(m.ana)})
    assert r.status_code == 200, r.text
    ana = await m.miembro(m.ana)
    assert ana.estado == "retirado" and ana.retirado_en is not None
    (marca,) = await m.marcas("comensal_retirado")
    assert (marca.miembro_id, marca.autor) == (ana.id, "sistema")
    assert await m.en_la_mesa(m.beto) == []
    assert codigo(await m.tomar(m.beto, m.ana)) == NO_ESTA
    await m.c.cocina("servida")
    await m.cierra(m.beto)
    await m.cierra(m.carla)
    assert await m.estado() == "cuenta_cerrada"


@pytest.mark.ac("AC-31.8", "AC-29.4")
async def test_si_era_lo_unico_que_detenia_a_la_mesa_la_mesa_avanza(mesa7: Mesa7) -> None:
    m = mesa7
    await m.cierra(m.beto)
    await m.cierra(m.carla)
    await m.se_va(m.ana)
    assert await m.estado() == "lista_para_enviar"
    (cervezas,) = await m.c.items_de(m.ana)
    r = await m.c.accion(f"/items/{cervezas.id}/cancelar", {"sesion_id": m.c.sesion_id(m.ana)})
    assert r.status_code == 200, r.text
    assert await m.estado() == "cuenta_cerrada"


@pytest.mark.ac("AC-31.8")
async def test_un_platillo_de_cortesia_no_deja_una_cuenta_en_la_mesa(mesa7: Mesa7) -> None:
    """La base admite precio 0: la cuenta de quien sólo pidió agua de la casa suma $0."""
    m = mesa7
    dani = await m.llega("Dani")
    await m.pide(dani, m.cortesia)
    await m.confirma(dani)
    await m.c.cocina("servida")
    await m.se_va(dani)
    assert (await m.miembro(dani)).estado == "retirado"
    assert await m.en_la_mesa(m.beto) == []
    await m.cierra(m.beto)
    assert (await m.consumo()).sin_responsable_centavos == 0


@pytest.mark.ac("AC-31.8", "AC-31.13")
async def test_una_cuenta_en_cero_de_antes_de_este_cambio_tampoco_detiene_a_nadie(
    mesa7: Mesa7,
) -> None:
    """Una fila que quedó así con la versión anterior: nadie la ve, no impide cerrar, y sale con
    el siguiente paso de la mesa. También con el atajo del personal."""
    m = mesa7
    await m.c.cocina("servida")
    vacias = [await m.llega("Dani"), await m.llega("Eva")]

    async def dejar_en_cero(token: str) -> None:
        await m.c.sesion.execute(
            text("UPDATE miembro_sesion SET estado = 'flotante' WHERE id = :m"),
            {"m": UUID(m.c.miembro(token))},
        )
        await m.c.sesion.commit()

    await dejar_en_cero(vacias[0])
    assert await m.en_la_mesa(m.beto) == []
    await m.cierra(m.beto)
    assert (await m.miembro(vacias[0])).estado == "retirado"
    await dejar_en_cero(vacias[1])
    r = await m.c.en_mesa("cuentas/cerrar", m.carla)
    assert r.status_code == 200, r.text
    assert (await m.miembro(vacias[1])).estado == "retirado"
    assert await m.estado() == "cuenta_cerrada"


# ---------------------------------------------------------------------------
# El aviso llega solo
# ---------------------------------------------------------------------------

Paso = Callable[[Mesa7], Awaitable[Response]]


@pytest.mark.ac("AC-31.14", "AC-40.4")
async def test_al_tomarla_cambian_la_mesa_de_todos_y_el_piso(sin_ana: Mesa7) -> None:
    """Sin vaciar ninguna memoria: la escritura misma tiene que hacer que se relea."""
    m = sin_ana
    comensales = [await m.c.etag_comensal(t) for t in (m.beto, m.carla)]
    version = await m.c.etag_mesas()
    assert (await m.tomar(m.beto, m.ana)).status_code == 200
    ahora = [await m.c.etag_comensal(t, vaciar=False) for t in (m.beto, m.carla)]
    assert all(a != b for a, b in zip(comensales, ahora, strict=True))
    assert await m.c.etag_mesas() != version
    piso = (await m.c.detalle())["miembros"]
    assert [(x["alias"], x["cuenta"]["consumo_centavos"]) for x in piso] == [
        ("Beto", 61000),
        ("Carla", 20000),
    ]


@pytest.mark.ac("AC-31.13")
async def test_un_reparto_que_pasa_del_cien_no_tumba_la_lectura_de_la_mesa(sin_ana: Mesa7) -> None:
    """Un dato que ninguna ruta escribe: la mesa se sigue leyendo y la cuenta no se mueve."""
    m = sin_ana
    (cervezas,) = await m.c.items_de(m.ana)
    await m.c.sesion.execute(
        text(
            "INSERT INTO reparto_cargo (sesion_id, item_id, miembro_id, parte_pb, posicion) "
            "VALUES (:s, :i, :m, 10000, 2)"
        ),
        {"s": UUID(m.c.sesion_id(m.beto)), "i": cervezas.id, "m": UUID(m.c.miembro(m.beto))},
    )
    await m.c.sesion.commit()
    assert await m.en_la_mesa(m.carla) == [("Ana", 13000)]
    antes = await m.foto()
    assert codigo(await m.tomar(m.carla, m.ana)) == (409, "REPARTO_INCONSISTENTE")
    assert await m.foto() == antes


@pytest.mark.ac("AC-31.13", "AC-31.14")
async def test_una_cuenta_repartida_muestra_y_pasa_solo_su_parte(sin_ana: Mesa7) -> None:
    """La costura de las cuentas repartidas (Spec 001 §7): Ana responde por un tercio de sus
    cervezas y Beto por el resto. El total que se enseña es el que se compara y el que se mueve, y
    lo que Beto ya tenía de ese cargo se suma con lo que toma."""
    m = sin_ana
    (cervezas,) = await m.c.items_de(m.ana)
    sesion_id, ana, beto = (
        UUID(m.c.sesion_id(m.beto)),
        UUID(m.c.miembro(m.ana)),
        UUID(m.c.miembro(m.beto)),
    )
    await m.c.sesion.execute(
        text(
            "UPDATE reparto_cargo SET parte_pb = 3333, posicion = 2 "
            "WHERE item_id = :i AND miembro_id = :m"
        ),
        {"i": cervezas.id, "m": ana},
    )
    await m.c.sesion.execute(
        text(
            "INSERT INTO reparto_cargo (sesion_id, item_id, miembro_id, parte_pb, posicion) "
            "VALUES (:s, :i, :m, 6667, 1)"
        ),
        {"s": sesion_id, "i": cervezas.id, "m": beto},
    )
    await m.c.sesion.commit()
    antes = await m.consumo()
    # $43.329 y $86.671: el centavo que sobra es de la última posición, la de Ana.
    assert antes.por_miembro[ana] == 4333
    assert await m.en_la_mesa(m.carla) == [("Ana", 4333)]
    r = await m.tomar(m.beto, m.ana, 4333)
    assert r.status_code == 200, r.text
    assert r.json()["consumo_centavos"] == 61000
    despues = await m.consumo()
    assert (despues.total_centavos, despues.sin_responsable_centavos) == (81000, 0)
