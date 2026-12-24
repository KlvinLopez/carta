"""T-4.50: un respaldo cada hora y la poda que no puede dejar a Carta sin respaldo.

Corre `deploy/respaldo/respaldar.sh` de verdad con un R2 y dos relojes de mentira
(`tests/respaldo_pruebas.py`). La regla (decisión B24): se quedan todos los de las últimas 48 horas
y, de lo anterior, uno por día (el de las 04 UTC o, si falta, el primero) durante `RESPALDO_DIAS`.
"""

from __future__ import annotations

import shutil
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from tests.respaldo_pruebas import (
    AHORA,
    a_las,
    carpeta,
    correr,
    guardados,
    nombre,
    preparar,
    registro,
    sembrar,
)

HORA = timedelta(hours=1)
NUEVO = nombre(AHORA)


@pytest.fixture
def entorno(tmp_path: Path) -> dict[str, str]:
    return a_las(preparar(tmp_path), AHORA)


def cada_hora(desde: datetime, hasta: datetime) -> list[datetime]:
    """Las corridas del *cron* entre `desde` y `hasta` (sin incluirlo), a los 5 s de cada hora."""
    momentos = []
    momento = desde.replace(minute=0, second=5, microsecond=0)
    while momento < hasta:
        momentos.append(momento)
        momento += HORA
    return momentos


def sembrar_cinco_dias(entorno: dict[str, str]) -> list[datetime]:
    """Del 22 a las 00:00 al 27 a las 04:00, uno cada hora. La corrida de las 05:00 es la nueva."""
    momentos = cada_hora(datetime(2026, 12, 22, tzinfo=UTC), AHORA)
    for momento in momentos:
        sembrar(entorno, momento)
    return momentos


def dia(numero: int, hora: int, segundo: int = 5) -> str:
    return nombre(datetime(2026, 12, numero, hora, 0, segundo, tzinfo=UTC))


def borrados(entorno: dict[str, str]) -> list[str]:
    ordenes = [linea for linea in registro(entorno) if linea.startswith("rclone deletefile ")]
    return [linea.rsplit("/", 1)[1] for linea in ordenes]


def esperados_de_cinco_dias() -> set[str]:
    """48 horas contadas desde las 05:00 del 27: desde las 05:00 del 25. Antes, el de las 04."""
    recientes = [dia(25, h) for h in range(5, 24)]
    recientes += [dia(26, h) for h in range(24)] + [dia(27, h) for h in range(5)]
    return {NUEVO, *recientes, *(dia(d, 4) for d in (22, 23, 24, 25))}


# --- La regla ------------------------------------------------------------------------------------


def test_de_cinco_dias_cada_hora_quedan_48_horas_y_uno_por_dia(entorno: dict[str, str]) -> None:
    sembrar_cinco_dias(entorno)
    resultado = correr(entorno)
    assert resultado.returncode == 0, resultado.stderr
    assert guardados(entorno) == esperados_de_cinco_dias()
    assert len(guardados(entorno)) == 53


def test_un_dia_sin_el_de_las_04_conserva_el_primero_de_ese_dia(entorno: dict[str, str]) -> None:
    sembrar_cinco_dias(entorno)
    (carpeta(entorno) / dia(23, 4)).unlink()
    assert correr(entorno).returncode == 0
    assert {n for n in guardados(entorno) if n.startswith("2026-12-23")} == {dia(23, 0)}


def test_con_dos_a_las_04_se_queda_el_primero(entorno: dict[str, str]) -> None:
    """El de la hora es el primero; uno hecho a mano más tarde ya puede traer el daño."""
    primero = sembrar(entorno, datetime(2026, 12, 20, 4, 0, 5, tzinfo=UTC))
    sembrar(entorno, datetime(2026, 12, 20, 4, 45, tzinfo=UTC))
    reciente = sembrar(entorno, AHORA - HORA)
    assert correr(entorno).returncode == 0
    assert guardados(entorno) == {primero, reciente, NUEVO}


