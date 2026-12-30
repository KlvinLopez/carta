// Lo que la página de avisos y el panel le piden al navegador: el permiso, el worker de avisos y su suscripción.
//
// **Nada de `serviceWorker.ready`**: sólo se cumple en una página que esté dentro del alcance del worker, y el panel
// queda fuera a propósito (ADR-025 §2). Se espera al worker que devuelve `register`.
import type { Suscripcion } from './servicio';

export const AMBITO = '/admin/avisos/';
export const WORKER = '/admin/avisos/sw.js';
const PLAZO_ACTIVACION_MS = 10_000;

export type Aparato = 'android' | 'iphone' | 'otro';

/** En una computadora o una tablet sólo se ofrece conectar un teléfono. */
export function aparato(agente: string = navigator.userAgent): Aparato {
  if (/iPhone|iPod/.test(agente)) return 'iphone';
  return /Android/.test(agente) && /Mobile/.test(agente) ? 'android' : 'otro';
}

/** Cómo se llama el navegador en los ajustes de Android. Con duda, «tu navegador»: un nombre equivocado manda a otra app. */
export function nombreDelNavegador(agente: string = navigator.userAgent): string {
  if (/SamsungBrowser\//.test(agente)) return 'Samsung Internet';
  if (/Firefox\//.test(agente)) return 'Firefox';
  // Chrome termina ahí; los demás añaden lo suyo (Edge, Opera, el de Xiaomi…) o se anuncian como «Version/» (dentro de otra app).
  return !/Version\//.test(agente) && /Chrome\/[\d.]+ (Mobile )?Safari\/[\d.]+$/.test(agente) ? 'Chrome' : 'tu navegador';
}

/** Abierta desde el ícono de la pantalla de inicio. */
export function instalada(ventana: Window = window): boolean {
  return (ventana.navigator as Navigator & { standalone?: boolean }).standalone === true || ventana.matchMedia?.('(display-mode: standalone)').matches === true;
}

export function puedeAvisar(): boolean {
  return 'serviceWorker' in navigator && !!navigator.serviceWorker && 'PushManager' in window && 'Notification' in window;
}

export const permisoDado = (): boolean => 'Notification' in window && Notification.permission === 'granted';

/**
 * Pide el permiso. **Sólo desde un toque**, y antes de cualquier espera: después de una, el navegador ya no la cuenta
 * como respuesta al toque y no pregunta (AC-45.8).
 */
export async function pedirPermiso(): Promise<boolean> {
  if (Notification.permission !== 'default') return Notification.permission === 'granted';
  return (await Notification.requestPermission()) === 'granted';
}

interface Politica {
  createScriptURL(texto: string): unknown;
}
export interface FabricaDePoliticas {
  createPolicy(nombre: string, reglas: { createScriptURL(texto: string): string }): Politica;
}
const politicas = new WeakMap<FabricaDePoliticas, Politica>();

/** La dirección del worker como la exige Trusted Types: la política `carta-avisos` acepta ésa y ninguna más. */
export function direccionDelWorkerDeAvisos(
  fabrica: FabricaDePoliticas | undefined = (globalThis as { trustedTypes?: FabricaDePoliticas }).trustedTypes,
  direccion: string = WORKER,
): string {
  if (!fabrica) return direccion;
  let politica = politicas.get(fabrica);
  if (!politica) {
    politica = fabrica.createPolicy('carta-avisos', {
      createScriptURL(texto) {
        if (texto !== WORKER) throw new TypeError('La política «carta-avisos» sólo admite el worker de avisos.');
        return texto;
      },
    });
    politicas.set(fabrica, politica);
  }
  return politica.createScriptURL(direccion) as string;
}

export function hastaActivo(registro: ServiceWorkerRegistration, plazo: number): Promise<void> {
  if (registro.active) return Promise.resolve();
  const worker = registro.installing ?? registro.waiting;
  if (!worker) return Promise.reject(new Error('El worker de avisos no arrancó.'));
  return new Promise((resolver, rechazar) => {
    const reloj = setTimeout(() => rechazar(new Error('El worker de avisos tardó demasiado.')), plazo);
    const mirar = () => {
      if (worker.state !== 'activated' && worker.state !== 'redundant') return;
      clearTimeout(reloj);
      worker.removeEventListener('statechange', mirar);
      if (worker.state === 'activated') resolver();
      else rechazar(new Error('El worker de avisos no arrancó.'));
    };
    worker.addEventListener('statechange', mirar);
    mirar();
  });
}

export async function registrarWorkerDeAvisos(plazo = PLAZO_ACTIVACION_MS): Promise<ServiceWorkerRegistration> {
  const registro = await navigator.serviceWorker.register(direccionDelWorkerDeAvisos(), { scope: AMBITO, updateViaCache: 'none' });
  await hastaActivo(registro, plazo);
  return registro;
}

async function registroDeAvisos(): Promise<ServiceWorkerRegistration | null> {
  if (!puedeAvisar()) return null;
  const registro = await navigator.serviceWorker.getRegistration(AMBITO);
  // `getRegistration` da también uno de alcance más ancho (el que dejó una marcha atrás): sólo vale el de avisos.
  return registro && new URL(registro.scope).pathname === AMBITO ? registro : null;
}

/** La suscripción de avisos de este navegador, si tiene una. No pregunta nada ni registra nada. */
export async function suscripcionActual(): Promise<PushSubscription | null> {
  return (await registroDeAvisos())?.pushManager.getSubscription() ?? null;
}

/** Quita de la bandeja los avisos que sigan puestos. */
export async function cerrarNotificaciones(): Promise<void> {
  for (const puesta of (await (await registroDeAvisos())?.getNotifications()) ?? []) puesta.close();
}

/** Cuánto después se vuelve a limpiar [supuesto]. */
export const SEGUNDA_PASADA_MS = 2000;
let segunda: ReturnType<typeof setTimeout> | undefined;

/**
 * Limpia ya y lo repite poco después: un aviso que llegaba justo entonces todavía no estaba en la bandeja. Nadie espera la
 * repetición, y con la página cerrada no ocurre.
 */
export function enDosPasadas(limpiar: () => Promise<unknown>): Promise<unknown> {
  clearTimeout(segunda);
  segunda = setTimeout(() => void limpiar().catch(() => undefined), SEGUNDA_PASADA_MS);
  return limpiar();
}

/** Al volver a activar: lo que llegue desde ahora es nuevo y se queda. */
export function olvidarSegundaPasada(): void {
  clearTimeout(segunda);
}

/** La llave del servidor como la pide `subscribe` (base64url → bytes). */
export function aBytes(llave: string): Uint8Array<ArrayBuffer> {
  const base = atob(llave.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(llave.length / 4) * 4, '='));
  return Uint8Array.from(base, (c) => c.charCodeAt(0));
}

/** Activar siempre estrena suscripción: la de antes pudo dejar de recibir sin que nadie lo dijera. */
export async function suscribirDeNuevo(llave: string): Promise<PushSubscription> {
  olvidarSegundaPasada();
  const registro = await registrarWorkerDeAvisos();
  await (await registro.pushManager.getSubscription())?.unsubscribe();
  return registro.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: aBytes(llave) });
}

export function datosDe(suscripcion: PushSubscription): Suscripcion {
  const { endpoint, keys } = suscripcion.toJSON();
  if (!endpoint || !keys?.p256dh || !keys.auth) throw new Error('La suscripción de este navegador está incompleta.');
  return { destino: endpoint, p256dh: keys.p256dh, auth: keys.auth };
}
