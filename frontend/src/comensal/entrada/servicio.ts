import type { components } from '../../compartido/api';
import type { FuenteEventos } from '../../compartido/eventos/canal';
import { ErrorApi, ESTADO_SIN_RED } from '../../compartido/http';
import { CABECERA_COPIA } from '../../pwa/rutas';

export type EntrarRespuesta = components['schemas']['EntrarRespuesta'];
export type SesionResumen = components['schemas']['SesionResumen'];
export type SesionEstado = components['schemas']['SesionEstado'];
export type MiembroRespuesta = components['schemas']['MiembroRespuesta'];
export type MiembroDeSesion = components['schemas']['MiembroDeSesion'];
export type SolicitudEstado = components['schemas']['SolicitudEstado'];
export type MesaVista = components['schemas']['MesaVista'];
export type LlaveDada = components['schemas']['LlaveDada'];
export type ItemArmado = components['schemas']['ItemArmado'];
export type NoLoConozcoRespuesta = components['schemas']['NoLoConozcoRespuesta'];
export type DudaDeLaMesa = components['schemas']['DudaDeLaMesa'];

/**
 * Con qué se une alguien a la mesa (Spec 004): las cifras de la llave **con el código de la mesa que escaneó**, o el
 * secreto del QR de la llave (que vale sin importar la mesa escaneada). Con ninguna de las dos, `codigo` sólo reanuda
 * a quien ya es comensal de esa mesa o une por la ventana de la variante cómoda. Nada de esto se guarda en el teléfono.
 */
export interface DatosUnirse {
  codigo?: string;
  cifras?: string;
  llave?: string;
  /** Los minutos que este teléfono lleva viendo el menú, ya acotados a [0, 120] (AC-42.24). */
  minutosMenu: number;
  /** Lo que armó antes de unirse; sube a su orden con el precio de la base. */
  orden: ItemArmado[];
}

/** Lo que responde `entrar` con un nombre: entró directo (200) o quedó una solicitud pendiente (202, AC-33.2). */
export type ResultadoPedirEntrada = { tipo: 'entro'; respuesta: EntrarRespuesta } | { tipo: 'solicitud'; solicitud: SolicitudEstado };

/** Resultado de `GET /p/solicitud`: el estado nuevo con su `ETag`, o «sin cambios» (304). */
export type RespuestaSolicitud = { sinCambios: true } | { sinCambios: false; solicitud: SolicitudEstado; etag: string | null };

/** Resultado de `GET /p/sesion`: el estado nuevo con su `ETag`, o «sin cambios» (304). */
export type RespuestaEstado = { sinCambios: true } | { sinCambios: false; estado: SesionEstado; etag: string | null };

/** Lo que la pantalla de entrada necesita de la API del comensal (la cookie viaja sola). */
export interface ServicioEntrada {
  /** Escanear el QR de la mesa (AC-42.1): lee el restaurante y si este teléfono ya es comensal; no escribe nada. */
  ver(codigo: string, signal?: AbortSignal): Promise<MesaVista>;
  /** Reanuda a quien ya es comensal de esa mesa (sin llave); unirse a alguien nuevo es `unirse`. */
  entrar(codigo: string, signal?: AbortSignal): Promise<EntrarRespuesta>;
  /**
   * Unirse con una llave (Spec 004). `clave` es el `Idempotency-Key` del **intento**: el mismo valor mientras se repite el
   * mismo intento tras un fallo transitorio, uno nuevo con otras cifras u otra llave.
   */
  unirse(datos: DatosUnirse, clave: string, signal?: AbortSignal): Promise<EntrarRespuesta>;
  /** «Agregar a alguien» (AC-42.5): una llave para una persona, 2 min. Las cifras y el enlace sólo salen aquí, una vez. */
  agregar(signal?: AbortSignal): Promise<LlaveDada>;
  /** «No lo conozco» sobre otro comensal, o confirmar sacarlo (AC-42.16, AC-42.17). */
  noLoConozco(miembroId: string, signal?: AbortSignal): Promise<NoLoConozcoRespuesta>;
  /** `etag` es el de la última respuesta pintada; con 304 se conserva lo pintado. */
  estado(etag: string | null, signal?: AbortSignal): Promise<RespuestaEstado>;
  cambiarAlias(alias: string, signal?: AbortSignal): Promise<MiembroRespuesta>;
  /** Con la entrada cerrada o fuera de horario: vuelve a llamar a `entrar` con el nombre que verá el personal (AC-33.2). */
  pedirEntrada(codigo: string, alias: string, signal?: AbortSignal): Promise<ResultadoPedirEntrada>;
  /** La espera de la solicitud (cookie `carta_solicitud`); aprobada, la respuesta trae la cookie de invitado (F3-4). */
  solicitud(etag: string | null, signal?: AbortSignal): Promise<RespuestaSolicitud>;
  /** «Salir de la mesa» (AC-34.4): 204, o 409 `CARGOS_SIN_PAGAR` con `detalles.restaurante.nombre`. */
  salir(signal?: AbortSignal): Promise<void>;
  /** La línea de avisos de la mesa (`GET /p/sesion/eventos`, ADR-018): la cookie del propio origen viaja sola. */
  abrirLinea(): FuenteEventos;
}

