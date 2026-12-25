"""T-4.62: paso posterior al rollback a `v0.2.0` (`deploy/rollback/v0.2.0.sql`, deploy/README.md §4).

`v0.2.0` conoce la migración `0004` y todos sus estados, pero no tiene app del personal: una mesa
con la cuenta cerrada o pagada se quedaría trabada para siempre. El archivo destraba la **mesa** y
no toca a ningún comensal (medido el 23 de diciembre, 04 §11: reabrir a quien cerró detiene la
primera ronda, y reabrir a quien pagó le cobra dos veces).

Las mesas las montan los servicios de hoy, con lo que sólo escribe la versión nueva: entrar con la
llave, la cuenta que otra persona tomó, la orden vacía confirmada, un platillo cancelado. Después
atiende **el código de `v0.2.0`** en otro proceso, por HTTP (`tests/rollback_pruebas.py`), y al
final el de hoy otra vez.
"""

from __future__ import annotations

import asyncio
import json
import re
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.pool import NullPool

from app.core.errores import ErrorCarta
from app.core.seguridad import Invitado
from app.db.models import Mesa
from app.services import ciclo, comanda, correcciones, entrada, orden
from app.services.entrada import AutorPersonal
from tests.bd_pruebas import RAIZ, alembic, base_desechable
from tests.ciclo_pruebas import de_operador, de_personal, servir_comandas
from tests.fabricas import (
    crear_categoria,
    crear_mesa,
    crear_operador,
    crear_personal,
    crear_platillo,
    crear_restaurante,
)
from tests.llave_pruebas import llaves_de_prueba
from tests.orden_pruebas import comensal
from tests.rollback_pruebas import (
    V010,
    V020,
    Telefono,
    checks,
    codigo,
    codigo_de,
    correr_sql,
    enumerados,
    estados,
    foto,
    servidor,
    valores,
)

# Qué hace el archivo con cada estado de una mesa y de un comensal (`None`: no lo toca). Un estado
# nuevo en el CHECK hace fallar `test_cada_estado_de_hoy_tiene_su_caso`: se decide aquí, en el
# archivo y en su tabla de deploy/README.md §4.
CASOS_DE_MESA: dict[str, str | None] = {
    "activa": None,
    "lista_para_enviar": None,
    "cuenta_cerrada": "activa",
    "pagada": "cerrada",
    "cerrada": None,
    "cancelada": None,
}
CASOS_DE_COMENSAL: dict[str, str | None] = dict.fromkeys(
    ("activo", "desconectado", "cuenta_cerrada", "pagada", "flotante", "retirado")
)
# Los CHECK de `0004` que una migración posterior cambió, y por qué `v0.2.0` puede con ellos.
CHECKS_CAMBIADOS = {
    # Una tabla que `v0.2.0` siembra pero no lee: sus permisos llegaron después.
    ("permiso_rol", "ck_permiso_rol_permiso"),
    # `muchas_entradas`: nadie lo escribe desde T-4.22 y ninguna versión publicada lo escribió.
    ("solicitud_entrada", "ck_solicitud_motivo"),
}
# Lo que el archivo no puede tocar: ni una fila reescrita (se compara con su `xmin`).
NO_SE_TOCAN = (
    "miembro_sesion",
    "comanda",
    "comanda_orden",
    "orden_personal",
    "item_orden",
    "reparto_cargo",
    "movimiento_cargo",
    "llamada_mesero",
    "llave_mesa",
)
NADA = {"v020_mesas_reabiertas": 0, "v020_mesas_pagadas_cerradas": 0}


@dataclass
class Local:
    """Un restaurante una noche cualquiera, con el código de hoy, justo antes del Rollback."""

    url: str
    motor: AsyncEngine
    fabrica: async_sessionmaker[AsyncSession]
    restaurante_id: UUID
    dueno_id: UUID
    taco: str
    marisol: AutorPersonal
    mesas: dict[str, Mesa] = field(default_factory=dict)
    gente: dict[str, Invitado] = field(default_factory=dict)

    def sesion_de(self, nombre: str) -> UUID:
        return self.gente[nombre].sesion_id

    async def valor(self, sql: str, **p: object) -> Any:
        async with self.motor.connect() as conexion:
            return (await conexion.execute(text(sql), p)).scalar_one()

    async def mesa(self, nombre: str) -> str:
        """El estado de la sesión de esa persona."""
        sql = "SELECT estado FROM sesion_grupal WHERE id = :s"
        return str(await self.valor(sql, s=self.sesion_de(nombre)))

    async def persona(self, nombre: str) -> str:
        sql = "SELECT estado FROM miembro_sesion WHERE id = :m"
        return str(await self.valor(sql, m=self.gente[nombre].miembro_id))

    async def comandas(self, nombre: str) -> int:
        sql = "SELECT count(*) FROM comanda WHERE sesion_id = :s"
        return int(await self.valor(sql, s=self.sesion_de(nombre)))

    async def por_cobrar(self, sesion_id: UUID) -> int:
        """Lo que el código de hoy pide cobrar en esa mesa: las cuentas que no están pagadas."""
        async with self.fabrica() as s:
            cuentas = await ciclo.cuentas_de_la_sesion(
                s, sesion_id, restaurante_id=self.restaurante_id
            )
        async with self.motor.connect() as conexion:
            de_cada_quien = await estados(conexion, "miembro_sesion")
        return sum(
            c.total_a_cobrar_centavos for m, c in cuentas.items() if de_cada_quien[m] != "pagada"
        )


