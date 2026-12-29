import type { components } from '../../compartido/api';
import { ErrorApi, type ClienteHttp } from '../../compartido/http';
import { sonBloquesDeTexto } from '../../compartido/textos/sonBloquesDeTexto';
import type { Restaurante } from '../armazon/RestauranteActivo';

export type AvisoDeTextos = components['schemas']['AvisoDeTextos'];
export type AvisosDeTextos = components['schemas']['AvisosDeTextos'];
export type Aceptacion = components['schemas']['AceptacionDeTerminos'];

/** La cabecera con que se acepta una versión de los términos: la que estaba en pantalla al tocar. */
export const cabeceraAcepto = (version: number) => ({ 'X-Carta-Acepto': `terminos/${version}` });

export interface ServicioAvisosLegales {
  leer(rid: string, signal: AbortSignal): Promise<AvisosDeTextos>;
  aceptar(rid: string, version: number, signal: AbortSignal): Promise<Aceptacion>;
  /** El restaurante como está en el servidor: dice si ya se aceptaron. */
  restaurante(rid: string, signal: AbortSignal): Promise<Restaurante>;
}

const TIPOS: ReadonlySet<unknown> = new Set<AvisoDeTextos['tipo']>([
  'falta_aceptar',
  'nuevos_piden_aceptarse',
  'antes_de_que_cambien',
  'cambia_un_proveedor',
  'cambio_un_proveedor',
  'uso_nuevo',
]);

const esPagina = (v: unknown) => v === null || (typeof v === 'string' && /^\/[a-z]/.test(v));

/** Uno a medias, o de un tipo que esta versión no conoce, no se pinta: cuenta como que no ha llegado. */
function esAviso(v: unknown): v is AvisoDeTextos {
  if (typeof v !== 'object' || v === null) return false;
  const { tipo, clave, bloques, acepta, pagina, pagina_aceptada } = v as Record<string, unknown>;
  const pideAceptar = tipo === 'falta_aceptar' || tipo === 'nuevos_piden_aceptarse';
  return (
    TIPOS.has(tipo) &&
    typeof clave === 'string' &&
    clave !== '' &&
    sonBloquesDeTexto(bloques) &&
    bloques.length > 0 &&
    (pideAceptar ? Number.isInteger(acepta) : acepta === null) &&
    esPagina(pagina) &&
    esPagina(pagina_aceptada)
  );
}

const incompleta = () => new ErrorApi(200, 'RESPUESTA_INVALIDA', 'La respuesta llegó incompleta.');

export function crearServicioAvisosLegales(api: ClienteHttp): ServicioAvisosLegales {
  const base = (rid: string) => `/admin/restaurantes/${encodeURIComponent(rid)}`;
  return {
    async leer(rid, signal) {
      const r = await api.obtener<Partial<AvisosDeTextos> | null>(`${base(rid)}/avisos-legales`, { signal });
      if (!Array.isArray(r?.avisos)) throw incompleta();
      return { en_revision: r.en_revision === true, avisos: r.avisos.filter(esAviso) };
    },
    async aceptar(rid, version, signal) {
      const r = await api.solicitar<Partial<Aceptacion> | null>('POST', `${base(rid)}/aceptacion`, { cabeceras: cabeceraAcepto(version), signal });
      // Sólo consta si lo dice: un 200 ilegible es «no se sabe».
      if (typeof r?.version !== 'number' || typeof r.aceptada_en !== 'string') throw incompleta();
      return r as Aceptacion;
    },
    restaurante: (rid, signal) => api.obtener<Restaurante>(base(rid), { signal }),
  };
}
