import type { components } from './api';

/** Envoltura de error única del contrato (`ErrorRespuesta`, 04_API_Spec §1). */
export type DetalleError = components['schemas']['DetalleError'];

/** Error de la API ya normalizado: nunca se muestra `mensaje` técnico, sólo el de la envoltura. */
export class ErrorApi extends Error {
  constructor(
    readonly estado: number,
    readonly codigo: string,
    mensaje: string,
    readonly detalles: Record<string, unknown> = {},
    readonly requestId: string | null = null,
    /** Segundos que pide esperar el servidor (`Retry-After` de un 429/503); `null` si no lo dijo. */
    readonly reintentarEn: number | null = null,
  ) {
    super(mensaje);
    this.name = 'ErrorApi';
  }
}

/** Sin respuesta (red caída, DNS, CORS): estado 0 para distinguirlo de un error de la API. */
export const ESTADO_SIN_RED = 0;
const MENSAJE_SIN_RED = 'No pudimos conectar con Carta. Revisa tu conexión e inténtalo de nuevo.';
const MENSAJE_GENERICO = 'Algo salió mal de nuestro lado. Inténtalo de nuevo en un momento.';
const PREFIJO_API = '/api/v1/';

/** Mensajes para respuestas sin la envoltura del contrato (el HTML de un borde o de un proxy). */
const MENSAJE_POR_ESTADO: Record<number, string> = {
  413: 'El archivo es demasiado grande. Prueba con uno de menos de 20 MB.',
  415: 'No podemos leer ese tipo de archivo. Usa un PDF, JPG o PNG.',
  503: 'El servicio no está disponible en este momento. Inténtalo de nuevo en un momento.',
};

export interface OpcionesCliente {
  /** Token en memoria (nunca `localStorage`); `null` si no hay sesión. */
  token: () => string | null;
  /**
   * Pide un token fresco (p. ej. `getIdToken(true)`). Se usa una vez ante un 401, compartida entre
   * las peticiones que fallan a la vez. Devuelve `null` si la sesión ya no existe; si **lanza**
   * (red caída) la sesión se conserva y la petición falla con `SIN_RED`.
   */
  renovar?: () => Promise<string | null>;
  /** La sesión ya no vale (401 persistente o sin usuario al renovar): hay que volver al acceso. */
  alNoAutorizado?: () => void;
  fetch?: typeof fetch;
}

/** Una alta que se puede repetir sin crear dos veces (T-4.134, 04_API_Spec §1.3). */
export interface UnaVez {
  /** `Idempotency-Key`: la misma en cada repetición del intento. */
  clave: string;
  /** El servidor dijo que esa clave ya lo había creado (`Idempotent-Replay`). */
  alRepetir: () => void;
}

export interface OpcionesSolicitud {
  /** JSON por defecto; un `FormData` (multipart) viaja tal cual y el navegador pone el `boundary`. */
  cuerpo?: unknown;
  consulta?: Record<string, string | number | boolean | undefined>;
  signal?: AbortSignal;
  /** `If-None-Match` (sólo `leerConVersion`). */
  etag?: string | null;
  /** La versión que anunció la línea (`X-Carta-Version`; sólo `leerConVersion`). */
  esperada?: string | null;
  /** Cabeceras propias de una ruta (`X-Carta-Acepto`, T-4.117). */
  cabeceras?: Record<string, string>;
  unaVez?: UnaVez;
  /** `reload` pasa por encima de la copia del navegador. */
  cache?: RequestCache;
}

/**
 * De ida, la versión que anunció la línea; de vuelta (sólo las comandas), de qué versión del piso son (T-4.87, ADR-018
 * punto 3). Como `If-None-Match`, no está en el contrato: un servidor de antes la ignora y no la manda.
 */
export const CABECERA_VERSION = 'X-Carta-Version';

/**
 * Una lectura con `If-None-Match`: `sinCambios` con 304; `fecha` es la cabecera `Date` del servidor (ms) o `null`;
 * `version`, la `X-Carta-Version` de la respuesta, si la trae.
 */
export type LecturaConVersion<T> =
  | { sinCambios: true; fecha: number | null; version?: string }
  | { sinCambios: false; datos: T; etag: string | null; fecha: number | null; version?: string };

export interface ClienteHttp {
  solicitar<T>(metodo: string, ruta: string, opciones?: OpcionesSolicitud): Promise<T>;
  obtener<T>(ruta: string, opciones?: OpcionesSolicitud): Promise<T>;
  /**
   * GET de un archivo (PDF de QR): con `Authorization` y la misma envoltura de error, devuelve el
   * `Blob`. Un enlace `<a href>` no llevaría la credencial.
   */
  descargar(ruta: string, opciones?: OpcionesSolicitud): Promise<Blob>;
  /** Como `descargar`, y además el nombre que sugiere el servidor en `Content-Disposition` (o `null`). */
  descargarArchivo(ruta: string, opciones?: OpcionesSolicitud): Promise<{ blob: Blob; nombre: string | null }>;
  /** GET con `If-None-Match` y la hora del servidor (pedidos en vivo del dueño, T-3.7). */
  leerConVersion<T>(ruta: string, opciones?: OpcionesSolicitud): Promise<LecturaConVersion<T>>;
}

