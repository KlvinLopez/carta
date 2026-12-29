import type { components } from '../compartido/api';
import type { FuenteEventos } from '../compartido/eventos/canal';
import { CABECERA_VERSION, ErrorApi, type LecturaConVersion } from '../compartido/http';
import { sonBloquesDeTexto } from '../compartido/textos/sonBloquesDeTexto';
import { crearPeticion, esObjetoJson, esTextoJson } from '../comensal/entrada/servicio';

export type PersonalDelRestaurante = components['schemas']['PersonalDelRestaurante'];
export type AvisoPersonal = components['schemas']['AvisoPersonal'];
export type PersonaParaEntrar = components['schemas']['PersonaParaEntrar'];
export type SesionPersonal = components['schemas']['SesionPersonal'];
export type MesasOp = components['schemas']['MesasOp'];
export type MesaOp = components['schemas']['MesaOp'];
export type ComandasOp = components['schemas']['ComandasOp'];
export type ComandaOp = components['schemas']['ComandaOp'];
export type LlamadaOp = components['schemas']['LlamadaOp'];
export type MesaDetalleOp = components['schemas']['MesaDetalleOp'];
export type PlatilloOp = components['schemas']['PlatilloOp'];
export type ResumenTurno = components['schemas']['ResumenTurno'];
export type Permiso = SesionPersonal['permisos'][number];
export type MiembroOp = components['schemas']['MiembroOp'];
export type CuentaComensal = components['schemas']['CuentaComensal'];
export type CodigoAparato = components['schemas']['CodigoAparatoRespuesta'];
export type EstadoCodigoAparato = components['schemas']['EstadoCodigoAparato'];
export type PaseMirado = components['schemas']['PaseMiradoRespuesta'];
export type PaseCanjeado = components['schemas']['PaseCanjeadoRespuesta'];
export type LlaveDada = components['schemas']['LlaveDada'];
export type LlaveEnCursoOp = components['schemas']['LlaveEnCursoOp'];
export type MarcaMesaOp = components['schemas']['MarcaMesaOp'];
/** El único motivo que acepta «liberar» (AC-42.20): sin motivo, se libera como siempre. */
export type MotivoLiberar = NonNullable<components['schemas']['LiberarMesa']['motivo']>;

/** Sin restaurante, persona ni rol en la ruta: salen de la cookie `carta_personal` (regla dura 5). */
export const RUTA_EVENTOS_PERSONAL = '/api/v1/op/eventos';

/** Una lectura con `If-None-Match`: `sinCambios` con 304 (se conserva lo pintado). */
export type Leida<T> = LecturaConVersion<T>;

