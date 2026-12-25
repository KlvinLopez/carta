"""T-0.1: la configuración normaliza el driver y rechaza secretos débiles fuera de desarrollo."""

import base64
import secrets

import pytest
from pydantic import ValidationError

from app.core.config import SECRET_KEY_DISTINTOS_MINIMOS, SECRET_KEY_LONGITUD_MINIMA, Settings
from tests.borde import SECRETO as SECRETO_DE_PRUEBAS_DEL_BORDE
from tests.push_pruebas import valor_de_llave

# Al azar en cada corrida (como `openssl rand -base64 32`): ninguna cadena con forma de llave
# en el repositorio (T-4.10) y con caracteres distintos de sobra (T-4.1).
SECRETO_FUERTE = secrets.token_urlsafe(32)
R2_COMPLETO = {
    "R2_ENDPOINT": "https://cuenta.r2.cloudflarestorage.com",
    "R2_ACCESS_KEY_ID": "id",
    "R2_SECRET_ACCESS_KEY": "secreta",
    "R2_BUCKET_PUBLICO": "carta-publico",
    "R2_BUCKET_PRIVADO": "carta-privado",
    "R2_URL_PUBLICA": "https://img.carta.cooking",
}
# Al azar en cada corrida: un valor fijo del repositorio no debe poder arrancar staging (C1).
SECRETO_DEL_BORDE = secrets.token_hex(32)


def crear(**valores: object) -> Settings:
    """Settings sin leer `.env`, para que las pruebas no dependan de la máquina."""
    if valores.get("ENTORNO") in ("staging", "produccion"):
        valores.setdefault("DOMINIO", "carta.cooking")  # fuera de desarrollo no vale localhost
        valores.setdefault("DOMINIO_PANEL", "panel.carta.cooking")  # obligatoria (T-4.39)
        valores.setdefault("SECRETO_DEL_BORDE", SECRETO_DEL_BORDE)  # obligatorio (T-2.8)
    return Settings(_env_file=None, **valores)  # type: ignore[call-arg]


@pytest.mark.parametrize(
    "url",
    [
        "postgresql://u:p@h:5432/db",
        "postgres://u:p@h:5432/db",
        "postgresql+asyncpg://u:p@h:5432/db",
    ],
)
def test_database_url_siempre_usa_asyncpg(url: str) -> None:
    s = crear(DATABASE_URL=url)
    assert s.DATABASE_URL == "postgresql+asyncpg://u:p@h:5432/db"
    assert s.database_url_sync == "postgresql://u:p@h:5432/db"


def test_secreto_de_ejemplo_se_acepta_en_desarrollo() -> None:
    s = crear(ENTORNO="desarrollo", SECRET_KEY="dev-secret-key")
    assert s.es_desarrollo


@pytest.mark.parametrize("entorno", ["staging", "produccion"])
@pytest.mark.parametrize(
    "secreto",
    [
        "dev-secret-key",
        "corto",
        "y" * (SECRET_KEY_LONGITUD_MINIMA - 1),
        # Largas pero triviales (T-4.1): menos de `SECRET_KEY_DISTINTOS_MINIMOS` caracteres
        # distintos.
        "a" * 64,
        "ab" * 32,
        "0123456789"[: SECRET_KEY_DISTINTOS_MINIMOS - 1] * 8,
        # La de .github/workflows/ci.yml es pública aunque mida más de 32.
        "clave-solo-para-ci-de-github-actions-sin-valor-real-0123456789",
    ],
)
def test_secreto_debil_falla_fuera_de_desarrollo(entorno: str, secreto: str) -> None:
    with pytest.raises(ValidationError, match="SECRET_KEY"):
        crear(ENTORNO=entorno, SECRET_KEY=secreto, **R2_COMPLETO)


def test_secreto_fuerte_arranca_en_produccion() -> None:
    s = crear(ENTORNO="produccion", SECRET_KEY=SECRETO_FUERTE, **R2_COMPLETO)
    assert not s.es_desarrollo


