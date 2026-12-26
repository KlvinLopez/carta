import { useEffect, useRef } from 'react';

import { iniciarSondeo, SONDEO_GUARDA_MS, type Sondeo } from '../../compartido/eventos/sondeo';
import { ErrorApi } from '../../compartido/http';
import { claseDeError, esTransitorio, type ClaseError } from '../entrada/errores';
import { PLAZO_MS } from '../entrada/servicio';

/** Primero a los 8 s, doblando hasta 60 s, ±20 % (supuestos: que un local no pregunte a la vez). */
export const REINTENTO_SOLO_MS = 8_000;
export const REINTENTO_SOLO_MAX_MS = 60_000;
export const AZAR_DEL_REINTENTO_SOLO = 0.2;
/**
 * Un intento que nació de cancelar otro se protege cada vez más (1, 2, 4, 8 s…): con la red yendo y viniendo, cancelar en
 * cada aviso no dejaba llegar ninguno. El tope queda holgado sobre el plazo propio de la petición (`PLAZO_MS`, 15 s), que
 * la rinde sola: con un tope menor que ese plazo, una respuesta lenta no llegaría nunca.
 */
export const PROTECCION_MAX_MS = 2 * PLAZO_MS;

/**
 * Lo que se vuelve a pedir solo: sin conexión, 408, 429 y 5xx, y un 200 que no se pudo leer (el plazo venció a medio
 * cuerpo, o contestó el portal del wifi y no Carta). Un 404 o un 403 son la respuesta: insistir no la cambia.
 */
export function esPasajero(error: unknown): boolean {
  return esTransitorio(error) || (error instanceof ErrorApi && error.codigo === 'RESPUESTA_INVALIDA');
}

export interface OpcionesReintentoSolo<T> {
  /** El fallo pasajero que se ve; `null` si no hay nada que reintentar. Un objeto nuevo empieza la espera de cero. */
  fallo: { clase: ClaseError; reintentarEn: number | null } | null;
  pedir: (signal: AbortSignal) => Promise<T>;
  alLlegar: (dato: T) => void;
  /** Un reintento recibió una respuesta definitiva: se enseña y ya no se pide más. */
  alRendirse: (error: unknown) => void;
  /** Qué fallo de un reintento se vuelve a pedir; por omisión, los pasajeros. */
  seRepite?: (error: unknown) => boolean;
}

/**
 * «Lo intentamos de nuevo en cuanto vuelva» (T-4.105): con un fallo pasajero a la vista se vuelve a pedir con
 * `iniciarSondeo`, **en silencio**: otro fallo pasajero no cambia nada en pantalla (ni esqueleto, ni foco, ni otro
 * anuncio). Si lo último que falló fue la red, `online` y volver a la pestaña piden al instante, sin esperar el
 * retroceso y aunque haya un intento en camino, que se cancela (el que nació así, ya protegido un rato). Si fue el
 * servidor, `online` no se adelanta (no dice que ya se recuperó) y se respeta lo que haya pedido con `Retry-After`; volver
 * a la pestaña antes de la primera espera sí pide al instante. Oculta o sin red no sale nada.
 *
 * `pedir` obedece su señal: al cancelarla no manda nada más.
 */
