#!/usr/bin/env node
/**
 * La cámara del lector de QR del aparato, sólo en el panel (T-4.17, AC-41.14; con dos direcciones desde T-4.41,
 * AC-43.8), en un Chromium real contra uvicorn con DOS workers. Corre en la CI (`verificar-todo.mjs`) y a mano.
 *
 *   npm --prefix frontend run build
 *   node frontend/scripts/verificar-camara.mjs
 *
 * Prepara su propio servidor (`comun.mjs`: base nueva, semilla y uvicorn con dos workers). No necesita unirse a
 * ninguna mesa: la política la lleva cada documento. **El código de mesa nunca se imprime.**
 *
 * Comprueba con `document.featurePolicy.allowsFeature('camera')` (la política que el navegador aplica al documento,
 * no sólo la cabecera) y pidiendo la cámara de verdad (una falsa del navegador):
 *   1. primera carga del panel (`panel.localhost`): la cámara abre en `/admin/personal`, sin service worker;
 *   2. al recargar, el servidor contesta **304** (se ve por CDP: el navegador enseña un 200) y la cámara sigue
 *      abriendo;
 *   3. en la carta (`localhost`): no abre en `/m/<código>` ni en `/staff/la-ceiba`; `/admin/personal` pedido ahí acaba
 *      en el panel, con cámara;
 *   4. con el worker de la carta controlando la página, lo mismo que en 3;
 *   5. sin red, `/staff/la-ceiba` sale del `index.html` precargado, que lleva la política general: no abre.
 * Una línea ✓ o ✗ por comprobación; código 0 sólo si todas pasan.
 */
import { abrirNavegador, decir, esperar, esperarA, limpio, prepararServidor, resumirMotor, SLUG, soloChromium } from './comun.mjs';

soloChromium('verificar-camara');

let servidor;
const fallos = [];
let corridos = 0;
/** Cuántos pasos corre este guion, corridos más saltados: si no salen éstos, está en rojo. Quien añade uno, cambia el número. */
const PASOS = 34;
function comprobar(nombre, condicion, detalle = '') {
  corridos += 1;
  decir(`  ${condicion ? '✓' : '✗'} ${nombre}${!condicion && detalle ? ` — ${detalle}` : ''}`);
  if (!condicion) fallos.push(nombre);
}

/** Qué permite el documento que está a la vista y si un worker lo controla. */
const mirar = (pagina) =>
  pagina.evaluate(async () => ({
    donde: location.origin,
    soporte: typeof document.featurePolicy?.allowsFeature === 'function',
    camara: document.featurePolicy?.allowsFeature('camera') ?? null,
    microfono: document.featurePolicy?.allowsFeature('microphone') ?? null,
    ubicacion: document.featurePolicy?.allowsFeature('geolocation') ?? null,
    controlada: Boolean(navigator.serviceWorker?.controller),
    abre: await navigator.mediaDevices.getUserMedia({ video: true }).then(
      (flujo) => {
        flujo.getTracks().forEach((pista) => pista.stop());
        return 'abre';
      },
      (error) => error.name,
    ),
  }));

async function visitar(pagina, url) {
  const respuesta = await pagina.goto(url, { waitUntil: 'load' });
  return { ...(await mirar(pagina)), estado: respuesta?.status() ?? null };
}

function comprobarCamara(nombre, v, permitida) {
  comprobar(`${nombre}: la política ${permitida ? 'permite' : 'niega'} la cámara`, v.camara === permitida, JSON.stringify(v));
  comprobar(`${nombre}: la cámara ${permitida ? 'abre' : 'no abre'}`, permitida ? v.abre === 'abre' : v.abre === 'NotAllowedError', JSON.stringify(v));
  comprobar(`${nombre}: micrófono y ubicación bloqueados`, v.microfono === false && v.ubicacion === false, JSON.stringify(v));
}

