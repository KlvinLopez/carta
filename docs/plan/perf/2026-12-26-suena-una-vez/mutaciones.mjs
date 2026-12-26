#!/usr/bin/env node
// Rompe las reglas de T-4.95 de una forma cada vez, en copias del frontend, y anota cuántas pruebas lo notan.
//
//   node docs/plan/perf/2026-12-26-suena-una-vez/mutaciones.mjs > …/salidas/mutaciones.tsv   (≈ 2 min)
//
// Cada mutación es un cambio de texto que aparece una sola vez. Sale con 1 si alguna no la nota nadie, si su texto ya no
// está o si las pruebas no pasan sin romper nada. No toca el árbol: trabaja en copias, que borra al terminar.
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const FRENTE = resolve(import.meta.dirname, "../../../../frontend");
const CANAL = "src/compartido/eventos/canal.ts";
const PISO = "src/personal/usePiso.ts";
const PRUEBAS = ["src/compartido/eventos/canal.test.ts", "src/compartido/eventos/dos-workers.test.tsx", "src/compartido/eventos/aviso-de-fallo.test.tsx", "src/admin/pedidos/suena-una-vez.test.tsx"];
const COPIAS = 3;

const RECORDAR = "vistos.current = recordar(previos, [...c.datos.comandas, ...c.datos.llamadas]);";
const PENDIENTE = "      if ((tReleer || tSondeo) && reintentoEn >= ahora() + pedida) return;\n";

