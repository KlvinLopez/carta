/**
 * Los avisos al teléfono en los guiones de Chromium (T-4.60 y T-4.71). El servicio de push no se llama: el servidor de
 * guiones deja en un archivo lo que mandaría y aquí se le entrega al worker con el protocolo del navegador. Sólo sirve
 * con el Chromium entero (`channel: 'chromium'`): el reducido de Playwright niega siempre las notificaciones.
 *
 * `alcance` es la carpeta del worker: `/admin/avisos/` o `/staff/_avisos/`.
 */
import { createECDH, randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { esperarA, secreto } from './comun.mjs';

/** Un Chrome en un teléfono Android: con él salen los renglones de la batería (AC-45.38). */
export const AGENTE_ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36';

/** Lo que daría un navegador al suscribirse: una dirección de un servicio de verdad, que nadie llama, y sus llaves. */
export function suscripcionDeGuion(prefijo) {
  const curva = createECDH('prime256v1');
  curva.generateKeys();
  return {
    destino: secreto(`${prefijo}${randomBytes(12).toString('base64url')}`, 'destino'),
    p256dh: secreto(curva.getPublicKey().toString('base64url'), 'llave'),
    auth: secreto(randomBytes(16).toString('base64url'), 'llave'),
  };
}

/** En las páginas: el servicio de push del navegador (sin red no existe) y la cuenta de las veces que se pidió permiso. */
export function pushSimulado({ destino, p256dh, auth, iphone }) {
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

/**
 * En una página, en los dos motores: un Android que ya recibe avisos, sin worker ni servicio de push. Sirve para medir lo
 * que la pantalla le dice (T-4.126); lo que Carta sabe de él lo contesta quien lo usa, con `route`.
 */
export function yaRecibeEnAndroid(agente) {
  Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => agente });
  window.PushManager ??= class {};
  window.Notification ??= class {};
  Object.defineProperty(Notification, 'permission', { configurable: true, get: () => 'granted' });
  const suscripcion = { endpoint: 'https://fcm.googleapis.com/fcm/send/de-guion', options: {}, unsubscribe: async () => true };
  navigator.serviceWorker.getRegistration = async (alcance) => ({
    scope: new URL(alcance, location.origin).href,
    pushManager: { getSubscription: async () => suscripcion },
    getNotifications: async () => [],
  });
}

/** En la página: si el navegador sigue suscrito. */
export const estaSuscrito = () => Object.keys(localStorage).some((clave) => clave.startsWith('guion-push:'));

/** En la página: las notificaciones que enseña el worker de ese alcance. */
export const notificaciones = (alcance) =>
  navigator.serviceWorker.getRegistration(alcance).then(async (registro) =>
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
export async function entregador(contexto, pagina, origen, alcance) {
  const protocolo = await contexto.newCDPSession(pagina);
  let registro = null;
  protocolo.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
    for (const r of registrations) if (r.scopeURL === `${origen}${alcance}`) registro = r.isDeleted ? null : r.registrationId;
  });
  await protocolo.send('ServiceWorker.enable');
  // Al volver a activar puede quedar un momento el worker de antes: se suman los dos.
  const ensenadas = async () => {
    const workers = contexto.serviceWorkers().filter((w) => w.url() === `${origen}${alcance}sw.js`);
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
export const tocar = (contexto, alcance, etiqueta) =>
  contexto
    .serviceWorkers()
    .find((w) => w.url().endsWith(`${alcance}sw.js`))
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

/**
 * Para ese servidor de guiones, una función que da la carga que Carta le acaba de mandar a ese teléfono. Los demás
 * también reciben avisos cuando uno se conecta o se quita, así que se busca por destino y por tipo, y cada envío se da
 * una vez.
 */
export function enviosDe(servidor) {
  const carpeta = join(dirname(servidor.dist), 'avisos');
  const atendidos = new Set();
  return async ({ destino }, tipo = 'prueba') => {
    let carga = null;
    const llego = await esperarA(
      () => {
        for (const nombre of existsSync(carpeta) ? readdirSync(carpeta).sort() : []) {
          if (atendidos.has(nombre)) continue;
          const envio = JSON.parse(readFileSync(join(carpeta, nombre), 'utf8'));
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
  };
}
