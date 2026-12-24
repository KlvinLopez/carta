"""Arma la página del registro de decisiones de Carta desde `registro.json` y `plantilla.html`.

El registro es la única fuente de lo pendiente y lo decidido (regla de Calvin del 17 de diciembre de 2026). Este guion:

1. valida la forma del registro (ids únicos, actores, secciones, grupos, tipos de dibujo, relaciones que existen,
   una sola opción recomendada salvo en las de elección múltiple);
2. comprueba cada afirmación sobre el código que el registro declara en `verificaciones` (si el código cambió,
   falla y hay que corregir la tarjeta antes de publicar);
3. incrusta las fuentes del proyecto y el JSON en la plantilla.

Uso (desde la raíz del repositorio):

    python3 -I docs/plan/decisiones/generar.py [salida.html]
    python3 -I docs/plan/decisiones/generar.py --formatear   # deja registro.json en su forma canónica

Sin argumento escribe `docs/plan/decisiones/index.html`, que no se versiona (lleva las fuentes incrustadas:
cada regeneración engordaría la historia del repositorio).
"""

import base64
import json
import re
import sys
from pathlib import Path

AQUI = Path(__file__).resolve().parent
RAIZ = AQUI.parents[2]
FUENTES = RAIZ / "frontend" / "public" / "fonts"  # las del proyecto (licencia OFL al lado)
LATIN = "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD"
LATIN_EXT = "U+0100-024F, U+0259, U+1E00-1EFF, U+2020, U+20A0-20AB, U+20AD-20CF, U+2113, U+2C60-2C7F, U+A720-A7FF"

SECCIONES = {"decidir", "por_hacer", "tus_pasos", "hecho", "se_queda"}
DIBUJOS = {"cadena", "arbol", "lista", "comparar", "barras", "telefonos"}
TIPOS_PASO = {None, "ok", "alerta"}
COLORES = {None, "verde", "amarillo", "rojo"}

# Los pasos de Calvin van en el orden en que se hacen y se bastan solos (regla del 24 de diciembre de 2026).
CITA_PASO = re.compile(r"\{(P\d+)\}")
ENLACE = re.compile(r"\[([^\]]+)\]\((https://[^\s)]+)\)")
# Lo que manda a buscar a otro lado: una tarea, una sección, un documento o la clave de un paso sin sus llaves.
DE_FUERA = re.compile(r"\bT-\d|§|\.md\b|\b[Ss]ecci[óo]n [A-Z0-9]|(?<!\{)\bP\d{1,2}\b")


