#!/usr/bin/env node
/**
 * Qué hace un teléfono con lo que iba en camino cuando cambia la red (T-4.111). El servidor retiene la petición del menú,
 * a media espera cambia la red del Android (modo avión, WiFi, datos) o la red se queda callada, y se anota qué pasó con la
 * petición: **contestó**, **falló** (con qué error y cuándo), la **rindió la app** (su plazo de 15 s) o quedó **colgada**.
 * Es una medición, no un arreglo: no cambia nada de Carta.
 *
 * El teléfono llega a Carta por la red del emulador (`10.0.2.2` es la máquina) y **no** por `adb reverse`, que no pasa por
 * su WiFi: apagarlo no cortaría nada. Por eso este guion no usa `abrirTelefono`.
 *
 * `PASOS` (separados por comas):
 *   - casos: `sin-cambio`, `avion-1`, `avion-5`, `wifi-a-datos`, `datos-a-wifi`, `wifi-apagado`, `callada-5`, `callada-20`;
 *   - `sin-copia` / `con-copia`: sólo esa forma (por omisión, las dos; `con-copia` pasa por el service worker);
 *   - `persona`: la parte 2, segundos hasta ver el menú con el reintento en camino;
 *   - `rama=<sha>`: con el frontend de ese commit (el servidor es el de aquí). Lo construye este guion.
 * `VUELTAS` (10): por caso y forma. Sólo Android: al simulador de iPhone, que usa la red de la Mac, no se le midió nada.
 *
 * Deja `red.json` con los controles (`resultados`) y cada vuelta. Sale con 1 sólo si falla un control: la medida no vale.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { get } from 'node:https';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Android } from './android.mjs';
import { Ensayo } from './ensayo.mjs';
import { comun, decir, esperar, esperarA, levantar, PRODUCTO, SALIDA } from './entorno.mjs';
import { HOST_CARTA, HOST_PANEL, PUERTO_FRENTE } from './frente.mjs';
import { porQueNoVale, resumida } from './red-reglas.mjs';
import { Vigia } from './vigia.mjs';

const ENSAYO = Boolean(process.env.ENSAYO);
const VUELTAS = Number(process.env.VUELTAS ?? '10');
/** El platillo de la semilla que dice que el menú está a la vista. */
const DEL_MENU = 'Guacamole de la casa';
/** El plazo propio de las peticiones del comensal (`comensal/entrada/servicio.ts`). */
const PLAZO_DE_LA_APP_MS = 15_000;
/** Cuánto se mira, desde que volvió la red, antes de decir que algo quedó colgado. */
const MIRAR_MS = 30_000;
/** En la parte 2, cuánto se espera el menú: da para que la app rinda un intento (15 s) y haga dos más. */
const PERSONA_MS = 90_000;
/** En la parte 2, lo que tarda en contestarse cada petición del menú, la vieja y la nueva (supuesto). */
const DEMORA_MS = 3000;
const PUERTO_DEL_ENSAYO = 9335;

const CASOS = {
  'sin-cambio': { que: 'nada cambia (control: se ve que contesta)', cambiar: async () => {} },
  'avion-1': { que: 'modo avión 1 s', cambiar: (red) => avion(red, 1000) },
  'avion-5': { que: 'modo avión 5 s', cambiar: (red) => avion(red, 5000) },
  'wifi-a-datos': { que: 'de WiFi a datos', llegaPor: 'CELLULAR', cambiar: (red) => red.wifi(false) },
  'datos-a-wifi': { que: 'de datos a WiFi', antes: { wifi: false, datos: true }, cambiar: (red) => red.wifi(true) },
  'wifi-apagado': { que: 'WiFi apagado 3 s y encendido, sin datos', antes: { wifi: true, datos: false }, cambiar: async (red) => {
    await red.wifi(false);
    await esperar(3000);
    await red.wifi(true);
  } },
  'callada-5': { que: 'red callada 5 s, sin cerrarse', callada: 5000 },
  'callada-20': { que: 'red callada 20 s, sin cerrarse', callada: 20_000 },
};
async function avion(red, ms) {
  await red.avion(true);
  await esperar(ms);
  await red.avion(false);
}

