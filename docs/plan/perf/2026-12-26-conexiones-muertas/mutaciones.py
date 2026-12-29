"""Rompe el arreglo de T-4.94 de una forma cada vez, en copias, y anota cuántas pruebas lo notan. El bloque
«antes» es el código de `master` con las pruebas de ahora: son las pruebas en rojo.

    uv run python docs/plan/perf/2026-12-26-conexiones-muertas/mutaciones.py antes|rotos   (1 a 2 min)

Escribe `salidas/pruebas-<bloque>.tsv`. Cada copia corre en su propia base (`tests.bd_pruebas`): el candado
de G1 es de toda la base. Sale con 1 si algo que se rompió no lo nota nadie, si su texto ya no está o si sin
romper nada algo falla."""

from __future__ import annotations

import asyncio
import os
import re
import shutil
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

AQUI = Path(__file__).resolve().parent
RAIZ = AQUI.parents[3]
sys.path.insert(0, str(RAIZ))
ANTES = "2ff184b"
A_LA_VEZ = 4
A_LA_VEZ_ANTES = 7  # casi todo es esperar a que venza el tope de cada prueba

CONEXION, MOTOR = "app/db/conexion.py", "app/db/database.py"
ERRORES, AVISOS = "app/core/errores.py", "app/services/avisos.py"
ALERTAS, PREVIO = "app/services/alertas.py", "scripts/predespliegue.py"
PLANO = "docs/plan/02_Arquitectura_v1.md"
POOL = "tests/integration/test_conexion_muerta.py"
FONDO = "tests/integration/test_conexion_muerta_de_fondo.py"
LISTA = "tests/unit/test_plazos_de_la_base.py"
ALARMA = "tests/unit/test_alarma_de_la_conexion.py"
RESPUESTAS = "tests/unit/test_errores_de_la_base.py"
NADA = "tests/integration/test_nada_tras_confirmar.py"
COMANDA, ENTRAR = "app/services/comanda.py", "tests/integration/test_op_entrar.py"
APARATOS = "app/services/aparatos.py"
AUTORIZAR = "tests/integration/test_aparatos_personal.py"
MIGRAR = "tests/integration/test_plazos_de_las_migraciones.py"
PUERTA = "tests/unit/test_puerta_de_la_base.py"
GUIA, MENU = "tests/unit/test_guia_recuperacion.py", "app/services/menu.py"

Cambio = tuple[str, str, str]  # archivo, texto, por cuál
Mutacion = tuple[str, list[Cambio], str, str]  # nombre, cambios, pruebas y, si no son todas, cuáles

