"""T-4.108: `scripts/derechos.py` sin base: qué contesta a una línea mal escrita, qué dice de un fallo y
que nada de lo que enseña sale por otro lado. Con la base, `tests/integration/test_derechos_*.py`."""

from __future__ import annotations

import io
import logging
import os
import re
import shlex
import signal
import subprocess
import sys
import unicodedata
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import replace
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest

from app.core import textos_legales
from app.services import derechos
from app.services.derechos import (
    Aparato,
    Aparatos,
    Clase,
    Constancia,
    FichaComensal,
    FichaDueno,
    FichaPersonal,
    LoQuePidio,
    Numero,
    Quitado,
    Rechazo,
    SuRestaurante,
    TerminosAceptados,
)
from scripts import derechos as guion

RAIZ = Path(__file__).resolve().parents[2]
ANA = Numero(Clase.comensal, UUID("3f1c0a52-6f0e-4b8e-9d57-0c2f5a1b7e44"))
HOY = datetime(2026, 1, 3, 20, tzinfo=UTC)
FICHA = FichaComensal(
    numero=ANA,
    apodo="Anastasia",
    mesa=7,
    zona_horaria="America/Mexico_City",
    llego=HOY,
    se_fue=HOY,
    via="qr",
    minutos_menu=6,
    pidio=(LoQuePidio(HOY, 1, "Mole negro", 38_500, "soy alérgica", False, HOY),),
    cuenta_centavos=38_500,
    propina_centavos=None,
    cerrada_en=HOY,
    aviso_en=None,
    pagada_en=HOY,
    llamadas=0,
    entradas=0,
    veces={"menu": 1, "platillo": 1, "busqueda": 0, "filtro": 0},
    navegadores=(),
    eventos=0,
    impedimentos=(),
    se_le_sigue_guardando=False,
)
MARISOL = Numero(Clase.personal, ANA.id)
BUSCAR = ("buscar", "--restaurante", "la-ceiba", "--dia", "2027-01-03", "--mesa", "7")


