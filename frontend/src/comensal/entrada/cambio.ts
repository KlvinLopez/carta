import { useCallback, useRef, useState } from 'react';

import { ErrorApi } from '../../compartido/http';
import { crearClaveDeIntento } from './claveDeIntento';
import { claseDeError, detallesDeRechazo } from './errores';
import type { Espejo } from './espejo';
import type { DatosUnirse, EntrarRespuesta, ServicioEntrada } from './servicio';

/**
 * «Cambiarme a esta mesa» en un solo paso (AC-34.6, T-4.45): **una** llamada, la misma entrada que recibió el 409
 * `YA_EN_OTRA_MESA` con `cambiarme`. El servidor sale de una mesa y entra a la otra a la vez, o no hace nada. Lo usan el QR de
 * la mesa (`useEntrada`) y el QR de la llave (`PantallaLlave`).
 */

/** Por qué no lo aceptaron: una respuesta definitiva, así que nada cambió y sigue en su mesa. */
export type MotivoDeRechazo = 'llena' | 'mesa_cerrando' | 'llave_vencida' | 'codigo_incorrecto' | 'llave_necesaria' | 'mesa_no_disponible' | 'generico';

export type ResultadoCambio =
  /** Ya está en la mesa nueva; `noSubieron` son los platillos armados que no entraron a su orden. */
  | { ok: true; noSubieron: string[] }
  | { ok: false; motivo: MotivoDeRechazo; mesaNueva: number | null }
  /** Algo le impide salir de la mesa de antes (consumo por pagar o platillos por servir). */
  | { ok: false; motivo: 'cargos' }
  /** 429: no llegó a intentarse. */
  | { ok: false; motivo: 'limite' }
  /** No hay respuesta, o no se puede leer: pudo hacerse o no. No se afirma nada hasta leer en qué mesa está. */
  | { ok: false; motivo: 'sin_respuesta'; reintentarEn: number | null }
  /** Tras una respuesta perdida: ya se leyó su estado y sigue en la mesa de antes. */
  | { ok: false; motivo: 'sigue' }
  /** Quien llama ya puso otra pantalla: aquí no hay nada que decir. */
  | { ok: false; motivo: 'otra_pantalla' };

/**
 * ¿Se puede asegurar que el servidor **no** hizo el cambio? Sólo con un 4xx suyo. Sin red, un 408, un 5xx (también el de un
 * borde) o un 200 que no se pudo leer dejan la duda: quizá se hizo y sólo se perdió la respuesta.
 */
const enDuda = (error: unknown): boolean => !(error instanceof ErrorApi) || error.estado < 400 || error.estado === 408 || error.estado >= 500;

function rechazo(error: unknown): Extract<ResultadoCambio, { ok: false }> {
  if (enDuda(error)) return { ok: false, motivo: 'sin_respuesta', reintentarEn: error instanceof ErrorApi ? error.reintentarEn : null };
  if (error instanceof ErrorApi && error.codigo === 'CARGOS_SIN_PAGAR') return { ok: false, motivo: 'cargos' };
  const clase = claseDeError(error);
  if (clase === 'limite') return { ok: false, motivo: 'limite' };
  const mesaNueva = detallesDeRechazo(error).mesaNumero;
  if (clase === 'llena' || clase === 'mesa_cerrando' || clase === 'llave_vencida' || clase === 'codigo_incorrecto' || clase === 'llave_necesaria') return { ok: false, motivo: clase, mesaNueva };
  // El QR de la mesa nueva se regeneró (404) o ella o su restaurante se dieron de baja (410) entre medias.
  if (clase === 'mesa_invalida' || clase === 'cerrada') return { ok: false, motivo: 'mesa_no_disponible', mesaNueva };
  return { ok: false, motivo: 'generico', mesaNueva };
}

