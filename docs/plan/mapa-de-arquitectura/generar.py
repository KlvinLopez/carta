"""Arma el mapa de arquitectura de Carta desde `mapa.json` y `plantilla.html`.

El mapa es un documento técnico (arc42 en espíritu, diagramas al estilo C4, runbooks y plan de
capacidad) para validar el sistema componente por componente. `mapa.json` es la única fuente del
contenido; los diagramas son SVG a mano dentro de `plantilla.html`. Este guion:

1. valida la forma del mapa: cada ficha con sus diez campos llenos (o «No aplica» y el motivo),
   los 31 días del reto con su nombre y su componente (o el motivo de que no aplique), las
   referencias entre partes (fichas, días, supuestos, fuentes externas), las rutas del
   repositorio que el texto nombra y la regla de cifras con fuente de Calvin: un texto con una
   cifra lleva `fuente` o `supuesto`;
2. valida los diagramas de la plantilla: cada `<figure>` con `<figcaption>`, el `<svg>` con
   `role="img"`, `aria-label` y `viewBox`, colores con `currentColor` y sin `<script>` ni
   `<style>` dentro; cada diagrama que el mapa usa existe y cada diagrama de la plantilla se usa;
3. comprueba cada afirmación sobre el código o una medición declarada en `verificaciones`
   contra el árbol de trabajo (si el código cambió, falla y hay que corregir el mapa);
4. escribe `index.html` con las fuentes incrustadas (no se versiona: `.gitignore` de al lado).

Uso (desde la raíz del repositorio):

    python3 -I docs/plan/mapa-de-arquitectura/generar.py [salida.html]
    python3 -I docs/plan/mapa-de-arquitectura/generar.py --formatear   # mapa.json canónico

Sale con 1 y la lista de errores si algo no pasa.
"""

import base64
import html
import json
import re
import sys
from pathlib import Path

AQUI = Path(__file__).resolve().parent
RAIZ = AQUI.parents[2]
FUENTES = RAIZ / "frontend" / "public" / "fonts"  # las del proyecto (licencia OFL al lado)
LATIN = "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD"
LATIN_EXT = "U+0100-024F, U+0259, U+1E00-1EFF, U+2020, U+20A0-20AB, U+20AD-20CF, U+2113, U+2C60-2C7F, U+A720-A7FF"

# Los 31 días del reto «Advent of System Design» (devmaxx.dev/advent), tal como los dio la maestra.
DIAS = (
    "URL shortener",
    "Rate limiter",
    "Caching strategies",
    "Pastebin",
    "URL shortener launch day",
    "Social news feed",
    "Chat messaging",
    "Notifications",
    "Ticket flash sale",
    "Search autocomplete",
    "Unique IDs",
    "Video streaming",
    "Ride sharing",
    "Web crawler",
    "Payments",
    "Metrics pipeline",
    "Sharding",
    "Collaborative docs",
    "Game leaderboard",
    "Multi-region",
    "Job scheduler",
    "File sync",
    "Holiday checkout",
    "Package tracking",
    "Famous outages",
    "Hotel booking",
    "Live stream chat",
    "Serving an AI app",
    "Order matching",
    "Design review",
    "New Year's countdown",
)

CAMPOS_FICHA = (
    "resuelve",
    "como",
    "stack",
    "concepto",
    "limites",
    "senales",
    "falla",
    "crecer",
    "bajar",
    "alternativas",
)
ESTADOS = ("hay", "viene", "doc")
NOMBRE_ESTADO = {
    "hay": "En master",
    "viene": "Decidido, falta en master",
    "doc": "Sólo en un documento",
}
TIPOS_SENAL = {
    "error": "Código de error",
    "ready": "/ready",
    "log": "Línea de log",
    "metrica": "Métrica",
    "telefono": "En el teléfono",
    "ci": "CI o despliegue",
}
SECCIONES_REF = {"vista", "recorridos", "primero", "reto", "diferencias", "datos"}
FECHA = re.compile(r"\d{4}-\d{2}-\d{2}")
NO_APLICA = re.compile(r"^No aplica\b.{12,}", re.S)
RUTA_REPO = re.compile(
    r"(?<![\w/.-])((?:app|docs|deploy|frontend|scripts|migrations|tests|pruebas|\.github)"
    r"/[\w./-]*[\w-])"
)

# Lo que no cuenta como cifra al aplicar la regla de cifras con fuente: identificadores del plan
# (tareas, ADR, criterios, decisiones), referencias a secciones, fechas, versiones de una
# etiqueta, nombres de producto que llevan dígitos y códigos de estado HTTP. Lo demás con un
# dígito es una cifra y lleva `fuente` o `supuesto`.
_MESES = "enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre"
NO_ES_CIFRA = [
    re.compile(p)
    for p in (
        r"`[^`]*`",
        r"\b(?:T-\d+\.\d+|ADR-\d+|AC-\d+\.\d+|US-\d+|INV-\d+|F\d+-\d+|D[CF]-\d+)\b",
        r"\b(?:Spec|Fase|día|días del reto|ola|carril) \d+\b",
        r"\b[A-HR]\d{1,2}\b",
        r"\b\d{2}(?:_\w+)? ?§ ?\d+(?:\.\d+)*",
        r"§ ?\d+(?:\.\d+)*",
        r"\b\d{4}-\d{2}-\d{2}\b",
        rf"\b\d{{1,2}} de (?:{_MESES})(?: de \d{{4}})?",
        rf"\b(?:{_MESES}) de \d{{4}}",
        r"\bv\d+\.\d+\.\d+\b",
        r"\b(?:R2|S3|Argon2id?|SHA-256|HMAC-SHA256|HS256|RS256|HTTP/[23]|IPv[46]|C4|arc42|k6|"
        r"2FA|4G|5G|L[47]|PITR|TLS 1\.[23]|OWASP Top 10|UUID v4|P\d{2}|M[1-6]|G1|S[1-4])\b",
        r"\b(?:200|201|202|204|304|400|401|403|404|405|408|409|410|413|415|422|429|500|502|503|"
        r"504|524|526)\b",
        r"\b[1-5]xx\b",
        r"\b[A-K]\.\d+\b",
        r"\breglas? duras? \d+\b",
        r"\bv\d(?:\.\d)?\b",
        r"\b0\d(?= (?:Anexo|§))",
    )
]


