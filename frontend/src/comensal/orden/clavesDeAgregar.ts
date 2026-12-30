import { ErrorApi } from '../../compartido/http';
import { nuevaClave } from '../entrada/claveDeIntento';
import { esTransitorio } from '../entrada/errores';
import { notaParaEnviar } from './nota';
import type { MiOrden } from './servicioOrden';

/** Un toque en «Agregar a mi orden»: qué pidió y su `Idempotency-Key`. */
export interface IntentoDeAgregar {
  huella: string;
  clave: string;
}

const huellaDe = (platilloId: string, cantidad: number, notas?: string | null) => JSON.stringify([platilloId, cantidad, notaParaEnviar(notas ?? '')]);

/**
 * Un 4xx dice que no se agregó, salvo los transitorios y el 401, que llega antes de que el servidor mire la clave. Todo lo
 * demás deja la duda: sin red, un 5xx, y también un 201 cuyo cuerpo no llegó entero.
 */
const dijoQueNo = (error: unknown) => error instanceof ErrorApi && error.estado >= 400 && error.estado !== 401 && !esTransitorio(error);

/**
 * Con qué clave sale cada «Agregar a mi orden» (T-4.140). Cada toque es otro platillo y lleva la suya: dos iguales a propósito
 * son dos, también si el primero sigue en camino. Sólo cuando uno terminó **sin saber si quedó**, volver a pedir lo mismo (el
 * mismo platillo, la misma cantidad y la misma nota) es el mismo intento y repite su clave.
 *
 * **Lo que la persona ve en su orden manda.** En cuanto el servidor enseña un platillo así, se acaban **todas** las dudas de ese
 * platillo: no se sabe cuál de ellas es, y después de verlo otro toque es otro. También se acaban si esa orden deja de ser la
 * que se arma. Límite: si una de esas peticiones llegara al servidor después de verse el platillo, quedaría uno de más; se ve
 * en la orden y se quita. Sólo en memoria.
 */
export function crearClavesDeAgregar() {
  let enDuda: IntentoDeAgregar[] = [];
  let ordenId: string | null = null;
  /** Los ítems que el servidor ya enseñó: cada platillo que se agrega trae un id nuevo. */
  const vistos = new Set<string>();
  return {
    para(platilloId: string, cantidad: number, notas?: string | null): IntentoDeAgregar {
      const huella = huellaDe(platilloId, cantidad, notas);
      const mismo = enDuda.find((i) => i.huella === huella);
      if (!mismo) return { huella, clave: nuevaClave() };
      enDuda = enDuda.filter((i) => i !== mismo); // vuelve a salir: otro toque, mientras tanto, es otro platillo
      return mismo;
    },
    fallo(intento: IntentoDeAgregar, error: unknown) {
      if (!dijoQueNo(error)) enDuda.push(intento);
    },
    /** Mi orden según el servidor, en la respuesta de cualquier acción o por el canal. */
    ver(orden: MiOrden | null) {
      if (ordenId !== null && orden?.id !== ordenId) enDuda = [];
      ordenId = orden?.id ?? null;
      for (const i of orden?.items ?? []) {
        if (vistos.has(i.id)) continue;
        vistos.add(i.id);
        const huella = huellaDe(i.platillo_id, i.cantidad, i.notas);
        enDuda = enDuda.filter((d) => d.huella !== huella);
      }
    },
  };
}
