"""T-0.9: `scripts/railway.py` opera sólo staging y nunca enseña ni escribe un secreto.

Railway de mentira = `httpx.MockTransport`: cada prueba ve qué consultas salieron y con qué
variables. Los valores «secretos» de aquí son inventados; lo que se comprueba es que no
aparezcan en ninguna salida.
"""

from __future__ import annotations

import json
import re
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx
import pytest

from scripts import railway

PROYECTO = "p-1"
STAGING = "e-staging"
API = "s-api"
RESPALDO = "s-respaldo"
POSTGRES = "s-postgres"
SECRETO_SIN_SELLAR = "sk-ant-valor-que-no-debe-verse"
URL_BASE_CON_CLAVE = "postgresql://railway:clave-de-la-base@postgres.railway.internal/railway"

VARIABLES_API: dict[str, str | None] = {
    "ANTHROPIC_API_KEY": SECRETO_SIN_SELLAR,
    "SECRET_KEY": None,
    "R2_SECRET_ACCESS_KEY": None,
    "R2_ACCESS_KEY_ID": "id-de-acceso-r2-que-no-debe-verse",
    "R2_ENDPOINT": "https://cuenta-que-no-debe-verse.r2.cloudflarestorage.com",
    "VITE_FIREBASE_API_KEY": "AIza-llave-web-que-no-debe-verse",
    "DATABASE_URL": "${{Postgres.DATABASE_URL}}",
    "PGPASSWORD": "clave-de-la-base",
    "VARIABLE_DESCONOCIDA": "quien-sabe-que-es",
    "DOMINIO": "staging.carta.cooking",
    "DOMINIO_PANEL": "panel-staging.carta.cooking",
    "ENTORNO": "staging",
    "WORKERS": "2",
    "RAILWAY_DEPLOYMENT_DRAINING_SECONDS": "5",
    "SECRETO_DEL_BORDE": None,  # sellada (T-2.8)
}
OCULTOS = (
    SECRETO_SIN_SELLAR,
    "id-de-acceso-r2-que-no-debe-verse",
    "cuenta-que-no-debe-verse",
    "AIza-llave-web-que-no-debe-verse",
    "clave-de-la-base",
    "quien-sabe-que-es",
    "Postgres.DATABASE_URL",
)


def _instancia(servicio: str, nombre: str, estado: str, despliegue: str, cron: str | None = None):
    return {
        "node": {
            "serviceId": servicio,
            "serviceName": nombre,
            "cronSchedule": cron,
            "latestDeployment": {
                "id": despliegue,
                "status": estado,
                "createdAt": "2026-11-11T08:07:35.290Z",
            },
        }
    }


def _disparador(servicio: str, rama: str, espera_ci: bool = True) -> dict[str, Any]:
    return {"node": {"serviceId": servicio, "branch": rama, "checkSuites": espera_ci}}


class RailwayFalso:
    """Responde como la API de Railway y guarda cada petición."""

    def __init__(self, environment: str = "staging") -> None:
        self.environment = environment
        self.peticiones: list[dict[str, Any]] = []
        self.cabeceras: list[httpx.Headers] = []
        self.instancias = [
            _instancia(API, "api", "SUCCESS", "d-api-1"),
            _instancia(RESPALDO, "respaldo", "SUCCESS", "d-resp-1", cron="0 * * * *"),
            _instancia(POSTGRES, "Postgres", "SUCCESS", "d-pg-1"),
        ]
        self.disparadores = [_disparador(API, "master"), _disparador(RESPALDO, "master")]
        self.variables: dict[str, dict[str, str | None]] = {
            API: dict(VARIABLES_API),
            RESPALDO: {"R2_SECRET_ACCESS_KEY": None, "RESPALDO_DIAS": "30"},
            POSTGRES: {"PGPASSWORD": "clave-de-la-base"},
        }
        self.despliegue_environment = STAGING
        self.despliegue_creado = "2026-11-11T03:00:00.000Z"
        self.despliegue_servicio = API
        self.respuesta_forzada: httpx.Response | None = None
        self.al_listar_servicios: Callable[[], None] | None = None
        self.confirma_variables = True
        self.proyecto = "carta"
        # Lo que hoy contesta staging para `api` sin Custom Start Command: cadena vacía.
        self.orden_de_arranque: object = ""
        # Sustituye la respuesta de esa consulta, y sólo de ésa.
        self.respuesta_orden: httpx.Response | Exception | None = None

    def cliente(self) -> httpx.Client:
        return httpx.Client(transport=httpx.MockTransport(self._manejar))

    def consultas(self) -> list[str]:
        return [" ".join(p["query"].split()) for p in self.peticiones]

    def campos(self) -> list[str]:
        """El campo raíz de cada consulta, en orden (`projectToken`, `variables`…)."""
        raices = []
        for consulta in self.consultas():
            cuerpo = consulta.split("{", 1)[1].strip()
            raices.append(cuerpo.split("(", 1)[0].split("{", 1)[0].split()[0])
        return raices

    def _manejar(self, peticion: httpx.Request) -> httpx.Response:
        assert str(peticion.url) == "https://backboard.railway.com/graphql/v2"
        assert peticion.method == "POST"
        cuerpo = json.loads(peticion.content)
        self.peticiones.append(cuerpo)
        self.cabeceras.append(peticion.headers)
        if self.respuesta_forzada is not None:
            return self.respuesta_forzada
        if "startCommand" in cuerpo["query"] and self.respuesta_orden is not None:
            if isinstance(self.respuesta_orden, Exception):
                raise self.respuesta_orden
            return self.respuesta_orden
        return httpx.Response(200, json={"data": self._datos(cuerpo)})

    def _datos(self, cuerpo: dict[str, Any]) -> dict[str, Any]:
        consulta, variables = cuerpo["query"], cuerpo["variables"]
        if "projectToken" in consulta:
            return {
                "projectToken": {
                    "projectId": PROYECTO,
                    "environmentId": STAGING,
                    "project": {"name": self.proyecto},
                    "environment": {"name": self.environment},
                }
            }
        if "startCommand" in consulta:
            assert variables == {"environment": STAGING, "servicio": API}
            return {"serviceInstance": {"startCommand": self.orden_de_arranque}}
        if "serviceInstances" in consulta:
            assert variables == {"environment": STAGING}
            if self.al_listar_servicios is not None:
                self.al_listar_servicios()
            return {
                "environment": {
                    "serviceInstances": {"edges": self.instancias},
                    "deploymentTriggers": {"edges": self.disparadores},
                }
            }
        if "variableUpsert" in consulta:
            entrada = variables["entrada"]
            if not self.confirma_variables:
                return {"variableUpsert": False}
            self.variables[entrada["serviceId"]][entrada["name"]] = entrada["value"]
            return {"variableUpsert": True}
        if "variables(" in consulta:
            assert "unrendered: true" in consulta, "sin `unrendered` la base llega con su clave"
            assert variables["proyecto"] == PROYECTO and variables["environment"] == STAGING
            return {"variables": self.variables[variables["servicio"]]}
        if "deploymentRedeploy" in consulta:
            return {"deploymentRedeploy": {"id": "d-nuevo", "status": "INITIALIZING"}}
        if "deployments(" in consulta:
            return {
                "deployments": {
                    "edges": [
                        {
                            "node": {
                                "id": "d-api-1",
                                "status": "SUCCESS",
                                "createdAt": "2026-11-11T08:07:35.290Z",
                                "meta": {
                                    "branch": "master",
                                    "commitHash": "a2089c11ee27b8f552fdf27e44f50c1c143ca905",
                                    "commitMessage": "Merge pull request #10\n\ncuerpo",
                                },
                            }
                        }
                    ]
                }
            }
        if "deployment(" in consulta:
            return {
                "deployment": {
                    "id": variables["id"],
                    "status": "SUCCESS",
                    "createdAt": self.despliegue_creado,
                    "environmentId": self.despliegue_environment,
                    "serviceId": self.despliegue_servicio,
                }
            }
        if "deploymentLogs" in consulta or "buildLogs" in consulta:
            campo = "deploymentLogs" if "deploymentLogs" in consulta else "buildLogs"
            assert "attributes { key value }" in " ".join(consulta.split())
            linea = {
                "timestamp": "2026-11-11T04:01:31.000Z",
                "severity": "error",
                "message": campo,
                "attributes": [],
            }
            return {campo: [linea]}
        if "httpLogs" in consulta:
            return {
                "httpLogs": [
                    {
                        "timestamp": "2026-11-11T04:01:31.000Z",
                        "method": "GET",
                        "path": "/health",
                        "httpStatus": 200,
                        "totalDuration": 3,
                        "requestId": "req-1",
                    }
                ]
            }
        if "domains(" in consulta:
            return {
                "domains": {
                    "serviceDomains": [],
                    "customDomains": [
                        {
                            "domain": "staging.carta.cooking",
                            "targetPort": 8000,
                            "status": {
                                "verified": True,
                                "certificateStatus": "CERTIFICATE_STATUS_TYPE_VALID",
                                "cdnProvider": "DETECTED_CDN_PROVIDER_CLOUDFLARE",
                                "dnsRecords": [
                                    {
                                        "fqdn": "staging.carta.cooking",
                                        "recordType": "DNS_RECORD_TYPE_CNAME",
                                        "requiredValue": "abc.up.railway.app",
                                        "currentValue": "",
                                        "status": "DNS_RECORD_STATUS_REQUIRES_UPDATE",
                                    }
                                ],
                            },
                        }
                    ],
                }
            }
        raise AssertionError(f"consulta inesperada: {consulta}")


AHORA = datetime(2026, 11, 11, 5, 0, 0, tzinfo=UTC)


def correr(falso: RailwayFalso, *argv: str) -> tuple[int, str]:
    lineas: list[str] = []
    with falso.cliente() as cliente:
        codigo = railway.main(
            list(argv), cliente=cliente, salida=lineas.append, ahora=lambda: AHORA
        )
    return codigo, "\n".join(lineas)


# ── Sólo staging ─────────────────────────────────────────────────────────────

ORDENES = [
    ("estado",),
    ("despliegues", "api"),
    ("logs", "api"),
    ("logs", "api", "--tipo", "http", "--horas", "1"),
    ("variables", "api"),
    ("variable", "api", "WORKERS", "3"),
    ("redesplegar", "api"),
    ("esperar", "api"),
    ("dominios", "api"),
]


@pytest.mark.parametrize("orden", ORDENES, ids=lambda orden: orden[0])
@pytest.mark.parametrize("environment", ["produccion", "production", "Staging", "staging-2", ""])
def test_un_token_que_no_es_de_staging_no_pasa_de_la_primera_consulta(
    orden: tuple[str, ...], environment: str, capsys: pytest.CaptureFixture[str]
) -> None:
    falso = RailwayFalso(environment=environment)
    codigo, salida = correr(falso, *orden)
    assert codigo == 2
    assert salida == ""
    assert falso.campos() == ["projectToken"], "ni lecturas ni escrituras con otro environment"
    error = capsys.readouterr().err
    assert "«carta» / «staging»" in error and "VERSION" in error


def test_las_ordenes_cubren_todo_el_parser() -> None:
    """Si alguien añade una orden, la prueba de arriba tiene que conocerla."""
    acciones = railway.crear_parser()._subparsers._group_actions[0]  # type: ignore[union-attr]
    assert set(acciones.choices) == {orden[0] for orden in ORDENES}  # type: ignore[arg-type]


def test_toda_orden_pregunta_primero_de_que_environment_es_el_token() -> None:
    for orden in ORDENES:
        falso = RailwayFalso()
        codigo, _ = correr(falso, *orden)
        assert codigo == 0, orden
        assert falso.campos()[0] == "projectToken", orden


# ── El token ─────────────────────────────────────────────────────────────────


def test_sin_variable_de_entorno_no_se_manda_ninguna_cabecera_de_token() -> None:
    """En la nube la pone el proxy de la sesión: mandar una propia la pisaría o la filtraría."""
    with railway.crear_cliente({}) as cliente:
        assert "project-access-token" not in cliente.headers
        assert "authorization" not in cliente.headers


def test_con_la_variable_el_token_viaja_en_project_access_token_y_no_se_imprime(
    capsys: pytest.CaptureFixture[str],
) -> None:
    with railway.crear_cliente({"RAILWAY_TOKEN_STAGING": " token-de-prueba \n"}) as cliente:
        assert cliente.headers["Project-Access-Token"] == "token-de-prueba"
        assert "authorization" not in cliente.headers
    # `RAILWAY_TOKEN` a secas es el de producción (secreto del Environment de GitHub): no se lee.
    with railway.crear_cliente({"RAILWAY_TOKEN": "token-de-produccion"}) as cliente:
        assert "project-access-token" not in cliente.headers
    salida = capsys.readouterr()
    assert "token-de-prueba" not in salida.out + salida.err


@pytest.mark.parametrize(
    "respuesta",
    [
        httpx.Response(401, json={"errors": [{"message": "Unauthorized"}]}),
        httpx.Response(403, text="forbidden"),
        httpx.Response(200, json={"errors": [{"message": "Not Authorized"}]}),
    ],
    ids=["401", "403", "errors-not-authorized"],
)
def test_sin_acceso_explica_donde_va_el_token(
    respuesta: httpx.Response, capsys: pytest.CaptureFixture[str]
) -> None:
    falso = RailwayFalso()
    falso.respuesta_forzada = respuesta
    codigo, salida = correr(falso, "estado")
    assert (codigo, salida) == (2, "")
    error = capsys.readouterr().err
    assert "backboard.railway.com" in error and "RAILWAY_TOKEN_STAGING" in error
    assert "Project-Access-Token" in error


@pytest.mark.parametrize(
    ("respuesta", "esperado"),
    [
        (
            httpx.Response(200, json={"errors": [{"message": "Cannot query field x"}]}),
            "Cannot query",
        ),
        (httpx.Response(502, text="<html>bad gateway</html>"), "502"),
        (httpx.Response(200, json={"data": None}), "sin datos"),
        (httpx.Response(500, json={"data": {"projectToken": {}}}), "500"),
    ],
    ids=["graphql", "html", "data-null", "500-con-data"],
)
def test_un_error_de_railway_sale_en_una_linea_y_con_codigo_2(
    respuesta: httpx.Response, esperado: str, capsys: pytest.CaptureFixture[str]
) -> None:
    falso = RailwayFalso()
    falso.respuesta_forzada = respuesta
    codigo, _ = correr(falso, "estado")
    assert codigo == 2
    error = capsys.readouterr().err
    assert error.startswith("railway: ") and esperado in error
    assert error.count("\n") == 1 and "Traceback" not in error


@pytest.mark.parametrize(
    "datos",
    [
        {"projectToken": None},
        {"projectToken": {"projectId": PROYECTO}},
        {"otraCosa": 1},
        {"projectToken": {"projectId": PROYECTO, "environmentId": STAGING, "project": []}},
    ],
)
def test_una_respuesta_con_otra_forma_no_acaba_en_traza(
    datos: dict[str, Any], capsys: pytest.CaptureFixture[str]
) -> None:
    falso = RailwayFalso()
    falso.respuesta_forzada = httpx.Response(200, json={"data": datos})
    codigo, salida = correr(falso, "variables", "api")
    assert (codigo, salida) == (2, "")
    error = capsys.readouterr().err
    assert error.startswith("railway: respuesta inesperada de Railway")
    assert error.count("\n") == 1 and "Traceback" not in error


