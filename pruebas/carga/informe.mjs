// Genera el informe de la carga local de T-4.4 desde las líneas JSON de las corridas: ninguna cifra
// a mano (regla de Calvin del 14 de noviembre de 2026). Sin dependencias: Node 22.
//
//   node pruebas/carga/informe.mjs --datos docs/plan/perf/2026-12-19-carga-local-datos.jsonl \
//        > docs/plan/perf/2026-12-19-carga-local.md
//
// El archivo de datos junta, una por línea: las corridas de `carga.mjs` (con su `etiqueta`), las de
// `explicar.py` (`tipo: consulta` y `tipo: base`; con `--fase`, `consulta_fase`, `sentencias` y
// `base_fase`), las de `avalancha.py` (`tipo: avalancha`), las de `registro.py` (`tipo: registro`),
// la serie del 24 de diciembre (registro B19: `contexto` y `cola` con `B19-24dic`, corridas `b24-…`),
// una `tipo: cola` por cola añadida después (decisión, commit y hora del arranque de la API) y una
// `tipo: contexto` por máquina (commits, máquina; la de T-4.30 lleva `tarea`). La sección de T-4.30
// sólo sale con su contexto y sus dos colas («antes» y «después») y sus corridas `t430-<fase>-…`. Los SLO son los de 02 §10.2; el tope de CPU, el margen de
// diseño del modelo de capacidad (70 %) y los de las verificaciones 3 y 5 del ADR-018 (85 %).
import fs from "node:fs";

