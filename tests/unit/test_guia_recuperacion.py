"""La guía para recuperar producción (`deploy/README.md` §8, T-4.37) se lee una sola vez, con prisa:
una sección que ya no existe, un botón o un mensaje que cambió de texto detiene a quien la sigue. Estas
pruebas la atan a lo que cita."""

import re
import subprocess
from pathlib import Path

import pytest

RAIZ = Path(__file__).resolve().parents[2]
GUIA = (RAIZ / "deploy" / "README.md").read_text(encoding="utf-8")
CITAN = [
    "scripts/restaurar.sh",
    "scripts/probar_restauracion.sh",
    "scripts/dia_perdido.py",
    "deploy/recuperacion/que_se_perdio.sql",
    "deploy/recuperacion/carta_de_antes.sql",
    "deploy/recuperacion/aceptaciones.sql",
    "deploy/railway/README.md",
    "docs/plan/05_Operacion.md",
    "docs/plan/perf/restauraciones.md",
]


def _secciones() -> dict[str, str]:
    """`8.6` → su texto, y `8` → el de toda la recuperación."""
    recuperacion = GUIA[GUIA.index("\n## 8. ") :]
    trozos = re.split(r"^### (8\.\d+) ", recuperacion, flags=re.MULTILINE)
    return {"8": recuperacion} | dict(zip(trozos[1::2], trozos[2::2], strict=True))


SECCIONES = _secciones()


# Lo que la guía entrecomilla en 8.4, 8.8 y 8.9 y no es un texto de la aplicación.
NO_SON_DE_LA_APP = {"da de baja", "LLAMA PRIMERO", "Rollback a `v0.1.0`"}


def _leer(ruta: str) -> str:
    return (RAIZ / ruta).read_text(encoding="utf-8")


def _normal(texto: str) -> str:
    return re.sub(r"\s+", " ", texto)


def _sin_comentarios(guion: str, comentario: tuple[str, ...] = ("#",)) -> str:
    """Lo que el guion ejecuta o dice. Un mensaje que sólo está en un comentario no sale nunca."""
    return "\n".join(r for r in guion.splitlines() if not r.lstrip().startswith(comentario))


@pytest.mark.parametrize("ruta", CITAN)
def test_las_secciones_que_citan_los_demas_existen(ruta: str) -> None:
    texto = (RAIZ / ruta).read_text(encoding="utf-8")
    citadas = set(re.findall(r"§(8(?:\.\d+)?)", texto)) if "deploy/README.md" in texto else set()
    if ruta == "docs/plan/05_Operacion.md":  # ahí «§8» a secas es la suya o la de otro documento
        citadas.discard("8")
    assert citadas <= SECCIONES.keys(), citadas - SECCIONES.keys()


def test_los_pasos_que_la_guia_cita_existen() -> None:
    pasos = {
        numero: {int(n) for n in re.findall(r"^(?:\*\*Paso )?(\d+)\. ", texto, flags=re.M)}
        for numero, texto in SECCIONES.items()
    }
    todo = SECCIONES["8"].replace("*", "")
    citas = re.findall(r"(8\.\d+), pasos? (\d+)", todo)
    citas += [(s, n) for n, s in re.findall(r"pasos? (\d+)(?: a \d+)? de (8\.\d+)", todo)]
    assert len(citas) >= 7
    assert [c for c in citas if int(c[1]) not in pasos[c[0]]] == []
    sueltas = set(re.findall(r"\b(8\.\d+)\b", SECCIONES["8"]))
    assert sueltas <= SECCIONES.keys()


@pytest.mark.parametrize("seccion", ["8.4", "8.8", "8.9"])
def test_los_textos_de_la_aplicacion_son_los_de_hoy(seccion: str) -> None:
    fuentes = _normal(
        " ".join(
            _sin_comentarios(a.read_text(encoding="utf-8"), ("//", "/*", "* "))
            for a in (RAIZ / "frontend" / "src").rglob("*.ts*")
            if ".test." not in a.name and "mocks" not in a.parts
        )
    )
    texto = SECCIONES[seccion]
    citados = set(re.findall(r"«([^»]+)»", texto)) - NO_SON_DE_LA_APP
    citados |= set(re.findall(r"[Pp]anel(?: del dueño)? → \*\*([^*]+)\*\*", texto))
    assert len(citados) >= 4
    assert {c for c in citados if c not in fuentes} == set()


