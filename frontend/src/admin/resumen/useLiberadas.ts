import { useCallback } from 'react';

import type { Liberadas, ServicioResumen } from './servicio';
import { useLectura } from './useLectura';

const esDia = (dia: unknown) => Number.isFinite(Date.parse(`${dia}T00:00:00Z`));

const sonLiberadas = (l: Liberadas) =>
  esDia(l?.hoy) &&
  Array.isArray(l.mesas) &&
  l.mesas.every((m) => Number.isFinite(m?.mesa) && Number.isFinite(m?.sin_pagar_centavos) && esDia(m?.dia));

/** Las mesas liberadas sin cobrar (AC-29.18). Es sólo del dueño: a otro operador le sale `ausente` (404). */
export function useLiberadas(servicio: ServicioResumen, rid: string) {
  const leer = useCallback((signal: AbortSignal) => servicio.leerLiberadas(rid, signal), [servicio, rid]);
  return useLectura(leer, sonLiberadas);
}