def test_variables_desconocidas_se_ignoran() -> None:
    # `ENTORNO` explícito: en CI el entorno trae `ENTORNO=pruebas` y `crear` sólo ignora `.env`.
    s = crear(ENTORNO="desarrollo", REDIS_URL="redis://no-existe", GEMMA_MODEL_PATH="/x")
    assert s.ENTORNO == "desarrollo"
    assert not hasattr(s, "REDIS_URL") and not hasattr(s, "GEMMA_MODEL_PATH")


def test_almacen_en_nube_solo_con_las_seis_variables() -> None:
    assert not crear().almacen_en_nube
    assert crear(**R2_COMPLETO).almacen_en_nube
    # Sólo el origen público: el almacén local arma sus URL con él (desarrollo).
    assert not crear(R2_URL_PUBLICA="http://localhost:9000/fotos").almacen_en_nube


# ---------------------------------------------------------------------------
# T-1.4 · fuera de desarrollo, R2 completo (la imagen no puede escribir en /app)
# ---------------------------------------------------------------------------


@pytest.mark.ac("AC-17.2")
@pytest.mark.parametrize("entorno", ["staging", "produccion"])
@pytest.mark.parametrize("falta", [None, *R2_COMPLETO])
def test_staging_y_produccion_no_arrancan_sin_r2(entorno: str, falta: str | None) -> None:
    valores = {k: v for k, v in R2_COMPLETO.items() if k != falta} if falta else {}
    with pytest.raises(ValidationError, match="R2_") as error:
        crear(ENTORNO=entorno, SECRET_KEY=SECRETO_FUERTE, **valores)
    mensaje = str(error.value)
    assert "ALMACEN_LOCAL_RUTA" in mensaje
    if falta:
        assert falta in mensaje.split("Faltan ")[1].split(" para")[0]


@pytest.mark.parametrize("entorno", ["staging", "produccion"])
def test_las_r2_vacias_cuentan_como_ausentes(entorno: str) -> None:
    """`.env.example` las trae vacías: en staging eso es «falta», no un R2 con texto vacío."""
    with pytest.raises(ValidationError, match="R2_ENDPOINT"):
        crear(ENTORNO=entorno, SECRET_KEY=SECRETO_FUERTE, **{**R2_COMPLETO, "R2_ENDPOINT": "  "})


@pytest.mark.parametrize("falta", [k for k in R2_COMPLETO if k != "R2_URL_PUBLICA"])
def test_medio_r2_falla_tambien_en_desarrollo(falta: str) -> None:
    valores = {k: v for k, v in R2_COMPLETO.items() if k != falta}
    with pytest.raises(ValidationError, match=falta):
        crear(ENTORNO="desarrollo", **valores)


def test_desarrollo_sin_r2_usa_el_almacen_local() -> None:
    s = crear(ENTORNO="desarrollo", **{k: "" for k in R2_COMPLETO})
    assert not s.almacen_en_nube
    assert s.R2_ENDPOINT is None and s.R2_URL_PUBLICA is None


def test_r2_url_publica_por_https_fuera_de_desarrollo_y_sin_barra_final() -> None:
    with pytest.raises(ValidationError, match="https"):
        crear(
            ENTORNO="staging",
            SECRET_KEY=SECRETO_FUERTE,
            **{**R2_COMPLETO, "R2_URL_PUBLICA": "http://img.carta.cooking"},
        )
    s = crear(**{**R2_COMPLETO, "R2_URL_PUBLICA": "https://img.carta.cooking/"})
    assert s.R2_URL_PUBLICA == "https://img.carta.cooking"


def test_la_llave_secreta_de_r2_no_sale_en_repr() -> None:
    s = crear(**R2_COMPLETO)
    assert "secreta" not in repr(s)
    assert s.R2_SECRET_ACCESS_KEY is not None
    assert s.R2_SECRET_ACCESS_KEY.get_secret_value() == "secreta"


def test_la_llave_de_avisos_es_opcional_y_no_sale_en_repr() -> None:
    """T-4.59, ADR-025 §6: sin ella los avisos al teléfono están apagados."""
    assert crear(AVISOS_LLAVE="").AVISOS_LLAVE is None
    valor = valor_de_llave()
    s = crear(AVISOS_LLAVE=f" {valor}\n")
    assert s.AVISOS_LLAVE is not None and s.AVISOS_LLAVE.get_secret_value() == valor
    assert valor not in repr(s)