GENERADOS = {"frontend/dist"}  # lo crea `npm run build`; no se versiona
SIN_CIFRA = ("fuente", "supuesto", "ruta", "tema", "estado", "tipo", "id")


def es_texto(x):
    return isinstance(x, str) and x.strip() != ""


def tiene_cifra(texto):
    for patron in NO_ES_CIFRA:
        texto = patron.sub(" ", texto)
    return bool(re.search(r"\d", texto))


class Mapa:
    def __init__(self, datos, plantilla):
        self.d = datos
        self.plantilla = plantilla
        self.errores = []
        self.fichas = {f.get("id"): f for f in datos.get("fichas") or []}
        self.datos_ids = {x.get("id") for x in datos.get("datos_por_conseguir") or []}
        self.externas = {x.get("id") for x in datos.get("fuentes_externas") or []}
        self.dibujos = {}
        self.usados = set()
        # Lo que el mapa nombra sabiendo que no existe (una diferencia lo comprueba con `no_existe`)
        # y lo que sólo existe después de construir.
        self.ausentes = {
            v["archivo"] for v in datos.get("verificaciones") or [] if v.get("no_existe")
        }
        self.ausentes |= GENERADOS

    def error(self, donde, que):
        self.errores.append(f"{donde}: {que}")

    # ---- texto, cifras y rutas ------------------------------------------------------------
    def rutas(self, donde, texto):
        for ruta in RUTA_REPO.findall(texto):
            ruta = ruta.rstrip(".")
            if "<" in ruta or "*" in ruta:
                continue
            if any(ruta == x or ruta.startswith(x.rstrip("/") + "/") for x in self.ausentes):
                continue
            if not (RAIZ / ruta).exists():
                self.error(donde, f"nombra «{ruta}», que no existe en el árbol")

    def fuente(self, donde, fuente):
        self.rutas(donde, fuente)
        for ext in re.findall(r"ext:([\w-]+)", fuente):
            if ext not in self.externas:
                self.error(
                    donde, f"cita la fuente externa «{ext}», que no está en fuentes_externas"
                )

    def item(self, donde, x, *, texto="t", exige_fuente=False, fuente_propia=False):
        """Un elemento con texto y, si lleva cifra, `fuente` o `supuesto`. Con `fuente_propia`
        (los archivos de «cómo») la fuente es el archivo que nombra el elemento."""
        if isinstance(x, str):
            x = {texto: x}
        if not isinstance(x, dict) or not es_texto(x.get(texto)):
            self.error(donde, f"elemento sin «{texto}»")
            return
        partes = [v for k, v in x.items() if isinstance(v, str) and k not in ("fuente", "supuesto")]
        for parte in partes:
            self.rutas(donde, parte)
        # La ruta, el nombre del día y las etiquetas no son cifras: no cuentan para la regla.
        partes = [v for k, v in x.items() if isinstance(v, str) and k not in SIN_CIFRA]
        if x.get("estado") not in (None, *ESTADOS):
            self.error(donde, f"estado «{x.get('estado')}» no es hay, viene ni doc")
        if es_texto(x.get("fuente")):
            self.fuente(donde, x["fuente"])
        if x.get("supuesto") is not None and x["supuesto"] not in self.datos_ids:
            self.error(donde, f"supuesto «{x['supuesto']}» no está en datos_por_conseguir")
        con_cifra = any(tiene_cifra(p) for p in partes)
        sin_origen = not (
            fuente_propia or es_texto(x.get("fuente")) or x.get("supuesto") is not None
        )
        if (con_cifra or exige_fuente) and sin_origen:
            cual = "lleva una cifra" if con_cifra else "necesita su origen"
            self.error(donde, f"«{x[texto][:70]}…» {cual} y no dice fuente ni supuesto")

    def lista(self, donde, valor, **kw):
        """Una lista no vacía de elementos, o «No aplica» con el motivo."""
        if isinstance(valor, str):
            if not NO_APLICA.match(valor):
                self.error(donde, "un campo de texto sólo vale como «No aplica» con su motivo")
            return
        if not isinstance(valor, list) or not valor:
            self.error(donde, "vacío: si no aplica, «No aplica» y el motivo")
            return
        for n, x in enumerate(valor, 1):
            self.item(f"{donde} {n}", x, **kw)

    # ---- validación -----------------------------------------------------------------------
    def validar(self):
        d = self.d
        for clave in (
            "titulo",
            "actualizado",
            "commit_base",
            "proposito",
            "regla",
            "vista",
            "recorridos",
            "grupos",
            "fichas",
            "falla_primero",
            "reto",
            "diferencias",
            "datos_por_conseguir",
            "fuentes_externas",
            "verificaciones",
        ):
            if clave not in d:
                self.error("mapa", f"falta «{clave}»")
        if self.errores:
            return
        if not FECHA.fullmatch(d["actualizado"]):
            self.error("mapa", "«actualizado» es AAAA-MM-DD")
        self.leer_dibujos()
        for x in d["fuentes_externas"]:
            i = x.get("id", "?")
            if not (es_texto(x.get("t")) and str(x.get("url", "")).startswith("https://")):
                self.error(f"fuente {i}", "necesita «t» y una «url» https")
            if not FECHA.fullmatch(str(x.get("consultada", ""))):
                self.error(f"fuente {i}", "«consultada» es la fecha de consulta, AAAA-MM-DD")
        for x in d["datos_por_conseguir"]:
            i = x.get("id", "?")
            for clave in ("que", "como"):
                if not es_texto(x.get(clave)):
                    self.error(f"dato {i}", f"falta «{clave}»")
            for clave in ("que", "como", "donde"):
                if es_texto(x.get(clave)):
                    self.rutas(f"dato {i}", x[clave])
        self.vista()
        self.recorridos()
        self.componentes()
        for n, x in enumerate(d["falla_primero"], 1):
            self.item(f"falla primero {n}", x, exige_fuente=True)
            if not es_texto(x.get("medir")):
                self.error(f"falla primero {n}", "falta «medir»: qué falta medir y dónde (T-4.4)")
        self.reto()
        for x in d["diferencias"]:
            i = x.get("id", "?")
            for clave in ("archivo", "seccion", "dice", "encontre"):
                if not es_texto(x.get(clave)):
                    self.error(f"diferencia {i}", f"falta «{clave}»")
            if es_texto(x.get("archivo")) and not (RAIZ / x["archivo"]).exists():
                self.error(f"diferencia {i}", f"{x['archivo']} no existe")
            for clave in ("dice", "encontre"):
                if es_texto(x.get(clave)):
                    self.rutas(f"diferencia {i}", x[clave])
        ids = [x.get("id") for x in [*d["fichas"], *d["diferencias"], *d["datos_por_conseguir"]]]
        repetidos = {i for i in ids if ids.count(i) > 1}
        if repetidos:
            self.error("mapa", f"ids repetidos: {sorted(repetidos)}")
        sin_usar = set(self.dibujos) - self.usados
        if sin_usar:
            self.error("plantilla", f"diagramas que el mapa no usa: {sorted(sin_usar)}")

    def leer_dibujos(self):
        bloque = re.search(r"<!--DIBUJOS-->(.*?)<!--/DIBUJOS-->", self.plantilla, re.S)
        if not bloque:
            self.error("plantilla", "falta el bloque <!--DIBUJOS--> … <!--/DIBUJOS-->")
            return
        figuras = re.findall(
            r'(<figure class="dibujo" id="d-([\w-]+)".*?</figure>)', bloque[1], re.S
        )
        if not figuras:
            self.error("plantilla", "el bloque de dibujos no tiene ningún <figure>")
        vistos_svg = set()
        for figura, clave in figuras:
            donde = f"diagrama {clave}"
            if clave in self.dibujos:
                self.error(donde, "repetido")
            self.dibujos[clave] = figura
            if figura.count("<figcaption") != 1:
                self.error(donde, "necesita exactamente un <figcaption>")
            svgs = re.findall(r"<svg\b([^>]*)>(.*?)</svg>", figura, re.S)
            if len(svgs) != 1:
                self.error(donde, "necesita exactamente un <svg>")
                continue
            atributos, dentro = svgs[0]
            if 'role="img"' not in atributos:
                self.error(donde, 'el <svg> necesita role="img"')
            if not re.search(r'aria-label="[^"]{20,}"', atributos):
                self.error(donde, "el <svg> necesita un aria-label que diga qué muestra")
            if "viewBox=" not in atributos:
                self.error(donde, "el <svg> se dimensiona por viewBox")
            if re.search(r'\s(?:width|height)="', atributos):
                self.error(donde, "el <svg> no lleva width ni height: lo dimensiona su viewBox")
            if re.search(r"<(?:script|style)\b", dentro, re.I):
                self.error(donde, "ni <script> ni <style> dentro del SVG")
            if re.search(r"#[0-9a-fA-F]{3,8}\b(?![\w-])|rgba?\(", dentro.replace("url(#", "url(")):
                self.error(donde, "colores con currentColor (o las clases de la página), no fijos")
            for i in re.findall(r'\bid="([^"]+)"', dentro):
                if i in vistos_svg:
                    self.error(donde, f"id «{i}» repetido entre diagramas")
                vistos_svg.add(i)
            for ref in re.findall(r"url\(#([^)]+)\)", dentro):
                if ref not in re.findall(r'\bid="([^"]+)"', dentro):
                    self.error(donde, f"usa url(#{ref}) sin definirlo en su propio SVG")
            if "<text" not in dentro:
                self.error(donde, "un diagrama sin rótulos: las flechas llevan su etiqueta")

    def dibujo(self, donde, clave):
        if clave not in self.dibujos:
            self.error(donde, f"usa el diagrama «{clave}», que no está en la plantilla")
        self.usados.add(clave)

    def refs_fichas(self, donde, ids):
        for i in ids or []:
            if i not in self.fichas:
                self.error(donde, f"cita la ficha «{i}», que no existe")

    def vista(self):
        v = self.d["vista"]
        if not es_texto(v.get("intro")):
            self.error("vista", "falta «intro»")
        for clave in v.get("dibujos") or []:
            self.dibujo("vista", clave)
        if len(v.get("dibujos") or []) < 2:
            self.error("vista", "dos diagramas: contexto y contenedores")
        self.lista("vista puntos", v.get("puntos"))

    def recorridos(self):
        if len(self.d["recorridos"]) < 6:
            self.error("recorridos", "son seis como mínimo")
        for r in self.d["recorridos"]:
            i = r.get("id", "?")
            for clave in ("id", "titulo", "intro", "dibujo"):
                if not es_texto(r.get(clave)):
                    self.error(f"recorrido {i}", f"falta «{clave}»")
            if es_texto(r.get("dibujo")):
                self.dibujo(f"recorrido {i}", r["dibujo"])
            self.lista(f"recorrido {i} pasos", r.get("pasos"))
            self.refs_fichas(f"recorrido {i}", r.get("fichas"))
            if r.get("viene") is not None:
                self.lista(f"recorrido {i} viene", r["viene"])

    def componentes(self):
        grupos = self.d["grupos"]
        for f in self.d["fichas"]:
            i = f.get("id", "?")
            donde = f"ficha {i}"
            for clave in ("id", "nombre", "grupo"):
                if not es_texto(f.get(clave)):
                    self.error(donde, f"falta «{clave}»")
            if f.get("grupo") not in grupos:
                self.error(donde, f"grupo «{f.get('grupo')}» no está en «grupos»")
            for campo in CAMPOS_FICHA:
                if campo not in f:
                    self.error(donde, f"falta «{campo}»: si no aplica, «No aplica» y el motivo")
            if not es_texto(f.get("resuelve")):
                self.error(donde, "«resuelve» va en una frase")
            self.lista(f"{donde} cómo", f.get("como"), texto="ruta", fuente_propia=True)
            for n, x in enumerate(f.get("como") if isinstance(f.get("como"), list) else [], 1):
                ruta = x.get("ruta", "") if isinstance(x, dict) else ""
                if ruta and not (RAIZ / ruta).exists():
                    self.error(f"{donde} cómo {n}", f"«{ruta}» no existe")
                if not (isinstance(x, dict) and es_texto(x.get("d"))):
                    self.error(f"{donde} cómo {n}", "cada archivo dice qué hace («d»)")
            self.lista(f"{donde} stack", f.get("stack"))
            c = f.get("concepto")
            if not (isinstance(c, dict) and es_texto(c.get("t"))):
                self.error(donde, "«concepto» con «t» y «dias»")
            else:
                for dia in c.get("dias") or []:
                    if not (isinstance(dia, int) and 1 <= dia <= len(DIAS)):
                        self.error(donde, f"día del reto «{dia}» fuera de 1–31")
            estado = f.get("estado")
            if not isinstance(estado, dict) or set(estado) != set(ESTADOS):
                self.error(donde, "«estado» con hay, viene y doc")
            else:
                for clave in ESTADOS:
                    self.lista(f"{donde} estado {clave}", estado[clave])
            self.lista(f"{donde} límites", f.get("limites"), exige_fuente=True)
            self.lista(f"{donde} señales", f.get("senales"))
            for n, x in enumerate(
                f.get("senales") if isinstance(f.get("senales"), list) else [], 1
            ):
                if isinstance(x, dict) and x.get("tipo") not in TIPOS_SENAL:
                    self.error(
                        f"{donde} señal {n}", f"tipo «{x.get('tipo')}»: {sorted(TIPOS_SENAL)}"
                    )
            self.lista(f"{donde} qué hacer", f.get("falla"))
            self.lista(f"{donde} crecer", f.get("crecer"))
            self.lista(f"{donde} bajar", f.get("bajar"))
            self.lista(f"{donde} alternativas", f.get("alternativas"))
            for n, x in enumerate(
                f.get("alternativas") if isinstance(f.get("alternativas"), list) else [], 1
            ):
                if isinstance(x, dict):
                    for clave in ("gana", "pierde", "senal"):
                        if not es_texto(x.get(clave)):
                            self.error(f"{donde} alternativa {n}", f"falta «{clave}»")
        # Las fichas que dicen tratar un día y los días que dicen resolverse con una ficha casan.
        por_dia = {r.get("dia"): set(r.get("fichas") or []) for r in self.d["reto"]}
        for f in self.d["fichas"]:
            for dia in (f.get("concepto") or {}).get("dias") or []:
                if f.get("id") not in por_dia.get(dia, set()):
                    self.error(f"ficha {f.get('id')}", f"dice tratar el día {dia}, que no la cita")
        for dia, ids in por_dia.items():
            for i in ids:
                ficha = self.fichas.get(i) or {}
                if dia not in (ficha.get("concepto") or {}).get("dias", []):
                    self.error(
                        f"día {dia}", f"cita la ficha «{i}», que no lo lista en concepto.dias"
                    )

    def reto(self):
        dias = self.d["reto"]
        if [r.get("dia") for r in dias] != list(range(1, len(DIAS) + 1)):
            self.error("reto", "los 31 días, en orden y sin huecos")
            return
        for r, nombre in zip(dias, DIAS, strict=True):
            donde = f"día {r['dia']}"
            if r.get("tema") != nombre:
                self.error(donde, f"el tema es «{nombre}», no «{r.get('tema')}»")
            self.item(donde, r)
            if r.get("fichas"):
                self.refs_fichas(donde, r["fichas"])
            elif not (es_texto(r.get("no_aplica")) and len(r["no_aplica"]) > 20):
                self.error(donde, "sin fichas: «no_aplica» con el motivo")

    def verificar(self):
        """Cada afirmación sobre el código o una medición se comprueba contra el árbol:

        - `{"ref", "archivo", "contiene"}`: el archivo dice ese texto, tal cual;
        - `{"ref", "archivo", "no_contiene"}`: el archivo ya no dice ese texto (una diferencia);
        - `{"ref", "archivo", "no_existe": true}`: el archivo no existe (una diferencia);
        - `{"ref", "archivo", "filtro", "ruta", "valor", "decimales"}`: en un JSONL de una
          medición, la primera línea cuyos campos casan con `filtro` tiene en `ruta` (claves con
          puntos) ese número.
        """
        refs = set(self.fichas) | SECCIONES_REF | {x.get("id") for x in self.d["diferencias"]}
        por_ficha = {i: 0 for i in self.fichas}
        for v in self.d["verificaciones"]:
            ref = v.get("ref", "?")
            donde = f"verificación de {ref}"
            if ref not in refs:
                self.error(donde, "la ficha, sección o diferencia no existe")
            por_ficha[ref] = por_ficha.get(ref, 0) + 1
            ruta = RAIZ / v.get("archivo", "")
            if v.get("no_existe"):
                if ruta.exists():
                    self.error(donde, f"{v['archivo']} ya existe: revisa la diferencia")
                continue
            if not ruta.is_file():
                self.error(donde, f"{v.get('archivo')} no existe")
                continue
            texto = ruta.read_text(encoding="utf-8")
            if "filtro" in v:
                self.verificar_jsonl(donde, texto, v)
            elif "no_contiene" in v:
                if v["no_contiene"] in texto:
                    self.error(
                        donde, f"{v['archivo']} ya dice {v['no_contiene']!r}: revisa el mapa"
                    )
            elif not v.get("contiene") or v["contiene"] not in texto:
                self.error(
                    donde, f"{v['archivo']} ya no dice {v.get('contiene')!r}: corrige el mapa"
                )
        for i, n in por_ficha.items():
            if i in self.fichas and n == 0:
                self.error(f"ficha {i}", "sin verificaciones: lo que toma del código se comprueba")

    def verificar_jsonl(self, donde, texto, v):
        for linea in texto.splitlines():
            try:
                fila = json.loads(linea)
            except ValueError:
                continue
            if all(fila.get(k) == valor for k, valor in v["filtro"].items()):
                x = fila
                try:
                    for clave in v["ruta"].split("."):
                        x = x[clave]
                except (KeyError, TypeError):
                    self.error(donde, f"la línea no tiene «{v['ruta']}»")
                    return
                if isinstance(x, bool) or not isinstance(x, (int, float)):
                    self.error(donde, f"«{v['ruta']}» no es un número")
                elif round(x, v.get("decimales", 0)) != v["valor"]:
                    self.error(donde, f"«{v['ruta']}» vale {x}, no {v['valor']}: corrige el mapa")
                return
        self.error(donde, f"ninguna línea de {v['archivo']} casa con {v['filtro']}")