async def _montar(s: AsyncSession, local: Local) -> None:
    """Las mesas de la noche. Entre paréntesis, el estado en que quedan.

    1. (`cuenta_cerrada`) Ana cerró y avisó «ya pagué», Beto pagó, Caro se fue. Su comanda va por
       `atendida`: así está un pedido en la cocina.
    2. (`pagada`) Dani pagó antes de que le sirvieran: su comanda sigue `abierta`.
    3. (`activa`, ronda 1 sin mandar) Eva cerró sin pedir nada, Fede se fue, Gabi y Hugo arman.
    4. (ronda servida) Iván tomó la cuenta de Jo; Kim perdió su lugar con consumo; a Leo le
       cancelaron un platillo.
    5. (`activa`) Nico dijo «no voy a pedir» y Olga arma.
    6. (`cuenta_cerrada`) Pía y Quique cerraron sin pedir nada: nunca hubo comanda.
    7. (`cerrada`) Memo se fue antes; Rosa, sin pagar, y el dueño liberó la mesa con su cuenta
       cerrada.
    8. (`cancelada`) con una persona `desconectado`: estados que hoy no escribe nadie.
    9. y 10. libres.
    11. (`pagada`) Uli cerró sin pedir nada y se lo validaron: nunca hubo comanda.
    12. (`lista_para_enviar`) Vera acaba de mandar su pedido y nadie lo ha atendido."""
    rid, taco = local.restaurante_id, UUID(local.taco)
    dueno = de_operador(local.dueno_id)

    async def sentar(mesa: str, *nombres: str) -> None:
        for nombre in nombres:
            local.gente[nombre] = await comensal(s, local.mesas[mesa])

    async def pedir(*nombres: str) -> None:
        for nombre in nombres:
            await orden.agregar(s, local.gente[nombre], taco, cantidad=2)

    async def confirmar(*nombres: str) -> None:
        for nombre in nombres:
            await orden.confirmar(s, local.gente[nombre])

    async def cerrar(*nombres: str) -> None:
        for nombre in nombres:
            await ciclo.cerrar_mi_cuenta(s, local.gente[nombre], propina_centavos=1500)

    async def validar(nombre: str) -> None:
        quien = local.gente[nombre]
        await ciclo.validar_pago(s, rid, quien.sesion_id, quien.miembro_id, local.marisol)

    await sentar("1", "Ana", "Beto", "Caro")
    await entrada.salir(s, local.gente["Caro"])
    await pedir("Ana", "Beto")
    await confirmar("Ana", "Beto")
    await servir_comandas(s, local.sesion_de("Ana"), "atendida")
    await cerrar("Ana", "Beto")
    await ciclo.avisar_pago(s, local.gente["Ana"])
    await validar("Beto")

    await sentar("2", "Dani")
    await pedir("Dani")
    await confirmar("Dani")
    await cerrar("Dani")
    await validar("Dani")

    await sentar("3", "Eva", "Fede", "Gabi", "Hugo")
    await pedir("Gabi", "Hugo")
    await entrada.salir(s, local.gente["Fede"])
    await ciclo.cerrar_mi_cuenta(s, local.gente["Eva"])

    await sentar("4", "Iván", "Jo", "Kim", "Leo")
    await pedir("Iván", "Jo", "Kim", "Leo")
    de_mas = await orden.agregar(s, local.gente["Leo"], taco)
    await confirmar("Iván", "Jo", "Kim", "Leo")
    s4 = local.sesion_de("Iván")
    await correcciones.cancelar_item(s, rid, s4, de_mas.id, local.marisol)
    await servir_comandas(s, s4)
    for nombre in ("Jo", "Kim"):
        quien = local.gente[nombre].miembro_id
        await correcciones.perdio_su_lugar(s, rid, s4, quien, local.marisol)
    await correcciones.tomar_cuenta(
        s, local.gente["Iván"], local.gente["Jo"].miembro_id, total_visto_centavos=10_000
    )

    await sentar("5", "Nico", "Olga")
    await orden.no_voy_a_pedir(s, local.gente["Nico"])
    await pedir("Olga")

    await sentar("6", "Pía", "Quique")
    for nombre in ("Pía", "Quique"):
        await ciclo.cerrar_mi_cuenta(s, local.gente[nombre])

    await sentar("7", "Rosa", "Memo")
    await entrada.salir(s, local.gente["Memo"])
    await pedir("Rosa")
    await confirmar("Rosa")
    await servir_comandas(s, local.sesion_de("Rosa"))
    await cerrar("Rosa")
    await ciclo.liberar(s, rid, local.sesion_de("Rosa"), dueno, con_cargos=True)

    await sentar("8", "Sofi")
    await s.execute(
        text("UPDATE miembro_sesion SET estado = 'desconectado' WHERE id = :m"),
        {"m": local.gente["Sofi"].miembro_id},
    )
    await s.execute(
        text("UPDATE sesion_grupal SET estado = 'cancelada', fin = now() WHERE id = :s"),
        {"s": local.sesion_de("Sofi")},
    )
    await s.commit()

    await sentar("11", "Uli")
    await ciclo.cerrar_mi_cuenta(s, local.gente["Uli"])
    await validar("Uli")

    await sentar("12", "Vera")
    await pedir("Vera")
    await confirmar("Vera")