def test_con_la_base_en_verde_se_reinicia_la_api_antes_de_restaurar() -> None:
    """Restaurar cuesta horas y los pedidos de ese rato; un worker que perdió el camino a la base se arregla
    con un reinicio (T-4.94)."""
    [renglon] = [
        r
        for r in SECCIONES["8.1"].splitlines()
        if r.startswith("| `/ready` dice `BASE_NO_DISPONIBLE` |")
    ]
    pasos = [
        "**En rojo, detenida o sin disco: 8.2.**",
        "En verde (**Active**): no restaures",
        "en **api** → **Deployments**",
        "**Restart**",
        "recarga `/ready`",
        '`"db":"ok"`',
        "¿Sigue igual? **8.2**",
    ]
    donde = [renglon.find(p) for p in pasos]
    assert -1 not in donde and donde == sorted(donde)
    assert '"BASE_NO_DISPONIBLE"' in _leer("app/api/salud.py")


def test_los_mensajes_de_restaurar_son_los_de_hoy() -> None:
    dice = _sin_comentarios(_leer("scripts/restaurar.sh"))
    filas = re.findall(r"^\s+\| («.+?») \|", SECCIONES["8.6"], flags=re.MULTILINE)
    tabla = [m for fila in filas for m in re.findall(r"«([^»]+)»", fila)]
    assert len(tabla) == 14
    for mensaje in [*tabla, "listo en ", "bajando "]:
        fijo = re.split(r" r2:| '…'", mensaje)[0]
        assert fijo in dice, mensaje


def test_los_errores_que_se_pegan_en_el_chat_no_llevan_datos_de_una_fila(tmp_path: Path) -> None:
    """La guía pide pegar lo que dice `restaurar.sh`: sale qué objeto falló, nunca el valor de la fila."""
    funcion = re.search(r"^sin_filas\(\) \{\n.*?^\}$", _leer("scripts/restaurar.sh"), re.M | re.S)
    assert funcion
    errores = tmp_path / "error"
    errores.write_text(
        'pg_restore: error: COPY failed for table "mesa": ERROR:  invalid input syntax for type uuid:'
        ' "valor-de-una-fila"\n'
        "DETAIL:  Failing row contains (valor-de-una-fila).\n"
        'CONTEXT:  COPY mesa, line 1, column id: "valor-de-una-fila"\n'
        'psql: error: connection to server at "algo.proxy.ejemplo", port 1 failed\n',
        encoding="utf-8",
    )
    corrida = subprocess.run(
        ["sh", "-c", f'{funcion[0]}\nsin_filas "$1" 15', "sh", str(errores)],
        env={"PATH": "/usr/bin:/bin", "PGHOST": "algo.proxy.ejemplo"},
        capture_output=True,
        text=True,
        check=True,
    )
    assert corrida.stdout == ""
    assert corrida.stderr.splitlines() == [
        'pg_restore: error: COPY failed for table "mesa": ERROR:  invalid input syntax for type uuid: …',
        'psql: error: connection to server at "(PGHOST)", port 1 failed',
    ]


def test_las_opciones_de_restaurar_que_cita_existen() -> None:
    dice = _sin_comentarios(_leer("scripts/restaurar.sh"))
    conoce = set(re.findall(r"^\s+(--[a-z-]+)(?:=\*)?\)", dice, flags=re.MULTILINE))
    ordenes = re.findall(r"/repo/scripts/restaurar\.sh (.+)", GUIA)
    assert len(ordenes) == 8
    for orden in ordenes:
        assert set(re.findall(r"--[a-z-]+", orden)) <= conoce, orden
        assert {"--entorno", "--llave", "--base"} <= set(re.findall(r"--[a-z-]+", orden)), orden


def test_los_enlaces_y_las_secciones_a_las_que_manda_existen() -> None:
    enlaces = re.findall(r"\]\((?!https?:)([^)]+)\)([^.;:|]{0,12})", SECCIONES["8"])
    assert len(enlaces) >= 11
    for enlace, detras in enlaces:
        ruta, _, ancla = enlace.partition("#")
        destino = (RAIZ / "deploy" / ruta).resolve()
        assert destino.exists(), enlace
        if destino.suffix != ".md":
            continue
        titulos = re.findall(r"^#+ (.+)$", destino.read_text(encoding="utf-8"), re.MULTILINE)
        anclas = {re.sub(r"[^\w -]", "", x.lower()).replace(" ", "-") for x in titulos}
        assert not ancla or ancla in anclas, enlace
        citada = re.match(r" §(\w+)", detras)
        assert not citada or any(x.startswith(f"{citada[1]}.") for x in titulos), enlace
    # Lo que cita de este mismo archivo por su nombre: «Desde GitHub», «Una sola vez», «Comprueba»…
    for numero, nombre in re.findall(r"(§?\d(?:\.\d+)?)(?:, | \()«([^»]+)»", SECCIONES["8"]):
        texto = SECCIONES.get(numero) or _seccion_del_archivo(numero.removeprefix("§"))
        assert re.search(rf"^(?:#+ |\*\*)?{re.escape(nombre)}", texto, re.MULTILINE), nombre


