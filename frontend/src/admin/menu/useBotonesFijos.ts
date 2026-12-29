import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';

/** Hasta cuándo sirve lo medido: el toque de un teléfono sale del campo después de levantar el dedo. */
const ANCLA_MS = 1000;

/** Lo que desplaza estos botones: la hoja que los contiene o, sin ella, la página. */
function cajaQueSeDesplaza(botones: HTMLElement): Element | null {
  for (let caja = botones.parentElement; caja; caja = caja.parentElement) {
    if (caja.scrollHeight > caja.clientHeight && getComputedStyle(caja).overflowY === 'auto') return caja;
  }
  return document.scrollingElement;
}

/**
 * Los avisos entran encima de «Guardar» o «Continuar»: se desplaza la hoja lo mismo y el botón no se va de debajo del dedo.
 * `fijar` va al empezar a tocar; `cambios` es lo que puede moverlos. La caja que los contiene lleva `overflow-anchor: none`:
 * si el navegador también compensara, se movería el doble.
 */
export function useBotonesFijos(cambios: unknown[]): {
  refBotones: RefObject<HTMLDivElement>;
  fijar: () => void;
  /** Se están tocando con el dedo o el ratón, no con el teclado. */
  tocados: () => boolean;
} {
  const refBotones = useRef<HTMLDivElement>(null);
  const ancla = useRef<{ arriba: number; hasta: number } | null>(null);
  const tocados = useCallback(() => ancla.current !== null && performance.now() <= ancla.current.hasta, []);
  const fijar = useCallback(() => {
    if (refBotones.current) ancla.current = { arriba: refBotones.current.getBoundingClientRect().top, hasta: performance.now() + ANCLA_MS };
  }, []);
  useLayoutEffect(() => {
    if (!refBotones.current || !tocados()) return;
    const movido = refBotones.current.getBoundingClientRect().top - ancla.current!.arriba;
    const caja = movido === 0 ? null : cajaQueSeDesplaza(refBotones.current);
    if (caja) caja.scrollTop += movido;
  }, cambios);
  return { refBotones, fijar, tocados };
}
