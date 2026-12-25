"""Cruce 5, a mitad de la baja: lo que llega de fuera mientras el restaurante se está apagando.

    uv run python c5_carreras.py

Una conexión hace por SQL lo mismo que la baja y se detiene antes de confirmar; mientras, llega cada petición por la
API y espera. Al confirmar, nadie puede quedar sentado en el restaurante apagado ni perder la mesa que tenía.
"""

from __future__ import annotations

import asyncio
import threading
import time
from uuid import uuid4

import asyncpg

from comun import HOY, Comensal, Dueno, api, base_nueva, codigo, entrar_al_piso, filas, predespliegue, restaurante


def main() -> None:
    url = base_nueva("c5k")
    predespliegue(url)
    with api(HOY, url, workers=2, CRUCE_SIN_LIMITES="1") as s:
        ana = Dueno(s, "ana", ahora=True)
        ana.bien("GET", "/restaurantes")
        fresno = restaurante(ana, "El Fresno", mesas=8)
        su_piso = entrar_al_piso(ana, fresno)

        def llave(piso, local, n) -> dict:
            e = piso.bien("POST", f"/mesas/{local['mesas'][n]['id']}/dar-entrada", {"sesion_id": None})
            return {"codigo_mesa": local["mesas"][n]["codigo_publico"], "cifras": e["cifras"]}

        for i, (que, confirma) in enumerate((("sentarse", True), ("cambiarse de mesa", True), ("cambiarse de mesa", False))):
            duena = Dueno(s, f"otra{i}", ahora=True)
            duena.bien("GET", "/restaurantes")
            ceiba = restaurante(duena, f"La Ceiba {i}")
            piso = entrar_al_piso(duena, ceiba)
            c = Comensal(s)
            if que != "sentarse":
                c.bien("POST", "/sesion/entrar", llave(su_piso, fresno, i))
            cuerpo = llave(piso, ceiba, 0) | ({"cambiarme": True} if que != "sentarse" else {})
            salio: list = []

            async def baja() -> None:
                con = await asyncpg.connect(url.replace("+asyncpg", ""))
                tx = con.transaction()
                await tx.start()
                await con.execute("SELECT 1 FROM restaurante WHERE id = $1::uuid FOR UPDATE", ceiba["id"])
                h = threading.Thread(target=lambda: salio.append(c.pedir("POST", "/sesion/entrar", cuerpo, cabeceras={"Idempotency-Key": str(uuid4())})))
                h.start()
                await asyncio.sleep(1)
                espera = h.is_alive()
                await con.execute("UPDATE restaurante SET activo = false WHERE id = $1::uuid", ceiba["id"])
                await con.execute("INSERT INTO baja_restaurante (restaurante_id) VALUES ($1::uuid)", ceiba["id"])
                await (tx.commit() if confirma else tx.rollback())
                await con.close()
                h.join(20)
                print(f"- {que}, y la baja {'se confirma' if confirma else 'se deshace'}: {'esperó' if espera else 'no esperó'}; {codigo(salio[0])}")

            asyncio.run(baja())
            print("    sesiones vivas en el que se apagaba:", filas(url, "SELECT count(*) n FROM sesion_grupal WHERE restaurante_id = $1::uuid AND estado NOT IN ('cerrada', 'cancelada')", ceiba["id"])[0]["n"], "· el pase que tiene:", codigo(c.pedir("GET", "/sesion")) if que != "sentarse" else "no tenía")
            if que != "sentarse" and confirma:
                time.sleep(0.2)
                print("    y puede seguir pidiendo ahí:", codigo(c.pedir("POST", "/orden/items", {"platillo_id": fresno["platillos"][0], "cantidad": 1})))
        print("trazas:", s.texto().count("Traceback"), s.registro)


main()