/** Nombre de archivo de un `Content-Disposition`; sin separadores de ruta ni caracteres de control. */
export function nombreDeDisposicion(cabecera: string | null): string | null {
  if (!cabecera) return null;
  const codificado = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(cabecera)?.[1];
  const simple = /filename\s*=\s*"([^"]*)"/i.exec(cabecera)?.[1] ?? /filename\s*=\s*([^;\s]+)/i.exec(cabecera)?.[1];
  let nombre = simple ?? null;
  if (codificado) {
    try {
      nombre = decodeURIComponent(codificado);
    } catch {
      nombre = simple ?? null;
    }
  }
  if (!nombre) return null;
  // Sólo el último tramo, sin controles ni comillas: el nombre llega al atributo `download` de un enlace.
  const limpio = nombre.split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f"<>:*?|]/g, '').trim();
  return limpio && limpio !== '.' && limpio !== '..' ? limpio.slice(0, 120) : null;
}

function esDetalle(valor: unknown): valor is { error: Partial<DetalleError> } {
  return typeof valor === 'object' && valor !== null && 'error' in valor;
}

/** Segundos de un `Retry-After` (entero o fecha HTTP); `null` si falta o no se entiende. */
function segundosDeEspera(respuesta: Response): number | null {
  const valor = respuesta.headers.get('Retry-After');
  if (!valor) return null;
  if (/^\d+$/.test(valor.trim())) return Number(valor);
  const fecha = Date.parse(valor);
  return Number.isNaN(fecha) ? null : Math.max(0, Math.ceil((fecha - Date.now()) / 1000));
}

/** El código de una respuesta sin la envoltura del contrato: no la escribió Carta. */
const SIN_ENVOLTURA = 'ERROR_INTERNO';

/** `false` si lo contestó un proxy o el borde: de lo que hizo Carta no dice nada. */
export const loDijoCarta = (error: ErrorApi): boolean => error.codigo !== SIN_ENVOLTURA;

/** Carta contestó que eso no está. El 404 de un proxy no lo dice: ahí no se sabe nada. */
export const noEstaEnCarta = (error: unknown): boolean =>
  error instanceof ErrorApi && error.estado === 404 && loDijoCarta(error);

async function aErrorApi(respuesta: Response): Promise<ErrorApi> {
  let cuerpo: unknown = null;
  try {
    cuerpo = await respuesta.json();
  } catch {
    // Cuerpo vacío o no JSON (un 502 del borde): se cae al mensaje genérico.
  }
  const espera = segundosDeEspera(respuesta);
  if (esDetalle(cuerpo) && typeof cuerpo.error.codigo === 'string') {
    const { codigo, mensaje, detalles, request_id } = cuerpo.error;
    return new ErrorApi(
      respuesta.status,
      codigo,
      typeof mensaje === 'string' && mensaje ? mensaje : MENSAJE_GENERICO,
      detalles ?? {},
      request_id ?? respuesta.headers.get('X-Request-ID'),
      espera,
    );
  }
  return new ErrorApi(
    respuesta.status,
    SIN_ENVOLTURA,
    MENSAJE_POR_ESTADO[respuesta.status] ?? MENSAJE_GENERICO,
    {},
    respuesta.headers.get('X-Request-ID'),
    espera,
  );
}

/**
 * Cliente HTTP mínimo con `Authorization: Bearer`, un reintento tras renovar y la envoltura de error.
 * Sólo habla con la API del propio origen (`/api/v1/…`): el token no viaja a ningún otro sitio.
 */
