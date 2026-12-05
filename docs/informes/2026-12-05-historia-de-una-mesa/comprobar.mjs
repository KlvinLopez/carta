// Comprueba que cada cifra de «Historia de una mesa» sale del JSON del generador (lección 48 de /orquestar).
// Uso, desde la raíz del repositorio:  NODE_PATH=$(npm root -g) node docs/informes/2026-12-05-historia-de-una-mesa/comprobar.mjs
// 1. Recorre los trece pasos en Chromium. Cada cifra o texto de datos de la página es un <span data-j="ruta" data-f="formato">:
//    se resuelve la ruta contra docs/research/2026-12-05-historia-de-una-mesa.json (el original, no la copia incrustada),
//    se formatea con funciones propias de este guion y se compara con lo que muestra la página.
// 2. Quitados esos spans, el texto visible que queda no puede tener dígitos salvo referencias (T-3.2, AC-29.1, 03 §7, v0.1.0…).
//    También los atributos aria-label, title y alt, y el <title> del documento.
//    El texto visible fuera de lo rotulado como técnico no lleva nombres internos (snake_case, comillas invertidas) ni jerga sin explicar.
// 3. Los trece pasos son los fijos; las cifras clave muestran su ruta fija; comprobacion_updates.cuadra es true; los formateadores de
//    la página y de este guion dan lo mismo con entradas fijas.
// 4. La página no desborda a 390 px, no lanza errores y no pide nada fuera de sí misma. Sale con 1 si algo falla.
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const AQUI = path.dirname(new URL(import.meta.url).pathname);
const D = JSON.parse(fs.readFileSync(path.join(AQUI, '../../research/2026-12-05-historia-de-una-mesa.json'), 'utf8'));
const html = fs.readFileSync(path.join(AQUI, 'index.html'), 'utf8');

