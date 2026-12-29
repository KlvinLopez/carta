#!/usr/bin/env node
/**
 * Las páginas de los textos legales en un navegador de verdad (T-4.113, ADR-027 §1). Sale con código ≠ 0 si algo falla.
 *
 *   npm --prefix frontend run build
 *   node frontend/scripts/verificar-legales.mjs
 *   CAPTURAS=/una/carpeta node frontend/scripts/verificar-legales.mjs   # además, cada página a cada ancho
 *
 * Prepara su propio servidor con los textos encendidos y datos inventados, que nunca imprime. Todas las páginas se abren
 * **sin JavaScript**. Comprueba:
 *   a. con la hoja de estilo que **nunca contesta**, el texto se pinta y se lee entero, hasta su último renglón, en las
 *      dos direcciones. Bloquearla no serviría: falla rápido y la página se pinta igual. Su control es la misma página
 *      con la hoja en el `head`, que se queda en blanco;
 *   b. con la hoja puesta, a 320, 390, 640, 768 y 1280 px y con la letra al 100 y al 200 %: nada se sale de lado, ninguna
 *      palabra de un título ni de una tabla se parte, lo que se toca mide 44 px y una tabla que no cabe se apila con el
 *      nombre de cada columna;
 *   c. un enlace del índice deja su sección a la vista y el de «aviso de privacidad», junto al reclamo, la sección 4;
 *   d. el texto del reclamo se selecciona entero, y la consola no dice nada: ni un recurso ni una regla negada.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { abrirNavegador, decir, esperar, limpio, prepararServidor, resumirMotor } from './comun.mjs';
import { DATOS_LEGALES_DE_PRUEBA } from './verificar-todo.mjs';

const PAGINAS = ['/privacidad', '/privacidad/personal', '/terminos', '/acerca', '/derechos-de-autor'];
/** Desde 640 px las tablas ya van en columnas: ahí es donde una palabra puede no caber. */
const ANCHOS = [320, 390, 640, 768, 1280];
const CAPTURAS = process.env.CAPTURAS;
/** Cuántos pasos corre: si no salen éstos, está en rojo. Quien añade uno, cambia el número. */
const PASOS = 56;
/** Lo que tarda como mucho en pintarse una página que ya llegó, y lo que se espera a la que no debe pintarse. [supuestos] */
const PLAZO_DE_PINTAR_MS = 4_000;

const fallos = [];
let corridos = 0;
function comprobar(nombre, condicion, detalle = '') {
  corridos += 1;
  if (condicion) decir('  ✓', nombre);
  else {
    decir('  ✗', nombre, detalle ? `— ${detalle}` : '');
    fallos.push(nombre);
  }
}

/** `true` si el navegador ya pintó algún texto. */
async function sePinto(pagina, plazo) {
  const limite = Date.now() + plazo;
  for (;;) {
    if (await pagina.evaluate(() => performance.getEntriesByName('first-contentful-paint').length > 0)) return true;
    if (Date.now() > limite) return false;
    await esperar(100);
  }
}

/** El último renglón del texto: su artículo termina ahí. */
const ultimoRenglon = (html) => {
  const cuerpo = html.slice(html.indexOf('<main>'), html.lastIndexOf('</article>'));
  return cuerpo.replace(/<[^>]+>/g, '\n').split('\n').map((r) => r.trim()).filter(Boolean).at(-1);
};