# ---- página ---------------------------------------------------------------------------------
def md(texto):
    """Escapa y aplica la marca mínima del mapa: `código` y **negrita**."""
    t = html.escape(str(texto), quote=False)
    t = re.sub(r"`([^`]+)`", r"<code>\1</code>", t)
    return re.sub(r"\*\*([^*]+)\*\*", r"<b>\1</b>", t)


def esc(texto):
    return html.escape(str(texto), quote=True)


def chip_estado(estado):
    return f'<span class="est est-{estado}">{NOMBRE_ESTADO[estado]}</span>' if estado else ""


def origen(x):
    partes = []
    if x.get("fuente"):
        partes.append(f'<span class="fte">Fuente: {md(x["fuente"])}</span>')
    if x.get("supuesto"):
        partes.append(
            f'<a class="sup" href="#dato-{esc(x["supuesto"])}">Supuesto · {esc(x["supuesto"])}</a>'
        )
    return f'<span class="origen">{" ".join(partes)}</span>' if partes else ""


def elemento(x, campos=()):
    if isinstance(x, str):
        x = {"t": x}
    extra = "".join(
        f'<span class="sub-{c}"><b>{esc(n)}:</b> {md(x[c])}</span>' for c, n in campos if x.get(c)
    )
    return f"<li>{chip_estado(x.get('estado'))}{md(x['t'])}{extra}{origen(x)}</li>"


