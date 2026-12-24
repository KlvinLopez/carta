import type { components } from '../../compartido/api';
import { crearCliente, type ClienteHttp } from '../../compartido/http';

export type Enlace = components['schemas']['EnlaceRespuesta'];

/** Lo que pide la página del enlace. Sin sesión: la credencial es el pase, siempre en el cuerpo. */
export interface ServicioEnlace {
  ver(pase: string, signal?: AbortSignal): Promise<Enlace>;
  aceptar(pase: string, signal?: AbortSignal): Promise<void>;
  rechazar(pase: string, signal?: AbortSignal): Promise<void>;
}

export function crearServicioEnlace(api: ClienteHttp = crearCliente({ token: () => null })): ServicioEnlace {
  const pedir =
    <T,>(que: string) =>
    (pase: string, signal?: AbortSignal) =>
      api.solicitar<T>('POST', `/admin/correo/${que}`, { cuerpo: { pase }, signal });
  return { ver: pedir<Enlace>('ver'), aceptar: pedir<void>('aceptar'), rechazar: pedir<void>('rechazar') };
}
