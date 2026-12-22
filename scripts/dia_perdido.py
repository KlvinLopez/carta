"""El día que se pierde al volver a un respaldo, por la API real (T-4.37). Lo usa
`scripts/probar_restauracion.sh`; a mano no hace falta.

    uv run python scripts/dia_perdido.py antes|despues|comprobar|envejecido --api URL --estado ARCHIVO

Son cuatro momentos de La Ceiba (la semilla), cada uno contra el servidor que el guion levantó:

- `antes`: lo que ya existía a la hora del respaldo (dos aparatos con su persona dentro y un comensal
  con una comanda enviada).
- `despues`: lo que pasó entre el respaldo y el desastre, que es lo que se pierde: comandas, comensales,
  un aparato nuevo, un aparato y una persona dados de baja, un PIN y un QR cambiados, un precio, una
  mesa.
- `comprobar`: sobre la base restaurada, las MISMAS cookies de los teléfonos que seguían abiertos.
  Cada comprobación es una frase de `deploy/README.md` §8.9: si una falla, la guía miente.
- `envejecido`: lo mismo con un respaldo de más de tres días (el guion mueve antes `ultimo_uso_en`).

El archivo de estado lleva cookies y códigos de prueba: el guion lo pone en su carpeta temporal y lo
borra al salir. Aquí no se imprime ninguno. Sólo habla con un servidor de esta máquina: el token del
dueño lo acepta `frontend/scripts/servidor_de_guiones.py`, que se niega a cargar fuera de desarrollo.
"""

from __future__ import annotations

import argparse
import json
import os
import secrets
import sys
import uuid
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx

SLUG = "la-ceiba"
PIN_DE_LA_SEMILLA = "1234"  # scripts/seed.py; sólo existe en bases de desarrollo
PLAZO_S = 20.0

Datos = Any


class Fallo(Exception):
    """Una comprobación que no se cumple. El mensaje nunca lleva una cookie ni un código."""


class Telefono:
    """Un teléfono: sus cookies y nada más. (El `cookiejar` de Python no manda por http las que son
    `Secure`, aunque sea `localhost`; un navegador sí.)"""

    def __init__(self, api: str, audiencia: str, cookies: dict[str, str] | None = None) -> None:
        self.base = f"{api}/api/v1/{audiencia}"
        self.cookies: dict[str, str] = dict(cookies or {})

    def _cabeceras(self) -> dict[str, str]:
        return {"Cookie": "; ".join(f"{k}={v}" for k, v in self.cookies.items())}

    def pedir(
        self, metodo: str, ruta: str, cuerpo: Datos = None, **cabeceras: str
    ) -> tuple[int, Datos]:
        extra = {k.replace("_", "-"): v for k, v in cabeceras.items()}
        r = httpx.request(
            metodo,
            self.base + ruta,
            json=cuerpo,
            headers=self._cabeceras() | extra,
            timeout=PLAZO_S,
        )
        for linea in r.headers.get_list("set-cookie"):
            nombre, _, valor = linea.split(";", 1)[0].partition("=")
            self.cookies[nombre] = valor
        try:
            return r.status_code, r.json()
        except ValueError:
            return r.status_code, None

    def primer_aviso(self, ruta: str) -> tuple[int, str]:
        """El primer evento con nombre de una línea SSE: `hola`, o `fin` si la credencial no vale."""
        with httpx.stream("GET", self.base + ruta, headers=self._cabeceras(), timeout=PLAZO_S) as r:
            if r.status_code != 200:
                return r.status_code, ""
            for linea in r.iter_lines():
                if linea.startswith("event:"):
                    return 200, linea.removeprefix("event:").strip()
        return 200, ""


def codigo_de(datos: Datos) -> str:
    return str(datos["error"]["codigo"]) if isinstance(datos, dict) and "error" in datos else ""


def exigir(que: str, respuesta: tuple[int, Datos], *estados: int) -> Datos:
    estado, datos = respuesta
    if estado not in estados:
        raise Fallo(f"{que}: HTTP {estado} {codigo_de(datos)}".strip())
    return datos


