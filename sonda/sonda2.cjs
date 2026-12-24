// Sonda 2 (desechable): fromServiceWorker, red cortada en un frente HTTPS, route con el worker bloqueado, abort y route.fetch.
const { execFileSync } = require('node:child_process');
const { readFileSync, mkdtempSync } = require('node:fs');
const https = require('node:https');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { webkit, devices } = require('playwright');
const dir = mkdtempSync(join(tmpdir(), 'sonda-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,DNS:panel.localhost'], { stdio: 'ignore' });
const SW = `self.addEventListener('install', (e) => e.waitUntil(caches.open('c').then((c) => c.put('/index-pre', new Response('<title>precarga</title>', { headers: { 'content-type': 'text/html' } }))).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(clients.claim()));
self.addEventListener('fetch', (e) => { const u = new URL(e.request.url);
  if (u.pathname === '/delworker') e.respondWith(new Response('del-worker'));
  if (e.request.mode === 'navigate') e.respondWith(fetch(e.request).catch(() => caches.match('/index-pre')));
  if (u.pathname === '/menu') e.respondWith(fetch(e.request).then((r) => { const c = r.clone(); caches.open('c').then((k) => k.put('/menu', c)); return r; }).catch(() => caches.match('/menu'))); });`;
const estado = { cortado: false, vistos: [] };
const servidor = https.createServer({ key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) }, (req, res) => {
  estado.vistos.push(req.url);
  if (estado.cortado) return req.socket.destroy();
  if (req.url === '/sw.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(SW);
  if (req.url === '/menu') return res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end('{"de":"red"}');
  res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' }).end('<meta name="viewport" content="width=device-width,initial-scale=1"><title>pagina</title>');
});
const probar = async (nombre, fn) => {
  try { console.log(`${nombre}: ${JSON.stringify(await Promise.race([fn(), new Promise((_, f) => setTimeout(() => f(new Error('plazo')), 20000))]))}`); }
  catch (e) { console.log(`${nombre}: ERROR ${String(e.message).split('\n').slice(0, 3).join(' | ')}`); }
};
(async () => {
  const puerto = await new Promise((ok) => servidor.listen(0, '127.0.0.1', () => ok(servidor.address().port)));
  const base = `https://localhost:${puerto}`;
  const navegador = await webkit.launch();
  console.log('lanzado', navegador.version());
  const iphone = devices['iPhone 13'];
  const c = await navegador.newContext({ ...iphone, viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: true });
  const p = await c.newPage();
  const respuestas = [];
  p.on('response', (r) => respuestas.push({ url: new URL(r.url()).pathname, sw: r.fromServiceWorker(), estado: r.status() }));
  await probar('iphone', async () => { await p.goto(base + '/'); return p.evaluate(() => ({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio, online: navigator.onLine })); });
  await probar('sw', () => p.evaluate(async () => { await navigator.serviceWorker.register('/sw.js'); await navigator.serviceWorker.ready; for (let i = 0; i < 100 && !navigator.serviceWorker.controller; i++) await new Promise((s) => setTimeout(s, 100)); return Boolean(navigator.serviceWorker.controller); }));
  await probar('fromServiceWorker', async () => { respuestas.length = 0; await p.evaluate(async () => { await fetch('/delworker'); await fetch('/menu'); await fetch('/otra'); }); await p.reload(); return respuestas; });
  await probar('corte', async () => {
    await p.goto(base + '/'); await p.evaluate(async () => (await fetch('/menu')).text());
    estado.cortado = true;
    const res = {};
    res.fetchOtra = await p.evaluate(async () => { try { await fetch('/otra'); return 'respondio'; } catch (e) { return 'error ' + e.name; } });
    res.fetchMenu = await p.evaluate(async () => { try { return await (await fetch('/menu')).text(); } catch (e) { return 'error ' + e.name; } });
    res.recarga = await p.reload().then(() => p.title(), (e) => 'ERROR ' + e.message.split('\n')[0]);
    res.navega = await p.goto(base + '/otra/pagina').then(() => p.title(), (e) => 'ERROR ' + e.message.split('\n')[0]);
    res.online = await p.evaluate(() => navigator.onLine);
    res.evento = await p.evaluate(() => new Promise((ok) => { window.addEventListener('online', () => ok('llega'), { once: true }); window.dispatchEvent(new Event('online')); setTimeout(() => ok('no'), 500); }));
    estado.cortado = false;
    res.despues = await p.evaluate(async () => (await (await fetch('/menu')).text()));
    return res;
  });
  await probar('oculta', () => p.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); return document.hidden; }));
  await c.close();
  const b = await navegador.newContext({ ignoreHTTPSErrors: true, serviceWorkers: 'block' });
  const q = await b.newPage();
  await probar('bloqueado: route, abort y route.fetch', async () => {
    await q.goto(base + '/');
    const reg = await q.evaluate(async () => { try { await navigator.serviceWorker.register('/sw.js'); return 'registra'; } catch (e) { return 'no registra ' + e.name; } });
    let n = 0;
    await q.route('**/menu', async (ruta) => { n += 1; if (n === 1) return ruta.fulfill({ status: 404, contentType: 'application/json', body: '{}' }); if (n === 2) return ruta.abort('connectionreset'); const r = await ruta.fetch(); return ruta.fulfill({ response: r }); });
    const out = await q.evaluate(async () => { const v = []; for (let i = 0; i < 3; i++) { try { const r = await fetch('/menu', { cache: 'no-store' }); v.push(r.status); } catch (e) { v.push('error'); } } return v; });
    await q.route('**/sse', (ruta) => ruta.fulfill({ status: 404, contentType: 'application/json', body: '{}' }));
    const es = await q.evaluate(() => new Promise((ok) => { const e = new EventSource('/sse'); e.onerror = () => ok({ estado: e.readyState }); setTimeout(() => ok('nada'), 3000); }));
    return { reg, n, out, es };
  });
  await probar('audio', async () => q.evaluate(async () => { const C = window.AudioContext; if (!C) return 'sin AudioContext'; const a = new C(); a.createOscillator(); return a.state; }));
  await probar('download', async () => { const d = await navegador.newContext({ ignoreHTTPSErrors: true, acceptDownloads: true }); const r = await d.newPage(); await r.goto(base + '/'); const [desc] = await Promise.all([r.waitForEvent('download'), r.evaluate(() => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['a,b\n1,2\n'], { type: 'text/csv' })); a.download = 'carta-x.csv'; document.body.append(a); a.click(); })]); const s = desc.suggestedFilename(); await d.close(); return s; });
  await navegador.close();
  process.exit(0);
})();
