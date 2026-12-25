import { ErrorApi } from '../compartido/http';
import type { ServicioOp } from './servicio';

/** El rechazo único de toda ruta de `/op` sin aparato autorizado (ADR-019 punto 1). No es el 401 de la sesión de la persona. */
export const CODIGO_APARATO_NO_AUTORIZADO = 'APARATO_NO_AUTORIZADO';
/** Motivo con el que la línea `/op/eventos` termina cuando el aparato dejó de valer (AC-41.5). */
export const MOTIVO_FIN_APARATO = 'aparato_no_autorizado';

export const esRechazoDeAparato = (error: unknown): boolean =>
  error instanceof ErrorApi && error.estado === 403 && error.codigo === CODIGO_APARATO_NO_AUTORIZADO;

/** Rango sensato de `consulta_cada_s`: fuera de él (o no numérico) se usa 5 s, como la espera de la mesa por limpiar. */
export function consultaCadaMs(segundos: unknown): number {
  return typeof segundos === 'number' && Number.isFinite(segundos) && segundos >= 2 && segundos <= 60 ? segundos * 1000 : 5000;
}

/**
 * Envuelve el servicio del personal: **cualquier** llamada que el servidor rechace con 403 `APARATO_NO_AUTORIZADO`
 * (lista de nombres, PIN, mesas, detalle, turno, acciones) avisa una vez a `alRechazar` con la generación en que
 * salió, y el error sigue su camino. Quien recibe el aviso ignora las generaciones viejas: una respuesta que salió
 * antes de volver a autorizar el aparato no lo vuelve a tumbar. `abrirLinea` no es una promesa: su `fin` lo trata
 * `usePiso`. Los métodos se buscan en el servicio al llamar, no al envolver. `alServir` avisa de cada respuesta buena: el
 * servidor reconoció al aparato.
 */
export function conAparato(
  servicio: ServicioOp,
  generacion: () => number,
  alRechazar: (generacion: number) => void,
  alServir: () => void = () => {},
): ServicioOp {
  const envuelto = { ...servicio } as unknown as Record<string, unknown>;
  for (const clave of Object.keys(servicio)) {
    if (clave === 'abrirLinea') continue;
    envuelto[clave] = async (...argumentos: unknown[]) => {
      const g = generacion();
      try {
        const respuesta = await (servicio as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[clave]!(...argumentos);
        alServir();
        return respuesta;
      } catch (error) {
        if (esRechazoDeAparato(error)) alRechazar(g);
        throw error;
      }
    };
  }
  envuelto.abrirLinea = () => servicio.abrirLinea();
  return envuelto as unknown as ServicioOp;
}
