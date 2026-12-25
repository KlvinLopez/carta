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
const PLAZO_LATIDO = constante("app/services/avisos.py", /PLAZO_LECTURA_LATIDO_S = ([\d.]+)/);
const REGISTRO_LATIDOS = constante("app/services/avisos.py", /REGISTRO_LATIDOS_S = ([\d.]+)/);
const PLAZO_LECTURA = constante("frontend/src/compartido/plazo.ts", /PLAZO_MS = ([\d_]+)/) / 1000;

const muchos = salida("muchos.jsonl").trim().split("\n").map((l) => JSON.parse(l));
const caso = (telefonos, enFase = true) => muchos.find((m) => m.telefonos === telefonos && m.enFase === enFase);
exigir(muchos.every((m) => m.lecturas === m.telefonos && m.aperturas === m.telefonos), "Un teléfono leyó o abrió de más.");

/** Lo que midió `latidos.mjs`: `antes` (la API de `master`) o `ahora`, con la base parada 0, 30 o 120 s. */
const latidos = (codigo, parada, quien, base = "") => JSON.parse(salida(`latidos-${codigo}-${parada}-${quien}${base}.json`));
const PARADAS = [30, 120];
const sana = latidos("ahora", 0, "lineas");
const sanaAntes = latidos("antes", 0, "lineas");
const tranquilos = latidos("ahora", 0, "telefonos");
const soltando = latidos("soltando", 120, "telefonos");
const [estrenada, estrenadaAntes] = ["ahora", "antes"].map((c) => latidos(c, 0, "lineas", "-estrenada"));
exigir([sana, sanaAntes, ...PARADAS.map((p) => latidos("ahora", p, "lineas"))].every((m) => m.callan_mas_del_plazo === 0), "Hubo líneas que callaron más del plazo.");
exigir(!sana.mensajes.latido_sin_version, "Con la base sana salió un latido sin versión.");
exigir(tranquilos.lecturas === 0 && tranquilos.aperturas === 0, "Con la base sana y nada que ver, un teléfono pidió algo.");
exigir(PARADAS.every((p) => latidos("ahora", p, "telefonos").ven_el_cambio === sana.lineas), "Un teléfono no se puso al día.");
const [corta, larga] = PARADAS.map((p) => ({ antes: latidos("antes", p, "telefonos"), ahora: latidos("ahora", p, "telefonos"), calla: latidos("antes", p, "lineas"), habla: latidos("ahora", p, "lineas") }));

const deTabla = (archivo) => {
  const [, ...filas] = salida(archivo).trim().split("\n").map((l) => l.split("\t"));
  exigir(filas.every(([, rojas]) => Number(rojas) > 0), `Hay una mutación que ninguna prueba atrapa (${archivo}).`);
  return filas;
};
const mutaciones = [...deTabla("mutaciones.tsv").map((m) => ["Teléfono", ...m]), ...deTabla("mutaciones-latido.tsv").map((m) => ["Servidor", ...m])];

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
const rojas = salida("pruebas-en-rojo.txt").split("\n").filter((l) => /^\s*(×|FAILED )/.test(l)).length;

