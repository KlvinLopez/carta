// El SDK de Sentry. **Sólo se importa con `import()` desde `./index.ts`**, después de la carga de la
// página y sólo si hay DSN: nunca entra en la entrada de la PWA ni en la precarga del service worker
// (`scripts/armazon.mjs`). Sin *replay*, sin trazas, sin migas de pan, sin sesiones (T-4.2).
import {
  captureException,
  dedupeIntegration,
  functionToStringIntegration,
  globalHandlersIntegration,
  init,
  linkedErrorsIntegration,
  type ErrorEvent,
} from '@sentry/browser';

import { entornoDe, limpiarEvento, type EventoSentry } from './limpieza';

export function arrancar(dsn: string, host: string): void {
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
    integrations: [
      globalHandlersIntegration({ onerror: true, onunhandledrejection: true }),
      linkedErrorsIntegration(),
      dedupeIntegration(),
      functionToStringIntegration(),
    ],
    beforeSend: (evento: ErrorEvent, pista) =>
      limpiarEvento(evento as unknown as EventoSentry, pista) as unknown as ErrorEvent | null,
  });
}

export function capturar(error: unknown): void {
  captureException(error);
}