async function main() {
  servidor = await prepararServidor();
  const { origen: carta, origenPanel: panel } = servidor;
  const [{ codigo }] = servidor.mesas();
  const deLaCarta = [
    { nombre: '/m/<código>', url: `${carta}/m/${encodeURIComponent(codigo)}` },
    { nombre: `/staff/${SLUG}`, url: `${carta}/staff/${SLUG}` },
  ];

  // Una cámara de mentira que el navegador concede sin preguntar: lo único que puede negarla es la política.
  const navegador = await abrirNavegador({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  try {
    const opciones = { locale: 'es-MX', viewport: { width: 390, height: 844 } };

    console.log('1. Primera carga del panel');
    const delPanel = await navegador.newContext(opciones);
    const paginaPanel = await delPanel.newPage();
    const primera = await visitar(paginaPanel, `${panel}/admin/personal`);
    comprobar('document.featurePolicy existe', primera.soporte);
    comprobar('es el panel', primera.donde === panel, primera.donde);
    comprobarCamara('panel /admin/personal', primera, true);
    await esperar(2000); // lo que tardaría en aparecer un worker registrado al cargar
    const registros = await paginaPanel.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length);
    comprobar('el panel no registra ningún service worker', registros === 0, `${registros}`);

    console.log('2. Al recargar, con 304');
    // Sin sesión, el panel cambia la barra a `/admin/acceso`: la primera recarga pide por primera vez esa dirección (y
    // la deja en la caché); la segunda es la que se revalida.
    await paginaPanel.reload({ waitUntil: 'load' });
    const cdp = await delPanel.newCDPSession(paginaPanel);
    const estados = [];
    const documentos = new Set();
    cdp.on('Network.requestWillBeSent', (e) => {
      if (e.type === 'Document') documentos.add(e.requestId);
    });
    cdp.on('Network.responseReceivedExtraInfo', (e) => {
      if (documentos.has(e.requestId)) estados.push(e.statusCode);
    });
    await cdp.send('Network.enable');
    await paginaPanel.reload({ waitUntil: 'load' });
    const recargada = await mirar(paginaPanel);
    comprobar('la recarga se revalida: el servidor contesta 304', await esperarA(() => estados.includes(304), { plazo: 3000 }), JSON.stringify(estados));
    comprobarCamara('panel recargado', recargada, true);
    await delPanel.close();

    console.log('3. La carta, sin service worker');
    const sinWorker = await navegador.newContext({ ...opciones, serviceWorkers: 'block' });
    const primeraCarta = await sinWorker.newPage();
    for (const r of deLaCarta) comprobarCamara(`carta ${r.nombre}`, await visitar(primeraCarta, r.url), false);
    const mudada = await visitar(primeraCarta, `${carta}/admin/personal`);
    comprobar('carta /admin/personal acaba en el panel', mudada.donde === panel, mudada.donde);
    comprobarCamara('carta /admin/personal, ya en el panel', mudada, true);
    await sinWorker.close();

    console.log('4. La carta, con su worker');
    // Contexto nuevo y una sola carga: si el worker se activa con otra navegación en curso, `clients.claim()` no alcanza
    // a ese documento y la página no queda controlada nunca (salía en rojo con la máquina cargada).
    const contexto = await navegador.newContext(opciones);
    const pagina = await contexto.newPage();
    await visitar(pagina, deLaCarta[1].url);
    const activo = await esperarA(
      () => pagina.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.active?.state === 'activated'),
      { plazo: 20_000, paso: 250 },
    );
    comprobar('service worker de la carta activo', activo);
    comprobar('la página queda controlada', await esperarA(() => pagina.evaluate(() => Boolean(navigator.serviceWorker.controller)), { plazo: 20_000, paso: 250 }));
    for (const r of deLaCarta) {
      const v = await visitar(pagina, r.url);
      comprobar(`carta ${r.nombre}: la navegación pasa por el worker`, v.controlada);
      comprobarCamara(`carta ${r.nombre} por el worker`, v, false);
    }

    console.log('5. Sin red: el index.html precargado lleva la política general');
    await contexto.setOffline(true);
    try {
      const v = await visitar(pagina, deLaCarta[1].url);
      comprobar(`carta ${deLaCarta[1].nombre} sin red carga el armazón del worker`, v.controlada && v.estado === 200, JSON.stringify(v));
      comprobarCamara(`carta ${deLaCarta[1].nombre} sin red`, v, false);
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
  if (corridos === PASOS) console.log('\nTodo en verde.');
}

try {
  await main();
} catch (error) {
  console.error(limpio(error?.message ?? error));
  process.exitCode = 1;
} finally {
  await servidor?.detener();
}
resumirMotor(corridos, PASOS);