def test_los_de_antes_de_este_cambio_uno_al_dia_se_quedan_30_dias(entorno: dict[str, str]) -> None:
    """Los que ya están en R2 son de las 04:00 y unos segundos. La rama de los 30 días se queda:
    el aviso de privacidad y el borrado de fotos (T-4.44, `PLAZO_DIAS`) cuentan con ella."""
    base = datetime(2026, 12, 27, 4, 0, 17, tzinfo=UTC)
    viejos = {d: sembrar(entorno, base - timedelta(days=d)) for d in range(1, 41)}
    resultado = correr(entorno)
    assert resultado.returncode == 0, resultado.stderr
    # El de hace 30 días cumplió 30 días y una hora: ya no está.
    assert guardados(entorno) == {NUEVO, *(viejos[d] for d in range(1, 30))}


@pytest.mark.parametrize(
    ("dias", "edad", "queda"),
    [
        (None, timedelta(days=30), True),
        (None, timedelta(days=30, seconds=1), False),
        ("7", timedelta(days=7), True),
        ("7", timedelta(days=7, seconds=1), False),
    ],
)
def test_uno_por_dia_dura_respaldo_dias(
    entorno: dict[str, str], dias: str | None, edad: timedelta, queda: bool
) -> None:
    llegado = AHORA - edad
    viejo = sembrar(entorno, llegado - timedelta(seconds=15), llegado)
    extra = {"RESPALDO_DIAS": dias} if dias else {}
    assert correr({**entorno, **extra}).returncode == 0
    assert (viejo in guardados(entorno)) is queda


@pytest.mark.parametrize(("sobra", "queda"), [(timedelta(), True), (timedelta(seconds=1), False)])
def test_la_frontera_de_las_48_horas(
    entorno: dict[str, str], sobra: timedelta, queda: bool
) -> None:
    representante = sembrar(entorno, datetime(2026, 12, 25, 4, 0, 0, tzinfo=UTC))
    llegado = AHORA - timedelta(hours=48) - sobra
    otro = sembrar(entorno, llegado - timedelta(seconds=15), llegado)
    sembrar(entorno, AHORA - HORA)
    assert correr(entorno).returncode == 0
    assert (otro in guardados(entorno)) is queda
    assert representante in guardados(entorno)


def test_con_respaldo_dias_1_las_48_horas_siguen_enteras(entorno: dict[str, str]) -> None:
    momentos = cada_hora(AHORA - timedelta(hours=47), AHORA)
    for momento in momentos:
        sembrar(entorno, momento)
    assert correr({**entorno, "RESPALDO_DIAS": "1"}).returncode == 0
    assert guardados(entorno) == {NUEVO, *map(nombre, momentos)}


# --- Nombres ajenos, vacíos y lo que llega mal ---------------------------------------------------


AJENOS = [
    "notas.txt",
    "2026-12-20.dump.age",
    "2026-12-20T0400Z.dump.age",
    "2026-12-20T040000.dump.age",
    "2026-12-20T040000Z.dump.age.bak",
    "2026-12-20T040000Z.dump",
    "2026-12-20T040000Z_dump.age",
    "copia-2026-12-20T040000Z.dump.age",
    "2026-12-20T040000Z.dump.age;otro",
]


def test_un_nombre_que_no_reconoce_no_se_toca_ni_cuenta(entorno: dict[str, str]) -> None:
    llegado = datetime(2026, 12, 20, 4, 0, 15, tzinfo=UTC)
    for ajeno in AJENOS:
        sembrar(entorno, ajeno, llegado)
    # El único respaldo de verdad de ese día, a las 09:00: si un parecido contara como «el de las
    # 04», éste se borraría.
    real = sembrar(entorno, datetime(2026, 12, 20, 9, 0, 5, tzinfo=UTC))
    reciente = sembrar(entorno, AHORA - HORA)
    (carpeta(entorno) / "subcarpeta").mkdir()
    (carpeta(entorno) / "subcarpeta" / dia(1, 4)).write_bytes(b"ajeno")
    resultado = correr(entorno)
    assert resultado.returncode == 0, resultado.stderr
    assert guardados(entorno) == {NUEVO, reciente, real, *AJENOS}
    assert (carpeta(entorno) / "subcarpeta" / dia(1, 4)).exists()
    assert borrados(entorno) == []