def test_una_caida_de_red_no_ensena_la_url_ni_una_traza(
    capsys: pytest.CaptureFixture[str],
) -> None:
    def sin_red(peticion: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("no route to host", request=peticion)

    with httpx.Client(transport=httpx.MockTransport(sin_red)) as cliente:
        codigo = railway.main(["estado"], cliente=cliente, salida=lambda _linea: None)
    assert codigo == 2
    assert capsys.readouterr().err == "railway: no se pudo hablar con Railway (ConnectError)\n"


# ── Variables: leer ──────────────────────────────────────────────────────────


def test_variables_muestra_solo_las_no_secretas() -> None:
    falso = RailwayFalso()
    codigo, salida = correr(falso, "variables", "api")
    assert codigo == 0
    lineas = {linea.split()[0]: linea for linea in salida.splitlines()[1:]}
    assert set(lineas) == set(VARIABLES_API)
    assert lineas["DOMINIO"].split() == ["DOMINIO", "staging.carta.cooking"]
    assert lineas["WORKERS"].split() == ["WORKERS", "2"]
    assert lineas["SECRET_KEY"].split() == ["SECRET_KEY", "«sellada»"]
    for nombre in ("R2_ACCESS_KEY_ID", "R2_ENDPOINT", "VITE_FIREBASE_API_KEY", "DATABASE_URL"):
        assert lineas[nombre].split() == [nombre, "«oculta»"], nombre
    assert lineas["PGPASSWORD"].split() == ["PGPASSWORD", "«oculta»"]
    assert lineas["VARIABLE_DESCONOCIDA"].split() == ["VARIABLE_DESCONOCIDA", "«oculta»"]
    assert "SIN SELLAR" in lineas["ANTHROPIC_API_KEY"]
    for oculto in OCULTOS:
        assert oculto not in salida, oculto


def test_las_listas_de_variables_son_explicitas() -> None:
    """Se comparan con literales, no con una regla que pueda aflojarse."""
    assert railway.VALOR_FIJO == {
        "ENTORNO": "staging",
        "PORT": "8000",
        "DOMINIO": "staging.carta.cooking",
        "DOMINIO_PANEL": "panel-staging.carta.cooking",
        "TRUSTED_TYPES": "exigir",
        "R2_BUCKET_PUBLICO": "carta-publico-staging",
        "R2_BUCKET_PRIVADO": "carta-privado-staging",
        "R2_URL_PUBLICA": "https://img-staging.carta.cooking",
        "FIREBASE_PROJECT_ID": "carta-staging-743b1",
        "FIREBASE_CSP_CONNECT_SRC": (
            "https://identitytoolkit.googleapis.com https://securetoken.googleapis.com"
        ),
        "FIREBASE_CSP_SCRIPT_SRC": "https://apis.google.com",
        "FIREBASE_CSP_FRAME_SRC": "https://carta-staging-743b1.firebaseapp.com",
        "VITE_FIREBASE_AUTH_DOMAIN": "carta-staging-743b1.firebaseapp.com",
        "VITE_FIREBASE_PROJECT_ID": "carta-staging-743b1",
        "RESPALDO_CLAVE_AGE": "age1snv8uknzuhdupcpkh8dljw39979dlcjdr0x9p5ck68xgeqn09y6qj267mk",
        "RAILWAY_DEPLOYMENT_DRAINING_SECONDS": "5",
    }
    assert railway.SOLO_EN == {
        "RAILWAY_DEPLOYMENT_DRAINING_SECONDS": "api",
        "DOMINIO_PANEL": "api",
    }
    assert railway.PUEDE_FALTAR == {"TRUSTED_TYPES": "api"}
    assert railway.VALOR_EN_RANGO == {"WORKERS": range(1, 9), "RESPALDO_DIAS": range(1, 366)}
    assert railway.SOLO_LECTURA == {
        "VITE_FIREBASE_APP_ID",
        "CLOUDFLARE_ZONE_ID",
        "LEGAL_PUBLICAR",
    }
    assert railway.VARIABLES_NO_SECRETAS == {
        "ENTORNO",
        "PORT",
        "DOMINIO",
        "DOMINIO_PANEL",
        "TRUSTED_TYPES",
        "WORKERS",
        "R2_BUCKET_PUBLICO",
        "R2_BUCKET_PRIVADO",
        "R2_URL_PUBLICA",
        "FIREBASE_PROJECT_ID",
        "FIREBASE_CSP_CONNECT_SRC",
        "FIREBASE_CSP_SCRIPT_SRC",
        "FIREBASE_CSP_FRAME_SRC",
        "VITE_FIREBASE_AUTH_DOMAIN",
        "VITE_FIREBASE_PROJECT_ID",
        "VITE_FIREBASE_APP_ID",
        "CLOUDFLARE_ZONE_ID",
        "RESPALDO_CLAVE_AGE",
        "RESPALDO_DIAS",
        "RAILWAY_DEPLOYMENT_DRAINING_SECONDS",
        "LEGAL_PUBLICAR",
    }
    assert railway.DEBEN_ESTAR_SELLADAS == {
        "SECRET_KEY",
        "R2_SECRET_ACCESS_KEY",
        "CLOUDFLARE_API_TOKEN",
        "ANTHROPIC_API_KEY",
        "SECRETO_DEL_BORDE",
        "SECRETO_DEL_BORDE_NUEVO",
        "AVISOS_LLAVE",
        "LEGAL_NOMBRE",
        "LEGAL_DOMICILIO",
        "LEGAL_LUGAR",
    }
    assert not railway.DEBEN_ESTAR_SELLADAS & railway.VARIABLES_NO_SECRETAS
    assert railway.SERVICIOS_OPERABLES == ("api", "respaldo")
    assert (railway.PROYECTO_PERMITIDO, railway.ENVIRONMENT_PERMITIDO) == ("carta", "staging")
    assert railway.RAMA_DE_STAGING == "master"


# ── Variables: escribir ──────────────────────────────────────────────────────


def test_variable_cambia_una_no_secreta_y_deja_que_railway_redespliegue() -> None:
    falso = RailwayFalso()
    codigo, salida = correr(falso, "variable", "API", "WORKERS", "3")
    assert codigo == 0 and "redespliega" in salida
    assert falso.campos() == ["projectToken", "environment", "variables", "variableUpsert"]
    assert falso.peticiones[-1]["variables"] == {
        "entrada": {
            "projectId": PROYECTO,
            "environmentId": STAGING,
            "serviceId": API,
            "name": "WORKERS",
            "value": "3",
            "skipDeploys": False,
        }
    }


def test_variable_sin_desplegar_pide_skip_deploys() -> None:
    falso = RailwayFalso()
    codigo, salida = correr(falso, "variable", "respaldo", "RESPALDO_DIAS", "45", "--sin-desplegar")
    assert codigo == 0 and "próximo despliegue" in salida
    entrada = falso.peticiones[-1]["variables"]["entrada"]
    assert entrada["serviceId"] == RESPALDO and entrada["skipDeploys"] is True
    assert falso.variables[RESPALDO]["RESPALDO_DIAS"] == "45"


NO_LISTADA = "no está entre las variables"
FIJA = "sólo admite el valor que la guía fija"


@pytest.mark.parametrize(
    ("nombre", "valor", "motivo"),
    [
        ("SECRET_KEY", "x" * 44, NO_LISTADA),
        ("ANTHROPIC_API_KEY", "sk-ant-otra", NO_LISTADA),
        ("R2_SECRET_ACCESS_KEY", "abc", NO_LISTADA),
        ("R2_ACCESS_KEY_ID", "abc", NO_LISTADA),
        ("R2_ENDPOINT", "https://x.r2.cloudflarestorage.com", NO_LISTADA),
        ("DATABASE_URL", "postgresql://u:p@h/b", NO_LISTADA),
        ("VITE_FIREBASE_API_KEY", "AIza", NO_LISTADA),
        ("VARIABLE_NUEVA", "1", NO_LISTADA),
        ("workers", "3", NO_LISTADA),
        ("VITE_FIREBASE_APP_ID", "1:2:web:abc", "se lee pero no se cambia"),
        ("CLOUDFLARE_ZONE_ID", "0" * 32, "se lee pero no se cambia"),
        ("ENTORNO", "desarrollo", FIJA),
        ("ENTORNO", "produccion", FIJA),
        ("PORT", "9000", FIJA),
        ("DOMINIO", "carta.cooking", FIJA),
        ("DOMINIO_PANEL", "panel.carta.cooking", FIJA),
        ("DOMINIO_PANEL", "staging.carta.cooking", FIJA),
        ("TRUSTED_TYPES", "informar", FIJA),
        ("TRUSTED_TYPES", "apagado", FIJA),
        ("DOMINIO", "staging.carta.cooking ", FIJA),
        ("DOMINIO", "Staging.carta.cooking", FIJA),
        ("DOMINIO", "a\u2028b", FIJA),
        ("DOMINIO", "${{SECRET_KEY}}", FIJA),
        ("FIREBASE_PROJECT_ID", "carta-staging", FIJA),
        ("FIREBASE_PROJECT_ID", "proyecto-de-otro", FIJA),
        ("FIREBASE_CSP_SCRIPT_SRC", "https://evil.example", FIJA),
        ("FIREBASE_CSP_SCRIPT_SRC", "https://apis.google.com https://evil.example", FIJA),
        ("FIREBASE_CSP_FRAME_SRC", "https://carta-produccion.firebaseapp.com", FIJA),
        ("R2_BUCKET_PRIVADO", "carta-privado-produccion", FIJA),
        ("R2_URL_PUBLICA", "https://img.carta.cooking", FIJA),
        ("RESPALDO_CLAVE_AGE", "age1xxxx", FIJA),
        ("WORKERS", "", "entero de 1 a 8"),
        ("WORKERS", "0", "entero de 1 a 8"),
        ("WORKERS", "9", "entero de 1 a 8"),
        ("WORKERS", "abc", "entero de 1 a 8"),
        ("WORKERS", "100000", "entero de 1 a 8"),
        ("WORKERS", " 3", "entero de 1 a 8"),
        ("WORKERS", "3 ", "entero de 1 a 8"),
        ("WORKERS", "03", "entero de 1 a 8"),
        ("WORKERS", "3\n", "entero de 1 a 8"),
        ("WORKERS", "3\u200b", "entero de 1 a 8"),
        ("WORKERS", "\u202e3", "entero de 1 a 8"),
        ("WORKERS", "\uff13", "entero de 1 a 8"),
        ("WORKERS", "2\nSECRET_KEY=x", "entero de 1 a 8"),
        ("WORKERS", "${{SECRET_KEY}}", "entero de 1 a 8"),
        ("RESPALDO_DIAS", "0", "entero de 1 a 365"),
        ("RESPALDO_DIAS", "366", "entero de 1 a 365"),
        ("RESPALDO_DIAS", "30.5", "entero de 1 a 365"),
    ],
)
def test_variable_se_niega_sin_mandar_nada(
    nombre: str, valor: str, motivo: str, capsys: pytest.CaptureFixture[str]
) -> None:
    falso = RailwayFalso()
    codigo, salida = correr(falso, "variable", "api", nombre, valor)
    assert (codigo, salida) == (2, "")
    assert falso.peticiones == [], "lo rechazado no llega a salir hacia Railway"
    assert falso.variables[API] == VARIABLES_API
    error = capsys.readouterr().err
    assert motivo in error
    if valor.strip():
        assert valor not in error, "el valor rechazado tampoco se repite en el error"


# ── Estado y avisos ──────────────────────────────────────────────────────────


def test_estado_sano_no_tiene_avisos_y_no_ensena_ningun_valor() -> None:
    falso = RailwayFalso()
    falso.variables[API]["ANTHROPIC_API_KEY"] = None
    for estricto in ((), ("--estricto",)):
        codigo, salida = correr(falso, "estado", *estricto)
        assert codigo == 0
        assert "proyecto carta · environment staging" in salida
        assert "Sin avisos." in salida and "Avisos:" not in salida
        for oculto in (*OCULTOS, "staging.carta.cooking"):
            assert oculto not in salida


def test_estado_avisa_de_lo_que_no_esta_como_dice_la_guia() -> None:
    falso = RailwayFalso()
    falso.instancias[1] = _instancia(RESPALDO, "respaldo", "CRASHED", "d-resp-2", cron="0 * * * *")
    falso.disparadores = [
        _disparador(API, "claude/otra-rama"),
        _disparador(RESPALDO, "master", espera_ci=False),
    ]
    codigo, salida = correr(falso, "estado")
    assert codigo == 0, "sin --estricto los avisos no cambian el código de salida"
    avisos = [linea.strip() for linea in salida.split("Avisos:")[1].splitlines() if linea.strip()]
    assert len(avisos) == 4
    assert any(a.startswith("- api: sigue la rama «claude/otra-rama», no «master»") for a in avisos)
    assert "- api: ANTHROPIC_API_KEY está sin sellar (Variables → ⋮ → Seal)" in avisos
    assert any(a.startswith("- respaldo: el último despliegue terminó en CRASHED") for a in avisos)
    assert "- respaldo: Wait for CI está apagado" in avisos
    assert SECRETO_SIN_SELLAR not in salida

    codigo, _ = correr(falso, "estado", "--estricto")
    assert codigo == 1


@pytest.mark.parametrize(
    ("variables", "linea", "avisa"),
    [
        (
            {},
            "textos legales: apagados · no existe LEGAL_NOMBRE, LEGAL_DOMICILIO, LEGAL_LUGAR",
            False,
        ),
        (
            {
                "LEGAL_PUBLICAR": "si",
                "LEGAL_NOMBRE": None,
                "LEGAL_DOMICILIO": "",
                "LEGAL_LUGAR": None,
            },
            "textos legales: encendidos · no existe LEGAL_DOMICILIO",
            True,
        ),
        (
            {
                "LEGAL_PUBLICAR": "si",
                "LEGAL_NOMBRE": None,
                "LEGAL_DOMICILIO": None,
                "LEGAL_LUGAR": None,
            },
            "textos legales: encendidos",
            False,
        ),
        (
            {
                "LEGAL_PUBLICAR": "no",
                "LEGAL_NOMBRE": None,
                "LEGAL_DOMICILIO": None,
                "LEGAL_LUGAR": None,
            },
            "textos legales: apagados",
            False,
        ),
    ],
)
def test_estado_dice_como_estan_los_textos_legales_sin_ensenar_un_dato(
    variables: dict[str, str | None], linea: str, avisa: bool
) -> None:
    falso = RailwayFalso()
    falso.variables[API]["ANTHROPIC_API_KEY"] = None
    falso.variables[API].update(variables)
    codigo, salida = correr(falso, "estado", "--estricto")
    assert linea in salida.splitlines()
    assert codigo == (1 if avisa else 0)
    assert ("no se publica ninguno" in salida) is avisa


def test_estado_avisa_de_un_dato_legal_sin_sellar_y_no_lo_ensena() -> None:
    falso = RailwayFalso()
    falso.variables[API]["ANTHROPIC_API_KEY"] = None
    falso.variables[API]["LEGAL_DOMICILIO"] = "Calle de Ejemplo 404"
    codigo, salida = correr(falso, "estado", "--estricto")
    assert codigo == 1 and "LEGAL_DOMICILIO está sin sellar" in salida
    assert "Ejemplo 404" not in salida
    codigo, salida = correr(falso, "variables", "api")
    assert codigo == 0 and "LEGAL_DOMICILIO" in salida and "Ejemplo 404" not in salida


@pytest.mark.parametrize(
    ("valor", "ensena"),
    [
        ("si", "si"),
        (" si ", "si"),
        ("no", "«otro valor»"),
        ("Calle de Ejemplo 404", "«otro valor»"),
    ],
)
def test_el_interruptor_de_los_textos_solo_se_ensena_como_si_u_otro_valor(
    valor: str, ensena: str
) -> None:
    """Se escribe junto a los tres datos: en la casilla equivocada no puede salir por aquí."""
    falso = RailwayFalso()
    falso.variables[API]["LEGAL_PUBLICAR"] = valor
    assert railway.presentar_variable("LEGAL_PUBLICAR", valor) == ensena
    codigo, salida = correr(falso, "variables", "api")
    assert codigo == 0
    (linea,) = [r for r in salida.splitlines() if "LEGAL_PUBLICAR" in r]
    assert linea.endswith(ensena) and "Ejemplo" not in salida


def test_la_base_sin_disparador_no_es_un_aviso_pero_un_fallo_si() -> None:
    """`Postgres` sale de una imagen: no sigue ninguna rama y eso no es un aviso."""
    base = railway.Servicio(POSTGRES, "Postgres", (), None, None, "d", "SUCCESS", None)
    api = railway.Servicio(API, "api", ("master",), True, None, "d", "SUCCESS", None)
    respaldo = railway.Servicio(
        RESPALDO, "respaldo", ("master",), True, "0 * * * *", "d", "SUCCESS", None
    )
    assert railway.avisos([api, base, respaldo], {}) == []
    fallido = railway.Servicio(API, "api", ("master",), True, None, "d", "FAILED", None)
    assert railway.avisos([fallido, base, respaldo], {}) == [
        "api: el último despliegue terminó en FAILED; mira `logs api`"
    ]


@pytest.mark.parametrize("cron", ["0 4 * * *", "*/5 * * * *", "0 * * * * ", None, "x\n- api: ok"])
def test_estado_avisa_si_el_respaldo_no_corre_cada_hora(cron: str | None) -> None:
    """B24: el horario lo cambia Calvin en el panel; `estado` dice cuando no es el de la guía."""
    falso = RailwayFalso()
    falso.variables[API]["ANTHROPIC_API_KEY"] = None
    falso.instancias[1] = _instancia(RESPALDO, "respaldo", "SUCCESS", "d-resp-1", cron=cron)
    codigo, salida = correr(falso, "estado", "--estricto")
    assert codigo == 1
    avisos = [linea.strip() for linea in salida.split("Avisos:")[1].splitlines() if linea.strip()]
    (aviso,) = avisos
    assert aviso.startswith("- respaldo: su horario es «")
    assert "no «0 * * * *»" in aviso
    assert not any(m.startswith("mutation") for m in (p["query"] for p in falso.peticiones))


def test_el_horario_que_espera_estado_es_el_de_las_guias() -> None:
    raiz = Path(__file__).resolve().parents[2]
    guia = (raiz / "deploy" / "railway" / "README.md").read_text(encoding="utf-8")
    assert guia.count(f"| **Deploy → Cron Schedule** | `{railway.CRON_DEL_RESPALDO}`") == 2
    nube = (raiz / "deploy" / "vps" / "cloud-init.yml").read_text(encoding="utf-8")
    assert f"{railway.CRON_DEL_RESPALDO} carta " in nube
    for ruta in ("deploy/README.md", "deploy/respaldo/README.md", "docs/plan/05_Operacion.md"):
        texto = (raiz / ruta).read_text(encoding="utf-8")
        # Todo horario que esos documentos escriban es ése: una mención correcta no tapa otra vieja.
        campo = r"[0-9*/,-]+"
        horarios = re.findall(rf"`({campo}(?: {campo}){{4}})`", texto)
        assert horarios and set(horarios) == {railway.CRON_DEL_RESPALDO}, (ruta, horarios)


# ── Despliegues, logs, redesplegar, dominios ─────────────────────────────────


def test_despliegues_lista_con_rama_commit_y_primera_linea_del_mensaje() -> None:
    falso = RailwayFalso()
    codigo, salida = correr(falso, "despliegues", "api", "-n", "3")
    assert codigo == 0
    assert falso.peticiones[-1]["variables"] == {
        "n": 3,
        "entrada": {"projectId": PROYECTO, "environmentId": STAGING, "serviceId": API},
    }
    fila = salida.splitlines()[1]
    assert fila.split()[:5] == ["d-api-1", "SUCCESS", "2026-11-11", "08:07", "master"]
    assert "a2089c1 " in fila and "Merge pull request #10" in fila and "cuerpo" not in salida


@pytest.mark.parametrize(
    ("tipo", "campo"),
    [("ejecucion", "deploymentLogs"), ("construccion", "buildLogs"), ("http", "httpLogs")],
)
def test_logs_del_ultimo_despliegue_por_defecto(tipo: str, campo: str) -> None:
    falso = RailwayFalso()
    codigo, salida = correr(falso, "logs", "api", "--tipo", tipo, "-n", "20", "--filtro", "error")
    assert codigo == 0
    # La última consulta trae las variables del servicio: sólo para tachar secretos del log.
    assert falso.campos() == ["projectToken", "environment", "deployment", campo, "variables"]
    assert falso.peticiones[-2]["variables"] == {
        "despliegue": "d-api-1",
        "filtro": "error",
        **(
            {"ancla": "2026-11-11T05:05:00.000000Z", "antes": 20, "despues": 0}
            if tipo == "http"
            else {"n": 20}
        ),
    }
    assert "despliegue d-api-1" in salida.splitlines()[0]
    esperado = "200 GET /health 3 ms req-1" if tipo == "http" else f"error {campo}"
    assert salida.splitlines()[1] == f"2026-11-11T04:01:31 {esperado}"


def test_logs_de_un_despliegue_que_no_es_de_staging_se_rechazan(
    capsys: pytest.CaptureFixture[str],
) -> None:
    falso = RailwayFalso()
    falso.despliegue_environment = "e-produccion"
    codigo, salida = correr(falso, "logs", "api", "--despliegue", "d-ajeno")
    assert (codigo, salida) == (2, "")
    assert falso.campos()[-1] == "deployment", "no llegó a pedir los logs"
    assert "d-ajeno no es de staging" in capsys.readouterr().err


def test_redesplegar_repite_el_ultimo_despliegue_del_servicio() -> None:
    falso = RailwayFalso()
    codigo, salida = correr(falso, "redesplegar", "respaldo")
    assert codigo == 0 and "d-nuevo" in salida
    assert falso.campos() == ["projectToken", "environment", "deploymentRedeploy"]
    assert falso.peticiones[-1]["variables"] == {"id": "d-resp-1"}


def test_redesplegar_un_servicio_sin_despliegues_no_manda_la_mutacion(
    capsys: pytest.CaptureFixture[str],
) -> None:
    falso = RailwayFalso()
    falso.instancias[0]["node"]["latestDeployment"] = None
    codigo, _ = correr(falso, "redesplegar", "api")
    assert codigo == 2 and "deploymentRedeploy" not in falso.campos()
    assert "no tiene ningún despliegue" in capsys.readouterr().err


def test_un_servicio_que_no_existe_dice_cuales_hay(capsys: pytest.CaptureFixture[str]) -> None:
    falso = RailwayFalso()
    codigo, _ = correr(falso, "dominios", "web")
    assert codigo == 2
    assert "(hay: api, Postgres, respaldo)" in capsys.readouterr().err


def test_dominios_dice_verificacion_certificado_y_registros() -> None:
    falso = RailwayFalso()
    codigo, salida = correr(falso, "dominios", "api")
    assert codigo == 0
    assert salida.splitlines() == [
        "staging.carta.cooking → puerto 8000 · verificado: sí · certificado: VALID · "
        "CDN: CLOUDFLARE",
        "  CNAME staging.carta.cooking → abc.up.railway.app · visto: — · REQUIRES_UPDATE",
    ]


# ── Esperar ──────────────────────────────────────────────────────────────────


class Reloj:
    def __init__(self) -> None:
        self.ahora = 0.0
        self.pausas: list[float] = []

    def dormir(self, segundos: float) -> None:
        self.pausas.append(segundos)
        self.ahora += segundos


def _esperar(falso: RailwayFalso, reloj: Reloj, distinto_de: str | None, plazo: float = 600.0):
    with falso.cliente() as cliente:
        return railway.Railway(cliente).esperar(
            "api",
            distinto_de=distinto_de,
            plazo_s=plazo,
            dormir=reloj.dormir,
            reloj=lambda: reloj.ahora,
        )


def test_esperar_no_da_por_bueno_el_despliegue_anterior() -> None:
    """Tras cambiar una variable el despliegue nuevo tarda en aparecer: el viejo, en SUCCESS,
    no cuenta."""
    falso, reloj = RailwayFalso(), Reloj()
    etapas = iter(
        [
            ("d-api-1", "SUCCESS"),
            ("d-api-1", "SUCCESS"),
            ("d-api-2", "BUILDING"),
            ("d-api-2", "DEPLOYING"),
            ("d-api-2", "SUCCESS"),
        ]
    )

    def avanzar() -> None:
        despliegue, estado = next(etapas)
        falso.instancias[0] = _instancia(API, "api", estado, despliegue)

    falso.al_listar_servicios = avanzar
    servicio = _esperar(falso, reloj, distinto_de="d-api-1")
    assert (servicio.despliegue_id, servicio.despliegue_estado) == ("d-api-2", "SUCCESS")
    assert reloj.pausas == [10.0] * 4


@pytest.mark.parametrize(("estado", "codigo"), [("SUCCESS", 0), ("FAILED", 1), ("CRASHED", 1)])
def test_la_orden_esperar_sale_con_1_si_el_despliegue_no_termino_bien(
    estado: str, codigo: int
) -> None:
    falso = RailwayFalso()
    falso.instancias[0] = _instancia(API, "api", estado, "d-api-9")
    assert correr(falso, "esperar", "api")[0] == codigo


def test_esperar_se_rinde_al_pasar_el_plazo() -> None:
    falso, reloj = RailwayFalso(), Reloj()
    falso.instancias[0] = _instancia(API, "api", "BUILDING", "d-api-2")
    with pytest.raises(railway.ErrorRailway, match="no terminó de desplegar en 25 s"):
        _esperar(falso, reloj, distinto_de=None, plazo=25.0)
    assert reloj.pausas == [10.0, 10.0, 10.0]


def test_un_log_json_de_la_api_se_vuelve_a_armar_desde_los_atributos() -> None:
    """Railway parte el JSON de `app/core/registro.py` y deja `message` vacío."""
    linea = {
        "timestamp": "2026-11-11T08:40:54.442Z",
        "severity": "info",
        "message": "",
        "attributes": [
            {"key": "level", "value": '"info"'},
            {"key": "ts", "value": '"2026-11-11T08:40:54.442+00:00"'},
            {"key": "nivel", "value": '"INFO"'},
            {"key": "logger", "value": '"carta.peticion"'},
            {"key": "mensaje", "value": '"GET /health 200"'},
            {"key": "request_id", "value": '"802ae9a8"'},
            {"key": "restaurante_id", "value": "null"},
            {"key": "estado", "value": "200"},
            {"key": "latencia_ms", "value": "0.38"},
            {"key": "raro", "value": "no es json"},
        ],
    }
    assert railway.linea_de_log(linea) == (
        "2026-11-11T08:40:54 info carta.peticion GET /health 200 "
        "request_id=802ae9a8 estado=200 latencia_ms=0.38 raro=no es json"
    )
    plano = {"timestamp": "2026-11-11T04:01:31.000Z", "severity": None, "message": "pg_dump: error"}
    assert railway.linea_de_log(plano) == "2026-11-11T04:01:31 - pg_dump: error"


@pytest.mark.parametrize("nombre", ["ap", "a", "apis", "api ", "respald", "post"])
def test_el_servicio_se_elige_por_nombre_exacto(nombre: str) -> None:
    """`redesplegar a` no puede acabar redesplegando `api`."""
    falso = RailwayFalso()
    codigo, _ = correr(falso, "redesplegar", nombre)
    assert codigo == 2
    assert "deploymentRedeploy" not in falso.campos()


def test_si_railway_no_confirma_el_cambio_de_variable_sale_con_error(
    capsys: pytest.CaptureFixture[str],
) -> None:
    falso = RailwayFalso()
    falso.confirma_variables = False
    codigo, salida = correr(falso, "variable", "api", "WORKERS", "3")
    assert (codigo, salida) == (2, "")
    assert "no confirmó el cambio de WORKERS" in capsys.readouterr().err


# ── Documentos ───────────────────────────────────────────────────────────────

RAIZ = Path(__file__).resolve().parents[2]
SKILL = RAIZ / ".claude" / "skills" / "railway" / "SKILL.md"
GUIA = RAIZ / "deploy" / "README.md"


def test_el_skill_y_la_guia_nombran_todas_las_ordenes_y_los_limites() -> None:
    skill = SKILL.read_text(encoding="utf-8")
    guia = GUIA.read_text(encoding="utf-8")
    assert skill.startswith("---\nname: railway\n")
    for orden in (orden[0] for orden in ORDENES):
        assert f"scripts/railway.py {orden}" in skill, orden
        assert f"scripts/railway.py {orden}" in guia, orden
    for texto in (skill, guia):
        assert "backboard.railway.com" in texto and "Project-Access-Token" in texto
        assert "RAILWAY_TOKEN_STAGING" in texto and "VARIABLES_NO_SECRETAS" in texto
        assert "VERSION" in texto, "producción sólo por el PR de VERSION"
    for campo in (
        "projectToken",
        "deploymentTriggers",
        "deployments(",
        "deploymentLogs",
        "buildLogs",
        "httpLogs",
        "unrendered: true",
        "variableUpsert",
        "deploymentRedeploy",
        "domains(",
    ):
        assert campo in skill, campo
        assert campo in Path(railway.__file__).read_text(encoding="utf-8"), campo


# ── Segunda ronda: lentes de seguridad y adversarial ────────────────────────


def _alterar(falso: RailwayFalso, campo: str, cambiar: Callable[[dict[str, Any]], None]) -> None:
    """Deja que Railway responda con una forma rara en el campo raíz `campo`."""
    original = falso._datos

    def datos(cuerpo: dict[str, Any]) -> dict[str, Any]:
        respuesta = original(cuerpo)
        if campo in respuesta:
            cambiar(respuesta)
        return respuesta

    falso._datos = datos  # type: ignore[method-assign]


def _correr_con_reloj(falso: RailwayFalso, reloj: Reloj, *argv: str) -> tuple[int, str]:
    lineas: list[str] = []
    with falso.cliente() as cliente:
        codigo = railway.main(
            list(argv),
            cliente=cliente,
            salida=lineas.append,
            dormir=reloj.dormir,
            reloj=lambda: reloj.ahora,
        )
    return codigo, "\n".join(lineas)


def _sano() -> RailwayFalso:
    falso = RailwayFalso()
    falso.variables[API]["ANTHROPIC_API_KEY"] = None
    return falso


def test_el_token_de_otro_proyecto_tampoco_pasa(capsys: pytest.CaptureFixture[str]) -> None:
    falso = RailwayFalso()
    falso.proyecto = "otro"
    codigo, _ = correr(falso, "estado")
    assert codigo == 2 and falso.campos() == ["projectToken"]
    assert "«carta» / «staging»" in capsys.readouterr().err


# ── Escribir es sólo dejar staging como dice la guía ─────────────────────────


@pytest.mark.parametrize(
    ("nombre", "valor"),
    [
        ("WORKERS", "1"),
        ("WORKERS", "8"),
        ("RESPALDO_DIAS", "1"),
        ("RESPALDO_DIAS", "365"),
        ("ENTORNO", "staging"),
        ("PORT", "8000"),
        ("DOMINIO", "staging.carta.cooking"),
        ("DOMINIO_PANEL", "panel-staging.carta.cooking"),
        ("TRUSTED_TYPES", "exigir"),
        ("R2_BUCKET_PUBLICO", "carta-publico-staging"),
        ("R2_BUCKET_PRIVADO", "carta-privado-staging"),
        ("R2_URL_PUBLICA", "https://img-staging.carta.cooking"),
        ("FIREBASE_PROJECT_ID", "carta-staging-743b1"),
        (
            "FIREBASE_CSP_CONNECT_SRC",
            "https://identitytoolkit.googleapis.com https://securetoken.googleapis.com",
        ),
        ("FIREBASE_CSP_SCRIPT_SRC", "https://apis.google.com"),
        ("FIREBASE_CSP_FRAME_SRC", "https://carta-staging-743b1.firebaseapp.com"),
        ("VITE_FIREBASE_AUTH_DOMAIN", "carta-staging-743b1.firebaseapp.com"),
        ("VITE_FIREBASE_PROJECT_ID", "carta-staging-743b1"),
        ("RESPALDO_CLAVE_AGE", "age1snv8uknzuhdupcpkh8dljw39979dlcjdr0x9p5ck68xgeqn09y6qj267mk"),
    ],
)
def test_variable_corrige_una_errata_al_valor_de_la_guia(nombre: str, valor: str) -> None:
    falso = RailwayFalso()
    falso.variables[API][nombre] = "errata"
    codigo, _ = correr(falso, "variable", "api", nombre, valor, "--sin-desplegar")
    assert codigo == 0
    assert falso.variables[API][nombre] == valor


def test_los_valores_fijos_son_los_de_la_guia_de_railway() -> None:
    guia = (RAIZ / "deploy" / "railway" / "README.md").read_text(encoding="utf-8")
    de_firebase = {n for n, v in railway.VALOR_FIJO.items() if "carta-staging-743b1" in v}
    assert de_firebase == {
        "FIREBASE_PROJECT_ID",
        "FIREBASE_CSP_FRAME_SRC",
        "VITE_FIREBASE_AUTH_DOMAIN",
        "VITE_FIREBASE_PROJECT_ID",
    }
    assert "carta-staging-743b1" in guia
    for nombre, valor in railway.VALOR_FIJO.items():
        if nombre not in de_firebase:
            assert f"{nombre}={valor}" in guia, nombre


DRENADO = "RAILWAY_DEPLOYMENT_DRAINING_SECONDS"


def test_la_variable_de_drenado_no_se_crea_y_sola_es_de_api(
    capsys: pytest.CaptureFixture[str],
) -> None:
    """T-3.20 (revisión, B2): no se crea desde aquí (la crea Calvin en el panel); se corrige
    sólo en `api`, sólo al valor de la guía y sólo si ya existe."""
    falso = RailwayFalso()
    falso.variables[API].pop(DRENADO)
    codigo, _ = correr(falso, "variable", "api", DRENADO, "5", "--sin-desplegar")
    assert codigo == 2 and DRENADO not in falso.variables[API]
    assert f"api no tiene la variable {DRENADO}" in capsys.readouterr().err
    falso.variables[RESPALDO][DRENADO] = "0"  # en respaldo no se toca aunque exista
    codigo, _ = correr(falso, "variable", "respaldo", DRENADO, "5", "--sin-desplegar")
    assert codigo == 2 and falso.variables[RESPALDO][DRENADO] == "0"
    assert "variableUpsert" not in falso.campos()
    falso.variables[API][DRENADO] = "0"
    codigo, _ = correr(falso, "variable", "api", DRENADO, "4", "--sin-desplegar")
    assert codigo == 2 and falso.variables[API][DRENADO] == "0"
    codigo, _ = correr(falso, "variable", "api", DRENADO, "5", "--sin-desplegar")
    assert codigo == 0 and falso.variables[API][DRENADO] == "5"


@pytest.mark.parametrize("valor", [None, "panel.carta.cooking"])
def test_estado_avisa_si_api_no_tiene_la_direccion_del_panel(valor: str | None) -> None:
    """T-4.39: sin `DOMINIO_PANEL` la API no arranca; mejor saberlo antes de integrar."""
    falso = RailwayFalso()
    if valor is None:
        falso.variables[API].pop("DOMINIO_PANEL")
    else:
        falso.variables[API]["DOMINIO_PANEL"] = valor
    codigo, salida = correr(falso, "estado", "--estricto")
    assert codigo == 1
    assert "api: DOMINIO_PANEL falta o no es panel-staging.carta.cooking" in salida
    assert "paso C.4" in salida


@pytest.mark.ac("AC-43.15")
@pytest.mark.parametrize("valor", ["informar", "apagado", ""])
def test_estado_avisa_si_staging_no_exige_trusted_types(valor: str) -> None:
    """T-4.42: la marcha atrás no se queda puesta sin que nadie lo diga."""
    falso = RailwayFalso()
    falso.variables[API]["TRUSTED_TYPES"] = valor
    codigo, salida = correr(falso, "estado", "--estricto")
    assert codigo == 1
    assert "api: TRUSTED_TYPES no es exigir (deploy/railway/README.md, paso C.4)" in salida


def test_trusted_types_no_se_escribe_en_otro_servicio(capsys: pytest.CaptureFixture[str]) -> None:
    falso = RailwayFalso()
    falso.variables[RESPALDO]["TRUSTED_TYPES"] = "informar"  # aunque exista ahí
    codigo, salida = correr(falso, "variable", "respaldo", "TRUSTED_TYPES", "exigir")
    assert (codigo, salida, falso.peticiones) == (2, "", [])
    assert "TRUSTED_TYPES sólo es de «api»" in capsys.readouterr().err


@pytest.mark.parametrize("valor", [None, "exigir"])
def test_sin_la_variable_trusted_types_se_exige_y_no_hay_aviso(valor: str | None) -> None:
    falso = RailwayFalso()
    falso.variables[API]["ANTHROPIC_API_KEY"] = None  # sellada: lo demás está sano
    if valor is not None:
        falso.variables[API]["TRUSTED_TYPES"] = valor
    codigo, salida = correr(falso, "estado", "--estricto")
    assert (codigo, "TRUSTED_TYPES" in salida) == (0, False)


@pytest.mark.parametrize("valor", [None, "0"])
def test_estado_avisa_si_api_no_tiene_el_drenado_de_la_guia(valor: str | None) -> None:
    falso = RailwayFalso()
    if valor is None:
        falso.variables[API].pop(DRENADO)
    else:
        falso.variables[API][DRENADO] = valor
    codigo, salida = correr(falso, "estado", "--estricto")
    assert codigo == 1
    assert f"api: {DRENADO} falta o no es 5" in salida


def test_variable_solo_corrige_una_que_el_servicio_ya_tiene(
    capsys: pytest.CaptureFixture[str],
) -> None:
    falso = RailwayFalso()
    codigo, _ = correr(falso, "variable", "respaldo", "WORKERS", "2")  # WORKERS es de api
    assert codigo == 2 and "variableUpsert" not in falso.campos()
    assert "respaldo no tiene la variable WORKERS" in capsys.readouterr().err


@pytest.mark.parametrize(
    "orden",
    [
        ("variable", "Postgres", "WORKERS", "2"),
        ("redesplegar", "Postgres"),
        ("redesplegar", "postgres"),
    ],
)
def test_la_base_se_mira_pero_no_se_opera(
    orden: tuple[str, ...], capsys: pytest.CaptureFixture[str]
) -> None:
    falso = RailwayFalso()
    falso.variables[POSTGRES]["WORKERS"] = "1"
    codigo, _ = correr(falso, *orden)
    assert codigo == 2
    assert not {"variableUpsert", "deploymentRedeploy"} & set(falso.campos())
    assert "sólo api y respaldo" in capsys.readouterr().err
    assert correr(falso, "variables", "Postgres")[0] == 0, "mirar sí se puede"


def test_sin_desplegar_y_esperar_no_van_juntos(capsys: pytest.CaptureFixture[str]) -> None:
    falso = RailwayFalso()
    codigo, _ = correr(falso, "variable", "api", "WORKERS", "3", "--sin-desplegar", "--esperar")
    assert codigo == 2 and falso.peticiones == []
    assert "no van juntos" in capsys.readouterr().err


# ── Nunca una traza ──────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("errores", "mensaje"),
    [
        (["boom"], "boom"),
        ("texto", "texto"),
        ([None], "None"),
        ({"message": "uno solo"}, "uno solo"),
        ([7, {"message": "dos"}, {"otra": 1}], "7; dos; error sin mensaje"),
    ],
)
def test_un_errors_con_otra_forma_no_acaba_en_traza(
    errores: object, mensaje: str, capsys: pytest.CaptureFixture[str]
) -> None:
    falso = RailwayFalso()
    falso.respuesta_forzada = httpx.Response(200, json={"errors": errores})
    assert correr(falso, "estado")[0] == 2
    assert capsys.readouterr().err == f"railway: Railway rechazó la consulta: {mensaje}\n"


