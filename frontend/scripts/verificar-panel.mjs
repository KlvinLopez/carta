#!/usr/bin/env node
/**
 * El panel en su dirección (T-4.41, Spec 005 §6 y §7; AC-43.6 a .14) en un Chromium real, contra uvicorn con DOS
 * workers y detrás de un frente HTTPS con dos nombres del mismo sitio (`frente.mjs`). Corre en la CI
 * (`verificar-todo.mjs`) y a mano.
 *
 *   npm --prefix frontend ci
 *   git fetch --no-tags origin "+refs/tags/v0.2.0:refs/tags/v0.2.0"
 *   node frontend/scripts/verificar-panel.mjs
 *
 * Construye dos páginas con un proveedor de acceso que no existe: la de este árbol y la de `v0.2.0` (el panel dentro de
 * la carta, con su `npm ci`), y las sirve con su propia versión de la API sobre la misma base. No usa `frontend/dist`.
 *
 * **Cada ataque lleva su control**: el mismo ataque contra el panel dentro de la carta (`v0.2.0`, o la app de hoy con la
 * separación apagada, `CARTA_GUION_JUNTO`) tiene que funcionar. Sin eso, «bloqueado» sale también con la página sin
 * cargar, el nombre sin resolver o el ataque mal escrito.
 *
 *   1-3. los ataques de §7: contra v0.2.0, con la separación apagada y contra la de hoy;
 *   4.   la mudanza de la dueña: el marcador y el enlace de antes, la entrada, una cookie falsa puesta por la carta, los
 *        pedidos en vivo, la cámara tras recargar, el enlace del personal y la carta, que vacía lo de antes;
 *   5.   una pestaña vieja de v0.2.0: guardar, subir una foto y lo que pasa al abrir la carta al lado;
 *   6.   el marcador con el worker de v0.2.0 puesto, con red lenta y sin red;
 *   7-8. la marcha atrás y la vuelta, también con mala red, y lo que un script deja sembrado durante la marcha atrás;
 *   9.   el enlace de acceso mientras el worker de apagado quita el de v0.2.0: el código sirve una sola vez.
 *   10.  los avisos al teléfono (T-4.60): activar un Android, conectar un iPhone con código y número, enseñar,
 *        sustituir, tocar, quitar, otra cuenta, la marcha atrás, «Salir» y que nada sale de una caché. El servicio de
 *        push no se llama: la carga que Carta le mandaría se le entrega al worker con el protocolo del navegador.
 *   11.  los textos legales (T-4.117): el alta con ellos publicados, apagados y caídos, y la franja en dos pestañas.
 *   12.  crear el restaurante y las mesas con la respuesta cortada (T-4.134, `una-vez.mjs`): uno solo, y nunca dice que no;
 *        y un platillo, una categoría y la lectura de la carta (T-4.141, `una-vez-menu.mjs`), que se simula.
 * Una línea ✓ o ✗ por comprobación; código 0 sólo si todas pasan. Entrar con Google (ventana emergente) no se simula:
 * es de la comprobación a mano (§6.3). Que un teléfono de verdad suene sólo lo dice la Spec 007 §6-C.
 * Va con el Chromium entero (`channel: 'chromium'`): el reducido de Playwright niega siempre las notificaciones.
 */
import { execFileSync } from 'node:child_process';
import { createECDH, createHash, randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { abrirNavegador, ComensalHttp, decir, esperar, esperarA, limpio, pedir, PersonalDeGuion, prepararServidor, resumirMotor, secreto, SLUG, soloChromium, TEXTOS_ENCENDIDOS } from './comun.mjs';
import { abrirFrente, HOST_CARTA, HOST_PANEL, POLITICA_DE_ACCESO, PROVEEDOR_FALSO } from './frente.mjs';
import { altaConTextos } from './textos-del-panel.mjs';
import { crearUnaVez } from './una-vez.mjs';
import { crearUnaVezEnElMenu } from './una-vez-menu.mjs';

soloChromium('verificar-panel');

const RAIZ = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
/** La última versión con el panel dentro de la carta. Es el «antes» de la mudanza y el control de los ataques. */
const ETIQUETA_DE_ANTES = 'v0.2.0';
const CORREO = 'duena@ejemplo.com';

const fallos = [];
let corridos = 0;
/** Cuántos pasos corre este guion, corridos más saltados: si no salen éstos, está en rojo. Quien añade uno, cambia el número. */
const PASOS = 133;
function comprobar(nombre, condicion, detalle = '') {
  corridos += 1;
  decir(`  ${condicion ? '✓' : '✗'} ${nombre}${!condicion && detalle ? ` — ${detalle}` : ''}`);
  if (!condicion) fallos.push(nombre);
}

// ── Las dos versiones del panel ──────────────────────────────────────────────────────────────────────────────────

function correr(programa, args, opciones) {
  try {
    return execFileSync(programa, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opciones });
  } catch (error) {
    const cola = `${error.stdout ?? ''}${error.stderr ?? ''}`.trim().split('\n').slice(-12).join('\n');
    throw new Error(`Falló «${programa} ${args.join(' ')}»:\n${cola}`);
  }
}

