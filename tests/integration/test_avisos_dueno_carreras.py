"""T-4.59 · lo que pasa a la vez con los teléfonos de un dueño (ADR-025 §4), con conexiones de verdad
(`tests/carreras_pruebas.py`). Nada de esperas fijas."""

from __future__ import annotations

import re
from collections.abc import AsyncIterator, Callable, Coroutine
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select, text, update
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.errores import ErrorCarta
from app.core.webpush import Mensajero
from app.db.models import (
    ComprobacionCorreo,
    IntentoAviso,
    OperadorRestaurante,
    Restaurante,
    RolOperador,
    SuscripcionAviso,
    Usuario,
)
from app.services import telefonos_dueno as t
from app.services.correo_comprobado import Mandador, avisar_otro_telefono
from app.services.telefonos_dueno import Acuse, DatosDelNavegador, Prueba, SinAtender, Tipo
from tests import carreras_pruebas  # `testigo` suelto lo tomaría pytest por una prueba
from tests.borrado_pruebas import borrado_fisico
from tests.carreras_pruebas import conexion, corre, espera_a, sin_confirmar, terminan
from tests.comanda_pruebas import MesaReal, mesa_confirmada
from tests.correo_pruebas import Resend, comprobado
from tests.push_pruebas import Navegador, ServicioFalso, con_estado, conectado

Que = Callable[[AsyncSession], Coroutine[Any, Any, Any]]


@dataclass
class Escena:
    motor: AsyncEngine
    mesa: MesaReal
    lupe: UUID
    push: ServicioFalso
    mensajero: Mensajero
    resend: Resend
    mandador: Mandador
    cuentas: list[UUID] = field(default_factory=list)

    @property
    def rid(self) -> UUID:
        return self.mesa.restaurante_id

    def _datos(self, n: Navegador) -> DatosDelNavegador:
        return DatosDelNavegador(**n.datos)

    def activar(self, n: Navegador) -> Que:
        return lambda s: t.activar(
            s,
            self.mensajero,
            usuario_id=self.lupe,
            restaurante_id=self.rid,
            datos=self._datos(n),
        )

    def pedir(self, n: Navegador, ip: str = "10.1.1.1") -> Que:
        return lambda s: t.pedir_codigo(s, self.mensajero.llave, datos=self._datos(n), ip=ip)

    def escribir_codigo(self, codigo: str, quien: UUID | None = None) -> Que:
        return lambda s: t.escribir_codigo(
            s,
            self.mensajero,
            usuario_id=quien or self.lupe,
            restaurante_id=self.rid,
            codigo=codigo,
        )

    def escribir_numero(self, telefono: UUID, numero: str) -> Que:
        return lambda s: t.escribir_numero(
            s, self.mensajero.llave, usuario_id=self.lupe, telefono_id=telefono, numero=numero
        )

    def probar(self, telefono: UUID) -> Que:
        return lambda s: t.mandar_prueba(
            s,
            self.mensajero,
            usuario_id=self.lupe,
            restaurante_id=self.rid,
            telefono_id=telefono,
        )

    async def ya_hubo(self, motivo: str, cuantos: int) -> None:
        async with self.mesa.fabrica() as s:
            de = self.rid if motivo == "correo" else None
            s.add_all(
                IntentoAviso(usuario_id=self.lupe, motivo=motivo, restaurante_id=de)
                for _ in range(cuantos)
            )
            await s.commit()

    def quitar(self, telefono: UUID) -> Que:
        return lambda s: t.quitar(s, self.mensajero, usuario_id=self.lupe, telefono_id=telefono)

    def acusar(self, telefono: UUID) -> Que:
        texto = t.firmar_acuse(Acuse(telefono, self.rid, Tipo.PRUEBA, datetime.now(UTC)))
        return lambda s: t.confirmar(s, self.mensajero.llave, texto)

    async def haz(self, que: Que) -> Any:
        async with self.mesa.fabrica() as s:
            return await que(s)

    async def codigo(self, n: Navegador) -> str:
        return str((await self.haz(self.pedir(n, ip=uuid4().hex))).codigo)

    async def iphone_que_espera_numero(self) -> tuple[Navegador, UUID, str]:
        n = Navegador.nuevo("iphone")
        prueba = await self.haz(self.escribir_codigo(await self.codigo(n)))
        encontrado = re.search(r"\d\d", self.push.a(n)[-1]["title"])
        assert encontrado
        return n, prueba.telefono.id, encontrado[0]

    async def android_que_espera(self) -> UUID:
        prueba: Prueba = await self.haz(self.activar(Navegador.nuevo()))
        assert prueba.telefono
        return prueba.telefono.id

    async def conecta(self, cuantos: int) -> list[UUID]:
        async with self.mesa.fabrica() as s:
            return [
                (await conectado(s, self.lupe, self.mensajero.llave))[1] for _ in range(cuantos)
            ]

    async def cuantos(self, *donde: Any, de: Any = SuscripcionAviso) -> int:
        async with self.mesa.fabrica() as s:
            return int(await s.scalar(select(func.count()).select_from(de).where(*donde)) or 0)

    async def conectados(self) -> int:
        return await self.cuantos(SuscripcionAviso.conectada_en.is_not(None))

    async def otra_cuenta(self) -> UUID:
        async with self.mesa.fabrica() as s:
            u = Usuario(firebase_uid=f"uid-avisos-{uuid4().hex[:12]}", provider="google")
            s.add(u)
            await s.flush()
            s.add(
                OperadorRestaurante(
                    usuario_id=u.id, restaurante_id=self.rid, rol=RolOperador.propietario
                )
            )
            await s.commit()
            self.cuentas.append(u.id)
            return u.id


