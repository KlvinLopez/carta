import { useCallback, useLayoutEffect, useRef } from 'react';

import { ESPERA_TRAS_CAMBIO_MS } from '../../compartido/useSinMoverLoDeAbajo';

export { ESPERA_TRAS_CAMBIO_MS };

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