const a = Object.fromEntries(
  process.argv.slice(2).reduce((acc, v, i, arr) => {
    if (v.startsWith("--")) acc.push([v.slice(2), arr[i + 1] && !arr[i + 1].startsWith("--") ? arr[i + 1] : "1"]);
    return acc;
  }, []),
);
const lineas = fs.readFileSync(a.datos, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const corridas = new Map(lineas.filter((l) => l.escenario).map((l) => [l.etiqueta, l]));
const consultas = lineas.filter((l) => l.tipo === "consulta");
const base = lineas.find((l) => l.tipo === "base");
const avalanchas = lineas.filter((l) => l.tipo === "avalancha");
const contexto = lineas.find((l) => l.tipo === "contexto" && !l.tarea) ?? {};
// Las constantes del código que cita el informe (revisión de T-4.4, M9): ninguna va a mano.
const K = lineas.find((l) => l.tipo === "constantes");
// Las de la última medición (las de T-4.30 y su ronda de revisión): la primera es la de T-4.4.
const K30 = lineas.findLast((l) => l.tipo === "constantes");
if (!K) throw new Error("faltan las constantes del código: uv run python -m pruebas.carga.constantes >> <datos>");
const nombreDatos = a.datos.split("/").pop();

// ---- SLO de 02 §10.2 ----
export const SLO = {
  condicional_304: { p95: 30, p99: 80 },
  lectura: { p95: 150, p99: 400 },
  escritura: { p95: 300, p99: 800 },
  visible: { p95: 1000 },
  tasa_5xx: 0.001,
  cpu: 70,
};

const f = (x, d = 0) => (x === null || x === undefined || Number.isNaN(x) ? "—" : Number(x).toLocaleString("es-MX", { minimumFractionDigits: d, maximumFractionDigits: d }));
const ms = (x) => (x === null || x === undefined ? "—" : x >= 1000 ? `${f(x / 1000, 2)} s` : `${f(x, x < 0.1 ? 3 : x < 10 ? 1 : 0)} ms`);
const n = (x) => Number(x).toLocaleString("es-MX", { maximumFractionDigits: 3 });
const marca = (ok) => (ok === null ? "—" : ok ? "sí" : "**no**");

function evaluar(c) {
  if (!c) return null;
  const k = c.clases ?? {};
  const v = c.visible ?? {};
  const r = {
    c304_p95: k.condicional_304 ? k.condicional_304.p95 <= SLO.condicional_304.p95 : null,
    c304_p99: k.condicional_304 ? k.condicional_304.p99 <= SLO.condicional_304.p99 : null,
    lectura_p95: k.lectura ? k.lectura.p95 <= SLO.lectura.p95 : null,
    lectura_p99: k.lectura ? k.lectura.p99 <= SLO.lectura.p99 : null,
    escritura_p95: k.escritura ? k.escritura.p95 <= SLO.escritura.p95 : null,
    escritura_p99: k.escritura ? k.escritura.p99 <= SLO.escritura.p99 : null,
    visible_comensal: v.comensal?.n ? v.comensal.p95 <= SLO.visible.p95 : null,
    // En modo degradado el piso se entera al siguiente sondeo de 5 s (02 §6): ahí el límite es
    // el intervalo más una lectura, no el segundo de la línea.
    visible_piso: v.piso?.n ? v.piso.p95 <= (c.etiqueta === "personal-degradado" ? 5000 + SLO.lectura.p95 : SLO.visible.p95) : null,
    errores: c.tasa_5xx < SLO.tasa_5xx,
    cpu: c.cpu ? c.cpu.api_pct_de_2_nucleos <= SLO.cpu : null,
  };
  r.todos = Object.values(r).every((x) => x !== false);
  return r;
}

const NOMBRES_SLO = {
  c304_p95: "304 p95",
  c304_p99: "304 p99",
  lectura_p95: "lecturas p95",
  lectura_p99: "lecturas p99",
  escritura_p95: "escrituras p95",
  escritura_p99: "escrituras p99",
  visible_comensal: "visible comensal",
  visible_piso: "visible piso",
  errores: "5xx",
  cpu: "CPU",
};
const fallidos = (e) => Object.entries(e).filter(([k, v]) => v === false && k !== "todos").map(([k]) => NOMBRES_SLO[k] ?? k);
const veredicto = (e) => (e.todos ? "sí" : `**no** (${fallidos(e).join(", ")})`);

const comensales = (c) => (c?.params?.restaurantes ?? 0) * (c?.params?.mesas ?? 0) * (c?.params?.por_mesa ?? 0);
const pantallas = (c) => (c?.params?.restaurantes ?? 0) * (c?.params?.pantallas ?? 0);

function filaSlo(nombre, c) {
  if (!c) return `| ${nombre} | sin corrida | | | | | | | |`;
  const k = c.clases ?? {};
  const v = c.visible ?? {};
  const e = evaluar(c);
  const par = (x) => (x ? `${ms(x.p95)} / ${ms(x.p99)}` : "—");
  return `| ${nombre} | ${par(k.condicional_304)} | ${par(k.lectura)} | ${par(k.escritura)} | ${ms(v.comensal?.p95)} | ${ms(v.piso?.p95)} | ${f(c.tasa_5xx * 100, 3)} % | ${c.cpu ? `${f(c.cpu.api_pct_de_2_nucleos, 1)} % (pico ${f(c.cpu.api_pct_pico_5s, 0)} %)` : "—"} | ${veredicto(e)} |`;
}

const out = [];
const p = (...x) => out.push(...x);

// ---- Encabezado ----
const registros = lineas.filter((l) => l.tipo === "registro");
const regIni = registros[0]?.desde;
const regCtx = regIni ? regIni.slice(11, 16) : null;
const regCorr = registros[0]?.corridas ?? [];
const colaB19 = lineas.find((l) => l.tipo === "cola" && l.decision === "B19");
p(
  "# Carga local y ajuste (T-4.4)",
  "",
  `**Fecha:** 19 de diciembre de 2026 · **Tarea:** T-4.4 · **Datos:** [\`${nombreDatos}\`](${nombreDatos}) (una línea JSON por corrida, salida tal cual de los generadores) · **Este informe lo escribe** [\`pruebas/carga/informe.mjs\`](../../../pruebas/carga/informe.mjs) **con esos datos: ninguna cifra está escrita a mano.**`,
  "",
  `**Dónde se midió** [medida local]: ${contexto.nucleos ? `el contenedor de la sesión, con ${f(contexto.nucleos)} núcleos (${contexto.cpu}) y ${f(contexto.memoria_gb, 1)} GB` : "el contenedor de la sesión"}; la API con \`uvicorn --workers 2\` fijada a los núcleos 0 y 1 (\`taskset\`), el generador en el núcleo 2 y PostgreSQL ${contexto.postgres ?? "16"} local sin fijar. **Sin Cloudflare ni Railway:** las cifras de red, del borde y de la regla de tasa por IP son las del origen; lo de staging queda en «Lo que falta en staging». **Antes** = el commit base \`${contexto.commit_antes ?? "?"}\` (rama \`master\` más la nota de lanzamiento); **después** = la rama \`agente/T-4.4-carga-y-ajuste\` con los ajustes de este informe${regCtx ? `. Los ajustes 5 y 6 sólo actúan en una reconexión masiva y seguro los tienen las corridas de la cola de los ajustes (desde las ${regCtx} UTC: ${regCorr.map((et) => `\`${et}\``).join(", ")}); ninguna corrida tiene el 8, que sólo cambia el plan de una sentencia (lo mide \`explicar.py\`, «Consultas críticas»)` : ""}. ${colaB19 ? `Las corridas de restaurantes de 40 mesas que pidió la decisión B19 corren aparte, sobre el commit \`${colaB19.commit}\` (la ronda 1 de revisión, con su regla de «sólo una foto recién leída rechaza»), desde las ${colaB19.desde.slice(11, 16)} UTC del ${colaB19.desde.slice(8, 10)}. ` : ""}Base: \`carta_carga_t44\`, sembrada con [\`scripts/sembrar_carga.py\`](../../../scripts/sembrar_carga.py).`,
  "",
  "**Generadores:** [`pruebas/carga/carga.mjs`](../../../pruebas/carga/carga.mjs) (robots que hacen lo que hace la app: el personal con aparato autorizado y PIN da la llave, los comensales entran con ella, piden, confirman, cierran su cuenta; las pantallas leen con su ETag en cada aviso de su línea como `canal.ts`), [`pruebas/carga/explicar.py`](../../../pruebas/carga/explicar.py) (`EXPLAIN ANALYZE` del SQL que emiten las rutas calientes) y [`pruebas/carga/avalancha.py`](../../../pruebas/carga/avalancha.py) (la avalancha de avisos con el `Canal` real). k6 no corre en la sesión de nube y no tiene SSE (04 §11, fila de T-4.4): el generador en Node lo sustituye.",
  "",
);

// ---- T-4.30: la foto del piso en una lectura por restaurante ----
// Sólo con los datos de T-4.30: su `contexto`, sus dos `cola` («antes» y «después») y sus corridas
// `t430-<fase>-…`; las sentencias, de `explicar.py --fase` (`sentencias`, `consulta_fase`).
const ctx30 = lineas.find((l) => l.tipo === "contexto" && l.tarea === "T-4.30");
const cola30 = (fase) => lineas.find((l) => l.tipo === "cola" && l.decision === "T-4.30" && l.fase === fase);
const [cola30a, cola30d, cola30p] = [cola30("antes"), cola30("despues"), cola30("primera")];
const corrida30 = (fase, et) => corridas.get(`t430-${fase}-${et}`);
const mixtos30 = (fase) =>
  [...corridas.values()]
    .filter((c) => new RegExp(`^t430-${fase}-mixto-\\d+x40$`).test(c.etiqueta ?? ""))
    .sort((x, y) => x.params.restaurantes - y.params.restaurantes);
// El umbral de una serie que sube de 1 en 1 y se corta en la primera que no cumple (un mixto de 3
// corrido después del corte, sólo por sus contadores, no cuenta para el umbral).
function umbral30(serie) {
  const primero = serie.find((c) => !evaluar(c).todos) ?? null;
  const tope = serie.filter((c) => evaluar(c).todos && (!primero || c.params.restaurantes < primero.params.restaurantes)).at(-1) ?? null;
  return { primero, tope };
}
const umbral30a = umbral30(mixtos30("antes")), umbral30d = umbral30(mixtos30("despues"));
const sentencias30 = (fase) => new Map(lineas.filter((l) => l.tipo === "sentencias" && l.fase === fase).map((l) => [l.ruta, l]));
const enBase30 = (fase, ruta) =>
  lineas
    .filter((l) => l.tipo === "consulta_fase" && l.fase === fase && l.ruta === ruta && l.explicable)
    .reduce((s, q) => s + q.planeacion_ms + q.ejecucion_ms, 0);
const sumar = (c, prefijo) => Object.entries(c ?? {}).filter(([k]) => k.startsWith(prefijo)).reduce((s, [, v]) => s + v, 0);
const textoUmbral30 = (u) =>
  u.tope
    ? `${unoOVarios(u.tope.params.restaurantes)} de 40 mesas${u.primero ? ` (con ${n(u.primero.params.restaurantes)} ya no: ${fallidos(evaluar(u.primero)).join(", ")})` : " (ninguna falló)"}`
    : u.primero
      ? `ninguno de 40 mesas (con ${n(u.primero.params.restaurantes)}: ${fallidos(evaluar(u.primero)).join(", ")})`
      : "sin corridas";
const t430 = Boolean(ctx30 && cola30a && cola30d);

// ---- 24 de diciembre: el código de ese día, sin instrumentar, en otra máquina (registro B19) ----
// Su `contexto` y su `cola` llevan `B19-24dic`; las corridas, `b24-mixto-<N>x40`, y las de una sola
// IP, `b24-una-ip-<N>x40` (`carga.mjs --ip una`).
const ctx24 = lineas.find((l) => l.tipo === "contexto" && l.tarea === "B19-24dic");
const cola24 = lineas.find((l) => l.tipo === "cola" && l.decision === "B19-24dic");
const serieDe24 = (patron) =>
  [...corridas.values()].filter((c) => patron.test(c.etiqueta ?? "")).sort((x, y) => x.params.restaurantes - y.params.restaurantes);
const mixtos24 = serieDe24(/^b24-mixto-\d+x40$/), unaIp24 = serieDe24(/^b24-una-ip-\d+x40$/);
const umbral24 = umbral30(mixtos24);
const b24 = Boolean(ctx24 && cola24 && mixtos24.length);
const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

// ---- Resultado ----
const barrido = [...corridas.values()].filter((c) => c.etiqueta?.startsWith("barrido-")).sort((x, y) => x.params.restaurantes - y.params.restaurantes);
const caben = barrido.filter((c) => evaluar(c).todos);
const tope = caben.length ? caben.at(-1) : null;
const primeroQueFalla = barrido.find((c) => !evaluar(c).todos) ?? null;
p("## Resultado", "");
if (tope) {
  p(
    `- **El umbral del «sábado de quincena» con 2 workers (registro B11): ${tope.params.restaurantes} restaurantes Chef al tope** (${f(comensales(tope))} comensales con la app abierta y ${f(pantallas(tope))} pantallas del personal), con todos los SLO de 02 §10.2 en verde y la CPU en ${f(tope.cpu.api_pct_de_2_nucleos, 1)} % de los 2 núcleos.${primeroQueFalla ? ` Con ${primeroQueFalla.params.restaurantes} ya no cumple (${fallidos(evaluar(primeroQueFalla)).join(", ")}), con la CPU media en ${f(primeroQueFalla.cpu.api_pct_de_2_nucleos, 1)} % y el peor tramo de 5 s en ${f(primeroQueFalla.cpu.api_pct_pico_5s, 0)} %: **lo que manda es la ráfaga de la sala entera en la misma fase, no la media**.` : " Ningún punto del barrido falló: el umbral es al menos ése."} Sustituye la cifra del modelo de noviembre (148 restaurantes gratuitos típicos), que nunca se midió. Es **local** (sin la red ni el reparto de Railway): la confirma la corrida de staging.`,
  );
} else if (barrido.length) {
  p(`- **Ningún punto del barrido cumple todos los SLO** (el menor: ${barrido[0].params.restaurantes} restaurantes).`);
}
const mixtos = [...corridas.values()]
  .filter((c) => /^mixto-\d+x40$/.test(c.etiqueta ?? ""))
  .sort((x, y) => x.params.restaurantes - y.params.restaurantes);
const primero40 = mixtos.find((c) => !evaluar(c).todos) ?? null;
const tope40 = mixtos.filter((c) => evaluar(c).todos && (!primero40 || c.params.restaurantes < primero40.params.restaurantes)).at(-1) ?? null;
const antesDeB19 = (c) => Boolean(colaB19) && new Date(c.inicio) < new Date(colaB19.desde);
const unoOVarios = (k) => `${n(k)} ${k === 1 ? "restaurante" : "restaurantes"}`;
if (mixtos.length) {
  const linea = (c) => `con ${c.params.restaurantes} a la vez${antesDeB19(c) ? " (de la cola de los ajustes, antes de la ronda 1)" : ""} (${f(comensales(c))} comensales, ${f(pantallas(c))} pantallas) ${evaluar(c).todos ? "**cumple**" : `**no cumple** (${fallidos(evaluar(c)).join(", ")})`}, con la CPU en ${f(c.cpu?.api_pct_de_2_nucleos, 1)} % (pico ${f(c.cpu?.api_pct_pico_5s, 0)} %) y el cambio visible p95 en ${ms(c.visible?.comensal?.p95)} el comensal y ${ms(c.visible?.piso?.p95)} el piso`;
  const m0 = mixtos[0].params;
  const umbral = tope40
    ? `**${unoOVarios(tope40.params.restaurantes)} de 40 mesas a la vez ${tope40.params.restaurantes === 1 ? "cumple" : "cumplen"} todos los SLO de 02 §10.2**${primero40 ? `; con ${n(primero40.params.restaurantes)} ya no` : " (ninguna corrida falló: el umbral es al menos ése)"}`
    : `**ni uno de 40 mesas cumple todos los SLO de 02 §10.2** (con ${n(mixtos[0].params.restaurantes)}: ${fallidos(evaluar(mixtos[0])).join(", ")})`;
  p(`- **Restaurantes de 40 mesas** (el mixto realista de 02 §10.3: ${n(m0.pantallas)} pantallas del personal cada uno, ${n(m0.por_mesa)} comensales por mesa, ciclo de ${n(m0.ciclo_s / 60)} min y la sala entera en la misma fase; la serie 1, 2, 3… la pidió la decisión B19 de Calvin [documento: registro de decisiones, B19]): ${umbral}. Las corridas, de menos a más: ${mixtos.map(linea).join("; ")}. Lo que manda es la foto del piso, que cada escritura de un comensal obliga a rearmar y que crece con las mesas («Palancas que quedan», 1).`);
}
if (t430) {
  p(`- **Con la foto del piso en una lectura por restaurante (T-4.30)**, medido en la máquina de esa tarea, no en la de la serie de B19 (sección «La foto del piso en una lectura por restaurante»): antes, ${textoUmbral30(umbral30a)}; **después, ${textoUmbral30(umbral30d)}**.${umbral30d.tope && umbral30d.tope.params.restaurantes > 2 ? "" : " No pasa de 2: lo que lo frena, en esa sección. **El límite oficial sigue en 2 restaurantes de 40 mesas** (el de la serie de B19, arriba), y la tarjeta B19 vuelve a Calvin con estas cifras."}`);
}
if (b24) {
  p(`- **Con el código del 24 de diciembre** (sección «40 mesas con el código del 24 de diciembre»): ${textoUmbral30(umbral24)}, en otro contenedor. El límite que cuenta para vender sigue en 2 [documento: registro B19] hasta medirlo en staging.`);
}
p(
  `- **Restaurante Chef al tope** [documento: decisión de Calvin del 21 de noviembre, 04 §11]: 6 mesas, el dueño y 3 meseros (3 pantallas del personal con su línea), 50 platillos. **Sábado de quincena** [supuesto, cota alta]: todas las mesas ocupadas a la vez y sin descanso entre grupos, ${n(barrido[0]?.params.por_mesa ?? 0)} comensales por mesa (el máximo del perfil «chico» del simulador de uso: 1.8–2.3–3.0 personas por mesa, \`docs/research/2026-11-13-simulador-de-uso.py\`), todos con la app abierta, y el ciclo de la mesa comprimido a ${n((barrido[0]?.params.ciclo_s ?? 0) / 60)} min (de la llave a la mesa limpia; el simulador da 20–35 min para un chico) para que la fase de armado dé ≈ 3 escrituras por minuto por mesa, el pico de «toda la sala armando a la vez» del ADR-018. Todas las mesas empiezan en el primer minuto (la sala entera en la misma fase) y la ventana de medición es un ciclo entero (${n((barrido[0]?.duracion_s ?? 0) / 60)} min, ${barrido[0]?.calentar_s != null ? `después de ${n(barrido[0].calentar_s / 60)} min de calentamiento` : "después del calentamiento"}): cada punto pasa por el armado, la comanda, el cobro y la mesa limpia de todas las mesas a la vez. El barrido sube desde 20 mientras cumple y, si 20 no cumple, baja (15, 10, 5) hasta el primero que cumple.`,
  "",
);

// ---- T-4.30: la sección ----
if (t430) {
  const previos30 = lineas.filter((l) => l.escenario && l.etiqueta?.startsWith("previo-t430-"));
  p(
    "## La foto del piso en una lectura por restaurante (T-4.30)",
    "",
    `**Fecha:** ${Number(cola30d.desde.slice(8, 10))} de ${MESES[Number(cola30d.desde.slice(5, 7)) - 1]} de ${cola30d.desde.slice(0, 4)} · **Tarea:** T-4.30 · los mismos datos y el mismo generador que el resto del informe.`,
    "",
    `**Qué cambió** (decisión B19 de Calvin, palanca b de «Palancas que quedan»; código en \`app/services/comanda.py\`): la foto del piso ya no lee mesa por mesa, sino con una sentencia por tabla para todo el restaurante (las mesas con su sesión viva, su última comanda y quién la marcó; los comensales con su orden; las llamadas; las llaves en curso; las dudas), y de la misma lectura salen las comandas pendientes de \`GET /op/comandas\`, que se arman a lo sumo una vez por foto. En cada worker, una lectura en curso sirve a las peticiones del mismo restaurante que llegan mientras se hace, **sólo si su generación es la que ven al llegar** (ningún aviso ni escritura llegó a ese worker desde que la lectura tomó la suya); la generación se sigue tomando antes de leer y una foto que se esperó no rechaza a nadie (quien no pasa con ella, relee). Desde la ronda 1 de revisión, **quien va a leer consigue antes su conexión del pool y sólo después se anuncia** (vuelve a mirar la memoria y la lectura en curso tras la cola), así que nadie espera a quien espera el pool; la espera tiene un plazo de ${n(K30.plazo_lectura_ajena_s)} s [supuesto] y quien vence ocupa el sitio de la lectura colgada; sólo se comparte con la escucha de avisos sana, y si la lectura esperada falla, una sola lectura más sirve a todos los que esperaban. Sin migración ni disparador nuevo. El cuerpo, el \`ETag\` y la versión de cada lectura del piso son los de antes: los compara \`tests/integration/test_foto_del_piso_igual.py\` contra el código del commit base, sobre la semilla y sobre un restaurante de 40 mesas con todas las fases.`,
    "",
    `**Dónde se midió** [medida local]: el contenedor de esta sesión, con ${f(ctx30.nucleos)} núcleos (${ctx30.cpu}) y ${f(ctx30.memoria_gb, 1)} GB, PostgreSQL ${ctx30.postgres}, con la misma disposición que el resto del informe (2 workers en los núcleos 0 y 1, el generador en el 2) y la base \`${ctx30.base}\`. El «antes» es \`${cola30a.commit}\`, \`master\` sin T-4.30 (desde las ${cola30a.desde.slice(11, 16)} UTC), y el «después», \`${cola30d.commit}\`, la rama de T-4.30 con la ronda 1 de revisión y ese mismo \`master\` (desde las ${cola30d.desde.slice(11, 16)} UTC), los dos en la misma sesión y con los mismos parámetros que la serie de B19. La serie de B19 de arriba se midió en otra máquina (${contexto.cpu ?? "?"}), así que esta sección compara el «después» con el «antes» de esta máquina, no con aquélla.${(umbral30a.tope?.params.restaurantes ?? 0) === (tope40?.params.restaurantes ?? 0) ? ` El «antes» de esta máquina reproduce el umbral de B19 (${textoUmbral30(umbral30a)}).` : ` **El «antes» de esta máquina no reproduce el umbral de B19** (allá, ${tope40 ? `${unoOVarios(tope40.params.restaurantes)} de 40 mesas` : "ninguno"}; aquí, ${textoUmbral30(umbral30a)}): esta máquina es más lenta con la misma carga, y el umbral de T-4.30 se lee contra el «antes» de aquí.`}${previos30.length ? ` No cuentan, y están en «Corridas que están en los datos y no cuentan»: ${[previos30.some((c) => c.etiqueta.startsWith("previo-t430-antes-")) ? "una primera cola del «antes» que corrió junto a la suite" : null, previos30.some((c) => c.etiqueta.startsWith("previo-t430-c873060-")) ? "el «antes» de la primera medición, con el commit base `c873060`, anterior a T-4.28 y T-4.29" : null, previos30.some((c) => c.etiqueta.startsWith("previo-t430-primera-")) ? `el «después» de la primera versión${cola30p ? ` (\`${cola30p.commit}\`)` : ""}, con la lectura compartida que podía agotar el pool (ronda 1 de revisión, punto 1)` : null].filter(Boolean).join("; ")}.` : ""}`,
    "",
  );
  // Sentencias por ruta.
  const sa = sentencias30("antes"), sd = sentencias30("despues");
  const baseA = lineas.find((l) => l.tipo === "base_fase" && l.fase === "antes"), baseD = lineas.find((l) => l.tipo === "base_fase" && l.fase === "despues");
  const rutasPiso = [...sa.keys()].filter((r) => /\/op\/(mesas|comandas)/.test(r));
  if (rutasPiso.length && sd.size) {
    const sinIndiceD = lineas.filter((l) => l.tipo === "consulta_fase" && l.fase === "despues" && (l.seq_scan_sin_opcion ?? []).length);
    p(
      `**Sentencias por petición** (\`explicar.py --fase\`, una petición de cada ruta con la memoria del piso vacía antes de cada una, sobre la misma base${baseD ? ` de ${f(baseD.restaurantes)} restaurantes y ${f(baseD.mesas)} mesas` : ""}; cuenta también las de la autenticación del aparato y de la persona). «En la base» es la suma de la planeación y la ejecución de cada sentencia distinta según \`EXPLAIN ANALYZE\` (que planea cada vez; la API reutiliza la sentencia preparada), sin la ida y vuelta de cada una:`,
      "",
      "| Ruta | Sentencias antes | Sentencias después | En la base antes | En la base después |",
      "|---|---|---|---|---|",
    );
    const cuenta = (x) => (x ? `${f(x.ejecutadas)} (${f(x.distintas)} distintas)` : "—");
    for (const r of rutasPiso) p(`| \`${r}\` | ${cuenta(sa.get(r))} | ${cuenta(sd.get(r))} | ${ms(enBase30("antes", r))} | ${ms(enBase30("despues", r))} |`);
    p(
      "",
      `\`GET /op/comandas\` sola, con la memoria vacía, lee ahora la foto entera (y la deja en la memoria para \`GET /op/mesas\`): por eso sube sola y baja la vuelta de la pantalla, que lee las dos rutas tras cada aviso. Las demás rutas calientes no cambian de número. ${baseA && baseD ? `La más lenta de todas: ${ms(baseA.max_ejecucion_ms)} antes y ${ms(baseD.max_ejecucion_ms)} después (límite ${ms(baseD.limite_ms)}).` : ""} ${sinIndiceD.length ? `**Sin índice que la sirva:** ${sinIndiceD.map((q) => `\`${q.ruta}\``).join(", ")}.` : "Ninguna sentencia nueva se queda sin un índice que la sirva con `enable_seqscan = off`: **no hace falta un índice**."}`,
      "",
    );
  }
  // Costo con la memoria fría y caliente.
  const ca = corrida30("antes", "costo-40")?.extra?.sondas, cd = corrida30("despues", "costo-40")?.extra?.sondas;
  if (ca && cd) {
    const sqlPor = (s, rutas) => (s?.n ? rutas.reduce((x, r) => x + (s.contadores?.[`sql ${r}`] ?? 0), 0) / s.n : null);
    const filas = [
      ["op_mesas_304_frio", "`GET /op/mesas` (304) tras un aviso que invalida la foto", ["GET /op/mesas"]],
      ["op_vuelta_fria", "la vuelta de la pantalla tras un aviso: `GET /op/mesas` y `GET /op/comandas`", ["GET /op/mesas", "GET /op/comandas"]],
      ["op_mesas_304", "`GET /op/mesas` (304) con la foto en la memoria", ["GET /op/mesas"]],
      ["op_comandas_304", "`GET /op/comandas` (304) con la foto en la memoria", ["GET /op/comandas"]],
    ];
    p(
      `**El costo de \`GET /op/mesas\` con la memoria fría** (\`costo-40\`: un restaurante con ${f(corrida30("despues", "costo-40").params.mesas_vivas)} mesas vivas de ${f(corrida30("despues", "costo-40").params.por_mesa)} comensales, ${f(cd.op_mesas_304?.n)} peticiones por sonda con ${f(corrida30("despues", "costo-40").params.conc)} a la vez; las frías, ${f(cd.op_mesas_304_frio?.n)} en serie, cada una tras un \`NOTIFY\` del restaurante como el que deja cualquier escritura; la CPU es la de los dos workers entre las peticiones de la sonda):`,
      "",
      "| Sonda | Antes p50 / p95 / p99 | Después p50 / p95 / p99 | SQL por petición antes | Después | CPU por petición antes | Después |",
      "|---|---|---|---|---|---|---|",
    );
    for (const [k, nombre, rutas] of filas) {
      const [a, d] = [ca[k], cd[k]];
      if (!a || !d) continue;
      p(`| ${nombre} | ${ms(a.p50)} / ${ms(a.p95)} / ${ms(a.p99)} | ${ms(d.p50)} / ${ms(d.p95)} / ${ms(d.p99)} | ${f(sqlPor(a, rutas), 1)} | ${f(sqlPor(d, rutas), 1)} | ${ms(a.cpu_ms_por_peticion)} | ${ms(d.cpu_ms_por_peticion)} |`);
    }
    p("");
  }
  // De dónde salen las comandas, con 3 restaurantes de 40 mesas (lo que pide el brief).
  const m3a = corrida30("antes", "mixto-3x40"), m3d = corrida30("despues", "mixto-3x40");
  if (m3a?.contadores && m3d?.contadores) {
    const motivos = [...new Set([...Object.keys(m3a.contadores), ...Object.keys(m3d.contadores)].filter((k) => k.startsWith("comandas base ")))].sort();
    const fila = (nombre, fa, fd) => p(`| ${nombre} | ${f(fa(m3a.contadores))} | ${f(fd(m3d.contadores))} |`);
    p(
      `**De dónde salen las comandas y las fotos** (contadores de cada worker durante la ventana de medición del mixto de 3 restaurantes de 40 mesas, [\`pruebas/carga/instrumentada.py\`](../../../pruebas/carga/instrumentada.py); «en la base» = corrió alguna sentencia):`,
      "",
      "| | Antes | Después |",
      "|---|---|---|",
    );
    fila("`GET /op/comandas` atendidas", (c) => c["peticion GET /op/comandas"] ?? 0, (c) => c["peticion GET /op/comandas"] ?? 0);
    fila("… de la memoria del worker", (c) => sumar(c, "comandas memoria "), (c) => sumar(c, "comandas memoria "));
    fila("… armadas en la base", (c) => sumar(c, "comandas base "), (c) => sumar(c, "comandas base "));
    const MOTIVOS = {
      foto_sin_comandas: "la foto estaba en la memoria, sin sus comandas",
      foto_con_comandas: "la foto y sus comandas estaban en la memoria",
      sin_foto_invalidada_por_aviso: "no había foto: un aviso la acababa de invalidar",
      sin_foto_invalidada_por_escritura: "no había foto: una escritura en ese worker la acababa de invalidar",
      sin_foto_vencida: "no había foto: había vencido",
      sin_foto_vaciada: "no había foto: la memoria se vació (escucha caída)",
      sin_foto_nunca: "no había foto: ese worker nunca la había leído",
      sin_foto_en_vuelo: "no había foto y otra petición la estaba leyendo con otra generación",
    };
    for (const k of motivos) {
      const m = k.slice("comandas base ".length);
      fila(`… … porque ${MOTIVOS[m] ?? m.replaceAll("_", " ")}`, (c) => c[k] ?? 0, (c) => c[k] ?? 0);
    }
    fila("Sentencias de las armadas en la base (después, con las de la foto que leyeron)", (c) => sumar(c, "comandas_sql base "), (c) => sumar(c, "comandas_sql base "));
    fila("`GET /op/mesas` atendidas", (c) => c["peticion GET /op/mesas"] ?? 0, (c) => c["peticion GET /op/mesas"] ?? 0);
    fila("Fotos del piso leídas en la base (todas las rutas y la línea)", (c) => sumar(c, "foto "), (c) => sumar(c, "foto "));
    fila("… para las líneas (fuera de toda petición)", (c) => c["foto fondo"] ?? 0, (c) => c["foto fondo"] ?? 0);
    fila("Fotos que esperaron una lectura en curso", () => 0, (c) => Object.entries(c).filter(([k]) => k.startsWith("vuelo ") && k.endsWith(" memoria sin_foto_en_vuelo")).reduce((s, [, v]) => s + v, 0));
    fila("Fotos descartadas porque un aviso llegó a mitad de la lectura", (c) => c["piso descartada_por_generacion"] ?? 0, (c) => c["piso descartada_por_generacion"] ?? 0);
    fila("Sentencias SQL de la línea (fuera de toda petición)", (c) => c["sql fondo"] ?? 0, (c) => c["sql fondo"] ?? 0);
    fila("Sentencias SQL de `GET /op/mesas` y `GET /op/comandas`", (c) => (c["sql GET /op/mesas"] ?? 0) + (c["sql GET /op/comandas"] ?? 0), (c) => (c["sql GET /op/mesas"] ?? 0) + (c["sql GET /op/comandas"] ?? 0));
    p(
      "",
      "Antes, cada foto nueva llegaba sin comandas y el primer `GET /op/comandas` de cada worker las volvía a armar con sus propias consultas; sin foto en la memoria (un aviso o una escritura la acababa de invalidar) se armaban en cada petición y no se guardaban. Después, las comandas salen de la foto sin sentencias propias, y sin foto en la memoria la petición lee la foto, o espera la que ya se está leyendo.",
      "",
    );
  }
  // El umbral de 40 mesas, antes y después.
  const serieA = mixtos30("antes"), serieD = mixtos30("despues");
  if (serieA.length || serieD.length) {
    const todas = [...new Set([...serieA, ...serieD].map((c) => c.params.restaurantes))].sort((x, y) => x - y);
    const celda = (c) => (c ? `${evaluar(c).todos ? "**cumple**" : `**no** (${fallidos(evaluar(c)).join(", ")})`}; 304 p95 ${ms(c.clases?.condicional_304?.p95)}, lectura p95 ${ms(c.clases?.lectura?.p95)}, CPU ${f(c.cpu?.api_pct_de_2_nucleos, 1)} % (pico ${f(c.cpu?.api_pct_pico_5s, 0)} %), visible p95 ${ms(c.visible?.piso?.p95)} el piso` : "—");
    p(
      `**El umbral de 40 mesas, antes y después** (el mixto de 02 §10.3 con los parámetros de B19: ${n(serieD[0]?.params.pantallas ?? serieA[0]?.params.pantallas)} pantallas del personal por restaurante, ${n(serieD[0]?.params.por_mesa ?? serieA[0]?.params.por_mesa)} comensales por mesa, ciclo de ${n((serieD[0]?.params.ciclo_s ?? serieA[0]?.params.ciclo_s) / 60)} min, la sala entera en la misma fase; de 1 en 1, y el umbral es el último que cumple antes del primero que no${serieA.some((c) => umbral30a.primero && c.params.restaurantes > umbral30a.primero.params.restaurantes) || serieD.some((c) => umbral30d.primero && c.params.restaurantes > umbral30d.primero.params.restaurantes) ? `; las de ${[...new Set([...serieA, ...serieD].map((c) => c.params.restaurantes))].sort((x, y) => x - y).join(", ")} se corrieron en los dos códigos (la ronda 1 de revisión pidió las tres) y las que siguen al primer fallo sirven para comparar, no para el umbral` : ""}):`,
      "",
      "| Restaurantes de 40 mesas | Antes | Después |",
      "|---|---|---|",
    );
    for (const k of todas) p(`| ${n(k)} | ${celda(serieA.find((c) => c.params.restaurantes === k))} | ${celda(serieD.find((c) => c.params.restaurantes === k))} |`);
    p("", `**Umbral en esta máquina:** antes, ${textoUmbral30(umbral30a)}; después, **${textoUmbral30(umbral30d)}**.`);
    const pd = umbral30d.primero;
    if (pd?.rutas_304 && Object.keys(pd.rutas_304).length) {
      const rutas = Object.entries(pd.rutas_304).sort(([, x], [, y]) => y.n - x.n);
      const c = pd.contadores ?? {};
      const total = c["peticion GET /op/comandas"] ?? 0, deMemoria = sumar(c, "comandas memoria ");
      const unaMemoria = cd?.op_comandas_304, otraMaquina = corridas.get("costo-50-despues")?.extra?.sondas?.op_comandas_304;
      p(
        "",
        `**Qué frena el «después»** (${pd.etiqueta}, el primero que no cumple): ${rutas.map(([r, v]) => `\`${r}\` con ${f(v.n)} respuestas 304 y p95 ${ms(v.p95)} (p50 ${ms(v.p50)})`).join("; ")}; CPU media ${f(pd.cpu?.api_pct_de_2_nucleos, 1)} % y pico de 5 s ${f(pd.cpu?.api_pct_pico_5s, 0)} %. ${total ? `De sus ${f(total)} \`GET /op/comandas\`, ${f(deMemoria)} salieron de la memoria del worker sin ninguna sentencia de las comandas: ` : ""}el 304 ya no espera a la base, sino su turno en el worker. Cada aviso hace que las ${n(pd.params.pantallas)} pantallas de cada restaurante lean \`GET /op/mesas\` y \`GET /op/comandas\` a la vez${unaMemoria ? `, y un 304 de la memoria cuesta ${ms(unaMemoria.cpu_ms_por_peticion)} de CPU de los workers en esta máquina (sonda \`op_comandas_304\` de \`t430-despues-costo-40\`${otraMaquina ? `; en la máquina de la serie de B19, ${ms(otraMaquina.cpu_ms_por_peticion)} con 50 mesas, \`costo-50-despues\`` : ""})` : ""}: la última lectura de la ráfaga espera a las de antes. Lo que queda está en «Palancas que quedan», 1 y 2.`,
      );
    }
    p("");
  }
  // La ráfaga con un aviso a mitad (ronda 1 de revisión, punto 1): `pruebas/carga/rafaga.py`. Las que
  // llevan `motivo` no cuentan (salen en «Corridas que no cuentan»).
  const rafagas = lineas.filter((l) => l.tipo === "rafaga" && !l.motivo);
  if (rafagas.length) {
    const r0 = rafagas[0];
    const nombre = { antes: "Antes: `master` sin T-4.30", primera: "Primera versión de T-4.30", despues: "Después, con la ronda 1" };
    const suma = (rs, lado) => rs.reduce((m, r) => { for (const [e, k] of Object.entries(r[lado].estados)) m[e] = (m[e] ?? 0) + k; return m; }, {});
    const estados = (m) => Object.entries(m).map(([e, k]) => `${f(k)} × ${e === "0" ? "sin respuesta" : e}`).join(", ");
    const malas = (r) => Object.keys(r.objetivo.estados).some((e) => e !== "200") || Object.keys(r.vecino.estados).some((e) => e !== "200");
    p(
      `**La ráfaga con un aviso a mitad** ([\`pruebas/carga/rafaga.py\`](../../../pruebas/carga/rafaga.py), ronda 1 de revisión, punto 1): una API con **un** worker en un núcleo y el pool de la aplicación (${n(K30.pool_size)} + ${n(K30.pool_max_overflow)} conexiones, plazo de ${n(K30.pool_timeout_s)} s), ${n(r0.lineas)} líneas \`/op/eventos\` abiertas en cada uno de dos restaurantes de 40 mesas; en cada una de ${n(r0.vueltas)} vueltas, ${n(r0.simultaneas)} \`GET /op/mesas\` a la vez al restaurante objetivo y ${n(r0.vecinas)} al de al lado, y a los ${n(r0.aviso_ms)} ms un \`NOTIFY\` del objetivo como el de cualquier escritura, con ${n(r0.pausa_s)} s entre vueltas (más que el intervalo de lecturas del canal, así el canal lee en cuanto llega el aviso). Cada código, ${n(rafagas.length / new Set(rafagas.map((r) => r.fase)).size)} veces, alternadas; «sin respuesta» = nada en ${n(r0.plazo_s)} s:`,
      "",
      "| Código | Corridas con algún error | Objetivo: respuestas | p95 de la peor corrida / la más lenta | Al lado: respuestas | La más lenta |",
      "|---|---|---|---|---|---|",
    );
    for (const fase of ["antes", "primera", "despues"]) {
      const rs = rafagas.filter((r) => r.fase === fase);
      if (!rs.length) continue;
      const commits = [...new Set(rs.map((r) => r.commit))].map((c) => `\`${c}\``).join(", ");
      p(`| ${nombre[fase] ?? fase} (${commits}) | ${f(rs.filter(malas).length)} de ${f(rs.length)} | ${estados(suma(rs, "objetivo"))} | ${ms(Math.max(...rs.map((r) => r.objetivo.p95_ms)))} / ${ms(Math.max(...rs.map((r) => r.objetivo.max_ms)))} | ${estados(suma(rs, "vecino"))} | ${ms(Math.max(...rs.map((r) => r.vecino.max_ms)))} |`);
    }
    p("", "En la primera versión, quien iba a leer la foto se anunciaba antes de tener su conexión: con el aviso, el canal quedaba de líder mientras esperaba el pool, y las peticiones que ya tenían la suya lo esperaban sin soltarla, hasta el plazo del pool; el 503 salía también en el restaurante de al lado, que no comparte nada con el objetivo salvo el pool. Con la ronda 1, quien lee consigue antes su conexión y sólo después se anuncia.", "");
  }
  // El registro de la API de cada cola de T-4.30.
  for (const reg of registros.filter((r) => r.corridas.some((et) => et.startsWith("t430-")))) {
    p(`**Del registro de la API** (${reg.corridas.map((et) => `\`${et}\``).join(", ")}): caídas de la escucha con los workers en marcha ${f(reg.escucha_caida)}${reg.escucha_caida_al_apagar ? ` (${f(reg.escucha_caida_al_apagar)} más al parar la API)` : ""}; plazos de candado vencidos ${f(reg.plazo_candado)}; pool lleno ${f(reg.pool_lleno)}; respuestas 5xx ${f(reg.respuestas_5xx)}.`, "");
  }
}

// ---- 24 de diciembre: la sección ----
if (b24) {
  const m = mixtos24[0], pf = umbral24.primero;
  p(
    "## 40 mesas con el código del 24 de diciembre",
    "",
    `**Fecha:** ${Number(cola24.desde.slice(8, 10))} de ${MESES[Number(cola24.desde.slice(5, 7)) - 1]} de ${cola24.desde.slice(0, 4)} · **Pedida por:** Calvin (registro B19) · **Código:** \`${cola24.commit}\`, \`master\` de ese día, sin instrumentar.`,
    "",
    `**Dónde se midió** [medida local]: el contenedor de la sesión, con ${f(ctx24.nucleos)} núcleos (${ctx24.cpu}) y ${f(ctx24.memoria_gb, 1)} GB, PostgreSQL ${ctx24.postgres}, base nueva \`${ctx24.base}\` y la misma disposición y los mismos parámetros que la serie de B19 (${n(m.params.pantallas)} pantallas por restaurante, ${n(m.params.por_mesa)} comensales por mesa, ciclo de ${n(m.params.ciclo_s / 60)} min, la sala entera en la misma fase, ${n(m.duracion_s / 60)} min de medición). ${ctx24.cpu === contexto.cpu ? "Es el mismo modelo de procesador que el de la serie de B19" : "Es otro modelo de procesador que el de la serie de B19"}, pero **aquí no se repitió el código de antes**: cuánto de la diferencia es del código y cuánto de la máquina no se sabe, y el límite que cuenta para vender lo da staging.`,
    "",
    "| | 304 p95 / p99 | Lecturas p95 / p99 | Escrituras p95 / p99 | Visible comensal p95 | Visible piso p95 | 5xx | CPU de 2 núcleos | ¿Todos los SLO? |",
    "|---|---|---|---|---|---|---|---|---|",
    ...mixtos24.map((c) => filaSlo(`${unoOVarios(c.params.restaurantes)} de 40 mesas (${f(comensales(c))} comensales, ${f(pantallas(c))} pantallas)`, c)),
    "",
    `**Umbral en esta máquina: ${textoUmbral30(umbral24)}.**${pf?.rutas_304 && Object.keys(pf.rutas_304).length ? ` En el primero que no cumple, las respuestas 304 por ruta: ${Object.entries(pf.rutas_304).sort(([, x], [, y]) => y.n - x.n).map(([r, v]) => `\`${r}\`, ${f(v.n)} con p95 ${ms(v.p95)}`).join("; ")}.` : ""}`,
    "",
  );
  if (unaIp24.length) {
    const c = unaIp24.at(-1);
    const cortes = (x) => Object.entries(x.estados ?? {}).reduce((s, [e, k]) => s + (e.endsWith("→ 429") ? k : 0), 0);
    p(
      `**Desde una sola IP** (\`--ip una\`, ${n(c.duracion_s / 60)} min con la sala armando, el tramo con más escrituras): ${unaIp24.map((x) => `con ${unoOVarios(x.params.restaurantes)}, ${f(cortes(x))} respuestas 429 de ${f(x.peticiones)} peticiones y hasta ${f(x.rafagas_10s_por_ip?.max)} peticiones en 10 s`).join("; ")}. ${unaIp24.every((x) => cortes(x) < x.peticiones / 1000) ? `${unaIp24.some((x) => cortes(x) > 0) ? "Los topes por IP de la aplicación apenas se tocan (menos de una de cada mil)" : "Los topes por IP de la aplicación no cortan esa carga"}: para medir en staging hasta ahí basta **una** máquina. Lo que la frena es la regla de tasa de Cloudflare, de 300 peticiones por 10 s: sin una excepción para su IP mientras se mide, no pasa ni un restaurante.` : "Los topes por IP de la aplicación sí cortan: hacen falta más IP de origen."}`,
      "",
    );
  }
  for (const reg of registros.filter((r) => r.corridas.some((et) => et.startsWith("b24-")))) {
    p(`**Del registro de la API** (${reg.corridas.map((et) => `\`${et}\``).join(", ")}): caídas de la escucha con los workers en marcha ${f(reg.escucha_caida)}${reg.escucha_caida_al_apagar ? ` (${f(reg.escucha_caida_al_apagar)} más al parar la API)` : ""}; plazos de candado vencidos ${f(reg.plazo_candado)}; pool lleno ${f(reg.pool_lleno)}; respuestas 5xx ${f(reg.respuestas_5xx)}.`, "");
  }
}

// ---- Ajustes ----
const sentenciasPiso = consultas.filter((q) => q.ruta === "GET /op/mesas").length;
const textoSentencias = sentenciasPiso ? `${f(sentenciasPiso)} sentencias SQL en \`GET /op/mesas\` con sus dependencias, según \`explicar.py\`` : "una veintena de consultas";
p("## Ajustes aplicados (lo que cambió con la medición)", "");
const costo = (et) => corridas.get(et)?.extra?.sondas ?? null;
const c6a = costo("costo-6-antes"), c6d = costo("costo-6-despues"), c50a = costo("costo-50-antes"), c50d = costo("costo-50-despues");
p(
  `**1. Memoria del piso** (\`avisos.memoria_piso\`, \`comanda.foto_del_piso\` y \`comanda.comandas_del_piso\`; carril D, memoria de estados). \`GET /op/mesas\` armaba la foto del restaurante entera en cada petición (${textoSentencias}), **también cuando respondía 304**, y la línea del personal la volvía a armar en cada aviso. Ahora vive en la memoria del worker con las reglas de la del comensal (${n(K.vida_memoria_con_escucha_s)} s con la escucha sana, ${n(K.vida_memoria_sin_escucha_s)} s sin ella, generación tomada antes de leer), la invalida el \`NOTIFY\` de \`carta_restaurante\` y, en el worker que atendió, toda escritura del personal (\`RutaOp\`) y del dueño (\`RutaPedidos\`); nunca vive más allá de la primera llave en curso o del primer aparato que vence (el reloj no avisa). Las comandas pendientes de \`GET /op/comandas\` se calculan una vez por foto.`,
  "",
  "| Ruta (ms de CPU de los workers por petición, lazo cerrado) | 6 mesas vivas, antes | después | 50 mesas vivas, antes | después |",
  "|---|---|---|---|---|",
);
for (const [k, nombre] of [
  ["op_mesas_304", "`GET /op/mesas` → 304"],
  ["op_mesas_200", "`GET /op/mesas` → 200"],
  ["op_comandas_304", "`GET /op/comandas` → 304"],
  ["op_comandas_200", "`GET /op/comandas` → 200"],
  ["p_sesion_304", "`GET /p/sesion` → 304 (referencia)"],
  ["p_sesion_200", "`GET /p/sesion` → 200 (referencia)"],
  ["p_menu_304", "`GET /p/menu/{slug}` → 304"],
  ["p_alias", "`PATCH /p/miembro`"],
  ["p_item", "`POST /p/orden/items`"],
]) {
  const v = (s) => (s?.[k] ? f(s[k].cpu_ms_por_peticion, 2) : "—");
  p(`| ${nombre} | ${v(c6a)} | ${v(c6d)} | ${v(c50a)} | ${v(c50d)} |`);
}
p(
  "",
  "La sonda (`carga.mjs --escenario costo`) pone 3 comensales con su comanda en cada mesa y rota entre todos los comensales y las 3 pantallas para no tocar los límites de tasa; la cifra incluye las dependencias de la ruta (el aparato y la persona en `/op`, dos consultas por índice). **Lo que queda del costo del piso:** cada escritura de un comensal avisa también al restaurante e invalida la foto, que cada worker con líneas del personal vuelve a leer (una vez por intervalo, punto 2). Es la palanca siguiente (abajo, «Palancas que quedan»).",
  "",
);
const ea = corridas.get("estres-10-antes"), ed = corridas.get("estres-10-despues");
p(
  "**El mismo sábado comprimido antes y después** (10 restaurantes Chef, ciclo de 5 min: ≈ 3 veces el pico de escrituras del ADR-018; sirve para comparar, no para el umbral):",
  "",
  "| | 304 p95 / p99 | Lecturas p95 / p99 | Escrituras p95 / p99 | Visible comensal p95 | Visible piso p95 | 5xx | CPU de 2 núcleos | ¿Todos los SLO? |",
  "|---|---|---|---|---|---|---|---|---|",
  filaSlo("Antes", ea),
  filaSlo("Después", ed),
  "",
);
const [avA, avD] = [avalanchas.find((x) => x.intervalo_s === 0), avalanchas.find((x) => x.intervalo_s > 0)];
p(
  `**2. Intervalo mínimo entre lecturas de una misma mesa o restaurante** (\`Canal.intervalo\`: ${n(K.intervalo_mesa_s)} s la mesa, ${n(K.intervalo_restaurante_s)} s el restaurante; carril D). El primer aviso de una clave quieta se lee al instante; los que llegan mientras tanto se juntan en una lectura al cumplirse el intervalo. Avalancha de la nota de la revisión de T-3.20 (${avA ? f(avA.avisos) : "—"} avisos de una mesa en ${avA ? f(avA.duracion_s, 1) : "—"} s, lector de ${avA ? f(avA.lectura_ms) : "—"} ms, \`avalancha.py\` con el \`Canal\` real): **${avA ? f(avA.lecturas) : "—"} lecturas (${avA ? f(avA.lecturas_por_s, 1) : "—"} por s) sin intervalo y ${avD ? f(avD.lecturas) : "—"} (${avD ? f(avD.lecturas_por_s, 1) : "—"} por s) con él**; la primera, a los ${avD ? f(avD.primera_lectura_ms, 1) : "—"} ms en los dos casos. El costo: un segundo cambio de la misma mesa en menos de ${n(K.intervalo_mesa_s)} s llega hasta ${n(K.intervalo_mesa_s)} s después (medido abajo en «visible por tipo»).`,
  "",
);
const cA = corridas.get("candado-antes")?.extra?.escrituras, cD = corridas.get("candado-despues")?.extra?.escrituras;
const filaCandado = (x) => (x ? `${x.estado}${x.codigo ? ` \`${x.codigo}\`` : ""} a los ${ms(x.ms)}${x.retry_after ? ` (\`Retry-After: ${x.retry_after}\`)` : ""}` : "—");
p(
  `**3. Plazo del candado de la mesa en las escrituras del comensal** (\`orden.PLAZO_CANDADO_COMENSAL_MS\` = ${n(K.plazo_candado_ms / 1000)} s; carril F; nota del code-review del PR 61). Pedir, cambiar, quitar, confirmar, deshacer, «No voy a pedir», llamar al mesero, cerrar la cuenta, la propina, «Ya pagué» y «No lo conozco» fijan \`lock_timeout\` antes de tomar la mesa; pasado el plazo, \`app.core.errores\` traduce el 55P03 a **503 \`SERVICIO_OCUPADO\` con \`Retry-After: ${K.retry_after_ocupado_s}\`** (declarado en el contrato de esas rutas). El teléfono ya lo trata como fallo transitorio (\`esTransitorio\`: todo 5xx) y conserva la \`Idempotency-Key\`. Con una transacción que retiene la sesión ${n(corridas.get("candado-despues")?.params?.retener_s ?? 0)} s (\`carga.mjs --escenario candado\`):`,
  "",
  "| Escritura | Antes | Después |",
  "|---|---|---|",
  `| \`POST /p/llamar-mesero\` | ${filaCandado(cA?.p_llamar)} | ${filaCandado(cD?.p_llamar)} |`,
  `| \`POST /p/orden/items\` | ${filaCandado(cA?.p_item)} | ${filaCandado(cD?.p_item)} |`,
  "",
);
const regUlt = registros[0];
const maxUlt = Math.max(0, ...(regUlt?.corridas ?? []).map((et) => corridas.get(et)?.clases?.escritura?.max ?? 0));
const llamarD = cD?.p_llamar;
p(
  `Por qué ${n(K.plazo_candado_ms / 1000)} s: ${regUlt ? `en la cola de los ajustes (${regUlt.corridas.map((et) => `\`${et}\``).join(", ")}) hubo escrituras de hasta ${ms(maxUlt)} en total y el plazo no venció ninguna vez (${f(regUlt.plazo_candado)} en el registro de la API): lo lento no era la espera del candado; y` : "el plazo"} corta mucho antes de lo que una persona espera frente al teléfono.${llamarD && llamarD.ms > 1.5 * K.plazo_candado_ms ? ` **Una segunda escritura sobre la misma mesa puede tardar dos plazos** (la llamada de la tabla, ${ms(llamarD.ms)}): \`lock_timeout\` cuenta por espera, y la segunda espera primero el turno de la fila, que tiene la primera, y después a la transacción que la retiene.` : ""} **No entran** \`entrar\`, salir de la mesa ni el alias: comparten el candado con acciones del personal y quedan como estaban (dato por conseguir: si el piloto ve esperas ahí).`,
  "",
  `**4. Tope de líneas por restaurante** (\`avisos.MAX_POR_RESTAURANTE\` = ${n(K.max_por_restaurante)} por worker, ${{ 2: "la mitad", 3: "la tercera parte", 4: "la cuarta parte" }[K.fraccion_del_worker_por_restaurante] ?? `1/${K.fraccion_del_worker_por_restaurante}`} de los ${n(K.max_por_worker)}; carril D; nota de la revisión de T-3.20). La fórmula (${n(K.lineas_por_mesa_activa)} × mesas activas + ${n(K.lineas_por_personal_activo)} × personal) dejaba que un inquilino de ${n(K.max_por_worker)} ÷ ${n(K.lineas_por_mesa_activa)} = ${n(Math.floor(K.max_por_worker / K.lineas_por_mesa_activa))} mesas llenara un worker. Con ${n(K.max_por_restaurante)} por worker caben ${n(K.max_por_restaurante / 2)} comensales del mismo restaurante por worker aun con dos líneas cada uno durante una reconexión [supuesto: el solape de la reconexión], más que el plan de paga más grande (40 mesas × 12 = 480 personas, decisión de Calvin del 13 de noviembre, 04 §11), y un restaurante lleno no deja sin líneas a los demás (prueba \`test_un_restaurante_lleno_no_deja_sin_lineas_a_los_demas\`).`,
);
const l5 = corridas.get("lineas-5000");
if (l5?.cpu) {
  const porLinea = (l5.cpu.rss_max_worker_mb * 2 * 1024) / l5.params.comensales;
  p(
    `  Memoria: con ${f(l5.params.comensales)} líneas abiertas, cada worker llegó a ${f(l5.cpu.rss_max_worker_mb)} MB (cota alta de ≈ ${f(porLinea, 0)} KB por línea contando toda la memoria del proceso); ${n(K.max_por_restaurante)} líneas de un solo restaurante son, a esa cuenta, ≈ ${f((porLinea * K.max_por_restaurante) / 1024, 0)} MB.`,
  );
}
// ---- 8: los platillos que ya no se piden, al confirmar ----
const esDeConfirmar = (q) => q.ruta === "POST /p/orden/confirmar" && q.resumen?.startsWith("SELECT item_orden.id FROM item_orden");
const confAntes = lineas.find((l) => l.tipo === "consulta_antes" && esDeConfirmar(l) && l.explicable);
const confDespues = consultas.find((q) => esDeConfirmar(q) && q.explicable);
const parrafoConfirmar = confAntes && confDespues
  ? `**8. Al confirmar, los platillos que ya no se piden** (\`orden._items_que_ya_no_se_piden\`; carril F). La comprobación usaba \`NOT IN\` sobre los platillos pedibles de **todos** los restaurantes: ${ms(confAntes.ejecucion_ms)} con \`Seq Scan\` en ${(confAntes.seq_scan ?? []).join(", ")}, un costo que crece con los inquilinos. Ahora es un \`NOT EXISTS\` por el platillo de cada ítem (\`platillo_id\` es NOT NULL: mismo resultado, y lo cubren las tres variantes de \`test_un_platillo_que_salio_del_menu_no_se_confirma\`): ${ms(confDespues.ejecucion_ms)}, ${(confDespues.seq_scan ?? []).length ? `con \`Seq Scan\` en ${confDespues.seq_scan.join(", ")}` : "sin \`Seq Scan\`"}.`
  : null;

// ---- 5 y 6: la ráfaga de reconexión de un despliegue ----
const cincoxx = (c) => Object.entries(c?.estados ?? {}).filter(([k]) => /→ 5\d\d$/.test(k)).reduce((x, [, n]) => x + n, 0);
const quinientos = (c) => Object.entries(c?.estados ?? {}).filter(([k]) => k.endsWith("→ 500")).reduce((x, [, n]) => x + n, 0);
const reabrirLinea = (c) => {
  const [x, y] = [c?.extra?.cpu_30s_antes, c?.extra?.cpu_30s_despues];
  return x && y ? ((y.api_cpu_s - x.api_cpu_s) * 1000) / Math.max(1, c.extra.lineas_abiertas_al_redesplegar) : null;
};
const dpPrevio = corridas.get("previo-despliegue-2000"), dpNuevo = corridas.get("despliegue-2000");
if (dpPrevio) {
  p(
    "",
    `**5. Pool de conexiones agotado → 503, no 500** (\`app.core.errores.manejar_pool_lleno\`). En la primera corrida del despliegue con ${f(dpPrevio.extra?.lineas_abiertas_al_redesplegar)} líneas, la ráfaga de reconexión dejó ${f(quinientos(dpPrevio))} respuestas 500 (CPU pico ${f(dpPrevio.cpu?.api_pct_pico_5s, 0)} %): el registro de la API de esa corrida dice \`QueuePool limit of size 10 overflow 10 reached\` (el pool de ${K.pool_size} + ${K.pool_max_overflow} conexiones de cada worker, \`POOL_TIMEOUT_SEGUNDOS\` ${n(K.pool_timeout_s)} s). Ahora es 503 \`SERVICIO_OCUPADO\` con \`Retry-After: ${K.retry_after_ocupado_s}\`, como el plazo del candado: el teléfono lo trata como transitorio y la línea reintenta sola. **Puede salir en cualquier ruta**, también en las que no lo declaran en el contrato (la revisión de la maestra lo reprodujo en \`GET /p/sesion\`, \`GET /p/sesion/eventos\` y \`POST /p/llamar-mesero\` con las conexiones del pool retenidas; 04 §11, ronda 1 de T-4.4): el contrato lo declara donde además puede vencer el plazo del candado.`,
    "",
    `**6. El costo de reabrir una línea en la ventana de reconexión** (\`avisos.COSTO_APERTURA_S\`, ADR-018 punto 8). La ventana al azar que manda el \`hola\` se calculaba con 4.2 ms por línea [documento: \`2026-11-13-eventos-frente-a-sondeo.md\` §3.3, medido antes de la Fase 3]; con ella las ${f(dpPrevio.extra?.lineas_abiertas_al_redesplegar)} líneas volvieron casi a la vez y saturaron los dos núcleos. Ahora es ${n(K.costo_apertura_s * 1000)} ms [supuesto de esta corrida, contrastado abajo]${dpNuevo && reabrirLinea(dpNuevo) !== null ? `; la corrida del despliegue con el código final midió ≈ ${f(reabrirLinea(dpNuevo), 1)} ms de CPU por línea reabierta (la CPU de los 30 s de después menos la de los 30 s de antes, entre las líneas reabiertas), con ${f(cincoxx(dpNuevo))} respuestas 5xx y CPU pico ${f(dpNuevo.cpu?.api_pct_pico_5s, 0)} %` : ""}. Con 2 workers y 5,000 líneas cada uno, la ventana es de ≈ ${f((5000 * K.costo_apertura_s) / K.nucleo_para_reconectar, 0)} s.`,
  );
}
const servidas = consultas.filter((q) => q.ruta === "GET /op/comandas?estado=servida" && q.explicable);
if (servidas.length) {
  const lenta = Math.max(...servidas.map((q) => q.ejecucion_ms));
  const seq = servidas.flatMap((q) => q.seq_scan ?? []);
  const sinIndice = servidas.flatMap((q) => q.seq_scan_sin_opcion ?? []);
  const conIndices = Math.max(0, ...servidas.map((q) => q.ejecucion_ms_con_indices ?? 0));
  const falta = sinIndice.length > 0 || lenta > 20;
  p(
    "",
    `**7. Índice para \`GET /op/comandas?estado=servida\`** (nota de la integración de T-3.4): ${falta ? `**hace falta**: ${sinIndice.length ? `sin índice que sirva a ${sinIndice.join(", ")}` : ""} y la más lenta tarda ${ms(lenta)}` : `**no hizo falta**: sus ${f(servidas.length)} sentencias tardan como mucho ${ms(lenta)} con la base de abajo${seq.length ? `; el planificador lee entera ${seq.join(", ")}, porque con esta base le sale más barato: con \`enable_seqscan = off\` usa índices (${ms(conIndices)})` : " y no tienen `Seq Scan`"}`} («Consultas críticas»).`,
    "",
  );
}
if (parrafoConfirmar) p(parrafoConfirmar, "");
p("");

