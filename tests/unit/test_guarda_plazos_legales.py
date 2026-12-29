"""La guarda de los 30 días del despliegue (ADR-027 §5, T-4.112), con un historial de despliegues
inventado: nunca se llama a GitHub."""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
import urllib.error
from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import pytest

from app.core import versiones_legales as v
from scripts import guarda_plazos_legales as guarda

RAIZ = Path(__file__).resolve().parents[2]
DEPLOY = RAIZ / ".github" / "workflows" / "deploy.yml"
REPO = "dueno/carta"
HOY = date(2027, 2, 20)
DESDE = date(2027, 3, 22)  # 30 días después del 20 de febrero
NUEVO, VIEJO, RECHAZADO = "a" * 40, "b" * 40, "c" * 40


def version(texto: str = "terminos", numero: int = 2, **mas: Any) -> v.Version:
    return v.Version(
        texto=texto,
        version=numero,
        desde=mas.pop("desde", DESDE),
        anunciada_el=mas.pop("anunciada_el", date(2027, 2, 1)),
        huella=mas.pop("huella", "0" * 64),
        motivo=mas.pop("motivo", "cambio"),
        urgente=mas.pop("urgente", None),
        pide_aceptar=False,
        que_cambia="algo",
    )


NUEVA = "con ?version="  # como lo escribe hoy `deploy.yml`


@dataclass
class Despliegue:
    llevo: str  # el commit que se subió
    indice: tuple[v.Version, ...]
    estados: list[tuple[str, str]]
    sha: str | None = None  # el de la corrida; si no se dice, el mismo
    url: str | None = NUEVA

    def direccion(self) -> str | None:
        return f"https://carta.cooking/?version={self.llevo}" if self.url == NUEVA else self.url


class GitHub:
    """Despliegues, etiquetas e índice por commit como los contesta la API."""

    def __init__(
        self,
        *despliegues: tuple[str, tuple[v.Version, ...], list[tuple[str, str]]] | Despliegue,
        etiquetas: dict[str, str] | None = None,
        indices: dict[str, tuple[v.Version, ...]] | None = None,
    ):
        self.despliegues = [d if isinstance(d, Despliegue) else Despliegue(*d) for d in despliegues]
        self.etiquetas = etiquetas or {}
        self.indices = {d.llevo: d.indice for d in self.despliegues} | (indices or {})
        self.peticiones: list[str] = []

    def __call__(self, ruta: str, crudo: bool) -> bytes | None:
        self.peticiones.append(ruta)
        if ruta.startswith(f"/repos/{REPO}/deployments?environment=produccion&"):
            return json.dumps(
                [{"id": i, "sha": d.sha or d.llevo} for i, d in enumerate(self.despliegues)]
            ).encode()
        if estados := re.match(rf"/repos/{REPO}/deployments/(\d+)/statuses\?", ruta):
            despliegue = self.despliegues[int(estados[1])]
            return json.dumps(
                [
                    {
                        "state": estado,
                        "created_at": cuando,
                        "environment_url": despliegue.direccion(),
                    }
                    for estado, cuando in despliegue.estados
                ]
            ).encode()
        if ruta.startswith(f"/repos/{REPO}/tags?"):
            return json.dumps(
                [{"name": n, "commit": {"sha": sha}} for n, sha in self.etiquetas.items()]
            ).encode()
        contenido = re.match(rf"/repos/{REPO}/contents/{guarda.INDICE}\?ref=(\w+)$", ruta)
        assert contenido and crudo, ruta
        indice = self.indices[contenido[1]]
        return v.escribir_indice(indice).encode() if indice else None


def revisar(versiones: tuple[v.Version, ...], github: GitHub, dia: date = HOY) -> list[str]:
    return guarda.revisar(versiones, NUEVO, github, REPO, dia)


def exito(dia: str) -> list[tuple[str, str]]:
    return [("in_progress", f"{dia}T17:00:00Z"), ("success", f"{dia}T18:00:00Z")]