@pytest.mark.parametrize("entorno", ["desarrollo", "produccion"])
def test_con_una_llave_de_avisos_que_no_sirve_no_arranca_y_dice_por_que(entorno: str) -> None:
    """La mitad de la llave es la errata más probable al pegarla (Spec 007 §6, paso B.5)."""
    base = {"ENTORNO": entorno, "SECRET_KEY": SECRETO_FUERTE}
    if entorno == "produccion":
        base |= R2_COMPLETO
    valor = valor_de_llave()
    for malo, motivo in (
        (valor[:-3], "no es base64"),
        (valor[:32], "mide 24 bytes"),
        (base64.b64encode(b"a" * 32).decode(), "no es al azar"),
    ):
        with pytest.raises(ValidationError) as error:
            crear(**{**base, "AVISOS_LLAVE": malo})
        dicho = str(error.value) + repr(error.value)
        assert "AVISOS_LLAVE" in dicho and motivo in dicho and "44 caracteres" in dicho
        assert malo not in dicho and malo[:12] not in dicho


def test_la_llave_de_avisos_no_es_la_de_firma() -> None:
    valor = valor_de_llave()
    with pytest.raises(ValidationError, match="la misma que SECRET_KEY") as error:
        crear(SECRET_KEY=valor, AVISOS_LLAVE=valor)
    assert valor not in str(error.value)


def test_un_error_de_arranque_no_vuelca_secretos() -> None:
    """Revisión A4: el `ValidationError` imprimía `input_value={…}` con la cola de los
    secretos en el log del despliegue."""
    centinelas = {
        "R2_SECRET_ACCESS_KEY": "CENTINELA-R2-SECRETO",
        "ANTHROPIC_API_KEY": "CENTINELA-ANTHROPIC-VALOR",
        "CLOUDFLARE_API_TOKEN": "CENTINELA-CLOUDFLARE",
    }
    casos = [
        {"ENTORNO": "staging", "SECRET_KEY": SECRETO_FUERTE, "R2_ENDPOINT": "https://x"},
        {
            "ENTORNO": "produccion",
            "SECRET_KEY": SECRETO_FUERTE,
            **R2_COMPLETO,
            "R2_URL_PUBLICA": "http://img.carta.cooking",
        },
        {"ENTORNO": "staging", "SECRET_KEY": "corto", **R2_COMPLETO},
    ]
    for caso in casos:
        with pytest.raises(ValidationError) as error:
            crear(**{**caso, **centinelas})
        texto = str(error.value) + repr(error.value)
        for valor in centinelas.values():
            assert valor not in texto
            assert valor[-8:] not in texto


# --- DOMINIO: va en el QR impreso (revisión de T-1.5, A4) -------------------------------


@pytest.mark.parametrize(
    ("escrito", "guardado"),
    [
        ("carta.cooking", "carta.cooking"),
        ("  Carta.Cooking ", "carta.cooking"),
        ("staging.carta.cooking", "staging.carta.cooking"),
        ("localhost:8000", "localhost:8000"),
        ("192.168.1.5:8000", "192.168.1.5:8000"),
    ],
)
def test_dominio_valido_se_normaliza(escrito: str, guardado: str) -> None:
    assert crear(ENTORNO="desarrollo", DOMINIO=escrito).DOMINIO == guardado


@pytest.mark.parametrize(
    "dominio",
    [
        "https://carta.cooking",
        "http://carta.cooking",
        "carta.cooking/",
        "carta.cooking/m",
        "carta cooking",
        "",
        "-carta.cooking",
        "carta.cooking.",
        "user@carta.cooking",
        "carta.cooking:abc",
    ],
)
def test_dominio_con_esquema_barras_o_espacios_se_rechaza(dominio: str) -> None:
    with pytest.raises(ValidationError, match="DOMINIO"):
        crear(ENTORNO="desarrollo", DOMINIO=dominio)