@asynccontextmanager
async def _local(url_bd: str, sufijo: str) -> AsyncIterator[Local]:
    async with base_desechable(url_bd, sufijo) as url:
        alembic("upgrade", "head", url=url)
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            fabrica = async_sessionmaker(motor, expire_on_commit=False)
            async with fabrica() as s:
                restaurante = await crear_restaurante(s, nombre="La Ceiba", slug="la-ceiba")
                categoria = await crear_categoria(s, restaurante)
                taco = await crear_platillo(s, restaurante, categoria, nombre="Taco", precio=50)
                dueno = await crear_operador(s, restaurante)
                marisol = await crear_personal(s, restaurante, nombre="Marisol")
                local = Local(
                    url,
                    motor,
                    fabrica,
                    restaurante.id,
                    dueno.usuario_id,
                    str(taco.id),
                    de_personal(marisol.id),
                )
                for numero in range(1, 13):
                    mesa = await crear_mesa(s, restaurante, numero=numero)
                    local.mesas[str(numero)] = mesa
                await _montar(s, local)
            yield local
        finally:
            llaves_de_prueba.vaciar()  # quien daba la llave vivía en esta base, que se borra
            await motor.dispose()


@pytest.fixture(scope="module")
def v020(tmp_path_factory: pytest.TempPathFactory) -> Path:
    return codigo_de(V020, tmp_path_factory.mktemp("etiqueta") / "v020")


@pytest.fixture
def registro(tmp_path: Path) -> Iterator[Path]:
    """El log de los servidores de la prueba: ninguno pudo dejar un error sin atender."""
    archivo = tmp_path / "servidor.log"
    archivo.touch()
    yield archivo
    assert "Traceback" not in archivo.read_text(encoding="utf-8")


# ---------------------------------------------------------------------------
# Guardas: un estado nuevo
# ---------------------------------------------------------------------------


async def test_cada_estado_de_hoy_tiene_su_caso(url_bd: str) -> None:
    """Un estado nuevo de mesa o de comensal, o un CHECK o un enumerado de `0004` que cambie,
    obliga a decidir qué ve `v0.2.0` y qué hace el archivo con él."""
    async with base_desechable(url_bd, "rb20_guarda") as url:
        motor = create_async_engine(url, poolclass=NullPool)
        try:
            alembic("upgrade", V020.migracion, url=url)
            async with motor.connect() as conexion:
                de_v020, tipos_de_v020 = await checks(conexion), await enumerados(conexion)
            alembic("upgrade", "head", url=url)
            async with motor.connect() as conexion:
                de_hoy, tipos_de_hoy = await checks(conexion), await enumerados(conexion)
        finally:
            await motor.dispose()
    assert {c for c, e in de_v020.items() if de_hoy.get(c) != e} == CHECKS_CAMBIADOS
    assert {t: tipos_de_hoy.get(t) for t in tipos_de_v020} == tipos_de_v020
    assert valores(de_hoy["sesion_grupal", "ck_sesion_grupal_estado"]) == set(CASOS_DE_MESA)
    assert valores(de_hoy["miembro_sesion", "ck_miembro_sesion_estado"]) == set(CASOS_DE_COMENSAL)