async function sinHoja(navegador, servidor) {
  decir('\na. Sin JavaScript y con la hoja de estilo colgada');
  for (const origen of [servidor.origen, servidor.origenPanel]) {
    const contexto = await navegador.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
    let colgadas = 0;
    await contexto.route('**/estilo-*.css', () => void (colgadas += 1)); // ni la contesta ni la corta
    for (const ruta of PAGINAS) {
      const pagina = await contexto.newPage();
      const respuesta = await pagina.goto(origen + ruta, { waitUntil: 'commit' });
      const pintada = await sePinto(pagina, PLAZO_DE_PINTAR_MS);
      const final = ultimoRenglon(await respuesta.text());
      const leido = await pagina.evaluate(() => document.body.innerText.replace(/\s+/g, ' '));
      const donde = `${ruta} en ${origen === servidor.origen ? 'la carta' : 'el panel'}`;
      const deSistema = await pagina.evaluate(() => !document.querySelector('link[rel=stylesheet]').sheet);
      comprobar(`${donde}: se lee entera sin la hoja`, respuesta.status() === 200 && pintada && deSistema && leido.includes(final), `pintada ${pintada}, sin hoja ${deSistema}`);
      if (CAPTURAS && origen === servidor.origen && ruta === '/privacidad') await capturar(pagina, 'sin-hoja');
      await pagina.close();
    }
    comprobar(`la hoja se pidió y se quedó colgada en las ${PAGINAS.length}`, colgadas === PAGINAS.length, `${colgadas}`);
    await contexto.close();
  }

  const contexto = await navegador.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  await contexto.route('**/estilo-*.css', () => {});
  await contexto.route('**/privacidad', async (ruta) => {
    const respuesta = await ruta.fetch();
    const html = await respuesta.text();
    const enlace = html.match(/<link rel="stylesheet"[^>]*>/)[0];
    await ruta.fulfill({ response: respuesta, body: html.replace(enlace, '').replace('</head>', `${enlace}</head>`) });
  });
  const pagina = await contexto.newPage();
  await pagina.goto(`${servidor.origen}/privacidad`, { waitUntil: 'commit' });
  comprobar('control: con la hoja en el `head`, se queda en blanco', !(await sePinto(pagina, PLAZO_DE_PINTAR_MS)));
  await contexto.close();
}

const capturar = async (pagina, nombre) => {
  mkdirSync(CAPTURAS, { recursive: true });
  await pagina.screenshot({ path: join(CAPTURAS, `${nombre}.png`), fullPage: true, timeout: 15_000 });
};

/** Lo que está mal en la página tal como se ve. */
function medir() {
  const mal = [];
  const ancho = document.documentElement.clientWidth;
  if (document.documentElement.scrollWidth > ancho) mal.push(`la página mide ${document.documentElement.scrollWidth} px en ${ancho}`);
  const seVe = (el) => el.getClientRects().length > 0;
  const deLado = [...document.querySelectorAll('main *, footer *')].filter((el) => {
    const caja = el.getBoundingClientRect();
    return seVe(el) && !el.closest('thead') && (caja.right > ancho + 1 || caja.left < -1);
  });
  if (deLado.length) mal.push(`se sale: ${deLado[0].tagName} «${deLado[0].textContent.slice(0, 30)}»`);
  // Una palabra que se parte ocupa dos renglones. En una tabla, sin contar un guion o una diagonal, donde sí se puede.
  for (const caja of document.querySelectorAll('h1, h2, h3, h4, th, td')) {
    if (caja.closest('thead') && getComputedStyle(caja.closest('thead')).position === 'absolute') continue;
    const pasos = document.createTreeWalker(caja, NodeFilter.SHOW_TEXT);
    for (let nodo = pasos.nextNode(); nodo; nodo = pasos.nextNode()) {
      for (const { index, 0: palabra } of nodo.data.matchAll(/^H/.test(caja.tagName) ? /\S+/g : /[\p{L}\p{N}_@.]+/gu)) {
        const rango = document.createRange();
        rango.setStart(nodo, index);
        rango.setEnd(nodo, index + palabra.length);
        const trozos = [...rango.getClientRects()];
        if (new Set(trozos.map((r) => Math.round(r.top))).size < 2) continue;
        // Apilada, la celda ya mide todo el ancho: lo que ni así cabe («carta_aparato_codigo» a 320 px con la letra
        // al 200 %) no tiene de otra. En columnas no hay excusa, porque la columna puede crecer.
        const estilo = getComputedStyle(caja);
        const dentro = caja.clientWidth - parseFloat(estilo.paddingLeft) - parseFloat(estilo.paddingRight);
        const noCabe = trozos.reduce((suma, r) => suma + r.width, 0) > dentro;
        if (!(caja.tagName === 'TD' && estilo.display === 'block' && noCabe)) mal.push(`se parte «${palabra}»`);
      }
    }
  }
  for (const enlace of document.querySelectorAll('nav a, .versiones a, .boton')) {
    if (seVe(enlace) && enlace.getBoundingClientRect().height < 44) mal.push(`«${enlace.textContent}» mide ${enlace.getBoundingClientRect().height} px`);
  }
  let apiladas = 0;
  for (const tabla of document.querySelectorAll('table')) {
    const celdas = [...tabla.querySelectorAll('tbody tr:first-child td')];
    const apilada = new Set(celdas.map((c) => Math.round(c.getBoundingClientRect().top))).size === celdas.length;
    if (!apilada) continue;
    apiladas += 1;
    for (const celda of celdas) {
      const nombre = getComputedStyle(celda, '::before');
      if (!nombre.content.includes(celda.dataset.columna) || nombre.display === 'none') mal.push(`sin el nombre de «${celda.dataset.columna}»`);
    }
  }
  const letra = parseFloat(getComputedStyle(document.body).fontSize);
  return { mal, apiladas, tablas: document.querySelectorAll('table').length, letra, columna: document.querySelector('main').clientWidth / letra };
}