const pasosPedidos = (process.env.PASOS || '').split(',').map((p) => p.trim()).filter(Boolean);
const rama = pasosPedidos.find((p) => p.startsWith('rama='))?.slice(5) ?? null;
const persona = pasosPedidos.includes('persona');
const formas = ['sin-copia', 'con-copia'].filter((f) => pasosPedidos.includes(f));
const pedidos = pasosPedidos.filter((p) => CASOS[p]);
const desconocidos = pasosPedidos.filter((p) => !CASOS[p] && !['persona', 'sin-copia', 'con-copia'].includes(p) && !p.startsWith('rama='));
if (desconocidos.length) throw new Error(`PASOS no conoce: ${desconocidos.join(', ')}`);
if (!pedidos.length) throw new Error('PASOS no dice qué casos.');

// ── Lo que se guarda ──────────────────────────────────────────────────────────────────────────────────────────────

const datos = { roto: false, resultados: [], vueltas: [], invalidas: [], equipo: {}, rama, parte: persona ? 2 : 1 };
const guardar = () => writeFileSync(join(SALIDA, 'red.json'), comun.limpio(JSON.stringify(datos, null, 1)));
const comprobar = (nombre, bien, detalle = '') => {
  datos.resultados.push({ nombre, bien, detalle });
  decir(`  ${bien ? '✓' : '✗'} ${nombre}${detalle ? `: ${detalle}` : ''}`);
  guardar();
};

/** El frontend de otro commit, con la misma configuración de acceso de mentira que `preparar-linux.sh`. */
function distDe(sha) {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('`rama=` pide el SHA completo.');
  const git = (...args) => execFileSync('git', args, { cwd: PRODUCTO, stdio: ['ignore', 'pipe', 'inherit'], timeout: 180_000 });
  try {
    execFileSync('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd: PRODUCTO, stdio: 'ignore' });
  } catch {
    // Sólo en la CI, cuya copia ya viene recortada: en la de una persona, `--depth` le recortaría la historia.
    git('fetch', '--quiet', ...(process.env.CI ? ['--depth=1'] : []), 'origin', sha);
  }
  // Una carpeta nueva cada vez, que se quita al salir: una fija chocaba en la segunda corrida.
  const carpeta = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), `carta-${sha.slice(0, 8)}-`));
  git('worktree', 'add', '--quiet', '--detach', carpeta, sha);
  process.once('exit', () => git('worktree', 'remove', '--force', carpeta));
  const npm = (...args) =>
    execFileSync('npm', ['--prefix', join(carpeta, 'frontend'), ...args], {
      cwd: carpeta,
      stdio: 'inherit', // si falla, que se vea por qué
      timeout: 600_000,
      env: { ...process.env, VITE_FIREBASE_API_KEY: 'clave-falsa-de-guion', VITE_FIREBASE_AUTH_DOMAIN: 'carta-guion.firebaseapp.com', VITE_FIREBASE_PROJECT_ID: 'carta-guion', VITE_FIREBASE_APP_ID: '1:1:web:guion' },
    });
  npm('ci', '--no-audit', '--no-fund');
  npm('run', 'build');
  return join(carpeta, 'frontend', 'dist');
}

// ── La red del teléfono ───────────────────────────────────────────────────────────────────────────────────────────

/** Un puerto de la máquina que contesta «ok» y cierra: con él se sabe si el teléfono llega, sin pasar por Chrome. */
async function faro() {
  const servidor = createServer((s) => {
    s.on('error', () => undefined);
    s.resume(); // si quedara sin leer lo que manda `nc`, cerrar mandaría un RST y se perdería el «ok»
    s.end('ok\n');
  });
  await new Promise((listo) => servidor.listen(0, '127.0.0.1', listo));
  return { puerto: servidor.address().port, cerrar: () => servidor.close() };
}

class RedAndroid {
  constructor(telefono, puerto) {
    Object.assign(this, { telefono, puerto });
  }
  avion(si) {
    return this.telefono.orden(`cmd connectivity airplane-mode ${si ? 'enable' : 'disable'}`);
  }
  wifi(si) {
    return this.telefono.orden(`svc wifi ${si ? 'enable' : 'disable'}`);
  }
  datos(si) {
    return this.telefono.orden(`svc data ${si ? 'enable' : 'disable'}`);
  }
  async llega() {
    return /^ok$/m.test(await this.telefono.orden(`echo | toybox nc -w 2 10.0.2.2 ${this.puerto} 2>&1 || true`));
  }
  /** `WIFI`, `CELLULAR` o `ninguna`: la red por la que sale todo lo del teléfono. */
  async activa() {
    const todo = await this.telefono.orden('dumpsys connectivity');
    const id = /Active default network: (\d+|none)/.exec(todo)?.[1];
    if (!id || id === 'none') return 'ninguna';
    return new RegExp(`NetworkAgentInfo\\{\\s*network\\{${id}\\}[\\s\\S]*?Transports: ([A-Z_]+)`).exec(todo)?.[1] ?? '?';
  }
}

