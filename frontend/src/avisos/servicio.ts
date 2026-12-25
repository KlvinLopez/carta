// Las rutas de avisos de la API (T-4.59, `app/api/admin/avisos.py`). Las primeras van con la sesión del panel; las de
// abajo, sin ella, son las de la página de avisos del iPhone, que no tiene ninguna.
import type { components } from '../compartido/api';
import type { ClienteHttp } from '../compartido/http';

type Esquemas = components['schemas'];
export type Telefono = Esquemas['TelefonoRespuesta'];
export type MisTelefonos = Esquemas['AvisosRespuesta'];
export type Prueba = Esquemas['PruebaRespuesta'];
export type Suscripcion = Esquemas['SuscripcionNavegador'];
export type Codigo = Esquemas['CodigoRespuesta'];

export interface ServicioAvisos {
  misTelefonos(signal?: AbortSignal): Promise<MisTelefonos>;
  activar(rid: string, suscripcion: Suscripcion, signal?: AbortSignal): Promise<Prueba>;
  conCodigo(rid: string, codigo: string, signal?: AbortSignal): Promise<Prueba>;
  numero(rid: string, telefonoId: string, numero: string, signal?: AbortSignal): Promise<Telefono>;
  probar(rid: string, telefonoId: string, signal?: AbortSignal): Promise<Prueba>;
  quitar(telefonoId: string, signal?: AbortSignal): Promise<void>;
  /** ¿Este navegador sigue conectado a mi cuenta? */
  este(destino: string, signal?: AbortSignal): Promise<Esquemas['EsteTelefono']>;
  /** Quita este navegador, sea de quien sea. */
  salir(destino: string, signal?: AbortSignal): Promise<void>;
}

export interface ServicioSinSesion {
  llave(signal?: AbortSignal): Promise<Esquemas['LlavePublica']>;
  pedirCodigo(suscripcion: Suscripcion, signal?: AbortSignal): Promise<Codigo>;
  /** ¿Este navegador sigue conectado a alguien? */
  sigo(destino: string, signal?: AbortSignal): Promise<Esquemas['SigoRespuesta']>;
}

const BASE = '/admin/avisos';
const id = encodeURIComponent;

export function crearServicioAvisos(api: ClienteHttp): ServicioAvisos {
  return {
    misTelefonos: (signal) => api.obtener(BASE, { signal }),
    activar: (rid, cuerpo, signal) => api.solicitar('POST', `${BASE}/${id(rid)}/telefonos`, { cuerpo, signal }),
    conCodigo: (rid, codigo, signal) => api.solicitar('POST', `${BASE}/${id(rid)}/telefonos/codigo`, { cuerpo: { codigo }, signal }),
    numero: (rid, telefono, numero, signal) => api.solicitar('POST', `${BASE}/${id(rid)}/telefonos/${id(telefono)}/numero`, { cuerpo: { numero }, signal }),
    probar: (rid, telefono, signal) => api.solicitar('POST', `${BASE}/${id(rid)}/telefonos/${id(telefono)}/prueba`, { signal }),
    quitar: (telefono, signal) => api.solicitar('DELETE', `${BASE}/telefonos/${id(telefono)}`, { signal }),
    este: (destino, signal) => api.solicitar('POST', `${BASE}/este`, { cuerpo: { destino }, signal }),
    salir: (destino, signal) => api.solicitar('POST', `${BASE}/salir`, { cuerpo: { destino }, signal }),
  };
}

export function crearServicioSinSesion(api: ClienteHttp): ServicioSinSesion {
  return {
    llave: (signal) => api.obtener(`${BASE}/llave`, { signal }),
    pedirCodigo: (cuerpo, signal) => api.solicitar('POST', `${BASE}/codigo`, { cuerpo, signal }),
    sigo: (destino, signal) => api.solicitar('POST', `${BASE}/sigo`, { cuerpo: { destino }, signal }),
  };
}
