import type { components } from '../../compartido/api';
import type { FuenteEventos } from '../../compartido/eventos/canal';
import { CABECERA_VERSION, ErrorApi, ESTADO_SIN_RED } from '../../compartido/http';
import { CABECERA_COPIA } from '../../pwa/rutas';
import { analiticaDelComensal } from '../analitica/cola';

export type EntrarRespuesta = components['schemas']['EntrarRespuesta'];
export type SesionResumen = components['schemas']['SesionResumen'];
export type SesionEstado = components['schemas']['SesionEstado'];
export type MiembroRespuesta = components['schemas']['MiembroRespuesta'];
export type MiembroDeSesion = components['schemas']['MiembroDeSesion'];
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
  /**
   * «Cambiarme a esta mesa» (AC-34.6): sale de la mesa en la que está y entra a ésta en un solo paso. Sólo se manda al tocar ese
   * botón: sin él, quien sigue en otra mesa recibe el 409 `YA_EN_OTRA_MESA` y no se mueve.
   */
  cambiarme?: true;
}

/** Resultado de `GET /p/sesion`: el estado nuevo con su `ETag`, o «sin cambios» (304). */
export type RespuestaEstado =
  | { sinCambios: true }
  /** `fecha`: la hora del servidor de esa respuesta (cabecera `Date`, en milisegundos), para contar la llamada (AC-50.15). */
  | { sinCambios: false; estado: SesionEstado; etag: string | null; fecha?: number | null };

/**
 * Una versión que ninguna mesa tiene, para pedir la de ahora: con ella el servidor lee la base (o una copia que empezó a leerse
 * hace menos de 0.25 s, `sesion.Vuelo`) en vez de contestar con la que guarda un worker al que no le ha llegado el aviso.
 */
export const VERSION_DE_NINGUNA = '"la-de-ahora"';

/** Lo que trajo una lectura suelta (`useEntrada.releer`). `estado`: la mesa ya pintada, leída después de pedirla; `null`: no se pudo. */
export interface Relectura {
  estado: SesionEstado | null;
  /** El `Retry-After` del fallo, para quien tenga que insistir. */
  reintentarEnS: number | null;
}

/** Con qué sale una escritura (AC-34.7). Lo pone `mesaQueSeVe.ts`, no cada pantalla. */
export interface ComoSale {
  /** La sesión de la mesa que se veía al tocar (`X-Carta-Sesion`): si el pase ya es de otra, el servidor no hace nada. */
  sesion?: string;
  /** Sale detrás de otra que sí se hizo, con el mismo toque: rechazada, no se dice «lo que acabas de tocar no se hizo». */
  sigueAOtra?: true;
}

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
  /** Al cambiarse, `como` dice de qué mesa creía salir: sólo se compara si de verdad va a dejar una (AC-34.7). */
  unirse(datos: DatosUnirse, clave: string, signal?: AbortSignal, como?: ComoSale): Promise<EntrarRespuesta>;
  /** «Agregar a alguien» (AC-42.5): una llave para una persona, 2 min. Las cifras y el enlace sólo salen aquí, una vez. */
  agregar(como?: ComoSale): Promise<LlaveDada>;
  /** «No lo conozco» sobre otro comensal, o confirmar sacarlo (AC-42.16, AC-42.17). */
  noLoConozco(miembroId: string, como?: ComoSale): Promise<NoLoConozcoRespuesta>;
  /** `etag` es el de la última respuesta pintada; con 304 se conserva lo pintado. */
  /** `esperada`: la versión que anunció la línea (T-4.87); quien conteste y no la tenga lee la base. */
  estado(etag: string | null, signal?: AbortSignal, esperada?: string | null): Promise<RespuestaEstado>;
  cambiarAlias(alias: string, como?: ComoSale): Promise<MiembroRespuesta>;
  /** «Salir de la mesa» (AC-34.4): 204, o 409 `CARGOS_SIN_PAGAR` con `detalles.restaurante.nombre`. */
  salir(como?: ComoSale): Promise<void>;
  /** La línea de avisos de la mesa (`GET /p/sesion/eventos`, ADR-018): la cookie del propio origen viaja sola. */
  abrirLinea(): FuenteEventos;
}

/** Sin mesa ni sesión en la ruta: salen de la cookie (regla dura 5). */
export const RUTA_EVENTOS_COMENSAL = '/api/v1/p/sesion/eventos';

/** Lo que la página espera cada petición. El worker corta la del menú antes (`MENU_CORTE_RED_MS`, T-4.123). */
export const PLAZO_MS = 15_000;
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
    // Opcional: una API de antes no lo manda (T-4.145).
    (v.restaurante == null || (esObjeto(v.restaurante) && esTexto(v.restaurante.nombre) && esTexto(v.restaurante.slug))) &&
    Array.isArray(v.miembros) &&
    v.miembros.every((m) => esObjeto(m) && esTexto(m.id) && esTexto(m.alias))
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
) => Promise<{ datos: T; etag: string | null; copia?: boolean; fecha?: number | null } | null>;

