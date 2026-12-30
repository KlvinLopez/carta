// Lo que de un evento de Sentry puede salir del teléfono (T-4.2, 05 §5): el tipo y el mensaje de la
// excepción, su traza, la ruta (nunca la URL entera), el entorno y dos etiquetas (`area` y, si el
// error vino de la API, `request_id`). Nada más: sin usuario ni IP, sin migas de pan, sin cabeceras
// (el SDK pone `Referer` y `User-Agent`), sin consulta ni fragmento (`#secreto` de la llave de la
// mesa) y sin el código de la mesa. Es la contraparte de `app/core/observabilidad.py`.
//
// Sin dependencias del SDK: se prueba sola y no entra a la entrada de la PWA.
import type { ErrorApi } from '../compartido/http';
import type { AvisoDePolitica } from './politica';

export const TACHADO = '<tachado>';
/** En el lugar de lo que alguien pudo escribir: lo citado, o lo que un mensaje trae sin comillas (T-4.102). */
export const VALOR = '<valor>';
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

// Lo que se mira de un mensaje. Cortar la entrada no deja asomar nada: se quita desde la primera comilla o desde la
// marca hasta el final, así que de un valor cortado sale lo mismo que de uno entero. Sobra para que lo tachado, que
// encoge como mucho de 43 a 9 caracteres, llene los que salen.
const LARGO_A_MIRAR = LARGO_MAXIMO_MENSAJE * 10;
const FIN_DE_LINEA = /[\n\r\u2028\u2029]/;

// Comillas de cualquier tipo. El primer brazo consume las contracciones de los mensajes en inglés (`can't`, `doesn't`),
// que no abren nada.
const COMILLA =
  /\b(?:can|don|doesn|isn|aren|won|couldn|shouldn|wouldn|hasn|haven|wasn|weren|didn)['’]t\b|(["'`«»“”‘’‚„‹›「」『』＂＇])/gi;

// Los navegadores que citan sin comillas: se quita todo lo que sigue a la marca. Las seis primeras son las de la API
// (`_VALOR_EN_LA_LINEA`, atadas por `tests/fixtures/mensajes_de_error.json`); las demás, V8 medido en Chromium,
// SpiderMonkey según su código, React y los mensajes que el SDK arma con lo que se lanzó.
const SIN_COMILLAS = [
  /argument \$\d+:/i,
  /invalid input (?:syntax|value)[^:\n]*:/i,
  /input_value=/i,
  /'input':/i,
  /^key \([^)]{1,200}\)=/i,
  /^failing row contains/i,
  /^Cannot convert (?!undefined or null |a Symbol )/,
  /^Cannot (?:add|define) property /,
  /^Cannot redefine property: /,
  /^can't convert (?!(?:undefined|null) to object$)/,
  /^can't define property /,
  /^invalid value /,
  /^Invalid regular expression: /,
  /(?:time zone specified|language tag|currency code ?|NumberFormat\(\)|may only be an Object or null): /,
  /Failed to parse URL from /,
  /args\[\]=/,
  /captured (?:as [a-z ]+)?with (?:value|keys): /,
];

// Mensajes enteros cuyas comillas no traen datos: un signo fijo, o un nombre de nuestro código. Cada uno se compara con
// la línea completa, así que ninguno puede venir dentro de algo citado. Una propiedad puede ser una clave leída de un
// dato (`porApodo[apodo]`): sólo pasa la que empieza en minúscula, como las nuestras, o un índice corto.
const PROPIEDAD = String.raw`(?:[a-z_$][A-Za-z0-9_$]{0,39}|\d{1,3})`;
// Una expresión del código fuente, como la escriben Safari y Firefox: `a.menu?.items[0]`.
const EXPRESION = String.raw`[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*|\[\d{1,3}\])*`;
const FORMAS_SIN_DATOS = [
  `Cannot (?:read|set) properties of (?:undefined|null) \\((?:reading|setting) '${PROPIEDAD}'\\)`,
  String.raw`Cannot access '[A-Za-z_$][\w$]*' before initialization`,
  `can't access property "${PROPIEDAD}", ${EXPRESION} is (?:undefined|null)`,
  String.raw`(?:undefined|null) is not an object \(evaluating '${EXPRESION}'\)`,
  String.raw`Unexpected token '[<>{}\[\]():;,.=]'`,
  String.raw`Expected (?:property name or '\}'|',' or '[}\]]' after (?:property value|array element)|':' after property name|double-quoted property name) in JSON at position \d+(?: \(line \d+ column \d+\))?`,
  String.raw`JSON Parse error: (?:Expected '[}\]]'|Unexpected token '[\[\]{}():;,.=]')`,
  // Firefox no cita lo recibido: lo que va antes de la posición es un texto fijo suyo, con signos entre comillas.
  String.raw`JSON\.parse: (?:[A-Za-z -]|'[,:}\]]')+ at line \d+ column \d+ of the JSON data`,
  String.raw`La política «carta(?:-avisos)?» sólo admite el worker de (?:la carta y el de avisos del personal|avisos)\.`,
].map((forma) => new RegExp(`^${forma}$`));