// ---- Escenarios ----
p(
  "## Escenarios de 02 §10.3",
  "",
  "SLO de 02 §10.2 medidos en el cliente (incluyen la cola del bucle de eventos; sin la red del celular ni Cloudflare). «Visible» es el cambio visible (AC-40.10) con el criterio del informe de T-3.20: desde que termina la escritura hasta que otra pantalla de la mesa (comensal) o del piso (personal) tiene el estado nuevo.",
  "",
  "| Escenario | 304 p95 / p99 (≤ 30 / 80 ms) | Lecturas p95 / p99 (≤ 150 / 400 ms) | Escrituras p95 / p99 (≤ 300 / 800 ms) | Visible comensal p95 (≤ 1 s) | Visible piso p95 (≤ 1 s) | 5xx (< 0.1 %) | CPU de 2 núcleos (≤ 70 %) | ¿Todos? |",
  "|---|---|---|---|---|---|---|---|---|",
);
for (const c of barrido) p(filaSlo(`Sábado, ${c.params.restaurantes} Chef (${f(comensales(c))} comensales, ${f(pantallas(c))} pantallas)`, c));
for (const [et, nombre] of [
  ["sensibilidad-20-llegada-repartida", "Sensibilidad: 20 Chef con la llegada repartida en 7.5 min (medio ciclo) en lugar de la sala en fase"],
  ...mixtos.map((c) => [c.etiqueta, `Mixto: ${unoOVarios(c.params.restaurantes)} de 40 mesas${c.params.restaurantes === 10 ? " (el de 02 §10.1)" : ""}, ${n(c.params.pantallas)} pantallas, ciclo de ${n(c.params.ciclo_s / 60)} min, ${n(c.duracion_s / 60)} min`]),
  ["personal-degradado", "Personal en modo degradado (sondeo de 5 s, sin línea), 34 Chef; el piso visible se compara con el intervalo del sondeo más una lectura (5.15 s)"],
  ["lineas-5000", "Líneas sostenidas: 5,000 comensales, 1 escritura por minuto por mesa, 10 min"],
  ["degradado-1000", "Modo degradado: 1,000 comensales con sondeo de 3 s, 10 min"],
  ["rafaga", "Ráfaga de escaneos: 100 `entrar` en 60 s"],
  ["confirmaciones", "Confirmaciones: 50 por minuto, 20 % repetidas"],
]) p(filaSlo(nombre, corridas.get(et)));
p("");
const rf = corridas.get("rafaga");
if (rf) p(`- **Ráfaga:** de escanear a tener el estado de la mesa (\`mesa/ver\`, menú, \`entrar\` con la llave y \`GET /p/sesion\`), p95 ${ms(rf.visible?.entrar_hasta_estado?.p95)}; \`entrar\` p95 ${ms(rf.rutas?.["POST p_entrar"]?.p95)}.`);
const cf = corridas.get("confirmaciones");
if (cf) p(`- **Confirmaciones e idempotencia:** ${f(cf.extra.confirmaciones_enviadas)} confirmaciones que mandaron la ronda y ${f(cf.extra.comandas_creadas)} comandas en la base (${cf.extra.confirmaciones_enviadas === cf.extra.comandas_creadas ? "ninguna de más ni de menos" : "**no coinciden**"}); ${f(cf.contadores?.idempotencia_igual ?? 0)} repeticiones con la misma clave dieron la misma respuesta${Object.keys(cf.contadores ?? {}).some((k) => k.startsWith("idempotencia_distinta")) ? " y **alguna no**" : " y ninguna distinta"}.`);
const md = corridas.get("mixto-10x40");
if (md) p(`- **Mixto:** ${f(md.contadores?.ciclos_completos)} mesas completaron su ciclo (de la llave a la mesa limpia); \`GET /op/mesas\` p95 ${ms(md.rutas?.["GET op_mesas"]?.p95)}, \`GET /p/sesion\` p95 ${ms(md.rutas?.["GET p_sesion"]?.p95)}.`);
const pd = corridas.get("personal-degradado");
if (pd) p(`- **Personal degradado:** ${f(pantallas(pd))} pantallas preguntando cada 5 s: \`GET /op/mesas\` p95 ${ms(pd.rutas?.["GET op_mesas"]?.p95)} y CPU ${pd.cpu ? `${f(pd.cpu.api_pct_de_2_nucleos, 1)} %` : "—"}.`);
p("");
// Visible por tipo, de la corrida de más carga que cumple
const ref = tope ?? ed;
if (ref?.visible_por_tipo) {
  p(`**Cambio visible por tipo de escritura** (corrida «${ref.etiqueta}»):`, "", "| Escritura → quién la ve | n | p50 | p95 | p99 | máx. |", "|---|---|---|---|---|---|");
  for (const [k, v] of Object.entries(ref.visible_por_tipo)) p(`| \`${k}\` | ${f(v.n)} | ${ms(v.p50)} | ${ms(v.p95)} | ${ms(v.p99)} | ${ms(v.max)} |`);
  p("");
}

