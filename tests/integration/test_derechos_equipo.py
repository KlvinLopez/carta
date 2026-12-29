"""T-4.108 (AC-48.5): quitar el nombre de una persona del personal o de un dueño, y conservar qué hizo.

Como con quien comió, lo que cambia se compara fila por fila contra toda la base de antes.
"""

from __future__ import annotations

import asyncio
import re
from collections.abc import AsyncIterator, Callable, Coroutine
from dataclasses import dataclass
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.textos_legales import fecha_larga
from app.services import avisos, derechos, operadores, personal, sesion
from app.services import comanda as servicio_comanda
from app.services.aceptaciones import se_guarda_hasta
from app.services.derechos import Clase, Constancia, Numero, Quitado, Rechazo
from tests.bd_pruebas import alembic, base_desechable
from tests.carreras_pruebas import corre, espera_a, terminan
from tests.carreras_pruebas import testigo as con_candado
from tests.derechos_pruebas import (
    CUENTA,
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
    pagar_y_liberar,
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


ALTA = (
    "INSERT INTO personal_restaurante (restaurante_id, nombre, pin_hash, activo) "
    "VALUES (:r, :n, '$argon2id$v=19$x', :a)"
)


async def _alta(sala: Sala, nombre: str, *, activo: bool = True) -> None:
    await sala.hacer(ALTA, r=sala.local.id, n=nombre, a=activo)


async def _aparato(sala: Sala, nombre: str, restaurante: UUID | None = None) -> None:
    await sala.hacer(
        f"INSERT INTO aparato_personal (restaurante_id, nombre, secreto_hash) VALUES (:r, :n, {HEX})",
        r=restaurante or sala.local.id,
        n=nombre,
    )


def _quita(clase: Clase, quien: UUID) -> Callable[[AsyncSession], Coroutine[Any, Any, Quitado]]:
    return lambda s: derechos.quitar(s, Numero(clase, quien), hoy=datetime.now(UTC).date())


async def _quitar(sala: Sala, clase: Clase, quien: UUID) -> Quitado:
    async with sala.fabrica() as s:
        return await _quita(clase, quien)(s)


def _aparatos(ficha: str) -> dict[str, set[str]]:
    """Los que enseña la ficha, por grupo. Cada uno va en su renglón, detrás de su código."""
    grupos: dict[str, set[str]] = {}
    grupo = ""
    for renglon in ficha.splitlines():
        if rotulo := re.match(r"  (\S[^:]*):", renglon):
            grupo = rotulo[1]
        elif suyo := re.fullmatch(r"    aparato-[0-9a-f]{8}  (.+)", renglon):
            grupos.setdefault(grupo, set()).add(suyo[1])
    return grupos


def _codigo(ficha: str, nombre: str) -> str:
    (codigo,) = re.findall(rf"^    (aparato-[0-9a-f]{{8}})  {re.escape(nombre)}$", ficha, re.M)
    return str(codigo)


async def _nombres(sala: Sala) -> set[str]:
    return {f["nombre"] for (t, _), f in (await sala.foto()).items() if t == "aparato_personal"}


async def _solo_estos(sala: Sala, quien: str, *aparatos: str) -> None:
    """La persona se llama `quien` y ya no trabaja ahí; el restaurante tiene esos aparatos y dos de
    siempre."""
    await sala.baja()
    await sala.hacer(
        "UPDATE aparato_personal SET nombre = 'x' WHERE restaurante_id = :r", r=sala.local.id
    )
    await sala.hacer(
        "UPDATE personal_restaurante SET nombre = :n WHERE id = :p",
        n=quien,
        p=sala.local.persona_id,
    )
    for aparato in aparatos:
        await _aparato(sala, aparato)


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
    assert "Persona 1 de 1" in visto and "Nombre:        José" not in visto
    assert "Nombre:        Marisol\n" in visto
    assert "Hizo:          1 comandas que atendió, 0 comandas que sirvió" in visto
    assert _aparatos(visto) == {
        "Se renombran": {"Teléfono de MARISOL"},
        "Quizá suyos": {"Mar y sol"},
        "Los demás": {"Tablet de José", "Caja"},
    }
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


async def test_quien_sigue_de_alta_no_se_quita(sala: Sala, url_bd: str, tmp_path: Path) -> None:
    antes = await sala.foto()
    ver = await _comando(tmp_path, url_bd, "quitar", _de_marisol(sala))
    assert "Todavía no se puede quitar: sigue de alta" in ver and "--confirmo" not in ver
    r = await comando(tmp_path, url_bd, "quitar", _de_marisol(sala), "--confirmo", "QUITAR")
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
    assert "«Teléfono de MARISOL»" in " ".join(hecho.avisos), "se queda, y se dice"


async def test_el_nombre_de_quien_ya_no_trabaja_no_protege_a_un_aparato(sala: Sala) -> None:
    """Sólo cuenta quien sigue: con otra Marisol que se fue hace un año, el aparato era de ésta."""
    await sala.baja()
    await _alta(sala, "Marisol Ruiz", activo=False)
    hecho = await _quitar(sala, Clase.personal, sala.local.persona_id)
    assert dict(hecho.cuentas) == {"nombre": 1, "aparatos con su nombre": 1}
    assert donde_dice(await sala.foto(), "MARISOL") == set()


@pytest.mark.parametrize("sigue", [True, False], ids=["sigue", "ya no administra"])
async def test_un_aparato_de_alguien_del_panel_que_se_llama_igual_se_queda_si_sigue(
    sala: Sala, sigue: bool
) -> None:
    otra = await _tambien_lo_administra(sala, "gerente", sigue)
    await sala.hacer("UPDATE usuario SET nombre_display = 'Marisol Ruiz' WHERE id = :u", u=otra)
    await sala.baja()
    hecho = await _quitar(sala, Clase.personal, sala.local.persona_id)
    assert dict(hecho.cuentas) == {"nombre": 1, "aparatos con su nombre": 0 if sigue else 1}


# «el» y «y» no las tiene nadie más de la sala: José de la Peña ya cuida «de» y «la».
@pytest.mark.parametrize(
    "palabra",
    [
        *("de", "del", "los", "las", "la", "San", "el", "y"),
        *("Don", "Doña", "Sr.", "Sra.", "Srta.", "Señor", "SEÑORA", "Chef", "Jefe", "Jefa"),
        *("Max", "Pro", "Plus", "mini", "Ultra", "Lite"),  # de los modelos
    ],
)
async def test_una_palabra_que_no_es_de_nadie_no_cuenta_como_su_nombre(
    sala: Sala, url_bd: str, tmp_path: Path, palabra: str
) -> None:
    """Quitar a «Doña Lupe» renombraba «Teléfono de Doña Chayo»."""
    ajeno = f"Teléfono {palabra} Chayo"
    await _solo_estos(sala, f"{palabra} Eva Ríos", ajeno, "Tableta de EVA", "Barra Rios")
    ver = await _comando(tmp_path, url_bd, "quitar", _de_marisol(sala))
    assert _aparatos(ver) == {
        "Se renombran": {"Tableta de EVA", "Barra Rios"},
        "Los demás": {ajeno, "x"},
    }
    hecho = await _quitar(sala, Clase.personal, sala.local.persona_id)
    assert dict(hecho.cuentas)["aparatos con su nombre"] == 2
    assert await _nombres(sala) == {ajeno, "x", "Aparato"}


async def test_con_el_restaurante_dado_de_baja_no_hace_falta_que_el_dueno_la_de_de_baja(
    sala: Sala, url_bd: str, tmp_path: Path
) -> None:
    """Su panel ya no abre: pedirlo antes sería no poder quitarla nunca."""
    await sala.hacer("UPDATE restaurante SET activo = false WHERE id = :r", r=sala.local.id)
    ver = await _comando(tmp_path, url_bd, "quitar", _de_marisol(sala))
    assert f"\nquitar {_de_marisol(sala)} --confirmo QUITAR\n" in ver
    otra_alta = (
        "Su restaurante está dado de baja: si se vuelve a abrir y esta persona sigue ahí, hay que darla "
        "de alta otra vez."
    )
    assert otra_alta in _seguido(ver)
    hecho = await _quitar(sala, Clase.personal, sala.local.persona_id)
    # Con el de «Mar y sol»: ya nadie podría cambiarlo después.
    assert dict(hecho.cuentas) == {"nombre": 1, "aparatos con su nombre": 2}
    assert otra_alta in hecho.avisos
    persona = (await sala.foto())["personal_restaurante", str(sala.local.persona_id)]
    assert persona["activo"] is False
    # Ya no hay a quién darle de alta.
    otra_vez = await _quitar(sala, Clase.personal, sala.local.persona_id)
    assert not [a for a in otra_vez.avisos if "de alta" in a]


@pytest.mark.parametrize("abierto", [True, False])
async def test_a_quien_ya_no_trabajaba_ahi_no_se_le_habla_de_otra_alta(
    sala: Sala, abierto: bool
) -> None:
    await sala.baja()
    await sala.hacer("UPDATE restaurante SET activo = :a WHERE id = :r", a=abierto, r=sala.local.id)
    hecho = await _quitar(sala, Clase.personal, sala.local.persona_id)
    assert not [a for a in hecho.avisos if "de alta otra vez" in a]


# Nombre de la persona → los que se renombran, los que quizá son suyos y los demás.
APARATOS = {
    "corto": ("Li Wei", {"Caja de Wei"}, {"Teléfono de Li", "LI"}, {"Lila", "Tablet"}),
    "de un lugar": (
        "Ana Barra",
        {"iPad de Ana"},
        {"Barra", "Tablet barra 2"},
        {"Barrio", "iPad de Ada", "Teléfono de Anita"},
    ),
    "parecido": ("Marisol", {"MARISOL"}, {"Teléfono de Mari", "Marysol"}, {"Mario", "Caja sol"}),
    "partículas": ("Eva de la O", {"Eva"}, {"Evangelina"}, {"Caja de la entrada", "Bar o cocina"}),
    "pegado": ("Marisol", {"Tel Marisol"}, set(), {"iPhoneMarisol"}),
    "de cariño": ("Carlos", {"Tel Carlos"}, set(), {"Cel de Carlitos"}),
    "empieza igual que un tratamiento": (
        "Donato Delfín",
        {"Tel Donato"},
        set(),
        {"Teléfono de Doña Chayo", "Caja del jueves"},
    ),
    "ninguno": ("Marisol", set(), set(), {"Caja", "iPhoneMarisol"}),
}


@pytest.mark.parametrize("caso", APARATOS)
async def test_la_ficha_ensena_todos_los_aparatos_y_solo_renombra_los_seguros(
    sala: Sala, url_bd: str, tmp_path: Path, caso: str
) -> None:
    """Por el nombre no siempre se acierta: el que no se reconoce también está a la vista."""
    nombre, suyos, quiza, demas = APARATOS[caso]
    await _solo_estos(sala, nombre, *suyos, *quiza, *demas)
    ver = await _comando(tmp_path, url_bd, "quitar", _de_marisol(sala))
    esperado = {"Se renombran": suyos, "Quizá suyos": quiza, "Los demás": demas | {"x"}}
    assert _aparatos(ver) == {grupo: a for grupo, a in esperado.items() if a}
    assert ("  Se renombran:  ninguno\n" in ver) == (not suyos)
    hecho = await _quitar(sala, Clase.personal, sala.local.persona_id)
    assert dict(hecho.cuentas)["aparatos con su nombre"] == len(suyos)
    aviso = " ".join(a for a in hecho.avisos if a.startswith("Quizá"))
    assert {n for n in suyos | quiza | demas if f"«{n}»" in aviso} == quiza
    assert await _nombres(sala) == {"x"} | ({"Aparato"} if suyos else set()) | quiza | demas


# Lo que hace que el dueño ya no vea un aparato en «Personal».
YA_NO_LO_VE = {
    "de baja": "UPDATE aparato_personal SET activo = false, baja_en = now(), motivo_baja = 'dueno' "
    "WHERE restaurante_id = :r",
    "vencido": "UPDATE aparato_personal SET autorizado_en = now() - interval '9 days', "
    "ultimo_uso_en = now() - interval '4 days' WHERE restaurante_id = :r",
    "restaurante cerrado": "UPDATE restaurante SET activo = false WHERE id = :r",
}


@pytest.mark.parametrize("como", YA_NO_LO_VE)
async def test_uno_dudoso_que_el_dueno_ya_no_ve_se_renombra(
    sala: Sala, url_bd: str, tmp_path: Path, como: str
) -> None:
    """Nadie más podría cambiarlo después, y a nadie le sirve cómo se llama."""
    await sala.baja()
    await _aparato(sala, "Teléfono de Mari")
    await sala.hacer(YA_NO_LO_VE[como], r=sala.local.id)
    ver = _aparatos(await _comando(tmp_path, url_bd, "quitar", _de_marisol(sala)))
    sin_uso = "" if como == "restaurante cerrado" else " (ya sin autorización)"
    assert ver == {
        "Se renombran": {
            f"{n}{sin_uso}" for n in ("Teléfono de MARISOL", "Teléfono de Mari", "Mar y sol")
        },
        "Los demás": {f"{n}{sin_uso}" for n in ("Tablet de José", "Caja")},
    }
    hecho = await _quitar(sala, Clase.personal, sala.local.persona_id)
    assert not [a for a in hecho.avisos if a.startswith("Quizá")]
    assert await _nombres(sala) == {"Aparato", "Tablet de José", "Caja"}


# A quién se quita, quién sigue, el aparato y en qué grupo sale.
TAMBIEN_DE_QUIEN_SIGUE = {
    "se le parece": ("Mario", "María", "Tablet de María", "Quizá suyos"),
    "se llama igual": ("Marisol", "Marisol Ruiz", "Tablet de Marisol", "Quizá suyos"),
    "de los dos": ("Marisol", "Beto Ruiz", "Marisol y Beto", "Quizá suyos"),
    "con el mismo tratamiento": ("Don Chuy", "Don Beto", "Tablet de Don Beto", "Los demás"),
    "sólo el apellido": ("Marisol Pérez", "Beto Pérez", "Tel Marisol Pérez", "Se renombran"),
    "sólo una partícula": ("Marisol", "Beto de Anda", "Tablet de Marisol", "Se renombran"),
}


@pytest.mark.parametrize("como", ["a la vista", *YA_NO_LO_VE])
@pytest.mark.parametrize("caso", TAMBIEN_DE_QUIEN_SIGUE)
async def test_el_que_tambien_lleva_el_nombre_de_quien_sigue_no_se_renombra_solo(
    sala: Sala, caso: str, como: str
) -> None:
    """Tampoco cuando el dueño ya no lo ve: con el restaurante cerrado se le quitaba a María."""
    quien, sigue, aparato, grupo = TAMBIEN_DE_QUIEN_SIGUE[caso]
    await _solo_estos(sala, quien, aparato)
    await _alta(sala, sigue)
    if como != "a la vista":
        await sala.hacer(YA_NO_LO_VE[como], r=sala.local.id)
    hecho = await _quitar(sala, Clase.personal, sala.local.persona_id)
    se_va = grupo == "Se renombran"
    assert dict(hecho.cuentas)["aparatos con su nombre"] == int(se_va)
    assert await _nombres(sala) == {"x", "Aparato" if se_va else aparato}
    dicho = " ".join(a for a in hecho.avisos if a.startswith("Quizá"))
    assert (f"«{aparato}»" in dicho) is (grupo == "Quizá suyos")


async def test_los_de_baja_que_ya_no_dicen_nada_no_salen(
    sala: Sala, url_bd: str, tmp_path: Path
) -> None:
    """Uno vigente sale aunque se llame «Aparato»: es de los que el dueño ve."""
    await _solo_estos(sala, "Marisol", "aparato", "Aparato 2")
    await sala.hacer(YA_NO_LO_VE["de baja"], r=sala.local.id)
    await _aparato(sala, "Aparato")
    ver = await _comando(tmp_path, url_bd, "quitar", _de_marisol(sala))
    assert _aparatos(ver) == {
        "Los demás": {"Aparato", "Aparato 2 (ya sin autorización)", "x (ya sin autorización)"}
    }


async def test_un_restaurante_sin_aparatos_lo_dice(sala: Sala, url_bd: str, tmp_path: Path) -> None:
    await sala.baja()
    await sala.hacer(YA_NO_LO_VE["de baja"], r=sala.local.id)
    await sala.hacer(
        "UPDATE aparato_personal SET nombre = 'Aparato' WHERE restaurante_id = :r", r=sala.local.id
    )
    ver = await _comando(tmp_path, url_bd, "quitar", _de_marisol(sala))
    assert "  Aparatos:      no hay ninguno\n" in ver
    assert "--aparato" not in ver, "no hay cuál añadir"


# --- Incluir uno a mano -----------------------------------------------------


@pytest.mark.parametrize("como", ["a la vista", *YA_NO_LO_VE])
async def test_un_aparato_se_incluye_a_mano_con_su_codigo(
    sala: Sala, url_bd: str, tmp_path: Path, como: str
) -> None:
    """El que el comando no reconoce lo dice quien lee, también si el dueño ya no puede cambiarlo."""
    await _solo_estos(sala, "Marisol", "iPhoneMarisol", "Marysol", "Caja")
    if como != "a la vista":
        await sala.hacer(YA_NO_LO_VE[como], r=sala.local.id)
        await _alta(sala, "Marysol Ruiz")  # para que no se renombre solo
    antes = await sala.foto()
    ver = (await _comando(tmp_path, url_bd, "quitar", _de_marisol(sala))).replace(
        " (ya sin autorización)", ""
    )
    assert "¿Algún otro es suyo? Añade a la línea --aparato y su código" in _seguido(ver)
    uno_, dos = _codigo(ver, "iPhoneMarisol"), _codigo(ver, "Marysol")

    # En mayúsculas o repetido es el mismo.
    con = (
        "quitar",
        _de_marisol(sala),
        "--aparato",
        uno_,
        "--aparato",
        dos.upper(),
        "--aparato",
        uno_,
    )
    ver = (await _comando(tmp_path, url_bd, *con)).replace(" (ya sin autorización)", "")
    assert _aparatos(ver) == {
        "Se renombran": {"iPhoneMarisol", "Marysol"},
        "Los demás": {"Caja", "x"},
    }
    opciones = f"--aparato {uno_} --aparato {dos}"
    linea = f"quitar {_de_marisol(sala)} {opciones} --confirmo QUITAR"
    assert f"\n{linea}\n" in ver
    assert await sala.foto() == antes

    hecho = await _comando(tmp_path, url_bd, *linea.split())
    assert "nombre (1), aparatos con su nombre (2)" in hecho and "Quizá" not in hecho
    assert await _nombres(sala) == {"Aparato", "Caja", "x"}
    guarda = hecho.splitlines()[-1]
    assert guarda.startswith(f"constancia-{_de_marisol(sala)}-") and guarda.endswith(f" {opciones}")

    # La misma línea otra vez no cambia nada y da lo mismo que guardar.
    despues = await sala.foto()
    otra_vez = await _comando(tmp_path, url_bd, *linea.split())
    assert otra_vez.startswith("Ya no quedaba nada que quitar de esta persona.\n")
    assert otra_vez.splitlines()[-1] == guarda and await sala.foto() == despues


@pytest.mark.ac("AC-48.4")
async def test_lo_incluido_a_mano_se_vuelve_a_quitar_en_una_copia(
    sala: Sala, url_bd: str, tmp_path: Path
) -> None:
    """La constancia lleva los códigos, que no dicen de quién son. Uno que la copia todavía no tenía no
    detiene lo demás."""
    await _solo_estos(sala, "Marisol", "iPhoneMarisol")
    codigo = _codigo(await _comando(tmp_path, url_bd, "quitar", _de_marisol(sala)), "iPhoneMarisol")
    antes = await sala.foto()  # como en la copia
    constancia = Constancia(Numero(Clase.personal, sala.local.persona_id), datetime.now(UTC).date())
    falta = "aparato-00000000"
    hecho = await _comando(
        tmp_path,
        url_bd,
        *("repetir", str(constancia), "--aparato", codigo, "--aparato", falta),
    )
    assert "nombre (1), aparatos con su nombre (1)" in hecho
    assert f"En esta copia no está {falta}: no había nada que cambiarle." in _seguido(hecho)
    assert hecho.splitlines()[-1] == f"{constancia} --aparato {codigo} --aparato {falta}"
    assert await _nombres(sala) == {"Aparato", "x"}
    assert donde_dice(antes, "iPhoneMarisol") == {"aparato_personal.nombre"}


async def test_a_mano_tampoco_se_toca_un_aparato_de_otro_restaurante(
    sala: Sala, url_bd: str, tmp_path: Path
) -> None:
    await sala.baja()
    async with escena(sala.motor) as otra:
        await _aparato(sala, "Tablet ajena", otra.local.id)
        async with sala.fabrica() as s:
            ajeno = await uno(
                s, "SELECT id FROM aparato_personal WHERE restaurante_id = :r", r=otra.local.id
            )
        antes = await sala.foto()
        codigo = f"aparato-{str(ajeno)[:8]}"
        for confirmo in ((), ("--confirmo", "QUITAR")):
            r = await comando(
                tmp_path, url_bd, "quitar", _de_marisol(sala), "--aparato", codigo, *confirmo
            )
            assert (r.returncode, r.stdout) == (1, "")
            assert r.stderr == (
                f"No se quitó nada: {codigo} no es de un solo aparato de su restaurante. Cópialo de la "
                "ficha.\n"
            )
        assert await sala.foto() == antes


@pytest.mark.parametrize("clase", [Clase.personal, Clase.dueno])
async def test_un_codigo_que_es_de_dos_aparatos_no_elige_por_su_cuenta(
    sala: Sala, clase: Clase
) -> None:
    """Son ocho cifras de un número al azar: casi imposible, y aun así no se le cambia a otro."""
    await sala.baja()
    await _tambien_lo_administra(sala)
    quien = sala.local.persona_id if clase is Clase.personal else sala.local.dueno_id
    for fin in "12":
        await sala.hacer(
            "INSERT INTO aparato_personal (id, restaurante_id, nombre, secreto_hash) VALUES "
            f"(CAST('abcdef01-0000-4000-8000-00000000000{fin}' AS uuid), :r, 'Caja {fin}', {HEX})",
            r=sala.local.id,
        )
    antes = await sala.foto()
    numero, hoy, a_mano = Numero(clase, quien), datetime.now(UTC).date(), ("aparato-abcdef01",)
    async with sala.fabrica() as s:
        with pytest.raises(Rechazo, match=a_mano[0]):
            await derechos.quitar(s, numero, hoy=hoy, aparatos=a_mano)
    async with sala.fabrica() as s:
        with pytest.raises(Rechazo, match=a_mano[0]):
            await derechos.repetir(s, Constancia(numero, hoy), a_mano)
    assert await sala.foto() == antes


async def test_repetirlo_vuelve_a_ensenar_los_que_quiza_son_suyos(
    sala: Sala, url_bd: str, tmp_path: Path
) -> None:
    """Se cerró la terminal antes de leerlos. Su nombre ya no está para comparar, así que son todos los
    que digan algo."""
    await _solo_estos(sala, "Marisol", "Marysol", "iPhoneMarisol", "Aparato", "Tel Marisol")
    linea = ("quitar", _de_marisol(sala), "--confirmo", "QUITAR")
    assert "«Marysol»" in await _comando(tmp_path, url_bd, *linea)
    despues = await sala.foto()
    otra_vez = await _comando(tmp_path, url_bd, *linea)
    assert otra_vez.startswith("Ya no quedaba nada que quitar de esta persona.\n")
    dicho = _seguido(otra_vez)
    assert "Por su nombre no se sabe qué aparatos son suyos, y no se tocaron: " in dicho
    assert {n for n in await _nombres(sala) if f"«{n}» (aparato-" in dicho} == {
        "Marysol",
        "iPhoneMarisol",
        "x",
    }
    ver = await _comando(tmp_path, url_bd, "quitar", _de_marisol(sala))
    assert _aparatos(ver) == {
        "Quizá suyos": {"Marysol", "iPhoneMarisol", "x"},
        "Los demás": {"Aparato"},
    }
    assert await sala.foto() == despues


@pytest.mark.parametrize("como", ["a la vista", *YA_NO_LO_VE])
async def test_el_consejo_de_cambiarlo_en_personal_sale_solo_si_el_dueno_puede(
    sala: Sala, como: str
) -> None:
    await _solo_estos(sala, "Mario", "Tablet de María", "Tel Mario")
    await _alta(sala, "María")
    if como != "a la vista":
        await sala.hacer(YA_NO_LO_VE[como], r=sala.local.id)
    hecho = await _quitar(sala, Clase.personal, sala.local.persona_id)
    renombrados, quiza = hecho.avisos[:2]
    assert renombrados.startswith("Los aparatos que llevaban su nombre ahora se llaman «Aparato»")
    assert quiza.startswith("Quizá otros aparatos también llevan su nombre, y no se tocaron: ")
    puede = como == "a la vista"
    assert ("«Personal»" in renombrados) is ("«Personal»" in quiza) is puede
    assert "corre otra vez la línea con --aparato y su código" in quiza


async def test_si_la_dan_de_alta_mientras_tanto_no_se_quita(sala: Sala) -> None:
    """Lo que decide se lee con su fila tomada."""
    await sala.baja()
    antes = await sala.foto()
    async with con_candado(
        sala,
        "UPDATE personal_restaurante SET activo = true WHERE id = :p",
        p=sala.local.persona_id,
    ) as el_dueno:
        async with corre(sala, _quita(Clase.personal, sala.local.persona_id)) as quita:
            await espera_a(sala, quita.c, el_dueno)
            await el_dueno.s.commit()
            with pytest.raises(Rechazo, match="sigue de alta"):
                await terminan(quita)
    persona = ("personal_restaurante", str(sala.local.persona_id))
    assert cambios(antes, await sala.foto())[persona].keys() <= {"activo", "actualizado_en"}


async def test_si_entra_otra_con_su_nombre_mientras_tanto_su_aparato_se_queda(sala: Sala) -> None:
    """Dar de alta toma el restaurante (`personal.py`): se espera a que termine y se vuelve a leer."""
    await sala.baja()
    async with con_candado(
        sala,
        "SELECT 1 FROM restaurante WHERE id = :r FOR NO KEY UPDATE",
        r=sala.local.id,
    ) as el_dueno:
        async with corre(sala, _quita(Clase.personal, sala.local.persona_id)) as quita:
            await espera_a(sala, quita.c, el_dueno)
            await ejecutar(el_dueno.s, ALTA, r=sala.local.id, n="Marisol Ruiz", a=True)
            await el_dueno.s.commit()
            (hecho,) = await terminan(quita)
    assert dict(hecho.cuentas) == {"nombre": 1, "aparatos con su nombre": 0}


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
            assert "dado de baja" not in hecho, "su restaurante sigue abierto"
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
            "VALUES (:c || gen_random_uuid(), 'google', 'Socia') RETURNING id",
            c=CUENTA,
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
    r = await comando(tmp_path, url_bd, "quitar", _del_dueno(sala), "--confirmo", "QUITAR")
    assert (r.returncode, r.stdout) == (1, "")
    assert "restaurante que sigue abierto" in r.stderr
    assert await sala.foto() == antes


async def test_del_dueno_de_un_restaurante_cerrado_se_quita_todo_lo_que_dice_quien_es(
    sala: Sala, url_bd: str, tmp_path: Path
) -> None:
    await _con_todo_lo_del_dueno(sala)
    await sala.hacer("UPDATE restaurante SET activo = false WHERE id = :r", r=sala.local.id)
    antes = await sala.foto()
    ver = _seguido(await _comando(tmp_path, url_bd, "quitar", _del_dueno(sala)))
    assert "Antes borra su usuario en Firebase y espera una hora" in ver
    assert "Se quitan también su correo, teléfono y dirección" in ver
    sin_dueno = "se queda sin dueño: si se vuelve a abrir, antes hay que darle otro"
    assert sin_dueno in ver.lower()

    hecho = await _comando(tmp_path, url_bd, "quitar", _del_dueno(sala), "--confirmo", "QUITAR")
    assert hecho.startswith(
        "Listo. Se quitó: nombre y cuenta (1), teléfonos con avisos (1), "
        "restaurantes sin sus datos de contacto (1).\n"
    )
    assert f"«La Prueba» {sin_dueno}." in _seguido(hecho)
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
        f["rechazada_en"] is not None for (t, _), f in despues.items() if t == "comprobacion_correo"
    ] == [True]
    assert donde_dice(despues, "Dueña de prueba", "ejemplo.test", "555 0100", "Falsa") == set()
    # Lo que hizo conserva su hora y su autor, sin nombre.
    comanda = despues["comanda", str(sala.comanda)]
    assert comanda["servida_por_usuario_id"] == u and comanda["servida_en"]