def test_un_nombre_ajeno_tampoco_se_borra_pasados_los_30_dias(entorno: dict[str, str]) -> None:
    """Con 40 días de llegada: lo único que lo salva es que su nombre no sea el de un respaldo."""
    ajenos = [a.replace("2026-12-20", "2026-11-17") for a in AJENOS]
    for ajeno in ajenos:
        sembrar(entorno, ajeno, AHORA - timedelta(days=40))
    assert correr(entorno).returncode == 0
    assert guardados(entorno) == {NUEVO, *ajenos}
    assert borrados(entorno) == []


def test_un_archivo_vacio_no_cuenta_como_el_del_dia(entorno: dict[str, str]) -> None:
    vacio = sembrar(entorno, datetime(2026, 12, 20, 4, 0, 5, tzinfo=UTC), contenido=b"")
    bueno = sembrar(entorno, datetime(2026, 12, 20, 9, 0, 5, tzinfo=UTC))
    reciente = sembrar(entorno, AHORA - HORA)
    assert correr(entorno).returncode == 0
    assert guardados(entorno) == {NUEVO, reciente, bueno, vacio}


def test_lo_que_llega_con_otro_tamano_se_borra_y_no_se_poda(entorno: dict[str, str]) -> None:
    """No es un respaldo y no puede quedarse con nombre de respaldo: se quita ése y nada más."""
    sembrar_cinco_dias(entorno)
    antes = guardados(entorno)
    resultado = correr({**entorno, "TAMANO_REMOTO_FALSO": "1"})
    assert resultado.returncode == 1
    assert "no coincide" in resultado.stderr
    assert borrados(entorno) == [NUEVO]
    assert guardados(entorno) == antes


def test_si_ademas_no_se_puede_borrar_lo_dice(entorno: dict[str, str]) -> None:
    sembrar_cinco_dias(entorno)
    antes = guardados(entorno)
    resultado = correr({**entorno, "TAMANO_REMOTO_FALSO": "1", "BORRADO_FALLA": NUEVO})
    assert resultado.returncode == 1
    assert "no coincide" in resultado.stderr
    assert f"no pude borrar {NUEVO}" in resultado.stderr
    assert borrados(entorno) == [NUEVO]
    assert guardados(entorno) == antes | {NUEVO}


# --- La lista de R2 ------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "falla",
    [
        {"LSF_FALLA": "1"},
        {"LSF_VACIA": "1"},
        {"LSF_A_MEDIAS": "3"},
        {"LSF_A_MEDIAS": "90"},
        # Falla a la mitad pero ya había llegado el recién subido: manda el código de salida.
        {"LSF_SIN_LAS_PRIMERAS": "60"},
    ],
)
def test_si_la_lista_falla_o_llega_vacia_no_borra_nada(
    entorno: dict[str, str], falla: dict[str, str]
) -> None:
    sembrar_cinco_dias(entorno)
    antes = guardados(entorno)
    resultado = correr({**entorno, **falla})
    assert resultado.returncode == 1, resultado.stdout
    assert "no se borró nada" in resultado.stderr
    assert borrados(entorno) == []
    assert guardados(entorno) == antes | {NUEVO}


def test_si_awk_falla_a_medias_no_borra_nada(entorno: dict[str, str], tmp_path: Path) -> None:
    """Lo que alcanzó a escribir antes de caerse no se ejecuta."""
    awk = tmp_path / "bin" / "awk"
    awk.write_text(f'#!/bin/sh\n{shutil.which("awk")} "$@" | head -n 3\nexit 2\n')
    awk.chmod(0o755)
    sembrar_cinco_dias(entorno)
    antes = guardados(entorno)
    resultado = correr(entorno)
    assert resultado.returncode == 1
    assert "no se borró nada" in resultado.stderr
    assert borrados(entorno) == []
    assert guardados(entorno) == antes | {NUEVO}


@pytest.mark.parametrize("borrado", ["BORRADO_FALLA", "OTRO_BORRA_ANTES"])
def test_si_el_segundo_listado_falla_sale_en_rojo_y_no_borra_mas(
    entorno: dict[str, str], borrado: str
) -> None:
    """El segundo listado sólo confirma un borrado que falló: sin él no se da por bueno."""
    sembrar_cinco_dias(entorno)
    atorado = dia(23, 7)
    valor = atorado if borrado == "BORRADO_FALLA" else "1"
    resultado = correr({**entorno, borrado: valor, "SEGUNDA_LSF_FALLA": "1"})
    assert resultado.returncode == 1, resultado.stdout
    assert "no pude borrar" in resultado.stderr
    assert "listo" not in resultado.stdout
    assert registro(entorno)[-1].startswith("rclone lsf ")