def test_el_archivo_es_una_sola_sentencia_y_solo_escribe_la_mesa_y_su_marca() -> None:
    sql = V020.archivo.read_text(encoding="utf-8")
    # Crudo, con comentarios: un editor que parta por `;` sin entenderlos no lo rompe.
    assert sql.count(";") == 1
    assert sql.rstrip().endswith(";")
    sentencia = re.sub(r"--[^\n]*", "", sql)
    for palabra in ("DELETE", "TRUNCATE", "DROP", "ALTER", "BEGIN", "COMMIT"):
        assert not re.search(rf"\b{palabra}\b", sentencia, re.IGNORECASE), palabra
    assert set(re.findall(r"\bUPDATE\s+(\w+)", sentencia, re.IGNORECASE)) == {"sesion_grupal"}
    assert re.findall(r"\bINSERT\s+INTO\s+(\w+)", sentencia, re.IGNORECASE) == ["marca_ciclo"]
    # Lo que delata en la respuesta que se pegó éste y no el de `v0.1.0`.
    assert all(c.startswith("v020_") for c in re.findall(r"\)\s+AS\s+(\w+)", sentencia))


def test_la_guia_dice_que_archivo_va_con_cada_version_y_que_hacer_con_cada_numero() -> None:
    """`deploy/README.md` §4 se lee con prisa: abre con la versión y su archivo, y explica cada
    columna que responde."""
    guia = (RAIZ / "deploy" / "README.md").read_text(encoding="utf-8")
    seccion = guia[guia.index("\n## 4. ") : guia.index("\n## 5. ")]
    for etiqueta in (V010, V020):
        fila = f"| **`{etiqueta.nombre}`** | [`{etiqueta.archivo.name}`]"
        assert -1 < seccion.find(fila) < seccion.index("**Deployments**")
        renglon = next(r for r in seccion.splitlines() if r.startswith(fila))
        assert f"(rollback/{etiqueta.archivo.name})" in renglon
        parte = seccion[seccion.index(f"\n### Rollback a `{etiqueta.nombre}`") :]
        parte = parte.split("\n### ")[1]
        # El paso que manda copiar nombra su archivo y ningún otro: el cruzado quita pagos validados.
        copia = next(r for r in parte.splitlines() if re.match(r"\d\. \*\*Copia", r))
        assert set(re.findall(r"v\d+\.\d+\.\d+\.sql", copia)) == {etiqueta.archivo.name}
        sentencia = re.sub(r"--[^\n]*", "", etiqueta.archivo.read_text(encoding="utf-8"))
        columnas = re.findall(r"\)\s+AS\s+(\w+)(?=,\n|;)", sentencia)
        assert len(columnas) >= 4
        assert [c for c in columnas if f"| `{c}` |" not in parte] == []
    archivos = {a.name for a in (RAIZ / "deploy" / "rollback").glob("*.sql")}
    assert archivos == {V010.archivo.name, V020.archivo.name}


# ---------------------------------------------------------------------------
# El archivo
# ---------------------------------------------------------------------------


async def test_destraba_las_mesas_sin_tocar_a_nadie_y_la_segunda_vez_no_cambia_nada(
    url_bd: str,
) -> None:
    async with _local(url_bd, "rb20_filas") as local:
        async with local.motor.connect() as conexion:
            mesas = await estados(conexion, "sesion_grupal")
            assert set(mesas.values()) == set(CASOS_DE_MESA)
            assert set((await estados(conexion, "miembro_sesion")).values()) >= (
                set(CASOS_DE_COMENSAL) - {"activo"}
            )
            intactas = await foto(conexion, NO_SE_TOCAN)
        antes = await _mesas(local)

        resumen = await correr_sql(local.motor, V020)

        assert resumen == {
            "v020_mesas_reabiertas": 2,  # la 1 y la 6
            "v020_mesas_pagadas_cerradas": 2,  # la 2 y la 11, que nunca tuvo comanda
            # La de Ana y Beto (en la cocina), la de Dani (pagó antes de comer) y la de Vera.
            "v020_comandas_sin_servir": 3,
            "v020_archivo_equivocado": 0,
        }
        async with local.motor.connect() as conexion:
            assert await estados(conexion, "sesion_grupal") == {
                sesion: CASOS_DE_MESA[estado] or estado for sesion, estado in mesas.items()
            }
            assert await foto(conexion, NO_SE_TOCAN) == intactas
        # La fila entera: lo que no está aquí (la actividad, los pagos, otra mesa) queda igual.
        despues = await _mesas(local)
        reabierta, limpia = {"estado", "cuenta_cerrada_en"}, {"estado", "fin"}
        assert {
            sesion: {c for c in fila if fila[c] != despues[sesion][c]}
            for sesion, fila in antes.items()
            if fila != despues[sesion]
        } == {
            str(local.sesion_de("Ana")): reabierta,
            str(local.sesion_de("Pía")): reabierta,
            str(local.sesion_de("Dani")): limpia,
            str(local.sesion_de("Uli")): limpia,
        }
        # La reabierta queda como «reabrir mesa»; la pagada, como «mesa limpia» del sistema.
        una = "SELECT (cuenta_cerrada_en IS NULL AND fin IS NULL) FROM sesion_grupal WHERE id = :s"
        assert await local.valor(una, s=local.sesion_de("Ana"))
        otra = (
            "SELECT (fin >= pagada_en AND NOT liberada_sin_pago) FROM sesion_grupal WHERE id = :s"
        )
        assert await local.valor(otra, s=local.sesion_de("Dani"))
        async with local.motor.connect() as conexion:
            marcas = await conexion.execute(
                text("SELECT sesion_id, autor FROM marca_ciclo WHERE paso = 'mesa_limpia'")
            )
            assert {tuple(m) for m in marcas} == {
                (local.sesion_de("Dani"), "sistema"),
                (local.sesion_de("Uli"), "sistema"),
            }
            todo = (*NO_SE_TOCAN, "sesion_grupal", "marca_ciclo")
            una_vez = await foto(conexion, todo)

        # La comanda de Dani ya no se cuenta: su mesa está cerrada. Las otras dos, sí.
        otra_vez = await correr_sql(local.motor, V020)
        assert otra_vez == NADA | {"v020_comandas_sin_servir": 2, "v020_archivo_equivocado": 0}
        async with local.motor.connect() as conexion:
            assert await foto(conexion, todo) == una_vez


