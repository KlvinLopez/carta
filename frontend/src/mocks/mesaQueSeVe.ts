import type { ComoSale } from '../comensal/entrada/servicio';
import { errorSimulado } from './servicioEntradaSimulado';

/** Una escritura que le llegó al servidor simulado, con la mesa que se veía al tocar (`X-Carta-Sesion`), si la dijo. */
export interface Salida {
  metodo: string;
  sesion: string | undefined;
}

/**
 * Lo que hace `seguridad.invitado_de_la_mesa` (AC-34.7) antes de la ruta: compara la sesión que se veía con la del pase, sin
 * mirar la clave ni la orden. Sin la cabecera, o con `delPase` en `null` (una API de antes, que no la conoce), pasa como siempre.
 */
export function comoCompara<S extends object>(servicio: S, escrituras: Partial<Record<keyof S, number>>, delPase: () => string | null, salidas: Salida[]): void {
  for (const [metodo, lugar] of Object.entries(escrituras) as [keyof S & string, number][]) {
    const escribir = servicio[metodo] as (...argumentos: unknown[]) => Promise<unknown>;
    const comparada = async (...argumentos: unknown[]) => {
      const { sesion } = (argumentos[lugar] ?? {}) as ComoSale;
      salidas.push({ metodo, sesion });
      const suya = delPase();
      if (sesion !== undefined && suya !== null && sesion !== suya) throw errorSimulado(409, 'SESION_NO_VIGENTE', 'Esta mesa ya cambió; vuelve a abrirla para ver la actual.');
      return escribir(...argumentos);
    };
    Object.assign(servicio, { [metodo]: comparada });
  }
}
