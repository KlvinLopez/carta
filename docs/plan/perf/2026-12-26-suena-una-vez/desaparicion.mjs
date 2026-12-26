#!/usr/bin/env node
// Cuánto dura la desaparición de una comanda que ya se veía, según lo atrasado que vaya el otro worker (T-4.95, punto 4), y
// cuántos tonos suenan. En el navegador, contra uvicorn, con la línea de la tableta abierta en el worker atrasado.
//
//   npm --prefix frontend run build
//   node docs/plan/perf/2026-12-26-suena-una-vez/desaparicion.mjs <salida.jsonl> <etiqueta> [<otro frontend/dist>]   (≈ 6 min)
//
// `MOTOR=webkit` lo corre en el motor de Safari. Prepara su propio servidor (`frontend/scripts/comun.mjs`). El `dist` de
// antes sale de construir `2ff184b`; el de la variante, de aplicar `variantes/pedir-lo-que-se-ve.patch`.
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";

import { abrirNavegador, arrancarAtrasada, ComensalHttp, limpio, MOTOR, pedir, PersonalDeGuion, PIN_DESARROLLO, prepararServidor, SLUG } from "../../../../frontend/scripts/comun.mjs";
import { abrirTabletaAtrasada } from "../../../../frontend/scripts/linea-atrasada.mjs";

const [SALIDA, ETIQUETA, DIST] = process.argv.slice(2);
if (!SALIDA || !ETIQUETA) throw new Error("Uso: node desaparicion.mjs <salida.jsonl> <etiqueta> [<otro frontend/dist>]");
const ATRASOS_MS = (process.env.ATRASOS ?? "400,500,700,1000,1500,3000").split(",").map(Number);
const VUELTAS = Number(process.env.VUELTAS ?? 5);

/** Cada aviso sonoro son dos tonos. */
function contarTonos() {
  window.__tonos = 0;
  const crear = window.AudioContext.prototype.createOscillator;
  window.AudioContext.prototype.createOscillator = function () {
    window.__tonos += 1;
    return crear.call(this);
  };
}

const servidor = await prepararServidor(DIST ? { dist: resolve(DIST) } : {});
const navegador = await abrirNavegador();
try {
  const salon = await PersonalDeGuion.entrar(servidor, { persona: "Lupita", aparato: "Teléfono de Lupita" });
  const [mesa, otra] = servidor.mesas();
  const pide = await ComensalHttp.sentar(servidor, salon, mesa);
  const llama = await ComensalHttp.sentar(servidor, salon, otra);
  const llamo = await llama.http.pedir("POST", "/llamar-mesero");
  if (llamo.estado !== 201) throw new Error(`llamar al mesero: HTTP ${llamo.estado}`);
  const menu = (await pedir(`${servidor.origen}/api/v1/p/menu/${SLUG}`, { puerto: servidor.puerto })).datos;
  const platillo = menu.categorias.flatMap((c) => c.platillos).find((p) => p.disponible !== false).id;
  const servir = async () => {
    for (const c of (await salon.http.pedir("GET", "/comandas")).datos.comandas) for (const paso of ["atender", "servir"]) await salon.http.pedir("POST", `/comandas/${c.id}/${paso}`);
  };

  for (const atrasoMs of ATRASOS_MS) {
    const atrasada = await arrancarAtrasada(servidor, { dist: DIST ? resolve(DIST) : servidor.dist, ms: atrasoMs, nombre: `atrasada-${atrasoMs}` });
    const contexto = await navegador.newContext({ reducedMotion: "reduce", viewport: { width: 820, height: 1180 } });
    await contexto.addInitScript(contarTonos);
    const tableta = await abrirTabletaAtrasada({
      contexto,
      servidor,
      atrasada,
      atrasoMs,
      entrar: async (pagina, origen) => {
        await pagina.goto(`${origen}/staff/${SLUG}`);
        await pagina.getByRole("img", { name: /^Código QR de / }).waitFor();
        const codigo = (await pagina.locator("body").innerText()).match(/[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}/)[0];
        await servidor.aprobarAparato(codigo, `Tableta ${atrasoMs}`);
        await pagina.getByRole("button", { name: "Entrar como Lupita" }).click();
        for (const d of PIN_DESARROLLO) await pagina.getByRole("button", { name: d, exact: true }).click();
        await pagina.getByRole("button", { name: "Entrar", exact: true }).click();
        await pagina.getByRole("heading", { name: "Mesas" }).waitFor();
      },
    });
    for (let i = 0; i < VUELTAS; i += 1) {
      for (const [disparo, llamada] of [["vuelve la red"], ["una acción propia", otra.numero]]) {
        await servir();
        await pide.agregar(platillo);
        const r = await tableta.vivir({ numero: mesa.numero, escribir: () => pide.confirmar(), llamada });
        if ((r.cortes > 0) !== (llamada !== undefined)) throw new Error(`Se perdieron ${r.cortes} peticiones: no la hizo leer lo que dice la vuelta.`);
        appendFileSync(SALIDA, `${JSON.stringify({ motor: MOTOR, etiqueta: ETIQUETA, atrasoMs, disparo, ...r })}\n`);
      }
    }
    await tableta.cerrar();
    await atrasada.detener();
  }
} catch (e) {
  console.error(limpio(e.stack));
  process.exitCode = 1;
} finally {
  await navegador.close();
  await servidor.detener();
}
