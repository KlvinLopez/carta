// Un cliente que pide el piso en bucle (T-4.87): 20 por segundo durante 12 s, sin decir qué espera, diciendo la versión que
// ya hay y diciendo una que no existe. La CPU es la de los procesos de uvicorn.
//
//   CARGA_CONTADORES=<carpeta> node bucle.mjs <manifiesto> <pid de uvicorn> <base> <etiqueta>
import { randomBytes } from "node:crypto";
import { espera } from "../../../../pruebas/carga/lib/red.mjs";
import { Personal } from "../../../../pruebas/carga/lib/robots.mjs";
import { contadores, cpu, ctx, decir, red, restaurantes } from "./comun.mjs";

const SEGUNDOS = 12;
const POR_SEGUNDO = 20;
const RUTA = "/api/v1/op/mesas";
const [r] = restaurantes;
cpu.iniciar();
const CASOS = [
  ["sin decir qué espera", () => ({})],
  ["con la versión que ya hay", (vigente) => ({ "x-carta-version": vigente })],
  ["con una versión inventada cada vez", () => ({ "x-carta-version": `"${randomBytes(16).toString("hex")}"` })],
];
for (const [i, [caso, cabeceras]] of CASOS.entries()) {
  // Una persona y una IP por caso: con la misma, el límite de `/op` (429) corta la tercera.
  const p = new Personal(ctx, r, r.personal[i], ctx.ipAlAzar());
  if (!(await p.entrar())) throw new Error("El robot no entró con su PIN.");
  const vigente = (await red.pedir(p, "GET", RUTA, {})).cabeceras.etag;
  await espera(1500);
  const antes = contadores();
  const t0 = performance.now();
  const tardaron = [];
  const estados = {};
  const enCurso = [];
  for (let i = 0; i < SEGUNDOS * POR_SEGUNDO; i++) {
    await espera(Math.max(0, t0 + (i * 1000) / POR_SEGUNDO - performance.now()));
    const salio = performance.now();
    enCurso.push(
      red.pedir(p, "GET", RUTA, { cabeceras: { "if-none-match": vigente, ...cabeceras(vigente) } }).then((x) => {
        tardaron.push(performance.now() - salio);
        estados[x.estado] = (estados[x.estado] ?? 0) + 1;
      }),
    );
  }
  await Promise.all(enCurso);
  const uso = cpu.utilizacion(t0, performance.now() + 200);
  await espera(1500);
  tardaron.sort((a, b) => a - b);
  decir(caso, {
    peticiones: tardaron.length,
    estados,
    p50_ms: +tardaron[tardaron.length >> 1].toFixed(1),
    p95_ms: +tardaron[Math.floor(tardaron.length * 0.95)].toFixed(1),
    cpu_ms_por_peticion: uso && +((uso.api_cpu_s * 1000) / tardaron.length).toFixed(1),
    leidas_de_la_base: (contadores()[`foto GET /op/mesas`] ?? 0) - (antes[`foto GET /op/mesas`] ?? 0),
  });
}
cpu.detener();
process.exit(0);
