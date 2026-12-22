#!/usr/bin/env node
/**
 * La cámara del lector de QR del aparato, sólo en `/admin` (T-4.17, AC-41.14), en un Chromium real contra uvicorn con
 * DOS workers. **No corre en la CI**: se corre a mano antes del PR.
 *
 *   npm --prefix frontend run build
 *   node frontend/scripts/verificar-camara.mjs
 *
 * Prepara su propio servidor (`comun.mjs`: base nueva, semilla y uvicorn con dos workers). No necesita unirse a
 * ninguna mesa: la política la lleva cada documento. **El código de mesa nunca se imprime.**
 *
 * Comprueba con `document.featurePolicy.allowsFeature('camera')` (la política que el navegador aplica al documento,
 * no sólo la cabecera):
 *   1. primera carga, sin service worker: verdadero en `/admin/personal` y falso en `/m/<código>` y `/staff/la-ceiba`;
 *   2. el worker queda activo y controla la página;
 *   3. segunda carga, con la navegación pasando por el worker (red primero): lo mismo que en 1;
 *   4. sin red, `/admin/personal` sale del `index.html` precargado, que lleva la política general: falso.
 * Una línea ✓ o ✗ por comprobación; código 0 sólo si todas pasan.
 */
import { abrirNavegador, decir, esperarA, limpio, prepararServidor, SLUG } from './comun.mjs';

let servidor;
let ORIGEN = '';
const fallos = [];
function comprobar(nombre, condicion, detalle = '') {
  decir(`  ${condicion ? '✓' : '✗'} ${nombre}${!condicion && detalle ? ` — ${detalle}` : ''}`);
  if (!condicion) fallos.push(nombre);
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
  servidor = await prepararServidor();
  ORIGEN = servidor.origen;
  const [{ codigo }] = servidor.mesas();

  const rutas = [
    { nombre: '/admin/personal', ruta: '/admin/personal', camara: true },
    { nombre: '/m/<código>', ruta: `/m/${encodeURIComponent(codigo)}`, camara: false },
    { nombre: `/staff/${SLUG}`, ruta: `/staff/${SLUG}`, camara: false },
  ];

  const navegador = await abrirNavegador();
  try {
    const opciones = { locale: 'es-MX', viewport: { width: 390, height: 844 } };

    console.log('1. Primera carga, sin service worker');
    const sinWorker = await navegador.newContext({ ...opciones, serviceWorkers: 'block' });
    const primera = await sinWorker.newPage();
    for (const r of rutas) {
      const v = await visitar(primera, r.ruta);
      comprobar(`${r.nombre}: document.featurePolicy existe`, v.soporte);
      comprobar(`${r.nombre}: cámara ${r.camara ? 'permitida' : 'bloqueada'}`, v.camara === r.camara, JSON.stringify(v));
      comprobar(`${r.nombre}: micrófono y ubicación bloqueados`, v.microfono === false && v.ubicacion === false, JSON.stringify(v));
    }

    await sinWorker.close();

    console.log('2. El worker queda activo y controla la página');
    // Contexto nuevo y una sola carga: si el worker se activa con otra navegación en curso, `clients.claim()` no alcanza
    // a ese documento y la página no queda controlada nunca (salía en rojo con la máquina cargada).
    const contexto = await navegador.newContext({ ...opciones, serviceWorkers: 'allow' });
    const pagina = await contexto.newPage();
    await visitar(pagina, rutas[0].ruta);
    const activo = await esperarA(
      () =>
        pagina.evaluate(async () => {
          const registro = await navigator.serviceWorker.getRegistration();
          return registro?.active?.state === 'activated';
        }),
      { plazo: 20_000, paso: 250 },
    );
    comprobar('service worker activo', activo);
    comprobar('la página queda controlada', await esperarA(() => pagina.evaluate(() => Boolean(navigator.serviceWorker.controller)), { plazo: 20_000, paso: 250 }));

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
    process.exitCode = 1;
    return;
  }
  console.log('\nTodo en verde.');
}

main()
  .catch(async (error) => {
    console.error(limpio(error?.message ?? error));
    process.exitCode = 1;
  })
  .finally(async () => {
    await servidor?.detener();
  });
