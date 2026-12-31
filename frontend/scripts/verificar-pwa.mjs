#!/usr/bin/env node
/**
 * Verificación de la PWA del comensal en un Chromium real (T-2.7). Sale con código ≠ 0 si algo falla.
 *
 * En WebKit (`MOTOR=webkit`, T-4.51) no hay paso de instalabilidad (es de CDP); «sin red» se hace cortando en el frente
 * y avisando a las páginas, porque `setOffline` de Playwright ahí tampoco deja contestar al *service worker*; el menú
 * en falla también lo pone el frente, y el paso h va sin *service worker* para que `page.route` vea el JS de entrada.
 *
 *   npm --prefix frontend run build
 *   node frontend/scripts/verificar-pwa.mjs [--solo-f | --solo-n | --solo-s]
 *
 * Prepara su propio servidor (`comun.mjs`: base nueva, semilla, copia del build y uvicorn con dos workers) y entra como
 * una persona: escanea (ve el menú), el personal le da la entrada y teclea las seis cifras, o abre el QR de la llave.
 * **El código de mesa, las cifras y el secreto de la llave nunca se imprimen.** Marca un platillo agotado en su propia
 * base y reescribe el `sw.js` de su copia del build.
 *
 * Comprueba, contra el servidor real:
 *   a. primera visita (escanear, sin unirse) SIN recargar: el service worker queda activo, controla la página, la copia
 *      del menú queda guardada y la mesa sigue libre; después, al unirse, cargan la bienvenida y el menú, sin que las
 *      cifras salgan en la barra ni en la URL de ninguna petición;
 *   b. sin red, recargar en /m/<código>/menu: carga el armazón, el menú sale de la copia y el aviso lo dice;
 *      `GET /api/v1/p/sesion` no sale de ninguna caché;
 *   c. al volver la red el aviso se va y el menú se vuelve a pedir;
 *   d. ninguna clave de ninguna caché contiene el código de mesa, las cifras ni el secreto de la llave, ni una ruta de
 *      la API que no sea el menú, ni ninguna ruta /m/…;
 *   k. (T-4.34) quien entra con el QR de la llave (`/m/llave#…`) queda como comensal; el secreto sale de la barra antes
 *      de pintar, ni él ni las cifras van en la URL de ninguna petición y sus cachés tampoco los guardan, ni el código;
 *   r. (T-4.144, AC-01.4) ese mismo teléfono, con su pase de verdad: recargar en /m/mesa/menu y abrir /m/mesa en otra
 *      pestaña lo dejan en su mesa, con el nombre del restaurante. El control: sin el pase sí dice que su lugar venció. Y
 *      liberada la mesa dice que se cerró. (T-4.145) Y las pestañas que se quedaron de otro restaurante, con su historial
 *      puesto a mano: aquella carta no se ve nunca, tampoco mientras el servidor no contesta ni al volver atrás y recargar.
 *      El control: si lo guardado dice que aquélla es su mesa, sí se ve; y entonces, en cuanto el servidor contesta, se quita
 *      sin esperar a la de esta mesa y queda «La Ceiba» con lo guardado bien;
 *   e. sin red, `/api/v1/p/menu/no-existe` no devuelve un index.html; con red, ese 404 no queda en la caché, y
 *      `/wp-admin`, `/index` y `/health` llegan al servidor (404 JSON, 200), no al armazón;
 *   f. con la red puesta, un platillo marcado agotado en la base aparece agotado en ≤ 60 s (turno de 25 s del cliente +
 *      30 s del servidor) sin recargar, sin
 *      perder lo escrito en el buscador;
 *   h. (T-2.5) con el JS de entrada respondiendo 503 aparece, pasados ~12 s, la ayuda del arranque con «Volver a intentar»
 *      (que recarga); con la carga normal nunca;
 *   g. `sw.js` se sirve `no-cache`; el manifest tiene nombre, start_url, display, íconos 192/512, maskable y
 *      theme_color; y Chromium no reporta errores de instalabilidad (`Page.getInstallabilityErrors`).
 *   j. (T-4.36) quien sólo escaneó, sin unirse, corta la red y recarga: ve el menú de la copia en /m/<código>, /menu y
 *      /platillo/<id>, y sólo por esa mesa; nada de lo que guarda el teléfono lleva el código. El primer menú va demorado
 *      2.5 s, para que el worker tome la página antes de que llegue: así la copia no puede depender del turno de 25 s.
 *   t. (T-4.104, AC-42.6) con el teclado del teléfono abierto, en «Unirme» se ven enteras las seis casillas y «Entrar a
 *      la mesa», con la frase de error y sin ella, y el botón entra al primer toque aunque el teclado baje antes del
 *      `click`. **Los navegadores de escritorio no tienen teclado de pantalla:** la página sustituye `visualViewport` por
 *      uno de mentira que sube con el foco en un campo de texto y baja, en el acto, al perderlo. Cuánto tapa un iPhone de
 *      verdad, y su barra flotante, no lo dice este paso.
 *   m. (T-4.121, AC-04.3) quien desliza 60, 150 o 250 px mientras el menú se ve en esqueleto sigue a la misma altura
 *      cuando llega, mirando y ya en la mesa; y con el menú puesto la página se sigue anclando (algo que crece arriba no
 *      mueve lo que se ve). En Chromium el dedo va por CDP; en WebKit, que no tiene ese protocolo, se desplaza por programa.
 *   n. (T-4.140, AC-10.1) un toque en «Agregar a mi orden» deja un platillo en la base aunque la conexión se corte después
 *      de que la API contestó: Chromium manda otra vez, solo, ese `POST`. El control le quita la clave y deja dos. Sin
 *      respuesta y sin noticias de la mesa, volver a tocar no agrega otro; dos toques con la red sana sí son dos, y el total
 *      de la base es el que toca. «Quitar» se manda dos veces igual: quita uno y no dice que «ya no está disponible».
 *      WebKit no reenvía un `POST` (ahí el control se salta), pero un `DELETE` sí.
 *   s. (T-4.160, AC-10.3 y AC-11.1) con 2 en la orden, «−» y «+», y la respuesta del segundo perdida: se vuelve a ver 2, que es
 *      lo que hay en la base, aunque la mesa dé lo mismo que la última vez. Con 3 s sin red y «Confirmar» en cuanto vuelve, no
 *      se confirma lo que no se ve: se pinta lo que hay, se dice, y el siguiente toque sí confirma. Desde la hoja de la cuenta,
 *      que no lo enseña, lleva a «Mi orden».
 *   u. (T-4.107) con una hoja abierta, un dedo que arrastra en cualquier parte de ella (fondo, asa, encabezado, lista,
 *      botón, espacio de abajo) no mueve el menú de atrás; al cerrar, el menú está donde estaba y vuelve a moverse. Toques
 *      de verdad por CDP, así que **sólo en Chromium**; Safari lo mide T-4.100 en un iPhone simulado.
 *      Y a 1280 px con la barra de desplazamiento a la vista, abrir una hoja no mueve la página de lado.
 *      Y si la ventana se mueve con un campo de la hoja enfocado (iOS lo hace solo), al cerrar vuelve a donde estaba.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as peticionHttp } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  abrirNavegador, abrirPerfil, decir, esperar as espera, esperarA, irALaMesa, limpio, pedir, PersonalDeGuion, prepararServidor, resumirMotor,
  saltar, SLUG, unirseEnPantalla, WEBKIT,
} from './comun.mjs';

/** Todo lo que ve el navegador pasa por un proxy mínimo delante del servidor (se llena en `main`): permite simular un 503 del menú. */
let ORIGEN = '';
let servidor;
const SOLO_F = process.argv.includes('--solo-f');
const SOLO_N = process.argv.includes('--solo-n');
const SOLO_S = process.argv.includes('--solo-s');

const fallos = [];
let corridos = 0;
/** Cuántos pasos corre este guion, corridos más saltados: si no salen éstos, está en rojo. Quien añade uno, cambia el número. */
const PASOS = 149;
function comprobar(nombre, condicion, detalle = '') {
  corridos += 1;
  if (condicion) decir('  ✓', nombre);
  else {
    decir('  ✗', nombre, detalle ? `— ${detalle}` : '');
    fallos.push(nombre);
  }
}

/** Todas las claves de todas las cachés del origen. */
const clavesDeCache = (pagina) =>
  pagina.evaluate(async () => {
    const salida = [];
    for (const nombre of await caches.keys()) {
      const cache = await caches.open(nombre);
      for (const peticion of await cache.keys()) salida.push({ cache: nombre, url: peticion.url });
    }
    return salida;
  });

const hayServiceWorkerActivo = (pagina) =>
  pagina.evaluate(async () => {
    const registro = await navigator.serviceWorker.getRegistration();
    return Boolean(registro?.active) && registro.active.state === 'activated';
  });

const esElMenu = (url) => /^\/api\/v1\/p\/menu\//.test(url ?? '');
const esElEstado = (url) => url === '/api/v1/p/sesion';
/**
 * `estado.alMandar(peticion)` corta una petición antes de la API (`'antes'`) o su respuesta después de que la API contestó
 * (`'despues'`), como en `frente.mjs`; también puede cambiarle las cabeceras. `page.route` no sirve: contesta por el
 * navegador, que entonces no reenvía nada. `estado.estadoRetenido`, una promesa: el estado de la mesa no sale a la API
 * hasta que se cumpla.
 */
function cortar(corte, req, res) {
  if (corte === 'antes') return void req.socket.destroy();
  const headers = WEBKIT ? { ...req.headers, 'x-forwarded-proto': 'https' } : req.headers;
  const saliente = peticionHttp({ host: '127.0.0.1', port: servidor.puerto, path: req.url, method: req.method, headers }, () => res.destroy());
  saliente.on('error', () => res.destroy());
  req.pipe(saliente);
}
const contestar503 = (res) => {
  res.writeHead(503, { 'content-type': 'application/json', 'retry-after': '7', 'cache-control': 'no-store' });
  res.end('{"error":{"codigo":"SERVICIO_NO_DISPONIBLE","mensaje":"x","detalles":{},"request_id":"proxy"}}');
};

/** En WebKit el proxy es el propio frente con HTTPS: otro puerto delante no sería un origen que la API admita. */
function proxyEnElFrente() {
  const estado = { menu503: false, demoraMenuMs: 0, alMandar: null, estadoRetenido: null };
  servidor.frente.estado.interceptar = (req, res, seguir) => {
    const corte = estado.alMandar?.(req);
    if (corte) {
      cortar(corte, req, res);
      return true;
    }
    if (estado.estadoRetenido && esElEstado(req.url)) {
      void estado.estadoRetenido.then(() => seguir());
      return true;
    }
    if (!esElMenu(req.url)) return false;
    if (estado.menu503) contestar503(res);
    else if (estado.demoraMenuMs) setTimeout(seguir, estado.demoraMenuMs);
    else return false;
    return true;
  };
  return { frente: null, estado, origen: servidor.origen };
}

/** Proxy mínimo delante del servidor: reenvía todo y, cuando se pide, contesta 503 al menú público (un despliegue de Railway). */
function levantarProxy() {
  if (WEBKIT) return proxyEnElFrente();
  const destino = new URL(servidor.origen);
  const estado = { menu503: false, demoraMenuMs: 0, alMandar: null, estadoRetenido: null };
  const frente = createServer((req, res) => {
    const corte = estado.alMandar?.(req);
    if (corte) return cortar(corte, req, res);
    if (estado.menu503 && esElMenu(req.url)) {
      contestar503(res);
      return;
    }
    const reenviar = () => {
      const saliente = peticionHttp({ host: destino.hostname, port: destino.port, path: req.url, method: req.method, headers: req.headers }, (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      });
      saliente.on('error', () => {
        res.writeHead(502);
        res.end();
      });
      req.pipe(saliente);
    };
    if (estado.estadoRetenido && esElEstado(req.url)) void estado.estadoRetenido.then(reenviar);
    else if (estado.demoraMenuMs && esElMenu(req.url)) setTimeout(reenviar, estado.demoraMenuMs);
    else reenviar();
  });
  // Chromium sólo reenvía por una conexión que ya usó: que las del paso n no caduquen mientras nadie las usa.
  frente.keepAliveTimeout = 60_000;
  return new Promise((listo) => frente.listen(0, '127.0.0.1', () => listo({ frente, estado, origen: `http://localhost:${frente.address().port}` })));
}

