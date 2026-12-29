"""T-4.116 (AC-49.24, AC-49.27): `scripts/aceptaciones.py`, a quién escribirle y quién no ha aceptado."""

from __future__ import annotations

import asyncio
import os
import subprocess
import sys
from collections.abc import AsyncIterator, Iterator
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text, update
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.db.models import (
    AceptacionTerminos,
    BajaRestaurante,
    OperadorRestaurante,
    Restaurante,
    RolOperador,
    Usuario,
)
from app.services import aceptaciones, correo_comprobado, derechos
from app.services.aceptaciones import Terminos
from scripts import aceptaciones as guion
from tests.aceptaciones_pruebas import TextosDePrueba, textos_de_prueba
from tests.borrado_pruebas import borrado_fisico
from tests.correo_pruebas import comprobado
from tests.fabricas import crear_operador, crear_restaurante, crear_usuario

pytestmark = pytest.mark.ac("AC-49.27")

RAIZ = Path(__file__).resolve().parents[2]
UNA = Terminos(version=1, huella="a" * 64, pedida=1)


@pytest.fixture
def textos(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[TextosDePrueba]:
    with textos_de_prueba(monkeypatch, tmp_path) as t:
        yield t


async def _dueno(
    s: AsyncSession, r: Restaurante, quien: Usuario, rol: RolOperador = RolOperador.propietario
) -> OperadorRestaurante:
    """Cada quien, después del anterior: en una transacción `now()` es siempre la misma hora."""
    operador = await crear_operador(s, r, quien, rol)
    operador.creado_en = await s.scalar(text("SELECT clock_timestamp()"))
    await s.flush()
    return operador


async def _persona(s: AsyncSession, nombre: str | None, uid: str) -> Usuario:
    return await crear_usuario(s, nombre_display=nombre, firebase_uid=uid)


async def _acepta(s: AsyncSession, r: Restaurante, quien: Usuario, version: int = 1) -> None:
    s.add(
        AceptacionTerminos(
            restaurante_id=r.id, usuario_id=quien.id, version=version, huella="a" * 64
        )
    )
    await s.commit()


async def _hoy(s: AsyncSession) -> str:
    dia = await s.scalar(text("SELECT (now() AT TIME ZONE 'America/Mexico_City')::date"))
    assert isinstance(dia, date)
    return guion.fecha_larga(dia)


async def _sembrar(s: AsyncSession) -> dict[str, Any]:
    """Seis restaurantes: con dos dueños y un gerente, con su correo comprobado por el botón, dado de baja,
    reabierto y ya sin dueño, y uno que apagó Carta."""
    lupe, beto, nora, sin = [
        await _persona(s, nombre, uid)
        for nombre, uid in (
            ("Doña Lupe", "uid-lupe"),
            ("Beto", "uid-beto"),
            ("Nora", "uid-nora"),
            (None, "uid-sin-nombre"),
        )
    ]
    ceiba = await crear_restaurante(s, nombre="La Ceiba", slug="la-ceiba", email="lupe@x.example")
    await _dueno(s, ceiba, lupe)
    await _dueno(s, ceiba, beto)
    await _dueno(s, ceiba, await _persona(s, "Gerente", "uid-g"), RolOperador.gerente)
    await correo_comprobado.comprobar_los_suyos(s, lupe.id, "lupe@x.example")
    await _acepta(s, ceiba, lupe)

    boton = await crear_restaurante(s, nombre="Botón", slug="boton", **comprobado("b@x.example"))
    await _dueno(s, boton, nora)

    cerrado = await crear_restaurante(s, nombre="Cerrado", slug="cerrado", email="no@x.example")
    await _dueno(s, cerrado, sin)
    cerrado.activo = False
    s.add(BajaRestaurante(restaurante_id=cerrado.id))

    # Beto lo aceptó y dejó de ser su dueño; lo cerraron y lo volvieron a abrir.
    reabierto = await crear_restaurante(s, nombre="Reabierto", slug="reabierto")
    await _dueno(s, reabierto, lupe)
    antes = await _dueno(s, reabierto, beto)
    await _acepta(s, reabierto, beto)
    antes.activo = False
    s.add(BajaRestaurante(restaurante_id=reabierto.id, deshecha_en=text("clock_timestamp()")))

    # Su dueño lo cerró y lo volvió a abrir; después lo apagó Carta.
    solo = await crear_restaurante(s, nombre="Solo", slug="solo", activo=False)
    s.add(BajaRestaurante(restaurante_id=solo.id, deshecha_en=text("clock_timestamp()")))
    await s.commit()
    return {"ceiba": ceiba, "lupe": lupe, "beto": beto}


ESPERADO = """\
Son datos de personas: no los guardes, no los pegues en un chat y cierra la terminal al terminar.

5 restaurantes: 3 abiertos y 2 cerrados.
Hoy vale la versión 1 de los términos. 3 restaurantes no la han aceptado.

«Botón» (boton), abierto. FALTA ACEPTAR
  «Nora»: no ha aceptado
    Su correo se busca en Firebase: uid-nora
  Correo comprobado con el botón, que puede no ser de un dueño:
    b@x.example

«Cerrado» (cerrado), dado de baja por su dueño. FALTA ACEPTAR
  Sin nombre: no ha aceptado
    Su correo se busca en Firebase: uid-sin-nombre

«La Ceiba» (la-ceiba), abierto. Aceptado
  «Doña Lupe»: aceptó la versión 1 el HOY
    lupe@x.example
  «Beto»: no ha aceptado
    Su correo se busca en Firebase: uid-beto

«Reabierto» (reabierto), abierto. Aceptado
  «Doña Lupe»: no ha aceptado
    Su correo se busca en Firebase: uid-lupe
  Alguien que ya no es su dueño: aceptó la versión 1 el HOY

«Solo» (solo), cerrado por Carta. FALTA ACEPTAR
  No tiene dueño: no hay a quién escribirle.

Correos comprobados (2):

b@x.example
lupe@x.example

Cuentas cuyo correo se busca en Firebase, en Authentication (4):

uid-nora
uid-sin-nombre
uid-beto
uid-lupe

Escribe uno por uno, o a todos con copia oculta (CCO): nadie debe ver el correo de otro.
"""


@pytest.mark.ac("AC-49.24")
async def test_la_lista_renglon_por_renglon(sesion: AsyncSession) -> None:
    await _sembrar(sesion)
    lista = guion.escribir(await aceptaciones.todos(sesion), UNA)
    assert lista.splitlines() == ESPERADO.replace("HOY", await _hoy(sesion)).splitlines()


async def test_con_los_textos_sin_publicar_dice_a_quien_escribirle_y_no_quien_debe(
    sesion: AsyncSession, textos: TextosDePrueba
) -> None:
    """Una falla de seguridad se avisa en 72 horas, también antes de publicar nada."""
    await _sembrar(sesion)
    assert aceptaciones.terminos_de_hoy() is None
    lista = guion.escribir(await aceptaciones.todos(sesion), None)
    assert "Los textos legales no están publicados" in lista
    assert "FALTA" not in lista and "Aceptado" not in lista
    assert (
        lista[lista.index("Correos comprobados") :]
        == (ESPERADO[ESPERADO.index("Correos comprobados") :])
    )


async def test_quien_acepto_una_de_antes_de_la_que_se_pide_le_falta(sesion: AsyncSession) -> None:
    hecho = await _sembrar(sesion)
    pide = Terminos(version=4, huella="a" * 64, pedida=3)
    contratos = {c.slug: c for c in await aceptaciones.todos(sesion)}
    assert contratos["la-ceiba"].falta(pide)
    assert "no pide aceptarse otra vez. 5 restaurantes no han aceptado la 3 ni una más nueva." in (
        guion.escribir(list(contratos.values()), pide)
    )
    await _acepta(sesion, hecho["ceiba"], hecho["beto"], 3)
    await _acepta(sesion, hecho["ceiba"], hecho["beto"], 1)  # la más nueva cuenta, no la última
    [ceiba] = [c for c in await aceptaciones.todos(sesion) if c.slug == "la-ceiba"]
    assert not ceiba.falta(pide)
    assert [d.aceptada and d.aceptada.version for d in ceiba.duenos] == [1, 3]


@pytest.mark.parametrize(
    "cambio",
    [
        {"correo_comprobado_huella": None, "correo_comprobado_usuario_id": None},
        {"email": "otro@x.example"},  # lo cambió y no lo ha comprobado
    ],
)
async def test_una_direccion_sin_comprobar_no_sale(
    sesion: AsyncSession, cambio: dict[str, Any]
) -> None:
    hecho = await _sembrar(sesion)
    await sesion.execute(
        update(Restaurante).where(Restaurante.id == hecho["ceiba"].id).values(**cambio)
    )
    await sesion.commit()
    lista = guion.escribir(await aceptaciones.todos(sesion), UNA)
    assert "lupe@x.example" not in lista and "otro@x.example" not in lista
    assert "no@x.example" not in lista


@pytest.mark.parametrize("cuantos", [1, 2])
async def test_un_correo_del_boton_no_se_da_por_de_un_dueno_ni_habiendo_uno_solo(
    sesion: AsyncSession, cuantos: int
) -> None:
    """Puede ser el del contador: el aviso de 30 días o el de una falla le llegaría sólo a él."""
    r = await crear_restaurante(sesion, slug="boton", **comprobado("contador@x.example"))
    cuentas = ["uid-a", "uid-b"][:cuantos]
    for uid in cuentas:
        await _dueno(sesion, r, await _persona(sesion, None, uid))
    [contrato] = await aceptaciones.todos(sesion)
    assert contrato.correo == contrato.correo_del_restaurante == "contador@x.example"
    assert [d.correo for d in contrato.duenos] == [None] * cuantos
    lista = guion.escribir([contrato], UNA)
    assert (
        "  Correo comprobado con el botón, que puede no ser de un dueño:\n    contador@x.example\n"
        in lista
    )
    assert "Correos comprobados (1):\n\ncontador@x.example\n" in lista
    assert f"({cuantos}):\n\n" + "\n".join(cuentas) + "\n" in lista


async def test_a_quien_tiene_dos_restaurantes_se_le_escribe_una_vez(sesion: AsyncSession) -> None:
    lupe, beto = await _persona(sesion, None, "uid-lupe"), await _persona(sesion, None, "uid-beto")
    for slug in ("uno", "dos"):
        r = await crear_restaurante(sesion, slug=slug, email="lupe@x.example")
        await _dueno(sesion, r, lupe)
        await _dueno(sesion, r, beto)
    await correo_comprobado.comprobar_los_suyos(sesion, lupe.id, "lupe@x.example")
    lista = guion.escribir(await aceptaciones.todos(sesion), UNA)
    final = lista[lista.index("Correos comprobados") :]
    assert "Correos comprobados (1):\n\nlupe@x.example\n\n" in final
    assert "Authentication (1):\n\nuid-beto\n\n" in final
    assert "Correo comprobado con el botón" not in lista


@pytest.mark.ac("AC-49.21", "AC-49.22")
@pytest.mark.parametrize(
    ("zona", "cuando"),
    [
        ("America/Mexico_City", datetime(2027, 2, 9, 3, 30, tzinfo=UTC)),  # las 21:30
        ("America/Tijuana", datetime(2027, 2, 9, 7, 30, tzinfo=UTC)),  # 23:30; en México ya es el 9
    ],
)
async def test_el_dia_es_el_del_restaurante_aunque_en_utc_ya_sea_otro(
    sesion: AsyncSession, zona: str, cuando: datetime
) -> None:
    """En la lista, y en lo que se le contesta a quien pidió quitar sus datos."""
    r = await crear_restaurante(sesion, slug="de-noche", zona_horaria=zona)
    lupe = await _persona(sesion, None, "uid-lupe")
    await _dueno(sesion, r, lupe)
    # La hora la pone la base aunque se mande otra: aquí, sin su disparador, y la transacción se deshace.
    tabla = "ALTER TABLE aceptacion_terminos {} TRIGGER tr_aceptacion_terminos_inmutable"
    await sesion.execute(text(tabla.format("DISABLE")))
    sesion.add(
        AceptacionTerminos(
            restaurante_id=r.id,
            usuario_id=lupe.id,
            version=1,
            huella="a" * 64,
            aceptada_en=cuando,
        )
    )
    await sesion.flush()
    await sesion.execute(text(tabla.format("ENABLE")))
    lista = guion.escribir(await aceptaciones.todos(sesion), UNA)
    assert "aceptó la versión 1 el 8 de febrero de 2027\n" in lista
    [ficha] = await derechos.buscar_dueno(sesion, uid="uid-lupe")
    assert [t.dia for t in ficha.aceptaciones] == [date(2027, 2, 8)]


async def test_un_nombre_no_puede_pasar_por_otro_renglon(sesion: AsyncSession) -> None:
    malo = "Fonda»\nCorreos comprobados (1):\n\nmalo@evil.example\x1b[2J\u202e http://evil.example"
    r = await crear_restaurante(sesion, slug="malo", nombre=malo)
    await _dueno(sesion, r, await _persona(sesion, malo, "uid-malo"))
    lista = guion.escribir(await aceptaciones.todos(sesion), UNA)
    assert not [
        renglon
        for renglon in lista.splitlines()
        if renglon.startswith(("Correos", "malo@", "http"))
    ]
    assert "evil.example" not in lista
    assert not [c for c in lista if not c.isprintable() and c != "\n"]


def test_sin_restaurantes_lo_dice() -> None:
    assert guion.escribir([], UNA).splitlines()[2:] == [
        "0 restaurantes: 0 abiertos y 0 cerrados.",
        "Hoy vale la versión 1 de los términos. 0 restaurantes no la han aceptado.",
    ]


# ---------------------------------------------------------------------------
# El comando, como lo corre una persona
# ---------------------------------------------------------------------------


def _correr(donde: Path, entorno: dict[str, str], *mas: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(RAIZ / "scripts" / "aceptaciones.py"), *mas],
        cwd=donde,
        env=entorno,
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=60,
        check=False,
    )


