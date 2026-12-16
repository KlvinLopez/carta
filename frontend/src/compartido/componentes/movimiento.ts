import { useEffect, useState, type MutableRefObject } from 'react';

/** ¿La persona pidió menos movimiento? Sin `matchMedia` (jsdom, navegadores viejos) se asume que no. */
export function prefiereMenosMovimiento(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Cuenta cuántas veces cambió `valor` desde que el componente se montó (0 mientras no haya cambiado). La animación que
 * se engancha a ese número (`key`) corre sólo con un cambio real: nunca al pintar por primera vez, ni al reabrir una hoja.
 * Un componente que se desmonta y vuelve (la barra «Mi orden» no existe mientras se ve un platillo) pasa una `memoria`
 * que vive más arriba: al volver, compara con lo último que mostró en vez de empezar de cero.
 */
export function useCambios(valor: unknown, memoria?: MutableRefObject<unknown>): number {
  const [previo, setPrevio] = useState(() => (memoria && memoria.current !== undefined ? memoria.current : valor));
  const [cambios, setCambios] = useState(0);
  useEffect(() => {
    if (memoria) memoria.current = valor;
  });
  if (!Object.is(valor, previo)) {
    setPrevio(valor);
    setCambios(cambios + 1);
  }
  return cambios;
}
