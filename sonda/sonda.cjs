// Sonda desechable de T-4.51: qué hace el WebKit de Playwright en Linux. No toca Carta.
const { execFileSync } = require('node:child_process');
const { readFileSync, mkdtempSync } = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { webkit, devices } = require('playwright');

const dir = mkdtempSync(join(tmpdir(), 'sonda-'));
const r = (...a) => execFileSync('openssl', a, { stdio: 'ignore' });
// Una CA propia y una hoja firmada por ella (para probar la confianza del sistema).
r('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', join(dir, 'ca.key'), '-out', join(dir, 'ca.pem'), '-subj', '/CN=sonda-ca', '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign');
r('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'leaf.key'), '-out', join(dir, 'leaf.csr'), '-subj', '/CN=localhost');
require('node:fs').writeFileSync(join(dir, 'ext'), 'subjectAltName=DNS:localhost,DNS:panel.localhost\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n');
r('x509', '-req', '-in', join(dir, 'leaf.csr'), '-CA', join(dir, 'ca.pem'), '-CAkey', join(dir, 'ca.key'), '-CAcreateserial', '-out', join(dir, 'leaf.pem'), '-days', '2', '-extfile', join(dir, 'ext'));
if (process.env.SONDA_CA) require('node:fs').copyFileSync(join(dir, 'ca.pem'), process.env.SONDA_CA);

const SW = `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(clients.claim().then(() => caches.open('c').then((c) => c.put('/offline', new Response('del-worker'))))));
self.addEventListener('fetch', (e) => { const u = new URL(e.request.url); if (u.pathname === '/offline') e.respondWith(caches.match('/offline')); if (u.pathname === '/pagina') e.respondWith(fetch(e.request).catch(() => new Response('<title>del-worker</title>', { headers: { 'content-type': 'text/html' } }))); });`;

function atender(req, res) {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/sw.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(SW);
  if (u.pathname === '/poner') return res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': ['a=1; Secure; HttpOnly; SameSite=Lax; Path=/', 'b=2; Secure; HttpOnly; SameSite=Strict; Path=/'] }).end('<title>ok</title>');
  if (u.pathname === '/eco') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(req.headers));
  if (u.pathname === '/sse') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    res.write('event: hola\ndata: ' + JSON.stringify({ sitio: req.headers['sec-fetch-site'] ?? null, modo: req.headers['sec-fetch-mode'] ?? null }) + '\n\n');
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html' }).end('<title>pagina</title>');
}

const escuchar = (s) => new Promise((ok) => s.listen(0, '127.0.0.1', () => ok(s.address().port)));
const probar = async (nombre, fn) => {
  try {
    console.log(`${nombre}: ${JSON.stringify(await Promise.race([fn(), new Promise((_, f) => setTimeout(() => f(new Error('plazo')), 20000))]))}`);
  } catch (e) {
    console.log(`${nombre}: ERROR ${String(e.message).split('\n')[0]}`);
  }
};