/** En el ensayo no hay teléfono: sin red (avión, o sin WiFi ni datos) es el `offline` de Chromium. */
class RedEnsayo {
  constructor(telefono) {
    Object.assign(this, { telefono, sinRed: false, porDatos: false, enAvion: false, conWifi: true, conDatos: true });
  }
  async poner(cambio) {
    Object.assign(this, cambio);
    const sinRed = this.enAvion || (!this.conWifi && !this.conDatos);
    this.porDatos = !this.conWifi;
    if (sinRed === this.sinRed) return;
    this.sinRed = sinRed;
    await this.telefono.pagina.context().setOffline(sinRed);
  }
  avion(si) {
    return this.poner({ enAvion: si });
  }
  wifi(si) {
    return this.poner({ conWifi: si });
  }
  datos(si) {
    return this.poner({ conDatos: si });
  }
  async llega() {
    return !this.sinRed;
  }
  async activa() {
    return this.sinRed ? 'ninguna' : this.porDatos ? 'CELLULAR' : 'WIFI';
  }
}

/** La red como la pide el caso: avión quitado, WiFi y datos según se diga, y el teléfono llegando por donde toca. */
async function ponerRed(red, { wifi = true, datos: conDatos = true } = {}) {
  await red.avion(false);
  await red.wifi(wifi);
  await red.datos(conDatos);
  const por = wifi ? 'WIFI' : 'CELLULAR';
  const lista = await esperarA(async () => (await red.activa()) === por && (await red.llega()), { plazo: 60_000, paso: 250 });
  if (!lista) throw new Error(`El teléfono no quedó con red por ${por}: ${await red.activa()}`);
  await esperar(1500); // que Chrome se entere antes de mandar nada
}

// ── Lo que ve Chrome de su propia red (CDP) ───────────────────────────────────────────────────────────────────────

/** Una conexión que **se queda**: sin `Emulation`, sólo se escuchan sucesos. */
async function cdpDe(direccion) {
  const ws = new WebSocket(direccion);
  await new Promise((listo, falla) => {
    ws.onopen = listo;
    ws.onerror = () => falla(new Error('Chrome no dejó conectar su depurador.'));
  });
  let id = 0;
  const pendientes = new Map();
  let oyente = () => {};
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id === undefined) return oyente(m.method, m.params);
    pendientes.get(m.id)?.(m);
    return pendientes.delete(m.id);
  };
  return {
    send(method, params = {}) {
      const esta = ++id;
      return new Promise((listo, falla) => {
        const reloj = setTimeout(() => falla(new Error(`Chrome no contestó ${method}.`)), 20_000);
        pendientes.set(esta, (m) => {
          clearTimeout(reloj);
          if (m.error) falla(new Error(`${method}: ${m.error.message}`));
          else listo(m.result);
        });
        ws.send(JSON.stringify({ id: esta, method, params }));
      });
    },
    escuchar(f) {
      oyente = f;
    },
    cerrar: () => ws.close(),
  };
}

/** Las peticiones del menú y la sonda que ve un CDP: cuándo salieron y cómo acabaron, con la hora de la máquina. */
function seguir(cdp, rutaMenu) {
  const lista = [];
  const por = new Map();
  cdp.escuchar((metodo, p) => {
    const t = Date.now();
    if (metodo === 'Network.requestWillBeSent') {
      const u = new URL(p.request.url);
      const que = u.pathname === rutaMenu ? 'menu' : u.pathname === '/health' && u.search.startsWith('?sonda') ? 'sonda' : null;
      if (!que) return;
      const una = { que, t, fin: null };
      por.set(p.requestId, una);
      lista.push(una);
      return;
    }
    const una = por.get(p.requestId);
    if (!una) return;
    if (metodo === 'Network.responseReceived') {
      una.estado = p.response.status;
      una.delWorker = Boolean(p.response.fromServiceWorker);
      una.copia = Object.keys(p.response.headers).some((h) => h.toLowerCase() === 'x-carta-copia');
    } else if (metodo === 'Network.loadingFinished') Object.assign(una, { fin: 'contestó', tFin: t });
    // Sólo esto es un fallo: de cada petición Chrome manda además otros sucesos (`dataReceived`, `…ExtraInfo`).
    else if (metodo === 'Network.loadingFailed') Object.assign(una, { fin: 'falló', tFin: t, error: p.errorText, cancelada: Boolean(p.canceled) });
  });
  return { lista, de: (que) => lista.find((u) => u.que === que) ?? null };
}