async def _mesas(local: Local) -> dict[str, dict[str, Any]]:
    """Cada sesión con todas sus columnas."""
    async with local.motor.connect() as conexion:
        filas = await conexion.execute(text("SELECT to_jsonb(t)::text FROM sesion_grupal t"))
        return {fila["id"]: fila for fila in map(json.loads, filas.scalars())}


async def test_el_archivo_espera_a_la_mesa_ocupada_y_se_aplica_entero(url_bd: str) -> None:
    """Se pega con `v0.2.0` atendiendo: si alguien está escribiendo en una mesa, el archivo la
    espera, no la salta, y hasta entonces ninguna otra ha cambiado."""
    async with _local(url_bd, "rb20_espera") as local:
        antes = await _mesas(local)
        async with local.motor.connect() as ocupada:
            await ocupada.execute(
                text("SELECT id FROM sesion_grupal WHERE id = :s FOR UPDATE"),
                {"s": local.sesion_de("Ana")},
            )
            pid = (await ocupada.execute(text("SELECT pg_backend_pid()"))).scalar_one()
            corrida = asyncio.create_task(correr_sql(local.motor, V020))
            try:
                async with asyncio.timeout(10):
                    while not await local.valor(
                        "SELECT count(*) FROM pg_stat_activity "
                        "WHERE CAST(:p AS integer) = ANY (pg_blocking_pids(pid))",
                        p=pid,
                    ):
                        assert not corrida.done(), "el archivo no esperó a la mesa ocupada"
                        await asyncio.sleep(0.02)
                assert await _mesas(local) == antes
            finally:
                await ocupada.rollback()
                resumen = await corrida
        assert (resumen["v020_mesas_reabiertas"], resumen["v020_mesas_pagadas_cerradas"]) == (2, 2)
        quedan = {fila["estado"] for fila in (await _mesas(local)).values()}
        assert quedan == set(CASOS_DE_MESA) - {"cuenta_cerrada", "pagada"}


async def test_v020_atiende_antes_y_despues_y_la_version_nueva_sigue_donde_iba(
    url_bd: str, v020: Path, registro: Path
) -> None:
    """La noche entera: Rollback, `v0.2.0` atiende las mesas abiertas, alguien pega el archivo ya
    con gente dentro, las trabadas vuelven a funcionar y se sube otra vez la versión nueva."""
    async with _local(url_bd, "rb20_noche") as local:
        debe = {n: await local.por_cobrar(local.sesion_de(n)) for n in ("Ana", "Iván")}
        assert debe == {"Ana": 11_500, "Iván": 40_000}
        with servidor(v020, local.url, registro, dueno=local.dueno_id) as api:
            _las_trabadas_no_abren(local, api)
            await _las_abiertas_funcionan(local, api)
            async with local.motor.connect() as conexion:
                intactas = await foto(conexion, NO_SE_TOCAN)
            resumen = await correr_sql(local.motor, V020)
            async with local.motor.connect() as conexion:
                assert await foto(conexion, NO_SE_TOCAN) == intactas
            # Las tres de antes (Ana y Beto, Dani, Vera) y las tres que `v0.2.0` acaba de mandar.
            assert (resumen["v020_mesas_reabiertas"], resumen["v020_comandas_sin_servir"]) == (2, 6)
            await _las_trabadas_vuelven(local, api)
            _el_panel_del_dueno(local, api)
            otra_vez = await correr_sql(local.motor, V020)
            assert {k: otra_vez[k] for k in NADA} == NADA
        await _de_vuelta_en_la_version_nueva(local, registro, debe)


