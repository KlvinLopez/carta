import { useEffect, useRef } from 'react';

import { iniciarSondeo, SONDEO_GUARDA_MS, type Sondeo } from '../../compartido/eventos/sondeo';
import { ErrorApi } from '../../compartido/http';
import { claseDeError, esTransitorio, type ClaseError } from '../entrada/errores';

/**
 * Las mismas esperas de la copia del menú (`SesionMesa.tsx`, T-4.36): primero a los 8 s, doblando hasta 60 s, ±20 %
 * (supuestos). Repetidas y no importadas de allá, que importa a quien usa esto; una prueba las ata.
 */
export const REINTENTO_SOLO_MS = 8_000;
export const REINTENTO_SOLO_MAX_MS = 60_000;
export const AZAR_DEL_REINTENTO_SOLO = 0.2;
/**
 * Recién vuelta la red, un fallo por la red no espera el retroceso entero (T-4.123): la red puede estar aún a medio
 * montar. Se repite a 1 s y, si vuelve a fallar, a 2 s más (supuestos); después, el retroceso de siempre.
 */
export const ESPERAS_TRAS_VOLVER_MS: readonly number[] = [1_000, 2_000];

/**
 * Cuántas veces ha vuelto la red desde que se cargó la página. Quien pide algo anota el número al salir: si al fallar
 * cambió, el `online` llegó con la petición en camino (en Android, 35 ms antes del fallo, T-4.111) y ya no habrá otro.
 * Se escucha desde aquí, antes que ningún gancho, para que la cuenta ya esté al día cuando ellos oigan el aviso.
 */
let regresos = 0;
if (typeof window !== 'undefined') window.addEventListener('online', () => void (regresos += 1));
export const regresosDeLaRed = (): number => regresos;

/** Espera `ms`, o menos si se cancela. No deja temporizador. */
function pausa(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((seguir) => {
    const fin = () => {
      clearTimeout(reloj);
      signal.removeEventListener('abort', fin);
      seguir();
    };
    const reloj = setTimeout(fin, ms);
    signal.addEventListener('abort', fin);
  });
}

/**
 * Lo que se vuelve a pedir solo: sin conexión, 408, 429 y 5xx, y un 200 que no se pudo leer (el plazo venció a medio
 * cuerpo, o contestó el portal del wifi y no Carta). Un 404 o un 403 son la respuesta: insistir no la cambia.
 */
export function esPasajero(error: unknown): boolean {
  return esTransitorio(error) || (error instanceof ErrorApi && error.codigo === 'RESPUESTA_INVALIDA');
}

export interface OpcionesReintentoSolo<T> {
  /**
   * El fallo pasajero que se ve; `null` si no hay nada que reintentar. Un objeto nuevo empieza la espera de cero.
   * `salida` es `regresosDeLaRed()` leído justo antes de pedir lo que falló, o `undefined` si no se sabe. La clave es
   * obligatoria para que quien monte el gancho no se la salte: sin ella se pierde el `online` de la primera carga.
   */
  fallo: { clase: ClaseError; reintentarEn: number | null; salida: number | undefined } | null;
  pedir: (signal: AbortSignal) => Promise<T>;
  alLlegar: (dato: T) => void;
  /** Un reintento recibió una respuesta definitiva: se enseña y ya no se pide más. */
  alRendirse: (error: unknown) => void;
  /** Qué fallos de un reintento se siguen preguntando; por omisión, los pasajeros. */
  seRepite?: (error: unknown) => boolean;
}

/**
 * «Lo intentamos de nuevo en cuanto vuelva» (T-4.105): con un fallo pasajero a la vista se vuelve a pedir con
 * `iniciarSondeo`, **en silencio**: otro fallo pasajero no cambia nada en pantalla (ni esqueleto, ni foco, ni otro
 * anuncio). Si lo último que falló fue la red, `online` y volver a la pestaña piden al instante, sin esperar el
 * retroceso; si fue el servidor, se respeta la espera (un `online` no dice que ya se recuperó). Oculta o sin red no sale
 * nada.
 *
 * El `online` que llega con algo en camino no cancela nada (con una red que parpadea no llegaría nunca): se recuerda, y
 * si lo que iba falla por la red se pide ya (un reintento, no antes de 1 s desde que salió). Tras un `online`, los fallos por la red
 * se repiten según `ESPERAS_TRAS_VOLVER_MS`. Un `Retry-After` se respeta siempre.
 */
