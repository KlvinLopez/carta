"""Comprueba, sólo leyendo, los pendientes de panel de `2026-12-13-lista-basica.md` §3 que se
pueden ver desde una sesión. No cambia nada y no imprime ningún valor sensible: ni la llave de
Firebase (pública, pero no hace falta), ni dominios o puertos de un proxy de Railway.

    python3 docs/plan/seguridad/comprobar_paneles.py

Qué mira y con qué:
1. Regla de `master`: `gh api repos/<repo>/rules/branches/master` (reglas activas sobre la rama).
   Esperado: `deletion`, `non_fast_forward`, `pull_request` y `required_status_checks` con los
   siete jobs de `.github/rulesets/master-protegida.json`.
2. Proxy TCP público en staging de Railway: consulta `tcpProxies` de cada servicio, con el token
   de proyecto de staging que pone el proxy de la sesión (skill `/railway`). Esperado: 0 en
   `Postgres`. Producción no se ve desde aquí: el token es sólo de staging.
3. Llave web de Firebase de staging y de producción: se saca del bundle público del panel y se pide
   la configuración pública del proyecto sin `Referer`, con el de otro sitio y con el del panel.
   Esperado con la llave restringida: 403 en los dos primeros y 200 en el tercero. Donde el panel
   todavía no tiene su dirección (producción hasta v0.3.0) pregunta a la carta, que ya no lo sirve
   desde T-4.39. Dice también, como dato, si la carta sigue entre los dominios autorizados para
   entrar: se quita una semana después de la mudanza (Spec 005 §6.6) y tras una marcha atrás.

Lo que no se puede leer desde la sesión (lo confirma Calvin): 2FA de GitHub, Railway,
Google/Firebase, la consola de Claude y el registrador; *secret scanning*; el tope de gasto de la
consola de Claude; el proxy TCP de Postgres en producción. El 2FA de Cloudflare se lee con su
conector (`GET /user`, campo `two_factor_authentication_enabled`).
"""

from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path

REPO = "KlvinLopez/carta"
RAILWAY = "https://backboard.railway.com/graphql/v2"
# Por ambiente, la carta y el panel del dueño (ADR-023): la llave sólo viaja en el del panel.
SITIOS = (
    ("staging.carta.cooking", "panel-staging.carta.cooking"),
    ("carta.cooking", "panel.carta.cooking"),
)
REGLA = Path(__file__).resolve().parents[3] / ".github" / "rulesets" / "master-protegida.json"


def curl(url: str, *extra: str) -> tuple[str, str]:
    r = subprocess.run(
        ["curl", "-sS", "--max-time", "30", "-w", "\n%{http_code}", *extra, url],
        capture_output=True,
        text=True,
        check=False,
    )
    cuerpo, _, codigo = r.stdout.rpartition("\n")
    return codigo, cuerpo


def regla_de_master() -> None:
    print("1. Regla de master")
    r = subprocess.run(
        ["gh", "api", f"repos/{REPO}/rules/branches/master"],
        capture_output=True,
        text=True,
        check=False,
    )
    if r.returncode != 0:
        print(f"   no se pudo leer: {(r.stdout or r.stderr).strip()[:160]}")
        return
    reglas = json.loads(r.stdout)
    tipos = sorted({regla["type"] for regla in reglas})
    esperada = json.loads(REGLA.read_text(encoding="utf-8"))
    tipos_esperados = sorted(regla["type"] for regla in esperada["rules"])
    jobs_esperados = sorted(
        c["context"]
        for regla in esperada["rules"]
        if regla["type"] == "required_status_checks"
        for c in regla["parameters"]["required_status_checks"]
    )
    jobs = sorted(
        c["context"]
        for regla in reglas
        if regla["type"] == "required_status_checks"
        for c in regla.get("parameters", {}).get("required_status_checks", [])
    )
    aprobaciones = [
        regla.get("parameters", {}).get("required_approving_review_count")
        for regla in reglas
        if regla["type"] == "pull_request"
    ]
    print(f"   reglas activas: {tipos or 'ninguna'}")
    print(f"   jobs exigidos: {jobs or 'ninguno'}")
    for etiqueta, falta in (
        ("reglas que faltan", sorted(set(tipos_esperados) - set(tipos))),
        ("reglas de más", sorted(set(tipos) - set(tipos_esperados))),
        ("jobs que faltan", sorted(set(jobs_esperados) - set(jobs))),
        ("jobs de más", sorted(set(jobs) - set(jobs_esperados))),
    ):
        if falta:
            print(f"   {etiqueta}: {falta}")
    bien = tipos == tipos_esperados and jobs == jobs_esperados and aprobaciones == [0]
    print(f"   → {'COMO LA GUÍA' if bien else 'PENDIENTE o distinta de la guía'}")


def gql(consulta: str, variables: dict[str, str] | None = None) -> dict:
    cuerpo = json.dumps({"query": consulta, "variables": variables or {}})
    _, salida = curl(RAILWAY, "-H", "Content-Type: application/json", "-d", cuerpo)
    try:
        return json.loads(salida)
    except json.JSONDecodeError:
        return {"errors": [{"message": salida[:160]}]}