/** Cómo acabó una petición, contado desde el cambio y desde que volvió la red. */
function comoAcabo(una, t0, tRed) {
  if (!una) return null;
  const { que, t, tFin, fin, ...demas } = una;
  if (!fin) return { como: 'colgada', salio: t - t0, ...demas };
  const rendida = fin === 'falló' && una.cancelada && que === 'menu' && tFin - t >= PLAZO_DE_LA_APP_MS - 500;
  return { como: rendida ? 'la rindió la app' : fin, salio: t - t0, ...demas, msDesdeElCambio: tFin - t0, msDesdeLaRed: tFin - tRed, msDesdeQueSalio: tFin - t };
}

// ── Dentro de la página ───────────────────────────────────────────────────────────────────────────────────────────

/** Los avisos que la página recibe cuando cambia la red. Sólo escucha. */
const anotarAvisos = () => {
  const lista = (window.__red = []);
  const anotar = (tipo, mas) => lista.push([Date.now(), tipo, mas ?? null]);
  for (const t of ['offline', 'online', 'pagehide', 'pageshow']) addEventListener(t, () => anotar(t));
  for (const t of ['visibilitychange', 'freeze', 'resume']) document.addEventListener(t, () => anotar(t, document.visibilityState));
  navigator.connection?.addEventListener?.('change', () => anotar('connection.change', navigator.connection.type ?? navigator.connection.effectiveType));
  return navigator.connection?.type ?? null;
};
/** Una petición sin plazo propio, para saber qué hace el navegador solo. No pasa por el worker (no es el menú). */
const sondear = (n) => {
  const de = Date.now();
  window.__sonda = { fin: null };
  fetch(`/health?sonda=${n}`, { cache: 'no-store' }).then(
    async (r) => {
      await r.text();
      window.__sonda = { fin: 'contestó', ms: Date.now() - de, t: Date.now() };
    },
    (e) => (window.__sonda = { fin: 'falló', error: `${e.name}: ${e.message}`, ms: Date.now() - de, t: Date.now() }),
  );
  return true;
};
const conWorker = () => Boolean(navigator.serviceWorker?.controller);
const copiasDelMenu = () => caches.open('carta-menu-v1').then((c) => c.keys()).then((k) => k.length);
// ── Una corrida ───────────────────────────────────────────────────────────────────────────────────────────────────

const { frente, servidor, apagar } = await levantar({ dist: rama ? distDe(rama) : process.env.CARTA_DIST });
frente.estado.anotarCierres = true;
const faroDeRed = await faro();
const origen = frente.carta;
const mesa = servidor.mesas()[0];
const enlace = `${origen}/m/${mesa.codigo}`;
const rutaMenu = `/api/v1/p/menu/${comun.SLUG}`;
let telefono;
let red;
let cdp;
let desfase = 0;

const hayMenu = () => telefono.hay({ texto: DEL_MENU });
const mirarSiSePuede = (f, ...args) => telefono.mirar(f, ...args).catch(() => null);

async function abrirElTelefono() {
  // Los dos nombres van a la máquina por la red del emulador, no por `adb reverse`.
  const opciones = frente.opciones.map((o) => (ENSAYO ? o : o.replaceAll(`MAP ${HOST_CARTA} 127.0.0.1`, `MAP ${HOST_CARTA} 10.0.2.2`).replaceAll(`MAP ${HOST_PANEL} 127.0.0.1`, `MAP ${HOST_PANEL} 10.0.2.2`)));
  if (ENSAYO) {
    // Con un puerto de depuración, el ensayo escucha igual que con el teléfono.
    telefono = await Ensayo.abrir({ opciones: [...opciones, `--remote-debugging-port=${PUERTO_DEL_ENSAYO}`] });
    telefono.puertoCdp = PUERTO_DEL_ENSAYO;
    red = new RedEnsayo(telefono);
    await telefono.abrir(`${origen}/health`);
    cdp = await cdpDe((await telefono.paginas())[0].webSocketDebuggerUrl);
  } else {
    telefono = await Android.conectar();
    datos.equipo.chrome = await telefono.prepararChrome({ opciones });
    datos.equipo.android = (await telefono.orden('getprop ro.build.version.release')).trim();
    red = new RedAndroid(telefono, faroDeRed.puerto);
    await ponerRed(red);
    await conectarLaPagina();
    return;
  }
  await cdp.send('Network.enable');
}

