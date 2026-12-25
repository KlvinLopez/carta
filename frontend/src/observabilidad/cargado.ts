// El SDK de Sentry. **Sólo se importa con `import()` desde `./index.ts`**, después de la carga de la
// página y sólo si hay DSN: nunca entra en la entrada de la PWA ni en la precarga del service worker
// (`scripts/armazon.mjs`). Sin *replay*, sin trazas, sin migas de pan, sin sesiones (T-4.2).
import {
  captureException,
  dedupeIntegration,
  eventFiltersIntegration,
  functionToStringIntegration,
  globalHandlersIntegration,
  init,
  linkedErrorsIntegration,
  type ErrorEvent,
} from '@sentry/browser';

import { entornoDe, limpiarEvento, PoliticaDeSeguridad, type EventoSentry } from './limpieza';
import type { AvisoDePolitica } from './politica';

/**
 * [supuesto] Tope de eventos por carga de página: un bucle de errores en un teléfono no gasta la cuota del proyecto
 * (la DSN de la PWA es pública y la manda cada navegador). Dato por conseguir: eventos por día y por carga en
 * staging con el piloto (panel de Sentry, `Stats`, tras T-4.7).
 */
export const MAX_EVENTOS_POR_CARGA = 5;

/** Lo que no es un fallo de Carta: la red del teléfono y las extensiones del navegador. */
export const IGNORAR_ERRORES: Array<string | RegExp> = [
  'Failed to fetch',
  'Load failed',
  'NetworkError when attempting to fetch resource.',
  'Network request failed',
  /^Script error\.?$/,
  'ResizeObserver loop limit exceeded',
  'ResizeObserver loop completed with undelivered notifications.',
];
export const IGNORAR_URLS: Array<string | RegExp> = [
  /^chrome-extension:\/\//i,
  /^moz-extension:\/\//i,
  /^safari-(?:web-)?extension:\/\//i,
  /^webkit-masked-url:\/\//i,
];


export function arrancar(dsn: string, host: string): void {
  let enviados = 0;
  init({
    dsn,
    environment: entornoDe(host),
    // Sin usuario, cookies, cabeceras, cuerpos ni consulta de la URL (`limpiarEvento` lo repite
    // antes de enviar: es la línea que manda).
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      stackFrameVariables: false,
    },
    maxBreadcrumbs: 0,
    tracesSampleRate: 0,
    sendClientReports: false,
    // Sólo lo que da errores: nada de `Breadcrumbs`, `HttpContext` (pone `Referer` y `User-Agent`)
    // ni `BrowserSession`.
    defaultIntegrations: false,
    ignoreErrors: IGNORAR_ERRORES,
    denyUrls: IGNORAR_URLS,
    integrations: [
      eventFiltersIntegration(),
      globalHandlersIntegration({ onerror: true, onunhandledrejection: true }),
      linkedErrorsIntegration(),
      dedupeIntegration(),
      functionToStringIntegration(),
    ],
    beforeSend: (evento: ErrorEvent, pista) => {
      const limpio = limpiarEvento(evento as unknown as EventoSentry, pista) as unknown as ErrorEvent | null;
      if (limpio === null) return null;
      enviados += 1;
      return enviados > MAX_EVENTOS_POR_CARGA ? null : limpio;
    },
  });
}

export function capturar(error: unknown): void {
  captureException(error);
}

/** Un aviso de la política de la página: sale como excepción porque `limpiarEvento` descarta todo lo demás. */
export function avisar(aviso: AvisoDePolitica): void {
  captureException(new PoliticaDeSeguridad(aviso));
}
