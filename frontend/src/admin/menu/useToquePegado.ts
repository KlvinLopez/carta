import { useCallback, useLayoutEffect, useRef } from 'react';

/**
 * Cuánto tarda en responder un botón que acaba de aparecer, de moverse o de cambiar de efecto (AC-47.20): el segundo toque
 * de un doble toque guardaría algo que nadie leyó. El mismo [supuesto] de 600 ms que al validar un pago (T-4.31).
 */
export const ESPERA_TRAS_CAMBIO_MS = 600;

/**
 * Devuelve una función que dice si este toque viene pegado a un cambio de `clave`; quien toca seguido vuelve a contar desde
 * cero. Al montarse no cuenta como cambio.
 */
export function useToquePegado(clave: string): () => boolean {
  const cambio = useRef({ clave, hora: -Infinity });
  useLayoutEffect(() => {
    if (cambio.current.clave !== clave) cambio.current = { clave, hora: performance.now() };
  }, [clave]);
  return useCallback(() => {
    const ahora = performance.now();
    if (ahora - cambio.current.hora >= ESPERA_TRAS_CAMBIO_MS) return false;
    cambio.current.hora = ahora;
    return true;
  }, []);
}
