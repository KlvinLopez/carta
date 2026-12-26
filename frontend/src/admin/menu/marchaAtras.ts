import { ErrorApi } from '../../compartido/http';
import type { Platillo } from './tipos';

/**
 * `nuevo` viene de un servidor que quizá ya no manda lo que no conoce: ahí vale lo que se vio. Que falte no quiere decir que ya no
 * haya nada por revisar.
 */
export function conLoVisto<T extends Pick<Platillo, 'no_lo_lleva' | 'que_lleva'>>(
  nuevo: T,
  visto: Pick<Platillo, 'no_lo_lleva' | 'que_lleva'> | undefined,
): T {
  return {
    ...nuevo,
    no_lo_lleva: nuevo.no_lo_lleva ?? visto?.no_lo_lleva,
    que_lleva: nuevo.que_lleva === undefined ? visto?.que_lleva : nuevo.que_lleva,
  };
}

/**
 * El servidor rechaza la clave entera y nada más: es de una versión anterior a la Spec 009 (`test_marcha_atras_no_lo_lleva.py` se
 * lo pregunta al código publicado). `body.no_lo_lleva.0.trozo` u otro error a la vez es otra cosa, y se dice.
 */
function soloNoConoceLasRespuestas(error: unknown): boolean {
  if (!(error instanceof ErrorApi) || error.estado !== 422) return false;
  const { errores } = error.detalles as { errores?: { campo?: unknown; tipo?: unknown }[] };
  if (!Array.isArray(errores) || errores.length !== 1) return false;
  return errores[0]!.campo === 'body.no_lo_lleva' && errores[0]!.tipo === 'extra_forbidden';
}

/**
 * El servidor es de una versión anterior y no conoce «¿Qué lleva?» (`test_marcha_atras_que_lleva.py`). A diferencia de las
 * respuestas, no se manda otra vez sin él: son palabras del dueño, y se le dice que ésas no quedaron.
 */
export const noConoceElRenglon = (e: { campo?: unknown; tipo?: unknown }): boolean =>
  e.campo === 'body.que_lleva' && e.tipo === 'extra_forbidden';

/**
 * Manda `datos`. Si hubo una marcha atrás con esta pestaña abierta y el servidor no conoce los «No lo lleva», los manda una
 * vez más sin ellos: se guarda todo lo demás, y al volver la versión nueva Menú los pregunta de nuevo.
 */
export async function mandarConRespuestas<D extends { no_lo_lleva?: unknown }, R>(datos: D, mandar: (datos: D) => Promise<R>): Promise<R> {
  try {
    return await mandar(datos);
  } catch (error) {
    if (datos.no_lo_lleva === undefined || !soloNoConoceLasRespuestas(error)) throw error;
    const sinRespuestas = { ...datos };
    delete sinRespuestas.no_lo_lleva;
    return mandar(sinRespuestas);
  }
}