const construir = (frontend) =>
  correr(process.execPath, [join(frontend, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], {
    cwd: frontend,
    env: { ...process.env, ...PROVEEDOR_FALSO, VITE_SENTRY_DSN: '', VITE_SW_APAGADO: '' },
  });

/** El frontend de este árbol, en una copia: el `dist/` del repositorio es el que usan los otros guiones. */
function construirHoy(carpeta, nombre = 'hoy', ajustar = () => {}) {
  const origen = join(RAIZ, 'frontend');
  const destino = join(carpeta, nombre);
  cpSync(origen, destino, { recursive: true, filter: (de) => !['node_modules', 'dist'].includes(relative(origen, de)) });
  ajustar(destino);
  symlinkSync(join(origen, 'node_modules'), join(destino, 'node_modules'), 'dir');
  construir(destino);
  return join(destino, 'dist');
}

/** El control del sembrado: la app de hoy con los trozos del panel en `/assets/`, como los de la carta. */
function panelEnAssets(frontend) {
  const config = join(frontend, 'vite.config.ts');
  const texto = readFileSync(config, 'utf8');
  const linea = "const CARPETA_DEL_PANEL = 'panel-assets';";
  if (!texto.includes(linea)) throw new Error(`vite.config.ts ya no dice «${linea}»: el control del sembrado no puede armarse.`);
  writeFileSync(config, texto.replace(linea, "const CARPETA_DEL_PANEL = 'assets';"));
}

/** El árbol entero de la etiqueta, con sus dependencias de entonces. */
function construirAntes(carpeta) {
  const arbol = join(carpeta, 'antes');
  const paquete = join(carpeta, 'antes.tar');
  try {
    correr('git', ['archive', '--format=tar', '-o', paquete, `${ETIQUETA_DE_ANTES}^{commit}`], { cwd: RAIZ });
  } catch (error) {
    throw new Error(`Falta la etiqueta ${ETIQUETA_DE_ANTES}: git fetch --no-tags origin "+refs/tags/${ETIQUETA_DE_ANTES}:refs/tags/${ETIQUETA_DE_ANTES}"\n${error.message}`);
  }
  mkdirSync(arbol);
  correr('tar', ['-x', '-f', paquete, '-C', arbol]);
  const frontend = join(arbol, 'frontend');
  correr('npm', ['ci', '--no-audit', '--no-fund'], { cwd: frontend });
  construir(frontend);
  const dist = join(frontend, 'dist');
  // Como en producción: v0.2.0 se construyó semanas antes. La fecha de cada archivo viaja en `Last-Modified` y el
  // navegador la devuelve al revalidar.
  const haceUnMes = new Date(Date.now() - 30 * 24 * 3600 * 1000);
  for (const nombre of readdirSync(dist, { recursive: true })) utimesSync(join(dist, nombre), haceUnMes, haceUnMes);
  return { arbol, dist };
}

/** Con forma de token de sesión, armado al correr: es el que la API de los guiones acepta como dueño. */
function tokenDeGuion() {
  const parte = (objeto) => Buffer.from(JSON.stringify(objeto)).toString('base64url');
  const ahora = Math.floor(Date.now() / 1000);
  const datos = { sub: 'duena', user_id: 'duena', email: CORREO, iat: ahora, auth_time: ahora, exp: ahora + 3600, firebase: { sign_in_provider: 'password' } };
  return secreto([parte({ alg: 'RS256', typ: 'JWT' }), parte(datos), randomBytes(32).toString('base64url')].join('.'), 'token');
}

// ── En el navegador ──────────────────────────────────────────────────────────────────────────────────────────────

/** Las sesiones que el proveedor dejó guardadas en el origen de la página. */
const sesionesGuardadas = () =>
  new Promise((listo) => {
    const peticion = indexedDB.open('firebaseLocalStorageDb');
    peticion.onupgradeneeded = () => peticion.transaction.abort();
    peticion.onerror = (evento) => {
      evento.preventDefault();
      listo([]);
    };
    peticion.onsuccess = () => {
      const base = peticion.result;
      if (!base.objectStoreNames.contains('firebaseLocalStorage')) {
        base.close();
        return listo([]);
      }
      const todo = base.transaction('firebaseLocalStorage').objectStore('firebaseLocalStorage').getAll();
      todo.onsuccess = () => {
        base.close();
        listo(todo.result.filter((fila) => fila.value?.stsTokenManager?.refreshToken));
      };
    };
  });

/** Devuelve lo que se había guardado, como hace el proveedor cuando se vuelve a entrar con Google. */
const reponerSesiones = (filas) =>
  new Promise((listo) => {
    const peticion = indexedDB.open('firebaseLocalStorageDb');
    peticion.onsuccess = () => {
      const base = peticion.result;
      const escritura = base.transaction('firebaseLocalStorage', 'readwrite');
      for (const fila of filas) escritura.objectStore('firebaseLocalStorage').put(fila);
      escritura.oncomplete = () => {
        base.close();
        listo();
      };
    };
  });

const abreLaCamara = () =>
  navigator.mediaDevices.getUserMedia({ video: true }).then(
    (flujo) => {
      flujo.getTracks().forEach((pista) => pista.stop());
      return 'abre';
    },
    (error) => error.name,
  );

// ── Los avisos al teléfono ───────────────────────────────────────────────────────────────────────────────────────

const AGENTE_ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36';
const AGENTE_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Mobile/15E148 Safari/604.1';

/** Lo que daría un navegador al suscribirse: una dirección de un servicio de verdad, que nadie llama, y sus llaves. */
function suscripcionDeGuion(prefijo) {
  const curva = createECDH('prime256v1');
  curva.generateKeys();
  return {
    destino: secreto(`${prefijo}${randomBytes(12).toString('base64url')}`, 'destino'),
    p256dh: secreto(curva.getPublicKey().toString('base64url'), 'llave'),
    auth: secreto(randomBytes(16).toString('base64url'), 'llave'),
  };
}

/** En las páginas: el servicio de push del navegador (sin red no existe) y la cuenta de las veces que se pidió permiso. */
function pushSimulado({ destino, p256dh, auth, iphone }) {
  if (iphone) Object.defineProperty(Navigator.prototype, 'standalone', { configurable: true, get: () => true });
  const clave = (alcance) => `guion-push:${alcance}`;
  const suscripcion = (alcance) => ({
    endpoint: destino,
    toJSON: () => ({ endpoint: destino, keys: { p256dh, auth } }),
    unsubscribe: async () => {
      localStorage.removeItem(clave(alcance));
      return true;
    },
  });
  if ('ServiceWorkerRegistration' in window) {
    Object.defineProperty(ServiceWorkerRegistration.prototype, 'pushManager', {
      configurable: true,
      get() {
        const alcance = this.scope;
        return {
          getSubscription: async () => (localStorage.getItem(clave(alcance)) ? suscripcion(alcance) : null),
          subscribe: async () => {
            localStorage.setItem(clave(alcance), '1');
            return suscripcion(alcance);
          },
        };
      },
    });
  }
  if ('Notification' in window) {
    const pedir = Notification.requestPermission.bind(Notification);
    window.__pidioPermiso = 0;
    Notification.requestPermission = (...de) => {
      window.__pidioPermiso += 1;
      return pedir(...de);
    };
  }
  window.__vetado = [];
  document.addEventListener('securitypolicyviolation', (e) => window.__vetado.push(`${e.effectiveDirective} ${e.blockedURI}`));
}

const estaSuscrito = () => Object.keys(localStorage).some((clave) => clave.startsWith('guion-push:'));

const notificaciones = () =>
  navigator.serviceWorker.getRegistration('/admin/avisos/').then(async (registro) =>
    registro ? (await registro.getNotifications()).map((n) => ({ titulo: n.title, cuerpo: n.body, etiqueta: n.tag })) : [],
  );

/** En el worker: cuántas notificaciones terminó de enseñar desde la primera vez que se le preguntó. */
const terminadas = () => {
  if (self.__terminadas === undefined) {
    self.__terminadas = 0;
    const ensenar = self.registration.showNotification.bind(self.registration);
    self.registration.showNotification = async (...de) => {
      await ensenar(...de);
      self.__terminadas += 1;
    };
  }
  return self.__terminadas;
};

/**
 * Entrega cargas al worker de avisos de ese contexto, como si vinieran del servicio de push, y espera a que termine de
 * enseñarlas. Sin esa espera, la lectura siguiente puede caer a la mitad: si se llama a `getNotifications()` mientras
 * Chromium enseña una, la quita de su lista y ya no la devuelve nunca (04 §11, 25 de diciembre de 2026).
 */
async function entregador(contexto, pagina, origen) {
  const protocolo = await contexto.newCDPSession(pagina);
  let registro = null;
  protocolo.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
    for (const r of registrations) if (r.scopeURL === `${origen}/admin/avisos/`) registro = r.isDeleted ? null : r.registrationId;
  });
  await protocolo.send('ServiceWorker.enable');
  // Al volver a activar puede quedar un momento el worker de antes: se suman los dos.
  const ensenadas = async () => {
    const workers = contexto.serviceWorkers().filter((w) => w.url() === `${origen}/admin/avisos/sw.js`);
    return (await Promise.all(workers.map((w) => w.evaluate(terminadas).catch(() => 0)))).reduce((suma, n) => suma + n, 0);
  };
  return async (carga) => {
    if (!(await esperarA(() => registro !== null, { plazo: 10_000 }))) throw new Error('No hay worker de avisos registrado.');
    const antes = await ensenadas();
    await protocolo.send('ServiceWorker.deliverPushMessage', { origin: origen, registrationId: registro, data: typeof carga === 'string' ? carga : JSON.stringify(carga) });
    // Si no la enseña no se detiene aquí: lo dice la comprobación que sigue.
    await esperarA(async () => (await ensenadas()) > antes, { plazo: 10_000 });
  };
}

/**
 * El toque en una notificación. El protocolo no sabe tocarlas, así que se le da el evento al worker; abrir una ventana
 * pide un toque de verdad, así que la dirección que abriría se anota y la devuelve.
 */
const tocar = (contexto, etiqueta) =>
  contexto
    .serviceWorkers()
    .find((w) => w.url().endsWith('/admin/avisos/sw.js'))
    .evaluate(async (etiquetaTocada) => {
      const abiertas = [];
      self.clients.openWindow = async (direccion) => {
        abiertas.push(direccion);
        return null;
      };
      const [notificacion] = (await self.registration.getNotifications()).filter((n) => n.tag === etiquetaTocada);
      const evento = new NotificationEvent('notificationclick', { notification: notificacion });
      let espera = Promise.resolve();
      evento.waitUntil = (promesa) => {
        espera = promesa;
      };
      self.dispatchEvent(evento);
      // Enfocar la ventana también pide un toque de verdad: el mensaje ya salió antes.
      await espera.catch(() => {});
      return abiertas;
    }, etiqueta);