class Registro:
    def __init__(self, datos):
        self.d = datos
        self.errores = []

    def error(self, donde, que):
        self.errores.append(f"{donde}: {que}")

    def validar(self):
        d = self.d
        for clave in (
            "titulo",
            "actualizado",
            "actualizado_texto",
            "edicion",
            "regla",
            "actores",
            "grupos",
            "tandas",
            "secciones",
            "tarjetas",
            "pasos",
        ):
            if clave not in d:
                self.error("registro", f"falta «{clave}»")
        if self.errores:
            return
        ids_seccion = [s["id"] for s in d["secciones"]]
        if set(ids_seccion) != SECCIONES:
            self.error("secciones", f"deben ser exactamente {sorted(SECCIONES)}")
        vistos = set()
        for x in [*d["tarjetas"], *d["pasos"]]:
            if x.get("id") in vistos:
                self.error(x.get("id"), "id repetido")
            vistos.add(x.get("id"))
        for t in d["tarjetas"]:
            self.tarjeta(t, vistos)
        self.pasos(d["pasos"])

    def tarjeta(self, t, ids):
        i = t.get("id", "?")
        for clave in ("id", "seccion", "titulo", "fuente"):
            if not t.get(clave):
                self.error(i, f"falta «{clave}»")
        s = t.get("seccion")
        if s not in SECCIONES - {"tus_pasos"}:
            self.error(i, f"sección «{s}» no válida para una tarjeta")
        if s == "decidir":
            if t.get("grupo") not in self.d["grupos"]:
                self.error(i, f"grupo «{t.get('grupo')}» no existe")
            if not t.get("opciones"):
                self.error(i, "una tarjeta por decidir necesita opciones")
            if not (t.get("escena") or t.get("visual") or t.get("problema")):
                self.error(i, "una tarjeta por decidir necesita contexto: escena, dibujo o puntos")
        if s in ("se_queda", "hecho"):
            if not t.get("decision"):
                self.error(i, "falta «decision»")
            if not t.get("fecha"):
                self.error(i, "falta «fecha» (AAAA-MM-DD)")
        if s == "por_hacer" and not t.get("decision"):
            self.error(i, "una tarjeta por hacer dice lo decidido en «decision»")
        if s == "hecho" and not t.get("pr"):
            self.error(i, "una tarjeta hecha lleva el enlace de su PR en «pr»")
        if t.get("pr") and not re.fullmatch(
            r"https://github\.com/KlvinLopez/carta/pull/\d+", t["pr"]
        ):
            self.error(i, "«pr» es el enlace de un PR de KlvinLopez/carta")
        opciones = t.get("opciones") or []
        recomendadas = sum(1 for o in opciones if o.get("rec"))
        if recomendadas > 1 and not t.get("multiple"):
            self.error(i, f"{recomendadas} opciones recomendadas en una elección única")
        for o in opciones:
            if not o.get("t"):
                self.error(i, "opción sin texto")
        for ref in t.get("relacion") or []:
            if ref not in ids:
                self.error(i, f"relación con «{ref}», que no existe")
        # «tambien»: ids de tarjetas anteriores que ésta absorbió; no pueden seguir vivas por separado.
        for ref in t.get("tambien") or []:
            if ref in ids:
                self.error(i, f"absorbe «{ref}», que sigue siendo otra tarjeta")
        if t.get("escena"):
            for n, p in enumerate(t["escena"].get("pasos") or [], 1):
                self.actor(f"{i} escena paso {n}", p.get("a"))
                if p.get("tipo") not in TIPOS_PASO:
                    self.error(i, f"escena paso {n}: tipo «{p.get('tipo')}»")
                if not p.get("t"):
                    self.error(i, f"escena paso {n} sin texto")
        for n, v in enumerate(t.get("visual") or [], 1):
            self.dibujo(f"{i} dibujo {n}", v)

    def actor(self, donde, clave):
        if clave not in self.d["actores"]:
            self.error(donde, f"actor «{clave}» no existe")

    def dibujo(self, donde, v):
        tipo = v.get("tipo")
        if tipo not in DIBUJOS:
            self.error(donde, f"tipo «{tipo}» desconocido")
            return
        if tipo == "cadena" and not v.get("nodos"):
            self.error(donde, "cadena sin nodos")
        if tipo == "lista" and not v.get("items"):
            self.error(donde, "lista sin elementos")
        if tipo == "comparar":
            ancho = len(v.get("columnas") or []) + 1
            for f in v.get("filas") or []:
                if len(f) != ancho:
                    self.error(donde, f"fila de {len(f)} celdas en una tabla de {ancho}")
        if tipo == "barras":
            if not v.get("fuente"):
                self.error(donde, "unas barras sin fuente (regla de cifras con fuente)")
            for b in v.get("barras") or []:
                if not isinstance(b.get("v"), (int, float)) or b["v"] < 0:
                    self.error(donde, f"barra «{b.get('t')}» sin valor numérico")
        if tipo == "telefonos":
            for t in v.get("items") or []:
                self.actor(donde, t.get("quien"))
                for c in t.get("tarjetas") or []:
                    if c.get("color") not in COLORES:
                        self.error(donde, f"color «{c.get('color')}»")
        if tipo == "arbol":
            self.rama(donde, v.get("nodo") or {})

    def rama(self, donde, n):
        if "fin" in n:
            if n.get("tipo") not in TIPOS_PASO:
                self.error(donde, f"final de tipo «{n.get('tipo')}»")
            return
        if not n.get("pregunta") or not n.get("ramas"):
            self.error(donde, "un nodo del árbol necesita pregunta y ramas, o un «fin»")
            return
        for r in n["ramas"]:
            self.rama(donde, r.get("a") or {})

    def pasos(self, pasos):
        """El orden de la lista es el orden en que se hacen: lo que un paso necesita o menciona va antes que él."""
        todos = {p.get("id") for p in pasos}
        tandas = list(self.d["tandas"])
        antes, ultima = set(), 0
        for p in pasos:
            i = p.get("id", "?")
            for clave in (
                "id",
                "corto",
                "titulo",
                "tanda",
                "tiempo",
                "con",
                "por_que",
                "sirve",
                "pasos",
            ):
                if not p.get(clave):
                    self.error(i, f"falta «{clave}»")
            if p.get("tanda") not in tandas:
                self.error(i, f"tanda «{p.get('tanda')}» no existe")
            elif tandas.index(p["tanda"]) < ultima:
                self.error(i, f"su tanda «{p['tanda']}» va antes que la del paso de arriba")
            else:
                ultima = tandas.index(p["tanda"])
            for ref in p.get("antes") or []:
                if ref not in antes:
                    self.error(i, f"necesita {ref}, que no está más arriba")
            for ref in CITA_PASO.findall(p.get("sirve") or ""):
                if ref not in todos:
                    self.error(i, f"«sirve» menciona {ref}, que no existe")
            textos = [("titulo", p.get("titulo")), ("por_que", p.get("por_que"))]
            for n, x in enumerate(p.get("pasos") or [], 1):
                textos.append((f"renglón {n}", self.renglon(i, n, x)))
            for donde, texto in textos:
                visible = ENLACE.sub(r"\1", texto or "")
                if hallado := DE_FUERA.search(visible):
                    self.error(i, f"{donde} manda a otro lado: «{hallado.group()}»")
                for ref in CITA_PASO.findall(texto or ""):
                    if ref not in antes:
                        self.error(i, f"{donde} menciona {ref}, que no está más arriba")
            antes.add(p.get("id"))

    def renglon(self, i, n, x):
        """Un renglón es un texto, `{"parte"}` (el rótulo de una parte) o `{"t", "copia"}` (con algo que se copia)."""
        if isinstance(x, str):
            return x
        if set(x) == {"parte"}:
            return x["parte"]
        copia = x.get("copia")
        copias = copia if isinstance(copia, list) else [copia]
        if set(x) != {"t", "copia"} or not all(isinstance(c, str) and c for c in copias):
            self.error(i, f"renglón {n}: debe ser un texto, «parte» o «t» con «copia»")
        return x.get("t")

    def verificar(self):
        """Cada afirmación del registro sobre el código o sobre una medición se comprueba contra el
        árbol de trabajo. Dos formas:

        - `{"tarjeta", "archivo", "contiene"}`: el archivo dice ese texto, tal cual;
        - `{"tarjeta", "archivo", "ruta", "valor", "decimales"}`: en un JSON del repositorio, el número
          de la `ruta` (claves separadas por puntos) redondeado a `decimales` es `valor`. Sirve para las
          cifras que una tarjeta toma de una medición: si la medición se rehace, la tarjeta falla.
        """
        for v in self.d.get("verificaciones") or []:
            ruta = RAIZ / v["archivo"]
            donde = f"verificación de {v.get('tarjeta', '?')}"
            if v.get("tarjeta") not in {t["id"] for t in self.d["tarjetas"]}:
                self.error(donde, "la tarjeta no existe")
            if not ruta.is_file():
                self.error(donde, f"{v['archivo']} no existe")
                continue
            if "ruta" in v:
                self.verificar_cifra(donde, ruta, v)
            elif v.get("contiene", "") == "" or v["contiene"] not in ruta.read_text(
                encoding="utf-8"
            ):
                self.error(
                    donde, f"{v['archivo']} ya no dice {v.get('contiene')!r}: corrige la tarjeta"
                )

    def verificar_cifra(self, donde, archivo, v):
        try:
            x = json.loads(archivo.read_text(encoding="utf-8"))
            for clave in v["ruta"].split("."):
                x = x[clave]
        except (ValueError, KeyError, TypeError):
            self.error(donde, f"{v['archivo']} no tiene «{v['ruta']}»")
            return
        if isinstance(x, bool) or not isinstance(x, (int, float)):
            self.error(donde, f"«{v['ruta']}» no es un número")
        elif round(x, v.get("decimales", 0)) != v["valor"]:
            self.error(
                donde,
                f"«{v['ruta']}» vale {x}, no {v['valor']} con {v.get('decimales', 0)} decimales: "
                "corrige la tarjeta",
            )