// Principios que no traen datos y se conservan; lo de después se limpia igual: el que Chrome pone a los errores del DOM
// (nombres de su API) y el signo con que V8 empieza a quejarse de un JSON (`'<'`: llegó HTML).
const PRINCIPIO_SIN_DATOS =
  /^(?:Failed to (?:execute|construct) '[A-Za-z]+'(?: on '[A-Za-z]+')?: |Failed to (?:read|set) the '[A-Za-z-]+' property (?:from|on) '[A-Za-z]+': |Unexpected token '[<>{}[\]():;,.=]', )/;
// El final fijo de V8 para un JSON mal formado: se vuelve a poner, escrito por nosotros.
const NO_ES_JSON = ' is not valid JSON';

/** Dónde empieza en `resto` lo que puede traer un valor, o -1. */
function dondeEmpiezaElValor(resto: string): number {
  let corte = -1;
  for (const hallazgo of resto.matchAll(COMILLA)) {
    if (hallazgo[1] === undefined) continue;
    corte = hallazgo.index;
    break;
  }
  for (const marca of SIN_COMILLAS) {
    const hallazgo = marca.exec(resto);
    if (hallazgo === null) continue;
    const fin = hallazgo.index + hallazgo[0].length;
    if (corte === -1 || fin < corte) corte = fin;
  }
  return corte;
}

/**
 * El mensaje de una excepción, con la regla de la API (`_limpiar_mensaje`): sólo la primera línea y sin el valor.
 * Cerrado ante la duda: **desde** la primera comilla se quita hasta el final, sin buscar la que cierra, porque lo citado
 * puede traer comillas dentro (una nota) o venir cortado (V8 con un JSON largo).
 */
export function textoSeguro(texto: unknown): string | undefined {
  if (typeof texto !== 'string') return undefined;
  const linea = texto.slice(0, LARGO_A_MIRAR).split(FIN_DE_LINEA, 1)[0] ?? '';
  let limpio = linea;
  if (!FORMAS_SIN_DATOS.some((forma) => forma.test(linea))) {
    const principio = PRINCIPIO_SIN_DATOS.exec(linea)?.[0] ?? '';
    const resto = linea.slice(principio.length);
    const corte = dondeEmpiezaElValor(resto);
    if (corte !== -1) limpio = principio + resto.slice(0, corte) + VALOR + (linea.endsWith(NO_ES_JSON) ? NO_ES_JSON : '');
  }
  // Cortar al final: antes dejaría a medias un código, que ya no se reconocería.
  return limpio.replace(PALABRA_CODIGO, TACHADO).slice(0, LARGO_MAXIMO_MENSAJE);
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

/**
 * Lo que dice el mensaje de una excepción según de dónde salió. Dos no se pueden limpiar leyendo el texto, porque citan
 * sin comillas: lo lanzado sin ser un error (el SDK lo pone entero como mensaje) y un `ErrorApi`, cuyo mensaje es el
 * que la API redacta para la persona («habla con Ana»); de éste sirven el estado y el código.
 */
function mensajeDe(excepcion: Excepcion, origen: unknown): string | undefined {
  if (typeof origen === 'string' || typeof origen === 'number') {
    // El mensaje es el valor entero, o el valor tras el principio que el SDK le pone a una promesa rechazada.
    return `${ENVOLTURA_DEL_SDK.exec(excepcion.value ?? '')?.[0] ?? ''}${VALOR}`;
  }
  if (excepcion.type !== 'ErrorApi') return textoSeguro(excepcion.value);
  const { estado, codigo } = (typeof origen === 'object' && origen !== null ? origen : {}) as Partial<ErrorApi>;
  return typeof estado === 'number' && typeof codigo === 'string' && CODIGO_DE_ERROR.test(codigo) ? `${estado} ${codigo}` : VALOR;
}

const CODIGO_DE_ERROR = /^[A-Z][A-Z0-9_]{0,63}$/;
const ENVOLTURA_DEL_SDK = /^Non-Error (?:promise rejection|exception) captured with value: /;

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
  // `message` es el texto crudo que el SDK duplica cuando lo lanzado no era un error: lo que sirve ya va en la excepción.
  for (const campo of ['user', 'breadcrumbs', 'extra', 'server_name', 'logentry', 'spans', 'message']) {
    delete evento[campo];
  }
  const ruta = rutaSegura(evento.request?.url ?? paginaActual);
  evento.request = { url: ruta, ...(typeof evento.request?.method === 'string' ? { method: evento.request.method } : {}) };
  if (typeof evento.transaction === 'string') evento.transaction = rutaSegura(evento.transaction);
  if (evento.contexts) delete evento.contexts.request;
  for (const excepcion of valores) {
    if (excepcion.type === PoliticaDeSeguridad.NOMBRE) excepcion.type = 'Error';
    excepcion.value = mensajeDe(excepcion, origen);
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