@pytest.mark.ac("AC-49.22", "AC-49.21")
async def test_los_terminos_que_acepto_se_quedan_sin_su_nombre_y_dice_como_contestarle(
    sala: Sala, url_bd: str, tmp_path: Path
) -> None:
    """La frase del mensaje C: qué se conserva, por qué y hasta cuándo."""
    sin_aceptar = _seguido(await _comando(tmp_path, url_bd, "quitar", _del_dueno(sala)))
    assert "Términos: no ha aceptado" in sin_aceptar and "se quedan" not in sin_aceptar
    for version in (1, 2):
        await sala.hacer(
            "INSERT INTO aceptacion_terminos (restaurante_id, usuario_id, version, huella) "
            f"VALUES (:r, :u, :v, {HEX})",
            r=sala.local.id,
            u=sala.local.dueno_id,
            v=version,
        )
    # Lo que aceptó otra persona no es suyo.
    await sala.hacer(
        "INSERT INTO aceptacion_terminos (restaurante_id, usuario_id, version, huella) "
        f"VALUES (:r, :u, 3, {HEX})",
        r=sala.local.id,
        u=await _tambien_lo_administra(sala, "gerente"),
    )
    await sala.hacer("UPDATE restaurante SET activo = false WHERE id = :r", r=sala.local.id)
    async with sala.fabrica() as s:
        hoy = await uno(s, "SELECT (now() AT TIME ZONE 'America/Mexico_City')::date")
    dia, hasta = fecha_larga(hoy), fecha_larga(se_guarda_hasta(hoy))
    antes = await sala.foto()
    suyas = {fila: valores for fila, valores in antes.items() if fila[0] == "aceptacion_terminos"}
    assert len(suyas) == 3

    acepto = [f"aceptó la versión {n} para «La Prueba» el {dia}" for n in (1, 2)]
    ver = _seguido(await _comando(tmp_path, url_bd, "quitar", _del_dueno(sala)))
    assert f"Términos: {'; '.join(acepto)}" in ver
    assert "Los términos que aceptó se quedan, sin su nombre." in ver

    # Otra vez, como quien cerró la terminal antes de copiarla.
    for _ in range(2):
        hecho = await _comando(tmp_path, url_bd, "quitar", _del_dueno(sala), "--confirmo", "QUITAR")
        assert _seguido(hecho).endswith(
            f"Se quedan los términos que aceptó, sin su nombre: {' '.join(acepto)} "
            "En el mensaje C, usa esta frase donde dice «Se conserva»: "
            "Se conserva qué términos aceptaste, para qué restaurante y cuándo, porque es la prueba "
            f"del contrato, hasta el {hasta}. No lleva tu nombre, sólo un número de cuenta."
        )
        despues = await sala.foto()
        assert {f: v for f, v in despues.items() if f[0] == "aceptacion_terminos"} == suyas
        assert donde_dice(despues, "Dueña de prueba") == set()
    # Al repetirlo en una copia no hay a quién contestarle.
    constancia = next(x for x in hecho.splitlines() if x.startswith("constancia-dueno-"))
    assert "Se conserva" not in await _comando(tmp_path, url_bd, "repetir", constancia)


