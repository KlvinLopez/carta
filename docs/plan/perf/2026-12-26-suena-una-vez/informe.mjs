#!/usr/bin/env node
// Escribe `../2026-12-26-suena-una-vez.md` con lo que dejaron las corridas en `salidas/`: ninguna cifra a mano.
//
//   node docs/plan/perf/2026-12-26-suena-una-vez/informe.mjs
import fs from "node:fs";
import path from "node:path";

const AQUI = import.meta.dirname;
const RAIZ = path.resolve(AQUI, "../../../..");
const salida = (nombre) => fs.readFileSync(path.join(AQUI, "salidas", nombre), "utf8");
const filas = (nombre) => salida(nombre).trim().split("\n").map((l) => JSON.parse(l));
const n = (x) => x.toLocaleString("en-US", { maximumFractionDigits: 1 });
const ms = (x) => (x === null || x === undefined ? "—" : `${n(x)} ms`);
const tabla = (cabeza, renglones) => [`| ${cabeza.join(" | ")} |`, `|${cabeza.map(() => "---").join("|")}|`, ...renglones.map((f) => `| ${f.join(" | ")} |`)].join("\n");
const exigir = (bien, que) => {
  if (!bien) throw new Error(que);
};
/** Un número de una constante del código, para que el informe no la repita a mano. */
const constante = (archivo, patron) => {
  const m = patron.exec(fs.readFileSync(path.join(RAIZ, archivo), "utf8"));
  exigir(m, `No está ${patron} en ${archivo}.`);
  return Number(m[1].replaceAll("_", ""));
};
const mediana = (xs) => {
  const o = [...xs].sort((a, b) => a - b);
  return o.length % 2 ? o[(o.length - 1) / 2] : (o[o.length / 2 - 1] + o[o.length / 2]) / 2;
};

const CANAL = "frontend/src/compartido/eventos/canal.ts";
const PISO = "frontend/src/personal/usePiso.ts";
const TOPE = constante(PISO, /TOPE_RECORDADAS = ([\d_]+)/);
const REPETIR = constante(CANAL, /REPETIR_LECTURA_MS = ([\d_]+)/);
const PUERTA = constante("app/services/sesion.py", /PUERTA_VERSION_S\b[^=]*= ([\d.]+)/) * 1000;

// ---- Las pruebas que se citan: si una cambia de nombre, el informe no sale. ----
const SUENA = "frontend/src/admin/pedidos/suena-una-vez.test.tsx";
const FALLO = "frontend/src/compartido/eventos/aviso-de-fallo.test.tsx";
const prueba = (archivo, nombre) => {
  exigir(fs.readFileSync(path.join(RAIZ, archivo), "utf8").includes(`'${nombre}'`), `Ya no existe la prueba «${nombre}» en ${archivo}.`);
  return `«${nombre}»`;
};

// ---- La desaparición ----
const simulada = filas("dos-workers-ahora.jsonl").filter((f) => f.medida);
const conVariante = filas("dos-workers-variante.jsonl").filter((f) => f.medida);
const CORRIDAS = simulada[0].corridas;
exigir([...simulada, ...conVariante].every((f) => f.corridas === CORRIDAS && f.sinVolver === 0 && f.masDeUnSonido === 0), "Alguna corrida no volvió, sonó de más o tiene otro número de vueltas.");
exigir(conVariante.every((f) => f.desaparece === 0), "Con la variante también desaparece: el texto dice que no.");
const par = (lista, f) => lista.find((x) => x.disparo === f.disparo && x.atrasoMs === f.atrasoMs);
const [RED, PROPIA] = ["vuelve la red", "una acción propia"];
const deLaRed = simulada.filter((f) => f.disparo === RED);
exigir(deLaRed.every((f) => JSON.stringify({ ...par(simulada, { ...f, disparo: PROPIA }), disparo: RED }) === JSON.stringify(f)), "Los dos disparos ya no dan lo mismo: la tabla sólo enseña uno.");
const sinEfecto = Math.max(...deLaRed.filter((f) => f.desaparece === 0).map((f) => f.atrasoMs));
const conEfecto = Math.min(...deLaRed.filter((f) => f.desaparece > 0).map((f) => f.atrasoMs));