/** Sin mesa ni sesión en la ruta: salen de la cookie (regla dura 5). */
export const RUTA_EVENTOS_COMENSAL = '/api/v1/p/sesion/eventos';

const PLAZO_MS = 15_000;
const MENSAJE_SIN_RED = 'No pudimos conectar con Carta. Revisa tu conexión e inténtalo de nuevo.';
const MENSAJE_GENERICO = 'Algo salió mal de nuestro lado. Inténtalo de nuevo en un momento.';

function esObjeto(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null;
}

const esTexto = (v: unknown): v is string => typeof v === 'string';

/** Forma mínima que la pantalla usa: un 200 con otra cosa (HTML de un borde) no se pinta. */
export function esEntrarRespuesta(v: unknown): v is EntrarRespuesta {
  if (!esObjeto(v) || !esObjeto(v.sesion) || !esObjeto(v.miembro)) return false;
  const { sesion, miembro } = v;
  return (
    esTexto(sesion.id) &&
    esObjeto(sesion.mesa) &&
    typeof sesion.mesa.numero === 'number' &&
    esObjeto(sesion.restaurante) &&
    esTexto(sesion.restaurante.nombre) &&
    esTexto(sesion.restaurante.slug) &&
    esTexto(miembro.id) &&
    esTexto(miembro.alias)
  );
}

export function esMesaVista(v: unknown): v is MesaVista {
  return (
    esObjeto(v) &&
    typeof v.mesa_numero === 'number' &&
    esObjeto(v.restaurante) &&
    esTexto(v.restaurante.nombre) &&
    esTexto(v.restaurante.slug) &&
    typeof v.abierto === 'boolean' &&
    (v.variante === 'segura' || v.variante === 'comoda') &&
    typeof v.soy_comensal === 'boolean'
  );
}

export function esLlaveDada(v: unknown): v is LlaveDada {
  return (
    esObjeto(v) &&
    esTexto(v.cifras) &&
    /^[0-9]{6}$/.test(v.cifras) &&
    esTexto(v.enlace) &&
    esTexto(v.vence_en) &&
    typeof v.cupo === 'number' &&
    typeof v.mesa_numero === 'number'
  );
}

export function esNoLoConozcoRespuesta(v: unknown): v is NoLoConozcoRespuesta {
  return esObjeto(v) && (v.resultado === 'avisado' || v.resultado === 'ya_avisado' || v.resultado === 'retirado' || v.resultado === 'con_el_personal');
}

export function esSesionEstado(v: unknown): v is SesionEstado {
  return (
    esObjeto(v) &&
    esTexto(v.id) &&
    esTexto(v.yo) &&
    typeof v.total_miembros === 'number' &&
    Array.isArray(v.miembros) &&
    v.miembros.every((m) => esObjeto(m) && esTexto(m.id) && esTexto(m.alias))
  );
}

export function esSolicitudEstado(v: unknown): v is SolicitudEstado {
  return (
    esObjeto(v) &&
    (v.estado === 'pendiente' || v.estado === 'aprobada' || v.estado === 'rechazada' || v.estado === 'vencida') &&
    esTexto(v.motivo) &&
    esTexto(v.alias) &&
    typeof v.mesa_numero === 'number' &&
    esTexto(v.restaurante_nombre) &&
    esTexto(v.restaurante_slug)
  );
}