@pytest.fixture
async def escena(motor_pruebas: AsyncEngine) -> AsyncIterator[Escena]:
    async with mesa_confirmada(motor_pruebas) as mesa:
        async with mesa.fabrica() as s:  # restos de otra corrida
            await s.execute(text("DELETE FROM suscripcion_aviso"))
            await s.execute(text("DELETE FROM comprobacion_correo"))
            await s.commit()
        push, resend = ServicioFalso(), Resend()
        e = Escena(motor_pruebas, mesa, uuid4(), push, push.mensajero(), resend, resend.mandador())
        e.lupe = await e.otra_cuenta()
        try:
            yield e
        finally:
            async with mesa.fabrica() as s:
                await s.execute(text("DELETE FROM suscripcion_aviso"))
                async with borrado_fisico(s):
                    await s.execute(
                        text("DELETE FROM usuario WHERE id = ANY(:u)"), {"u": e.cuentas}
                    )
                await s.commit()


def _codigo(respuesta: Any) -> str | None:
    return respuesta.codigo if isinstance(respuesta, ErrorCarta) else None


async def _en_orden(e: Escena, parche: pytest.MonkeyPatch, primero: Que, segundo: Que) -> list[Any]:
    """`primero` con todo escrito y sin confirmar; `segundo` llega y espera por él."""
    async with sin_confirmar(e, parche, primero) as uno, corre(e, segundo) as dos:
        await espera_a(e, dos.c, uno.c)
        uno.seguir.set()
        return await terminan(uno, dos)