// Qué ruta pesa en el p95 del 304: el primer punto del barrido que falla y el que cumple.
const con304 = [primeroQueFalla, tope, corridas.get("sensibilidad-20-llegada-repartida"), tope40, primero40].filter((c) => c?.rutas_304 && Object.keys(c.rutas_304).length);
if (con304.length) {
  p("**Qué ruta pesa en el 304** (la del piso vuelve a armar la foto cuando un aviso la invalidó; la del comensal lee la memoria de estados):", "", "| Corrida | Ruta | n | p50 | p95 | p99 |", "|---|---|---|---|---|---|");
  for (const c of con304) for (const [k, v] of Object.entries(c.rutas_304)) p(`| ${c.etiqueta} | \`${k}\` | ${f(v.n)} | ${ms(v.p50)} | ${ms(v.p95)} | ${ms(v.p99)} |`);
  p("");
}

// ---- ADR-018 ----
const dp = corridas.get("despliegue-2000"), es = corridas.get("escucha-2000"), ab = corridas.get("abuso");
p("## Verificaciones del ADR-018", "", "| Verificación | Dónde | Resultado | ¿Cumple? |", "|---|---|---|---|");
p("| 1 · Búfer del borde de Cloudflare | staging, 5 de diciembre | sus cifras, en [`2026-12-05-lineas-staging.md`](2026-12-05-lineas-staging.md) | sí (staging) |");
p("| 2 · Corte de 15 min de Railway | staging, 5 de diciembre | ídem; falta la mitad «una sin latido muere a los 5 min» | en parte (staging) |");
if (dp) {
  const serie = dp.extra?.serie_reconexion ?? [];
  const tiempo = (q) => serie.find(([, al, n]) => al >= q * n)?.[0] ?? null;
  const [t50, t99] = [tiempo(0.5), tiempo(0.99)];
  const errores5 = Object.entries(dp.estados ?? {}).filter(([k]) => /→ 5\d\d$/.test(k)).reduce((x, [, n]) => x + n, 0);
  const cortes = Object.entries(dp.estados ?? {}).filter(([k]) => k.endsWith("→ 0")).reduce((x, [, n]) => x + n, 0);
  const antes = dp.extra?.cpu_30s_antes, despues = dp.extra?.cpu_30s_despues;
  const reabrir = antes && despues ? ((despues.api_cpu_s - antes.api_cpu_s) * 1000) / Math.max(1, dp.extra.lineas_abiertas_al_redesplegar) : null;
  const okDp = t99 !== null && t99 <= 30 && errores5 === 0 && dp.cpu?.api_pct_pico_5s <= 85;
  p(`| 3 · Gracia de despliegue (2,000 líneas) | local: \`SIGHUP\` al maestro de uvicorn (reemplaza cada worker cuando el nuevo está listo; en Railway cambia el contenedor entero) | ${f(dp.extra?.lineas_abiertas_al_redesplegar)} líneas abiertas; reconectadas el 50 % a los ${t50 ?? "—"} s, el 99 % a los ${t99 ?? "—"} s y todas a los ${dp.extra?.reconexion_s !== undefined ? `${f(dp.extra.reconexion_s, 0)} s` : "**nunca**"}; ${f(errores5)} respuestas 5xx y ${f(cortes)} cortes de red de los workers que se apagaban; CPU pico ${f(dp.cpu?.api_pct_pico_5s, 0)} %${reabrir !== null ? `; reabrir una línea costó ≈ ${f(reabrir, 1)} ms de CPU (la diferencia de CPU de los 30 s de después y los de antes, entre las líneas reabiertas)` : ""} | ${marca(okDp)} (99 % en ≤ 30 s, 0 5xx, CPU ≤ 85 %) |`);
} else p("| 3 · Gracia de despliegue | local | sin corrida | — |");
if (l5) {
  const ok4 = (l5.visible?.comensal?.p95 ?? Infinity) <= 1000 && l5.cpu?.api_pct_de_2_nucleos <= 70;
  const l5s = corridas.get("lineas-5000-sin-personal");
  const sinPersonal = l5s ? `; **sin el personal** (las mismas líneas, 5 min): visible p95 ${ms(l5s.visible?.comensal?.p95)}, CPU ${f(l5s.cpu?.api_pct_de_2_nucleos, 1)} %` : "";
  p(`| 4 · Carga sostenida (5,000 líneas en ${f(l5.params.mesas)} mesas de ${f(l5.grupos_ip)} restaurantes con una pantalla del personal cada uno, 1 evento por minuto por mesa, 10 min) | local | visible p95 ${ms(l5.visible?.comensal?.p95)}; CPU ${f(l5.cpu?.api_pct_de_2_nucleos, 1)} %${sinPersonal} | ${marca(ok4)} (p95 ≤ 1 s, CPU ≤ 70 %) |`);
} else p("| 4 · Carga sostenida | local | sin corrida | — |");
if (es) {
  const ok5 = (es.visible?.comensal?.atrasados_60s ?? 1) === 0 && es.tasa_5xx === 0 && es.cpu?.api_pct_pico_5s <= 85;
  p(`| 5 · Pérdida de la escucha (2,000 líneas; la escucha de un worker cortada 30 s) | local: \`pg_terminate_backend\` cada 0.3 s de \`${es.extra?.escucha_cortada ?? "?"}\` | máx. visible ${ms(es.visible?.comensal?.max)}; ${f(es.visible?.comensal?.atrasados_60s)} escrituras con > 60 s; 5xx ${f(es.tasa_5xx * 100, 3)} %; CPU pico ${f(es.cpu?.api_pct_pico_5s, 0)} % | ${marca(ok5)} (ninguna > 60 s, 0 5xx, CPU ≤ 85 %) |`);
} else p("| 5 · Pérdida de la escucha | local | sin corrida | — |");
const dg = corridas.get("degradado-1000");
p(`| 6 · Modo degradado | local, sin línea (el teléfono sondea por fase) | ${dg ? `1,000 comensales: 304 p95 ${ms(dg.clases?.condicional_304?.p95)}, CPU ${f(dg.cpu?.api_pct_de_2_nucleos, 1)} %` : "sin corrida"}; la ruta bloqueada en Cloudflare (403) queda para staging | ${dg ? marca(evaluar(dg).todos) : "—"} (local) |`);
if (ab) {
  const rechazos = Object.entries(ab.estados ?? {}).filter(([k]) => k.startsWith("GET linea → 429")).reduce((s, [, n]) => s + n, 0);
  p(`| 6b · Abuso (una IP abre ${f(ab.params.abusadores)} líneas con identidades distintas) | local | ${f(rechazos)} aperturas con 429 \`DEMASIADAS_LINEAS\` (tope de 300 por IP y worker); los demás: visible p95 ${ms(ab.visible?.comensal?.p95)}; CPU ${f(ab.cpu?.api_pct_de_2_nucleos, 1)} % | ${marca(rechazos > 0 && ab.cpu?.api_pct_de_2_nucleos <= 70)} (429 y CPU ≤ 70 %) |`);
}
p("| 6c · Drenado de Railway | staging, 5 de diciembre | sus cifras, en [`2026-12-05-lineas-staging.md`](2026-12-05-lineas-staging.md) | sí (staging) |", "| 7 · iPhone en segundo plano | manual, «Tres teléfonos y un iPhone» (P1, domingo 20) | — | pendiente (Calvin) |", "");


