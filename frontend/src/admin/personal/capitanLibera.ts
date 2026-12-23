import type { components } from '../../compartido/api';
import type { ClienteHttp } from '../../compartido/http';

export type CapitanLibera = components['schemas']['CapitanLiberaConCargos'];
type Cambio = components['schemas']['CapitanLiberaConCargosCambio'];

/**
 * El único permiso que el dueño mueve desde el panel (AC-36.7, AC-36.8): si el capitán puede liberar una mesa con
 * consumo sin cobrar. Sólo viaja el valor; a quien no es el dueño, el servidor le responde 404.
 */
export interface ServicioCapitanLibera {
  leer(rid: string, signal?: AbortSignal): Promise<CapitanLibera>;
  /** Responde lo que quedó guardado. */
  guardar(rid: string, activo: boolean, signal?: AbortSignal): Promise<CapitanLibera>;
}

export function crearServicioCapitanLibera(api: ClienteHttp): ServicioCapitanLibera {
  const ruta = (rid: string) => `/admin/restaurantes/${encodeURIComponent(rid)}/capitan-libera-con-cargos`;
  return {
    leer: (rid, signal) => api.obtener<CapitanLibera>(ruta(rid), { signal }),
    guardar: (rid, activo, signal) => api.solicitar<CapitanLibera>('PUT', ruta(rid), { cuerpo: { activo } satisfies Cambio, signal }),
  };
}