const navegador = filas("navegador.jsonl");
exigir(navegador.every((f) => f.ibaAtrasada), "En una vuelta el otro worker no iba atrasado.");
const grupos = [...new Set(navegador.map((f) => [f.etiqueta, f.atrasoMs, f.disparo].join("|")))].map((g) => {
  const [etiqueta, atraso, disparo] = g.split("|");
  const suyas = navegador.filter((f) => f.etiqueta === etiqueta && f.atrasoMs === Number(atraso) && f.disparo === disparo);
  const idas = suyas.filter((f) => f.volvio !== undefined);
  exigir(suyas.every((f) => (f.seFue === undefined) === (f.volvio === undefined)), `Una comanda se fue y no volvió: ${g}.`);
  return { etiqueta, atraso: Number(atraso), disparo, vueltas: suyas.length, idas: idas.length, ausente: idas.map((f) => f.volvio - f.seFue), vio: suyas.map((f) => f.vio), seFue: idas.map((f) => f.seFue), volvio: idas.map((f) => f.volvio), tonos: [...new Set(suyas.map((f) => f.tonos))].sort() };
});
const NOMBRE = { antes: "`master`, `2ff184b`", ahora: "Ahora", variante: "Con la variante" };
const enNavegador = (etiqueta) => grupos.filter((g) => g.etiqueta === etiqueta);
exigir(enNavegador("ahora").every((g) => g.tonos.join() === "2"), "Con el código de ahora sonó más o menos de una vez.");
exigir(enNavegador("antes").every((g) => g.idas === 0 || g.tonos.includes(4)), "Con el código de antes no volvió a sonar: el control no vale.");
exigir(enNavegador("variante").every((g) => g.idas === 0 && g.tonos.join() === "2"), "Con la variante desaparece o suena de más en el navegador.");
const renglonNav = (g) => [NOMBRE[g.etiqueta], ms(g.atraso), g.disparo, `${g.idas} de ${g.vueltas}`, g.idas ? `${ms(mediana(g.ausente))} (${n(Math.min(...g.ausente))} a ${n(Math.max(...g.ausente))})` : "—", g.tonos.join(" o ")];
const dibujo = enNavegador("ahora").find((g) => g.atraso === 1000 && g.disparo === RED);
exigir(dibujo?.idas > 0, "El dibujo necesita una vuelta en que haya desaparecido.");
/** Lo que decía la tarjeta antes, al verla, al irse y al volver: sale de la página, no se escribe a mano. */
const tarjeta = navegador.find((f) => f.dice?.length === 4).dice.map((d) => d.split(", ").slice(1).join(", ").replaceAll("\u00a0", " "));
const cuadro = (hora, lineas) => [`${n(Math.round(hora))} ms`.padEnd(37), `┌${"─".repeat(35)}┐`, ...lineas.map((l) => `│ ${l.slice(0, 33).padEnd(33)} │`), `└${"─".repeat(35)}┘`];
const cuadros = [cuadro(mediana(dibujo.vio), ["Mesa 1", tarjeta[1]]), cuadro(mediana(dibujo.seFue), ["Mesa 1", tarjeta[2]]), cuadro(mediana(dibujo.volvio), ["Mesa 1", tarjeta[3]])];
const DIBUJO = [...cuadros[0].map((_, i) => cuadros.map((c) => c[i]).join(i === 2 ? " → " : "   ").trimEnd()), `${"suena, una vez".padEnd(40)}${"no se ve la comanda".padEnd(40)}antes sonaba otra vez`].join("\n");

/** El hueco de la variante: lo que tarda en corregirse una lectura de respaldo que contestó un worker atrasado. */
const hueco = Object.fromEntries(filas("hueco-de-la-variante.jsonl").map((f) => [f.etiqueta, f]));
exigir(hueco.ahora.enLoViejoMs !== null && hueco.variante.enLoViejoMs === null, "El hueco de la variante ya no se reproduce: el texto dice que sí.");
/** Lo que se midió entre dos workers con carga natural, en el encargo de T-4.87. */
const NATURAL = constante("docs/plan/04_Fases_y_Tareas.md", /Con carga natural se midieron hasta (\d+) ms entre los dos workers/);