@pytest.mark.parametrize("abierto", [True, False])
async def test_con_otro_dueno_no_se_tocan_los_datos_del_restaurante_y_se_avisa(
    sala: Sala, url_bd: str, tmp_path: Path, abierto: bool
) -> None:
    await _con_todo_lo_del_dueno(sala)
    await sala.hacer("UPDATE restaurante SET activo = :a WHERE id = :r", a=abierto, r=sala.local.id)
    otro = await _tambien_lo_administra(sala)
    buscar = await _comando(tmp_path, url_bd, "buscar-dueno", "--restaurante", sala.local.slug)
    assert "Persona 2 de 2" in buscar
    ver = _seguido(await _comando(tmp_path, url_bd, "quitar", _del_dueno(sala)))
    porque = "Su correo, su teléfono y su dirección se quedan: tiene otro dueño"
    assert (porque in ver) is not abierto
    antes = await sala.foto()
    hecho = await _comando(tmp_path, url_bd, "quitar", _del_dueno(sala), "--confirmo", "QUITAR")
    assert (
        "«La Prueba» sigue abierto con otro dueño: si su correo o su teléfono eran de esta persona, "
        "se cambian en Ajustes." in _seguido(hecho)
    ) is abierto
    assert (
        "«La Prueba» está dado de baja, pero su correo, su teléfono y su dirección se quedan: tiene "
        "otro dueño y quizá son suyos." in _seguido(hecho)
    ) is not abierto
    assert "sin dueño" not in ver + hecho
    despues = await sala.foto()
    # El correo es del restaurante y se queda; que esta cuenta lo comprobó, no.
    restaurante = cambios(antes, despues)["restaurante", str(sala.local.id)]
    assert set(restaurante) - {"actualizado_en"} == {
        "correo_comprobado_huella",
        "correo_comprobado_usuario_id",
    }
    assert ("usuario", str(otro)) not in cambios(antes, despues)