def test_datos_con_formas_raras_salen_en_una_linea(capsys: pytest.CaptureFixture[str]) -> None:
    casos: list[tuple[tuple[str, ...], str, Callable[[dict[str, Any]], None]]] = [
        (
            ("estado",),
            "environment",
            lambda d: d["environment"]["serviceInstances"]["edges"][0]["node"].update(
                serviceName=None
            ),
        ),
        (
            ("estado",),
            "environment",
            lambda d: d["environment"]["serviceInstances"]["edges"][0]["node"].update(
                latestDeployment="x"
            ),
        ),
        (("variables", "api"), "variables", lambda d: d.update(variables=["a=b", "c"])),
        (("dominios", "api"), "domains", lambda d: d.update(domains=None)),
    ]
    for orden, campo, cambiar in casos:
        falso = RailwayFalso()
        _alterar(falso, campo, cambiar)
        assert correr(falso, *orden)[0] == 2, orden
        error = capsys.readouterr().err
        assert error.startswith("railway: respuesta inesperada de Railway"), error
        assert error.count("\n") == 1 and "Traceback" not in error


@pytest.mark.parametrize("meta", ["texto", ["a"], 5, None])
def test_un_meta_que_no_es_objeto_no_rompe_el_listado(meta: object) -> None:
    falso = RailwayFalso()
    _alterar(falso, "deployments", lambda d: d["deployments"]["edges"][0]["node"].update(meta=meta))
    codigo, salida = correr(falso, "despliegues", "api")
    assert codigo == 0 and salida.splitlines()[1].split()[:2] == ["d-api-1", "SUCCESS"]


