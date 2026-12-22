import { useCallback, useEffect, useRef, useState } from 'react';

import { ErrorApi } from '../../compartido/http';
import { fueAbortado, mensajeDe } from '../gestion/mensajes';
import type { Cuentas, Resumen, ServicioResumen } from './servicio';

const ERROR = 'No pudimos cargar las cuentas de hoy.';

/** `ausente`: el servidor no tiene el resumen (un 404, p. ej. tras volver a la versión anterior); no hay nada que pintar. */
export type EstadoResumen =
  | { tipo: 'cargando' }
  | { tipo: 'error'; mensaje: string }
  | { tipo: 'ausente' }
  | { tipo: 'listo'; resumen: Resumen };

const sonCuentas = (c: Cuentas | undefined) =>
  [c?.mesas, c?.comensales, c?.comandas, Date.parse(`${c?.desde}T00:00:00Z`)].every(Number.isFinite);

/**
 * Las cuentas se leen al entrar y al volver a la pestaña; **sin sondeo** (T-4.6). Al volver, las de antes se quedan
 * con su fecha hasta que llega la lectura nueva; si falla, se dice y se quitan. Una respuesta sin las cuentas es un fallo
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
        const ausente = error instanceof ErrorApi && error.estado === 404;
        setEstado(ausente ? { tipo: 'ausente' } : { tipo: 'error', mensaje: mensajeDe(error, ERROR) });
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
