"""Ayudantes de las pruebas de la llave de la mesa (T-4.22, Spec 004, ADR-021).

Desde T-4.22 escanear el QR de una mesa sólo enseña el menú: a la mesa se une con una llave que
da alguien de la sala. Para no tocar cada prueba que se unía con el código de la mesa:

- **Por HTTP**, el `cliente` de `tests/conftest.py` añade, a todo `POST /p/sesion/entrar` cuyo
  cuerpo trae `codigo_mesa` y ni `llave` ni `cifras`, el secreto del QR de una llave del dueño de
  pruebas de esa mesa (`poner_llave`). Así entra como entraba con el escaneo de antes, con las
  mismas reglas (una mesa a la vez, candado, máximo). Una prueba que quiere unirse **sin** llave
  manda la cabecera `SIN_LLAVE` (el cliente la quita) o su propia `llave` o `cifras`.
- **Por el servicio**, `entrar_con_llave` hace lo mismo con `entrada.entrar` (lo que antes era
  `sesion.entrar(sesion, codigo)`).

Quien da la llave es un **operador propietario de pruebas** del restaurante, creado la primera
vez que hace falta (no aparece en la lista del personal ni en el resumen del turno). Una llave
por mesa, reutilizada mientras valga, con el cupo máximo: dos peticiones a la vez no se quitan
la llave una a la otra.

El secreto lo genera `seguridad.nuevo_secreto` en cada prueba: ninguna cadena con forma de llave
en el repositorio (job «Escaneo de secretos», T-4.10).
"""

from __future__ import annotations

import json
from typing import Any
from uuid import UUID

import httpx
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.seguridad import Invitado, hash_secreto
from app.db import async_session
from app.db.models import (
    CUPO_MAXIMO_LLAVE,
    LlaveMesa,
    Mesa,
    OperadorRestaurante,
    PersonalRestaurante,
    Restaurante,
    SesionGrupal,
)
from app.services import entrada, llaves, mesas
from app.services import sesion as servicio_sesion
from app.services.entrada import AutorPersonal
from tests.borrado_pruebas import borrado_fisico
from tests.fabricas import crear_operador

SIN_LLAVE = "x-pruebas-sin-llave"
ENTRAR = "/api/v1/p/sesion/entrar"
NOMBRE_DUENO = "Dueño de pruebas (llave)"


class LlavesDePrueba:
    """Un dueño de pruebas por restaurante y una llave vigente por mesa."""

    def __init__(self) -> None:
        # Los usuarios que se crearon para dar llaves: en la base confirmada no se van con el
        # restaurante (`borrar_duenos_creados`, al final de cada prueba).
        self.usuarios_creados: set[UUID] = set()
        self.duenos: dict[UUID, AutorPersonal] = {}  # restaurante → quien da la llave
        self.tokens: dict[UUID, str] = {}  # mesa → secreto del QR

    def vaciar(self) -> None:
        self.duenos.clear()
        self.tokens.clear()
        self.usuarios_creados.clear()

    async def dueno(self, sesion: AsyncSession, mesa: Mesa) -> AutorPersonal:
        """Quien da la llave de pruebas: un operador propietario creado para eso (no cuenta en
        el personal: ni en sus listas ni en el tope de líneas del restaurante)."""
        quien = self.duenos.get(mesa.restaurante_id)
        if quien is not None and await self._sigue(sesion, mesa, quien):
            return quien
        restaurante = await sesion.get(Restaurante, mesa.restaurante_id)
        assert restaurante is not None
        operador = await crear_operador(sesion, restaurante)
        self.usuarios_creados.add(operador.usuario_id)
        quien = AutorPersonal(usuario_id=operador.usuario_id)
        self.duenos[mesa.restaurante_id] = quien
        return quien

    @staticmethod
    async def _sigue(sesion: AsyncSession, mesa: Mesa, quien: AutorPersonal) -> bool:
        if quien.personal_id is not None:
            consulta = select(PersonalRestaurante.id).where(
                PersonalRestaurante.id == quien.personal_id,
                PersonalRestaurante.restaurante_id == mesa.restaurante_id,
                PersonalRestaurante.activo.is_(True),
            )
        else:
            consulta = select(OperadorRestaurante.id).where(
                OperadorRestaurante.usuario_id == quien.usuario_id,
                OperadorRestaurante.restaurante_id == mesa.restaurante_id,
                OperadorRestaurante.activo.is_(True),
            )
        return await sesion.scalar(consulta) is not None

    async def _sirve(self, sesion: AsyncSession, mesa: Mesa, token: str) -> bool:
        viva = await sesion.scalar(
            select(SesionGrupal.id).where(
                SesionGrupal.mesa_id == mesa.id,
                SesionGrupal.estado.in_(servicio_sesion.ESTADOS_VIVOS),
            )
        )
        fila = await sesion.scalar(
            select(LlaveMesa).where(
                LlaveMesa.token_hash == hash_secreto(token),
                LlaveMesa.sustituida_en.is_(None),
                # Con margen: que no venza entre esta lectura y la petición.
                LlaveMesa.vence_en > func.clock_timestamp() + llaves.VIGENCIA_PERSONAL / 2,
                LlaveMesa.entradas_cifras + LlaveMesa.entradas_qr < LlaveMesa.cupo,
            )
        )
        return fila is not None and fila.sesion_id in (None, viva)

    async def token(self, sesion: AsyncSession, mesa: Mesa) -> str:
        """El secreto del QR de una llave del dueño de pruebas que hoy mete a esta mesa."""
        guardado = self.tokens.get(mesa.id)
        if guardado is not None and await self._sirve(sesion, mesa, guardado):
            return guardado
        dada = await llaves.dar_del_personal(
            sesion,
            mesa.restaurante_id,
            mesa.id,
            await self.dueno(sesion, mesa),
            cupo=CUPO_MAXIMO_LLAVE,
        )
        self.tokens[mesa.id] = dada.token
        return dada.token


