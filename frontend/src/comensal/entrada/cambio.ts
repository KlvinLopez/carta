import { useCallback, useRef, useState } from 'react';

import { ErrorApi } from '../../compartido/http';
import { crearClaveDeIntento } from './claveDeIntento';
import { claseDeError, detallesDeRechazo } from './errores';
import type { DatosUnirse, EntrarRespuesta, ServicioEntrada } from './servicio';

/**
 * «Cambiarme a esta mesa» en un solo paso (AC-34.6, T-4.45): **una** llamada, la misma entrada que recibió el 409
 * `YA_EN_OTRA_MESA` con `cambiarme`. El servidor sale de una mesa y entra a la otra a la vez, o no hace nada. Lo usan el QR de
 * la mesa (`useEntrada`) y el QR de la llave (`PantallaLlave`).
 *
 * **Si no llega la respuesta se repite el mismo intento**, con la misma `Idempotency-Key`, hasta que el servidor conteste: entró
 * (y recoge la misma entrada, sin gastar otro lugar) o por qué no. No se lee en qué mesa está para deducirlo: el cambio puede
 * confirmar justo después de esa lectura.
 */

/** Por qué no lo aceptaron: una respuesta definitiva, así que nada cambió y sigue en su mesa. */
export type MotivoDeRechazo = 'llena' | 'mesa_cerrando' | 'llave_vencida' | 'codigo_incorrecto' | 'llave_necesaria' | 'mesa_no_disponible' | 'generico';

export type ResultadoCambio =
  /** Ya está en la mesa nueva; `noSubieron` son los platillos armados que no entraron a su orden. */
  | { ok: true; noSubieron: string[] }
  | { ok: false; motivo: MotivoDeRechazo; mesaNueva: number | null }
  /** Algo le impide salir de la mesa de antes (consumo por pagar o platillos por servir). */
  | { ok: false; motivo: 'cargos' }
  /** 429: esta petición no llegó a intentarse. Lo que haya pasado con una anterior sin respuesta sigue sin saberse. */
  | { ok: false; motivo: 'limite'; reintentarEn: number | null }
  /** No hay respuesta, o no se puede leer: pudo hacerse o no. No se afirma nada: se repite el mismo intento. */
  | { ok: false; motivo: 'sin_respuesta'; reintentarEn: number | null }
  /** Quien llama ya puso otra pantalla: aquí no hay nada que decir. */
  | { ok: false; motivo: 'otra_pantalla' };

/**
 * ¿Se puede asegurar que el servidor **no** hizo el cambio? Sólo con un 4xx suyo. Sin red, un 408, un 5xx (también el de un
 * borde) o un 200 que no se pudo leer dejan la duda: quizá se hizo y sólo se perdió la respuesta.
 */
const enDuda = (error: unknown): boolean => !(error instanceof ErrorApi) || error.estado < 400 || error.estado === 408 || error.estado >= 500;

function rechazo(error: unknown): Extract<ResultadoCambio, { ok: false }> {
  const reintentarEn = error instanceof ErrorApi ? error.reintentarEn : null;
  if (enDuda(error)) return { ok: false, motivo: 'sin_respuesta', reintentarEn };
  if (error instanceof ErrorApi && error.codigo === 'CARGOS_SIN_PAGAR') return { ok: false, motivo: 'cargos' };
  const clase = claseDeError(error);
  if (clase === 'limite') return { ok: false, motivo: 'limite', reintentarEn };
  const mesaNueva = detallesDeRechazo(error).mesaNumero;
  if (clase === 'llena' || clase === 'mesa_cerrando' || clase === 'llave_vencida' || clase === 'codigo_incorrecto' || clase === 'llave_necesaria') return { ok: false, motivo: clase, mesaNueva };
  // El QR de la mesa nueva se regeneró (404) o ella o su restaurante se dieron de baja (410) entre medias.
  if (clase === 'mesa_invalida' || clase === 'cerrada') return { ok: false, motivo: 'mesa_no_disponible', mesaNueva };
  return { ok: false, motivo: 'generico', mesaNueva };
}

export interface OpcionesCambio {
  servicio: ServicioEntrada;
  /** La entrada que recibió el 409: se repite tal cual. Lleva las cifras o el secreto, así que vive sólo en memoria (AC-42.11). */
  entrada: () => DatosUnirse;
  /** El número de la mesa nueva, si se escaneó su QR (el de una llave no lo dice): para cuando el servidor no lo repite. */
  mesaNueva?: () => number | null;
  alEntrar: (respuesta: EntrarRespuesta) => void;
  /** La rechazaron cuando ya no estaba en la mesa de antes, o ahora está en otra: lo explica la pantalla de siempre. */
  alCaminoNormal: (error: unknown) => void;
}

export interface Cambio {
  /** El cambio; llamarlo otra vez tras `sin_respuesta` repite el mismo intento. */
  cambiarse: (signal?: AbortSignal) => Promise<ResultadoCambio>;
}

export function useCambio(opciones: OpcionesCambio): Cambio {
  const ultimas = useRef(opciones);
  ultimas.current = opciones;
  // Una clave por intento, que sólo se suelta con una respuesta definitiva: repetirlo tras una respuesta perdida devuelve la
  // misma entrada, sin gastar otro lugar de la llave ni volver a sacarlo de ningún lado.
  const [clave] = useState(crearClaveDeIntento);

  const cambiarse = useCallback(
    async (signal?: AbortSignal): Promise<ResultadoCambio> => {
      const { servicio, entrada, alEntrar, alCaminoNormal } = ultimas.current;
      const datos: DatosUnirse = { ...entrada(), cambiarme: true };
      try {
        const respuesta = await servicio.unirse(datos, clave.para(JSON.stringify(datos)), signal);
        clave.soltar();
        alEntrar(respuesta);
        return { ok: true, noSubieron: respuesta.no_subieron ?? [] };
      } catch (error) {
        const r = rechazo(error);
        if (signal?.aborted || r.motivo === 'sin_respuesta' || r.motivo === 'limite') return r; // la clave se conserva: es el mismo intento
        clave.soltar();
        // El servidor sólo dice qué mesa no lo aceptó a quien viene de otra: sin el número, ya no estaba en la suya (se cerró o
        // validaron su pago) y «sigues en la mesa 7» sería falso.
        const yaEstabaLibre = (r.motivo === 'llena' || r.motivo === 'mesa_cerrando') && r.mesaNueva === null;
        if (yaEstabaLibre || claseDeError(error) === 'ya_en_otra_mesa') {
          alCaminoNormal(error);
          return { ok: false, motivo: 'otra_pantalla' };
        }
        return 'mesaNueva' in r ? { ...r, mesaNueva: r.mesaNueva ?? ultimas.current.mesaNueva?.() ?? null } : r;
      }
    },
    [clave],
  );

  return { cambiarse };
}
