#!/usr/bin/env node
/**
 * Medición de AC-01.1 (menú visible en ≤ 3 s, p75, 4G): quien escanea el QR ve el menú (Spec 004). No es parte de la CI.
 *
 *   node frontend/scripts/medir-ac-01-1.mjs <orden> …                        # en local, con servidor propio (comun.mjs)
 *   CARTA_MESA_URL='https://…/m/<codigo>/menu' CARTA_MEDICION_SALIDA=… node … # contra una mesa de staging
 *
 * El enlace de la mesa es una credencial: sólo se lee de la variable de entorno y NUNCA se escribe (toda salida tacha
 * el código, las cifras y la cookie). Órdenes:
 *   frio <perfil> [n] n corridas en frío (contexto nuevo, sin caché ni service worker)
 *   segunda [n]       n segundas visitas (service worker activo y caché HTTP) con el perfil `lento`
 *   cascada <perfil>  una corrida con la lista completa de recursos, fotos y el aviso de la LCP
 *   traza <perfil>    una corrida con traza de Chrome: tiempo propio de la CPU por tipo y por archivo
 *   entrar            se une a la mesa y guarda la cookie `carta_invitado` en <carpeta>/cookie.json; contra staging
 *                     hacen falta las cifras de «Dar entrada» en CARTA_CIFRAS (valen 3 min)
 * Por omisión se mide el primer escaneo, sin pase (no escribe nada en la mesa). Con CARTA_CON_PASE=1 se mide a un
 * comensal ya unido (en local se une solo; contra staging, antes `entrar`).
 * Perfiles: libre · lento (150 ms RTT, 1.6 Mbps, 750 kbps, CPU ×4) · rapido (60 ms, 9 Mbps, 1.5 Mbps, CPU ×4).
 * Sale con 1 si alguna corrida no llegó a ver el menú. El tope de AC-01.1 (p75 ≤ 3000 ms) se exige contra un enlace
 * real; en local el p75 sólo se informa (no hay borde que comprima ni red de verdad), salvo con CARTA_UMBRAL_MS (un
 * valor que no sea un número sale con 1).
 * El JSON de cada medición queda en CARTA_MEDICION_SALIDA; sin ella, en una carpeta `carta-medicion-*` del temporal
 * del sistema. La ruta se imprime al terminar.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

import { abrirNavegador, dispositivo, limpio as tachar, PersonalDeGuion, prepararServidor, secreto, unirseEnPantalla } from './comun.mjs';

const [, , orden = 'ayuda', arg1, arg2] = process.argv;
if (!['entrar', 'frio', 'segunda', 'cascada', 'traza'].includes(orden)) {
  console.log('Uso: ver el encabezado del archivo.');
  process.exit(orden === 'ayuda' ? 0 : 1);
}
const limpio = (x) => tachar(JSON.stringify(x, null, 1));

const PROPIO = !process.env.CARTA_MESA_URL;
const CON_PASE = process.env.CARTA_CON_PASE === '1';
/** El tope que hace fallar la corrida; `null` = sólo informar. */
const UMBRAL_MS = process.env.CARTA_UMBRAL_MS ? Number(process.env.CARTA_UMBRAL_MS) : PROPIO ? null : 3000;
// Un tope ilegible daría «tope NaN» y ninguna comparación fallaría: se rechaza antes de medir.
if (UMBRAL_MS !== null && !Number.isFinite(UMBRAL_MS)) {
  console.log('FALLO — CARTA_UMBRAL_MS no es un número de milisegundos.');
  process.exit(1);
}
let servidor;
let mesa;
let URL_MESA = process.env.CARTA_MESA_URL ?? '';