async function conHoja(navegador, servidor) {
  decir('\nb. Con la hoja puesta, a cada ancho y con la letra al 200 %');
  const contexto = await navegador.newContext({ javaScriptEnabled: false });
  const quejas = [];
  contexto.on('console', (m) => ['error', 'warning'].includes(m.type()) && quejas.push(m.text()));
  contexto.on('requestfailed', (r) => quejas.push(`no llegó ${new URL(r.url()).pathname}`));
  const pagina = await contexto.newPage();
  pagina.setDefaultTimeout(8_000);
  for (const ancho of ANCHOS) {
    await pagina.setViewportSize({ width: ancho, height: 800 });
    for (const ruta of PAGINAS) {
      await pagina.goto(servidor.origen + ruta, { waitUntil: 'load' });
      const mal = [];
      let normal = 0;
      for (const letra of [100, 200]) {
        await pagina.evaluate((pct) => document.documentElement.style.setProperty('font-size', `${pct}%`), letra);
        const medida = await pagina.evaluate(medir);
        mal.push(...medida.mal.map((m) => `${letra} %: ${m}`));
        if (letra === 100) normal = medida.letra;
        else if (medida.letra !== normal * 2) mal.push('la letra no creció');
        const debeApilarse = medida.columna <= 34; // `@container (max-width: 34rem)`
        if (medida.apiladas !== (debeApilarse ? medida.tablas : 0)) mal.push(`${letra} %: ${medida.apiladas} de ${medida.tablas} tablas apiladas`);
        if (CAPTURAS) await capturar(pagina, `${ruta.slice(1).replaceAll('/', '-')}-${ancho}${letra === 200 ? '-letra-200' : ''}`);
      }
      comprobar(`${ruta} a ${ancho} px`, mal.length === 0, mal.slice(0, 4).join('; '));
    }
  }

  decir('\nc. Los enlaces dentro de la página');
  await pagina.setViewportSize({ width: 390, height: 844 });
  const seVe = (id) => pagina.evaluate((el) => {
    const caja = document.getElementById(el).getBoundingClientRect();
    return caja.top >= 0 && caja.bottom <= innerHeight;
  }, id);
  await pagina.goto(`${servidor.origen}/privacidad`);
  await pagina.getByRole('navigation', { name: 'Índice' }).getByRole('link', { name: '8. Qué puedes pedirnos' }).click();
  await esperar(300);
  comprobar('el índice del aviso lleva a su sección', await seVe('privacidad-8'));
  await pagina.goto(`${servidor.origen}/terminos`);
  await pagina.locator('nav a[href="#restaurantes"]').click();
  await esperar(300);
  comprobar('arriba de los términos se elige cuál leer', await seVe('restaurantes-7') === false && (await pagina.evaluate(() => Math.abs(document.getElementById('restaurantes').getBoundingClientRect().top) < 40)));
  await pagina.goto(`${servidor.origen}/derechos-de-autor`);
  await pagina.getByRole('link', { name: 'aviso de privacidad', exact: true }).first().click();
  await pagina.waitForURL('**/privacidad#privacidad-4');
  await esperar(300);
  comprobar('junto al reclamo, el aviso abre en la sección 4', await seVe('privacidad-4'));

  decir('\nd. Copiar el reclamo, y la consola');
  await pagina.goto(`${servidor.origen}/derechos-de-autor`);
  const textos = await pagina.evaluate(() =>
    [...document.querySelectorAll('.correo dd:last-child')].map((dd) => {
      getSelection().selectAllChildren(dd);
      const elegido = getSelection().toString().replace(/\s+/g, ' ').trim();
      return elegido === dd.innerText.replace(/\s+/g, ' ').trim() && elegido.startsWith('1. Mi nombre completo');
    }),
  );
  comprobar('los dos textos se seleccionan enteros', textos.length === 2 && textos.every(Boolean), textos.join());
  const fuentes = await pagina.evaluate(() => [...document.fonts].filter((f) => f.status === 'loaded').length);
  comprobar('la letra de Carta llegó', fuentes === 2, `${fuentes}`);
  comprobar('la consola no se queja de nada', quejas.length === 0, limpio(quejas.slice(0, 3).join(' | ')));
  await contexto.close();
}