const contextoNuevo = (navegador, serviceWorkers = 'allow') =>
  navegador.newContext({ reducedMotion: 'reduce', viewport: { width: 390, height: 844 }, locale: 'es-MX', serviceWorkers });

/**
 * Deja sin red (o se la devuelve) a las páginas de `contexto`. En WebKit, `setOffline` corta también lo que el *service
 * worker* contesta de su caché: se corta en el frente y se dispara el evento que la app escucha (`navigator.onLine`
 * sigue en `true`).
 */
async function cortarRed(contexto, cortada) {
  if (!WEBKIT) return contexto.setOffline(cortada);
  servidor.frente.estado.cortado = cortada;
  if (cortada) servidor.frente.cortarLoAbierto();
  await Promise.all(contexto.pages().map((p) => p.evaluate((evento) => void window.dispatchEvent(new Event(evento)), cortada ? 'offline' : 'online')));
}
const menuDeLaCeiba = (pagina) => pagina.getByRole('heading', { name: 'La Ceiba', level: 1 });
const copiaDelMenu = async (pagina) => (await clavesDeCache(pagina)).some((c) => c.url === `${ORIGEN}/api/v1/p/menu/${SLUG}`);
/** ¿Alguna clave de caché lleva alguna de las credenciales (tal cual o codificada)? */
const llevaAlguna = (claves, credenciales) => claves.filter((c) => credenciales.some((v) => c.url.includes(v) || decodeURIComponent(c.url).includes(v))).length;
/** Todo lo que un contexto pide, sin el fragmento (`#…`), que el navegador no manda a ningún servidor. */
function anotarPeticiones(contexto) {
  const urls = [];
  contexto.on('request', (p) => urls.push({ url: p.url().split('#')[0] }));
  return urls;
}

/**
 * El teclado del teléfono, de mentira (corre en la página antes que la app). Sube un momento después de que un campo de
 * texto tome el foco y baja **en el acto** al perderlo: el peor caso, porque ocurre dentro del `mousedown` de un toque.
 */
function tecladoDeMentira({ tapa, desplazada }) {
  const vista = new EventTarget();
  let arriba = false;
  Object.defineProperties(vista, {
    height: { get: () => (arriba ? window.innerHeight - tapa : window.innerHeight) },
    offsetTop: { get: () => (arriba ? desplazada : 0) },
    scale: { get: () => 1 },
  });
  Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => vista });
  const esDeTexto = (e) => e instanceof HTMLTextAreaElement || (e instanceof HTMLInputElement && e.type === 'text');
  const poner = (nuevo) => {
    if (arriba === nuevo) return;
    arriba = nuevo;
    vista.dispatchEvent(new Event('resize'));
  };
  window.__teclado = { bajadoAntesDelClick: null, arriba: () => arriba };
  document.addEventListener('focusin', (e) => void (esDeTexto(e.target) && setTimeout(() => poner(esDeTexto(document.activeElement)), 30)), true);
  document.addEventListener('focusout', (e) => void (esDeTexto(e.target) && poner(false)), true);
  window.addEventListener('click', () => void (window.__teclado.bajadoAntesDelClick = !arriba), true);
}

/**
 * La hoja terminó de entrar y está en su sitio. No basta con que la animación diga `finished`: en la CI, WebKit con la
 * máquina cargada dio por terminada la entrada con la hoja todavía 31 px abajo (nace a 40). Se mira también dónde está.
 */
const hojaQuieta = (pagina) =>
  esperarA(() =>
    pagina.evaluate(() => {
      const enMarcha = document.getAnimations().some((a) => a.playState !== 'finished' && a.effect.getComputedTiming().iterations !== Infinity);
      const enSuSitio = [...document.querySelectorAll('[role="dialog"]')].every((hoja) => {
        const { transform } = getComputedStyle(hoja);
        return transform === 'none' || new DOMMatrix(transform).isIdentity;
      });
      return !enMarcha && enSuSitio;
    }),
  );

/** Las casillas y el botón: ¿enteros dentro de lo que se ve, sin que la hoja ni su contenido los recorten? */
const medirUnirme = (pagina) =>
  pagina.evaluate(() => {
    const vista = window.visualViewport;
    const dialogo = document.querySelector('[role="dialog"]');
    const campo = dialogo.querySelector('input[inputmode="numeric"]');
    const boton = [...dialogo.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Entrar a la mesa');
    const casillas = [...campo.parentElement.querySelectorAll('span[aria-hidden="true"]')];
    // Lo que de verdad se ve: lo visible de la página, recortado por cada caja que desplaza por encima del campo.
    let techo = vista.offsetTop;
    let suelo = vista.offsetTop + vista.height;
    for (let caja = campo.parentElement; caja && caja !== document.body; caja = caja.parentElement) {
      if (getComputedStyle(caja).overflowY === 'visible') continue;
      const r = caja.getBoundingClientRect();
      techo = Math.max(techo, r.top);
      suelo = Math.min(suelo, r.bottom);
    }
    const piezas = [...casillas, boton].map((e) => e.getBoundingClientRect());
    const fuera = piezas.filter((r) => r.top < techo - 0.5 || r.bottom > suelo + 0.5).length;
    const b = boton.getBoundingClientRect();
    return {
      casillas: casillas.length,
      fuera,
      abierto: window.__teclado.arriba(),
      conFoco: document.activeElement === campo,
      sobreElTeclado: dialogo.getBoundingClientRect().bottom <= vista.offsetTop + vista.height + 0.5,
      centro: { x: b.x + b.width / 2, y: b.y + b.height / 2 },
      detalle: `visible ${Math.round(techo)}–${Math.round(suelo)}, casillas ${Math.round(piezas[0].top)}–${Math.round(piezas[0].bottom)}, botón ${Math.round(b.top)}–${Math.round(b.bottom)}, hoja hasta ${Math.round(dialogo.getBoundingClientRect().bottom)} de ${Math.round(vista.offsetTop + vista.height)}, teclado ${window.__teclado.arriba() ? 'arriba' : 'abajo'}`,
    };
  });

/**
 * m. Abre `ruta` con el menú retenido, desliza `dedo` px sobre el esqueleto, suelta el menú y dice dónde estaba la página
 * antes y dónde quedó. `barra` es el botón de la barra de abajo: con él a la vista ya está puesto lo que hay bajo el
 * esqueleto, que es lo que la página seguía.
 */
async function deslizarSobreElEsqueleto(contexto, { ruta, barra, dedo }) {
  const p = await contexto.newPage();
  let soltar;
  const compuerta = new Promise((sigue) => {
    soltar = sigue;
  });
  await p.route(/\/api\/v1\/p\/menu\//, async (r) => {
    await compuerta;
    await r.continue().catch(() => {});
  });
  await p.goto(`${ORIGEN}${ruta}`, { waitUntil: 'load' });
  const esqueleto = p.getByText('Preparando el menú…', { exact: true });
  await esqueleto.waitFor({ state: 'attached', timeout: 20_000 });
  await p.getByRole('button', { name: barra }).waitFor({ timeout: 20_000 });
  await espera(400);
  const donde = () => p.evaluate(() => ({ y: Math.round(window.scrollY), alto: document.documentElement.scrollHeight }));
  if (WEBKIT) await p.evaluate((top) => window.scrollBy({ top, behavior: 'instant' }), dedo);
  else {
    const cdp = await contexto.newCDPSession(p);
    const { width, height } = p.viewportSize();
    const y = height - 100;
    const toque = (type, hasta) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: hasta === null ? [] : [{ x: width / 2, y: hasta }] });
    await toque('touchStart', y);
    for (let i = 1; i <= 8; i++) {
      await toque('touchMove', y - (dedo * i) / 8);
      await espera(16);
    }
    // Quieto antes de levantarse: sin inercia, lo que se mida después no es del dedo.
    await espera(100);
    await toque('touchMove', y - dedo);
    await toque('touchEnd', null);
  }
  await espera(500);
  const antes = await donde();
  const seguiaElEsqueleto = await esqueleto.isVisible();
  soltar();
  await p.getByRole('button', { name: 'Filtros', exact: true }).waitFor({ timeout: 20_000 });
  await espera(900);
  const despues = await donde();
  return {
    pagina: p,
    // El dedo la movió, todavía sobre el esqueleto; el menú llegó (la página creció mucho) y no se movió.
    quieta: seguiaElEsqueleto && antes.y > 0 && despues.alto > antes.alto + 1000 && Math.abs(despues.y - antes.y) <= 1,
    detalle: `esqueleto ${seguiaElEsqueleto ? 'a la vista' : 'fuera'}, estaba en ${antes.y} de ${antes.alto}, quedó en ${despues.y} de ${despues.alto}`,
  };
}

/**
 * m. Con el menú puesto y desplazado, crece un bloque arriba: dónde quedó, en la pantalla, el platillo que se miraba.
 * El alto de la página se cuenta y no se exige: al desplazarse, WebKit mide otra categoría de abajo y puede encoger.
 */
const crecerArriba = (pagina) =>
  pagina.evaluate(async () => {
    const cuadros = () => new Promise((sigue) => requestAnimationFrame(() => requestAnimationFrame(sigue)));
    const bloque = document.createElement('div');
    document.querySelector('main').prepend(bloque);
    window.scrollTo({ top: 1200, behavior: 'instant' });
    // Las categorías se miden al entrar en la ventana: se espera a que la página deje de cambiar de alto.
    for (let alto = 0; alto !== document.documentElement.scrollHeight; ) {
      alto = document.documentElement.scrollHeight;
      await new Promise((sigue) => setTimeout(sigue, 200));
    }
    const mirado = [...document.querySelectorAll('section[id^="categoria-"] h3')].find((h) => h.getBoundingClientRect().top > 100);
    const antes = { top: mirado.getBoundingClientRect().top, y: window.scrollY, alto: document.documentElement.scrollHeight };
    bloque.style.height = '200px';
    await cuadros();
    const despues = { top: mirado.getBoundingClientRect().top, y: window.scrollY, alto: document.documentElement.scrollHeight };
    return { antes, despues, enVista: antes.top < window.innerHeight };
  });

/** g. Lo que Chromium dice que impide instalar la app (CDP, con un perfil de verdad). */
async function instalabilidad() {
  const perfil = mkdtempSync(join(tmpdir(), 'pwa-perfil-'));
  const persistente = await abrirPerfil(perfil, { viewport: { width: 390, height: 844 } });
  try {
    const p = persistente.pages()[0] ?? (await persistente.newPage());
    await p.goto(`${ORIGEN}/`, { waitUntil: 'load' });
    await esperarA(() => hayServiceWorkerActivo(p));
    const cdp = await persistente.newCDPSession(p);
    await cdp.send('Page.enable');
    await espera(1500);
    const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
    comprobar('Page.getInstallabilityErrors está vacío', installabilityErrors.length === 0, JSON.stringify(installabilityErrors));
  } finally {
    await persistente.close();
    rmSync(perfil, { recursive: true, force: true });
  }
}

