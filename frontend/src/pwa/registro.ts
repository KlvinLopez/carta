// Registro del service worker (T-2.7). Sólo en el build de producción: ni `vite dev` ni vitest lo
// registran. La CSP no admite scripts en línea, así que se registra desde el código.
//
// Actualización: `updateViaCache: 'none'` y `sw.js` sale `no-cache`, de modo que el navegador mira
// si cambió en cada navegación completa. El worker nuevo se instala y espera; no se llama a
// `skipWaiting` ni a `clients.claim` y la página no se recarga sola: una versión nueva entra
// cuando se cierran las pestañas abiertas o se navega a una página nueva, nunca a media orden.

interface Contenedor {
  serviceWorker?: Pick<ServiceWorkerContainer, 'register'>;
}

/** Lo que se usa de `window.trustedTypes`; un navegador anterior no lo tiene. */
interface FabricaDePoliticas {
  createPolicy(nombre: string, reglas: { createScriptURL(texto: string): string }): { createScriptURL(texto: string): unknown };
}

const WORKER = '/sw.js';
/** El de avisos del personal (T-4.71): el mismo archivo que el del dueño, bajo un nombre que ningún restaurante toma. */
export const WORKER_DEL_PERSONAL = '/staff/_avisos/sw.js';
const ADMITIDAS: readonly string[] = [WORKER, WORKER_DEL_PERSONAL];

/** El navegador no deja crear dos veces una política: se crea una por página y se reusa. */
const politicas = new WeakMap<FabricaDePoliticas, { createScriptURL(texto: string): unknown }>();

/**
 * La dirección del worker como la exige la política de la página (T-4.42, ADR-023 §8): registrar un worker es convertir
 * un texto en código, y la carta sólo admite lo que apruebe la política `carta`. Ésta acepta el worker de la carta y el de
 * avisos del personal, y ninguna cadena más.
 */
export function direccionDelWorker(fabrica: FabricaDePoliticas | undefined, direccion: string = WORKER): string {
  if (!fabrica) return direccion;
  let politica = politicas.get(fabrica);
  if (!politica) {
    politica = fabrica.createPolicy('carta', {
      createScriptURL(texto) {
        if (!ADMITIDAS.includes(texto)) throw new TypeError('La política «carta» sólo admite el worker de la carta y el de avisos del personal.');
        return texto;
      },
    });
    politicas.set(fabrica, politica);
  }
  // `register` acepta el objeto que da la política; los tipos del navegador todavía dicen `string`.
  return politica.createScriptURL(direccion) as string;
}

export function registrarServiceWorker(
  navegador: Contenedor = navigator,
  ventana: Pick<Window, 'addEventListener'> & { document: Pick<Document, 'readyState'> } = window,
  produccion: boolean = import.meta.env.PROD && import.meta.env.VITE_SW_APAGADO !== '1',
  fabrica: FabricaDePoliticas | undefined = (globalThis as { trustedTypes?: FabricaDePoliticas }).trustedTypes,
): void {
  if (!produccion || !navegador.serviceWorker) return;
  const registrar = () => {
    // Sin worker la app funciona igual (sólo sin copia sin conexión): un fallo no se propaga.
    try {
      navegador.serviceWorker?.register(direccionDelWorker(fabrica), { scope: '/', updateViaCache: 'none' }).catch(() => undefined);
    } catch {
      // El navegador no dejó crear la política.
    }
  };
  // Después de la carga, para no competir con el menú por la red.
  if (ventana.document.readyState === 'complete') registrar();
  else ventana.addEventListener('load', registrar, { once: true });
}

/**
 * Los workers de avisos (el del dueño y el del personal). Sólo atienden `push` y el toque, así que no
 * sirven nada viejo, y quitarlos se llevaría la suscripción del teléfono: se quedan (ADR-025 §2).
 */
const AMBITOS_DE_AVISOS = ['/admin/avisos/', '/staff/_avisos/'];

function esDeAvisos(registro: { scope?: string }): boolean {
  try {
    return AMBITOS_DE_AVISOS.includes(new URL(registro.scope ?? '').pathname);
  } catch {
    return false;
  }
}

/**
 * Deja la app sin worker ni copias, salvo el de avisos: la salida cuando una pestaña vieja pide un trozo que el servidor ya
 * no tiene (ver `recarga.ts`), la marcha atrás si un worker se portara mal y lo que hace el panel al arrancar (`panel.tsx`).
 */
export async function liberarServiceWorker(
  navegador: { serviceWorker?: Pick<ServiceWorkerContainer, 'getRegistrations'> } = navigator,
  almacenes: Pick<CacheStorage, 'keys' | 'delete'> | undefined = typeof caches === 'undefined' ? undefined : caches,
): Promise<void> {
  try {
    const registros = (await navegador.serviceWorker?.getRegistrations()) ?? [];
    await Promise.all(registros.filter((r) => !esDeAvisos(r)).map((r) => r.unregister()));
    if (almacenes) await Promise.all((await almacenes.keys()).map((k) => almacenes.delete(k)));
  } catch {
    // Mejor recargar con lo que haya que quedarse en blanco.
  }
}