@pytest.mark.ac("AC-45.10")
async def test_el_numero_bueno_dos_veces_a_la_vez_conecta_una(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    e = escena
    _, telefono, numero = await e.iphone_que_espera_numero()
    mandar = e.escribir_numero(telefono, numero)
    uno, dos = await _en_orden(e, monkeypatch, mandar, mandar)
    assert (uno[1], dos[1]) == (True, False)  # sólo uno avisa que se conectó
    assert uno[0].id == dos[0].id == telefono and await e.conectados() == 1


@pytest.mark.ac("AC-45.10")
async def test_dos_numeros_malos_a_la_vez_gastan_dos_intentos(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    e = escena
    _, telefono, numero = await e.iphone_que_espera_numero()
    malo = e.escribir_numero(telefono, "10" if numero != "10" else "11")
    respuestas = await _en_orden(e, monkeypatch, malo, malo)
    assert [r.detalles for r in respuestas] == [{"quedan": 2}, {"quedan": 1}]
    # Con el último malo sin confirmar, el bueno que llega después ya no entra.
    tarde = await _en_orden(e, monkeypatch, malo, e.escribir_numero(telefono, numero))
    assert [_codigo(r) for r in tarde] == ["NUMERO_INCORRECTO", "RECURSO_NO_ENCONTRADO"]
    assert await e.conectados() == 0


@pytest.mark.ac("AC-45.10")
async def test_un_codigo_que_escriben_dos_a_la_vez_es_de_uno(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    e, n = escena, Navegador.nuevo("iphone")
    codigo, otra = await e.codigo(n), await e.otra_cuenta()
    _, dos = await _en_orden(
        e, monkeypatch, e.escribir_codigo(codigo), e.escribir_codigo(codigo, otra)
    )
    assert _codigo(dos) == "CODIGO_NO_VALIDO"
    assert await e.cuantos(SuscripcionAviso.usuario_id == e.lupe) == 1
    assert len(e.push.a(n)) == 1


async def test_los_codigos_escritos_a_la_vez_se_cuentan_todos(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    e = escena
    await e.ya_hubo("codigo", 9)
    malo = e.escribir_codigo("AAAA-AAAA")
    respuestas = await _en_orden(e, monkeypatch, malo, malo)
    assert [_codigo(r) for r in respuestas] == ["CODIGO_NO_VALIDO", "DEMASIADOS_INTENTOS"]


async def test_dos_pruebas_a_la_vez_no_pasan_de_veinte(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    e = escena
    [telefono] = await e.conecta(1)
    await e.ya_hubo("prueba", 19)
    respuestas = await _en_orden(e, monkeypatch, e.probar(telefono), e.probar(telefono))
    assert [_codigo(r) for r in respuestas] == [None, "DEMASIADOS_INTENTOS"]
    assert len(e.push.llegaron) == 1


async def test_dos_cambios_de_correo_a_la_vez_no_pasan_de_diez(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    e = escena
    await e.conecta(1)
    await e.ya_hubo("correo", 9)

    def cambio(s: AsyncSession) -> Coroutine[Any, Any, None]:
        return t.avisar_del_correo(s, e.mensajero, restaurante_id=e.rid, lo_cambio=e.lupe)

    await _en_orden(e, monkeypatch, cambio, cambio)
    assert len(e.push.llegaron) == 1


async def test_dos_que_confirman_a_la_vez_no_pasan_de_cinco(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    e = escena
    a, b = await e.android_que_espera(), await e.android_que_espera()
    await e.conecta(4)
    uno, dos = await _en_orden(e, monkeypatch, e.acusar(a), e.acusar(b))
    assert (uno.se_conecto, dos.se_conecto) == (True, False)
    assert await e.conectados() == 5


async def test_un_acuse_repetido_a_la_vez_conecta_y_avisa_una_vez(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    e = escena
    a = await e.android_que_espera()
    uno, dos = await _en_orden(e, monkeypatch, e.acusar(a), e.acusar(a))
    assert (uno.se_conecto, dos.se_conecto) == (True, False)


async def test_dos_toques_en_activar_dejan_un_solo_telefono(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    e, n = escena, Navegador.nuevo()
    uno, dos = await _en_orden(e, monkeypatch, e.activar(n), e.activar(n))
    assert uno.salio == dos.salio == "si" and await e.cuantos() == 1
    assert (await e.haz(e.acusar(dos.telefono.id))).se_conecto
    assert await e.haz(e.acusar(uno.telefono.id)) is None


@pytest.mark.ac("AC-45.9")
async def test_dos_codigos_a_la_vez_no_pasan_del_tope_de_su_red(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    e = escena
    for _ in range(2):
        await e.haz(e.pedir(Navegador.nuevo("iphone")))
    uno, dos = await _en_orden(
        e, monkeypatch, *(e.pedir(Navegador.nuevo("iphone")) for _ in range(2))
    )
    assert _codigo(uno) is None and _codigo(dos) == "DEMASIADOS_CODIGOS"
    assert await e.cuantos() == 3


@pytest.mark.ac("AC-45.9")
@pytest.mark.parametrize("primero", ["escribir", "pedir"])
async def test_pedir_otro_codigo_mientras_escriben_el_anterior(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, primero: str
) -> None:
    """Nunca se abrazan, y al final sólo vale el nuevo."""
    e, n = escena, Navegador.nuevo("iphone")
    escribir = e.escribir_codigo(await e.codigo(n))
    pedir = e.pedir(n, ip="10.9.9.9")
    if primero == "escribir":
        _, nuevo = await _en_orden(e, monkeypatch, escribir, pedir)
    else:
        nuevo, viejo = await _en_orden(e, monkeypatch, pedir, escribir)
        assert _codigo(viejo) == "CODIGO_NO_VALIDO"
    assert await e.cuantos() == 1
    assert (await e.haz(e.escribir_codigo(nuevo.codigo))).salio == "si"


@pytest.mark.ac("AC-45.21")
@pytest.mark.parametrize("primero", ["quitar", "conectar"])
async def test_quitar_uno_mientras_se_conecta(
    escena: Escena, monkeypatch: pytest.MonkeyPatch, primero: str
) -> None:
    """Se quede quien se quede antes, al final no está."""
    e = escena
    _, telefono, numero = await e.iphone_que_espera_numero()
    conectar, quitar = e.escribir_numero(telefono, numero), e.quitar(telefono)
    if primero == "quitar":
        despedir, tarde = await _en_orden(e, monkeypatch, quitar, conectar)
        assert despedir == [] and _codigo(tarde) == "RECURSO_NO_ENCONTRADO"
    else:
        _, despedir = await _en_orden(e, monkeypatch, conectar, quitar)
        assert [d.id for d in despedir] == [telefono]
    assert await e.cuantos() == 0


@pytest.mark.ac("AC-45.26")
async def test_un_410_que_llega_tarde_no_borra_al_que_se_activo_de_nuevo(escena: Escena) -> None:
    """La dirección es la misma, pero ya es otra fila."""
    e = escena
    async with e.mesa.fabrica() as s:
        n, _ = await conectado(s, e.lupe, e.mensajero.llave)
    e.push.contesta[n.destino] = con_estado(410)

    async def se_activa_de_nuevo(_: Any) -> None:
        e.push.al_llegar = None
        e.push.contesta.clear()
        await e.haz(e.activar(n))
        e.push.contesta[n.destino] = con_estado(410)

    e.push.al_llegar = se_activa_de_nuevo
    que = SinAtender(e.rid, 1, "7", datetime.now(UTC), datetime.now(UTC))
    [envio] = await e.haz(lambda s: t.avisar_comandas(s, e.mensajero, que))
    assert envio.resultado.que == "ya_no_existe"
    assert await e.cuantos() == 1


@pytest.mark.ac("AC-45.23", "AC-45.7")
async def test_dos_que_se_conectan_a_la_vez_no_pasan_del_tope_de_correos(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    e = escena
    async with e.mesa.fabrica() as s:
        await s.execute(
            update(Restaurante).where(Restaurante.id == e.rid).values(**comprobado("c@x.example"))
        )
        base = {"motivo": "comprobacion", "huella": "h", "huella_buzon": "b"}
        s.add_all(
            ComprobacionCorreo(restaurante_id=e.rid, usuario_id=e.lupe, **base) for _ in range(2)
        )
        await s.commit()

    def avisar(s: AsyncSession) -> Coroutine[Any, Any, None]:
        return avisar_otro_telefono(s, e.mandador, usuario_id=e.lupe)

    await _en_orden(e, monkeypatch, avisar, avisar)
    assert e.resend.a() == ["c@x.example"]


async def test_conectar_no_espera_a_quien_comprueba_un_correo(escena: Escena) -> None:
    """El correo va después y aparte: quien llene la fila de los correos no detiene a nadie."""
    from app.services.correo_comprobado import CANDADO_UNICO

    e = escena
    a = await e.android_que_espera()
    toma = f"SELECT pg_advisory_xact_lock({CANDADO_UNICO})"
    async with carreras_pruebas.testigo(e, toma):
        assert (await e.haz(e.acusar(a))).se_conecto


async def test_con_la_persona_tomada_mucho_rato_contesta_ocupado(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    from sqlalchemy.exc import DBAPIError

    e = escena
    monkeypatch.setattr(t, "PLAZO_CANDADO_MS", 50)
    async with conexion(e) as c:
        await c.s.execute(
            select(Usuario.id).where(Usuario.id == e.lupe).with_for_update(key_share=True)
        )
        with pytest.raises(DBAPIError) as fallo:  # `app.core.errores.manejar_base` lo vuelve 503
            await e.haz(e.activar(Navegador.nuevo()))
        assert getattr(fallo.value.orig, "sqlstate", None) == "55P03"


async def test_la_purga_no_se_lleva_al_que_se_conecta_en_ese_momento(
    escena: Escena, monkeypatch: pytest.MonkeyPatch
) -> None:
    e = escena
    a = await e.android_que_espera()
    vencido = await e.android_que_espera()
    async with e.mesa.fabrica() as s:
        await s.execute(
            update(SuscripcionAviso)
            .where(SuscripcionAviso.id == vencido)
            .values(vence_en=func.clock_timestamp() - timedelta(seconds=1))
        )
        await s.commit()
    async with sin_confirmar(e, monkeypatch, e.acusar(a)) as uno:
        assert await e.haz(t.purgar) == 1
        uno.seguir.set()
        await terminan(uno)
    assert await e.conectados() == await e.cuantos() == 1