llaves_de_prueba = LlavesDePrueba()
# Para la base confirmada (`tests/avisos_pruebas.cliente_confirmado`).
llaves_confirmadas = LlavesDePrueba()


async def llave_del_personal(sesion: AsyncSession, mesa: Mesa, **valores: Any) -> llaves.LlaveDada:
    """Una llave nueva del dueño de pruebas para la mesa (sustituye la vigente del personal)."""
    return await llaves.dar_del_personal(
        sesion,
        mesa.restaurante_id,
        mesa.id,
        await llaves_de_prueba.dueno(sesion, mesa),
        **valores,
    )


async def entrar_con_llave(
    sesion: AsyncSession, codigo: str, invitado: Invitado | None = None, **valores: Any
) -> servicio_sesion.Entrada:
    """`entrada.entrar` con la llave del dueño de pruebas de la mesa del código (si existe): lo
    que antes era unirse con el escaneo. Con un código que no es de ninguna mesa, el 404 de
    siempre."""
    mesa = await mesas.mesa_por_codigo(sesion, codigo)
    if mesa is None:
        return await entrada.entrar(sesion, codigo, invitado, **valores)
    token = await llaves_de_prueba.token(sesion, mesa)
    return await entrada.entrar(sesion, codigo, invitado, llave=token, **valores)


async def poner_llave(
    request: httpx.Request, sesion: AsyncSession, llaves_de: LlavesDePrueba = llaves_de_prueba
) -> None:
    """El gancho del `cliente`: la llave del dueño de pruebas en `POST /p/sesion/entrar`."""
    if request.method != "POST" or request.url.path != ENTRAR:
        return
    if SIN_LLAVE in request.headers:
        del request.headers[SIN_LLAVE]
        return
    try:
        cuerpo = json.loads(request.content or b"{}")
    except ValueError:
        return
    if not isinstance(cuerpo, dict) or "llave" in cuerpo or "cifras" in cuerpo:
        return
    codigo = cuerpo.get("codigo_mesa")
    if not isinstance(codigo, str) or not servicio_sesion.FORMA_CODIGO.fullmatch(codigo):
        return
    mesa = await mesas.mesa_por_codigo(sesion, codigo)
    if mesa is None:
        return
    cuerpo["llave"] = await llaves_de.token(sesion, mesa)
    contenido = json.dumps(cuerpo).encode()
    request.stream = httpx.ByteStream(contenido)
    request._content = contenido  # noqa: SLF001 - httpx no ofrece otra forma de rehacer el cuerpo
    request.headers["content-length"] = str(len(contenido))


async def borrar_duenos_creados() -> None:
    """Al final de cada prueba: borra los usuarios de los dueños de pruebas que quedaron
    confirmados sin restaurante (las carreras con conexiones reales borran su restaurante, pero
    el usuario no se va con él). En una prueba con la transacción de siempre ya no existen."""
    creados = llaves_de_prueba.usuarios_creados | llaves_confirmadas.usuarios_creados
    llaves_de_prueba.vaciar()
    llaves_confirmadas.vaciar()
    if not creados:
        return
    async with async_session() as sesion:
        async with borrado_fisico(sesion):
            await sesion.execute(
                text(
                    "DELETE FROM usuario u WHERE u.id = ANY(:u) AND NOT EXISTS "
                    "(SELECT 1 FROM operador_restaurante o WHERE o.usuario_id = u.id)"
                ),
                {"u": list(creados)},
            )
        await sesion.commit()


async def llave_confirmada(codigo: str) -> str:
    """El secreto del QR de una llave de pruebas para la mesa del código, **confirmada** en la
    base real (para un cliente propio sin el gancho del `cliente`, o un uvicorn de verdad)."""
    async with async_session() as sesion:
        mesa = await mesas.mesa_por_codigo(sesion, codigo)
        assert mesa is not None, "no hay mesa con ese código"
        return await llaves_confirmadas.token(sesion, mesa)


async def llave_nueva(fabrica: async_sessionmaker[AsyncSession], mesa: Mesa) -> str:
    """Una llave **nueva** del dueño de pruebas, confirmada con una sesión de `fabrica`, para una
    carrera: las peticiones a la vez usan la misma y no se la quitan una a la otra."""
    async with fabrica() as sesion:
        fila = await sesion.get(Mesa, mesa.id)
        assert fila is not None
        dada = await llave_del_personal(sesion, fila, cupo=CUPO_MAXIMO_LLAVE)
        return dada.token