/** Las que pide la tarea van primero; las demás son las reglas que se añadieron al hacerla. */
const MUTACIONES = [
  ["se guarda sólo la última lectura", PISO, RECORDAR, "vistos.current = recordar(null, [...c.datos.comandas, ...c.datos.llamadas]);"],
  ["la pantalla no le dice al canal que su lectura falló", PISO, "    else if (r.tipo === 'fallo') canalRef.current?.fallida(r.reintentarEnS);\n", ""],
  ["la que falló se reintenta sin retroceso", CANAL, "      fallosLectura += 1;\n", "      fallosLectura = 1;\n"],
  ["la que hizo la pantalla se reintenta en el acto", CANAL, "      else releerLuego(null, true);", "      else pedirLectura(null, undefined, true);"],
  ["la que hizo la pantalla se reintenta antes del `Retry-After`", CANAL, "      esperaPedidaMs = pedida;\n", ""],
  ["la pantalla no le dice al canal cuánto le pidieron esperar", PISO, "canalRef.current?.fallida(r.reintentarEnS)", "canalRef.current?.fallida(null)"],
  ["lo que sonó no se olvida al cambiar de persona ni de restaurante", PISO, "  const vistos = useRef<Set<string> | null>(null);", "  const vistos = useRef(DE_TODOS).current;", ["export function usePiso(", "const DE_TODOS: { current: Set<string> | null } = { current: null };\nexport function usePiso("]],
  ["se recuerda la mesa y no la comanda", PISO, "previos ? porAtender.filter((x) => !previos.has(x.id)) : [];", "previos ? porAtender.filter((x) => !previos.has(x.mesa_id)) : [];", [RECORDAR, "vistos.current = recordar(previos, [...c.datos.comandas, ...c.datos.llamadas].map((x) => ({ id: x.mesa_id })));"]],
  ["sin tope", PISO, "    if (sobran-- <= 0) break;\n", "    if (sobran-- <= 1e9) break;\n"],
  ["el tope olvida lo que está en pantalla", PISO, "Math.max(TOPE_RECORDADAS, ahora.length)", "TOPE_RECORDADAS"],
  ["el tope olvida la que llegó primero, aunque se acabe de ver", PISO, "    todos.delete(id);\n    todos.add(id);\n", "    todos.add(id);\n"],
  ["las llamadas no se recuerdan", PISO, RECORDAR, "vistos.current = recordar(previos, c.datos.comandas);"],
  ["las comandas no se recuerdan", PISO, RECORDAR, "vistos.current = recordar(previos, c.datos.llamadas);"],
  ["una comanda ya atendida no se recuerda", PISO, RECORDAR, "vistos.current = recordar(previos, porAtender);"],
  ["la primera lectura suena", PISO, "previos ? porAtender.filter((x) => !previos.has(x.id)) : [];", "porAtender.filter((x) => !previos?.has(x.id));"],
  ["no suena nada", PISO, "            a.sonar();\n", ""],
  ["no se resalta nada", PISO, "            resaltar(nuevos.flatMap((x) => [x.id, x.mesa_id]));\n", ""],
  ["se resalta otra vez lo que ya sonó", PISO, "resaltar(nuevos.flatMap(", "resaltar(porAtender.flatMap("],
  ["la comanda suena antes de estar atendida y también después", PISO, "c.datos.comandas.filter((x) => x.estado === 'abierta')", "c.datos.comandas"],
  ["cada toque adelanta o atrasa el reintento pendiente", CANAL, PENDIENTE, ""],
  ["con un reintento pendiente se ignora el `Retry-After`", CANAL, PENDIENTE, "      if (tReleer || tSondeo) return;\n"],
  ["la que hizo la pantalla cuenta con una lectura del canal en curso", CANAL, "      if (parado || oculto() || lectura) return;\n      const pedida", "      if (parado || oculto()) return;\n      const pedida"],
  ["la que hizo la pantalla deja un temporizador con la página oculta", CANAL, "      if (parado || oculto() || lectura) return;\n      const pedida", "      if (parado || lectura) return;\n      const pedida"],
  ["la que hizo la pantalla deja un temporizador con el canal detenido", CANAL, "      if (parado || oculto() || lectura) return;\n      const pedida", "      if (oculto() || lectura) return;\n      const pedida"],
  ["la que hizo la pantalla no cuenta como fallo", CANAL, "      fallosLectura = Math.max(fallosLectura, 1);\n", ""],
  ["la que hizo la pantalla no se reintenta en modo degradado", CANAL, "      if (degradado) programarSondeo();\n      else if (tReleer)", "      if (tReleer)"],
  ["al aplazar el reintento se pierde la versión que esperaba", CANAL, "      else if (tReleer) releerLuego(alReleer.anunciado, alReleer.deVuelta);\n", ""],
  ["el reintento de la pantalla acepta algo más viejo que lo que se ve", CANAL, "      else releerLuego(null, true);", "      else releerLuego(null);"],
  ["la repetición pendiente se salta el `Retry-After` de la pantalla", CANAL, "      if (pedida > 0) olvidarRepeticion();\n", ""],
  ["la repetición pendiente se salta el `Retry-After` del canal", CANAL, "      if (esperaPedidaMs > 0) olvidarRepeticion(); // saldría antes de lo pedido; el reintento vuelve a comparar\n", ""],
  ["la lectura de respaldo se salta el `Retry-After` de la pantalla", CANAL, "      armarRespaldo(); // el que estaba por salir contaba desde la lectura anterior\n", ""],
  ["un latido con otra versión adelanta el reintento", CANAL, "    if (fallosLectura === 0 || lectura) {\n", "    {\n"],
  ["el que llega con una lectura en curso adelanta el reintento", CANAL, "      if (siguiente?.porLatido) {\n", "      if (siguiente?.porLatido && azar() > 2) {\n"],
  ["el que llega con una lectura en curso se pierde aunque ésa conteste", CANAL, "      siguiente.porLatido &&= porLatido;\n", "      if (porLatido && despues === undefined) siguiente = null;\n"],
  ["un `cambio` que llega después de un latido espera al reintento", CANAL, "      siguiente.porLatido &&= porLatido;\n", ""],
  ["el reintento no espera lo último que dijo el latido", CANAL, "    if (!mismaVersion(m.etag, etag)) alReleer.anunciado = m.etag;\n", ""],
  ["ni el que falló con el latido en camino", CANAL, "        anunciado = siguiente.anunciado;\n", ""],
  ["un latido con la versión de siempre borra la que se esperaba", CANAL, "    if (!mismaVersion(m.etag, etag)) alReleer.anunciado = m.etag;\n", "    alReleer.anunciado = mismaVersion(m.etag, etag) ? null : m.etag;\n"],
  ["(a) `releerLoQueFallo` lee aunque se esté preguntando", CANAL, "if (fallosLectura === 0 || degradado || parado", "if (fallosLectura === 0 || parado"],
  ["(b) la relectura inmediata no dice qué versión espera", CANAL, "    else pedirLectura(ultimaAnunciada);", "    else pedirLectura();"],
  ["(c) la línea nueva hereda que la de antes había hablado", CANAL, "    nativa = false;\n    hablo = false;\n", "    nativa = false;\n"],
];

