import { useCallback, useEffect, useRef, useState } from 'react';

import { ErrorApi } from '../../compartido/http';
import { fueAbortado, mensajeDe } from '../gestion/mensajes';
import type { CapitanLibera, ServicioCapitanLibera } from './capitanLibera';

export type EstadoCapitanLibera =
  /** Aún no se sabe si quien mira es el dueño: no se pinta nada. */
  | { tipo: 'cargando' }
  /** 404: quien mira no es el dueño (o el servidor es de una versión anterior). No se pinta nada. */
  | { tipo: 'oculto' }
  /** No se sabe qué hay guardado: se dice y se ofrece comprobarlo, sin enseñar un interruptor. */
  | { tipo: 'error'; mensaje: string }
  | { tipo: 'listo'; activo: boolean };

const NO_CARGO = 'No pudimos cargar este permiso.';
const SIN_SABER = 'Se perdió la conexión al guardar y no sabemos si el cambio quedó. Compruébalo antes de seguir.';

const vale = (r: CapitanLibera | undefined): r is CapitanLibera => typeof r?.activo === 'boolean';
const esNoEncontrado = (error: unknown) => error instanceof ErrorApi && error.estado === 404;
/** Un 4xx: el servidor contestó que no. Sin red, con un 5xx o con una respuesta ilegible, el cambio pudo quedar. */
const dijoQueNo = (error: unknown) => error instanceof ErrorApi && error.estado >= 400 && error.estado < 500;

/**
 * El interruptor del dueño (T-4.46). Enseña **lo que el servidor confirmó**, nunca lo que se acaba de tocar:
 *
 * - un guardado a la vez, y mientras va en camino se conserva el valor de antes;
 * - si el guardado se quedó sin respuesta, se lee lo que hay antes de decir nada; si tampoco se puede leer, se dice
 *   que no se sabe;
 * - se vuelve a leer al volver a la pestaña o a la ventana y al volver la red (otra pestaña u otro aparato pudo
 *   cambiarlo), sin sondeo. Una lectura que salió antes de un guardado nunca lo pisa.
 */
export function useCapitanLibera(servicio: ServicioCapitanLibera, rid: string) {
  const [estado, setEstado] = useState<EstadoCapitanLibera>({ tipo: 'cargando' });
  const [guardando, setGuardando] = useState(false);
  /** Lo que pasó con el último guardado, y el valor que se enseñaba al decirlo: si una lectura trae otro, el aviso se va. */
  const [aviso, setAviso] = useState<{ texto: string; activo: boolean } | null>(null);
  const lectura = useRef<AbortController | null>(null);
  /** El guardado en curso; `releer`: alguien pidió una lectura mientras tanto. */
  const escritura = useRef<{ releer: boolean } | null>(null);
  const epoca = useRef(0);

  /** Lee y pinta. Sólo cuenta la última lectura; `alFallar` dice qué enseñar si no se pudo. */
  const leer = useCallback(
    async (alFallar: (error: unknown) => string): Promise<boolean | null> => {
      lectura.current?.abort();
      const control = new AbortController();
      lectura.current = control;
      try {
        const respuesta = await servicio.leer(rid, control.signal);
        if (control.signal.aborted) return null;
        if (!vale(respuesta)) {
          setEstado({ tipo: 'error', mensaje: alFallar(null) });
          return null;
        }
        setEstado({ tipo: 'listo', activo: respuesta.activo });
        setAviso((a) => (a?.activo === respuesta.activo ? a : null));
        return respuesta.activo;
      } catch (error) {
        if (control.signal.aborted || fueAbortado(error)) return null;
        setEstado(esNoEncontrado(error) ? { tipo: 'oculto' } : { tipo: 'error', mensaje: alFallar(error) });
        return null;
      }
    },
    [servicio, rid],
  );

  const releer = useCallback(() => {
    if (escritura.current) {
      escritura.current.releer = true;
      return;
    }
    void leer((error) => mensajeDe(error, NO_CARGO));
  }, [leer]);

  useEffect(() => {
    setEstado({ tipo: 'cargando' });
    setGuardando(false);
    releer();
    const alVolver = () => {
      if (!document.hidden) releer();
    };
    document.addEventListener('visibilitychange', alVolver);
    window.addEventListener('focus', alVolver);
    window.addEventListener('online', alVolver);
    return () => {
      document.removeEventListener('visibilitychange', alVolver);
      window.removeEventListener('focus', alVolver);
      window.removeEventListener('online', alVolver);
      lectura.current?.abort();
      escritura.current = null;
      epoca.current += 1; // un guardado en camino termina en el servidor, pero ya no pinta aquí
    };
  }, [releer]);

  const guardar = useCallback(
    async (activo: boolean) => {
      if (escritura.current) return;
      const mia = { releer: false };
      escritura.current = mia;
      const deEsta = epoca.current;
      lectura.current?.abort(); // lo que estuviera leyendo es de antes de este guardado
      setGuardando(true);
      setAviso(null);
      try {
        const respuesta = await servicio.guardar(rid, activo);
        if (epoca.current !== deEsta) return;
        if (!vale(respuesta)) throw new Error('respuesta ilegible');
        setEstado({ tipo: 'listo', activo: respuesta.activo });
      } catch (error) {
        if (epoca.current !== deEsta) return;
        if (esNoEncontrado(error)) setEstado({ tipo: 'oculto' });
        else if (dijoQueNo(error)) setAviso({ texto: `No se guardó el cambio. ${mensajeDe(error, 'Inténtalo de nuevo.')}`, activo: !activo });
        else {
          const hay = await leer(() => SIN_SABER);
          if (epoca.current !== deEsta) return;
          if (hay !== null && hay !== activo) {
            setAviso({
              texto: `No pudimos confirmar el cambio. Por ahora está ${hay ? 'encendido' : 'apagado'}: si no es lo que querías, inténtalo de nuevo.`,
              activo: hay,
            });
          }
        }
      } finally {
        if (epoca.current === deEsta) {
          escritura.current = null;
          setGuardando(false);
          if (mia.releer) releer();
        }
      }
    },
    [servicio, rid, leer, releer],
  );

  return { estado, guardando, aviso: estado.tipo === 'listo' ? (aviso?.texto ?? null) : null, guardar, reintentar: releer };
}