def _seguido(salida: str) -> str:
    """Los renglones partidos, juntos otra vez."""
    return " ".join(salida.split())


async def test_el_correo_que_comprobo_otro_dueno_sigue_comprobado(sala: Sala) -> None:
    await _con_todo_lo_del_dueno(sala)
    otro = await _tambien_lo_administra(sala)
    await sala.hacer(
        "UPDATE restaurante SET correo_comprobado_usuario_id = :u WHERE id = :r",
        u=otro,
        r=sala.local.id,
    )
    antes = await sala.foto()
    await _quitar(sala, Clase.dueno, sala.local.dueno_id)
    assert ("restaurante", str(sala.local.id)) not in cambios(antes, await sala.foto())


@pytest.mark.parametrize("abierto", [True, False])
async def test_de_un_gerente_no_se_quita_nada_del_restaurante_ni_estorba_que_siga_abierto(
    sala: Sala, abierto: bool
) -> None:
    """Quien no es dueño no deja a nadie sin dueño, y el correo del restaurante no era suyo."""
    await _con_todo_lo_del_dueno(sala)
    await sala.hacer("UPDATE restaurante SET activo = :a WHERE id = :r", a=abierto, r=sala.local.id)
    await sala.hacer(
        "UPDATE operador_restaurante SET rol = 'gerente' WHERE usuario_id = :u",
        u=sala.local.dueno_id,
    )
    hecho = await _quitar(sala, Clase.dueno, sala.local.dueno_id)
    assert dict(hecho.cuentas)["restaurantes sin sus datos de contacto"] == 0
    aviso = "se quedan: esta persona no era su dueña."
    assert any(aviso in a for a in hecho.avisos) is not abierto
    assert (await sala.foto())["restaurante", str(sala.local.id)]["email"] == "quien@ejemplo.test"