if (!PROPIO) {
  // El código de mesa es una credencial: se exige la forma /m/<codigo> (sólo [A-Za-z0-9_-]) y, si no casa, se aborta
  // sin repetir la URL (un error de Playwright con `?query` o sin `/m/` podría dejarlo en un mensaje).
  const codigo = (URL_MESA.match(/\/m\/([\w-]+)/) ?? [])[1];
  if (!codigo) throw new Error('CARTA_MESA_URL no tiene la forma <origen>/m/<codigo>/menu');
  secreto(codigo, 'codigo');
  // La cookie del comensal (otra credencial) se guarda en la carpeta de salida: obligatoria y fuera del repositorio.
  if (!process.env.CARTA_MEDICION_SALIDA) throw new Error('Falta CARTA_MEDICION_SALIDA (una carpeta fuera del repositorio)');
}

// Con permisos de sólo el dueño.
const salida = resolve(process.env.CARTA_MEDICION_SALIDA ?? mkdtempSync(join(tmpdir(), 'carta-medicion-')));
const repositorio = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const relativa = relative(repositorio, salida);
if (relativa === '' || (!relativa.startsWith('..') && !isAbsolute(relativa))) {
  throw new Error('CARTA_MEDICION_SALIDA cae dentro del repositorio: la cookie del comensal no debe quedar ahí');
}
mkdirSync(salida, { recursive: true, mode: 0o700 });
chmodSync(salida, 0o700);

const PERFILES = {
  libre: null,
  lento: { latencia: 150, bajada: (1.6 * 1024 * 1024) / 8, subida: (750 * 1024) / 8, cpu: 4 },
  rapido: { latencia: 60, bajada: (9 * 1024 * 1024) / 8, subida: (1.5 * 1024 * 1024) / 8, cpu: 4 },
};

const proxy = process.env.HTTPS_PROXY ? new URL(process.env.HTTPS_PROXY) : null;
const lanzar = () => {
  const local = PROPIO || process.env.CARTA_LOCAL === '1' || /^https?:\/\/(?:localhost|127\.0\.0\.1)[:/]/.test(URL_MESA);
  return abrirNavegador(local || !proxy ? {} : { proxy: { server: `${proxy.protocol}//${proxy.hostname}:${proxy.port}` } });
};

/** Se inyecta antes de que corra cualquier script de la página. */
const SONDA = () => {
  const m = (window.__m = { fcp: null, lcp: null, lcpEl: null, largas: [], tarjeta: null, visible: null, texto: null, textoPintado: null, foto: null, cls: 0 });
  new PerformanceObserver((l) => {
    for (const e of l.getEntries()) if (e.name === 'first-contentful-paint') m.fcp = e.startTime;
  }).observe({ type: 'paint', buffered: true });
  new PerformanceObserver((l) => {
    for (const e of l.getEntries()) {
      const el = e.element;
      m.lcp = e.startTime;
      m.lcpEl = el
        ? { etiqueta: el.tagName, clase: String(el.className || '').slice(0, 60), url: e.url || null, tam: e.size, texto: el.tagName === 'IMG' ? null : (el.textContent || '').slice(0, 30) }
        : null;
    }
  }).observe({ type: 'largest-contentful-paint', buffered: true });
  new PerformanceObserver((l) => {
    for (const e of l.getEntries()) m.largas.push([e.startTime, e.duration]);
  }).observe({ type: 'longtask', buffered: true });
  new PerformanceObserver((l) => {
    for (const e of l.getEntries()) if (!e.hadRecentInput) m.cls += e.value;
  }).observe({ type: 'layout-shift', buffered: true });
  const mo = new MutationObserver(() => {
    if (m.texto === null && (document.getElementById('app')?.innerText || '').trim()) {
      m.texto = performance.now();
      requestAnimationFrame(() => requestAnimationFrame(() => (m.textoPintado = performance.now())));
    }
    if (m.tarjeta === null && document.querySelector('[data-platillo]')) {
      m.tarjeta = performance.now();
      requestAnimationFrame(() => requestAnimationFrame(() => (m.visible = performance.now())));
    }
    if (m.texto !== null && m.tarjeta !== null) mo.disconnect();
  });
  mo.observe(document, { childList: true, subtree: true });
  document.addEventListener(
    'load',
    (ev) => {
      const t = ev.target;
      if (m.foto === null && t && t.tagName === 'IMG' && t.closest && t.closest('[data-platillo]')) m.foto = performance.now();
    },
    true,
  );
};