/** Abre `/health` en Chrome, deja esa sola pestaña y se queda escuchando su red. */
async function conectarLaPagina() {
  const url = `${origen}/health`;
  await telefono.abrir(url);
  let pagina = null;
  await esperarA(async () => (pagina = (await telefono.paginas()).find((p) => p.url === url)), { plazo: 30_000, paso: 300 });
  if (!pagina) throw new Error('Chrome no abrió la página de partida.');
  for (const otra of await telefono.paginas()) if (otra.id !== pagina.id) await fetch(`http://127.0.0.1:${telefono.puertoCdp}/json/close/${otra.id}`).catch(() => undefined);
  cdp = await cdpDe(pagina.webSocketDebuggerUrl);
  await cdp.send('Network.enable');
}

/**
 * Cada vuelta empieza con Chrome recién arrancado. Una petición que quedó colgada en la anterior retiene su dirección en
 * la caché del navegador y la siguiente la esperaría: se mediría la vuelta de antes. El worker y sus copias se quedan.
 */
async function chromeNuevo() {
  if (ENSAYO) {
    // Como en el teléfono. Sin reiniciarlo quedaban los workers de las vueltas anteriores y el depurador tomaba uno muerto.
    const { enAvion, conWifi, conDatos } = red;
    cdp.cerrar();
    await telefono.cerrar();
    await abrirElTelefono();
    await red.poner({ enAvion, conWifi, conDatos });
    return;
  }
  await irA('about:blank').catch(() => undefined);
  cdp.cerrar();
  await telefono.orden('am force-stop com.android.chrome');
  await conectarLaPagina();
}

/** El reloj del teléfono no tiene por qué ser el de la máquina. */
async function medirReloj() {
  let mejor = Infinity;
  for (let i = 0; i < 5; i += 1) {
    const antes = Date.now();
    const alla = await telefono.mirar(() => Date.now());
    const ida = Date.now() - antes;
    if (ida < mejor) [mejor, desfase] = [ida, alla - (antes + ida / 2)];
  }
}

const irA = (url) => cdp.send('Page.navigate', { url });

/** Quien acaba de escanear: sin worker, sin copias, sin nada en la memoria del navegador. */
async function comoRecienLlegado() {
  await irA('about:blank');
  await cdp.send('Storage.clearDataForOrigin', { origin: origen, storageTypes: 'all' });
  await cdp.send('Network.clearBrowserCache');
}

/** Quien ya lo había visto: el worker controla la página y guarda una copia del menú. */
async function conLaCopiaPuesta() {
  for (let vez = 0; vez < 3; vez += 1) {
    await irA(enlace);
    await esperarA(hayMenu, { plazo: 30_000 });
    if ((await esperarA(() => telefono.mirar(conWorker), { plazo: 20_000 })) && (await esperarA(async () => (await telefono.mirar(copiasDelMenu)) > 0, { plazo: 8000 }))) break;
  }
  if (!(await telefono.mirar(conWorker)) || !(await telefono.mirar(copiasDelMenu))) throw new Error('No quedó el worker con una copia del menú.');
  await irA('about:blank');
  await cdp.send('Network.clearBrowserCache'); // la memoria de HTTP no es la copia del worker
}

/** El depurador del worker, para ver **su** petición a la red. */
async function cdpDelWorker() {
  const r = await fetch(`http://127.0.0.1:${telefono.puertoCdp}/json/list`, { signal: AbortSignal.timeout(10_000) });
  const uno = (await r.json()).find((t) => t.type === 'service_worker' && t.url.startsWith(origen));
  if (!uno) return null;
  const suyo = await cdpDe(uno.webSocketDebuggerUrl);
  await suyo.send('Network.enable');
  return suyo;
}

/** Retiene las primeras `cuantas` del menú y la primera sonda; las demás pasan. */
function retener(cuantas = 1) {
  const tomadas = { menu: [], sonda: [] };
  const soltar = frente.retener((p) => {
    const que = p.ruta === rutaMenu ? 'menu' : p.ruta === '/health' && p.metodo === 'GET' ? 'sonda' : null;
    if (!que || tomadas[que].length >= (que === 'menu' ? cuantas : 1)) return false;
    tomadas[que].push(p);
    return true;
  });
  return { tomadas, soltar };
}

/** Una petición de esta máquina al frente, que con la red callada no debe recibir nada en un segundo. */
const nadieContesta = () =>
  new Promise((listo) => {
    const pide = get({ host: '127.0.0.1', port: PUERTO_FRENTE, servername: HOST_CARTA, path: '/silencio', headers: { host: frente.dominio }, ca: readFileSync(frente.raiz), agent: false }, (r) => {
      r.resume();
      listo(false);
    });
    pide.setTimeout(1000, () => {
      pide.destroy();
      listo(true);
    });
    pide.on('error', () => listo(false));
  });

