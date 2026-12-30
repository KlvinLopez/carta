#!/usr/bin/env node
/**
 * TEMPORAL (T-4.139, pedido de la maestra B del 30 de diciembre de 2026): ¿deja Safari de iOS el último cuadro de una
 * animación de 1 ms con `forwards` o `both` sin aplicar? Se quita del árbol en cuanto haya tabla.
 *
 * Primero la captura y después el estilo calculado: leerlo antes podría obligar a la página a ponerse al día.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';

import { comun, decir, esperar, esperarA, levantar, SALIDA } from './entorno.mjs';
import { simctl } from './simulador.mjs';
import { abrirTelefono, EN_IPHONE } from './telefono.mjs';

const VECES = Number(process.env.VECES ?? 5);
const VECES_E = Number(process.env.VECES_E ?? 10);
const N = 200;
const CASOS = {
  a: { que: 'a) la ayuda: de escondido a visible, forwards', base: 'visibility:hidden;opacity:0', cuadros: 'to{visibility:visible;opacity:1}', relleno: 'forwards', seVe: true },
  b: { que: 'b) el aviso: de visible a escondido, forwards', base: '', cuadros: 'to{visibility:hidden}', relleno: 'forwards', seVe: false },
  b2: { que: 'b2) como «Agregado»: además opacity a 0 y sube 4 px', base: '', cuadros: 'to{opacity:0;transform:translateY(-4px);visibility:hidden}', relleno: 'forwards', seVe: false },
  c0: { que: 'c) la hoja, both, sin demora', base: '', cuadros: 'from{transform:translateY(40px);opacity:0}to{transform:translateY(0);opacity:1}', relleno: 'both', seVe: true, sinDemora: true },
  c: { que: 'c) la hoja, both, con demora', base: '', cuadros: 'from{transform:translateY(40px);opacity:0}to{transform:translateY(0);opacity:1}', relleno: 'both', seVe: true },
};
const DURACIONES = [1, 150, 300];
const sitio = (i) => ({ x: 4 + (i % 10) * 38, y: 28 + Math.floor(i / 10) * 30 });
const demora = (i) => (0.2 + (i / (N - 1)) * 2.8).toFixed(3);
const pagina = ({ base, cuadros, relleno, sinDemora }, ms) => `<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><style>
html,body{margin:0;background:#fff}
#marca{position:absolute;left:4px;top:4px;width:16px;height:16px;background:#ff00ff}
.c{position:absolute;width:24px;height:18px;background:#000;${base};animation-name:x;animation-duration:${ms}ms;animation-timing-function:linear;animation-fill-mode:${relleno}}
@keyframes x{${cuadros}}
</style></head><body><div id="marca"></div>${Array.from({ length: N }, (_, i) => `<div class="c" style="left:${sitio(i).x}px;top:${sitio(i).y}px;animation-delay:${sinDemora ? 0 : demora(i)}s"></div>`).join('')}</body></html>`;

/** Como al final de la animación, con holgura para el redondeo: un `translateY` de 4e-12 px no es «mal». */
function quieta(t) {
  if (t === 'none') return true;
  const m = t.match(/-?[\d.]+(?:e-?\d+)?/g).map(Number);
  return [1, 0, 0, 1, 0, 0].every((x, i) => Math.abs(m[i] - x) < 0.01);
}
/** «min a max» de una lista, o el único valor. */
function entre(valores) {
  const v = valores.filter((x) => x !== null && x !== undefined).map(Number);
  if (!v.length) return 'sin dato';
  const [a, b] = [Math.min(...v), Math.max(...v)];
  return a === b ? String(a) : `${a} a ${b}`;
}
/** Lo justo para leer un PNG de 8 o 16 bits sin entrelazar, en RGB o RGBA. */
function leerPng(datos) {
  let p = 8;
  let ancho;
  let alto;
  let bits;
  let tipo;
  const trozos = [];
  while (p < datos.length) {
    const largo = datos.readUInt32BE(p);
    const nombre = datos.toString('latin1', p + 4, p + 8);
    const cuerpo = datos.subarray(p + 8, p + 8 + largo);
    if (nombre === 'IHDR') [ancho, alto, bits, tipo] = [cuerpo.readUInt32BE(0), cuerpo.readUInt32BE(4), cuerpo[8], cuerpo[9]];
    if (nombre === 'IDAT') trozos.push(cuerpo);
    p += 12 + largo;
  }
  const canales = tipo === 6 ? 4 : tipo === 2 ? 3 : 0;
  if (!canales || (bits !== 8 && bits !== 16)) throw new Error(`PNG que no sé leer: tipo ${tipo}, ${bits} bits.`);
  const paso = canales * (bits / 8);
  const linea = ancho * paso;
  const crudo = inflateSync(Buffer.concat(trozos));
  const px = Buffer.alloc(linea * alto);
  for (let y = 0; y < alto; y += 1) {
    const filtro = crudo[y * (linea + 1)];
    for (let x = 0; x < linea; x += 1) {
      const i = y * linea + x;
      const a = x >= paso ? px[i - paso] : 0;
      const b = y ? px[i - linea] : 0;
      const c = x >= paso && y ? px[i - linea - paso] : 0;
      const pa = Math.abs(b - c);
      const pb = Math.abs(a - c);
      const pc = Math.abs(a + b - 2 * c);
      const suma = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filtro];
      px[i] = (crudo[y * (linea + 1) + 1 + x] + suma) & 255;
    }
  }
  const color = (x, y) => [0, 1, 2].map((k) => px[y * linea + x * paso + k * (bits / 8)]);
  return { ancho, alto, color };
}
/** Dónde empieza la página en la pantalla y cuántos puntos mide un píxel de CSS, por el cuadro magenta. */
function marca({ ancho, alto, color }) {
  const es = (x, y) => {
    const [r, g, b] = color(x, y);
    return r > 200 && g < 70 && b > 200;
  };
  for (let y = 0; y < alto; y += 1) {
    for (let x = 0; x < ancho; x += 1) {
      if (!es(x, y)) continue;
      let largo = 0;
      while (x + largo < ancho && es(x + largo, y)) largo += 1;
      if (largo >= 14 && largo <= 80) {
        const escala = Math.round((largo / 16) * 4) / 4;
        return { x0: x - 4 * escala, y0: y - 4 * escala, escala };
      }
      x += largo;
    }
  }
  return null;
}
const oscuro = (img, donde, cssX, cssY) => {
  const [r, g, b] = img.color(Math.round(donde.x0 + cssX * donde.escala), Math.round(donde.y0 + cssY * donde.escala));
  return (r + g + b) / 3 < 140;
};