(async () => {
  const p1 = await escuchar(http.createServer(atender));
  const p2 = await escuchar(https.createServer({ key: readFileSync(join(dir, 'leaf.key')), cert: readFileSync(join(dir, 'leaf.pem')) }, atender));
  const navegador = await webkit.launch();
  console.log('version', navegador.version());
  const iphone = devices['iPhone 13'];
  console.log('iphone13', JSON.stringify({ viewport: iphone.viewport, dsf: iphone.deviceScaleFactor, isMobile: iphone.isMobile, hasTouch: iphone.hasTouch }));

  const casos = [];
  for (const host of ['localhost', 'panel.localhost']) casos.push({ nombre: `http ${host}`, base: `http://${host}:${p1}`, opciones: {} });
  for (const host of ['localhost', 'panel.localhost']) casos.push({ nombre: `https ${host}`, base: `https://${host}:${p2}`, opciones: { ignoreHTTPSErrors: !process.env.SONDA_CONFIA } });

  for (const c of casos) {
    const contexto = await navegador.newContext({ ...c.opciones });
    const pagina = await contexto.newPage();
    await probar(`${c.nombre} cookies`, async () => {
      await pagina.goto(`${c.base}/poner`);
      const eco = await pagina.evaluate(async () => (await fetch('/eco')).json());
      return { cookie: eco.cookie ?? null, guardadas: (await contexto.cookies()).map((k) => k.name) };
    });
    await probar(`${c.nombre} contexto`, () => pagina.evaluate(() => ({ seguro: window.isSecureContext, sw: 'serviceWorker' in navigator, cripto: typeof crypto.randomUUID, fp: typeof document.featurePolicy, caches: typeof caches })));
    await probar(`${c.nombre} eventsource`, () => pagina.evaluate(() => new Promise((ok, f) => { const es = new EventSource('/sse'); es.addEventListener('hola', (e) => { es.close(); ok(JSON.parse(e.data)); }); es.onerror = () => f(new Error('es error')); })));
    await probar(`${c.nombre} sw`, () => pagina.evaluate(async () => { await navigator.serviceWorker.register('/sw.js'); await navigator.serviceWorker.ready; for (let i = 0; i < 100 && !navigator.serviceWorker.controller; i++) await new Promise((s) => setTimeout(s, 100)); return { controla: Boolean(navigator.serviceWorker.controller) }; }));
    // Con worker: ¿page.route y los eventos ven lo que el worker no atiende?
    await probar(`${c.nombre} route con sw`, async () => {
      let visto = false;
      const pedidos = [];
      pagina.on('request', (q) => pedidos.push(new URL(q.url()).pathname));
      await pagina.route('**/eco', (ruta) => { visto = true; return ruta.fulfill({ body: '{"de":"route"}', contentType: 'application/json' }); });
      const j = await pagina.evaluate(async () => (await fetch('/eco')).json());
      await pagina.unroute('**/eco');
      const q = await pagina.evaluate(async () => (await fetch('/eco')).json());
      const h = await new Promise((ok) => { pagina.once('request', async (x) => ok(await x.allHeaders())); pagina.evaluate(() => fetch('/eco')); });
      return { interceptado: visto, respuesta: j.de ?? 'red', request: pedidos.includes('/eco'), sfs: h['sec-fetch-site'] ?? null, sfm: h['sec-fetch-mode'] ?? null, cookie: Boolean(h.cookie), enServidor: [q['sec-fetch-site'] ?? null, q['sec-fetch-mode'] ?? null] };
    });
    await probar(`${c.nombre} offline`, async () => {
      await contexto.setOffline(true);
      const res = {};
      res.fetch = await pagina.evaluate(async () => { try { await fetch('/eco'); return 'respondio'; } catch { return 'error'; } });
      res.delWorker = await pagina.evaluate(async () => { try { return await (await fetch('/offline')).text(); } catch { return 'error'; } });
      res.recarga = await pagina.goto(`${c.base}/pagina`).then(() => pagina.title(), (e) => 'ERROR ' + e.message.split('\n')[0]);
      await contexto.setOffline(false);
      return res;
    });
    await probar(`${c.nombre} oculta/clock`, async () => { await pagina.goto(`${c.base}/pagina`); await pagina.clock.install(); await pagina.goto(`${c.base}/pagina`); await pagina.clock.runFor(1000); return 'ok'; });
    await probar(`${c.nombre} cdp`, async () => { await contexto.newCDPSession(pagina); return 'hay'; });
    await contexto.close();
  }
  // isMobile/hasTouch en un contexto
  await probar('iphone contexto', async () => { const c = await navegador.newContext({ ...iphone, viewport: { width: 390, height: 844 } }); const p = await c.newPage(); await p.goto(`http://localhost:${p1}/pagina`); const v = await p.evaluate(() => ({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio, toque: navigator.maxTouchPoints, ua: /iPhone/.test(navigator.userAgent) })); await c.close(); return v; });
  await probar('camara falsa', async () => { const c = await navegador.newContext({ permissions: [] }); const p = await c.newPage(); await p.goto(`https://localhost:${p2}/pagina`, { }).catch(() => {}); const v = await p.evaluate(() => navigator.mediaDevices ? navigator.mediaDevices.getUserMedia({ video: true }).then(() => 'abre', (e) => e.name) : 'sin mediaDevices'); await c.close(); return v; });
  await navegador.close();
  process.exit(0);
})();
