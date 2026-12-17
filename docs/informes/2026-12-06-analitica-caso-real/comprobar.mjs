// Comprueba que cada cifra de «La analítica en un caso real» sale del JSON del generador y que la página dice lo que los datos dicen.
// Uso, desde la raíz del repositorio:  NODE_PATH=$(npm root -g) node docs/informes/2026-12-06-analitica-caso-real/comprobar.mjs
// 1. Carga la página en Chromium a 1280 y 390 px. Cada cifra o texto de datos es un <span data-j="ruta" data-f="formato">: se resuelve la
//    ruta contra docs/research/2026-12-06-analitica-caso-real.json (el original, no la copia incrustada), se formatea con funciones propias de
//    este guion y se compara con lo que muestra la página.
// 2. Quitados esos spans, el texto visible que queda no puede tener dígitos salvo referencias (T-3.2, AC-24.3, 03 §7, M1, v1, regla 10…);
//    tampoco los atributos aria-label, title y alt ni el <title>.
// 3. El texto visible fuera de lo rotulado como técnico no lleva nombres internos (snake_case, comillas invertidas) ni jerga sin explicar,
//    y lo técnico va siempre dentro de un <details>.
// 4. Las afirmaciones de la prosa (nada la lee, «baja los viajes», «escribe más que hoy», «el mayor ahorro») se contrastan con los datos.
// 5. La página no desborda a 390 px, no lanza errores y no pide nada fuera de sí misma. Sale con 1 si algo falla.
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const AQUI = path.dirname(new URL(import.meta.url).pathname);
const D = JSON.parse(fs.readFileSync(path.join(AQUI, '../../research/2026-12-06-analitica-caso-real.json'), 'utf8'));
const html = fs.readFileSync(path.join(AQUI, 'index.html'), 'utf8');

