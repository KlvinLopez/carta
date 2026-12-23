// Guardia de recarga para `vite:preloadError` (T-0.6, revisión de la maestra).
//
// Un trozo que ya no existe en el servidor (despliegue nuevo mientras una pestaña vieja navega)
// dispara este evento y la salida limpia es recargar (patrón documentado por Vite). Pero si el
// borde cacheó un 404 del trozo nuevo durante el solape del despliegue, recargar sin límite es
// una tormenta de recargas: aquí se recarga **una sola vez por URL** (clave en sessionStorage,
// una conveniencia por pestaña) y, si ya se recargó, se deja pasar el error para que
// `LimiteError` muestre "Reintentar". La clave lleva la huella de la URL, nunca la URL: la de una mesa es su
// credencial (AC-42.11).

import { marcaDeMesa } from './comensal/entrada/espejo';
import { cargandoElTrozoDeObservabilidad } from './observabilidad';

const PREFIJO = 'carta:recargado:';

export interface Ventana {
  location: { href: string; reload: () => void };
  sessionStorage: Pick<Storage, 'getItem' | 'setItem'>;
  /**
   * Con un service worker (T-2.7) la pestaña vieja sigue recibiendo el `index.html` precargado, que pide los
   * mismos trozos que ya no existen: recargar sin más repetiría el fallo. Antes de recargar se da de baja el
   * worker y se vacían sus copias; la recarga trae la versión nueva de la red.
   */
  liberarServiceWorker?: () => Promise<void>;
  /** Sin red no se libera ni se recarga: recargar iría a la página de error del navegador y se perdería la copia. */
  navigator?: { onLine: boolean };
}

const URL_EN_EL_MENSAJE = /(?:https?:\/\/[^\s"'()<>]+|\/(?:panel-)?assets\/[^\s"'()<>]+)/;
// El trozo del SDK (`observabilidad/cargado.ts`) que Vite nombra `cargado-<hash>.js`.
const TROZO_DE_OBSERVABILIDAD = /\/cargado-[A-Za-z0-9_-]+\.js(?:[?#].*)?$/;

/** La URL del trozo que falló, si el `payload` de `vite:preloadError` la trae en su mensaje. */
function urlDelTrozo(evento: Event): string | null {
  const payload = (evento as Event & { payload?: unknown }).payload;
  const mensaje = payload instanceof Error ? payload.message : typeof payload === 'string' ? payload : '';
  return URL_EN_EL_MENSAJE.exec(mensaje)?.[0] ?? null;
}

function esElTrozoDeObservabilidad(url: string): boolean {
  return TROZO_DE_OBSERVABILIDAD.test(url);
}

/** Devuelve `true` si recargó (y canceló el evento); `false` si dejó pasar el error. */
export function manejarPreloadError(evento: Event, ventana: Ventana): boolean {
  // El trozo de Sentry no es la app: si falla (se pide después de la carga, y la copia del `index.html` de antes puede
  // apuntar a uno que ya no existe) no se recarga ni se da de baja el worker; `observabilidad/index.ts` lo atiende solo.
  // Se decide por la URL del trozo que trae el `payload` (Chrome y Firefox la ponen en el mensaje); sólo si no la trae
  // (Safari: «Importing a module script failed.») vale la bandera de que ese trozo se está pidiendo. Una bandera sola
  // dejaría sin recargar a cualquier otro trozo que falle mientras tanto (el de `/staff` tras un despliegue).
  const url = urlDelTrozo(evento);
  if (url !== null ? esElTrozoDeObservabilidad(url) : cargandoElTrozoDeObservabilidad()) return false;
  // Un trozo que falla porque no hay red no es un despliegue nuevo: se deja pasar el error (`LimiteError` con «Reintentar»).
  if (ventana.navigator?.onLine === false) return false;
  const clave = PREFIJO + marcaDeMesa(ventana.location.href);
  try {
    if (ventana.sessionStorage.getItem(clave) !== null) return false;
    ventana.sessionStorage.setItem(clave, String(Date.now()));
  } catch {
    // Sin storage (modo privado, bloqueado) no se puede garantizar "una sola vez": no recargar.
    return false;
  }
  evento.preventDefault();
  if (ventana.liberarServiceWorker) {
    void ventana.liberarServiceWorker().then(() => ventana.location.reload(), () => ventana.location.reload());
  } else {
    ventana.location.reload();
  }
  return true;
}

export function instalarGuardiaDeRecarga(ventana: Window, liberar?: () => Promise<void>): void {
  ventana.addEventListener('vite:preloadError', (evento) => {
    // Getters: leer `sessionStorage` puede lanzar con el sitio bloqueado, y `manejarPreloadError` lo atiende.
    const v: Ventana = liberar
      ? {
          get navigator() {
            return ventana.navigator;
          },
          get location() {
            return ventana.location;
          },
          get sessionStorage() {
            return ventana.sessionStorage;
          },
          liberarServiceWorker: liberar,
        }
      : ventana;
    manejarPreloadError(evento, v);
  });
}