async def test_un_restaurante_cerrado_sin_datos_de_contacto_no_avisa_de_nada(sala: Sala) -> None:
    await _tambien_lo_administra(sala)
    await sala.hacer("UPDATE restaurante SET activo = false WHERE id = :r", r=sala.local.id)
    assert (await _quitar(sala, Clase.dueno, sala.local.dueno_id)).avisos == ()


# --- Sus aparatos y su lugar en «Personal» (I5) -----------------------------


async def _se_llama(sala: Sala, nombre: str) -> None:
    await sala.hacer(
        "UPDATE usuario SET nombre_display = :n WHERE id = :u", n=nombre, u=sala.local.dueno_id
    )


async def test_los_aparatos_con_el_nombre_del_dueno_dejan_de_decirlo(
    sala: Sala, url_bd: str, tmp_path: Path
) -> None:
    """En cada uno de sus restaurantes, y en ninguno más."""
    await _se_llama(sala, "Ramona del Río")
    await _tambien_lo_administra(sala)
    for nombre in ("iPhone de Ramona", "Caja del fondo", "Tablet Romona"):
        await _aparato(sala, nombre)
    async with escena(sala.motor) as otro, escena(sala.motor) as ajeno:
        async with otro.fabrica() as s:
            await ejecutar(
                s,
                "INSERT INTO operador_restaurante (usuario_id, restaurante_id, rol) "
                "VALUES (:u, :r, 'gerente')",
                u=sala.local.dueno_id,
                r=otro.local.id,
            )
            await s.commit()
        await _aparato(sala, "Tableta RAMONA", otro.local.id)
        await _aparato(sala, "Tableta de Ramona", ajeno.local.id)
        ver = await _comando(tmp_path, url_bd, "quitar", _del_dueno(sala))
        assert _aparatos(ver) == {
            "Se renombran": {"Tableta RAMONA", "iPhone de Ramona"},
            "Quizá suyos": {"Tablet Romona"},
            "Los demás": {
                *("Teléfono de MARISOL", "Tablet de José", "Caja", "Mar y sol", "Caja del fondo")
            },
        }
        hecho = await _comando(tmp_path, url_bd, "quitar", _del_dueno(sala), "--confirmo", "QUITAR")
        assert "aparatos con su nombre (2)" in hecho
        assert "ahora se llaman «Aparato»" in _seguido(hecho)
        assert "y no se tocaron: «Tablet Romona» (aparato-" in _seguido(hecho)
        despues = await sala.foto()
        de = {f["restaurante_id"] for (t, _), f in despues.items() if f.get("nombre") == "Aparato"}
        assert de == {str(sala.local.id), str(otro.local.id)}
        assert donde_dice(despues, "Ramona", "RAMONA") == {"aparato_personal.nombre"}
        assert donde_dice(despues, "Caja del fondo") == {"aparato_personal.nombre"}


