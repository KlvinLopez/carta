"""La memoria del piso **con vida** (ronda 1 de revisión de la maestra sobre T-4.4).

`tests/conftest.py` deja `avisos.memoria_piso` sin vida en toda prueba: las fábricas escriben
directo en la base y en las pruebas no sale el `NOTIFY`. Estas pruebas se la dan
(`memoria_viva`, los 60 s de la escucha sana) para ejercitar lo que la memoria cambia:

- **B1.** Con la memoria llena y una entrada vencida, la foto nueva se guarda bajo su clave: el
  personal de un restaurante nunca recibe la foto (ni las comandas) de otro.
- **B2.** Sólo una foto **recién leída** puede rechazar (`comanda.decidir_con_el_piso`, la regla
  de `sesion.estado`): un aparato recién autorizado (su `INSERT` no avisa), una persona recién
  dada de alta y un dueño recién añadido entran aunque la foto de la memoria no los tenga, por
  `GET /op/mesas`, `mesas-vivo` y sus líneas.
- **B3.** Las revocaciones siguen rechazando por HTTP con la memoria viva: las decide la
  dependencia de la ruta contra la base, no la foto.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Iterator
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.firebase import obtener_verificador
from app.core.seguridad import COOKIE_APARATO, COOKIE_LINEA_PANEL, COOKIE_PERSONAL
from app.db import async_session
from app.db.models import Restaurante, Usuario
from app.main import app
from app.services import avisos, personal
from app.services import sesion as servicio_sesion
from tests import fabricas
from tests.aparato_pruebas import aparatos_de_prueba, autorizar
from tests.auth_pruebas import VERIFICADOR_DE_PRUEBA
from tests.auth_pruebas import cabecera_de as cabecera_admin
from tests.avisos_pruebas import LineaCruda, MesaConfirmada, cliente_confirmado
from tests.borrado_pruebas import borrado_fisico
from tests.comanda_pruebas import borrar_restaurante, comensales, pedir_y_confirmar
from tests.conftest import Fabrica
from tests.personal_pruebas import cabecera_de, token_de

OP = "/api/v1/op"
A = "/api/v1/admin"


@pytest.fixture
def memoria_viva() -> Iterator[None]:
    avisos.memoria_piso.vida = servicio_sesion.VIDA_ESTADO_CON_ESCUCHA_SEGUNDOS
    avisos.memoria_piso.vaciar()
    yield
    avisos.memoria_piso.vida = 0.0
    avisos.memoria_piso.vaciar()


class _Foto:
    def __init__(self, restaurante_id: UUID) -> None:
        self.restaurante_id = restaurante_id


# ---------------------------------------------------------------------------
# B1: la clave de la memoria
# ---------------------------------------------------------------------------


def test_la_memoria_llena_guarda_la_foto_nueva_bajo_su_clave() -> None:
    """Con `maximo` alcanzado y entradas vencidas, `guardar` soltaba lo vencido con un bucle
    que reasignaba la variable de la clave: la foto nueva quedaba bajo la última vencida."""
    reloj = [0.0]
    memoria: servicio_sesion.CacheEstados[_Foto] = servicio_sesion.CacheEstados(
        vida=60.0, reloj=lambda: reloj[0], maximo=2, clave="restaurante_id"
    )
    a, b, c = _Foto(uuid4()), _Foto(uuid4()), _Foto(uuid4())
    for foto in (a, b):
        memoria.guardar(foto, memoria.generacion(foto.restaurante_id))
    reloj[0] = 61.0
    memoria.guardar(c, memoria.generacion(c.restaurante_id))
    assert memoria.obtener(c.restaurante_id) is c
    assert memoria.obtener(a.restaurante_id) is not c
    assert memoria.obtener(b.restaurante_id) is not c
    assert memoria.obtener(a.restaurante_id) is None and memoria.obtener(b.restaurante_id) is None


def test_obtener_suelta_lo_vencido_y_nunca_da_la_foto_de_otra_clave() -> None:
    reloj = [0.0]
    memoria: servicio_sesion.CacheEstados[_Foto] = servicio_sesion.CacheEstados(
        vida=60.0, reloj=lambda: reloj[0], clave="restaurante_id"
    )
    a = _Foto(uuid4())
    memoria.guardar(a, memoria.generacion(a.restaurante_id))
    reloj[0] = 60.0
    assert memoria.obtener(a.restaurante_id) is None
    assert a.restaurante_id not in memoria._fotos  # lo vencido sale al leerlo
    ajena = uuid4()
    memoria._fotos[ajena] = servicio_sesion._Entrada(_Foto(uuid4()), reloj[0] + 60.0)
    assert memoria.obtener(ajena) is None  # una foto que no es de esa clave nunca sale


async def test_con_la_memoria_llena_cada_restaurante_ve_su_piso_y_sus_comandas(
    cliente: AsyncClient,
    sesion: AsyncSession,
    fabrica_restaurante: Fabrica,
    fabrica_mesa: Fabrica,
    fabrica_categoria: Fabrica,
    fabrica_platillo: Fabrica,
    fabrica_personal: Fabrica,
    memoria_viva: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """El caso de la revisión: tres restaurantes, una memoria de dos y el reloj adelantado. Sin
    el arreglo, la foto de A quedaba bajo la clave de C: el personal de C recibía 401 y sus
    comandas eran las de A."""
    locales: dict[str, tuple[set[str], dict[str, str]]] = {}
    for nombre in ("A", "B", "C"):
        restaurante = await fabrica_restaurante(nombre=f"Fonda {nombre}")
        mesa = await fabrica_mesa(restaurante)
        platillo = await fabrica_platillo(restaurante, await fabrica_categoria(restaurante))
        cabecera = await cabecera_de(sesion, await fabrica_personal(restaurante))
        if nombre != "B":  # A y C con una comanda pendiente cada uno
            (token,) = await comensales(cliente, mesa.codigo_publico, 1)
            await pedir_y_confirmar(cliente, token, platillo.id)
        locales[nombre] = ({str(mesa.id)}, cabecera)
    reloj = [1000.0]
    monkeypatch.setattr(avisos.memoria_piso, "reloj", lambda: reloj[0])
    monkeypatch.setattr(avisos.memoria_piso, "maximo", 2)
    for nombre in ("B", "C"):
        assert (await cliente.get(f"{OP}/mesas", headers=locales[nombre][1])).status_code == 200
    reloj[0] += 61.0  # las dos vencen; la memoria sigue llena
    for nombre in ("A", "C", "A", "B", "C"):
        mesas_propias, cabecera = locales[nombre]
        piso = await cliente.get(f"{OP}/mesas", headers=cabecera)
        assert piso.status_code == 200, (nombre, piso.text)
        assert {m["id"] for m in piso.json()["mesas"]} == mesas_propias, nombre
        pendientes = await cliente.get(f"{OP}/comandas", headers=cabecera)
        assert pendientes.status_code == 200, (nombre, pendientes.text)
        de_la_respuesta = {c["mesa_id"] for c in pendientes.json()["comandas"]}
        assert de_la_respuesta == (set() if nombre == "B" else mesas_propias), nombre
        # Y en la memoria, cada clave guarda la foto de su restaurante (lo que rompía `guardar`;
        # `decidir_con_el_piso` lo tapa en `GET /op/mesas`, pero no en las demás lecturas).
        guardadas = avisos.memoria_piso._fotos.items()
        assert all(e.foto.restaurante_id == rid for rid, e in guardadas), nombre


# ---------------------------------------------------------------------------
# B2: sólo una foto recién leída puede rechazar (HTTP)
# ---------------------------------------------------------------------------


async def test_un_aparato_recien_autorizado_entra_con_la_foto_caliente(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_mesa: Fabrica,
    fabrica_personal: Fabrica,
    memoria_viva: None,
) -> None:
    """El `INSERT` de `aparatos.aprobar` no avisa (`tr_aviso_aparato_personal` es `AFTER DELETE
    OR UPDATE OF activo`) ni pasa por `RutaOp`: la foto de la memoria no lo tiene."""
    await fabrica_mesa(restaurante)
    persona = await fabrica_personal(restaurante)
    assert (
        await cliente.get(f"{OP}/mesas", headers=await cabecera_de(sesion, persona))
    ).status_code == 200
    assert avisos.memoria_piso.obtener(restaurante.id) is not None  # la foto, caliente
    nuevo, valor = await autorizar(sesion, restaurante.id, "Tablet nueva")
    token = await token_de(sesion, persona, aparato_id=nuevo.id)
    respuesta = await cliente.get(
        f"{OP}/mesas", headers={"Cookie": f"{COOKIE_PERSONAL}={token}; {COOKIE_APARATO}={valor}"}
    )
    assert respuesta.status_code == 200, respuesta.text


async def test_una_persona_recien_dada_de_alta_entra_con_la_foto_caliente(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_mesa: Fabrica,
    fabrica_personal: Fabrica,
    memoria_viva: None,
) -> None:
    await fabrica_mesa(restaurante)
    primera = await fabrica_personal(restaurante, nombre="Marisol")
    assert (
        await cliente.get(f"{OP}/mesas", headers=await cabecera_de(sesion, primera))
    ).status_code == 200
    nueva = await fabrica_personal(restaurante, nombre="Ernesto")
    respuesta = await cliente.get(f"{OP}/mesas", headers=await cabecera_de(sesion, nueva))
    assert respuesta.status_code == 200, respuesta.text
    assert respuesta.json()["yo"]["persona"]["id"] == str(nueva.id)


async def test_un_dueno_recien_anadido_ve_mesas_vivo_con_la_foto_caliente(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_mesa: Fabrica,
    fabrica_operador: Fabrica,
    memoria_viva: None,
) -> None:
    await fabrica_mesa(restaurante)
    base = f"{A}/restaurantes/{restaurante.id}/mesas-vivo"
    primero = await sesion.get(Usuario, (await fabrica_operador(restaurante)).usuario_id)
    assert primero is not None
    assert (
        await cliente.get(base, headers=cabecera_admin(primero.firebase_uid))
    ).status_code == 200
    segundo = await sesion.get(Usuario, (await fabrica_operador(restaurante)).usuario_id)
    assert segundo is not None
    respuesta = await cliente.get(base, headers=cabecera_admin(segundo.firebase_uid))
    assert respuesta.status_code == 200, respuesta.text


# ---------------------------------------------------------------------------
# B2: las líneas (datos confirmados: la línea habla con la aplicación sin la transacción de la
# prueba, `tests/avisos_pruebas.py`)
# ---------------------------------------------------------------------------


@pytest.fixture
async def local(esquema_migrado: str) -> AsyncIterator[dict[str, Any]]:
    mesa = await MesaConfirmada.crear()
    async with async_session() as s:
        restaurante = await s.get(Restaurante, mesa.restaurante)
        assert restaurante is not None
        persona = await fabricas.crear_personal(s, restaurante, nombre="Marisol")
        operador = await fabricas.crear_operador(s, restaurante)
        usuario = await s.get(Usuario, operador.usuario_id)
        assert usuario is not None
        datos: dict[str, Any] = {
            "rid": restaurante.id,
            "persona": persona,
            "aparato": await aparatos_de_prueba.de(s, restaurante.id),
            "token": await token_de(s, persona),
            "usuarios": [usuario.id],
            "uid": usuario.firebase_uid,
        }
    try:
        yield datos
    finally:
        await borrar_restaurante(async_session, mesa.restaurante)
        async with async_session() as s:
            async with borrado_fisico(s):
                for uid in datos["usuarios"]:
                    await s.execute(text("DELETE FROM usuario WHERE id = :u"), {"u": uid})
            await s.commit()


@pytest.fixture
async def http(esquema_migrado: str) -> AsyncIterator[AsyncClient]:
    app.dependency_overrides[obtener_verificador] = lambda: VERIFICADOR_DE_PRUEBA
    try:
        async with await cliente_confirmado() as cliente:
            yield cliente
    finally:
        app.dependency_overrides.pop(obtener_verificador, None)


async def _calentar(http: AsyncClient, local: dict[str, Any]) -> None:
    cookie = f"{COOKIE_PERSONAL}={local['token']}; {COOKIE_APARATO}={local['aparato']}"
    respuesta = await http.get(f"{OP}/mesas", headers={"Cookie": cookie})
    assert respuesta.status_code == 200, respuesta.text
    assert avisos.memoria_piso.obtener(local["rid"]) is not None


async def _primer_mensaje(linea: LineaCruda) -> str:
    await linea.abrir()
    try:
        mensaje = await linea.siguiente()
        return mensaje.evento
    finally:
        await linea.cerrar()


async def test_la_linea_de_un_aparato_recien_autorizado_abre_con_hola(
    local: dict[str, Any], http: AsyncClient, memoria_viva: None
) -> None:
    await _calentar(http, local)
    async with async_session() as s:
        nuevo, valor = await autorizar(s, local["rid"], "Tablet nueva")
        token = await token_de(s, local["persona"], aparato_id=nuevo.id)
    linea = LineaCruda(token, ruta=f"{OP}/eventos", cookie=COOKIE_PERSONAL, aparato=valor)
    assert await _primer_mensaje(linea) == "hola"


async def test_la_linea_de_una_persona_recien_dada_de_alta_abre_con_hola(
    local: dict[str, Any], http: AsyncClient, memoria_viva: None
) -> None:
    await _calentar(http, local)
    async with async_session() as s:
        restaurante = await s.get(Restaurante, local["rid"])
        assert restaurante is not None
        nueva = await fabricas.crear_personal(s, restaurante, nombre="Ernesto")
        token = await token_de(s, nueva)
    linea = LineaCruda(
        token, ruta=f"{OP}/eventos", cookie=COOKIE_PERSONAL, aparato=local["aparato"]
    )
    assert await _primer_mensaje(linea) == "hola"


async def test_la_linea_del_panel_de_un_dueno_recien_anadido_abre_con_hola(
    local: dict[str, Any], http: AsyncClient, memoria_viva: None
) -> None:
    await _calentar(http, local)
    async with async_session() as s:
        restaurante = await s.get(Restaurante, local["rid"])
        assert restaurante is not None
        operador = await fabricas.crear_operador(s, restaurante)
        usuario = await s.get(Usuario, operador.usuario_id)
        assert usuario is not None
        local["usuarios"].append(usuario.id)
        uid = usuario.firebase_uid
    canje = await http.post(f"{A}/restaurantes/{local['rid']}/linea", headers=cabecera_admin(uid))
    assert canje.status_code == 204, canje.text
    (galleta,) = [
        v for v in canje.headers.get_list("set-cookie") if v.startswith(COOKIE_LINEA_PANEL)
    ]
    pase = galleta.split(";", 1)[0].split("=", 1)[1]
    # La foto de la memoria, sin el segundo dueño: se le quita el acceso, se calienta la foto y se
    # le devuelve por la base (sin pasar por `RutaPedidos`; en la prueba no corre la escucha).
    for activo, calentar in ((False, True), (True, False)):
        async with async_session() as s:
            await s.execute(
                text("UPDATE operador_restaurante SET activo = :a WHERE usuario_id = :u"),
                {"a": activo, "u": usuario.id},
            )
            await s.commit()
        if calentar:
            avisos.memoria_piso.vaciar()
            await _calentar(http, local)
    linea = LineaCruda(pase, ruta=f"{A}/eventos/{local['rid']}", cookie=COOKIE_LINEA_PANEL)
    assert await _primer_mensaje(linea) == "hola"


# ---------------------------------------------------------------------------
# B3: las revocaciones siguen rechazando con la memoria viva
# ---------------------------------------------------------------------------


async def test_con_la_memoria_viva_las_revocaciones_siguen_rechazando(
    cliente: AsyncClient,
    sesion: AsyncSession,
    restaurante: Restaurante,
    fabrica_mesa: Fabrica,
    fabrica_personal: Fabrica,
    fabrica_operador: Fabrica,
    memoria_viva: None,
) -> None:
    """Persona dada de baja, PIN reasignado, aparato dado de baja y dueño quitado: con la foto
    caliente (que todavía los tiene: en las pruebas no sale el `NOTIFY`) cada lectura los
    rechaza, porque lo decide la dependencia de la ruta contra la base. La línea abierta, en
    cambio, se entera por el aviso (en producción, `personal_restaurante`, `aparato_personal` y
    `operador_restaurante` avisan) o por el latido cuando la foto vence (60 s)."""
    await fabrica_mesa(restaurante)
    de_baja = await fabrica_personal(restaurante, nombre="Baja")
    con_pin_nuevo = await fabrica_personal(restaurante, nombre="Pin")
    del_aparato = await fabrica_personal(restaurante, nombre="Aparato")
    cabeceras = {
        "baja": await cabecera_de(sesion, de_baja),
        "pin": await cabecera_de(sesion, con_pin_nuevo),
    }
    aparato, valor = await autorizar(sesion, restaurante.id, "Tablet que se va")
    token = await token_de(sesion, del_aparato, aparato_id=aparato.id)
    cabeceras["aparato"] = {"Cookie": f"{COOKIE_PERSONAL}={token}; {COOKIE_APARATO}={valor}"}
    duena = await sesion.get(Usuario, (await fabrica_operador(restaurante)).usuario_id)
    assert duena is not None
    vivo = f"{A}/restaurantes/{restaurante.id}/mesas-vivo"
    for cabecera in cabeceras.values():
        assert (await cliente.get(f"{OP}/mesas", headers=cabecera)).status_code == 200
    assert (await cliente.get(vivo, headers=cabecera_admin(duena.firebase_uid))).status_code == 200

    await personal.cambiar_personal(sesion, de_baja.id, restaurante.id, activo=False)
    await personal.reasignar_pin(sesion, con_pin_nuevo.id, restaurante.id, "246810")
    await sesion.execute(
        text(
            "UPDATE aparato_personal SET activo = false, motivo_baja = 'dueno', baja_en = now() WHERE id = :a"
        ),
        {"a": aparato.id},
    )
    await sesion.execute(
        text("UPDATE operador_restaurante SET activo = false WHERE usuario_id = :u"),
        {"u": duena.id},
    )
    await sesion.commit()
    assert avisos.memoria_piso.obtener(restaurante.id) is not None  # la foto vieja, en memoria

    assert (await cliente.get(f"{OP}/mesas", headers=cabeceras["baja"])).status_code == 401
    assert (await cliente.get(f"{OP}/mesas", headers=cabeceras["pin"])).status_code == 401
    respuesta = await cliente.get(f"{OP}/mesas", headers=cabeceras["aparato"])
    assert respuesta.status_code == 403, respuesta.text
    assert respuesta.json()["error"]["codigo"] == "APARATO_NO_AUTORIZADO"
    assert (await cliente.get(vivo, headers=cabecera_admin(duena.firebase_uid))).status_code == 404


# ---------------------------------------------------------------------------
# B2 en el `Canal`: el reparto y el latido deciden con una foto recién leída
# ---------------------------------------------------------------------------


def _canal_con_memoria_vieja() -> tuple[avisos.Registro, list[bool]]:
    """Un registro cuyo lector da `"memoria"` (la foto vieja) o, con `de_la_base`, `"base"`."""
    lecturas: list[bool] = []

    async def lector(_clave: UUID, *, de_la_base: bool = False) -> str:
        lecturas.append(de_la_base)
        return "base" if de_la_base else "memoria"

    registro = avisos.Registro()
    registro.restaurante.lector = lector
    return registro, lecturas


def _version(rechaza_tambien_la_base: bool) -> Any:
    def version(foto: str) -> str:
        if foto == "memoria" or rechaza_tambien_la_base:
            raise avisos.SinAcceso("aparato_no_autorizado")
        return "v-base"

    return version


def _linea_del_piso(registro: avisos.Registro, rechaza_tambien_la_base: bool) -> avisos.Linea:
    return registro.abrir(
        registro.restaurante,
        UUID(int=7),
        restaurante_id=UUID(int=7),
        identidad=uuid4(),
        ip="203.0.113.1",
        version=_version(rechaza_tambien_la_base),
        tope_restaurante=1000,
    )


@pytest.mark.parametrize("rechaza_tambien_la_base", [False, True])
async def test_el_reparto_relee_de_la_base_antes_de_cerrar_una_linea(
    rechaza_tambien_la_base: bool,
) -> None:
    registro, lecturas = _canal_con_memoria_vieja()
    linea = _linea_del_piso(registro, rechaza_tambien_la_base)
    registro.restaurante.avisar(UUID(int=7))
    await _sin_tareas(registro.restaurante)
    assert lecturas == [False, True]  # la de la memoria y una sola de la base
    if rechaza_tambien_la_base:
        assert linea._fin == "aparato_no_autorizado"
    else:
        assert linea._fin is None and linea.tomar_cambio() == "v-base"


@pytest.mark.parametrize("rechaza_tambien_la_base", [False, True])
async def test_el_latido_relee_de_la_base_antes_del_fin(rechaza_tambien_la_base: bool) -> None:
    registro, lecturas = _canal_con_memoria_vieja()
    linea = _linea_del_piso(registro, rechaza_tambien_la_base)
    mensaje = await avisos._latido(linea, 60)
    assert mensaje is not None
    assert lecturas == [False, True]
    if rechaza_tambien_la_base:
        assert (
            mensaje.evento == "fin" and getattr(mensaje, "motivo", None) == "aparato_no_autorizado"
        )
    else:
        assert mensaje.evento == "latido"


async def _sin_tareas(canal: avisos.Canal) -> None:
    for _ in range(200):
        if not canal._tareas:
            return
        await asyncio.sleep(0.01)
    raise AssertionError("el reparto no terminó")