/** Cambia la red (o la calla) y dice cuándo volvió. */
async function cambiar(caso) {
  const t0 = Date.now();
  if (caso.callada) {
    frente.estado.callado = true;
    const [, callo] = await Promise.all([esperar(caso.callada), nadieContesta()]);
    frente.estado.callado = false;
    if (!callo) throw new Error('La red «callada» contestó: no se calló.');
    return { t0, tRed: Date.now(), volvio: true };
  }
  await caso.cambiar(red);
  const por = caso.llegaPor ?? (caso.antes?.datos === false || caso.antes?.wifi === false ? 'WIFI' : null);
  const volvio = await esperarA(async () => (por ? (await red.activa()) === por : (await red.activa()) !== 'ninguna') && (await red.llega()), { plazo: 60_000, paso: 250 });
  return { t0, tRed: Date.now(), volvio };
}

const avisosDesde = async (t0) => (await mirarSiSePuede(() => window.__red))?.map(([t, tipo, mas]) => [Math.round(t - desfase - t0), tipo, mas]) ?? null;
const delServidor = (desde, t0) =>
  frente.peticiones
    .slice(desde)
    .filter((p) => p.ruta === rutaMenu)
    .map((p) => ({ llego: p.t - t0, retenida: Boolean(p.retenida), estado: p.estado, cerrada: p.cerrada ? p.cerrada - t0 : null, completa: p.completa ?? null, conexion: p.conexion }));

/** Parte 1: una petición retenida y, a media espera, el cambio. */
async function vuelta(nombre, forma) {
  const caso = CASOS[nombre];
  if (red) await ponerRed(red, caso.antes);
  await chromeNuevo();
  if (forma === 'con-copia') await conLaCopiaPuesta();
  else await comoRecienLlegado();
  const worker = forma === 'con-copia' ? await cdpDelWorker() : null;
  const enPagina = seguir(cdp, rutaMenu);
  const enWorker = worker ? seguir(worker, rutaMenu) : null;
  const desde = frente.peticiones.length;
  const { tomadas, soltar } = retener();
  try {
    await irA(enlace);
    if (!(await esperarA(() => tomadas.menu.length, { plazo: 40_000 }))) throw new Error('El teléfono no pidió el menú.');
    const controlada = await mirarSiSePuede(conWorker);
    await esperar(1500); // a media espera
    const tipo = await telefono.mirar(anotarAvisos);
    await telefono.mirar(sondear, datos.vueltas.length);
    if (!(await esperarA(() => tomadas.sonda.length, { plazo: 10_000 }))) throw new Error('La sonda no llegó.');
    // Que el depurador ya las haya anotado: su aviso puede llegar después que la petición al servidor.
    await esperarA(() => enPagina.de('menu') && enPagina.de('sonda'), { plazo: 5000, paso: 50 });
    const antes = red ? await red.activa() : null;
    const { t0, tRed, volvio } = await cambiar(caso);
    if (!volvio) throw new Error('La red no volvió en 60 s.');
    // El servidor contesta 2 s después de que volvió la red. Callada no: esa respuesta se perdió.
    await esperar(2000);
    if (!caso.callada) soltar();
    const pendientes = () => [enPagina.de('menu'), enPagina.de('sonda'), ...(enWorker ? [enWorker.de('menu')] : [])];
    await esperarA(() => pendientes().every((u) => !u || u.fin), { plazo: Math.max(0, tRed + MIRAR_MS - Date.now()), paso: 300 });
    const sonda = comoAcabo(enPagina.de('sonda'), t0, tRed);
    const enLaPagina = await mirarSiSePuede(() => window.__sonda);
    // Dos testigos de la misma petición. Si no cuentan lo mismo, el que escucha está mal y la vuelta no vale.
    if (enLaPagina && sonda.como !== (enLaPagina.fin ?? 'colgada')) throw new Error(`Chrome dice que la sonda ${sonda.como} y la página que ${enLaPagina.fin ?? 'colgada'}.`);
    const sinError = enPagina.lista.concat(enWorker?.lista ?? []).find((u) => u.fin === 'falló' && u.error === undefined);
    if (sinError) throw new Error(`Un fallo de ${sinError.que} sin error que lo explique.`);
    return {
      caso: nombre,
      forma,
      controlada,
      red: { antes, despues: red ? await red.activa() : null, tipoAntes: tipo, tipoDespues: await mirarSiSePuede(() => navigator.connection?.type ?? null) },
      msSinRed: tRed - t0,
      avisos: await avisosDesde(t0),
      menu: comoAcabo(enPagina.de('menu'), t0, tRed),
      menuDelWorker: enWorker ? comoAcabo(enWorker.de('menu'), t0, tRed) : null,
      // Todas las del menú que hizo la página, también las que no llegaron al servidor (la memoria del navegador, el worker).
      delMenu: enPagina.lista.filter((u) => u.que === 'menu').map((u) => comoAcabo(u, t0, tRed)),
      sonda,
      sondaEnLaPagina: enLaPagina?.fin ? { como: enLaPagina.fin, error: enLaPagina.error ?? null, msDesdeElCambio: Math.round(enLaPagina.t - desfase - t0), msDesdeLaRed: Math.round(enLaPagina.t - desfase - tRed) } : { como: 'colgada' },
      servidor: delServidor(desde, t0),
      menuALaVista: await hayMenu().catch(() => null),
    };
  } finally {
    frente.estado.callado = false;
    soltar();
    worker?.cerrar();
    cdp.escuchar(() => {});
  }
}

