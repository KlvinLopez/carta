import { useCallback } from 'react';

import type { Cuentas, Resumen, ServicioResumen } from './servicio';
import { useLectura } from './useLectura';

const sonCuentas = (c: Cuentas | undefined) =>
  [c?.mesas, c?.comensales, c?.comandas, Date.parse(`${c?.desde}T00:00:00Z`)].every(Number.isFinite);

const esResumen = (r: Resumen) => sonCuentas(r?.hoy) && sonCuentas(r?.semana);

/** Las cuentas de hoy y de la semana (`ausente` si el servidor no las tiene, p. ej. tras volver a la versión anterior). */
export function useResumen(servicio: ServicioResumen, rid: string) {
  const leer = useCallback((signal: AbortSignal) => servicio.leer(rid, signal), [servicio, rid]);
  return useLectura(leer, esResumen);
}