def bloque_lista(titulo, valor, campos=(), ordenada=False):
    if isinstance(valor, str):
        return f'<div class="campo"><h4>{esc(titulo)}</h4><p class="na">{md(valor)}</p></div>'
    etiqueta = "ol" if ordenada else "ul"
    filas = "".join(elemento(x, campos) for x in valor)
    return f'<div class="campo"><h4>{esc(titulo)}</h4><{etiqueta} class="items">{filas}</{etiqueta}></div>'


def ficha_html(f, d):
    def como(x):
        return f'<li><code class="ruta">{esc(x["ruta"])}</code> {md(x["d"])}{origen(x)}</li>'

    dias = f["concepto"].get("dias") or []
    enlaces = "".join(
        f'<a class="chip" href="#dia-{n}">Día {n} · {esc(DIAS[n - 1])}</a>' for n in dias
    )
    estado = "".join(
        f'<div class="estado-col est-borde-{k}"><h5>{chip_estado(k)}</h5>'
        + (
            f'<p class="na">{md(f["estado"][k])}</p>'
            if isinstance(f["estado"][k], str)
            else '<ul class="items">' + "".join(elemento(x) for x in f["estado"][k]) + "</ul>"
        )
        + "</div>"
        for k in ESTADOS
    )
    senales = f["senales"]
    if isinstance(senales, str):
        senales_html = bloque_lista("Señales de que falla", senales)
    else:
        filas = "".join(
            f'<li><span class="tipo">{esc(TIPOS_SENAL[s["tipo"]])}</span>{md(s["t"])}{origen(s)}</li>'
            for s in senales
        )
        senales_html = f'<div class="campo"><h4>Señales de que falla</h4><ul class="items senales">{filas}</ul></div>'
    alternativas = f["alternativas"]
    if isinstance(alternativas, str):
        alt_html = bloque_lista("Alternativas al stack actual", alternativas)
    else:
        filas = "".join(
            f'<div class="alt"><b>{md(a["t"])}</b>'
            f"<dl><dt>Ganaría</dt><dd>{md(a['gana'])}</dd><dt>Perdería</dt><dd>{md(a['pierde'])}</dd>"
            f"<dt>Lo justificaría</dt><dd>{md(a['senal'])}</dd></dl>{origen(a)}</div>"
            for a in alternativas
        )
        alt_html = f'<div class="campo"><h4>Alternativas al stack actual</h4><div class="alts">{filas}</div></div>'
    if isinstance(f["como"], str):
        como_html = bloque_lista("Cómo: los archivos", f["como"])
    else:
        filas = "".join(como(x) for x in f["como"])
        como_html = f'<div class="campo"><h4>Cómo: los archivos</h4><ul class="items rutas">{filas}</ul></div>'
    return (
        f'<article class="ficha" id="c-{esc(f["id"])}">'
        f'<p class="grupo-f">{esc(d["grupos"][f["grupo"]])}</p><h3>{esc(f["nombre"])}</h3>'
        f'<p class="resuelve">{md(f["resuelve"])}</p>'
        '<div class="campo"><h4>Lo que hay, lo que viene y lo que sólo está escrito</h4>'
        f'<div class="estado">{estado}</div></div>'
        + como_html
        + bloque_lista("Stack y versión", f["stack"])
        + '<div class="campo"><h4>Concepto de diseño de sistemas</h4>'
        f'<p>{md(f["concepto"]["t"])}</p><p class="chips">{enlaces}</p></div>'
        + bloque_lista("Límites esperables", f["limites"])
        + senales_html
        + bloque_lista("Qué hacer cuando falla", f["falla"], ordenada=True)
        + bloque_lista("Cómo crecer", f["crecer"], (("costo", "Costo"),), ordenada=True)
        + bloque_lista("Cómo bajar y cuándo", f["bajar"], (("senal", "Señal de que sobra"),))
        + alt_html
        + "</article>"
    )