const esVacio = (v: unknown): v is undefined => v === undefined;

export function esMiembroRespuesta(v: unknown): v is MiembroRespuesta {
  return esObjeto(v) && esTexto(v.id) && esTexto(v.alias);
}

async function aErrorApi(respuesta: Response): Promise<ErrorApi> {
  let cuerpo: unknown = null;
  try {
    cuerpo = await respuesta.json();
  } catch {
    // Cuerpo vacío o HTML (un 502 del borde): se cae al mensaje genérico.
  }
  const id = respuesta.headers.get('X-Request-ID');
  const reintento = Number(respuesta.headers.get('Retry-After'));
  // Entero y al alza: «0.0001 s» no es algo que se le diga a nadie.
  const espera = Number.isFinite(reintento) && reintento > 0 ? Math.min(Math.ceil(reintento), 300) : null;
  const detalle = esObjeto(cuerpo) && esObjeto(cuerpo.error) ? cuerpo.error : null;
  if (detalle && esTexto(detalle.codigo)) {
    const detalles = esObjeto(detalle.detalles) ? detalle.detalles : {};
    return new ErrorApi(respuesta.status, detalle.codigo, esTexto(detalle.mensaje) ? detalle.mensaje : MENSAJE_GENERICO, detalles, esTexto(detalle.request_id) ? detalle.request_id : id, espera);
  }
  return new ErrorApi(respuesta.status, 'ERROR_INTERNO', MENSAJE_GENERICO, {}, id, espera);
}

export interface OpcionesPeticion {
  cuerpo?: unknown;
  etag?: string | null;
  signal?: AbortSignal;
  /** Cabeceras extra (p. ej. `Idempotency-Key`). */
  cabeceras?: Record<string, string>;
}

/** Una petición a `/api/v1/p/*`: `null` si el servidor respondió 304; si no, los datos ya validados. */
export type Peticion = <T>(
  metodo: string,
  ruta: string,
  valido: (v: unknown) => v is T,
  opciones?: OpcionesPeticion,
) => Promise<{ datos: T; etag: string | null; copia?: boolean } | null>;

export const esObjetoJson = esObjeto;
export const esTextoJson = esTexto;

/**
 * Cliente de `/api/v1/p/*` contra el propio origen: la base de todo lo que el comensal pide (entrada,
 * menú). La cookie `carta_invitado` es `HttpOnly`: la app nunca la lee ni la escribe, sólo deja que el
 * navegador la mande (`same-origin`). Nunca `crearCliente` de `compartido/http.ts`: manda `Authorization`.
 */
export function crearPeticion(buscar: typeof fetch = (...args) => fetch(...args)): Peticion {
  return async function pedir<T>(
    metodo: string,
    ruta: string,
    valido: (v: unknown) => v is T,
    { cuerpo, etag, signal, cabeceras: extra }: OpcionesPeticion = {},
  ): Promise<{ datos: T; etag: string | null; copia?: boolean } | null> {
    const control = new AbortController();
    let vencio = false;
    const plazo = setTimeout(() => {
      vencio = true;
      control.abort();
    }, PLAZO_MS);
    const cancelar = () => control.abort();
    signal?.addEventListener('abort', cancelar);
    const cabeceras: Record<string, string> = { Accept: 'application/json', ...extra };
    if (cuerpo !== undefined) cabeceras['Content-Type'] = 'application/json';
    if (etag) cabeceras['If-None-Match'] = etag;
    try {
      let respuesta: Response;
      try {
        respuesta = await buscar(`/api/v1/p${ruta}`, {
          method: metodo,
          headers: cabeceras,
          body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
          credentials: 'same-origin',
          signal: control.signal,
        });
      } catch (error) {
        if (signal?.aborted && !vencio) throw error;
        throw new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', MENSAJE_SIN_RED);
      }
      if (respuesta.status === 304) return null;
      if (!respuesta.ok) throw await aErrorApi(respuesta);
      let datos: unknown;
      // 204: no hay cuerpo (`POST /p/mesa/salir`); el validador de la ruta decide si lo acepta.
      if (respuesta.status === 204) datos = undefined;
      else {
        try {
          datos = await respuesta.json();
        } catch {
          // Un tropiezo a mitad del cuerpo es de red; un 200 que no es JSON es del borde.
          throw new ErrorApi(respuesta.status, 'RESPUESTA_INVALIDA', MENSAJE_GENERICO);
        }
      }
      if (!valido(datos)) throw new ErrorApi(respuesta.status, 'RESPUESTA_INVALIDA', MENSAJE_GENERICO);
      // El service worker marca con `X-Carta-Copia` lo que sirvió de su copia porque la red falló (T-2.7).
      return { datos, etag: respuesta.headers.get('ETag'), copia: respuesta.headers.get(CABECERA_COPIA) === '1' };
    } finally {
      clearTimeout(plazo);
      signal?.removeEventListener('abort', cancelar);
    }
  };
}

