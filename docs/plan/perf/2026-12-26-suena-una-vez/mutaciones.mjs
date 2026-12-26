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
const PENDIENTE = "      if ((tReleer || tSondeo) && reintentoEn >= noAntesDe) return;\n";
const CUENTA = "      fallosLectura = Math.max(fallosLectura, 1);\n";
const ESPERA = "      anotarEspera(reintentarEnS);\n";
const SALIDA = "      if (parado || oculto() || lectura) return;\n      // Aunque ya haya";

/** Las que pide la tarea van primero; las demás son las reglas que se añadieron al hacerla. */
const MUTACIONES = [
  ["se guarda sólo la última lectura", PISO, RECORDAR, "vistos.current = recordar(null, [...c.datos.comandas, ...c.datos.llamadas]);"],
  ["la pantalla no le dice al canal que su lectura falló", PISO, "    else if (r.tipo === 'fallo') canalRef.current?.fallida(r.reintentarEnS);\n", ""],
  ["la que falló se reintenta sin retroceso", CANAL, "      fallosLectura += 1;\n", "      fallosLectura = 1;\n"],
  ["la que hizo la pantalla se reintenta en el acto", CANAL, "      else releerLuego(null, true);", "      else pedirLectura(null, undefined, true);"],
  ["la que hizo la pantalla se reintenta antes del `Retry-After`", CANAL, ESPERA, ""],
  ["la pantalla no le dice al canal cuánto le pidieron esperar", PISO, "canalRef.current?.fallida(r.reintentarEnS)", "canalRef.current?.fallida(null)"],
  ["lo que sonó no se olvida al cambiar de persona ni de restaurante", PISO, "  const vistos = useRef<Set<string> | null>(null);", "  const vistos = useRef(DE_TODOS).current;", ["export function usePiso(", "const DE_TODOS: { current: Set<string> | null } = { current: null };\nexport function usePiso("]],
  ["se recuerda la mesa y no la comanda", PISO, "previos ? porAtender.filter((x) => !previos.has(x.id)) : [];", "previos ? porAtender.filter((x) => !previos.has(x.mesa_id)) : [];", [RECORDAR, "vistos.current = recordar(previos, [...c.datos.comandas, ...c.datos.llamadas].map((x) => ({ id: x.mesa_id })));"]],
  ["sin tope", PISO, "    if (sobran-- <= 0) break;\n", "    if (sobran-- <= 1e9) break;\n"],
  ...[3, 499, 501].map((tope) => [`el tope es ${tope} y no 500`, PISO, "TOPE_RECORDADAS = 500;", `TOPE_RECORDADAS = ${tope};`]),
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
  ["la que hizo la pantalla cuenta con una lectura del canal en curso", CANAL, SALIDA, SALIDA.replace(" || lectura", "")],
  ["la que hizo la pantalla deja un temporizador con la página oculta", CANAL, SALIDA, SALIDA.replace(" || oculto()", "")],
  ["la que hizo la pantalla deja un temporizador con el canal detenido", CANAL, SALIDA, SALIDA.replace("parado || ", "")],
  ["la que hizo la pantalla no cuenta como fallo", CANAL, CUENTA, ""],
  ["la que hizo la pantalla no cuenta como fallo si ya había quien leyera", CANAL, CUENTA, "", [PENDIENTE, PENDIENTE + CUENTA]],
  ["ni se anota lo que pidió el servidor", CANAL, ESPERA, "", [PENDIENTE, `      const pedida = ahora() + (reintentarEnS ?? 0) * 1000;\n${PENDIENTE.replace("noAntesDe", "pedida")}${ESPERA}`]],
  ["la que hizo la pantalla no se reintenta en modo degradado", CANAL, "      else if (degradado) reintentarSondeando();\n", ""],
  ["al aplazar el reintento se pierde la versión que esperaba", CANAL, "releerLuego(alReleer.anunciado, alReleer.deVuelta, faltaLoPedido());", "releerLuego(null, true, faltaLoPedido());"],
  ["al aplazar el reintento se cuenta otra vez el retroceso entero", CANAL, "releerLuego(alReleer.anunciado, alReleer.deVuelta, faltaLoPedido());", "releerLuego(alReleer.anunciado, alReleer.deVuelta);"],
  ["y al aplazar el sondeo", CANAL, "programarSondeo(faltaLoPedido());", "programarSondeo();"],
  ["el reintento de la pantalla acepta algo más viejo que lo que se ve", CANAL, "      else releerLuego(null, true);", "      else releerLuego(null);"],
  ["el reintento de la pantalla pide lo anunciado y no lo que se ve", CANAL, "      else releerLuego(null, true);", "      else releerLuego(ultimaAnunciada);"],
  ["al aplazarlo deja de decir qué versión se ve", CANAL, "releerLuego(alReleer.anunciado, alReleer.deVuelta, faltaLoPedido());", "releerLuego(alReleer.anunciado, false, faltaLoPedido());"],
  ["no se anota a qué hora sale el reintento", CANAL, "    reintentoEn = ahora() + ms;\n    tReleer", "    tReleer"],
  ["ni a qué hora sale el sondeo", CANAL, "    reintentoEn = ahora() + ms;\n    tSondeo", "    tSondeo"],
  ["preguntando, la que falla fuera del sondeo no se reintenta", CANAL, "      if (degradado) reintentarSondeando();\n      else releerLuego(", "      if (!degradado) releerLuego("],
  ["preguntando, su `Retry-After` no mueve el sondeo", CANAL, "      if (degradado) reintentarSondeando();\n      else releerLuego(", "      if (degradado) {\n        if (!tSondeo) programarSondeo();\n      } else releerLuego("],
  ["preguntando, cada fallo vuelve a contar el sondeo entero", CANAL, "    else if (reintentoEn < noAntesDe) programarSondeo(", "    else programarSondeo("],
  ["preguntando, un fallo cuenta dos veces", CANAL, "      if (degradado) reintentarSondeando();\n      else releerLuego(", "      if (degradado) fallosLectura += 1;\n      if (degradado) reintentarSondeando();\n      else releerLuego("],
  ["preguntando, el sondeo de antes se queda y hay dos", CANAL, "  function programarSondeo(enMs?: number) {\n    clearTimeout(tSondeo);\n", "  function programarSondeo(enMs?: number) {\n"],
  ["con la cuenta pagada, el reintento sale aunque otra ya contestara", CANAL, "      if (op.intervaloDegradado() === null && fallosLectura === 0) return; // era", "      // era"],
  ["un reintento que ya no está pendiente cuenta como pendiente", CANAL, PENDIENTE, "      if (reintentoEn > ahora() && reintentoEn >= noAntesDe) return;\n"],
  ["aplazarlo reinicia el retroceso", CANAL, CUENTA, "      fallosLectura = 1;\n"],
  ["aplazarlo infla el retroceso", CANAL, CUENTA, "      fallosLectura += 1;\n"],
  ["la que hizo la pantalla quita la repetición aunque nadie pidiera esperar", CANAL, ESPERA, `${ESPERA}      olvidarRepeticion();\n`],
  ["la repetición pendiente se salta el `Retry-After`", CANAL, "    olvidarRepeticion(); // saldría antes de lo pedido; el reintento vuelve a comparar\n", ""],
  ["pedir menos acorta lo que ya se había pedido", CANAL, "noAntesDe = Math.max(noAntesDe, ahora() + segundos * 1000);", "noAntesDe = ahora() + segundos * 1000;"],
  ["un fallo que no pide esperar olvida lo pedido", CANAL, "    if (!segundos) return;\n", "    if (!segundos) {\n      noAntesDe = Number.NEGATIVE_INFINITY;\n      return;\n    }\n"],
  ["lo pedido sigue valiendo después de una lectura buena", CANAL, "      noAntesDe = Number.NEGATIVE_INFINITY;\n", ""],
  ["sin tope si el reloj retrocedió", CANAL, "Math.min(Math.max(noAntesDe - ahora(), 0), RETROCESO_LECTURA_MAX_MS)", "Math.max(noAntesDe - ahora(), 0)"],
  ["la que quedó fallida espera el retroceso entero y no lo que falta", CANAL, "releerLuego(ultimaAnunciada, false, falta);", "releerLuego(ultimaAnunciada);"],
  ["la lectura de respaldo se salta el `Retry-After` de la pantalla", CANAL, "      armarRespaldo(); // el que estaba por salir contaba desde la lectura anterior\n", ""],
  ["un latido con otra versión se salta el `Retry-After`", CANAL, "    if (ahora() >= noAntesDe) {\n", "    {\n"],
  ["un latido con otra versión espera el retroceso propio (60 s sin una comanda)", CANAL, "    if (ahora() >= noAntesDe) {\n", "    if (ahora() >= noAntesDe && fallosLectura === 0) {\n"],
  ["un latido con la versión de siempre adelanta el reintento", CANAL, "      anunciar(m.etag, false, true);\n", "      anunciar(m.etag, fallosLectura > 0, true);\n"],
  ["el que llega con una lectura en curso adelanta el reintento", CANAL, "      if (siguiente?.porLatido) {\n", "      if (siguiente?.porLatido && azar() > 2) {\n"],
  ["el que llega con una lectura en curso se pierde aunque ésa conteste", CANAL, "      siguiente.porLatido &&= porLatido;\n", "      if (porLatido && despues === undefined) siguiente = null;\n"],
  ["un `cambio` que llega después de un latido espera al reintento", CANAL, "      siguiente.porLatido &&= porLatido;\n", ""],
  ["un latido detrás de un `cambio` lo manda al reintento", CANAL, "      siguiente.porLatido &&= porLatido;\n", "      siguiente.porLatido = porLatido;\n"],
  ["volver la red con una lectura en curso que falla espera al reintento", CANAL, "      siguiente.porLatido &&= porLatido;\n", "      siguiente.porLatido &&= porLatido || anunciado === null;\n"],
  ["un latido con el reintento en curso espera a la repetición", CANAL, "    if (ahora() >= noAntesDe) {\n", "    if (ahora() >= noAntesDe && !(lectura && fallosLectura > 0)) {\n"],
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
