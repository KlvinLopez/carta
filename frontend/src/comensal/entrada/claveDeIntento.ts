/** `Idempotency-Key` de un intento: `randomUUID`, o 128 bits de `getRandomValues` (nunca `Math.random`). */
export const nuevaClave = (): string => {
  const c = globalThis.crypto;
  if (typeof c.randomUUID === 'function') return c.randomUUID();
  const bytes = c.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
};

/**
 * La clave de idempotencia de unirse (I1 de T-4.22): **una por intento**. Se conserva sólo mientras el intento es el mismo
 * (la misma huella: mismas cifras o misma llave y lo mismo armado) y después de un fallo transitorio (sin red, 5xx, 408, 429),
 * que es cuando repetirlo debe devolver la misma entrada sin gastar otro lugar de la llave. Con otras cifras, otra llave, otra
 * orden o tras una respuesta definitiva, el intento es otro y la clave es nueva. Todo vive en memoria: ni la huella (que lleva
 * las cifras o la llave) ni la clave se guardan en el teléfono (AC-42.11).
 */
export function crearClaveDeIntento() {
  let actual: { huella: string; clave: string } | null = null;
  return {
    /** La clave de este intento: la anterior si es el mismo intento repetido, si no una nueva. */
    para(huella: string): string {
      if (actual?.huella !== huella) actual = { huella, clave: nuevaClave() };
      return actual.clave;
    },
    /** El intento terminó (bien o con una respuesta definitiva): el siguiente es otro. */
    soltar() {
      actual = null;
    },
  };
}