const { frente, servidor, apagar } = await levantar({});
let telefono;
let donde = null;
const rejilla = {};
const ayuda = [];
const capturar = async (nombre) => {
  const archivo = await telefono.captura(SALIDA, nombre);
  return leerPng(readFileSync(archivo));
};

async function medirRejilla() {
  for (const ms of DURACIONES) {
    for (const [id, caso] of Object.entries(CASOS)) {
      const suyo = (rejilla[`${id} ${ms} ms`] = { que: caso.que, ms, cajas: 0, calculadoMal: 0, pintadoMal: 0, noCoinciden: 0, sinTerminar: 0, cargasSinLeer: 0, porCarga: [], todas: [], malas: [] });
      for (let vez = 1; vez <= VECES; vez += 1) {
        const ruta = `/anim-${id}-${ms}-${vez}`;
        frente.paginas.set(ruta, pagina(caso, ms));
        await telefono.abrir(`${frente.carta}${ruta}`);
        await esperar(5500); // la última demora (3 s), la animación y un segundo más
        const img = await capturar(`rejilla-${id}-${ms}-${vez}`);
        donde = marca(img) ?? donde;
        const leido = await telefono.mirar(() => ({
          ruta: location.pathname,
          estilos: [...document.querySelectorAll('.c')].map((e) => {
            const s = getComputedStyle(e);
            return [s.visibility, s.opacity, s.transform, e.getAnimations()[0]?.effect.getComputedTiming().progress ?? null];
          }),
          sinTerminar: document.getAnimations().filter((a) => a.playState !== 'finished').length,
        }));
        if (leido.ruta !== ruta || leido.estilos.length !== N || !marca(img)) {
          suyo.cargasSinLeer += 1;
          continue;
        }
        const calculado = leido.estilos.map(([v, o, t]) => (caso.seVe ? v === 'visible' && Number(o) > 0.99 && quieta(t) : v === 'hidden'));
        const pintado = leido.estilos.map((_, i) => oscuro(img, donde, sitio(i).x + 12, sitio(i).y + 9) === caso.seVe);
        suyo.todas.push(...leido.estilos);
        suyo.malas.push(...leido.estilos.filter((_, i) => !calculado[i]));
        const carga = { calculadoMal: calculado.filter((b) => !b).length, pintadoMal: pintado.filter((b) => !b).length, noCoinciden: calculado.filter((b, i) => b !== pintado[i]).length };
        suyo.cajas += N;
        suyo.calculadoMal += carga.calculadoMal;
        suyo.pintadoMal += carga.pintadoMal;
        suyo.noCoinciden += carga.noCoinciden;
        suyo.sinTerminar += leido.sinTerminar;
        suyo.porCarga.push(carga);
      }
      const columna = (filas, k) => entre(filas.map((e) => e[k]));
      Object.assign(suyo, { opacidad: columna(suyo.todas, 1), avance: columna(suyo.todas, 3), visibilidadDeLasMalas: [...new Set(suyo.malas.map((e) => e[0]))].join(','), opacidadDeLasMalas: columna(suyo.malas, 1), avanceDeLasMalas: columna(suyo.malas, 3) });
      delete suyo.todas;
      decir(`TABLA ${caso.que} · ${ms} ms: cargas ${VECES - suyo.cargasSinLeer}/${VECES}, cajas ${suyo.cajas}; calculado mal ${suyo.calculadoMal}; pintado mal ${suyo.pintadoMal}; no coinciden ${suyo.noCoinciden}; sin terminar ${suyo.sinTerminar}; opacidad ${suyo.opacidad}; avance ${suyo.avance}${suyo.malas.length ? `; las mal: visibility ${suyo.visibilidadDeLasMalas}, opacidad ${suyo.opacidadDeLasMalas}, avance ${suyo.avanceDeLasMalas}` : ''}`);
      delete suyo.malas;
    }
  }
}

