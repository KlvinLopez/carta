import { ErrorApi } from '../../compartido/http';
import { esTransitorio } from './errores';
import type { EntrarRespuesta, ServicioEntrada } from './servicio';

export type DondeEstoy =
  /** En la mesa cuyo QR escaneó: el cambio sí se hizo. */
  | { donde: 'esta'; respuesta: EntrarRespuesta }
  /** En la mesa de su pase, que es otra. */
  | { donde: 'otra'; sesion: string }
  /** Su pase ya no lo lleva a ninguna: se cambió y no se sabe a cuál, o la suya se cerró. */
  | { donde: 'ninguna' }
  | { donde: 'sin_respuesta' };

/**
 * «Ver mi mesa» cuando no se supo si el cambio se hizo (AC-34.6). Sólo lee: no cambia a nadie de mesa. Si se hizo y la respuesta
 * se perdió, el pase que tiene el teléfono es el de antes; el servidor lo sigue hasta la mesa nueva en `ver` y `entrar`, que
 * piden el código de esa mesa, y no en `GET /p/sesion`, que da 403. Por eso se pregunta primero con el código y luego con el pase.
 */
export async function dondeEstoy(servicio: ServicioEntrada, codigo: string | null): Promise<DondeEstoy> {
  const definitivo = (error: unknown) => error instanceof ErrorApi && error.estado >= 400 && !esTransitorio(error);
  if (codigo !== null) {
    try {
      if ((await servicio.ver(codigo)).soy_comensal) return { donde: 'esta', respuesta: await servicio.entrar(codigo) };
    } catch (error) {
      if (!definitivo(error)) return { donde: 'sin_respuesta' }; // y con un no, queda preguntar con el pase
    }
  }
  try {
    const r = await servicio.estado(null);
    return r.sinCambios ? { donde: 'sin_respuesta' } : { donde: 'otra', sesion: r.estado.id };
  } catch (error) {
    return { donde: definitivo(error) ? 'ninguna' : 'sin_respuesta' };
  }
}
