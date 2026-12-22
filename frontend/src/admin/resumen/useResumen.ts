import { useCallback, useEffect, useRef, useState } from 'react';

import { fueAbortado, mensajeDe } from '../gestion/mensajes';
import type { Cuentas, Resumen, ServicioResumen } from './servicio';

const ERROR = 'No pudimos cargar las cuentas de hoy.';

export type EstadoResumen = { tipo: 'cargando' } | { tipo: 'error'; mensaje: string } | { tipo: 'listo'; resumen: Resumen };

const sonCuentas = (c: Cuentas | undefined) => [c?.mesas, c?.comensales, c?.comandas].every((n) => typeof n === 'number');

/**
 * Las cuentas se leen al entrar y al volver a la pestaña; **sin sondeo** (T-4.6). Si la lectura falla se dice,
 * y las de antes no se quedan: un «Hoy» viejo pasaría por el de hoy. Una respuesta sin las cuentas es un fallo
 * de carga: la tarjeta va encima del menú y no puede llevárselo.
 */
export function useResumen(servicio: ServicioResumen, rid: string) {
  const [estado, setEstado] = useState<EstadoResumen>({ tipo: 'cargando' });
  const enVuelo = useRef<AbortController | null>(null);

  const leer = useCallback(() => {
    enVuelo.current?.abort();
    const control = new AbortController();
    enVuelo.current = control;
    servicio
      .leer(rid, control.signal)
      .then((resumen) => {
        if (control.signal.aborted) return;
        const valido = sonCuentas(resumen?.hoy) && sonCuentas(resumen?.semana);
        setEstado(valido ? { tipo: 'listo', resumen } : { tipo: 'error', mensaje: ERROR });
      })
      .catch((error: unknown) => {
        if (control.signal.aborted || fueAbortado(error)) return;
        setEstado({ tipo: 'error', mensaje: mensajeDe(error, ERROR) });
      });
  }, [servicio, rid]);

  useEffect(() => {
    setEstado({ tipo: 'cargando' });
    leer();
    const alVolver = () => {
      if (!document.hidden) leer();
    };
    document.addEventListener('visibilitychange', alVolver);
    return () => {
      document.removeEventListener('visibilitychange', alVolver);
      enVuelo.current?.abort();
    };
  }, [leer]);

  const reintentar = useCallback(() => {
    setEstado({ tipo: 'cargando' });
    leer();
  }, [leer]);

  return { estado, reintentar };
}