/**
 * Parte 2: el menú no llegó a la primera y la red cambia con el reintento en camino. Cuánto tarda en verse.
 *
 * El primer intento no se contesta nunca. Desde el segundo, **cada** petición del menú tarda `DEMORA_MS` en contestarse:
 * así, cancelar la que iba en camino y mandar otra cuesta lo que cuesta de verdad, que la nueva empieza de cero.
 */
async function vueltaPersona(nombre) {
  const caso = CASOS[nombre];
  if (red) await ponerRed(red, caso.antes);
  await chromeNuevo();
  await comoRecienLlegado();
  const enPagina = seguir(cdp, rutaMenu);
  const desde = frente.peticiones.length;
  const delMenuEnElServidor = () => frente.peticiones.slice(desde).filter((p) => p.ruta === rutaMenu);
  const { tomadas, soltar } = retener(1);
  frente.estado.demorar = (p) => (p.ruta === rutaMenu ? DEMORA_MS : 0);
  try {
    await irA(enlace);
    // La app rinde la primera a los 15 s, y unos 8 s después lo intenta sola.
    if (!(await esperarA(() => tomadas.menu.length && delMenuEnElServidor().length >= 2, { plazo: 60_000 }))) throw new Error(`Sólo se pidió el menú ${delMenuEnElServidor().length} veces.`);
    await esperar(1000);
    const controlada = await mirarSiSePuede(conWorker);
    await telefono.mirar(anotarAvisos);
    const vigia = await new Vigia(telefono).mirar();
    const enCamino = delMenuEnElServidor().at(-1);
    const { t0, tRed, volvio } = await cambiar(caso);
    if (!volvio) throw new Error('La red no volvió en 60 s.');
    const ms = await vigia.tardo(DEL_MENU, t0, { plazo: PERSONA_MS });
    return {
      caso: nombre,
      forma: 'sin-copia',
      controlada,
      msSinRed: tRed - t0,
      msHastaElMenuDesdeElCambio: ms,
      msHastaElMenu: ms === null ? null : ms - (tRed - t0),
      enCaminoDesde: t0 - enCamino.t,
      avisos: await avisosDesde(t0),
      pedidasDespues: delMenuEnElServidor().filter((p) => p.t >= t0).length,
      delMenu: enPagina.lista.filter((u) => u.que === 'menu').map((u) => comoAcabo(u, t0, tRed)),
      servidor: delServidor(desde, t0),
    };
  } finally {
    frente.estado.callado = false;
    frente.estado.demorar = null;
    soltar();
    cdp.escuchar(() => {});
  }
}

