// Las rutas de `/api/v1/op/avisos` que usa la tarjeta «Activar avisos» (T-4.70). La suscripción es del aparato: ninguna
// lleva un id, y la dirección del navegador sólo viaja hacia el servidor.
import type { Suscripcion } from '../../avisos/servicio';
import type { components } from '../../compartido/api';
import { crearPeticion, esObjetoJson, esTextoJson } from '../../comensal/entrada/servicio';

export type AvisosDelAparato = components['schemas']['AvisosDelAparato'];
export type PruebaDelAparato = components['schemas']['PruebaDelAparato'];

export interface ServicioAvisosPersonal {
  /** ¿Le va a sonar a este aparato, con la sesión abierta y por esta dirección? No cambia nada. */
  este(destino: string | null, signal?: AbortSignal): Promise<AvisosDelAparato>;
  activar(suscripcion: Suscripcion): Promise<AvisosDelAparato>;
  prueba(): Promise<PruebaDelAparato>;
  quitar(): Promise<AvisosDelAparato>;
}

export function esAvisosDelAparato(v: unknown): v is AvisosDelAparato {
  return esObjetoJson(v) && typeof v.recibe === 'boolean' && (v.llave_publica === null || esTextoJson(v.llave_publica));
}

export function esPruebaDelAparato(v: unknown): v is PruebaDelAparato {
  return esObjetoJson(v) && (v.salio === 'si' || v.salio === 'quiza' || v.salio === 'no' || v.salio === 'ya_no_existe');
}

export function crearServicioAvisosPersonal(buscar: typeof fetch = (...args) => fetch(...args)): ServicioAvisosPersonal {
  const pedir = crearPeticion((entrada, init) => buscar(String(entrada).replace('/api/v1/p/', '/api/v1/op/'), init));
  return {
    este: async (destino, signal) => (await pedir('POST', '/avisos/este', esAvisosDelAparato, { cuerpo: { destino }, signal }))!.datos,
    activar: async (suscripcion) => (await pedir('POST', '/avisos/activar', esAvisosDelAparato, { cuerpo: suscripcion }))!.datos,
    prueba: async () => (await pedir('POST', '/avisos/prueba', esPruebaDelAparato))!.datos,
    quitar: async () => (await pedir('POST', '/avisos/quitar', esAvisosDelAparato))!.datos,
  };
}
