import { useEffect, useRef, type FocusEvent } from 'react';

/**
 * Un botón que se apaga mientras algo va en camino pierde el foco, y quien usa teclado o lector se queda al principio de la
 * página. Se recuerda cuál lo tenía y al encenderse se le devuelve, si nadie lo ha tomado. Lo que devuelve va en el botón.
 */
export function useFocoQueVuelve(apagado: boolean) {
  const suyo = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const boton = suyo.current;
    if (!apagado && boton?.isConnected && !boton.disabled && document.activeElement === document.body) boton.focus({ preventScroll: true });
  }, [apagado]);
  return {
    onFocus: (e: FocusEvent<HTMLButtonElement>) => void (suyo.current = e.currentTarget),
    // El navegador quita el foco al apagarlo: ése no cuenta como que la persona se fue.
    onBlur: (e: FocusEvent<HTMLButtonElement>) => void (e.currentTarget.disabled || (suyo.current = null)),
  };
}
