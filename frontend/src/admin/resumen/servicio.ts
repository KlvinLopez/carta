import type { components } from '../../compartido/api';
import type { ClienteHttp } from '../../compartido/http';

export type Resumen = components['schemas']['ResumenRestaurante'];
export type Cuentas = components['schemas']['CuentasDelPeriodo'];
export type Liberadas = components['schemas']['LiberadasSinPago'];

/** Lo que la tarjeta del panel necesita de la API (T-4.6). Las métricas del piloto (con rango) son del reporte. */
export interface ServicioResumen {
  /** `GET /admin/restaurantes/{rid}/resumen`: las cuentas de hoy y de la semana, en la zona del restaurante. */
  leer(rid: string, signal?: AbortSignal): Promise<Resumen>;
  /** `GET /admin/restaurantes/{rid}/liberadas-sin-pago` (AC-29.18): sólo del dueño. */
  leerLiberadas(rid: string, signal?: AbortSignal): Promise<Liberadas>;
}

export function crearServicioResumen(api: ClienteHttp): ServicioResumen {
  const de = (rid: string) => `/admin/restaurantes/${encodeURIComponent(rid)}`;
  return {
    leer: (rid, signal) => api.obtener<Resumen>(`${de(rid)}/resumen`, { signal }),
    leerLiberadas: (rid, signal) => api.obtener<Liberadas>(`${de(rid)}/liberadas-sin-pago`, { signal }),
  };
}
