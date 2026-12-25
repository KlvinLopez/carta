// El peor instante tras un corte masivo (T-4.87): todas las pantallas de las salas del manifiesto leen a la vez, con la
// memoria de los dos workers caliente y vieja (más de 0.25 s). Esperando una versión que ningún worker tiene, cada
// lectura obliga a ir a la base: es más de lo que un corte de verdad pide.
//
//   CARGA_CONTADORES=<carpeta> node corte.mjs <manifiesto> <pid de uvicorn> <base> <etiqueta>
import { randomBytes } from "node:crypto";
import { espera } from "../../../../pruebas/carga/lib/red.mjs";
import { Comensal, Mesa, Personal } from "../../../../pruebas/carga/lib/robots.mjs";
import { contadores, ctx, decir, enTandas, red, restaurantes } from "./comun.mjs";

const VUELTAS = Number(process.env.VUELTAS ?? 3);
const personal = [];
await enTandas(restaurantes.flatMap((r) => r.personal.map((persona) => ({ r, persona }))), 4, async ({ r, persona }) => {
  const p = new Personal(ctx, r, persona, r.ip);
  if (!(await p.entrar())) return;
  r.actora ??= p;
  personal.push(p);
});
const comensales = [];
await enTandas(restaurantes.flatMap((r) => r.mesas.map((m) => ({ r, m }))), 6, async ({ r, m }) => {
  const mesa = new Mesa(ctx, r, m);
  const llave = await r.actora.darEntrada(m.id);
  for (let i = 0; i < ctx.porMesa; i++) {
    const c = new Comensal(ctx, mesa, r.ip);
    mesa.comensales.push(c);
    await c.escanear();
    if (await c.entrar(llave)) comensales.push(c);
  }
});

const CASOS = [
  ["sin decir qué espera", () => ({})],
  ["con una versión que nadie tiene", () => ({ "x-carta-version": `"${randomBytes(16).toString("hex")}"` })],
];
for (const [caso, cabeceras] of CASOS) {
  for (let vuelta = 1; vuelta <= VUELTAS; vuelta++) {
    for (let k = 0; k < 2; k++) await enTandas([...comensales, ...personal], 12, (p) => p.leer(null));
    await espera(1500); // la copia deja de ser reciente y los contadores se vuelcan (cada segundo)
    const antes = contadores();
    const tardaron = [];
    const estados = {};
    const inicio = performance.now();
    const leer = async (quien, ruta) => {
      const r = await red.pedir(quien, "GET", ruta, { cabeceras: cabeceras() });
      tardaron.push(performance.now() - inicio);
      estados[r.estado] = (estados[r.estado] ?? 0) + 1;
    };
    await Promise.all([
      ...comensales.map((c) => leer(c, "/api/v1/p/sesion")),
      ...personal.map(async (p) => {
        await leer(p, "/api/v1/op/mesas");
        await leer(p, "/api/v1/op/comandas");
      }),
    ]);
    await espera(1500);
    const despues = contadores();
    const van = (clave) => (despues[clave] ?? 0) - (antes[clave] ?? 0);
    tardaron.sort((a, b) => a - b);
    decir(caso, {
      vuelta,
      comensales: comensales.length,
      personal: personal.length,
      estados,
      p50_ms: Math.round(tardaron[tardaron.length >> 1]),
      ultima_ms: Math.round(tardaron.at(-1)),
      mesas_leidas_de_la_base: van("mesa forzada") + van("mesa sin_foto"),
      pisos_leidos_de_la_base: van("foto GET /op/mesas") + van("foto GET /op/comandas"),
      max_conexiones: despues["max conexiones"],
    });
  }
}
process.exit(0);