@pytest.mark.ac("AC-49.24")
def test_sin_historial_los_30_dias_cuentan_desde_hoy() -> None:
    assert revisar((version(),), GitHub()) == []
    (problema,) = revisar((version(),), GitHub(), HOY + timedelta(days=1))
    assert "menos de 30 días" in problema and "2027-02-21" in problema


@pytest.mark.ac("AC-49.24")
def test_cuentan_desde_el_primer_despliegue_que_la_llevaba() -> None:
    github = GitHub((VIEJO, (version(),), exito("2027-02-20")))
    assert revisar((version(),), github, HOY + timedelta(days=20)) == []


@pytest.mark.ac("AC-49.24")
@pytest.mark.parametrize("estados", [[], [("failure", "2027-02-20T18:00:00Z")],
                                     [("waiting", "2027-02-20T18:00:00Z")]])  # fmt: skip
def test_una_etiqueta_rechazada_o_fallida_no_es_un_aviso(estados: list[tuple[str, str]]) -> None:
    github = GitHub((RECHAZADO, (version(),), estados))
    assert revisar((version(),), github, HOY + timedelta(days=7))


@pytest.mark.ac("AC-49.24")
def test_aprobar_una_semana_despues_no_llega_a_los_30_dias() -> None:
    assert revisar((version(),), GitHub((VIEJO, (), exito("2027-02-19"))), HOY + timedelta(days=7))


@pytest.mark.ac("AC-49.24")
def test_la_fecha_es_la_del_exito_en_el_centro_de_mexico() -> None:
    # 05:00 UTC del 21 todavía es 20 en México.
    a_tiempo = GitHub((VIEJO, (version(),), [("success", "2027-02-21T05:00:00Z")]))
    assert revisar((version(),), a_tiempo, date(2027, 3, 1)) == []
    tarde = GitHub((VIEJO, (version(),), [("success", "2027-02-21T06:00:00Z")]))
    assert revisar((version(),), tarde, date(2027, 3, 1))


@pytest.mark.ac("AC-49.24")
def test_volver_a_un_commit_que_ya_estuvo_en_produccion_pasa_siempre() -> None:
    github = GitHub((NUEVO, (version(),), exito("2027-03-21")))
    assert revisar((version(),), github, date(2027, 6, 1)) == []


@pytest.mark.ac("AC-49.24")
def test_adelantar_la_fecha_o_cambiar_el_texto_vuelve_a_empezar_la_cuenta() -> None:
    github = GitHub((VIEJO, (version(),), exito("2027-02-20")))
    assert revisar((version(desde=DESDE - timedelta(days=1)),), github, date(2027, 3, 1))
    assert revisar((version(huella="1" * 64),), github, date(2027, 3, 1))
    # Atrasarla da más aviso: cuenta desde la primera.
    assert revisar((version(desde=DESDE + timedelta(days=9)),), github, date(2027, 3, 1)) == []


@pytest.mark.ac("AC-49.24")
def test_anunciada_para_mayo_y_adelantada_a_abril_con_22_dias_no_pasa() -> None:
    """Se vio el 1 de febrero que valdría el 1 de mayo. El 10 de marzo se adelanta al 1 de abril:
    quien lo vio no sabía esa fecha, así que la cuenta empieza de nuevo y faltan días."""
    vista = version(desde=date(2027, 5, 1))
    github = GitHub((VIEJO, (vista,), exito("2027-02-01")))
    adelantada = version(desde=date(2027, 4, 1))
    (problema,) = revisar((adelantada,), github, date(2027, 3, 10))
    assert "se avisa desde el 2027-03-10" in problema


@pytest.mark.ac("AC-49.24")
def test_una_fecha_ya_pasada_que_nadie_vio_no_sale() -> None:
    assert revisar((version(desde=HOY - timedelta(days=1)),), GitHub())


@pytest.mark.ac("AC-49.27")
def test_el_proveedor_sin_urgencia_tambien_y_el_urgente_no() -> None:
    cerca = HOY + timedelta(days=1)
    assert revisar((version("aviso-del-personal", motivo="proveedor", desde=cerca),), GitHub())
    urgente = version("aviso-del-personal", motivo="proveedor", desde=cerca, urgente="Falló")
    assert revisar((urgente,), GitHub()) == []