def comprobar(frase: str, cumple: bool, visto: object = "") -> None:
    if not cumple:
        raise Fallo(f"{frase} (se vio: {visto})" if visto != "" else frase)
    print(f"   ok: {frase}")


class Restaurante:
    """La API del dueño y las pocas vueltas que da un teléfono para entrar."""

    def __init__(self, api: str) -> None:
        self.api = api
        self._token = os.environ["CARTA_GUION_TOKEN"]
        lista = exigir("los restaurantes del dueño", self.admin("GET", "/restaurantes"), 200)
        self.rid = next(r["id"] for r in lista if r["slug"] == SLUG)

    def admin(self, metodo: str, ruta: str, cuerpo: Datos = None) -> tuple[int, Datos]:
        r = httpx.request(
            metodo,
            f"{self.api}/api/v1/admin{ruta}",
            json=cuerpo,
            headers={"Authorization": f"Bearer {self._token}"},
            timeout=PLAZO_S,
        )
        return r.status_code, r.json() if r.content else None

    def propio(self, ruta: str) -> str:
        return f"/restaurantes/{self.rid}{ruta}"

    def mesas(self) -> dict[int, dict[str, Any]]:
        lista = exigir("las mesas", self.admin("GET", self.propio("/mesas")), 200)
        return {m["numero"]: m for m in lista}

    def personal(self) -> dict[str, dict[str, Any]]:
        lista = exigir("el personal", self.admin("GET", self.propio("/personal")), 200)
        return {p["nombre"]: p for p in lista}

    def menu(self) -> dict[str, float]:
        r = httpx.get(f"{self.api}/api/v1/p/menu/{SLUG}", timeout=PLAZO_S)
        menu = exigir("el menú de La Ceiba", (r.status_code, r.json()), 200)
        return {
            p["id"]: float(p["precio"])
            for categoria in menu["categorias"]
            for p in categoria["platillos"]
            if p["disponible"]
        }

    def aparato(self, nombre: str) -> tuple[Telefono, str]:
        """Un aparato que el dueño autoriza (ADR-019). Devuelve el teléfono y el id del aparato."""
        telefono = Telefono(self.api, "op")
        pedido = exigir(
            "pedir el código del aparato",
            telefono.pedir("POST", "/aparatos/codigo", {"slug": SLUG}),
            200,
            201,
        )
        aprobado = exigir(
            "aprobar el aparato",
            self.admin(
                "POST", self.propio("/aparatos"), {"codigo": pedido["codigo"], "nombre": nombre}
            ),
            200,
            201,
        )
        exigir("recoger la autorización", telefono.pedir("GET", "/aparatos/codigo"), 200)
        return telefono, str(aprobado["id"])

    def entrar(
        self, telefono: Telefono, persona: str, pin: str = PIN_DE_LA_SEMILLA
    ) -> tuple[int, Datos]:
        lista = exigir("la lista de nombres", telefono.pedir("GET", f"/personal/{SLUG}"), 200)
        quien = next((p for p in lista["personas"] if p["nombre"] == persona), None)
        if quien is None:
            raise Fallo(f"{persona} no sale en la lista de nombres")
        cuerpo = {"slug": SLUG, "personal_id": quien["id"], "pin": pin}
        return telefono.pedir("POST", "/entrar", cuerpo)

    def sentar(self, personal: Telefono, numero: int) -> Telefono:
        """Un comensal que escanea el QR de la mesa y entra con la llave que da el personal."""
        mesa = mesa_del_piso(personal, numero)
        llave = exigir(
            f"dar entrada en la mesa {numero}",
            personal.pedir(
                "POST", f"/mesas/{mesa['id']}/dar-entrada", {"sesion_id": mesa["sesion_id"]}
            ),
            201,
        )
        comensal = Telefono(self.api, "p")
        cuerpo = {
            "codigo_mesa": self.mesas()[numero]["codigo_publico"],
            "cifras": llave["cifras"],
        }
        exigir(
            f"unirse a la mesa {numero}",
            comensal.pedir("POST", "/sesion/entrar", cuerpo),
            200,
            201,
        )
        return comensal