@pytest.mark.parametrize("entorno", ["staging", "produccion"])
@pytest.mark.parametrize(
    "dominio",
    [
        "localhost",
        "localhost:8000",
        "carta",
        "127.0.0.1",
        "10.0.0.5",
        "192.168.1.5",
        "api.localhost",
        "carta.internal",
        "[::1]",
    ],
)
def test_fuera_de_desarrollo_el_dominio_debe_ser_publico(entorno: str, dominio: str) -> None:
    with pytest.raises(ValidationError, match="DOMINIO"):
        crear(ENTORNO=entorno, SECRET_KEY=SECRETO_FUERTE, DOMINIO=dominio, **R2_COMPLETO)


def test_un_dominio_publico_arranca_en_produccion() -> None:
    s = crear(
        ENTORNO="produccion", SECRET_KEY=SECRETO_FUERTE, DOMINIO="carta.cooking", **R2_COMPLETO
    )
    assert s.DOMINIO == "carta.cooking"


@pytest.mark.parametrize("entorno", ["staging", "produccion"])
@pytest.mark.parametrize(
    ("variable", "valor"),
    [
        ("DOMINIO", "carta.cooking:8443"),
        ("DOMINIO", "carta.cooking:443"),
        ("DOMINIO_PANEL", "panel.carta.cooking:8443"),
    ],
)
def test_fuera_de_desarrollo_un_dominio_con_puerto_no_arranca(
    entorno: str, variable: str, valor: str
) -> None:
    with pytest.raises(ValidationError, match=f"{variable}='{valor}' lleva puerto"):
        crear(ENTORNO=entorno, SECRET_KEY=SECRETO_FUERTE, **{variable: valor}, **R2_COMPLETO)


# --- DOMINIO_PANEL: la dirección del panel del dueño (T-4.39, ADR-023 §1) ----------------


@pytest.mark.ac("AC-43.5")
@pytest.mark.parametrize("entorno", ["staging", "produccion"])
def test_sin_la_direccion_del_panel_no_arranca_y_dice_cual_falta(entorno: str) -> None:
    valores: dict[str, object] = {
        "ENTORNO": entorno,
        "SECRET_KEY": SECRETO_FUERTE,
        "DOMINIO": "carta.cooking",
        "SECRETO_DEL_BORDE": SECRETO_DEL_BORDE,
        **R2_COMPLETO,
    }
    with pytest.raises(ValidationError, match=f"Falta DOMINIO_PANEL para ENTORNO={entorno}"):
        Settings(_env_file=None, **valores)  # type: ignore[call-arg, arg-type]
    # Con ella, arranca: es lo único que faltaba.
    valores["DOMINIO_PANEL"] = "panel.carta.cooking"
    listo = Settings(_env_file=None, **valores)  # type: ignore[call-arg, arg-type]
    assert listo.DOMINIO_PANEL == "panel.carta.cooking"


@pytest.mark.ac("AC-43.5")
@pytest.mark.parametrize("entorno", ["desarrollo", "pruebas", "staging", "produccion"])
@pytest.mark.parametrize(
    ("carta", "panel"),
    [
        ("carta.cooking", "carta.cooking"),
        ("carta.cooking", " Carta.Cooking "),
        ("carta.cooking", "carta.cooking:8443"),  # el puerto no las distingue
        ("carta.cooking:443", "carta.cooking"),
    ],
)
def test_la_misma_direccion_para_las_dos_no_arranca(entorno: str, carta: str, panel: str) -> None:
    with pytest.raises(ValidationError, match="DOMINIO_PANEL=.*la misma dirección que DOMINIO"):
        crear(
            ENTORNO=entorno,
            SECRET_KEY=SECRETO_FUERTE,
            DOMINIO=carta,
            DOMINIO_PANEL=panel,
            **R2_COMPLETO,
        )


@pytest.mark.ac("AC-43.5")
@pytest.mark.parametrize("entorno", ["staging", "produccion"])
@pytest.mark.parametrize("panel", ["panel.localhost", "panel", "127.0.0.1", "panel.internal"])
def test_fuera_de_desarrollo_la_direccion_del_panel_es_publica(entorno: str, panel: str) -> None:
    with pytest.raises(ValidationError, match="DOMINIO_PANEL="):
        crear(ENTORNO=entorno, SECRET_KEY=SECRETO_FUERTE, DOMINIO_PANEL=panel, **R2_COMPLETO)