def pagina(d, plantilla, dibujos):
    secciones = [
        ("vista", "1 · Vista general"),
        ("recorridos", "2 · Recorridos"),
        ("componentes", "3 · Componentes"),
        ("primero", "4 · Qué falla primero"),
        ("reto", "5 · El reto"),
        ("diferencias", "6 · Documentos frente al código"),
        ("datos", "7 · Datos por conseguir"),
    ]
    nav = "".join(f'<a href="#s-{k}">{esc(t)}</a>' for k, t in secciones)
    v = d["vista"]
    h = [f'<section id="s-vista"><h2>1 · Vista general</h2><p class="intro">{md(v["intro"])}</p>']
    h += [dibujos[k] for k in v["dibujos"]]
    h.append(bloque_lista("Lo esencial", v["puntos"]))
    h.append("</section>")
    h.append('<section id="s-recorridos"><h2>2 · Los recorridos que importan</h2>')
    h.append(
        '<p class="chips">'
        + "".join(
            f'<a class="chip" href="#r-{esc(r["id"])}">{esc(r["titulo"])}</a>'
            for r in d["recorridos"]
        )
        + "</p>"
    )
    for r in d["recorridos"]:
        fichas = "".join(
            f'<a class="chip" href="#c-{esc(i)}">{esc(d_ficha["nombre"])}</a>'
            for i in r.get("fichas") or []
            for d_ficha in [next(f for f in d["fichas"] if f["id"] == i)]
        )
        h.append(
            f'<article class="tarjeta" id="r-{esc(r["id"])}"><h3>{esc(r["titulo"])}</h3>'
            f"<p>{md(r['intro'])}</p>{dibujos[r['dibujo']]}"
            + bloque_lista("Paso a paso", r["pasos"], ordenada=True)
            + (bloque_lista("Lo que todavía no está en master", r["viene"]) if r.get("viene") else "")
            + (
                f'<p class="chips"><span class="chips-t">Componentes:</span>{fichas}</p>'
                if fichas
                else ""
            )
            + "</article>"
        )
    h.append("</section>")
    h.append('<section id="s-componentes"><h2>3 · Una ficha por componente</h2>')
    h.append(f'<p class="intro">{md(d["intro_fichas"])}</p>' if d.get("intro_fichas") else "")
    indice = []
    for g, nombre in d["grupos"].items():
        fs = [f for f in d["fichas"] if f["grupo"] == g]
        if fs:
            indice.append(
                f'<div class="ind-g"><p class="grupo-f">{esc(nombre)}</p><p class="chips">'
                + "".join(
                    f'<a class="chip" href="#c-{esc(f["id"])}">{esc(f["nombre"])}</a>' for f in fs
                )
                + "</p></div>"
            )
    h.append(f'<nav class="indice-c" aria-label="Índice por componente">{"".join(indice)}</nav>')
    h += [ficha_html(f, d) for f in d["fichas"]]
    h.append("</section>")
    h.append('<section id="s-primero"><h2>4 · Qué falla primero al crecer</h2>')
    h.append(f'<p class="intro">{md(d["intro_primero"])}</p>' if d.get("intro_primero") else "")
    h.append('<ol class="primero">')
    for x in d["falla_primero"]:
        h.append(
            f"<li><b>{md(x['t'])}</b>"
            + (
                f'<span class="sub-cuando"><b>Cuándo:</b> {md(x["cuando"])}</span>'
                if x.get("cuando")
                else ""
            )
            + (
                f'<span class="sub-remedio"><b>Remedio:</b> {md(x["remedio"])}</span>'
                if x.get("remedio")
                else ""
            )
            + f'<span class="sub-medir"><b>Qué falta medir:</b> {md(x["medir"])}</span>{origen(x)}</li>'
        )
    h.append("</ol></section>")
    h.append('<section id="s-reto"><h2>5 · El reto, día por día</h2>')
    h.append(f'<p class="intro">{md(d["intro_reto"])}</p>' if d.get("intro_reto") else "")
    h.append(
        '<nav class="dias" aria-label="Índice por día del reto">'
        + "".join(
            f'<a href="#dia-{r["dia"]}" class="{"" if r.get("fichas") else "na-d"}"><b>{r["dia"]}</b>{esc(r["tema"])}</a>'
            for r in d["reto"]
        )
        + "</nav>"
    )
    nombres = {f["id"]: f["nombre"] for f in d["fichas"]}
    for r in d["reto"]:
        cuerpo = (
            '<p class="chips">'
            + "".join(
                f'<a class="chip" href="#c-{esc(i)}">{esc(nombres[i])}</a>' for i in r["fichas"]
            )
            + "</p>"
            if r.get("fichas")
            else f'<p class="na"><b>No aplica.</b> {md(r["no_aplica"])}</p>'
        )
        h.append(
            f'<article class="dia" id="dia-{r["dia"]}"><p class="n-dia">Día {r["dia"]}</p>'
            f"<h3>{esc(r['tema'])}</h3>{cuerpo}<p>{md(r['t'])}</p>{origen(r)}</article>"
        )
    h.append("</section>")
    h.append(
        '<section id="s-diferencias"><h2>6 · Lo que los documentos dicen distinto del código</h2>'
    )
    h.append(
        f'<p class="intro">{md(d["intro_diferencias"])}</p>' if d.get("intro_diferencias") else ""
    )
    for x in d["diferencias"]:
        h.append(
            f'<article class="dif" id="dif-{esc(x["id"])}"><p class="cima"><span class="id">{esc(x["id"])}</span>'
            f"<code>{esc(x['archivo'])}</code> {md(x['seccion'])}</p>"
            f"<dl><dt>Dice</dt><dd>{md(x['dice'])}</dd><dt>Encontré</dt><dd>{md(x['encontre'])}</dd></dl></article>"
        )
    h.append("</section>")
    h.append('<section id="s-datos"><h2>7 · Datos por conseguir</h2>')
    h.append(f'<p class="intro">{md(d["intro_datos"])}</p>' if d.get("intro_datos") else "")
    for x in d["datos_por_conseguir"]:
        h.append(
            f'<article class="dato" id="dato-{esc(x["id"])}"><p class="cima"><span class="id">{esc(x["id"])}</span>'
            f"<b>{md(x['que'])}</b></p><p><b>Cómo medirlo:</b> {md(x['como'])}</p>"
            + (
                f'<p class="donde"><b>Dónde queda:</b> {md(x["donde"])}</p>'
                if x.get("donde")
                else ""
            )
            + "</article>"
        )
    h.append('<h3 class="ext-t">Fuentes externas</h3><ul class="items ext">')
    for x in d["fuentes_externas"]:
        via = f" · {md(x['via'])}" if x.get("via") else ""
        h.append(
            f'<li id="ext-{esc(x["id"])}"><b>{esc(x["id"])}</b> · <a href="{esc(x["url"])}" rel="noopener">{esc(x["t"])}</a>'
            f" · consultada el {esc(x['consultada'])}{via}</li>"
        )
    h.append("</ul></section>")
    cuentas = {
        "fichas": len(d["fichas"]),
        "recorridos": len(d["recorridos"]),
        "diferencias": len(d["diferencias"]),
        "datos": len(d["datos_por_conseguir"]),
        "verificaciones": len(d["verificaciones"]),
    }
    cabeza = (
        f'<h1>{esc(d["titulo"])}</h1><p class="sub">{md(d["proposito"])}</p>'
        f'<p class="fecha">Actualizado el {esc(d["actualizado_texto"])} · sobre <code>master</code> en '
        f"<code>{esc(d['commit_base'])}</code> · {cuentas['verificaciones']} afirmaciones comprobadas contra el código al generar.</p>"
        f'<p class="regla">{md(d["regla"])}</p>'
        f'<div class="cuentas"><a href="#s-componentes"><b>{cuentas["fichas"]}</b>componentes</a>'
        f'<a href="#s-recorridos"><b>{cuentas["recorridos"]}</b>recorridos</a>'
        f'<a href="#s-reto"><b>31</b>días del reto</a>'
        f'<a href="#s-diferencias"><b>{cuentas["diferencias"]}</b>diferencias</a>'
        f'<a href="#s-datos"><b>{cuentas["datos"]}</b>datos por conseguir</a></div>'
        f'<p class="leyenda">{"".join(chip_estado(k) for k in ESTADOS)}</p>'
    )
    sin_biblioteca = re.sub(r"<!--DIBUJOS-->.*?<!--/DIBUJOS-->", "", plantilla, flags=re.S)
    return (
        sin_biblioteca.replace("<!--CABEZA-->", cabeza)
        .replace("<!--NAV-->", nav)
        .replace("<!--CONTENIDO-->", "\n".join(h))
    )


