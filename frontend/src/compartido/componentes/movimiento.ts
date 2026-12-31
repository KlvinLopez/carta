import { useEffect, useRef, useState, type MouseEvent, type MutableRefObject } from 'react';

/** ¿La persona pidió menos movimiento? Sin `matchMedia` (jsdom, navegadores viejos) se asume que no. */
export function prefiereMenosMovimiento(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Cuenta cuántas veces cambió `valor` desde que el componente se montó (0 mientras no haya cambiado). La animación que
 * se engancha a ese número (`key`) corre sólo con un cambio real: nunca al pintar por primera vez, ni al reabrir una hoja.
 * Un componente que se desmonta y vuelve (la barra «Mi orden» no existe mientras se ve un platillo) pasa una `memoria`
 * que vive más arriba: al volver, compara con lo último que mostró en vez de empezar de cero.
 * `undefined` quiere decir «todavía sin datos» (una carga asíncrona): pasar de ahí al primer dato no es un cambio.
 */
export function useCambios(valor: unknown, memoria?: MutableRefObject<unknown>): number {
  const [previo, setPrevio] = useState(() => (memoria && memoria.current !== undefined ? memoria.current : valor));
  const [cambios, setCambios] = useState(0);
  useEffect(() => {
    if (memoria) memoria.current = valor;
  });
  if (!Object.is(valor, previo)) {
    setPrevio(valor);
    if (previo !== undefined) setCambios(cambios + 1);
  }
  return cambios;
}

/**
 * Cuánto ignora un botón los toques justo después de que su acción cambió (T-4.11, ronda de revisión). Un botón que
 * pasa de «Confirmar» a «Deshacer» o de «Atender» a «Servida» queda en el mismo sitio: el segundo toque de un doble
 * toque, o uno que ya venía en camino, ejecutaría la acción contraria.
 * [supuesto] 400 ms: un doble toque físico llega en 100–300 ms y una persona que ve el rótulo nuevo y decide tarda más.
 * **Dato por conseguir:** medir los intervalos entre toques del piloto (T-4.7) y ajustar.
 */
export const ENFRIAMIENTO_TRAS_CAMBIO_MS = 400;

/**
 * Devuelve una función `enfriando()`: verdadera durante `ms` después de que `clave` cambió (por una respuesta o por un
 * aviso del canal; nunca al montarse). El botón no se ve deshabilitado: su `onClick` sólo sale temprano.
 */
export function useEnfriamientoTrasCambio(clave: unknown, ms: number = ENFRIAMIENTO_TRAS_CAMBIO_MS): () => boolean {
  const previa = useRef(clave);
  const hasta = useRef(0);
  if (!Object.is(previa.current, clave)) {
    // `undefined` = aún sin datos (la orden que carga): el primer dato no es un cambio de acción.
    if (previa.current !== undefined) hasta.current = Date.now() + ms;
    previa.current = clave;
  }
  // El reloj del teléfono puede moverse: nunca se frena más de un plazo.
  return () => {
    const falta = hasta.current - Date.now();
    return falta > 0 && falta <= ms;
  };
}

/**
 * Para `onClickCapture`: mientras `frenar()`, un toque dentro no hace nada. Con el teclado `detail` es 0 y sí pasa: quien
 * navega así no apunta a un sitio de la pantalla.
 */
export const frenarToques = (frenar: () => boolean) => (e: MouseEvent) => {
  if (e.detail === 0 || !frenar()) return;
  e.preventDefault();
  e.stopPropagation();
};