ROTOS: list[Mutacion] = [
    # Las cinco del encargo.
    (
        "sin plazo: la alarma no suena",
        [
            (
                CONEXION,
                "self._loop.call_at(cuando, self._sono)",
                "self._loop.call_at(1e9, self._sono)",
            )
        ],
        POOL,
        "guardada or mitad or ready",
    ),
    (
        # Las dos barreras: que se cierre al vencer, y que el `ROLLBACK` de SQLAlchemy falle sobre ella.
        "la que venció vuelve al pool",
        [
            (
                CONEXION,
                "        with self._conexion.en(self._conexion._puerta.plazos.sentencia_s):\n"
                "            filas: Sequence[Any] = await self._sentencia.fetch(*args)\n"
                "            return filas\n",
                "        tarea = asyncio.ensure_future(self._sentencia.fetch(*args))\n"
                "        plazo = self._conexion._puerta.plazos.sentencia_s\n"
                "        await asyncio.wait({tarea}, timeout=plazo)\n"
                "        if not tarea.done():\n"
                '            raise asyncpg.QueryCanceledError("plazo")\n'
                "        filas: Sequence[Any] = tarea.result()\n"
                "        return filas\n",
            ),
            (
                CONEXION,
                "            return await super().execute(query, *args, timeout=timeout)\n",
                "            try:\n"
                "                return await super().execute(query, *args, timeout=timeout)\n"
                "            except asyncpg.InterfaceError:\n"
                "                return query\n",
            ),
        ],
        POOL,
        "mitad",
    ),
    (
        "la escucha, con el plazo de una petición mientras escucha",
        [
            (
                AVISOS,
                "                intento = 0\n                while not perdida.is_set():\n",
                "                intento = 0\n"
                "                nacio = asyncio.get_running_loop().time()\n"
                "                while asyncio.get_running_loop().time() - nacio < PLAZO_SONDEO_S:\n",
            )
        ],
        FONDO,
        "callada_no_se_corta",
    ),
    (
        "un 409 cuando muere al confirmar",
        [
            (
                ERRORES,
                'in ("GET", "HEAD") else 500',
                'in ("GET", "HEAD") else 409',
            )
        ],
        POOL,
        "confirmar",
    ),
    (
        "quien usa la base no está en la lista",
        [(PLANO, "| La escucha de los avisos (`LISTEN`)", "\nLa escucha")],
        LISTA,
        "",
    ),
    # Las demás.
    (
        "muere al confirmar y dice SERVICIO_OCUPADO, que el panel lee como «no se hizo»",
        [
            (
                ERRORES,
                'codigo, mensaje = "BASE_NO_DISPONIBLE", MENSAJE_SIN_BASE',
                "mensaje = MENSAJE_SIN_BASE",
            )
        ],
        POOL,
        "confirmar",
    ),
    (
        "muere al confirmar y sale 503, que el panel lee como «no se aplicó nada»",
        [(ERRORES, 'in ("GET", "HEAD") else 500', 'in ("GET", "HEAD") else 503')],
        POOL,
        "confirmar or calla_con_la_mesa",
    ),
    (
        "la base no suelta la mesa de quien murió",
        [(CONEXION, '"idle_in_transaction_session_timeout": f"{', '"statement_timeout": f"{')],
        POOL,
        "suelta_el_candado",
    ),
    (
        "la base no corta lo que tarda",
        [(CONEXION, '"statement_timeout": f"{', '"lock_timeout": f"{')],
        POOL,
        "lo_corta_la_base",
    ),
    (
        "con la base parada, cada petición abre la suya",
        [
            (
                CONEXION,
                "    def callo(self) -> None:\n        self._cerrada = True\n",
                "    def callo(self) -> None:\n",
            )
        ],
        POOL,
        "amontonan",
    ),
    (
        "quien prueba se va y nadie más puede probar",
        [(CONEXION, "            self._prueba = None\n            prueba", "            prueba")],
        POOL,
        "prueba_el_siguiente",
    ),
    (
        "un worker atascado mata conexiones sanas",
        [(CONEXION, "_VUELTAS_DE_GRACIA = 10", "_VUELTAS_DE_GRACIA = 0")],
        POOL,
        "atascado",
    ),
    # Una alarma por conexión.
    (
        "un viaje corto espera la alarma de uno largo",
        [(CONEXION, " or self._suena_en > viaje.vence_en", "")],
        ALARMA,
        "",
    ),
    (
        "un `ROLLBACK` espera la alarma de la sentencia de antes",
        [(CONEXION, " or self._suena_en > viaje.vence_en", "")],
        POOL,
        "alarma",
    ),
    (
        "con la conexión en el pool, la alarma se repite",
        [
            (
                CONEXION,
                "            return  # nadie espera: el siguiente viaje la vuelve a poner\n",
                "            return self._poner_alarma(self._loop.time() + 1)\n",
            )
        ],
        ALARMA,
        "en_el_pool",
    ),
    (
        "la que ya sonó no se vuelve a poner",
        [(CONEXION, "viaje, self._alarma = self._viaje, None\n", "viaje = self._viaje\n")],
        ALARMA,
        "",
    ),
    (
        "al cerrar la conexión, la alarma se queda puesta",
        [
            (
                CONEXION,
                "            self._alarma.cancel()\n            self._alarma = None\n",
                "            pass\n",
            )
        ],
        POOL,
        "alarma",
    ),
    (
        "la alarma de un viaje corta el siguiente",
        [(CONEXION, "if self._loop.time() < viaje.vence_en:", "if False:")],
        ALARMA,
        "",
    ),
    (
        "las vueltas de gracia se cuentan desde que suena la alarma",
        [
            (
                CONEXION,
                "            self._poner_alarma(viaje.vence_en)\n        elif viaje.vueltas:",
                "            viaje.vueltas -= 1\n            self._poner_alarma(viaje.vence_en)\n"
                "        elif viaje.vueltas:",
            )
        ],
        ALARMA,
        "gracia",
    ),
    (
        "quien usa una conexión ocupada le quita el plazo al primero",
        [(CONEXION, "self._conexion._viaje = self._antes", "self._conexion._viaje = None")],
        ALARMA,
        "ocupada",
    ),
    (
        "una transacción que calla demasiado no se anota",
        [(CONEXION, "if callada > self._callar_de_mas and not", "if False and not")],
        POOL,
        "media_vez",
    ),
    (
        "pedir los avisos, sin plazo",
        [(AVISOS, "asyncio.timeout(PLAZO_SONDEO_S):", "asyncio.timeout(None):")],
        FONDO,
        "si_muere",
    ),
    (
        "la escucha reintenta sin contar el intento",
        [
            (
                AVISOS,
                "                return\n"
                "            await asyncio.sleep(self._retroceso(intento))\n"
                "            intento += 1\n",
                "                return\n            await asyncio.sleep(self._retroceso(intento))\n",
            )
        ],
        FONDO,
        "cada_vez_mas",
    ),
    (
        "la base conserva el candado de G1 de un worker que ya no existe",
        [(ALERTAS, 'server_settings={"idle_session_timeout"', 'server_settings={"lock_timeout"')],
        FONDO,
        "releva or recupera or solo_de_la_conexion",
    ),
    (
        "el candado de G1 aguanta menos que la vuelta más larga",
        [(ALERTAS, "CANDADO_QUIETO_S = 900.0", "CANDADO_QUIETO_S = 600.0")],
        FONDO,
        "vuelta_mas_larga",
    ),
    (
        "ese plazo, también a las del pool",
        [
            (
                CONEXION,
                '            "tcp_keepalives_count": "3",\n',
                '            "tcp_keepalives_count": "3",\n'
                '            "idle_session_timeout": "900000",\n',
            )
        ],
        FONDO,
        "solo_de_la_conexion",
    ),
    (
        "el comando previo, sin plazo",
        [(PREVIO, "asyncio.timeout(PLAZO_DE_LA_MIRADA_SEGUNDOS)", "asyncio.timeout(None)")],
        FONDO,
        "comando_previo",
    ),
    (
        "las migraciones, con el motor de la aplicación",
        [
            (
                "migrations/env.py",
                "    motor = create_async_engine(\n"
                '        URL, poolclass=NullPool, connect_args={"timeout": CONEXION_TIMEOUT_SEGUNDOS}\n'
                "    )\n",
                "    from app.db.database import crear_motor\n\n"
                "    motor = crear_motor(URL, pool=1, de_mas=0)\n",
            )
        ],
        MIGRAR,
        "",
    ),
    (
        "la base corta a quien calla y el registro no dice por qué",
        [(CONEXION, "self.add_termination_listener(ConexionConPlazo._se_cerro)", "pass")],
        POOL,
        "calla_con_la_mesa",
    ),
    (
        "una sentencia cortada a los 10 s no llega a Sentry",
        [(ERRORES, 'vencido en %s %s", *donde, exc_info=exc,', 'vencido en %s %s", *donde,')],
        RESPUESTAS,
        "",
    ),
    (
        "el alta de una persona relee la base después de confirmar",
        [
            (
                "app/services/personal.py",
                "sesion.add(persona)\n    await _confirmar(sesion)\n",
                "sesion.add(persona)\n    await _confirmar(sesion)\n    await sesion.refresh(persona)\n",
            )
        ],
        NADA,
        "",
    ),
    # La ronda de revisión.
    (
        "con el pool lleno, la que sobra se cierra sin plazo",
        [
            (
                CONEXION,
                "            with self.en(self._puerta.plazos.instante_s):\n"
                "                await super().close(timeout=timeout)\n",
                "            await super().close(timeout=timeout)\n",
            )
        ],
        POOL,
        "despedida",
    ),
    (
        "entrar con el PIN espera un hash con la transacción abierta",
        [
            (
                COMANDA,
                "            if not existe:\n                guardado = await hash_de_relleno()\n",
                "",
            ),
            (
                COMANDA,
                "        await sesion.commit()  # confirma el intento",
                "        if not existe:\n            guardado = await hash_de_relleno()\n"
                "        await sesion.commit()  # confirma el intento",
            ),
        ],
        ENTRAR,
        "ningun_hash or sin_turno",
    ),
    (
        "aprobar un aparato lee su respuesta después de confirmar",
        [
            (
                APARATOS,
                "    vista = await _una_vista(sesion, restaurante_id, aparato.id)\n"
                "    await sesion.commit()\n",
                "    await sesion.commit()\n"
                "    vista = await _una_vista(sesion, restaurante_id, aparato.id)\n",
            )
        ],
        AUTORIZAR,
        "respuesta_el_codigo",
    ),
    (
        "una migración deja algo para el momento de confirmar",
        [
            (
                "migrations/versions/0022_avisos_del_personal.py",
                "def upgrade() -> None:\n",
                "def upgrade() -> None:\n"
                '    op.execute("CREATE TABLE aplazada (n int UNIQUE DEFERRABLE)")\n',
            )
        ],
        MIGRAR,
        "momento_de_confirmar",
    ),
    (
        "el despliegue sigue sin saber qué hay en la base",
        [
            (
                PREVIO,
                'no se migra ni se despliega")\n        return 1\n',
                'no se migra ni se despliega")\n        return 0\n',
            )
        ],
        FONDO,
        "sin_saber",
    ),
    (
        "el `BEGIN` de la comprobación del pool, con el plazo de una sentencia",
        [(CONEXION, '_AL_INSTANTE = ("BEGIN", ', "_AL_INSTANTE = (")],
        POOL,
        "plazo_corto",
    ),
    (
        "tras un silencio, el pool se despide de cada muerta",
        [
            (
                CONEXION,
                "        if self._puerta.callo_despues_de(self._contesto_en):",
                "        if 0:",
            )
        ],
        POOL,
        "se_despide",
    ),
    (
        "que la base no conteste al conectar no cuenta como silencio",
        [
            (
                CONEXION,
                "            self.callo()\n            raise _no_contesta() from None\n",
                "            raise _no_contesta() from None\n",
            )
        ],
        POOL,
        "ya_estaba_parada",
    ),
    (
        "quien se cansa de esperar arrastra a los demás",
        [(CONEXION, "asyncio.shield(self._prueba)", "self._prueba")],
        PUERTA,
        "",
    ),
    (
        "si quien prueba se va, prueban todos",
        [(CONEXION, "        while self._cerrada:\n", "        if self._cerrada:\n")],
        PUERTA,
        "",
    ),
    (
        "una prueba buena no abre la puerta",
        [
            (
                CONEXION,
                "            self._cerrada = False\n            return conexion\n",
                "            return conexion\n",
            )
        ],
        PUERTA,
        "",
    ),
    (
        "que la base diga que no tampoco la abre",
        [
            (
                CONEXION,
                "            self._cerrada = False\n            raise\n",
                "            raise\n",
            )
        ],
        PUERTA,
        "",
    ),
    (
        "un puerto cerrado llega sin traducir",
        [
            (
                CONEXION,
                'raise asyncpg.ClientCannotConnectError("no se pudo conectar con la base") from error',
                "raise error",
            )
        ],
        PUERTA,
        "",
    ),
    (
        "pedir el candado de G1, sin plazo",
        [(ALERTAS, "CANDADO_G1), PLAZO_CONSULTA_S\n", "CANDADO_G1), None\n")],
        FONDO,
        "pedir_el_candado",
    ),
    (
        "el registro no dice que faltaba la base",
        [(ERRORES, 'extra |= {"codigo": codigo, "http": http}', "pass")],
        RESPUESTAS,
        "registro_dice",
    ),
    (
        "las conexiones del pool, sin *keepalives*",
        [(CONEXION, '            "tcp_keepalives_idle": f"{self.keepalive_idle_s}",\n', "")],
        LISTA,
        "ajustes_que_pone",
    ),
    (
        "alguien abre una conexión con otro nombre",
        [
            (
                MENU,
                "from typing import Any\n",
                "from typing import Any\nfrom asyncpg import connect as a\na\n",
            )
        ],
        LISTA,
        "",
    ),
    (
        "alguien se quita el plazo en minúsculas y sin espacios",
        [(MENU, "from typing import Any\n", "from typing import Any\n_ = 'set lock_timeout=0'\n")],
        LISTA,
        "",
    ),
    (
        "la guía manda restaurar sin reiniciar antes la `api`",
        [("deploy/README.md", " → el primero de la lista → **Restart**, espera 2 minutos y", ",")],
        GUIA,
        "en_verde",
    ),
]

