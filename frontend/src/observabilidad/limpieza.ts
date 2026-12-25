// Lo que de un evento de Sentry puede salir del teléfono (T-4.2, 05 §5): el tipo y el mensaje de la
// excepción, su traza, la ruta (nunca la URL entera), el entorno y dos etiquetas (`area` y, si el
// error vino de la API, `request_id`). Nada más: sin usuario ni IP, sin migas de pan, sin cabeceras
// (el SDK pone `Referer` y `User-Agent`), sin consulta ni fragmento (`#secreto` de la llave de la
// mesa) y sin el código de la mesa. Es la contraparte de `app/core/observabilidad.py`.
//
// Sin dependencias del SDK: se prueba sola y no entra a la entrada de la PWA.
import type { AvisoDePolitica } from './politica';

export const TACHADO = '<tachado>';
export const RUTA_COMENSAL = '/m/<codigo>';
export const LARGO_MAXIMO_MENSAJE = 500;

// `/m`, `/m/<lo que sea>` con barras de más o mayúsculas: la SPA del comensal. El código de la
// mesa es la credencial de la mesa.
const RUTA_DEL_COMENSAL = /^\/+m(?:\/.*)?$/is;
// Un UUID en una ruta del panel o del personal.
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
// Palabras con la forma de un código de mesa (22 caracteres) o del secreto de una llave (43).
const PALABRA_CODIGO = /(?<![A-Za-z0-9_-])(?:[A-Za-z0-9_-]{22}|[A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/g;

/** Sólo la ruta de la página, sin código de mesa, sin ids y sin nada tras `?` ni `#`. */
export function rutaSegura(url: unknown): string {
  if (typeof url !== 'string' || url === '') return '-';
  let ruta: string;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    try {
      ruta = new URL(url).pathname;
    } catch {
      return '-';
    }
  } else {
    // Una ruta (también `//m/x`, que `new URL` leería como un host): lo anterior a `?` y `#`.
    ruta = url.split(/[?#]/, 1)[0] ?? '';
  }
  if (RUTA_DEL_COMENSAL.test(ruta)) return RUTA_COMENSAL;
  // Los archivos del paquete (`/assets/…`, `/panel-assets/…`) llevan el nombre que Vite les da: sin códigos que tachar.
  if (ruta.startsWith('/assets/') || ruta.startsWith('/panel-assets/')) return ruta;
  return ruta.replace(UUID, '<id>').replace(PALABRA_CODIGO, TACHADO);
}

export function textoSeguro(texto: unknown): string | undefined {
  if (typeof texto !== 'string') return undefined;
  return texto.replace(PALABRA_CODIGO, TACHADO).slice(0, LARGO_MAXIMO_MENSAJE);
}

export function areaDe(ruta: string): 'comensal' | 'personal' | 'panel' | 'otra' {
  if (ruta === RUTA_COMENSAL || ruta.startsWith('/m/')) return 'comensal';
  if (ruta.startsWith('/staff')) return 'personal';
  if (ruta.startsWith('/admin')) return 'panel';
  return 'otra';
}

/** El entorno por el host: la imagen de cada entorno se construye aparte pero con el mismo código. */
export function entornoDe(host: string): 'desarrollo' | 'staging' | 'produccion' {
  if (host === 'localhost' || host === '127.0.0.1' || host.endsWith('.localhost')) return 'desarrollo';
  // La carta es `staging.…` y el panel, `panel-staging.…` (ADR-023): sin el segundo, el panel de staging avisaría
  // como si fuera producción.
  return host.startsWith('staging.') || host.startsWith('panel-staging.') ? 'staging' : 'produccion';
}

interface Excepcion {
  type?: string;
  value?: string;
  stacktrace?: { frames?: Array<Record<string, unknown>> };
}

export interface EventoSentry {
  exception?: { values?: Excepcion[] };
  request?: { url?: string; method?: string } & Record<string, unknown>;
  tags?: Record<string, unknown>;
  user?: unknown;
  breadcrumbs?: unknown;
  extra?: unknown;
  contexts?: Record<string, unknown>;
  message?: string;
  logentry?: unknown;
  transaction?: string;
  server_name?: string;
  [campo: string]: unknown;
}

/** El navegador detuvo algo por la política de la página, o informó de ello (T-4.42). Sólo la crea `cargado.avisar`. */
export class PoliticaDeSeguridad extends Error {
  static readonly NOMBRE = 'PoliticaDeSeguridad';
  override readonly name = PoliticaDeSeguridad.NOMBRE;
  constructor(readonly aviso: AvisoDePolitica) {
    super(`${aviso.regla}: ${aviso.detuvo ? 'lo detuvo' : 'sólo informó'}`);
  }
}

// Lo que el SDK pone en todo evento y no dice nada de la página ni de la persona.
const DE_TODO_EVENTO = ['event_id', 'timestamp', 'platform', 'environment', 'level', 'sdk'];

/** Un aviso nuestro sale sólo con la regla, si detuvo o informó, y el archivo: ni la ruta de la página ni la traza. */
function eventoDePolitica(evento: EventoSentry, { aviso, name, message }: PoliticaDeSeguridad): EventoSentry {
  for (const campo of Object.keys(evento)) if (!DE_TODO_EVENTO.includes(campo)) delete evento[campo];
  const marco = { filename: rutaSegura(aviso.archivo), ...(aviso.linea > 0 ? { lineno: aviso.linea } : {}) };
  evento.exception = { values: [{ type: name, value: message, stacktrace: { frames: [marco] } }] };
  return evento;
}

/** El `requestId` de un `ErrorApi` (`compartido/http.ts`) que originó el evento, si lo hay. */
function requestIdDe(pista: { originalException?: unknown } | undefined): string | undefined {
  const origen = pista?.originalException;
  if (typeof origen !== 'object' || origen === null) return undefined;
  const id = (origen as { requestId?: unknown }).requestId;
  return typeof id === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(id) ? id : undefined;
}

/** `beforeSend`: deja el evento como dice la cabecera, o `null` si no es un error con excepción. */
export function limpiarEvento(
  evento: EventoSentry,
  pista?: { originalException?: unknown },
  paginaActual: string = typeof location === 'undefined' ? '' : location.pathname,
): EventoSentry | null {
  const valores = evento.exception?.values;
  if (!valores || valores.length === 0) return null;
  // Por identidad, nunca por el nombre: así ningún otro error se salta la limpieza de abajo ni pasa por un aviso.
  const origen = pista?.originalException;
  if (origen instanceof PoliticaDeSeguridad) return eventoDePolitica(evento, origen);
  for (const campo of ['user', 'breadcrumbs', 'extra', 'server_name', 'logentry', 'spans']) {
    delete evento[campo];
  }
  const ruta = rutaSegura(evento.request?.url ?? paginaActual);
  evento.request = { url: ruta, ...(typeof evento.request?.method === 'string' ? { method: evento.request.method } : {}) };
  if (typeof evento.transaction === 'string') evento.transaction = rutaSegura(evento.transaction);
  if (evento.contexts) delete evento.contexts.request;
  if (typeof evento.message === 'string') evento.message = textoSeguro(evento.message);
  for (const excepcion of valores) {
    if (excepcion.type === PoliticaDeSeguridad.NOMBRE) excepcion.type = 'Error';
    excepcion.value = textoSeguro(excepcion.value);
    for (const marco of excepcion.stacktrace?.frames ?? []) {
      delete marco.vars;
      // Un `ErrorEvent` sin archivo (o el `Script error.` de una extensión) deja como archivo la dirección de la
      // página: `https://…/m/<codigo>/menu`, y con ella el código de la mesa.
      for (const campo of ['filename', 'abs_path'] as const) {
        if (typeof marco[campo] === 'string') marco[campo] = rutaSegura(marco[campo]);
      }
    }
  }
  const etiquetas: Record<string, unknown> = { ...(evento.tags ?? {}), area: areaDe(ruta) };
  const id = requestIdDe(pista);
  if (id !== undefined) etiquetas.request_id = id;
  evento.tags = etiquetas;
  return evento;
}
