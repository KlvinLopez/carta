// Escribe `../2026-12-25-version-esperada.md` con lo que dejaron las corridas en `salidas/`: ninguna cifra a mano.
//
//   node docs/plan/perf/2026-12-25-version-esperada/informe.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const salida = (nombre) => fs.readFileSync(path.join(AQUI, "salidas", nombre), "utf8");
const json = (nombre) => JSON.parse(salida(nombre));
const lineas = (nombre) => salida(nombre).trim().split("\n").map((l) => JSON.parse(l));
const n = (x) => (x === null || x === undefined ? "—" : x.toLocaleString("en-US", { maximumFractionDigits: 1 }));
const tabla = (cabeza, filas) => [`| ${cabeza.join(" | ")} |`, `|${cabeza.map(() => "---").join("|")}|`, ...filas.map((f) => `| ${f.join(" | ")} |`)].join("\n");
const suma = (contadores, casa) => Object.entries(contadores).reduce((t, [k, v]) => (casa(k) ? t + v : t), 0);

const QUIEN = { antes: "Antes", despues: "Después", "telefono-de-antes": "Servidor nuevo, teléfono de antes", "un-worker": "Después, con un solo worker", ronda: "Con la ronda de revisión" };
const corridas = (escenario) =>
  fs.readdirSync(path.join(AQUI, "salidas")).filter((f) => f.startsWith(`${escenario}-`) && f.endsWith(".json")).sort()
    .map((f) => ({ quien: QUIEN[f.slice(escenario.length + 1).replace(/(-\d+)?\.json$/, "")], d: json(f) }));

/** Qué falló, por ruta: un «→ 0» es una petición que el robot no llegó a terminar (sin respuesta de la API). */
const errores = (d) => Object.entries(d.estados).filter(([k]) => / → (0|5\d\d)$/.test(k)).map(([k, v]) => `${v}: ${k}`).join(", ") || "0";

const salas = corridas("sala").map(({ quien, d }) => {
  const c = d.contadores;
  return {
    quien,
    d,
    piso: (c["peticion GET /op/mesas"] ?? 0) + (c["peticion GET /op/comandas"] ?? 0),
    pisoForzadas: suma(c, (k) => k.startsWith("vuelo GET /op/") && k.includes(" base foto_")),
    mesa: c["peticion GET /p/sesion"] ?? 0,
    mesaForzadas: c["mesa forzada"] ?? 0,
    sql: suma(c, (k) => k.startsWith("sql ")),
    visto: d.visible.contenido,
    errores: errores(d),
  };
});
const [cortes, bucles] = ["corte", "bucle"].map((x) => [...lineas(`${x}-antes.jsonl`), ...lineas(`${x}-despues.jsonl`)]);
cortes.push(...lineas("corte-un-worker.jsonl"));
const rafagas = [...lineas("rafaga-antes.jsonl"), ...lineas("rafaga-despues.jsonl")];
const mutaciones = salida("mutaciones.tsv").trim().split("\n").map((l) => l.split("\t"));
if (mutaciones.some(([, , caen]) => Number(caen) === 0)) throw new Error("Hay una mutación que ninguna prueba atrapa.");
const conexiones = (nombre) => {
  const todas = salida(nombre).trim().split("\n");
  return { fallos: todas.filter((l) => l.startsWith("ERROR")), rafagas: todas.filter((l) => l.startsWith("{")).length };
};
const [reutilizadas, nuevas] = ["conexiones-reutilizadas.txt", "conexiones-nuevas.txt"].map(conexiones);
const pares = corridas("pares");
const P = salas[0].d.params;
const despues = salas.filter((s) => s.quien === QUIEN.despues);
const conRonda = salas.filter((s) => s.quien === QUIEN.ronda);
const total = (lista, campo) => lista.reduce((t, s) => t + s[campo], 0);
const pct = (a, b) => `${n(a)} de ${n(b)} (${n((100 * a) / b)} %)`;