def _las_trabadas_no_abren(local: Local, api: httpx.Client) -> None:
    for mesa, nombre in (("1", "Ana"), ("2", "Dani"), ("6", "Pía")):
        nuevo = Telefono(api)
        assert codigo(nuevo.entrar(local.mesas[mesa].codigo_publico)) == (
            409,
            "MESA_CERRANDO_CUENTA",
        )
        sentado = Telefono.de(api, local.gente[nombre])
        assert codigo(sentado.pedir("GET", "/sesion")) == (410, "SESION_CERRADA")


async def _las_abiertas_funcionan(local: Local, api: httpx.Client) -> None:
    """Entrar, pedir, confirmar entre dos, salir y llamar al mesero, sin haber corrido nada."""
    telefonos = {n: Telefono.de(api, q) for n, q in local.gente.items()}
    taco = {"platillo_id": local.taco, "cantidad": 1}

    # Mesa 3: ni Eva (cerró sin pedir) ni Fede (se fue) detienen la primera ronda.
    assert codigo(telefonos["Gabi"].pedir("POST", "/orden/confirmar")) == (200, "")
    assert await local.comandas("Gabi") == 0
    assert codigo(telefonos["Hugo"].pedir("POST", "/orden/confirmar")) == (200, "")
    assert await local.comandas("Gabi") == 1
    assert codigo(telefonos["Eva"].pedir("POST", "/orden/items", taco)) == (409, "CUENTA_CERRADA")
    assert codigo(telefonos["Eva"].pedir("GET", "/sesion")) == (200, "")
    assert codigo(telefonos["Eva"].pedir("POST", "/mesa/salir")) == (204, "")
    assert codigo(telefonos["Fede"].pedir("POST", "/orden/items", taco))[0] == 403
    # `v0.2.0` deja salir a quien todavía espera su comida (T-3.24 lo cerró después).
    assert codigo(telefonos["Gabi"].pedir("POST", "/mesa/salir")) == (204, "")

    # Mesa 4: con la cuenta que tomó otra persona, un flotante y un platillo cancelado.
    vista = telefonos["Iván"].pedir("GET", "/sesion").json()
    assert {m["estado"] for m in vista["miembros"]} >= {"flotante"}
    item = telefonos["Leo"].pedir("POST", "/orden/items", taco).json()["items"][-1]["id"]
    cambio = telefonos["Leo"].pedir("PATCH", f"/orden/items/{item}", {"cantidad": 3})
    assert codigo(cambio) == (200, "")
    assert codigo(telefonos["Leo"].pedir("DELETE", f"/orden/items/{item}"))[0] in (200, 204)
    assert codigo(telefonos["Iván"].pedir("POST", "/orden/items", taco)) == (201, "")
    assert codigo(telefonos["Iván"].pedir("POST", "/orden/confirmar")) == (200, "")
    assert await local.comandas("Iván") == 2
    assert codigo(telefonos["Kim"].pedir("POST", "/orden/items", taco))[0] == 403
    assert codigo(telefonos["Iván"].pedir("POST", "/mesa/salir")) == (409, "CARGOS_SIN_PAGAR")
    assert codigo(telefonos["Leo"].pedir("POST", "/llamar-mesero")) == (201, "")

    # Mesa 5: la orden vacía de quien no va a pedir cuenta como lista y no estorba.
    assert codigo(telefonos["Olga"].pedir("POST", "/orden/confirmar")) == (200, "")
    assert await local.comandas("Olga") == 1
    assert codigo(telefonos["Nico"].pedir("GET", "/sesion")) == (200, "")
    assert codigo(telefonos["Nico"].pedir("POST", "/orden/items", taco)) == (201, "")

    # Mesa 9, libre: un grupo entero que sólo ha visto `v0.2.0`, y la analítica de su teléfono.
    tere = Telefono(api)
    assert codigo(tere.entrar(local.mesas["9"].codigo_publico)) == (200, "")
    evento = {"tipo": "dish_view", "platillo_id": local.taco}
    assert codigo(tere.pedir("POST", "/eventos", {"eventos": [evento]})) == (202, "")
    assert codigo(tere.pedir("GET", "/menu/la-ceiba")) == (200, "")
    assert codigo(tere.pedir("POST", "/mesa/salir")) == (204, "")


