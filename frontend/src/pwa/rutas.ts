// Qué toca y qué no toca el service worker (T-2.7). Vive aparte de `sw.ts` para poder probarlo sin
// un worker: `sw.ts` sólo importa estas constantes.

/**
 * Rutas de la carta a las que el worker responde con el `index.html` precargado. Es una lista de
 * **permitidos**: `/` y `/m`, `/staff` con lo que cuelgue de ellos. Son las páginas de la carta de
 * `app/core/sitios.py`; una prueba (`pwa.test.ts`) las ata. `/admin` vive en la dirección del panel
 * (ADR-023): en la carta el servidor lo redirige y el worker no se mete.
 * `/api/…`, `/health`, `/docs`, `/almacen/…` y cualquier ruta desconocida pasan a la red tal cual.
 * Se compara contra `pathname + search`.
 */
export const PREFIJOS_SPA = ['m', 'staff'] as const;
export const RUTAS_SPA: RegExp = new RegExp(`^/(?:\\?.*)?$|^/(?:${PREFIJOS_SPA.join('|')})(?:[/?].*)?$`);

/** Lo único de la API que se guarda: el menú público de un restaurante (`GET /api/v1/p/menu/{slug}`). */
export const RUTA_MENU = /^\/api\/v1\/p\/menu\/[^/]+$/;

/** Cabecera que el worker añade a un menú servido desde la copia (la red falló). */
export const CABECERA_COPIA = 'X-Carta-Copia';

export const CACHE_MENU = 'carta-menu-v1';
export const CACHE_ESTATICOS = 'carta-estaticos-v1';
/** La copia del menú caduca a las 12 h (el brief permitía 24 h) y no pasa de 20 restaurantes. */
export const MENU_MAX_EDAD_S = 12 * 60 * 60;
export const MENU_MAX_ENTRADAS = 20;
/** Si la red no responde en este plazo se sirve la copia (mientras, la petición sigue y la actualiza). */
export const MENU_PLAZO_RED_S = 4;
/**
 * Lo que la petición del menú que hace el worker espera **las cabeceras** (T-4.123). Sin plazo, la que la página ya había
 * soltado seguía viva aquí, y mientras tanto Chromium retiene la siguiente a la misma dirección (20 s). Menor que el de
 * la página, para que el intento siguiente la encuentre libre, y mayor que `MENU_PLAZO_RED_S`, para que una respuesta que
 * llega tarde siga actualizando la copia. Supuesto: 12 s. Con cabeceras el plazo es `PLAZO_PAGINA_MS`.
 */
export const MENU_CORTE_RED_MS = 12_000;
/** El plazo de la página (`PLAZO_MS` de `comensal/entrada/servicio.ts`, que aquí no se puede importar: una prueba los ata). */
export const PLAZO_PAGINA_MS = 15_000;
export const ESTATICOS_MAX_ENTRADAS = 80;

/** ¿Es una petición que el worker puede responder desde la copia del menú? */
export function esPeticionDeMenu(peticion: { method: string }, url: URL, origen: string): boolean {
  return peticion.method === 'GET' && url.origin === origen && RUTA_MENU.test(url.pathname);
}

/** Plazo de la red para una navegación antes de caer al `index.html` precargado. */
export const NAVEGACION_PLAZO_MS = 3000;

/**
 * ¿Vale la pena guardar esta respuesta? Sólo un 200 de tipo JSON sin `no-store`/`private`, y nunca una opaca:
 * una página de mantenimiento del borde (`text/html`) dejaría la copia inservible.
 */
export function esGuardable(respuesta: Pick<Response, 'status' | 'type' | 'headers'>): boolean {
  if (respuesta.status !== 200 || respuesta.type === 'opaque') return false;
  if (!/^application\/json\b/i.test(respuesta.headers.get('Content-Type') ?? '')) return false;
  const control = (respuesta.headers.get('Cache-Control') ?? '').toLowerCase();
  return !/(?:^|[\s,])(?:no-store|private)(?:[\s,=]|$)/.test(control);
}

/**
 * Para el menú, un 5xx (un despliegue de Railway: 502/503) o un 429 cuenta como si la red hubiera fallado **si hay
 * copia**: sale la copia, marcada. Sin copia, a la página le llega la respuesta original del servidor (con su
 * `Retry-After`), como sin worker. El resto de los estados (200, 304, 404…) son respuestas de verdad.
 */
export function esFalloDeServidor(estado: number): boolean {
  return estado >= 500 || estado === 429;
}