def test_un_atributo_con_json_abismal_no_tumba_los_logs() -> None:
    falso = RailwayFalso()
    _alterar(
        falso,
        "deploymentLogs",
        lambda d: d["deploymentLogs"][0].update(
            message="", attributes=[{"key": "a", "value": "[" * 200_000}]
        ),
    )
    codigo, salida = correr(falso, "logs", "api")
    assert codigo == 0 and len(salida.splitlines()[1]) == 2001


def test_ctrl_c_sale_con_130_y_sin_traza(capsys: pytest.CaptureFixture[str]) -> None:
    def interrumpir(_peticion: httpx.Request) -> httpx.Response:
        raise KeyboardInterrupt

    with httpx.Client(transport=httpx.MockTransport(interrumpir)) as cliente:
        codigo = railway.main(["estado"], cliente=cliente, salida=lambda _linea: None)
    assert codigo == 130
    assert capsys.readouterr().err == "railway: interrumpido\n"


def test_el_limite_de_tasa_se_dice_con_su_espera(capsys: pytest.CaptureFixture[str]) -> None:
    falso = RailwayFalso()
    falso.respuesta_forzada = httpx.Response(429, text="Too Many", headers={"Retry-After": "60"})
    assert correr(falso, "estado")[0] == 2
    assert capsys.readouterr().err == (
        "railway: Railway limita las peticiones (429; 1000 por hora): reintenta en 60 s\n"
    )


# ── Estado: los verdes engañosos ─────────────────────────────────────────────


def test_estado_estricto_no_da_verde_con_staging_vacio() -> None:
    falso = RailwayFalso()
    falso.instancias, falso.disparadores = [], []
    codigo, salida = correr(falso, "estado", "--estricto")
    assert codigo == 1 and "staging no tiene ningún servicio" in salida


def test_estado_avisa_si_falta_un_servicio() -> None:
    falso = _sano()
    falso.instancias = [i for i in falso.instancias if i["node"]["serviceName"] != "respaldo"]
    codigo, salida = correr(falso, "estado", "--estricto")
    assert codigo == 1 and "- falta el servicio «respaldo» en staging" in salida


def test_estado_avisa_si_api_no_sigue_ninguna_rama() -> None:
    falso = _sano()
    falso.disparadores = [_disparador(RESPALDO, "master")]
    codigo, salida = correr(falso, "estado", "--estricto")
    assert codigo == 1 and "- api: no sigue ninguna rama (sin fuente conectada)" in salida


@pytest.mark.parametrize("orden", [("otra", "master"), ("master", "otra")])
def test_estado_ve_todas_las_ramas_de_un_servicio(orden: tuple[str, str]) -> None:
    falso = _sano()
    falso.disparadores = [
        _disparador(API, orden[0]),
        _disparador(API, orden[1]),
        _disparador(RESPALDO, "master"),
    ]
    codigo, salida = correr(falso, "estado", "--estricto")
    assert codigo == 1 and "- api: sigue la rama «otra», no «master»" in salida


def test_la_rama_se_compara_tal_cual() -> None:
    falso = _sano()
    falso.disparadores = [_disparador(API, "Master"), _disparador(RESPALDO, "master")]
    codigo, salida = correr(falso, "estado", "--estricto")
    assert codigo == 1 and "«Master»" in salida


@pytest.mark.parametrize("estado", ["REMOVED", "SKIPPED", "SLEEPING", "NEEDS_APPROVAL"])
def test_estado_avisa_si_api_no_tiene_un_despliegue_activo(estado: str) -> None:
    falso = _sano()
    falso.instancias[0] = _instancia(API, "api", estado, "d-x")
    codigo, salida = correr(falso, "estado", "--estricto")
    assert codigo == 1 and f"- api: no tiene un despliegue activo (estado: {estado})" in salida


def test_estado_avisa_si_api_nunca_se_desplego() -> None:
    falso = _sano()
    falso.instancias[0]["node"]["latestDeployment"] = None
    codigo, salida = correr(falso, "estado", "--estricto")
    assert codigo == 1 and "- api: no tiene un despliegue activo (estado: ninguno)" in salida


@pytest.mark.parametrize("estado", ["INITIALIZING", "BUILDING", "DEPLOYING"])
def test_un_despliegue_en_curso_no_es_un_aviso(estado: str) -> None:
    falso = _sano()
    falso.instancias[0] = _instancia(API, "api", estado, "d-x")
    assert correr(falso, "estado", "--estricto")[0] == 0


def test_con_dos_servicios_que_solo_difieren_en_mayusculas_gana_el_exacto(
    capsys: pytest.CaptureFixture[str],
) -> None:
    falso = RailwayFalso()
    falso.instancias.append(_instancia("s-API", "API", "SUCCESS", "d-API-1"))
    assert correr(falso, "despliegues", "API")[0] == 0
    assert falso.peticiones[-1]["variables"]["entrada"]["serviceId"] == "s-API"
    assert correr(falso, "despliegues", "api")[0] == 0
    assert falso.peticiones[-1]["variables"]["entrada"]["serviceId"] == API
    assert correr(falso, "despliegues", "Api")[0] == 2
    assert "«Api» es ambiguo" in capsys.readouterr().err