// Lo que dice el registro de la API de las corridas finales.
for (const [i, reg] of registros.filter((r) => !r.corridas.some((et) => et.includes("t430-") || et.startsWith("b24-"))).entries()) {
  const conCpu = reg.corridas.map((et) => corridas.get(et)).filter((c) => c?.cpu);
  const pico = conCpu.length ? Math.max(...conCpu.map((c) => c.cpu.api_pct_pico_5s)) : null;
  p(
    `**Del registro de la API** (las corridas ${reg.corridas.map((et) => `\`${et}\``).join(", ")}, con la CPU pico en ${f(pico, 0)} %; [\`pruebas/carga/registro.py\`](../../../pruebas/carga/registro.py) cuenta sus líneas):`,
    "",
    i === 0
      ? `- **La nota 3 de la revisión de T-3.20** (un bucle de eventos bloqueado más de ${n(K.plazo_sondeo_s)} s cuenta como escucha caída, vacía la memoria y reparte otra vez): ${f(reg.escucha_caida)} caídas de la escucha con los workers en marcha, también con la CPU al tope. ${reg.escucha_caida_al_apagar ? `Las ${f(reg.escucha_caida_al_apagar)} que registra son de workers que se apagan, en el despliegue y al parar la API al terminar (salen menos de 2 s después de su «Waiting for application shutdown.»): la escucha se cierra con su worker y lo anota como caída. **Para T-4.2:** una alerta sobre «escucha de avisos caída» sonaría en cada despliegue.` : ""}`
      : `- Caídas de la escucha con los workers en marcha: ${f(reg.escucha_caida)}${reg.escucha_caida_al_apagar ? `; ${f(reg.escucha_caida_al_apagar)} más de workers que se apagan al parar la API` : ""}.`,
    `- Plazos de candado vencidos: ${f(reg.plazo_candado)}; pool de conexiones lleno: ${f(reg.pool_lleno)}; respuestas 5xx registradas: ${f(reg.respuestas_5xx)}.`,
    "",
  );
}

