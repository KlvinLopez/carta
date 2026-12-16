#!/usr/bin/env node
/**
 * Verificación del cliente del canal de avisos (T-3.21, ADR-018) en un Chromium real contra uvicorn con DOS
 * workers. **No corre en la CI**: se corre a mano antes del PR y su salida se pega en él.
 *
 *   npm --prefix frontend run build
 *   uv run python scripts/seed.py                       # «La Ceiba» recién sembrada: 8 mesas sin comensales
 *   uv run uvicorn app.main:app --port 8000 --workers 2
 *   node frontend/scripts/verificar-eventos.mjs [origen]  # por omisión http://localhost:8000
 *
 * Necesita `psql` y `DATABASE_URL_SYNC` para leer los códigos de las mesas de la semilla (una mesa por
 * comprobación). **El código de mesa es una credencial: este script nunca lo imprime.**
 *
 * Imprime una línea `ok` por comprobación y sale con 0 sólo si todas pasan:
 *   1. un `cambio` provoca una sola lectura con `If-None-Match`;
 *   2. un `hola` con la misma versión no provoca ninguna lectura;
 *   3. una lectura que cae en el otro worker con el ETag viejo se repite una vez;
 *   4. tres fallos pasan al modo degradado con el intervalo de la fase (3 s armando) y un intento por minuto;
 *   5. un 403 de la ruta de eventos deja la mesa funcionando;
 *   6. un 410 detiene la línea sin bucle;
 *   7. al ocultar la página no queda línea, petición ni temporizador del canal;
 *   8. al volver, una lectura inmediata;
 *   9. la línea no pasa por el service worker;
 *  10. la línea sale con `Sec-Fetch-Site: same-origin` y `Sec-Fetch-Mode: cors` (si no, T-3.20 responde 403).
 * Las comprobaciones 1–3 necesitan la ruta real (`GET /p/sesion/eventos`, T-3.20). Si la ruta aún responde el
 * 404 del contrato salen como `pendiente` y el guion termina con código 2 (no es éxito). Cualquier fallo: código 1.
 */
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ORIGEN = (process.argv.find((a) => /^https?:/.test(a)) ?? 'http://localhost:8000').replace(/\/$/, '');
// Abre 7 mesas y sienta comensales: nunca contra staging ni producción.
if (!/^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(ORIGEN)) {
  console.error('verificar-eventos.mjs sólo corre contra http://localhost o http://127.0.0.1 (crea comensales en 7 mesas).');
  process.exit(1);
}
const SLUG = 'la-ceiba';
const RUTA_LINEA = '/api/v1/p/sesion/eventos';
const RUTA_ESTADO = '/api/v1/p/sesion';
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

const codigos = [];
/** Nada de lo que se imprime puede llevar un código de mesa. */
const limpio = (texto) => {
  let t = String(texto);
  for (const c of codigos) for (const forma of [c, encodeURIComponent(c)]) t = t.split(forma).join('<codigo>');
  return t;
};
const decir = (...partes) => console.log(limpio(partes.join(' ')));

const resultados = [];
function anotar(nombre, estado, detalle = '') {
  resultados.push({ nombre, estado });
  const marca = { ok: 'ok', fallo: 'FALLO', pendiente: 'pendiente' }[estado];
  decir(`${marca} — ${nombre}${detalle ? ` (${detalle})` : ''}`);
}
const comprobar = (nombre, condicion, detalle = '') => anotar(nombre, condicion ? 'ok' : 'fallo', condicion ? '' : detalle);