ANCHO = 120  # una línea del registro en su forma canónica


def formatear(valor, sangria=0):
    """La forma canónica de `registro.json`: lo que cabe en una línea va en una; lo demás se abre
    con dos espacios por nivel. Una tarjeta o un paso empiezan con su id (y su sección y grupo) en la
    primera línea. Así un guion que edita el registro deja una diferencia corta y legible."""
    compacto = json.dumps(valor, ensure_ascii=False)
    if not isinstance(valor, (dict, list)) or len(compacto) + sangria <= ANCHO:
        return compacto
    dentro = " " * (sangria + 2)
    if isinstance(valor, list):
        partes = [dentro + formatear(x, sangria + 2) for x in valor]
        return "[\n" + ",\n".join(partes) + "\n" + " " * sangria + "]"
    claves = list(valor)
    cabeza = (
        [k for k in ("id", "seccion", "grupo", "multiple") if k in valor] if "id" in valor else []
    )
    partes = []
    if cabeza:
        partes.append(
            dentro
            + ", ".join(
                f"{json.dumps(k)}: {json.dumps(valor[k], ensure_ascii=False)}" for k in cabeza
            )
        )
    for k in claves:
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
    datos = json.loads((AQUI / "registro.json").read_text(encoding="utf-8"))
    if sys.argv[1:] == ["--formatear"]:
        (AQUI / "registro.json").write_text(formatear(datos) + "\n", encoding="utf-8")
        print("registro.json en su forma canónica")
        return
    salida = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else AQUI / "index.html"
    r = Registro(datos)
    r.validar()
    if not r.errores:
        r.verificar()
    if r.errores:
        print("El registro no pasa:", *r.errores, sep="\n  - ", file=sys.stderr)
        raise SystemExit(1)
    # Escapes para incrustar en <script>: `<` (cerraría el script) y los separadores de línea de JS.
    texto = json.dumps(datos, ensure_ascii=False, separators=(",", ":"))
    texto = texto.replace("<", "\\u003c").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
    plantilla = (AQUI / "plantilla.html").read_text(encoding="utf-8")
    for marca in ("/*FUENTES*/", "/*REGISTRO*/"):
        if plantilla.count(marca) != 1:
            raise SystemExit(f"La plantilla debe tener exactamente un {marca}")
    html = plantilla.replace("/*FUENTES*/", fuentes()).replace("/*REGISTRO*/", texto)
    salida.write_text(html, encoding="utf-8")
    cuenta = {
        s: sum(1 for t in datos["tarjetas"] if t["seccion"] == s) for s in SECCIONES - {"tus_pasos"}
    }
    cuenta["tus_pasos"] = len(datos["pasos"])
    resumen = ", ".join(f"{k} {v}" for k, v in sorted(cuenta.items()))
    print(
        f"{salida.name}: {resumen}; {len(datos.get('verificaciones') or [])} verificaciones en verde"
    )


main()
