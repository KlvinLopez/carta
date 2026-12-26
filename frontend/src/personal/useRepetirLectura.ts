import { useCallback, useEffect, useRef, useState } from 'react';

import { iniciarSondeo, SONDEO_RETRY_AFTER_MAX_MS } from '../compartido/eventos/sondeo';
import { ErrorApi } from '../compartido/http';
import { sinRespuesta } from './textos';

/** La primera repetición; de ahí al doble hasta el tope de `iniciarSondeo` (30 s), ±20 % al azar. */
const REPETIR_CADA_MS = 3_000;
const REPETIR_AZAR = 0.2;

/** Sin red, 408, 429, 5xx o lo que no se pudo leer. Un 401, un 404 u otro 4xx no cambian por insistir. */
const seRepite = (error: unknown) => sinRespuesta(error) || (error instanceof ErrorApi && (error.estado === 408 || error.estado === 429));

/**
 * Para una pantalla que lee por su cuenta, fuera del canal (T-4.96): nadie más repetiría la lectura que falló. Devuelve
 * el fallo de la última (`null` si contestó) y con qué anotar cómo fue cada una. Mientras el fallo sea de los que pasan
 * solos, `leer` se repite, sin adelantarse al `Retry-After` y nada con la página oculta (AC-40.6).
 */
export function useRepetirLectura(leer: (signal: AbortSignal) => unknown): [unknown, (error: unknown) => void] {
  const [fallo, setFallo] = useState<unknown>(null);
  /** Hasta cuándo pidió esperar el servidor, también si se lo pidió a una lectura que no era la repetida. */
  const noAntes = useRef(0);
  /** La última lectura dejó algo que repetir. Aparte del estado: vale en cuanto se anota, sin esperar a que React repinte. */
  const pendiente = useRef(false);
  const leerRef = useRef(leer);
  leerRef.current = leer;
  const anotar = useCallback((error: unknown) => {
    // Con `performance.now()`, que no salta si se corrige el reloj del aparato, y con tope. Otro fallo que no pide espera
    // no acorta la que ya corre.
    const pidio = error instanceof ErrorApi ? error.reintentarEn : null;
    if (error === null) noAntes.current = 0;
    else if (pidio) noAntes.current = Math.max(noAntes.current, performance.now() + Math.min(pidio * 1000, SONDEO_RETRY_AFTER_MAX_MS));
    pendiente.current = error !== null && seRepite(error);
    setFallo(() => error);
  }, []);
  const repetir = fallo !== null && seRepite(fallo);
  useEffect(() => {
    if (!repetir) return;
    const faltaS = () => Math.max(0, noAntes.current - performance.now()) / 1000;
    const sondeo = iniciarSondeo({
      cada: REPETIR_CADA_MS,
      azar: REPETIR_AZAR,
      primeraLecturaTrasCada: true,
      retryAfterComoMinimo: true,
      pedidoAlEmpezarS: faltaS(),
      // Nunca dice `detenida`: la apaga el efecto. Si no, un fallo que llegara antes de ese repintado la dejaría muerta.
      leer: async (_etag, signal) => {
        if (pendiente.current && faltaS() === 0) await leerRef.current(signal);
        return { tipo: 'fallo', reintentarEnS: faltaS() };
      },
    });
    return () => sondeo.detener();
  }, [repetir]);
  return [fallo, anotar];
}