// ---- Cloudflare ----
const ipNormal = tope ?? md;
p("## La regla de tasa de Cloudflare (300 peticiones por 10 s por IP)", "");
p(
  "Decisión de Calvin del 13 de noviembre: la regla se deja como está y se mide aquí. Se mide, en local, cuántas peticiones hace en 10 s un restaurante con todo su wifi detrás de **una** IP (comensales y personal), y cuánto sube al redesplegar (todas las líneas reconectan con la ventana al azar del `hola`):",
  "",
  "| Corrida | Peticiones en la peor ventana de 10 s, por IP (p50 / máx.) | Por teléfono en esa ventana |",
  "|---|---|---|",
);
for (const c of [md, tope, dp].filter(Boolean)) {
  const tel = c.etiqueta === "despliegue-2000" ? c.params.comensales / Math.max(1, c.grupos_ip) : comensales(c) / c.params.restaurantes + c.params.pantallas;
  const r = c.etiqueta === "despliegue-2000" ? c.rafagas_10s_por_ip_redespliegue ?? c.rafagas_10s_por_ip : c.rafagas_10s_por_ip;
  p(`| ${c.etiqueta} (${f(tel, 0)} teléfonos por IP) | ${f(r?.p50)} / ${f(r?.max)} | ${f((r?.max ?? 0) / tel, 1)} |`);
}
const filasCf = [md, tope, dp].filter(Boolean).map((c) => {
  const tel = c.etiqueta === "despliegue-2000" ? c.params.comensales / Math.max(1, c.grupos_ip) : comensales(c) / c.params.restaurantes + c.params.pantallas;
  const r = c.etiqueta === "despliegue-2000" ? c.rafagas_10s_por_ip_redespliegue ?? c.rafagas_10s_por_ip : c.rafagas_10s_por_ip;
  return { c, tel, max: r?.max ?? 0 };
});
if (filasCf.length) {
  const pasan = filasCf.filter((x) => x.max > 300);
  const porTel = Math.max(...filasCf.map((x) => x.max / x.tel));
  p(
    "",
    `**Lectura** [medida local; el borde suma los recursos estáticos y las fotos de la misma zona, que aquí no hay, así que en el borde las cifras son mayores]: ${filasCf.map((x) => `${x.c.etiqueta}, ${f(x.max)} con ${f(x.tel, 0)} teléfonos`).join("; ")}. ${pasan.length ? `**${pasan.map((x) => x.c.etiqueta).join(" y ")} pasa${pasan.length > 1 ? "n" : ""} la regla de 300**: con ella, Cloudflare bloquearía 10 s a todo ese restaurante (la regla es por IP y centro de datos). ` : "Ninguna pasa la regla de 300. "}A ≈ ${f(porTel, 1)} peticiones por teléfono en 10 s (el peor caso medido), una IP aguanta ≈ ${f(300 / porTel, 0)} teléfonos. **El valor definitivo sale de staging** (la corrida 6 de abajo cuenta por el propio borde) y lo aplica la maestra en Cloudflare con el visto bueno de Calvin; esta sesión no toca Cloudflare.`,
  );
}
p("");