export function crearCliente(opciones: OpcionesCliente): ClienteHttp {
  // Una sola renovación en vuelo: varios 401 a la vez comparten el mismo `getIdToken(true)`.
  let renovando: Promise<string | null> | null = null;
  let generacion = 0;
  let avisadaGeneracion = -1;

  function renovarCompartida(): Promise<{ fresco: string | null; generacion: number }> {
    if (!renovando) {
      generacion += 1;
      renovando = (opciones.renovar ? opciones.renovar() : Promise.resolve(null)).finally(() => {
        renovando = null;
      });
    }
    const esta = generacion;
    return renovando.then((fresco) => ({ fresco, generacion: esta }));
  }

  function avisarNoAutorizado(deGeneracion: number) {
    // Varias peticiones que fallan por la misma sesión avisan una sola vez.
    if (avisadaGeneracion === deGeneracion) return;
    avisadaGeneracion = deGeneracion;
    opciones.alNoAutorizado?.();
  }

  async function enviar(
    metodo: string,
    ruta: string,
    { cuerpo, consulta, signal, etag, esperada, cabeceras: propias, unaVez, cache }: OpcionesSolicitud,
    token: string | null,
    archivo = false,
  ): Promise<Response> {
    const url = new URL(PREFIJO_API.slice(0, -1) + ruta, window.location.origin);
    if (url.origin !== window.location.origin || !url.pathname.startsWith(PREFIJO_API)) {
      throw new ErrorApi(ESTADO_SIN_RED, 'RUTA_INVALIDA', MENSAJE_GENERICO);
    }
    for (const [clave, valor] of Object.entries(consulta ?? {})) {
      if (valor !== undefined) url.searchParams.set(clave, String(valor));
    }
    const cabeceras: Record<string, string> = { ...propias, Accept: archivo ? '*/*' : 'application/json' };
    if (token) cabeceras.Authorization = `Bearer ${token}`;
    if (etag) cabeceras['If-None-Match'] = etag;
    if (esperada) cabeceras[CABECERA_VERSION] = esperada;
    if (unaVez) cabeceras['Idempotency-Key'] = unaVez.clave;
    const esFormulario = typeof FormData !== 'undefined' && cuerpo instanceof FormData;
    if (cuerpo !== undefined && !esFormulario) cabeceras['Content-Type'] = 'application/json';
    try {
      return await (opciones.fetch ?? fetch)(url, {
        method: metodo,
        headers: cabeceras,
        body: cuerpo === undefined ? undefined : esFormulario ? cuerpo : JSON.stringify(cuerpo),
        signal,
        ...(cache && { cache }),
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw error;
      throw new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', MENSAJE_SIN_RED);
    }
  }

  /** Envía, renueva una vez ante un 401 y devuelve una respuesta `ok`; lo demás lanza `ErrorApi`. */
  async function responder(
    metodo: string,
    ruta: string,
    op: OpcionesSolicitud,
    archivo: boolean,
  ): Promise<Response> {
    let respuesta = await enviar(metodo, ruta, op, opciones.token(), archivo);
    if (respuesta.status === 401) {
      let renovacion: { fresco: string | null; generacion: number };
      try {
        renovacion = await renovarCompartida();
      } catch {
        // No se pudo ni preguntar a Firebase (red móvil caída): el token puede seguir valiendo.
        throw new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', MENSAJE_SIN_RED);
      }
      if (renovacion.fresco) respuesta = await enviar(metodo, ruta, op, renovacion.fresco, archivo);
      if (!renovacion.fresco || respuesta.status === 401) {
        avisarNoAutorizado(renovacion.generacion);
        throw await aErrorApi(respuesta);
      }
    }
    if (!respuesta.ok && !(respuesta.status === 304 && op.etag)) throw await aErrorApi(respuesta);
    return respuesta;
  }

  async function solicitar<T>(metodo: string, ruta: string, op: OpcionesSolicitud = {}): Promise<T> {
    const respuesta = await responder(metodo, ruta, op, false);
    if (respuesta.status === 204) return undefined as T;
    try {
      const datos = (await respuesta.json()) as T;
      if (respuesta.headers.get('Idempotent-Replay') === 'true') op.unaVez?.alRepetir();
      return datos;
    } catch {
      // 200 con HTML (el fallback de la SPA) o vacío (el borde): no es una respuesta de la API.
      throw new ErrorApi(respuesta.status, 'RESPUESTA_INVALIDA', MENSAJE_GENERICO, {}, respuesta.headers.get('X-Request-ID'));
    }
  }

  async function descargar(ruta: string, op: OpcionesSolicitud = {}): Promise<Blob> {
    const respuesta = await responder('GET', ruta, op, true);
    try {
      return await respuesta.blob();
    } catch {
      throw new ErrorApi(respuesta.status, 'RESPUESTA_INVALIDA', MENSAJE_GENERICO, {}, respuesta.headers.get('X-Request-ID'));
    }
  }

  async function descargarArchivo(ruta: string, op: OpcionesSolicitud = {}) {
    const respuesta = await responder('GET', ruta, op, true);
    try {
      return { blob: await respuesta.blob(), nombre: nombreDeDisposicion(respuesta.headers.get('Content-Disposition')) };
    } catch {
      throw new ErrorApi(respuesta.status, 'RESPUESTA_INVALIDA', MENSAJE_GENERICO, {}, respuesta.headers.get('X-Request-ID'));
    }
  }

  async function leerConVersion<T>(ruta: string, op: OpcionesSolicitud = {}): Promise<LecturaConVersion<T>> {
    const respuesta = await responder('GET', ruta, op, false);
    const t = Date.parse(respuesta.headers.get('Date') ?? '');
    const fecha = Number.isFinite(t) ? t : null;
    const version = respuesta.headers.get(CABECERA_VERSION) ?? undefined;
    if (respuesta.status === 304) return { sinCambios: true, fecha, version };
    try {
      return { sinCambios: false, datos: (await respuesta.json()) as T, etag: respuesta.headers.get('ETag'), fecha, version };
    } catch {
      throw new ErrorApi(respuesta.status, 'RESPUESTA_INVALIDA', MENSAJE_GENERICO, {}, respuesta.headers.get('X-Request-ID'));
    }
  }

  return { solicitar, obtener: (ruta, op) => solicitar('GET', ruta, op), descargar, descargarArchivo, leerConVersion };
}
