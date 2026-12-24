import { useCallback, useEffect, useRef, useState } from 'react';

import { ErrorApi } from '../../compartido/http';
import { fueAbortado } from '../gestion/mensajes';

/** `ausente`: un 404 (esa lectura no está para quien pregunta); no hay nada que pintar. */
export type Lectura<T> =
  | { tipo: 'cargando' }
  | { tipo: 'error'; error: unknown }
  | { tipo: 'ausente' }
  | { tipo: 'listo'; dato: T };

/**
 * Una lectura de la tarjeta del panel: al entrar y al volver a la pestaña, **sin sondeo** (T-4.6). Al volver, lo de
 * antes se queda hasta que llega la lectura nueva; si falla, se quita. Una respuesta que no pasa `valida` es un fallo
 * de carga: la tarjeta va encima del menú y no puede llevárselo. `leer` y `valida` tienen que ser estables: con una
 * función nueva en cada render, la lectura se relanza sin fin.
 */
export function useLectura<T>(leer: (signal: AbortSignal) => Promise<T>, valida: (dato: T) => boolean) {
  const [estado, setEstado] = useState<Lectura<T>>({ tipo: 'cargando' });
  const enVuelo = useRef<AbortController | null>(null);

  const lanzar = useCallback(() => {
    enVuelo.current?.abort();
    const control = new AbortController();
    enVuelo.current = control;
    leer(control.signal)
      .then((dato) => {
        if (control.signal.aborted) return;
        setEstado(valida(dato) ? { tipo: 'listo', dato } : { tipo: 'error', error: null });
      })
      .catch((error: unknown) => {
        if (control.signal.aborted || fueAbortado(error)) return;
        const ausente = error instanceof ErrorApi && error.estado === 404;
        setEstado(ausente ? { tipo: 'ausente' } : { tipo: 'error', error });
      });
  }, [leer, valida]);

  useEffect(() => {
    setEstado({ tipo: 'cargando' });
    lanzar();
    const alVolver = () => {
      if (!document.hidden) lanzar();
    };
    document.addEventListener('visibilitychange', alVolver);
    return () => {
      document.removeEventListener('visibilitychange', alVolver);
      enVuelo.current?.abort();
    };
  }, [lanzar]);

  const reintentar = useCallback(() => {
    setEstado({ tipo: 'cargando' });
    lanzar();
  }, [lanzar]);

  return { estado, reintentar };
}
