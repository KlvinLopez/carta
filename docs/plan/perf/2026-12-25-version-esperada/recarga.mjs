// Cuánto tarda en salir la orden de un comensal que pide cuatro platillos y recarga, cuando a sus lecturas de la mesa les
// contesta un worker que procesa cada aviso ATRASO ms tarde (T-4.87). Es el paso K de `verificar-personal.mjs` con el
// atraso provocado: ese worker ya leyó la mesa antes de que pidiera, contesta desde que se recarga, y la línea y lo que
// se escribe van al que está al día. Sólo Chromium.
//
//   node recarga.mjs <salida.jsonl> [<otra copia del repositorio, con su `frontend/dist` construido>]
//   ATRASOS=700,1500,5000 VUELTAS=8
//
// Con la otra copia, corren su servidor y su teléfono; sin ella, los de este árbol. Una línea por vuelta: si al recargar
// ese worker seguía contestando lo de antes, cuándo aparece «Confirmar mi orden», cuándo están los cuatro platillos (no es
// lo mismo: con uno ya hay botón) y qué trajo cada lectura. Ni el código de la mesa ni las cifras se imprimen.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  abrirNavegador, arrancarAtrasada, decir, desviarLecturas, enSuMemoria, esperar, pedir, PersonalDeGuion, prepararServidor, SLUG, unirseEnPantalla,
  WEBKIT,
} from "../../../../frontend/scripts/comun.mjs";

const [SALIDA, COPIA] = process.argv.slice(2);
if (!SALIDA || WEBKIT) throw new Error("Uso: node recarga.mjs <salida.jsonl> [<otra copia del repositorio>], en Chromium.");
const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const arbol = COPIA && path.resolve(COPIA);
const dist = path.join(arbol ?? RAIZ, "frontend/dist");
const codigo = execFileSync("git", ["-C", arbol ?? RAIZ, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
const ATRASOS = (process.env.ATRASOS ?? "700,1500,5000").split(",").map(Number);
const VUELTAS = Number(process.env.VUELTAS ?? 8);
const PLAZO_MS = 45_000; // más que un latido (25 s)
const RUTA = "/api/v1/p/sesion";
const CUANTOS = 4;

const servidor = await prepararServidor({ dist });
const navegador = await abrirNavegador();
try {
  const alDia = arbol ? await servidor.arrancarOtra({ arbol, dist, nombre: "al-dia" }) : servidor;
  const origen = `http://localhost:${alDia.puerto}`;
  const salon = await PersonalDeGuion.entrar(servidor, { persona: "Lupita", aparato: "Lupita" });
  const menu = (await pedir(`${servidor.origen}/api/v1/p/menu/${SLUG}`, { puerto: servidor.puerto })).datos;
  const platillos = menu.categorias.flatMap((c) => c.platillos).filter((p) => p.disponible !== false).slice(-CUANTOS);

  for (const atrasoMs of ATRASOS) {
    const atrasada = await arrancarAtrasada(servidor, { ms: atrasoMs, arbol, dist, nombre: `atrasada-${atrasoMs}` });
    for (let vuelta = 1; vuelta <= VUELTAS; vuelta++) {
      const mesa = servidor.mesas()[(vuelta - 1) % 8];
      const contexto = await navegador.newContext({ reducedMotion: "reduce", viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
      const pagina = await contexto.newPage();
      pagina.setDefaultTimeout(30_000);
      await pagina.goto(`${origen}/m/${mesa.codigo}`);
      await unirseEnPantalla(pagina, (await salon.darEntrada(mesa.numero)).cifras);
      // Que se entere de quién se sentó y lea la mesa: sin nada en su memoria leería la base, ya con los cuatro.
      await esperar(atrasoMs + 400);
      const antes = await enSuMemoria(pagina, atrasada, RUTA);
      for (const { id } of platillos) {
        const estado = await pagina.evaluate(
          async (platillo_id) => (await fetch("/api/v1/p/orden/items", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ platillo_id, cantidad: 1 }) })).status,
          id,
        );
        if (estado !== 201) throw new Error(`agregar un platillo: HTTP ${estado}`);
      }

      const ibaAtrasada = antes !== null && (await enSuMemoria(pagina, atrasada, RUTA)) === antes;
      await desviarLecturas(servidor, pagina, atrasada, [RUTA]);
      const lecturas = [];
      const inicio = Date.now();
      let recargo = false;
      pagina.on("framenavigated", (marco) => void (recargo ||= marco === pagina.mainFrame()));
      pagina.on("response", async (r) => {
        if (!recargo || r.request().method() !== "GET" || new URL(r.url()).pathname !== RUTA) return;
        const lectura = { ms: Date.now() - inicio, estado: r.status(), espera_version: "x-carta-version" in r.request().headers(), platillos: null };
        lecturas.push(lectura);
        if (lectura.estado === 200) lectura.platillos = (await r.json()).mi_orden?.items.length ?? 0;
      });
      await pagina.goto(`${origen}/m/${mesa.codigo}/menu`);
      await pagina.getByRole("button", { name: /^Mi orden/ }).click();
      const hoja = pagina.getByRole("dialog");
      const cuando = (visible) => visible.then(() => Date.now() - inicio, () => null);
      const [boton, completa] = await Promise.all([
        cuando(hoja.getByRole("button", { name: /^Confirmar mi orden/ }).waitFor({ timeout: PLAZO_MS })),
        cuando(Promise.all(platillos.map((p) => hoja.getByRole("group", { name: `Cantidad de ${p.nombre}`, exact: true }).waitFor({ timeout: PLAZO_MS })))),
      ]);
      const fila = { codigo, copia: Boolean(arbol), atrasoMs, vuelta, iba_atrasada: ibaAtrasada, boton_ms: boton, completa_ms: completa, primera: lecturas.find((l) => l.estado === 200)?.platillos ?? null, lecturas };
      appendFileSync(SALIDA, `${JSON.stringify(fila)}\n`);
      decir(`${codigo}, ${atrasoMs} ms, vuelta ${vuelta}, iba atrasada ${ibaAtrasada}: «Confirmar» ${boton} ms, completa ${completa} ms · ${lecturas.map((l) => `${l.ms}: ${l.estado}${l.platillos === null ? "" : ` con ${l.platillos}`}`).join(", ")}`);
      await contexto.close();
    }
    await atrasada.detener();
  }
} finally {
  await navegador.close();
  await servidor.detener();
}