const noCuadran = (c, cual) => c[`piso_sin_cuadrar_${cual}`] ?? 0;
const CUALES = ["comandas_viejas", "mesas_viejas", "sin_saber"];
const comandasViejas = pares.reduce((t, { d }) => t + noCuadran(d.contadores, "comandas_viejas"), 0);
const todasLasQueNo = pares.reduce((t, { d }) => t + CUALES.reduce((x, k) => x + noCuadran(d.contadores, k), 0), 0);

const seccionPares = `## Las mesas y las comandas, de versiones distintas

El personal lee dos rutas, una detrás de otra, y entre las dos el restaurante puede cambiar o contestar otro worker. La misma sala, con el ciclo completo de la mesa (${n(pares[0].d.params.ciclo_s)} s) y ${n(pares[0].d.duracion_s)} s de medida, **sin ningún atraso provocado**. Los \`ETag\` no dicen cuál de dos versiones es la más vieja: se sabe por la hora en que empezó a leerse la foto de cada respuesta (\`X-Carga-Foto\`, \`pruebas/carga/instrumentada.py\`).

${tabla(
  ["Corrida", "Lecturas del piso", "De versiones distintas", "Las comandas eran las viejas", "Las mesas eran las viejas", "Sin saber"],
  pares.map(({ quien, d: { contadores: c } }) => {
    const [viejas, mesas, nose] = CUALES.map((k) => noCuadran(c, k));
    return [quien, n(c.piso_leido), pct(viejas + mesas + nose, c.piso_leido), n(viejas), n(mesas), n(nose)];
  }),
)}

**Las comandas eran las viejas en ${n(comandasViejas)} de las ${n(todasLasQueNo)} que no cuadran.** ${comandasViejas === 0 ? "Sin un worker atrasado, lo que pasa es que el restaurante cambia entre una lectura y la otra: las comandas, que se piden después, ya son las nuevas." : "Ésas son las que el teléfono de antes habría dado por buenas."} El daño que corrige esta tarea es el otro caso, el de las comandas viejas: con las mesas nuevas guardadas, el teléfono de antes no volvía a leer. Aquí sólo apareció al atrasar un worker a propósito (la primera sección); cuántas veces pasa en un restaurante de verdad **no está medido**.

Con las mesas viejas, lo que llega se pinta y suena a la primera, el teléfono no guarda la versión y repite una vez. Aunque las dos lecturas no cuadren nunca, no da vueltas: lo prueba «en una sala que cambia entre lectura y lectura pinta lo que llega, repite una vez y lo deja al latido» (\`frontend/src/personal/version-esperada.test.tsx\`).

`;

const azares = [["Antes", "antes"], ["Lo que se revisó", "revisado"], [QUIEN.ronda, "ronda"]].flatMap(([quien, f]) => lineas(`azar-${f}.jsonl`).map((d) => ({ quien, ...d })));
const deLaRonda = azares.filter((a) => a.quien === QUIEN.ronda);
const deTodas = (lista, campo) => lista.reduce((t, a) => t + a[campo], 0);