/** Lo que la app del personal necesita de `/api/v1/op` (la cookie viaja sola; nunca `Authorization`). */
export interface ServicioOp {
  personal(slug: string, signal?: AbortSignal): Promise<PersonalDelRestaurante>;
  /** El aviso de privacidad completo del personal (T-4.115): se pide al tocarlo. */
  avisoPersonal(slug: string, signal?: AbortSignal): Promise<AvisoPersonal>;
  /** El PIN sólo viaja en este cuerpo: nunca se guarda ni se registra. */
  entrar(slug: string, personalId: string, pin: string, signal?: AbortSignal): Promise<SesionPersonal>;
  salir(signal?: AbortSignal): Promise<void>;
  /**
   * `etag` es el de la última respuesta pintada; `esperada`, la versión que anunció la línea (T-4.87): quien conteste y no
   * la tenga lee la base. Nunca se confunden: con la anunciada en `If-None-Match`, un 304 dejaría lo pintado de antes.
   */
  mesas(etag: string | null, signal?: AbortSignal, esperada?: string | null): Promise<Leida<MesasOp>>;
  /** Aquí `esperada` es la versión que trajo `mesas`, y la `version` de la respuesta, de cuál son éstas. */
  comandas(etag: string | null, signal?: AbortSignal, esperada?: string | null): Promise<Leida<ComandasOp>>;
  mesa(mesaId: string, signal?: AbortSignal): Promise<MesaDetalleOp>;
  atenderComanda(comandaId: string, signal?: AbortSignal): Promise<ComandaOp>;
  servirComanda(comandaId: string, signal?: AbortSignal): Promise<ComandaOp>;
  atenderLlamada(llamadaId: string, signal?: AbortSignal): Promise<LlamadaOp>;
  platillos(q: string, signal?: AbortSignal): Promise<PlatilloOp[]>;
  marcarDisponible(platilloId: string, disponible: boolean, signal?: AbortSignal): Promise<PlatilloOp>;
  resumen(signal?: AbortSignal): Promise<ResumenTurno>;
  abrirLinea(): FuenteEventos;
  // --- Aparato (T-3.29, ADR-019; T-4.64): las únicas rutas de `/op` que sirven sin aparato autorizado. ---
  /** Un código de un solo uso (10 min) para que el dueño autorice este aparato; deja la cookie de espera. */
  pedirCodigoAparato(slug: string, signal?: AbortSignal): Promise<CodigoAparato>;
  /** `pendiente` o `autorizado`; al autorizarse el servidor deja la credencial en su cookie `HttpOnly` (el teléfono nunca la ve). */
  consultarCodigoAparato(signal?: AbortSignal): Promise<EstadoCodigoAparato>;
  /** Qué preguntar al abrir «Usar este teléfono» (T-4.64). No cambia nada, tampoco gasta el enlace. */
  mirarPase(secreto: string, slug: string, signal?: AbortSignal): Promise<PaseMirado>;
  /** La persona dijo que sí: gasta el enlace y el servidor deja la credencial en su cookie `HttpOnly`. El secreto sólo viaja en estos dos cuerpos. */
  canjearPase(secreto: string, slug: string): Promise<PaseCanjeado>;
  // --- Ciclo de la mesa y correcciones (T-3.11): cada acción manda la sesión que se está viendo y responde con la mesa. ---
  cerrarCuentasMesa(mesaId: string, sesionId: string): Promise<MesaDetalleOp>;
  mesaLimpia(mesaId: string, sesionId: string): Promise<MesaDetalleOp>;
  reabrirMesa(mesaId: string, sesionId: string): Promise<MesaDetalleOp>;
  /** `motivo = 'no_habia_nadie'` además marca la mesa hasta que el dueño la regrese (AC-42.20). */
  liberar(mesaId: string, sesionId: string, conCargos: boolean, motivo?: MotivoLiberar): Promise<MesaDetalleOp>;
  /**
   * «Dar entrada» (AC-42.4, AC-42.10): la llave de la mesa, 3 min. `sesionId` es la sesión que se vio (`null` con la mesa
   * libre); `cupo` sólo si se ajusta (si no, los lugares de la mesa). Las cifras y el enlace sólo salen aquí, una vez.
   */
  darEntrada(mesaId: string, sesionId: string | null, cupo?: number): Promise<LlaveDada>;
  todoBien(mesaId: string, sesionId: string): Promise<MesaDetalleOp>;
  mandarRonda(mesaId: string, sesionId: string): Promise<MesaDetalleOp>;
  cambiarEntrada(mesaId: string, sesionId: string, cerrada: boolean): Promise<MesaDetalleOp>;
  cerrarCuenta(miembroId: string, sesionId: string): Promise<MesaDetalleOp>;
  reabrirCuenta(miembroId: string, sesionId: string): Promise<MesaDetalleOp>;
  /** `totalVistoCentavos` es el total a cobrar que enseñaba la hoja al tocar: si ya es otro, 409 `TOTAL_CAMBIADO` (AC-29.16). */
  validarPago(miembroId: string, sesionId: string, totalVistoCentavos: number): Promise<MesaDetalleOp>;
  quitar(miembroId: string, sesionId: string): Promise<MesaDetalleOp>;
  perdioSuLugar(miembroId: string, sesionId: string): Promise<MesaDetalleOp>;
  pasarCuenta(miembroId: string, sesionId: string, destinoMiembroId: string): Promise<MesaDetalleOp>;
  cancelarItem(itemId: string, sesionId: string): Promise<MesaDetalleOp>;
}

/**
 * Lo que la vista del piso (lista de mesas, detalle y su lectura) usa del servicio: lo mismo para el personal (`/op`,
 * con la cookie y el aparato) y para el dueño en su panel (`/admin/restaurantes/{rid}`, con su token, T-3.7).
 */
export type ServicioPiso = Pick<
  ServicioOp,
  | 'mesas'
  | 'comandas'
  | 'mesa'
  | 'atenderComanda'
  | 'servirComanda'
  | 'atenderLlamada'
  | 'abrirLinea'
  | 'cerrarCuentasMesa'
  | 'mesaLimpia'
  | 'reabrirMesa'
  | 'liberar'
  | 'darEntrada'
  | 'todoBien'
  | 'mandarRonda'
  | 'cambiarEntrada'
  | 'cerrarCuenta'
  | 'reabrirCuenta'
  | 'validarPago'
  | 'quitar'
  | 'perdioSuLugar'
  | 'pasarCuenta'
  | 'cancelarItem'