# El código de `master`: el motor con su `connect_args` de antes, y los otros archivos enteros.
DE_MASTER = (ERRORES, AVISOS, ALERTAS, PREVIO, COMANDA, APARATOS)
SIN_PLAZO: list[Cambio] = [
    (
        MOTOR,
        'connect_args={"async_creator_fn": Puerta(plazos).conectar}',
        'connect_args={"timeout": plazos.conectar_s}',
    )
]
DE_ANTES: list[Mutacion] = [
    ("el pool: guardada y a mitad de una sentencia", SIN_PLAZO, POOL, "guardada or mitad"),
    ("el pool: al confirmar", SIN_PLAZO, POOL, "confirmar and not nada_espera"),
    ("la mesa tomada y lo que tarda", SIN_PLAZO, POOL, "suelta_el_candado or lo_corta_la_base"),
    ("quien calla con la mesa tomada", SIN_PLAZO, POOL, "calla_con_la_mesa"),
    ("qué se contesta a cada fallo de la base", SIN_PLAZO, RESPUESTAS, ""),
    ("la base parada y `/ready`", SIN_PLAZO, POOL, "amontonan or ready"),
    (
        "cada forma de usar el pool, 1",
        SIN_PLAZO,
        POOL,
        "nada_espera and (conectar or sentencia or filas or lote)",
    ),
    (
        "cada forma de usar el pool, 2",
        SIN_PLAZO,
        POOL,
        "nada_espera and (confirmar or deshacer or punto or cerrar)",
    ),
    ("la que sobra, con el pool lleno", SIN_PLAZO, POOL, "despedida"),
    (
        "lo demás del pool",
        SIN_PLAZO,
        POOL,
        "plazo_corto or se_despide or ya_estaba_parada",
    ),
    ("entrar con el PIN", SIN_PLAZO, ENTRAR, "ningun_hash or sin_turno"),
    ("aprobar un aparato", SIN_PLAZO, AUTORIZAR, "respuesta_el_codigo"),
    ("la escucha, G1 y el comando previo", SIN_PLAZO, FONDO, ""),
]