async def _las_trabadas_vuelven(local: Local, api: httpx.Client) -> None:
    taco = {"platillo_id": local.taco, "cantidad": 1}
    # Con y sin comanda previa: entra alguien nuevo, pide, confirma y su ronda sale sin esperar a
    # quien cerró, a quien pagó ni a quien se fue.
    for mesa, nombre in (("1", "Ana"), ("6", "Pía")):
        antes = await local.comandas(nombre)
        nuevo = Telefono(api)
        assert codigo(nuevo.entrar(local.mesas[mesa].codigo_publico)) == (200, "")
        assert nuevo.sesion_id == str(local.sesion_de(nombre))  # el mismo grupo, no otro
        assert codigo(nuevo.pedir("POST", "/orden/items", taco)) == (201, "")
        assert codigo(nuevo.pedir("POST", "/orden/confirmar")) == (200, "")
        assert await local.comandas(nombre) == antes + 1
    # Quien cerró su cuenta la sigue teniendo cerrada: ve la mesa, llama, y no pide.
    ana = Telefono.de(api, local.gente["Ana"])
    assert codigo(ana.pedir("GET", "/sesion")) == (200, "")
    assert codigo(ana.pedir("POST", "/orden/items", taco)) == (409, "CUENTA_CERRADA")
    assert codigo(ana.pedir("POST", "/llamar-mesero")) == (201, "")
    # Quien pagó está libre para sentarse en otra mesa.
    beto = Telefono.de(api, local.gente["Beto"])
    assert codigo(beto.entrar(local.mesas["10"].codigo_publico)) == (200, "")
    # La pagada se cerró: el siguiente grupo no entra a la de Dani.
    siguiente = Telefono(api)
    assert codigo(siguiente.entrar(local.mesas["2"].codigo_publico)) == (200, "")
    assert siguiente.sesion_id != str(local.sesion_de("Dani"))
    assert [await local.persona(n) for n in ("Ana", "Beto", "Caro")] == [
        "cuenta_cerrada",
        "pagada",
        "retirado",
    ]


def _el_panel_del_dueno(local: Local, api: httpx.Client) -> None:
    """El panel de `v0.2.0` lee y escribe sobre las columnas y los disparadores de hoy."""
    raiz = f"/api/v1/admin/restaurantes/{local.restaurante_id}"
    for ruta in ("", "/categorias", "/platillos", "/mesas", "/personal", "/mesas/qr.pdf"):
        assert api.get(raiz + ruta).status_code == 200, ruta
    r = api.post(f"{raiz}/platillos", json={"nombre": "Agua", "precio": "25.00"})
    assert r.status_code == 201, r.text
    platillo = f"/api/v1/admin/platillos/{r.json()['id']}"
    assert api.patch(platillo, json={"disponible": False}).status_code == 200
    assert api.delete(platillo).status_code in (200, 204)
    # Los pedidos en vivo todavía no existen en esa versión: lo dice la guía.
    assert api.get(f"{raiz}/mesas-vivo").status_code == 404


async def _de_vuelta_en_la_version_nueva(
    local: Local, registro: Path, debe: dict[str, int]
) -> None:
    """Se vuelve a subir la versión nueva: nadie debe de más ni de menos, y el personal cobra y
    libera como siempre."""
    rid, s1, s4 = local.restaurante_id, local.sesion_de("Ana"), local.sesion_de("Iván")
    taco = 5_000
    # Lo mismo que antes del Rollback, más lo que se pidió con `v0.2.0` (un taco en cada mesa).
    assert await local.por_cobrar(s1) == debe["Ana"] + taco
    assert await local.por_cobrar(s4) == debe["Iván"] + taco
    with servidor(RAIZ, local.url, registro) as api:
        ana, ivan = (Telefono.de(api, local.gente[n]) for n in ("Ana", "Iván"))
        assert codigo(ana.pedir("GET", "/sesion")) == (200, "")
        assert codigo(ana.pedir("GET", "/cuenta")) == (200, "")
        assert codigo(ivan.pedir("GET", "/cuenta")) == (200, "")
    async with local.fabrica() as s:
        # El servicio devuelve lo que quedó sin servir en las mesas vivas: de las tres de antes y
        # las cinco que `v0.2.0` mandó, todas menos la de Dani, que es de una mesa ya cerrada
        # (T-4.78): sigue en la base y no la pinta ninguna pantalla.
        pendientes = await comanda.comandas_pendientes(s, rid)
        assert len(pendientes.comandas) == 7
        assert local.sesion_de("Dani") not in {c.sesion_id for c in pendientes.comandas}
        await _servir_la_mesa(s, local, s1)
        cuentas = await ciclo.cuentas_de_la_sesion(s, s1, restaurante_id=rid)
        for miembro_id, cuenta in cuentas.items():
            if miembro_id == local.gente["Beto"].miembro_id:
                continue  # ya pagó: no se le cobra otra vez
            if miembro_id != local.gente["Ana"].miembro_id:  # quien llegó con `v0.2.0`
                await ciclo.cerrar_cuenta_de_comensal(s, rid, s1, miembro_id, local.marisol)
            total = cuenta.total_a_cobrar_centavos
            await ciclo.validar_pago(
                s, rid, s1, miembro_id, local.marisol, total_visto_centavos=total
            )
        assert await local.mesa("Ana") == "pagada"
        await ciclo.mesa_limpia(s, rid, s1, local.marisol)
        # Lo de Gabi, que se fue sin comer, no es de nadie: esa mesa la libera el dueño.
        s3, dueno = local.sesion_de("Gabi"), de_operador(local.dueno_id)
        with pytest.raises(ErrorCarta) as error:
            await ciclo.liberar(s, rid, s3, local.marisol)
        assert error.value.codigo == "CARGOS_SIN_PAGAR"
        await ciclo.liberar(s, rid, s3, dueno, con_cargos=True)
    assert [await local.mesa(n) for n in ("Ana", "Gabi")] == ["cerrada", "cerrada"]


