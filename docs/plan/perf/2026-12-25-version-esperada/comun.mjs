// Lo que comparten `corte.mjs` y `bucle.mjs` (T-4.87): los contadores que vuelca cada worker
// (`pruebas/carga/instrumentada.py`) y los robots de T-4.4 sin su escenario.
import fs from "node:fs";
import http from "node:http";
import { ipAlAzar, Red } from "../../../../pruebas/carga/lib/red.mjs";
import { Cpu, Medidas } from "../../../../pruebas/carga/lib/medidas.mjs";

export const [MANIFIESTO, PADRE, BASE, ETIQUETA] = process.argv.slice(2);
export const med = new Medidas();
export const red = new Red(BASE, { alPedir: (...x) => med.alPedir(...x) });
// Conexiones nuevas, como un teléfono tras un corte. Reutilizándolas, uvicorn cerraba a los 5 s las que quedaban quietas
// entre dos ráfagas y la petición que salía en ese instante contaba como fallo (`ECONNRESET`) sin que la API la viera.
red.agente = new http.Agent({ keepAlive: false, maxSockets: 2048 });
export const cpu = new Cpu(Number(PADRE));
export const ctx = { red, med, ciclo: 300, porMesa: 3, reintentos: 0, probLlamar: 0, escalonS: 1, sinLinea: true, unaIp: null, ipAlAzar, parar: false };
/** El manifiesto de `scripts/sembrar_carga.py` lleva credenciales de prueba: vive fuera del repositorio. */
export const restaurantes = JSON.parse(fs.readFileSync(MANIFIESTO, "utf8")).restaurantes.map((r) => ({ ...r, ip: ipAlAzar(), pantallas: [], actora: null }));

/** La suma de los workers (los `max …`, el mayor). */
export function contadores(carpeta = process.env.CARGA_CONTADORES) {
  const suma = {};
  for (const nombre of fs.readdirSync(carpeta)) {
    if (!nombre.endsWith(".json") || nombre.startsWith(".")) continue;
    for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(`${carpeta}/${nombre}`, "utf8")).c)) {
      suma[k] = k.startsWith("max ") ? Math.max(suma[k] ?? 0, v) : (suma[k] ?? 0) + v;
    }
  }
  return suma;
}

/** `fn` sobre toda la lista, `n` a la vez. */
export async function enTandas(lista, n, fn) {
  let i = 0;
  const trabajador = async () => {
    while (i < lista.length) await fn(lista[i++]);
  };
  await Promise.all(Array.from({ length: n }, trabajador));
}

export const decir = (caso, datos) => console.log(JSON.stringify({ etiqueta: ETIQUETA, caso, ...datos }));
