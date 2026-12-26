#!/usr/bin/env node
// Rompe la regla de T-4.89 de una forma cada vez, en copias del frontend, y anota cuántas pruebas lo notan.
//
//   node docs/plan/perf/2026-12-25-linea-callada/mutaciones.mjs > …/salidas/mutaciones.tsv   (≈ 1 min)
//
// Cada mutación es un cambio de texto que aparece una sola vez. Sale con 1 si alguna no la nota nadie, si su texto ya no
// está o si las pruebas no pasan sin romper nada. No toca el árbol: trabaja en copias, que borra al terminar.
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const FRENTE = resolve(import.meta.dirname, "../../../../frontend");
const CANAL = "src/compartido/eventos/canal.ts";
const PANEL = "src/admin/pedidos/servicio.ts";
const PRUEBAS = ["src/compartido/eventos/canal.test.ts", "src/compartido/eventos/muchos-telefonos.test.ts", "src/compartido/eventos/aviso-de-fallo.test.tsx", "src/admin/pedidos/admin-pedidos.test.tsx"];
const COPIAS = 3;

const ESCUCHAR = "      escuchar(f); // aunque no se entienda: la línea vive\n";
const salvo = (condicion) => [ESCUCHAR, `      if (${condicion}) escuchar(f);\n`];
const dato = "String((e as MessageEvent).data)";