ANCHO = 120  # una línea de mapa.json en su forma canónica


def formatear(valor, sangria=0):
    """La forma canónica de `mapa.json` (la misma regla que `docs/plan/decisiones/generar.py`): lo
    que cabe en una línea va en una; lo demás se abre con dos espacios por nivel, y un objeto con
    `id` empieza por él. Una edición deja así una diferencia corta."""
    compacto = json.dumps(valor, ensure_ascii=False)
    if not isinstance(valor, (dict, list)) or len(compacto) + sangria <= ANCHO:
        return compacto
    dentro = " " * (sangria + 2)
    if isinstance(valor, list):
        partes = [dentro + formatear(x, sangria + 2) for x in valor]
        return "[\n" + ",\n".join(partes) + "\n" + " " * sangria + "]"
    cabeza = [k for k in ("id", "dia", "ref") if k in valor]
    partes = []
    if cabeza:
        partes.append(
            dentro
            + ", ".join(
                f"{json.dumps(k)}: {json.dumps(valor[k], ensure_ascii=False)}" for k in cabeza
            )
        )
    for k in valor:
        if k in cabeza:
            continue
        partes.append(
            f"{dentro}{json.dumps(k, ensure_ascii=False)}: {formatear(valor[k], sangria + 2)}"
        )
    return "{\n" + ",\n".join(partes) + "\n" + " " * sangria + "}"