> & {
  /** Regresar una mesa marcada con «No había nadie» (AC-42.20): sólo el dueño, desde su panel; el personal no lo trae. */
  regresar?: (mesaId: string) => Promise<MesaDetalleOp>;
};

const esLista = (v: unknown): v is unknown[] => Array.isArray(v);

export function esPersonalDelRestaurante(v: unknown): v is PersonalDelRestaurante {
  return (
    esObjetoJson(v) &&
    esTextoJson(v.restaurante_nombre) &&
    esLista(v.personas) &&
    v.personas.every((p) => esObjetoJson(p) && esTextoJson(p.id) && esTextoJson(p.nombre))
  );
}

export function esAvisoPersonal(v: unknown): v is AvisoPersonal {
  return esObjetoJson(v) && typeof v.version === 'number' && typeof v.en_revision === 'boolean' && sonBloquesDeTexto(v.bloques);
}

/** El aviso nunca detiene la lista de nombres (ADR-027 §4): si no se entiende, se entra sin él. */
function sinAvisoRoto(datos: PersonalDelRestaurante): PersonalDelRestaurante {
  if (datos.aviso === undefined || datos.aviso === null || esAvisoPersonal(datos.aviso)) return datos;
  const { aviso: _roto, ...resto } = datos;
  return resto;
}

export function esSesionPersonal(v: unknown): v is SesionPersonal {
  return (
    esObjetoJson(v) &&
    esObjetoJson(v.restaurante) &&
    esTextoJson(v.restaurante.nombre) &&
    (v.persona === null || (esObjetoJson(v.persona) && esTextoJson(v.persona.nombre) && esTextoJson(v.persona.rol))) &&
    esLista(v.permisos) &&
    v.permisos.every(esTextoJson)
  );
}

const esMesa = (m: unknown) => esObjetoJson(m) && esTextoJson(m.id) && typeof m.numero === 'number' && esTextoJson(m.estado);

export function esMesasOp(v: unknown): v is MesasOp {
  return (
    esObjetoJson(v) &&
    esSesionPersonal(v.yo) &&
    esObjetoJson(v.ajustes) &&
    typeof v.ajustes.amarillo_min === 'number' &&
    esLista(v.mesas) &&
    v.mesas.every(esMesa)
  );
}

export const esComanda = (c: unknown): c is ComandaOp =>
  esObjetoJson(c) &&
  esTextoJson(c.id) &&
  esTextoJson(c.mesa_id) &&
  esTextoJson(c.estado) &&
  esTextoJson(c.creada_en) &&
  esLista(c.por_comensal);
export const esLlamada = (l: unknown): l is LlamadaOp => esObjetoJson(l) && esTextoJson(l.id) && esTextoJson(l.mesa_id) && esTextoJson(l.creada_en);

export function esComandasOp(v: unknown): v is ComandasOp {
  return esObjetoJson(v) && esLista(v.comandas) && v.comandas.every(esComanda) && esLista(v.llamadas) && v.llamadas.every(esLlamada);
}

export function esMesaDetalleOp(v: unknown): v is MesaDetalleOp {
  return (
    esObjetoJson(v) &&
    esMesa(v.mesa) &&
    esLista(v.miembros) &&
    esLista(v.comandas) &&
    v.comandas.every(esComanda) &&
    esLista(v.llamadas) &&
    v.llamadas.every(esLlamada)
  );
}

/** Los alérgenos y qué lleva pueden no venir (un servidor anterior a T-4.83); si vienen, con su forma: se leen para contestar por una alergia. */
const esPlatillo = (p: unknown): p is PlatilloOp =>
  esObjetoJson(p) &&
  esTextoJson(p.id) &&
  esTextoJson(p.nombre) &&
  typeof p.disponible === 'boolean' &&
  (p.alergenos == null || (esLista(p.alergenos) && p.alergenos.every(esTextoJson))) &&
  (p.que_lleva == null || esTextoJson(p.que_lleva));
const esListaDePlatillos = (v: unknown): v is PlatilloOp[] => esLista(v) && v.every(esPlatillo);

export function esResumenTurno(v: unknown): v is ResumenTurno {
  return esObjetoJson(v) && typeof v.comandas === 'number' && typeof v.comandas_servidas === 'number' && typeof v.mesas_atendidas === 'number' && typeof v.llamadas === 'number';
}