@pytest.mark.parametrize("activo", [True, False])
async def test_avisa_si_en_personal_hay_alguien_con_su_nombre_y_no_lo_toca(
    sala: Sala, url_bd: str, tmp_path: Path, activo: bool
) -> None:
    """El dueño suele ser también el primer mesero. Quizá es otra persona: lo decide quien lee."""
    await _se_llama(sala, "Ramona Pérez Luna")
    await _tambien_lo_administra(sala)
    await _alta(sala, "Ramona", activo=activo)
    await _alta(sala, "Luis Pérez")  # comparte un apellido: no es la misma
    await _aparato(sala, "iPhone de Ramona")
    aviso = (
        "En «La Prueba» hay 1 persona de «Personal» que se llama como ella. No se tocó: si es la misma, "
        "búscala con buscar-personal y quítala también."
    )
    ver = _seguido(await _comando(tmp_path, url_bd, "quitar", _del_dueno(sala)))
    assert "1 persona de «Personal» se llama como ella" in ver and "Luis" not in ver
    hecho = await _quitar(sala, Clase.dueno, sala.local.dueno_id)
    assert aviso in hecho.avisos
    despues = await sala.foto()
    donde = {"personal_restaurante.nombre"} | ({"aparato_personal.nombre"} if activo else set())
    assert donde_dice(despues, "Ramona") == donde  # el aparato puede ser de quien sigue
    otra_vez = await _quitar(sala, Clase.dueno, sala.local.dueno_id)
    assert not otra_vez.habia
    assert not [a for a in otra_vez.avisos if "«Personal» que se llama" in a]


