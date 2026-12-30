// Lo que la app del personal le pide al navegador para los avisos: el mismo worker que el del dueño, registrado en
// `/staff/_avisos/` (ADR-025 §10). El permiso y lo demás que no depende del sitio salen de `avisos/navegador.ts`.
import { aBytes, hastaActivo, instalada, olvidarSegundaPasada } from '../../avisos/navegador';
import { direccionDelWorker, WORKER_DEL_PERSONAL } from '../../pwa/registro';

/** Ningún restaurante puede llamarse así: un `slug` no lleva guion bajo. */
export const AMBITO_DEL_PERSONAL = '/staff/_avisos/';
const PLAZO_ACTIVACION_MS = 10_000;

/** iPhone o iPad sin la app en la pantalla de inicio: ahí no hay avisos. Un iPad se anuncia como Mac con dedos. */
export function faltaInstalar(navegador: Navigator = navigator, ventana: Window = window): boolean {
  const deApple = /iPhone|iPod|iPad/.test(navegador.userAgent) || (/Macintosh/.test(navegador.userAgent) && navegador.maxTouchPoints > 1);
  return deApple && !instalada(ventana);
}

async function registroDelPersonal(): Promise<ServiceWorkerRegistration | null> {
  const registro = await navigator.serviceWorker.getRegistration(AMBITO_DEL_PERSONAL);
  // Sin el suyo, `getRegistration` da el de la carta (alcance `/`): sólo vale el de avisos.
  return registro && new URL(registro.scope).pathname === AMBITO_DEL_PERSONAL ? registro : null;
}

/** La suscripción de este aparato, si tiene una. No pregunta nada ni registra nada. */
export async function suscripcionDelPersonal(): Promise<PushSubscription | null> {
  return (await registroDelPersonal())?.pushManager.getSubscription() ?? null;
}

/** Quita de la bandeja los avisos que sigan puestos. */
export async function cerrarNotificacionesDelPersonal(): Promise<void> {
  for (const puesta of (await (await registroDelPersonal())?.getNotifications()) ?? []) puesta.close();
}

/** Con una suscripción hecha con otra llave no llega nada. Si el navegador no dice con cuál fue, se da por la misma. */
export function conOtraLlave(suscripcion: PushSubscription, llave: string): boolean {
  const suya = suscripcion.options?.applicationServerKey;
  if (!suya) return false;
  const [antes, ahora] = [new Uint8Array(suya), aBytes(llave)];
  return antes.length !== ahora.length || antes.some((byte, i) => byte !== ahora[i]);
}

/** Activar siempre estrena suscripción: la de antes pudo dejar de recibir sin que nadie lo dijera. */
export async function suscribirAlPersonal(llave: string): Promise<PushSubscription> {
  olvidarSegundaPasada();
  const fabrica = (globalThis as { trustedTypes?: Parameters<typeof direccionDelWorker>[0] }).trustedTypes;
  const registro = await navigator.serviceWorker.register(direccionDelWorker(fabrica, WORKER_DEL_PERSONAL), { scope: AMBITO_DEL_PERSONAL, updateViaCache: 'none' });
  await hastaActivo(registro, PLAZO_ACTIVACION_MS);
  await (await registro.pushManager.getSubscription())?.unsubscribe();
  return registro.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: aBytes(llave) });
}
