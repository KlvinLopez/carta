import type { components } from '../../compartido/api';
import type { ClienteHttp } from '../../compartido/http';

export type Aparato = components['schemas']['AparatoRespuesta'];
export type AparatosLista = components['schemas']['AparatosRespuesta'];
export type EnlaceDelAparato = components['schemas']['PaseAparatoRespuesta'];

export const TOPES_APARATOS = { nombre: 40 } as const;

/**
 * Lo que el panel necesita de `/admin/restaurantes/{rid}/aparatos` (T-3.27, Spec 003, ADR-019).
 * Sólo el `propietario` las usa: a cualquier otro el servidor le responde 404 (AC-41.10) y el panel
 * no pinta la sección. Ni el código ni la credencial del aparato salen en ninguna lectura.
 */
export interface ServicioAparatos {
  listar(rid: string, signal?: AbortSignal): Promise<AparatosLista>;
  /** Autoriza el aparato que muestra ese código (con o sin guion, en cualquier caja) y lo nombra. */
  aprobar(rid: string, datos: { codigo: string; nombre: string }, signal?: AbortSignal): Promise<Aparato>;
  renombrar(rid: string, id: string, nombre: string, signal?: AbortSignal): Promise<Aparato>;
  /** 204: el aparato sale en su siguiente petición (AC-41.5). */
  darDeBaja(rid: string, id: string, signal?: AbortSignal): Promise<void>;
  /** 204: vence los códigos que esperan aprobación. */
  descartarPendientes(rid: string, signal?: AbortSignal): Promise<void>;
  /**
   * «Usar este teléfono» (T-4.64, AC-41.15): el enlace completo, con la dirección de la carta, que vale una vez y dos
   * minutos. Se abre enseguida en este mismo teléfono; no se guarda, no se enseña ni se ofrece copiarlo.
   */
  usarEsteTelefono(rid: string, signal?: AbortSignal): Promise<EnlaceDelAparato>;
}

/** El botón sólo sale donde se trabaja con el dedo: un teléfono o una tablet, sin mirar el nombre del navegador. */
export const seUsaConElDedo = (): boolean => typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;

export function crearServicioAparatos(api: ClienteHttp): ServicioAparatos {
  const base = (rid: string) => `/admin/restaurantes/${encodeURIComponent(rid)}/aparatos`;
  const uno = (rid: string, id: string) => `${base(rid)}/${encodeURIComponent(id)}`;
  return {
    listar: (rid, signal) => api.obtener<AparatosLista>(base(rid), { signal }),
    aprobar: (rid, datos, signal) => api.solicitar<Aparato>('POST', base(rid), { cuerpo: datos, signal }),
    renombrar: (rid, id, nombre, signal) => api.solicitar<Aparato>('PATCH', uno(rid, id), { cuerpo: { nombre }, signal }),
    async darDeBaja(rid, id, signal) {
      await api.solicitar<void>('POST', `${uno(rid, id)}/baja`, { signal });
    },
    async descartarPendientes(rid, signal) {
      await api.solicitar<void>('POST', `${base(rid)}/codigos/descartar`, { signal });
    },
    usarEsteTelefono: (rid, signal) => api.solicitar<EnlaceDelAparato>('POST', `${base(rid)}/pase`, { signal }),
  };
}
