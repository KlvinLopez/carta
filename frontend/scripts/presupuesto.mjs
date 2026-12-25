#!/usr/bin/env node
// Presupuesto del bundle inicial de las dos páginas (T-0.5, T-2.7, T-4.40).
//
// El build saca tres: `index.html`, la carta (comensal y personal); `panel.html`, el panel del operador en su propia
// dirección (ADR-023), y `avisos.html`, «Carta Avisos» (ADR-025 §2), sin Firebase ni Sentry. De cada una mide lo que el navegador descarga para pintar la primera pantalla: los
// <script type="module">, los <link rel="modulepreload"> y las hojas <link rel="stylesheet"> que referencia, más el
// propio HTML. Lo que entra con React.lazy no cuenta: se descarga al navegar. En la carta exige que el personal sea
// su propio trozo (`Area-personal-*.js`; el comensal va en la entrada, T-2.5) y que nada del panel se alcance desde
// `index.html`; en el panel, que cada pantalla sea un trozo, que no traiga manifiesto y que no pida nada de `/assets/`
// (sus trozos van en `/panel-assets/`, ADR-023).
//
// Decisión: el presupuesto es de JS + CSS + HTML. Las fuentes precargadas (≈ 55 KB en woff2) no
// entran en los 250 KB: se sirven con caché de un año y no bloquean el pintado (font-display: swap).
//
// La medida es **gzip (nivel 9)**: es la compresión mínima que garantiza cualquier borde o servidor;
// brotli sale más chico y se imprime sólo como referencia. Límite: 250 KB = 250 × 1024 bytes.
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { archivosDeLaPrecarga, calcularArmazon, listarDist, loQueArrastra } from './armazon.mjs';

const LIMITE_BYTES = 250 * 1024;
const raiz = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// `PRESUPUESTO_DIST` sólo lo usa la prueba de este script (src/presupuesto.test.ts) para apuntar a un dist falso.
const dist = resolve(process.env.PRESUPUESTO_DIST ?? join(raiz, 'dist'));
const indice = join(dist, 'index.html');
const indicePanel = join(dist, 'panel.html');
const indiceAvisos = join(dist, 'avisos.html');

const fallar = (mensaje, codigo = 1) => {
  console.error(mensaje);
  process.exit(codigo);
};

for (const pagina of [indice, indicePanel, indiceAvisos]) {
  if (!existsSync(pagina)) fallar(`No existe ${pagina}. Corre antes: npm --prefix frontend run build`, 2);
}