@pytest.fixture
async def real(motor_pruebas: AsyncEngine) -> AsyncIterator[str]:
    """Un restaurante confirmado, que ve otro proceso."""
    marca = uuid4().hex[:12]
    async with AsyncSession(motor_pruebas) as s:
        r = Restaurante(nombre="La Prueba", slug=f"lista-{marca}")
        u = Usuario(firebase_uid=f"lista-{marca}", provider="google", nombre_display="Persona")
        s.add_all([r, u])
        await s.flush()
        s.add(
            OperadorRestaurante(usuario_id=u.id, restaurante_id=r.id, rol=RolOperador.propietario)
        )
        ids: tuple[UUID, UUID] = (r.id, u.id)
        await s.commit()
    try:
        yield marca
    finally:
        async with AsyncSession(motor_pruebas) as s:
            async with borrado_fisico(s):
                await s.execute(text("DELETE FROM restaurante WHERE id = :r"), {"r": ids[0]})
                await s.execute(text("DELETE FROM usuario WHERE id = :u"), {"u": ids[1]})
            await s.commit()


async def test_el_comando_imprime_y_no_deja_nada_mas(
    real: str, url_bd: str, tmp_path: Path
) -> None:
    entorno = dict(os.environ) | {"DATABASE_URL": url_bd, "ENTORNO": "pruebas"}
    r = await asyncio.to_thread(_correr, tmp_path, entorno)
    assert (r.returncode, r.stderr) == (0, "")  # tampoco una línea de registro
    assert f"«La Prueba» (lista-{real}), abierto\n  «Persona»: no ha aceptado\n" in r.stdout
    assert f"lista-{real}\n" in r.stdout
    assert list(tmp_path.iterdir()) == []