const seccionRonda = `## Lo que encontró la revisión: tres huecos en el teléfono

La garantía del servidor aguantó. En el teléfono había tres maneras de quedarse con lo viejo que ni las pruebas ni los pasos del navegador ejercitaban, porque dependen del orden en que llegan las respuestas:

1. **Otra respuesta borraba la versión.** La hora del servidor y \`X-Carta-Version\` de una lectura se guardaban en una variable común a todo el servicio del personal. Si la respuesta de otra petición («Atender») llegaba mientras bajaba el cuerpo de las comandas, la versión desaparecía y las dos lecturas se daban por cuadradas sin serlo. Ahora salen de su propia respuesta, y unas comandas que no dicen de qué versión son no cuadran: cuestan una repetición por aviso y una lectura por latido.
2. **Un aviso que no pedía nada se olvidaba.** Al terminar, la lectura se comparaba con lo que se anunció al pedirla. Si mientras volaba llegó otro aviso, y la pantalla ya tenía esa versión por su cuenta, nadie leía por él; después la lectura que volaba pintaba algo más viejo.
3. **Al volver la red o la app, la lectura no decía nada.** Si le contestaba el worker atrasado, la comanda que ya se veía desaparecía hasta el latido.

Los dos últimos son la misma regla, escrita una vez en \`canal.ts\`: una lectura que termina se compara con lo último que dijo la línea viva y, si no lo trae, se repite una vez. La de volver, además, dice qué versión se ve.

**El tercero, en el navegador** (paso M de \`verificar-personal.mjs\`, el otro worker atrasado 700 ms y el evento \`online\`), con el código que se revisó:

${salida("guion-ronda-antes.txt").trim().split("\n").map((l) => `- ${l}`).join("\n")}

Con el arreglo, en verde. El segundo no se deja provocar en el navegador sin fabricarlo: hay que ordenar a mano cuatro respuestas y que el worker atrasado tenga justo la foto de en medio. Lo cubren las pruebas con los hooks de verdad y las corridas de abajo.

**Corridas al azar** (\`frontend/src/compartido/eventos/dos-workers.test.tsx\`): \`usePiso\` y \`useEntrada\` de verdad contra dos workers simulados, uno atrasado, mientras entran cambios, la pantalla actúa, vuelve la red, se oculta y vuelve la app y se corta la línea. Los sucesos van apretados a propósito: **no es una frecuencia de la vida real**. Son ${n(azares[0].corridas)} corridas por renglón, las mismas semillas para los tres códigos; el último es el de ahora. «Atorada» es que 5 s después del último suceso la pantalla no enseña lo que hay.

${tabla(
  ["Código", "Pantalla", "Atraso", "Atoradas a los 5 s", "Siguen tras el latido", "Veces que algo visto se dejó de ver un momento", "… porque la línea anunció una versión vieja", "Avisos sonoros de más", "Lecturas"],
  azares.map((a) => [a.quien, a.pantalla, `${a.atrasoMs} ms`, n(a.atoradas), n(a.trasElLatido), n(a.retrocesos), a.quien === "Antes" ? "—" : n(a.porAvisoViejo), a.pantalla === "el piso" ? n(a.sonidosDeMas) : "—", n(a.peticiones)]),
)}

**Lo que queda:** ${n(deTodas(deLaRonda, "retrocesos"))} parpadeos en ${n(deTodas(deLaRonda, "corridas"))} corridas, y se arreglan solos. En ${n(deTodas(deLaRonda, "porAvisoViejo"))} es la propia línea, abierta en el worker atrasado, la que anuncia una versión vieja: el teléfono la pide y se la dan, hasta que ese worker procesa el aviso siguiente. Los \`ETag\` no dicen cuál es más nuevo, así que el teléfono no lo puede saber.

**Lo que no cambia:** el respaldo, el sondeo y la lectura de antes de recrear una línea siguen sin esperar ninguna versión, así que un corte masivo cuesta lo mismo (abajo, medido otra vez).

`;