@pytest.mark.ac("AC-43.5")
@pytest.mark.parametrize(
    ("carta", "panel"),
    [
        ("carta.cooking", "panel.carta.coking"),
        ("carta.cooking", "panel.cart.cooking"),
        ("carta.cooking", "carta.cooking.ejemplo.mx"),
        ("carta.cooking", "panelcarta.cooking"),
        ("staging.carta.cooking", "panel-staging.carta-cooking.mx"),
    ],
)
def test_una_errata_en_el_panel_no_manda_al_dueno_a_otro_dominio(carta: str, panel: str) -> None:
    """La carta redirige ahí el enlace de acceso con su código: quien tuviera ese dominio entraría
    a la cuenta del dueño."""
    for entorno in ("staging", "produccion"):
        with pytest.raises(ValidationError, match="DOMINIO_PANEL=.*no es del mismo dominio"):
            crear(
                ENTORNO=entorno,
                SECRET_KEY=SECRETO_FUERTE,
                DOMINIO=carta,
                DOMINIO_PANEL=panel,
                **R2_COMPLETO,
            )
    # En local cada quien usa los nombres que quiera.
    for entorno in ("desarrollo", "pruebas"):
        assert crear(ENTORNO=entorno, DOMINIO=carta, DOMINIO_PANEL=panel).DOMINIO_PANEL == panel


@pytest.mark.ac("AC-43.5")
@pytest.mark.parametrize(
    ("entorno", "carta", "panel"),
    [
        ("staging", "staging.carta.cooking", "panel-staging.carta.cooking"),
        ("produccion", "carta.cooking", "panel.carta.cooking"),
    ],
)
def test_los_nombres_de_la_guia_arrancan(entorno: str, carta: str, panel: str) -> None:
    s = crear(
        ENTORNO=entorno,
        SECRET_KEY=SECRETO_FUERTE,
        DOMINIO=carta,
        DOMINIO_PANEL=panel,
        **R2_COMPLETO,
    )
    assert (s.DOMINIO, s.DOMINIO_PANEL) == (carta, panel)


@pytest.mark.parametrize(
    "panel", ["https://panel.carta.cooking", "panel.carta.cooking/", "", "panel.carta.cooking."]
)
def test_la_direccion_del_panel_es_solo_el_host_y_el_error_la_nombra(panel: str) -> None:
    with pytest.raises(ValidationError, match="DOMINIO_PANEL debe ser sólo el host"):
        crear(ENTORNO="desarrollo", DOMINIO_PANEL=panel)
    assert crear(DOMINIO_PANEL=" Panel.Carta.Cooking ").DOMINIO_PANEL == "panel.carta.cooking"


def test_en_desarrollo_el_panel_vive_en_panel_localhost(monkeypatch: pytest.MonkeyPatch) -> None:
    for variable in ("DOMINIO", "DOMINIO_PANEL"):
        monkeypatch.delenv(variable, raising=False)
    s = crear(ENTORNO="desarrollo")
    assert (s.DOMINIO, s.DOMINIO_PANEL) == ("localhost", "panel.localhost")


def test_la_url_del_qr_se_arma_con_el_dominio(monkeypatch: pytest.MonkeyPatch) -> None:
    from app.core import enlaces

    monkeypatch.setattr(enlaces.settings, "DOMINIO", "carta.cooking")
    assert enlaces.url_de_mesa("abc_DEF-123") == "https://carta.cooking/m/abc_DEF-123"


# ---------------------------------------------------------------------------
# T-2.8: el secreto del borde
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("entorno", ["staging", "produccion"])
@pytest.mark.parametrize("valor", [None, "", "   "])
def test_staging_y_produccion_no_arrancan_sin_secreto_del_borde(
    entorno: str, valor: str | None
) -> None:
    with pytest.raises(ValidationError, match="Falta SECRETO_DEL_BORDE"):
        crear(ENTORNO=entorno, SECRET_KEY=SECRETO_FUERTE, SECRETO_DEL_BORDE=valor, **R2_COMPLETO)