def proxy_tcp_de_staging() -> None:
    print("2. Proxy TCP público en Railway (staging)")
    t = gql("{ projectToken { environmentId project { name } environment { name } } }")
    if t.get("errors"):
        print(f"   Railway no respondió: {t['errors'][0]['message'][:160]}")
        return
    pt = t["data"]["projectToken"]
    if pt["project"]["name"] != "carta" or pt["environment"]["name"] != "staging":
        print("   el token no es de staging de carta: no se consulta nada más")
        return
    e = gql(
        "query($id: String!) { environment(id: $id) { serviceInstances { edges { node "
        "{ serviceId serviceName } } } } }",
        {"id": pt["environmentId"]},
    )
    if e.get("errors"):
        print(f"   Railway no respondió: {e['errors'][0]['message'][:160]}")
        return
    for arista in e["data"]["environment"]["serviceInstances"]["edges"]:
        nodo = arista["node"]
        p = gql(
            "query($e: String!, $s: String!) { tcpProxies(environmentId: $e, serviceId: $s) "
            "{ id } }",
            {"e": pt["environmentId"], "s": nodo["serviceId"]},
        )
        if p.get("errors"):
            print(f"   {nodo['serviceName']}: sin respuesta ({p['errors'][0]['message'][:120]})")
        else:
            n = len(p["data"]["tcpProxies"])
            print(f"   {nodo['serviceName']}: {n} → {'BIEN' if n == 0 else 'TIENE PROXY PÚBLICO'}")


def llave_del_bundle(sitio: str) -> str | None:
    codigo, html = curl(f"https://{sitio}/admin")
    if codigo != "200":
        return None
    # Los trozos del panel salen de `/panel-assets/`; los de la carta (y los de antes), de `/assets/`.
    cola = list(set(re.findall(r'(?:src|href)="(/(?:panel-)?assets/[^"]+\.js)"', html)))
    vistos: set[str] = set()
    while cola and len(vistos) < 60:
        trozo = cola.pop()
        if trozo in vistos:
            continue
        vistos.add(trozo)
        codigo, js = curl(f"https://{sitio}{trozo}")
        if codigo != "200":
            continue
        m = re.search(r"AIza[0-9A-Za-z_\-]{35}", js)
        if m:
            return m.group(0)
        carpeta = trozo.rsplit("/", 1)[0]
        cola.extend(
            f"{carpeta}/{otro}"
            # Vite 8 nombra los trozos `"assets/…js"`, sin barra inicial; Vite 7, `"./…js"`.
            for otro in re.findall(
                r'["\'](?:\./|/?(?:panel-)?assets/)?([A-Za-z0-9_\-.]+\.js)["\']', js
            )
        )
    return None


def llaves_de_firebase() -> None:
    print("3. Llave web de Firebase: ¿responde a un sitio que no es Carta?")
    for carta, panel in SITIOS:
        sitio, llave = panel, llave_del_bundle(panel)
        if llave is None:
            sitio, llave = carta, llave_del_bundle(carta)
        if llave is None:
            print(f"   {panel}: no encontré la llave en el bundle, tampoco en {carta}")
            continue
        url = (
            "https://www.googleapis.com/identitytoolkit/v3/relyingparty/getProjectConfig"
            f"?key={llave}"
        )
        codigos = {
            "sin Referer": curl(url)[0],
            "otro sitio": curl(url, "-H", "Referer: https://example.org/")[0],
            "Carta": curl(url, "-H", f"Referer: https://{sitio}/")[0],
        }
        _, cuerpo = curl(url, "-H", f"Referer: https://{sitio}/")
        try:
            dominios = json.loads(cuerpo).get("authorizedDomains", [])
        except json.JSONDecodeError:
            dominios = []
        # Sólo se clasifica con respuestas de Google (200 o 403): un corte de red (`000`), un
        # 400 o un 429 no dicen nada del panel y no se anotan como estado.
        ajenos = (codigos["sin Referer"], codigos["otro sitio"])
        if any(codigo not in ("200", "403") for codigo in codigos.values()):
            estado = "NO SE PUDO COMPROBAR"
        elif ajenos == ("403", "403"):
            estado = (
                "RESTRINGIDA"
                if codigos["Carta"] == "200"
                else "RESTRINGIDA DE MÁS: Carta tampoco pasa"
            )
        elif "403" in ajenos:
            estado = "RESTRINGIDA A MEDIAS: un sitio ajeno pasa y otro no"
        else:
            estado = "SIN RESTRINGIR"
        print(f"   {sitio}: {codigos} → {estado}")
        # La ventana de Google se abre en el dominio de acceso del proyecto y usa la misma llave:
        # si la lista no lo trae, la llave sale «RESTRINGIDA» y nadie puede entrar (25 dic 2026).
        for acceso in (d for d in dominios if d.endswith(".firebaseapp.com")):
            codigo = curl(url, "-H", f"Referer: https://{acceso}/")[0]
            if codigo == "403":
                print(f"      NADIE PUEDE ENTRAR CON GOOGLE: falta «{acceso}/*» en la lista")
            elif codigo != "200":
                print(f"      acceso con Google ({acceso}): no se pudo comprobar ({codigo})")
        if "localhost" in dominios:
            print("      aviso: «localhost» sigue entre los dominios autorizados de Firebase Auth")
        if sitio == panel and carta in dominios:
            print(
                f"      dato: «{carta}» sigue autorizada para entrar; se quita una semana después"
            )
            print(
                "      de la mudanza, o de volver a avanzar tras una marcha atrás (Spec 005 §6.6)"
            )


if __name__ == "__main__":
    regla_de_master()
    proxy_tcp_de_staging()
    llaves_de_firebase()