const texto = `# La línea que se queda callada (T-4.89, AC-40.13)

> Generado por [\`2026-12-25-linea-callada/informe.mjs\`](2026-12-25-linea-callada/informe.mjs) con lo que hay en \`salidas/\`. Todo se midió en local, en un contenedor de 4 núcleos: sin Cloudflare, sin Railway y sin un teléfono de verdad. El encargo, con lo que midió la maestra B antes de empezar, está en [04 §8, T-4.89](../04_Fases_y_Tareas.md).

## En corto

- Una línea que deja de traer datos sin cerrarse ya no deja la pantalla vieja: a los ${PLAZO} s sin ningún mensaje, el teléfono la cierra, lee y abre otra.
- Hasta ${caso(250).telefonos} líneas por worker, el peor caso para ver un cambio es de unos ${n(PLAZO + caso(250).ventana_s)} s. **Con más líneas crece, porque la espera al azar crece:** ${n(PLAZO + caso(1000).ventana_s)} s con ${n(1000)} y ${n(PLAZO + caso(2000).ventana_s)} s con ${n(2000)}.
- Con el servidor sano, el silencio más largo que vio una línea fue de ${s(sana.mayor_silencio_ms)}: quedan ${s(PLAZO * 1000 - sana.mayor_silencio_ms)} de margen.
- **El servidor también cambió:** el latido leía el estado antes de salir, sin plazo. Con la base ${corta.calla.base_parada_s} s sin contestar, ${corta.calla.callan_mas_del_plazo} de ${corta.calla.lineas} líneas callaban más de ${PLAZO} s, y con ${larga.calla.base_parada_s} s, ${larga.calla.callan_mas_del_plazo}: los teléfonos volvían a abrir y a leer a la vez. Ahora espera ${PLAZO_LATIDO} s y sale sin versión: ninguna pasa del plazo.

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

${sana.lineas} líneas de comensales contra uvicorn con ${sana.workers} workers (\`latidos.mjs\`). «Antes» es la API de \`master\`. La base se para reteniendo los bytes entre ella y la API, sin cerrar nada. Quien escucha aquí nunca cuelga, para poder medir el silencio entero.

${tabla(
  ["La base", "Código", "Silencio más largo", "Mediana del más largo de cada línea", `Líneas que callan más de ${PLAZO} s`, "Latidos sin versión"],
  [0, ...PARADAS].flatMap((p) =>
    ["antes", "ahora"].map((c) => {
      const m = latidos(c, p, "lineas");
      return [p ? `no contesta en ${p} s` : "sana", c === "antes" ? "`master`" : "T-4.89", s(m.mayor_silencio_ms), s(m.mediana_del_mayor_silencio_ms), `${m.callan_mas_del_plazo} de ${m.lineas}`, n(m.mensajes.latido_sin_version ?? 0)];
    }),
  ),
)}

Con la base sana no cambia nada: todos los latidos llevan versión y la base atendió ${n(sana.transacciones)} transacciones en ${sana.mirando_s} s, frente a ${n(sanaAntes.transacciones)} de \`master\` (cuentan también las de los trabajos de fondo). ${n(tranquilos.lineas)} teléfonos mirando en ese rato no pidieron nada.

### Qué hacen los teléfonos si la base no contesta

Los mismos ${sana.lineas}, ahora cada uno con el \`canal.ts\` de esta rama: cierran, leen y vuelven a abrir. Cinco segundos antes de que la base vuelva cambia algo en cada mesa.

${tabla(
  ["La base no contesta", "Servidor", "Dan la línea por caída", "Vuelven a abrir", "Lecturas", "En el peor segundo", "Conexiones esperando a la base", "Ven el cambio al volver la base (mediana · la última)"],
  [corta, larga].flatMap((par) =>
    ["antes", "ahora"].map((c) => {
      const m = par[c];
      return [`${m.base_parada_s} s`, c === "antes" ? "`master`" : "T-4.89", `${m.lineas_dadas_por_caidas} veces`, n(m.aperturas), n(m.lecturas), n(m.lecturas_en_el_peor_segundo), n(m.conexiones.con_la_base_parada.esperando), `${s(m.tardan_ms.mediana)} · ${s(m.tardan_ms.ultimo)}`];
    }),
  ),
)}

- **El teléfono nuevo con el servidor de antes** es lo que habría salido sin este cambio: cada tropiezo de la base se volvía una ola de lecturas y de aperturas.
- **Conexiones.** Cada worker puede abrir 20 y además una para escuchar los avisos. El latido usa como mucho cuatro a la vez, las mismas que antes; vencer su plazo no abre otra. Mientras una no conteste, el latido siguiente de esa línea espera la misma, y se suelta al cerrarse la línea. La primera versión la soltaba en cada latido para pedir otra: con ${soltando.base_parada_s} s parada, PostgreSQL llegaba a tener ${n(soltando.conexiones.con_la_base_parada.en_la_base)} conexiones abiertas, frente a ${n(larga.antes.conexiones.con_la_base_parada.en_la_base)} de \`master\` y ${n(larga.ahora.conexiones.con_la_base_parada.en_la_base)} de ahora (las que la API suelta sin que la base conteste siguen contando de su lado).
- **Con la base mucho rato parada, el pool se llena igual:** los teléfonos leen por su cuenta cada 60 s si no saben nada (\`GET /p/sesion\`), y esas lecturas no tienen plazo en el servidor. Con ${larga.ahora.base_parada_s} s parada llegan a ${larga.ahora.conexiones.con_la_base_parada.esperando} conexiones esperando, las mismas que antes. No es del latido y queda anotado.
- **Quien ya no vale** (lo retiraron, o la mesa se cerró) recibe su \`fin\` en cuanto lo dice la lectura, aunque acabe fuera de los ${PLAZO_LATIDO} s: con lecturas lentas llega tarde, pero llega.
- **En el registro** sale un renglón cada ${REGISTRO_LATIDOS} s por worker, con cuántos latidos salieron sin versión y por qué.
- **Al volver la base**, el teléfono se pone al día solo. El latido sin versión no se lo dice: se lo dice el aviso que el servidor reparte al recuperar su escucha, a lo largo de 30 s como mucho (ADR-018, punto 8). **Tras una parada corta tarda más que antes** (mediana de ${s(corta.ahora.tardan_ms.mediana)}, y antes ${s(corta.antes.tardan_ms.mediana)}): antes se enteraban pronto porque todos acababan de colgar y releían a la vez. Tras una larga tarda menos (${s(larga.ahora.tardan_ms.mediana)}, y antes ${s(larga.antes.tardan_ms.mediana)}).

### Un fallo que ya estaba y no es de esta tarea

La primera medida con la base sana daba latidos de casi 30 s, también en \`master\`. No era el latido: era la consulta de los «No lo conozco» (\`sesion.dudas_pendientes\`), que va en cada lectura del estado de una mesa y del piso. Los estados que excluye van como parámetros. Si PostgreSQL sólo ha visto un estado en \`miembro_sesion\`, calcula que ese filtro no deja pasar a nadie y cruza a todos los comensales con todos.

${tabla(
  ["Base", "La consulta sola", "Silencio más largo, `master`", "Silencio más largo, T-4.89"],
  [
    ["con historial (cuatro estados)", `${sana.dudas_ms} ms`, s(sanaAntes.mayor_silencio_ms), s(sana.mayor_silencio_ms)],
    ["recién estrenada (todos «activo»)", `${estrenada.dudas_ms} ms`, s(estrenadaAntes.mayor_silencio_ms), s(estrenada.mayor_silencio_ms)],
  ],
)}

Con ${n(sana.lineas)} comensales. El plan recorre todos los comensales de la base por cada comensal, así que crece con el cuadrado. En una base con historial no pasa: le puede tocar a una recién estrenada, a la noche simulada y a las pruebas de carga. En staging y en producción no se ha mirado. Vive en \`app/services/sesion.py\`, fuera del carril: queda como propuesta de tarea. Las demás medidas de este informe van con la base con historial.

## Las lecturas del panel del dueño

Las tres lecturas de los pedidos en vivo (mesas, comandas y el detalle de una mesa) vencen a los ${PLAZO_LECTURA} s, como las del comensal y las del personal. Antes, una que nadie contestaba dejaba al canal esperándola: ni otra lectura ni otra línea hasta ocultar la página y volver.

## Las pruebas

- **En rojo con el código de antes:** ${rojas} pruebas (\`salidas/pruebas-en-rojo.txt\`).
- **${mutaciones.length} mutaciones** (\`mutaciones.mjs\` y \`mutaciones_latido.py\`), todas en rojo:

${tabla(["Dónde", "Mutación", "Pruebas en rojo"], mutaciones.map(([donde, nombre, cuantas]) => [donde, nombre, cuantas]))}

## Datos por conseguir

- Cada cuánto se queda callada una línea en un teléfono de verdad, y cuánto tardan en notarlo por su cuenta Safari y una línea que pasa por Cloudflare. Se obtiene en staging, dejando sin internet el router con el teléfono en el wifi.
- Los ${PLAZO} s son un supuesto: los ${LATIDO} s del latido más ${PLAZO - LATIDO} de margen. Aquí nada los contradice con el servidor sano. En staging falta el silencio más largo de una línea sana a través de Cloudflare.

## Cómo se repite

\`\`\`bash
npm --prefix frontend run build
VERBOSO=1 node frontend/scripts/verificar-eventos.mjs      # y verificar-personal.mjs
cd frontend && SALIDA=<archivo.jsonl> npx vitest run src/compartido/eventos/muchos-telefonos.test.ts
node docs/plan/perf/2026-12-25-linea-callada/latidos.mjs ahora 30 telefonos   # antes|ahora, 0|30|120, lineas|telefonos, [estrenada]
node docs/plan/perf/2026-12-25-linea-callada/mutaciones.mjs
uv run python docs/plan/perf/2026-12-25-linea-callada/mutaciones_latido.py
node docs/plan/perf/2026-12-25-linea-callada/informe.mjs
\`\`\`
`;
fs.writeFileSync(path.resolve(AQUI, "../2026-12-25-linea-callada.md"), texto);