const NOMBRE = { "0bdb8b5": "`master`, `0bdb8b5`", "56e2f12": "Lo que se revisó, `56e2f12`", "63ab654": "Con la ronda de revisión, `63ab654`", ahora: "Ahora" };
const [pide, suena] = ["azar-pide.jsonl", "vuelve-a-sonar.jsonl"].map(lineas);
const deAzar = (codigo, atrasoMs) => pide.find((p) => p.codigo === codigo && p.atrasoMs === atrasoMs);
const deMaster = (disparo) => suena.find((x) => x.codigo === "0bdb8b5" && x.disparo === disparo && x.atrasoMs === 700);
const seccionSegunda = `## La segunda vuelta: lo que se manda en \`If-None-Match\`

**La mesa del comensal se podía quedar vieja sin ningún worker atrasado, y lo introdujo esta tarea.** Está agregando un platillo cuando sale una lectura lenta; termina; «Yo pago la de Ana» relee y pinta todo al día, y el canal anota esa versión; llega la lectura lenta, que por haber salido antes de que terminara el platillo pinta la mesa de antes con la orden de ahora (T-4.69) y se pide otra. Esa otra decía «ya tengo la de ahora», el servidor contestaba 304 y la pantalla se quedaba con la mesa vieja: ningún latido la corregía. **Lo que se manda es ahora la versión de lo que se ve, y si lo que se ve es de dos versiones, ninguna.**

Con la misma regla había dos casos más, los dos con un cambio que se deshace: un 304 que llega después de que la pantalla pintó otra cosa, en el comensal; y una lectura del piso que esperaba su turno con la versión de antes de esperar.

Corridas al azar como las de arriba, ${n(pide[0].corridas)} por renglón, con quien además agrega platillos y relee. «Atorada» es que la mesa **o** la orden propia no son las de ahora:

${tabla(
  ["Código", "Atraso", "Atoradas a los 5 s", "Siguen tras el latido", "Lecturas"],
  pide.map((p) => [NOMBRE[p.codigo], `${p.atrasoMs} ms`, n(p.atoradas), n(p.trasElLatido), n(p.peticiones)]),
)}

Cuesta lo mismo: ${n(deAzar("ahora", 0).peticiones)} lecturas frente a ${n(deAzar("63ab654", 0).peticiones)} sin atraso, y ${n(deAzar("ahora", 700).peticiones)} frente a ${n(deAzar("63ab654", 700).peticiones)} con 700 ms.

## Lo que queda sin arreglar: la comanda que se ve, desaparece y vuelve a sonar

Con la línea abierta en el worker atrasado, volver la red o una acción propia trae la comanda del worker que va al día, y suena. Después la repetición pide lo último que anunció la línea, que es lo de **antes**; el atrasado lo tiene, la comanda desaparece un momento y, cuando ese worker se entera, vuelve a sonar.

${salida("vuelve-a-sonar-chromium.txt").trim()} Aquí se repitió con los hooks de verdad y los dos workers simulados (\`dos-workers.test.tsx\`), la línea siempre en el atrasado y ${n(suena[0].corridas)} corridas por renglón:

${tabla(
  ["Código", "Qué hace releer", "Atraso", "Desaparece y vuelve a sonar", "No se ve ni suena en 2.5 s"],
  suena.map((x) => [NOMBRE[x.codigo], x.disparo === "online" ? "vuelve la red" : x.disparo, `${x.atrasoMs} ms`, n(x.vuelveASonar), n(x.sinVerse)]),
)}

Por una acción propia ya pasaba con lo que se revisó; al volver la red lo estrena la ronda de revisión. \`master\` no lo tiene, pero al volver la red hace algo peor: con 700 ms de atraso, en ${n(deMaster("online").sinVerse)} de ${n(deMaster("online").corridas)} la comanda no se ve ni suena en 2.5 s. **Va en otra tarea:** arreglarlo cambia cuándo se repite, que es parte del texto que aprueba Calvin.

`;

// `recarga.mjs`: una línea por vuelta.
const recargas = [...lineas("recarga-antes.jsonl"), ...lineas("recarga-ronda.jsonl")];
if (recargas.some((r) => !r.iba_atrasada)) throw new Error("Una vuelta de `recarga.mjs` no ejerció el atraso.");
const DE_MAS_MS = 15_000;
const deMas = (lista, campo) => `${lista.filter((r) => r[campo] === null || r[campo] > DE_MAS_MS).length} de ${lista.length}`;
const elPeor = (lista, campo) => (lista.some((r) => r[campo] === null) ? "no salió en 45 s" : `${n(Math.max(...lista.map((r) => r[campo])) / 1000)} s`);
const casosDeRecarga = [...new Set(recargas.map((r) => `${r.copia} ${r.atrasoMs}`))].map((c) => recargas.filter((r) => `${r.copia} ${r.atrasoMs}` === c));
const unaVieja = recargas.find((r) => r.copia && r.completa_ms > DE_MAS_MS);
const seccionRecarga = `## El mismo hueco le escondía su orden al comensal

Lo encontró la maestra en el paso K de \`verificar-personal.mjs\` y aquí se repite con [\`recarga.mjs\`](2026-12-25-version-esperada/recarga.mjs), en Chromium: un comensal pide cuatro platillos, recarga la página y a sus lecturas de la mesa les contesta un worker que procesa cada aviso tarde y que ya había leído la mesa antes. Cada vuelta comprueba que, al recargar, ese worker seguía contestando lo de antes: así fue en las ${recargas.length}.

${tabla(
  ["Código", "Atraso", "«Confirmar mi orden» tarda más de 15 s", "El peor", "Los cuatro platillos tardan más de 15 s", "El peor"],
  casosDeRecarga.map((l) => [`${l[0].copia ? "\`master\`" : "La rama"}, \`${l[0].codigo}\``, `${n(l[0].atrasoMs / 1000)} s`, deMas(l, "boton_ms"), elPeor(l, "boton_ms"), deMas(l, "completa_ms"), elPeor(l, "completa_ms")]),
)}