const get = (p) => p.split('.').reduce((o, k) => (o == null ? o : o[k]), D);
const miles = (v) => (v < 0 ? '−' : '') + String(Math.round(Math.abs(v))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const TIPO = { scan: 'escaneó el código QR', menu_view: 'abrió el menú', dish_view: 'abrió un platillo', search: 'buscó', filter: 'usó un filtro' };
const FAM = { 'ios-safari': 'iPhone, Safari', 'android-chrome': 'Android, Chrome', samsung: 'Samsung Internet', 'ios-chrome': 'iPhone, Chrome' };
const FMT = {
  n: (v) => miles(v),
  b: (v) => `${miles(v)} bytes`,
  kb: (v) => `${(v / 1000).toFixed(1)} kB`,
  pct: (v) => `${Math.round(v * 100)} %`,
  pct1: (v) => `${(v * 100).toFixed(1)} %`,
  sp: (v) => `${v < 0 ? '−' : '+'}${Math.round(Math.abs(v) * 100)} %`,
  d1: (v) => v.toFixed(1),
  d2: (v) => v.toFixed(2),
  mb: (v) => `${v.toFixed(1)} MB`,
  mb2: (v) => `${v.toFixed(2)} MB`,
  mbn: (v) => `${miles(v)} MB`,
  pct2: (v) => `${(v * 100).toFixed(2)} %`,
  auto: (v) => (v < 1e5 ? `${(v / 1e3).toFixed(1)} kB` : v < 1e6 ? `${Math.round(v / 1e3)} kB` : `${(v / 1e6).toFixed(1)} MB`),
  t: (v) => String(v).replace(/`/g, ''),
  tipo: (v) => TIPO[v] ?? 'otra cosa',
  fam: (v) => FAM[v] ?? 'otro',
  pl: (v) => (v == null ? 'ninguno' : String(v)),
  h: (v) => `${v} h`,
  pesos: (v) => `$${miles(v)}`,
};
const REFERENCIAS = [
  /\b(T|AC|ADR|INV|US)-\d+(\.\d+)*/g, /\b0\d §\d+/g, /§\d+/g, /\bv\d+(\.\d+)*\b/g, /\bR2\b/g, /\b[MG]\d\b/g, /\bregla( dura)? \d+\b/gi,
  /\b\d+ de (noviembre|diciembre)/g, /\bSpec \d+/g, /\bpregunta \d+/g, /\bFase \d+/g, /\b\d{4}_[a-z_]+/g, /\bPostgreSQL\b/g,
];
const norm = (s) => s.replace(/\s+/g, ' ').trim();

const FORMAS = ['hoy', 'contar_por_dia', 'cruda_7_dias_y_conteo', 'fila_por_visita', 'fila_por_visita_y_platillo'];
const I1 = '1', IM = String(D.caso.dias_por_mes), IA = String(D.caso.dias_de_retencion);
// Las cifras clave, con la ruta que deben mostrar (una cifra bien formateada de la ruta equivocada también falla).
const RUTAS = {
  '#hallazgo': [
    'caso.visitas', 'caso.mesas', 'caso.comensales', `escenarios.hoy.por_instante.${I1}.filas`, `escenarios.hoy.por_instante.${I1}.bytes`, 'resumen.parte_analitica_del_dia',
    `escenarios.contar_por_dia.por_instante.${I1}.filas`, `escenarios.contar_por_dia.por_instante.${I1}.bytes`,
    `escenarios.fila_por_visita.por_instante.${I1}.filas`, `escenarios.fila_por_visita.por_instante.${I1}.bytes`,
  ],
  '#kpis': [
    `escenarios.hoy.por_instante.${IA}.bytes`, 'caso.meses_de_retencion', `escenarios.contar_por_dia.por_instante.${IA}.bytes`,
    `escenarios.contar_por_dia.frente_a_hoy.${IA}`, 'capacidad.formas.hoy.caben_vigente', 'capacidad.formas.contar_por_dia.caben_vigente',
  ],
  '#rec-txt': [
    `escenarios.contar_por_dia.frente_a_hoy.${IA}`, 'caso.meses_de_retencion', 'trabajo_de_un_dia.contar_por_dia.wal_frente_a_hoy', 'trabajo_de_un_dia.contar_por_dia.viajes_frente_a_hoy',
    'trabajo_de_un_dia.contar_por_dia.filas_frente_a_hoy', `escenarios.fila_por_visita.frente_a_hoy.${IA}`, 'trabajo_de_un_dia.fila_por_visita.viajes_frente_a_hoy',
    'trabajo_de_un_dia.fila_por_visita.filas_frente_a_hoy', 'trabajo_de_un_dia.fila_por_visita.wal_frente_a_hoy', 'supuestos.telefonos_que_alcanzan_a_mandar_la_fila.valor',
    'capacidad.formas.contar_por_dia.caben_vigente', 'capacidad.formas.fila_por_visita.caben_vigente',
    'retencion_de_03.analitica_accion', 'retencion_de_03.analitica_meses', 'capacidad.crecimiento_de_hoy_por_mes_mb', 'caso.meses_de_retencion',
    `escenarios.hoy.por_instante.${IA}.bytes`, `escenarios.contar_por_dia.por_instante.${IA}.bytes`, `escenarios.contar_por_dia.frente_a_hoy.${IA}`,
    'capacidad.peor_caso_contar_por_dia.master_chef.platillos_del_tope', 'capacidad.peor_caso_contar_por_dia.master_chef.mb_13_meses', 'caso.meses_de_retencion',
    'idempotencia_de_contadores.retencion_horas', 'idempotencia_de_contadores.filas_que_se_guardan', 'idempotencia_de_contadores.bytes_que_se_guardan',
    'idempotencia_de_contadores.bytes_por_lote', 'idempotencia_de_contadores.viajes_de_mas_frente_a_contar', 'idempotencia_de_contadores.bitacora_de_mas_frente_a_contar',
    'trabajo_de_un_dia.contar_por_dia_con_ids.wal_frente_a_hoy',
  ],
  '#rec-alt': [
    'trabajo_de_un_dia.cruda_7_dias_y_conteo.viajes_frente_a_hoy', 'trabajo_de_un_dia.cruda_7_dias_y_conteo.wal_frente_a_hoy',
  ],
};
const CASOS = [
  ['pct', 0.495, '50 %'], ['pct', 0.4944, '49 %'], ['pct1', 0.3957, '39.6 %'], ['sp', -0.986, '−99 %'], ['sp', 0.22, '+22 %'], ['sp', 0.014, '+1 %'],
  ['d1', 398.9333, '398.9'], ['d2', 1.0191, '1.02'], ['mb', 22.2147, '22.2 MB'], ['mb2', 6.63, '6.63 MB'], ['mbn', 2260.9, '2,261 MB'], ['pct2', 0.00021, '0.02 %'], ['pct1', 0.001, '0.1 %'], ['kb', 1536, '1.5 kB'], ['n', 9388, '9,388'],
  ['n', -1234567, '−1,234,567'], ['b', 1000, '1,000 bytes'], ['auto', 3200, '3.2 kB'], ['auto', 95872, '95.9 kB'], ['auto', 601680, '602 kB'],
  ['auto', 1245824, '1.2 MB'], ['h', 14, '14 h'], ['pesos', 36020, '$36,020'], ['pl', null, 'ninguno'], ['tipo', 'dish_view', 'abrió un platillo'],
];

const fallas = [];
let revisadas = 0;
const nota = (m) => fallas.push(m);

// --- Los datos dicen lo que la prosa afirma ---
const cod = D.codigo_de_hoy;
if (cod.lee_filas !== false || cod.borra_filas !== false || cod.endpoint_de_metricas !== false)
  nota('la prosa dice que nada lee, agrega ni purga la tabla y que no hay consulta de métricas, y el JSON no lo confirma');
if (JSON.stringify(cod.tipos_que_manda_el_telefono) !== JSON.stringify(['menu_view', 'dish_view', 'search', 'filter']) || JSON.stringify(cod.tipos_que_escribe_el_servidor) !== JSON.stringify(['scan']))
  nota(`los tipos de evento de hoy cambiaron: ${cod.tipos_que_manda_el_telefono} / ${cod.tipos_que_escribe_el_servidor}; la prosa nombra cuatro del teléfono y el escaneo del servidor`);
if (JSON.stringify(D.formas) !== JSON.stringify(FORMAS)) nota(`las formas del JSON no son las cinco fijas: ${D.formas}`);
const r = D.camino_real.replica;
if (!(r.mismos_tipos && r.mismas_llaves && r.filas_reales === r.filas_replica && r.bytes_montón_real === r.bytes_montón_replica)) nota('la réplica de «hoy» no coincide con lo que escribió la API');
if (D.caso.dias_historial_propuesto !== D.caso.dias_por_mes) nota('el historial propuesto y el mes de la medición ya no son los mismos días: la capacidad «a 30 días» usa un mes');
const T = D.trabajo_de_un_dia, E = D.escenarios, CAPF = D.capacidad.formas;
const bytes13 = (f) => E[f].por_instante[IA].bytes;
const afirmaciones = [
  ['«contar por día» es la forma que menos pesa a 13 meses de las cuatro propuestas', FORMAS.slice(1).every((f) => bytes13('contar_por_dia') <= bytes13(f))],
  ['«contar por día» no cambia los viajes a la base', T.contar_por_dia.viajes_frente_a_hoy === 0],
  ['«contar por día» baja la bitácora', T.contar_por_dia.wal_frente_a_hoy < 0],
  ['la fila por visita baja viajes y bitácora', T.fila_por_visita.viajes_frente_a_hoy < 0 && T.fila_por_visita.wal_frente_a_hoy < 0],
  ['lo crudo unos días y el conteo escribe más que hoy (viajes y bitácora)', T.cruda_7_dias_y_conteo.viajes_frente_a_hoy > 0 && T.cruda_7_dias_y_conteo.wal_frente_a_hoy > 0],
  ['las cuatro propuestas pesan menos que hoy a 13 meses', FORMAS.slice(1).every((f) => bytes13(f) < bytes13('hoy'))],
  ['con la política vigente caben más con «contar por día» que hoy', CAPF.contar_por_dia.caben_vigente > CAPF.hoy.caben_vigente],
  ['en disco, contar por día y fila por visita quedan casi igual (la recomendación lo dice)', Math.abs(CAPF.contar_por_dia.caben_vigente - CAPF.fila_por_visita.caben_vigente) <= 2],
  ['«contar por día» no baja las filas escritas y la fila por visita sí', T.contar_por_dia.filas_frente_a_hoy === 0 && T.fila_por_visita.filas_frente_a_hoy < 0],
  ['guardar los identificadores de lote cuesta viajes de más pero sigue escribiendo menos bitácora que hoy', D.idempotencia_de_contadores.viajes_de_mas_por_dia > 0 && T.contar_por_dia_con_ids.wal_frente_a_hoy < 0],
  ['el supuesto de la fila por visita es que todos los teléfonos la mandan', D.supuestos.telefonos_que_alcanzan_a_mandar_la_fila.valor === 1],
  ['la bitácora varía entre repeticiones menos que la tolerancia', D.determinismo.variacion_maxima_wal < D.determinismo.tolerancia_wal],
  ['las huellas de red distintas de la réplica son las de la app', D.camino_real.replica.ips_distintas_real === D.camino_real.replica.ips_distintas_replica],
  ['hay más de una marca del ciclo por visita (el ciclo completo) y claves de reintento en la operación medida', D.operacion.marca_ciclo_filas > D.metricas_del_dia.sesiones && D.operacion.idempotencia_filas > 0],
  ['las visitas de mesa no son las mesas', D.caso.visitas !== D.caso.mesas],
  ['con la carta máxima «contar por día» sigue pesando menos que hoy', D.capacidad.peor_caso_contar_por_dia.master_chef.mb_13_meses * 1e6 < bytes13('hoy')],
  ['la analítica pesa menos que sesiones y órdenes en el disco de un restaurante', CAPF.hoy.parte_analitica_vigente < 0.5],
  ['10 restaurantes como éste caben en el volumen que se paga', D.resumen.disco_de_10_restaurantes_como_la_ceiba_hoy_mb < D.capacidad.volumen_gb * 1000],
  ['las métricas M1, M3 y M4 se pueden calcular desde la operación: el día tiene visitas, comensales y comandas', D.metricas_del_dia.sesiones > 0 && D.metricas_del_dia.comensales > 0 && D.metricas_del_dia.comandas > 0],
  ['las filas del día en «contar por día» son menos que las de hoy', E.contar_por_dia.por_instante[I1].filas < E.hoy.por_instante[I1].filas],
  ['los platillos más vistos salen igual con hoy, contar por día y fila por visita y platillos', ['contar_por_dia', 'fila_por_visita_y_platillo'].every((f) => JSON.stringify(D.preguntas.platillos_mas_vistos[f]) === JSON.stringify(D.preguntas.platillos_mas_vistos.hoy))],
  ['la fila por visita no contesta los platillos más vistos (y la de platillos sí)', D.preguntas.platillos_mas_vistos.fila_por_visita === null && D.preguntas.platillos_mas_vistos.fila_por_visita_y_platillo !== null],
  ['contar por día no distingue personas: no puede decir cuántos miran y piden', D.preguntas.comensales_que_miran_y_piden.contar_por_dia === null],
];
for (const [texto, ok] of afirmaciones) if (!ok) nota(`la prosa afirma algo que los datos no cumplen: ${texto}`);
// Las preguntas fijas (once) y las cinco formas.
if (Object.keys(D.preguntas).length !== 11) nota(`la tabla de preguntas espera once; hay ${Object.keys(D.preguntas).length}`);
// Los supuestos fijos.
if (Object.keys(D.supuestos).length !== 11) nota(`los supuestos del JSON ya no son los once que lista la página: ${Object.keys(D.supuestos).length}`);

const bloque = fs.readFileSync(path.join(AQUI, 'plantilla.html'), 'utf8').split('/*FMT*/')[1]?.split('/*FIN-FMT*/')[0];
if (!bloque) nota('la plantilla no tiene el bloque /*FMT*/ … /*FIN-FMT*/');
const FMT_PAGINA = bloque ? new Function('md', `${bloque}; return FMT;`)((v) => String(v)) : {};
for (const [f, v, esperado] of CASOS) {
  if (FMT[f](v) !== esperado) nota(`formateador ${f}(${v}) del comprobador da «${FMT[f](v)}», se esperaba «${esperado}»`);
  if (FMT_PAGINA[f] && FMT_PAGINA[f](v) !== esperado) nota(`formateador ${f}(${v}) de la página da «${FMT_PAGINA[f](v)}», se esperaba «${esperado}»`);
}
if (bloque) for (const f of Object.keys(FMT_PAGINA)) if (!(f in FMT)) nota(`la página usa el formato «${f}» que el comprobador no conoce`);

const b = await chromium.launch();
for (const [ancho, alto] of [[1280, 900], [390, 844]]) {
  const p = await b.newPage({ viewport: { width: ancho, height: alto }, reducedMotion: 'reduce' });
  const errores = [];
  p.on('pageerror', (e) => errores.push(e.message));
  const fuera = [];
  p.on('request', (q) => { if (!q.url().startsWith('data:') && !q.url().startsWith('about:')) fuera.push(q.url()); });
  await p.setContent(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>${html}</body></html>`);
  await p.waitForTimeout(300);
  const rutas = await p.evaluate((sels) => Object.fromEntries(sels.map((s) => [s, [...document.querySelectorAll(s + ' [data-j]')].map((e) => e.dataset.j)])), Object.keys(RUTAS));
  for (const [sel, esperadas] of Object.entries(RUTAS)) {
    if (JSON.stringify(rutas[sel]) !== JSON.stringify(esperadas))
      nota(`${sel}: las rutas de sus cifras son ${JSON.stringify(rutas[sel])} y se esperaban ${JSON.stringify(esperadas)}`);
  }
  const r = await p.evaluate(() => {
    document.querySelectorAll('details').forEach((d) => (d.open = true));
    const cifras = [...document.querySelectorAll('[data-j]')].map((e) => ({ j: e.dataset.j, f: e.dataset.f, t: e.textContent }));
    const copia = document.body.cloneNode(true);
    copia.querySelectorAll('[data-j],script,style,title,pre').forEach((e) => e.remove());
    // nombres de archivo o de función dentro de <code> (sin espacios): rotulados como código, no son cifras de la página
    copia.querySelectorAll('code').forEach((e) => { if (/^[\w./<>&;-]+$/.test(e.textContent)) e.remove(); });
    copia.querySelectorAll('details[data-tecnico] code').forEach((e) => e.remove());
    copia.querySelectorAll('th,td,li,p,dd,dt,div,h1,h2,h3,b,i,small,summary,span').forEach((e) => e.append(' '));
    const atributos = [...document.querySelectorAll('[aria-label],[title],[alt]')].flatMap((e) => ['aria-label', 'title', 'alt'].map((a) => e.getAttribute(a) || ''));
    const sueltosTec = [...document.querySelectorAll('[data-tecnico]')].filter((e) => !e.closest('details')).length;
    const llano = document.body.cloneNode(true);
    llano.querySelectorAll('[data-tecnico],script,style,title').forEach((e) => e.remove());
    const mesasMal = [...document.querySelectorAll('[data-j="caso.visitas"],[data-j="metricas_del_dia.sesiones"]')].filter((e) => /^\s*mesas\b/.test(e.nextSibling?.textContent || '')).length;
    const regla10 = [...llano.textContent.matchAll(/regla 10/gi)].filter((m) => !/personales/i.test(llano.textContent.slice(Math.max(0, m.index - 20), m.index + 130))).length;
    const conteos = {
      mesasMal, regla10,
      tarjetas: document.querySelectorAll('#escenarios > .tarjeta').length,
      filasPeso: document.querySelectorAll('#t-peso tbody tr').length,
      filasPreguntas: document.querySelectorAll('#t-preguntas tbody tr').length,
      colsPreguntas: document.querySelectorAll('#t-preguntas thead th').length,
      filasMuestra: document.querySelectorAll('#t-muestra tbody tr').length,
      filasCab: document.querySelectorAll('#t-cab tbody tr').length,
      detallesCerrados: [...document.querySelectorAll('details')].length,
    };
    return { sueltosTec, llano: llano.textContent, cifras, resto: [copia.textContent, document.title, ...atributos].join(' '), ancho: document.documentElement.scrollWidth, titulo: document.title, conteos };
  });
  for (const c of r.cifras) {
    revisadas++;
    const v = get(c.j);
    if (v === undefined || v === null) { if (c.f === 'pl' && v === null) { /* ninguno */ } else { nota(`ruta inexistente ${c.j}`); continue; } }
    if (!FMT[c.f]) { nota(`formato desconocido ${c.f} en ${c.j}`); continue; }
    const esperado = FMT[c.f](v);
    if (norm(esperado) !== norm(c.t)) nota(`${c.j} muestra «${c.t}» y el JSON da «${esperado}»`);
  }
  if (r.cifras.length < 300) nota(`la página tiene sólo ${r.cifras.length} cifras con ruta; se esperaban más de trescientas`);
  if (r.conteos.tarjetas !== FORMAS.length) nota(`hay ${r.conteos.tarjetas} tarjetas de escenario y se esperaban ${FORMAS.length}`);
  if (r.conteos.filasPeso !== FORMAS.length) nota(`la tabla de peso tiene ${r.conteos.filasPeso} filas`);
  if (r.conteos.filasPreguntas !== 11 || r.conteos.colsPreguntas !== 1 + FORMAS.length) nota(`la tabla de preguntas es de ${r.conteos.filasPreguntas}×${r.conteos.colsPreguntas}`);
  if (r.conteos.filasMuestra !== D.camino_real.muestra.length) nota('la muestra de filas reales no coincide con el JSON');
  if (r.conteos.filasCab !== FORMAS.length) nota(`la tabla de capacidad tiene ${r.conteos.filasCab} filas`);
  if (r.conteos.mesasMal) nota(`${r.conteos.mesasMal} cifras de visitas de mesa dicen «mesas»`);
  if (r.conteos.regla10) nota(`${r.conteos.regla10} menciones de la regla 10 sin explicar que es de no guardar datos personales`);
  if (r.titulo !== 'Analítica, caso real') nota(`título del documento: «${r.titulo}»`);
  if (r.sueltosTec) nota(`${r.sueltosTec} bloques técnicos a la vista, fuera de un desplegable`);
  const internos = [...r.llano.matchAll(/.{0,30}(`|\b[a-z]+_[a-z0-9_]+\b|\b(INSERT|UPDATE|NOTIFY|ETag|GET|POST|SQL|JSON|uuid|worker|cookie|tupla|transacci[oó]n|miembros?|endpoint|savepoint|upsert|commit|hash|Zipf|Railway|API)\b|p[aá]gina completa|puntos? de control).{0,30}/g)].map((m) => norm(m[0]));
  for (const t of internos) nota(`a ${ancho} px: nombre interno o jerga sin explicar a la vista: «${t}»`);
  let resto = r.resto;
  for (const re of REFERENCIAS) resto = resto.replace(re, '');
  for (const s of [...resto.matchAll(/.{0,30}\d.{0,30}/g)].map((m) => norm(m[0]))) nota(`a ${ancho} px: dígito fuera del JSON: «${s}»`);
  if (r.ancho > ancho) nota(`desborda a ${ancho} px (${r.ancho})`);
  for (const e of errores) nota(`error de la página a ${ancho} px: ${e}`);
  for (const u of fuera) nota(`la página pide algo fuera de sí misma: ${u}`);
  await p.close();
}
await b.close();
const unicas = [...new Set(fallas)];
if (unicas.length) {
  console.error(unicas.slice(0, 50).join('\n'));
  console.error(`FALLA: ${unicas.length} problemas (${revisadas} cifras revisadas)`);
  process.exit(1);
}
console.log(`OK: ${CASOS.length} casos de formato en la página y aquí, ${afirmaciones.length} afirmaciones de la prosa contrastadas con los datos, ${revisadas} cifras revisadas a 1280 y 390 px; todas salen del JSON y no hay otros dígitos.`);