@pytest.mark.ac("AC-49.24")
def test_sin_nada_que_pida_30_dias_no_pregunta_a_github() -> None:
    github = GitHub()
    versiones = (version(numero=1, motivo="primera"), version("acerca", desde=HOY))
    assert revisar(versiones, github) == [] and github.peticiones == []


CORRIDA = "d" * 40  # la punta de master cuando se lanzó a mano


@pytest.mark.ac("AC-49.24")
def test_un_commit_que_solo_era_la_punta_de_master_no_estuvo_en_produccion() -> None:
    """Se volvió a una etiqueta vieja con «Run workflow»: el `sha` del despliegue es el de NUEVO,
    pero lo que salió fue VIEJO. Nadie vio los términos nuevos."""
    github = GitHub(
        Despliegue(VIEJO, (), exito("2027-02-01"), sha=NUEVO), indices={NUEVO: (version(),)}
    )
    assert revisar((version(),), github, HOY + timedelta(days=7))


@pytest.mark.ac("AC-49.24")
def test_volver_a_una_etiqueta_que_salio_con_run_workflow_pasa() -> None:
    github = GitHub(Despliegue(VIEJO, (), exito("2027-02-01"), sha=CORRIDA))
    cerca = (version(desde=HOY + timedelta(days=1)),)
    assert guarda.revisar(cerca, VIEJO, github, REPO, HOY) == []


@pytest.mark.ac("AC-49.24")
@pytest.mark.parametrize("url", [None, "", "https://carta.cooking", "https://carta.cooking/"])
def test_un_despliegue_de_antes_cuenta_si_su_sha_es_de_una_etiqueta(
    url: str | None, capsys: pytest.CaptureFixture[str]
) -> None:
    antes = Despliegue(VIEJO, (version(),), exito("2027-02-20"), url=url)
    con = GitHub(antes, etiquetas={"v0.2.0": VIEJO})
    assert revisar((version(),), con, HOY + timedelta(days=20)) == []
    assert "::warning::" not in capsys.readouterr().out
    # La punta de master sin etiqueta, o una etiqueta que no es de versión: no se sabe qué salió.
    for etiquetas in ({}, {"v0.2.0": CORRIDA}, {"antes-v0.2.0": VIEJO}):
        sin = GitHub(antes, etiquetas=etiquetas)
        assert revisar((version(),), sin, HOY + timedelta(days=20))
        assert "no se sabe qué commit llevó" in capsys.readouterr().out


@pytest.mark.ac("AC-49.24")
@pytest.mark.parametrize(
    "url",
    [
        f"https://otro.example/?version={VIEJO}",
        f"http://carta.cooking/?version={VIEJO}",
        "https://carta.cooking/?version=master",
        f"https://carta.cooking/?version={VIEJO[:12]}",
        f"https://carta.cooking/?version={VIEJO}0",
        f"https://carta.cooking/?version={VIEJO}&x=1",
        "https://carta.cooking/?version=",
    ],
)
def test_una_direccion_rara_no_cuenta_aunque_el_sha_sea_de_una_etiqueta(
    url: str, capsys: pytest.CaptureFixture[str]
) -> None:
    github = GitHub(
        Despliegue(VIEJO, (version(),), exito("2027-02-20"), url=url), etiquetas={"v0.2.0": VIEJO}
    )
    assert revisar((version(),), github, HOY + timedelta(days=20))
    assert "no se sabe qué commit llevó" in capsys.readouterr().out


@pytest.mark.ac("AC-49.24")
def test_con_una_que_ya_empezo_no_aconseja_mover_su_fecha() -> None:
    (futura,) = revisar((version(desde=HOY + timedelta(days=1)),), GitHub())
    assert "Mueve su `desde`" in futura and "2027-03-22 o después" in futura
    for desde in (HOY, HOY - timedelta(days=40)):
        (empezada,) = revisar((version(desde=desde),), GitHub())
        assert "no muevas su `desde`" in empezada and "que lo mire una sesión" in empezada
        assert "o después" not in empezada