/** Desde que el servidor se compone hasta la primera lectura: la peor de todas las horas a las que pudo componerse. */
const esperas = filas("peor-espera.jsonl");
const espera = (etiqueta) => {
  const suyas = esperas.filter((f) => f.etiqueta === etiqueta);
  exigir(suyas.length === 2 && suyas[0].peorMs === suyas[1].peorMs, `La peor espera de «${etiqueta}» ya no es la misma en los dos casos.`);
  return suyas[0].peorMs / 1000;
};
const LATIDO = constante("frontend/src/mocks/lineaSimulada.ts", /LATIDO_MS = ([\d_]+)/) / 1000;
exigir(espera("ahora") === LATIDO && espera("antes") === LATIDO && espera("revisado") > LATIDO, "La peor espera ya no es la de un latido, o la de lo que se revisó ya no era mayor.");
const RETROCESO = constante(CANAL, /RETROCESO_LECTURA_MAX_MS = ([\d_]+)/) / 1000;

// ---- Al azar ----
const azar = (nombre) => filas(nombre).filter((f) => f.pantalla);
const [azarAhora, azarVariante] = [azar("dos-workers-ahora.jsonl"), azar("dos-workers-variante.jsonl")];
exigir(azarAhora.length === azarVariante.length && [...azarAhora, ...azarVariante].every((f) => f.atoradas === 0 && f.sonidosDeMas === 0), "Al azar, algo se quedó atorado o sonó de más.");
exigir(azarAhora.every((f, i) => azarVariante[i].pantalla === f.pantalla && azarVariante[i].retrocesos <= f.retrocesos), "Con la variante, al azar hay más retrocesos: el texto dice que no empeora.");
exigir([...azarAhora, ...azarVariante].every((f) => f.corridas === azarAhora[0].corridas), "Al azar, los renglones no tienen las mismas corridas.");
const renglonAzar = (nombre) => (f) => [nombre, f.pantalla, ms(f.atrasoMs), f.atoradas, f.sonidosDeMas, f.retrocesos, n(f.peticiones)];

// ---- Mutaciones, rojo y las otras pantallas ----
const SORDO = JSON.parse(salida("mensajes-simulados.json"));
exigir(SORDO.ilegibles === SORDO.aProposito, "Alguna prueba corría con la línea sorda.");
const mutaciones = salida("mutaciones.tsv").trim().split("\n").slice(1).map((l) => l.split("\t"));
exigir(mutaciones.every(([, cuantas]) => Number(cuantas) > 0), "Hay una mutación que nadie nota.");
const rojo = salida("pruebas-en-rojo.txt");
const enRojo = rojo.split("\n").filter((l) => l.startsWith(" × ")).length;
const enVerde = rojo.split("\n").filter((l) => l.startsWith(" ✓ ")).length;
const enRojoLaRonda = salida("pruebas-en-rojo-ronda.txt").split("\n").filter((l) => l.startsWith(" × ")).length;
const otras = filas("otras-lecturas.jsonl");
exigir(otras.every((o) => o.alPrincipio && o.trasUnaHora && o.lecturas === 0), "Una de las otras pantallas ya se arregla sola: el texto dice que no.");
const chromium = /(\d+) de (\d+) pasos ok/.exec(salida("verificar-personal-chromium.txt"));
exigir(chromium && chromium[1] === chromium[2] && /^ok — Q\./m.test(salida("verificar-personal-chromium.txt")), "El guion no salió en verde en Chromium, o le falta el paso Q.");
const webkit = /commit (\w+), trabajo (\d+)[^]*verificar-personal: (\d+) pasos, 0 saltados/.exec(salida("ci-webkit.txt"));
exigir(webkit?.[3] === chromium[2], "En WebKit no corrieron los mismos pasos.");
const guionAntes = salida("verificar-personal-antes.txt").split("\n").find((l) => / — Q\. /.test(l));
exigir(guionAntes?.startsWith("FALLO") && !guionAntes.includes("no se ejerció"), "Con el código de antes el paso Q no salió en rojo.");