function psql(sql) {
  const url = process.env.DATABASE_URL_SYNC;
  if (!url) throw new Error('Falta DATABASE_URL_SYNC (se usa psql para leer las mesas de la semilla).');
  try {
    return execFileSync('psql', [url, '-Atq', '-c', sql], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    // El error de execFileSync lleva la línea de comando con DATABASE_URL_SYNC y su contraseña: nunca se imprime.
    throw new Error('psql falló al leer las mesas de la semilla (revisa DATABASE_URL_SYNC y que la base esté arriba).');
  }
}

async function esperarA(fn, ms = 5000, cada = 100) {
  const fin = Date.now() + ms;
  for (;;) {
    try {
      if (await fn()) return true;
    } catch {
      // la página puede estar navegando
    }
    if (Date.now() > fin) return false;
    await espera(cada);
  }
}

/**
 * Antes de cargar la app: cuenta las líneas (`EventSource`) y los temporizadores pendientes, para saber qué
 * queda vivo con la página oculta. Sólo observa; no cambia el comportamiento.
 */
function instrumentar() {
  const ES = window.EventSource;
  window.__lineas = [];
  window.EventSource = class extends ES {
    constructor(url, opciones) {
      super(url, opciones);
      window.__lineas.push(this);
    }
  };
  const pendientes = new Map();
  window.__temporizadores = pendientes;
  const st = window.setTimeout.bind(window);
  const ct = window.clearTimeout.bind(window);
  window.setTimeout = (fn, ms, ...args) => {
    const id = st(
      (...x) => {
        pendientes.delete(id);
        if (typeof fn === 'function') fn(...x);
      },
      ms,
      ...args,
    );
    pendientes.set(id, { ms: Number(ms) || 0, en: performance.now() });
    return id;
  };
  window.clearTimeout = (id) => {
    pendientes.delete(id);
    ct(id);
  };
  const si = window.setInterval.bind(window);
  const ci = window.clearInterval.bind(window);
  window.__intervalos = new Set();
  window.setInterval = (fn, ms, ...args) => {
    const id = si(fn, ms, ...args);
    window.__intervalos.add(id);
    return id;
  };
  window.clearInterval = (id) => {
    window.__intervalos.delete(id);
    ci(id);
  };
  window.__ocultar = (oculto) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => oculto });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (oculto ? 'hidden' : 'visible') });
    document.dispatchEvent(new Event('visibilitychange'));
  };
}

/** Una pestaña de comensal en su mesa, con el registro de lo que pide a la API. */
async function abrirMesa(navegador, codigo, { rutas = async () => undefined, bienvenida = true } = {}) {
  const contexto = await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: 390, height: 844 }, locale: 'es-MX', serviceWorkers: 'allow' });
  await contexto.addInitScript(instrumentar);
  const pagina = await contexto.newPage();
  const peticiones = [];
  const respuestasLinea = [];
  const cabecerasLinea = [];
  pagina.on('request', (p) => {
    const url = new URL(p.url());
    if (!url.pathname.startsWith('/api/v1/p/')) return;
    peticiones.push({ ruta: url.pathname, metodo: p.method(), etag: p.headers()['if-none-match'] ?? null, t: Date.now() });
  });
  pagina.on('request', async (p) => {
    if (new URL(p.url()).pathname !== RUTA_LINEA) return;
    const h = await p.allHeaders().catch(() => ({}));
    cabecerasLinea.push({ sitio: h['sec-fetch-site'] ?? null, modo: h['sec-fetch-mode'] ?? null });
  });
  pagina.on('response', (r) => {
    if (new URL(r.url()).pathname === RUTA_LINEA) respuestasLinea.push({ estado: r.status(), delWorker: r.fromServiceWorker() });
  });
  await rutas(pagina);
  await pagina.goto(`${ORIGEN}/m/${codigo}`);
  if (bienvenida) await pagina.getByRole('heading', { name: /Estás en la mesa/ }).waitFor({ timeout: 15_000 });
  const lecturas = (desde = 0) => peticiones.filter((p) => p.ruta === RUTA_ESTADO && p.metodo === 'GET' && p.t >= desde);
  const lineas = (desde = 0) => peticiones.filter((p) => p.ruta === RUTA_LINEA && p.t >= desde);
  const lineaAbierta = () => pagina.evaluate(() => window.__lineas.some((l) => l.readyState === 1));
  return { contexto, pagina, peticiones, respuestasLinea, cabecerasLinea, lecturas, lineas, lineaAbierta };
}

/** Otro comensal se sienta en la mesa (una escritura que la mesa ve). */
async function sentarOtro(codigo) {
  const r = await fetch(`${ORIGEN}/api/v1/p/sesion/entrar`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ codigo_mesa: codigo }),
  });
  if (!r.ok) throw new Error(`entrar respondió ${r.status}`);
}

