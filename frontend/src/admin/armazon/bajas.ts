import type { components } from '../../compartido/api';
import { ErrorApi, type ClienteHttp } from '../../compartido/http';

/** Dar de baja un restaurante y volver a abrirlo (contrato de T-4.47, US-44). */
export type Baja = components['schemas']['BajaRespuesta'];
export interface Archivo {
  blob: Blob;
  nombre: string | null;
}

export interface ServicioBaja {
  /** `GET /admin/bajas`: los que la persona dio de baja y siguen apagados. */
  bajas(signal?: AbortSignal): Promise<Baja[]>;
  darDeBaja(rid: string, nombre: string, signal?: AbortSignal): Promise<Baja>;
  reabrir(bajaId: string, signal?: AbortSignal): Promise<Baja>;
  /** Los números de las mesas con alguien: con una sola, no hay baja (AC-44.5). */
  mesasAbiertas(rid: string, signal?: AbortSignal): Promise<number[]>;
  cartaDeRestaurante(rid: string, signal?: AbortSignal): Promise<Archivo>;
  cartaDeBaja(bajaId: string, signal?: AbortSignal): Promise<Archivo>;
}

export function crearServicioBaja(api: ClienteHttp): ServicioBaja {
  const restaurante = (rid: string) => `/admin/restaurantes/${encodeURIComponent(rid)}`;
  const baja = (id: string) => `/admin/bajas/${encodeURIComponent(id)}`;
  return {
    bajas: async (signal) => {
      const lista = (await api.obtener<components['schemas']['BajasRespuesta']>('/admin/bajas', { signal }))?.bajas;
      return Array.isArray(lista) ? lista : [];
    },
    darDeBaja: (rid, nombre, signal) => api.solicitar<Baja>('POST', `${restaurante(rid)}/baja`, { cuerpo: { nombre }, signal }),
    reabrir: (id, signal) => api.solicitar<Baja>('POST', `${baja(id)}/reabrir`, { signal }),
    mesasAbiertas: async (rid, signal) => {
      const { mesas } = await api.obtener<components['schemas']['MesasOp']>(`${restaurante(rid)}/mesas-vivo`, { signal });
      return mesas
        .filter((m) => m.sesion_id)
        .map((m) => m.numero)
        .sort((a, b) => a - b);
    },
    cartaDeRestaurante: (rid, signal) => api.descargarArchivo(`${restaurante(rid)}/carta.csv`, { signal }),
    cartaDeBaja: (id, signal) => api.descargarArchivo(`${baja(id)}/carta.csv`, { signal }),
  };
}

/**
 * ¿Consta que el servidor **no** lo hizo? Un 4xx y «hay otra operación en curso» sí; sin respuesta, con el plazo vencido
 * o con un 5xx de en medio, no se sabe: se relee antes de decir nada.
 */
export function constaQueNo(error: unknown): error is ErrorApi {
  if (!(error instanceof ErrorApi)) return false;
  return (error.estado >= 400 && error.estado < 500 && error.estado !== 408) || error.codigo === 'SERVICIO_OCUPADO';
}