/** Lo que la ayuda enseña ahora: en la captura y en el estilo calculado. */
async function mirarLaAyuda(nombre) {
  const img = await capturar(nombre);
  const v = await telefono.mirar(() => {
    const caja = document.querySelector('.arranque-ayuda');
    const boton = document.querySelector('.arranque-reintento');
    if (!caja || !boton) return null;
    const s = getComputedStyle(caja);
    const r = boton.getBoundingClientRect();
    const a = caja.getAnimations()[0];
    const hoja = performance.getEntriesByType('resource').find((e) => e.name.endsWith('.css'));
    return { hoja: hoja ? Math.round(hoja.responseEnd) : null, edad: Math.round(performance.now()), reloj: a?.currentTime ?? null, avance: a?.effect.getComputedTiming().progress ?? null, estado: a?.playState ?? null, visibility: s.visibility, opacity: s.opacity, x: r.left + 20, y: r.top + r.height / 2, menosMovimiento: matchMedia('(prefers-reduced-motion: reduce)').matches };
  });
  if (!v || !donde) return null;
  return { ...v, pintado: oscuro(img, donde, v.x, v.y), calculado: v.visibility === 'visible' && v.opacity === '1' };
}
/**
 * La ayuda con el guion de la carta contestando 404. Con `desdeCss`, los 14 s cuentan desde que la hoja de estilo está
 * aplicada, y si no está se mira otra vez 10 s después.
 */
