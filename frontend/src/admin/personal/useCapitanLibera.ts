import { useCallback, useEffect, useRef, useState } from 'react';

import { ErrorApi, ESTADO_SIN_RED } from '../../compartido/http';
import { fueAbortado, mensajeDe } from '../gestion/mensajes';
import type { CapitanLibera, ServicioCapitanLibera } from './capitanLibera';

export type EstadoCapitanLibera =
  /** Aún no se sabe si quien mira es el dueño: no se pinta nada. */
  | { tipo: 'cargando' }
  /** 404 sin nada por aclarar: quien mira no es el dueño (o el servidor es de una versión anterior). No se pinta nada. */
  | { tipo: 'oculto' }
  /** No se sabe qué hay guardado: se dice y se ofrece comprobarlo, sin enseñar un interruptor. */
  | { tipo: 'error'; mensaje: string }
  | { tipo: 'listo'; activo: boolean };

/** Cuánto se espera una respuesta antes de darla por perdida [supuesto, ronda de T-4.46]. */
export const PLAZO_MS = 15_000;

const NO_CARGO = 'No pudimos cargar este permiso.';
const NO_SE_GUARDO = 'No se guardó el cambio.';
const SIN_SABER = 'Se perdió la conexión al guardar y no sabemos si el cambio quedó.';
const YA_NO_DISPONIBLE = 'Este permiso ya no está disponible para tu cuenta.';
const PLAZO_VENCIDO = 'PLAZO_VENCIDO';

const vale = (r: CapitanLibera | undefined): r is CapitanLibera => typeof r?.activo === 'boolean';
const esNoEncontrado = (error: unknown) => error instanceof ErrorApi && error.estado === 404;
const vencio = (error: unknown) => error instanceof ErrorApi && error.codigo === PLAZO_VENCIDO;
/** Un 4xx: el servidor contestó que no. Sin red, con un 5xx o con una respuesta ilegible, el cambio pudo quedar. */
const dijoQueNo = (error: unknown) => error instanceof ErrorApi && error.estado >= 400 && error.estado < 500;

/** Un guardado que no acabó bien y todavía no se aclara: `rechazado` si el servidor dijo que no; si no, pudo quedar. */
interface PorAclarar {
  pedido: boolean;
  rechazado: boolean;
}

/** Qué decir si la lectura que iba a aclararlo tampoco trajo el valor. */
function sinAclarar({ rechazado }: PorAclarar, error: unknown): string {
  if (esNoEncontrado(error)) return `${rechazado ? NO_SE_GUARDO : SIN_SABER} ${YA_NO_DISPONIBLE}`;
  return rechazado ? `${NO_SE_GUARDO} No pudimos comprobar cómo está ahora.` : `${SIN_SABER} Compruébalo antes de seguir.`;
}

/** Espera como mucho `PLAZO_MS`: después corta la petición y falla como si no hubiera respuesta. */
function conPlazo<T>(pedir: (signal: AbortSignal) => Promise<T>, exterior?: AbortSignal): Promise<T> {
  const control = new AbortController();
  const cortar = () => control.abort();
  exterior?.addEventListener('abort', cortar);
  return new Promise<T>((resolver, rechazar) => {
    const reloj = setTimeout(() => {
      rechazar(new ErrorApi(ESTADO_SIN_RED, PLAZO_VENCIDO, 'Carta tardó demasiado en responder. Inténtalo de nuevo.'));
      cortar();
    }, PLAZO_MS);
    void pedir(control.signal)
      .then(resolver, rechazar)
      .finally(() => {
        clearTimeout(reloj);
        exterior?.removeEventListener('abort', cortar);
      });
  });
}

/**
 * El interruptor del dueño (T-4.46). Enseña **lo que el servidor confirmó**, nunca lo que se acaba de tocar:
 *
 * - un guardado a la vez, y mientras va en camino se conserva el valor de antes;
 * - si el guardado se quedó sin respuesta (o tardó más de `PLAZO_MS`), se lee lo que hay antes de decir nada; si tampoco
 *   se puede leer, se dice que no se sabe, y ese aviso **se queda hasta que una lectura conteste**, la pida quien la pida;
 * - un 404 al guardar también se comprueba: la sección nunca desaparece sin decir que no se guardó;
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
  const porAclarar = useRef<PorAclarar | null>(null);
  const epoca = useRef(0);

  /** Lee y pinta. Sólo cuenta la última lectura, y es la que aclara el guardado que haya por aclarar. */
  const leer = useCallback(async (): Promise<void> => {
    lectura.current?.abort();
    const control = new AbortController();
    lectura.current = control;
    try {
      const respuesta = await conPlazo((signal) => servicio.leer(rid, signal), control.signal);
      if (control.signal.aborted) return;
      if (!vale(respuesta)) throw new Error('respuesta ilegible');
      const { activo } = respuesta;
      const guardado = porAclarar.current;
      porAclarar.current = null;
      setEstado({ tipo: 'listo', activo });
      if (guardado && guardado.pedido !== activo) {
        const comoEsta = `Por ahora está ${activo ? 'encendido' : 'apagado'}: si no es lo que querías, inténtalo de nuevo.`;
        setAviso({ texto: guardado.rechazado ? NO_SE_GUARDO : `No pudimos confirmar el cambio. ${comoEsta}`, activo });
      } else setAviso((a) => (a?.activo === activo ? a : null));
    } catch (error) {
      if (control.signal.aborted || fueAbortado(error)) return;
      const guardado = porAclarar.current;
      if (guardado) setEstado({ tipo: 'error', mensaje: sinAclarar(guardado, error) });
      else setEstado(esNoEncontrado(error) ? { tipo: 'oculto' } : { tipo: 'error', mensaje: mensajeDe(error, NO_CARGO) });
    }
  }, [servicio, rid]);

  const releer = useCallback(() => {
    if (escritura.current) escritura.current.releer = true;
    else void leer();
  }, [leer]);

  useEffect(() => {
    setEstado({ tipo: 'cargando' });
    setGuardando(false);
    porAclarar.current = null;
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
        const respuesta = await conPlazo((signal) => servicio.guardar(rid, activo, signal));
        if (epoca.current !== deEsta) return;
        if (!vale(respuesta)) throw new Error('respuesta ilegible');
        setEstado({ tipo: 'listo', activo: respuesta.activo });
      } catch (error) {
        if (epoca.current !== deEsta) return;
        const rechazado = dijoQueNo(error);
        if (rechazado && !esNoEncontrado(error)) {
          setAviso({ texto: `${NO_SE_GUARDO} ${mensajeDe(error, 'Inténtalo de nuevo.')}`, activo: !activo });
        } else {
          porAclarar.current = { pedido: activo, rechazado };
          // Ya esperó `PLAZO_MS` sin decir nada: se dice antes de volver a esperar.
          if (vencio(error)) setEstado({ tipo: 'error', mensaje: sinAclarar(porAclarar.current, null) });
          await leer();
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