async def _servir_la_mesa(s: AsyncSession, local: Local, sesion_id: UUID) -> None:
    """Marisol marca «Servida» en cada pedido de esa mesa, esté por atender o en la cocina."""
    pendientes = await comanda.comandas_pendientes(s, local.restaurante_id)
    for pedido in pendientes.comandas:
        if pedido.sesion_id == sesion_id:
            await comanda.servir(s, local.restaurante_id, pedido.id, local.marisol.personal_id)


async def test_con_todos_cerrados_la_version_nueva_cobra_lo_mismo_que_antes(url_bd: str) -> None:
    """Se vuelve atrás y adelante sin que nadie toque la mesa: queda `activa` con todas las cuentas
    cerradas. El personal valida y la mesa llega a `pagada`, sin reabrir ni cerrar nada."""
    async with _local(url_bd, "rb20_todos") as local:
        s1 = local.sesion_de("Ana")
        antes = await local.por_cobrar(s1)
        await correr_sql(local.motor, V020)
        assert await local.mesa("Ana") == "activa"
        assert await local.por_cobrar(s1) == antes == 11_500
        async with local.fabrica() as s:
            quien = local.gente["Ana"].miembro_id
            await ciclo.validar_pago(
                s, local.restaurante_id, s1, quien, local.marisol, total_visto_centavos=antes
            )
            assert await local.mesa("Ana") == "pagada"
            await _servir_la_mesa(s, local, s1)
            await ciclo.mesa_limpia(s, local.restaurante_id, s1, local.marisol)
        assert await local.mesa("Ana") == "cerrada"


async def test_v020_cierra_sola_una_mesa_reabierta_que_nadie_cobro(
    url_bd: str, v020: Path, registro: Path
) -> None:
    """Lo que la guía le avisa al restaurante: a las 3 h sin actividad `v0.2.0` cierra la mesa
    aunque deba. Lo que se debía sigue en la base."""
    async with _local(url_bd, "rb20_reloj") as local:
        async with local.motor.begin() as conexion:
            await conexion.execute(
                text(
                    "UPDATE sesion_grupal SET inicio = now() - interval '5 hours', "
                    "ultima_actividad_en = now() - interval '181 minutes' WHERE id = :s"
                ),
                {"s": local.sesion_de("Ana")},
            )
        mesa_1 = local.mesas["1"].codigo_publico
        with servidor(v020, local.url, registro) as api:  # su primera pasada es al arrancar
            assert codigo(Telefono(api).entrar(mesa_1)) == (409, "MESA_CERRANDO_CUENTA")
        assert await local.mesa("Ana") == "cuenta_cerrada"  # trabada: ni el reloj la cierra
        await correr_sql(local.motor, V020)
        assert await local.mesa("Ana") == "activa"
        with servidor(v020, local.url, registro) as api:
            nuevo = Telefono(api)
            assert codigo(nuevo.entrar(mesa_1)) == (200, "")
            assert nuevo.sesion_id != str(local.sesion_de("Ana"))
        assert await local.mesa("Ana") == "cerrada"
        assert await local.persona("Ana") == "cuenta_cerrada"
        assert await local.por_cobrar(local.sesion_de("Ana")) == 11_500


async def test_la_respuesta_delata_que_se_pego_el_otro_archivo(url_bd: str) -> None:
    """El de `v0.1.0` regresa a la mesa a quien ya se fue: corrido por error con `v0.2.0`, el de
    `v0.2.0` lo dice. Al revés no hace daño, y el de `v0.1.0` termina el trabajo."""
    async with _local(url_bd, "rb20_error") as local:
        equivocado = await correr_sql(local.motor, V010)
        assert not any(columna.startswith("v020_") for columna in equivocado)
        resumen = await correr_sql(local.motor, V020)
        # Caro (mesa 1), Fede (mesa 3) y Jo (mesa 4). Memo no: su mesa ya estaba cerrada.
        assert resumen["v020_archivo_equivocado"] == 3
    async with _local(url_bd, "rb20_reves") as local:
        await correr_sql(local.motor, V020)
        assert (await correr_sql(local.motor, V010))["sesiones_reabiertas"] == 0
        async with local.motor.connect() as conexion:
            quedan = set((await estados(conexion, "miembro_sesion")).values())
            assert quedan == {"activo", "desconectado"}
            assert set((await estados(conexion, "sesion_grupal")).values()) <= {
                "activa",
                "lista_para_enviar",
                "cerrada",
                "cancelada",
            }