# ── Redesplegar ──────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("estado", "motivo"),
    [
        ("INITIALIZING", "usa `esperar api`"),
        ("QUEUED", "usa `esperar api`"),
        ("WAITING", "usa `esperar api`"),
        ("BUILDING", "usa `esperar api`"),
        ("DEPLOYING", "usa `esperar api`"),
        ("REMOVED", "no se repite desde aquí"),
        ("SKIPPED", "no se repite desde aquí"),
        ("SLEEPING", "no se repite desde aquí"),
    ],
)
def test_redesplegar_solo_repite_un_despliegue_terminado(
    estado: str, motivo: str, capsys: pytest.CaptureFixture[str]
) -> None:
    falso = RailwayFalso()
    falso.instancias[0] = _instancia(API, "api", estado, "d-x")
    assert correr(falso, "redesplegar", "api")[0] == 2
    assert "deploymentRedeploy" not in falso.campos()
    assert motivo in capsys.readouterr().err


@pytest.mark.parametrize("estado", ["SUCCESS", "FAILED", "CRASHED"])
def test_redesplegar_repite_un_despliegue_bueno_o_fallido(estado: str) -> None:
    falso = RailwayFalso()
    falso.instancias[0] = _instancia(API, "api", estado, "d-x")
    assert correr(falso, "redesplegar", "api")[0] == 0
    assert falso.peticiones[-1]["variables"] == {"id": "d-x"}


# ── Esperar ──────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("plazo", ["nan", "inf", "-inf", "0", "0.5", "3601", "1e999", "diez", ""])
def test_un_plazo_que_no_es_finito_y_razonable_es_uso_incorrecto(plazo: str) -> None:
    falso = RailwayFalso()
    with falso.cliente() as cliente, pytest.raises(SystemExit) as salida:
        railway.main(["esperar", "api", f"--plazo={plazo}"], cliente=cliente)
    assert salida.value.code == 2 and falso.peticiones == []


@pytest.mark.parametrize("plazo", [float("nan"), float("inf"), 0.0, -5.0, 3600.5])
def test_esperar_no_acepta_un_plazo_sin_fin(plazo: float) -> None:
    falso, reloj = RailwayFalso(), Reloj()
    with pytest.raises(railway.ErrorRailway, match="el plazo va de 1 a 3600"):
        _esperar(falso, reloj, distinto_de=None, plazo=plazo)
    assert reloj.pausas == [] and falso.peticiones == []


def test_esperar_se_rinde_justo_al_cumplirse_el_plazo() -> None:
    falso, reloj = RailwayFalso(), Reloj()
    falso.instancias[0] = _instancia(API, "api", "BUILDING", "d-api-2")
    with pytest.raises(railway.ErrorRailway, match="último estado: BUILDING"):
        _esperar(falso, reloj, distinto_de=None, plazo=20.0)
    assert reloj.pausas == [10.0, 10.0]


@pytest.mark.parametrize(
    "estado", ["REMOVED", "SKIPPED", "SLEEPING", "NEEDS_APPROVAL", "ESTADO_QUE_NO_EXISTE"]
)
def test_esperar_no_se_queda_mirando_un_estado_que_no_avanza(estado: str) -> None:
    falso, reloj = RailwayFalso(), Reloj()
    falso.instancias[0] = _instancia(API, "api", estado, "d-api-2")
    servicio = _esperar(falso, reloj, distinto_de="d-api-1")
    assert servicio.despliegue_estado == estado and reloj.pausas == []
    assert _correr_con_reloj(falso, reloj, "esperar", "api")[0] == 1


@pytest.mark.parametrize("estado", ["INITIALIZING", "QUEUED", "WAITING", "BUILDING", "DEPLOYING"])
def test_esperar_sigue_mientras_el_despliegue_esta_en_curso(estado: str) -> None:
    falso, reloj = RailwayFalso(), Reloj()
    falso.instancias[0] = _instancia(API, "api", estado, "d-api-2")
    with pytest.raises(railway.ErrorRailway, match="no terminó de desplegar en 30 s"):
        _esperar(falso, reloj, distinto_de=None, plazo=30.0)
    assert reloj.pausas == [10.0, 10.0, 10.0]


@pytest.mark.parametrize(
    ("orden", "final", "codigo"),
    [
        (("variable", "api", "WORKERS", "3", "--esperar"), "SUCCESS", 0),
        (("redesplegar", "api", "--esperar"), "SUCCESS", 0),
        (("variable", "api", "WORKERS", "3", "--esperar"), "FAILED", 1),
        (("redesplegar", "api", "--esperar"), "CRASHED", 1),
    ],
)
def test_esperar_tras_un_cambio_sigue_al_despliegue_nuevo(
    orden: tuple[str, ...], final: str, codigo: int
) -> None:
    falso, reloj = RailwayFalso(), Reloj()

    def avanzar() -> None:
        if len(reloj.pausas) == 2:
            falso.instancias[0] = _instancia(API, "api", "BUILDING", "d-api-2")
        if len(reloj.pausas) == 3:
            falso.instancias[0] = _instancia(API, "api", final, "d-api-2")

    falso.al_listar_servicios = avanzar
    obtenido, salida = _correr_con_reloj(falso, reloj, *orden)
    assert obtenido == codigo
    assert reloj.pausas == [10.0, 10.0, 10.0], "el despliegue viejo, en SUCCESS, no se da por bueno"
    assert f"api: {final}" in salida and "(d-api-2)" in salida


def _con_fallos(falso: RailwayFalso, fallan: set[int], fallo: str) -> httpx.MockTransport:
    """Las peticiones cuyo número (desde 1) está en `fallan` fallan como dice `fallo`."""
    cuenta = {"n": 0}

    def manejar(peticion: httpx.Request) -> httpx.Response:
        cuenta["n"] += 1
        if cuenta["n"] not in fallan:
            return falso._manejar(peticion)
        if fallo == "timeout":
            raise httpx.ReadTimeout("lento", request=peticion)
        if fallo == "429":
            return httpx.Response(429, headers={"Retry-After": "60"})
        return httpx.Response(502, text="<html>bad gateway</html>")

    return httpx.MockTransport(manejar)


@pytest.mark.parametrize("fallo", ["502", "429", "timeout"])
def test_un_fallo_transitorio_a_mitad_de_la_espera_no_la_aborta(fallo: str) -> None:
    falso, reloj = RailwayFalso(), Reloj()
    falso.instancias[0] = _instancia(API, "api", "BUILDING", "d-api-2")

    def avanzar() -> None:
        if len(reloj.pausas) >= 4:
            falso.instancias[0] = _instancia(API, "api", "SUCCESS", "d-api-2")

    falso.al_listar_servicios = avanzar
    # 1 projectToken, 2 primer sondeo; 3, 4 y 5 fallan seguidos; el 6 ya ve el SUCCESS.
    with httpx.Client(transport=_con_fallos(falso, {3, 4, 5}, fallo)) as cliente:
        codigo = railway.main(
            ["esperar", "api"],
            cliente=cliente,
            salida=lambda _linea: None,
            dormir=reloj.dormir,
            reloj=lambda: reloj.ahora,
        )
    assert codigo == 0 and reloj.pausas == [10.0] * 4


def test_cuatro_fallos_seguidos_si_abortan_la_espera(capsys: pytest.CaptureFixture[str]) -> None:
    falso, reloj = RailwayFalso(), Reloj()
    falso.instancias[0] = _instancia(API, "api", "BUILDING", "d-api-2")
    with httpx.Client(transport=_con_fallos(falso, {3, 4, 5, 6}, "502")) as cliente:
        codigo = railway.main(
            ["esperar", "api"],
            cliente=cliente,
            salida=lambda _linea: None,
            dormir=reloj.dormir,
            reloj=lambda: reloj.ahora,
        )
    assert codigo == 2 and reloj.pausas == [10.0] * 4
    assert capsys.readouterr().err == "railway: Railway respondió 502\n"


def test_un_rechazo_que_no_es_transitorio_aborta_la_espera_a_la_primera() -> None:
    falso, reloj = RailwayFalso(), Reloj()
    falso.instancias[0] = _instancia(API, "api", "BUILDING", "d-api-2")

    def manejar(peticion: httpx.Request) -> httpx.Response:
        if len(falso.peticiones) >= 2:
            return httpx.Response(401, json={"errors": [{"message": "Unauthorized"}]})
        return falso._manejar(peticion)

    with httpx.Client(transport=httpx.MockTransport(manejar)) as cliente:
        codigo = railway.main(
            ["esperar", "api"],
            cliente=cliente,
            salida=lambda _linea: None,
            dormir=reloj.dormir,
            reloj=lambda: reloj.ahora,
        )
    assert codigo == 2 and reloj.pausas == [10.0]


# ── Lo que llega de Railway es texto ajeno ───────────────────────────────────


def test_un_mensaje_de_commit_hostil_sale_limpio_y_recortado() -> None:
    falso = RailwayFalso()
    hostil = "fix\x1b[2J\x1b[8moculto‮txt " + "y" * 200
    _alterar(
        falso,
        "deployments",
        lambda d: d["deployments"]["edges"][0]["node"]["meta"].update(commitMessage=hostil),
    )
    codigo, salida = correr(falso, "despliegues", "api")
    assert codigo == 0 and "\x1b" not in salida and "‮" not in salida
    mensaje = salida.splitlines()[1].split("a2089c1  ")[1]
    assert len(mensaje) == 70 and mensaje.startswith("fix[2J[8mocultotxt yyy")


def test_un_log_con_saltos_no_puede_imitar_otra_linea() -> None:
    falso = RailwayFalso()
    _alterar(
        falso,
        "deploymentLogs",
        lambda d: d["deploymentLogs"][0].update(
            message="ok\n2026-11-11T00:00:00 info FALSA\x1b[31m\r otra\x85más"
        ),
    )
    codigo, salida = correr(falso, "logs", "api")
    assert codigo == 0 and len(salida.splitlines()) == 2
    assert salida.splitlines()[1] == (
        "2026-11-11T04:01:31 error ok 2026-11-11T00:00:00 info FALSA[31m  otra más"
    )


def test_una_linea_de_log_gigante_se_acota() -> None:
    linea = {"timestamp": "2026-11-11T04:01:31Z", "severity": "info", "message": "x" * 1_000_000}
    acotada = railway.linea_de_log(linea)
    assert len(acotada) == 2001 and acotada.endswith("x…")


def test_las_variables_no_pueden_romper_la_tabla() -> None:
    falso = RailwayFalso()
    falso.variables[API]["\x1b[2JRARA"] = "v"
    falso.variables[API]["WORKERS"] = "2\nSECRET_KEY  «sellada»"
    codigo, salida = correr(falso, "variables", "api")
    assert codigo == 0 and "\x1b" not in salida
    lineas = salida.splitlines()
    assert len(lineas) == 1 + len(falso.variables[API])
    assert sum(linea.startswith("SECRET_KEY") for linea in lineas) == 1


def test_un_log_sin_hora_no_rompe_el_listado() -> None:
    falso = RailwayFalso()
    _alterar(falso, "httpLogs", lambda d: d["httpLogs"][0].update(timestamp=None))
    codigo, salida = correr(falso, "logs", "api", "--tipo", "http")
    assert codigo == 0 and salida.splitlines()[1] == "- 200 GET /health 3 ms req-1"
    sin_hora = {"timestamp": None, "severity": "info", "message": "hola"}
    assert railway.linea_de_log(sin_hora) == "- info hola"


def test_una_clave_repetida_en_los_atributos_no_esconde_la_primera() -> None:
    linea = {
        "timestamp": "2026-11-11T04:01:31Z",
        "severity": "info",
        "message": "",
        "attributes": [
            {"key": "mensaje", "value": '"real"'},
            {"key": "mensaje", "value": '"falso"'},
        ],
    }
    assert railway.linea_de_log(linea) == "2026-11-11T04:01:31 info real mensaje=falso"


def test_una_linea_sin_mensaje_no_deja_espacio_al_final() -> None:
    vacia = {"timestamp": "2026-11-11T04:01:31Z", "severity": "info", "message": ""}
    assert railway.linea_de_log(vacia) == "2026-11-11T04:01:31 info"


def test_logs_tacha_el_valor_de_un_secreto_sin_sellar_si_aparece() -> None:
    falso = RailwayFalso()
    _alterar(
        falso,
        "deploymentLogs",
        lambda d: d["deploymentLogs"][0].update(
            message=f"llave={SECRETO_SIN_SELLAR} dominio=staging.carta.cooking"
        ),
    )
    codigo, salida = correr(falso, "logs", "api")
    assert codigo == 0 and SECRETO_SIN_SELLAR not in salida
    assert salida.splitlines()[1] == (
        "2026-11-11T04:01:31 error llave=«oculto» dominio=staging.carta.cooking"
    )


def test_cambiar_variable_comprueba_por_si_misma_aunque_no_pase_por_la_orden() -> None:
    """La regla vive en el servicio, no sólo en la orden: quien llame directo tampoco escribe."""
    falso = RailwayFalso()
    with falso.cliente() as cliente:
        operador = railway.Railway(cliente)
        api = operador.servicio("api")
        antes = len(falso.peticiones)
        for nombre, valor in (("DOMINIO", "carta.cooking"), ("SECRET_KEY", "x"), ("WORKERS", "9")):
            with pytest.raises(railway.ErrorRailway):
                operador.cambiar_variable(api, nombre, valor, sin_desplegar=True)
        assert len(falso.peticiones) == antes
        base = operador.servicio("Postgres")
        for accion in (
            lambda: operador.cambiar_variable(base, "WORKERS", "2", sin_desplegar=True),
            lambda: operador.redesplegar(base),
        ):
            with pytest.raises(railway.ErrorRailway, match="Postgres"):
                accion()
    assert not {"variableUpsert", "deploymentRedeploy"} & set(falso.campos())


# ── El código de mesa no llega a la sesión (revisión del PR 11) ──────────────

CODIGO_DE_MESA = "Jx3k9QwLmN2pR7sT4vY8zA"  # 22 caracteres, como `secrets.token_urlsafe(16)`


@pytest.mark.parametrize(
    "ruta",
    [
        f"/m/{CODIGO_DE_MESA}",
        f"/M/{CODIGO_DE_MESA}",
        f"/m/{CODIGO_DE_MESA}/",
        f"/m/{CODIGO_DE_MESA}?x=1",
        f"//m/{CODIGO_DE_MESA}",
        f"/x/m/{CODIGO_DE_MESA}",
        f"/./m/{CODIGO_DE_MESA}",
        f"/staff/m/{CODIGO_DE_MESA}/orden",
        f"/api/v1/p/menu/{CODIGO_DE_MESA}",
        f"/api/v1/p/sesion/entrar/{CODIGO_DE_MESA}",
        f"/api/v1/p/menu/{CODIGO_DE_MESA}?x=1",
    ],
)
def test_logs_http_no_muestra_el_codigo_de_mesa(ruta: str) -> None:
    falso = RailwayFalso()
    _alterar(falso, "httpLogs", lambda d: d["httpLogs"][0].update(path=ruta))
    codigo, salida = correr(falso, "logs", "api", "--tipo", "http")
    assert codigo == 0
    assert CODIGO_DE_MESA not in salida
    assert railway.CODIGO_TACHADO in salida.splitlines()[1]


def test_logs_http_tacha_todo_lo_que_cuelga_de_m_aunque_no_tenga_forma_de_codigo() -> None:
    falso = RailwayFalso()
    _alterar(falso, "httpLogs", lambda d: d["httpLogs"][0].update(path="/m/codigo-viejo-corto"))
    codigo, salida = correr(falso, "logs", "api", "--tipo", "http")
    assert codigo == 0 and "codigo-viejo-corto" not in salida
    assert "GET /m/<codigo> 3 ms req-1" in salida