async function contexto(navegador, cookies, perfil) {
  const ctx = await navegador.newContext({ ...dispositivo('iPhone 14'), reducedMotion: 'reduce' });
  if (cookies?.length) await ctx.addCookies(cookies);
  await ctx.addInitScript(SONDA);
  const pagina = await ctx.newPage();
  const cdp = await ctx.newCDPSession(pagina);
  const p = PERFILES[perfil];
  if (p) {
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: p.latencia, downloadThroughput: p.bajada, uploadThroughput: p.subida });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: p.cpu });
  }
  return { ctx, pagina, cdp };
}

/** Las cifras de «Dar entrada»: en local las pide el guion por la API; contra staging las escribe una persona. */
async function cifrasDeEntrada() {
  if (PROPIO) return (await (await PersonalDeGuion.entrar(servidor)).darEntrada(mesa.numero)).cifras;
  if (!process.env.CARTA_CIFRAS) throw new Error('Falta CARTA_CIFRAS: toca «Dar entrada» en la mesa y pasa las seis cifras (valen 3 min).');
  return secreto(process.env.CARTA_CIFRAS, 'cifras');
}

/** Escanea, se une como una persona y guarda la cookie del comensal (que no se muestra). */
async function unirse(navegador) {
  const { ctx, pagina } = await contexto(navegador, null, 'libre');
  await pagina.goto(URL_MESA, { waitUntil: 'load' });
  await esperarMenu(pagina);
  await unirseEnPantalla(pagina, await cifrasDeEntrada());
  const cookies = (await ctx.cookies()).filter((c) => c.name === 'carta_invitado');
  if (!cookies.length) throw new Error('No hay cookie carta_invitado');
  for (const c of cookies) secreto(c.value, 'cookie');
  writeFileSync(join(salida, 'cookie.json'), JSON.stringify(cookies), { mode: 0o600 });
  chmodSync(join(salida, 'cookie.json'), 0o600);
  const medida = await leer(pagina);
  await ctx.close();
  return { cookies, medida };
}

/** Las cookies con las que se mide: ninguna (el primer escaneo) salvo que se pida un comensal unido. */
async function cargarCookies(navegador) {
  if (!CON_PASE) return [];
  if (PROPIO) return (await unirse(navegador)).cookies;
  const f = join(salida, 'cookie.json');
  if (!existsSync(f)) throw new Error('Primero: entrar');
  const cookies = JSON.parse(readFileSync(f, 'utf8'));
  for (const c of cookies) secreto(c.value, 'cookie');
  return cookies;
}

async function esperarMenu(pagina, ms = 60000) {
  await pagina.waitForFunction(() => window.__m && window.__m.visible !== null, null, { timeout: ms });
  await pagina.waitForTimeout(3000);
}