export function useReintentoSolo<T>({ fallo, pedir, alLlegar, alRendirse, seRepite = esPasajero }: OpcionesReintentoSolo<T>): void {
  const ultimas = useRef({ pedir, alLlegar, alRendirse, seRepite });
  ultimas.current = { pedir, alLlegar, alRendirse, seRepite };

  useEffect(() => {
    if (!fallo) return;
    let sondeo: Sondeo | null = null;
    let enCamino: AbortSignal | null = null;
    let ultimaLectura = -Infinity;
    /** La red se cortó después de mandar lo que está en camino: ya no se cuenta con su respuesta. */
    let cortada = false;
    /** Intentos cancelados seguidos, sin que ninguno terminara, y cuánto se protege por eso el que está en camino. */
    let cancelados = 0;
    let proteccionMs = SONDEO_GUARDA_MS;
    /** Ya contestó, o el fallo era definitivo: no se pide más. */
    let respondido = false;
    let porRed = fallo.clase === 'sin_conexion';
    let pedidoS = fallo.reintentarEn;
    let noAntesDe = pedidoS ? Date.now() + pedidoS * 1000 : 0;
    let guarda: ReturnType<typeof setTimeout> | undefined;

    const arrancar = (yaMismo: boolean) => {
      sondeo = iniciarSondeo({
        cada: REINTENTO_SOLO_MS,
        retrocesoMax: REINTENTO_SOLO_MAX_MS,
        azar: AZAR_DEL_REINTENTO_SOLO,
        retryAfterComoMinimo: true,
        primeraLecturaTrasCada: !yaMismo,
        pedidoAlEmpezarS: pedidoS,
        leer: async (_etag, signal) => {
          if (!navigator.onLine) return { tipo: 'ok', etag: null }; // no sale nada: `online` avisa
          // Quien pide ya se lleva el aviso que esperaba: si no, cancelaría más tarde a este intento, que es nuevo.
          clearTimeout(guarda);
          guarda = undefined;
          enCamino = signal;
          ultimaLectura = Date.now();
          cortada = false;
          proteccionMs = Math.min(SONDEO_GUARDA_MS * 2 ** Math.max(0, cancelados - 1), PROTECCION_MAX_MS);
          try {
            const dato = await ultimas.current.pedir(signal);
            if (!signal.aborted) {
              respondido = true;
              ultimas.current.alLlegar(dato);
            }
            return { tipo: 'detenida' };
          } catch (error) {
            if (signal.aborted) return { tipo: 'detenida' }; // el sondeo ya no escucha
            if (!ultimas.current.seRepite(error)) {
              respondido = true;
              ultimas.current.alRendirse(error);
              return { tipo: 'detenida' };
            }
            porRed = claseDeError(error) === 'sin_conexion';
            pedidoS = error instanceof ErrorApi ? error.reintentarEn : null;
            noAntesDe = pedidoS ? Date.now() + pedidoS * 1000 : 0;
            // Terminó: la protección vuelve a la guarda, y el aviso que esperaba no se queda esperando la larga.
            cancelados = 0;
            if (guarda !== undefined) aplazar(Math.max(0, ultimaLectura + SONDEO_GUARDA_MS - Date.now()));
            return { tipo: 'fallo', reintentarEnS: pedidoS };
          } finally {
            if (enCamino === signal) enCamino = null;
          }
        },
      });
    };

    const aplazar = (ms: number) => {
      clearTimeout(guarda);
      guarda = setTimeout(() => {
        guarda = undefined;
        alVolver();
      }, ms);
    };
    // El sondeo, tras un fallo, hace esperar también a `online` y a volver a la pestaña. Con la red de vuelta no hay por
    // qué: aquí se empieza uno nuevo, que lee ya. Se escuchan **antes** de arrancarlo, para que al detenerlo sus oyentes ya no corran con ese evento.
    const alVolver = () => {
      if (document.hidden) {
        cancelados = 0; // al volver se empieza de nuevo
        clearTimeout(guarda);
        guarda = undefined;
        return;
      }
      if (!navigator.onLine || respondido) return;
      // Nunca falta más de lo pedido: si parece que sí, el reloj del teléfono se fue hacia atrás.
      if (pedidoS) noAntesDe = Math.min(noAntesDe, Date.now() + pedidoS * 1000);
      // Fallo del servidor o espera pedida con `Retry-After`: lo lleva el sondeo que hay.
      if (!porRed || Date.now() < noAntesDe) return;
      const vivo = enCamino !== null && !enCamino.aborted;
      const protegido = vivo ? proteccionMs : SONDEO_GUARDA_MS;
      // Más que lo protegido, sólo con el reloj atrasado: tampoco se espera.
      const falta = ultimaLectura + protegido - Date.now();
      if (falta > 0 && falta <= protegido) {
        // Recién mandado y sin corte desde entonces: es la misma ráfaga.
        if (vivo && !cortada && protegido - falta < SONDEO_GUARDA_MS) return;
        // No se pierde: se atiende al cumplirse, si para entonces no contestó.
        aplazar(falta);
        return;
      }
      // Lo que siguiera en camino se cancela con su sondeo, y sale uno nuevo: nunca dos a la vez.
      if (vivo) cancelados += 1;
      sondeo?.detener();
      arrancar(true);
    };
    const alCortarse = () => {
      cortada = true;
    };
    window.addEventListener('offline', alCortarse);
    window.addEventListener('online', alVolver);
    document.addEventListener('visibilitychange', alVolver);
    arrancar(false);

    return () => {
      window.removeEventListener('offline', alCortarse);
      window.removeEventListener('online', alVolver);
      document.removeEventListener('visibilitychange', alVolver);
      clearTimeout(guarda);
      sondeo?.detener();
    };
  }, [fallo]);
}