async function medirAyuda(como, { desdeCss = false } = {}) {
  const html = readFileSync(join(servidor.dist, 'index.html'), 'utf8');
  const guiones = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.js)"/g)].map((m) => m[1]);
  if (!guiones.length) throw new Error('No encontré el guion de la carta.');
  for (const g of guiones) frente.paginas.set(g, (peticion, salida) => salida.writeHead(404, { 'cache-control': 'no-store' }).end());
  const mesa = servidor.mesas()[0];
  const suyas = [];
  for (let vez = 1; vez <= VECES_E; vez += 1) {
    const nombre = `ayuda-${como.replace(/\W/g, '-')}-${vez}`;
    const t0 = Date.now();
    await telefono.abrir(`${frente.carta}/m/${mesa.codigo}?n=${como.replace(/\W/g, '')}${vez}`);
    let aplicada = null;
    if (desdeCss) {
      const esta = await esperarA(() => telefono.mirar(() => {
        const c = document.querySelector('.arranque-ayuda');
        return Boolean(c && getComputedStyle(c).animationName === 'arranque-ayuda');
      }).catch(() => false), { plazo: 90_000, paso: 500 });
      aplicada = esta ? Date.now() - t0 : null;
    }
    await esperar(14_000);
    const primera = await mirarLaAyuda(nombre);
    let despues = null;
    if (desdeCss && !primera?.pintado) {
      await esperar(10_000);
      despues = await mirarLaAyuda(`${nombre}-despues`);
    }
    suyas.push(primera);
    if (desdeCss) {
      const di = (v) => (v ? `${v.pintado ? 'a la vista' : 'NO se ve'} (${v.visibility}, opacidad ${v.opacity}, avance ${v.avance}, ${v.estado}, reloj ${Math.round(v.reloj ?? -1)} ms)` : 'sin leer');
      decir(`TABLA e) carga ${vez}: la hoja de estilo, aplicada a ${aplicada ?? 'nunca'} ms de abrir (Safari dice que llegó a ${primera?.hoja} ms de la página); 14 s después, ${di(primera)}${despues ? `; 10 s más tarde, ${di(despues)}` : ''}; menos movimiento ${primera?.menosMovimiento}`);
    }
  }
  const leidas = suyas.filter(Boolean);
  const fila = { como, veces: VECES_E, leidas: leidas.length, pintado: leidas.filter((x) => x.pintado).length, calculado: leidas.filter((x) => x.calculado).length, menosMovimiento: leidas.filter((x) => x.menosMovimiento).length };
  ayuda.push(fila);
  const de = (k) => [...new Set(leidas.map((x) => String(x[k])))].join(',');
  Object.assign(fila, { opacidad: de('opacity'), visibility: de('visibility'), avance: de('avance'), estado: de('estado') });
  decir(`TABLA e) «Volver a intentar», ${como}: leídas ${fila.leidas}/${VECES_E}; a la vista en la captura ${fila.pintado}; estilo calculado visible ${fila.calculado}; visibility ${fila.visibility}; opacidad ${fila.opacidad}; avance ${fila.avance}; animación ${fila.estado}; la página dice menos movimiento ${fila.menosMovimiento}`);
}

let fallo = null;
const SOLO_REDUCIR = (process.env.PASOS ?? '').includes('solo-reducir');
try {
  telefono = await abrirTelefono(frente);
  if (SOLO_REDUCIR) {
    // Sólo para saber dónde empieza la página en la pantalla, antes de reiniciar: la primera carga de la carta queda fría.
    frente.paginas.set('/marca', pagina(CASOS.c0, 1));
    await telefono.abrir(`${frente.carta}/marca`);
    await esperar(3000);
    donde = marca(await capturar('marca'));
  } else {
    await medirRejilla();
    await medirAyuda('como viene');
  }
  if (EN_IPHONE) {
    const udid = process.env.UDID;
    await telefono.cerrar();
    simctl('spawn', udid, 'defaults', 'write', 'com.apple.Accessibility', 'ReduceMotionEnabled', '-bool', 'true');
    simctl('shutdown', udid);
    simctl('boot', udid);
    simctl('bootstatus', udid, '-b');
    await esperar(30_000);
    telefono = await abrirTelefono(frente);
    await medirAyuda('con Reducir movimiento', { desdeCss: SOLO_REDUCIR });
  } else if (SOLO_REDUCIR) {
    await medirAyuda('ensayo', { desdeCss: true });
  }
} catch (error) {
  fallo = error.message;
  decir(`✗ el guion no llegó al final: ${error.message}`);
  decir(error.stack);
} finally {
  writeFileSync(join(SALIDA, 'animacion.json'), comun.limpio(JSON.stringify({ telefono: EN_IPHONE ? 'iPhone' : 'ensayo', rejilla, ayuda, fallo }, null, 1)));
  await telefono?.cerrar().catch(() => undefined);
  await apagar();
}
process.exit(fallo ? 1 : 0);