def fuentes():
    """DM Sans y DM Serif Display incrustadas como data: URI: la página no pide nada fuera."""
    caras = [
        ("DM Sans", "DMSans-variable-latin.woff2", "100 1000", LATIN),
        ("DM Sans", "DMSans-variable-latin-ext.woff2", "100 1000", LATIN_EXT),
        ("DM Serif Display", "DMSerifDisplay-Regular-latin.woff2", "400", LATIN),
        ("DM Serif Display", "DMSerifDisplay-Regular-latin-ext.woff2", "400", LATIN_EXT),
    ]
    reglas = []
    for familia, archivo, peso, rango in caras:
        b64 = base64.b64encode((FUENTES / archivo).read_bytes()).decode()
        reglas.append(
            f'@font-face{{font-family:"{familia}";src:url(data:font/woff2;base64,{b64}) format("woff2");'
            f"font-weight:{peso};font-display:swap;unicode-range:{rango}}}"
        )
    return "\n".join(reglas)


def main():
    datos = json.loads((AQUI / "mapa.json").read_text(encoding="utf-8"))
    if sys.argv[1:] == ["--formatear"]:
        (AQUI / "mapa.json").write_text(formatear(datos) + "\n", encoding="utf-8")
        print("mapa.json en su forma canónica")
        return
    salida = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else AQUI / "index.html"
    plantilla = (AQUI / "plantilla.html").read_text(encoding="utf-8")
    for marca in ("/*FUENTES*/", "<!--CABEZA-->", "<!--NAV-->", "<!--CONTENIDO-->"):
        if plantilla.count(marca) != 1:
            raise SystemExit(f"La plantilla debe tener exactamente un {marca}")
    m = Mapa(datos, plantilla)
    m.validar()
    if not m.errores:
        m.verificar()
    if m.errores:
        print(f"El mapa no pasa ({len(m.errores)}):", *m.errores, sep="\n  - ", file=sys.stderr)
        raise SystemExit(1)
    html_final = pagina(datos, plantilla, m.dibujos).replace("/*FUENTES*/", fuentes())
    salida.write_text(html_final, encoding="utf-8")
    print(
        f"{salida.name}: {len(datos['fichas'])} fichas, {len(datos['recorridos'])} recorridos, "
        f"{len(m.dibujos)} diagramas, {len(datos['diferencias'])} diferencias, "
        f"{len(datos['datos_por_conseguir'])} datos por conseguir; "
        f"{len(datos['verificaciones'])} verificaciones en verde"
    )


main()