def mesa_del_piso(personal: Telefono, numero: int) -> dict[str, Any]:
    piso = exigir("las mesas del piso", personal.pedir("GET", "/mesas"), 200)
    return next(m for m in piso["mesas"] if m["numero"] == numero)


def pedir_y_confirmar(comensal: Telefono, platillo: str, cantidad: int, clave: str) -> Datos:
    exigir(
        "agregar un platillo",
        comensal.pedir("POST", "/orden/items", {"platillo_id": platillo, "cantidad": cantidad}),
        200,
        201,
    )
    return exigir(
        "confirmar la orden",
        comensal.pedir("POST", "/orden/confirmar", Idempotency_Key=clave),
        200,
        201,
    )


# ── Los cuatro momentos ──────────────────────────────────────────────────────────────────────────


def antes(ceiba: Restaurante) -> dict[str, Any]:
    barra, barra_id = ceiba.aparato("Teléfono de la barra")
    exigir("Marisol entra", ceiba.entrar(barra, "Marisol"), 200)
    tablet, tablet_id = ceiba.aparato("Tablet que se va a perder")
    exigir("Lupita entra", ceiba.entrar(tablet, "Lupita"), 200)
    ana = ceiba.sentar(barra, 1)
    platillo, precio = next(iter(ceiba.menu().items()))
    clave = str(uuid.uuid4())
    confirmada = pedir_y_confirmar(ana, platillo, 2, clave)
    print("   ok: dos aparatos con su persona dentro y un comensal con una comanda en la mesa 1")
    return {
        "barra": barra.cookies,
        "barra_id": barra_id,
        "tablet": tablet.cookies,
        "tablet_id": tablet_id,
        "ana": ana.cookies,
        "clave_de_ana": clave,
        "confirmada": confirmada,
        "platillo": platillo,
        "precio": precio,
        "qr_mesa_3": ceiba.mesas()[3]["codigo_publico"],
    }


def despues(ceiba: Restaurante, e: dict[str, Any]) -> dict[str, Any]:
    barra = Telefono(ceiba.api, "op", e["barra"])
    ana = Telefono(ceiba.api, "p", e["ana"])
    # Un turno nuevo en un aparato de antes: el caso normal al día siguiente.
    hoy = Telefono(ceiba.api, "op", e["barra"])
    exigir("Marisol entra otra vez", ceiba.entrar(hoy, "Marisol"), 200)
    pendientes = exigir("las comandas", barra.pedir("GET", "/comandas"), 200)["comandas"]
    comanda = pendientes[0]["id"]
    exigir("atender", barra.pedir("POST", f"/comandas/{comanda}/atender"), 200)
    exigir("servir", barra.pedir("POST", f"/comandas/{comanda}/servir"), 200)
    pedir_y_confirmar(ana, e["platillo"], 1, str(uuid.uuid4()))
    beto = ceiba.sentar(barra, 1)
    caro = ceiba.sentar(barra, 2)
    pedir_y_confirmar(caro, e["platillo"], 1, str(uuid.uuid4()))
    cocina, _ = ceiba.aparato("Teléfono de la cocina")
    exigir("Marisol entra en la cocina", ceiba.entrar(cocina, "Marisol"), 200)

    exigir(
        "dar de baja la tablet",
        ceiba.admin("POST", ceiba.propio(f"/aparatos/{e['tablet_id']}/baja")),
        200,
        204,
    )
    gente = ceiba.personal()
    exigir(
        "dar de baja a Lupita",
        ceiba.admin("PATCH", f"/personal/{gente['Lupita']['id']}", {"activo": False}),
        200,
    )
    pin_nuevo = f"{secrets.randbelow(900_000) + 100_000}"
    exigir(
        "cambiar el PIN de Chema",
        ceiba.admin("POST", f"/personal/{gente['Chema']['id']}/pin", {"pin": pin_nuevo}),
        204,
    )
    exigir(
        "dar de alta a Nayeli",
        ceiba.admin("POST", ceiba.propio("/personal"), {"nombre": "Nayeli", "pin": pin_nuevo}),
        201,
    )
    mesa_3 = ceiba.mesas()[3]["id"]
    exigir("regenerar el QR", ceiba.admin("POST", f"/mesas/{mesa_3}/regenerar-codigo"), 200)
    exigir("crear una mesa", ceiba.admin("POST", ceiba.propio("/mesas"), {"cantidad": 1}), 201)
    exigir(
        "cambiar un precio",
        ceiba.admin("PATCH", f"/platillos/{e['platillo']}", {"precio": e["precio"] + 10}),
        200,
    )
    tablet = Telefono(ceiba.api, "op", e["tablet"])
    comprobar(
        "la tablet dada de baja ya no entra", tablet.pedir("GET", "/mesas")[0] == 403, "otra cosa"
    )
    mesas = ceiba.mesas()
    print("   ok: un día de trabajo después del respaldo (lo que se va a perder)")
    return e | {
        "hoy": hoy.cookies,
        "ana": ana.cookies,
        "beto": beto.cookies,
        "caro": caro.cookies,
        "cocina": cocina.cookies,
        "pin_nuevo": pin_nuevo,
        "qr_mesa_1": mesas[1]["codigo_publico"],
        "qr_mesa_2": mesas[2]["codigo_publico"],
        "qr_mesa_3_nuevo": mesas[3]["codigo_publico"],
        "qr_mesa_9": mesas[max(mesas)]["codigo_publico"],
    }


