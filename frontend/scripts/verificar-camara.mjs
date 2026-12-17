#!/usr/bin/env node
/**
 * La cámara del lector de QR del aparato, sólo en `/admin` (T-4.17, AC-41.14), en un Chromium real contra uvicorn con
 * DOS workers. **No corre en la CI**: se corre a mano antes del PR.
 *
 *   npm --prefix frontend run build
 *   uv run python scripts/seed.py                         # «La Ceiba», en una base propia con `test` en el nombre
 *   uv run uvicorn app.main:app --port 8000 --workers 2
 *   node frontend/scripts/verificar-camara.mjs [origen]   # por omisión http://localhost:8000
 *
 * Necesita `CODIGO_MESA`, o `psql` y `DATABASE_URL_SYNC` para leer el código de una mesa de la semilla (sólo lee).
 * **El código de mesa es una credencial: este script nunca lo imprime.** Sólo contra localhost.
 *
 * Comprueba con `document.featurePolicy.allowsFeature('camera')` (la política que el navegador aplica al documento,
 * no sólo la cabecera):
 *   1. primera carga, sin service worker: verdadero en `/admin/personal` y falso en `/m/<código>` y `/staff/la-ceiba`;
 *   2. el worker queda activo y controla la página;
 *   3. segunda carga, con la navegación pasando por el worker (red primero): lo mismo que en 1;
 *   4. sin red, `/admin/personal` sale del `index.html` precargado, que lleva la política general: falso.
 * Una línea ✓ o ✗ por comprobación; código 0 sólo si todas pasan.
 */
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ORIGEN = (process.argv.find((a) => /^https?:/.test(a)) ?? 'http://localhost:8000').replace(/\/$/, '');
if (!/^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(ORIGEN)) {
  console.error('verificar-camara.mjs sólo corre contra http://localhost o http://127.0.0.1.');
  process.exit(1);
}
const SLUG = 'la-ceiba';
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

let codigo = '';
const limpio = (texto) => (codigo ? String(texto).split(codigo).join('<codigo>') : String(texto));
const fallos = [];
function comprobar(nombre, condicion, detalle = '') {
  console.log(limpio(`  ${condicion ? '✓' : '✗'} ${nombre}${!condicion && detalle ? ` — ${detalle}` : ''}`));
  if (!condicion) fallos.push(nombre);
}

function leerCodigo() {
  if (process.env.CODIGO_MESA) return process.env.CODIGO_MESA;
  const url = process.env.DATABASE_URL_SYNC;
  if (!url) throw new Error('Falta CODIGO_MESA o DATABASE_URL_SYNC (se lee el código de una mesa de la semilla con psql).');
  try {
    return execFileSync(
      'psql',
      [url, '-Atq', '-c', `select m.codigo_publico from mesa m join restaurante r on r.id = m.restaurante_id where r.slug = '${SLUG}' and m.activa order by m.numero limit 1`],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim();
  } catch {
    // El error de execFileSync lleva la URL con su contraseña: nunca se imprime.
    throw new Error('psql falló (revisa DATABASE_URL_SYNC y que la base esté arriba).');
  }
}

async function esperarA(condicion, { plazo = 20000, paso = 250 } = {}) {
  const limite = Date.now() + plazo;
  while (Date.now() < limite) {
    if (await condicion()) return true;
    await espera(paso);
  }
  return false;
}

/** Navega y devuelve qué permite el documento, la cabecera que llegó y si un worker controla la página. */
async function visitar(pagina, ruta) {
  const respuesta = await pagina.goto(ORIGEN + ruta, { waitUntil: 'load' });
  return pagina.evaluate(() => ({
    soporte: typeof document.featurePolicy?.allowsFeature === 'function',
    camara: document.featurePolicy?.allowsFeature('camera') ?? null,
    microfono: document.featurePolicy?.allowsFeature('microphone') ?? null,
    ubicacion: document.featurePolicy?.allowsFeature('geolocation') ?? null,
    controlada: Boolean(navigator.serviceWorker?.controller),
  })).then((r) => ({ ...r, estado: respuesta?.status() ?? null, cabecera: respuesta?.headers()['permissions-policy'] ?? null }));
}

async function main() {
  codigo = leerCodigo();
  if (!codigo) throw new Error(`No hay mesas activas de ${SLUG}: siembra la base (scripts/seed.py).`);

  const rutas = [
    { nombre: '/admin/personal', ruta: '/admin/personal', camara: true },
    { nombre: '/m/<código>', ruta: `/m/${encodeURIComponent(codigo)}`, camara: false },
    { nombre: `/staff/${SLUG}`, ruta: `/staff/${SLUG}`, camara: false },
  ];

  const navegador = await chromium.launch();
  try {
    const contexto = await navegador.newContext({ serviceWorkers: 'allow', locale: 'es-MX', viewport: { width: 390, height: 844 } });
    const pagina = await contexto.newPage();

    console.log('1. Primera carga, sin service worker');
    for (const r of rutas) {
      const v = await visitar(pagina, r.ruta);
      comprobar(`${r.nombre}: document.featurePolicy existe`, v.soporte);
      comprobar(`${r.nombre}: cámara ${r.camara ? 'permitida' : 'bloqueada'}`, v.camara === r.camara, JSON.stringify(v));
      comprobar(`${r.nombre}: micrófono y ubicación bloqueados`, v.microfono === false && v.ubicacion === false, JSON.stringify(v));
    }

    console.log('2. El worker queda activo y controla la página');
    const activo = await esperarA(() =>
      pagina.evaluate(async () => {
        const registro = await navigator.serviceWorker.getRegistration();
        return registro?.active?.state === 'activated';
      }),
    );
    comprobar('service worker activo', activo);
    comprobar('la página queda controlada', await esperarA(() => pagina.evaluate(() => Boolean(navigator.serviceWorker.controller))));

    console.log('3. Segunda carga, con la navegación por el worker (red primero)');
    for (const r of rutas) {
      const v = await visitar(pagina, r.ruta);
      comprobar(`${r.nombre}: la navegación pasa por el worker`, v.controlada);
      comprobar(`${r.nombre}: cámara ${r.camara ? 'permitida' : 'bloqueada'}`, v.camara === r.camara, JSON.stringify(v));
      comprobar(`${r.nombre}: micrófono y ubicación bloqueados`, v.microfono === false && v.ubicacion === false, JSON.stringify(v));
    }

    console.log('4. Sin red: el index.html precargado lleva la política general');
    await contexto.setOffline(true);
    try {
      const v = await visitar(pagina, '/admin/personal');
      comprobar('/admin/personal sin red carga el armazón del worker', v.controlada && v.estado === 200, JSON.stringify(v));
      comprobar('/admin/personal sin red: cámara bloqueada', v.camara === false, JSON.stringify(v));
    } finally {
      await contexto.setOffline(false);
    }
    await contexto.close();
  } finally {
    await navegador.close();
  }

  if (fallos.length) {
    console.log(`\n${fallos.length} comprobación(es) fallaron.`);
    process.exit(1);
  }
  console.log('\nTodo en verde.');
}

main().catch((error) => {
  console.error(limpio(error?.message ?? error));
  process.exit(1);
});