def test_si_un_borrado_falla_sale_con_error_y_la_siguiente_termina(
    entorno: dict[str, str],
) -> None:
    sembrar_cinco_dias(entorno)
    atorado = dia(23, 7)
    resultado = correr({**entorno, "BORRADO_FALLA": atorado})
    assert resultado.returncode == 1
    assert atorado in resultado.stderr
    assert guardados(entorno) == esperados_de_cinco_dias() | {atorado}
    despues = a_las(entorno, AHORA + timedelta(seconds=30))
    assert correr(despues).returncode == 0
    assert atorado not in guardados(entorno)
    # Medio minuto después, el de hace 48 horas justas ya salió de la ventana.
    assert esperados_de_cinco_dias() - {dia(25, 5)} <= guardados(entorno)


def test_que_otra_corrida_borre_antes_no_es_un_error(entorno: dict[str, str]) -> None:
    sembrar_cinco_dias(entorno)
    resultado = correr({**entorno, "OTRO_BORRA_ANTES": "1"})
    assert resultado.returncode == 0, resultado.stderr
    assert guardados(entorno) == esperados_de_cinco_dias()


# --- El reloj del contenedor ---------------------------------------------------------------------


@pytest.mark.parametrize("desfase", [400, 3, -3, -400])
def test_con_el_reloj_del_contenedor_mal_no_borra_nada(
    entorno: dict[str, str], desfase: int
) -> None:
    sembrar_cinco_dias(entorno)
    antes = guardados(entorno)
    mal = AHORA + timedelta(days=desfase)
    resultado = correr(a_las(entorno, mal, AHORA))
    assert resultado.returncode == 1
    assert "reloj" in resultado.stderr
    assert borrados(entorno) == []
    assert guardados(entorno) == antes | {nombre(mal)}


@pytest.mark.parametrize("desfase", [timedelta(days=400), timedelta(days=-5)])
def test_lo_que_dejo_un_reloj_malo_no_desplaza_al_respaldo_de_verdad(
    entorno: dict[str, str], desfase: timedelta
) -> None:
    """Tras arreglar el reloj, el archivo mal fechado no cuenta ni como «el del día»."""
    sembrar_cinco_dias(entorno)
    malo_en = AHORA - timedelta(hours=1, minutes=30)
    mal_fechado = AHORA + desfase - timedelta(hours=1)  # -5 días: «el 22 a las 04:00»
    sembrar(entorno, nombre(mal_fechado), malo_en)
    resultado = correr(entorno)
    assert resultado.returncode == 0, resultado.stderr
    assert guardados(entorno) == esperados_de_cinco_dias() | {nombre(mal_fechado)}
    assert "no cuadra" in resultado.stdout
    # Y semanas después, cuando ya no es reciente para R2, sigue sin decidir nada.
    luego = a_las(entorno, AHORA + timedelta(days=10))
    assert correr(luego).returncode == 0
    assert dia(22, 4) in guardados(entorno)


def test_un_reloj_adelantado_no_le_quita_el_lugar_al_respaldo_de_verdad(
    entorno: dict[str, str],
) -> None:
    """Con el reloj dos días adelantado, el 20 se subió un «22 a las 04». Llegó antes que el de
    verdad: si contara, sería «el primero de ese día» y el bueno se borraría."""
    falso = sembrar(entorno, dia(22, 4, 0), datetime(2026, 12, 20, 4, 0, tzinfo=UTC))
    real = sembrar(entorno, datetime(2026, 12, 22, 4, 0, 5, tzinfo=UTC))
    reciente = sembrar(entorno, AHORA - HORA)
    assert correr(entorno).returncode == 0
    assert guardados(entorno) == {NUEVO, reciente, real, falso}


@pytest.mark.parametrize("desfase", [3600, -3600])
def test_una_hora_justa_de_diferencia_todavia_poda(entorno: dict[str, str], desfase: int) -> None:
    sembrar_cinco_dias(entorno)
    mal = AHORA + timedelta(seconds=desfase)
    resultado = correr(a_las(entorno, mal, AHORA))
    assert resultado.returncode == 0, resultado.stderr
    assert guardados(entorno) == esperados_de_cinco_dias() - {NUEVO} | {nombre(mal)}