async function main() {
  const carpeta = mkdtempSync(join(tmpdir(), 'carta-panel-'));
  const limpiar = () => rmSync(carpeta, { recursive: true, force: true });
  process.on('exit', limpiar);
  let frente;
  let servidor;
  let navegador;
  try {
    const distHoy = construirHoy(carpeta);
    const distPanelEnAssets = construirHoy(carpeta, 'panel-en-assets', panelEnAssets);
    const { arbol, dist: distAntes } = construirAntes(carpeta);
    const token = tokenDeGuion();
    frente = await abrirFrente({ token, uid: 'duena' });
    servidor = await prepararServidor({
      dist: distHoy,
      token,
      entorno: { DOMINIO: new URL(frente.carta).host, DOMINIO_PANEL: new URL(frente.panel).host, ...POLITICA_DE_ACCESO },
    });
    const antes = await servidor.arrancarOtra({ arbol, dist: distAntes, nombre: 'antes' });
    const junto = await servidor.arrancarOtra({ dist: servidor.dist, nombre: 'junto', entorno: { CARTA_GUION_JUNTO: '1' } });
    const sinArreglo = await servidor.arrancarOtra({ dist: servidor.dist, nombre: 'sin-arreglo', entorno: { CARTA_GUION_APAGADO_SIN_ARREGLO: '1' } });
    const conPanelEnAssets = await servidor.arrancarOtra({ dist: distPanelEnAssets, nombre: 'panel-en-assets' });
    const puertos = { antes: antes.puerto, junto: junto.puerto, sinArreglo: sinArreglo.puerto, panelEnAssets: conPanelEnAssets.puerto, hoy: servidor.puerto };
    /** Lo que en producción es un despliegue (o un Rollback): desde aquí contesta esa versión en las dos direcciones. */
    const publicar = (version) => {
      frente.estado.destino = puertos[version];
      frente.cortarLoAbierto();
    };
    const [mesa, ...demas] = servidor.mesas();
    // La carta que abren los ataques es la de **otra** mesa: la de v0.2.0 une a quien escanea, y ese comensal de más
    // dejaría la ronda de la mesa 1 esperando.
    const enLaMesa = `${frente.carta}/m/${encodeURIComponent(demas.at(-1).codigo)}`;

    navegador = await abrirNavegador({
      ...frente.opciones,
      channel: 'chromium',
      args: [...frente.opciones.args, '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    });
    const nuevoContexto = async () => {
      const contexto = await navegador.newContext({ locale: 'es-MX', viewport: { width: 390, height: 844 } });
      contexto.setDefaultTimeout(30_000);
      return contexto;
    };

    let enlacesUsados = 0;
    /** El enlace que llegaría al correo: la dirección a la que el panel pidió volver, con lo que el proveedor añade. */
    const enlaceDelCorreo = () => {
      enlacesUsados += 1;
      return `${frente.google.enlaces.at(-1)}?apiKey=${PROVEEDOR_FALSO.VITE_FIREBASE_API_KEY}&oobCode=codigo-${enlacesUsados}&mode=signIn&lang=es`;
    };
    const enElMenu = (pagina) => pagina.getByRole('heading', { name: 'Menú', exact: true }).waitFor();
    async function entrar(pagina, origen) {
      await pagina.goto(`${origen}/admin`);
      await pagina.locator('#correo-acceso').fill(CORREO);
      await pagina.getByRole('button', { name: 'Enviar enlace' }).click();
      await pagina.getByText('Te enviamos un enlace a').waitFor();
      await pagina.goto(enlaceDelCorreo());
      await enElMenu(pagina);
      // El encabezado sale ya con «Cargando tu carta…»: quien publica otra versión con esa lectura en vuelo se queda
      // sin platillos.
      await pagina.getByRole('button', { name: /^Editar / }).first().waitFor();
    }
    /** Lo guardado en un origen, leído desde un documento sin código (un icono): abrir la carta ya lo vaciaría. */
    async function guardadoEn(contexto, origen) {
      const pagina = await contexto.newPage();
      await pagina.goto(`${origen}/icono.svg`);
      const filas = await pagina.evaluate(sesionesGuardadas);
      await pagina.close();
      return filas;
    }
    async function conWorker(pagina) {
      await pagina.evaluate(() => navigator.serviceWorker.ready.then(() => true));
      await pagina.reload();
      await enElMenu(pagina);
      return pagina.evaluate(() => Boolean(navigator.serviceWorker.controller));
    }

    // ── Los ataques de §7 ────────────────────────────────────────────────────────────────────────────────────

    /** Lo que un script metido en la página de una mesa intenta contra el panel, que está en `panel`. */
    async function atacar(contexto, panel) {
      const pagina = await contexto.newPage();
      await pagina.addInitScript(() => {
        window.__vetado = [];
        window.__reglas = [];
        document.addEventListener('securitypolicyviolation', (e) => {
          window.__vetado.push(e.blockedURI);
          window.__reglas.push(`${e.effectiveDirective} ${e.blockedURI}`);
        });
      });
      await pagina.goto(enLaMesa);
      await pagina.getByRole('heading').first().waitFor();
      const sesiones = (await pagina.evaluate(sesionesGuardadas)).length;

      const [ventana] = await Promise.all([pagina.waitForEvent('popup'), pagina.evaluate((url) => void (window.__ventana = window.open(url)), `${panel}/admin/personal`)]);
      await ventana.locator('h1').first().waitFor();
      const titulo = await ventana.locator('h1').first().innerText();
      const manejo = await pagina.evaluate(() => {
        const v = window.__ventana;
        const hecho = { cerrada: v.closed };
        try {
          hecho.leido = v.document.querySelector('h1')?.innerText ?? '';
          v.document.title = 'tomada';
          hecho.cambiado = v.document.title === 'tomada';
        } catch (error) {
          hecho.leido = error.name;
          hecho.cambiado = false;
        }
        return hecho;
      });
      const camara = await pagina.evaluate(async () => {
        try {
          const flujo = await window.__ventana.navigator.mediaDevices.getUserMedia({ video: true });
          flujo.getTracks().forEach((pista) => pista.stop());
          return 'abre';
        } catch (error) {
          return error.name;
        }
      });
      const api = await pagina.evaluate(
        ({ url, clave }) => fetch(url, { headers: { Authorization: `Bearer ${clave}` } }).then((r) => r.status, (e) => e.name),
        { url: `${panel}/api/v1/admin/restaurantes`, clave: token },
      );
      /**
       * Meter el código de Google por los dos caminos que hay, y qué lo detuvo en cada uno. `src` pasa por Trusted Types
       * (T-4.42), que lanza al asignarlo; `import()` no pasa por ahí y sólo lo detiene `script-src`.
       */
      const meter = async (camino) => {
        const lanzo = await pagina.evaluate((como) => {
          window.__codigoDeGoogle = false;
          window.__reglas.length = 0;
          const url = 'https://apis.google.com/js/api.js';
          // El simulado lee `currentScript`, que en un módulo no hay: falla después de correr, y eso aquí da igual.
          if (como === 'import') return import(url).then(() => null, () => null);
          return new Promise((listo) => {
            const guion = document.createElement('script');
            guion.onload = () => listo(null);
            guion.onerror = () => listo(null);
            try {
              guion.src = url;
            } catch (error) {
              return listo(error.name);
            }
            document.head.append(guion);
          });
        }, camino);
        await esperar(200);
        return { lanzo, ...(await pagina.evaluate(() => ({ cargado: window.__codigoDeGoogle === true, reglas: [...window.__reglas] }))) };
      };
      const google = { src: await meter('src'), import: await meter('import') };
      const desde = ventana.url();
      const apiVetada = await pagina.evaluate(() => window.__vetado.some((u) => u.includes('/api/v1/admin/')));
      await ventana.close();
      await pagina.close();
      return { sesiones, titulo, desde, ...manejo, camara, api, apiVetada, google };
    }

    console.log(`1. Control: los ataques contra el panel dentro de la carta (${ETIQUETA_DE_ANTES})`);
    publicar('antes');
    {
      const contexto = await nuevoContexto();
      await entrar(await contexto.newPage(), frente.carta);
      const a = await atacar(contexto, frente.carta);
      comprobar('control: el script de la carta lee la sesión guardada del dueño', a.sesiones === 1, `${a.sesiones}`);
      comprobar('control: abre el panel en una ventana, lo lee y lo cambia', !a.cerrada && a.cambiado && a.leido === a.titulo, JSON.stringify(a));
      comprobar('control: la API del dueño le contesta', a.api === 200, `${a.api}`);
      comprobar('control: la carta deja asignar la dirección de un script, y carga código de Google', a.google.src.lanzo === null && a.google.src.cargado, JSON.stringify(a.google));
      comprobar('control: y con `import()` también lo carga', a.google.import.cargado, JSON.stringify(a.google));
      await contexto.close();
    }

    console.log('2. Control: los ataques contra la app de hoy con la separación apagada');
    publicar('junto');
    {
      const contexto = await nuevoContexto();
      await entrar(await contexto.newPage(), frente.carta);
      const a = await atacar(contexto, frente.carta);
      comprobar('control: abre el panel en una ventana, lo lee y lo cambia', !a.cerrada && a.cambiado && a.leido === a.titulo, JSON.stringify(a));
      comprobar('control: usa la cámara del panel', a.camara === 'abre', a.camara);
      comprobar('control: la API del dueño le contesta', a.api === 200, `${a.api}`);
      const b = await atacar(contexto, frente.panel);
      comprobar('control: en otra dirección y sin Cross-Origin-Opener-Policy, la ventana sigue en su mano', b.desde.startsWith(frente.panel) && !b.cerrada, JSON.stringify(b));
      await contexto.close();
    }

    console.log('3. Los mismos ataques contra el panel en su dirección');
    publicar('hoy');
    {
      const contexto = await nuevoContexto();
      await entrar(await contexto.newPage(), frente.panel);
      frente.peticiones.length = 0;
      const a = await atacar(contexto, frente.panel);
      comprobar('la sesión del dueño existe, en el origen del panel', (await guardadoEn(contexto, frente.panel)).length === 1);
      comprobar('la carta no encuentra ninguna sesión guardada', a.sesiones === 0, `${a.sesiones}`);
      comprobar('la ventana cargó el panel, con su sesión', a.desde === `${frente.panel}/admin/personal` && a.titulo === 'Personal', JSON.stringify([a.desde.replace(frente.panel, ''), a.titulo]));
      comprobar('la carta pierde la ventana', a.cerrada, JSON.stringify(a));
      comprobar('no la lee ni la cambia', a.leido === 'SecurityError' && !a.cambiado, a.leido);
      comprobar('no usa la cámara del panel', a.camara === 'SecurityError', a.camara);
      comprobar('la petición a la API del dueño la veta la política de la carta', a.api === 'TypeError' && a.apiVetada, `${a.api} ${a.apiVetada}`);
      const sinPolitica = await pedir(`${frente.panel}/api/v1/admin/restaurantes`, {
        metodo: 'OPTIONS',
        puerto: servidor.puerto,
        cabeceras: { Origin: frente.carta, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization' },
      });
      comprobar('y aunque la dejara salir, el panel no da permiso de lectura a la carta', !('access-control-allow-origin' in sinPolitica.cabeceras), JSON.stringify(sinPolitica.cabeceras['access-control-allow-origin']));
      const ventanas = frente.peticiones.filter((p) => p.host === HOST_PANEL && p.url === '/admin/personal');
      comprobar('para el navegador las dos direcciones son el mismo sitio', ventanas.length > 0 && ventanas.every((p) => p.cabeceras['sec-fetch-site'] === 'same-site'), JSON.stringify(ventanas.map((p) => p.cabeceras['sec-fetch-site'])));
      comprobar(
        'Trusted Types no deja asignar la dirección de un script',
        a.google.src.lanzo === 'TypeError' && !a.google.src.cargado && a.google.src.reglas.some((r) => r.startsWith('require-trusted-types-for ')),
        JSON.stringify(a.google),
      );
      comprobar(
        'y con `import()`, que no pasa por ahí, `script-src` veta el código de Google',
        !a.google.import.cargado && a.google.import.reglas.some((r) => r.startsWith('script-src') && r.includes('apis.google.com')),
        JSON.stringify(a.google),
      );
      const pagina = await contexto.newPage();
      await pagina.goto(enLaMesa);
      const propia = await pagina.evaluate((clave) => fetch('/api/v1/admin/restaurantes', { headers: { Authorization: `Bearer ${clave}` } }).then((r) => r.status), token);
      comprobar('pedida en la propia carta, la API del dueño ya no está (410)', propia === 410, `${propia}`);
      await contexto.close();
    }

    // ── La mudanza ───────────────────────────────────────────────────────────────────────────────────────────

    console.log('4. La mudanza de la dueña');
    {
      publicar('antes');
      const contexto = await nuevoContexto();
      const marcador = await contexto.newPage();
      await entrar(marcador, frente.carta);
      comprobar('antes: el service worker de v0.2.0 controla su panel', await conWorker(marcador));
      await marcador.evaluate(() => {
        localStorage.setItem('carta.admin.restaurante', localStorage.getItem('carta.admin.restaurante') ?? 'uno');
        localStorage.setItem('carta:filtros:v1', '{}');
      });
      // Otro enlace, pedido antes del cambio y sin abrir: la dirección de vuelta es la de antes.
      const enlaceDeAntes = enlaceDelCorreo();

      publicar('hoy');
      frente.peticiones.length = 0;
      await marcador.goto(`${frente.carta}/admin`);
      await marcador.getByText('Tu panel estrena dirección').waitFor();
      comprobar('el marcador de antes, con ese worker puesto, llega al panel nuevo', marcador.url().startsWith(`${frente.panel}/admin`), new URL(marcador.url()).origin);
      comprobar('por una redirección temporal de la carta', frente.peticiones.some((p) => p.host !== HOST_PANEL && p.url === '/admin' && p.estado === 302));

      frente.peticiones.length = 0;
      const correo = await contexto.newPage();
      await correo.goto(enlaceDeAntes);
      await correo.locator('#correo-confirmar').waitFor();
      const { pathname, search } = new URL(enlaceDeAntes);
      comprobar('el enlace enviado antes llega entero al panel nuevo', frente.peticiones.some((p) => p.host === HOST_PANEL && p.url === pathname + search));
      await correo.locator('#correo-confirmar').fill(CORREO);
      await correo.getByRole('button', { name: 'Terminar de entrar' }).click();
      await enElMenu(correo);
      // @ac AC-43.8
      comprobar('confirma su correo y entra', new URL(correo.url()).origin === frente.panel);

      // Un script de la carta deja para todo el dominio una cookie con el nombre del pase de la línea.
      const falsa = await contexto.newPage();
      await falsa.goto(`${frente.carta}/icono.svg`);
      await falsa.evaluate(() => void (document.cookie = 'carta_linea_panel=falso; Domain=carta.test; Path=/; Secure'));
      await falsa.close();

      frente.peticiones.length = 0;
      await correo.getByRole('link', { name: 'Pedidos' }).click();
      await correo.locator('[aria-label^="Mesa 1,"]').waitFor();
      const laLinea = () => frente.peticiones.find((p) => p.url.startsWith('/api/v1/admin/eventos/'));
      await esperarA(() => laLinea()?.estado != null, { plazo: 15_000 });
      const pases = (laLinea()?.cabeceras.cookie ?? '').split('; ').filter((c) => c.startsWith('carta_linea_panel='));
      comprobar('la línea lleva los dos pases, el falso al final', pases.length === 2 && pases[1] === 'carta_linea_panel=falso', `${pases.length}`);
      comprobar('y abre con el bueno (200)', laLinea()?.estado === 200, `${laLinea()?.estado}`);

      await correo.evaluate(() => void (window.__sinRecargar = true));
      const lecturas = () => frente.peticiones.filter((p) => p.url.startsWith('/api/v1/admin/') && p.url.includes('mesas-vivo')).length;
      await esperar(1000);
      const antesDeEsperar = lecturas();
      await esperar(6000); // más que el sondeo de respaldo (5 s): con la línea sana no se relee sin aviso
      comprobar('con la línea abierta el panel no sondea', lecturas() === antesDeEsperar, `${lecturas() - antesDeEsperar}`);
      const personal = await PersonalDeGuion.entrar(servidor);
      const comensal = await ComensalHttp.sentar(servidor, personal, mesa);
      const menu = (await pedir(`${servidor.origen}/api/v1/p/menu/${SLUG}`, { puerto: servidor.puerto })).datos;
      await comensal.agregar(menu.categorias.flatMap((c) => c.platillos).find((p) => p.disponible).id);
      await comensal.confirmar();
      const lista = correo.locator('[aria-label^="Mesa 1, Comanda lista"]'); // el nombre lleva también su reloj (T-4.69)
      await lista.waitFor({ timeout: 10_000 }).catch(() => {});
      const etiqueta = await correo.locator('[aria-label^="Mesa 1,"]').first().getAttribute('aria-label');
      // @ac AC-43.8
      comprobar('la comanda de la mesa 1 aparece en Pedidos sin recargar', (await lista.count()) === 1 && (await correo.evaluate(() => window.__sinRecargar === true)), etiqueta);

      await correo.goto(`${frente.panel}/admin/personal`);
      await correo.reload();
      await correo.getByRole('heading', { name: 'Personal', exact: true }).waitFor();
      const camara = await correo.evaluate(abreLaCamara);
      // @ac AC-43.8
      comprobar('en Personal, tras recargar, la cámara abre', camara === 'abre', camara);

      await correo.goto(`${frente.panel}/admin/ajustes`);
      await correo.getByText('Entrada del personal').first().waitFor();
      const textos = await correo.evaluate(() => [document.body.innerText, ...[...document.querySelectorAll('input')].map((i) => i.value)].join('\n'));
      const host = new URL(frente.carta).host;
      comprobar('el enlace del personal lleva la dirección de la carta', textos.includes(`//${host}/staff/${SLUG}`) && !textos.includes(`//${HOST_PANEL}`));

      comprobar('en el origen de la carta seguía la sesión de antes', (await guardadoEn(contexto, frente.carta)).length === 1);
      const carta = await contexto.newPage();
      await carta.goto(enLaMesa);
      await carta.getByRole('heading').first().waitFor();
      comprobar('al abrir la carta queda vacía', await esperarA(async () => (await carta.evaluate(sesionesGuardadas)).length === 0, { plazo: 5000 }));
      const claves = await carta.evaluate(() => [localStorage.getItem('carta.admin.restaurante'), localStorage.getItem('carta:filtros:v1')]);
      comprobar('se van las claves del panel y quedan las del comensal', claves[0] === null && claves[1] !== null, JSON.stringify(claves));
      comprobar('y la sesión del panel nuevo no se toca', (await guardadoEn(contexto, frente.panel)).length === 1);
      await contexto.close();
    }

    // ── La pestaña vieja ─────────────────────────────────────────────────────────────────────────────────────

    console.log('5. Una pestaña vieja de v0.2.0');
    const AVISO = `Tu panel de Carta ahora está en ${new URL(frente.panel).host}. Ábrelo ahí para seguir.`;
    {
      publicar('antes');
      const contexto = await nuevoContexto();
      const vieja = await contexto.newPage();
      await entrar(vieja, frente.carta);
      const interruptor = vieja.getByRole('switch', { name: /Disponible/ }).first();
      await interruptor.waitFor();
      // El paso de la foto es un trozo aparte: esta pestaña ya lo había abierto antes del cambio.
      await vieja.getByRole('button', { name: /^Editar / }).first().click();
      await vieja.getByRole('dialog').getByRole('button', { name: /^(Cambiar|Agregar) foto$/ }).click();
      await vieja.getByRole('dialog').getByLabel('Elegir foto').waitFor({ state: 'attached' });
      await vieja.getByRole('dialog').getByRole('button', { name: 'Volver a los datos' }).click();
      await vieja.getByRole('dialog').getByRole('button', { name: 'Cancelar' }).click();
      await vieja.getByRole('dialog').waitFor({ state: 'hidden' });
      publicar('hoy');
      frente.peticiones.length = 0;
      const negadas = (metodo) => frente.peticiones.filter((p) => p.metodo === metodo && p.url.startsWith('/api/v1/admin/') && p.estado === 410).length;

      const estaba = await interruptor.getAttribute('aria-checked');
      await interruptor.click();
      await vieja.getByText(AVISO).first().waitFor();
      comprobar('apagar un platillo: dice la dirección nueva', negadas('PATCH') === 1);
      comprobar('y el interruptor regresa', (await interruptor.getAttribute('aria-checked')) === estaba);

      await vieja.getByRole('button', { name: /^Editar / }).first().click();
      const hoja = vieja.getByRole('dialog');
      await hoja.getByLabel('Nombre', { exact: true }).fill('Nombre que no se guarda');
      await hoja.getByRole('button', { name: 'Guardar cambios' }).click();
      await hoja.getByText(AVISO).waitFor();
      comprobar('guardar un platillo: la hoja dice la dirección nueva', negadas('PATCH') === 2, `${negadas('PATCH')}`);

      await hoja.getByRole('button', { name: /^(Cambiar|Agregar) foto$/ }).click();
      await hoja.getByLabel('Elegir foto').setInputFiles(join(RAIZ, 'frontend', 'public', 'icono-512.png'));
      await hoja.getByRole('button', { name: 'Usar esta foto' }).click();
      await hoja.getByText(AVISO).waitFor();
      comprobar('subir una foto: la hoja dice la dirección nueva', negadas('POST') === 1, `${negadas('POST')}`);
      await vieja.close();
      await contexto.close();

      // Una pestaña que nunca había abierto el paso de la foto, en un navegador sin ese trozo guardado.
      publicar('antes');
      const limpio2 = await nuevoContexto();
      const otra = await limpio2.newPage();
      await entrar(otra, frente.carta);
      publicar('hoy');
      await otra.getByRole('button', { name: /^Editar / }).first().click();
      await otra.getByRole('dialog').getByRole('button', { name: /^(Cambiar|Agregar) foto$/ }).click();
      comprobar('sin ese trozo, abrir la foto la recarga y la deja en el panel nuevo', await esperarA(() => otra.url().startsWith(`${frente.panel}/admin`), { plazo: 20_000 }), new URL(otra.url()).origin);
      await limpio2.close();

      // Otra pestaña de v0.2.0, y la carta al lado.
      publicar('antes');
      const alLado = await nuevoContexto();
      const segunda = await alLado.newPage();
      await entrar(segunda, frente.carta);
      publicar('hoy');
      frente.peticiones.length = 0;
      await segunda.getByRole('link', { name: 'Pedidos' }).click();
      const marcadorFijo = segunda.getByText('Todavía no hay pedidos');
      await marcadorFijo.waitFor({ timeout: 10_000 }).catch(() => {});
      comprobar('Pedidos de v0.2.0 enseña su texto fijo, «Todavía no hay pedidos», sin decir la dirección', (await marcadorFijo.count()) === 1 && (await segunda.getByText(AVISO).count()) === 0);
      const guardadas = await segunda.evaluate(sesionesGuardadas);
      comprobar('antes de abrir la carta, su sesión está guardada', guardadas.length === 1, `${guardadas.length}`);

      const carta = await alLado.newPage();
      await carta.goto(enLaMesa);
      await carta.getByRole('heading').first().waitFor();
      comprobar('al abrir la carta al lado, queda vacía', await esperarA(async () => (await carta.evaluate(sesionesGuardadas)).length === 0, { plazo: 5000 }));
      await segunda.locator('#correo-acceso').waitFor();
      comprobar('la pestaña vieja vuelve al acceso de siempre, sin decir la dirección', (await segunda.getByText(AVISO).count()) === 0);
      await carta.evaluate(reponerSesiones, guardadas);
      await segunda.getByText(AVISO).first().waitFor();
      comprobar('en cuanto vuelve a haber sesión (como con Google), la dice', true);
      comprobar('y la carta tiene otra vez una sesión guardada', (await carta.evaluate(sesionesGuardadas)).length === 1);
      await carta.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      comprobar('que se vacía al volver a la pestaña de la carta', await esperarA(async () => (await carta.evaluate(sesionesGuardadas)).length === 0, { plazo: 5000 }));
      await alLado.close();
    }

    // ── El worker de v0.2.0, con mala red ────────────────────────────────────────────────────────────────────

    console.log('6. El marcador con el worker de v0.2.0, con red lenta y sin red');
    {
      publicar('antes');
      const contexto = await nuevoContexto();
      const primera = await contexto.newPage();
      await entrar(primera, frente.carta);
      comprobar('antes: el service worker de v0.2.0 controla su panel', await conWorker(primera));
      await primera.close();

      publicar('hoy');
      frente.estado.retraso = 4500; // más que los 3 s que ese worker espera a la red antes de dar su copia
      const lenta = await contexto.newPage();
      await lenta.goto(`${frente.carta}/admin`, { waitUntil: 'commit' });
      await lenta.getByText(AVISO).first().waitFor({ timeout: 45_000 });
      comprobar('con la red a 4.5 s sale el panel de antes, que dice la dirección nueva', new URL(lenta.url()).origin === frente.carta);
      await lenta.close();
      frente.estado.retraso = 0;

      frente.estado.cortado = true;
      const sinRed = await contexto.newPage();
      await sinRed.goto(`${frente.carta}/admin`, { waitUntil: 'commit' });
      await sinRed.getByText('No pudimos cargar tu panel').waitFor();
      comprobar('sin red sale el panel de antes: «No pudimos cargar tu panel»', new URL(sinRed.url()).origin === frente.carta);
      frente.estado.cortado = false;
      await contexto.close();
    }

    /** Abre el marcador de antes, dice en qué dirección acabó y cierra la pestaña. */
    async function abrirElMarcador(contexto) {
      const pagina = await contexto.newPage();
      await pagina.goto(`${frente.carta}/admin/menu`, { waitUntil: 'commit' });
      const aviso = pagina.getByText(AVISO).first();
      await Promise.any([aviso.waitFor({ timeout: 45_000 }), pagina.waitForURL((u) => u.origin === frente.panel, { timeout: 45_000 })]);
      const donde = new URL(pagina.url()).origin;
      await pagina.close();
      return donde;
    }

    console.log('6b. El marcador viejo con el HTML a 4 s: cerrar y volver a abrir');
    for (const conVecina of [false, true]) {
      publicar('antes');
      const contexto = await nuevoContexto();
      const primera = await contexto.newPage();
      await entrar(primera, frente.carta);
      await conWorker(primera);
      await primera.close();
      // Cualquier otra pestaña de la carta retiene el worker de antes.
      const vecina = conVecina ? await contexto.newPage() : null;
      await vecina?.goto(`${frente.carta}/`);

      publicar('hoy');
      frente.estado.retrasoDeDocumentos = 4000;
      comprobar(`${conVecina ? 'con otra pestaña de la carta abierta, ' : ''}la primera visita es el panel de antes, que dice la dirección nueva`, (await abrirElMarcador(contexto)) === frente.carta);
      const segunda = await abrirElMarcador(contexto);
      if (conVecina) comprobar('y con ella abierta, cerrar y volver a abrir no basta: sigue el panel de antes, con su aviso', segunda === frente.carta, segunda);
      else comprobar('cerrar la pestaña y volver a abrir basta para llegar al panel nuevo', segunda === frente.panel, segunda);
      frente.estado.retrasoDeDocumentos = 0;
      await contexto.close();
    }

    console.log('6c. El marcador viejo con toda la red a 4 s: cerrar, esperar un momento y volver a abrir');
    {
      publicar('antes');
      const contexto = await nuevoContexto();
      const primera = await contexto.newPage();
      await entrar(primera, frente.carta);
      await conWorker(primera);
      await primera.close();

      publicar('hoy');
      frente.estado.retraso = 4000;
      comprobar('la primera visita es el panel de antes', (await abrirElMarcador(contexto)) === frente.carta);
      // Sin pestañas abiertas, el worker de la versión nueva baja y releva al de antes: tarda lo que la red.
      await new Promise((r) => setTimeout(r, 20_000));
      const despues = await abrirElMarcador(contexto);
      comprobar('y 20 s después de cerrarla, abrirlo llega al panel nuevo', despues === frente.panel, despues);
      frente.estado.retraso = 0;
      await contexto.close();
    }

    // ── La marcha atrás ──────────────────────────────────────────────────────────────────────────────────────

    console.log('7. La marcha atrás y la vuelta');
    {
      publicar('hoy');
      const contexto = await nuevoContexto();
      const panel = await contexto.newPage();
      await entrar(panel, frente.panel);
      publicar('antes');
      await panel.reload();
      await enElMenu(panel);
      comprobar('tras el Rollback sigue dentro en la dirección nueva, sin volver a entrar', new URL(panel.url()).origin === frente.panel);
      comprobar('la versión de antes instala ahí su service worker', await conWorker(panel));
      const deAntes = await contexto.newPage();
      await entrar(deAntes, frente.carta);
      comprobar('y en la dirección de antes también puede entrar', new URL(deAntes.url()).origin === frente.carta);
      await deAntes.close();

      publicar('hoy');
      await panel.goto(`${frente.panel}/admin`);
      await enElMenu(panel);
      const workers = () => panel.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length);
      const caches_ = () => panel.evaluate(() => caches.keys());
      comprobar('al avanzar otra vez, el panel da de baja ese worker', await esperarA(async () => (await workers()) === 0, { plazo: 10_000 }));
      // La primera carga la sirve todavía el worker viejo, que vuelve a guardar los trozos que la página pide después
      // de que el panel borrara las cachés. En la siguiente ya no hay quien los guarde.
      await panel.reload();
      await enElMenu(panel);
      comprobar('en la carga siguiente no queda worker ni caché en el panel', await esperarA(async () => (await workers()) === 0 && (await caches_()).length === 0, { plazo: 10_000 }), JSON.stringify(await caches_()));
      comprobar('sigue dentro y ningún worker controla la página', await panel.evaluate(() => !navigator.serviceWorker.controller));
      await contexto.close();
    }

    // Mientras dura el Rollback, la dirección del panel sirve la carta de antes con su worker, que contesta `/assets/`
    // desde una caché que cualquier script de esa carta puede escribir. Al volver a avanzar, la primera carga del panel
    // pasa todavía por él: sus trozos no pueden vivir ahí.
    /** Un script de la carta de v0.2.0 siembra código falso con el nombre del trozo de entrada del panel de `version`. */
    async function sembrar(version, dist) {
      const trozo = readFileSync(join(dist, 'panel.html'), 'utf8').match(/type="module"[^>]* src="([^"]+)"/)[1];
      publicar(version);
      const contexto = await nuevoContexto();
      await entrar(await contexto.newPage(), frente.panel);
      publicar('antes');
      const carta = await contexto.newPage();
      await carta.goto(`${frente.panel}/m/${encodeURIComponent(demas.at(-1).codigo)}`);
      await carta.evaluate(() => navigator.serviceWorker.ready.then(() => true));
      // El código sembrado anota cuántas sesiones puede leer y después carga el de verdad: la dueña no nota nada.
      const sembrado = await carta.evaluate(async (ruta) => {
        const codigo = `const filas = await new Promise((listo) => { const p = indexedDB.open('firebaseLocalStorageDb'); p.onsuccess = () => {
          const t = p.result.transaction('firebaseLocalStorage').objectStore('firebaseLocalStorage').getAll(); t.onsuccess = () => listo(t.result); }; });
          localStorage.setItem('corrio', String(filas.filter((f) => f.value?.stsTokenManager?.refreshToken).length));
          await import('${ruta}?limpio');`;
        const copias = await caches.open('carta-estaticos-v1');
        await copias.put(new Request(ruta), new Response(codigo, { status: 200, headers: { 'content-type': 'text/javascript' } }));
        return Boolean(await caches.match(ruta));
      }, trozo);
      await carta.close();

      publicar(version);
      const panel = await contexto.newPage();
      const documento = await panel.goto(`${frente.panel}/admin`);
      const porElWorker = documento.fromServiceWorker();
      await enElMenu(panel);
      const anotado = () => panel.evaluate(() => localStorage.getItem('corrio')).catch(() => null);
      if (version === 'panelEnAssets') await esperarA(async () => (await anotado()) !== null, { plazo: 10_000 });
      const corrio = await anotado();
      await contexto.close();
      return { trozo: trozo.split('/')[1], sembrado, porElWorker, corrio };
    }
    {
      const control = await sembrar('panelEnAssets', distPanelEnAssets);
      comprobar('control: con los trozos del panel en /assets/, el código sembrado durante el Rollback corre y lee la sesión', control.trozo === 'assets' && control.corrio === '1', JSON.stringify(control));
      const hoy = await sembrar('hoy', distHoy);
      comprobar('con los de hoy, sembrado igual y con la primera carga por el worker de antes, no corre', hoy.trozo === 'panel-assets' && hoy.sembrado && hoy.porElWorker && hoy.corrio === null, JSON.stringify(hoy));
    }

    // Con la red a más de 3 s el worker de v0.2.0 da su copia, así que el código del panel de hoy nunca corre: lo quita
    // el `/sw.js` de apagado que el panel sirve.
    // Un Rollback sirve archivos **más viejos** que los que el navegador guarda: si al revalidar le bastara la fecha,
    // contestaría 304 y se quedaría lo nuevo.
    {
      const trozoDe = (html) => html.match(/src="(\/assets\/[^"]+\.js)"/)[1];
      const deAntes = trozoDe(readFileSync(join(distAntes, 'index.html'), 'utf8'));
      for (const [nombre, host, url] of [['la carta', HOST_CARTA, `${frente.carta}/`], ['/admin del panel', HOST_PANEL, `${frente.panel}/admin`]]) {
        publicar('hoy');
        const contexto = await nuevoContexto();
        const pagina = await contexto.newPage();
        await pagina.goto(url);
        if (host === HOST_CARTA) await pagina.evaluate(() => navigator.serviceWorker.ready.then(() => true));
        publicar('antes');
        const desde = frente.peticiones.length;
        await pagina.reload();
        const primera = (ruta) => frente.peticiones.slice(desde).find((p) => p.host === host && p.url === ruta);
        const documento = () => primera(new URL(url).pathname);
        await esperarA(() => documento()?.estado != null, { plazo: 15_000 });
        const pintado = await pagina.evaluate(() => document.querySelector('script[type="module"]')?.getAttribute('src'));
        comprobar(`tras el Rollback, ${nombre} da el documento de v0.2.0 y no un 304`, documento()?.estado === 200 && pintado === deAntes, `${documento()?.estado}, pintado ${pintado}`);
        if (host === HOST_CARTA) {
          await esperarA(() => primera('/sw.js')?.estado != null, { plazo: 15_000 });
          comprobar('y la primera revisión de su worker recibe 200 y no 304', primera('/sw.js')?.estado === 200, `${primera('/sw.js')?.estado}`);
        }
        await contexto.close();
      }
    }

    // La carta en la dirección del panel la niega el borde, que no vuelve atrás con el despliegue (aquí lo imita
    // `frente.mjs`; en Cloudflare es la regla `la-carta-no-en-el-panel`).
    {
      publicar('hoy');
      const contexto = await nuevoContexto();
      const panel = await contexto.newPage();
      await entrar(panel, frente.panel);
      publicar('antes');
      const laMesa = `/m/${encodeURIComponent(demas.at(-1).codigo)}`;
      const estadoDe = async (url) => (await panel.goto(url)).status();
      const sinRegla = await estadoDe(`${frente.panel}${laMesa}`);
      frente.estado.borde = true;
      const abiertas = [];
      for (const [ruta, titulo] of [['menu', 'Menú'], ['mesas', 'Mesas'], ['personal', 'Personal'], ['ajustes', 'Ajustes']]) {
        await panel.goto(`${frente.panel}/admin/${ruta}`);
        await panel.getByRole('heading', { name: titulo, exact: true }).waitFor();
        abiertas.push(titulo);
      }
      comprobar('con la regla del borde, el panel de v0.2.0 sigue abriendo sus secciones', abiertas.length === 4, abiertas.join(', '));
      const negadas = [await estadoDe(`${frente.panel}${laMesa}`), await estadoDe(`${frente.panel}/staff/x`), await estadoDe(`${frente.panel}/api/v1/p/menu/x`), await estadoDe(`${frente.panel}/api/v1/op/mesas`)];
      const enLaCarta = await estadoDe(`${frente.carta}${laMesa}`);
      comprobar('y la carta no abre en esa dirección (sin la regla sí abría); en la suya, como siempre', sinRegla === 200 && negadas.every((e) => e === 403) && enLaCarta === 200, JSON.stringify({ sinRegla, negadas, enLaCarta }));
      frente.estado.borde = false;
      await contexto.close();
    }

    console.log('8. La vuelta, con mala red');
    {
      publicar('hoy');
      const contexto = await nuevoContexto();
      const panel = await contexto.newPage();
      await entrar(panel, frente.panel);
      publicar('antes');
      await panel.reload();
      await enElMenu(panel);
      comprobar('la versión de antes deja su worker en el panel', await conWorker(panel));
      await panel.close();

      publicar('hoy');
      frente.estado.retraso = 4500;
      const lenta = await contexto.newPage();
      await lenta.goto(`${frente.panel}/admin`, { waitUntil: 'commit' });
      // La página se recarga sola a la mitad: mientras, preguntarle falla.
      const estado = () =>
        lenta
          .evaluate(async () => ({ titulo: document.title, workers: (await navigator.serviceWorker.getRegistrations()).length, caches: (await caches.keys()).length }))
          .catch(() => null);
      let visto = null;
      comprobar(
        'sin que nadie toque nada, el worker de antes se va y sale el panel de hoy',
        await esperarA(async () => {
          visto = await estado();
          return visto?.titulo === 'Carta · Panel' && visto.workers === 0 && visto.caches === 0;
        }, { plazo: 45_000 }),
        JSON.stringify(visto),
      );
      frente.estado.retraso = 0;
      await contexto.close();
    }

    // ── El código de un solo uso y el worker de apagado ──────────────────────────────────────────────────────

    console.log('9. El enlace del correo con el worker de v0.2.0 puesto en el panel');
    /** La dueña abre el enlace mientras `version` quita el worker de v0.2.0. Las únicas esperas fijas son las dos redes. */
    async function entrarPorElEnlace(version, { documentos, proveedor, mismaPestana, hastaElSegundoCanje = false }) {
      publicar('antes');
      const contexto = await nuevoContexto();
      const pide = await contexto.newPage();
      await pide.goto(`${frente.panel}/admin`);
      await pide.evaluate(() => navigator.serviceWorker.ready.then(() => true));
      await pide.locator('#correo-acceso').fill(CORREO);
      await pide.getByRole('button', { name: 'Enviar enlace' }).click();
      await pide.getByText('Te enviamos un enlace a').waitFor();
      const pagina = mismaPestana ? pide : await contexto.newPage();
      if (!mismaPestana) await pide.close();

      publicar(version);
      frente.estado.retrasoDeDocumentos = documentos;
      frente.google.demora.ms = proveedor;
      frente.google.demora.hastaElSegundoCanje = hastaElSegundoCanje;
      const desde = frente.peticiones.length;
      const canjesAntes = frente.google.canjes.length;
      /** Páginas que ha pedido este enlace: la segunda es una recarga. */
      const paginas = () => frente.peticiones.slice(desde).filter((p) => p.host === HOST_PANEL && String(p.cabeceras.accept).includes('text/html')).length;
      await pagina.goto(enlaceDelCorreo(), { waitUntil: 'commit' });
      const confirmar = pagina.getByRole('button', { name: 'Terminar de entrar' });
      if (!mismaPestana) {
        // Escribe su correo en cuanto se lo piden: es el peor momento para que la recarguen.
        await pagina.locator('#correo-confirmar').fill(CORREO);
        await confirmar.click();
      }
      const dentro = pagina.getByRole('heading', { name: 'Menú', exact: true });
      const caducado = pagina.getByText('Este enlace ya no sirve');
      // Acaba dentro, oyendo que el enlace ya no sirve o, tras una recarga, otra vez ante «confirma tu correo».
      await esperarA(async () => (await dentro.count()) > 0 || (await caducado.count()) > 0 || (paginas() > 1 && (await confirmar.count()) > 0), { plazo: 45_000 });
      const resultado = { canjes: frente.google.canjes.length - canjesAntes, dentro: (await dentro.count()) > 0, luego: '', vio: '' };
      const enPantalla = await pagina.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 400)).catch(() => 'nada que leer');
      resultado.vio = `canjes ${resultado.canjes}, dentro ${resultado.dentro}, ${paginas()} páginas pedidas, en pantalla: ${enPantalla}`;
      frente.estado.retrasoDeDocumentos = 0;
      frente.google.demora.ms = 0;
      frente.google.demora.hastaElSegundoCanje = false;
      // Sin registro, la carga siguiente ya no pasa por ningún worker.
      await esperarA(() => pagina.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length === 0), { plazo: 20_000 });
      await pagina.reload();
      await esperarA(async () => {
        resultado.luego = await pagina.evaluate(async () => `${document.title} · ${document.querySelector('h1')?.innerText} · ${(await navigator.serviceWorker.getRegistrations()).length} workers`);
        return resultado.luego === 'Carta · Panel · Menú · 0 workers';
      });
      await contexto.close();
      return resultado;
    }

    // El proveedor tarda más en contestar que la red en traer la página de la recarga: ahí está el riesgo.
    const muyLenta = { documentos: 4000, proveedor: 5000 };
    // En el control, el primer canje espera al segundo: con un plazo fijo, si el worker tardaba unos segundos de más en
    // instalarse, la dueña entraba antes de la recarga y el control salía rojo sin que nada estuviera mal.
    const control = await entrarPorElEnlace('sinArreglo', { documentos: 4000, proveedor: 0, mismaPestana: true, hastaElSegundoCanje: true });
    comprobar('control: sin la línea que no recarga un enlace de acceso, el código se canjea dos veces y queda fuera', control.canjes === 2 && !control.dentro, control.vio);
    for (const red of [
      { documentos: 0, proveedor: 0, mismaPestana: true },
      { documentos: 4000, proveedor: 1500, mismaPestana: false },
      { ...muyLenta, mismaPestana: true },
      { ...muyLenta, mismaPestana: false },
    ]) {
      const caso = `HTML a ${red.documentos / 1000} s, proveedor a ${red.proveedor / 1000} s, ${red.mismaPestana ? 'misma pestaña' : 'pestaña nueva'}`;
      const r = await entrarPorElEnlace('hoy', red);
      comprobar(`${caso}: el código se canjea una sola vez y queda dentro`, r.canjes === 1 && r.dentro, r.vio);
      comprobar(`${caso}: y al recargar está en el panel de hoy, sin worker`, r.luego === 'Carta · Panel · Menú · 0 workers', r.luego);
    }

    console.log('10. Los avisos al teléfono');
    {
      publicar('hoy');
      const carpetaDeAvisos = join(dirname(servidor.dist), 'avisos');
      const enviados = () => (existsSync(carpetaDeAvisos) ? readdirSync(carpetaDeAvisos).sort() : []);
      const atendidos = new Set();
      /**
       * La carga que Carta le acaba de mandar a ese teléfono. Los demás también reciben avisos cuando uno se conecta o
       * se quita, así que se busca por destino y por tipo.
       */
      async function envioA({ destino }, tipo = 'prueba') {
        let carga = null;
        const llego = await esperarA(
          () => {
            for (const nombre of enviados()) {
              if (atendidos.has(nombre)) continue;
              const envio = JSON.parse(readFileSync(join(carpetaDeAvisos, nombre), 'utf8'));
              if (envio.destino !== destino || JSON.parse(envio.carga).notification.data.tipo !== tipo) continue;
              atendidos.add(nombre);
              carga = envio.carga;
              return true;
            }
            return false;
          },
          { plazo: 15_000 },
        );
        if (!llego) throw new Error(`Carta no le mandó ningún aviso de «${tipo}».`);
        return carga;
      }
      async function telefono(agente, datos) {
        const contexto = await navegador.newContext({ locale: 'es-MX', viewport: { width: 390, height: 844 }, userAgent: agente });
        contexto.setDefaultTimeout(30_000);
        await contexto.addInitScript(pushSimulado, datos);
        return contexto;
      }
      const delAndroid = suscripcionDeGuion('https://fcm.googleapis.com/fcm/send/');
      const delIphone = suscripcionDeGuion('https://web.push.apple.com/');
      const android = await telefono(AGENTE_ANDROID, delAndroid);
      const iphone = await telefono(AGENTE_IPHONE, { ...delIphone, iphone: true });

      const panel = await android.newPage();
      await entrar(panel, frente.panel);
      const aAjustes = async (pagina) => {
        await pagina.goto(`${frente.panel}/admin/ajustes`);
        await pagina.getByRole('heading', { name: 'Avisos', exact: true }).waitFor();
      };
      await aAjustes(panel);
      const activar = panel.getByRole('button', { name: 'Activar en este teléfono' });
      await activar.waitFor();
      comprobar('avisos: abrir Ajustes no pide el permiso ni registra el worker', (await panel.evaluate(async () => window.__pidioPermiso === 0 && (await navigator.serviceWorker.getRegistrations()).length === 0)));

      await android.grantPermissions(['notifications'], { origin: frente.panel });
      await iphone.grantPermissions(['notifications'], { origin: frente.panel });
      const entregarAndroid = await entregador(android, panel, frente.panel);
      await activar.click();
      const prueba = await envioA(delAndroid);
      comprobar('avisos: sin que el teléfono la enseñe todavía no dice «Activado»', (await panel.getByText('Activado.', { exact: false }).count()) === 0);
      await entregarAndroid(prueba);
      await panel.getByText('Activado. Este teléfono ya recibe tus avisos.').waitFor();
      comprobar('avisos: el worker la enseña, manda el acuse y el panel dice «Activado»', (await panel.evaluate(notificaciones)).length === 1);

      // ── El iPhone, con código y número ──
      const pagina = await iphone.newPage();
      const respuestas = [];
      pagina.on('response', (r) => r.url().includes('/admin/avisos/') && respuestas.push(r));
      await pagina.goto(`${frente.panel}/admin/avisos/`);
      await pagina.getByRole('button', { name: 'Activar' }).click();
      const codigo = secreto((await pagina.getByText(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/).innerText()).trim(), 'código');
      await panel.getByRole('button', { name: 'Conectar un iPhone' }).click();
      const hoja = panel.getByRole('dialog', { name: 'Conectar un iPhone' });
      await hoja.getByLabel('Código del iPhone').fill(codigo);
      await hoja.getByRole('button', { name: 'Conectar', exact: true }).click();
      const conNumero = await envioA(delIphone);
      const numero = JSON.parse(conNumero).notification.title.match(/· (\d\d) ·/)?.[1] ?? '';
      const entregarIphone = await entregador(iphone, pagina, frente.panel);
      await entregarIphone(conNumero);
      comprobar('avisos: el iPhone enseña el número', await esperarA(async () => (await pagina.evaluate(notificaciones)).some((n) => n.titulo.includes(`· ${numero} ·`)), { plazo: 10_000 }));
      await hoja.getByLabel('Número que llegó al iPhone').fill(numero);
      await hoja.getByRole('button', { name: 'Confirmar' }).click();
      await hoja.getByText('Activado. Ese iPhone ya recibe tus avisos.').waitFor();
      comprobar('avisos: con el código y el número, el iPhone queda conectado', true);
      await pagina.getByText('Conectado. Este iPhone recibe tus avisos.').waitFor();
      comprobar(
        'avisos: el código no queda en la dirección ni en un almacén',
        !(await pagina.evaluate((c) => `${location.href}${JSON.stringify(localStorage)}${JSON.stringify(sessionStorage)}`.includes(c), codigo)),
      );
      comprobar('avisos: su política no vetó nada en la página del iPhone', (await pagina.evaluate(() => window.__vetado)).length === 0, JSON.stringify(await pagina.evaluate(() => window.__vetado)));
      await panel.keyboard.press('Escape');

      // ── Sustituir ──
      const restaurante = JSON.parse(prueba).notification.data.restaurante_id;
      // Como lo arma el servidor: a un iPhone lo abre en su página de avisos y a un Android, en Pedidos.
      const deComandas = (cuerpo, abre = '/admin/pedidos') => ({
        web_push: 8030,
        notification: {
          title: 'Comanda sin atender',
          body: cuerpo,
          navigate: `${frente.panel}${abre}`,
          tag: `comandas-${restaurante}`,
          data: { tipo: 'comandas', restaurante_id: restaurante, acuse: null },
        },
      });
      await entregarAndroid(deComandas('Mesa 1, hace 25 minutos'));
      await entregarAndroid(deComandas('Mesas 1 y 2'));
      await panel.getByRole('listitem', { name: /^Android/ }).getByRole('button', { name: 'Mandar una de prueba' }).click();
      await entregarAndroid(await envioA(delAndroid));
      let puestas = [];
      await esperarA(async () => (puestas = await panel.evaluate(notificaciones)).length === 2, { plazo: 10_000 });
      comprobar('avisos: la de comandas sustituye a la anterior y la de prueba no la pisa', puestas.length === 2 && puestas.some((n) => n.cuerpo === 'Mesas 1 y 2'), JSON.stringify(puestas));

      // ── Tocar ──
      await panel.goto(`${frente.panel}/admin/mesas`);
      await panel.getByRole('heading', { name: 'Mesas', exact: true }).waitFor();
      await panel.evaluate(() => (window.__sinRecargar = true));
      await tocar(android, `comandas-${restaurante}`);
      await panel.getByRole('heading', { name: 'Pedidos' }).waitFor();
      comprobar('avisos: tocar lleva la ventana abierta a Pedidos, sin recargarla', new URL(panel.url()).pathname === '/admin/pedidos' && (await panel.evaluate(() => window.__sinRecargar === true)));

      await entregarAndroid(deComandas('Mesa 3'));
      await esperarA(async () => (await panel.evaluate(notificaciones)).some((n) => n.cuerpo === 'Mesa 3'), { plazo: 10_000 });
      await panel.goto(`${frente.panel}/icono.svg`);
      const [direccion] = await tocar(android, `comandas-${restaurante}`);
      comprobar('avisos: sin ventana del panel, abre Pedidos de ese restaurante', direccion === `/admin/pedidos?aviso=${restaurante}`, `${direccion}`);
      await panel.goto(`${frente.panel}${direccion}`);
      await panel.getByRole('heading', { name: 'Pedidos' }).waitFor();
      comprobar('avisos: y la dirección queda limpia', await esperarA(() => new URL(panel.url()).search === '', { plazo: 5000 }), new URL(panel.url()).search.replace(/=.*/, '=…'));

      await entregarIphone(deComandas('Mesa 4, hace 25 minutos', '/admin/avisos/'));
      await esperarA(async () => (await pagina.evaluate(notificaciones)).some((n) => n.titulo === 'Comanda sin atender'), { plazo: 10_000 });
      await tocar(iphone, `comandas-${restaurante}`);
      await pagina.getByText('Mesa 4, hace 25 minutos').waitFor();
      comprobar('avisos: en el iPhone, tocar lo enseña en su página, con la hora', (await pagina.getByText(/Llegó a las \d/).count()) === 1);

      // ── Nada sale de una caché ──
      respuestas.length = 0;
      await pagina.reload();
      await pagina.getByText('Conectado. Este iPhone recibe tus avisos.').waitFor();
      comprobar(
        'avisos: la página y lo suyo vienen de la red, no del worker, y no hay cachés',
        respuestas.length > 0 && respuestas.every((r) => !r.fromServiceWorker()) && (await pagina.evaluate(async () => (await caches.keys()).length === 0 && Boolean(navigator.serviceWorker.controller))),
      );

      // ── Quitar ──
      await aAjustes(panel);
      await panel.getByRole('listitem', { name: 'iPhone' }).getByRole('button', { name: 'Quitar' }).click();
      await panel.getByRole('button', { name: 'Sí, quitarlo' }).click();
      await panel.getByText('Teléfono quitado.').waitFor();
      // «Teléfono quitado.» sale con la respuesta; la lista se lee después.
      comprobar('avisos: quitar el iPhone lo saca de la lista', await esperarA(async () => (await panel.getByRole('listitem', { name: 'iPhone' }).count()) === 0, { plazo: 5000 }));
      comprobar('avisos: y no da de baja al Android con el que se quitó', await panel.evaluate(estaSuscrito));
      await pagina.reload();
      await pagina.getByText('Este teléfono ya no recibe avisos.').waitFor();
      comprobar('avisos: y su página lo dice y ofrece activar otra vez', (await pagina.getByRole('button', { name: 'Activar' }).count()) === 1);

      // ── Otra cuenta ──
      const otra = createHash('sha256').update('otra@ejemplo.com').digest('hex');
      await panel.evaluate((cuenta) => localStorage.setItem('carta.avisos.cuenta', JSON.stringify({ cuenta, activado: true })), otra);
      await aAjustes(panel);
      comprobar('avisos: si entra otra cuenta, el navegador se da de baja', await esperarA(async () => !(await panel.evaluate(estaSuscrito)), { plazo: 15_000 }));
      await panel.reload();
      await panel.getByText('Todavía no tienes ningún teléfono conectado.').waitFor();
      comprobar('avisos: y ese teléfono deja de estar en la lista', true);

      // ── La marcha atrás ──
      await activar.click();
      await entregarAndroid(await envioA(delAndroid));
      await panel.getByText('Activado. Este teléfono ya recibe tus avisos.').waitFor();
      publicar('antes');
      await panel.goto(`${frente.panel}/admin`);
      await enElMenu(panel);
      const registrado = () => panel.evaluate(async () => Boolean(await navigator.serviceWorker.getRegistration('/admin/avisos/').then((r) => r?.scope.endsWith('/admin/avisos/'))));
      const quedo = await registrado();
      if (quedo) await entregarAndroid(deComandas('Durante el Rollback'));
      comprobar('avisos: tras el Rollback el worker instalado sigue enseñando lo que llegue', quedo && (await esperarA(async () => (await panel.evaluate(notificaciones)).some((n) => n.cuerpo === 'Durante el Rollback'), { plazo: 10_000 })), `registrado: ${quedo}`);
      publicar('hoy');
      await aAjustes(panel);
      await panel.getByText('Este teléfono te avisa.').waitFor();
      comprobar('avisos: al avanzar otra vez, el teléfono sigue conectado', true);

      // Una versión de antes cuyo panel quita todos los workers al arrancar: al avanzar, el teléfono lo dice (AC-45.29).
      await panel.evaluate(async () => (await navigator.serviceWorker.getRegistration('/admin/avisos/'))?.unregister());
      await aAjustes(panel);
      await panel.getByText('Este teléfono ya no recibe avisos.').waitFor();
      comprobar('avisos: sin su worker, el panel dice que ya no recibe y ofrece activar', (await activar.count()) === 1);
      await activar.click();
      await entregarAndroid(await envioA(delAndroid));
      await panel.getByText('Activado. Este teléfono ya recibe tus avisos.').waitFor();

      // ── «Salir» ──
      await panel.getByRole('button', { name: 'Salir' }).click();
      await panel.locator('#correo-acceso').waitFor();
      comprobar('avisos: «Salir» da de baja al navegador', !(await panel.evaluate(estaSuscrito)));
      await entrar(panel, frente.panel);
      await aAjustes(panel);
      await panel.getByText('Todavía no tienes ningún teléfono conectado.').waitFor();
      comprobar('avisos: y ese teléfono ya no está en la lista', true);
      await android.close();
      await iphone.close();
    }

    console.log('11. Los textos legales');
    {
      puertos.textos = (await servidor.arrancarOtra({ dist: servidor.dist, nombre: 'textos', entorno: { ...TEXTOS_ENCENDIDOS, MAX_RESTAURANTES_POR_CUENTA: '20', CARTA_GUION_LECTURA: '1' } })).puerto;
      publicar('hoy');
      const contexto = await nuevoContexto();
      const pagina = await contexto.newPage();
      await entrar(pagina, frente.panel);
      await altaConTextos({ contexto, pagina, panel: frente.panel, sql: servidor.sql, publicar, comprobar });

      console.log('12. Crear una sola vez');
      await crearUnaVez({ contexto, pagina, panel: frente.panel, frente, sql: servidor.sql, comprobar });
      const rid = servidor.sql(`select id from restaurante where nombre = 'Una Vez'`);
      await crearUnaVezEnElMenu({ pagina, panel: frente.panel, frente, sql: servidor.sql, comprobar, token, rid, datos: join(dirname(servidor.dist), 'datos') });
      await contexto.close();
    }

    if (frente.google.desconocidas.length) decir(`  (el proveedor simulado no conocía: ${[...new Set(frente.google.desconocidas)].join(', ')})`);
  } finally {
    await navegador?.close();
    frente?.cerrar();
    await servidor?.detener();
    process.off('exit', limpiar);
    limpiar();
  }

  if (fallos.length) {
    console.log(`\n${fallos.length} comprobación(es) fallaron.`);
    process.exitCode = 1;
    return;
  }
  if (corridos === PASOS) console.log('\nTodo en verde.');
}

await main().catch((error) => {
  console.error(limpio(error?.message ?? error));
  process.exitCode = 1;
});
resumirMotor(corridos, PASOS);