/** Lo que manda uvicorn de verdad: la prueba de la API usa otro transporte. */
async function porLaRed(navegador, servidor) {
  decir('\ne. Las cabeceras y las cookies');
  const contexto = await navegador.newContext();
  const huellas = {};
  for (const origen of [servidor.origen, servidor.origenPanel]) {
    const pagina = await contexto.newPage();
    for (const ruta of PAGINAS) {
      const r = await pagina.goto(origen + ruta);
      const c = r.headers();
      const suya = (huellas[ruta] ??= c.etag);
      const bien = c['cache-control'] === 'no-cache, no-transform' && c['x-robots-tag'] === 'noindex, noarchive' && c.etag === suya && !c['set-cookie'];
      comprobar(`${new URL(origen).hostname}${ruta}: la misma en las dos`, bien, limpio(JSON.stringify(c)));
    }
    await pagina.close();
  }
  comprobar('ninguna deja una cookie', (await contexto.cookies()).length === 0);
  const pagina = await contexto.newPage();
  await pagina.goto(`${servidor.origen}/privacidad`);
  const guardado = await pagina.evaluate(async () => [localStorage.length, sessionStorage.length, (await navigator.serviceWorker.getRegistrations()).length]);
  comprobar('ni nada en el teléfono', guardado.every((n) => n === 0), guardado.join());
  await contexto.close();
}

const servidor = await prepararServidor({ entorno: { LEGAL_PUBLICAR: 'si', ...DATOS_LEGALES_DE_PRUEBA }, workers: 1 });
const navegador = await abrirNavegador();
try {
  await sinHoja(navegador, servidor);
  await conHoja(navegador, servidor);
  await porLaRed(navegador, servidor);
} finally {
  await navegador.close();
  await servidor.detener();
}
const completos = resumirMotor(corridos, PASOS);
decir(fallos.length || !completos ? `\nFALLO — ${fallos.length} de ${corridos}` : `\nTodo bien: ${corridos} pasos.`);
if (fallos.length) process.exitCode = 1;