export interface OpcionesCambio {
  servicio: ServicioEntrada;
  espejo: Espejo;
  /** La entrada que recibió el 409: se repite tal cual. Lleva las cifras o el secreto, así que vive sólo en memoria (AC-42.11). */
  entrada: () => DatosUnirse;
  /** El número de la mesa en la que estaba, del 409. */
  mesaDeAntes: () => number | null;
  /** El de la mesa nueva, si se escaneó su QR (el de una llave no lo dice): para cuando el servidor no lo repite. */
  mesaNueva?: () => number | null;
  alEntrar: (respuesta: EntrarRespuesta) => void;
  /** La rechazaron cuando ya no estaba en la mesa de antes, o ahora está en otra: lo explica la pantalla de siempre. */
  alCaminoNormal: (error: unknown) => void;
}

export interface Cambio {
  cambiarse: () => Promise<ResultadoCambio>;
  /** Tras `sin_respuesta`: lee en qué mesa quedó y, si ya no es la de antes, recoge la entrada con la misma clave. */
  comprobar: (signal?: AbortSignal) => Promise<ResultadoCambio>;
}

export function useCambio(opciones: OpcionesCambio): Cambio {
  const ultimas = useRef(opciones);
  ultimas.current = opciones;
  // Una clave por intento, que sólo se suelta con una respuesta definitiva: repetirlo tras una respuesta perdida devuelve la
  // misma entrada, sin gastar otro lugar de la llave ni volver a sacarlo de ningún lado.
  const [clave] = useState(crearClaveDeIntento);

  const enviar = useCallback(
    async (yaNoEstaAhi: boolean, signal?: AbortSignal): Promise<ResultadoCambio> => {
      const { servicio, entrada, alEntrar, alCaminoNormal } = ultimas.current;
      const datos: DatosUnirse = { ...entrada(), cambiarme: true };
      try {
        const respuesta = await servicio.unirse(datos, clave.para(JSON.stringify(datos)), signal);
        clave.soltar();
        alEntrar(respuesta);
        return { ok: true, noSubieron: respuesta.no_subieron ?? [] };
      } catch (error) {
        const r = rechazo(error);
        if (signal?.aborted || r.motivo === 'sin_respuesta') return r; // la clave se conserva: es el mismo intento
        if (r.motivo !== 'limite') clave.soltar();
        if (claseDeError(error) === 'ya_en_otra_mesa' || (yaNoEstaAhi && r.motivo !== 'limite')) {
          alCaminoNormal(error);
          return { ok: false, motivo: 'otra_pantalla' };
        }
        return 'mesaNueva' in r ? { ...r, mesaNueva: r.mesaNueva ?? ultimas.current.mesaNueva?.() ?? null } : r;
      }
    },
    [clave],
  );

  const cambiarse = useCallback(() => enviar(false), [enviar]);

  const comprobar = useCallback(
    async (signal?: AbortSignal): Promise<ResultadoCambio> => {
      const { servicio, espejo, mesaDeAntes } = ultimas.current;
      try {
        const r = await servicio.estado(null, signal);
        if (r.sinCambios) return { ok: false, motivo: 'sin_respuesta', reintentarEn: null };
        // La mesa de antes es la del espejo; sin él (almacenamiento bloqueado), la del número que dijo el 409.
        const deAntes = espejo.leer()?.sesion;
        if (deAntes !== undefined ? r.estado.id === deAntes : r.estado.mesa.numero === mesaDeAntes()) return { ok: false, motivo: 'sigue' };
      } catch (error) {
        const clase = claseDeError(error);
        // 401, 403 o 410: su lugar en la mesa de antes ya no está. Cualquier otra cosa no dice nada: se vuelve a preguntar.
        if (signal?.aborted || (clase !== 'credencial' && clase !== 'fuera_de_la_mesa' && clase !== 'cerrada')) {
          return { ok: false, motivo: 'sin_respuesta', reintentarEn: error instanceof ErrorApi ? error.reintentarEn : null };
        }
      }
      const r = await enviar(true, signal);
      return !r.ok && r.motivo === 'limite' ? { ok: false, motivo: 'sin_respuesta', reintentarEn: null } : r;
    },
    [enviar],
  );

  return { cambiarse, comprobar };
}