def _copiar(raiz: Path, antes: bool, cambios: list[Cambio]) -> None:
    for cosa in ("app", "tests", "scripts", "migrations", "pruebas"):
        shutil.copytree(RAIZ / cosa, raiz / cosa, ignore=shutil.ignore_patterns("__pycache__"))
    for cosa in ("pyproject.toml", "alembic.ini", PLANO, "deploy/README.md"):
        (raiz / cosa).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(RAIZ / cosa, raiz / cosa)
    for suyo in DE_MASTER if antes else ():
        orden = ["git", "show", f"{ANTES}:{suyo}"]
        (raiz / suyo).write_bytes(
            subprocess.run(orden, cwd=RAIZ, check=True, capture_output=True).stdout
        )
    for archivo, texto, otro in cambios:
        entero = (raiz / archivo).read_text(encoding="utf-8")
        if entero.count(texto) != 1:
            raise SystemExit(f"{archivo}: el texto aparece {entero.count(texto)} veces: {texto!r}")
        (raiz / archivo).write_text(entero.replace(texto, otro), encoding="utf-8")


def _correr(numero: int, mutacion: Mutacion, antes: bool) -> str:
    return asyncio.run(_en_su_base(numero, mutacion, antes))


async def _en_su_base(numero: int, mutacion: Mutacion, antes: bool) -> str:
    from tests.bd_pruebas import base_desechable, url_de_pruebas

    nombre, cambios, archivo, cuales = mutacion
    with tempfile.TemporaryDirectory(prefix="carta-mut-") as carpeta:
        raiz = Path(carpeta)
        _copiar(raiz, antes, cambios)
        orden = [sys.executable, "-m", "pytest", archivo, "-q", "--tb=no", "-p", "no:cacheprovider"]
        if cuales:
            orden += ["-k", cuales]
        async with base_desechable(url_de_pruebas(), f"mut{numero}") as url:
            entorno = {**os.environ, "PYTHONPATH": str(raiz), "TEST_DATABASE_URL": url}
            corrida = subprocess.run(orden, cwd=raiz, env=entorno, capture_output=True, text=True)
    rojas = re.findall(r"^(?:FAILED|ERROR) (\S+)", corrida.stdout, re.M)
    fallan = sorted({roja.split("::")[1] for roja in rojas if "::" in roja})
    pasan = re.search(r"(\d+) passed", corrida.stdout)
    if not fallan and not pasan:
        final = corrida.stdout[-1500:] + corrida.stderr[-1500:]
        raise SystemExit(f"{nombre}: pytest no corrió ninguna prueba\n{final}")
    return "\t".join([nombre, str(len(fallan)), pasan[1] if pasan else "0", " · ".join(fallan)])


def main() -> int:
    bloque = sys.argv[1] if len(sys.argv) == 2 else ""
    if bloque not in ("antes", "rotos"):
        raise SystemExit(__doc__)
    antes = bloque == "antes"
    sanas: list[Mutacion] = [
        ("(sin romper nada)", [], archivo, "")
        for archivo in (POOL, ALARMA, FONDO, LISTA, RESPUESTAS, MIGRAR, NADA, PUERTA)
    ]
    lista = DE_ANTES if antes else [*sanas, *ROTOS]
    with ThreadPoolExecutor(A_LA_VEZ_ANTES if antes else A_LA_VEZ) as hilos:
        renglones = list(hilos.map(_correr, range(len(lista)), lista, [antes] * len(lista)))
    texto = "\n".join(["qué se rompió\tfallan\tpasan\tcuáles", *renglones]) + "\n"
    (AQUI / "salidas" / f"pruebas-{bloque}.tsv").write_text(texto, encoding="utf-8")
    print(texto)
    mal = [r for r in renglones if (r.split("\t")[1] == "0") != r.startswith("(sin romper nada)")]
    return 1 if mal else 0


if __name__ == "__main__":
    sys.exit(main())