export function useReintentoSolo<T>({ fallo, pedir, alLlegar, alRendirse, seRepite = esPasajero }: OpcionesReintentoSolo<T>): void {
  const ultimas = useRef({ pedir, alLlegar, alRendirse, seRepite });
  ultimas.current = { pedir, alLlegar, alRendirse, seRepite };

  useEffect(() => {
    if (!fallo) return;
    let sondeo: Sondeo | null = null;
    let enCamino: AbortSignal | null = null;
    let ultimaLectura = -Infinity;
    let porRed = fallo.clase === 'sin_conexion';
    let pedidoS = fallo.reintentarEn;
    let noAntesDe = pedidoS ? Date.now() + pedidoS * 1000 : 0;
    let guarda: ReturnType<typeof setTimeout> | undefined;
    /** Lo que queda de las esperas cortas de después de un `online`; `null` con el retroceso de siempre. */
    let cortas: number[] | null = null;
    /** Lo que falta para que haya pasado 1 s desde la última lectura. Con el reloj atrasado, nada: ya no dice cuánto pasó. */
    const faltaDeGuarda = () => {
      const paso = Date.now() - ultimaLectura;
      return paso >= 0 && paso < SONDEO_GUARDA_MS ? SONDEO_GUARDA_MS - paso : 0;
    };

    const arrancar = (yaMismo: boolean) => {
      sondeo = iniciarSondeo({
        cada: REINTENTO_SOLO_MS,
        retrocesoMax: REINTENTO_SOLO_MAX_MS,
        azar: AZAR_DEL_REINTENTO_SOLO,
        retryAfterComoMinimo: true,
        primeraLecturaTrasCada: !yaMismo,
        pedidoAlEmpezarS: pedidoS,
        // Sin esto el sondeo oye `online` por su cuenta y, en su primera espera, se adelanta al servidor que falló.
        onlineAdelanta: () => porRed,
        leer: async (_etag, signal) => {
          // Las esperas cortas se hacen aquí dentro: así el sondeo sigue «leyendo» y ocultar la página las cancela.
          for (;;) {
            if (!navigator.onLine) {
              porRed = true; // no sale nada, y lo que ahora lo impide es la red: `online` avisa
              return { tipo: 'ok', etag: null };
            }
            enCamino = signal;
            ultimaLectura = Date.now();
            const salida = regresosDeLaRed();
            try {
              const dato = await ultimas.current.pedir(signal);
              if (!signal.aborted) ultimas.current.alLlegar(dato);
              return { tipo: 'detenida' };
            } catch (error) {
              if (signal.aborted) return { tipo: 'detenida' }; // el sondeo ya no escucha
              if (!ultimas.current.seRepite(error)) {
                ultimas.current.alRendirse(error);
                return { tipo: 'detenida' };
              }
              porRed = claseDeError(error) === 'sin_conexion';
              pedidoS = error instanceof ErrorApi ? error.reintentarEn : null;
              noAntesDe = pedidoS ? Date.now() + pedidoS * 1000 : 0;
            } finally {
              if (enCamino === signal) enCamino = null;
            }
            let espera: number | undefined;
            if (!porRed || pedidoS) cortas = null;
            else if (regresosDeLaRed() !== salida) {
              cortas = [...ESPERAS_TRAS_VOLVER_MS];
              espera = faltaDeGuarda();
            } else if (cortas) {
              espera = cortas.shift();
              if (espera === undefined) {
                // Gastadas: el retroceso de siempre, desde el principio.
                cortas = null;
                sondeo?.detener();
                arrancar(false);
                return { tipo: 'detenida' };
              }
            }
            if (espera === undefined) return { tipo: 'fallo', reintentarEnS: pedidoS };
            await pausa(espera, signal);
            if (signal.aborted) return { tipo: 'detenida' };
          }
        },
      });
    };

    // El sondeo, tras un fallo, hace esperar también a `online` y a volver a la pestaña. Con la red de vuelta no hay por
    // qué: aquí se empieza uno nuevo, que lee ya. Se escuchan **antes** de arrancarlo, para que al detenerlo sus oyentes ya no corran con ese evento.
    const alVolver = () => {
      if (document.hidden || !navigator.onLine) return;
      // Fallo del servidor, lectura en camino o espera pedida con `Retry-After`: lo lleva el sondeo que hay.
      if (!porRed || (enCamino && !enCamino.aborted) || Date.now() < noAntesDe) return;
      const falta = faltaDeGuarda();
      if (falta > 0) {
        // Una ráfaga: no se pierde, se junta en una lectura al cumplirse la guarda.
        guarda ??= setTimeout(() => {
          guarda = undefined;
          alVolver();
        }, falta);
        return;
      }
      sondeo?.detener();
      arrancar(true);
    };
    const alHaberRed = () => {
      if (porRed) cortas = [...ESPERAS_TRAS_VOLVER_MS];
      alVolver();
    };
    window.addEventListener('online', alHaberRed);
    document.addEventListener('visibilitychange', alVolver);
    // La red volvió mientras iba lo que falló (también en la primera carga): se pide ya.
    if (porRed && !pedidoS && fallo.salida !== undefined && regresosDeLaRed() !== fallo.salida) {
      cortas = [...ESPERAS_TRAS_VOLVER_MS];
      arrancar(true);
    } else arrancar(false);

    return () => {
      window.removeEventListener('online', alHaberRed);
      document.removeEventListener('visibilitychange', alVolver);
      clearTimeout(guarda);
      sondeo?.detener();
    };
  }, [fallo]);
}
