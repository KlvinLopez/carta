#!/usr/bin/env node
// Escribe `../2026-12-25-linea-callada.md` con lo que dejaron las corridas en `salidas/`: ninguna cifra a mano.
//
//   node docs/plan/perf/2026-12-25-linea-callada/informe.mjs
import fs from "node:fs";
import path from "node:path";

const AQUI = import.meta.dirname;
const salida = (nombre) => fs.readFileSync(path.join(AQUI, "salidas", nombre), "utf8");
const n = (x, d = 1) => x.toLocaleString("en-US", { maximumFractionDigits: d });
const s = (ms, d = 1) => `${n(ms / 1000, d)} s`;
const tabla = (cabeza, filas) => [`| ${cabeza.join(" | ")} |`, `|${cabeza.map(() => "---").join("|")}|`, ...filas.map((f) => `| ${f.join(" | ")} |`)].join("\n");
const exigir = (bien, que) => {
  if (!bien) throw new Error(que);
};

/** Un número de una constante del código, para que el informe no la repita a mano. */
const constante = (archivo, patron) => {
  const texto = fs.readFileSync(path.resolve(AQUI, "../../../..", archivo), "utf8");
  const m = patron.exec(texto);
  exigir(m, `No está ${patron} en ${archivo}.`);
  return Number(m[1].replaceAll("_", ""));
};
const PLAZO = constante("frontend/src/compartido/eventos/canal.ts", /PLAZO_SILENCIO_MS = ([\d_]+)/) / 1000;
const LATIDO = constante("app/core/config.py", /LATIDO_ADR_S\b[^=]*= ([\d.]+)/);
const PLAZO_LECTURA = constante("frontend/src/compartido/plazo.ts", /PLAZO_MS = ([\d_]+)/) / 1000;

const muchos = salida("muchos.jsonl").trim().split("\n").map((l) => JSON.parse(l));
const caso = (telefonos, enFase = true) => muchos.find((m) => m.telefonos === telefonos && m.enFase === enFase);
exigir(muchos.every((m) => m.lecturas === m.telefonos && m.aperturas === m.telefonos), "Un teléfono leyó o abrió de más.");

const [sana, parada] = ["sana", "parada"].map((c) => JSON.parse(salida(`latidos-${c}.json`)));
exigir(sana.lineas_que_callan_mas_del_plazo === 0, "Con el servidor sano hubo líneas que callaron más del plazo.");

const [, ...mutaciones] = salida("mutaciones.tsv").trim().split("\n").map((l) => l.split("\t"));
exigir(mutaciones.every(([, rojas]) => Number(rojas) > 0), "Hay una mutación que ninguna prueba atrapa.");

/** Lo que imprime cada guion con VERBOSO=1: la pantalla callada, la sana y si la de control se enteró. */
const PATRON = /callad[oa] (\{.*?\}|\S+ ms \{.*?\}), san[oa] (\{.*?\}|\S+ ms \{.*?\}), el control l[oa] vio: (true|false)/;
const leer = (texto) => {
  if (texto.startsWith("{")) return JSON.parse(texto);
  const [, ver, resto] = /^(\S+) ms (\{.*\})$/.exec(texto);
  return { ver: ver === "null" ? null : Number(ver), ...JSON.parse(resto) };
};
const delNavegador = (archivo) => {
  const texto = salida(archivo);
  const m = PATRON.exec(texto);
  exigir(m, `Falta la línea de tiempos en ${archivo}.`);
  return { callada: leer(m[1]), sana: leer(m[2]), fallos: (texto.match(/^FALLO/gm) ?? []).length };
};
const nav = {
  comensal: { antes: delNavegador("navegador-eventos-master.txt"), ahora: delNavegador("navegador-eventos.txt") },
  personal: { antes: delNavegador("navegador-personal-master.txt"), ahora: delNavegador("navegador-personal.txt") },
};
for (const { antes, ahora } of Object.values(nav)) {
  exigir(ahora.fallos === 0 && antes.fallos === 1 && antes.callada.ver === null, "Los guiones no dan rojo antes y verde ahora.");
}
const pide = (p) => (p.lecturas !== undefined ? `${p.lecturas} lectura${p.lecturas === 1 ? "" : "s"}, ${p.lineas} línea${p.lineas === 1 ? "" : "s"}` : `${p.mesas} de mesas y ${p.comandas} de comandas, ${p.eventos} línea${p.eventos === 1 ? "" : "s"}`);
const visto = (ms) => (ms === null ? "no se vio en 62 s" : ms < 1000 ? `${ms} ms` : s(ms));
const filaNav = (quien, que, version) => {
  const p = nav[quien][version][que];
  return [quien === "comensal" ? "Comensal" : "Personal", que === "callada" ? "callada tras un latido" : "sana", version === "antes" ? "`master`" : "T-4.89", visto(p.ver), pide(p)];
};
const rojas = salida("pruebas-en-rojo.txt").split("\n").filter((l) => /^\s*×/.test(l)).length;