/** Atributos de una etiqueta sin depender del orden ni de las comillas. */
function atributosDe(etiqueta) {
  const atributos = {};
  for (const m of etiqueta.matchAll(/([A-Za-z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
    atributos[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  }
  return atributos;
}

/** Lo que una página pide para pintar: rutas de sus módulos, `modulepreload` y hojas de estilo. */
function inicialesDe(pagina, html) {
  // Sin comentarios HTML: una etiqueta comentada no se descarga.
  const vivo = html.replace(/<!--[\s\S]*?-->/g, '');
  const rutas = new Set();
  let scriptsModulo = 0;
  for (const [etiqueta, nombre] of vivo.matchAll(/<(script|link)\b[^>]*>/gi)) {
    const a = atributosDe(etiqueta);
    if (nombre.toLowerCase() === 'script') {
      if ((a.type ?? '').toLowerCase() === 'module' && a.src) {
        rutas.add(a.src);
        scriptsModulo += 1;
      }
    } else {
      const rel = (a.rel ?? '').toLowerCase().split(/\s+/);
      if (rel.includes('manifest') && pagina === 'panel.html') fallar('\ndist/panel.html enlaza un manifiesto: el panel no se instala (ADR-023).');
      if ((rel.includes('modulepreload') || rel.includes('stylesheet') || (rel.includes('preload') && a.as === 'style')) && a.href) rutas.add(a.href);
    }
  }
  if (scriptsModulo === 0) fallar(`dist/${pagina} no tiene ningún <script type="module">: ¿la build falló?`, 2);
  return rutas;
}

const html = readFileSync(indice, 'utf8');
const htmlPanel = readFileSync(indicePanel, 'utf8');
const htmlAvisos = readFileSync(indiceAvisos, 'utf8');
const rutas = inicialesDe('index.html', html);
const rutasAvisos = inicialesDe('avisos.html', htmlAvisos);
const rutasPanel = inicialesDe('panel.html', htmlPanel);
// El panel con sesión es un trozo aparte de la página del correo (T-4.58), y todo dueño lo baja antes de ver nada: sin
// sumarlo, ni su peso ni un SDK que se le cuele saldrían en ninguna cuenta.
const conSesion = listarDist(dist).filter((n) => /^panel-assets\/AreaConSesion-[\w-]+\.js$/.test(n));
if (conSesion.length !== 1) fallar(`\nCode splitting roto: se esperaba un dist/panel-assets/AreaConSesion-*.js y hay ${conSesion.length}.`);
for (const entrada of [...rutasPanel].filter((r) => r.endsWith('.js'))) {
  for (const ruta of loQueArrastra(dist, entrada.replace(/^\//, ''), conSesion[0])) rutasPanel.add(`/${ruta}`);
}

/** Ruta absoluta dentro de dist/, o falla si apunta fuera. */
function archivoDe(ruta) {
  const archivo = resolve(dist, ruta.replace(/^\//, ''));
  if (!archivo.startsWith(dist + sep)) fallar(`Una página referencia ${ruta}, fuera de dist/`, 2);
  if (!existsSync(archivo)) fallar(`Una página referencia ${ruta} pero no existe en dist/`, 2);
  return archivo;
}

const gzip = (buf) => gzipSync(buf, { level: 9 }).length;
const brotli = (buf) =>
  brotliCompressSync(buf, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length;
const kb = (n) => (n / 1024).toFixed(1).padStart(7) + ' KB';

/** Imprime la tabla de una página y devuelve su total gzip. */
function medir(titulo, pagina, contenidoHtml, referencias) {
  let totalCrudo = 0;
  let totalGzip = 0;
  let totalBrotli = 0;
  const filas = [];
  const sumar = (contenido, nombre) => {
    const g = gzip(contenido);
    const b = brotli(contenido);
    totalCrudo += contenido.length;
    totalGzip += g;
    totalBrotli += b;
    filas.push(`${kb(contenido.length)}  ${kb(g)}  ${kb(b)}  ${nombre}`);
  };
  for (const ruta of [...referencias].sort()) sumar(readFileSync(archivoDe(ruta)), ruta);
  sumar(Buffer.from(contenidoHtml), `/${pagina}`);
  console.log(titulo);
  console.log('     crudo       gzip     brotli  archivo');
  for (const fila of filas) console.log(fila);
  console.log('-'.repeat(72));
  console.log(`${kb(totalCrudo)}  ${kb(totalGzip)}  ${kb(totalBrotli)}  total`);
  console.log(`Límite (gzip): ${kb(LIMITE_BYTES)}  ·  usado: ${((totalGzip / LIMITE_BYTES) * 100).toFixed(0)} %\n`);
  return totalGzip;
}

const totalGzip = medir('Bundle inicial de la carta (lo que carga la primera pantalla)', 'index.html', html, rutas);
const totalGzipPanel = medir('Bundle inicial del panel (con la sesión, que todo dueño baja)', 'panel.html', htmlPanel, rutasPanel);
const totalGzipAvisos = medir('Bundle inicial de «Carta Avisos»', 'avisos.html', htmlAvisos, rutasAvisos);

// Guarda del SDK de Firebase (T-1.10): pesa ~47 KB gzip y sólo lo necesita `/admin`. Si alguna forma
// de import (estático, `import 'firebase/auth'` con efecto lateral, `export … from`, `require`) lo
// arrastra a la carga inicial, sus URLs (`identitytoolkit`, `firebaseapp`) aparecen en el grafo
// inicial. Se mira el contenido, no el código fuente: no hay sintaxis que lo esquive.
const MARCAS_SDK = ['identitytoolkit', 'firebaseapp'];
// El SDK de Sentry (T-4.2) pesa ~32 KB gzip y sólo entra con `import()` tras la carga, y sólo con DSN: ni la entrada
// ni la precarga del worker pueden llevarlo. Su marca es el nombre del SDK que él mismo escribe en cada sobre.
const MARCAS_SENTRY = ['sentry.javascript'];
const conSdk = [...rutas]
  .map((ruta) => [ruta, readFileSync(archivoDe(ruta), 'utf8')])
  .concat([['/index.html', html]])
  .filter(([, contenido]) => MARCAS_SDK.some((marca) => contenido.includes(marca)))
  .map(([ruta]) => ruta);
const conSentry = [...rutas]
  .map((ruta) => [ruta, readFileSync(archivoDe(ruta), 'utf8')])
  .filter(([, contenido]) => MARCAS_SENTRY.some((marca) => contenido.includes(marca)))
  .map(([ruta]) => ruta);
// En el panel, la configuración de Firebase (con su `authDomain`) sí va en lo que baja todo dueño: su marca del SDK es sólo la del cliente de la API de Google, que la app no escribe.
const conSdkEnElPanel = [...rutasPanel].filter((ruta) => readFileSync(archivoDe(ruta), 'utf8').includes('identitytoolkit'));
const conSentryEnElPanel = [...rutasPanel].filter((ruta) => MARCAS_SENTRY.some((marca) => readFileSync(archivoDe(ruta), 'utf8').includes(marca)));
if (conSdkEnElPanel.length > 0) {
  fallar(`\nEl SDK de Firebase está en la carga inicial del panel (${conSdkEnElPanel.join(', ')}): debe entrar sólo con import() desde admin/acceso/proveedor.ts.`);
}
if (conSentryEnElPanel.length > 0) {
  fallar(`\nEl SDK de Sentry está en la carga inicial del panel (${conSentryEnElPanel.join(', ')}): debe entrar sólo con import().`);
}
if (conSentry.length > 0) {
  fallar(
    `\nEl SDK de Sentry está en la carga inicial (${conSentry.join(', ')}): debe entrar sólo con import() desde observabilidad/index.ts.`,
  );
}
if (conSdk.length > 0) {
  fallar(
    `\nEl SDK de Firebase está en la carga inicial (${conSdk.join(', ')}): debe entrar sólo con import() desde admin/acceso/proveedor.ts.`,
  );
}
// «Carta Avisos» no tiene sesión (ADR-025 §2): ni Firebase ni Sentry, tampoco por `import()`.
const marcasEnAvisos = [...MARCAS_SDK, ...MARCAS_SENTRY];
const deAvisos = [...rutasAvisos].filter((ruta) => marcasEnAvisos.some((marca) => readFileSync(archivoDe(ruta), 'utf8').includes(marca)));
if (deAvisos.length > 0) {
  fallar(`\nLa página de avisos lleva el SDK de Firebase o de Sentry (${deAvisos.join(', ')}).`);
}

const carpetaAssets = join(dist, 'assets');
const carpetaPanel = join(dist, 'panel-assets');
const archivosDe = (carpeta) => (existsSync(carpeta) ? readdirSync(carpeta) : []);

// El panel no pide nada de `/assets/`: tras una marcha atrás, el service worker que queda en su dirección contesta esa
// carpeta desde una caché que un script de la carta de entonces podía escribir.
// Cualquier `assets/` que no sea `panel-assets/`: también un nombre armado al correr, un `.mjs`, un `.wasm` o una imagen.
const PIDE_DE_ASSETS = /(?<![\w-])assets\//;
// La única excepción, por su texto tal como sale del build: `limpieza.ts` compara rutas, no pide nada.
const COMPARA_RUTAS = /startsWith\(`\/assets\/`\)\|\|[\w$]+\.startsWith\(`\/panel-assets\/`\)/g;
const delPanel = [['panel.html', htmlPanel], ['avisos.html', htmlAvisos], ...archivosDe(carpetaPanel).filter((n) => /\.(?:js|css)$/.test(n)).map((n) => [`panel-assets/${n}`, readFileSync(join(carpetaPanel, n), 'utf8')])];
const desdeAssets = delPanel.filter(([, contenido]) => PIDE_DE_ASSETS.test(contenido.replace(COMPARA_RUTAS, ''))).map(([nombre]) => nombre);
if (desdeAssets.length > 0) {
  fallar(`\nEl panel pide archivos de /assets/ (${desdeAssets.join(', ')}): los suyos van en /panel-assets/.`);
}

// Guarda del code splitting: el personal es su propio trozo, fuera de la carga inicial de la carta.
const trozosArea = archivosDe(carpetaAssets).filter((n) => /^Area-.*\.js$/.test(n));
console.log(`Trozos de área (React.lazy): ${trozosArea.length} → ${trozosArea.join(', ') || 'ninguno'}`);
// Por nombre: un `import` estático del personal en la entrada se notaba sólo por el número de trozos.
if (!trozosArea.some((n) => n.startsWith('Area-personal-'))) {
  fallar('\nCode splitting roto: falta dist/assets/Area-personal-*.js (el personal debe ser su propio trozo, no entrar en la carga inicial).');
}
const referenciados = trozosArea.filter((n) => [...rutas].some((r) => r.endsWith('/' + n)));
if (referenciados.length > 0) {
  fallar(`\nCode splitting roto: index.html carga de inicio ${referenciados.join(', ')}.`);
}

// Cada pantalla del panel (Menú en T-1.12; Mesas, Personal y Ajustes en T-1.13) debe ser su propio trozo:
// quitar su `React.lazy` la metería en `Area-*.js` y el panel entero cargaría sus listas, editores y
// formularios aunque la persona no abra esa sección.
for (const [pantalla, prefijo] of [
  ['Menú', 'PantallaMenu'],
  ['Mesas', 'PantallaMesas'],
  ['Personal', 'PantallaPersonal'],
  ['Ajustes', 'PantallaAjustes'],
]) {
  const patron = new RegExp(`^${prefijo}-.*\\.js$`);
  const trozos = archivosDe(carpetaPanel).filter((n) => patron.test(n));
  console.log(`Trozo de la pantalla ${pantalla} (React.lazy): ${trozos.join(', ') || 'ninguno'}`);
  if (trozos.length === 0) {
    fallar(`\nCode splitting roto: falta dist/panel-assets/${prefijo}-*.js (la pantalla ${pantalla} debe cargarse con React.lazy).`);
  }
  for (const [pagina, referencias] of [['index.html', rutas], ['panel.html', rutasPanel]]) {
    if (trozos.some((n) => [...referencias].some((r) => r.endsWith('/' + n)))) {
      fallar(`\nCode splitting roto: ${pagina} carga de inicio ${trozos.join(', ')}.`);
    }
  }
}

// Guarda del trozo del comensal (T-2.7): lo que el worker precarga en el teléfono de cada comensal. Ni el panel
// del operador, ni el SDK de Firebase, ni los datos simulados pueden colarse en ese grafo (ni en el bundle inicial,
// ni en `Area-comensal-*.js` y sus dependencias): con 4G el comensal no debe bajar nada de eso.
const MARCAS_MOCKS = ['Jx3k9QwLmN2pR7sT4vY8zA', 'req-simulado'];
const DEL_PANEL = /(?:^|\/)(?:Area-admin|Area-personal|Pantalla[A-Z]\w*|Asistente|index\.esm)-/;
const archivosDist = listarDist(dist);
// Desde T-2.5 (AC-01.1) el área del comensal va en la entrada (sin `Area-comensal-*.js` propio, un salto de red menos
// en la carga en frío); si alguien la vuelve a hacer perezosa, el trozo aparece y este grafo lo incluye igual.
const grafoComensal = calcularArmazon(dist, archivosDist);
const intrusos = [];
for (const ruta of [...grafoComensal.js, ...grafoComensal.css]) {
  if (DEL_PANEL.test(ruta)) intrusos.push(`${ruta} (trozo de otra área)`);
  if (!ruta.endsWith('.js')) continue;
  const codigo = readFileSync(join(dist, ruta), 'utf8');
  if (MARCAS_SDK.some((marca) => codigo.includes(marca))) intrusos.push(`${ruta} (SDK de Firebase)`);
  if (MARCAS_MOCKS.some((marca) => codigo.includes(marca))) intrusos.push(`${ruta} (datos simulados)`);
  if (MARCAS_SENTRY.some((marca) => codigo.includes(marca))) intrusos.push(`${ruta} (SDK de Sentry)`);
}
if (intrusos.length > 0) {
  fallar(`\nEl grafo del comensal arrastra lo que no es suyo: ${intrusos.join('; ')}.`);
}

// Nada del panel en la carta (ADR-023). La guarda de verdad es `sin-panel.mjs`, que mira el grafo de módulos al
// construir; ésta es la segunda red y mira el resultado: se sigue todo `.js` que la carta nombra desde su entrada y se
// buscan las rutas de la API del panel y las marcas de Firebase.
const MARCAS_DEL_PANEL = ['/api/v1/admin', '/admin/restaurantes', ...MARCAS_SDK];
const NOMBRES_DEL_PANEL = /^(?:panel|Area-admin|Pantalla[A-Z]\w*|Asistente|index\.esm)-/;
const enAssets = new Set(archivosDe(carpetaAssets));
/** Los `.js` y `.css` de `assets/` que la carta acaba pidiendo, siguiendo los nombres que cada `.js` escribe. */
function alcanzablesDesde(referencias) {
  const vistos = new Set();
  const pendientes = [...referencias].map((r) => r.split('/').pop());
  while (pendientes.length > 0) {
    const nombre = pendientes.pop();
    if (vistos.has(nombre) || !enAssets.has(nombre)) continue;
    vistos.add(nombre);
    if (!nombre.endsWith('.js')) continue;
    const codigo = readFileSync(join(carpetaAssets, nombre), 'utf8');
    for (const m of codigo.matchAll(/["'`](?:\.{1,2}\/|\/?assets\/)([\w.-]+\.(?:js|css))["'`]/g)) pendientes.push(m[1]);
  }
  return [...vistos];
}
const deLaCarta = new Set(alcanzablesDesde(rutas));
const delPanelEnLaCarta = [...deLaCarta].filter(
  (n) => n.endsWith('.js') && (NOMBRES_DEL_PANEL.test(n) || MARCAS_DEL_PANEL.some((marca) => readFileSync(join(carpetaAssets, n), 'utf8').includes(marca))),
);
if (delPanelEnLaCarta.length > 0) {
  fallar(`\nLa carta alcanza código del panel: ${delPanelEnLaCarta.join(', ')}.`);
}

// Lo que el service worker precarga (armazón del comensal): peso comprimido de cada archivo, para vigilarlo.
const precarga = archivosDeLaPrecarga(dist, archivosDist);
let precargaCruda = 0;
let precargaGzip = 0;
for (const ruta of precarga) {
  const contenido = readFileSync(join(dist, ruta));
  if (ruta.endsWith('.js') && MARCAS_SENTRY.some((marca) => contenido.includes(marca))) {
    fallar(`\nLa precarga del service worker lleva el SDK de Sentry (${ruta}): sólo debe entrar con import(), tras la carga.`);
  }
  precargaCruda += contenido.length;
  precargaGzip += gzip(contenido);
}
// El worker es de la carta: ni la página del panel ni sus trozos se guardan en el teléfono de un comensal.
const precargadosDelPanel = precarga.filter((ruta) => ['panel.html', 'avisos.html'].includes(ruta) || /^(?:panel-assets|admin)\//.test(ruta));
if (precargadosDelPanel.length > 0) {
  fallar(`\nLa precarga del service worker lleva archivos del panel: ${precargadosDelPanel.join(', ')}.`);
}
console.log(`Precarga del service worker: ${precarga.length} archivos, ${kb(precargaCruda).trim()} crudo, ${kb(precargaGzip).trim()} gzip (sin nada del panel)`);

for (const [pagina, total] of [['la carta', totalGzip], ['el panel', totalGzipPanel], ['la página de avisos', totalGzipAvisos]]) {
  if (total > LIMITE_BYTES) fallar(`\nPresupuesto excedido en ${pagina}: ${kb(total)} gzip > ${kb(LIMITE_BYTES)}.`);
}
console.log('\nPresupuesto en verde.');