// ---- EXPLAIN ----
p("## Consultas críticas (`EXPLAIN ANALYZE`)", "");
if (base) {
  p(
    `Base: ${f(base.platillos)} platillos, ${f(base.sesiones)} sesiones, ${f(base.miembros)} comensales, ${f(base.items)} ítems, ${f(base.comandas)} comandas, ${f(base.mesas)} mesas en ${f(base.restaurantes)} restaurantes. ${f(base.consultas)} sentencias distintas de ${f(new Set(consultas.map((x) => x.ruta)).size)} rutas calientes; ${f(base.explicadas)} explicadas (las demás son escrituras que chocan con una clave única al repetirlas: se miden en las corridas). **La más lenta: ${ms(base.max_ejecucion_ms)}** (límite: ${ms(base.limite_ms)}): ${base.max_ejecucion_ms <= base.limite_ms ? "**ninguna pasa de 20 ms**" : "**hay consultas de más de 20 ms**"}.`,
    "",
    "Un `Seq Scan` se repite con `enable_seqscan = off`: si desaparece, hay índice y el planificador leyó la tabla entera porque con esta base le sale más barato; si queda, **no hay índice que la sirva**.",
    "",
    "| Ruta | Sentencias | La más lenta (ejecución) | Planeación máx. | Con `Seq Scan` (tabla:filas) | Sin índice que la sirva |",
    "|---|---|---|---|---|---|",
  );
  const porRuta = new Map();
  for (const q of consultas) {
    if (!porRuta.has(q.ruta)) porRuta.set(q.ruta, []);
    porRuta.get(q.ruta).push(q);
  }
  for (const [ruta, qs] of porRuta) {
    const ex = qs.filter((q) => q.explicable);
    const lenta = ex.reduce((m, q) => (q.ejecucion_ms > (m?.ejecucion_ms ?? -1) ? q : m), null);
    const seq = ex.flatMap((q) => q.seq_scan ?? []);
    const sinIndice = ex.flatMap((q) => q.seq_scan_sin_opcion ?? []);
    p(`| \`${ruta}\` | ${qs.length} | ${lenta ? ms(lenta.ejecucion_ms) : "—"} | ${ex.length ? ms(Math.max(...ex.map((q) => q.planeacion_ms))) : "—"} | ${seq.length ? seq.map((s) => `\`${s}\``).join(", ") : "ninguno"} | ${seq.length ? (sinIndice.length ? sinIndice.map((s) => `\`${s}\``).join(", ") : "ninguno") : "—"} |`);
  }
  const g1 = consultas.filter((q) => q.ruta?.startsWith("G1") && q.explicable);
  if (g1.length) {
    const lentaG1 = g1.reduce((m, q) => (q.ejecucion_ms > m.ejecucion_ms ? q : m));
    const usa = [...new Set(g1.flatMap((q) => q.indices ?? []))];
    const sinIndiceG1 = g1.flatMap((q) => q.seq_scan_sin_opcion ?? []);
    p(
      "",
      `**G1** (\`alertas.comandas_sin_atender\`, de T-4.2: recorre las comandas abiertas cada 5 min en el worker que tiene el candado; nota de su integración para esta tarea): ${ms(lentaG1.ejecucion_ms)}${usa.length ? ` con ${usa.map((i) => `\`${i}\``).join(", ")}` : ""}${sinIndiceG1.length ? `; **sin índice que sirva a** ${sinIndiceG1.join(", ")}: el índice parcial es una migración del carril A` : usa.includes("idx_comanda_abierta") ? ": el índice parcial de las comandas pendientes ya la sirve (su tamaño va con las comandas sin servir, no con el historial), así que **no hace falta una migración**" : ""}. En esta base no queda ninguna comanda abierta (el sembrador las sirve antes de liberar): el plan es el de una cocina al día.`,
    );
  }
  const lentas = consultas.filter((q) => q.explicable).sort((x, y) => y.ejecucion_ms - x.ejecucion_ms).slice(0, 5);
  p("", "Las cinco más lentas:", "", "| Ruta | Ejecución | Sentencia (inicio) |", "|---|---|---|");
  for (const q of lentas) p(`| \`${q.ruta}\` | ${ms(q.ejecucion_ms)} | \`${q.resumen.slice(0, 110).replaceAll("|", "\\|")}…\` |`);
  p("");
}

