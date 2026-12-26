"""T-4.108 (AC-48.5): quitar el nombre de una persona del personal o de un dueño, y conservar qué hizo.

Como con quien comió, lo que cambia se compara fila por fila contra toda la base de antes.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

from app.services import avisos, derechos, operadores, personal, sesion
from app.services import comanda as servicio_comanda
from app.services.derechos import Clase, Constancia, Numero
from tests.bd_pruebas import alembic, base_desechable
from tests.derechos_pruebas import (
    HEX,
    Escena,
    Foto,
    Visita,
    abrir_mesa,
    cambios,
    comandar,
    comando,
    donde_dice,
    ejecutar,
    escena,
    foto,
    hace,
    local,
    sentar,
    uno,
)

pytestmark = pytest.mark.ac("AC-48.5")


@dataclass
class Sala(Escena):
    """Marisol atendió y sirvió una comanda; hay aparatos con su nombre y sin él."""

    visita: Visita
    comanda: UUID

    async def foto(self) -> Foto:
        async with self.fabrica() as s:
            return await foto(s)

    async def hacer(self, sql: str, **p: Any) -> None:
        async with self.fabrica() as s:
            await ejecutar(s, sql, **p)
            await s.commit()

    async def baja(self) -> None:
        await self.hacer(
            "UPDATE personal_restaurante SET activo = false, ultimo_acceso_en = now() WHERE id = :p",
            p=self.local.persona_id,
        )


@pytest.fixture
async def sala(motor_pruebas: AsyncEngine) -> AsyncIterator[Sala]:
    async with escena(motor_pruebas) as e:
        async with e.fabrica() as s:
            mesa = await abrir_mesa(s, e.local, hace(0))
            v = await sentar(s, e.local, mesa, "Eva", ("sin sal",))
            comanda = await comandar(s, e.local, v)
            await _lo_que_hizo(s, e, comanda)
            await s.commit()
        yield Sala(e.motor, e.fabrica, e.local, v, comanda)


async def _lo_que_hizo(s: AsyncSession, e: Escena, comanda: UUID) -> None:
    r, p, u = e.local.id, e.local.persona_id, e.local.dueno_id
    await ejecutar(
        s,
        "UPDATE comanda SET estado = 'servida', atendida_en = now(), servida_en = now(), "
        "atendida_por_personal_id = :p, servida_por_usuario_id = :u WHERE id = :c",
        p=p,
        u=u,
        c=comanda,
    )
    await ejecutar(
        s,
        "INSERT INTO personal_restaurante (restaurante_id, nombre, pin_hash) VALUES "
        "(:r, 'José de la Peña', '$argon2id$v=19$x')",
        r=r,
    )
    for nombre in ("Teléfono de MARISOL", "Tablet de José", "Caja", "Mar y sol"):
        await ejecutar(
            s,
            f"INSERT INTO aparato_personal (restaurante_id, nombre, secreto_hash) VALUES (:r, :n, {HEX})",
            r=r,
            n=nombre,
        )


def _de_marisol(sala: Sala) -> str:
    return f"personal-{sala.local.persona_id}"


def _del_dueno(sala: Sala) -> str:
    return f"dueno-{sala.local.dueno_id}"


async def _comando(donde: Path, url: str, *argumentos: str, entrada: str = "") -> str:
    r = await comando(donde, url, *argumentos, entrada=entrada)
    assert (r.returncode, r.stderr.partition(": ")[2] if entrada else r.stderr) == (0, ""), r.stderr
    return r.stdout


# ---------------------------------------------------------------------------
# El personal
# ---------------------------------------------------------------------------


async def test_del_personal_se_quita_el_nombre_y_se_conserva_lo_que_hizo(
    sala: Sala, url_bd: str, tmp_path: Path
) -> None:
    await sala.baja()
    antes = await sala.foto()
    buscar = ("buscar-personal", "--restaurante", sala.local.slug)
    visto = await _comando(tmp_path, url_bd, *buscar, entrada="marisol\n")
    assert "Persona 1 de 1" in visto and "José" not in visto
    assert "Nombre:        Marisol\n" in visto
    assert "Hizo:          1 comandas que atendió, 0 comandas que sirvió" in visto
    assert "Aparatos:      Teléfono de MARISOL\n" in visto
    assert f"\nquitar {_de_marisol(sala)}\n" in visto
    assert await sala.foto() == antes

    hecho = await _comando(tmp_path, url_bd, "quitar", _de_marisol(sala), "--confirmo", "QUITAR")
    assert hecho.startswith("Listo. Se quitó: nombre (1), aparatos con su nombre (1).\n")
    despues = await sala.foto()
    persona = ("personal_restaurante", str(sala.local.persona_id))
    (aparato,) = (k for k, f in antes.items() if f.get("nombre") == "Teléfono de MARISOL")
    que = cambios(antes, despues)
    assert set(que) == {persona, aparato}
    assert que[aparato] == {"nombre": "Aparato"}
    assert set(que[persona]) == {
        "nombre",
        "pin_hash",
        "ultimo_acceso_en",
        "sesiones_desde",
        "actualizado_en",
    }
    assert que[persona]["nombre"] == "Alguien que ya no trabaja aquí"
    assert que[persona]["ultimo_acceso_en"] is None
    assert donde_dice(despues, "Marisol", "MARISOL") == set()
    # El PIN deja de estar, no sólo de servir: el hash es de algo que nadie conoce.
    assert que[persona]["pin_hash"].startswith("$argon2id$")
    assert not await personal.verificar_pin(que[persona]["pin_hash"], "1234")
    # La comanda conserva su hora y su autor, y ya no dice «Marisol».
    comanda = despues["comanda", str(sala.comanda)]
    assert comanda["atendida_por_personal_id"] == persona[1] and comanda["atendida_en"]
    async with sala.fabrica() as s:
        dicho = await servicio_comanda.comandas_pendientes(s, sala.local.id, "servida")
    (vista,) = dicho.comandas
    assert vista.atendida_por is not None
    assert "Alguien que ya no trabaja aquí" in vista.model_dump_json()

    otra_vez = await _comando(tmp_path, url_bd, "quitar", _de_marisol(sala), "--confirmo", "QUITAR")
    assert otra_vez.startswith("Ya no quedaba nada que quitar de esta persona.\n")
    assert await sala.foto() == despues


async def test_quien_sigue_de_alta_no_se_quita_ni_insistiendo(
    sala: Sala, url_bd: str, tmp_path: Path
) -> None:
    antes = await sala.foto()
    ver = await _comando(tmp_path, url_bd, "quitar", _de_marisol(sala))
    assert "Todavía no se puede quitar: sigue de alta" in ver and "--confirmo" not in ver
    r = await comando(
        tmp_path, url_bd, "quitar", _de_marisol(sala), "--de-todos-modos", "--confirmo", "QUITAR"
    )
    assert (r.returncode, r.stdout) == (1, "")
    assert r.stderr == (
        "No se quitó nada: esa persona sigue de alta. Primero el dueño la da de baja en «Personal».\n"
    )
    assert await sala.foto() == antes


async def test_un_aparato_con_un_nombre_que_tambien_es_de_otra_que_sigue_se_queda(
    sala: Sala,
) -> None:
    """«Teléfono de Marisol» puede ser de la que se quedó."""
    await sala.baja()
    await sala.hacer(
        "INSERT INTO personal_restaurante (restaurante_id, nombre, pin_hash) "
        "VALUES (:r, 'Marisol Ruiz', '$argon2id$v=19$x')",
        r=sala.local.id,
    )
    async with sala.fabrica() as s:
        hecho = await derechos.quitar(
            s, Numero(Clase.personal, sala.local.persona_id), hoy=datetime.now(UTC).date()
        )
    assert dict(hecho.cuentas) == {"nombre": 1, "aparatos con su nombre": 0}
    assert donde_dice(await sala.foto(), "MARISOL") == {"aparato_personal.nombre"}


async def test_los_aparatos_de_otro_restaurante_no_se_tocan(sala: Sala) -> None:
    await sala.baja()
    async with escena(sala.motor) as otra:
        async with otra.fabrica() as s:
            await ejecutar(
                s,
                "INSERT INTO aparato_personal (restaurante_id, nombre, secreto_hash) "
                f"VALUES (:r, 'Teléfono de Marisol', {HEX})",
                r=otra.local.id,
            )
            await s.commit()
        async with sala.fabrica() as s:
            hecho = await derechos.quitar(
                s, Numero(Clase.personal, sala.local.persona_id), hoy=datetime.now(UTC).date()
            )
        assert dict(hecho.cuentas) == {"nombre": 1, "aparatos con su nombre": 1}
        assert donde_dice(await sala.foto(), "Teléfono de Marisol") == {"aparato_personal.nombre"}


async def test_en_una_copia_donde_seguia_de_alta_se_da_de_baja_tambien(
    url_bd: str, tmp_path: Path
) -> None:
    async with base_desechable(url_bd, "equipo") as url:
        await asyncio.to_thread(alembic, "upgrade", "head", url=url)
        motor = create_async_engine(url, poolclass=NullPool)
        async with AsyncSession(motor) as s:
            donde = await local(s)
            await s.commit()
        async with base_desechable(
            url_bd, "equipo_copia", plantilla=make_url(url).database
        ) as copia:
            constancia = Constancia(
                Numero(Clase.personal, donde.persona_id), datetime.now(UTC).date()
            )
            hecho = await _comando(tmp_path, copia, "repetir", str(constancia))
            assert hecho.startswith("Listo. Se quitó: nombre (1).")
            de_la_copia = create_async_engine(copia, poolclass=NullPool)
            async with AsyncSession(de_la_copia) as s:
                assert (
                    await uno(
                        s,
                        "SELECT activo FROM personal_restaurante WHERE id = :p",
                        p=donde.persona_id,
                    )
                    is False
                )
                assert donde_dice(await foto(s), "Marisol") == set()
            await de_la_copia.dispose()
        await motor.dispose()


# ---------------------------------------------------------------------------
# El dueño
# ---------------------------------------------------------------------------


async def _con_todo_lo_del_dueno(sala: Sala) -> None:
    """Los teléfonos, el correo comprobado y los correos que se le mandaron, uno de ellos rechazado."""
    async with sala.fabrica() as s:
        r, u = sala.local.id, sala.local.dueno_id
        await ejecutar(
            s, "UPDATE usuario SET ultimo_login = now() + interval '1 hour' WHERE id = :u", u=u
        )
        await ejecutar(
            s,
            "UPDATE restaurante SET email = 'quien@ejemplo.test', telefono = '555 0100', "
            "direccion = 'Calle Falsa 123', correo_comprobado_huella = repeat('a', 64), "
            "correo_comprobado_usuario_id = :u WHERE id = :r",
            r=r,
            u=u,
        )
        await ejecutar(
            s,
            "INSERT INTO suscripcion_aviso (usuario_id, clase, destino, destino_huella, p256dh, auth, "
            f"llave_huella, conectada_en) VALUES (:u, 'android', 'd', {HEX}, 'p', 'a', {HEX}, now())",
            u=u,
        )
        for rechazada in ("NULL", "now()"):
            await ejecutar(
                s,
                "INSERT INTO comprobacion_correo (restaurante_id, usuario_id, motivo, huella, "
                f"huella_buzon, rechazada_en) VALUES (:r, :u, 'comprobacion', {HEX}, {HEX}, {rechazada})",
                r=r,
                u=u,
            )
        await s.commit()


async def _tambien_lo_administra(sala: Sala, rol: str = "propietario", activo: bool = True) -> UUID:
    async with sala.fabrica() as s:
        otro: UUID = await uno(
            s,
            "INSERT INTO usuario (firebase_uid, provider, nombre_display) "
            "VALUES ('uid-' || gen_random_uuid(), 'google', 'Socia') RETURNING id",
        )
        await ejecutar(
            s,
            "INSERT INTO operador_restaurante (usuario_id, restaurante_id, rol, activo) "
            "VALUES (:u, :r, CAST(:rol AS rol_operador), :a)",
            u=otro,
            r=sala.local.id,
            rol=rol,
            a=activo,
        )
        await s.commit()
    sala.local.otros_usuarios.append(otro)
    return otro


@pytest.mark.parametrize("otro", [None, ("gerente", True), ("propietario", False)])
async def test_no_se_quita_al_unico_dueno_de_un_restaurante_abierto(
    sala: Sala, url_bd: str, tmp_path: Path, otro: tuple[str, bool] | None
) -> None:
    """Ni un gerente ni un dueño que ya no lo es cuentan como otro dueño."""
    if otro:
        await _tambien_lo_administra(sala, *otro)
    antes = await sala.foto()
    ver = await _comando(tmp_path, url_bd, "buscar-dueno", "--restaurante", sala.local.slug)
    assert "Nombre:        Dueña de prueba\n" in ver and "Firebase:      uid-" in ver
    assert "    La Prueba: propietario, abierto\n" in ver
    ver = await _comando(tmp_path, url_bd, "quitar", _del_dueno(sala))
    assert "Todavía no se puede quitar: «La Prueba» sigue abierto y no tiene otro dueño" in ver
    r = await comando(
        tmp_path, url_bd, "quitar", _del_dueno(sala), "--de-todos-modos", "--confirmo", "QUITAR"
    )
    assert (r.returncode, r.stdout) == (1, "")
    assert "restaurante que sigue abierto" in r.stderr
    assert await sala.foto() == antes


async def test_del_dueno_de_un_restaurante_cerrado_se_quita_todo_lo_que_dice_quien_es(
    sala: Sala, url_bd: str, tmp_path: Path
) -> None:
    await _con_todo_lo_del_dueno(sala)
    await sala.hacer("UPDATE restaurante SET activo = false WHERE id = :r", r=sala.local.id)
    antes = await sala.foto()
    ver = await _comando(tmp_path, url_bd, "quitar", _del_dueno(sala))
    assert "Antes borra su usuario en Firebase y espera una hora" in ver
    assert "Se quitan también su correo, teléfono y dirección" in ver

    hecho = await _comando(tmp_path, url_bd, "quitar", _del_dueno(sala), "--confirmo", "QUITAR")
    assert hecho.startswith(
        "Listo. Se quitó: nombre y cuenta (1), teléfonos con avisos (1), "
        "restaurantes sin sus datos de contacto (1).\n"
    )
    despues = await sala.foto()
    que = cambios(antes, despues)
    u, r = str(sala.local.dueno_id), str(sala.local.id)
    assert que.pop(("usuario", u)) == {
        "nombre_display": None,
        "firebase_uid": f"retirado:{u}",
        "ultimo_login": despues["usuario", u]["creado_en"],
    }
    del_restaurante = que.pop(("restaurante", r))
    del_restaurante.pop("actualizado_en", None)
    assert del_restaurante == {
        "email": None,
        "telefono": None,
        "direccion": None,
        "correo_comprobado_huella": None,
        "correo_comprobado_usuario_id": None,
    }
    assert sorted((t, str(v)) for (t, _), v in que.items()) == [
        ("comprobacion_correo", "borrada"),
        ("operador_restaurante", "{'activo': False}"),
        ("suscripcion_aviso", "borrada"),
    ]
    # El rechazo se queda: lo pidió quien recibe ese correo.
    assert [
        f["rechazada_en"] is None for (t, _), f in despues.items() if t == "comprobacion_correo"
    ]
    assert donde_dice(despues, "Dueña de prueba", "ejemplo.test", "555 0100", "Falsa") == set()
    # Lo que hizo conserva su hora y su autor, sin nombre.
    comanda = despues["comanda", str(sala.comanda)]
    assert comanda["servida_por_usuario_id"] == u and comanda["servida_en"]


@pytest.mark.parametrize("abierto", [True, False])
async def test_con_otro_dueno_no_se_tocan_los_datos_del_restaurante_y_se_avisa(
    sala: Sala, url_bd: str, tmp_path: Path, abierto: bool
) -> None:
    await _con_todo_lo_del_dueno(sala)
    await sala.hacer("UPDATE restaurante SET activo = :a WHERE id = :r", a=abierto, r=sala.local.id)
    otro = await _tambien_lo_administra(sala)
    ver = await _comando(tmp_path, url_bd, "buscar-dueno", "--restaurante", sala.local.slug)
    assert "Persona 2 de 2" in ver
    antes = await sala.foto()
    hecho = await _comando(tmp_path, url_bd, "quitar", _del_dueno(sala), "--confirmo", "QUITAR")
    aviso = "«La Prueba» sigue abierto con otro dueño: si su correo o su teléfono"
    assert (aviso in hecho) is abierto
    despues = await sala.foto()
    assert despues["restaurante", str(sala.local.id)]["email"] == "quien@ejemplo.test"
    assert ("usuario", str(otro)) not in cambios(antes, despues)


async def test_su_cuenta_de_firebase_ya_no_es_esa_fila(sala: Sala) -> None:
    """Si vuelve a entrar es alguien nuevo, sin los restaurantes de antes."""
    await sala.hacer("UPDATE restaurante SET activo = false WHERE id = :r", r=sala.local.id)
    async with sala.fabrica() as s:
        uid = await uno(s, "SELECT firebase_uid FROM usuario WHERE id = :u", u=sala.local.dueno_id)
        await derechos.quitar(
            s, Numero(Clase.dueno, sala.local.dueno_id), hoy=datetime.now(UTC).date()
        )
    async with sala.fabrica() as s:
        nuevo = await operadores.usuario_de_identidad(s, uid, "google", "Otra vez")
        sala.local.otros_usuarios.append(nuevo.id)
        assert nuevo.id != sala.local.dueno_id
        assert await operadores.restaurantes_del_usuario(s, nuevo.id) == []


# ---------------------------------------------------------------------------
# Las tres clases
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("clase", Clase)
async def test_lo_que_este_proceso_tenia_en_memoria_deja_de_valer(
    sala: Sala, monkeypatch: pytest.MonkeyPatch, clase: Clase
) -> None:
    """Los demás workers se enteran por el aviso de la base; éste, aquí, y sólo después de confirmar."""
    await sala.hacer(
        "UPDATE personal_restaurante SET activo = false WHERE id = :p", p=sala.local.persona_id
    )
    quien = {
        Clase.comensal: sala.visita.miembro_id,
        Clase.personal: sala.local.persona_id,
        Clase.dueno: sala.local.dueno_id,
    }[clase]
    if clase is Clase.dueno:
        await sala.hacer("UPDATE restaurante SET activo = false WHERE id = :r", r=sala.local.id)
    async with sala.fabrica() as s:
        visto: list[tuple[str, UUID, bool]] = []
        for que, memoria in (("mesa", sesion.cache_estados), ("piso", avisos.memoria_piso)):
            monkeypatch.setattr(
                memoria, "invalidar", lambda i, que=que: visto.append((que, i, s.in_transaction()))
            )
        await derechos.quitar(
            s, Numero(clase, quien), hoy=datetime.now(UTC).date(), de_todos_modos=True
        )
    piso = ("piso", sala.local.id, False)
    mesa = ("mesa", sala.visita.sesion_id, False)
    assert visto == ([mesa, piso] if clase is Clase.comensal else [piso])