/** La llave de la mesa (`LlaveDada`): seis cifras y un enlace https para el QR, nada más se acepta. */
export function esLlaveDada(v: unknown): v is LlaveDada {
  return (
    esObjetoJson(v) &&
    esTextoJson(v.cifras) &&
    /^[0-9]{6}$/.test(v.cifras) &&
    esTextoJson(v.enlace) &&
    v.enlace.startsWith('https://') &&
    esTextoJson(v.vence_en) &&
    typeof v.cupo === 'number' &&
    typeof v.entradas === 'number' &&
    typeof v.mesa_numero === 'number'
  );
}

const CODIGO_APARATO = /^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/;

export function esCodigoAparato(v: unknown): v is CodigoAparato {
  return esObjetoJson(v) && esTextoJson(v.codigo) && CODIGO_APARATO.test(v.codigo) && esTextoJson(v.vence_en) && typeof v.consulta_cada_s === 'number';
}

export function esEstadoCodigoAparato(v: unknown): v is EstadoCodigoAparato {
  if (!esObjetoJson(v)) return false;
  if (v.estado === 'pendiente') return true;
  return v.estado === 'autorizado' && esRestauranteDelAparato(v.restaurante);
}

const esRestauranteDelAparato = (v: unknown) => esObjetoJson(v) && esTextoJson(v.slug) && esTextoJson(v.nombre);

export function esPaseMirado(v: unknown): v is PaseMirado {
  return (
    esObjetoJson(v) &&
    esRestauranteDelAparato(v.restaurante) &&
    typeof v.ya_autorizado === 'boolean' &&
    // Sin saber si dejará de servir en otro sitio no se pregunta: AC-41.17.
    (v.dejara_de_servir_en === null || esTextoJson(v.dejara_de_servir_en))
  );
}

export function esPaseCanjeado(v: unknown): v is PaseCanjeado {
  return esObjetoJson(v) && esRestauranteDelAparato(v.restaurante);
}

const BASE_P = '/api/v1/p/';
const BASE_OP = '/api/v1/op/';

/**
 * Cliente de `/api/v1/op/*` contra el propio origen. Reutiliza la petición del comensal (plazo, 304, errores con la
 * envoltura, `Retry-After`, sin `Authorization`) cambiando sólo el prefijo: la cookie `carta_personal` es `HttpOnly`.
 */
