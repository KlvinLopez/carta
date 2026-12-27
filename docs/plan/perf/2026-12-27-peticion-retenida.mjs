#!/usr/bin/env node
/**
 * Cuánto retiene Chromium una petición detrás de otra colgada, a la misma dirección, que mandó el service worker (T-4.111).
 * Un servidor mínimo deja sin contestar la primera petición de `/menu`. La página pide `/menu` seis veces y se anota
 * cuándo llegó cada una al servidor. Es Chromium de escritorio con un worker de mentira, no Carta ni un teléfono.
 *
 * Uso: `node docs/plan/perf/2026-12-27-peticion-retenida.mjs` (un minuto y medio; Playwright y openssl ya instalados).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import http from 'node:http';
import http2 from 'node:http2';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright');
/** Cuándo pide la página, en segundos: como el teléfono con la copia a la vista. */
const PIDE_A = [0, 12, 20, 28, 36, 44];
const ESPERA_FINAL_S = 22;

const carpeta = mkdtempSync(join(tmpdir(), 'retenida-'));
const [llave, cert] = [join(carpeta, 'llave.pem'), join(carpeta, 'cert.pem')];
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', llave, '-out', cert, '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'], { stdio: 'ignore' });

/**
 * El worker pide a la red y, con copia, la sirve si en 4 s no hay respuesta, como `NetworkFirst`. Sin copia sólo espera, y es
 * la página la que cancela. `cortaS`: cuándo corta el worker la suya.
 */
const elWorker = (copia, cortaS) => `
  self.oninstall = () => self.skipWaiting();
  self.onactivate = (e) => e.waitUntil(clients.claim());
  self.onfetch = (e) => {
    if (new URL(e.request.url).pathname !== '/menu') return;
    e.request.signal.addEventListener('abort', () => fetch('/aviso'));
    const corte = new AbortController();
    if (${cortaS}) setTimeout(() => corte.abort(), ${cortaS} * 1000);
    const red = fetch(e.request, { signal: corte.signal });
    e.waitUntil(red.then((r) => r.clone().text(), () => undefined));
    if (!${copia}) return e.respondWith(red);
    e.respondWith(Promise.race([red.catch(() => new Response('copia')), new Promise((r) => setTimeout(() => r(new Response('copia')), 4000))]));
  };`;

async function probar({ h2, worker, copia = false, cortaS = 0, otras = 0 }) {
  const llegaron = [];
  let avisos = 0;
  let canceladas = 0;
  let t0 = 0;
  const atender = (req, res) => {
    if (req.url === '/sw.js') return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(elWorker(copia, cortaS));
    if (req.url.startsWith('/cuelga')) return undefined;
    if (req.url === '/aviso') {
      avisos += 1;
      return res.end();
    }
    if (req.url === '/menu') {
      llegaron.push(((Date.now() - t0) / 1000).toFixed(1));
      if (llegaron.length === 1) return undefined; // sólo la primera se queda sin contestar
      return res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' }).end('{}');
    }
    return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>x</title>');
  };
  const servidor = h2 ? http2.createSecureServer({ key: readFileSync(llave), cert: readFileSync(cert) }, atender) : http.createServer(atender);
  await new Promise((r) => servidor.listen(0, 'localhost', r));
  const navegador = await chromium.launch({ args: ['--ignore-certificate-errors'] });
  const pagina = await navegador.newPage({ ignoreHTTPSErrors: true });
  await pagina.goto(`${h2 ? 'https' : 'http'}://localhost:${servidor.address().port}/`);
  if (worker) {
    await pagina.evaluate(async () => {
      await navigator.serviceWorker.register('/sw.js');
      if (!navigator.serviceWorker.controller) await new Promise((r) => (navigator.serviceWorker.oncontrollerchange = r));
    });
  }
  t0 = Date.now();
  canceladas = await pagina.evaluate(
    async ([cuando, colgadas, cola]) => {
      for (let i = 0; i < colgadas; i += 1) fetch(`/cuelga${i}`).catch(() => undefined);
      const de = Date.now();
      let cortadas = 0;
      for (const s of [...cuando, cuando.at(-1) + cola]) {
        await new Promise((r) => setTimeout(r, Math.max(0, de + s * 1000 - Date.now())));
        // La página cancela la suya a los 4.5 s si nadie le contesta.
        if (cuando.includes(s)) fetch('/menu', { signal: AbortSignal.timeout(4500) }).catch(() => (cortadas += 1));
      }
      return cortadas;
    },
    [PIDE_A, otras, ESPERA_FINAL_S],
  );
  const version = navegador.version();
  await navegador.close();
  servidor.close();
  const quien = !worker ? 'sin worker' : `${copia ? 'con copia' : 'sin copia'}, ${cortaS ? `el worker corta la suya a los ${cortaS} s` : 'el worker no la corta (hoy)'}`;
  return { version, linea: `| ${h2 ? 'HTTP/2' : 'HTTP/1.1'} | ${quien} | ${otras} | ${llegaron.join(' · ')} | ${canceladas} | ${worker ? avisos : '—'} |` };
}

const casos = [false, true].flatMap((h2) => [
  { h2, worker: false },
  { h2, worker: true },
  { h2, worker: true, copia: true },
  { h2, worker: true, copia: true, otras: 5 },
  { h2, worker: true, copia: true, cortaS: 12, otras: 5 },
]);
const salieron = await Promise.all(casos.map(probar));
console.log(`Chromium ${salieron[0].version}. La página pide a los ${PIDE_A.join(', ')} s.\n`);
console.log('| Protocolo | Caso | Otras colgadas | Llegaron al servidor a los (s) | Canceló la página | Se enteró el worker (`signal`) |\n|---|---|---|---|---|---|');
for (const { linea } of salieron) console.log(linea);
process.exit(0);
