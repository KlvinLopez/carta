"""La guarda de los 30 días al publicar en producción (AC-49.24 y .27, ADR-027 §5).

Corre en el trabajo `produccion` de `deploy.yml`, después de la aprobación y antes de
`railway up`. Los términos, y el cambio no urgente de un proveedor, se anuncian 30 días antes, y
esos días cuentan desde el **primer despliegue a producción que llevaba esa versión**, no desde que
se escribió en el índice: se mira en la lista de despliegues del Environment `produccion` de
GitHub. Volver a un commit que ya estuvo en producción pasa siempre.

Sólo biblioteca estándar. Con `GH_TOKEN`, `GITHUB_REPOSITORY` y `SHA`. Sale con 0 si se puede
desplegar y con 1 si no, también cuando GitHub no contesta: entonces no se sabe.
"""

from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request
from collections.abc import Callable, Mapping
from datetime import date, datetime
from pathlib import Path
from typing import Any

RAIZ = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(RAIZ))

from app.core import versiones_legales as v  # noqa: E402
from app.core.markdown_legal import ErrorTexto  # noqa: E402

INDICE = f"docs/legal/{v.CARPETA_DE_VERSIONES}/{v.INDICE}"
API = "https://api.github.com"
# [supuesto] Más páginas de 100 despliegues que las que habrá en años; si se acaban, no se adivina.
MAX_PAGINAS = 50
PLAZO_S = 20.0

# `(ruta, crudo) -> cuerpo`, o `None` con un 404.
Pedir = Callable[[str, bool], "bytes | None"]


class NoSePudoMirar(Exception):
    """GitHub no contestó lo que hacía falta."""


def pedir_a_github(token: str) -> Pedir:
    def pedir(ruta: str, crudo: bool) -> bytes | None:
        peticion = urllib.request.Request(
            f"{API}{ruta}",
            headers={
                "Authorization": f"Bearer {token}",
                "Accept": "application/vnd.github.raw+json"
                if crudo
                else "application/vnd.github+json",
                "User-Agent": "guarda-de-plazos",
                "X-GitHub-Api-Version": "2022-11-28",
            },
        )
        try:
            with urllib.request.urlopen(peticion, timeout=PLAZO_S) as respuesta:
                return bytes(respuesta.read())
        except urllib.error.HTTPError as error:
            if error.code == 404:
                return None
            raise NoSePudoMirar(f"GitHub contestó {error.code} a {ruta}") from None
        except (urllib.error.URLError, TimeoutError, OSError):
            raise NoSePudoMirar(f"no se pudo conectar para {ruta}") from None

    return pedir


def _lista(pedir: Pedir, ruta: str) -> list[dict[str, Any]]:
    """Todas las páginas de una lista."""
    todo: list[dict[str, Any]] = []
    separador = "&" if "?" in ruta else "?"
    for pagina in range(1, MAX_PAGINAS + 1):
        cuerpo = pedir(f"{ruta}{separador}per_page=100&page={pagina}", False)
        try:
            parte = json.loads(cuerpo or b"null")
            if not isinstance(parte, list):
                raise ValueError
        except ValueError:
            raise NoSePudoMirar(f"GitHub no dio una lista en {ruta}") from None
        todo += parte
        if len(parte) < 100:
            return todo
    raise NoSePudoMirar(f"demasiadas páginas en {ruta}")


def despliegues_logrados(pedir: Pedir, repositorio: str) -> list[tuple[str, date]]:
    """`(commit, día en el centro de México)` de cada despliegue a producción que salió bien,
    del más viejo al más nuevo. Uno rechazado, fallido o sin aprobar no cuenta."""
    logrados = []
    for despliegue in _lista(pedir, f"/repos/{repositorio}/deployments?environment=produccion"):
        estados = _lista(
            pedir, f"/repos/{repositorio}/deployments/{int(despliegue['id'])}/statuses"
        )
        exitos = [e["created_at"] for e in estados if e.get("state") == "success"]
        if exitos:
            cuando = datetime.fromisoformat(min(exitos).replace("Z", "+00:00"))
            logrados.append((cuando, str(despliegue["sha"])))
    return [(sha, v.hoy(cuando)) for cuando, sha in sorted(logrados)]


def _indice_de(pedir: Pedir, repositorio: str, sha: str) -> tuple[v.Version, ...]:
    """El índice que llevaba ese commit; vacío si todavía no existía."""
    cuerpo = pedir(f"/repos/{repositorio}/contents/{INDICE}?ref={sha}", True)
    if cuerpo is None:
        return ()
    try:
        return v.leer_indice(cuerpo.decode("utf-8"))
    except (ErrorTexto, UnicodeError):
        raise NoSePudoMirar(f"no se entiende el índice del commit {sha[:12]}") from None


def revisar(
    versiones: tuple[v.Version, ...], sha: str, pedir: Pedir, repositorio: str, dia: date
) -> list[str]:
    """Por qué no se puede desplegar `sha`; vacío si se puede."""
    piden = [version for version in versiones if version.pide_30_dias]
    if not piden:
        return []
    logrados = despliegues_logrados(pedir, repositorio)
    if any(commit == sha for commit, _ in logrados):
        return []  # ya estuvo en producción: volver a él siempre se puede
    indices: dict[str, tuple[v.Version, ...]] = {}

    def primera_publicacion(version: v.Version) -> date | None:
        for commit, cuando in logrados:
            if commit not in indices:
                indices[commit] = _indice_de(pedir, repositorio, commit)
            # La misma versión, con el mismo texto y una fecha igual o anterior: quien la vio sabía
            # que no empezaba después de la de ahora. Adelantar `desde` vuelve a empezar la cuenta.
            if any(
                (otra.texto, otra.version, otra.huella)
                == (version.texto, version.version, version.huella)
                and otra.desde <= version.desde
                for otra in indices[commit]
            ):
                return cuando
        return None

    return v.problemas_de_plazo(piden, primera_publicacion, dia)


def main(entorno: Mapping[str, str] | None = None, *, pedir: Pedir | None = None) -> int:
    entorno = os.environ if entorno is None else entorno
    try:
        versiones = v.leer_indice((RAIZ / INDICE).read_text(encoding="utf-8"))
        if pedir is None:
            pedir = pedir_a_github(entorno["GH_TOKEN"])
        mal = revisar(versiones, entorno["SHA"], pedir, entorno["GITHUB_REPOSITORY"], v.hoy())
    except (NoSePudoMirar, ErrorTexto, OSError, KeyError, TypeError, ValueError) as error:
        print(f"::error::No se pudieron comprobar los plazos legales: {error!r}. No se despliega.")
        return 1
    for problema in mal:
        print(f"::error::{problema}")
    if mal:
        print(
            "Mueve el `desde` de esas versiones en docs/legal/versiones/indice.json a 30 días o "
            "más después de hoy (ADR-027 §5) y vuelve a desplegar."
        )
        return 1
    print("Plazos legales: nada que se avise con menos de 30 días.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