// ---- Palancas ----
p(
  "## Palancas que quedan (en orden de ganancia)",
  "",
  `1. **La foto del piso en cada escritura de un comensal.** Toda escritura de un comensal avisa también a \`carta_restaurante\` (el disparador de T-3.0 manda el restaurante de la sesión), y con razón: el piso enseña la última acción de cada mesa (\`ultima_accion_en\`, de la que sale el estatus verde, amarillo o rojo), si hay platillos sin confirmar y el estado de la orden de cada comensal, y toda escritura mueve alguno. Cada worker con líneas del personal de ese restaurante vuelve a armar la foto (${t430 && sentencias30("despues").get("GET /op/mesas") ? `desde T-4.30, ${f(sentencias30("despues").get("GET /op/mesas").ejecutadas)} sentencias SQL en \`GET /op/mesas\` con sus dependencias, según \`explicar.py\`; antes, ${f(sentencias30("antes").get("GET /op/mesas")?.ejecutadas)}, ${f(sentencias30("antes").get("GET /op/mesas")?.distintas)} distintas` : textoSentencias}) como mucho una vez cada ${n(K.intervalo_restaurante_s)} s (punto 2). ${t430 ? "El camino (b), armar la foto con menos consultas, lo hizo T-4.30 (sección «La foto del piso en una lectura por restaurante»); queda el (a): que el piso vea la última acción al minuto (el estatus se mide en minutos) y que el disparador avise al restaurante sólo por lo que el piso enseña (migración con `/migracion`; toca T-3.0 y T-3.16), con su decisión. Menos avisos son menos fotos y menos ráfagas de lecturas de las pantallas (punto 2)." : "Dos caminos, cada uno con su tarea y su decisión: (a) que el piso vea la última acción al minuto (el estatus se mide en minutos) y que el disparador avise al restaurante sólo por lo que el piso enseña (migración con `/migracion`; toca T-3.0 y T-3.16), o (b) armar la foto con menos consultas. Es el costo mayor que queda: compara las líneas sostenidas con y sin el personal (verificación 4) y el costo de `GET /op/mesas` con la memoria fría."}`,
  (() => {
    const pd = umbral30d.primero;
    const r = pd?.rutas_304?.["GET op_comandas"];
    if (!t430 || !r) return null;
    return `2. **La ráfaga de lecturas tras cada aviso.** Desde T-4.30 las comandas salen de la foto y casi todo \`GET /op/comandas\` sale de la memoria del worker; aun así su 304 tiene p95 ${ms(r.p95)} con ${unoOVarios(pd.params.restaurantes)} de 40 mesas en esta máquina (la CPU en ${f(pd.cpu?.api_pct_de_2_nucleos, 1)} %): cada aviso hace que todas las pantallas del restaurante lean a la vez, y la última espera su turno en el worker. Caminos: menos avisos (punto 1, a), que las pantallas no relean todas en el mismo instante (el cliente del canal, T-3.21), o más workers (punto 4).`;
  })() ??
  (() => {
    const sen = corridas.get("sensibilidad-20-llegada-repartida");
    const r = sen?.rutas_304?.["GET op_comandas"];
    return r
      ? `2. **Las comandas pendientes tras cada aviso.** El primer \`GET /op/comandas\` que llega a un worker después de que un aviso invalidó la foto vuelve a armar las comandas pendientes (varias consultas); su 304 tiene p95 ${ms(r.p95)} en la corrida de sensibilidad con la CPU en ${f(sen.cpu?.api_pct_de_2_nucleos, 1)} %: es latencia de la ruta, no falta de núcleo, y es lo que deja el 304 p95 de 20 restaurantes por encima de 30 ms. Camino: una versión barata de las comandas (lo que cambia su cuerpo) o armarlas con la foto en el mismo worker que tiene la línea; las dos piden medir antes en qué worker cae cada lectura de la pantalla.`
      : "2. **Las comandas pendientes tras cada aviso** (sin corrida con el desglose del 304).";
  })(),
  "3. **Réplicas** al acercarse a ≈ 10,000 líneas (02 §10.3), que `NOTIFY` ya soporta.",
  "4. **Más workers** sólo con la medición de staging (registro B11: se queda en 2).",
  "",
);

// ---- Staging ----
const porIpRest = tope?.rafagas_10s_por_ip?.max ?? null;
p(
  "## Lo que falta en staging (no antes del lunes 21 de diciembre; cada corrida la avisa la maestra a Calvin)",
  "",
  "Esta sesión no puede sembrar la base de staging, crear restaurantes sin Firebase ni medir capacidad desde una sola IP (la regla de Cloudflare y el cubo `DIRECTO` cortan antes que el servidor; nota de la maestra en el brief). Nunca contra producción: los generadores se niegan (`pruebas/carga/lib/red.mjs`).",
  "",
  "**Pasos previos (Calvin y la maestra):**",
  "",
  "1. **Calvin siembra staging** desde su laptop con la URL de la base de staging: `ENTORNO=staging DOMINIO=staging.carta.cooking DOMINIO_PANEL=panel-staging.carta.cooking DATABASE_URL=<la de staging> uv run python scripts/sembrar_carga.py --restaurantes 84 --mesas 20 --personal 3 --platillos 50 --salida <manifiesto A fuera del repo> --confirmo-staging --base-esperada <nombre de la base de staging>` (84 × 20 mesas alcanzan para las 5,000 líneas; el sábado usa las 6 primeras de cada uno) y, para el mixto, `… --restaurantes 10 --desde 101 --mesas 40 --personal 6 --salida <manifiesto B> --confirmo-staging --base-esperada <el mismo nombre>` (como el `manif-B` de la corrida local). El manifiesto lleva credenciales de prueba: va a quien corre el generador por un canal privado, nunca por el chat ni el repositorio. Al terminar, `--retirar` los da de baja.",
  `2. **Varias IP de origen (lo decide Calvin; lo organiza la maestra).** Desde una sola IP cortan antes que el servidor la regla de Cloudflare (300 peticiones por 10 s) y los topes por IP de la app, que son constantes del código y no variables de Railway: 300 líneas por IP y worker (\`avisos.MAX_POR_IP\`), 600 peticiones sin cookie por minuto y worker y 30 \`POST /op/entrar\` por minuto y worker. ${porIpRest ? `Con lo medido aquí, un restaurante Chef del sábado hace hasta ${f(porIpRest, 0)} peticiones en 10 s, así que caben ${f(Math.floor(300 / porIpRest), 0)} restaurantes por IP sin tocar la regla: para el umbral de arriba hacen falta ≈ ${f(Math.ceil((tope?.params.restaurantes ?? 0) / Math.max(1, Math.floor(300 / porIpRest))), 0)} máquinas (o sesiones) generadoras, cada una con su parte del manifiesto (\`--desde\` y \`--restaurantes\`).` : ""} Las 5,000 líneas piden al menos ${f(Math.ceil(5000 / 600), 0)} IP (600 líneas por IP con 2 workers). Una excepción temporal de la regla para esas IP es la alternativa para Cloudflare, no para los topes de la app.`,
  ...(unaIp24.length
    ? [`   **Para los restaurantes de 40 mesas basta una máquina** con una excepción temporal para su IP: medido en local el 24 de diciembre con ${unoOVarios(unaIp24.at(-1).params.restaurantes)} («40 mesas con el código del 24 de diciembre»). La excepción es una regla propia, sólo para esa IP y sólo para \`staging.carta.cooking\`; la regla de tasa no se toca. Se mide justo antes de vender ese plan (Calvin, 24 de diciembre de 2026, registro B29).`]
    : []),
  "3. `scripts/railway.py estado` limpio y el panel **Metrics** del servicio `api` abierto (CPU y memoria por réplica: las lee Calvin).",
  "",
  "| # | Qué mide | Comando (desde cada máquina generadora, con su parte del manifiesto) | Duración |",
  "|---|---|---|---|",
  "| 1 | Umbral del sábado en Railway (las mediciones 1, 2, 3 y 4 del modelo de capacidad) | `node pruebas/carga/carga.mjs --base https://staging.carta.cooking --escenario sabado --manifiesto $M --restaurantes <R> --ciclo-s 900 --calentar 60 --duracion 900`, con R subiendo desde 10 | ≈ 17 min por punto |",
  "| 2 | Mixto realista (02 §10.3) | `… --escenario sabado --manifiesto $MB --restaurantes 10 --mesas 40 --por-mesa 3 --pantallas 6 --ciclo-s 1500 --calentar 120 --duracion 1800` | 33 min |",
  "| 3 | Gracia de despliegue (verificación 3) | `… --escenario lineas --comensales 2000 --duracion 180` y, a los 60 s, `uv run python scripts/railway.py redesplegar api --esperar` | 5 min |",
  "| 4 | Líneas sostenidas (verificación 4) | `… --escenario lineas --comensales 5000 --duracion 600`, repartido en ≥ 9 IP | 13 min |",
  "| 5 | Pérdida de la escucha (verificación 5) | sólo con acceso a la base de staging (`pg_terminate_backend`): queda medida en local | — |",
  "| 6 | Regla de Cloudflare por IP (medición 6) | `… --escenario sabado --restaurantes 1 --duracion 300` desde una IP y, durante, un redespliegue: cuenta los 429 del borde | 6 min |",
  "| 7 | `GET /p/menu` desde el borde (SLO p95 ≤ 100 ms) | `… --escenario rafaga --comensales 100` | 2 min |",
  "",
  "**Los objetivos de 02 §10.2 son del origen y desde fuera las latencias llevan sumada la red.** Contra staging, `carga.mjs` mide antes la red sola (`red_ida_y_vuelta_ms`, 30 veces `GET /health` sin carga), y el `304` se juzga con la `latencia_ms` del registro de acceso del servicio, que la maestra lee con `scripts/railway.py logs api`. Esa cifra no cuenta la espera antes de que el worker tome la petición: la del cliente menos la red es la cota alta.",
  "",
  "En staging `carga.mjs` no lee la CPU (`/proc` es de la máquina local): la CPU y la memoria salen del panel de Railway.",
  "",
);

// ---- Corridas que no cuentan ----
const previas = lineas.filter((l) => l.escenario && l.etiqueta?.startsWith("previo-"));
const rafagasPrevias = lineas.filter((l) => l.tipo === "rafaga" && l.motivo);
if (previas.length || rafagasPrevias.length) {
  p("## Corridas que están en los datos y no cuentan", "");
  for (const c of previas) {
    p(`- \`${c.etiqueta}\` (${c.inicio}): ${c.motivo ?? `la ventana de medición (${f(c.duracion_s, 0)} s) no cubría el ciclo entero de la mesa, sólo el armado; se rehízo con la ventana del ciclo entero`}. Queda en los datos para que se vea.`);
  }
  for (const r of rafagasPrevias) {
    p(`- La ráfaga \`${r.fase}\` de \`${r.commit}\` con un aviso al empezar cada vuelta (${Object.entries(r.objetivo.estados).map(([e, k]) => `${f(k)} × ${e}`).join(", ")}; la más lenta, ${ms(r.objetivo.max_ms)}): ${r.motivo}. Queda en los datos para que se vea.`);
  }
  p("");
}

// ---- Datos por conseguir ----
p(
  "## Datos por conseguir",
  "",
  "- **El reparto real de Railway** (cuántos núcleos entrega a 2 workers, el proxy delante): la corrida 1 de staging; hasta entonces el umbral es local.",
  `- **Duración real del ciclo de una mesa y personas por mesa en sábado de quincena:** del piloto (las horas de cada paso del ciclo están en \`marca_ciclo\`); el informe usa ${n((barrido[0]?.params.ciclo_s ?? 0) / 60)} min y ${n(barrido[0]?.params.por_mesa ?? 0)} personas como cota alta [supuesto].`,
  `- **El plazo de candado y los intervalos** (${n(K.plazo_candado_ms / 1000)} s; ${n(K.intervalo_mesa_s)} y ${n(K.intervalo_restaurante_s)} s) se revisan con los 503 \`SERVICIO_OCUPADO\` y los avisos por segundo del log del piloto.`,
  ...(K30.plazo_lectura_ajena_s ? [`- **El plazo de la lectura ajena del piso** (${n(K30.plazo_lectura_ajena_s)} s [supuesto de la ronda 1 de revisión de T-4.30], holgado frente al p99 de \`GET /op/mesas\` con la memoria fría de «El costo de \`GET /op/mesas\` con la memoria fría»): se revisa con la \`latencia_ms\` de \`GET /op/mesas\` tras un aviso en el log de acceso del piloto; si una lectura sana pasa de ese plazo, quien espera lee la suya y la base hace dos lecturas.`] : []),
  "- **Sentry encendido** [documento: 04 §11, integración de T-4.2; supuesto para staging]: cada `log.exception` cuesta ≈ 1.7 ms más en el bucle (SDK 3.1.0). Aquí `SENTRY_DSN` está vacío y no aplica; las corridas de staging lo miden si hay excepciones.",
  "- **`comandas_pendientes` sin tope** (nota de la integración de T-3.4): las comandas sin servir de una mesa liberada se quedan así para siempre en la base (regla dura 8: ninguna comanda se pierde); desde T-4.78 ya no viajan en `GET /op/comandas`. En esta medición se vio crecer corrida tras corrida hasta que el sembrador las sirvió antes de liberar. Dato por conseguir: cuántas quedan así en el piloto (consulta de G1).",
  "",
);

process.stdout.write(out.join("\n") + "\n");
