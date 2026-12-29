import { useCallback, useLayoutEffect, useRef } from 'react';

import { ESPERA_TRAS_CAMBIO_MS } from './useToquePegado';

/** Algo que ocupa lugar en la pantalla, de arriba abajo: un aviso, el título de una categoría, la fila de un platillo. */
export interface Bloque {
  clave: string;
  /** El platillo, si es una fila. */
  fila?: string;
  /** Lo que cambia su alto **por debajo** de sus controles: la nota de una fila, lo que dice un aviso. */
  alto?: string;
}

/**
 * Lo que se pinta arriba de una fila sale y se va **solo**, segundos después del toque (T-4.125): un aviso, otro platillo que se dio de
 * baja, la lista de alérgenos que se encoge. El dedo que iba a un interruptor caería en el de otro platillo, y lo agotaría en público.
 *
 * `seMovio(id)` dice si esa fila cambió de lugar hace menos de `ESPERA_TRAS_CAMBIO_MS`: se comparan los bloques de antes y los de ahora,
 * y cuentan las filas desde el primero distinto. Cada fila guarda su hora, así que un segundo aviso no borra lo que movió el primero. La
 * que no cambió de lugar en la lista acepta otro toque de inmediato, también si lo que cambió es su propia nota (AC-47.21).
 *
 * `hecho`: lo que la persona hizo a propósito para que cambie la lista (buscar, abrir una categoría, mover un platillo). Eso no es que se
 * mueva sola, y no hace esperar a nadie.
 */
export function useFilasMovidas(bloques: Bloque[], hecho: string): { seMovio: (id: string) => boolean; seMovieronTodas: () => void } {
  const antes = useRef({ bloques, hecho });
  const horas = useRef(new Map<string, number>());
  const todas = useRef(-Infinity);
  useLayoutEffect(() => {
    const previo = antes.current;
    antes.current = { bloques, hecho };
    if (previo.bloques === bloques || previo.hecho !== hecho) return;
    const primero = bloques.findIndex((x, i) => x.clave !== previo.bloques[i]?.clave || x.alto !== previo.bloques[i]?.alto);
    if (primero < 0) return; // sólo se fue algo de hasta abajo
    const suyo = bloques[primero]!.clave === previo.bloques[primero]?.clave;
    const ahora = performance.now();
    for (const { fila } of bloques.slice(suyo ? primero + 1 : primero)) if (fila) horas.current.set(fila, ahora);
  }, [bloques, hecho]);
  return {
    seMovio: useCallback((id: string) => performance.now() - Math.max(todas.current, horas.current.get(id) ?? -Infinity) < ESPERA_TRAS_CAMBIO_MS, []),
    seMovieronTodas: useCallback(() => void (todas.current = performance.now()), []),
  };
}