export function crearServicioOp(buscar: typeof fetch = (...args) => fetch(...args)): ServicioOp {
  const haciaOp: typeof fetch = (entrada, init) => {
    const url = String(entrada);
    return buscar(url.startsWith(BASE_P) ? BASE_OP + url.slice(BASE_P.length) : url, init);
  };
  const pedir = crearPeticion(haciaOp);
  const id = encodeURIComponent;
  async function leida<T>(ruta: string, valido: (v: unknown) => v is T, etag: string | null, signal?: AbortSignal, esperada?: string | null): Promise<Leida<T>> {
    // La hora del servidor (con ella el teléfono corrige su reloj sin pedir nada más) y la versión salen de **su propia
    // respuesta**: otra petición puede contestar mientras baja este cuerpo, y con la suya la comanda no se vería (T-4.87).
    let propias: Headers | undefined;
    const pedirEsta = crearPeticion(async (...a) => {
      const respuesta = await haciaOp(...a);
      propias = respuesta.headers;
      return respuesta;
    });
    const r = await pedirEsta('GET', ruta, valido, { etag, signal, cabeceras: esperada ? { [CABECERA_VERSION]: esperada } : undefined });
    const t = Date.parse(propias?.get('Date') ?? '');
    const fecha = Number.isFinite(t) ? t : null;
    const version = propias?.get(CABECERA_VERSION) ?? undefined;
    return r === null ? { sinCambios: true, fecha, version } : { sinCambios: false, datos: r.datos, etag: r.etag, fecha, version };
  }
  const dato = async <T>(metodo: string, ruta: string, valido: (v: unknown) => v is T, cuerpo?: unknown, signal?: AbortSignal) =>
    (await pedir(metodo, ruta, valido, { cuerpo, signal }))!.datos;
  const accion = (ruta: string, cuerpo?: unknown) => dato('POST', ruta, esMesaDetalleOp, cuerpo);
  return {
    personal: async (slug, signal) => sinAvisoRoto(await dato('GET', `/personal/${id(slug)}`, esPersonalDelRestaurante, undefined, signal)),
    avisoPersonal: (slug, signal) => dato('GET', `/personal/${id(slug)}/aviso`, esAvisoPersonal, undefined, signal),
    entrar: (slug, personalId, pin, signal) => dato('POST', '/entrar', esSesionPersonal, { slug, personal_id: personalId, pin }, signal),
    async salir(signal) {
      // 204 sin cuerpo: la petición común lo ve como «sin JSON» y lo avisa con ese mismo estado.
      try {
        await pedir('POST', '/salir', (_v): _v is unknown => true, { signal });
      } catch (error) {
        if (!(error instanceof ErrorApi && error.estado === 204)) throw error;
      }
    },
    mesas: (etag, signal, esperada) => leida('/mesas', esMesasOp, etag, signal, esperada),
    comandas: (etag, signal, esperada) => leida('/comandas', esComandasOp, etag, signal, esperada),
    mesa: (mesaId, signal) => dato('GET', `/mesas/${id(mesaId)}`, esMesaDetalleOp, undefined, signal),
    atenderComanda: (comandaId, signal) => dato('POST', `/comandas/${id(comandaId)}/atender`, esComanda, undefined, signal),
    servirComanda: (comandaId, signal) => dato('POST', `/comandas/${id(comandaId)}/servir`, esComanda, undefined, signal),
    atenderLlamada: (llamadaId, signal) => dato('POST', `/llamadas/${id(llamadaId)}/atender`, esLlamada, undefined, signal),
    platillos: (q, signal) => dato('GET', q.trim() ? `/platillos?q=${encodeURIComponent(q.trim())}` : '/platillos', esListaDePlatillos, undefined, signal),
    marcarDisponible: (platilloId, disponible, signal) => dato('POST', `/platillos/${id(platilloId)}/disponible`, esPlatillo, { disponible }, signal),
    resumen: (signal) => dato('GET', '/resumen', esResumenTurno, undefined, signal),
    pedirCodigoAparato: (slug, signal) => dato('POST', '/aparatos/codigo', esCodigoAparato, { slug }, signal),
    consultarCodigoAparato: (signal) => dato('GET', '/aparatos/codigo', esEstadoCodigoAparato, undefined, signal),
    mirarPase: (secreto, slug, signal) => dato('POST', '/aparatos/pase/mirar', esPaseMirado, { pase: secreto, slug }, signal),
    canjearPase: (secreto, slug) => dato('POST', '/aparatos/pase/canjear', esPaseCanjeado, { pase: secreto, slug }),
    cerrarCuentasMesa: (m, sesion) => accion(`/mesas/${id(m)}/cuentas/cerrar`, { sesion_id: sesion }),
    mesaLimpia: (m, sesion) => accion(`/mesas/${id(m)}/limpia`, { sesion_id: sesion }),
    reabrirMesa: (m, sesion) => accion(`/mesas/${id(m)}/reabrir`, { sesion_id: sesion }),
    liberar: (m, sesion, conCargos, motivo) => accion(`/mesas/${id(m)}/liberar`, { sesion_id: sesion, con_cargos: conCargos, ...(motivo ? { motivo } : {}) }),
    darEntrada: (m, sesion, cupo) => dato('POST', `/mesas/${id(m)}/dar-entrada`, esLlaveDada, { sesion_id: sesion, ...(cupo === undefined ? {} : { cupo }) }),
    todoBien: (m, sesion) => accion(`/mesas/${id(m)}/todo-bien`, { sesion_id: sesion }),
    mandarRonda: (m, sesion) => accion(`/mesas/${id(m)}/mandar-ronda`, { sesion_id: sesion }),
    cambiarEntrada: (m, sesion, cerrada) => accion(`/mesas/${id(m)}/entrada`, { sesion_id: sesion, cerrada }),
    cerrarCuenta: (mi, sesion) => accion(`/miembros/${id(mi)}/cuenta/cerrar`, { sesion_id: sesion }),
    reabrirCuenta: (mi, sesion) => accion(`/miembros/${id(mi)}/cuenta/reabrir`, { sesion_id: sesion }),
    validarPago: (mi, sesion, visto) => accion(`/miembros/${id(mi)}/pago/validar`, { sesion_id: sesion, total_visto_centavos: visto }),
    quitar: (mi, sesion) => accion(`/miembros/${id(mi)}/quitar`, { sesion_id: sesion }),
    perdioSuLugar: (mi, sesion) => accion(`/miembros/${id(mi)}/flotante`, { sesion_id: sesion }),
    pasarCuenta: (mi, sesion, destino) => accion(`/miembros/${id(mi)}/pasar-cuenta`, { sesion_id: sesion, destino_miembro_id: destino }),
    cancelarItem: (item, sesion) => accion(`/items/${id(item)}/cancelar`, { sesion_id: sesion }),
    abrirLinea() {
      // Mismo origen: `EventSource` manda la cookie `carta_personal` sin `withCredentials`.
      return new EventSource(RUTA_EVENTOS_PERSONAL);
    },
  };
}