def _seccion_del_archivo(numero: str) -> str:
    trozos = re.split(r"^## (\d+)\. ", GUIA, flags=re.MULTILINE)
    return dict(zip(trozos[1::2], trozos[2::2], strict=True))[numero]


def test_los_pasos_de_la_seccion_7_que_cita_existen() -> None:
    pasos = {int(n) for n in re.findall(r"^(\d+)\. ", _seccion_del_archivo("7"), re.MULTILINE)}
    citas = re.findall(r"§7, pasos? (\d+)(?: [ay] (\d+))?", SECCIONES["8"])
    assert len(citas) >= 4
    assert {int(n) for cita in citas for n in cita if n} <= pasos


def test_lo_que_se_escribe_o_se_pulsa_en_la_operacion_existe() -> None:
    api = " ".join(a.read_text(encoding="utf-8") for a in (RAIZ / "app").rglob("*.py"))
    codigos = set(re.findall(r"`([A-Z]+_[A-Z_]+)`", SECCIONES["8.1"])) - {"RAILWAY_TOKEN"}
    assert len(codigos) >= 3
    assert {c for c in codigos if f'"{c}"' not in api} == set()

    publicar = _leer(".github/workflows/deploy.yml")
    for literal, en_el_workflow in {
        "**Despliegue a producción**": "name: Despliegue a producción\n",
        "en `etiqueta`": "\n      etiqueta:\n",
        "«Railway (produccion)…»": "\n    name: Railway (produccion)",
        "marca `produccion`": "name: produccion\n",
    }.items():
        assert literal in SECCIONES["8.7"], literal
        assert en_el_workflow in publicar, literal

    assert "«Railway (produccion)…» quedó en verde" in SECCIONES["8.3"]
    assert "lugar del que hay en `RAILWAY_TOKEN`" in SECCIONES["8.1"]
    assert "secrets.RAILWAY_TOKEN" in publicar

    assert "`respaldos/produccion/`" in SECCIONES["8.5"]
    assert "/respaldos/${ENTORNO}" in _sin_comentarios(_leer("deploy/respaldo/respaldar.sh"))
    assert "R2_BUCKET_PRIVADO=carta-privado-produccion" in _leer("deploy/railway/README.md")
    lista = _sin_comentarios(_leer("deploy/recuperacion/que_se_perdio.sql"), ("--",))
    assert "LLAMA PRIMERO" in lista


def test_ninguna_orden_restaura_en_una_base_que_las_pruebas_vacien() -> None:
    """Las pruebas VACÍAN toda base que lleve `test`: la que va a servir producción nunca lo lleva."""
    bases = re.findall(r"BASE ?= ?\"?(\S+?)[\"$]", SECCIONES["8.6"])
    assert bases and all(b.startswith("carta_restauracion_") for b in bases)
    assert "carta_test" not in SECCIONES["8"]


def test_las_ordenes_de_psql_apuntan_a_guiones_que_existen() -> None:
    ordenes = re.findall(r"-w /repo/(\S+) carta-respaldo psql .*-f (\S+)", SECCIONES["8"])
    assert sorted(guion for _, guion in ordenes) == [
        "carta_de_antes.sql",
        "que_se_perdio.sql",
        # El bloque listo para copiar trae éste: pegado por error con `v0.1.0` no hace daño, y el de
        # `v0.1.0` con `v0.2.0` quita pagos validados (T-4.62).
        "v0.2.0.sql",
    ]
    for carpeta, guion in ordenes:
        assert (RAIZ / carpeta / guion).is_file(), guion


@pytest.mark.ac("AC-47.15")
def test_la_carta_de_antes_sale_un_platillo_por_bloque() -> None:
    """En una tabla, 300 letras de «¿Qué lleva?» la hacen de más de 400 columnas: en la ventana los alérgenos salen
    cortados a la mitad, y de ahí se vuelven a capturar (T-4.82)."""
    (orden,) = re.findall(r"psql .*-f carta_de_antes\.sql", SECCIONES["8.6"])
    assert {"-x", "-A"} <= set(orden.split())
    assert "pager=off" in orden


