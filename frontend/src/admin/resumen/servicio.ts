import type { components } from '../../compartido/api';
import type { ClienteHttp } from '../../compartido/http';

export type Resumen = components['schemas']['ResumenRestaurante'];
export type Cuentas = components['schemas']['CuentasDelPeriodo'];

/** Lo que la tarjeta del panel necesita de la API (T-4.6). Las métricas del piloto (con rango) son del reporte. */
export interface ServicioResumen {
  /** `GET /admin/restaurantes/{rid}/resumen`: las cuentas de hoy y de la semana, en la zona del restaurante. */
  leer(rid: string, signal?: AbortSignal): Promise<Resumen>;
}

export function crearServicioResumen(api: ClienteHttp): ServicioResumen {
  return {
    leer: (rid, signal) => api.obtener<Resumen>(`/admin/restaurantes/${encodeURIComponent(rid)}/resumen`, { signal }),
  };
}
