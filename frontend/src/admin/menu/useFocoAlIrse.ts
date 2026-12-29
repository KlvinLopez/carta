import { useLayoutEffect, useRef } from 'react';

/**
 * Al irse el botón que se tocó, el foco cae en `<body>`: el teclado y el lector de pantalla vuelven al principio de la página. Lo lleva a
 * `destino`. Lo que devuelve va en lo que envuelve a esos botones.
 */
export function useFocoAlIrse(destino: () => HTMLElement | null | undefined) {
  const dentro = useRef(false);
  useLayoutEffect(() => {
    if (!dentro.current || document.activeElement !== document.body) return;
    dentro.current = false;
    destino()?.focus({ preventScroll: true });
  });
  return {
    onFocus: () => void (dentro.current = true),
    onBlur: () => void (dentro.current = false),
  };
}