@pytest.mark.parametrize("entorno", ["desarrollo", "pruebas"])
def test_en_desarrollo_y_pruebas_el_secreto_del_borde_puede_ir_vacio(entorno: str) -> None:
    assert crear(ENTORNO=entorno).SECRETO_DEL_BORDE is None
    assert crear(ENTORNO=entorno, SECRETO_DEL_BORDE="").SECRETO_DEL_BORDE is None


@pytest.mark.parametrize(
    "valor",
    [
        "b" * 31,  # corto
        "b" * 257,  # largo
        "b" * 32 + " b",  # espacio
        "b" * 32 + ",b",  # coma: dos valores en una cabecera
        "b" * 32 + "ñ",  # no ASCII
        "b" * 32 + "\tb",  # control (los blancos de los extremos se quitan, como en HTTP)
    ],
)
def test_el_secreto_del_borde_tiene_forma_de_secreto(valor: str) -> None:
    with pytest.raises(ValidationError, match="SECRETO_DEL_BORDE debe tener"):
        crear(ENTORNO="pruebas", SECRETO_DEL_BORDE=valor)


@pytest.mark.parametrize("nombre", ["SECRETO_DEL_BORDE", "SECRETO_DEL_BORDE_NUEVO"])
def test_el_secreto_del_borde_no_es_el_de_firma(nombre: str) -> None:
    fuerte = secrets.token_hex(32)
    with pytest.raises(ValidationError, match="igual a SECRET_KEY"):
        crear(ENTORNO="pruebas", SECRET_KEY=fuerte, **{nombre: fuerte})


@pytest.mark.parametrize("nombre", ["SECRETO_DEL_BORDE", "SECRETO_DEL_BORDE_NUEVO"])
@pytest.mark.parametrize(
    "valor",
    [
        SECRETO_DE_PRUEBAS_DEL_BORDE,  # tests/borde.py: está en el repositorio
        "valor-del-borde-que-jamas-debe-verse-0123456789",  # tests/unit/test_railway.py
        "clave-solo-para-ci-de-github-actions-sin-valor-real-0123456789",
    ],
)
def test_el_secreto_del_borde_no_es_uno_publicado(nombre: str, valor: str) -> None:
    """C1 de la revisión de T-2.8: lo que está en el repositorio no arranca staging."""
    with pytest.raises(ValidationError, match="de ejemplo"):
        crear(ENTORNO="staging", SECRET_KEY=SECRETO_FUERTE, **R2_COMPLETO, **{nombre: valor})


@pytest.mark.parametrize("nombre", ["SECRETO_DEL_BORDE", "SECRETO_DEL_BORDE_NUEVO"])
@pytest.mark.parametrize("valor", ["a" * 32, "ab" * 20, "0123456" * 6, "+/=_-ab" * 6])
def test_el_secreto_del_borde_no_es_trivial(nombre: str, valor: str) -> None:
    """C1: menos de 8 caracteres distintos ([supuesto] escrito en `config.py`)."""
    with pytest.raises(ValidationError, match="es trivial"):
        crear(ENTORNO="pruebas", **{nombre: valor})


def test_con_ocho_caracteres_distintos_basta() -> None:
    # Al azar (ronda 2, C2): ocho caracteres distintos, repetidos hasta 32.
    ocho = "".join(secrets.SystemRandom().sample("0123456789abcdef", 8))
    assert crear(ENTORNO="pruebas", SECRETO_DEL_BORDE=ocho * 4).SECRETO_DEL_BORDE


def test_el_nuevo_de_una_rotacion_es_opcional_y_no_sustituye_al_vigente() -> None:
    """C3: `SECRETO_DEL_BORDE_NUEVO` sólo durante una rotación; sin el vigente, staging no
    arranca aunque esté el nuevo."""
    nuevo = secrets.token_hex(32)
    s = crear(ENTORNO="staging", SECRET_KEY=SECRETO_FUERTE, **R2_COMPLETO)
    assert s.SECRETO_DEL_BORDE_NUEVO is None
    s = crear(
        ENTORNO="staging", SECRET_KEY=SECRETO_FUERTE, SECRETO_DEL_BORDE_NUEVO=nuevo, **R2_COMPLETO
    )
    assert s.SECRETO_DEL_BORDE_NUEVO is not None
    with pytest.raises(ValidationError, match="Falta SECRETO_DEL_BORDE"):
        crear(
            ENTORNO="staging",
            SECRET_KEY=SECRETO_FUERTE,
            SECRETO_DEL_BORDE=None,
            SECRETO_DEL_BORDE_NUEVO=nuevo,
            **R2_COMPLETO,
        )