const get = (p) => p.split('.').reduce((o, k) => (o == null ? o : o[k]), D);
const miles = (v) => (v < 0 ? '−' : '') + String(Math.round(Math.abs(v))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const FMT = {
  n: (v) => miles(v),
  b: (v) => `${miles(v)} bytes`,
  kb: (v) => `${(v / 1000).toFixed(1)} kB`,
  pct: (v) => `${Math.round(v * 100)} %`,
  sp: (v) => `${v < 0 ? '−' : '+'}${Math.round(Math.abs(v) * 100)} %`,
  d1: (v) => v.toFixed(1),
  mb: (v) => `${v.toFixed(1)} MB`,
  s: (v) => `${v.toFixed(2)} s`,
  t: (v) => String(v).replace(/`/g, ''),
};
const REFERENCIAS = [
  /\b(T|AC|ADR|INV)-\d+(\.\d+)*/g, /\b0\d §\d+/g, /§\d+/g, /\bv\d+\.\d+\.\d+/g, /\bR2\b/g,
  /\b\d+ de (noviembre|diciembre)/g, /\bSpec \d+/g, /\bFase \d+/g, /\b\d{4}_[a-z_]+/g,
];
const norm = (s) => s.replace(/\s+/g, ' ').trim();

// B1: los trece pasos de la historia, fijos (quitar o reordenar uno debe fallar).
const PASOS = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9', 'p10', 'p11', 'p12', 'p13'];
// B3: las cifras clave, con la ruta que deben mostrar (una cifra bien formateada de la ruta equivocada también falla).
const CLAVES = [
  ['#hallazgo [data-j]', 0, 'resumen.bytes_vivos_al_final'],
  ['#hallazgo [data-j]', 1, 'retencion.meses_sesiones'],
  ['#hallazgo [data-j]', 2, 'resumen.parte_analitica_de_lo_vivo'],
  ['#hallazgo [data-j]', 3, 'retencion.meses_analitica'],
  ['#hallazgo [data-j]', 4, 'resumen.updates'],
  ['#hallazgo [data-j]', 6, 'resumen.avisos_notify'],
  ['#kpis [data-j]', 1, 'resumen.filas_insertadas'],
  ['#kpis [data-j]', 2, 'resumen.bytes_que_se_quedan'],
  ['#cap-txt [data-j]', 1, 'decisiones.historial_gratuito.capacidad.politica_vigente'],
  ['#cap-txt [data-j]', 2, 'decisiones.historial_gratuito.capacidad.propuesta_30_dias'],
  ['#cap-txt [data-j]', 3, 'decisiones.historial_gratuito.capacidad.con_30_dias_y_analitica_por_dia'],
];
// C3 de la segunda vuelta: la secuencia completa de rutas de las frases con cifras (cabecera, tarjetas, capacidad, analítica y
// ejemplos de las decisiones). Revisada a mano contra la frase que rodea a cada cifra; una cifra que apunte a otra ruta válida falla.
const RUTAS = {
 '#hallazgo': [
  'resumen.bytes_vivos_al_final',
  'retencion.meses_sesiones',
  'resumen.parte_analitica_de_lo_vivo',
  'retencion.meses_analitica',
  'resumen.updates',
  'resumen.bytes_update',
  'resumen.avisos_notify'
 ],
 '#kpis': [
  'resumen.bytes_vivos_al_final',
  'resumen.filas_insertadas',
  'resumen.bytes_que_se_quedan',
  'resumen.bytes_analitica',
  'analitica.eventos',
  'resumen.bytes_update',
  'resumen.updates_hot',
  'resumen.updates',
  'resumen.avisos_notify',
  'resumen.transacciones'
 ],
 '#cap-txt': [
  'decisiones.historial_gratuito.capacidad.plan_de_hoy',
  'decisiones.historial_gratuito.capacidad.politica_vigente',
  'decisiones.historial_gratuito.capacidad.propuesta_30_dias',
  'decisiones.historial_gratuito.capacidad.con_30_dias_y_analitica_por_dia'
 ],
 '#anat-txt': [
  'analitica.eventos',
  'analitica.bytes_por_evento',
  'analitica.tupla_por_evento',
  'analitica.indices_por_evento',
  'analitica.entradas_de_indice_por_evento.0',
  'analitica.bytes_de_columnas_repetidas',
  'noviembre.eventos',
  'noviembre.analitica'
 ],
 '#dec-tope_de_lineas .ej': [
  'decisiones.tope_de_lineas.ejemplo_medido.lineas',
  'decisiones.tope_de_lineas.ejemplo_medido.bytes_por_linea_medidos',
  'decisiones.tope_de_lineas.ejemplo_medido.bytes_500_lineas_medidos',
  'decisiones.tope_de_lineas.ejemplo_medido.avisos_notify',
  'decisiones.tope_de_lineas.ejemplo_medido.crecimiento_bytes',
  'decisiones.tope_de_lineas.ejemplo_medido.segundos_solo_sql_local'
 ],
 '#dec-cancelar_lo_confirmado .ej': [
  'decisiones.cancelar_lo_confirmado.ejemplo_medido.cancelar.escrituras.0.tabla_es',
  'decisiones.cancelar_lo_confirmado.ejemplo_medido.cancelar.escrituras.0.fila',
  'decisiones.cancelar_lo_confirmado.ejemplo_medido.cancelar.escrituras.0.bytes',
  'decisiones.cancelar_lo_confirmado.ejemplo_medido.cancelar.escrituras.1.tabla_es',
  'decisiones.cancelar_lo_confirmado.ejemplo_medido.cancelar.escrituras.1.fila',
  'decisiones.cancelar_lo_confirmado.ejemplo_medido.cancelar.escrituras.1.bytes',
  'decisiones.cancelar_lo_confirmado.ejemplo_medido.cancelar.escrituras.2.tabla_es',
  'decisiones.cancelar_lo_confirmado.ejemplo_medido.cancelar.escrituras.2.fila',
  'decisiones.cancelar_lo_confirmado.ejemplo_medido.cancelar.escrituras.2.bytes',
  'decisiones.cancelar_lo_confirmado.ejemplo_medido.rechazo_en_una_orden_que_se_arma.mensaje',
  'decisiones.cancelar_lo_confirmado.nota_del_ejemplo'
 ],
 '#dec-historial_gratuito .ej': [
  'resumen.bytes_vivos_al_final',
  'retencion.categorias.analitica',
  'retencion.categorias.mesa',
  'decisiones.historial_gratuito.capacidad.archivar.1.riesgo'
 ]
};
// C1: los formateadores, con entradas fijas; se prueban los de este guion y los de la página (bloque /*FMT*/ de la plantilla).
const CASOS = [
  ['pct', 0.495, '50 %'], ['pct', 0.4944, '49 %'], ['pct', 0.5, '50 %'], ['sp', -0.743, '−74 %'], ['sp', 0.22, '+22 %'],
  ['d1', 398.9333, '398.9'], ['mb', 22.2147, '22.2 MB'], ['kb', 1536, '1.5 kB'], ['kb', 24452, '24.5 kB'], ['n', 9388, '9,388'],
  ['n', -1234567, '−1,234,567'], ['b', 1000, '1,000 bytes'], ['s', 0.6, '0.60 s'],
];

const fallas = [];
let revisadas = 0;
if (JSON.stringify(D.pasos.map((p) => p.id)) !== JSON.stringify(PASOS)) fallas.push(`los pasos del JSON no son los trece fijos: ${D.pasos.map((p) => p.id)}`);
if (D.comprobacion_updates?.cuadra !== true) fallas.push('comprobacion_updates.cuadra no es true: las versiones muertas no cuadran con los UPDATE');
// C1 de la segunda vuelta: los avisos, con la marca del generador y recalculados aquí operación por operación.
if (D.comprobacion_avisos?.cuadra !== true) fallas.push('comprobacion_avisos.cuadra no es true: los avisos no cuadran con los disparadores');
{
  const ops = [...D.pasos.flatMap((p) => p.operaciones), D.filas_de_referencia, D.decisiones.cancelar_lo_confirmado.ejemplo_medido.cancelar];
  for (const op of ops) {
    const recibidos = Object.fromEntries(Object.entries(op.avisos ?? {}).map(([c, v]) => [c, v.avisos]));
    if (JSON.stringify(recibidos, Object.keys(recibidos).sort()) !== JSON.stringify(op.avisos_esperados ?? null, Object.keys(op.avisos_esperados ?? {}).sort()))
      fallas.push(`avisos de «${op.nombre}»: llegaron ${JSON.stringify(recibidos)} y se esperaban ${JSON.stringify(op.avisos_esperados)}`);
  }
  const e5 = D.comprobacion_avisos?.experimento_500;
  if (!e5 || e5.recibidos !== e5.esperados) fallas.push(`avisos de las 500 líneas: ${JSON.stringify(e5)}`);
}
const bloque = fs.readFileSync(path.join(AQUI, 'plantilla.html'), 'utf8').split('/*FMT*/')[1]?.split('/*FIN-FMT*/')[0];
if (!bloque) fallas.push('la plantilla no tiene el bloque /*FMT*/ … /*FIN-FMT*/');
const FMT_PAGINA = bloque ? new Function('md', `${bloque}; return FMT;`)((v) => String(v)) : {};
for (const [f, v, esperado] of CASOS) {
  if (FMT[f](v) !== esperado) fallas.push(`formateador ${f}(${v}) del comprobador da «${FMT[f](v)}», se esperaba «${esperado}»`);
  if (FMT_PAGINA[f] && FMT_PAGINA[f](v) !== esperado) fallas.push(`formateador ${f}(${v}) de la página da «${FMT_PAGINA[f](v)}», se esperaba «${esperado}»`);
}
const b = await chromium.launch();
for (const [ancho, alto] of [[1280, 900], [390, 844]]) {
  const p = await b.newPage({ viewport: { width: ancho, height: alto }, reducedMotion: 'reduce' });
  const errores = [];
  p.on('pageerror', (e) => errores.push(e.message));
  await p.setContent(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>${html}</body></html>`);
  const fuera = [];
  p.on('request', (q) => { if (!q.url().startsWith('data:') && !q.url().startsWith('about:')) fuera.push(q.url()); });
  await p.waitForTimeout(300);
  const claves = await p.evaluate((cl) => cl.map(([sel, n]) => document.querySelectorAll(sel)[n]?.dataset.j ?? null), CLAVES);
  CLAVES.forEach(([sel, n, ruta], m) => { if (claves[m] !== ruta) fallas.push(`${sel} nº ${n} muestra la ruta ${claves[m]}, se esperaba ${ruta}`); });
  const rutas = await p.evaluate((sels) => Object.fromEntries(sels.map((s) => [s, [...document.querySelectorAll(s + ' [data-j]')].map((e) => e.dataset.j).filter((j) => !j.startsWith('analitica.indices_es') && !j.startsWith('analitica.columnas_repetidas_es'))])), Object.keys(RUTAS));
  for (const [sel, esperadas] of Object.entries(RUTAS)) {
    if (JSON.stringify(rutas[sel]) !== JSON.stringify(esperadas)) fallas.push(`${sel}: las rutas de sus cifras son ${JSON.stringify(rutas[sel])} y se esperaban ${JSON.stringify(esperadas)}`);
  }
  for (let k = 0; k < PASOS.length; k++) {
    if (!D.pasos[k]) { fallas.push(`falta el paso ${PASOS[k]} en el JSON`); break; }
    const r = await p.evaluate(() => {
      document.querySelectorAll('details').forEach((d) => (d.open = true));
      const cifras = [...document.querySelectorAll('[data-j]')].map((e) => ({ j: e.dataset.j, f: e.dataset.f, t: e.textContent }));
      const copia = document.body.cloneNode(true);
      copia.querySelectorAll('[data-j],script,style,title').forEach((e) => e.remove());
      // B2: también los atributos de texto y el título del documento.
      const atributos = [...document.querySelectorAll('[aria-label],[title],[alt]')].flatMap((e) => ['aria-label', 'title', 'alt'].map((a) => e.getAttribute(a) || ''));
      // Lenguaje llano: el texto visible fuera de lo rotulado como técnico (data-tecnico), con las cifras y textos del JSON incluidos.
      // Lo técnico va siempre plegado: dentro de un <details> (cerrado al cargar) o siendo uno.
      const sueltosTec = [...document.querySelectorAll('[data-tecnico]')].filter((e) => !e.closest('details')).length;
      const llano = document.body.cloneNode(true);
      llano.querySelectorAll('[data-tecnico],script,style,title').forEach((e) => e.remove());
      return { sueltosTec, llano: llano.textContent, cifras, resto: [copia.textContent, document.title, ...atributos].join(' '), ancho: document.documentElement.scrollWidth, paso: document.querySelector('#puntos [aria-current=step]')?.getAttribute('aria-label') };
    });
    for (const c of r.cifras) {
      revisadas++;
      const v = get(c.j);
      if (v === undefined || v === null) { fallas.push(`paso ${k}: ruta inexistente ${c.j}`); continue; }
      const esperado = FMT[c.f](v);
      if (norm(esperado) !== norm(c.t)) fallas.push(`paso ${k}: ${c.j} muestra «${c.t}» y el JSON da «${esperado}»`);
    }
    if (r.paso !== D.pasos[k].titulo) fallas.push(`paso ${k}: la página muestra «${r.paso}» y se esperaba «${D.pasos[k].titulo}»`);
    if (r.sueltosTec) fallas.push(`paso ${k}: ${r.sueltosTec} bloques técnicos a la vista, fuera de un desplegable`);
    const internos = [...r.llano.matchAll(/.{0,30}(`|\b[a-z]+_[a-z0-9_]+\b|\b(INSERT|NOTIFY|ETag|GET|POST|SQL|JSON|uuid|worker|cookie|tupla|transacci[oó]n|miembros?|downgrade|savepoint)\b).{0,30}/g)].map((m) => norm(m[0]));
    for (const t of internos) fallas.push(`paso ${k} a ${ancho} px: nombre interno o jerga sin explicar a la vista: «${t}»`);
    let resto = r.resto;
    for (const re of REFERENCIAS) resto = resto.replace(re, '');
    const sueltos = [...resto.matchAll(/.{0,30}\d.{0,30}/g)].map((m) => norm(m[0]));
    for (const s of sueltos) fallas.push(`paso ${k} a ${ancho} px: dígito fuera del JSON: «${s}»`);
    if (r.ancho > ancho) fallas.push(`paso ${k}: desborda a ${ancho} px (${r.ancho})`);
    await p.click('#sig');
  }
  for (const e of errores) fallas.push(`error de la página a ${ancho} px: ${e}`);
  for (const u of fuera) fallas.push(`la página pide algo fuera de sí misma: ${u}`);
  await p.close();
}
await b.close();
const unicas = [...new Set(fallas)];
if (unicas.length) {
  console.error(unicas.slice(0, 40).join('\n'));
  console.error(`FALLA: ${unicas.length} problemas (${revisadas} cifras revisadas)`);
  process.exit(1);
}
console.log(`OK: ${CASOS.length} casos de formato en la página y aquí, ${CLAVES.length} rutas clave, ${revisadas} cifras revisadas en ${PASOS.length} pasos a 1280 y 390 px; todas salen del JSON y no hay otros dígitos.`);
