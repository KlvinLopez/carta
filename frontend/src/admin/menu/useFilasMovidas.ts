import { useCallback, useLayoutEffect, useRef } from 'react';

import { ESPERA_TRAS_CAMBIO_MS } from './useToquePegado';

/** Un aviso que ocupa lugar en la pantalla. */
export interface AvisoALaVista {
  clave: string;
  /** El platillo en cuya fila va. `null`: arriba de la lista. */
  fila: string | null;
  /** Esa fila acaba de volver a la lista, donde había otra: «Activo» no quedó. */
  volvio?: boolean;
}

const filaDe = (id: string) =>
  [...document.querySelectorAll<HTMLElement>('[data-fila]')].find((fila) => fila.dataset.id === id);

/**
 * Los avisos de la lista salen y se van **solos**, segundos después del toque, y mueven las filas de abajo (T-4.125): el dedo que iba a
 * un interruptor caería en el de otro platillo, y lo agotaría en público. Devuelve una función que dice si esa fila se acaba de mover
 * (`ESPERA_TRAS_CAMBIO_MS`). La que lleva el aviso no se mueve: su interruptor acepta otro toque de inmediato (AC-47.21).
 */
export function useFilasMovidas(avisos: AvisoALaVista[]): (id: string) => boolean {
  const vistos = useRef(avisos);
  const cambio = useRef<{ hora: number; aviso: AvisoALaVista | null }>({ hora: -Infinity, aviso: null });
  useLayoutEffect(() => {
    const faltan = (en: AvisoALaVista[], de: AvisoALaVista[]) => de.filter((x) => en.every((y) => y.clave !== x.clave));
    const salieron = faltan(vistos.current, avisos);
    const seFueron = faltan(avisos, vistos.current).map((x) => ({ ...x, volvio: false }));
    vistos.current = avisos;
    const cambiaron = [...salieron, ...seFueron];
    // Con varios a la vez, o si su fila ya no está, cuentan todas.
    if (cambiaron.length > 0) cambio.current = { hora: performance.now(), aviso: cambiaron.length === 1 ? cambiaron[0]! : null };
  });
  return useCallback((id: string) => {
    const { hora, aviso } = cambio.current;
    if (performance.now() - hora >= ESPERA_TRAS_CAMBIO_MS) return false;
    const [suya, tocada] = [aviso?.fila ? filaDe(aviso.fila) : undefined, filaDe(id)];
    if (!suya || !tocada) return true;
    if (suya === tocada) return aviso?.volvio === true;
    return Boolean(suya.compareDocumentPosition(tocada) & Node.DOCUMENT_POSITION_FOLLOWING);
  }, []);
}