async function main() {
  servidor = await prepararServidor();
  const personal = await PersonalDeGuion.entrar(servidor);
  const proxy = await levantarProxy();
  ORIGEN = proxy.origen;
  const [mesaUno, mesaDos, mesaTres] = servidor.mesas();
  const codigo = mesaUno.codigo;
  const rutaMenu = `/m/${codigo}/menu`;
  const navegador = await abrirNavegador();
  const comensalesDe = (mesa) =>
    Number(servidor.sql(`select count(*) from miembro_sesion ms join sesion_grupal s on s.id = ms.sesion_id join mesa m on m.id = s.mesa_id join restaurante r on r.id = m.restaurante_id where r.slug = '${SLUG}' and m.numero = ${mesa.numero}`));

  try {
  const pasoF = async () => {
    // ── u. detrás de una hoja el menú no se mueve (T-4.107) ──────────────────
    decir('u. con una hoja abierta, un dedo en cualquier parte de ella no mueve el menú de atrás');
    {
      // Dos teléfonos: uno donde la hoja de filtros se desplaza y otro donde cabe entera (ahí nada más detiene el dedo).
      const tamanos = [
        { nombre: '375×548', viewport: { width: 375, height: 548 } },
        { nombre: '412×915', viewport: { width: 412, height: 915 } },
      ];
      const sitios = ['el fondo oscuro', 'el asa', 'el encabezado', 'la lista', 'un botón', 'el espacio de abajo'];
      const nombres = (t) => [
        `${t.nombre}: sin hoja el dedo mueve el menú`,
        ...sitios.map((sitio) => `${t.nombre}: desde ${sitio} el menú no se mueve`),
        `${t.nombre}: al cerrar, el menú está donde estaba`,
        `${t.nombre}: y vuelve a moverse con el dedo`,
      ];
      for (const t of tamanos) {
        if (WEBKIT) {
          for (const paso of nombres(t)) saltar(`u. ${paso}`, 'arrastrar con el dedo sólo se puede por el protocolo de depuración de Chromium (CDP); en Safari lo mide T-4.100 en un iPhone simulado');
          continue;
        }
        const contexto = await navegador.newContext({ reducedMotion: 'reduce', viewport: t.viewport, isMobile: true, hasTouch: true, locale: 'es-MX', serviceWorkers: 'block' });
        try {
          const p = await contexto.newPage();
          await p.goto(`${ORIGEN}/m/${codigo}`, { waitUntil: 'load' });
          await p.getByRole('button', { name: 'Filtros', exact: true }).waitFor({ timeout: 20_000 });
          const cdp = await contexto.newCDPSession(p);
          const arriba = () => p.evaluate(() => Math.round(window.scrollY));
          const arrastrar = async (x, y, cuanto) => {
            const dedo = (type, hasta) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: hasta === null ? [] : [{ x, y: hasta }] });
            await dedo('touchStart', y);
            for (let i = 1; i <= 8; i++) {
              await dedo('touchMove', y + (cuanto * i) / 8);
              await espera(16);
            }
            // Quieto antes de levantarse: sin inercia, lo que mida el siguiente gesto es sólo suyo.
            await espera(100);
            await dedo('touchMove', y + cuanto);
            await dedo('touchEnd', null);
            await espera(400);
          };
          const si = nombres(t);
          await p.evaluate(() => window.scrollTo({ top: 400, behavior: 'instant' }));
          await arrastrar(t.viewport.width / 2, t.viewport.height - 100, -150);
          comprobar(si[0], (await arriba()) > 450, `scrollY ${await arriba()}`);
          // Bajada, pero con «Filtros» a la vista: si el clic tuviera que desplazar la página, no se sabría dónde estaba.
          const filtros = p.getByRole('button', { name: 'Filtros', exact: true });
          await p.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
          const alto = (await filtros.boundingBox()).y;
          await p.evaluate((top) => window.scrollTo({ top, behavior: 'instant' }), Math.max(0, Math.round(alto - 40)));
          await filtros.click();
          const hoja = p.getByRole('dialog');
          await hojaQuieta(p);
          const puesto = await arriba();
          const caja = await hoja.boundingBox();
          const lista = await hoja.evaluate((e) => e.lastElementChild.getBoundingClientRect().toJSON());
          const boton = await hoja.getByRole('button', { name: /^Ver \d+ platillos?$/ }).boundingBox();
          const medio = caja.x + caja.width / 2;
          const puntos = [
            [medio, caja.y / 2],
            [medio, caja.y + 10],
            [caja.x + 60, caja.y + 40],
            [medio, lista.top + lista.height / 2],
            [medio, boton.y + boton.height / 2],
            [medio, caja.y + caja.height - 10],
          ];
          for (const [i, [x, y]] of puntos.entries()) {
            const movido = [];
            for (const cuanto of [-150, 150]) {
              const antes = await arriba();
              await arrastrar(x, y, cuanto);
              movido.push((await arriba()) - antes);
              await p.evaluate((top) => window.scrollTo({ top, behavior: 'instant' }), puesto);
            }
            comprobar(si[1 + i], movido.every((n) => n === 0), `el menú se movió ${movido.join(' y ')}`);
          }
          let n = 1 + sitios.length;
          await p.keyboard.press('Escape');
          await hoja.waitFor({ state: 'hidden' });
          comprobar(si[n++], (await arriba()) === puesto, `scrollY ${await arriba()}, era ${puesto}`);
          await arrastrar(t.viewport.width / 2, t.viewport.height - 100, -150);
          comprobar(si[n], (await arriba()) > puesto + 50, `scrollY ${await arriba()}, era ${puesto}`);
        } finally {
          await contexto.close();
        }
      }
    }

    // iOS desplaza la ventana para enseñar el campo que se enfoca, aunque la página esté detenida, y no la regresa. Aquí no
    // hay quien lo haga solo: se mueve por programa, que es lo mismo que le llega a la hoja.
    {
      const nombre = 'si la ventana se mueve mientras se escribe en una hoja (como en iOS), al cerrarla el menú vuelve a donde estaba';
      const contexto = await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: 375, height: 548 }, hasTouch: true, locale: 'es-MX', serviceWorkers: 'block' });
      try {
        const p = await contexto.newPage();
        await p.goto(`${ORIGEN}/m/${codigo}`, { waitUntil: 'load' });
        const unirme = p.getByRole('button', { name: /^Unirme a la mesa \d+$/ });
        // «Unirme» ya se ve con el esqueleto: sin esperar al menú, la página se baja antes de que exista y al llegar se mueve sola.
        await p.getByRole('button', { name: 'Filtros', exact: true }).waitFor({ timeout: 20_000 });
        await unirme.waitFor({ timeout: 20_000 });
        await p.evaluate(() => window.scrollTo({ top: 300, behavior: 'instant' }));
        await unirme.click();
        const hoja = p.getByRole('dialog');
        await hojaQuieta(p);
        const arriba = () => p.evaluate(() => Math.round(window.scrollY));
        const puesto = await arriba();
        await hoja.getByLabel('Las seis cifras de la entrada').focus();
        await p.evaluate(() => window.scrollBy({ top: 200, behavior: 'instant' }));
        const movido = await arriba();
        await p.keyboard.press('Escape');
        await hoja.waitFor({ state: 'hidden' });
        const alCerrar = await arriba();
        comprobar(`u. ${nombre}`, puesto > 0 && movido > puesto && alCerrar === puesto, `estaba en ${puesto}, se movió a ${movido}, quedó en ${alCerrar}`);
      } finally {
        await contexto.close();
      }
    }

    // La barra de una computadora (Windows) ocupa sitio: esconderla al abrir una hoja no puede mover la página.
    {
      const nombre = '1280 px con la barra a la vista: abrir y cerrar una hoja no mueve la página ni un instante, el fondo la cubre entera y el foco vuelve';
      if (WEBKIT) saltar(`u. ${nombre}`, 'el Chromium de estos guiones es el único que se puede arrancar con las barras a la vista (`--hide-scrollbars`)');
      else {
        const conBarra = await abrirNavegador({ ignoreDefaultArgs: ['--hide-scrollbars'] });
        try {
          const contexto = await conBarra.newContext({ reducedMotion: 'reduce', viewport: { width: 1280, height: 720 }, locale: 'es-MX', serviceWorkers: 'block' });
          const p = await contexto.newPage();
          await p.goto(`${ORIGEN}/m/${codigo}`, { waitUntil: 'load' });
          const filtros = p.getByRole('button', { name: 'Filtros', exact: true });
          await filtros.waitFor({ timeout: 20_000 });
          const barra = await p.evaluate(() => window.innerWidth - document.documentElement.clientWidth);
          // Dónde está «Filtros» desde el toque, sin saltarse un instante: con movimiento reducido el hueco de la barra
          // tardaba 1 ms en salir y se pintaba un cuadro corrido de lado. Mirar sólo al final lo veía una vez de cada varias.
          const recorrido = (que) =>
            filtros.evaluate(async (boton, que) => {
              const sitios = [boton.getBoundingClientRect().x];
              const anotar = () => {
                const { x } = boton.getBoundingClientRect();
                if (x !== sitios.at(-1)) sitios.push(x);
              };
              if (que === 'abrir') {
                boton.focus(); // un `click()` no enfoca, y la hoja devuelve el foco a lo que lo tenía
                boton.click();
              } else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
              for (let i = 0; i < 40; i++) {
                await new Promise((sigue) => setTimeout(sigue, 0));
                anotar();
              }
              await new Promise((sigue) => requestAnimationFrame(() => requestAnimationFrame(sigue)));
              anotar();
              return sitios;
            }, que);
          const alAbrir = await recorrido('abrir');
          await p.getByRole('dialog').waitFor();
          const fondo = (await p.getByTestId('fondo-hoja').boundingBox()).width;
          const alCerrar = await recorrido('cerrar');
          const cerro = (await p.getByRole('dialog').count()) === 0;
          // La página se suelta antes de devolver el foco: a algo `inert` no se le puede dar y caería en `body`.
          const conFoco = await filtros.evaluate((boton) => document.activeElement === boton);
          comprobar(nombre, barra > 0 && alAbrir.length === 1 && alCerrar.length === 1 && cerro && conFoco && fondo === 1280, `barra ${barra}, x al abrir ${alAbrir.join(' → ')}, al cerrar ${alCerrar.join(' → ')}, cerró ${cerro}, el foco volvió ${conFoco}, fondo ${fondo}`);
        } finally {
          await conBarra.close();
        }
      }
    }

    // ── f. un platillo agotado se ve en ≤ 60 s ──────────────────────────────
    decir('f. un platillo agotado se ve en ≤ 60 s, sin recargar');
    // Se elige un platillo disponible y se busca por su nombre completo: ningún otro platillo (agotado o no) casa con esa búsqueda.
    const elegido = servidor.sql(`select p.id || '|' || p.nombre from platillo p join restaurante r on r.id = p.restaurante_id where r.slug = '${SLUG}' and p.disponible and p.activo order by p.nombre limit 1 offset 3`).split('|');
    const platilloAgotado = { id: elegido[0], nombre: elegido.slice(1).join('|') };
    const ctx2 = await contextoNuevo(navegador);
    const p2 = await ctx2.newPage();
    await p2.clock.install();
    await p2.goto(`${ORIGEN}/m/${mesaTres.codigo}/menu`, { waitUntil: 'load' });
    await unirseEnPantalla(p2, (await personal.darEntrada(mesaTres.numero)).cifras);
    await menuDeLaCeiba(p2).waitFor({ timeout: 20000 });
    // El nombre del restaurante ya se veía antes de unirse: «Mi mesa» sólo existe ya sentado, y la hoja de unirse deja
    // `#app` inerte hasta un instante después de desaparecer (lo escrito ahí se pierde sin ningún error). T-4.74.
    await p2.getByRole('button', { name: 'Mi mesa', exact: true }).waitFor({ timeout: 20000 });
    await p2.locator('#app:not([inert])').waitFor({ timeout: 10000 });
    await p2.evaluate(() => {
      window.__sinRecarga = true;
    });
    const buscador = p2.getByRole('searchbox', { name: 'Buscar en el menú' });
    const consulta = platilloAgotado.nombre;
    await buscador.fill(consulta);
    const estadoDelPlatillo = p2.locator(`[data-platillo="${platilloAgotado.id}"] [data-agotado]`);
    await estadoDelPlatillo.first().waitFor({ timeout: 10000 });
    // Si la búsqueda no está, el fallo dice si no llegó a escribirse o si algo la borró después.
    const escrito = `en el campo: «${await buscador.inputValue()}»`;
    comprobar('antes, ESA tarjeta no está agotada', (await estadoDelPlatillo.first().getAttribute('data-agotado')) === 'no');
    comprobar('antes, ninguna otra tarjeta visible dice «Agotado hoy»', (await p2.getByText('Agotado hoy').count()) === 0, escrito);
    servidor.sql(`update platillo set disponible = false where id = '${platilloAgotado.id}'`);
    // El servidor guarda el menú 30 s en memoria (y esta escritura directa no lo invalida, a diferencia de una del
    // operador): se espera ese plazo real antes de adelantar el reloj de la página al siguiente turno de 25 s.
    decir('  · esperando 32 s reales (caché en proceso del servidor)…');
    await espera(32000);
    const inicio = Date.now();
    // Sólo lo justo para cruzar el turno de 25 s; después se espera en tiempo real (no se sigue adelantando el reloj: vencería
    // el plazo de la petición antes de que llegue la respuesta).
    await p2.clock.runFor(25500);
    const visto = await esperarA(async () => (await estadoDelPlatillo.first().getAttribute('data-agotado')) === 'si', { plazo: 10000 });
    decir(`  · agotado visible ${Date.now() - inicio} ms reales después de cruzar el turno`);
    comprobar('ESA tarjeta pasa a agotada tras un turno de 25 s del reloj de la página (peor caso del servidor: 30 s de copia + 25 s = 55 s)', visto, `${Date.now() - inicio} ms reales`);
    comprobar('sin recargar la página', await p2.evaluate(() => window.__sinRecarga === true));
    comprobar('la búsqueda escrita se conserva', (await buscador.inputValue()) === consulta, `al escribir había ${escrito}`);
    await ctx2.close();
  };

  // ── n. un toque agrega un platillo, no dos (T-4.140) ─────────────────────
  const pasoN = async () => {
    decir('n. un toque en «Agregar a mi orden» agrega uno, aunque se pierda la respuesta');
    const esAgregar = (p) => p.method === 'POST' && p.url === '/api/v1/p/orden/items';
    const mesa = servidor.mesas()[3];
    const enLaBase = () =>
      Number(servidor.sql(`select count(*) from item_orden i join orden_personal o on o.id = i.orden_id join sesion_grupal s on s.id = o.sesion_id join mesa m on m.id = s.mesa_id join restaurante r on r.id = m.restaurante_id where r.slug = '${SLUG}' and m.numero = ${mesa.numero}`));
    const contexto = await contextoNuevo(navegador);
    try {
      const p = await contexto.newPage();
      await p.goto(`${ORIGEN}/m/${mesa.codigo}`, { waitUntil: 'load' });
      await unirseEnPantalla(p, (await personal.darEntrada(mesa.numero)).cifras);
      await p.getByRole('button', { name: /^Ver Guacamole de la casa/ }).first().click();
      const boton = p.getByRole('button', { name: /^Agregar a mi orden/ });
      const agregado = p.getByText('Agregado a tu orden', { exact: true });
      const aviso = p.getByRole('alert').first();
      /** Un toque: cuántos platillos más quedaron, con qué claves salieron sus peticiones y si la pantalla dice que se agregó. */
      const tocar = async (cortes, { sinMesa = false, sinClave = false } = {}) => {
        const claves = [];
        proxy.estado.alMandar = (r) => {
          if (sinMesa && r.url.startsWith('/api/v1/p/sesion')) return 'antes';
          if (!esAgregar(r)) return undefined;
          if (sinClave) delete r.headers['idempotency-key'];
          claves.push(r.headers['idempotency-key']);
          return claves.length <= cortes ? 'despues' : undefined;
        };
        const antes = enLaBase();
        await boton.click();
        // Terminó cuando el botón se vuelve a dejar tocar. Lo dice en ese mismo pintado; la mesa puede quitar el aviso enseguida.
        const termino = await esperarA(async () => claves.length > 0 && (await boton.isEnabled()), { plazo: 20_000 });
        const dijo = !termino ? 'nada' : (await agregado.isVisible()) ? 'agregado' : 'fallo';
        return { nuevos: enLaBase() - antes, claves, dijo };
      };
      const deUna = ({ claves }) => new Set(claves).size === 1 && Boolean(claves[0]);
      const detalle = (r) => `${r.nuevos} en la base, ${r.claves.length} peticiones con ${new Set(r.claves).size} clave(s), «${r.dijo}»`;

      const control = 'control: sin la clave, un toque y un corte dejan dos: el navegador reenvía el que se cortó';
      if (WEBKIT) saltar(`n. ${control}`, 'este motor no reenvía un POST cuya conexión se cae');
      else {
        const r = await tocar(1, { sinClave: true });
        comprobar(control, r.nuevos === 2 && r.claves.length === 2, detalle(r));
        await agregado.waitFor({ state: 'hidden', timeout: 10_000 });
      }

      let r = await tocar(1);
      const reenvio = WEBKIT ? r.claves.length === 1 && r.dijo === 'fallo' : r.claves.length === 2 && r.dijo === 'agregado';
      // @ac AC-10.1
      comprobar('un toque y un corte después de que la API contestó dejan un guacamole en la base', r.nuevos === 1 && deUna(r) && reenvio, detalle(r));
      await agregado.waitFor({ state: 'hidden', timeout: 10_000 });
      await aviso.waitFor({ state: 'hidden', timeout: 10_000 }); // la mesa ya enseñó el que quedó sin respuesta

      // Sin una sola respuesta y sin noticias de la mesa: el teléfono dice que no pudo, y la persona vuelve a tocar.
      const perdido = await tocar(Infinity, { sinMesa: true });
      const seVe = await aviso.isVisible();
      comprobar('con todas las respuestas cortadas, un toque deja uno, y la pantalla dice que no pudo', perdido.nuevos === 1 && deUna(perdido) && perdido.dijo === 'fallo' && seVe, detalle(perdido));
      r = await tocar(0, { sinMesa: true });
      // @ac AC-10.1
      comprobar('volver a tocar no agrega otro: sale con la misma clave', r.nuevos === 0 && r.claves[0] === perdido.claves[0] && r.dijo === 'agregado', detalle(r));
      await agregado.waitFor({ state: 'hidden', timeout: 10_000 });

      const dos = [await tocar(0)];
      await agregado.waitFor({ state: 'hidden', timeout: 10_000 });
      dos.push(await tocar(0));
      // @ac AC-10.1
      comprobar('dos toques con la red sana son dos', dos.every((d) => d.nuevos === 1 && d.claves.length === 1) && dos[0].claves[0] !== dos[1].claves[0], dos.map(detalle).join('; '));

      // Uno de más que llegue cuando el toque ya terminó entra en el «antes» del siguiente: sólo lo ve el total.
      await agregado.waitFor({ state: 'hidden', timeout: 10_000 });
      const esperados = (WEBKIT ? 0 : 2) + 1 + 1 + 0 + 2;
      const total = enLaBase();
      // @ac AC-10.1
      comprobar('al final hay en la base los que tocaban, ni uno más', total === esperados, `${total} de ${esperados}`);

      // «Quitar» también se manda dos veces, en los dos motores: la segunda copia recibe un 404, y el platillo sí se quitó.
      let borrados = 0;
      proxy.estado.alMandar = (r) => (r.method === 'DELETE' && r.url.startsWith('/api/v1/p/orden/items/') && ++borrados === 1 ? 'despues' : undefined);
      await p.getByRole('button', { name: 'Ver mi orden' }).click();
      const hoja = p.getByRole('dialog');
      const quitar = hoja.getByRole('button', { name: 'Quitar', exact: true });
      const habia = await quitar.count();
      const termino = new Promise((listo) => {
        for (const fin of ['requestfinished', 'requestfailed']) p.on(fin, (x) => x.method() === 'DELETE' && listo(true));
        setTimeout(() => listo(false), 20_000).unref();
      });
      await quitar.first().click();
      // La fila se va de la hoja al tocar; lo que dice la pantalla, con la respuesta. Un rato para que la pinte.
      const quitado = (await termino) && (await espera(700), await esperarA(async () => (await quitar.count()) === habia - 1, { plazo: 10_000 }));
      const dice = (await hoja.getByRole('alert').allInnerTexts()).join(' ');
      // @ac AC-10.2
      comprobar('quitar uno con la respuesta cortada quita uno, y la pantalla no dice que «ya no está disponible»', quitado && borrados === 2 && enLaBase() === total - 1 && !/disponible/.test(dice), `${habia} → ${await quitar.count()} en la hoja, ${total - enLaBase()} menos en la base, ${borrados} peticiones, «${dice}»`);
    } finally {
      proxy.estado.alMandar = null;
      await contexto.close();
    }
  };

  // ── s. la cantidad que se ve es la que se confirma (T-4.160) ──────────────
  const pasoS = async () => {
    decir('s. «−» y «+» sin la respuesta del segundo: se ve y se confirma lo que hay en la base');
    const mesa = servidor.mesas()[7];
    const enLaBase = () =>
      servidor.sql(`select coalesce(string_agg(i.cantidad || ':' || o.estado, ','), 'nada') from item_orden i join orden_personal o on o.id = i.orden_id join sesion_grupal s on s.id = o.sesion_id join mesa m on m.id = s.mesa_id join restaurante r on r.id = m.restaurante_id where r.slug = '${SLUG}' and m.numero = ${mesa.numero}`).trim();
    const contexto = await contextoNuevo(navegador);
    try {
      const p = await contexto.newPage();
      await p.goto(`${ORIGEN}/m/${mesa.codigo}`, { waitUntil: 'load' });
      await unirseEnPantalla(p, (await personal.darEntrada(mesa.numero)).cifras);
      await p.getByRole('button', { name: /^Ver Guacamole de la casa/ }).first().click();
      await p.getByRole('button', { name: /^Agregar a mi orden/ }).click();
      await p.getByRole('button', { name: 'Ver mi orden' }).click();
      const hoja = p.getByRole('dialog');
      const boton = (nombre) => hoja.getByRole('button', { name: nombre });
      const seVe = async () => /\d+/.exec(await hoja.getByRole('group', { name: /^Cantidad de/ }).innerText())?.[0];
      await boton(/^Agregar uno de/).click();
      await esperarA(async () => enLaBase() === '2:armando' && (await seVe()) === '2');
      await espera(1500); // la mesa ya enseñó el 2: es lo último que el teléfono aplicó de ella

      /** «−» y «+»: el primero sale bien y la respuesta del segundo se pierde, también si el navegador lo reenvía. */
      const idaYVuelta = async (alPerderse = () => undefined) => {
        let cambios = 0;
        const deLaMesa = proxy.estado.alMandar;
        proxy.estado.alMandar = (r) => {
          const corte = deLaMesa?.(r);
          if (corte || r.method !== 'PATCH') return corte;
          if (++cambios === 1) return undefined;
          if (cambios === 2) alPerderse();
          return 'despues';
        };
        await boton(/^Quitar uno de/).click();
        await boton(/^Agregar uno de/).click();
        await hoja.getByRole('alert').filter({ hasText: 'Sin conexión' }).waitFor({ timeout: 20_000 });
        return seVe();
      };

      // La mesa no contesta hasta que ya se perdió la respuesta: el teléfono no pudo enterarse por otro lado.
      let contestar;
      proxy.estado.estadoRetenido = new Promise((listo) => (contestar = listo));
      const perdida = await idaYVuelta();
      comprobar('sin la respuesta del segundo se vuelve al 1, con 2 en la base', perdida === '1' && enLaBase() === '2:armando', `se ve ${perdida}, base ${enLaBase()}`);
      contestar();
      // @ac AC-10.3
      comprobar('en cuanto la mesa contesta se ven los 2 que hay', await esperarA(async () => (await seVe()) === '2', { plazo: 10_000 }), `se ve ${await seVe()}, base ${enLaBase()}`);
      proxy.estado.estadoRetenido = null;
      await espera(1500);

      // Lo mismo, y 3 s sin red desde que se pierde; las lecturas de la mesa, cortadas desde antes por lo mismo que arriba.
      let sinRedHasta = Infinity;
      proxy.estado.alMandar = (r) => (Date.now() < sinRedHasta && (sinRedHasta < Infinity || r.url.startsWith('/api/v1/p/sesion')) ? 'antes' : undefined);
      const antesDeTocar = await idaYVuelta(() => {
        sinRedHasta = Date.now() + 3000;
      });
      await esperarA(() => Date.now() > sinRedHasta + 200);
      const alTocar = await seVe();
      const confirmar = boton('Confirmar mi orden');
      await confirmar.click();
      const dijo = await hoja.getByText('Tu orden no estaba al día. Revísala antes de confirmar.', { exact: true }).waitFor({ timeout: 10_000 }).then(() => true, () => false);
      comprobar('3 s sin red y «Confirmar» en cuanto vuelve: al tocar se veía 1, con 2 en la base', antesDeTocar === '1' && alTocar === '1', `se veía ${antesDeTocar} y ${alTocar}`);
      // @ac AC-11.1
      comprobar('no confirma: enseña los 2 que hay y dice que la orden no estaba al día', dijo && (await seVe()) === '2' && enLaBase() === '2:armando', `aviso ${dijo}, se ve ${await seVe().catch(() => 'nada')}, base ${enLaBase()}`);
      proxy.estado.alMandar = null;
      await espera(700);

      // Otra vez, y ahora por la hoja de la cuenta, que no enseña lo que falta por confirmar: tiene que llevar a donde se ve.
      proxy.estado.alMandar = (r) => (r.url.startsWith('/api/v1/p/sesion') ? 'antes' : undefined);
      await idaYVuelta();
      await boton('Cerrar mi cuenta').click();
      const cuenta = p.getByRole('dialog', { name: 'Cerrar mi cuenta' });
      await cuenta.getByRole('button', { name: 'Cerrar mi cuenta' }).click();
      const pendientes = cuenta.getByRole('button', { name: 'Confirmarlos y cerrar mi cuenta' });
      await pendientes.waitFor({ timeout: 10_000 });
      proxy.estado.alMandar = null;
      await pendientes.click();
      const enMiOrden = await p.getByRole('dialog', { name: 'Mi orden' }).getByText('Tu orden no estaba al día. Revísala antes de confirmar.', { exact: true }).waitFor({ timeout: 10_000 }).then(() => true, () => false);
      // @ac AC-11.1
      comprobar('«Confirmarlos y cerrar» tampoco: lleva a «Mi orden», con los 2 a la vista', enMiOrden && (await seVe()) === '2' && enLaBase() === '2:armando', `aviso ${enMiOrden}, base ${enLaBase()}`);
      await espera(700);
      await confirmar.click({ timeout: 5000 }).catch(() => {});
      // @ac AC-11.1
      comprobar('el siguiente toque confirma los 2 que se ven', await esperarA(() => /^2:(confirmada|enviada)$/.test(enLaBase()), { plazo: 10_000 }), `base ${enLaBase()}`);
    } finally {
      proxy.estado.alMandar = null;
      proxy.estado.estadoRetenido = null;
      await contexto.close();
    }
  };

    if (SOLO_F || SOLO_N || SOLO_S) {
      await (SOLO_F ? pasoF : SOLO_N ? pasoN : pasoS)();
      return;
    }

    // ── g. cabeceras, manifest ───────────────────────────────────────────────
    decir('g. sw.js y manifest');
    // Desde Node: en Chromium por el proxy; con HTTPS delante, derecho a uvicorn.
    const directo = WEBKIT ? { puerto: servidor.puerto } : {};
    const sw = await pedir(`${ORIGEN}/sw.js`, directo);
    comprobar('sw.js responde 200 con JavaScript', sw.estado === 200 && /javascript/.test(sw.cabeceras['content-type'] ?? ''));
    comprobar('sw.js se sirve no-cache (un despliegue que lo cambie o lo vacíe llega en la siguiente visita)', (sw.cabeceras['cache-control'] ?? '') === 'no-cache', sw.cabeceras['cache-control'] ?? '');
    const manifest = (await pedir(`${ORIGEN}/manifest.webmanifest`, directo)).datos ?? {};
    const iconos = manifest.icons ?? [];
    comprobar('manifest: nombre, start_url, display y theme_color', Boolean(manifest.name && manifest.short_name) && manifest.start_url === '/' && manifest.display === 'standalone' && /^#[0-9a-fA-F]{6}$/.test(manifest.theme_color ?? ''));
    comprobar('manifest: íconos 192 y 512', ['192x192', '512x512'].every((t) => iconos.some((i) => i.sizes === t && i.type === 'image/png' && (i.purpose ?? 'any').includes('any'))));
    comprobar('manifest: un ícono maskable', iconos.some((i) => (i.purpose ?? '').includes('maskable')));

    // ── a. primera visita: escanear enseña el menú sin unirse (AC-42.1) ────────
    decir('a. primera visita (escanear, sin unirse)');
    const contexto = await contextoNuevo(navegador);
    const peticiones = anotarPeticiones(contexto);
    const pagina = await contexto.newPage();
    const menuPedidos = [];
    pagina.on('request', (p) => {
      if (/\/api\/v1\/p\/menu\//.test(p.url())) menuPedidos.push(Date.now());
    });
    await pagina.goto(`${ORIGEN}/m/${codigo}`, { waitUntil: 'load' });
    await menuDeLaCeiba(pagina).waitFor({ timeout: 20000 });
    comprobar('escanear enseña el menú con «Unirme a la mesa»', await pagina.getByRole('button', { name: /^Unirme a la mesa \d+$/ }).isVisible());
    comprobar('el service worker se activa', await esperarA(() => hayServiceWorkerActivo(pagina)));
    // Primera visita SIN recargar: el worker toma la página al activarse (`clients.claim()` sólo actúa en la primera
    // instalación) y el menú se vuelve a pedir una vez para dejar la copia guardada.
    comprobar('en la primera visita, sin recargar, la página queda controlada por el worker', await esperarA(() => pagina.evaluate(() => Boolean(navigator.serviceWorker.controller))));
    comprobar('escanear sin unirse también deja la copia del menú', await esperarA(() => copiaDelMenu(pagina)));
    comprobar('escanear no unió a nadie a la mesa', comensalesDe(mesaUno) === 0, `${comensalesDe(mesaUno)} comensales`);

    const { cifras } = await personal.darEntrada(mesaUno.numero);
    await unirseEnPantalla(pagina, cifras);
    comprobar('al unirse con las cifras, la barra no las lleva', !pagina.url().includes(cifras) && !(await pagina.evaluate(() => location.href)).includes(cifras));
    await irALaMesa(pagina);
    comprobar('con las cifras sí queda un comensal en la mesa', comensalesDe(mesaUno) === 1, `${comensalesDe(mesaUno)} comensales`);
    comprobar('la bienvenida carga', true);
    await pagina.getByRole('button', { name: 'Ver el menú' }).click();
    await menuDeLaCeiba(pagina).waitFor({ timeout: 20000 });
    comprobar('el menú carga', true);
    comprobar('la copia del menú queda guardada', await esperarA(() => copiaDelMenu(pagina)));
    comprobar('ninguna petición lleva las cifras en la URL', peticiones.length > 0 && llevaAlguna(peticiones, [cifras]) === 0, `${llevaAlguna(peticiones, [cifras])} de ${peticiones.length}`);

    // ── b. sin red ───────────────────────────────────────────────────────────
    decir('b. sin red: recargar en el menú');
    // El menú llega con `max-age=30`: si la recarga cayera dentro de esos 30 s, el propio navegador lo serviría de su
    // caché HTTP aun sin red (y con razón no se avisaría de copia). Se espera a que caduque para probar la copia del
    // worker. (Vaciarla por CDP no sirve: una segunda sesión CDP descuadra la emulación de «sin red».)
    // Con el menú a la vista la app lo vuelve a pedir cada 25 s y eso renueva esa caché: se pone la pestaña «en segundo
    // plano» (la app pausa sus lecturas) mientras se espera; la recarga de abajo crea un documento nuevo.
    await pagina.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    decir('  · esperando 31 s reales (el menú trae max-age=30; pestaña en segundo plano)…');
    await espera(31000);

    // ── h. el servidor en falla (503 de un despliegue) ──────────────────────
    decir('h. el menú responde 503');
    proxy.estado.menu503 = true;
    await pagina.reload({ waitUntil: 'load' });
    await pagina.getByRole('heading', { name: 'La Ceiba', level: 1 }).waitFor({ timeout: 20000 });
    comprobar('con copia guardada, un 503 del menú muestra la copia y lo dice', await pagina.getByText(/última copia guardada del menú/).isVisible());
    comprobar('con copia, la página no ve el error del servidor', (await pagina.getByRole('heading', { name: /Algo salió mal/ }).count()) === 0);
    const sinCopia = await contextoNuevo(navegador);
    const pSin = await sinCopia.newPage();
    const respuestasMenu = [];
    pSin.on('response', (r) => {
      if (/\/api\/v1\/p\/menu\//.test(r.url())) respuestasMenu.push({ estado: r.status(), espera: r.headers()['retry-after'] });
    });
    await pSin.goto(`${ORIGEN}${rutaMenu}`, { waitUntil: 'load' });
    await esperarA(async () => respuestasMenu.length > 0);
    comprobar('sin copia, a la página le llega el 503 original con su Retry-After', respuestasMenu[0]?.estado === 503 && respuestasMenu[0]?.espera === '7', JSON.stringify(respuestasMenu));
    comprobar('sin copia no se inventa una copia', (await pSin.getByText(/última copia guardada del menú/).count()) === 0);
    await sinCopia.close();
    proxy.estado.menu503 = false;
    await cortarRed(contexto, true);
    await pagina.reload({ waitUntil: 'load' }).catch((e) => {
      throw new Error(`La recarga sin red no cargó el armazón: ${e.message}`);
    });
    comprobar('el armazón carga sin red', (await pagina.title()) === 'Carta');
    await pagina.getByRole('heading', { name: 'La Ceiba', level: 1 }).waitFor({ timeout: 20000 });
    comprobar('el menú sale de la copia (se ven los platillos)', (await pagina.locator('section[id^="categoria-"] h3').count()) > 5);
    const aviso = pagina.getByText(/última copia guardada del menú/);
    comprobar('el aviso lo dice', await aviso.isVisible());
    comprobar('un solo aviso de conexión', (await pagina.locator('p[role="status"]').filter({ hasText: /conexión|copia/ }).count()) === 1);
    const sesionEnCache = await pagina.evaluate(async () => {
      const r = await caches.match(new Request('/api/v1/p/sesion'));
      let desdeRed = 'sin-respuesta';
      try {
        await fetch('/api/v1/p/sesion');
        desdeRed = 'respondio';
      } catch {
        desdeRed = 'error-de-red';
      }
      return { enCache: Boolean(r), desdeRed };
    });
    comprobar('GET /api/v1/p/sesion no está en ninguna caché', !sesionEnCache.enCache);
    comprobar('GET /api/v1/p/sesion sin red falla (no lo sirve el worker)', sesionEnCache.desdeRed === 'error-de-red', sesionEnCache.desdeRed);

    // ── e. rutas desconocidas ────────────────────────────────────────────────
    decir('e. rutas que no son de la SPA');
    const sinRed = await pagina.evaluate(async () => {
      try {
        const r = await fetch('/api/v1/p/menu/no-existe');
        return { tipo: 'respuesta', estado: r.status, html: (await r.text()).includes('<div id="app">') };
      } catch (e) {
        return { tipo: 'error', nombre: e.name };
      }
    });
    comprobar('/api/v1/p/menu/no-existe sin red no devuelve un index.html', sinRed.tipo === 'error' || sinRed.html === false, JSON.stringify(sinRed));
    const otraCopia = await pagina.evaluate(async () => Boolean(await caches.match(new Request('/api/v1/p/menu/no-existe'))));
    comprobar('un menú que nunca se guardó no tiene copia', !otraCopia);

    // ── c. vuelve la red ─────────────────────────────────────────────────────
    decir('c. vuelve la red');
    const antes = menuPedidos.length;
    await cortarRed(contexto, false);
    comprobar('el aviso de copia se va', await esperarA(async () => !(await aviso.isVisible()), { plazo: 20000 }));
    comprobar('el menú se volvió a pedir', menuPedidos.length > antes, `${menuPedidos.length} peticiones, antes ${antes}`);
    await pagina.getByRole('heading', { name: 'La Ceiba', level: 1 }).waitFor({ timeout: 20000 });
    comprobar('sigue viéndose el menú', await pagina.getByRole('heading', { name: 'La Ceiba', level: 1 }).isVisible());
    comprobar('la mesa vuelve a conocerse (ya hay sesión)', await pagina.getByText(/^Mesa \d+$/).first().isVisible());
    comprobar('sin aviso de conexión', (await pagina.locator('p[role="status"]').filter({ hasText: /conexión|copia/ }).count()) === 0);

    // ── e (con red). un 404 del menú no se guarda; el armazón no tapa rutas del servidor ──
    const inexistente = await pagina.evaluate(async () => (await fetch('/api/v1/p/menu/no-existe')).status);
    await espera(1500); // el worker guarda después de responder
    const guardado = await pagina.evaluate(async () => Boolean(await caches.match(new Request('/api/v1/p/menu/no-existe'))));
    comprobar('con red, un menú que no existe da 404 y no queda en la caché', inexistente === 404 && !guardado, `HTTP ${inexistente}, en caché ${guardado}`);
    const wp = await pagina.evaluate(async () => {
      const r = await fetch('/wp-admin', { headers: { Accept: 'text/html' } });
      return { estado: r.status, json: (r.headers.get('content-type') ?? '').includes('json') };
    });
    comprobar('/wp-admin sigue siendo 404 JSON (fetch)', wp.estado === 404 && wp.json, JSON.stringify(wp));
    const nav = await pagina.goto(`${ORIGEN}/wp-admin`);
    comprobar('/wp-admin navegando (controlada por el worker) sigue siendo 404 JSON, no el armazón', nav?.status() === 404 && (nav.headers()['content-type'] ?? '').includes('json'), String(nav?.status()));
    const indice = await pagina.goto(`${ORIGEN}/index`);
    comprobar('/index navegando es 404 JSON (la precarga no lo contesta con index.html)', indice?.status() === 404 && (indice.headers()['content-type'] ?? '').includes('json'), String(indice?.status()));
    const indiceFetch = await pagina.evaluate(async () => (await fetch('/index')).status);
    comprobar('/index por fetch también es 404', indiceFetch === 404, String(indiceFetch));
    // La navegación es red primero: con red, lo que se ve viene del servidor (cada respuesta trae su `X-Request-ID`),
    // no del `index.html` que quedó precargado el día de la instalación.
    const idsNavegacion = [];
    for (let i = 0; i < 2; i += 1) {
      const r = await pagina.goto(`${ORIGEN}/m/${codigo}`, { waitUntil: 'load' });
      idsNavegacion.push(r?.headers()['x-request-id'] ?? '');
    }
    comprobar('dos navegaciones seguidas a la mesa vienen del servidor (X-Request-ID distintos)', idsNavegacion.every(Boolean) && idsNavegacion[0] !== idsNavegacion[1], idsNavegacion.join(' / '));
    const salud = await pagina.goto(`${ORIGEN}/health`);
    comprobar('/health navegando llega al servidor', salud?.status() === 200 && (salud.headers()['content-type'] ?? '').includes('json'));

    // ── d. claves de caché ───────────────────────────────────────────────────
    decir('d. claves de las cachés');
    await pagina.goto(`${ORIGEN}${rutaMenu}`, { waitUntil: 'load' });
    await pagina.getByRole('heading', { name: 'La Ceiba', level: 1 }).waitFor({ timeout: 20000 });
    const claves = await clavesDeCache(pagina);
    comprobar('hay cachés', claves.length > 10, `${claves.length} entradas`);
    comprobar('ninguna clave contiene el código de mesa', llevaAlguna(claves, [codigo]) === 0);
    comprobar('ninguna clave contiene las cifras de la entrada', llevaAlguna(claves, [cifras]) === 0);
    comprobar('ninguna clave es una ruta /m/…', !claves.some((c) => new URL(c.url).pathname.startsWith('/m/') || new URL(c.url).pathname === '/m'));
    const api = claves.filter((c) => new URL(c.url).pathname.startsWith('/api/')).map((c) => new URL(c.url).pathname);
    comprobar('de la API sólo está el menú público', api.length > 0 && api.every((p) => /^\/api\/v1\/p\/menu\/[^/]+$/.test(p)), api.join(', '));
    comprobar('todas las claves son del propio origen', claves.every((c) => c.url.startsWith(`${ORIGEN}/`)));
    comprobar('el panel del operador y Firebase no se bajaron solos', !claves.some((c) => /Area-(?:admin|personal)|Pantalla[A-Z]|Asistente|index\.esm/.test(c.url)), claves.filter((c) => /Area-|Pantalla|Asistente|index\.esm/.test(c.url)).map((c) => new URL(c.url).pathname).join(', '));
    // ── i. una versión nueva del worker espera: no recarga la pestaña ni toma el control ────────────────
    decir('i. una versión nueva del worker con una pestaña abierta');
    // La copia del build que sirve este servidor: la del repositorio no se toca.
    const swCopia = join(servidor.dist, 'sw.js');
    const swOriginal = readFileSync(swCopia, 'utf8');
    try {
      await pagina.evaluate(() => {
        window.__pestana = true;
      });
      const antes = await pagina.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? null);
      writeFileSync(swCopia, `${swOriginal}\n// versión de prueba ${Date.now()}\n`);
      await pagina.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
      comprobar('el worker nuevo queda esperando', await esperarA(() => pagina.evaluate(async () => Boolean((await navigator.serviceWorker.getRegistration()).waiting))));
      await espera(2500);
      const despues = await pagina.evaluate(async () => ({ pestana: window.__pestana === true, espera: Boolean((await navigator.serviceWorker.getRegistration()).waiting), controlador: navigator.serviceWorker.controller?.scriptURL ?? null }));
      comprobar('sigue esperando (sin skipWaiting) y la pestaña no se recargó sola', despues.pestana && despues.espera && despues.controlador === antes, JSON.stringify(despues));
    } finally {
      writeFileSync(swCopia, swOriginal);
    }
    const pesoPrecarga = await pagina.evaluate(async () => {
      let total = 0;
      let n = 0;
      for (const nombre of await caches.keys()) {
        if (!nombre.startsWith('workbox-precache')) continue;
        const cache = await caches.open(nombre);
        for (const peticion of await cache.keys()) {
          const r = await cache.match(peticion);
          total += (await r.clone().arrayBuffer()).byteLength;
          n += 1;
        }
      }
      return { total, n };
    });
    decir(`  · precarga: ${pesoPrecarga.n} archivos, ${(pesoPrecarga.total / 1024).toFixed(0)} KB sin comprimir`);
    await contexto.close();

    // ── k. el QR de la llave (`/m/llave#secreto`) ───────────────────────────
    decir('k. entrar con el QR de la llave');
    {
      const llave = await personal.darEntrada(mesaDos.numero);
      const conQr = await contextoNuevo(navegador);
      const pedidas = anotarPeticiones(conQr);
      const p = await conQr.newPage();
      await p.goto(`${ORIGEN}${llave.rutaLlave}`, { waitUntil: 'load' });
      const unirme = p.getByRole('button', { name: 'Unirme a la mesa', exact: true });
      await unirme.waitFor({ timeout: 20000 });
      const barra = [p.url(), await p.evaluate(() => location.href)];
      comprobar('con la pantalla pintada, el secreto de la llave ya no está en la barra', barra.every((u) => !u.includes(llave.clave)));
      await unirme.click();
      await p.getByRole('heading', { name: new RegExp(`^Estás en la mesa ${mesaDos.numero}$`) }).waitFor({ timeout: 20000 });
      comprobar('el QR de la llave sienta en la mesa de quien la dio', comensalesDe(mesaDos) === 1, `${comensalesDe(mesaDos)} comensales`);
      comprobar('con la llave, la barra no lleva las cifras', !p.url().includes(llave.cifras) && !(await p.evaluate(() => location.href)).includes(llave.cifras));
      await p.getByRole('button', { name: 'Ver el menú' }).click();
      await menuDeLaCeiba(p).waitFor({ timeout: 20000 });
      // La copia se guarda cuando el worker ya controla la página y la app vuelve a pedir el menú: hasta un turno de 25 s.
      const hayCopia = await esperarA(() => copiaDelMenu(p), { plazo: 30_000 });
      const suyas = await clavesDeCache(p);
      comprobar('con la llave hay cachés y copia del menú', hayCopia && suyas.length > 10, `copia ${hayCopia}, ${suyas.length} entradas`);
      comprobar('ninguna clave contiene el secreto de la llave ni el código de mesa', llevaAlguna(suyas, [llave.clave, mesaDos.codigo, llave.cifras]) === 0, `${suyas.length} entradas`);
      comprobar('con la llave, ninguna petición lleva en la URL las cifras ni el secreto', pedidas.length > 0 && llevaAlguna(pedidas, [llave.cifras, llave.clave]) === 0, `${llevaAlguna(pedidas, [llave.cifras, llave.clave])} de ${pedidas.length}`);

      // ── r. recargar no le quita su lugar a quien entró con el QR (T-4.144) ──
      decir('r. recargar y otra pestaña, con el pase de la llave');
      const seVe = (l) => l.first().waitFor({ timeout: 20000 }).then(() => true, () => false);
      const vencio = (pagina) => pagina.getByRole('heading', { name: 'Tu lugar en la mesa venció' });
      // Se espera lo que toque o la pantalla del lugar vencido: en rojo no se agota el plazo, y se dice cuál salió.
      const sigue = async (pagina, ...esperados) => {
        await seVe(esperados[0].or(vencio(pagina)));
        if (await vencio(pagina).count()) return false;
        for (const l of esperados) if (!(await seVe(l))) return false;
        return true;
      };
      const enSuMenu = async () => {
        await p.reload({ waitUntil: 'load' });
        return (await sigue(p, p.getByRole('button', { name: /^Mi orden/ }), menuDeLaCeiba(p))) && new URL(p.url()).pathname === '/m/mesa/menu';
      };
      comprobar('recargar en /m/mesa/menu lo deja en su mesa', await enSuMenu());
      const otra = await conQr.newPage();
      await otra.goto(`${ORIGEN}/m/mesa`, { waitUntil: 'load' });
      const suMesa = otra.getByRole('heading', { name: `Estás en la mesa ${mesaDos.numero}`, exact: true });
      comprobar('abrir /m/mesa en otra pestaña también, con el nombre del restaurante', await sigue(otra, suMesa, otra.getByText('La Ceiba', { exact: true })));
      // Control: lo mismo sin el pase sí dice que venció; sin esto, los pasos de arriba no probarían que se puede ver.
      const pase = await conQr.cookies();
      await conQr.clearCookies();
      await p.reload({ waitUntil: 'load' });
      comprobar('sin el pase, sí dice que su lugar venció', await seVe(vencio(p)));
      await conQr.addCookies(pase);
      comprobar('con su pase de vuelta, sigue en su mesa', await enSuMenu());

      // Las pestañas de otro restaurante (T-4.145): su carta existe de verdad, con un platillo que lleva cacahuate.
      servidor.sql(`with r as (insert into restaurante (nombre, slug) values ('Otra casa', 'otra-casa') returning id),
        c as (insert into categoria_menu (restaurante_id, nombre) select id, 'De la casa' from r returning id, restaurante_id)
        insert into platillo (restaurante_id, categoria_id, nombre, precio, alergenos) select restaurante_id, id, 'Pozole de Otra casa', 120, '["cacahuate"]' from c`);
      // En otro contexto con el mismo pase, y desde una página sin app: la carta de «La Ceiba» no puede salir de la caché del
      // navegador (30 s), que se saltaría la demora de abajo.
      const deAntes = await contextoNuevo(navegador);
      await deAntes.addCookies(pase);
      const vieja = await deAntes.newPage();
      await vieja.goto(`${ORIGEN}/health`, { waitUntil: 'load' });
      const entradaDeOtra = {
        sesion: {
          id: '00000000-0000-4000-8000-00000000beef', estado: 'activa', mesa: { numero: 903, capacidad: 4 },
          restaurante: { id: '00000000-0000-4000-8000-00000000abcd', nombre: 'Otra casa', slug: 'otra-casa', logo_url: null, tema: 'vino' },
        },
        miembro: { id: '00000000-0000-4000-8000-00000000cafe', alias: 'Antes', color_avatar: '#4F1728', rol: 'miembro' },
      };
      const espejoDeOtra = { miembro: entradaDeOtra.miembro.id, sesion: entradaDeOtra.sesion.id, slug: 'otra-casa' };
      const espejo = () => vieja.evaluate(() => JSON.parse(localStorage.getItem('carta:invitado:v1') ?? 'null'));
      /** Recarga la pestaña con ese historial y ese espejo; el estado de la mesa no contesta hasta llamar a lo que devuelve. */
      const recargarComo = async (usr, guardado) => {
        await vieja.evaluate(([u, g]) => {
          history.replaceState(u && { usr: u, key: 'vieja', idx: 0 }, '', '/m/mesa/menu');
          if (g) localStorage.setItem('carta:invitado:v1', JSON.stringify(g));
          else localStorage.removeItem('carta:invitado:v1');
        }, [usr, guardado]);
        let contestar;
        proxy.estado.estadoRetenido = new Promise((listo) => (contestar = listo));
        await vieja.reload({ waitUntil: 'load' });
        return () => {
          proxy.estado.estadoRetenido = null;
          contestar();
        };
      };
      const deOtra = (pagina) => pagina.getByText(/Otra casa|^Mesa 903$/).count();
      /** Cuántas veces se pinta algo de la otra casa en ese rato: lo mira la propia página en cada cambio, y no se le pasa un parpadeo. */
      const deOtraDurante = (pagina, ms) =>
        pagina.evaluate(
          (plazo) =>
            new Promise((listo) => {
              let veces = 0;
              const mirar = () => (veces += /Otra casa|Mesa 903/.test(document.body.textContent ?? '') ? 1 : 0);
              const observador = new MutationObserver(mirar);
              observador.observe(document.body, { childList: true, subtree: true, characterData: true });
              mirar();
              setTimeout(() => {
                observador.disconnect();
                listo(veces);
              }, plazo);
            }),
          ms,
        );
      // Quién es y en qué sesión, no sólo de qué restaurante: con la dirección buena y la sesión de la otra casa también estaría mal.
      const suEspejo = await p.evaluate(() => JSON.parse(localStorage.getItem('carta:invitado:v1') ?? 'null'));
      const esElSuyo = (g) => Boolean(suEspejo?.miembro && suEspejo.sesion) && suEspejo.slug === SLUG && ['miembro', 'sesion', 'slug'].every((c) => g?.[c] === suEspejo[c]);
      const enLaSuya = async (pagina) =>
        (await sigue(pagina, menuDeLaCeiba(pagina), pagina.getByText(`Mesa ${mesaDos.numero}`, { exact: true }), pagina.getByRole('button', { name: /^Mi orden/ }))) &&
        (await deOtra(pagina)) === 0 && esElSuyo(await espejo());

      // Lo guardado y el historial dicen los dos que aquélla es su mesa (la pestaña de quien estaba allí): ésa sí se pinta. Va
      // primero, con la carta de «La Ceiba» todavía sin pedir en este contexto.
      const contestar = await recargarComo({ entrada: entradaDeOtra }, espejoDeOtra);
      const seVeia = (await seVe(vieja.getByText('Pozole de Otra casa'))) && (await seVe(vieja.getByText('Mesa 903', { exact: true })));
      comprobar('control: si lo guardado dice que aquélla es su mesa, su carta sí se ve', seVeia);
      proxy.estado.demoraMenuMs = 2500;
      contestar();
      const sinCarta = (await seVe(vieja.getByText('Preparando el menú…'))) && (await vieja.getByRole('listitem').count()) === 0;
      comprobar('en cuanto contesta se quita y no vuelve, sin esperar a la carta de esta mesa', sinCarta && (await deOtraDurante(vieja, 1500)) === 0);
      comprobar('y queda la suya, con su mesa y lo guardado', await enLaSuya(vieja));
      proxy.estado.demoraMenuMs = 0;
      comprobar('de aquel día no queda nada en el historial de la pestaña', (await vieja.evaluate(() => history.state?.usr ?? null)) === null);
      // Y la que se abre después de unirse a ésta: lo guardado ya es de ésta y el historial, de aquélla.
      const pregunta = vieja.waitForRequest((r) => new URL(r.url()).pathname === '/api/v1/p/sesion', { timeout: 20000 }).then(() => true, () => false);
      const contestarALaVieja = await recargarComo({ entrada: entradaDeOtra }, suEspejo);
      const pregunto = await pregunta;
      const deOtraVisto = await deOtraDurante(vieja, 1500);
      comprobar('una pestaña vieja de otro restaurante no enseña su carta mientras el servidor no contesta', pregunto && deOtraVisto === 0 && (await vieja.getByRole('listitem').count()) === 0);
      contestarALaVieja();
      comprobar('y al contestar queda la de esta mesa', await enLaSuya(vieja));
      await vieja.evaluate((usr) => {
        history.replaceState({ usr, key: 'a0', idx: 0 }, '', '/m/mesa');
        history.pushState({ usr: null, key: 'a1', idx: 1 }, '', '/m/mesa/menu');
      }, { entrada: entradaDeOtra });
      await vieja.reload({ waitUntil: 'load' });
      const antesDeVolver = await enLaSuya(vieja);
      await vieja.evaluate(() => history.back());
      await vieja.waitForURL(`${ORIGEN}/m/mesa`);
      const siguePuesta = await vieja.evaluate(() => history.state?.usr?.entrada?.sesion?.mesa?.numero === 903);
      await vieja.reload({ waitUntil: 'load' });
      const enSuBienvenida = await sigue(vieja, vieja.getByRole('heading', { name: `Estás en la mesa ${mesaDos.numero}`, exact: true }), vieja.getByText('La Ceiba', { exact: true }));
      comprobar('volver atrás a la entrada de aquel día y recargar, tampoco', antesDeVolver && siguePuesta && enSuBienvenida && (await deOtra(vieja)) === 0);
      const otraVez = async (nombre, usr, guardado) => {
        (await recargarComo(usr, guardado))();
        comprobar(`${nombre} queda en su mesa y su carta`, await enLaSuya(vieja));
      };
      await otraVez('la de «Seguir en la mesa N» de aquel restaurante', { restaurante: { nombre: 'Otra casa', slug: 'otra-casa' } }, espejoDeOtra);
      // La buena, en el mismo teléfono y después de esas dos: lee lo que ellas dejaron guardado.
      const buena = await deAntes.newPage();
      await buena.goto(`${ORIGEN}/m/mesa/menu`, { waitUntil: 'load' });
      comprobar('la pestaña buena, abierta después de esas dos, también', await enLaSuya(buena));
      await buena.close();
      await otraVez('la suya con el espejo de otra sesión', null, espejoDeOtra);
      await otraVez('la suya con el espejo borrado', null, null);
      await deAntes.close();
      await personal.liberar(mesaDos.numero);
      await p.reload({ waitUntil: 'load' });
      const seCerro = await seVe(p.getByRole('heading', { name: 'La mesa se cerró' }));
      comprobar('liberada la mesa dice que se cerró, no que venció', seCerro && (await vencio(p).count()) === 0);
      await conQr.close();
    }

    // ── j. sólo escaneó y se queda sin red (T-4.36, AC-42.1) ─────────────────
    decir('j. quien sólo escaneó recarga sin red');
    const soloMira = await contextoNuevo(navegador);
    const pm = await soloMira.newPage();
    // Menú lento: así el worker toma la página antes de que llegue el primero, que es el caso en que la copia se perdía.
    proxy.estado.demoraMenuMs = 2500;
    await pm.goto(`${ORIGEN}/m/${codigo}`, { waitUntil: 'load' });
    await menuDeLaCeiba(pm).waitFor({ timeout: 20000 });
    // Bien antes del turno de 25 s: la copia sale de la lectura que se repite al tomar la página el worker.
    comprobar('la copia queda guardada sin esperar el turno de 25 s', await esperarA(() => copiaDelMenu(pm), { plazo: 15000 }));
    proxy.estado.demoraMenuMs = 0;
    const platillo = servidor.sql(`select p.id || '|' || p.nombre from platillo p join restaurante r on r.id = p.restaurante_id where r.slug = '${SLUG}' and p.disponible and p.activo order by p.nombre limit 1`).split('|');
    const almacenado = await pm.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
    comprobar('nada de lo que guarda el teléfono lleva el código de la mesa', almacenado.includes('carta:armado:v1') && !almacenado.includes(codigo));
    await cortarRed(soloMira, true);
    const recargar = async (ruta) => {
      await pm.goto(`${ORIGEN}${ruta}`, { waitUntil: 'load' }).catch(() => {});
    };
    const aparece = (l) => l.first().waitFor({ timeout: 15000 }).then(() => true, () => false);
    for (const [nombre, ruta, visible] of [
      ['/m/<código>', `/m/${codigo}`, () => menuDeLaCeiba(pm)],
      ['/m/<código>/menu', `/m/${codigo}/menu`, () => menuDeLaCeiba(pm)],
      ['/m/<código>/platillo/<id>', `/m/${codigo}/platillo/${platillo[0]}`, () => pm.getByRole('heading', { name: platillo.slice(1).join('|') })],
    ]) {
      await recargar(ruta);
      comprobar(`sin red, ${nombre} enseña la copia`, await aparece(visible()));
    }
    await recargar(`/m/${codigo}/menu`);
    comprobar('con su aviso', await aparece(pm.getByText(/última copia guardada del menú|^Sin conexión\./)));
    await recargar(`/m/${mesaDos.codigo}/menu`);
    comprobar('otra mesa, sin red, sigue en «Sin conexión»', await aparece(pm.getByRole('heading', { name: 'Sin conexión' })));
    await soloMira.close();
    if (WEBKIT) servidor.frente.estado.cortado = false;

    // ── instalabilidad ───────────────────────────────────────────────────────
    decir('g. instalabilidad (CDP)');
    if (WEBKIT) saltar('g. Page.getInstallabilityErrors', 'la instalabilidad sólo la informa el protocolo de depuración de Chromium (CDP)');
    else await instalabilidad();

    // ── h. arranque sin JS (T-2.5, A1) ───────────────────────────────────────
    // Si el JS de entrada no llega (aquí: 503) la pantalla no se queda en «Un momento…» para siempre: pasados ~12 s
    // aparece, sólo con CSS, un texto honesto y «Volver a intentar», que recarga. Con la carga normal nunca se ve.
    decir('h. el arranque ofrece ayuda si el JS de entrada no llega (y sólo entonces)');
    {
      const ruta = `${ORIGEN}/m/${'A'.repeat(22)}/menu`; // forma de código válida que no existe: con JS, «mesa inválida»
      // En WebKit sin *service worker*: `page.route` no ve lo que pide una página que él controla.
      const roto = await contextoNuevo(navegador, WEBKIT ? 'block' : 'allow');
      try {
        let entradasDelHtml = 0;
        const p = await roto.newPage();
        await roto.route('**/assets/index-*.js', (r) => r.fulfill({ status: 503, contentType: 'text/plain', body: 'no disponible' }));
        p.on('request', (r) => {
          if (r.isNavigationRequest()) entradasDelHtml += 1;
        });
        await p.goto(ruta, { waitUntil: 'load' });
        const marca = p.locator('.arranque-marca');
        const ayuda = p.locator('.arranque-ayuda');
        const enlace = p.getByRole('link', { name: 'Volver a intentar' });
        await espera(3000);
        comprobar('a los 3 s la ayuda no se ve ni se puede tocar', !(await ayuda.isVisible()) && !(await enlace.isVisible()));
        const antes = await marca.boundingBox();
        // Se espera al texto mismo y se dice cuánto tardó: con 17 s y sin decirlo, WebKit salió en rojo dos veces en la CI y no
        // se supo si el texto llegó tarde o si no llegó.
        const desdeLaCarga = Date.now() - 3000;
        const salio = await esperarA(async () => (await ayuda.innerText()).includes('Está tardando más de lo normal. Revisa tu conexión.'), { plazo: 27_000 });
        const tardo = `${((Date.now() - desdeLaCarga) / 1000).toFixed(1)} s desde la carga`;
        comprobar('pasado el plazo aparece el texto honesto', salio && (await ayuda.isVisible()), `${tardo}; visible: ${await ayuda.isVisible()}`);
        if (salio) decir(`  · la ayuda salió a los ${tardo}`);
        const caja = await enlace.boundingBox();
        comprobar('«Volver a intentar» mide ≥ 44 px de alto', caja !== null && caja.height >= 44, JSON.stringify(caja));
        const despues = await marca.boundingBox();
        comprobar('al aparecer la ayuda la marca no se movió', JSON.stringify(antes) === JSON.stringify(despues), `${JSON.stringify(antes)} → ${JSON.stringify(despues)}`);
        const delAnuncio = await p.evaluate(() => ({ marca: document.querySelector('.arranque-marca')?.getAttribute('aria-hidden'), ayuda: document.querySelector('.arranque-ayuda')?.closest('[aria-hidden="true"]') !== null }));
        comprobar('la marca está oculta a lectores y la ayuda no', delAnuncio.marca === 'true' && delAnuncio.ayuda === false, JSON.stringify(delAnuncio));
        await roto.unroute('**/assets/index-*.js');
        await Promise.all([p.waitForNavigation({ waitUntil: 'load' }), enlace.click()]);
        comprobar('el enlace recarga la página (otra navegación al HTML)', entradasDelHtml >= 2, `navegaciones: ${entradasDelHtml}`);
        await p.getByRole('heading', { name: 'No encontramos esta mesa' }).waitFor({ timeout: 10000 });
        comprobar('con el JS de vuelta la recarga muestra la app y no queda la ayuda', (await p.locator('.arranque-ayuda').count()) === 0);
      } finally {
        await roto.close();
      }
      const normal = await contextoNuevo(navegador);
      try {
        const p = await normal.newPage();
        await p.goto(ruta, { waitUntil: 'load' });
        await p.getByRole('heading', { name: 'No encontramos esta mesa' }).waitFor({ timeout: 10000 });
        await espera(13000);
        comprobar('con la carga normal la ayuda no existe ni a los 13 s', (await p.locator('.arranque-ayuda').count()) === 0 && !(await p.getByRole('link', { name: 'Volver a intentar' }).isVisible().catch(() => false)));
      } finally {
        await normal.close();
      }
    }

    // ── t. el teclado no tapa «Unirme» (T-4.104, AC-42.6) ───────────────────
    decir('t. con el teclado abierto, «Unirme» deja ver las casillas y el botón (visualViewport de mentira: aquí no hay teclado)');
    {
      // `viewport` es la página, `tapa` lo que el teclado y las barras quitan de lo visible y `desplazada` el `offsetTop`.
      // iOS 26 y Android, medidos en simulador (T-4.100); los dos de 375 de ancho son supuestos, el segundo apretado. Uno
      // corre sin movimiento reducido: recolocar y medir se comportan distinto.
      const telefonos = [
        { nombre: '375×667', viewport: { width: 375, height: 667 }, tapa: 310 },
        { nombre: 'iPhone SE apretado', viewport: { width: 375, height: 548 }, tapa: 288 },
        { nombre: 'iPhone 17, iOS 26', viewport: { width: 402, height: 714 }, tapa: 310, movimiento: 'no-preference' },
        { nombre: 'Android', viewport: { width: 412, height: 783 }, tapa: 316, desplazada: 316 },
      ].map((t, i) => ({ movimiento: 'reduce', desplazada: 0, ...t, mesa: servidor.mesas()[4 + i] }));
      for (const t of telefonos) {
        const contexto = await navegador.newContext({ reducedMotion: t.movimiento, viewport: t.viewport, hasTouch: true, locale: 'es-MX', serviceWorkers: 'block' });
        try {
          await contexto.addInitScript(tecladoDeMentira, { tapa: t.tapa, desplazada: t.desplazada });
          const p = await contexto.newPage();
          await p.goto(`${ORIGEN}/m/${t.mesa.codigo}`, { waitUntil: 'load' });
          await p.getByRole('button', { name: /^Unirme a la mesa \d+$/ }).click({ timeout: 20_000 });
          const hoja = p.getByRole('dialog');
          const campo = hoja.getByLabel('Las seis cifras de la entrada');
          const { cifras } = await personal.darEntrada(t.mesa.numero);
          const seVe = async (cuando) => {
            await esperarA(async () => (await medirUnirme(p)).abierto);
            // La hoja entra con un resorte que la mueve hacia arriba: sin movimiento reducido se mide cuando terminó.
            await hojaQuieta(p);
            await espera(100);
            const m = await medirUnirme(p);
            comprobar(`${t.nombre} ${cuando}: seis casillas y «Entrar a la mesa» enteros sobre el teclado`, m.abierto && m.sobreElTeclado && m.casillas === 6 && m.fuera === 0, m.detalle);
            return m;
          };
          await seVe('al abrir');
          // Unas cifras que no son: sale la frase de error y la hoja crece.
          await campo.fill(cifras === '000000' ? '111111' : '000000');
          await hoja.getByRole('button', { name: 'Entrar a la mesa' }).click();
          await hoja.getByRole('alert').waitFor({ timeout: 10_000 });
          await campo.focus();
          await seVe('con la frase de error');
          await campo.pressSequentially(cifras);
          const antes = await seVe('con las seis cifras escritas');
          await p.touchscreen.tap(antes.centro.x, antes.centro.y);
          const entro = await hoja.waitFor({ state: 'hidden', timeout: 10_000 }).then(() => true, () => false);
          const bajo = await p.evaluate(() => window.__teclado.bajadoAntesDelClick);
          comprobar(
            `${t.nombre}: el primer toque entra, con el teclado abierto y aunque baje antes del \`click\``,
            antes.conFoco && bajo === true && entro && comensalesDe(t.mesa) === 1,
            `foco ${antes.conFoco}, teclado abajo antes del click ${bajo}, entró ${entro}, comensales ${comensalesDe(t.mesa)}`,
          );
        } finally {
          await contexto.close();
        }
      }
    }

    // ── m. el menú no salta si alguien desliza mientras carga (T-4.121) ───────
    decir('m. deslizar sobre el esqueleto del menú no salta al llegar el menú');
    {
      const nuevo = (movimiento) =>
        navegador.newContext({ reducedMotion: movimiento, viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true, locale: 'es-MX', serviceWorkers: 'block' });
      for (const movimiento of ['reduce', 'no-preference']) {
        for (const dedo of [60, 150, 250]) {
          const contexto = await nuevo(movimiento);
          try {
            const r = await deslizarSobreElEsqueleto(contexto, { ruta: `/m/${codigo}/menu`, barra: /^Unirme a la mesa \d+$/, dedo });
            // @ac AC-04.3
            comprobar(`mirando, ${dedo} px, movimiento ${movimiento}: la página sigue a la misma altura`, r.quieta, r.detalle);
            if (movimiento === 'reduce' && dedo === 150) {
              const anclado = 'con el menú puesto, algo que crece arriba no mueve lo que se ve';
              if (!(await r.pagina.evaluate(() => CSS.supports('overflow-anchor', 'auto')))) saltar(`m. ${anclado}`, 'este motor no tiene `overflow-anchor`: no ancla la página');
              else {
                const c = await crecerArriba(r.pagina);
                // @ac AC-04.3
                comprobar(
                  anclado,
                  c.enVista && Math.abs(c.despues.top - c.antes.top) <= 1 && c.despues.y - c.antes.y >= 199,
                  JSON.stringify(c),
                );
              }
            }
          } finally {
            await contexto.close();
          }
        }
      }
      // Ya en la mesa, lo que hay bajo el esqueleto es la barra «Mi orden».
      const mesa = servidor.mesas()[3];
      const contexto = await nuevo('reduce');
      try {
        const p = await contexto.newPage();
        await p.goto(`${ORIGEN}/m/${mesa.codigo}`, { waitUntil: 'load' });
        await unirseEnPantalla(p, (await personal.darEntrada(mesa.numero)).cifras);
        await p.close();
        const r = await deslizarSobreElEsqueleto(contexto, { ruta: `/m/${mesa.codigo}/menu`, barra: /^Mi orden/, dedo: 150 });
        // @ac AC-04.3
        comprobar('en la mesa, 150 px: la página sigue a la misma altura', r.quieta, r.detalle);
      } finally {
        await contexto.close();
      }
    }

    await pasoN();
    await pasoF();
    await pasoS();
  } finally {
    await navegador.close();
    proxy.frente?.closeAllConnections();
    proxy.frente?.close();
  }
}

try {
  await main();
} catch (error) {
  decir('✗ La verificación se interrumpió:', limpio(error instanceof Error ? error.message : error));
  fallos.push('interrumpida');
} finally {
  await servidor?.detener();
}
// `--solo-f`, `--solo-n` y `--solo-s` son para depurar un paso: ahí no se cuenta.
const completos = resumirMotor(corridos, SOLO_F || SOLO_N || SOLO_S ? corridos : PASOS);
if (fallos.length > 0) {
  decir(`\n${fallos.length} comprobación(es) fallaron: ${fallos.join('; ')}`);
  process.exit(1);
}
if (completos) decir('\nPWA verificada.');