def test_logs_http_conserva_las_rutas_normales_y_el_id_de_la_peticion() -> None:
    """Sólo se tacha la ruta: un UUID, un archivo con hash o un id de petición de 22
    caracteres se siguen viendo (hacen falta para diagnosticar)."""
    id_de_22 = "nY2Xvka9T7uTCQkrOKjRSw"
    ruta = "/api/v1/admin/platillos/3f2b8c1e-9a4d-4e5f-8b6a-1c2d3e4f5a6b?campo=menu"
    falso = RailwayFalso()
    _alterar(falso, "httpLogs", lambda d: d["httpLogs"][0].update(path=ruta, requestId=id_de_22))
    codigo, salida = correr(falso, "logs", "api", "--tipo", "http")
    assert codigo == 0
    assert salida.splitlines()[1] == (
        f"2026-11-11T04:01:31 200 GET {ruta.split('?')[0]}?campo=<v> 3 ms {id_de_22}"
    )
    for normal in (
        "/health",
        "/menu",
        "/m",
        "/assets/index-DzgFvgFd.js",
        "/api/v1/p/menu/la-ceiba",
    ):
        assert railway.ruta_sin_codigo(normal) == normal


def test_logs_de_ejecucion_tachan_la_ruta_del_comensal() -> None:
    """Un despliegue anterior a T-2.3 escribía `/m/<codigo>` completo en su log de acceso."""
    falso = RailwayFalso()
    _alterar(
        falso,
        "deploymentLogs",
        lambda d: d["deploymentLogs"][0].update(
            message="",
            attributes=[
                {"key": "logger", "value": json.dumps("carta.peticion")},
                {"key": "mensaje", "value": json.dumps(f"GET /m/{CODIGO_DE_MESA} 200")},
                {"key": "ruta", "value": json.dumps(f"/M/{CODIGO_DE_MESA}")},
                {"key": "estado", "value": "200"},
            ],
        ),
    )
    codigo, salida = correr(falso, "logs", "api")
    assert codigo == 0 and CODIGO_DE_MESA not in salida
    assert salida.splitlines()[1] == (
        "2026-11-11T04:01:31 error carta.peticion GET /m/<codigo> 200 ruta=/m/<codigo> estado=200"
    )


# ── T-2.8: el secreto del borde ─────────────────────────────────────────────

BORDE = "SECRETO_DEL_BORDE"
VALOR_DEL_BORDE = "valor-del-borde-que-jamas-debe-verse-0123456789"


@pytest.mark.parametrize("valor", ["quitar", ""])
def test_estado_avisa_si_api_no_tiene_el_secreto_del_borde(valor: str) -> None:
    falso = RailwayFalso()
    if valor == "quitar":
        falso.variables[API].pop(BORDE)
    else:
        falso.variables[API][BORDE] = valor
    codigo, salida = correr(falso, "estado", "--estricto")
    assert codigo == 1
    assert f"api: falta {BORDE}" in salida
    assert "variableUpsert" not in falso.campos()  # avisar no es crearla


def test_sellado_el_secreto_del_borde_no_da_aviso() -> None:
    codigo, salida = correr(RailwayFalso(), "estado")
    assert codigo == 0, salida
    assert BORDE not in salida


def test_sin_sellar_avisa_sin_mostrar_el_valor() -> None:
    falso = RailwayFalso()
    falso.variables[API][BORDE] = VALOR_DEL_BORDE
    codigo, salida = correr(falso, "estado", "--estricto")
    assert codigo == 1
    assert f"api: {BORDE} está sin sellar" in salida
    assert f"api: falta {BORDE}" not in salida
    codigo, salida = correr(falso, "variables", "api")
    assert codigo == 0 and VALOR_DEL_BORDE not in salida and VALOR_DEL_BORDE[:12] not in salida


def test_el_secreto_del_borde_nunca_se_escribe_desde_aqui(
    capsys: pytest.CaptureFixture[str],
) -> None:
    falso = RailwayFalso()
    falso.variables[API].pop(BORDE)
    for orden in (("variable", "api", BORDE, VALOR_DEL_BORDE, "--sin-desplegar"),):
        codigo, salida = correr(falso, *orden)
        assert codigo == 2
        assert BORDE not in falso.variables[API]
        assert VALOR_DEL_BORDE not in salida + capsys.readouterr().err
    falso.variables[API][BORDE] = None  # sellada: tampoco se cambia
    codigo, _ = correr(falso, "variable", "api", BORDE, VALOR_DEL_BORDE, "--sin-desplegar")
    assert codigo == 2 and falso.variables[API][BORDE] is None
    assert "variableUpsert" not in falso.campos()


def test_el_secreto_del_borde_es_solo_de_api() -> None:
    assert railway.SECRETOS_OBLIGATORIOS == {BORDE: "api"}
    assert BORDE in railway.DEBEN_ESTAR_SELLADAS
    assert BORDE not in railway.VARIABLES_NO_SECRETAS


@pytest.mark.parametrize("valor", [None, VALOR_DEL_BORDE])
def test_estado_avisa_de_una_rotacion_a_medias_sin_mostrar_el_valor(valor: str | None) -> None:
    """C3 de la revisión de T-2.8: `SECRETO_DEL_BORDE_NUEVO` sólo existe durante una rotación;
    si sigue ahí, `estado` lo dice (sellada o no) y nunca enseña el valor."""
    falso = RailwayFalso()
    falso.variables[API]["SECRETO_DEL_BORDE_NUEVO"] = valor
    codigo, salida = correr(falso, "estado", "--estricto")
    assert codigo == 1
    assert "api: SECRETO_DEL_BORDE_NUEVO sigue puesta" in salida
    assert (valor is None) != ("SECRETO_DEL_BORDE_NUEVO está sin sellar" in salida)
    assert VALOR_DEL_BORDE not in salida
    assert "variableUpsert" not in falso.campos()
    codigo, _ = correr(falso, "variable", "api", "SECRETO_DEL_BORDE_NUEVO", "x", "--sin-desplegar")
    assert codigo == 2 and falso.variables[API]["SECRETO_DEL_BORDE_NUEVO"] == valor


# ── Logs HTTP por rango (carril I, 17 de diciembre de 2026) ──────────────────
# `httpLogs` no pagina con `limit`: ancla + `beforeLimit`/`afterLimit`. Medido contra staging: las
# filas con hora <= ancla son `beforeLimit` + 1 (la ancla entra) y las de hora > ancla,
# `afterLimit`, en orden ascendente. El falso de abajo hace exactamente eso.


def _fila(segundo: int, ruta: str = "/health", **extra: Any) -> dict[str, Any]:
    return {
        "timestamp": f"2026-11-11T04:{segundo // 60:02d}:{segundo % 60:02d}.500000000Z",
        "method": "GET",
        "path": ruta,
        "httpStatus": 200,
        "totalDuration": 3,
        "requestId": f"req-{segundo}",
        **extra,
    }


def _con_http(falso: RailwayFalso, filas: list[dict[str, Any]], invertido: bool = False) -> None:
    """`invertido`: cada página llega en orden descendente (la API no promete el orden)."""

    def datos(cuerpo: dict[str, Any]) -> dict[str, Any]:
        v = cuerpo["variables"]
        ancla = railway._ns(v["ancla"])
        previas = [f for f in filas if railway._ns(f["timestamp"]) <= ancla]
        despues = [f for f in filas if railway._ns(f["timestamp"]) > ancla]
        pagina = previas[-(v["antes"] + 1) :] + despues[: v["despues"]]
        return {"httpLogs": pagina[::-1] if invertido else pagina}

    original = falso._datos

    def manejar(cuerpo: dict[str, Any]) -> dict[str, Any]:
        return datos(cuerpo) if "httpLogs" in cuerpo["query"] else original(cuerpo)

    falso._datos = manejar  # type: ignore[method-assign]


def _http(falso: RailwayFalso) -> list[dict[str, Any]]:
    return [p for p in falso.peticiones if "httpLogs" in p["query"]]


def _requests(salida: str) -> list[str]:
    return [linea.split()[-1] for linea in salida.splitlines() if not linea.startswith("#")]