def _ver(telefono: Telefono, codigo_mesa: str) -> tuple[int, Datos]:
    return telefono.pedir("POST", "/mesa/ver", {"codigo_mesa": codigo_mesa})


def comprobar_vuelta(ceiba: Restaurante, e: dict[str, Any]) -> None:
    api = ceiba.api

    # El personal con la app abierta.
    for nombre, cual in (("del turno en que se hizo el respaldo", "barra"), ("de hoy", "hoy")):
        estado, _ = Telefono(api, "op", e[cual]).pedir("GET", "/mesas")
        comprobar(
            f"personal, sesión {nombre} en un aparato de antes: sigue dentro", estado == 200, estado
        )
    barra = Telefono(api, "op", e["hoy"])
    estado, aviso = barra.primer_aviso("/eventos")
    comprobar(
        "personal: su línea de avisos se abre", (estado, aviso) == (200, "hola"), (estado, aviso)
    )
    cocina = Telefono(api, "op", e["cocina"])
    estado, datos = cocina.pedir("GET", "/mesas")
    comprobar(
        "aparato autorizado después del respaldo: hay que autorizarlo otra vez",
        (estado, codigo_de(datos)) == (403, "APARATO_NO_AUTORIZADO"),
        (estado, codigo_de(datos)),
    )
    estado, _ = Telefono(api, "op", e["tablet"]).pedir("GET", "/mesas")
    comprobar(
        "aparato dado de baja después del respaldo: VUELVE A ENTRAR (hay que darlo de baja otra vez)",
        estado == 200,
        estado,
    )
    gente = ceiba.personal()
    comprobar(
        "persona dada de baja después del respaldo: vuelve a estar activa",
        gente["Lupita"]["activo"] is True,
    )
    comprobar("persona dada de alta después del respaldo: ya no existe", "Nayeli" not in gente)
    comprobar(
        "PIN cambiado después del respaldo: el nuevo no vale",
        ceiba.entrar(Telefono(api, "op", e["barra"]), "Chema", e["pin_nuevo"])[0] != 200,
    )
    comprobar(
        "PIN cambiado después del respaldo: vuelve a valer el viejo",
        ceiba.entrar(Telefono(api, "op", e["barra"]), "Chema")[0] == 200,
    )

    # El menú y las mesas.
    comprobar("el menú vuelve con el precio de antes", ceiba.menu()[e["platillo"]] == e["precio"])
    nadie = Telefono(api, "p")
    comprobar(
        "QR regenerado después del respaldo: el nuevo no abre",
        _ver(nadie, e["qr_mesa_3_nuevo"])[0] == 404,
    )
    comprobar(
        "QR regenerado después del respaldo: abre el viejo", _ver(nadie, e["qr_mesa_3"])[0] == 200
    )
    comprobar(
        "mesa creada después del respaldo: ya no existe", _ver(nadie, e["qr_mesa_9"])[0] == 404
    )

    # Los comensales con la app abierta.
    ana = Telefono(api, "p", e["ana"])
    estado, datos = ana.pedir("GET", "/sesion")
    comprobar("comensal de antes del respaldo: sigue en su mesa", estado == 200, estado)
    comprobar(
        "comensal de antes del respaldo: su comanda está como a esa hora, sin atender",
        [c["estado"] for c in datos["comandas"]] == ["abierta"],
        [c["estado"] for c in datos["comandas"]],
    )
    estado, datos = ana.pedir("POST", "/orden/confirmar", Idempotency_Key=e["clave_de_ana"])
    comandas = exigir("las comandas", barra.pedir("GET", "/comandas"), 200)["comandas"]
    comprobar(
        "repetir una petición de antes del respaldo no manda la comanda dos veces",
        estado == 200 and len(comandas) == 1,
        (estado, len(comandas)),
    )
    beto = Telefono(api, "p", e["beto"])
    estado, datos = beto.pedir("GET", "/sesion")
    comprobar(
        "comensal que llegó después a una mesa ya abierta: el teléfono lo saca (401)",
        (estado, codigo_de(datos)) == (401, "TOKEN_INVALIDO"),
        (estado, codigo_de(datos)),
    )
    estado, aviso = beto.primer_aviso("/sesion/eventos")
    comprobar(
        "y su línea de avisos se cierra en vez de quedarse muda",
        estado == 401 or aviso == "fin",
        (estado, aviso),
    )
    caro = Telefono(api, "p", e["caro"])
    estado, datos = caro.pedir("GET", "/sesion")
    comprobar(
        "comensal de una mesa abierta después: «La mesa se cerró» (410)",
        (estado, codigo_de(datos)) == (410, "SESION_CERRADA"),
        (estado, codigo_de(datos)),
    )
    for quien, codigo in ((beto, "qr_mesa_1"), (caro, "qr_mesa_2")):
        estado, datos = _ver(quien, e[codigo])
        comprobar(
            "al volver a escanear ve el menú y puede unirse con una llave nueva",
            estado == 200 and datos["soy_comensal"] is False,
            estado,
        )

    # Se puede trabajar: la comanda de Ana se atiende otra vez y alguien nuevo se sienta y pide.
    exigir("atender otra vez", barra.pedir("POST", f"/comandas/{comandas[0]['id']}/atender"), 200)
    exigir("servir otra vez", barra.pedir("POST", f"/comandas/{comandas[0]['id']}/servir"), 200)
    pedir_y_confirmar(ceiba.sentar(barra, 2), e["platillo"], 1, str(uuid.uuid4()))
    comprobar("la mesa 2 se abre y pide sobre la base restaurada", True)


