#!/usr/bin/env node
/**
 * Verificación de la PWA del comensal en un Chromium real (T-2.7). Sale con código ≠ 0 si algo falla.
 *
 * En WebKit (`MOTOR=webkit`, T-4.51) no hay paso de instalabilidad (es de CDP); «sin red» se hace cortando en el frente
 * y avisando a las páginas, porque `setOffline` de Playwright ahí tampoco deja contestar al *service worker*; el menú
 * en falla también lo pone el frente, y el paso h va sin *service worker* para que `page.route` vea el JS de entrada.
 *
 *   npm --prefix frontend run build
 *   node frontend/scripts/verificar-pwa.mjs [--solo-f | --solo-n | --solo-v [carpeta para sus capturas] | --solo-w]
 *   node frontend/scripts/verificar-pwa.mjs --parte 1/2   # así lo corre `verificar-todo.mjs`: las dos mitades a la vez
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
 *   l. (T-4.82) el mole de la semilla dice «Algo de lo que lleva: … No es todo.» encima de «Contiene», igual con red que
 *      sin ella con la copia guardada, y un platillo sin el dato no lo menciona.
 *   t. (T-4.104, AC-42.6) con el teclado del teléfono abierto, en «Unirme» se ven enteras las seis casillas y «Entrar a
 *      la mesa», con la frase de error y sin ella, y el botón entra al primer toque aunque el teclado baje antes del
 *      `click`. Y lo mismo con los textos legales publicados (T-4.114, AC-49.9): además se ven enteros los renglones que
 *      van antes del botón y la frase de error, también si llegan con el teclado ya abierto; leer las condiciones no
 *      pierde las cifras, y la petición dice qué versión del aviso se enseñó (sin textos, no dice nada).
 *      **Los navegadores de escritorio no tienen teclado de pantalla:** la página sustituye `visualViewport` por
 *      uno de mentira que sube con el foco en un campo de texto y baja, en el acto, al perderlo. Cuánto tapa un iPhone de
 *      verdad, y su barra flotante, no lo dice este paso.
 *   l. (T-4.106) un teléfono sin copia del menú abre su mesa con la API cortada y ve «Sin conexión»; la red vuelve sin que
 *      el navegador mande `online` y, sin tocar nada, aparece la mesa: en el primer escaneo, con «Unirme» y sin sentar a
 *      nadie; a quien ya estaba, la suya (reanuda, no se une de nuevo).
 *   n. (T-4.123, AC-42.1) con mala red, el menú se vuelve a pedir a tiempo: con la petición del menú colgada y el worker al
 *      mando, sale la copia a los ~4 s, el worker cancela la suya a los ~12 s y la siguiente llega al servidor sin quedar
 *      detrás de ella; un menú que llega a medias no pisa la copia ni deja un rechazo sin atender en el worker; el que
 *      llega a los 6 s sigue actualizando la copia; y un `online` con la petición en camino, que luego falla, la repite ya.
 *   m. (T-4.121, AC-04.3) quien desliza 60, 150 o 250 px mientras el menú se ve en esqueleto sigue a la misma altura
 *      cuando llega, mirando y ya en la mesa; y con el menú puesto la página se sigue anclando (algo que crece arriba no
 *      mueve lo que se ve). En Chromium el dedo va por CDP; en WebKit, que no tiene ese protocolo, se desplaza por programa.
 *   n. (T-4.140, AC-10.1) un toque en «Agregar» deja un platillo en la base aunque la conexión se corte después
 *      de que la API contestó: Chromium manda otra vez, solo, ese `POST`. El control le quita la clave y deja dos. Sin
 *      respuesta y sin noticias de la mesa, volver a tocar no agrega otro; dos toques con la red sana sí son dos, y el total
 *      de la base es el que toca. «Quitar» se manda dos veces igual: quita uno y no dice que «ya no está disponible».
 *      WebKit no reenvía un `POST` (ahí el control se salta), pero un `DELETE` sí.
 *   v. (T-4.146, AC-34.7) el teléfono tiene dos pestañas y en una pasó a otra mesa: lo que se toca en la que no se enteró (sin
 *      línea, sin lecturas y sin el aviso `storage`, como una pestaña que iOS congeló) no queda en la base en ninguna de las dos,
 *      y la persona ve su mesa de ahora y que no se hizo; con el código de la mesa, «Ya estás en la mesa N». El control le quita
 *      a esa petición `X-Carta-Sesion`, como la app de antes, y el platillo queda en la otra mesa. Si ese «Agregar» ya había
 *      quedado en la de antes y sólo se perdió la respuesta, volver a tocarlo tampoco lo pone en la de ahora, y no dice que no se
 *      hizo. Y con el `storage` de verdad del navegador, la pestaña pasa sola a la de ahora sin decir que algo falló.
 *   u. (T-4.107) con una hoja abierta, un dedo que arrastra en cualquier parte de ella (fondo, asa, encabezado, lista,
 *      botón, espacio de abajo) no mueve el menú de atrás; al cerrar, el menú está donde estaba y vuelve a moverse. Toques
 *      de verdad por CDP, así que **sólo en Chromium**; Safari lo mide T-4.100 en un iPhone simulado.
 *      Y a 1280 px con la barra de desplazamiento a la vista, abrir una hoja no mueve la página de lado.
 *      Y si la ventana se mueve con un campo de la hoja enfocado (iOS lo hace solo), al cerrar vuelve a donde estaba.
 *   o. (T-4.109, AC-48.8 y AC-48.9) «Contar cómo uso el menú»: apagado antes de unirse desde el pie del menú, no sale
 *      ninguna petición a /p/eventos, ni al unirse, ni al ocultarse la página, ni en la visita siguiente; encendido, sí
 *      sale (el control).
 *   p. (T-4.113, AC-49.2) con el worker al mando, las páginas de los textos legales salen del servidor; sin red ninguna
 *      sale de una copia, mientras la mesa sí (el control), y ninguna caché las guarda. Corre contra otra API con los
 *      textos publicados: con ellos apagados no existen.
 *   w. (T-4.156, AC-42.15) con un aviso de la mesa a la vista, y con dos, el toque en el centro de la campana del menú, en el
 *      de la flecha del platillo y en los dos de «Mi mesa» (T-4.147, AC-50.25) lo recibe el botón y no el aviso, a 320 y 390 px, con la letra al doble y con el margen de la
 *      cámara del iPhone (éste, por CDP: sólo en Chromium); también con «No pudimos subir a tu orden», en la misma pila. El
 *      aviso sigue a la mano. El control le quita a la pila el hueco de la salida y el aviso se queda con el toque. Y con la
 *      pantalla a la vista: al recorrer el menú el aviso no se mueve; al girar el teléfono o cambiar la letra se vuelve a
 *      medir; abrir un platillo y volver lo mueve una vez y no mueve el menú; en una pantalla baja sus botones se alcanzan,
 *      y sin una salida que medir va arriba del todo, debajo de la cámara. Con tres avisos en una pantalla baja se ve una
 *      tarjeta entera.
 *   x. (T-4.149, AC-50.1 y AC-50.5) el «+» del menú: aparece «− 1 +» sin que el menú se mueva, a 390 px y a 320 con la letra
 *      al doble; diez toques dejan un renglón de diez y el número no baja; si se pierde la respuesta, al crear o al subir, no
 *      queda de más (se cuentan renglones y piezas en la base; el control, sin la clave, sí deja dos); y lo que no se guardó
 *      se dice sobre la barra sin tapar el «+» del último platillo.
 *   y. (T-4.151, AC-50.15) Beto llama con la red lenta y su cifra nunca sube; Ana, con el reloj del teléfono
 *      10 minutos adelantado, lee «Mesero avisado» y cuánto falta, en un renglón que no cambia de alto; y una llamada cuya respuesta se pierde termina en «Mesero avisado», sin «No sabemos si…».
 *   q. (T-4.125, AC-04.4) Con un worker que todavía contesta el menú de antes, un teléfono que ya vio un platillo agotado no lo ve
 *      regresar, con y sin el service worker al mando. El control, un navegador que no guarda nada, sí. Va al final y solo: tarda
 *      algo más de un minuto. Lo mide `medir-menu-viejo.mjs`, que también corre aparte.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as peticionHttp } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  BARRA,
  abrirCampana,
  abrirMiMesa,
  abrirNavegador,
  abrirPerfil,
  campana,
  ComensalHttp,
  decir,
  esperar as espera,
  esperarA,
  irALaMesa,
  limpio,
  llamarAlMesero,
  MI_MESA,
  paginaAbierta,
  pedir,
  PersonalDeGuion,
  prepararServidor,
  resumirMotor,
  saltar,
  SLUG,
  unirseEnPantalla,
  WEBKIT,
  abrirCantidadYNota,
} from './comun.mjs';
import { tecladoDeMentira } from './teclado-de-mentira.mjs';
import { conTextos, leerTextosPublicados } from './textos-publicados.mjs';
import { DATOS_LEGALES_DE_PRUEBA } from './verificar-todo.mjs';
import { medirMenuViejo, sumar } from './medir-menu-viejo.mjs';

/** Todo lo que ve el navegador pasa por un proxy mínimo delante del servidor (se llena en `main`): permite simular un 503 del menú. */
let ORIGEN = '';
let servidor;
const SOLO_F = process.argv.includes('--solo-f');
const SOLO_N = process.argv.includes('--solo-n');
const SOLO_V = process.argv.includes('--solo-v');
const SOLO_W = process.argv.includes('--solo-w');
const SOLO_X = process.argv.includes('--solo-x');
const SOLO_Y = process.argv.includes('--solo-y');
const PARTE = process.argv.includes('--parte') ? process.argv[process.argv.indexOf('--parte') + 1] : undefined;
const CAPTURAS = SOLO_V ? process.argv[process.argv.indexOf('--solo-v') + 1] : undefined;

const fallos = [];
let corridos = 0;
/**
 * Cuántos pasos corre cada mitad, corridos más saltados: si no salen éstos, está en rojo. Quien añade uno, cambia el número
 * de su mitad: la 2/2 va de `pasoN` al final; lo demás, la 1/2.
 */
