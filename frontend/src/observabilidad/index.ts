// Observabilidad de la PWA (T-4.2, 05 §5): Sentry para los errores del teléfono, **apagado sin DSN**
// (`VITE_SENTRY_DSN`, la misma variable que la API lee para abrir la CSP: `connect-src` sólo al host de
// ingesta). Esta parte es lo único que entra a la entrada; el SDK llega con `import()` después de la carga.
//
// Qué se pierde: un error que ocurre antes de que el SDK cargue (los primeros segundos) no se manda.
// A cambio la carga del menú (AC-01.1) no paga nada por Sentry. Los avisos de la política de seguridad sí se guardan
// desde el principio (`politica.ts`, T-4.42): el navegador detiene justo al arrancar.
import { avisoDePolitica, type AvisoDePolitica, type EventoDePolitica } from './politica';

type Cargado = typeof import('./cargado');

const MAX_PENDIENTES = 10;
/**
 * [supuesto] Avisos de la política por carga de la página. Salen del mismo tope que los errores (`MAX_EVENTOS_POR_CARGA`,
 * 5): así siempre quedan tres para lo que de verdad falló. Dato por conseguir: cuántas reglas distintas avisan en una
 * misma carga, en Sentry, con el piloto.
 */
const MAX_AVISOS = 2;
let cargado: Cargado | null = null;
let solicitado = false;
let cargandoElTrozo = false;
const pendientes: unknown[] = [];
/** Uno por regla y carga de la página, y `MAX_AVISOS` como mucho. */
const avisos = new Map<string, AvisoDePolitica>();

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
  // Cada variable por su nombre: `import.meta.env` a secas copiaría en la entrada de la carta todas las `VITE_*`,
  // también la configuración de Firebase del panel.
  entorno: EntornoDeConstruccion = { VITE_SENTRY_DSN: import.meta.env.VITE_SENTRY_DSN },
  ventana: Pick<Window, 'addEventListener'> & { document: Pick<Document, 'readyState'>; location: Pick<Location, 'hostname' | 'origin'> } = window,
  produccion: boolean = import.meta.env.PROD,
): void {
  const dsn = dsnValido(entorno.VITE_SENTRY_DSN);
  if (!produccion || dsn === null || solicitado) return;
  solicitado = true;
  const cargar = () => {
    cargandoElTrozo = true;
    import('./cargado')
      .then((modulo) => {
        modulo.arrancar(dsn, ventana.location.hostname);
        cargado = modulo;
        for (const error of pendientes.splice(0)) capturarSinFallar(modulo, error);
        for (const aviso of avisos.values()) avisarSinFallar(modulo, aviso);
      })
      // Sin red o con el trozo viejo: la app sigue igual, sólo sin reporte.
      .catch(() => undefined)
      // Después del `catch`: `vite:preloadError` se despacha mientras `import()` todavía falla y la guardia de
      // `recarga.ts` pregunta por esto.
      .finally(() => {
        cargandoElTrozo = false;
      });
  };
  // Después de la carga, para no competir con el menú por la red.
  if (ventana.document.readyState === 'complete') cargar();
  else ventana.addEventListener('load', cargar, { once: true });
  ventana.addEventListener('securitypolicyviolation', (evento) => anotarViolacion(evento, ventana.location.origin));
}

function anotarViolacion(evento: EventoDePolitica, origen: string): void {
  if (avisos.size >= MAX_AVISOS) return;
  const aviso = avisoDePolitica(evento, origen);
  if (aviso === null || avisos.has(aviso.regla)) return;
  avisos.set(aviso.regla, aviso);
  if (cargado) avisarSinFallar(cargado, aviso);
}

/**
 * `true` mientras el trozo del SDK se está pidiendo. Si ese trozo no llega (un despliegue lo renombró y el service
 * worker sirve el `index.html` de antes, o la red es lenta), Vite despacha `vite:preloadError`; la guardia de
 * `recarga.ts` **no debe actuar**: recargaría la página del comensal a media mesa y daría de baja el worker con sus
 * copias por la telemetría (T-4.2, ronda 1).
 */
export function cargandoElTrozoDeObservabilidad(): boolean {
  return cargandoElTrozo;
}

function capturarSinFallar(modulo: Cargado, error: unknown): void {
  try {
    modulo.capturar(error);
  } catch {
    // La telemetría nunca rompe la pantalla de error que la llamó (`LimiteError`).
  }
}

function avisarSinFallar(modulo: Cargado, aviso: AvisoDePolitica): void {
  try {
    modulo.avisar(aviso);
  } catch {
    // Igual que arriba.
  }
}

/** Un error que React atrapó (`LimiteError`) y que ningún manejador global vería. Nunca lanza. */
export function capturarError(error: unknown): void {
  if (cargado) capturarSinFallar(cargado, error);
  else if (solicitado && pendientes.length < MAX_PENDIENTES) pendientes.push(error);
}

/** Sólo para pruebas. */
export function reiniciarObservabilidad(): void {
  cargado = null;
  solicitado = false;
  cargandoElTrozo = false;
  pendientes.length = 0;
  avisos.clear();
}