const raiz = mkdtempSync(join(tmpdir(), "carta-mutaciones-"));
process.on("exit", () => rmSync(raiz, { recursive: true, force: true }));
const preparar = (i) => {
  const copia = join(raiz, String(i));
  cpSync(FRENTE, copia, { recursive: true, filter: (de) => !/\/(node_modules|dist)$/.test(de) });
  symlinkSync(join(FRENTE, "node_modules"), join(copia, "node_modules"));
  return copia;
};

/** Los nombres de las pruebas que fallan, o `null` si vitest no llegó a correrlas todas. */
const correr = (copia) =>
  new Promise((listo) => {
    const salida = join(copia, "resultado.json");
    rmSync(salida, { force: true });
    const vitest = spawn("npx", ["vitest", "run", ...PRUEBAS, "--reporter=json", `--outputFile=${salida}`], { cwd: copia, stdio: "ignore" });
    vitest.on("close", () => {
      try {
        const r = JSON.parse(readFileSync(salida, "utf8"));
        const casos = r.testResults.flatMap((a) => a.assertionResults);
        listo({ total: casos.length, rojas: casos.filter((c) => c.status === "failed").map((c) => c.title) });
      } catch {
        listo({ total: 0, rojas: [] });
      }
    });
  });

const copias = Array.from({ length: COPIAS }, (_, i) => preparar(i));
const sana = await correr(copias[0]);
if (sana.total === 0 || sana.rojas.length > 0) {
  console.error(`Sin romper nada fallan ${sana.rojas.length} de ${sana.total}.`);
  process.exit(1);
}

const filas = [];
let siguiente = 0;
let mal = 0;
await Promise.all(
  copias.map(async (copia) => {
    while (siguiente < MUTACIONES.length) {
      const i = siguiente++;
      const [nombre, archivo, de, a, otro] = MUTACIONES[i]; // `otro`: un segundo cambio que el primero necesita
      const ruta = join(copia, archivo);
      const original = readFileSync(ruta, "utf8");
      if (original.split(de).length !== 2) {
        filas[i] = [nombre, "su texto ya no está", ""];
        mal += 1;
        continue;
      }
      const roto = original.replace(de, () => a);
      writeFileSync(ruta, otro ? roto.replace(otro[0], () => otro[1]) : roto);
      const { total, rojas } = await correr(copia);
      writeFileSync(ruta, original);
      // Una copia rota (no compila, no carga) no es una prueba que lo note.
      const vale = total === sana.total && rojas.length > 0;
      if (!vale) mal += 1;
      filas[i] = [nombre, total === sana.total ? rojas.length : `no corrieron todas (${total} de ${sana.total})`, rojas[0] ?? ""];
    }
  }),
);
console.log(["mutación", "pruebas en rojo", "la primera"].join("\t"));
for (const fila of filas) console.log(fila.join("\t"));
if (mal > 0) {
  console.error(`${mal} mutación(es) sin quien las note.`);
  process.exitCode = 1;
}