def test_lee_todas_las_paginas() -> None:
    paginas = [[{"id": i, "sha": "x"} for i in range(100)], [{"id": 100, "sha": "y"}]]

    def pedir(ruta: str, crudo: bool) -> bytes | None:
        if "statuses" in ruta:
            return b"[]"
        return json.dumps(paginas[int(ruta.rsplit("page=", 1)[1]) - 1]).encode()

    pedidas: list[str] = []

    def anotar(ruta: str, crudo: bool) -> bytes | None:
        pedidas.append(ruta)
        return pedir(ruta, crudo)

    assert guarda.despliegues_logrados(anotar, REPO) == []
    assert any("page=2" in r and "statuses" not in r for r in pedidas)


@pytest.mark.parametrize("respuesta", [None, b"", b"{}", b"no es json"])
def test_si_github_no_contesta_una_lista_no_se_despliega(respuesta: bytes | None) -> None:
    with pytest.raises(guarda.NoSePudoMirar):
        guarda.despliegues_logrados(lambda ruta, crudo: respuesta, REPO)


@pytest.mark.parametrize(
    "fallo",
    [
        urllib.error.HTTPError("https://x", 403, "no", {}, None),  # type: ignore[arg-type]
        urllib.error.HTTPError("https://x", 500, "no", {}, None),  # type: ignore[arg-type]
        urllib.error.URLError("sin red"),
        TimeoutError(),
    ],
)
def test_un_fallo_de_github_no_se_toma_por_vacio(
    monkeypatch: pytest.MonkeyPatch, fallo: Exception
) -> None:
    def abrir(*args: object, **kwargs: object) -> None:
        raise fallo

    monkeypatch.setattr(guarda.urllib.request, "urlopen", abrir)
    with pytest.raises(guarda.NoSePudoMirar):
        guarda.pedir_a_github("t")("/repos/x", False)


def test_un_404_es_que_no_hay(monkeypatch: pytest.MonkeyPatch) -> None:
    def abrir(*args: object, **kwargs: object) -> None:
        raise urllib.error.HTTPError("https://x", 404, "no", {}, None)  # type: ignore[arg-type]

    monkeypatch.setattr(guarda.urllib.request, "urlopen", abrir)
    assert guarda.pedir_a_github("t")("/repos/x", True) is None


def _copia(tmp_path: Path, versiones: tuple[v.Version, ...]) -> Path:
    """El guion y sólo lo que importa, con un índice inventado."""
    for relativo in (
        "scripts/guarda_plazos_legales.py",
        "app/__init__.py",
        "app/core/__init__.py",
        "app/core/versiones_legales.py",
        "app/core/markdown_legal.py",
    ):
        (tmp_path / relativo).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(RAIZ / relativo, tmp_path / relativo)
    (tmp_path / guarda.INDICE).parent.mkdir(parents=True)
    (tmp_path / guarda.INDICE).write_text(v.escribir_indice(versiones), encoding="utf-8")
    return tmp_path


@pytest.mark.ac("AC-49.24")
def test_el_guion_corre_sin_instalar_nada_y_dice_que_no(tmp_path: Path) -> None:
    """Como en el runner: `python3` a secas, sin paquetes (`-S`). El índice vacío no pregunta."""
    raiz = _copia(tmp_path, ())
    orden = [sys.executable, "-I", "-S", str(raiz / "scripts" / "guarda_plazos_legales.py")]
    entorno = {"GH_TOKEN": "t", "SHA": NUEVO, "GITHUB_REPOSITORY": REPO}
    bien = subprocess.run(orden, capture_output=True, text=True, env=entorno, timeout=60)
    assert bien.returncode == 0, bien.stdout + bien.stderr
    # Con algo que pide 30 días y sin poder preguntar, no se despliega.
    (raiz / guarda.INDICE).write_text(v.escribir_indice((version(),)), encoding="utf-8")
    sin_red = entorno | {"https_proxy": "http://127.0.0.1:1", "HTTPS_PROXY": "http://127.0.0.1:1"}
    mal = subprocess.run(orden, capture_output=True, text=True, env=sin_red, timeout=60)
    assert mal.returncode == 1 and "No se despliega" in mal.stdout