@pytest.mark.ac("AC-47.15")
def test_lo_que_hay_que_revisar_de_una_carta_nombra_los_alergenos() -> None:
    """A quien es alérgico, un platillo que perdió su alérgeno no le avisa de nada, y un «Sin gluten» que se
    había quitado vuelve con la copia (T-4.82)."""
    vuelve = ("alérgenos", "etiquetas", "«¿Qué lleva?»")
    for seccion, renglon, dice in [
        # La carta impresa puede no traerlos: se miran en la copia.
        ("8.4", r"^\| Precios, .*$", ("alérgenos y lo demás, en una copia al lado",)),
        ("8.6", r"^ +Sale su carta.*$", ("alérgenos",)),
        ("8.8", r"^\| Cambió un precio.*$", vuelve),
        ("8.8", r"^> 4\. .*$", ("revisen", *vuelve)),
    ]:
        (hallado,) = re.findall(renglon, SECCIONES[seccion], re.M)
        for frase in dice:
            assert frase in hallado, (seccion, frase)


def test_a_quien_interrumpieron_por_un_solo_restaurante_no_se_le_manda_a_cambiar_la_base() -> None:
    """8.5 y 8.6 siguen en 8.7, que cambia la base de todos: quien iba por uno solo vuelve a 8.4 (T-4.82)."""
    aviso = GUIA[GUIA.index("**¿Te interrumpieron") : GUIA.index("\n### 8.1 ")]
    (fila,) = re.findall(
        r"^> \| \*\*Active\*\* \| La de antes, en los dos \| (.*) \|$", aviso, re.M
    )
    uno, todos = fila.split("¿La base no servía")
    assert "**8.4**" in uno and "**no hagas 8.7**" in uno and "8.5" not in uno and "8.6" not in uno
    # Los mismos casos que 8.3 manda a 8.4: con la carta mal en casi todos tampoco se cambia la base.
    assert "**un solo restaurante**, por unos pocos, o sólo estaba mal la carta?" in uno
    assert "**Sólo está mal la carta, o son pocos restaurantes" in SECCIONES["8.3"]
    assert "8.5 (desde «Comprueba») u 8.6" in todos


def test_una_carta_de_antes_vacia_y_un_error_mandan_a_sitios_distintos() -> None:
    """Qué contesta la consulta en cada caso lo mide `tests/integration/test_carta_de_antes.py` (T-4.82)."""
    (renglon,) = re.findall(r"^- \*\*Con una copia de Railway\*\*.*$", SECCIONES["8.4"], re.M)
    antes, vacia = renglon.split("¿Vacía?")
    assert antes.rstrip().endswith("¿`does not exist`? 8.12.")
    assert "levanta otra, más cercana al cambio" in vacia and "8.12" not in vacia
    # Por R2 es igual: el paso 6 dice cuántos platillos trae cada restaurante.
    paso = _paso("8.6", 7)
    assert "si ahí no sale o no tiene platillos, repite 5 a 7 con un archivo más cercano" in paso
    assert "(¿no hay? Haz el 8 y díselo a la maestra)" in paso  # la puerta no se queda abierta
    assert "%s platillos" in _leer("scripts/restaurar.sh")
    (lista,) = re.findall(r"^En GitHub abre ese archivo.*$", SECCIONES["8.8"], re.M)
    assert "¿`does not exist`? Si es la de antes, 8.12." in lista


@pytest.mark.ac("AC-47.15")
def test_donde_empieza_cada_platillo_es_la_primera_columna_del_guion() -> None:
    """Un salto de línea en blanco dentro de «¿Qué lleva?» parece el fin del platillo (T-4.82)."""
    guion = _leer("deploy/recuperacion/carta_de_antes.sql")
    (primera,) = re.findall(r'^SELECT .* AS "([^"]+)",$', guion, re.M)
    assert f"cada platillo empieza en `{primera}|`" in SECCIONES["8.6"]


def test_el_ensayo_no_manda_a_tocar_produccion_al_regresar_staging() -> None:
    """El paso 8 reusa «Regresar a la base de antes», que está escrito para producción: repite sus
    cambios para staging, o quien ensaya apaga producción (T-4.50)."""
    ensayo = SECCIONES["8.14"]
    paso = _normal(ensayo[ensayo.index("\n8. ") :].split("\n\n")[0])
    for frase in ("los cambios del paso 6", "selector en **staging**", "**Redeploy**"):
        assert frase in paso, frase
    assert "El workflow de producción no se toca" in paso


# --- Lo que Calvin pega para escoger y bajar el respaldo (T-4.50) --------------------------------