/** Las que pide la tarea van primero; las demás son las reglas que se añadieron al hacerla. */
const MUTACIONES = [
  ["el `hola` no reinicia el plazo", CANAL, ...salvo("nombre !== 'hola'")],
  ["el `cambio` no reinicia el plazo", CANAL, ...salvo("nombre !== 'cambio'")],
  ["el latido con versión no reinicia el plazo", CANAL, ...salvo(`!(nombre === 'latido' && ${dato}.includes('"etag":"'))`)],
  ["el latido sin versión no reinicia el plazo", CANAL, ...salvo(`!(nombre === 'latido' && ${dato}.includes('"etag":null'))`)],
  ["un mensaje que no se entiende no reinicia el plazo", CANAL, ...salvo("leerMensaje(nombre, (e as MessageEvent).data)")],
  ["el plazo no corre desde que se abre la línea", CANAL, "    escuchar(f);\n    armarPlazoHola(f);\n  }\n", "    armarPlazoHola(f);\n  }\n"],
  ["el plazo no empieza otra vez cuando el navegador la reconecta", CANAL, "      escuchar(f);\n      armarPlazoHola(f);\n      return;", "      armarPlazoHola(f);\n      return;"],
  ["el plazo cuenta con la página oculta", CANAL, "    clearTimeout(tPlazo);\n    clearTimeout(tSilencio);\n", "    clearTimeout(tPlazo);\n"],
  ["sin espera al azar", CANAL, "    if (degradado) programarReintentoLinea();\n    else recrearAlAzar();", "    if (degradado) programarReintentoLinea();\n    else recrearTrasLeer();"],
  ["la espera al azar, siempre de 5 s", CANAL, "Math.floor(azar() * ventanaMs));", "5000);"],
  ["la espera al azar no usa la ventana del servidor", CANAL, "Math.floor(azar() * ventanaMs));", "Math.floor(azar() * 5000));"],
  ["el silencio cuenta como línea sana", CANAL, "hablo && !desconfiada ? 1 : fallosLinea + 1", "0"],
  ["el `hola` la da por buena", CANAL, "      if (m.evento !== 'hola') darPorBuena();", "      darPorBuena();"],
  ["nada la vuelve a dar por buena", CANAL, "      if (m.evento !== 'hola') darPorBuena();\n", ""],
  ["la que viene de un silencio apaga el sondeo con el `hola`", CANAL, "if (degradado && !desconfiada) dejarDeSondear();", "if (degradado) dejarDeSondear();"],
  ["darla por buena borra la cuenta aunque no viniera de un silencio", CANAL, "    if (!desconfiada) return;\n", ""],
  ["al volver sigue sin ser de fiar", CANAL, "    fallosLinea = 0;\n    desconfiada = false;\n    // Durmió", "    fallosLinea = 0;\n    // Durmió"],
  ["la línea de quien durmió con la página a la vista se da por viva", CANAL, "    if (ahora() - ultimaVozEn >= PLAZO_SILENCIO_MS) cerrarLinea();\n", ""],
  ["la que reconectó el navegador sin `hola` cuenta como corte de línea sana", CANAL, "      if (nativa) alCallarLinea();\n      else alFallarLinea(f);", "      alFallarLinea(f);"],
  ["en modo degradado, la callada no deja su reintento", CANAL, "    if (degradado) programarReintentoLinea();\n    else recrearAlAzar();", "    if (!degradado) recrearAlAzar();"],
  ["un reloj que retrocede retrasa la vuelta", CANAL, "pasado < 0 ? 0 : ESPERA_MINIMA_VUELTA_MS - pasado", "ESPERA_MINIMA_VUELTA_MS - pasado"],
  ["al dejar de preguntar, nadie relee lo que falló", CANAL, "      releerLoQueFallo();\n", ""],
  ["relee lo que falló aunque el mensaje ya haya pedido leer", CANAL, "degradado || parado || lectura || tReleer) return;", "degradado || parado || tReleer) return;"],
  ["un latido adelanta el reintento de una lectura que falló", CANAL, "degradado || parado || lectura || tReleer) return;", "degradado || parado || lectura) return;"],
  ["un silencio se suma a los fallos de antes de una línea sana", CANAL, "hablo && !desconfiada ? 1 : fallosLinea + 1", "fallosLinea + 1"],
  ["la que sólo saludó y calló cuenta como sana", CANAL, "      if (nombre !== 'hola') hablo = true;\n", "      hablo = true;\n"],
  ["cuando el navegador la reconecta se olvida que ya había hablado", CANAL, "    holaEn = ahora();\n    nativa = false;\n", "    holaEn = ahora();\n    if (nativa) hablo = false;\n    nativa = false;\n"],
  ["si había hablado se decide con el reloj del teléfono", CANAL, "hablo && !desconfiada ? 1", "holaEn0 !== null && ultimaVozEn > holaEn0 && !desconfiada ? 1", ["  function alCallarLinea() {\n", "  function alCallarLinea() {\n    const holaEn0 = holaEn;\n"]],
  ["el primer latido se salta lo que el servidor pidió esperar", CANAL, "    if (esperaPedidaMs > 0) releerLuego(ultimaAnunciada);\n    else pedirLectura(ultimaAnunciada);", "    pedirLectura(ultimaAnunciada);"],
  ["la relectura no dice qué versión espera", CANAL, "    if (esperaPedidaMs > 0) releerLuego(ultimaAnunciada);", "    if (esperaPedidaMs > 0) releerLuego(null);"],
  ["con la cuenta pagada se pregunta sin fin", CANAL, "if (base === null && fallosLectura === 0) return;", ""],
  ["con la cuenta pagada, un fallo no se reintenta", CANAL, "if (base === null && fallosLectura === 0) return;", "if (base === null) return;"],
  ["la que dice algo que no se entiende y calla no pasa del primer fallo", CANAL, "hablo && !desconfiada ? 1", "hablo ? 1"],
  ["la nueva que habla sigue sin ser de fiar", CANAL, "    if (!desconfiada) return;\n    desconfiada = false;\n", "    if (!desconfiada) return;\n"],
  ["una línea sana que se corta no pone la cuenta en cero", CANAL, "fallosLinea = sana ? 0 : fallosLinea + 1;", "fallosLinea += 1;"],
  ["al volver, la línea se cambia a los 20 s de silencio", CANAL, "ahora() - ultimaVozEn >= PLAZO_SILENCIO_MS", "ahora() - ultimaVozEn >= PLAZO_SILENCIO_MS / 2"],
  ["al volver, la línea se conserva hasta los 80 s de silencio", CANAL, "ahora() - ultimaVozEn >= PLAZO_SILENCIO_MS", "ahora() - ultimaVozEn >= PLAZO_SILENCIO_MS * 2"],
  ["el plazo cambia sin que cambie el latido", CANAL, "PLAZO_SILENCIO_MS = 40_000", "PLAZO_SILENCIO_MS = 39_000"],
  ["el latido cambia en el contrato sin que cambie el plazo", "src/mocks/openapi.json", '"x-tras-silencio-s": 25', '"x-tras-silencio-s": 30'],
  ["el servidor simulado late a otro ritmo", "src/mocks/lineaSimulada.ts", "LATIDO_MS = 25_000", "LATIDO_MS = 24_000"],
  ["la lectura vencida del panel sigue viva en la red", "src/compartido/plazo.ts", "Inténtalo de nuevo.'));\n      cortar();\n", "Inténtalo de nuevo.'));\n"],
  ["las mesas y las comandas del panel, sin plazo", PANEL, "await conPlazo((corte) => api.leerConVersion(ruta, { etag, signal: corte, esperada }), signal)", "await api.leerConVersion(ruta, { etag, signal, esperada })"],
  ["el detalle de la mesa del panel, sin plazo", PANEL, "conPlazo((corte) => dato('GET', `${base}/mesas-vivo/${id(mesaId)}`, esMesaDetalleOp, undefined, corte), signal)", "dato('GET', `${base}/mesas-vivo/${id(mesaId)}`, esMesaDetalleOp, undefined, signal)"],
  ["el plazo del panel no atiende a quien corta la lectura", PANEL, "signal: corte, esperada }), signal);", "signal: corte, esperada }));"],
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