def envejecido(ceiba: Restaurante, e: dict[str, Any]) -> None:
    estado, datos = Telefono(ceiba.api, "op", e["hoy"]).pedir("GET", "/mesas")
    comprobar(
        "respaldo de más de tres días: TODOS los aparatos hay que autorizarlos otra vez",
        (estado, codigo_de(datos)) == (403, "APARATO_NO_AUTORIZADO"),
        (estado, codigo_de(datos)),
    )


def main(argumentos: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description="El día que se pierde al volver a un respaldo (T-4.37)")
    p.add_argument("momento", choices=("antes", "despues", "comprobar", "envejecido"))
    p.add_argument("--api", required=True)
    p.add_argument("--estado", type=Path, required=True)
    a = p.parse_args(argumentos)
    if urlsplit(a.api).hostname not in {"localhost", "127.0.0.1"}:
        print("dia_perdido: sólo contra un servidor de esta máquina", file=sys.stderr)
        return 2
    try:
        ceiba = Restaurante(a.api)
        if a.momento == "antes":
            estado = antes(ceiba)
        else:
            estado = json.loads(a.estado.read_text())
            if a.momento == "despues":
                estado = despues(ceiba, estado)
            elif a.momento == "comprobar":
                comprobar_vuelta(ceiba, estado)
            else:
                envejecido(ceiba, estado)
        a.estado.touch(mode=0o600)
        a.estado.write_text(json.dumps(estado))
    except Fallo as fallo:
        print(f"FALLO: {fallo}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