const texto = `# La línea que se queda callada (T-4.89, AC-40.13)

> Generado por [\`2026-12-25-linea-callada/informe.mjs\`](2026-12-25-linea-callada/informe.mjs) con lo que hay en \`salidas/\`. Todo se midió en local, en un contenedor de 4 núcleos: sin Cloudflare, sin Railway y sin un teléfono de verdad. El encargo, con lo que midió la maestra B antes de empezar, está en [04 §8, T-4.89](../04_Fases_y_Tareas.md).

## En corto

- Una línea que deja de traer datos sin cerrarse ya no deja la pantalla vieja: a los ${PLAZO} s sin ningún mensaje, el teléfono la cierra, lee y abre otra.
- Hasta ${caso(250).telefonos} líneas por worker, el peor caso para ver un cambio es de unos ${n(PLAZO + caso(250).ventana_s)} s. **Con más líneas crece, porque la espera al azar crece:** ${n(PLAZO + caso(1000).ventana_s)} s con ${n(1000)} y ${n(PLAZO + caso(2000).ventana_s)} s con ${n(2000)}.
- Con el servidor sano, el silencio más largo que vio una línea fue de ${s(sana.mayor_silencio_ms)}: quedan ${s(PLAZO * 1000 - sana.mayor_silencio_ms)} de margen.
- **Lo que queda sin arreglar:** si la base deja de contestar más de unos ${PLAZO - LATIDO} s, el latido también se retrasa y todos los teléfonos dan por caídas líneas que viven. Se arregla en el servidor (ver «Si la base no contesta»).

## En el navegador

Un intermediario deja pasar el primer latido y después calla la línea sin cerrarla. Entonces cambia algo: se sienta otra persona o entra una comanda. Son los pasos 19 y 20 de \`verificar-eventos.mjs\` y O y P de \`verificar-personal.mjs\`, en Chromium. La CI los corre también en WebKit.

${tabla(["Pantalla", "Línea", "Código", "El cambio se ve", "Lo que pide desde el cambio"], ["comensal", "personal"].flatMap((q) => ["callada", "sana"].flatMap((l) => ["antes", "ahora"].map((v) => filaNav(q, l, v)))))}

El tiempo se cuenta desde el cambio, no desde el último latido; por eso puede ser menor de ${PLAZO} s. En cada paso hay además una pantalla de control, la misma sin el plazo del silencio: si se entera, la línea no estaba callada y el paso sale en rojo.

## Un servidor que se calla de golpe

El teléfono no sabe si se calló su línea o el servidor entero, así que siempre espera al azar dentro de la ventana que el servidor mandó en el \`hola\` (ADR-018, punto 8). Cada teléfono es el \`canal.ts\` de verdad con su propio azar, contra el servidor simulado. «En fase»: todas las líneas dijeron lo último a la vez, que es lo peor.

${tabla(
  ["Líneas por worker", "Ventana", "En fase", "Lecturas en el peor segundo", "Aperturas en el peor segundo", "La última lectura, desde que calla"],
  muchos.map((m) => [n(m.telefonos), `${m.ventana_s} s`, m.enFase ? "sí" : "no", n(m.pico_lecturas_s), n(m.pico_aperturas_s), s(m.ultima_lectura_ms)]),
)}

Cada teléfono hace una lectura y abre una línea, ni más ni menos. Sin la espera, y en fase, las ${n(1000)} lecturas caerían en el mismo segundo. La ventana crece con las líneas para que reabrirlas no pase de medio núcleo por worker, y de ahí sale el límite de esta regla: con muchas líneas, un cambio tarda en verse ${PLAZO} s más la ventana.

Si las líneas nuevas también saludan y se callan, a la tercera el teléfono pasa a preguntar (AC-40.5) y prueba otra línea una vez por minuto. Mientras la línea no diga algo más que \`hola\`, no deja de preguntar; por eso, al componerse la red pregunta hasta ${LATIDO} s de más.

## Cuánto calla un servidor de verdad

${sana.lineas} líneas de comensales contra uvicorn con ${sana.workers} workers, sin que nadie escriba nada, durante ${sana.mirando_s} s (\`latidos.mjs\`).

${tabla(
  ["Caso", "Mensajes", "Silencio más largo", "Mediana del más largo de cada línea", `Líneas que callan más de ${PLAZO} s`],
  [
    ["Servidor sano", n(sana.huecos), s(sana.mayor_silencio_ms), s(sana.mediana_del_mayor_silencio_ms), `${sana.lineas_que_callan_mas_del_plazo} de ${sana.lineas}`],
    [`La base no contesta durante ${parada.base_parada_s} s`, n(parada.huecos), s(parada.mayor_silencio_ms), s(parada.mediana_del_mayor_silencio_ms), `${parada.lineas_que_callan_mas_del_plazo} de ${parada.lineas}`],
  ],
)}

### Si la base no contesta

El latido revisa que quien escucha siga valiendo, y para eso lee el estado antes de salir. Esa lectura no tiene plazo propio: mientras la base no conteste, el latido espera. Pasado el margen, los teléfonos cierran una línea que vive y vuelven a leer y a abrir, repartidos al azar, cuando a la base le cuesta contestar. No se pierde ningún cambio, porque tampoco lo habrían visto antes, pero es carga que no ayuda. **Propuesta, fuera de esta tarea** (\`app/services/avisos.py\`): si la lectura tarda más de unos 5 s [supuesto], que el latido salga sin versión, como ya sale cuando la lectura falla.

## Las lecturas del panel del dueño

Las tres lecturas de los pedidos en vivo (mesas, comandas y el detalle de una mesa) vencen a los ${PLAZO_LECTURA} s, como las del comensal y las del personal. Antes, una que nadie contestaba dejaba al canal esperándola: ni otra lectura ni otra línea hasta ocultar la página y volver.

## Las pruebas

- **En rojo con el código de antes:** ${rojas} pruebas (\`salidas/pruebas-en-rojo.txt\`).
- **${mutaciones.length} mutaciones** (\`mutaciones.mjs\`), todas en rojo:

${tabla(["Mutación", "Pruebas en rojo"], mutaciones.map(([nombre, cuantas]) => [nombre, cuantas]))}

## Datos por conseguir

- Cada cuánto se queda callada una línea en un teléfono de verdad, y cuánto tardan en notarlo por su cuenta Safari y una línea que pasa por Cloudflare. Se obtiene en staging, dejando sin internet el router con el teléfono en el wifi.
- Los ${PLAZO} s son un supuesto: los ${LATIDO} s del latido más ${PLAZO - LATIDO} de margen. Aquí nada los contradice con el servidor sano. En staging falta el silencio más largo de una línea sana a través de Cloudflare.

## Cómo se repite

\`\`\`bash
npm --prefix frontend run build
VERBOSO=1 node frontend/scripts/verificar-eventos.mjs      # y verificar-personal.mjs
cd frontend && SALIDA=<archivo.jsonl> npx vitest run src/compartido/eventos/muchos-telefonos.test.ts
node docs/plan/perf/2026-12-25-linea-callada/latidos.mjs sana   # y parada
node docs/plan/perf/2026-12-25-linea-callada/mutaciones.mjs
node docs/plan/perf/2026-12-25-linea-callada/informe.mjs
\`\`\`
`;
fs.writeFileSync(path.resolve(AQUI, "../2026-12-25-linea-callada.md"), texto);
