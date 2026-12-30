import { ErrorApi, type ClienteHttp, type UnaVez } from '../../compartido/http';
import { cabeceraAcepto } from '../textos/servicioAvisos';
import { lasDe } from '../mesas/pedido';
import { empiezaConPdf } from './archivo';
import type { Importacion, Mesa, Personal, Resultado, Restaurante, RolPersonal } from './tipos';

/**
 * Lo que el asistente necesita de la API. La implementación real habla con `ClienteHttp`; las
 * pruebas y las capturas usan `frontend/src/mocks/servicioSimulado.ts` (contrato primero, 04 §2).
 * El PIN del personal sólo pasa por `crearPersonal`: nada lo guarda ni lo devuelve.
 */
export interface ServicioAlta {
  crearRestaurante(
    datos: { nombre: string; direccion?: string; telefono?: string; email?: string; logo_url?: string },
    signal?: AbortSignal,
    /** La versión de los términos que estaba en pantalla al tocar «Acepto y sigo»; sin ella no se acepta nada. */
    acepta?: number,
    /** Con la clave de un intento que ya lo creó, llega ése y no se crea otro (T-4.134). */
    unaVez?: UnaVez,
  ): Promise<Restaurante>;
  consultarRestaurante(rid: string, signal?: AbortSignal): Promise<Restaurante>;
  /** Sin `archivo` sólo pregunta: la que ya creó esa clave, o un 422 `archivo_requerido` si ninguna. */
  subirCarta(rid: string, archivo: File | null, signal?: AbortSignal, unaVez?: UnaVez): Promise<Importacion>;
  consultarImportacion(rid: string, id: string, signal?: AbortSignal): Promise<Importacion>;
  reintentarImportacion(rid: string, id: string, signal?: AbortSignal): Promise<Importacion>;
  confirmarImportacion(rid: string, id: string, resultado: Resultado, signal?: AbortSignal): Promise<Importacion>;
  crearMesas(rid: string, datos: { cantidad: number; capacidad: number }, signal?: AbortSignal, unaVez?: UnaVez): Promise<Mesa[]>;
  /** Ésas, como están ahora; `null` si no vienen todas. */
  consultarMesas(rid: string, ids: string[], signal?: AbortSignal): Promise<Mesa[] | null>;
  descargarQr(rid: string, signal?: AbortSignal): Promise<Blob>;
  crearPersonal(
    rid: string,
    datos: { nombre: string; rol: RolPersonal; pin: string },
    signal?: AbortSignal,
  ): Promise<Personal>;
}

export function crearServicioAlta(api: ClienteHttp): ServicioAlta {
  const base = (rid: string) => `/admin/restaurantes/${encodeURIComponent(rid)}`;
  const importacion = (rid: string, id: string) => `${base(rid)}/importaciones/${encodeURIComponent(id)}`;
  return {
    async crearRestaurante({ logo_url, ...datos }, signal, acepta, unaVez) {
      // Lo que no se escribió no viaja (`JSON.stringify` quita lo `undefined`).
      const cuerpo = datos;
      const creado = await api.solicitar<Restaurante>('POST', '/admin/restaurantes', {
        cuerpo,
        signal,
        unaVez,
        ...(acepta !== undefined && { cabeceras: cabeceraAcepto(acepta) }),
      });
      if (!logo_url) return creado;
      // El alta no recibe el logo (RestauranteCrear): se pone con un PATCH. Si falla, el restaurante
      // ya existe y no se pierde el paso; el logo se puede cambiar luego en Ajustes.
      try {
        return await api.solicitar<Restaurante>('PATCH', base(creado.id), { cuerpo: { logo_url }, signal });
      } catch {
        return creado;
      }
    },
    consultarRestaurante: (rid, signal) => api.obtener<Restaurante>(base(rid), { signal }),
    subirCarta(rid, archivo, signal, unaVez) {
      const formulario = new FormData();
      if (archivo) formulario.append('archivo', archivo, archivo.name);
      return api.solicitar<Importacion>('POST', `${base(rid)}/importaciones`, { cuerpo: formulario, signal, unaVez });
    },
    consultarImportacion: (rid, id, signal) => api.obtener<Importacion>(importacion(rid, id), { signal }),
    reintentarImportacion: (rid, id, signal) =>
      api.solicitar<Importacion>('POST', `${importacion(rid, id)}/reintentar`, { signal }),
    confirmarImportacion: (rid, id, resultado, signal) =>
      api.solicitar<Importacion>('POST', `${importacion(rid, id)}/confirmar`, { cuerpo: resultado, signal }),
    crearMesas: (rid, datos, signal, unaVez) =>
      api.solicitar<Mesa[]>('POST', `${base(rid)}/mesas`, { cuerpo: datos, signal, unaVez }),
    consultarMesas: async (rid, ids, signal) => lasDe(await api.obtener<Mesa[]>(`${base(rid)}/mesas`, { signal }), ids),
    async descargarQr(rid, signal) {
      const pdf = await api.descargar(`${base(rid)}/mesas/qr.pdf`, { signal });
      if (pdf.type.includes('octet-stream') && (await empiezaConPdf(pdf))) {
        // Algunos bordes sirven el PDF como octet-stream: si los bytes son de PDF, se acepta.
        return new Blob([pdf], { type: 'application/pdf' });
      }
      if (!pdf.type.includes('pdf')) {
        throw new ErrorApi(200, 'RESPUESTA_INVALIDA', 'No pudimos preparar el PDF de tus QR. Inténtalo de nuevo.');
      }
      return pdf;
    },
    crearPersonal: (rid, datos, signal) =>
      api.solicitar<Personal>('POST', `${base(rid)}/personal`, { cuerpo: datos, signal }),
  };
}