async def test_de_un_dueno_sin_nombre_se_ensenan_todos_y_se_incluye_a_mano(
    sala: Sala, url_bd: str, tmp_path: Path
) -> None:
    """Con el enlace del correo Google no da ningún nombre: no hay con qué comparar, y se callaban
    todos. A mano vale el de cualquiera de sus restaurantes, y sólo de los suyos."""
    await sala.hacer(
        "UPDATE usuario SET nombre_display = NULL WHERE id = :u", u=sala.local.dueno_id
    )
    await _tambien_lo_administra(sala)
    async with escena(sala.motor) as otro:
        await sala.hacer(
            "INSERT INTO operador_restaurante (usuario_id, restaurante_id, rol) "
            "VALUES (:u, :r, 'gerente')",
            u=sala.local.dueno_id,
            r=otro.local.id,
        )
        await _aparato(sala, "iPhone de Ramona", otro.local.id)
        await _aparato(sala, "Aparato", otro.local.id)
        ver = await _comando(tmp_path, url_bd, "quitar", _del_dueno(sala))
        todos = {"Teléfono de MARISOL", "Tablet de José", "Caja", "Mar y sol", "iPhone de Ramona"}
        assert _aparatos(ver) == {"Quizá suyos": todos, "Los demás": {"Aparato"}}
        assert "Quizá suyos:   por su nombre no se sabe: mira si alguno lo es\n" in ver
        codigo = _codigo(ver, "iPhone de Ramona")
        linea = ("quitar", _del_dueno(sala), "--aparato", codigo, "--confirmo", "QUITAR")
        hecho = await _comando(tmp_path, url_bd, *linea)
        constancia = hecho.splitlines()[-1]
        assert constancia.endswith(f" --aparato {codigo}")
        assert "nombre y cuenta (1), aparatos con su nombre (1)" in hecho
        assert await _nombres(sala) == (todos - {"iPhone de Ramona"}) | {"Aparato"}
        falta = "aparato-00000000"
        otra_vez = await _comando(
            tmp_path, url_bd, "repetir", *constancia.split(), "--aparato", falta
        )
        assert f"En esta copia no está {falta}: " in _seguido(otra_vez)


# --- La cuenta sin restaurante (menor 9) ------------------------------------


async def test_una_cuenta_sin_restaurante_se_busca_por_su_uid_y_se_quita(
    sala: Sala, url_bd: str, tmp_path: Path
) -> None:
    """Quien entró al panel una vez y no llegó a crear nada."""
    async with sala.fabrica() as s:
        uid = f"{CUENTA}sin-nada"
        cuenta = await uno(
            s,
            "INSERT INTO usuario (firebase_uid, provider, nombre_display) "
            "VALUES (:f, 'google', 'Sin Restaurante') RETURNING id",
            f=uid,
        )
        await s.commit()
    sala.local.otros_usuarios.append(cuenta)
    ver = await _comando(tmp_path, url_bd, "buscar-dueno", "--uid", uid)
    assert "Persona 1 de 1" in ver and "Nombre:        Sin Restaurante\n" in ver
    assert "Restaurantes:  ninguno\n" in ver and f"\nquitar dueno-{cuenta}\n" in ver
    hecho = await _quitar(sala, Clase.dueno, cuenta)
    assert dict(hecho.cuentas)["nombre y cuenta"] == 1 and hecho.avisos == ()
    assert donde_dice(await sala.foto(), "Sin Restaurante", uid) == set()
    r = await comando(tmp_path, url_bd, "buscar-dueno", "--uid", uid)
    assert (r.returncode, r.stdout) == (1, "")
    assert r.stderr == (
        "Ninguna cuenta del panel tiene ese UID. Cópialo entero de Firebase (Authentication).\n"
    )


