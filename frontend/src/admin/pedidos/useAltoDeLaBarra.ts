import { useEffect, useState } from 'react';

/**
 * Cuánto ocupa la navegación del panel cuando va abajo (en un teléfono), en `--pie-fijo` sobre el nodo que se le dé:
 * «Atender» fijo al pie (AC-13.7) queda encima de ella y no detrás. Se mide porque con la letra grande va en dos renglones.
 */
export function useAltoDeLaBarra(): (nodo: HTMLElement | null) => void {
  const [nodo, setNodo] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const barra = document.querySelector<HTMLElement>('nav[aria-label="Secciones del panel"]');
    if (!nodo || !barra || typeof ResizeObserver === 'undefined') return;
    const medir = () => {
      const r = barra.getBoundingClientRect();
      // En una computadora va de lado, a lo alto: no ocupa nada abajo.
      nodo.style.setProperty('--pie-fijo', r.width > r.height ? `${r.height}px` : '0px');
    };
    const vigia = new ResizeObserver(medir);
    vigia.observe(barra);
    medir();
    return () => vigia.disconnect();
  }, [nodo]);
  return setNodo;
}