const personas = (pagina, n) => pagina.getByText(`${n} personas en la mesa`).isVisible();
const mediana = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const json = (estado, codigo, mensaje) => ({
  status: estado,
  contentType: 'application/json',
  headers: { 'Cache-Control': 'no-store' },
  body: JSON.stringify({ error: { codigo, mensaje, detalles: {}, request_id: 'verificar-eventos' } }),
});

async function main() {
  const filas = psql(
    `select m.codigo_publico from mesa m join restaurante r on r.id = m.restaurante_id left join sesion_grupal s on s.mesa_id = m.id left join miembro_sesion ms on ms.sesion_id = s.id where r.slug = '${SLUG}' and m.activa group by m.id order by count(ms.id), m.numero limit 7`,
  )
    .split('\n')
    .filter(Boolean);
  codigos.push(...filas);
  if (codigos.length < 7) throw new Error('Hacen falta 7 mesas de «La Ceiba»: corre `uv run python scripts/seed.py`.');
  const mesa = (i) => codigos[i];
  const navegador = await chromium.launch();
  try {
    // ¿Existe ya la ruta real? Con la cookie de un comensal: el contrato de T-3.0 contesta 404; T-3.20, 200.
    const sonda = await abrirMesa(navegador, mesa(0));
    const estadoRuta = await sonda.pagina.evaluate(async (ruta) => {
      const control = new AbortController();
      const r = await fetch(ruta, { signal: control.signal, headers: { Accept: 'text/event-stream' } });
      control.abort();
      return r.status;
    }, RUTA_LINEA);
    const rutaReal = estadoRuta === 200;
    decir(`La ruta de eventos responde ${estadoRuta}: ${rutaReal ? 'ruta real (T-3.20)' : 'ruta de contrato, 1–3 quedan pendientes'}.`);

    // 9. El service worker no toca la línea: con la página ya controlada por él, ninguna respuesta de la línea sale de él.
    const controlada = await esperarA(() => sonda.pagina.evaluate(() => Boolean(navigator.serviceWorker.controller)), 15_000);
    if (controlada) {
      const antes = sonda.respuestasLinea.length;
      await sonda.pagina.reload();
      await sonda.pagina.getByRole('heading', { name: /Estás en la mesa/ }).waitFor({ timeout: 15_000 });
      await esperarA(() => sonda.respuestasLinea.length > antes, 8000);
      const nuevas = sonda.respuestasLinea.slice(antes);
      comprobar('la línea no pasa por el service worker', nuevas.length > 0 && nuevas.every((r) => !r.delWorker), JSON.stringify(nuevas));
    } else {
      comprobar('la línea no pasa por el service worker', false, 'el worker no llegó a controlar la página');
    }
    comprobar(
      'la línea sale con Sec-Fetch-Site: same-origin y Sec-Fetch-Mode: cors',
      sonda.cabecerasLinea.length > 0 && sonda.cabecerasLinea.every((c) => c.sitio === 'same-origin' && c.modo === 'cors'),
      JSON.stringify(sonda.cabecerasLinea.slice(0, 3)),
    );
    await sonda.contexto.close();

    // 1–3. Con la ruta real.
    if (rutaReal) {
      const m = await abrirMesa(navegador, mesa(1));
      const abierta = await esperarA(m.lineaAbierta, 8000);
      await espera(2000);
      const t0 = Date.now();
      await sentarOtro(mesa(1));
      const vista = await esperarA(() => personas(m.pagina, 2), 3000);
      await espera(3000);
      const tras = m.lecturas(t0);
      comprobar(
        'un cambio provoca una sola lectura con If-None-Match',
        abierta && vista && tras.length === 1 && Boolean(tras[0].etag),
        `línea abierta ${abierta}, visto ${vista}, lecturas ${JSON.stringify(tras.map((l) => Boolean(l.etag)))}`,
      );

      // Al volver a primer plano se lee una vez (8); el `hola` de la línea nueva trae la misma versión: ninguna más.
      await m.pagina.evaluate(() => window.__ocultar(true));
      await espera(1000);
      const t1 = Date.now();
      await m.pagina.evaluate(() => window.__ocultar(false));
      const reabierta = await esperarA(m.lineaAbierta, 5000);
      await espera(3000);
      comprobar('un hola con la misma versión no provoca ninguna lectura', reabierta && m.lecturas(t1).length === 1, `línea ${reabierta}, lecturas ${m.lecturas(t1).length}`);
      await m.contexto.close();

      // 3. La lectura tras el aviso cae en «el otro worker», que aún contesta con la versión vieja (304).
      let viejas = 0;
      let armado = false;
      const c = await abrirMesa(navegador, mesa(2), {
        rutas: (p) =>
          p.route(`${ORIGEN}${RUTA_ESTADO}`, async (ruta) => {
            if (armado && viejas === 0 && ruta.request().method() === 'GET') {
              viejas += 1;
              await ruta.fulfill({ status: 304, headers: { ETag: ruta.request().headers()['if-none-match'] ?? '' } });
              return;
            }
            await ruta.fallback();
          }),
      });
      await esperarA(c.lineaAbierta, 8000);
      await espera(2000);
      armado = true;
      const t2 = Date.now();
      await sentarOtro(mesa(2));
      await espera(4000);
      const l = c.lecturas(t2);
      const hueco = l.length >= 2 ? l[1].t - l[0].t : 0;
      comprobar(
        'una lectura que cae en el otro worker con el ETag viejo se repite una vez',
        viejas === 1 && l.length === 2 && hueco >= 250 && (await personas(c.pagina, 2)),
        `lecturas ${l.length}, hueco ${hueco} ms`,
      );
      await c.contexto.close();
    } else {
      for (const n of [
        'un cambio provoca una sola lectura con If-None-Match',
        'un hola con la misma versión no provoca ninguna lectura',
        'una lectura que cae en el otro worker con el ETag viejo se repite una vez',
      ])
        anotar(n, 'pendiente', 'la ruta real llega con T-3.20');
    }

    // 4. Tres fallos → modo degradado con el intervalo de la fase (armando: 3 s) y un intento de línea por minuto.
    {
      const rutas = rutaReal ? (p) => p.route(`${ORIGEN}${RUTA_LINEA}`, (r) => r.fulfill(json(404, 'NO_ENCONTRADO', 'No existe.'))) : undefined;
      const d = await abrirMesa(navegador, mesa(3), { rutas });
      const t0 = d.peticiones.find((p) => p.ruta === RUTA_LINEA)?.t ?? Date.now();
      await espera(25_000);
      const intentos = d.lineas(t0).length;
      const tercer = d.lineas(t0)[2]?.t ?? Date.now();
      const tiempos = d.lecturas(tercer + 500).map((p) => p.t);
      const huecos = tiempos.slice(1).map((t, i) => t - tiempos[i]);
      const med = huecos.length ? mediana(huecos) : 0;
      await esperarA(() => d.lineas(t0).length >= 4, 50_000, 500);
      const enUnMinuto = d.lineas(t0).length;
      comprobar(
        'tres fallos pasan al modo degradado con el intervalo de la fase (3 s armando) y un intento de línea por minuto',
        intentos === 3 && med >= 2700 && med <= 3600 && huecos.length >= 5 && enUnMinuto === 4,
        `intentos en 25 s ${intentos}, mediana entre lecturas ${med} ms (${huecos.length}), intentos al minuto ${enUnMinuto}`,
      );
      await d.contexto.close();
    }

    // 5. Un 403 de la ruta de eventos (el borde la bloquea) deja la mesa funcionando.
    {
      const f = await abrirMesa(navegador, mesa(4), {
        rutas: (p) => p.route(`${ORIGEN}${RUTA_LINEA}`, (r) => r.fulfill(json(403, 'PROHIBIDO', 'Bloqueada en el borde.'))),
      });
      await espera(8000);
      await sentarOtro(mesa(4));
      const vista = await esperarA(() => personas(f.pagina, 2), 5000);
      const sinError = !(await f.pagina.getByRole('heading', { name: /La mesa se cerró|Algo salió mal/ }).isVisible());
      comprobar('un 403 de la ruta de eventos deja la mesa funcionando', vista && sinError && f.lineas().length <= 3, `visto ${vista}, sin error ${sinError}, intentos ${f.lineas().length}`);
      await f.contexto.close();
    }

    // 6. Un 410 detiene la línea sin bucle (la lectura antes de recrearla también da 410).
    {
      // La mesa puede cerrarse antes de que la bienvenida llegue a pintarse: no se espera.
      const g = await abrirMesa(navegador, mesa(5), {
        bienvenida: false,
        rutas: async (p) => {
          await p.route(`${ORIGEN}${RUTA_LINEA}`, (r) => r.fulfill(json(410, 'SESION_CERRADA', 'La mesa se cerró.')));
          await p.route(`${ORIGEN}${RUTA_ESTADO}`, (r) =>
            r.request().method() === 'GET' ? r.fulfill(json(410, 'SESION_CERRADA', 'La mesa se cerró.')) : r.fallback(),
          );
        },
      });
      const cerrada = await esperarA(() => g.pagina.getByRole('heading', { name: 'La mesa se cerró' }).isVisible(), 8000);
      const t0 = Date.now();
      await espera(15_000);
      const abiertas = await g.pagina.evaluate(() => window.__lineas.filter((l) => l.readyState !== 2).length);
      comprobar(
        'un 410 detiene la línea sin bucle',
        cerrada && g.lineas(t0).length === 0 && g.lecturas(t0).length === 0 && g.lineas().length <= 1 && abiertas === 0,
        `cerrada ${cerrada}, líneas ${g.lineas().length}, lecturas tras el cierre ${g.lecturas(t0).length}`,
      );
      await g.contexto.close();
    }

    // 7 y 8. Página oculta: nada vivo; al volver, una lectura inmediata.
    {
      const h = await abrirMesa(navegador, mesa(6));
      await espera(6000);
      await h.pagina.evaluate(() => window.__ocultar(true));
      const tOculta = Date.now();
      const cerradas = await h.pagina.evaluate(() => window.__lineas.every((l) => l.readyState === 2));
      await espera(40_000);
      const pedidas = h.peticiones.filter((p) => p.t > tOculta + 200).length;
      // Temporizadores de más de 1 s que sigan pendientes (lo de menos es el render de React).
      const vivos = await h.pagina.evaluate(() => [...window.__temporizadores.values()].filter((t) => t.ms >= 1000).map((t) => t.ms));
      const intervalos = await h.pagina.evaluate(() => window.__intervalos.size);
      comprobar(
        'al ocultar la página no queda línea, petición ni temporizador',
        cerradas && pedidas === 0 && vivos.length === 0,
        `líneas cerradas ${cerradas}, peticiones en 40 s ${pedidas}, temporizadores ${JSON.stringify(vivos)}, intervalos ${intervalos}`,
      );
      const t1 = Date.now();
      await h.pagina.evaluate(() => window.__ocultar(false));
      const inmediata = await esperarA(() => h.lecturas(t1).length > 0, 1000, 20);
      const primera = h.lecturas(t1)[0];
      comprobar('al volver, una lectura inmediata', inmediata, `primera lectura a ${primera ? primera.t - t1 : '—'} ms`);
      await h.contexto.close();
    }
  } finally {
    await navegador.close();
  }
}

try {
  await main();
} catch (error) {
  decir('FALLO — la verificación se interrumpió:', error instanceof Error ? error.message : error);
  resultados.push({ nombre: 'interrumpida', estado: 'fallo' });
}
const fallidas = resultados.filter((r) => r.estado === 'fallo');
const pendientes = resultados.filter((r) => r.estado === 'pendiente');
if (fallidas.length > 0) {
  decir(`\n${fallidas.length} comprobación(es) fallaron.`);
  process.exit(1);
}
if (pendientes.length > 0) {
  decir(`\n${pendientes.length} comprobación(es) pendientes de la ruta real (T-3.20): no es éxito.`);
  process.exit(2);
}
decir('\nCanal de avisos verificado.');