EJEMPLO = re.compile(
    r"daño el (\d+) a las (\d\d):(\d\d) \(te llaman a las (\d\d):(\d\d)\) → el (\d+) a las "
    r"(\d\d):(\d\d) UTC → `(\d{4}-\d\d-(\d\d)T(\d\d))`, que se hizo a las (\d\d):00\."
)


def _paso(seccion: str, numero: int) -> str:
    texto = SECCIONES[seccion]
    desde = texto.index(f"\n{numero}. ")
    hasta = texto.find(f"\n{numero + 1}. ", desde)
    return _normal(texto[desde : hasta if hasta > 0 else len(texto)])


def _fecha_admitida(fecha: str) -> bool:
    """El `case` de `restaurar.sh` que rechaza una fecha mal escrita, tal cual, con ésta."""
    bloques = re.findall(
        r'^  case "\$fecha" in\n.*?^  esac$', _leer("scripts/restaurar.sh"), re.M | re.S
    )
    (bloque,) = [b for b in bloques if "la fecha debe ser" in b]
    guion = f'fallo() {{ exit 9; }}\nfecha="$1"\n{bloque}\n'
    codigo = subprocess.run(["sh", "-c", guion, "sh", fecha], check=False).returncode
    assert codigo in (0, 9)
    return codigo == 0


def test_el_ejemplo_del_paso_5_cuadra_y_es_de_antes_del_dano() -> None:
    (dano, h, m, lh, lm, dia_utc, uh, um, fecha, dia_archivo, hora_archivo, hecho) = EJEMPLO.search(
        _paso("8.6", 5)
    ).groups()
    assert (lh, lm) > (h, m), "la llamada llega después del daño: son dos horas distintas"
    utc = int(h) + 6
    assert (int(uh), um) == (utc % 24, m) and int(dia_utc) == int(dano) + utc // 24
    assert (dia_archivo, hora_archivo) == (f"{int(dia_utc):02d}", uh), "el último de antes del daño"
    assert int(hecho) == (int(hora_archivo) - 6) % 24
    assert _fecha_admitida(fecha)


def test_la_fecha_y_la_base_que_se_pegan_las_admite_restaurar_sh() -> None:
    assert '$FECHA = "AAAA-MM-DDTHH"' in SECCIONES["8.6"]
    assert (
        '$BASE = "carta_restauracion_" + $FECHA.Replace("-", "").Replace("T", "_")'
        in SECCIONES["8.6"]
    )
    (linea,) = re.findall(r"^(FECHA=AAAA-MM-DDTHH; .*); echo \$BASE$", SECCIONES["8.12"], re.M)
    base = subprocess.run(
        ["bash", "-c", linea.replace("AAAA-MM-DDTHH", "2026-12-27T02") + '; echo "$BASE"'],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    assert base == "carta_restauracion_20261227_02"
    (patron,) = re.findall(r"grep -Eq '(\(\^\|_\)\(temporal[^']*)'", _leer("scripts/restaurar.sh"))
    assert re.search(patron, base)
    assert _fecha_admitida("2026-12-27T02") and not _fecha_admitida("AAAA-MM-DDTHH")


@pytest.mark.parametrize(
    ("seccion", "orden"),
    [
        ("8.6", "restaurar.sh $FECHA --entorno produccion "),
        ("8.12", 'restaurar.sh "$FECHA" --entorno produccion '),
        ("8.14", "restaurar.sh $FECHA --entorno staging "),
        ("8.14", 'restaurar.sh "$FECHA" --entorno staging '),
    ],
)
def test_la_orden_pasa_la_fecha_tal_cual(seccion: str, orden: str) -> None:
    assert orden in SECCIONES[seccion]


def test_lo_que_evita_restaurar_una_copia_con_el_dano() -> None:
    assert "Toma el primer archivo de esa hora." in _paso("8.6", 6)
    for frase in ("la última comanda", "**anteriores al daño, minutos incluidos**", "(en UTC)"):
        assert frase in _paso("8.6", 6), frase
    assert "**Nunca escribas `ultimo`**" in SECCIONES["8.6"]
    assert "**Bórralo antes de 30 días**" in SECCIONES["8.12"]


def test_el_minuto_en_que_no_estorba_el_respaldo() -> None:
    rollback = GUIA[GUIA.index("\n## 3. ") : GUIA.index("\n## 5. ")]
    assert "entre el minuto 10 y el 45" in _normal(rollback)
    assert "entre el minuto 10 y el 45" in _paso("8.7", 1)


def test_el_ensayo_se_hace_en_staging() -> None:
    assert "El selector de Railway, en **staging**" in _paso("8.14", 5)
    assert "en **staging** en todos los pasos" in _paso("8.14", 6)