const PASOS = { '1/2': 179, '2/2': 97 };
if (PARTE !== undefined && !(PARTE in PASOS)) throw new Error('--parte es 1/2 o 2/2.');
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
 * (`'despues'`), como en `frente.mjs`, o la demora (un número de milisegundos); también puede cambiarle las cabeceras.
 * `page.route` no sirve: contesta por el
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
  const estado = { menu503: false, demoraMenuMs: 0, delMenu: null, alMandar: null, estadoRetenido: null };
  servidor.frente.estado.interceptar = (req, res, seguir) => {
    const corte = estado.alMandar?.(req);
    if (typeof corte === 'number') {
      setTimeout(seguir, corte);
      return true;
    }
    if (corte) {
      cortar(corte, req, res);
      return true;
    }
    if (estado.estadoRetenido && esElEstado(req.url)) {
      void estado.estadoRetenido.then(() => seguir());
      return true;
    }
    if (!esElMenu(req.url)) return false;
    if (estado.delMenu) estado.delMenu(res, seguir);
    else if (estado.menu503) contestar503(res);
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
  const estado = { menu503: false, demoraMenuMs: 0, delMenu: null, alMandar: null, estadoRetenido: null };
  const frente = createServer((req, res) => {
    const corte = estado.alMandar?.(req);
    if (typeof corte === 'string') return cortar(corte, req, res);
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
    else if (estado.delMenu && esElMenu(req.url)) estado.delMenu(res, reenviar);
    else if (estado.demoraMenuMs && esElMenu(req.url)) setTimeout(reenviar, estado.demoraMenuMs);
    else if (typeof corte === 'number') setTimeout(reenviar, corte);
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

/**
 * Las casillas, el botón y, con los textos publicados, los renglones y la frase de error: ¿enteros dentro de lo que se
 * ve, sin que la hoja ni su contenido los recorten?
 */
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
    const renglones = dialogo.querySelector('a[href="/terminos#comensal"]')?.closest('p') ?? null;
    const conTextos = renglones ? [renglones, dialogo.querySelector('[role="alert"]')].filter(Boolean) : [];
    const piezas = [...casillas, boton, ...conTextos].map((e) => e.getBoundingClientRect());
    const fuera = piezas.filter((r) => r.top < techo - 0.5 || r.bottom > suelo + 0.5).length;
    const b = boton.getBoundingClientRect();
    // El área del enlace de los renglones es más grande que su letra: no le quita toques ni a las casillas ni al botón.
    const recibe = (el) => {
      const c = el.getBoundingClientRect();
      return [c.top + 1, c.bottom - 1].every((y) => [0.1, 0.3, 0.5, 0.7, 0.9].every((x) => el.contains(document.elementFromPoint(c.left + c.width * x, y))));
    };
    return {
      tocables: recibe(boton) && recibe(campo.parentElement),
      casillas: casillas.length,
      fuera,
      renglones: renglones !== null,
      abierto: window.__teclado.arriba(),
      conFoco: document.activeElement === campo,
      sobreElTeclado: dialogo.getBoundingClientRect().bottom <= vista.offsetTop + vista.height + 0.5,
      centro: { x: b.x + b.width / 2, y: b.y + b.height / 2 },
      detalle: `visible ${Math.round(techo)}–${Math.round(suelo)}, casillas ${Math.round(piezas[0].top)}–${Math.round(piezas[0].bottom)}, botón ${Math.round(b.top)}–${Math.round(b.bottom)}${conTextos.map((e) => `, «${e.textContent.slice(0, 12)}…» ${Math.round(e.getBoundingClientRect().top)}–${Math.round(e.getBoundingClientRect().bottom)}`).join('')}, hoja hasta ${Math.round(dialogo.getBoundingClientRect().bottom)} de ${Math.round(vista.offsetTop + vista.height)}, teclado ${window.__teclado.arriba() ? 'arriba' : 'abajo'}${recibe(boton) && recibe(campo.parentElement) ? '' : ', con algo encima'}`,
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

/** En WebKit de Playwright el corte del worker no siempre cierra la conexión (en la CI, unas veces a los 12 s y otras no). */
const SIN_CIERRE_EN_WEBKIT = 'en WebKit el corte del worker no siempre cierra la conexión (causa sin saber); que la siguiente no quede detrás y que la copia siga entera sí se comprueba';

/**
 * Se antepone al `sw.js` de la copia para la medida del punto 5: avisa si al worker le llega que la página soltó la suya.
 * Va delante porque el `respondWith` de Workbox corta a los oyentes que le siguen.
 */
const OYENTE_DE_LA_SENAL = `
self.addEventListener('fetch', (e) => {
  if (new URL(e.request.url).pathname !== '/api/v1/p/menu/${SLUG}') return;
  fetch('/api/v1/p/menu/guion-senal-oida');
  e.request.signal.addEventListener('abort', () => fetch('/api/v1/p/menu/guion-senal-soltada'));
});
`;

/**
 * ¿Le llega a `event.request.signal`, en este motor, que la página soltó su petición (T-4.123, punto 5)? Con el menú sin
 * contestar, la página lo pide y lo cancela a los 2 s. Se mide y se dice; no se exige.
 */
async function medirLaSenal(navegador, proxy) {
  const sw = join(servidor.dist, 'sw.js');
  const original = readFileSync(sw, 'utf8');
  writeFileSync(sw, OYENTE_DE_LA_SENAL + original);
  const contexto = await contextoNuevo(navegador);
  const retenidas = [];
  try {
    const p = await contexto.newPage();
    // Una página de la carta que no pide el menú: la única petición es la de la medida.
    await p.goto(`${ORIGEN}/staff/${SLUG}`, { waitUntil: 'load' });
    await esperarA(() => p.evaluate(() => Boolean(navigator.serviceWorker.controller)));
    const avisos = {};
    let pedida = 0;
    proxy.estado.delMenu = (res) => {
      const [, aviso] = /guion-senal-(\w+)$/.exec(res.req.url) ?? [];
      if (aviso) {
        avisos[aviso] ??= Date.now();
        res.writeHead(204).end();
      } else {
        pedida ||= Date.now();
        retenidas.push(res);
      }
    };
    await p.evaluate((url) => {
      const control = new AbortController();
      setTimeout(() => control.abort(), 2000);
      fetch(url, { signal: control.signal }).catch(() => undefined);
    }, `/api/v1/p/menu/${SLUG}`);
    await espera(6000);
    const resultado = !avisos.oida || !pedida ? 'medida sin valor: el oyente no llegó a correr' : avisos.soltada ? `sí avisó, ${((avisos.soltada - pedida) / 1000).toFixed(1)} s después de salir` : 'no avisó';
    decir(`  · la página soltó su petición a los 2 s; a \`event.request.signal\` del worker: ${resultado}`);
  } finally {
    proxy.estado.delMenu = null;
    retenidas.forEach((res) => res.destroy());
    await contexto.close();
    writeFileSync(sw, original);
  }
}

/** Añade cabeceras a lo que la API conteste por `res`. */
function conCabeceras(res, extra) {
  const escribir = res.writeHead.bind(res);
  res.writeHead = (estado, cabeceras) => escribir(estado, { ...cabeceras, ...extra });
}

/** Paso n (T-4.123): la petición del menú que no contesta, la que llega tarde y el `online` que llega antes que el fallo. */
async function menuConMalaRed(navegador, proxy, codigo) {
  decir('n. con mala red, el menú se vuelve a pedir a tiempo');
  const contexto = await contextoNuevo(navegador);
  const p = await contexto.newPage();
  const retenidas = [];
  try {
    // Sin `max-age=30`: si no, la caché HTTP del navegador contesta las siguientes y no llegan al servidor.
    const sinCacheHttp = (res, seguir) => {
      conCabeceras(res, { 'cache-control': 'no-cache' });
      seguir();
    };
    proxy.estado.delMenu = sinCacheHttp;
    await p.goto(`${ORIGEN}/m/${codigo}/menu`, { waitUntil: 'load' });
    await menuDeLaCeiba(p).waitFor({ timeout: 20000 });
    const hayCopia = await esperarA(async () => (await p.evaluate(() => Boolean(navigator.serviceWorker.controller))) && (await copiaDelMenu(p)), { plazo: 40_000 });
    comprobar('el service worker está al mando y hay copia del menú', hayCopia);
    const sueltos = [];
    if (!WEBKIT) {
      const [trabajador] = contexto.serviceWorkers();
      await trabajador.evaluate(() => {
        self.__sueltos = [];
        self.addEventListener('unhandledrejection', (e) => self.__sueltos.push(String(e.reason)));
      });
      sueltos.push(async () => trabajador.evaluate(() => self.__sueltos));
    }
    const aviso = p.getByText(/última copia guardada del menú/);
    const enLaCopia = () =>
      p.evaluate(async (url) => {
        const r = await caches.match(url);
        return r ? { guion: r.headers.get('x-guion'), categorias: (await r.json()).categorias.length } : null;
      }, `${ORIGEN}/api/v1/p/menu/${SLUG}`);

    /** La primera petición del menú se queda como diga `colgar`; las demás pasan. Devuelve las horas de llegada y de cierre. */
    const colgarLaPrimera = (colgar) => {
      const visto = { llegadas: [], cerradaEn: null };
      proxy.estado.delMenu = (res, seguir) => {
        visto.llegadas.push(Date.now());
        if (visto.llegadas.length > 1) return sinCacheHttp(res, seguir);
        retenidas.push(res);
        res.on('close', () => (visto.cerradaEn = Date.now()));
        colgar(res);
      };
      return visto;
    };
    const segundos = (visto, hora) => (hora === null || hora === undefined ? null : Math.round((hora - visto.llegadas[0]) / 100) / 10);

    /**
     * Contesta con un 404 lo que siga retenido. Cortar la conexión no vale: WebKit repite la petición sin respuesta cuya
     * conexión se cae, y la repetición se confunde con la del caso siguiente.
     */
    const soltar = () =>
      retenidas.splice(0).forEach((res) => {
        if (res.headersSent || res.destroyed) res.destroy();
        else res.writeHead(404, { 'cache-control': 'no-store' }).end();
      });

    // Sin contestar nunca.
    let visto = colgarLaPrimera(() => undefined);
    await p.reload({ waitUntil: 'load' });
    const conCopia = await aviso.waitFor({ timeout: 10_000 }).then(() => true, () => false);
    const copiaEn = visto.llegadas.length ? segundos(visto, Date.now()) : null;
    // @ac AC-42.1
    comprobar('con la petición del menú colgada, la copia sale a los ~4 s', conCopia && copiaEn >= 3 && copiaEn <= 7, `${copiaEn} s`);
    await esperarA(() => visto.llegadas.length > 1 && visto.cerradaEn !== null, { plazo: 45_000 });
    const cierre = visto.cerradaEn === null ? 'seguía abierta a los 45 s' : `se cerró a los ${segundos(visto, visto.cerradaEn)} s`;
    decir(`  · la siguiente llegó a los ${segundos(visto, visto.llegadas[1])} s; la colgada ${cierre}`);
    if (WEBKIT) saltar('n. el worker cancela la suya (entre 10 y 14 s)', SIN_CIERRE_EN_WEBKIT);
    // @ac AC-42.1
    else comprobar('el worker cancela la suya (entre 10 y 14 s)', segundos(visto, visto.cerradaEn) >= 10 && segundos(visto, visto.cerradaEn) <= 14, `cerrada a los ${segundos(visto, visto.cerradaEn)} s`);
    // @ac AC-42.1
    comprobar('la siguiente llega al servidor sin quedar detrás de la colgada (antes de 17 s)', segundos(visto, visto.llegadas[1]) !== null && segundos(visto, visto.llegadas[1]) <= 17, `llegó a los ${segundos(visto, visto.llegadas[1])} s`);
    // @ac AC-42.1
    comprobar('y el menú vuelve a ser el del servidor', await aviso.waitFor({ state: 'detached', timeout: 20_000 }).then(() => true, () => false));

    // A medias: cabeceras y medio cuerpo, y nada más.
    visto = colgarLaPrimera((res) => {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-cache', 'x-guion': 'a-medias' });
      res.write('{"restaurante":');
    });
    await p.reload({ waitUntil: 'load' });
    await esperarA(() => visto.cerradaEn !== null, { plazo: 25_000 });
    await espera(1000);
    const trasMedias = await enLaCopia();
    // @ac AC-42.1
    comprobar('un menú a medias no pisa la copia', trasMedias !== null && trasMedias.guion !== 'a-medias' && trasMedias.categorias > 0, JSON.stringify(trasMedias));
    if (WEBKIT) saltar('n. y el worker lo cancela al plazo de la página (entre 13 y 17 s)', SIN_CIERRE_EN_WEBKIT);
    // @ac AC-42.1
    else comprobar('y el worker lo cancela al plazo de la página (entre 13 y 17 s)', segundos(visto, visto.cerradaEn) >= 13 && segundos(visto, visto.cerradaEn) <= 17, `cerrada a los ${segundos(visto, visto.cerradaEn)} s`);
    if (WEBKIT) saltar('n. sin rechazos sin atender en el worker', 'Playwright sólo deja mirar dentro de un service worker en Chromium');
    else {
      const sinAtender = await sueltos[0]();
      comprobar('sin rechazos sin atender en el worker', sinAtender.length === 0, limpio(sinAtender.join(' | ')));
    }

    // Tarde, pero antes del corte: la copia sale a los 4 s y la respuesta la actualiza. Se suelta antes lo retenido, para
    // que este caso no dependa de los anteriores: también debe valer con el worker de antes. Se demoran todas.
    soltar();
    proxy.estado.delMenu = (res, seguir) => {
      conCabeceras(res, { 'cache-control': 'no-cache', 'x-guion': 'tarde' });
      setTimeout(seguir, 6000);
    };
    await p.reload({ waitUntil: 'load' });
    const copiaAntes = await aviso.waitFor({ timeout: 6000 }).then(() => true, () => false);
    const actualizada = await esperarA(async () => (await enLaCopia())?.guion === 'tarde', { plazo: 8000 });
    // @ac AC-42.1
    comprobar('una respuesta que llega a los 6 s sigue actualizando la copia', copiaAntes && actualizada, `copia a la vista ${copiaAntes}, actualizada ${actualizada}`);

    // Con las cabeceras ya en camino, el cuerpo que tarda no se parte (ronda de T-4.123): el menú de verdad, en dos mitades.
    const menuDeVerdad = await p.evaluate(async (url) => (await caches.match(url)).text(), `${ORIGEN}/api/v1/p/menu/${SLUG}`);
    const enDosMitades = (cabecerasEn, finEn, guion) => (res) => {
      const mitad = Math.floor(menuDeVerdad.length / 2);
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-cache', 'x-guion': guion });
        res.write(menuDeVerdad.slice(0, mitad));
      }, cabecerasEn);
      setTimeout(() => res.destroyed || res.end(menuDeVerdad.slice(mitad)), finEn);
    };

    visto = colgarLaPrimera(enDosMitades(11_000, 13_000, 'lenta'));
    await p.reload({ waitUntil: 'load' });
    const lenta = await esperarA(async () => (await enLaCopia())?.guion === 'lenta', { plazo: 20_000 });
    // @ac AC-42.1
    comprobar('con copia, una respuesta que empieza a los 11 s y acaba a los 13 la actualiza', lenta, `copia ${JSON.stringify(await enLaCopia())}`);

    await p.evaluate(() => caches.delete('carta-menu-v1'));
    visto = colgarLaPrimera(enDosMitades(1_000, 13_000, 'sin-copia'));
    await p.reload({ waitUntil: 'load' });
    const seVe = await menuDeLaCeiba(p).waitFor({ timeout: 30_000 }).then(() => true, () => false);
    const vistoEn = segundos(visto, Date.now());
    // @ac AC-42.1
    comprobar('sin copia, un menú con cabeceras a 1 s que acaba a los 13 se ve, con esa sola petición', seVe && vistoEn <= 16 && visto.llegadas.length === 1, `visto ${seVe} a los ${vistoEn} s con ${visto.llegadas.length} petición(es)`);

  } finally {
    proxy.estado.delMenu = null;
    retenidas.forEach((res) => res.destroy());
    await contexto.close();
  }

  await medirLaSenal(navegador, proxy);

  // El aviso antes que el fallo, con la red de verdad del navegador y sin worker de por medio.
  const sinWorker = await contextoNuevo(navegador, 'block');
  try {
    const q = await sinWorker.newPage();
    const llegadas = [];
    let retenida = null;
    await q.route('**/api/v1/p/menu/**', (ruta) => {
      llegadas.push(Date.now());
      if (llegadas.length === 1) retenida = ruta;
      else void ruta.continue();
    });
    await q.goto(`${ORIGEN}/m/${codigo}/menu`, { waitUntil: 'load' });
    await esperarA(() => retenida !== null);
    await q.evaluate(() => void window.dispatchEvent(new Event('online')));
    await espera(100);
    const fallo = Date.now();
    await retenida.abort('failed');
    await esperarA(() => llegadas.length > 1, { plazo: 12_000 });
    const tardo = llegadas.length > 1 ? llegadas[1] - fallo : null;
    // @ac AC-42.1
    comprobar('con `online` antes del fallo, el menú se vuelve a pedir ya (antes de 2 s)', tardo !== null && tardo <= 2000, `${tardo} ms`);
    comprobar('y aparece', await menuDeLaCeiba(q).waitFor({ timeout: 10_000 }).then(() => true, () => false));
  } finally {
    await sinWorker.close();
  }
}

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

/**
 * El pie de la carta, al final y quieto. Las categorías de arriba no se pintan hasta que se acercan (`content-visibility`):
 * unos cuadros después de bajar crecen y empujan el pie (medido en Chromium: 122 px al tercer cuadro). Un toque medido
 * antes del salto cae en «Unirme a la mesa», que queda donde estaba el botón (T-4.109, rojo en WebKit).
 */
async function pieQuieto(pagina) {
  await pagina.getByRole('button', { name: 'Mis ajustes' }).waitFor({ timeout: 10000 });
  await pagina.evaluate(async () => {
    let alto = 0;
    for (let cuadro = 0, quietos = 0; cuadro < 600 && quietos < 10; cuadro += 1) {
      window.scrollTo(0, document.documentElement.scrollHeight);
      await new Promise((ok) => requestAnimationFrame(ok));
      quietos = document.documentElement.scrollHeight === alto ? quietos + 1 : 0;
      alto = document.documentElement.scrollHeight;
    }
  });
  return pagina.getByRole('button', { name: 'Mis ajustes' });
}

/** Paso p: las páginas de los textos legales, con el *service worker* de la carta instalado. */
async function textosLegalesSinCopia(navegador, codigo) {
  decir('p. los textos legales, con el service worker al mando y sin red');
  const otra = await servidor.arrancarOtra({ dist: servidor.dist, nombre: 'con-textos', workers: 1, entorno: { LEGAL_PUBLICAR: 'si', ...DATOS_LEGALES_DE_PRUEBA } });
  // En WebKit la carta es el frente, con su puerto en `DOMINIO`: se le cambia lo que tiene detrás.
  const deSiempre = servidor.frente?.estado.destino;
  if (WEBKIT) servidor.frente.estado.destino = otra.puerto;
  const origen = WEBKIT ? servidor.origen : `http://localhost:${otra.puerto}`;
  const rutas = ['/privacidad', '/privacidad/personal', '/terminos', '/acerca', '/derechos-de-autor'];
  const contexto = await contextoNuevo(navegador);
  try {
    const p = await contexto.newPage();
    const alMando = () => p.evaluate(() => Boolean(navigator.serviceWorker.controller));
    await p.goto(`${origen}/m/${codigo}`, { waitUntil: 'load' });
    await menuDeLaCeiba(p).waitFor({ timeout: 20_000 });
    await esperarA(alMando, { plazo: 20_000 });
    const conRed = [];
    for (const ruta of rutas) {
      const respuesta = await p.goto(origen + ruta, { waitUntil: 'load' });
      const bien = respuesta?.status() === 200 && (await p.locator('h1').count()) === 1 && (await alMando()) && !respuesta.fromServiceWorker();
      if (!bien) conRed.push(ruta);
    }
    // @ac AC-49.2
    comprobar('con red, las cinco salen del servidor y no del worker, que ya manda en ellas', conRed.length === 0, conRed.join(', '));
    // Dos cachés: las del worker y la del navegador, que sin red también contestaría.
    const guardadas = (await clavesDeCache(p)).filter(({ url }) => /^\/(?:privacidad|terminos|acerca|derechos-de-autor)/.test(new URL(url).pathname));
    // @ac AC-49.2
    comprobar('el worker no guarda ninguna, ni su hoja de estilo', guardadas.length === 0, `${guardadas.length} claves`);
    await p.goto(`${origen}/m/${codigo}`, { waitUntil: 'load' });
    await menuDeLaCeiba(p).waitFor({ timeout: 20_000 });
    await cortarRed(contexto, true);
    await p.reload({ waitUntil: 'load' });
    // El control: el worker está vivo y sí contesta lo suyo.
    comprobar('sin red, la mesa abre con la copia', await esperarA(() => menuDeLaCeiba(p).isVisible(), { plazo: 20_000 }));
    for (const ruta of rutas) {
      const abrio = await p.goto(origen + ruta, { waitUntil: 'load', timeout: 10_000 }).then((r) => `HTTP ${r?.status()}`, () => '');
      // @ac AC-49.2
      comprobar(`sin red, ${ruta} no sale de ninguna copia`, abrio === '', abrio);
    }
  } finally {
    await cortarRed(contexto, false).catch(() => {});
    await contexto.close();
    if (WEBKIT) servidor.frente.estado.destino = deSiempre;
    await otra.detener();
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
    // El nombre del restaurante ya se veía antes de unirse: la campana sólo existe ya sentado, y la hoja de unirse deja
    // `#app` inerte hasta un instante después de desaparecer (lo escrito ahí se pierde sin ningún error). T-4.74.
    await campana(p2).waitFor({ timeout: 20000 });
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
    decir('n. un toque en «Agregar» agrega uno, aunque se pierda la respuesta');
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
      const boton = p.getByRole('button', { name: /^Agregar · / });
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
      // «Agregado a tu orden» lo quita sólo una animación del CSS, y aquí se mira lo que ve la persona: que ya no se
      // pinte. Con «Reducir movimiento» esa salida dura 1 ms, y WebKit, con la página quieta, a veces la da por
      // terminada y no refresca el estilo hasta el siguiente pintado: queda `opacity: 0` con `visibility: visible`, que
      // no se ve y que Playwright sí cuenta como visible (T-4.137; `waitFor` «hidden» caía por eso).
      const seQuita = async () => {
        let como = [];
        const ido = await esperarA(
          async () => {
            como = await agregado.evaluateAll((els) =>
              els.map((el) => {
                const e = getComputedStyle(el);
                return { visibilidad: e.visibility, opacidad: Number(e.opacity), animaciones: el.getAnimations().map((a) => `${a.animationName} ${a.playState} ${a.currentTime}`) };
              }),
            );
            // Con la opacidad sola no basta: al entrar también empieza en 0, con sus animaciones corriendo.
            return como.every((c) => c.visibilidad === 'hidden' || (c.opacidad < 0.01 && !c.animaciones.some((a) => !a.includes(' finished '))));
          },
          { plazo: 10_000 },
        );
        if (!ido) throw new Error(`«Agregado a tu orden» sigue a la vista a los 10 s: ${JSON.stringify(como)}`);
      };
      const deUna = ({ claves }) => new Set(claves).size === 1 && Boolean(claves[0]);
      const detalle = (r) => `${r.nuevos} en la base, ${r.claves.length} peticiones con ${new Set(r.claves).size} clave(s), «${r.dijo}»`;

      const control = 'control: sin la clave, un toque y un corte dejan dos: el navegador reenvía el que se cortó';
      if (WEBKIT) saltar(`n. ${control}`, 'este motor no reenvía un POST cuya conexión se cae');
      else {
        const r = await tocar(1, { sinClave: true });
        comprobar(control, r.nuevos === 2 && r.claves.length === 2, detalle(r));
        await seQuita();
      }

      let r = await tocar(1);
      const reenvio = WEBKIT ? r.claves.length === 1 && r.dijo === 'fallo' : r.claves.length === 2 && r.dijo === 'agregado';
      // @ac AC-10.1
      comprobar('un toque y un corte después de que la API contestó dejan un guacamole en la base', r.nuevos === 1 && deUna(r) && reenvio, detalle(r));
      await seQuita();
      await aviso.waitFor({ state: 'hidden', timeout: 10_000 }); // la mesa ya enseñó el que quedó sin respuesta

      // Sin una sola respuesta y sin noticias de la mesa: el teléfono dice que no pudo, y la persona vuelve a tocar.
      const perdido = await tocar(Infinity, { sinMesa: true });
      const seVe = await aviso.isVisible();
      comprobar('con todas las respuestas cortadas, un toque deja uno, y la pantalla dice que no pudo', perdido.nuevos === 1 && deUna(perdido) && perdido.dijo === 'fallo' && seVe, detalle(perdido));
      r = await tocar(0, { sinMesa: true });
      // @ac AC-10.1
      comprobar('volver a tocar no agrega otro: sale con la misma clave', r.nuevos === 0 && r.claves[0] === perdido.claves[0] && r.dijo === 'agregado', detalle(r));
      await seQuita();

      const dos = [await tocar(0)];
      await seQuita();
      dos.push(await tocar(0));
      // @ac AC-10.1
      comprobar('dos toques con la red sana son dos', dos.every((d) => d.nuevos === 1 && d.claves.length === 1 && d.dijo === 'agregado') && dos[0].claves[0] !== dos[1].claves[0], dos.map(detalle).join('; '));

      // Uno de más que llegue cuando el toque ya terminó entra en el «antes» del siguiente: sólo lo ve el total.
      await seQuita();
      const esperados = (WEBKIT ? 0 : 2) + 1 + 1 + 0 + 2;
      const total = enLaBase();
      // @ac AC-10.1
      comprobar('al final hay en la base los que tocaban, ni uno más', total === esperados, `${total} de ${esperados}`);

      // «Quitar» también se manda dos veces, en los dos motores: la segunda copia recibe un 404, y el platillo sí se quitó.
      let borrados = 0;
      proxy.estado.alMandar = (r) => (r.method === 'DELETE' && r.url.startsWith('/api/v1/p/orden/items/') && ++borrados === 1 ? 'despues' : undefined);
      await p.getByRole('button', { name: /^Ver mi orden/ }).click();
      const miMesa = await paginaAbierta(p, MI_MESA);
      const renglones = miMesa.getByRole('button', { name: /^Cantidad y nota de / });
      const habia = await renglones.count();
      await abrirCantidadYNota(miMesa);
      const termino = new Promise((listo) => {
        for (const fin of ['requestfinished', 'requestfailed']) p.on(fin, (x) => x.method() === 'DELETE' && listo(true));
        setTimeout(() => listo(false), 20_000).unref();
      });
      await miMesa.getByRole('button', { name: 'Quitar', exact: true }).click();
      // La fila se va al tocar; lo que dice la pantalla, con la respuesta. Un rato para que la pinte.
      const quitado = (await termino) && (await espera(700), await esperarA(async () => (await renglones.count()) === habia - 1, { plazo: 10_000 }));
      const dice = (await miMesa.getByRole('alert').allInnerTexts()).join(' ');
      // @ac AC-10.2
      comprobar('quitar uno con la respuesta cortada quita uno, y la pantalla no dice que «ya no está disponible»', quitado && borrados === 2 && enLaBase() === total - 1 && !/disponible/.test(dice), `${habia} → ${await renglones.count()} en «Mi mesa», ${total - enLaBase()} menos en la base, ${borrados} peticiones, «${dice}»`);
    } finally {
      proxy.estado.alMandar = null;
      await contexto.close();
    }
  };

  const pasoV = async () => {
    decir('v. lo que se toca en la pestaña de una mesa no se hace en la otra (dos pestañas, una cookie)');
    const mesas = servidor.mesas();
    const viva = (mesa) => `(select s.id from sesion_grupal s join mesa m on m.id = s.mesa_id join restaurante r on r.id = m.restaurante_id where r.slug = '${SLUG}' and m.numero = ${mesa.numero} and s.fin is null)`;
    const itemsDe = (mesa, que) => servidor.sql(`select ${que} from item_orden i join orden_personal o on o.id = i.orden_id where o.sesion_id in ${viva(mesa)}`);
    const platillosEn = (mesa) => Number(itemsDe(mesa, 'count(*)'));
    const llamadasDe = (mesa) => Number(servidor.sql(`select count(*) from llamada_mesero where sesion_id in ${viva(mesa)}`));
    const enSuMesa = (p, { numero }) => p.getByText(new RegExp(`^(Mesa|Estás en la mesa) ${numero}$`)).first();

    /**
     * Una pestaña queda en `una`, con el dedo en «Agregar», y en otra la persona se cambia a `otra`. La primera nunca
     * abre su línea; sin `seEntera` tampoco lee la mesa ni recibe el `storage` hasta que sale el toque.
     */
    const conDosPestanas = async (una, otra, { conCodigo = false, sinCabecera = false, seEntera = false, antesDeCambiar = async () => {} }, mirar) => {
      const contexto = await contextoNuevo(navegador, 'block'); // sin worker: `page.route` ve todo lo que pide, en los dos motores
      try {
        const vieja = await contexto.newPage();
        let lee = true;
        let cambio = false;
        await vieja.route(/\/api\/v1\/p\/sesion(\/eventos)?(\?.*)?$/, (ruta) => {
          const { url, cabeceras } = { url: ruta.request().url(), cabeceras: ruta.request().headers() };
          // Con `storage`, o ya con el toque, se contesta sólo a quien pregunta desde cero: si no, la lectura de cada pocos segundos
          // la pasaría de mesa y el paso saldría en verde aunque el 409 no hiciera nada.
          const deTurno = 'if-none-match' in cabeceras;
          return url.includes('/eventos') || (deTurno ? !lee || cambio : !lee && !seEntera) ? ruta.abort() : ruta.fallback();
        });
        await vieja.route('**/api/v1/p/orden/items', (ruta) => {
          if (cambio) lee = true;
          const headers = { ...ruta.request().headers() };
          if (sinCabecera) delete headers['x-carta-sesion'];
          return ruta.continue({ headers });
        });
        if (!seEntera) await vieja.addInitScript(() => window.addEventListener('storage', (e) => e.stopImmediatePropagation(), true));
        await vieja.goto(`${ORIGEN}/m/${una.codigo}`, { waitUntil: 'load' });
        await unirseEnPantalla(vieja, (await personal.darEntrada(una.numero)).cifras);
        if (!conCodigo) await vieja.goto(`${ORIGEN}/m/mesa/menu`, { waitUntil: 'load' });
        await vieja.getByRole('button', { name: /^Ver Guacamole de la casa/ }).first().click({ timeout: 20_000 });
        const agregar = vieja.getByRole('button', { name: /^Agregar · / });
        await agregar.waitFor();
        lee = false;
        await antesDeCambiar({ vieja, agregar });
        const nueva = await contexto.newPage();
        await nueva.goto(`${ORIGEN}/m/${otra.codigo}`, { waitUntil: 'load' });
        await unirseEnPantalla(nueva, (await personal.darEntrada(otra.numero)).cifras);
        await nueva.getByRole('button', { name: /^Cambiarme a esta mesa/ }).click({ timeout: 20_000 });
        await enSuMesa(nueva, otra).waitFor({ timeout: 20_000 });
        cambio = true;
        await mirar({ vieja, agregar });
      } finally {
        await contexto.close();
        for (const mesa of [una, otra]) if ((await personal.mesa(mesa.numero)).sesion_id) await personal.liberar(mesa.numero);
      }
    };
    const retratar = async (p, nombre) => {
      if (!CAPTURAS) return;
      await espera(700);
      await p.screenshot({ path: join(CAPTURAS, `${nombre}.png`) });
    };
    const aparece = (loc) => loc.first().waitFor({ timeout: 10_000 }).then(() => true, () => false);

    await conDosPestanas(mesas[4], mesas[5], { sinCabecera: true }, async ({ agregar }) => {
      await agregar.click();
      const quedo = await esperarA(() => platillosEn(mesas[5]) === 1, { plazo: 10_000 });
      comprobar('control: sin la cabecera, como la app de antes, el platillo queda en la mesa que no se veía', quedo, `${platillosEn(mesas[4])} y ${platillosEn(mesas[5])}`);
    });
    await conDosPestanas(mesas[4], mesas[5], {}, async ({ vieja, agregar }) => {
      await agregar.click();
      // @ac AC-34.7
      comprobar('en /m/mesa la pestaña pasa a la mesa de ahora', await aparece(enSuMesa(vieja, mesas[5])));
      const frase = `Ahora estás en la mesa ${mesas[5].numero} de La Ceiba. Lo que acabas de tocar no se hizo.`;
      // @ac AC-34.7
      comprobar('y lo dice arriba del menú', await aparece(vieja.getByRole('alert').filter({ hasText: frase })), limpio((await vieja.getByRole('alert').allInnerTexts()).join(' | ')));
      await retratar(vieja, 'ahora-estas-y-no-se-hizo');
      // @ac AC-34.7
      comprobar('en la base no quedó en ninguna de las dos', platillosEn(mesas[4]) + platillosEn(mesas[5]) === 0, `${platillosEn(mesas[4])} y ${platillosEn(mesas[5])}`);
      await espera(700); // recién cambiada no atiende el toque que iba a la otra
      await vieja.getByRole('button', { name: /^Ver Guacamole de la casa/ }).first().click();
      const seFue = (await vieja.getByRole('alert').count()) === 0;
      await agregar.click();
      // @ac AC-34.7
      comprobar('al hacer otra cosa el aviso se va, y lo que se toca ya queda en la mesa de ahora', (await esperarA(() => platillosEn(mesas[5]) === 1, { plazo: 10_000 })) && seFue, `${platillosEn(mesas[5])} en la base; el aviso ${seFue ? 'se fue' : 'sigue'}`);
    });
    {
      let quedo = 0;
      const seQuedaSinRespuesta = async ({ vieja, agregar }) => {
        proxy.estado.alMandar = (r) => (r.method === 'POST' && r.url === '/api/v1/p/orden/items' ? 'despues' : undefined);
        await agregar.click();
        await vieja.getByRole('alert').first().waitFor({ timeout: 20_000 });
        proxy.estado.alMandar = null;
        quedo = platillosEn(mesas[4]);
      };
      await conDosPestanas(mesas[4], mesas[5], { antesDeCambiar: seQuedaSinRespuesta }, async ({ vieja, agregar }) => {
        await agregar.click();
        await aparece(enSuMesa(vieja, mesas[5]));
        await retratar(vieja, 'repetido-solo-ahora-estas');
        // @ac AC-34.7
        comprobar('lo que quedó en la de antes sin respuesta, al volver a tocarlo no se pone en la de ahora', quedo === 1 && platillosEn(mesas[5]) === 0, `${quedo} en la de antes, ${platillosEn(mesas[5])} en la de ahora`);
        const dice = limpio((await vieja.getByRole('alert').allInnerTexts()).join(' | '));
        // @ac AC-34.7
        comprobar('y no se dice que no se hizo: sólo en qué mesa está', dice.includes(`Ahora estás en la mesa ${mesas[5].numero} de La Ceiba.`) && !dice.includes('no se hizo'), dice);
      });
    }
    await conDosPestanas(mesas[6], mesas[7], { conCodigo: true }, async ({ vieja, agregar }) => {
      await agregar.click();
      const titulo = vieja.getByRole('heading', { name: `Ya estás en la mesa ${mesas[7].numero} de La Ceiba` });
      const dice = (await aparece(titulo)) && (await vieja.getByText('Lo que acabas de tocar no se hizo.', { exact: true }).isVisible());
      await retratar(vieja, 'ya-estas-en-la-mesa');
      // @ac AC-34.7
      comprobar('con el código de la mesa queda «Ya estás en la mesa N», con que no se hizo', dice && platillosEn(mesas[6]) + platillosEn(mesas[7]) === 0, limpio((await vieja.getByRole('main').first().innerText()).slice(0, 200)));
    });
    await conDosPestanas(mesas[6], mesas[7], { seEntera: true }, async ({ vieja }) => {
      // @ac AC-34.7
      comprobar('con el `storage` del navegador la pestaña pasa sola, sin que nadie toque', await aparece(enSuMesa(vieja, mesas[7])));
      comprobar('y sin decir que algo no se hizo', (await vieja.getByText('Lo que acabas de tocar no se hizo.').count()) === 0);
    });
    for (const { sinCabecera = false, conLlave = false } of [{ sinCabecera: true }, {}, { conLlave: true }]) {
      const [una, otra] = [mesas[4], mesas[5]];
      const contexto = await contextoNuevo(navegador, 'block');
      try {
        // Con algo en la cocina no puede cambiarse: al escanear la otra se le ofrece llamar.
        const primera = await contexto.newPage();
        await primera.goto(`${ORIGEN}/m/${una.codigo}`, { waitUntil: 'load' });
        await unirseEnPantalla(primera, (await personal.darEntrada(una.numero)).cifras);
        await primera.getByRole('button', { name: /^Ver Guacamole de la casa/ }).first().click({ timeout: 20_000 });
        await primera.getByRole('button', { name: /^Agregar · / }).click();
        await esperarA(() => platillosEn(una) === 1);
        await primera.evaluate(() => fetch('/api/v1/p/orden/confirmar', { method: 'POST', headers: { 'Idempotency-Key': 'guion-paso-v' } }));
        const vieja = await contexto.newPage();
        await vieja.addInitScript(() => window.addEventListener('storage', (e) => e.stopImmediatePropagation(), true));
        await vieja.route('**/api/v1/p/llamar-mesero', (ruta) => {
          const headers = { ...ruta.request().headers() };
          if (sinCabecera) delete headers['x-carta-sesion'];
          return ruta.continue({ headers });
        });
        if (conLlave) {
          await vieja.goto(`${ORIGEN}${(await personal.darEntrada(otra.numero)).rutaLlave}`, { waitUntil: 'load' });
          await vieja.getByRole('button', { name: 'Unirme a la mesa' }).click({ timeout: 20_000 });
        } else {
          await vieja.goto(`${ORIGEN}/m/${otra.codigo}`, { waitUntil: 'load' });
          await unirseEnPantalla(vieja, (await personal.darEntrada(otra.numero)).cifras);
        }
        const llamar = vieja.getByRole('button', { name: 'Llamar a mi mesero' });
        const antes = (await aparece(vieja.getByRole('heading', { name: `Ya estás en la mesa ${una.numero} de La Ceiba` }))) && (await aparece(llamar));
        // El personal cancela lo que pidió, y en la primera pestaña se cambia.
        const { sesion_id } = await personal.mesa(una.numero);
        const cancelado = await personal.http.pedir('POST', `/items/${itemsDe(una, 'i.id')}/cancelar`, { sesion_id });
        await primera.goto(`${ORIGEN}/m/${otra.codigo}`, { waitUntil: 'load' });
        await unirseEnPantalla(primera, (await personal.darEntrada(otra.numero)).cifras);
        await primera.getByRole('button', { name: /^Cambiarme a esta mesa/ }).click({ timeout: 20_000 });
        await enSuMesa(primera, otra).waitFor({ timeout: 20_000 });
        await llamar.click();
        const listo = antes && cancelado.estado === 200;
        if (sinCabecera) {
          const llamo = await esperarA(() => llamadasDe(otra) === 1, { plazo: 10_000 });
          comprobar('control: sin la cabecera, «Ya estás en la mesa N», atrasada, llama al personal de la otra', listo && llamo, `${llamadasDe(otra)} en la de ahora`);
          continue;
        }
        if (conLlave) {
          const vuelve = (await aparece(vieja.getByRole('heading', { name: 'Te dieron entrada a una mesa' }))) && (await aparece(vieja.getByRole('alert').filter({ hasText: 'Lo que acabas de tocar no se hizo.' })));
          await retratar(vieja, 'llamar-con-el-qr-de-la-llave');
          // @ac AC-34.7
          comprobar('con el QR de una llave tampoco: vuelve a preguntar si se une y dice que no se hizo', listo && vuelve && llamadasDe(otra) === 0, `${llamadasDe(otra)} llamadas; ${limpio((await vieja.getByRole('main').first().innerText()).slice(0, 200))}`);
          continue;
        }
        // @ac AC-34.7
        comprobar('«Ya estás en la mesa N», atrasada, no llama en la de ahora: pasa a ella y lo dice', listo && (await aparece(enSuMesa(vieja, otra))) && (await aparece(vieja.getByRole('alert').filter({ hasText: `Ahora estás en la mesa ${otra.numero} de La Ceiba. Lo que acabas de tocar no se hizo.` }))), limpio((await vieja.getByRole('alert').allInnerTexts()).join(' | ')));
        await retratar(vieja, 'llamar-desde-ya-estas');
        // @ac AC-34.7
        comprobar('y en la base no hay ninguna llamada de la mesa de ahora', llamadasDe(otra) === 0, `${llamadasDe(otra)}`);
      } finally {
        await contexto.close();
        for (const mesa of [una, otra]) if ((await personal.mesa(mesa.numero)).sesion_id) await personal.liberar(mesa.numero);
      }
    }
  };

  // ── w. los avisos de la mesa no tapan la salida (T-4.156) ────────────────
  const pasoW = async () => {
    decir('w. con un aviso de la mesa a la vista, la campana y las flechas reciben su toque');
    const mesa = servidor.mesas()[3];
    const contexto = await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'es-MX', serviceWorkers: 'block' });
    try {
      const p = await contexto.newPage();
      await p.goto(`${ORIGEN}/m/${mesa.codigo}/menu`, { waitUntil: 'load' });
      await unirseEnPantalla(p, (await personal.darEntrada(mesa.numero)).cifras);
      const flecha = p.getByRole('button', { name: 'Volver al menú' });
      const laCampana = campana(p);
      const avisos = p.getByRole('region', { name: 'Avisos de la mesa' });
      const cdp = WEBKIT ? null : await contexto.newCDPSession(p);
      const margen = (alto) => cdp?.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: alto, topMax: alto } });
      const letra = (porciento) => p.evaluate((v) => document.documentElement.style.setProperty('font-size', `${v}%`, 'important'), porciento);
      /**
       * Espera a que se pinten cuadros: el aviso se recoloca con ellos (y, con «reducir movimiento», tras una transición de
       * 1 ms), y el navegador sin pantalla a veces no pinta ninguno mientras sólo se le pregunta.
       */
      const pintado = () => p.evaluate(() => new Promise((listo) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(listo)))));
      const hasta = (condicion) => esperarA(async () => (await pintado(), condicion()), { plazo: 3000 });
      /** Quién se queda el toque en el centro de `salida`: `''` si ella. */
      const seLoQueda = (salida) =>
        salida.evaluate((boton) => {
          const r = boton.getBoundingClientRect();
          const el = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return boton.contains(el) ? '' : `${el?.tagName} «${(el?.textContent ?? '').trim().slice(0, 30)}»`;
        });
      const alMenu = async () => {
        await p.goto(`${ORIGEN}/m/${mesa.codigo}/menu`, { waitUntil: 'load' });
        await laCampana.waitFor({ timeout: 20_000 });
      };
      const alPlatillo = async () => {
        await alMenu();
        // Con el teclado: un aviso puede estar encima de la tarjeta.
        await p.getByRole('button', { name: /^Ver Guacamole de la casa/ }).first().press('Enter');
        await flecha.waitFor({ timeout: 20_000 });
      };
      /** «Mi mesa», con el teclado por lo mismo. */
      const aMiMesa = async () => {
        await alMenu();
        await p.getByRole('button', { name: BARRA }).first().press('Enter');
        await flecha.waitFor({ timeout: 20_000 });
      };
      const tamanos = [
        { width: 320, height: 568, l: 100 },
        { width: 320, height: 568, l: 200 },
        { width: 390, height: 844, l: 100 },
        { width: 390, height: 844, l: 200 },
      ];
      /**
       * Los tamaños en que el toque de la salida se lo queda otro. Se carga una vez y se cambia de tamaño: una carga por
       * tamaño se pasaba de las 120 peticiones por minuto que se le dejan a un comensal.
       */
      const tapada = async (ir, salida, alto = 0) => {
        const malos = [];
        await p.setViewportSize({ width: tamanos[0].width, height: tamanos[0].height });
        await margen(alto);
        await ir();
        for (const t of tamanos) {
          await p.setViewportSize({ width: t.width, height: t.height });
          await letra(t.l);
          // El aviso llega con la mesa y, al cambiar la letra o el margen, se recoloca.
          await avisos.waitFor({ timeout: 20_000 });
          await hasta(async () => (await seLoQueda(salida)) === '');
          const quien = await seLoQueda(salida);
          if (quien) malos.push(`${t.width}px ${t.l} %: ${quien}`);
        }
        await margen(0);
        return malos;
      };
      const acompanante = async (alias) => {
        const otro = await ComensalHttp.sentar(servidor, personal, mesa);
        await otro.http.pedir('PATCH', '/miembro', { alias });
      };
      await acompanante('Beto');
      const agregar = p.getByRole('button', { name: /^Agregar · / });
      const miOrden = p.getByRole('button', { name: /^Ver mi orden/ });
      /** Recorre el platillo hasta abajo: se desplaza su capa, no la ventana. */
      const alFinal = () =>
        agregar.evaluate((boton) => {
          for (let e = boton; e; e = e.parentElement) e.scrollTop = e.scrollHeight;
        });
      for (const cuantos of ['un aviso', 'dos avisos']) {
        if (cuantos === 'dos avisos') await acompanante('Carla');
        await alMenu();
        await p.getByText(cuantos === 'un aviso' ? 'Entró Beto' : 'Entró Carla').waitFor({ timeout: 30_000 });
        const enElMenu = await tapada(alMenu, laCampana);
        // @ac AC-42.15
        comprobar(`w. con ${cuantos}, la campana del menú recibe su toque`, enElMenu.length === 0, enElMenu.join('; '));
        const enElPlatillo = await tapada(alPlatillo, flecha);
        // @ac AC-42.15
        comprobar(`w. con ${cuantos}, la flecha del platillo recibe su toque`, enElPlatillo.length === 0, enElPlatillo.join('; '));
        const enMiMesa = [...(await tapada(aMiMesa, flecha)).map((t) => `la flecha, ${t}`), ...(await tapada(aMiMesa, laCampana)).map((t) => `la campana, ${t}`)];
        // @ac AC-50.25
        comprobar(`w. con ${cuantos}, la flecha y la campana de «Mi mesa» reciben su toque`, enMiMesa.length === 0, enMiMesa.join('; '));
        if (cuantos !== 'un aviso') continue;
        // La fila de arriba no se va al bajar (T-4.150): con el platillo recorrido, sus dos botones siguen libres.
        const abajo = [];
        await p.setViewportSize({ width: 390, height: 844 });
        await letra(100);
        await alPlatillo();
        await p.getByText('Entró Beto').waitFor({ timeout: 30_000 });
        for (const [width, height, l] of [[390, 844, 100], [320, 568, 200], [844, 390, 100]]) {
          await p.setViewportSize({ width, height });
          await letra(l);
          await pintado();
          await alFinal();
          for (const [cual, boton] of [['la flecha', flecha], ['«Ver mi orden»', miOrden]]) {
            await hasta(async () => (await seLoQueda(boton)) === '');
            const quien = await seLoQueda(boton);
            if (quien) abajo.push(`${width}×${height} al ${l} %, ${cual}: ${quien}`);
          }
        }
        // @ac AC-42.15
        comprobar('w. con un aviso y el platillo recorrido hasta abajo, la flecha y «Ver mi orden» reciben su toque', abajo.length === 0, abajo.join('; '));
        await p.setViewportSize({ width: 390, height: 844 });
        await letra(100);
      }
      // Con la pantalla a la vista, sin volver a cargarla.
      const sitio = () => p.evaluate(() => document.documentElement.style.getPropertyValue('--bajo-la-salida'));
      const caja = () =>
        avisos.evaluate((e) => {
          const r = e.getBoundingClientRect();
          return { top: Math.round(r.top), bottom: Math.round(r.bottom), alto: window.innerHeight };
        });
      const conElMenu = async (width, height, l) => {
        await p.setViewportSize({ width, height });
        await alMenu();
        await letra(l);
        await avisos.waitFor({ timeout: 20_000 });
        await hasta(async () => (await seLoQueda(laCampana)) === '');
      };

      await conElMenu(390, 844, 100);
      const quieto = `${(await caja()).top} px (${await sitio()})`;
      const saltos = [];
      let masAbajo = 0;
      for (const y of [120, 400, 900, 100_000]) {
        await p.evaluate((v) => window.scrollTo(0, v), y);
        await espera(250);
        masAbajo = Math.max(masAbajo, await p.evaluate(() => window.scrollY));
        await pintado();
        const ahora = `${(await caja()).top} px (${await sitio()})`;
        if (ahora !== quieto) saltos.push(`en ${y}: ${ahora}`);
      }
      // @ac AC-42.15
      comprobar('w. al recorrer el menú el aviso se queda donde estaba', saltos.length === 0 && masAbajo > 400, `bajó ${masAbajo} px; de ${quieto}; ${saltos.join('; ')}`);

      const girado = [];
      await p.evaluate(() => window.scrollTo(0, 0));
      for (const [width, height, l] of [[844, 390, 100], [320, 568, 200], [390, 844, 100], [667, 375, 200]]) {
        await p.setViewportSize({ width, height });
        await letra(l);
        await hasta(async () => (await seLoQueda(laCampana)) === '');
        const quien = await seLoQueda(laCampana);
        if (quien) girado.push(`${width}×${height} al ${l} %: ${quien}`);
      }
      // @ac AC-42.15
      comprobar('w. al girar el teléfono o cambiar la letra con el aviso puesto se vuelve a medir', girado.length === 0, girado.join('; '));

      await conElMenu(390, 844, 100);
      const tarjeta = p.getByRole('button', { name: /^Ver Chile en nogada/ }).last();
      // Las categorías se pintan al acercarse (`content-visibility`): en WebKit, `scrollIntoViewIfNeeded` no movía el menú. Se trae
      // la tarjeta al centro hasta que el menú se queda quieto.
      let recorrido = 0;
      await hasta(async () => {
        await tarjeta.evaluate((b) => b.scrollIntoView({ block: 'center' }));
        await pintado();
        const y = await p.evaluate(() => Math.round(window.scrollY));
        const quieto = y > 0 && y === recorrido;
        recorrido = y;
        return quieto;
      });
      await p.evaluate(() => {
        window.__sitios = [];
        let de = document.documentElement.style.getPropertyValue('--bajo-la-salida');
        new MutationObserver(() => {
          const a = document.documentElement.style.getPropertyValue('--bajo-la-salida');
          if (a !== de) window.__sitios.push((de = a));
        }).observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
      });
      await tarjeta.press('Enter');
      await flecha.waitFor({ timeout: 20_000 });
      await espera(700);
      const alAbrir = await p.evaluate(() => window.__sitios.splice(0));
      const enLaFlecha = await seLoQueda(flecha);
      await flecha.press('Enter');
      await flecha.waitFor({ state: 'detached', timeout: 20_000 });
      await espera(700);
      const alVolver = await p.evaluate(() => window.__sitios.splice(0));
      const despues = await p.evaluate(() => Math.round(window.scrollY));
      // @ac AC-42.15
      comprobar(
        'w. abrir un platillo con el menú recorrido y volver mueve el aviso una vez y no mueve el menú',
        recorrido > 0 && despues === recorrido && alAbrir.length <= 1 && alVolver.length <= 1 && enLaFlecha === '',
        `menú en ${recorrido} y luego ${despues}; al abrir ${JSON.stringify(alAbrir)}, al volver ${JSON.stringify(alVolver)}; ${enLaFlecha}`,
      );

      const sinAlcanzar = async () => {
        const malos = [];
        const c = await caja();
        if (c.bottom > c.alto) malos.push(`la caja acaba en ${c.bottom} de ${c.alto}`);
        const botones = avisos.getByRole('button');
        for (let i = 0; i < (await botones.count()); i += 1) {
          await botones.nth(i).evaluate((b) => b.scrollIntoView({ block: 'nearest' }));
          if (await seLoQueda(botones.nth(i))) malos.push(`el botón ${i + 1}`);
        }
        return malos;
      };
      const enBaja = [];
      for (const [width, height] of [[320, 568], [667, 375]]) {
        await conElMenu(width, height, 200);
        enBaja.push(...(await sinAlcanzar()).map((m) => `menú ${width}×${height}: ${m}`));
        await alPlatillo();
        await letra(200);
        await avisos.waitFor({ timeout: 20_000 });
        await hasta(async () => (await seLoQueda(flecha)) === '');
        enBaja.push(...(await sinAlcanzar()).map((m) => `platillo ${width}×${height}: ${m}`));
      }
      // @ac AC-42.15
      comprobar('w. en una pantalla baja, con la letra al doble y dos avisos, todos sus botones se alcanzan', enBaja.length === 0, enBaja.join('; '));

      await conElMenu(390, 844, 100);
      await irALaMesa(p);
      await avisos.waitFor({ timeout: 20_000 });
      await hasta(async () => (await caja()).top === 0);
      // @ac AC-42.15
      comprobar('w. sin una salida que medir, el aviso va arriba del todo', (await sitio()) === '' && (await caja()).top === 0, `«${await sitio()}», a ${(await caja()).top} px`);
      const bajoLaCamara = 'w. sin salida y con el margen de la cámara, los avisos empiezan debajo de él';
      if (WEBKIT) saltar(bajoLaCamara, 'el margen se finge por el protocolo de depuración de Chromium (CDP)');
      else {
        await margen(47);
        await hasta(async () => (await caja()).top === 47);
        // @ac AC-42.15
        comprobar(bajoLaCamara, (await caja()).top === 47, `a ${(await caja()).top} px`);
        await margen(0);
      }

      if (WEBKIT) saltar('w. y con el margen de la cámara del iPhone', 'el margen se finge por el protocolo de depuración de Chromium (CDP)');
      else {
        const conMargen = [...(await tapada(alMenu, laCampana, 47)), ...(await tapada(alPlatillo, flecha, 47)), ...(await tapada(aMiMesa, laCampana, 47))];
        // @ac AC-42.15
        comprobar('w. y con el margen de la cámara del iPhone', conMargen.length === 0, conMargen.join('; '));
      }
      await p.setViewportSize({ width: 390, height: 844 });
      await letra(100);
      await alPlatillo();
      await avisos.waitFor();
      const estaBien = avisos.getByRole('button', { name: 'Está bien' }).first();
      // @ac AC-42.15
      comprobar('w. y el aviso sigue a la mano', (await seLoQueda(estaBien)) === '', await seLoQueda(estaBien));
      // Sin el hueco de la salida, como antes: el aviso se la queda (sin esto los de arriba saldrían verdes sin probar nada).
      await p.evaluate(() => document.documentElement.style.setProperty('--bajo-la-salida', '0px'));
      await hasta(async () => (await seLoQueda(flecha)) !== '');
      comprobar('w. control: sin el hueco de la salida, el aviso se queda con el toque', (await seLoQueda(flecha)) !== '');
      await alPlatillo();
      await avisos.waitFor();
      await espera(700);
      await flecha.tap({ timeout: 5000 }).catch(() => {});
      // @ac AC-42.15
      comprobar('w. un toque de verdad en la flecha regresa al menú con el aviso a la vista', await laCampana.waitFor({ timeout: 5000 }).then(() => true, () => false));
      // Con tres avisos la pila es alta: ni baja por una salida que no se ve, ni llega al botón de abajo del platillo.
      await acompanante('Dani');
      const libreConTres = async (boton, preparar) => {
        const malos = [];
        await p.getByText('Entró Dani').waitFor({ timeout: 30_000 });
        for (const [width, height] of [[320, 568], [360, 640]]) {
          await p.setViewportSize({ width, height });
          await preparar?.();
          await hasta(async () => (await seLoQueda(boton)) === '');
          const quien = await seLoQueda(boton);
          if (quien) malos.push(`${width}×${height}: ${quien}`);
        }
        return malos;
      };
      await p.setViewportSize({ width: 320, height: 568 });
      await p.goto(`${ORIGEN}/m/${mesa.codigo}/platillo/00000000-0000-4000-8000-000000000000`, { waitUntil: 'load' });
      await p.getByRole('heading', { name: 'Este platillo ya no está en el menú' }).waitFor({ timeout: 20_000 });
      const sinPlatillo = await libreConTres(flecha);
      // @ac AC-42.15
      comprobar('w. con tres avisos, el «Volver al menú» de un platillo que ya no existe recibe su toque', sinPlatillo.length === 0, sinPlatillo.join('; '));
      await p.setViewportSize({ width: 320, height: 568 });
      await alPlatillo();
      const alFondo = await libreConTres(agregar, alFinal);
      // @ac AC-42.15
      comprobar('w. con tres avisos y el platillo recorrido hasta abajo, «Agregar» recibe su toque', alFondo.length === 0, alFondo.join('; '));
      // La pila no se encoge hasta no enseñar nada: aunque la salida esté muy abajo, deja ver una tarjeta entera (40dvh).
      await p.setViewportSize({ width: 320, height: 568 });
      await alPlatillo();
      await p.getByText('Entró Dani').waitFor({ timeout: 30_000 });
      await pintado();
      const primera = await avisos.evaluate((pila) => {
        const caben = pila.getBoundingClientRect();
        const t = [...pila.children].map((e) => e.getBoundingClientRect()).find((r) => r.height > 0);
        return t ? { alto: Math.round(t.height), sobra: Math.round(Math.min(caben.bottom, window.innerHeight) - t.bottom) } : null;
      });
      // @ac AC-42.15
      comprobar('w. con tres avisos en una pantalla baja, la pila deja ver una tarjeta entera', Boolean(primera) && primera.sobra >= 0, JSON.stringify(primera));
      await p.setViewportSize({ width: 390, height: 844 });
      // «No pudimos subir a tu orden» (y las notas perdidas) van en la misma pila: llegan en el historial de `/m/mesa`.
      await p.goto(`${ORIGEN}/m/mesa/menu`, { waitUntil: 'load' });
      await laCampana.waitFor({ timeout: 20_000 }).catch(async (e) => {
        throw new Error(`sin la campana en /m/mesa/menu; se ve: ${(await p.locator('body').innerText()).slice(0, 200)} · ${e.message.split('\n')[0]}`);
      });
      await p.evaluate(() => window.history.replaceState({ usr: { noSubieron: ['Guacamole de la casa'] }, key: 'w', idx: 0 }, ''));
      await p.reload({ waitUntil: 'load' });
      await p.getByText(/No pudimos subir a tu orden/).waitFor({ timeout: 20_000 });
      const noSubio = await tapada(async () => {
        await p.reload({ waitUntil: 'load' });
        await laCampana.waitFor({ timeout: 20_000 });
      }, laCampana);
      // @ac AC-42.15
      comprobar('w. y con «No pudimos subir a tu orden», también', noSubio.length === 0, noSubio.join('; '));
    } finally {
      await contexto.close();
      if ((await personal.mesa(mesa.numero)).sesion_id) await personal.liberar(mesa.numero);
    }
  };

  // ── x. el «+» del menú: un renglón, sin mover el menú (T-4.149) ──────────
  const pasoX = async () => {
    decir('x. el «+» del menú suma en un renglón, también si la respuesta se pierde, y el menú no se mueve');
    const mesa = servidor.mesas()[3];
    const [uno, dos, tres] = ['Guacamole de la casa', 'Tostadas de atún', 'Esquites con tuétano'];
    /** «renglones piezas» de ese platillo en la sesión abierta de la mesa. */
    const enLaBase = (platillo) =>
      servidor.sql(`select count(*) || ' ' || coalesce(sum(i.cantidad), 0) from item_orden i join orden_personal o on o.id = i.orden_id join sesion_grupal s on s.id = o.sesion_id join mesa m on m.id = s.mesa_id join restaurante r on r.id = m.restaurante_id join platillo p on p.id = i.platillo_id where r.slug = '${SLUG}' and m.numero = ${mesa.numero} and s.estado in ('activa', 'lista_para_enviar') and p.nombre = '${platillo}'`).trim();
    const contexto = await contextoNuevo(navegador);
    try {
      const p = await contexto.newPage();
      await p.goto(`${ORIGEN}/m/${mesa.codigo}/menu`, { waitUntil: 'load' });
      await unirseEnPantalla(p, (await personal.darEntrada(mesa.numero)).cifras);
      await campana(p).waitFor({ timeout: 20_000 });
      const mas = (platillo) => p.getByRole('button', { name: `Agregar ${platillo}` });
      const tarjeta = (platillo) => p.locator('[data-platillo]', { has: mas(platillo) });
      const numero = (platillo) => tarjeta(platillo).locator('[aria-live="polite"]');
      const dice = (platillo, n) => esperarA(async () => (await numero(platillo).innerText()).trim() === String(n), { plazo: 20_000 });
      const barraDice = (inicio) => p.getByRole('button', { name: inicio }).first().waitFor({ timeout: 20_000 }).then(() => true, () => false);
      // Sólo lo que se ve: fuera de la vista WebKit da a las tarjetas un alto provisional (`content-visibility`).
      const sitio = () => p.evaluate(() => JSON.stringify([Math.round(window.scrollY), ...[...document.querySelectorAll('[data-platillo]')].map((e) => e.getBoundingClientRect()).filter((r) => r.bottom > 0 && r.top < window.innerHeight).map((r) => [Math.round(r.top), Math.round(r.height)])]));
      const enChico = async () => {
        await p.setViewportSize({ width: 320, height: 568 });
        await p.evaluate(() => document.documentElement.style.setProperty('font-size', '200%', 'important'));
        await tarjeta(uno).scrollIntoViewIfNeeded();
        await espera(300);
        const alto = await tarjeta(uno).evaluate((e) => Math.round(e.getBoundingClientRect().height));
        await p.evaluate(() => document.documentElement.style.removeProperty('font-size'));
        await p.setViewportSize({ width: 390, height: 844 });
        return alto;
      };

      const chicoSin = await enChico();
      // Sin recargar, WebKit deja en las tarjetas fuera de la vista tamaños de la letra grande, y se ven «moverse» al tocar.
      await p.reload({ waitUntil: 'load' });
      await campana(p).waitFor({ timeout: 20_000 });
      await mas(uno).waitFor({ timeout: 20_000 });
      await mas(uno).evaluate((e) => e.scrollIntoView({ block: 'center' }));
      await espera(500);
      const antes = await sitio();
      await mas(uno).click();
      const puesto = (await dice(uno, 1)) && (await barraDice(/^1 platillo ·/));
      await espera(300);
      const despues = await sitio();
      // @ac AC-50.1
      comprobar('x. al tocar «+» aparece «− 1 +», la barra lo cuenta y el menú no se mueve ni un píxel', puesto && antes === despues, puesto ? `antes ${antes.slice(0, 120)} · después ${despues.slice(0, 120)}` : 'no apareció');
      const chicoCon = await enChico();
      // @ac AC-50.1
      comprobar('x. a 320 px y con la letra al doble, la tarjeta mide lo mismo con «+» que con «− 1 +»', chicoSin === chicoCon, `${chicoSin} y ${chicoCon} px`);

      await mas(uno).evaluate((e) => e.scrollIntoView({ block: 'center' }));
      await numero(uno).evaluate((e) => {
        window.__vistos = [];
        new MutationObserver(() => window.__vistos.push(Number(e.textContent))).observe(e, { childList: true, characterData: true, subtree: true });
      });
      for (let i = 0; i < 9; i += 1) await mas(uno).click();
      const diez = (await dice(uno, 10)) && (await esperarA(async () => enLaBase(uno) === '1 10', { plazo: 20_000 }));
      const vistos = await p.evaluate(() => window.__vistos);
      const bajo = vistos.some((n, i) => i > 0 && n < vistos[i - 1]);
      // @ac AC-50.1
      comprobar('x. diez toques seguidos dejan un renglón de diez piezas, y el número nunca baja', diez && !bajo, `en la base ${enLaBase(uno)}; se vio ${vistos.join(', ')}`);
      await p.getByRole('button', { name: `Quitar uno de ${uno}` }).click();
      // @ac AC-50.1
      comprobar('x. «−» baja una pieza del mismo renglón', (await dice(uno, 9)) && (await esperarA(async () => enLaBase(uno) === '1 9', { plazo: 20_000 })), enLaBase(uno));

      /** El primer envío que cumpla `cual` llega a la API y su respuesta se pierde. Devuelve con qué claves salió. */
      const perder = (cual, { sinClave = false } = {}) => {
        const claves = [];
        proxy.estado.alMandar = (r) => {
          if (!cual(r)) return undefined;
          if (sinClave) delete r.headers['idempotency-key'];
          claves.push(r.headers['idempotency-key']);
          return claves.length === 1 ? 'despues' : undefined;
        };
        return claves;
      };
      const esAgregar = (r) => r.method === 'POST' && r.url === '/api/v1/p/orden/items';
      const esSubir = (r) => r.method === 'PATCH' && r.url.startsWith('/api/v1/p/orden/items/');

      perder(esAgregar);
      await mas(dos).click();
      const creado = (await dice(dos, 1)) && (await esperarA(async () => enLaBase(dos) === '1 1', { plazo: 20_000 }));
      await espera(1000);
      // @ac AC-50.5
      comprobar('x. se pierde la respuesta del primer «+»: queda un renglón de una pieza y la tarjeta dice 1', creado && enLaBase(dos) === '1 1', `en la base ${enLaBase(dos)}`);
      perder(esSubir);
      await mas(dos).click();
      const subido = (await dice(dos, 2)) && (await esperarA(async () => enLaBase(dos) === '1 2', { plazo: 20_000 }));
      await espera(1000);
      // @ac AC-50.5
      comprobar('x. se pierde la respuesta al subir la cantidad: quedan dos piezas, no tres', subido && enLaBase(dos) === '1 2', `en la base ${enLaBase(dos)}`);

      const control = 'x. control: sin la clave, el «+» cuya respuesta se pierde deja dos renglones';
      if (WEBKIT) saltar(control, 'este motor no reenvía un POST cuya conexión se cae');
      else {
        perder(esAgregar, { sinClave: true });
        await mas(tres).click();
        comprobar(control, await esperarA(async () => enLaBase(tres) === '2 2', { plazo: 20_000 }), `en la base ${enLaBase(tres)}`);
      }

      // Sin red, ni para leer (con una lectura buena el aviso se iría): va sobre la barra, y la lista deja sitio para los dos.
      proxy.estado.alMandar = (r) => (r.url.startsWith('/api/v1/p/') ? 'antes' : undefined);
      await mas(tres).click();
      const aviso = p.getByRole('alert').filter({ hasText: /Sin conexión|No sabemos/ });
      const dicho = await aviso.waitFor({ timeout: 20_000 }).then(() => true, () => false);
      const ultimo = p.getByRole('button', { name: /^Agregar / }).last();
      let tapa = 'sin medir';
      await esperarA(async () => {
        await p.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        await espera(200);
        tapa = await ultimo.evaluate((b) => {
          const r = b.getBoundingClientRect();
          const el = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return b.contains(el) ? '' : `${el?.tagName} «${(el?.textContent ?? '').trim().slice(0, 40)}»`;
        });
        return tapa === '';
      }, { plazo: 5000 });
      // @ac AC-50.5
      comprobar('x. lo que no se guardó se dice sobre la barra, y el «+» del último platillo sigue libre', dicho && tapa === '', dicho ? tapa : 'no hubo aviso');

      /**
       * Dos cambios que se anulan: el primero tarda y la respuesta del segundo, que sí quedó, se pierde. Con `sinRed`,
       * además, nada de `/p` llega hasta que se devuelva. La mesa vuelve a dar lo de antes: sólo una relectura forzada lo
       * corrige. El navegador reenvía solo lo que se le cae sin contestar, así que también se corta ese reenvío.
       */
      const idaYVuelta = async (sinRed = false) => {
        let n = 0;
        let reenvioHasta = 0;
        let perdida;
        const yaSePerdio = new Promise((si) => (perdida = si));
        proxy.estado.alMandar = (r) => {
          if (sinRed && reenvioHasta && r.url.startsWith('/api/v1/p/')) return 'antes';
          if (!(r.method === 'PATCH' && r.url.startsWith('/api/v1/p/orden/items/'))) return undefined;
          n += 1;
          if (n === 1) return 700;
          if (n === 2) {
            reenvioHasta = Date.now() + 1000;
            perdida();
            return 'despues';
          }
          return Date.now() < reenvioHasta ? 'antes' : undefined;
        };
        await p.getByRole('button', { name: `Quitar uno de ${dos}` }).click();
        await mas(dos).click();
        await yaSePerdio;
        await espera(1500);
      };
      proxy.estado.alMandar = null;
      await mas(dos).evaluate((e) => e.scrollIntoView({ block: 'center' }));
      await dice(dos, 2);
      await idaYVuelta();
      await espera(1500);
      // @ac AC-50.5
      comprobar('x. «−» y «+» con la segunda respuesta perdida: la tarjeta acaba diciendo lo que dice la base, sin otro toque', (await dice(dos, 2)) && enLaBase(dos) === '1 2', `tarjeta ${await numero(dos).innerText()}, base ${enLaBase(dos)}`);

      const confirmadas = () => servidor.sql(`select count(*) from orden_personal o join sesion_grupal s on s.id = o.sesion_id join mesa m on m.id = s.mesa_id join restaurante r on r.id = m.restaurante_id where r.slug = '${SLUG}' and m.numero = ${mesa.numero} and s.estado in ('activa', 'lista_para_enviar') and o.estado <> 'armando'`).trim();
      await idaYVuelta(true);
      const seVeia = (await numero(dos).innerText()).trim();
      await p.getByRole('button', { name: BARRA }).first().click();
      const confirmar = p.getByRole('button', { name: /^Confirmar mi orden/ });
      await espera(700); // una página recién abierta no atiende toques en 600 ms
      proxy.estado.alMandar = null; // vuelve la red, y se toca antes de que algo relea solo
      await confirmar.click();
      const noAlDia = await p.getByText('Tu orden no estaba al día. Revísala antes de confirmar.').waitFor({ timeout: 20_000 }).then(() => true, () => false);
      // @ac AC-50.5
      comprobar('x. al volver la red tras perder la respuesta, «Confirmar» primero lee: enseña lo que hay y no confirma otra cantidad', seVeia === '1' && noAlDia && confirmadas() === '0', `se veía ${seVeia}; confirmadas ${confirmadas()}; aviso ${noAlDia}`);
      await espera(700);
      await confirmar.click();
      // @ac AC-50.5
      comprobar('x. el siguiente toque sí confirma, con la cantidad que ya se ve', (await esperarA(async () => confirmadas() === '1', { plazo: 20_000 })) && enLaBase(dos) === '1 2', `confirmadas ${confirmadas()}, base ${enLaBase(dos)}`);
    } finally {
      proxy.estado.alMandar = null;
      await contexto.close();
      const { sesion_id } = await personal.mesa(mesa.numero);
      if (sesion_id) {
        const confirmados = servidor.sql(`select i.id from item_orden i join orden_personal o on o.id = i.orden_id where o.sesion_id = '${sesion_id}' and o.estado = 'enviada'`).trim();
        for (const item of confirmados.split('\n').filter(Boolean)) await personal.http.pedir('POST', `/items/${item}/cancelar`, { sesion_id });
        await personal.liberar(mesa.numero);
      }
    }
  };

  // ── y. la cuenta atrás de la llamada es de toda la mesa (T-4.151) ─────────
  const pasoY = async () => {
    decir('y. llama uno y toda la mesa lo lee, con el reloj del teléfono mal; una llamada sin respuesta se aclara');
    const [mesa, otra] = [servidor.mesas()[3], servidor.mesas()[4]];
    const llamadas = (m) =>
      Number(servidor.sql(`select count(*) from llamada_mesero l join sesion_grupal s on s.id = l.sesion_id join mesa m on m.id = s.mesa_id join restaurante r on r.id = m.restaurante_id where r.slug = '${SLUG}' and m.numero = ${m.numero}`));
    const contextos = [];
    const sentar = async (m, reloj, serviceWorkers) => {
      const contexto = await contextoNuevo(navegador, serviceWorkers);
      contextos.push(contexto);
      const p = await contexto.newPage();
      if (reloj !== undefined) await p.clock.install({ time: Date.now() + reloj });
      await p.goto(`${ORIGEN}/m/${m.codigo}/menu`, { waitUntil: 'load' });
      await unirseEnPantalla(p, (await personal.darEntrada(m.numero)).cifras);
      await campana(p).waitFor({ timeout: 20_000 });
      await p.locator('#app:not([inert])').waitFor({ timeout: 10_000 });
      return p;
    };
    try {
      // En WebKit `page.route` no ve lo que pide una página con *service worker*, y a Beto se le retrasan sus peticiones.
      const beto = await sentar(mesa, undefined, WEBKIT ? 'block' : 'allow');
      const ana = await sentar(mesa, 10 * 60_000);
      comprobar('control: el reloj del teléfono de Ana va 10 minutos adelantado', (await ana.evaluate(() => Date.now())) - Date.now() > 590_000);
      const hojaDeAna = await abrirCampana(ana);
      comprobar('antes de que nadie llame, Ana puede llamar', await hojaDeAna.getByRole('button', { name: 'Llamar al mesero' }).isEnabled());
      /** El alto del renglón de llamar a 390 px y a 320 px con la letra al 200 %. */
      const altosDelRenglon = async () => {
        const renglon = hojaDeAna.getByRole('region', { name: 'Llamar al mesero' });
        const letra = () => renglon.getByRole('button').evaluate((b) => parseFloat(getComputedStyle(b).fontSize));
        const alto = async () => {
          await espera(300);
          return (await renglon.boundingBox()).height;
        };
        // Con menos movimiento queda 1 ms de transición en cada nivel y la letra baja uno por cuadro (`verificar-letra.mjs`).
        await ana.evaluate(() => {
          const hoja = new CSSStyleSheet();
          hoja.replaceSync('*, *::before, *::after { transition: none !important; }');
          document.adoptedStyleSheets = [...document.adoptedStyleSheets, hoja];
        });
        const antes = ana.viewportSize();
        const chica = await letra();
        const enGrande = await alto();
        await ana.setViewportSize({ width: 320, height: 693 });
        await ana.evaluate(() => document.documentElement.style.setProperty('font-size', '200%', 'important'));
        await esperarA(async () => (await letra()) >= 2 * chica - 0.5);
        const conLetra = await alto();
        await ana.evaluate(() => document.documentElement.style.removeProperty('font-size'));
        await esperarA(async () => (await letra()) <= chica + 0.5);
        await ana.setViewportSize(antes);
        return [enGrande, conLetra];
      };
      const altosAntes = await altosDelRenglon();
      // Con 1.5 s de ida y de vuelta, la mesa trae su llamada con un final posterior al que contó su toque.
      let retrasadas = 0;
      const conRetraso = async (ruta) => {
        retrasadas += 1;
        await espera(1500);
        const respuesta = await ruta.fetch();
        await espera(1500);
        await ruta.fulfill({ response: respuesta }).catch(() => undefined);
      };
      const lentas = ['**/api/v1/p/llamar-mesero', '**/api/v1/p/sesion'];
      for (const lenta of lentas) await beto.route(lenta, conRetraso);
      const hojaDeBeto = await llamarAlMesero(beto);
      const vistas = [];
      const hasta = Date.now() + 9_000;
      while (Date.now() < hasta) {
        const texto = (await hojaDeBeto.locator('[data-cuenta]').allTextContents())[0];
        const cifra = /(\d+):(\d\d)/.exec(texto ?? '');
        if (cifra) vistas.push(Number(cifra[1]) * 60 + Number(cifra[2]));
        await espera(100);
      }
      for (const lenta of lentas) await beto.unroute(lenta, conRetraso);
      comprobar('control: la llamada de Beto y la lectura de su mesa llegaron tarde', retrasadas >= 2 && vistas.length > 20, `${retrasadas} retrasadas, ${vistas.length} cifras leídas`);
      const subio = vistas.findIndex((v, i) => i > 0 && v > vistas[i - 1]);
      // @ac AC-50.15
      comprobar('la cifra de quien llamó nunca sube', subio === -1, subio === -1 ? '' : `de ${vistas[subio - 1]} a ${vistas[subio]} segundos`);
      const cuenta = hojaDeAna.locator('[data-cuenta]');
      const leyo = await esperarA(async () => /^Otra llamada en 2:[45]\d$/.test((await cuenta.first().textContent({ timeout: 500 })) ?? ''), { plazo: 20_000 });
      // @ac AC-50.15
      comprobar('Ana lee «Mesero avisado» y «Otra llamada en 2:…» con la hora del servidor, sin haber llamado', leyo && (await hojaDeAna.getByText('Mesero avisado', { exact: true }).count()) === 1, (await cuenta.allTextContents()).join(' | ') || 'no dice nada');
      const altosDespues = await altosDelRenglon();
      // @ac AC-50.15
      comprobar('el renglón mide lo mismo antes y después de avisar, a 390 px y a 320 con la letra al 200 %', altosAntes[1] > altosAntes[0] + 20 && altosAntes.every((alto, i) => Math.abs(alto - altosDespues[i]) < 1), `antes ${altosAntes.map(Math.round)}, después ${altosDespues.map(Math.round)}`);
      // @ac AC-50.15
      comprobar('y su botón de llamar ya no se puede tocar', (await hojaDeAna.getByRole('button', { name: 'Llamar al mesero' }).count()) === 0 && (await hojaDeAna.getByRole('button', { name: /^Mesero avisado/ }).isDisabled()));

      const carla = await sentar(otra);
      let cortadas = 0;
      proxy.estado.alMandar = (r) => (r.method === 'POST' && r.url === '/api/v1/p/llamar-mesero' ? ((cortadas += 1), 'despues') : undefined);
      const hojaDeCarla = await llamarAlMesero(carla);
      const avisado = await esperarA(async () => (await hojaDeCarla.getByRole('button', { name: /^Mesero avisado/ }).count()) === 1, { plazo: 20_000 });
      comprobar('control: la llamada de Carla llegó al servidor y su respuesta se perdió', cortadas > 0 && llamadas(otra) === 1, `${cortadas} cortadas, ${llamadas(otra)} llamadas`);
      await espera(1_000); // la petición cortada ya terminó de fallar
      // La hoja esconde el aviso de duda mientras corre la cuenta: se mira en «Mi mesa».
      await carla.keyboard.press('Escape');
      await hojaDeCarla.waitFor({ state: 'detached' });
      await (await abrirMiMesa(carla)).waitFor();
      // @ac AC-50.15
      comprobar('la llamada sin respuesta termina en «Mesero avisado», y ni «Mi mesa» dice «No sabemos si…»', avisado && (await carla.getByText(/tu mesero recibió el aviso/).count()) === 0, (await carla.getByRole('alert').allTextContents()).join(' | '));
    } finally {
      proxy.estado.alMandar = null;
      for (const contexto of contextos) await contexto.close();
      for (const m of [mesa, otra]) if ((await personal.mesa(m.numero)).sesion_id) await personal.liberar(m.numero);
    }
  };

  /** Lo que no depende de nada de antes: cada paso trae sus teléfonos y deja su mesa libre. */
  const segundaMitad = async () => {
    await pasoY();
    await pasoN();
    await pasoV();
    await pasoW();
    await pasoX();
    await pasoF();
    await textosLegalesSinCopia(navegador, codigo);
    decir('q. un menú viejo no regresa (T-4.125)');
    const medido = await medirMenuViejo(servidor, { vueltas: 1 });
    const [vieron, ocasiones, regresaron] = ['vieron', 'conLoViejoVivo', 'regresaron'].map((que) => sumar(medido, 'perfil', que));
    const elControl = sumar(medido, 'control', 'regresaron');
    comprobar('control: sin la caché del navegador, un platillo agotado sí vuelve a verse disponible', ocasiones > 0 && elControl > 0, `${ocasiones} ocasiones, ${elControl} regresos`);
    // @ac AC-04.4
    comprobar('con su perfil en disco, con y sin el service worker al mando, lo que ya se vio agotado no regresa', vieron > 0 && regresaron === 0, `${regresaron} de ${vieron}`);
  };

    if (SOLO_F || SOLO_N || SOLO_V || SOLO_W || SOLO_X || SOLO_Y) {
      await (SOLO_F ? pasoF : SOLO_N ? pasoN : SOLO_V ? pasoV : SOLO_W ? pasoW : SOLO_X ? pasoX : pasoY)();
      return;
    }
    if (PARTE === '2/2') return await segundaMitad();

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
        return (await sigue(p, p.getByRole('button', { name: BARRA }), menuDeLaCeiba(p))) && new URL(p.url()).pathname === '/m/mesa/menu';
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
        (await sigue(pagina, menuDeLaCeiba(pagina), pagina.getByText(`Mesa ${mesaDos.numero}`, { exact: true }), pagina.getByRole('button', { name: BARRA }))) &&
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
    // ── l. lo que lleva el mole, con red y sin ella (T-4.82) ──
    const idDe = (nombre) => servidor.sql(`select p.id from platillo p join restaurante r on r.id = p.restaurante_id where r.slug = '${SLUG}' and p.nombre = '${nombre}'`);
    const DEL_MOLE = 'Algo de lo que lleva: almendra, cacahuate, ajonjolí, chocolate. No es todo.';
    /** Lo que dice el detalle, en orden: el renglón (si hay) y lo que declaró el restaurante. */
    const loQueDice = async (nombre) => {
      await pm.goto(`${ORIGEN}/m/${codigo}/platillo/${idDe(nombre)}`, { waitUntil: 'load' }).catch(() => {});
      await pm.getByRole('heading', { name: nombre, level: 1 }).waitFor({ timeout: 15000 });
      return pm.locator('article p').evaluateAll((ps) => ps.map((el) => el.textContent.trim()).filter((texto) => /^Algo de lo que|^Contiene|no declaró|No es todo/.test(texto)));
    };
    const comoDebe = ([renglon, contiene, ...mas]) => renglon === DEL_MOLE && /^Contiene: .*Cacahuate/.test(contiene ?? '') && mas.length === 0;
    const moleConRed = await loQueDice('Mole negro de Oaxaca');
    // @ac AC-47.12 AC-47.13
    comprobar('l. el mole dice algo de lo que lleva y que no es todo, encima de «Contiene»', comoDebe(moleConRed), JSON.stringify(moleConRed));
    const sinDato = await loQueDice('Costilla braseada');
    // @ac AC-47.14
    comprobar('l. un platillo sin el dato no lo menciona', sinDato.length === 1 && !/lleva|No es todo/.test(sinDato[0]), JSON.stringify(sinDato));
    await cortarRed(soloMira, true);
    const moleSinRed = await loQueDice('Mole negro de Oaxaca');
    // @ac AC-47.17
    comprobar('l. sin red, con la copia guardada, dice lo mismo', comoDebe(moleSinRed), JSON.stringify(moleSinRed));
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

    // ── l. la entrada que no llegó se pide sola (T-4.106, AC-01.1) ───────────
    decir('l. la entrada no llega y la red vuelve sin avisar: la mesa aparece sola (teléfonos sin copia del menú)');
    {
      const mesa = servidor.mesas()[3];
      // Sin *service worker*: así `page.route` corta lo de la API en los dos motores y `navigator.onLine` sigue en `true`.
      const contexto = await contextoNuevo(navegador, 'block');
      await contexto.addInitScript(() => {
        window.__avisosDeRed = 0;
        window.addEventListener('online', () => (window.__avisosDeRed += 1));
      });
      // Lo que se manda a `entrar` (nunca se imprime): reanudar lleva sólo el código; unirse, además, con qué.
      const entradas = [];
      contexto.on('request', (x) => {
        if (x.url().endsWith('/api/v1/p/sesion/entrar')) entradas.push(Object.keys(JSON.parse(x.postData() ?? '{}')).join());
      });
      let cortadas = 0;
      const cortar = () =>
        contexto.route('**/api/v1/p/**', (ruta) => {
          cortadas += 1;
          return ruta.abort();
        });
      const sinConexion = () => p.getByRole('heading', { name: 'Sin conexión' }).waitFor({ timeout: 15000 }).then(() => cortadas > 0, () => false);
      // El primer reintento es a los 8 s ±20 %: sin tocar la pantalla ni mandar `online`.
      const sola = async (que) => (await que.waitFor({ timeout: 15000 }).then(() => true, () => false)) && (await p.evaluate(() => window.__avisosDeRed)) === 0;
      const p = await contexto.newPage();

      await cortar();
      await p.goto(`${ORIGEN}/m/${mesa.codigo}`, { waitUntil: 'load' });
      comprobar('primer escaneo con la API cortada: sale «Sin conexión»', await sinConexion(), `${cortadas} peticiones cortadas`);
      await contexto.unroute('**/api/v1/p/**');
      const unirme = p.getByRole('button', { name: /^Unirme a la mesa \d+$/ });
      comprobar('sin tocar nada y sin `online`, aparece la mesa con «Unirme»', await sola(unirme));
      comprobar('y lo que salió solo no sentó a nadie', entradas.length === 0 && comensalesDe(mesa) === 0, `${entradas.length} entradas, ${comensalesDe(mesa)} comensales`);

      // Ya en la mesa, y sin recuerdo del menú (con él se vería la copia, que es el paso j).
      await unirseEnPantalla(p, (await personal.darEntrada(mesa.numero)).cifras);
      const laCampana = campana(p); // sólo existe ya sentado
      await laCampana.waitFor({ timeout: 20000 });
      await p.evaluate(() => localStorage.clear());
      entradas.length = 0;
      cortadas = 0;
      await cortar();
      await p.reload({ waitUntil: 'load' });
      comprobar('ya en la mesa, recarga con la API cortada: sale «Sin conexión»', await sinConexion(), `${cortadas} peticiones cortadas`);
      await contexto.unroute('**/api/v1/p/**');
      comprobar('sin tocar nada y sin `online`, vuelve a su mesa', await sola(laCampana));
      comprobar(
        'reanuda: a `entrar` sólo va el código y no se sienta un comensal más',
        entradas.length > 0 && entradas.every((campos) => campos === 'codigo_mesa') && comensalesDe(mesa) === 1,
        `${entradas.join(' | ')}; ${comensalesDe(mesa)} comensales`,
      );
      await contexto.close();
    }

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

    // ── t. el teclado no tapa «Unirme» (T-4.104, AC-42.6; con los textos, T-4.114, AC-49.9) ───────────────────
    decir('t. con el teclado abierto, «Unirme» deja ver las casillas y el botón (visualViewport de mentira: aquí no hay teclado)');
    {
      // `viewport` es la página, `tapa` lo que el teclado y las barras quitan de lo visible y `desplazada` el `offsetTop`.
      // iOS 26 y Android, medidos en simulador (T-4.100); los de 375 y 320 de ancho son supuestos, los dos últimos
      // apretados. Uno corre sin movimiento reducido: recolocar y medir se comportan distinto.
      const elMasChico = { nombre: '320×548', viewport: { width: 320, height: 548 }, tapa: 288 };
      const telefonos = [
        { nombre: '375×667', viewport: { width: 375, height: 667 }, tapa: 310 },
        { nombre: 'iPhone SE apretado', viewport: { width: 375, height: 548 }, tapa: 288 },
        { nombre: 'iPhone 17, iOS 26', viewport: { width: 402, height: 714 }, tapa: 310, movimiento: 'no-preference' },
        { nombre: 'Android', viewport: { width: 412, height: 783 }, tapa: 316, desplazada: 316 },
        elMasChico,
      ];
      const textos = await leerTextosPublicados(servidor);
      const casos = [
        ...telefonos.map((t) => ({ ...t, textos: null })),
        ...telefonos.map((t) => ({ ...t, textos, nombre: `${t.nombre}, con los textos` })),
        { ...elMasChico, textos, tarde: true, nombre: `${elMasChico.nombre}, los textos llegan tarde` },
      ].map((t, i) => ({ movimiento: 'reduce', desplazada: 0, tarde: false, ...t, mesa: servidor.mesas()[4 + (i % 4)] }));
      const enUnTelefono = async (t) => {
        const contexto = await navegador.newContext({ reducedMotion: t.movimiento, viewport: t.viewport, hasTouch: true, locale: 'es-MX', serviceWorkers: 'block' });
        try {
          await contexto.addInitScript(tecladoDeMentira, { tapa: t.tapa, desplazada: t.desplazada });
          let llegan = () => {};
          if (t.textos) await conTextos(contexto, t.textos, t.tarde ? new Promise((sigue) => (llegan = sigue)) : undefined);
          const p = await contexto.newPage();
          await p.goto(`${ORIGEN}/m/${t.mesa.codigo}`, { waitUntil: 'load' });
          const pie = p.getByRole('navigation', { name: 'Textos legales' });
          if (t.textos && !t.tarde) await pie.waitFor({ state: 'attached', timeout: 20_000 });
          await p.getByRole('button', { name: /^Unirme a la mesa \d+$/ }).click({ timeout: 20_000 });
          const hoja = p.getByRole('dialog');
          const campo = hoja.getByLabel('Las seis cifras de la entrada');
          const yaEstaban = comensalesDe(t.mesa);
          const { cifras } = await personal.darEntrada(t.mesa.numero);
          const seVe = async (cuando, conRenglones = t.textos !== null) => {
            await esperarA(async () => (await medirUnirme(p)).abierto);
            // La hoja entra con un resorte que la mueve hacia arriba: sin movimiento reducido se mide cuando terminó.
            await hojaQuieta(p);
            await espera(100);
            const m = await medirUnirme(p);
            const entero = m.abierto && m.sobreElTeclado && m.casillas === 6 && m.fuera === 0 && m.renglones === conRenglones && m.tocables;
            // @ac AC-49.9
            comprobar(`${t.nombre} ${cuando}: seis casillas y «Entrar a la mesa»${conRenglones ? ', y los renglones,' : ''} enteros sobre el teclado`, entero, m.detalle);
            return m;
          };
          await seVe('al abrir', t.textos !== null && !t.tarde);
          if (t.tarde) {
            await campo.pressSequentially(cifras.slice(0, 3));
            llegan();
            await hoja.getByRole('link', { name: 'condiciones' }).waitFor();
            const m = await seVe('cuando llegan');
            comprobar(`${t.nombre}: lo escrito y el foco se quedan`, m.conFoco && (await campo.inputValue()) === cifras.slice(0, 3), `foco ${m.conFoco}`);
          }
          // Con los renglones recién puestos el botón no responde a un toque pegado (600 ms).
          if (t.textos) await espera(700);
          // Unas cifras que no son: sale la frase de error y la hoja crece.
          await campo.fill(cifras === '000000' ? '111111' : '000000');
          await hoja.getByRole('button', { name: 'Entrar a la mesa' }).click();
          await hoja.getByRole('alert').waitFor({ timeout: 10_000 });
          await campo.focus();
          await seVe('con la frase de error');
          await campo.pressSequentially(cifras);
          if (t.textos && t.viewport === telefonos[0].viewport) {
            const otra = contexto.waitForEvent('page');
            await hoja.getByRole('link', { name: 'condiciones' }).click();
            await (await otra).close();
            comprobar(`${t.nombre}: leer las condiciones, en otra pestaña, no pierde las cifras`, (await campo.inputValue()) === cifras && (await hoja.isVisible()));
            await campo.focus();
          }
          const antes = await seVe('con las seis cifras escritas');
          const peticion = p.waitForRequest((r) => new URL(r.url()).pathname === '/api/v1/p/sesion/entrar', { timeout: 10_000 }).catch(() => null);
          await p.touchscreen.tap(antes.centro.x, antes.centro.y);
          const entro = await hoja.waitFor({ state: 'hidden', timeout: 10_000 }).then(() => true, () => false);
          const bajo = await p.evaluate(() => window.__teclado.bajadoAntesDelClick);
          comprobar(
            `${t.nombre}: el primer toque entra, con el teclado abierto y aunque baje antes del \`click\``,
            antes.conFoco && bajo === true && entro && comensalesDe(t.mesa) === yaEstaban + 1,
            `foco ${antes.conFoco}, teclado abajo antes del click ${bajo}, entró ${entro}, comensales ${yaEstaban} → ${comensalesDe(t.mesa)}`,
          );
          const dice = (await peticion)?.headers()['x-carta-conteo'] ?? null;
          const debe = t.textos ? `aviso/${t.textos.aviso.version}` : null;
          // @ac AC-49.11
          comprobar(`${t.nombre}: al unirse ${debe ? 'dice qué aviso se le enseñó' : 'no dice nada de ningún aviso'}`, dice === debe, `«${dice}», y debía «${debe}»`);
        } finally {
          await contexto.close();
        }
      };
      // De dos en dos, cada uno en su mesa.
      for (let i = 0; i < casos.length; i += 2) {
        const finales = await Promise.allSettled(casos.slice(i, i + 2).map(enUnTelefono));
        for (const f of finales) if (f.status === 'rejected') throw f.reason;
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
        const r = await deslizarSobreElEsqueleto(contexto, { ruta: `/m/${mesa.codigo}/menu`, barra: BARRA, dedo: 150 });
        // @ac AC-04.3
        comprobar('en la mesa, 150 px: la página sigue a la misma altura', r.quieta, r.detalle);
      } finally {
        await contexto.close();
      }
    }

    // ── o. «Contar cómo uso el menú» apagado no manda nada (T-4.109) ───────────
    decir('o. el conteo de uso: encendido sale al unirse; apagado, nada');
    for (const encendido of [true, false]) {
      const contexto = await contextoNuevo(navegador);
      const conteos = [];
      contexto.on('request', (r) => {
        if (new URL(r.url()).pathname === '/api/v1/p/eventos') conteos.push(r.method());
      });
      const abrirUnPlatilloYOcultar = async (p) => {
        await p.locator('#app:not([inert])').waitFor({ timeout: 10000 });
        await p.locator('[data-platillo]').first().click();
        await p.waitForURL(/\/platillo\//, { timeout: 10000 });
        await espera(6000); // pasa el turno de 5 s de la cola
        await p.evaluate(() => {
          Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
          document.dispatchEvent(new Event('visibilitychange'));
          window.dispatchEvent(new Event('pagehide'));
        });
        await espera(500);
      };
      try {
        const p = await contexto.newPage();
        await p.goto(`${ORIGEN}/m/${mesaDos.codigo}`, { waitUntil: 'load' });
        await menuDeLaCeiba(p).waitFor({ timeout: 20000 });
        if (!encendido) {
          await (await pieQuieto(p)).click();
          const hoja = p.getByRole('dialog', { name: 'Mis ajustes' });
          const interruptor = hoja.getByRole('switch', { name: 'Contar cómo uso el menú' });
          await interruptor.click();
          // @ac AC-48.9
          comprobar('antes de unirse se apaga desde el pie del menú, sin «Salir de la mesa»', (await interruptor.getAttribute('aria-checked')) === 'false' && (await hoja.getByRole('button', { name: 'Salir de la mesa' }).count()) === 0);
          await hoja.getByRole('button', { name: 'Cerrar mis ajustes' }).click();
          await hoja.waitFor({ state: 'hidden', timeout: 10000 });
        }
        await unirseEnPantalla(p, (await personal.darEntrada(mesaDos.numero)).cifras);
        await abrirUnPlatilloYOcultar(p);
        if (encendido) {
          comprobar('control: encendido, el conteo sí sale a /p/eventos', conteos.length > 0, `${conteos.length} peticiones`);
        } else {
          // @ac AC-48.8
          comprobar('apagado, ninguna petición a /p/eventos: ni lo de antes de unirse, ni lo de después, ni al ocultarse', conteos.length === 0, `${conteos.length} peticiones`);
          // La visita siguiente (una carga nueva): sigue apagado.
          await p.goto(`${ORIGEN}/m/${mesaDos.codigo}/menu`, { waitUntil: 'load' });
          await menuDeLaCeiba(p).waitFor({ timeout: 20000 });
          await abrirUnPlatilloYOcultar(p);
          // @ac AC-48.8
          comprobar('en la visita siguiente sigue apagado y tampoco sale nada', conteos.length === 0, `${conteos.length} peticiones`);
        }
      } finally {
        await contexto.close();
      }
    }

    await menuConMalaRed(navegador, proxy, codigo);
    if (PARTE === undefined) await segundaMitad();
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
// Los `--solo-*` son para depurar un paso: ahí no se cuenta.
const completos = resumirMotor(corridos, SOLO_F || SOLO_N || SOLO_V || SOLO_W || SOLO_X || SOLO_Y ? corridos : PARTE ? PASOS[PARTE] : PASOS['1/2'] + PASOS['2/2']);
if (fallos.length > 0) {
  decir(`\n${fallos.length} comprobación(es) fallaron: ${fallos.join('; ')}`);
  process.exit(1);
}
if (completos) decir('\nPWA verificada.');