def test_main_sale_con_1_y_dice_que_version(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(guarda, "RAIZ", _copia(tmp_path, (version(desde=date(2000, 1, 1)),)))
    entorno = {"SHA": NUEVO, "GITHUB_REPOSITORY": REPO}
    assert guarda.main(entorno, pedir=GitHub()) == 1
    salida = capsys.readouterr().out
    assert "::error::terminos 2" in salida and "no muevas su `desde`" in salida
    assert "No se despliega" in salida


@pytest.mark.parametrize(
    "respuesta",
    [
        b"[" * 100_000 + b"]" * 100_000,
        b"[null]",
        b'[{"id": null}]',
        b'[{"id": 1, "state": null}]',
        b'[{"id": 1, "state": "success", "created_at": null}]',
    ],
    ids=["muy anidado", "null", "id null", "estado null", "fecha null"],
)
def test_la_guarda_siempre_termina_con_su_mensaje(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    respuesta: bytes,
    capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.setattr(guarda, "RAIZ", _copia(tmp_path, (version(desde=date(2000, 1, 1)),)))
    entorno = {"SHA": NUEVO, "GITHUB_REPOSITORY": REPO}
    assert guarda.main(entorno, pedir=lambda ruta, crudo: respuesta) == 1
    salida = capsys.readouterr().out
    assert "No se despliega" in salida and salida.count("\n") < 5


def test_main_falla_sin_sus_variables(capsys: pytest.CaptureFixture[str]) -> None:
    assert guarda.main({}) == 1
    assert "No se despliega" in capsys.readouterr().out


@pytest.mark.ac("AC-49.24")
def test_el_despliegue_la_corre_en_produccion_despues_de_aprobar_y_antes_de_subir() -> None:
    import yaml

    trabajos = yaml.safe_load(DEPLOY.read_text(encoding="utf-8"))["jobs"]
    produccion = trabajos["produccion"]
    assert produccion["environment"]["name"] == "produccion"  # espera la aprobación
    # Lo que la guarda leerá de este despliegue la próxima vez: la misma forma que entiende.
    url = produccion["environment"]["url"]
    escrita = url.replace("${{ needs.verificar.outputs.sha }}", NUEVO)
    assert guarda._CON_COMMIT.fullmatch(escrita)
    assert produccion["permissions"] == {"contents": "read", "deployments": "read"}
    nombres = [p.get("run", "") for p in produccion["steps"]]
    (la_guarda,) = [i for i, run in enumerate(nombres) if "guarda_plazos_legales.py" in run]
    (subir,) = [i for i, run in enumerate(nombres) if "railway up" in run]
    assert la_guarda < subir
    paso = produccion["steps"][la_guarda]
    assert paso["env"] == {
        "GH_TOKEN": "${{ github.token }}",
        "SHA": "${{ needs.verificar.outputs.sha }}",
    }
    assert "if" not in paso and "continue-on-error" not in paso
    assert (RAIZ / "scripts" / "guarda_plazos_legales.py").is_file()


@pytest.mark.parametrize(("hay_guion", "sale"), [(False, 0), (True, 7)])
def test_el_paso_salta_una_etiqueta_sin_el_guion_y_no_se_traga_su_fallo(
    tmp_path: Path, hay_guion: bool, sale: int
) -> None:
    import yaml

    produccion = yaml.safe_load(DEPLOY.read_text(encoding="utf-8"))["jobs"]["produccion"]
    (paso,) = [p for p in produccion["steps"] if "guarda_plazos" in p.get("run", "")]
    if hay_guion:
        (tmp_path / "scripts").mkdir()
        (tmp_path / "scripts" / "guarda_plazos_legales.py").write_text("raise SystemExit(7)\n")
    hecho = subprocess.run(
        ["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", paso["run"]],
        cwd=tmp_path,
        env={"ETIQUETA": "v0.3.0", "PATH": "/usr/bin:/bin"},
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert hecho.returncode == sale
    assert ("anterior a esta comprobación" in hecho.stdout) is not hay_guion
