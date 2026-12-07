import type { components } from '../compartido/api';
import type { FuenteEventos } from '../compartido/eventos/canal';
import { ErrorApi } from '../compartido/http';
import { crearPeticion, esObjetoJson, esTextoJson } from '../comensal/entrada/servicio';

export type PersonalDelRestaurante = components['schemas']['PersonalDelRestaurante'];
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

/** Sin restaurante, persona ni rol en la ruta: salen de la cookie `carta_personal` (regla dura 5). */
export const RUTA_EVENTOS_PERSONAL = '/api/v1/op/eventos';

/** Una lectura con `If-None-Match`: `sinCambios` con 304 (se conserva lo pintado). */
export type Leida<T> = { sinCambios: true } | { sinCambios: false; datos: T; etag: string | null };

/** Lo que la app del personal necesita de `/api/v1/op` (la cookie viaja sola; nunca `Authorization`). */
export interface ServicioOp {
  personal(slug: string, signal?: AbortSignal): Promise<PersonalDelRestaurante>;
  /** El PIN sólo viaja en este cuerpo: nunca se guarda ni se registra. */
  entrar(slug: string, personalId: string, pin: string, signal?: AbortSignal): Promise<SesionPersonal>;
  salir(signal?: AbortSignal): Promise<void>;
  /** `etag` es el de la última respuesta pintada. El que anuncia la línea sólo se compara, nunca se manda. */
  mesas(etag: string | null, signal?: AbortSignal): Promise<Leida<MesasOp>>;
  comandas(etag: string | null, signal?: AbortSignal): Promise<Leida<ComandasOp>>;
  mesa(mesaId: string, signal?: AbortSignal): Promise<MesaDetalleOp>;
  atenderComanda(comandaId: string, signal?: AbortSignal): Promise<ComandaOp>;
  servirComanda(comandaId: string, signal?: AbortSignal): Promise<ComandaOp>;
  atenderLlamada(llamadaId: string, signal?: AbortSignal): Promise<LlamadaOp>;
  platillos(q: string, signal?: AbortSignal): Promise<PlatilloOp[]>;
  marcarDisponible(platilloId: string, disponible: boolean, signal?: AbortSignal): Promise<PlatilloOp>;
  resumen(signal?: AbortSignal): Promise<ResumenTurno>;
  abrirLinea(): FuenteEventos;
}

const esLista = (v: unknown): v is unknown[] => Array.isArray(v);

export function esPersonalDelRestaurante(v: unknown): v is PersonalDelRestaurante {
  return (
    esObjetoJson(v) &&
    esTextoJson(v.restaurante_nombre) &&
    esLista(v.personas) &&
    v.personas.every((p) => esObjetoJson(p) && esTextoJson(p.id) && esTextoJson(p.nombre))
  );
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

const esComanda = (c: unknown): c is ComandaOp =>
  esObjetoJson(c) &&
  esTextoJson(c.id) &&
  esTextoJson(c.mesa_id) &&
  esTextoJson(c.estado) &&
  esTextoJson(c.creada_en) &&
  esLista(c.por_comensal);
const esLlamada = (l: unknown): l is LlamadaOp => esObjetoJson(l) && esTextoJson(l.id) && esTextoJson(l.mesa_id) && esTextoJson(l.creada_en);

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

const esPlatillo = (p: unknown): p is PlatilloOp => esObjetoJson(p) && esTextoJson(p.id) && esTextoJson(p.nombre) && typeof p.disponible === 'boolean';
const esListaDePlatillos = (v: unknown): v is PlatilloOp[] => esLista(v) && v.every(esPlatillo);

export function esResumenTurno(v: unknown): v is ResumenTurno {
  return esObjetoJson(v) && typeof v.comandas === 'number' && typeof v.comandas_servidas === 'number' && typeof v.mesas_atendidas === 'number' && typeof v.llamadas === 'number';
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
  async function leida<T>(ruta: string, valido: (v: unknown) => v is T, etag: string | null, signal?: AbortSignal): Promise<Leida<T>> {
    const r = await pedir('GET', ruta, valido, { etag, signal });
    return r === null ? { sinCambios: true } : { sinCambios: false, datos: r.datos, etag: r.etag };
  }
  const dato = async <T>(metodo: string, ruta: string, valido: (v: unknown) => v is T, cuerpo?: unknown, signal?: AbortSignal) =>
    (await pedir(metodo, ruta, valido, { cuerpo, signal }))!.datos;
  return {
    personal: (slug, signal) => dato('GET', `/personal/${id(slug)}`, esPersonalDelRestaurante, undefined, signal),
    entrar: (slug, personalId, pin, signal) => dato('POST', '/entrar', esSesionPersonal, { slug, personal_id: personalId, pin }, signal),
    async salir(signal) {
      // 204 sin cuerpo: la petición común lo ve como «sin JSON» y lo avisa con ese mismo estado.
      try {
        await pedir('POST', '/salir', (_v): _v is unknown => true, { signal });
      } catch (error) {
        if (!(error instanceof ErrorApi && error.estado === 204)) throw error;
      }
    },
    mesas: (etag, signal) => leida('/mesas', esMesasOp, etag, signal),
    comandas: (etag, signal) => leida('/comandas', esComandasOp, etag, signal),
    mesa: (mesaId, signal) => dato('GET', `/mesas/${id(mesaId)}`, esMesaDetalleOp, undefined, signal),
    atenderComanda: (comandaId, signal) => dato('POST', `/comandas/${id(comandaId)}/atender`, esComanda, undefined, signal),
    servirComanda: (comandaId, signal) => dato('POST', `/comandas/${id(comandaId)}/servir`, esComanda, undefined, signal),
    atenderLlamada: (llamadaId, signal) => dato('POST', `/llamadas/${id(llamadaId)}/atender`, esLlamada, undefined, signal),
    platillos: (q, signal) => dato('GET', q.trim() ? `/platillos?q=${encodeURIComponent(q.trim())}` : '/platillos', esListaDePlatillos, undefined, signal),
    marcarDisponible: (platilloId, disponible, signal) => dato('POST', `/platillos/${id(platilloId)}/disponible`, esPlatillo, { disponible }, signal),
    resumen: (signal) => dato('GET', '/resumen', esResumenTurno, undefined, signal),
    abrirLinea() {
      // Mismo origen: `EventSource` manda la cookie `carta_personal` sin `withCredentials`.
      return new EventSource(RUTA_EVENTOS_PERSONAL);
    },
  };
}