@pytest.fixture
def paginas_chicas(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(railway, "PAGINA_HTTP", 5)


def test_sin_rango_http_da_las_n_mas_recientes_no_una() -> None:
    falso = RailwayFalso()
    _con_http(falso, [_fila(s) for s in range(1, 31)])
    codigo, salida = correr(falso, "logs", "api", "--tipo", "http", "-n", "10")
    assert codigo == 0
    assert _requests(salida) == [f"req-{s}" for s in range(21, 31)], "las 10 últimas, en orden"
    assert salida.splitlines()[0].endswith("10 líneas")
    assert "# aviso: hay más líneas que las 10 pedidas" in salida
    assert len(_http(falso)) == 1


def test_sin_rango_y_con_menos_lineas_que_n_no_hay_aviso() -> None:
    falso = RailwayFalso()
    _con_http(falso, [_fila(s) for s in range(1, 4)])
    codigo, salida = correr(falso, "logs", "api", "--tipo", "http", "-n", "10")
    assert codigo == 0 and len(_requests(salida)) == 3 and "aviso" not in salida


def test_rango_recorre_paginas_sin_duplicar_ni_saltar_el_borde(paginas_chicas: None) -> None:
    falso = RailwayFalso()
    _con_http(falso, [_fila(s) for s in range(1, 13)])  # 12 filas, páginas de 5
    codigo, salida = correr(
        falso, "logs", "api", "--tipo", "http", "--desde", "2026-11-11T04:00:00Z", "-n", "100"
    )
    assert codigo == 0
    assert _requests(salida) == [f"req-{s}" for s in range(1, 13)], "ni repetidas ni saltadas"
    assert salida.splitlines()[0].endswith("12 líneas") and "aviso" not in salida
    anclas = [p["variables"]["ancla"] for p in _http(falso)]
    assert anclas[0] == "2026-11-11T03:59:59.999999999Z", "un ns antes de --desde"
    assert railway._ns(anclas[1]) == railway._ns(_fila(5)["timestamp"]) - 1
    assert railway._ns(anclas[2]) == railway._ns(_fila(9)["timestamp"]) - 1
    assert len(anclas) == 3, "la tercera trae 4 de 5: ya no queda nada"


def test_el_borde_se_repite_en_la_api_y_el_guion_lo_descarta(paginas_chicas: None) -> None:
    """Con 6 filas y páginas de 5, la fila 5 llega en las dos páginas: sale una vez."""
    falso = RailwayFalso()
    _con_http(falso, [_fila(s) for s in range(1, 7)])
    codigo, salida = correr(falso, "logs", "api", "--tipo", "http", "--horas", "1")
    assert codigo == 0
    assert _requests(salida) == [f"req-{s}" for s in range(1, 7)]
    segunda = _http(falso)[1]
    assert railway._ns(segunda["variables"]["ancla"]) == railway._ns(_fila(5)["timestamp"]) - 1


def test_lo_anterior_a_desde_y_posterior_a_hasta_no_sale(paginas_chicas: None) -> None:
    falso = RailwayFalso()
    _con_http(falso, [_fila(s) for s in range(1, 21)])
    codigo, salida = correr(
        falso,
        "logs", "api", "--tipo", "http",
        "--desde", "2026-11-11T04:00:07Z",
        "--hasta", "2026-11-11T04:00:12.5Z",
    )  # fmt: skip
    assert codigo == 0
    assert _requests(salida) == [f"req-{s}" for s in range(7, 13)]
    assert len(_http(falso)) == 2, "al ver una fila posterior a --hasta ya no pide más"


def test_zona_horaria_del_rango_se_convierte_a_utc(paginas_chicas: None) -> None:
    falso = RailwayFalso()
    _con_http(falso, [_fila(s) for s in range(1, 4)])
    # 22:00 en -06:00 es 04:00 UTC del día siguiente
    correr(falso, "logs", "api", "--tipo", "http", "--desde", "2026-11-10T22:00:00-06:00")
    assert _http(falso)[0]["variables"]["ancla"] == "2026-11-11T03:59:59.999999999Z"


def test_tope_de_lineas_se_dice_y_corta(paginas_chicas: None) -> None:
    falso = RailwayFalso()
    _con_http(falso, [_fila(s) for s in range(1, 13)])
    codigo, salida = correr(falso, "logs", "api", "--tipo", "http", "--horas", "1", "-n", "7")
    assert codigo == 0
    assert _requests(salida) == [f"req-{s}" for s in range(1, 8)]
    assert salida.splitlines()[-1] == "# aviso: tope de 7 líneas (-n): hay más en el rango"


def test_tope_de_paginas_se_dice_y_corta(
    paginas_chicas: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(railway, "MAX_PAGINAS_HTTP", 2)
    falso = RailwayFalso()
    _con_http(falso, [_fila(s) for s in range(1, 30)])
    codigo, salida = correr(falso, "logs", "api", "--tipo", "http", "--horas", "1", "-n", "100")
    assert codigo == 0
    assert len(_http(falso)) == 2
    assert _requests(salida) == [f"req-{s}" for s in range(1, 10)]
    assert "# aviso: tope de 2 páginas de 5" in salida.splitlines()[-1]


def test_rango_vacio_sale_con_cero_lineas_y_sin_aviso() -> None:
    falso = RailwayFalso()
    _con_http(falso, [])
    codigo, salida = correr(falso, "logs", "api", "--tipo", "http", "--horas", "2")
    assert codigo == 0
    assert salida.splitlines() == ["# api · despliegue d-api-1 · http · 0 líneas"]
    assert len(_http(falso)) == 1


def test_el_filtro_viaja_en_cada_pagina(paginas_chicas: None) -> None:
    falso = RailwayFalso()
    _con_http(falso, [_fila(s) for s in range(1, 9)])
    correr(falso, "logs", "api", "--tipo", "http", "--horas", "1", "--filtro", "@httpStatus:500")
    assert {p["variables"]["filtro"] for p in _http(falso)} == {"@httpStatus:500"}


def test_la_consulta_http_no_pide_la_ip_ni_el_user_agent() -> None:
    consulta = " ".join(railway.CONSULTA_LOGS_HTTP.split())
    for campo in ("srcIp", "clientUa", "host", "upstreamAddress"):
        assert campo not in consulta
    assert "anchorDate: $ancla" in consulta and "limit:" not in consulta.replace("Limit", "")


def test_http_con_rango_tacha_codigos_de_mesa_e_ips(paginas_chicas: None) -> None:
    falso = RailwayFalso()
    _con_http(
        falso,
        [
            _fila(1, f"/m/{CODIGO_DE_MESA}"),
            _fila(2, f"/api/v1/p/menu/{CODIGO_DE_MESA}?x=1"),
            _fila(3, "/x/203.0.113.77/y"),
            _fila(4, "/x/2001:db8:85a3::8a2e:370:7334"),
            _fila(5, "/x/fe80::1"),
            _fila(6, "/ok", requestId="203.0.113.9"),
        ],
    )
    codigo, salida = correr(falso, "logs", "api", "--tipo", "http", "--horas", "1")
    assert codigo == 0
    for crudo in (CODIGO_DE_MESA, "203.0.113", "2001:db8", "8a2e", "fe80"):
        assert crudo not in salida, crudo
    assert salida.count("<codigo>") == 2 and salida.count("<ip>") == 4
    assert "04:00:06 200 GET /ok" in salida, "la hora y lo demás se quedan"


@pytest.mark.parametrize(
    ("texto", "esperado"),
    [
        ("de 10.0.0.1 a 192.168.1.20:8080", "de <ip> a <ip>:8080"),
        ("ip=::1 y ::ffff:1.2.3.4 y 2001:db8::", "ip=<ip> y <ip> y <ip>"),
        ("2026-11-11T04:01:31 12:30:45 v1.2.3 0.1.0", "2026-11-11T04:01:31 12:30:45 v1.2.3 0.1.0"),
        ("999.1.1.1 1.2.3.4.5 a1.2.3.4", "999.1.1.1 1.2.3.4.5 a1.2.3.4"),
        ("de fe80::1. y 10.0.0.1.", "de <ip>. y <ip>."),
    ],
)
def test_tachar_ips(texto: str, esperado: str) -> None:
    assert railway.tachar_ips(texto) == esperado


def test_los_logs_de_ejecucion_tambien_tachan_ips() -> None:
    falso = RailwayFalso()
    _alterar(
        falso,
        "deploymentLogs",
        lambda d: d["deploymentLogs"][0].update(message="cliente 198.51.100.4 pidió algo"),
    )
    codigo, salida = correr(falso, "logs", "api")
    assert codigo == 0 and "198.51.100.4" not in salida and "cliente <ip> pidió" in salida


@pytest.mark.parametrize(
    "argv",
    [
        ("--tipo", "http", "--desde", "2026-11-11T04:00:00"),  # sin zona
        ("--tipo", "http", "--desde", "ayer"),
        ("--tipo", "http", "--horas", "0"),
        ("--tipo", "http", "--horas", "169"),
    ],
)
def test_argumentos_de_rango_invalidos_salen_con_2_sin_red(argv: tuple[str, ...]) -> None:
    falso = RailwayFalso()
    with pytest.raises(SystemExit) as salida:
        correr(falso, "logs", "api", *argv)
    assert salida.value.code == 2 and falso.peticiones == []


@pytest.mark.parametrize(
    "argv",
    [
        ("--horas", "1"),  # tipo ejecucion
        ("--tipo", "construccion", "--desde", "2026-11-11T04:00:00Z"),
        ("--tipo", "http", "--horas", "1", "--desde", "2026-11-11T04:00:00Z"),
        ("--tipo", "http", "--hasta", "2026-11-11T04:00:00Z"),
        ("--tipo", "http", "--desde", "2026-11-11T04:00:00Z", "--hasta", "2026-11-11T04:00:00Z"),
        ("--tipo", "http", "--desde", "2026-11-11T04:00:00Z", "--hasta", "2026-11-11T03:00:00Z"),
    ],
)
def test_combinaciones_de_rango_incoherentes_se_rechazan(
    argv: tuple[str, ...], capsys: pytest.CaptureFixture[str]
) -> None:
    falso = RailwayFalso()
    _con_http(falso, [_fila(1)])
    codigo, salida = correr(falso, "logs", "api", *argv)
    assert (codigo, salida) == (2, "")
    assert _http(falso) == []
    assert capsys.readouterr().err.startswith("railway:")


def test_una_hora_ilegible_en_el_rango_es_un_error_de_una_linea(
    capsys: pytest.CaptureFixture[str],
) -> None:
    falso = RailwayFalso()
    _con_http(falso, [_fila(1, timestamp="mañana")])
    codigo, _ = correr(falso, "logs", "api", "--tipo", "http", "--horas", "1")
    assert codigo == 2 and "hora ilegible" in capsys.readouterr().err


def test_un_rango_de_otro_despliegue_se_rechaza_antes_de_pedir_lineas() -> None:
    falso = RailwayFalso()
    falso.despliegue_environment = "e-produccion"
    codigo, _ = correr(
        falso, "logs", "api", "--tipo", "http", "--horas", "1", "--despliegue", "d-x"
    )
    assert codigo == 2 and _http(falso) == []


# ── Revisión de la maestra sobre dd13163 (17 de diciembre de 2026) ───────────

SECRETO_DE_ACCESO = "AB1cDe2FgH3iJk4LmN5oPq6RsT7uV8"
ENLACE_DE_ACCESO = (
    f"/admin/acceso?apiKey=AIzaSyLlaveWeb123&oobCode={SECRETO_DE_ACCESO}&mode=signIn&lang=es"
)


def test_a1_http_tacha_el_valor_de_cada_parametro_de_la_consulta(paginas_chicas: None) -> None:
    falso = RailwayFalso()
    _con_http(
        falso,
        [
            _fila(1, ENLACE_DE_ACCESO),
            _fila(2, f"/api/v1/p/algo?codigo={CODIGO_DE_MESA}"),
            _fila(3, "/x?sin_valor&a=1"),
        ],
    )
    codigo, salida = correr(falso, "logs", "api", "--tipo", "http", "--horas", "1")
    assert codigo == 0
    for credencial in (SECRETO_DE_ACCESO, "AIzaSyLlaveWeb123", CODIGO_DE_MESA, "=1"):
        assert credencial not in salida, credencial
    assert "/admin/acceso?apiKey=<v>&oobCode=<v>&mode=<v>&lang=<v> " in salida
    assert "/api/v1/p/algo?codigo=<v> " in salida
    assert "/x?sin_valor&a=<v> " in salida, "las claves se conservan"


def test_a1_los_logs_de_ejecucion_tachan_la_consulta_aunque_venga_como_entidad_html() -> None:
    falso = RailwayFalso()
    _alterar(
        falso,
        "deploymentLogs",
        lambda d: d["deploymentLogs"][0].update(
            message=f"enlace https://x.example/admin/acceso?apiKey=K1&amp;oobCode={SECRETO_DE_ACCESO}"
        ),
    )
    codigo, salida = correr(falso, "logs", "api")
    assert codigo == 0 and SECRETO_DE_ACCESO not in salida and "K1" not in salida
    assert "oobCode=<v>" in salida


def test_a2_doce_lineas_con_la_misma_hora_no_se_pierden_en_silencio(paginas_chicas: None) -> None:
    """La API no pagina dentro de una misma hora (cualquier ancla < T devuelve las mismas
    primeras filas): con más empatadas que una página, o salen todas o sale el aviso."""
    falso = RailwayFalso()
    empatadas = [{**_fila(3), "requestId": f"tie-{i}"} for i in range(12)]
    _con_http(falso, [_fila(1), _fila(2), *empatadas, _fila(4), _fila(5)])
    codigo, salida = correr(falso, "logs", "api", "--tipo", "http", "--horas", "1", "-n", "100")
    assert codigo == 0
    vistas = _requests(salida)
    assert vistas[:2] == ["req-1", "req-2"] and vistas[-2:] == ["req-4", "req-5"]
    assert len(vistas) == 12 or "comparten la hora" in salida, "pérdida sin aviso"
    assert "# aviso: más de 5 líneas comparten la hora 2026-11-11T04:00:03.500000000Z" in salida
    assert len(_http(falso)) <= railway.MAX_PAGINAS_HTTP


def test_a2_una_hora_empatada_que_cabe_en_la_pagina_sale_entera(paginas_chicas: None) -> None:
    falso = RailwayFalso()
    empatadas = [{**_fila(3), "requestId": f"tie-{i}"} for i in range(4)]
    _con_http(falso, [_fila(1), _fila(2), *empatadas, _fila(4), _fila(5), _fila(6)])
    codigo, salida = correr(falso, "logs", "api", "--tipo", "http", "--horas", "1", "-n", "100")
    assert codigo == 0 and "aviso" not in salida
    assert _requests(salida) == [
        "req-1", "req-2", "tie-0", "tie-1", "tie-2", "tie-3", "req-4", "req-5", "req-6",
    ]  # fmt: skip


def test_a2_la_ancla_lleva_nanosegundos() -> None:
    assert railway._iso_ns(1_794_369_605_499_999_999) == "2026-11-11T04:00:05.499999999Z"
    assert railway._ns(railway._iso_ns(1_794_369_605_000_000_001)) == 1_794_369_605_000_000_001


def test_a3_sin_hasta_no_hay_techo_aunque_el_reloj_local_vaya_atrasado() -> None:
    falso = RailwayFalso()
    reciente = _fila(0)
    reciente["timestamp"] = "2026-11-11T05:02:00.000000000Z"  # 2 min después de AHORA
    _con_http(falso, [_fila(1), reciente])
    codigo, salida = correr(falso, "logs", "api", "--tipo", "http", "--horas", "1")
    assert codigo == 0 and _requests(salida) == ["req-1", "req-0"]


def test_a3_con_hasta_explicito_el_techo_sigue_valiendo() -> None:
    falso = RailwayFalso()
    _con_http(falso, [_fila(1), _fila(30)])
    codigo, salida = correr(
        falso,
        "logs", "api", "--tipo", "http",
        "--desde", "2026-11-11T04:00:00Z", "--hasta", "2026-11-11T04:00:10Z",
    )  # fmt: skip
    assert codigo == 0 and _requests(salida) == ["req-1"]


def test_b1_un_rango_que_empieza_antes_del_despliegue_avisa_desde_cuando_cubre() -> None:
    falso = RailwayFalso()
    falso.despliegue_creado = "2026-11-11T04:30:00.000Z"
    _con_http(falso, [_fila(2000)])
    codigo, salida = correr(falso, "logs", "api", "--tipo", "http", "--horas", "2")
    assert codigo == 0
    aviso = [linea for linea in salida.splitlines() if linea.startswith("# aviso:")]
    assert len(aviso) == 1
    assert "empezó el 2026-11-11 04:30 UTC" in aviso[0] and "--despliegue <id>" in aviso[0]
    assert "despliegues" in aviso[0]


def test_b1_un_rango_dentro_del_despliegue_no_avisa() -> None:
    falso = RailwayFalso()  # creado a las 03:00; el rango empieza a las 04:00
    _con_http(falso, [_fila(1)])
    codigo, salida = correr(falso, "logs", "api", "--tipo", "http", "--horas", "1")
    assert codigo == 0 and "aviso" not in salida


def test_b2_un_caracter_invisible_no_esquiva_el_tachado_de_codigo_ni_de_ip(
    paginas_chicas: None,
) -> None:
    falso = RailwayFalso()
    partido = CODIGO_DE_MESA[:11] + "\u200b" + CODIGO_DE_MESA[11:]
    _con_http(
        falso,
        [_fila(1, f"/x/{partido}"), _fila(2, "/x/10.1.2\u200b.3"), _fila(3, "/x/fe80\u200b::1")],
    )
    codigo, salida = correr(falso, "logs", "api", "--tipo", "http", "--horas", "1")
    assert codigo == 0
    for crudo in (CODIGO_DE_MESA, "10.1.2.3", "fe80::1", "\u200b"):
        assert crudo not in salida, crudo
    assert "/x/<codigo>" in salida and salida.count("<ip>") == 2


@pytest.mark.parametrize(
    "valor", ["9999-12-31T23:59:59-01:00", "0001-01-01T00:00:00+01:00", "2019-12-31T00:00:00Z"]
)
@pytest.mark.parametrize("bandera", ["--desde", "--hasta"])
def test_b3_fechas_extremas_son_un_error_de_uso_sin_traza(
    bandera: str, valor: str, capsys: pytest.CaptureFixture[str]
) -> None:
    falso = RailwayFalso()
    with pytest.raises(SystemExit) as salida:
        correr(falso, "logs", "api", "--tipo", "http", bandera, valor)
    assert salida.value.code == 2 and falso.peticiones == []
    error = capsys.readouterr().err
    assert "Traceback" not in error and "año" in error


@pytest.mark.parametrize("valor", ["2026-11-12T05:00:01Z", "2099-01-01T00:00:00Z"])
def test_b3_un_rango_en_el_futuro_se_rechaza(
    valor: str, capsys: pytest.CaptureFixture[str]
) -> None:
    falso = RailwayFalso()
    codigo, salida = correr(falso, "logs", "api", "--tipo", "http", "--desde", valor)
    assert (codigo, salida) == (2, "") and "futuro" in capsys.readouterr().err
    assert "httpLogs" not in falso.campos()


@pytest.mark.parametrize(
    ("texto", "esperado"),
    [
        ("2001:db8::1:54321", "<ip>:54321"),  # ip:puerto
        ("[2001:db8::1]:443", "[<ip>]:443"),
        ("x:2001:db8::1", "x:<ip>"),
        ("2001%3Adb8%3A%3A1", "<ip>"),
        ("2001%3adb8%3a%3a1 y 10.0.0.1:80", "<ip> y <ip>:80"),
        ("addr=:2001:db8::1", "addr=:<ip>"),
        ("04:01:31 y 12:30 y dead beef", "04:01:31 y 12:30 y dead beef"),
        ("std::io y Bad::x", "std::io y Bad::x"),
    ],
)
def test_c1_tachar_ips_con_puerto_prefijo_y_codificacion(texto: str, esperado: str) -> None:
    assert railway.tachar_ips(texto) == esperado


def test_c2_logs_de_un_despliegue_de_otro_servicio_se_rechazan(
    capsys: pytest.CaptureFixture[str],
) -> None:
    falso = RailwayFalso()
    falso.despliegue_servicio = POSTGRES
    for tipo in ("ejecucion", "http"):
        falso.peticiones.clear()
        codigo, salida = correr(falso, "logs", "api", "--tipo", tipo, "--despliegue", "d-pg")
        assert (codigo, salida) == (2, "")
        assert falso.campos()[-1] == "deployment", "no llegó a pedir los logs"
        assert "no es de ese servicio" in capsys.readouterr().err


# ── Adenda de la lente de pruebas (mutaciones que sobrevivían) ───────────────


def test_e1_una_pagina_en_desorden_sale_cronologica_y_el_ancla_es_la_hora_maxima(
    paginas_chicas: None,
) -> None:
    falso = RailwayFalso()
    _con_http(falso, [_fila(s) for s in range(1, 13)], invertido=True)
    codigo, salida = correr(falso, "logs", "api", "--tipo", "http", "--horas", "1", "-n", "100")
    assert codigo == 0
    assert _requests(salida) == [f"req-{s}" for s in range(1, 13)]
    anclas = [railway._ns(p["variables"]["ancla"]) for p in _http(falso)]
    assert anclas[1] == railway._ns(_fila(5)["timestamp"]) - 1, "la hora máxima de la página 1"
    assert anclas[2] == railway._ns(_fila(9)["timestamp"]) - 1


@pytest.mark.parametrize("argv", [("--horas", "1"), ()])
def test_e2_exactamente_n_lineas_no_dan_aviso_de_tope(argv: tuple[str, ...]) -> None:
    """Con rango y sin él: 7 filas con `-n 7` caben justas, no «hay más»."""
    falso = RailwayFalso()
    _con_http(falso, [_fila(s) for s in range(1, 8)])
    codigo, salida = correr(falso, "logs", "api", "--tipo", "http", "-n", "7", *argv)
    assert codigo == 0 and len(_requests(salida)) == 7 and "aviso" not in salida
    # y con una de más sí avisa, en las dos rutas
    falso = RailwayFalso()
    _con_http(falso, [_fila(s) for s in range(1, 9)])
    codigo, salida = correr(falso, "logs", "api", "--tipo", "http", "-n", "7", *argv)
    assert len(_requests(salida)) == 7 and "# aviso:" in salida


def test_e3_las_filas_justo_en_desde_y_en_hasta_salen() -> None:
    falso = RailwayFalso()
    en_desde = {**_fila(10), "timestamp": "2026-11-11T04:00:10.000000000Z", "requestId": "en-desde"}
    en_hasta = {**_fila(20), "timestamp": "2026-11-11T04:00:20.000000000Z", "requestId": "en-hasta"}
    antes = {**_fila(9), "timestamp": "2026-11-11T04:00:09.999999999Z", "requestId": "antes"}
    despues = {**_fila(21), "timestamp": "2026-11-11T04:00:20.000000001Z", "requestId": "despues"}
    _con_http(falso, [antes, en_desde, _fila(15), en_hasta, despues])
    codigo, salida = correr(
        falso,
        "logs", "api", "--tipo", "http",
        "--desde", "2026-11-11T04:00:10Z", "--hasta", "2026-11-11T04:00:20Z",
    )  # fmt: skip
    assert codigo == 0
    assert _requests(salida) == ["en-desde", "req-15", "en-hasta"]


@pytest.mark.parametrize("campo", ["requestId", "path", "httpStatus", "method"])
def test_e4_filas_de_la_misma_hora_que_se_distinguen_por_un_campo_no_se_pierden(
    campo: str, paginas_chicas: None
) -> None:
    falso = RailwayFalso()
    variantes = {
        "requestId": ("a", "b", "c"),
        "path": ("/a", "/b", "/c"),
        "httpStatus": (200, 404, 500),
        "method": ("GET", "POST", "PUT"),
    }[campo]
    mismas = [{**_fila(3), campo: valor} for valor in variantes]
    _con_http(falso, [_fila(1), _fila(2), *mismas, _fila(4)])
    codigo, salida = correr(falso, "logs", "api", "--tipo", "http", "--horas", "1")
    assert codigo == 0 and "aviso" not in salida
    assert len(_requests(salida)) == 6, f"se perdió una fila que sólo difería en {campo}"


def test_e4_filas_con_la_hora_del_ancla_en_el_borde_de_pagina_no_se_pierden(
    paginas_chicas: None,
) -> None:
    """Páginas de 5: las filas 4 y 5 y dos más comparten la hora que ancla la página 2."""
    falso = RailwayFalso()
    ties = [{**_fila(5), "requestId": f"t{i}"} for i in range(3)]
    _con_http(falso, [_fila(1), _fila(2), _fila(3), _fila(4), *ties, _fila(6), _fila(7)])
    codigo, salida = correr(falso, "logs", "api", "--tipo", "http", "--horas", "1")
    assert codigo == 0 and "aviso" not in salida
    assert _requests(salida) == [
        "req-1", "req-2", "req-3", "req-4", "t0", "t1", "t2", "req-6", "req-7",
    ]  # fmt: skip


@pytest.mark.parametrize("desde", ["2026-11-11T04:00:00+00:00", "2026-11-10T22:00:00-06:00"])
def test_hora_con_offset_se_normaliza(desde: str) -> None:
    falso = RailwayFalso()
    _con_http(falso, [_fila(1)])
    codigo, _ = correr(falso, "logs", "api", "--tipo", "http", "--desde", desde)
    assert codigo == 0
    assert _http(falso)[0]["variables"]["ancla"] == "2026-11-11T03:59:59.999999999Z"
    assert railway.instante_con_zona("2026-11-11T04:00:00+05:30").hour == 22


@pytest.mark.parametrize(
    ("texto", "esperado"),
    [
        ("2001:db8:85a3:0:0:8a2e:370:7334", "<ip>"),
        ("a 255.255.255.255 y 10.0.0.255 y 0.0.0.0", "a <ip> y <ip> y <ip>"),
        ("256.0.0.1 y 10.0.0.256", "256.0.0.1 y 10.0.0.256"),
    ],
)
def test_e6_tachar_ips_completas_y_octetos_extremos(texto: str, esperado: str) -> None:
    assert railway.tachar_ips(texto) == esperado


# ── La orden de arranque del panel (T-4.143) ─────────────────────────────────
# *Custom Start Command* sustituye el `CMD` del `Dockerfile` entero. Tres respuestas distintas:
# vacía, puesta y «no pude leerlo». Es texto libre: su valor no se imprime nunca.

PEGADO = "clave-pegada-en-la-orden-que-no-debe-verse"
NO_LEIDA = "- api: no pude leer la orden de arranque"
PUESTA = "- api: hay una orden de arranque puesta"


def _arranques(salida: str) -> list[str]:
    return [r.strip() for r in salida.splitlines() if "orden de arranque" in r]


@pytest.mark.parametrize("vacia", [None, ""], ids=["null", "cadena-vacia"])
def test_estado_no_dice_nada_de_una_orden_de_arranque_vacia(vacia: str | None) -> None:
    falso = _sano()
    falso.orden_de_arranque = vacia
    codigo, salida = correr(falso, "estado", "--estricto")
    assert (codigo, _arranques(salida)) == (0, [])
    assert "Sin avisos." in salida
    assert falso.campos().count("serviceInstance") == 1, "callar sólo vale si se miró"


# Un `CMD` de prueba con sus propios valores: que cambie el de verdad no toca estas pruebas. Lleva
# `--proxy-headers`, un argumento sin valor, delante de otro que sí lo tiene.
CMD_DE_PRUEBA = "CMD " + json.dumps(
    [
        "sh",
        "-c",
        'exec uvicorn app.main:app --host 0.0.0.0 --port "${PORT:-8000}" --proxy-headers '
        '--workers "${WORKERS:-2}" --timeout-keep-alive 77 --timeout-graceful-shutdown 9 '
        "--log-config registro.json",
    ]
)
CMD_COMPLETO = (
    "uvicorn app.main:app --host 0.0.0.0 --port $PORT --proxy-headers --workers 4 "
    "--timeout-keep-alive 77 --timeout-graceful-shutdown 9 --log-config registro.json"
)
KEEP_ALIVE = "--timeout-keep-alive 77"
SIN_UVICORN = "como no nombra uvicorn, no puedo saber qué argumentos conserva"


def _con_dockerfile(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, texto: str | None) -> None:
    copia = tmp_path / "Dockerfile"
    if texto is not None:
        copia.write_text(texto, encoding="utf-8")
    monkeypatch.setattr(railway, "DOCKERFILE", copia)


@pytest.fixture
def dockerfile_de_prueba(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _con_dockerfile(tmp_path, monkeypatch, CMD_DE_PRUEBA + "\n")


@pytest.mark.usefixtures("dockerfile_de_prueba")
@pytest.mark.parametrize(
    ("orden", "dice"),
    [
        (
            f"uvicorn app.main:app --port 8000 --header x-clave:{PEGADO}",
            "le faltan: --host 0.0.0.0, --proxy-headers, --workers, --timeout-keep-alive 77",
        ),
        (PEGADO, SIN_UVICORN),
        (" ", SIN_UVICORN),
        ("\u200b", SIN_UVICORN),
    ],
    ids=["uvicorn", "otra-cosa", "un-espacio", "invisible"],
)
def test_estado_avisa_de_una_orden_de_arranque_puesta_sin_imprimirla(
    orden: str, dice: str, capsys: pytest.CaptureFixture[str]
) -> None:
    falso = _sano()
    falso.orden_de_arranque = orden
    codigo, salida = correr(falso, "estado")
    assert codigo == 0, "sin --estricto los avisos no cambian el código de salida"
    (aviso,) = _arranques(salida)
    assert aviso.startswith(PUESTA)
    assert "sustituye el CMD del Dockerfile" in aviso and dice in aviso
    assert "Settings → Deploy → Custom Start Command" in aviso
    assert PEGADO not in salida + capsys.readouterr().err
    assert correr(falso, "estado", "--estricto")[0] == 1
    assert not any(m.startswith("mutation") for m in falso.consultas()), "avisar no es corregir"


@pytest.mark.usefixtures("dockerfile_de_prueba")
@pytest.mark.parametrize(
    ("orden", "faltan"),
    [
        (CMD_COMPLETO, []),
        (CMD_COMPLETO.replace(KEEP_ALIVE, "--timeout-keep-alive=77"), []),
        (f'sh -c "{CMD_COMPLETO}"', []),
        (f"sh -c '{CMD_COMPLETO}'", []),
        (f"{CMD_COMPLETO};", []),
        (f"/app/.venv/bin/{CMD_COMPLETO}", []),
        # Un argumento sin valor, al final de la orden.
        (CMD_COMPLETO.replace(" --proxy-headers", "") + " --proxy-headers", []),
        (CMD_COMPLETO.replace(" --proxy-headers", ""), ["--proxy-headers"]),
        (CMD_COMPLETO.replace(KEEP_ALIVE, ""), [KEEP_ALIVE]),
        (CMD_COMPLETO.replace(KEEP_ALIVE, "--timeout-keep-alive 5"), [KEEP_ALIVE]),
        (CMD_COMPLETO.replace(KEEP_ALIVE, "--timeout-keep-alive 770"), [KEEP_ALIVE]),
        # Repetido, uvicorn se queda con el último.
        (f"{CMD_COMPLETO} --timeout-keep-alive 5", [KEEP_ALIVE]),
        # El puerto y los workers salen del entorno: basta con que el argumento esté.
        (CMD_COMPLETO.replace("--workers 4", ""), ["--workers"]),
        (CMD_COMPLETO.replace("--port $PORT", ""), ["--port"]),
    ],
)
def test_estado_dice_que_argumentos_del_dockerfile_le_faltan_a_la_orden(
    orden: str, faltan: list[str]
) -> None:
    falso = _sano()
    falso.orden_de_arranque = orden
    codigo, salida = correr(falso, "estado", "--estricto")
    (aviso,) = _arranques(salida)
    assert codigo == 1 and aviso.startswith(PUESTA), "aunque no le falte nada, sobra"
    if faltan:
        dicho = aviso.split("le faltan: ")[1].split(" (quítala")[0]
        assert dicho.split(", ") == faltan
    else:
        assert "le faltan: " not in aviso and "los nombra todos" in aviso


@pytest.mark.usefixtures("dockerfile_de_prueba")
@pytest.mark.parametrize(
    "orden",
    [
        f"sh scripts/arranque.sh {PEGADO}",
        "sh scripts/arranque.sh --log-config deploy/uvicorn_log.json",
    ],
    ids=["guion", "guion-que-menciona-uvicorn-en-una-ruta"],
)
def test_de_una_orden_sin_uvicorn_no_se_afirma_que_le_falte_nada(orden: str) -> None:
    """Un guion puede pasar los argumentos por dentro: desde aquí no se ve."""
    falso = _sano()
    falso.orden_de_arranque = orden
    codigo, salida = correr(falso, "estado", "--estricto")
    (aviso,) = _arranques(salida)
    assert codigo == 1 and aviso.startswith(PUESTA)
    assert SIN_UVICORN in aviso and "le faltan" not in aviso and PEGADO not in salida


def test_los_argumentos_de_arranque_salen_del_dockerfile_de_verdad() -> None:
    """Si el `CMD` cambia de forma y deja de entenderse, esta prueba lo dice. Mira los nombres, no
    los valores: ésos son de `test_despliegue.py`."""
    dockerfile = (Path(__file__).resolve().parents[2] / "Dockerfile").read_text(encoding="utf-8")
    pares = railway.argumentos_de_arranque(dockerfile)
    assert [nombre for nombre, _ in pares] == [
        "--host",
        "--port",
        "--workers",
        "--timeout-keep-alive",
        "--timeout-graceful-shutdown",
        "--log-config",
    ]
    assert all(valor and not valor.startswith("--") for _, valor in pares)


@pytest.mark.parametrize(
    ("dockerfile", "dice"),
    [
        (
            'HEALTHCHECK --interval=30s \\\n    CMD python -c "1"\n'
            'CMD ["uvicorn", "app.main:app", "--timeout-keep-alive", "999", "--proxy-headers"]\n',
            "le faltan: --timeout-keep-alive 999, --proxy-headers (",
        ),
        (
            'CMD ["uvicorn", "app.main:app", \\\n     "--timeout-keep-alive", "77"]\n',
            "le faltan: --timeout-keep-alive 77 (",
        ),
        # Los argumentos de otro programa no son los de uvicorn.
        ('CMD ["sh", "-c", "exec gunicorn --timeout 5"]\n', "no pude leer del Dockerfile"),
        ('CMD ["uvicorn", "app.main:app", "--port", 8000]\n', "no pude leer del Dockerfile"),
        ("CMD uvicorn app.main:app\n", "no pude leer del Dockerfile"),
        ("FROM python\n", "no pude leer del Dockerfile"),
        (None, "no pude leer del Dockerfile"),
    ],
    ids=[
        "otro-cmd",
        "cmd-partido",
        "sin-uvicorn",
        "cmd-con-un-numero",
        "forma-de-shell",
        "sin-cmd",
        "sin-archivo",
    ],
)
def test_el_aviso_sigue_al_dockerfile_y_sin_entenderlo_no_calla(
    dockerfile: str | None, dice: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _con_dockerfile(tmp_path, monkeypatch, dockerfile)
    falso = _sano()
    falso.orden_de_arranque = f"uvicorn {PEGADO}"
    codigo, salida = correr(falso, "estado", "--estricto")
    (aviso,) = _arranques(salida)
    assert codigo == 1 and aviso.startswith(PUESTA)
    assert dice in aviso and PEGADO not in salida


def _respuesta_de_la_orden(instancia: object) -> httpx.Response:
    return httpx.Response(200, json={"data": {"serviceInstance": instancia}})


@pytest.mark.parametrize(
    "respuesta",
    [
        httpx.Response(
            200,
            json={"errors": [{"message": f"Cannot query field startCommand ({PEGADO})"}]},
        ),
        httpx.Response(200, json={"errors": [{"message": "Not Authorized"}]}),
        httpx.Response(429, text="Too Many"),
        httpx.Response(502, text=PEGADO),
        httpx.ConnectError(PEGADO),
        OSError(PEGADO),
        RuntimeError(PEGADO),
        httpx.Response(200, content=b"[" * 200_000, headers={"Content-Type": "application/json"}),
        httpx.Response(200, json={"data": {}}),
        _respuesta_de_la_orden(None),
        _respuesta_de_la_orden({}),
        _respuesta_de_la_orden([PEGADO]),
        _respuesta_de_la_orden({"otroNombre": ""}),
        _respuesta_de_la_orden({"startCommand": 0}),
        _respuesta_de_la_orden({"startCommand": False}),
        _respuesta_de_la_orden({"startCommand": []}),
        _respuesta_de_la_orden({"startCommand": [PEGADO]}),
    ],
    ids=[
        "campo-desconocido",
        "sin-permiso",
        "429",
        "502",
        "sin-red",
        "error-del-sistema",
        "error-imprevisto",
        "json-abismal",
        "sin-datos",
        "instancia-nula",
        "sin-el-campo",
        "instancia-lista",
        "cambio-de-nombre",
        "numero",
        "falso",
        "lista-vacia",
        "lista",
    ],
)
def test_si_no_se_puede_leer_la_orden_estado_lo_dice_y_da_todo_lo_demas(
    respuesta: httpx.Response | Exception, capsys: pytest.CaptureFixture[str]
) -> None:
    falso = RailwayFalso()  # con un secreto sin sellar: otro aviso que no se puede perder
    falso.respuesta_orden = respuesta
    codigo, salida = correr(falso, "estado")
    assert codigo == 0
    (aviso,) = _arranques(salida)
    assert aviso.startswith(NO_LEIDA)
    assert "Settings → Deploy → Custom Start Command" in aviso
    assert "api: ANTHROPIC_API_KEY está sin sellar" in salida
    assert "textos legales: apagados" in salida
    assert "d-resp-1" in salida
    assert PEGADO not in salida + capsys.readouterr().err
    falso.variables[API]["ANTHROPIC_API_KEY"] = None
    assert correr(falso, "estado", "--estricto")[0] == 1, "no haber mirado cuenta como aviso"


def test_la_orden_de_arranque_va_en_su_propia_consulta() -> None:
    """Si Railway deja de conocer el campo, no arrastra a los servicios."""
    assert "startCommand" not in railway.CONSULTA_SERVICIOS
    falso = _sano()
    assert correr(falso, "estado")[0] == 0
    (consulta,) = [c for c in falso.consultas() if "startCommand" in c]
    assert consulta.count("serviceInstance") == 1 and "serviceInstances" not in consulta