/** Con modo avión una petición nueva falla; con sólo datos, y con sólo WiFi, llega. Sin esto la medida no vale. */
async function controles(cuando) {
  const pide = async (n) => {
    await telefono.mirar(sondear, n);
    await esperarA(async () => (await telefono.mirar(() => window.__sonda.fin)) !== null, { plazo: 20_000, paso: 200 });
    return telefono.mirar(() => window.__sonda);
  };
  await ponerRed(red);
  await irA(`${origen}/health`);
  await esperar(1500);
  if (!ENSAYO) {
    const reverse = (await telefono.adb('reverse', '--list')).trim();
    comprobar(`${cuando}: no hay ningún \`adb reverse\``, reverse === '', reverse);
  }
  await red.avion(true);
  await esperarA(async () => !(await red.llega()), { plazo: 20_000, paso: 250 });
  const enAvion = await pide(1);
  comprobar(`${cuando}: con el modo avión, una petición nueva falla`, enAvion.fin === 'falló' && !(await red.llega()), `${enAvion.fin} ${enAvion.error ?? ''}`);
  for (const [nombre, como, por] of [['sólo datos', { wifi: false }, 'CELLULAR'], ['sólo WiFi', { datos: false }, 'WIFI']]) {
    await ponerRed(red, como);
    await esperar(1000);
    const n = frente.peticiones.length;
    const r = await pide(2);
    const llego = frente.peticiones.slice(n).some((p) => p.ruta === '/health');
    comprobar(`${cuando}: con ${nombre}, una petición nueva llega`, r.fin === 'contestó' && llego && (await red.activa()) === por, `${r.fin} ${r.error ?? ''} por ${await red.activa()}`);
  }
  await ponerRed(red);
}

const resumenDe = (v) =>
  persona
    ? `menú a los ${v.msHastaElMenuDesdeElCambio === null ? '—' : (v.msHastaElMenuDesdeElCambio / 1000).toFixed(1)} s del cambio`
    : `menú ${v.menu?.como ?? 'sin ver'}${v.menu?.copia ? ' con la copia' : ''}${v.menu?.error ? ` (${v.menu.error})` : ''}${v.menuDelWorker ? ` · worker ${v.menuDelWorker.como}${v.menuDelWorker.error ? ` (${v.menuDelWorker.error})` : ''}` : ''} · sonda ${v.sonda.como}${v.sonda.error ? ` (${v.sonda.error})` : ''} · avisos ${[...new Set((v.avisos ?? []).map((a) => a[1]))].join(',') || 'ninguno'}`;

try {
  await abrirElTelefono();
  await medirReloj();
  datos.equipo.desfaseMs = Math.round(desfase);
  if (red && !ENSAYO) writeFileSync(join(SALIDA, 'conectividad.txt'), comun.limpio(await telefono.orden('dumpsys connectivity')));
  await controles('al empezar');
  if (datos.resultados.some((r) => !r.bien)) throw new Error('Los controles no salieron: la medida no vale.');
  const cuales = persona ? ['sin-copia'] : formas.length ? formas : ['sin-copia', 'con-copia'];
  for (const forma of cuales) {
    for (const nombre of pedidos) {
      let hechas = 0;
      let malas = 0;
      while (hechas < VUELTAS && malas < 4) {
        try {
          const v = persona ? await vueltaPersona(nombre) : await vuelta(nombre, forma);
          // Una vuelta que no puede haber medido lo que dice no se guarda.
          const imposible = porQueNoVale(resumida(v), datos.parte);
          if (imposible) throw new Error(imposible);
          datos.vueltas.push(v);
          hechas += 1;
          decir(`  ${nombre} ${forma} ${hechas}/${VUELTAS}: ${resumenDe(v)}`);
        } catch (error) {
          malas += 1;
          datos.invalidas.push({ caso: nombre, forma, por: error.message });
          decir(`  ⚠ ${nombre} ${forma}: vuelta que no vale (${error.message})`);
          await telefono.captura(SALIDA, `mala-${nombre}-${forma}-${malas}`).catch(() => undefined);
        }
        guardar();
      }
      comprobar(`${nombre} · ${forma}: ${VUELTAS} vueltas que valen`, hechas === VUELTAS, `${hechas} buenas, ${malas} que no`);
    }
  }
  // En el ensayo no hay teléfono que falle: una vuelta descartada es un error del guion.
  if (ENSAYO) comprobar('en el ensayo ninguna vuelta se descarta', !datos.invalidas.length, datos.invalidas.map((i) => `${i.caso}: ${i.por}`).join('; '));
  await controles('al terminar');
} catch (error) {
  comprobar('el guion llegó al final', false, error.message);
  decir(error.stack);
  await telefono?.captura(SALIDA, 'fallo').catch(() => undefined);
} finally {
  guardar();
  if (red) await ponerRed(red).catch(() => undefined);
  await Promise.resolve(cdp?.cerrar()).catch(() => undefined);
  await telefono?.cerrar().catch(() => undefined);
  faroDeRed.cerrar();
  await apagar();
}
const mal = datos.resultados.filter((r) => !r.bien);
decir(`\n${datos.resultados.length - mal.length} de ${datos.resultados.length} comprobaciones bien; ${datos.vueltas.length} vueltas.`);
process.exit(mal.length ? 1 : 0);
