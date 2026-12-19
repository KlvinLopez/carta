// Observabilidad de la PWA (T-4.2, 05 §5): Sentry para los errores del teléfono, **apagado sin DSN**
// (`VITE_SENTRY_DSN`, la misma variable que la API lee para abrir la CSP: `connect-src` sólo al host de
// ingesta). Esta parte es lo único que entra a la entrada; el SDK llega con `import()` después de la carga.
//
// Qué se pierde: un error que ocurre antes de que el SDK cargue (los primeros segundos) no se manda.
// A cambio la carga del menú (AC-01.1) no paga nada por Sentry.

type Cargado = typeof import('./cargado');

const MAX_PENDIENTES = 10;
let cargado: Cargado | null = null;
let solicitado = false;
const pendientes: unknown[] = [];

interface EntornoDeConstruccion {
  readonly VITE_SENTRY_DSN?: string;
}

/** Con una DSN con forma de URL por https (si no, apagado: una variable mal puesta no manda nada). */
export function dsnValido(dsn: string | undefined): string | null {
  if (!dsn) return null;
  try {
    const url = new URL(dsn);
    return url.protocol === 'https:' && url.username !== '' ? dsn : null;
  } catch {
    return null;
  }
}

export function iniciarObservabilidad(
  entorno: EntornoDeConstruccion = import.meta.env,
  ventana: Pick<Window, 'addEventListener'> & { document: Pick<Document, 'readyState'>; location: Pick<Location, 'hostname'> } = window,
  produccion: boolean = import.meta.env.PROD,
): void {
  const dsn = dsnValido(entorno.VITE_SENTRY_DSN);
  if (!produccion || dsn === null || solicitado) return;
  solicitado = true;
  const cargar = () => {
    import('./cargado')
      .then((modulo) => {
        modulo.arrancar(dsn, ventana.location.hostname);
        cargado = modulo;
        for (const error of pendientes.splice(0)) modulo.capturar(error);
      })
      // Sin red o con el trozo viejo: la app sigue igual, sólo sin reporte.
      .catch(() => undefined);
  };
  // Después de la carga, para no competir con el menú por la red.
  if (ventana.document.readyState === 'complete') cargar();
  else ventana.addEventListener('load', cargar, { once: true });
}

/** Un error que React atrapó (`LimiteError`) y que ningún manejador global vería. */
export function capturarError(error: unknown): void {
  if (cargado) cargado.capturar(error);
  else if (solicitado && pendientes.length < MAX_PENDIENTES) pendientes.push(error);
}

/** Sólo para pruebas. */
export function reiniciarObservabilidad(): void {
  cargado = null;
  solicitado = false;
  pendientes.length = 0;
}