/**
 * AC-34.7: la mesa que se veía al tocar. Sólo viaja si se sabe cuál es; una API de antes la ignora y, sin ella, la de ahora
 * responde como siempre. Está documentada en `docs/mvp/04_API_Spec.md` y no en el contrato generado.
 */
export const CABECERA_SESION = 'X-Carta-Sesion';
export const deLaMesa = (como: ComoSale | undefined): Record<string, string> => (como?.sesion === undefined ? {} : { [CABECERA_SESION]: como.sesion });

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
  ): Promise<{ datos: T; etag: string | null; copia?: boolean; fecha?: number | null } | null> {
    const control = new AbortController();
    let vencio = false;
    const plazo = setTimeout(() => {
      vencio = true;
      control.abort();
    }, PLAZO_MS);
    const cancelar = () => control.abort();
    const mandada = Date.now();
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
      // Leída mucho después de pedirla (el teléfono se durmió), su hora ya no dice cuánto va mal este reloj (AC-50.15).
      const fecha = Date.now() - mandada > PLAZO_MS ? Number.NaN : Date.parse(respuesta.headers.get('Date') ?? '');
      return { datos, etag: respuesta.headers.get('ETag'), copia: respuesta.headers.get(CABECERA_COPIA) === '1', fecha: Number.isFinite(fecha) ? fecha : null };
    } finally {
      clearTimeout(plazo);
      signal?.removeEventListener('abort', cancelar);
    }
  };
}

/** Lo que la pantalla de entrada necesita de la API: `entrar`, el estado de la mesa y el alias. */
export function crearServicioEntrada(
  buscar: typeof fetch = (...args) => fetch(...args),
  // Los minutos que miró el menú son parte del conteo: lo decide la cola, al mandarlos (AC-48.9).
  minutosQueSalen: (vistos: number) => number | undefined = (vistos) => analiticaDelComensal().minutos(vistos),
  // También si su llegada se cuenta (AC-49.11). Va en una cabecera, no en el cuerpo: un servidor anterior la ignora.
  conteoQueSale: () => string | undefined = () => analiticaDelComensal().conteo(),
): ServicioEntrada {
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
    async unirse({ codigo, cifras, llave, minutosMenu, orden, cambiarme }, clave, signal, como) {
      // Con el QR de la llave no se manda el código de la mesa: la llave vale sin importar el QR escaneado (AC-42.6).
      const cuerpo: Record<string, unknown> = { minutos_menu: minutosQueSalen(minutosMenu), orden };
      if (llave !== undefined) cuerpo.llave = llave;
      else {
        if (codigo !== undefined) cuerpo.codigo_mesa = codigo;
        if (cifras !== undefined) cuerpo.cifras = cifras;
      }
      if (cambiarme) cuerpo.cambiarme = true;
      const cabeceras: Record<string, string> = { 'Idempotency-Key': clave, ...deLaMesa(como) };
      const conteo = conteoQueSale();
      if (conteo !== undefined) cabeceras['X-Carta-Conteo'] = conteo;
      const r = await pedir('POST', '/sesion/entrar', esEntrarRespuesta, { cuerpo, cabeceras, signal });
      return r!.datos;
    },
    async agregar(como) {
      const r = await pedir('POST', '/mesa/agregar', esLlaveDada, { cabeceras: deLaMesa(como) });
      return r!.datos;
    },
    async noLoConozco(miembroId, como) {
      const r = await pedir('POST', `/miembros/${encodeURIComponent(miembroId)}/no-lo-conozco`, esNoLoConozcoRespuesta, { cabeceras: deLaMesa(como) });
      return r!.datos;
    },
    async estado(etag, signal, esperada) {
      const cabeceras = esperada ? { [CABECERA_VERSION]: esperada } : undefined;
      const r = await pedir('GET', '/sesion', esSesionEstado, { etag, cabeceras, signal });
      return r === null ? { sinCambios: true } : { sinCambios: false, estado: r.datos, etag: r.etag, fecha: r.fecha };
    },
    async cambiarAlias(alias, como) {
      const r = await pedir('PATCH', '/miembro', esMiembroRespuesta, { cuerpo: { alias }, cabeceras: deLaMesa(como) });
      return r!.datos;
    },
    async salir(como) {
      await pedir('POST', '/mesa/salir', esVacio, { cabeceras: deLaMesa(como) });
    },
    abrirLinea() {
      // Mismo origen: `EventSource` manda la cookie `carta_invitado` (Path `/api/v1/p`) sin `withCredentials`.
      return new EventSource(RUTA_EVENTOS_COMENSAL);
    },
  };
}