def test_el_secreto_del_borde_nunca_sale_en_un_error_ni_en_repr() -> None:
    centinela = "CENTINELABORDE" + "z" * 30
    for caso in (
        {"ENTORNO": "pruebas", "SECRETO_DEL_BORDE": centinela + ","},
        {"ENTORNO": "pruebas", "SECRETO_DEL_BORDE_NUEVO": centinela + ","},
        {"ENTORNO": "pruebas", "SECRETO_DEL_BORDE_NUEVO": "CENTINELABORDE"},
        {"ENTORNO": "pruebas", "SECRET_KEY": centinela, "SECRETO_DEL_BORDE": centinela},
        {"ENTORNO": "staging", "SECRET_KEY": "corto", "SECRETO_DEL_BORDE": centinela},
    ):
        with pytest.raises(ValidationError) as error:
            crear(**caso)
        texto = str(error.value) + repr(error.value)
        assert "CENTINELABORDE" not in texto
    s = crear(ENTORNO="pruebas", SECRETO_DEL_BORDE=centinela)
    assert "CENTINELABORDE" not in repr(s) + str(s) + str(s.model_dump())


@pytest.mark.parametrize("entorno", ["pruebas", "staging", "produccion"])
@pytest.mark.parametrize("valor", ["", "   "])
def test_el_nuevo_vacio_equivale_a_ausente(entorno: str, valor: str) -> None:
    """Ronda 2, B5 (M25): `SECRETO_DEL_BORDE_NUEVO` vaciado en el panel en vez de borrado no
    tumba la API: es lo mismo que no tenerla."""
    extra = {"SECRET_KEY": SECRETO_FUERTE, **R2_COMPLETO} if entorno != "pruebas" else {}
    s = crear(ENTORNO=entorno, SECRETO_DEL_BORDE_NUEVO=valor, **extra)
    assert s.SECRETO_DEL_BORDE_NUEVO is None


@pytest.mark.parametrize("entorno", ["staging", "produccion"])
def test_secret_key_por_caracteres_distintos(entorno: str) -> None:
    """Con literales fijos (revisión A6): 32 caracteres con 9 distintos no arranca; con 10
    exactos, sí. Valores triviales a propósito: no tienen forma de llave."""
    nueve = ("abcdefghi" * 4)[:32]
    diez = ("abcdefghij" * 4)[:32]
    assert len(set(nueve)) == 9 and len(set(diez)) == 10
    with pytest.raises(ValidationError, match="SECRET_KEY"):
        crear(ENTORNO=entorno, SECRET_KEY=nueve, **R2_COMPLETO)
    assert crear(ENTORNO=entorno, SECRET_KEY=diez, **R2_COMPLETO).SECRET_KEY == diez


def test_el_limite_de_admin_por_ip_solo_se_cambia_en_desarrollo_y_pruebas() -> None:
    """La prueba de contrato de la CI lo sube; en staging y producción rige 04_API_Spec §1.5."""
    assert (
        crear(ENTORNO="desarrollo", LIMITE_ADMIN_POR_IP=1_000_000).LIMITE_ADMIN_POR_IP == 1_000_000
    )
    with pytest.raises(ValidationError, match="LIMITE_ADMIN_POR_IP"):
        crear(ENTORNO="staging", SECRET_KEY=SECRETO_FUERTE, LIMITE_ADMIN_POR_IP=601, **R2_COMPLETO)
    assert (
        crear(ENTORNO="produccion", SECRET_KEY=SECRETO_FUERTE, **R2_COMPLETO).LIMITE_ADMIN_POR_IP
        == 600
    )
