"""La guarda de los 30 días al publicar en producción (AC-49.24 y .27, ADR-027 §5).

Corre en el trabajo `produccion` de `deploy.yml`, después de la aprobación y antes de
`railway up`. Los términos, y el cambio no urgente de un proveedor, se anuncian 30 días antes, y
esos días cuentan desde el **primer despliegue a producción que llevaba esa versión**, no desde que
se escribió en el índice: se mira en la lista de despliegues del Environment `produccion` de
GitHub. Volver a un commit que ya estuvo en producción pasa siempre.

Qué commit llevó cada despliegue lo dice su `environment_url` (`…/?version=<commit>`, que escribe
`deploy.yml`), no su `sha`: ése es el de la corrida, y con «Run workflow» o con `publicar.yml` es la
punta de `master`. Para los de antes, que no lo traen, vale el `sha` sólo si es el de una etiqueta
`v*`. Si no se sabe, ese despliegue no cuenta como publicado y se dice.

Sólo biblioteca estándar. Con `GH_TOKEN`, `GITHUB_REPOSITORY` y `SHA`. Sale con 0 si se puede
desplegar y con 1 si no, también cuando GitHub no contesta: entonces no se sabe.
"""

from __future__ import annotations

import json
import os
import re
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
_CON_COMMIT = re.compile(r"https://carta\.cooking/\?version=([0-9a-f]{40})")
# Lo que decía `environment_url` antes de llevar el commit. Con cualquier otra cosa, no se sabe.
_SIN_COMMIT = (None, "", "https://carta.cooking", "https://carta.cooking/")
_ETIQUETA = re.compile(r"v\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?")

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


def _commits_con_etiqueta(pedir: Pedir, repositorio: str) -> set[str]:
    return {
        str(etiqueta["commit"]["sha"])
        for etiqueta in _lista(pedir, f"/repos/{repositorio}/tags")
        if _ETIQUETA.fullmatch(str(etiqueta["name"]))
    }


def despliegues_logrados(pedir: Pedir, repositorio: str) -> list[tuple[str, date]]:
    """`(commit que llevó, día en el centro de México)` de cada despliegue a producción que salió
    bien, del más viejo al más nuevo. Uno rechazado, fallido o sin aprobar no cuenta; tampoco uno
    del que no se sabe qué commit llevó, y lo dice."""
    logrados = []
    con_etiqueta: set[str] | None = None
    for despliegue in _lista(pedir, f"/repos/{repositorio}/deployments?environment=produccion"):
        estados = _lista(
            pedir, f"/repos/{repositorio}/deployments/{int(despliegue['id'])}/statuses"
        )
        exitos = [e for e in estados if e.get("state") == "success"]
        if not exitos:
            continue
        cuando = min(datetime.fromisoformat(e["created_at"].replace("Z", "+00:00")) for e in exitos)
        direcciones = [e.get("environment_url") for e in exitos]
        commit = next(
            (m[1] for d in direcciones if (m := _CON_COMMIT.fullmatch(str(d or "")))), None
        )
        if commit is None and all(d in _SIN_COMMIT for d in direcciones):
            if con_etiqueta is None:
                con_etiqueta = _commits_con_etiqueta(pedir, repositorio)
            sha = str(despliegue["sha"])
            commit = sha if sha in con_etiqueta else None
        if commit is None:
            print(
                f"::warning::Del despliegue a producción del {v.hoy(cuando).isoformat()} no se sabe "
                "qué commit llevó: no cuenta como publicado."
            )
            continue
        logrados.append((cuando, commit))
    return [(commit, v.hoy(cuando)) for cuando, commit in sorted(logrados)]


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
    except Exception as error:  # pase lo que pase, termina con su mensaje y sin desplegar
        print(
            f"::error::No se pudieron comprobar los plazos legales: {repr(error)[:300]}. "
            "No se despliega."
        )
        return 1
    for problema in mal:
        print(f"::error::{problema}")
    if mal:
        print("No se despliega (ADR-027 §5).")
        return 1
    print("Plazos legales: nada que se avise con menos de 30 días.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