@pytest.mark.parametrize(
    ("linea", "dice"),
    [
        ((), "Falta ORDEN."),
        (
            ("borrar",),
            "Después de «derechos.py» va buscar, buscar-personal, buscar-dueno, quitar, corregir o",
        ),
        (("buscar", "--restaurante", "la-ceiba"), "Falta --dia y --mesa."),
        ((*BUSCAR[:4], "3/1/2027", *BUSCAR[5:]), "--dia: el día se escribe año-mes-día"),
        ((*BUSCAR[:4], "2027-02-30", *BUSCAR[5:]), "--dia: el día se escribe año-mes-día"),
        ((*BUSCAR[:6], "siete"), "--mesa: es el número de la mesa, como 7"),
        ((*BUSCAR[:6], "0"), "--mesa: es el número de la mesa, como 7"),
        ((*BUSCAR, "--hora", "9pm"), "--hora: la hora va de 0:00 a 23:59, como 21:00"),
        ((*BUSCAR, "--hora", "24:00"), "--hora: la hora va de 0:00 a 23:59, como 21:00"),
        ((*BUSCAR, "--hora"), "A --hora le falta su valor."),
        (
            (*BUSCAR, "--apodo", "Ana", "María"),
            "Sobra «María». Un apodo o un nombre con espacios va",
        ),
        (("buscar-dueno",), "Falta --restaurante o --uid."),
        (
            ("buscar-dueno", "--restaurante", "la-ceiba", "--uid", "x"),
            "Se busca de una forma a la vez: deja una sola opción.",
        ),
        (("quitar",), "Falta NUMERO."),
        (("quitar", str(ANA), str(ANA)), "Se quita a una persona a la vez: deja un solo número."),
        (("quitar", str(ANA), "--confirmo", "quitar"), "Para confirmar se escribe QUITAR, en"),
        (("quitar", str(ANA), "--confirmo"), "A --confirmo le falta su valor."),
        (("quitar", str(ANA), "--confirm", "QUITAR"), "Sobra «--confirm QUITAR»."),
        *(
            (("quitar", quien, "--de-todos-modos"), "Sobra «--de-todos-modos».")
            for quien in (str(ANA), str(MARISOL))
        ),
        (("corregir",), "Falta NUMERO."),
        (
            ("corregir", str(ANA), "Anita"),
            "Se corrige a una persona a la vez: deja un solo número. El apodo no va en la línea",
        ),
        (("corregir", str(ANA), "--apodo", "Anita"), "Sobra «--apodo Anita»."),
        (("corregir", str(ANA), "--confirmo", "QUITAR"), "Para confirmar se escribe CORREGIR, en"),
        (("quitar", str(ANA), "--confirmo", "CORREGIR"), "Para confirmar se escribe QUITAR, en"),
        (("repetir", "a", "b"), "Se repite una constancia a la vez: deja una sola."),
        (("quitar", str(MARISOL), "--aparato"), "A --aparato le falta su valor."),
        *(
            (
                ("quitar", str(MARISOL), "--aparato", malo),
                "--aparato: se copia entero de la ficha, como aparato-3f1c0a52",
            )
            for malo in (
                "Caja",
                "aparato-3f1c0a5",
                "3f1c0a52",
                "aparato-3f1c0a52-",
                "aparato-٣f1c0a52",
            )
        ),
        *(
            (
                ("quitar", f"{clase}-{ANA.id}", "--aparato", "aparato-3f1c0a52"),
                "Quien comió no tiene aparatos: deja la línea sin --aparato.",
            )
            for clase in ("comensal", "uso")
        ),
        (
            ("repetir", str(Constancia(ANA, date(2027, 1, 3))), "--aparato", "aparato-3f1c0a52"),
            "Quien comió no tiene aparatos: deja la línea sin --aparato.",
        ),
        (("corregir", str(ANA), "--aparato", "aparato-3f1c0a52"), "Sobra «--aparato"),
    ],
)
def test_una_linea_mal_escrita_dice_que_cambiar_y_no_hace_nada(
    linea: tuple[str, ...],
    dice: str,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(guion, "_base", _nadie_la_abre)
    assert guion.main(linea) == 2
    salida = capsys.readouterr()
    assert salida.out == ""
    assert salida.err.startswith(dice) and salida.err.endswith("\nNo se cambió nada.\n")


def _nadie_la_abre(**_: object) -> Any:
    raise AssertionError("no debía llegar a la base")


@pytest.mark.parametrize(
    "numero",
    ["Ana", "comensal-", "comensal-3f1c", str(ANA)[:-1], f"cocinero-{ANA.id}", str(ANA.id)],
)
def test_un_numero_incompleto_no_llega_a_la_base(
    numero: str, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(guion, "_base", _nadie_la_abre)
    assert guion.main(("quitar", numero, "--confirmo", "QUITAR")) == 1
    assert capsys.readouterr().err.startswith("Ese número no está completo.")


@pytest.mark.ac("AC-48.4")
def test_la_constancia_va_y_vuelve_y_no_dice_quien_es() -> None:
    c = Constancia(ANA, date(2026, 1, 10))
    assert str(c).startswith(f"constancia-{ANA}-20260110-")
    assert Constancia.leer(f"  {str(c).upper()}\n") == c
    # Un renglón mal copiado se nota: una letra, el día o de quién era la suma.
    otra = Numero(Clase.comensal, UUID("3f1c0a52-6f0e-4b8e-9d57-0c2f5a1b7e45"))
    for mala in (
        str(c)[:-1],
        str(c).replace("20260110", "20260111"),
        str(c).replace(str(ANA), str(otra)),
        str(c).replace("comensal", "personal"),
        str(ANA),
    ):
        with pytest.raises(Rechazo, match="no está completa"):
            Constancia.leer(mala)


@pytest.mark.parametrize("cuando", ["al enseñar", "antes de quitar", "al quitar"])
@pytest.mark.parametrize("fallo", [ValueError, KeyboardInterrupt])
def test_un_fallo_cualquiera_dice_su_tipo_y_nunca_lo_que_traia(
    fallo: type[BaseException],
    cuando: str,
    capsys: pytest.CaptureFixture[str],
    caplog: pytest.LogCaptureFixture,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    @asynccontextmanager
    async def base(**_: object) -> AsyncIterator[None]:
        yield None

    async def ver(*_: object) -> FichaComensal:
        return FICHA

    async def rota(*_: object, **__: object) -> None:
        raise fallo(f"{FICHA.apodo}: {FICHA.pidio[0].nota}")

    monkeypatch.setattr(guion, "_base", base)
    quita = cuando == "al quitar"
    monkeypatch.setattr(derechos, "ver", ver if quita else rota)
    monkeypatch.setattr(derechos, "quitar", rota)
    caplog.set_level(logging.DEBUG)
    confirmo = () if cuando == "al enseñar" else ("--confirmo", "QUITAR")
    linea = ("quitar", str(ANA), *confirmo)
    assert guion.main(linea) == 1
    salida = capsys.readouterr()
    assert salida.out == ""
    assert salida.err.splitlines() == [
        f"No se pudo terminar ({fallo.__name__}).",
        "Quizá sí se quitó: corre otra vez la misma línea. Repetirla no quita nada de más."
        if quita
        else "No se cambió nada. Espera unos minutos y corre otra vez la misma línea.",
    ]
    assert "Anastasia" not in caplog.text and "alérgica" not in caplog.text


CONSTANCIA = Constancia(ANA, date(2027, 1, 3))


@pytest.mark.ac("AC-48.14")
@pytest.mark.parametrize(
    ("llega", "dice"),
    [
        (
            b"",
            "No llegó nada. El apodo no se pone en la línea: si lo escribiste, avisa a la maestra.",
        ),
        (b"Jos\xe9\n", "Una letra no llegó bien: no se sabe qué apodo es. Avisa a la maestra."),
    ],
)
def test_un_apodo_que_no_llega_entero_no_corrige_nada(
    llega: bytes,
    dice: str,
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(guion, "_base", _nadie_la_abre)
    monkeypatch.setattr(sys, "stdin", io.TextIOWrapper(io.BytesIO(llega), "utf-8"))
    assert guion.main(("corregir", str(ANA), "--confirmo", "CORREGIR")) == 2
    salida = capsys.readouterr()
    assert (salida.out, salida.err) == ("", f"Apodo nuevo: {dice}\nNo se cambió nada.\n")


@pytest.mark.ac("AC-48.14")
def test_si_corregir_falla_a_la_mitad_dice_que_quiza_si(
    capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    async def ver(*_: object) -> FichaComensal:
        return FICHA

    async def rota(*_: object) -> None:
        raise OSError

    monkeypatch.setattr(guion, "_base", _la_que_se_pide([]))
    monkeypatch.setattr(guion, "_preguntar", lambda *_: "Anita")
    monkeypatch.setattr(derechos, "ver", ver)
    monkeypatch.setattr(derechos, "corregir", rota)
    assert guion.main(("corregir", str(ANA), "--confirmo", "CORREGIR")) == 1
    dicho = capsys.readouterr().err
    assert "Quizá sí se corrigió: corre otra vez la misma línea." in dicho
    assert "Anita" not in dicho and "Anastasia" not in dicho


SIN_BASE = {
    "ENTORNO": "pruebas",
    "DATABASE_URL": "postgresql+asyncpg://nadie:" + "nada@127.0.0.1:1/nada",
}


@pytest.mark.parametrize(
    "linea",
    [
        ("corregir", str(ANA), "--confirmo", "CORREGIR"),
        ("quitar", str(ANA), "--confirmo", "QUITAR"),
        ("repetir", str(CONSTANCIA)),
    ],
    ids=lambda linea: linea[0],
)
def test_si_no_hubo_conexion_no_dice_que_quiza_si(linea: tuple[str, ...]) -> None:
    r = subprocess.run(
        [sys.executable, str(RAIZ / "scripts" / "derechos.py"), *linea],
        env=dict(os.environ) | SIN_BASE,
        input="Anita\n",
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert (r.returncode, r.stdout) == (1, "")
    assert r.stderr.splitlines()[-1] == (
        "No se cambió nada. Espera unos minutos y corre otra vez la misma línea."
    )
    assert "Quizá" not in r.stderr


@pytest.mark.ac("AC-48.14")
def test_con_ctrl_c_en_la_pregunta_termina_y_no_cambio_nada() -> None:
    """`asyncio` se queda con el primer Ctrl-C y la pregunta seguía esperando."""
    with subprocess.Popen(
        [
            sys.executable,
            str(RAIZ / "scripts" / "derechos.py"),
            *("corregir", str(ANA), "--confirmo", "CORREGIR"),
        ],
        env=dict(os.environ) | SIN_BASE,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    ) as p:
        assert p.stderr is not None and p.stdout is not None
        pregunta = "Apodo nuevo: "
        assert p.stderr.read(len(pregunta)).decode() == pregunta
        p.send_signal(signal.SIGINT)
        try:
            assert p.wait(15) == 1
        finally:
            p.kill()
        assert p.stdout.read() == b""
        assert p.stderr.read().decode().splitlines() == [
            "No se pudo terminar (KeyboardInterrupt).",
            "No se cambió nada. Espera unos minutos y corre otra vez la misma línea.",
        ]


@pytest.mark.ac("AC-48.4")
def test_si_repetir_falla_a_la_mitad_dice_que_quiza_si(
    capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """No lleva `--confirmo`, y aun así escribe: «no se cambió nada» sería mentira."""

    async def rota(*_: object, **__: object) -> None:
        raise OSError

    monkeypatch.setattr(guion, "_base", _la_que_se_pide([]))
    monkeypatch.setattr(derechos, "repetir", rota)
    assert guion.main(("repetir", str(CONSTANCIA))) == 1
    assert "Quizá sí se quitó: corre otra vez la misma línea." in capsys.readouterr().err


def _la_que_se_pide(pedidas: list[bool]) -> Any:
    @asynccontextmanager
    async def base(*, escribe: bool) -> AsyncIterator[None]:
        pedidas.append(escribe)
        yield None

    return base


@pytest.mark.ac("AC-48.1", "AC-48.2")
@pytest.mark.parametrize(
    ("linea", "escribe"),
    [
        ((*BUSCAR, "--apodo", "Ana"), False),
        (("buscar-personal", "--restaurante", "la-ceiba", "--nombre", "Marisol"), False),
        (("buscar-dueno", "--restaurante", "la-ceiba"), False),
        (("quitar", str(ANA)), False),
        (("quitar", str(ANA), "--confirmo", "QUITAR"), True),
        (("repetir", str(CONSTANCIA)), True),
        (("corregir", str(ANA)), False),
        (("corregir", str(ANA), "--confirmo", "CORREGIR"), True),
    ],
)
def test_solo_lo_que_quita_abre_una_conexion_que_escribe(
    linea: tuple[str, ...], escribe: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Que enseñar no cambie nada no depende de que nadie se equivoque en el servicio: la base se
    niega."""
    pedidas: list[bool] = []

    async def ver(*_: object, **__: object) -> FichaComensal:
        return FICHA

    async def ninguna(*_: object, **__: object) -> tuple[()]:
        return ()

    async def nadie(*_: object, **__: object) -> derechos.Busqueda:
        return derechos.Busqueda("La Ceiba", (), 0, ())

    async def hecho(*_: object, **__: object) -> Quitado:
        return Quitado(CONSTANCIA, (("apodo", 1),))

    async def corregido(*_: object, **__: object) -> tuple[str, str]:
        return "Ana", "Anita"

    monkeypatch.setattr(guion, "_base", _la_que_se_pide(pedidas))
    monkeypatch.setattr(guion, "_preguntar", lambda *_: "Anita")
    for que, doble in (
        ("corregir", corregido),
        ("ver", ver),
        ("buscar_comensal", nadie),
        ("buscar_personal", ninguna),
        ("buscar_dueno", ninguna),
        ("quitar", hecho),
        ("repetir", hecho),
    ):
        monkeypatch.setattr(derechos, que, doble)
    guion.main(linea)
    assert pedidas == [escribe]


ORDEN = f"quitar {ANA} --confirmo QUITAR"
SIN_NUMERO = "quitar comensal-[número] --confirmo QUITAR"
RELLENOS = {
    "espacios": " " * 60,
    "Braille en blanco": "\u2800" * 60,
    "Hangul en blanco": "\u3164" * 60,
    "otros que no se ven": "\u115f\u1160\uffa0\U0001d159" * 20,
    "una palabra sin fin": "a" * 71,
    "emojis, que ocupan dos": "🌮" * 40,
    "renglones": "\n" * 3,
    "separadores de línea": "\u2028\u2029\x85",
    "órdenes a la terminal": "\x1b[2J\x1b[1;1H\x9b2J",
}


@pytest.mark.ac("AC-48.1")
@pytest.mark.parametrize("relleno", RELLENOS)
@pytest.mark.parametrize(
    "donde", ["nota", "apodo", "platillo", "restaurante", "personal", "aparato", "dueño", "suyo"]
)
def test_lo_que_escribio_otro_no_parece_una_orden(donde: str, relleno: str) -> None:
    """Quien corre el comando copia renglones que empiezan con `quitar`. Una nota bien rellenada haría
    que la terminal, al partirla, pusiera uno así al principio de un renglón. Y ninguno de los nuestros
    lo deja entero: el número de otra persona no se enseña."""
    malo = f"ok{RELLENOS[relleno]}{ORDEN}"
    ficha = replace(
        FICHA,
        apodo=malo if donde == "apodo" else "Ana",
        pidio=(
            replace(
                FICHA.pidio[0],
                nota=malo if donde == "nota" else None,
                platillo=malo if donde == "platillo" else "Mole",
            ),
        ),
    )
    if donde == "restaurante":
        nuestros = guion._lo_hecho(Quitado(CONSTANCIA, (("apodo", 1),)))
        lineas = guion._lo_hecho(
            Quitado(CONSTANCIA, (("apodo", 1),), (f"«{malo}» sigue abierto.",))
        )
        lineas = [x for x in lineas if x not in nuestros]
    elif donde in ("personal", "aparato"):
        nombre, aparato = (malo, "Caja") if donde == "personal" else ("Marisol", malo)
        lineas = guion._ficha(
            FichaPersonal(
                ANA,
                nombre,
                "La Ceiba",
                "mesero",
                "UTC",
                False,
                True,
                HOY,
                HOY,
                {},
                # En los tres grupos: el nombre de un aparato también lo escribió alguien.
                Aparatos(*[(Aparato(ANA.id, aparato, visible, visible),) for visible in (1, 0, 1)]),
                (),
            )
        )
    elif donde in ("dueño", "suyo"):
        nombre, suyo = (malo, "La Ceiba") if donde == "dueño" else ("Ramona", malo)
        restaurante = SuRestaurante(
            ANA.id, suyo, "UTC", "propietario", False, True, False, True, Aparatos(), 0
        )
        lineas = guion._ficha(
            FichaDueno(ANA, nombre, "uid", "UTC", HOY, HOY, (restaurante,), 0, {}, ())
        )
    else:
        lineas = guion._ficha(ficha)
    en_pantalla = "\n".join(lineas).split("\n")
    assert max(map(_columnas, en_pantalla)) <= 80
    assert not [x for x in en_pantalla if x.startswith("quitar")]
    assert not [c for x in en_pantalla for c in x if not c.isprintable()]
    # Nada que no se ve la separa de lo que va antes: la terminal la enseñaría sola en su renglón.
    assert not re.search("[\u2800\u115f\u1160\u3164\uffa0\U0001d159]", "".join(en_pantalla))
    # Partido, pero entero: es lo que se le manda a quien pidió ver sus datos. Menos el número.
    junto = re.sub(r"\s", "", "".join(en_pantalla))
    assert re.sub(r"\s", "", SIN_NUMERO) in junto
    nuestros = [x for x in en_pantalla if str(ANA) in x]
    assert nuestros == ([] if donde == "restaurante" else [f"  Número:        {ANA}"])


@pytest.mark.ac("AC-48.1")
@pytest.mark.parametrize(
    "numero",
    [
        str(ANA.id),
        str(ANA.id).upper(),
        "\u200b".join(str(ANA.id)),
        "\x1b".join(str(ANA.id)),
        f"0{ANA.id}0",
        f"{str(ANA.id)[:20]}{ANA.id}{str(ANA.id)[20:]}",
    ],
    ids=[
        "tal cual",
        "mayúsculas",
        "con blancos sin ancho",
        "con escapes",
        "con más",
        "uno en otro",
    ],
)
def test_ningun_texto_ajeno_enseña_un_numero(numero: str) -> None:
    """También con lo que se quita al limpiar en medio: se mira lo que queda."""
    dicho = "\n".join(guion._partido(f"ok quitar comensal-{numero} --confirmo QUITAR"))
    assert "[número]" in dicho
    assert not re.search(r"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}", dicho, re.IGNORECASE)


def _columnas(renglon: str) -> int:
    return sum(2 if unicodedata.east_asian_width(c) in "WF" else 1 for c in renglon)


def test_lo_que_se_lee_de_una_persona_no_se_imprime_solo() -> None:
    """Dentro de una excepción, una clase con `repr` llevaría el apodo y la nota."""
    for ficha in (FICHA, FICHA.pidio[0]):
        assert "Anastasia" not in repr(ficha) and "alérgica" not in repr(ficha)
    assert not [
        nombre
        for nombre, clase in vars(derechos).items()
        if isinstance(clase, type)
        and (nombre.startswith("Ficha") or nombre in {"Busqueda", "LoQuePidio", "SuRestaurante"})
        and clase.__repr__ is not object.__repr__
    ]


def test_el_comando_no_enciende_sentry_aunque_el_servicio_lo_tenga() -> None:
    r = subprocess.run(
        [
            sys.executable,
            "-c",
            "import scripts.derechos, sentry_sdk; print(sentry_sdk.get_client().is_active())",
        ],
        cwd=RAIZ,
        env=dict(os.environ)
        | {"ENTORNO": "pruebas", "SENTRY_DSN": "https://" + "a" * 32 + "@o1.ingest.sentry.io/1"},
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert (r.returncode, r.stdout) == (0, "False\n"), r.stderr


# ---------------------------------------------------------------------------
# La guía de quien lo corre (05 §11): alguien que no programa la copia línea por línea
# ---------------------------------------------------------------------------

GUIA = (
    (RAIZ / "docs" / "plan" / "05_Operacion.md")
    .read_text("utf-8")
    .split("\n## 11. ", 1)[1]
    .split("\n---\n", 1)[0]
)


def test_toda_linea_que_la_guia_manda_copiar_se_entiende() -> None:
    en_bloques = "\n".join(re.findall(r"```\w+\n(.*?)```", GUIA, re.S))
    ordenes = re.findall(
        r"^\s*(?:railway ssh .*?derechos\.py )?((?:buscar|quitar|corregir|repetir)\S* .+)$",
        en_bloques,
        re.M,
    )
    assert len(ordenes) == 7
    leidas = [guion.lector().parse_args(shlex.split(o)) for o in ordenes]
    assert [a.orden for a in leidas] == [
        "buscar",
        "buscar",
        "corregir",
        "buscar-personal",
        "quitar",
        "buscar-dueno",
        "repetir",
    ]
    # La del ejemplo va cortada: una entera parecería de alguien (`test_despliegue.py` no deja un UUID).
    assert leidas[2].numero == ["comensal-…"]
    assert leidas[4].aparato == ["aparato-3f1c0a52"]
    ejemplo = leidas[-1].constancia[0]
    assert ejemplo.endswith("…")
    assert str(Constancia(ANA, date(2027, 1, 5))).startswith(ejemplo.rstrip("…"))
    assert guion.PALABRA in GUIA and guion.PALABRA_AL_CORREGIR in GUIA
    assert "UPDATE" not in GUIA, "nada se cambia pegando SQL"


def test_lo_que_la_guia_dice_que_contesta_es_lo_que_contesta() -> None:
    tabla = re.findall(r"^\| `(.+?)` \|", GUIA.split("### Si algo sale mal", 1)[1], re.M)
    assert len(tabla) == 9
    # En el código los textos van partidos en renglones: se juntan antes de buscar.
    codigo = "".join(
        (RAIZ / r).read_text("utf-8") for r in ("scripts/derechos.py", "app/services/derechos.py")
    )
    junto = re.sub(r"\"\s*\n\s*f?\"", "", codigo)
    pasos = (
        "Listo. Se quitó:",
        "Apodo que usó en la mesa",
        "quitar {f.numero}",
        "--confirmo {PALABRA}",
        "Listo. Su apodo pasó de",
        "corregido {numero}",
        "Se renombran",
        "Quizá suyos",
        "Los demás",
        "¿Algún otro es suyo?",
    )
    assert {m for m in (*tabla, *pasos) if m not in junto} == set()
    # En la guía va sin el principio de la frase; y la línea del conteo la arma `Numero`.
    assert "`la mesa sigue abierta`" in GUIA
    assert derechos.MESA_ABIERTA.startswith("la mesa sigue abierta. Espera ")
    assert "No llames para que la liberen mientras comen" in GUIA
    assert "`quitar uso-`" in GUIA and str(Numero(Clase.uso, ANA.id)).startswith("uso-")
    for texto in (derechos.NOMBRE_NEUTRO, derechos.APARATO_NEUTRO):
        assert f"«{texto}»" in GUIA
    despues = (RAIZ / "deploy" / "README.md").read_text("utf-8")
    despues = despues.split("\n## Después de restaurar una copia", 1)[1].split("\n## ", 1)[0]
    citas = re.findall(r"`([A-Z][^`]+)`", despues)
    assert len(citas) == 3
    assert {c for c in citas if c not in junto} == set()
    assert "es la única dueña o el único dueño de un restaurante que sigue abierto" in junto


@pytest.mark.ac("AC-49.22")
def test_si_la_frase_no_se_puede_leer_lo_dice_y_no_pierde_lo_demas(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Sus datos ya se quitaron: un archivo que falta no puede tapar la constancia con un error."""
    aceptadas = [
        TerminosAceptados("La Ceiba", 1, date(2026, 12, 1)),
        TerminosAceptados("La Ceiba", 2, date(2027, 2, 8)),  # hasta que se cumpla la última
    ]
    entera = guion._lo_que_se_conserva(aceptadas)
    assert "hasta el 8 de febrero de 2037" in entera[-1]
    monkeypatch.setattr(textos_legales, "RAIZ_LEGAL", tmp_path)
    assert guion._lo_que_se_conserva(aceptadas) == [
        *entera[:-3],
        "Se conservan hasta el 8 de febrero de 2037. La frase para decírselo no se pudo leer: avisa a la "
        "maestra antes de contestarle.",
    ]
    assert guion._lo_que_se_conserva([]) == []