@pytest.mark.parametrize("desfase", [3601, -3601])
def test_un_segundo_mas_de_una_hora_ya_no_borra_nada(entorno: dict[str, str], desfase: int) -> None:
    sembrar_cinco_dias(entorno)
    antes = guardados(entorno)
    mal = AHORA + timedelta(seconds=desfase)
    resultado = correr(a_las(entorno, mal, AHORA))
    assert resultado.returncode == 1
    assert "reloj" in resultado.stderr
    assert borrados(entorno) == []
    assert guardados(entorno) == antes | {nombre(mal)}


def test_las_edades_se_miden_con_el_reloj_de_r2_no_con_el_del_contenedor(
    entorno: dict[str, str],
) -> None:
    """Un contenedor 50 minutos adelantado (dentro de la tolerancia) no adelanta la poda."""
    llegado = AHORA - timedelta(hours=47, minutes=40)
    sembrar(entorno, datetime(2026, 12, 25, 4, 0, 0, tzinfo=UTC))
    otro = sembrar(entorno, llegado - timedelta(seconds=15), llegado)
    assert correr(a_las(entorno, AHORA + timedelta(minutes=50), AHORA)).returncode == 0
    assert otro in guardados(entorno)


def test_la_zona_horaria_del_contenedor_no_cuenta(entorno: dict[str, str]) -> None:
    sembrar_cinco_dias(entorno)
    resultado = correr({**entorno, "TZ": "America/Mexico_City"})
    assert resultado.returncode == 0, resultado.stderr
    assert guardados(entorno) == esperados_de_cinco_dias()


@pytest.mark.parametrize(
    "ahora",
    [
        datetime(2027, 1, 2, 5, tzinfo=UTC),  # cruza fin de año
        datetime(2027, 3, 2, 5, tzinfo=UTC),  # febrero de 28
        datetime(2028, 3, 2, 5, tzinfo=UTC),  # y de 29
    ],
)
def test_fin_de_ano_y_febrero(entorno: dict[str, str], ahora: datetime) -> None:
    momentos = cada_hora(ahora - timedelta(days=5), ahora)
    for momento in momentos:
        sembrar(entorno, momento)
    resultado = correr(a_las(entorno, ahora))
    assert resultado.returncode == 0, resultado.stderr
    frontera = ahora - timedelta(hours=48)
    esperados = {nombre(ahora)} | {nombre(m) for m in momentos if m >= frontera or m.hour == 4}
    esperados.add(nombre(momentos[0]))  # el primer día empieza a las 05:00: queda su primero
    assert guardados(entorno) == esperados
    assert "no cuadra" not in resultado.stdout


@pytest.mark.parametrize(
    ("extra", "listados"),
    [({}, 1), ({"BORRADO_FALLA": dia(23, 7)}, 2), ({"TAMANO_REMOTO_FALSO": "1"}, 0)],
)
def test_cada_orden_de_rclone_lleva_su_plazo(
    entorno: dict[str, str], extra: dict[str, str], listados: int
) -> None:
    """Se compara lo que se ejecutó con lo que pasó por `timeout`, también al borrar."""
    sembrar_cinco_dias(entorno)
    correr({**entorno, **extra})
    ejecutadas = [linea for linea in registro(entorno) if linea.startswith("rclone ")]
    plazos = Path(entorno["PLAZOS"]).read_text(encoding="utf-8").splitlines()
    assert any(linea.startswith("rclone deletefile ") for linea in ejecutadas)
    assert sum(linea.startswith("rclone lsf ") for linea in ejecutadas) == listados
    assert [p.removeprefix("900 ") for p in plazos if p.startswith("900 ")] == ejecutadas
    assert [p for p in plazos if not p.startswith("900 ")] == [plazos[0]]
    assert plazos[0].startswith("1800 pg_dump ")


# --- Días sin respaldos y corridas repetidas -----------------------------------------------------