const texto = `# Una comanda suena una sola vez, y el aviso de fallo se va cuando todo está sano (T-4.95)

26 de diciembre de 2026. Lo escribe \`docs/plan/perf/2026-12-26-suena-una-vez/informe.mjs\` con las corridas de \`salidas/\`: ninguna cifra a mano. Todo se midió en la máquina de la sesión, con el atraso provocado; de WebKit, sólo el guion, en la CI.

## En corto

- **Cada comanda y cada llamada suena y se resalta una vez por pantalla abierta**, aunque desaparezca y vuelva. Vale igual para el personal y para el panel del dueño.
- **Una lectura que falla fuera del canal se reintenta sola** y el aviso de fallo se va con la primera que contesta. Antes se quedaba puesto con todo ya sano.
- **La desaparición sigue**, medida: hace falta que el otro worker se entere más de ${n(sinEfecto)} ms tarde. No se quita: la variante que se probó tiene un hueco, y un atraso así no se ha visto sin provocarlo (abajo).
- **Quedan tres pantallas con el mismo defecto del aviso**: son de T-4.96 (abajo).

## Qué suena hoy, y qué prueba lo cuida

Las de \`${SUENA}\` corren dos veces: en la app del personal y en el panel. Cada una comprueba lo que calla y también algo que sí suena.

${tabla(
  ["Qué", "¿Suena?", "Prueba"],
  [
    ["Una comanda nueva, y otra de la misma mesa", "Sí, una vez cada una", prueba(SUENA, "otra comanda de la misma mesa y otra llamada de la misma mesa sí suenan")],
    ["Una llamada nueva, y otra de la misma mesa", "Sí, una vez cada una", "la misma"],
    ["La que llegó sin red", "Sí, al volver, una vez", prueba(SUENA, "la que llegó mientras no había red suena al volver, una vez")],
    ["La que llegó con el servidor caído y la línea viva", `Sí, en ${n(LATIDO)} s o menos desde que se compone`, prueba(SUENA, "las que llegan con el servidor caído suenan en 25 s o menos desde que se compone, una vez")],
    ["Una mesa sin movimiento, a su hora", "Sí, aparte de las comandas", prueba(SUENA, "una mesa sin movimiento sigue sonando a su hora, y aparte de las comandas")],
    ["Una comanda que falta en una lectura y vuelve", "**Ya no**", prueba(SUENA, "una comanda que falta en una lectura y vuelve en la siguiente no suena ni se resalta otra vez")],
    ["Una llamada que falta y vuelve", "**Ya no**", prueba(SUENA, "una llamada que falta en una lectura y vuelve en la siguiente, tampoco")],
    ["La ya atendida que un worker atrasado enseña como nueva", "**Ya no**", prueba(SUENA, "ni la que ya se atendió y un worker atrasado enseña otra vez como nueva")],
    ["Lo que ya estaba al abrir la pantalla", "No, como antes", prueba(SUENA, "lo que ya estaba al abrir la pantalla no suena, tampoco si desaparece y vuelve")],
    ["La que llega cuando otra persona ya la atendió", "No, como antes", prueba(SUENA, "la que llega cuando otra persona ya la atendió no suena, como hoy")],
  ],
)}

**Cuándo se olvida lo que sonó.** Al salir la persona, al cambiar de restaurante y al recargar: vive en la pantalla abierta, no en el teléfono. Quien entra después empieza de cero. Además hay un tope de ${n(TOPE)} comandas y llamadas [supuesto]: pasado, se olvida la que hace más que no se ve, y lo que está en pantalla no se olvida nunca. Olvidar una sólo cuesta que suene otra vez.

## La lectura que falló

Quien lee por su cuenta (tras una acción que no salió, por ejemplo) ahora se lo dice al canal, que reintenta a los 3 s y cada vez más espaciado, hasta 60 s. Si el servidor pide esperar (\`Retry-After\`), no se pregunta antes: ni por otro toque ni por un latido. Eso lleva un tope: si pide más de ${n(RETROCESO)} s, se reintenta cada ${n(RETROCESO)}. Otro toque que falla no vuelve a contar la espera: sólo la alarga si el servidor pide más de lo que faltaba, y justo hasta ahí. Un aviso de cambio, volver a la app o a la red y rehacer una línea caída sí leen en el acto, como antes. Lo cuidan ${prueba(FALLO, "la lectura de una acción propia falla con la línea sana: se reintenta a los 3 s y el aviso se va con la que contesta")} y otras dos del mismo archivo.

**Un latido con algo nuevo no espera a ese reintento.** La primera versión de esta tarea lo hacía esperar, como pedía el encargo. En la revisión, la maestra B midió lo que costaba: si el servidor se compone justo después de un intento fallido, la comanda que llegó durante la caída no se ve ni suena hasta el siguiente, que puede ser un minuto después. Ahora:

- con la **misma** versión que se ve, el latido no lee: el aviso de fallo se quita con el reintento, a su hora;
- con **otra**, lee aunque falte para el reintento, y sólo espera lo que pidió el servidor.

${tabla(
  ["Código", "Peor espera desde que el servidor se compone", "Lecturas en 10 minutos de caída (seis comandas · una)"],
  [["antes", "`master`, `2ff184b`"], ["revisado", "Lo que se revisó, `152b4b2`"], ["ahora", "Ahora"]].map(([e, nombre]) => [nombre, `${n(espera(e))} s`, esperas.filter((f) => f.etiqueta === e).map((f) => n(f.lecturasEn10Min)).join(" · ")]),
)}

Medido con la línea simulada viva y las lecturas fallando sin \`Retry-After\`; el servidor se compone en cada segundo de los ${n(esperas[0].segundos)} siguientes a seis comandas en 24 s, y de los ${n(esperas[1].segundos)} siguientes a una sola (\`peor-espera.test.ts\`). El precio es una lectura más por latido, mientras el servidor falla. **Si también se cae la línea no hay latidos:** el teléfono pregunta solo y, tras varios fallos, cada ${n(RETROCESO)} s como mucho; eso ya era así y no se tocó.

**Preguntando, también se reintenta la que no es del sondeo.** Son dos fallos que ya estaban en \`master\` y encontró la maestra B en la segunda revisión. Pasan cuando otra pestaña se queda con la línea y ésta sigue sólo preguntando:

- con la cuenta pagada, que no pregunta, si fallaba la lectura de ese momento o la de volver la red, nadie la repetía y el aviso se quedaba puesto. Ahora la repite el sondeo hasta que una contesta, y ahí se acaba;
- si a esa lectura el servidor le pedía esperar, el sondeo ya programado salía antes. Ahora espera lo que pidió.

**Quién más lee por su cuenta:**

${tabla(
  ["Pantalla", "Cómo queda"],
  [
    ["Las mesas del personal y del panel (`usePiso`)", "Arreglado aquí: es el mismo código"],
    ["La mesa del comensal (`useEntrada.releer`)", "Bien: no pone ningún aviso; el canal sigue su camino y «Yo pago la de Ana» insiste sola"],
    ["El menú del comensal", "Bien: si falla, se queda el que se ve y se vuelve a pedir solo"],
    ["El detalle del platillo", "Bien: sin red reintenta al volver; ante otro fallo lo dice y tiene su botón"],
    ["La tarjeta del resumen del panel (`useLectura`)", "Bien: tiene su botón «Reintentar» y relee al volver a la pestaña"],
    ["Los teléfonos de Ajustes → Avisos", "Bien: relee al volver la pestaña o la red"],
    ["El aviso «Nadie va a recibir avisos» del panel", "Bien: si no puede preguntar, no cambia lo que decía"],
    ...otras.map((o) => [`**${o.pantalla}**`, `**Mismo defecto.** Una hora después, con la línea sana, sigue «${o.aviso}» y no hubo otra lectura`]),
  ],
)}

Las tres últimas se comprobaron con \`otras-lecturas.test.tsx\`. El aviso se quita cuando algo cambia en la mesa o en el restaurante, o al volver a abrir la pantalla. No se tocaron: están fuera de los archivos de esta tarea.

## La desaparición, medida

Con la línea abierta en el worker atrasado, algo hace leer al teléfono y le contesta el que va al día: la comanda se ve y suena. Lo último que anunció su línea es lo de antes, así que repite pidiendo eso, y se lo da el atrasado. La comanda desaparece hasta que ese worker se entera.

En Chromium, con ${ms(dibujo.atraso)} de atraso y al volver la red (medianas de ${dibujo.idas} vueltas, desde que el comensal confirma):

\`\`\`
${DIBUJO}
\`\`\`

**Con los dos workers simulados** (${n(CORRIDAS)} corridas por renglón, la línea siempre en el atrasado). Al volver la red y tras una acción propia sale lo mismo:

${tabla(
  ["Atraso", "Desaparece", "Mediana", "p95", "La más larga", "Con la variante"],
  deLaRed.map((f) => [ms(f.atrasoMs), `${n(f.desaparece)} de ${n(f.corridas)}`, ms(f.medianaMs), ms(f.p95Ms), ms(f.maximoMs), `${par(conVariante, f).desaparece} de ${n(f.corridas)}`]),
)}

Hasta ${ms(sinEfecto)} no pasa; a los ${ms(conEfecto)} empieza. Dura, más o menos, lo que falte para que el atrasado se entere.

**En Chromium, con las lecturas dirigidas** para que siempre toque el peor reparto (dos tonos son un aviso). Se midió antes de la ronda de revisión, que sólo cambió qué pasa cuando una lectura falla, y aquí no falla ninguna:

${tabla(["Código", "Atraso", "Qué la hizo leer", "Desapareció", "Cuánto (de la más corta a la más larga)", "Tonos"], ["antes", "ahora", "variante"].flatMap((e) => enNavegador(e).map(renglonNav)))}

**Cuánto pesa:** todo lo de arriba provoca el atraso. Con carga natural, el mayor que se midió entre dos workers es de ${n(NATURAL)} ms (encargo de T-4.87, \`04\` §8). En staging no se ha medido.

## Por qué no se hizo la variante «pedir lo que se ve»

**La idea.** La repetición sigue siendo una y sigue diciendo qué versión espera, como pide AC-40.2. Cambia cuál dice cuando lo anunciado ya se veía desde ${n(REPETIR)} ms o más antes de salir la lectura (más que los ${n(PUERTA)} ms durante los que el servidor da por buena una copia vieja, \`PUERTA_VERSION_S\`): entonces toma lo que trajo por más nuevo y pide eso. En las corridas de arriba quita todas las desapariciones.

**La maestra B decidió que no, por ahora** (26 de diciembre de 2026):

1. **Tiene un hueco.** «Lo que trajo es más nuevo» sólo vale si la lectura dijo que esperaba lo que se veía, y la de respaldo no lo dice. Con un latido sin versión, la pantalla en \`"v3"\` y esa lectura contestada por un worker atrasado con \`"v2"\`: hoy la repetición pide \`${hueco.ahora.repite}\` y se corrige en ${ms(hueco.ahora.enLoViejoMs)}; con la variante pide \`${hueco.variante.repite}\` y la pantalla se queda en lo viejo hasta el siguiente aviso o respaldo. Si ese worker no se entera, no se corrige: se miró ${n(hueco.variante.miradoMs / 60_000)} minutos (\`hueco-de-la-variante.test.ts\`). Las corridas al azar no lo vieron porque ahí el latido siempre trae versión.
2. **Lo que quita casi no pasa:** pide más de ${n(sinEfecto)} ms de atraso. Y ya no vuelve a sonar, que era lo que confundía al mesero.
3. **\`canal.ts\` lo usan tres pantallas:** una regla más por tiempo pide una razón más fuerte que un parpadeo que se corrige solo.

**Cuándo se reabre:** si en staging se mide un atraso de más de ${n(sinEfecto)} ms. Al parche (\`variantes/pedir-lo-que-se-ve.patch\`, ${fs.readFileSync(path.join(AQUI, "variantes/pedir-lo-que-se-ve.patch"), "utf8").split("\n").filter((l) => /^[+-](?![+-])/.test(l)).length} líneas) **le falta exigir que la lectura llevara la versión que se veía**. Cambiaría además lo que esperan dos pruebas de \`canal.test.ts\`, y el control de las de \`dos-workers.test.tsx\` y del paso Q, que hoy exigen ver la desaparición.

**Al azar**, con ${n(azarAhora[0].corridas)} corridas por renglón (un retroceso es una pantalla que enseña algo más viejo que lo que ya enseñaba):

${tabla(["Código", "Pantalla", "Atraso", "Atoradas", "Sonidos de más", "Retrocesos", "Lecturas"], azarAhora.flatMap((f, i) => [renglonAzar("Ahora")(f), renglonAzar("Con la variante")(azarVariante[i])]))}

## Cómo se comprobó

- **En rojo primero:** con el \`usePiso.ts\` y el \`canal.ts\` de \`master\`, ${enRojo} de estas pruebas fallan y ${enVerde} pasan (\`salidas/pruebas-en-rojo.txt\`). Con el \`canal.ts\` que se revisó fallan ${enRojoLaRonda} (\`salidas/pruebas-en-rojo-ronda.txt\`).
- **Mutaciones:** ${mutaciones.length} formas de romper las reglas, todas notadas (\`salidas/mutaciones.tsv\`), incluidas las que pide la tarea.
- **Ninguna prueba corría con la línea sorda.** El canal descarta en silencio una versión de más de 200 caracteres, y la del servidor simulado crecía con cada comanda: con cinco sin atender ya no cabía. En toda la suite del frontend no pasó en ninguna; la más larga que se mandó fue de ${n(SORDO.masLarga)} caracteres, y los ${n(SORDO.ilegibles)} mensajes ilegibles de los ${n(SORDO.mensajes)} los mandan a propósito dos pruebas. Ahora esa versión es corta, como la de verdad, y el simulador da un error si manda algo que el canal no entiende.
- **En el navegador,** \`verificar-personal.mjs\`: ${chromium[0].replace(" ok", "")} en Chromium, en la sesión, y ${webkit[3]} en WebKit, en la CI de la rama (commit \`${webkit[1]}\`, trabajo ${webkit[2]}): ese motor no está en el contenedor de la sesión. El paso Q es nuevo: la línea abierta en el worker atrasado. Con el código de antes sale en rojo.
- **En la suite,** las corridas al azar de \`dos-workers.test.tsx\` exigen cero sonidos de más y cero comandas calladas.

## Supuestos y datos por conseguir

${tabla(
  ["Qué", "Hoy", "Cómo se consigue"],
  [
    [`El tope de ${n(TOPE)}`, "Supuesto", "Comandas y llamadas por hora de un restaurante de verdad, en el piloto (T-4.7)"],
    ["Cada cuánto un worker se entera más de medio segundo tarde", `Hasta ${n(NATURAL)} ms con carga natural; en staging no se sabe`, "En staging, veinte líneas a la vez en la misma mesa y anotar a qué hora anuncia cada una la misma versión: la diferencia entre la primera y la última es el atraso"],
  ],
)}

## Cómo se rehace

\`\`\`bash
D=docs/plan/perf/2026-12-26-suena-una-vez
node $D/mutaciones.mjs > $D/salidas/mutaciones.tsv
npm --prefix frontend run build
node $D/desaparicion.mjs $D/salidas/navegador.jsonl ahora        # y con otro dist: antes, variante
(cd frontend && CORRIDAS=3000 SALIDA=<archivo.jsonl> npx vitest run src/compartido/eventos/dos-workers.test.tsx)
(cd frontend && ETIQUETA=ahora SALIDA=<archivo.jsonl> npx vitest run …)        # peor-espera y hueco-de-la-variante: cómo, en cada archivo
node $D/informe.mjs
\`\`\`
`;
fs.writeFileSync(path.resolve(AQUI, "../2026-12-26-suena-una-vez.md"), texto);