/** Lo que la pantalla de entrada necesita de la API: `entrar`, el estado de la mesa y el alias. */
export function crearServicioEntrada(buscar: typeof fetch = (...args) => fetch(...args)): ServicioEntrada {
  const pedir = crearPeticion(buscar);
  return {
    async ver(codigo, signal) {
      const r = await pedir('POST', '/mesa/ver', esMesaVista, { cuerpo: { codigo_mesa: codigo }, signal });
      return r!.datos;
    },
    async entrar(codigo, signal) {
      const r = await pedir('POST', '/sesion/entrar', esEntrarRespuesta, { cuerpo: { codigo_mesa: codigo }, signal });
      return r!.datos;
    },
    async unirse({ codigo, cifras, llave, minutosMenu, orden }, clave, signal) {
      // Con el QR de la llave no se manda el código de la mesa: la llave vale sin importar el QR escaneado (AC-42.6).
      const cuerpo: Record<string, unknown> = { minutos_menu: minutosMenu, orden };
      if (llave !== undefined) cuerpo.llave = llave;
      else {
        if (codigo !== undefined) cuerpo.codigo_mesa = codigo;
        if (cifras !== undefined) cuerpo.cifras = cifras;
      }
      const r = await pedir('POST', '/sesion/entrar', esEntrarRespuesta, { cuerpo, cabeceras: { 'Idempotency-Key': clave }, signal });
      return r!.datos;
    },
    async agregar(signal) {
      const r = await pedir('POST', '/mesa/agregar', esLlaveDada, { signal });
      return r!.datos;
    },
    async noLoConozco(miembroId, signal) {
      const r = await pedir('POST', `/miembros/${encodeURIComponent(miembroId)}/no-lo-conozco`, esNoLoConozcoRespuesta, { signal });
      return r!.datos;
    },
    async estado(etag, signal) {
      const r = await pedir('GET', '/sesion', esSesionEstado, { etag, signal });
      return r === null ? { sinCambios: true } : { sinCambios: false, estado: r.datos, etag: r.etag };
    },
    async cambiarAlias(alias, signal) {
      const r = await pedir('PATCH', '/miembro', esMiembroRespuesta, { cuerpo: { alias }, signal });
      return r!.datos;
    },
    async pedirEntrada(codigo, alias, signal) {
      const r = await pedir('POST', '/sesion/entrar', (v): v is EntrarRespuesta | SolicitudEstado => esEntrarRespuesta(v) || esSolicitudEstado(v), {
        cuerpo: { codigo_mesa: codigo, alias },
        signal,
      });
      return esEntrarRespuesta(r!.datos) ? { tipo: 'entro', respuesta: r!.datos } : { tipo: 'solicitud', solicitud: r!.datos as SolicitudEstado };
    },
    async solicitud(etag, signal) {
      const r = await pedir('GET', '/solicitud', esSolicitudEstado, { etag, signal });
      return r === null ? { sinCambios: true } : { sinCambios: false, solicitud: r.datos, etag: r.etag };
    },
    async salir(signal) {
      await pedir('POST', '/mesa/salir', esVacio, { signal });
    },
    abrirLinea() {
      // Mismo origen: `EventSource` manda la cookie `carta_invitado` (Path `/api/v1/p`) sin `withCredentials`.
      return new EventSource(RUTA_EVENTOS_COMENSAL);
    },
  };
}