def test_tras_un_dia_entero_sin_respaldos_no_se_borra_de_mas(entorno: dict[str, str]) -> None:
    for momento in cada_hora(
        datetime(2026, 12, 24, tzinfo=UTC), datetime(2026, 12, 26, tzinfo=UTC)
    ):
        sembrar(entorno, momento)
    # El 26 completo y las primeras horas del 27 no hubo corridas.
    assert correr(entorno).returncode == 0
    assert guardados(entorno) == {
        NUEVO,
        dia(24, 4),
        dia(25, 4),
        *(dia(25, h) for h in range(5, 24)),
    }


def test_tras_dos_dias_sin_respaldos_se_conserva_el_ultimo_de_antes(
    entorno: dict[str, str],
) -> None:
    """Tiene lo más reciente que se guardó antes del corte: si la base nueva saliera mala, es el
    bueno. No pasa del plazo de 30 días."""
    for momento in cada_hora(
        datetime(2026, 12, 24, tzinfo=UTC), datetime(2026, 12, 24, 14, tzinfo=UTC)
    ):
        sembrar(entorno, momento)
    # Después del último bueno: uno vacío y uno cuyo nombre no cuadra con su llegada. No son buenos,
    # así que no pueden ocupar su lugar.
    vacio = sembrar(entorno, datetime(2026, 12, 24, 15, 0, 5, tzinfo=UTC), contenido=b"")
    mal_fechado = sembrar(entorno, dia(24, 20), datetime(2026, 12, 24, 16, 0, tzinfo=UTC))
    assert correr(entorno).returncode == 0
    assert guardados(entorno) == {NUEVO, dia(24, 4), dia(24, 13), vacio, mal_fechado}


def test_tras_un_paro_de_40_dias_queda_el_nuevo(entorno: dict[str, str]) -> None:
    """Como antes de este cambio: la rama de los 30 días manda. El nuevo nunca se borra."""
    sembrar(entorno, AHORA - timedelta(days=40))
    ajeno = sembrar(entorno, "leeme.txt", AHORA - timedelta(days=40))
    assert correr(entorno).returncode == 0
    assert guardados(entorno) == {NUEVO, ajeno}


def test_correrla_dos_veces_da_lo_mismo(entorno: dict[str, str]) -> None:
    sembrar_cinco_dias(entorno)
    assert correr(entorno).returncode == 0
    primera = guardados(entorno)
    otra = AHORA + timedelta(seconds=40)
    assert correr(a_las(entorno, otra)).returncode == 0
    # La segunda corre 40 s después: sólo sale lo que en esos 40 s cumplió las 48 horas.
    assert guardados(entorno) == primera - {dia(25, 5)} | {nombre(otra)}
    tercera = AHORA + timedelta(seconds=50)
    antes = guardados(entorno)
    assert correr(a_las(entorno, tercera)).returncode == 0
    assert guardados(entorno) == antes | {nombre(tercera)}


def test_dos_corridas_en_el_mismo_segundo(entorno: dict[str, str]) -> None:
    """Escriben el mismo nombre: la segunda sólo lo reemplaza por otro archivo completo."""
    assert correr({**entorno, "VOLCADO": "PGDMP la primera"}).returncode == 0
    assert correr({**entorno, "VOLCADO": "PGDMP la segunda, más larga"}).returncode == 0
    assert guardados(entorno) == {NUEVO}
    contenido = (carpeta(entorno) / NUEVO).read_bytes()
    assert contenido == "age-encryption.org/v1\nPGDMP la segunda, más larga".encode()
    assert borrados(entorno) == []


def test_dos_corridas_encimadas_no_se_estorban(entorno: dict[str, str], tmp_path: Path) -> None:
    sembrar_cinco_dias(entorno)
    otra = AHORA + timedelta(seconds=90)
    salida = tmp_path / "encimada.txt"
    resultado = correr(
        {**entorno, "ENCIMADA": str(int(otra.timestamp())), "SALIDA_ENCIMADA": str(salida)}
    )
    assert resultado.returncode == 0, resultado.stderr
    assert salida.read_text().startswith("0\n"), salida.read_text()
    # La segunda corre 90 s después: para ella el de las 05:00 del 25 ya cumplió las 48 horas.
    assert guardados(entorno) == esperados_de_cinco_dias() - {dia(25, 5)} | {nombre(otra)}