async def test_por_su_uid_sale_solo_esa_persona(sala: Sala) -> None:
    await _tambien_lo_administra(sala)
    async with sala.fabrica() as s:
        uid = await uno(s, "SELECT firebase_uid FROM usuario WHERE id = :u", u=sala.local.dueno_id)
        (ficha,) = await derechos.buscar_dueno(s, uid=uid)
        assert ficha.numero == Numero(Clase.dueno, sala.local.dueno_id)
        assert len(await derechos.buscar_dueno(s, slug=sala.local.slug)) == 2


async def test_dice_cuanto_hay_firmado_por_un_dueno(sala: Sala) -> None:
    async with sala.fabrica() as s:
        await ejecutar(
            s,
            "INSERT INTO marca_ciclo (restaurante_id, sesion_id, paso, autor, autor_usuario_id) "
            "VALUES (:r, :s, 'mesa_limpia', 'operador', :u)",
            r=sala.local.id,
            s=sala.visita.sesion_id,
            u=sala.local.dueno_id,
        )
        await s.commit()
        ficha = await derechos.ver(s, Numero(Clase.dueno, sala.local.dueno_id))
    assert isinstance(ficha, derechos.FichaDueno)
    assert ficha.hizo == {
        "comandas que atendió": 0,
        "comandas que sirvió": 1,
        "platillos que canceló": 0,
        "pasos de la mesa": 1,
    }


# --- Mientras se quita, el panel sigue abierto ------------------------------


async def test_si_deja_de_haber_otro_dueno_mientras_tanto_no_se_quita(sala: Sala) -> None:
    """Dos dueños que piden lo mismo a la vez dejarían un restaurante abierto sin nadie."""
    otro = await _tambien_lo_administra(sala)
    async with con_candado(
        sala, "SELECT 1 FROM restaurante WHERE id = :r FOR NO KEY UPDATE", r=sala.local.id
    ) as el_otro:
        async with corre(sala, _quita(Clase.dueno, sala.local.dueno_id)) as quita:
            await espera_a(sala, quita.c, el_otro)
            await ejecutar(
                el_otro.s,
                "UPDATE operador_restaurante SET activo = false WHERE usuario_id = :u",
                u=otro,
            )
            await el_otro.s.commit()
            with pytest.raises(Rechazo, match="sigue abierto"):
                await terminan(quita)
    assert donde_dice(await sala.foto(), "Dueña de prueba") == {"usuario.nombre_display"}


async def test_si_estrena_un_restaurante_mientras_tanto_no_se_quita(sala: Sala) -> None:
    """El que no estaba en la primera lectura no quedó tomado: se dice y se repite la línea."""
    await sala.hacer("UPDATE restaurante SET activo = false WHERE id = :r", r=sala.local.id)
    async with escena(sala.motor) as nuevo:
        async with con_candado(
            sala, "SELECT 1 FROM usuario WHERE id = :u FOR UPDATE", u=sala.local.dueno_id
        ) as el_panel:
            async with corre(sala, _quita(Clase.dueno, sala.local.dueno_id)) as quita:
                await espera_a(sala, quita.c, el_panel)
                await ejecutar(
                    el_panel.s,
                    "INSERT INTO operador_restaurante (usuario_id, restaurante_id, rol) "
                    "VALUES (:u, :r, 'propietario')",
                    u=sala.local.dueno_id,
                    r=nuevo.local.id,
                )
                await el_panel.s.commit()
                with pytest.raises(Rechazo, match="sus restaurantes cambiaron"):
                    await terminan(quita)
    assert donde_dice(await sala.foto(), "Dueña de prueba") == {"usuario.nombre_display"}


@pytest.mark.ac("AC-48.4", "AC-48.5")
async def test_repetir_a_un_dueno_en_una_copia_donde_su_restaurante_seguia_abierto(
    sala: Sala, url_bd: str, tmp_path: Path
) -> None:
    """La copia lo trajo de vuelta abierto. Dejarlo así, sin dueño, sería peor: se suspende primero
    (`deploy/README.md`) y entonces se quita lo mismo, con la misma constancia."""
    await _con_todo_lo_del_dueno(sala)
    constancia = str(Constancia(Numero(Clase.dueno, sala.local.dueno_id), date(2027, 1, 3)))
    antes = await sala.foto()
    r = await comando(tmp_path, url_bd, "repetir", constancia)
    assert (r.returncode, r.stdout) == (1, "")
    assert "es la única dueña o el único dueño de un restaurante que sigue abierto" in r.stderr
    assert await sala.foto() == antes
    await sala.hacer("UPDATE restaurante SET activo = false WHERE id = :r", r=sala.local.id)
    hecho = await _comando(tmp_path, url_bd, "repetir", constancia)
    assert hecho.startswith("Listo. Se quitó: nombre y cuenta (1), ")
    assert hecho.splitlines()[-1] == constancia
    despues = await sala.foto()
    assert donde_dice(despues, "Dueña de prueba", "ejemplo.test", "555 0100", "Falsa") == set()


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
        Clase.uso: sala.visita.miembro_id,
        Clase.personal: sala.local.persona_id,
        Clase.dueno: sala.local.dueno_id,
    }[clase]
    if clase is Clase.dueno:
        await sala.hacer("UPDATE restaurante SET activo = false WHERE id = :r", r=sala.local.id)
    async with sala.fabrica() as s:
        await pagar_y_liberar(s, sala.visita.sesion_id)
        await s.commit()
    async with sala.fabrica() as s:
        visto: list[tuple[str, UUID, bool]] = []
        for que, memoria in (("mesa", sesion.cache_estados), ("piso", avisos.memoria_piso)):
            monkeypatch.setattr(
                memoria, "invalidar", lambda i, que=que: visto.append((que, i, s.in_transaction()))
            )
        await derechos.quitar(s, Numero(clase, quien), hoy=datetime.now(UTC).date())
    piso = ("piso", sala.local.id, False)
    mesa = ("mesa", sala.visita.sesion_id, False)
    assert visto == ([mesa, piso] if clase in (Clase.comensal, Clase.uso) else [piso])