async function leer(pagina) {
  return pagina.evaluate(() => {
    const m = window.__m;
    const nav = performance.getEntriesByType('navigation')[0];
    const fin = (m.visible ?? 0) + 3000;
    const tbtTotal = m.largas.filter(([i]) => i >= (m.fcp ?? 0) && i <= fin).reduce((s, [, d]) => s + Math.max(0, d - 50), 0);
    const tbtHastaMenu = m.largas.filter(([i]) => i >= (m.fcp ?? 0) && i <= (m.visible ?? 0)).reduce((s, [, d]) => s + Math.max(0, d - 50), 0);
    return {
      fcp: m.fcp,
      lcp: m.lcp,
      lcpEl: m.lcpEl,
      tarjeta: m.tarjeta,
      texto: m.texto,
      textoPintado: m.textoPintado,
      candidatos: [...document.querySelectorAll('h1,h2,h3,p,img,svg,button,input')]
        .map((el) => {
          const r = el.getBoundingClientRect();
          const w = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));
          const h = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
          return { el: el.tagName.toLowerCase() + (el.closest('[data-platillo]') ? '(tarjeta)' : ''), area: Math.round(w * h), texto: el.tagName === 'IMG' || el.tagName === 'svg' ? '' : (el.textContent || '').slice(0, 24) };
        })
        .sort((a, b) => b.area - a.area)
        .slice(0, 4),
      visible: m.visible,
      fotoCargada: m.foto,
      cls: m.cls,
      tbt: Math.round(tbtTotal),
      tbtHastaMenu: Math.round(tbtHastaMenu),
      tareasLargas: m.largas.length,
      load: nav ? nav.loadEventEnd : null,
      dcl: nav ? nav.domContentLoadedEventEnd : null,
      tarjetas: document.querySelectorAll('[data-platillo]').length,
    };
  });
}

const pct = (a, q) => {
  const v = a.filter((x) => x != null).sort((x, y) => x - y);
  if (!v.length) return null;
  const i = (v.length - 1) * q;
  const lo = Math.floor(i);
  return Math.round(v[lo] + (v[Math.ceil(i)] - v[lo]) * (i - lo));
};
function resumen(corridas) {
  const r = {};
  for (const k of ['fcp', 'lcp', 'textoPintado', 'tarjeta', 'visible', 'fotoCargada', 'tbt', 'tbtHastaMenu', 'tareasLargas', 'cls']) {
    const v = corridas.map((c) => c[k]);
    r[k] = { p50: pct(v, 0.5), p75: pct(v, 0.75), min: pct(v, 0), max: pct(v, 1) };
  }
  return r;
}