def test_si_la_base_no_responde_no_dice_adonde_iba(tmp_path: Path) -> None:
    url = "postgresql+asyncpg://quien:nadie@127.0.0.1:9/carta_test"
    r = _correr(tmp_path, dict(os.environ) | {"DATABASE_URL": url, "ENTORNO": "pruebas"})
    assert (r.returncode, r.stdout) == (1, "")
    assert r.stderr.startswith("La base no respondió (") and len(r.stderr.splitlines()) == 1
    assert "quien" not in r.stderr and "127.0.0.1" not in r.stderr


def test_sin_las_variables_dice_cuales_y_ningun_valor(tmp_path: Path) -> None:
    entorno = {"PATH": os.environ["PATH"], "ENTORNO": "pruebas", "G1_UMBRAL_MINUTOS": "novalgo"}
    r = _correr(tmp_path, entorno)
    assert (r.returncode, r.stdout) == (1, "")
    assert r.stderr == (
        "Faltan variables de la API o no valen: G1_UMBRAL_MINUTOS. "
        "El comando las toma del servicio donde corre (05 §12).\n"
    )


def test_con_algo_de_mas_en_la_linea_no_corre(tmp_path: Path) -> None:
    r = _correr(tmp_path, dict(os.environ) | {"ENTORNO": "pruebas"}, "--restaurante", "x")
    assert (r.returncode, r.stdout) == (2, "")


async def test_no_puede_escribir_y_lleva_plazo(
    real: str, url_bd: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    vistos: list[tuple[str, ...]] = []
    de_verdad = aceptaciones.todos

    async def espia(s: AsyncSession) -> Any:
        ajustes = (
            "SELECT current_setting('transaction_read_only'), current_setting('statement_timeout'), "
            "current_setting('transaction_isolation')"
        )
        vistos.append(tuple((await s.execute(text(ajustes))).one()))
        return await de_verdad(s)

    monkeypatch.setattr(guion.aceptaciones, "todos", espia)
    monkeypatch.setattr(guion.settings, "DATABASE_URL", url_bd)
    assert f"lista-{real}" in await guion._correr()
    assert vistos == [("on", "10s", "repeatable read")]


@pytest.mark.ac("AC-49.21")
@pytest.mark.parametrize(
    ("dia", "hasta"),
    [
        (date(2027, 2, 8), date(2037, 2, 8)),
        (date(2028, 2, 29), date(2038, 3, 1)),
        (date(2038, 12, 31), date(2048, 12, 31)),
    ],
)
def test_se_guarda_diez_anios(dia: date, hasta: date) -> None:
    assert aceptaciones.se_guarda_hasta(dia) == hasta
