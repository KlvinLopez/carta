// Comprueba que cada cifra de «Historia de una mesa» sale del JSON del generador (lección 48 de /orquestar).
// Uso, desde la raíz del repositorio:  NODE_PATH=$(npm root -g) node docs/informes/2026-12-05-historia-de-una-mesa/comprobar.mjs
// 1. Recorre los trece pasos en Chromium. Cada cifra o texto de datos de la página es un <span data-j="ruta" data-f="formato">:
//    se resuelve la ruta contra docs/research/2026-12-05-historia-de-una-mesa.json (el original, no la copia incrustada),
//    se formatea con funciones propias de este guion y se compara con lo que muestra la página.
// 2. Quitados esos spans, el texto visible que queda no puede tener dígitos salvo referencias (T-3.2, AC-29.1, 03 §7, v0.1.0…).
// 3. La página no desborda a 390 px y no lanza errores. Sale con 1 si algo falla.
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
  kb: (v) => `${(v / 1024).toFixed(1)} KB`,
  pct: (v) => `${Math.round(v * 100)} %`,
  sp: (v) => `${v < 0 ? '−' : '+'}${Math.round(Math.abs(v) * 100)} %`,
  d1: (v) => v.toFixed(1),
  mb: (v) => `${v.toFixed(1)} MB`,
  s: (v) => `${v.toFixed(2)} s`,
  t: (v) => String(v).replace(/`/g, ''),
};
const REFERENCIAS = [
  /\b(T|AC|ADR|INV)-\d+(\.\d+)*/g, /\b0\d §\d+/g, /§\d+/g, /\bv\d+\.\d+\.\d+/g, /\bR2\b/g,
  /\b\d+ de (noviembre|diciembre)/g, /\bSpec \d+/g, /\b\d{4}_[a-z_]+/g,
];
const norm = (s) => s.replace(/\s+/g, ' ').trim();

const fallas = [];
let revisadas = 0;
const b = await chromium.launch();
for (const [ancho, alto] of [[1280, 900], [390, 844]]) {
  const p = await b.newPage({ viewport: { width: ancho, height: alto }, reducedMotion: 'reduce' });
  const errores = [];
  p.on('pageerror', (e) => errores.push(e.message));
  await p.setContent(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>${html}</body></html>`);
  await p.waitForTimeout(300);
  for (let k = 0; k < D.pasos.length; k++) {
    const r = await p.evaluate(() => {
      document.querySelectorAll('details').forEach((d) => (d.open = true));
      const cifras = [...document.querySelectorAll('[data-j]')].map((e) => ({ j: e.dataset.j, f: e.dataset.f, t: e.textContent }));
      const copia = document.body.cloneNode(true);
      copia.querySelectorAll('[data-j],script,style,title').forEach((e) => e.remove());
      return { cifras, resto: copia.textContent, ancho: document.documentElement.scrollWidth };
    });
    for (const c of r.cifras) {
      revisadas++;
      const v = get(c.j);
      if (v === undefined || v === null) { fallas.push(`paso ${k}: ruta inexistente ${c.j}`); continue; }
      const esperado = FMT[c.f](v);
      if (norm(esperado) !== norm(c.t)) fallas.push(`paso ${k}: ${c.j} muestra «${c.t}» y el JSON da «${esperado}»`);
    }
    let resto = r.resto;
    for (const re of REFERENCIAS) resto = resto.replace(re, '');
    const sueltos = [...resto.matchAll(/.{0,30}\d.{0,30}/g)].map((m) => norm(m[0]));
    for (const s of sueltos) fallas.push(`paso ${k} a ${ancho} px: dígito fuera del JSON: «${s}»`);
    if (r.ancho > ancho) fallas.push(`paso ${k}: desborda a ${ancho} px (${r.ancho})`);
    await p.click('#sig');
  }
  for (const e of errores) fallas.push(`error de la página a ${ancho} px: ${e}`);
  await p.close();
}
await b.close();
const unicas = [...new Set(fallas)];
if (unicas.length) {
  console.error(unicas.slice(0, 40).join('\n'));
  console.error(`FALLA: ${unicas.length} problemas (${revisadas} cifras revisadas)`);
  process.exit(1);
}
console.log(`OK: ${revisadas} cifras revisadas en ${D.pasos.length} pasos a 1280 y 390 px; todas salen del JSON y no hay otros dígitos.`);