async function main() {
  if (PROPIO) {
    servidor = await prepararServidor();
    [mesa] = servidor.mesas();
    URL_MESA = `${servidor.origen}/m/${mesa.codigo}/menu`;
  }
  const navegador = await lanzar();
  try {
    if (orden === 'entrar') {
      const { cookies, medida } = await unirse(navegador);
      console.log('cookie guardada (no se muestra); atributos:', cookies.map((c) => ({ path: c.path, secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite })));
      console.log(limpio(medida));
    } else if (orden === 'frio' || orden === 'segunda') {
      const perfil = orden === 'segunda' ? 'lento' : arg1;
      if (!Object.hasOwn(PERFILES, perfil ?? '')) throw new Error(`Perfil desconocido: usa ${Object.keys(PERFILES).join(' · ')}`);
      const n = Number(orden === 'segunda' ? arg1 : arg2) || 9;
      const cookies = await cargarCookies(navegador);
      const corridas = [];
      for (let i = 0; i < n; i++) {
        let c;
        try {
          if (orden === 'segunda') {
            // Primera visita sin limitar para instalar el service worker; luego se mide la segunda con el perfil.
            c = await contexto(navegador, cookies, 'libre');
            await c.pagina.goto(URL_MESA, { waitUntil: 'load' });
            await esperarMenu(c.pagina);
            await c.pagina.evaluate(() => navigator.serviceWorker.ready.then(() => true));
            await c.pagina.waitForTimeout(2500);
            const p = PERFILES.lento;
            await c.cdp.send('Network.enable');
            await c.cdp.send('Network.emulateNetworkConditions', { offline: false, latency: p.latencia, downloadThroughput: p.bajada, uploadThroughput: p.subida });
            await c.cdp.send('Emulation.setCPUThrottlingRate', { rate: p.cpu });
            const controlada = await c.pagina.evaluate(() => !!navigator.serviceWorker.controller);
            await c.pagina.goto(URL_MESA, { waitUntil: 'load' });
            await esperarMenu(c.pagina);
            const r = await leer(c.pagina);
            r.swControla = controlada;
            corridas.push(r);
          } else {
            c = await contexto(navegador, cookies, perfil);
            await c.pagina.goto(URL_MESA, { waitUntil: 'load', timeout: 90000 });
            await esperarMenu(c.pagina);
            corridas.push(await leer(c.pagina));
          }
        } catch (e) {
          corridas.push({ error: String(e.message).split('\n')[0] });
        } finally {
          await c?.ctx.close();
        }
        await new Promise((r) => setTimeout(r, 4000));
      }
      const buenas = corridas.filter((c) => !c.error);
      const res = { orden, perfil, conPase: CON_PASE, pedidas: n, validas: buenas.length, resumen: resumen(buenas), corridas };
      const archivo = join(salida, `${orden}-${perfil}.json`);
      writeFileSync(archivo, limpio(res));
      console.log(limpio({ ...res, corridas: undefined }));
      console.log(`Medición guardada en ${archivo}`);
      if (buenas.length < n) {
        console.log(tachar(`FALLO — ${n - buenas.length} de ${n} corridas no vieron el menú: ${corridas.find((c) => c.error).error}`));
        process.exitCode = 1;
      }
      const p75 = res.resumen.visible.p75;
      if (p75 === null) {
        console.log('FALLO — ninguna corrida vio el menú: no hay tiempo que juzgar.');
        process.exitCode = 1;
      } else if (UMBRAL_MS !== null && p75 > UMBRAL_MS) {
        console.log(`FALLO — menú visible p75 ${p75} ms (tope ${UMBRAL_MS} ms, AC-01.1).`);
        process.exitCode = 1;
      } else if (UMBRAL_MS !== null) {
        console.log(`ok — menú visible p75 ${p75} ms (tope ${UMBRAL_MS} ms, AC-01.1).`);
      } else {
        console.log(`menú visible p75 ${p75} ms en local (sin el borde que comprime: no es el veredicto de AC-01.1).`);
      }
    } else if (orden === 'cascada' || orden === 'traza') {
      const perfil = arg1 ?? 'lento';
      if (!Object.hasOwn(PERFILES, perfil)) throw new Error(`Perfil desconocido: usa ${Object.keys(PERFILES).join(' · ')}`);
      const cookies = await cargarCookies(navegador);
      const c = await contexto(navegador, cookies, perfil);
      const cabeceras = new Map();
      const cuerpos = {};
      c.pagina.on('response', async (resp) => {
        const u = resp.url();
        const h = resp.headers();
        cabeceras.set(u, { estado: resp.status(), tipo: h['content-type'], cache: h['cache-control'], cf: h['cf-cache-status'], enc: h['content-encoding'], etag: !!h['etag'], edad: h['age'], sw: resp.fromServiceWorker() });
        if (/\/p\/menu\//.test(u) && resp.status() === 200) {
          try {
            const j = await resp.json();
            const platillos = (j.categorias ?? []).flatMap((x) => x.platillos ?? []);
            cuerpos.menu = { categorias: (j.categorias ?? []).length, platillos: platillos.length, conFoto: platillos.filter((p) => p.imagen_tipo === 'foto').length, destacados: (j.destacados ?? j.top ?? []).length, claves: Object.keys(j) };
          } catch {
            /* nada */
          }
        }
      });
      if (orden === 'traza') await navegador.startTracing(c.pagina, { categories: ['devtools.timeline', 'v8.execute', 'disabled-by-default-devtools.timeline', 'blink.user_timing', 'loading'] });
      await c.pagina.goto(URL_MESA, { waitUntil: 'load', timeout: 90000 });
      await esperarMenu(c.pagina);
      const r = await leer(c.pagina);
      if (orden === 'traza') {
        const buf = await navegador.stopTracing();
        const ev = (JSON.parse(buf.toString()).traceEvents ?? []).filter((e) => e.ph === 'X' && e.dur != null);
        // El hilo principal del renderizador de la página: el que más eventos RunTask tiene.
        const porHilo = new Map();
        for (const e of ev) if (e.name === 'RunTask') porHilo.set(`${e.pid}:${e.tid}`, (porHilo.get(`${e.pid}:${e.tid}`) ?? 0) + e.dur);
        const [clave] = [...porHilo.entries()].sort((a, b) => b[1] - a[1])[0];
        const hilo = ev.filter((e) => `${e.pid}:${e.tid}` === clave).sort((a, b) => a.ts - b.ts || b.dur - a.dur);
        const propio = new Map();
        const porUrl = new Map();
        const pila = [];
        for (const e of hilo) {
          while (pila.length && pila.at(-1).ts + pila.at(-1).dur <= e.ts) pila.pop();
          if (pila.length) pila.at(-1).hijos += e.dur;
          pila.push({ ts: e.ts, dur: e.dur, hijos: 0, e });
          e.__nodo = pila.at(-1);
        }
        for (const e of hilo) {
          const self = Math.max(0, e.dur - e.__nodo.hijos) / 1000;
          propio.set(e.name, (propio.get(e.name) ?? 0) + self);
          const u = e.args?.data?.url || e.args?.data?.fileName;
          if (u) porUrl.set(`${e.name} ${u.split('?')[0].split('/').slice(-1)[0]}`, (porUrl.get(`${e.name} ${u.split('?')[0].split('/').slice(-1)[0]}`) ?? 0) + self);
        }
        const top = (m, n) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => [k, Math.round(v)]);
        r.cpuPropiaMs = top(propio, 18);
        r.cpuPorArchivoMs = top(porUrl, 14);
      }
      const recursos = await c.pagina.evaluate(() =>
        performance.getEntriesByType('resource').map((e) => ({
          url: e.name,
          tipo: e.initiatorType,
          inicio: Math.round(e.startTime),
          fin: Math.round(e.responseEnd),
          espera: Math.round(e.responseStart - e.requestStart),
          transferido: e.transferSize,
          cuerpoComprimido: e.encodedBodySize,
          cuerpo: e.decodedBodySize,
          proto: e.nextHopProtocol,
        })),
      );
      const fotos = await c.pagina.evaluate(() =>
        [...document.querySelectorAll('[data-platillo] img')].map((i) => ({
          natural: `${i.naturalWidth}x${i.naturalHeight}`,
          pintada: `${i.clientWidth}x${i.clientHeight}`,
          loading: i.loading,
          prioridad: i.fetchPriority,
          src: i.currentSrc.replace(/^https?:\/\/[^/]+/, '').slice(0, 90),
          cargada: i.complete,
        })),
      );
      const fuentes = await c.pagina.evaluate(() => [...document.fonts].filter((f) => f.status !== 'unloaded').map((f) => `${f.family} ${f.weight} ${f.status}`));
      const res = { orden, perfil, medicion: r, menu: cuerpos.menu, recursos: recursos.map((x) => ({ ...x, ...(cabeceras.get(x.url) ?? {}) })), fotos: { total: fotos.length, muestra: fotos.slice(0, 6) }, fuentes };
      const archivo = join(salida, `${orden}-${perfil}.json`);
      writeFileSync(archivo, limpio(res));
      console.log(limpio({ medicion: r, menu: cuerpos.menu, nrecursos: recursos.length }));
      console.log(`Medición guardada en ${archivo}`);
      await c.ctx.close();
    } else {
      console.log('Uso: ver el encabezado del archivo.');
    }
  } finally {
    await navegador.close();
  }
}
main()
  .catch((e) => {
    console.error(tachar(e.message).split('\n').slice(0, 4).join('\n'));
    process.exitCode = 1;
  })
  .finally(async () => {
    await servidor?.detener();
  });