Una de las de \`master\`: ${unaVieja.lecturas.map((l) => `a los ${n(l.ms)} ms, ${l.estado}${l.platillos === null ? "" : l.platillos === 0 ? " sin orden" : ` con ${l.platillos} platillos`}`).join("; ")}. Hasta el latido, la hoja dice «Todavía no has agregado nada», y «no tengo orden» también borra la copia que el teléfono guarda para cuando se recarga (\`comensal/orden/useOrden.ts\`, AC-10.3). La orden nunca se perdió en el servidor. Ahora la primera lectura ya dice qué versión espera, la que trajo la línea al abrirse, y la contesta la base.

**Con el atraso provocado:** no es una frecuencia de la vida real, y no se sabe si ésta fue la causa del paso K que salió rojo en la corrida 51803657282 de la CI. El guion agrega los platillos por la API desde la página, sin tocar los botones. La prueba de esta secuencia es «pedir y recargar, con las lecturas en el worker atrasado» (\`frontend/src/compartido/eventos/dos-workers.test.tsx\`).

`;

const texto = `# La lectura dice qué versión espera (T-4.87)

Escrito por [\`2026-12-25-version-esperada/informe.mjs\`](2026-12-25-version-esperada/informe.mjs) con las corridas de [\`salidas/\`](2026-12-25-version-esperada/salidas/). El «antes» es \`master\` en \`0bdb8b5\` y el «después», la rama de la tarea en \`552c577\`, antes de la ronda de revisión; lo medido después de ella lo dice. Todo se midió el 25 de diciembre de 2026 en el contenedor de la sesión: dos workers de uvicorn en los núcleos 0 y 1, los robots en el 2 y PostgreSQL 16 sin fijar. **No es Railway:** sirve para comparar el antes y el después.

## Con un worker atrasado 700 ms, en el navegador

Los pasos nuevos de \`verificar-eventos.mjs\` y \`verificar-personal.mjs\`, tal como salieron con el código de antes. El paso L se repitió en la sesión con el guion corregido: en la CI le faltaba un toque en la pantalla y sin él ningún navegador deja sonar, así que su «sonar» no decía nada.

${salida("guiones-antes.txt").trim().split("\n").map((l) => `- ${l}`).join("\n")}

El plazo es de 5 s (AC-40.2 y AC-13.4). \`null\` es que no pasó en los 30 s que espera el guion. Con el código nuevo, en verde en los dos motores:

${salida("guiones-despues.txt").trim().split("\n").map((l) => `- ${l}`).join("\n")}

**Un verde que no prueba nada también es rojo.** Los pasos comprueban que el otro worker seguía contestando lo de antes 100 ms después de la escritura, y que le tocó alguna lectura que decía qué versión espera. Con un servidor que no mira la versión, lo que sale es distinto según haya atraso o no:

${salida("guiones-control.txt").trim().split("\n").map((l) => `- ${l}`).join("\n")}

${seccionRonda}${seccionSegunda}${seccionRecarga}## Una sala llena

Escenario \`sabado\`: ${P.restaurantes} restaurante, ${P.mesas} mesas, ${P.por_mesa} por mesa, ${P.pantallas} pantallas del personal, ${salas[0].d.duracion_s} s de medida tras ${salas[0].d.calentar_s} s de calentar. «A la base por no traer la versión» son las lecturas que este cambio añade: la copia del worker era vigente y no era la esperada.

${tabla(
  ["Corrida", "Peticiones", "Errores", "CPU de la API (2 núcleos)", "Peor tramo de 5 s", "PostgreSQL (1 núcleo)", "Lecturas del piso", "… a la base por no traer la versión", "Lecturas de la mesa", "… a la base por no traer la versión", "Sentencias SQL"],
  salas.map((s) => [s.quien, n(s.d.peticiones), s.errores, `${n(s.d.cpu.api_pct_de_2_nucleos)} %`, `${n(s.d.cpu.api_pct_pico_5s)} %`, `${n(s.d.cpu.pg_pct_de_1_nucleo)} %`, n(s.piso), n(s.pisoForzadas), n(s.mesa), n(s.mesaForzadas), n(s.sql)]),
)}

En las corridas de «Después», las lecturas que fueron a la base por esto son ${pct(total(despues, "pisoForzadas"), total(despues, "piso"))} del piso y ${pct(total(despues, "mesaForzadas"), total(despues, "mesa"))} de la mesa; con la ronda de revisión, ${pct(total(conRonda, "pisoForzadas"), total(conRonda, "piso"))} y ${pct(total(conRonda, "mesaForzadas"), total(conRonda, "mesa"))}.

${salas.some((s) => s.errores !== "0") ? `Un «→ 0» es una petición sin respuesta; de ésa no quedó el código. Lo más probable es el fallo del robot que sí se comprobó con \`corte.mjs\`: reutilizar una conexión justo cuando uvicorn la cierra por llevar 5 s quieta. Reutilizándolas, ${reutilizadas.fallos.length} fallos en ${reutilizadas.rafagas} ráfagas, ${reutilizadas.fallos.every((l) => l === "ERROR ECONNRESET reusada true") ? "todos \`ECONNRESET\` en una conexión reutilizada" : "DE VARIAS CLASES"}; con conexiones nuevas, ${nuevas.fallos.length} en ${nuevas.rafagas}.\n\n` : ""}**Cuánto tarda otro comensal en ver lo que alguien agregó**, mirando si ya lo tiene en su pantalla y no sólo si leyó:

${tabla(
  ["Corrida", "Cambios vistos", "p50", "p95", "p99", "El peor", "Sin verse en 60 s"],
  salas.map((s) => [s.quien, n(s.visto.n), `${n(s.visto.p50)} ms`, `${n(s.visto.p95)} ms`, `${n(s.visto.p99)} ms`, `${n(s.visto.max)} ms`, n(s.visto.atrasados_60s)]),
)}

${seccionPares}## Un corte masivo

Escenario \`lineas\`: un \`SIGHUP\` al maestro de uvicorn reemplaza los dos workers, como un despliegue, y todas las líneas se caen y vuelven con la memoria vacía.

${tabla(
  ["Corrida", "Líneas abiertas", "Todas de vuelta", "Errores", "Lecturas de la mesa", "La lectura más lenta", "Conexiones tomadas a la vez por un worker", "Peor tramo de 5 s de CPU"],
  corridas("lineas").map(({ quien, d }) => [quien, n(d.extra.lineas_abiertas_al_redesplegar), `${n(d.extra.reconexion_s)} s`, errores(d), n(d.contadores["peticion GET /p/sesion"]), `${n(Math.max(d.clases.lectura.max, d.clases.condicional_304.max))} ms`, n(d.contadores["max conexiones"]), `${n(d.cpu.api_pct_pico_5s)} %`]),
)}

El pool de cada worker admite 20 conexiones (\`DB_POOL_SIZE\` más \`DB_MAX_OVERFLOW\`, \`app/core/config.py\`) y se llena igual antes que después; lo que no pasa es que alguien se quede sin la suya: eso daría 503 a los 5 s (\`POOL_TIMEOUT_SEGUNDOS\`) y contaría como error.

**Lo peor que se puede pedir de golpe** (\`corte.mjs\`): ${n(cortes[0].comensales)} comensales en 80 mesas y ${n(cortes[0].personal)} personas del personal leen en el mismo instante. En el segundo caso esperan una versión que ningún worker tiene, así que toda mesa va a la base; un corte de verdad reparte las vueltas en su ventana de reconexión y no llega aquí.

${tabla(
  ["Corrida", "Caso", "Vuelta", "Respuestas", "p50", "La última", "Mesas leídas de la base", "Conexiones tomadas a la vez, máximo desde que arrancó"],
  cortes.map((c) => [QUIEN[c.etiqueta], c.caso, c.vuelta, Object.entries(c.estados).map(([k, v]) => `${v} con ${k}`).join(", "), `${n(c.p50_ms)} ms`, `${n(c.ultima_ms)} ms`, n(c.mesas_leidas_de_la_base), n(c.max_conexiones)]),
)}

**Un solo worker y un aviso a mitad** ([\`pruebas/carga/rafaga.py\`](../../../pruebas/carga/rafaga.py), la receta de T-4.30 para agotar el pool): ${rafagas[0].simultaneas} \`GET /op/mesas\` a la vez en un restaurante y ${rafagas[0].vecinas} en el de al lado, ${rafagas[0].vueltas} vueltas.

${tabla(
  ["Corrida", "Caso", "Restaurante", "Respuestas", "p50", "p95", "La peor"],
  rafagas.flatMap((f) => ["objetivo", "vecino"].map((q) => [QUIEN[f.fase], f.version_inventada ? "con una versión que nadie tiene" : "sin decir qué espera", q === "objetivo" ? "el de la ráfaga" : "el de al lado", Object.entries(f[q].estados).map(([k, v]) => `${v} con ${k}`).join(", "), `${n(f[q].p50_ms)} ms`, `${n(f[q].p95_ms)} ms`, `${n(f[q].max_ms)} ms`])),
)}

## Un cliente en bucle

\`bucle.mjs\`: una persona pide \`GET /op/mesas\` 20 veces por segundo durante 12 s.

${tabla(
  ["Corrida", "Caso", "Respuestas", "p50", "p95", "CPU de la API por petición", "Fotos leídas de la base"],
  bucles.map((b) => [QUIEN[b.etiqueta], b.caso, Object.entries(b.estados).map(([k, v]) => `${v} con ${k}`).join(", "), `${n(b.p50_ms)} ms`, `${n(b.p95_ms)} ms`, `${n(b.cpu_ms_por_peticion)} ms`, n(b.leidas_de_la_base)]),
)}

Inventar versiones no da una lectura de la base por petición: una foto que empezó a leerse hace menos de 0.25 s sirve para todas (\`PUERTA_VERSION_S\`).

## Mutación → prueba que cae

Cada una cambia una línea del código, corre las pruebas de alrededor y la restaura. ${mutaciones.length} en total, y todas caen; se nombra una de las que caen.

${tabla(["Lado", "Mutación", "Caen", "Una de ellas"], mutaciones.map(([lado, m, caen, prueba]) => [lado, m, caen, prueba]))}

## Cómo se repite

La base se siembra con \`scripts/sembrar_carga.py\` y la API se arranca con \`pruebas/carga/instrumentada.py\` (skill \`/carga\`). El manifiesto lleva credenciales de prueba y no se guarda aquí. Para el «antes», la API sale de un \`git worktree\` en \`0bdb8b5\` (\`CARGA_RAIZ\`) y los robots de \`lib/\` son los de ese commit con la medida por contenido añadida. El teléfono de antes contra el servidor nuevo es \`CARGA_TELEFONO_DE_ANTES=1\`.

La recarga del comensal prepara su propio servidor: \`node recarga.mjs <salida.jsonl>\` mide este árbol y \`node recarga.mjs <salida.jsonl> <otra copia>\`, el servidor y el teléfono de otra copia del repositorio con su \`frontend/dist\` construido.
`;
fs.writeFileSync(`${AQUI}.md`, texto);
