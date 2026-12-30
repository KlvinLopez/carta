import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

/**
 * Cuánto tarda en responder lo que acaba de aparecer, de moverse o de cambiar de efecto (AC-47.20): el segundo toque de un
 * doble toque guardaría algo que nadie leyó. El mismo [supuesto] de 600 ms que al validar un pago (T-4.31).
 */
export const ESPERA_TRAS_CAMBIO_MS = 600;

/**
 * Lo primero que ocupa sitio desde `desde`: a eso es a lo que la franja empuja. En Pedidos lo que la sigue es la envoltura
 * de «qué mesa llama», que no tiene caja (`display: contents`: mide siempre cero) y dentro lleva una pegada, que no se
 * corre; medidas ellas, nada parecía moverse nunca.
 */
function loQueOcupaSitio(desde: Element | null | undefined): Element | null {
  for (let el = desde; el; el = el.nextElementSibling) {
    const { display, position } = getComputedStyle(el);
    if (display === 'contents') {
      const dentro = loQueOcupaSitio(el.firstElementChild);
      if (dentro) return dentro;
    } else if (display !== 'none' && !/absolute|fixed|sticky/.test(position)) {
      return el;
    }
  }
  return null;
}

/**
 * Lo que está debajo de la franja no se mueve bajo el dedo cuando ella llega, cambia o se va (AC-49.19). `clave` dice qué
 * enseña. La usan la franja de los textos legales, la tarjeta de los avisos del personal y el aviso fijo de Pedidos: las tres
 * cambian solas, encima de algo que se iba a tocar. Para que cuente también cuando llega, `franja` ya tiene que estar en la
 * página, sin nada que decir y sin ocupar sitio: montarse no es cambiar.
 *
 * - Si la franja queda fuera de la vista, por arriba, se desplaza la página lo mismo y nada se mueve (Safari no lo hace
 *   solo; donde el navegador ya lo hizo, la diferencia es cero).
 * - Si está a la vista no se puede compensar sin esconderla: lo que se corrió no atiende un toque durante un momento.
 * - La franja misma tampoco, siempre que cambie lo que dice: el segundo toque de un doble toque aceptaría unos términos
 *   que nadie leyó. Ahí, quien toca seguido vuelve a contar desde cero.
 *
 * El clic del teclado o de un lector de pantalla llega con `detail` en 0 y no apunta a un lugar: no se frena.
 */
export function useSinMoverLoDeAbajo(franja: RefObject<HTMLElement>, clave: string): void {
  const hasta = useRef({ franja: 0, abajo: 0 });
  const pintada = useRef(clave);
  // Durante el render la página todavía es la de antes del cambio.
  const sigue = loQueOcupaSitio(franja.current?.nextElementSibling);
  const antes = sigue?.getBoundingClientRect().top;
  const inicio = franja.current?.getBoundingClientRect().top ?? 0;

  useLayoutEffect(() => {
    if (pintada.current === clave) return;
    pintada.current = clave;
    hasta.current.franja = performance.now() + ESPERA_TRAS_CAMBIO_MS;
    if (!sigue?.isConnected || antes === undefined) return;
    const corrido = () => sigue.getBoundingClientRect().top - antes;
    // Safari desplaza píxeles enteros y corta la fracción: redondeado, lo que falte es medio píxel y no casi uno.
    if (inicio < 0) window.scrollBy(0, Math.round(corrido()));
    if (Math.abs(corrido()) >= 1) hasta.current.abajo = performance.now() + ESPERA_TRAS_CAMBIO_MS;
  });

  const frenar = useCallback(
    (e: MouseEvent) => {
      const caja = franja.current;
      const donde = e.target as Element;
      if (e.detail === 0 || !caja || !caja.closest('main')?.contains(donde)) return;
      const ahora = performance.now();
      const dentro = caja.contains(donde);
      const abajo = !dentro && Boolean(caja.compareDocumentPosition(donde) & Node.DOCUMENT_POSITION_FOLLOWING);
      if (dentro ? ahora >= hasta.current.franja : !abajo || ahora >= hasta.current.abajo) return;
      if (dentro) hasta.current.franja = ahora + ESPERA_TRAS_CAMBIO_MS;
      e.preventDefault();
      e.stopPropagation();
    },
    [franja],
  );
  // En la captura del documento: antes que cualquier botón o enlace de la página.
  useEffect(() => {
    document.addEventListener('click', frenar, true);
    return () => document.removeEventListener('click', frenar, true);
  }, [frenar]);
}
