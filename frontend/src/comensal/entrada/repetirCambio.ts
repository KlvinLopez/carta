import { iniciarSondeo, SONDEO_GUARDA_MS, SONDEO_RETRY_AFTER_MAX_MS, type Sondeo } from '../../compartido/eventos/sondeo';
import type { ResultadoCambio } from './cambio';

/** Lo que hace falta saber de un resultado para repetir: `sin_respuesta` y `limite` no dicen qué pasó. */
export type ResultadoRepetible = { ok: true } | { ok: false; motivo: string; reintentarEn?: number | null };

/**
 * Cada cuánto se repite el cambio que no tuvo respuesta; se espacia hasta `REPETIR_MAX_MS` [supuesto: quien espera esto no tiene
 * nada más que hacer en la pantalla]. La primera espera deja terminar un cambio que siguiera su camino en el servidor: allí cada
 * espera por una mesa ocupada dura como mucho 3 s (`PLAZO_CANDADO_COMENSAL_MS`).
 */
export const REPETIR_CADA_MS = 3_000;
export const REPETIR_MAX_MS = 10_000;
/**
 * Cuánto se repite **solo** desde el último toque [supuesto: 3 minutos, lo que vive la llave que da el personal,
 * `VIGENCIA_PERSONAL` de `app/services/llaves.py`]. Después no sale nada sin otro toque: quien guardó el teléfono y lo mira horas
 * más tarde ya no está pidiendo cambiarse de mesa, y la petición la sentaría en la otra o le quitaría lo confirmado en la suya.
 */
export const PLAZO_DE_REPETIR_MS = 180_000;

export interface OpcionesRepeticion<R extends ResultadoRepetible = ResultadoCambio> {
  /** `Date.now()` del último toque. Hora de verdad: los temporizadores se congelan con la página oculta y el plazo no. */
  desde: number;
  /** «Intentarlo ahora»: la primera no espera. */
  alInstante: boolean;
  /** `Retry-After` de la respuesta que llevó hasta aquí, en segundos. */
  pedidaS: number | null;
  repetir: (signal: AbortSignal) => Promise<R>;
  /** Hay una repetición en camino, o ya no. */
  alEnviar: (enCamino: boolean) => void;
  /** El servidor contestó algo que ya no deja dudas. No se repite más. */
  alContestar: (r: R) => void;
  /** Pasó el plazo sin saberlo. No se repite más. */
  alVencer: () => void;
}

/**
 * Repite el mismo cambio (o el mismo «Yo pago la de Ana», T-4.53) hasta que el servidor conteste o pase el plazo. El ritmo, la página oculta y `Retry-After` son los de
 * `iniciarSondeo`; aquí van el plazo y la vuelta de la red, que no espera a que acabe el retroceso pero sí a que se cumplan 1 s
 * desde la última y lo que el servidor haya pedido. Varios `online` seguidos son una sola repetición.
 */
export function iniciarRepeticion<R extends ResultadoRepetible = ResultadoCambio>({ desde, alInstante, pedidaS, repetir, alEnviar, alContestar, alVencer }: OpcionesRepeticion<R>): { detener(): void } {
  let terminada = false;
  let vencido = false;
  let envio = 0;
  let enCamino = false;
  let ultimoEnvio = Date.now(); // la que falló y trajo hasta aquí acaba de terminar
  let permitidoEn = 0;
  let vuelta: ReturnType<typeof setTimeout> | undefined;
  let sondeo: Sondeo | null = null;

  const anotarEspera = (s: number | null) => {
    if (s) permitidoEn = Date.now() + Math.min(s * 1000, SONDEO_RETRY_AFTER_MAX_MS);
  };
  /** Con el reloj atrasado respecto al toque no se sabe cuánto pasó: tampoco sale nada solo. */
  const enPlazo = () => {
    const va = Date.now() - desde;
    return !vencido && va >= 0 && va < PLAZO_DE_REPETIR_MS;
  };
  const vencer = () => {
    if (terminada) return;
    detener();
    alVencer();
  };
  /** Con una en camino se espera lo que conteste: quizá diga qué pasó. */
  const vencerSiToca = () => {
    if (!enCamino && !enPlazo()) vencer();
  };

  const arrancar = (yaMismo: boolean, pedida: number | null) =>
    iniciarSondeo({
      cada: REPETIR_CADA_MS,
      retrocesoMax: REPETIR_MAX_MS,
      primeraLecturaTrasCada: !yaMismo,
      pedidoAlEmpezarS: pedida,
      azar: 0.2,
      retryAfterComoMinimo: true,
      leer: async (_etag, signal) => {
        if (!enPlazo()) {
          vencer();
          return { tipo: 'detenida' };
        }
        const mio = ++envio;
        ultimoEnvio = Date.now();
        enCamino = true;
        alEnviar(true);
        const r = await repetir(signal);
        if (mio === envio) {
          enCamino = false;
          if (!terminada) alEnviar(false);
        }
        if (terminada || signal.aborted) return { tipo: 'fallo', reintentarEnS: null };
        // Un 429 tampoco contesta por el intento de antes: se sigue sin afirmar nada.
        if (!r.ok && (r.motivo === 'sin_respuesta' || r.motivo === 'limite')) {
          const pedida = r.reintentarEn ?? null;
          anotarEspera(pedida);
          if (enPlazo()) return { tipo: 'fallo', reintentarEnS: pedida };
          vencer();
          return { tipo: 'detenida' };
        }
        detener();
        alContestar(r);
        return { tipo: 'detenida' };
      },
    });

  const deNuevo = () => {
    if (terminada || recienEnviada()) return;
    if (!enPlazo()) return vencer();
    sondeo?.detener();
    sondeo = arrancar(true, null);
  };
  /** Acaba de salir una y sigue en camino: ésa ya va por la red que volvió. Una más vieja puede estar colgada de la que se fue. */
  const recienEnviada = () => enCamino && Date.now() - ultimoEnvio < SONDEO_GUARDA_MS;
  const alVolverLaRed = () => {
    if (recienEnviada()) return;
    clearTimeout(vuelta);
    vuelta = setTimeout(deNuevo, Math.max(0, ultimoEnvio + SONDEO_GUARDA_MS - Date.now(), permitidoEn - Date.now()));
  };
  const alVerse = () => {
    if (document.visibilityState !== 'hidden') vencerSiToca();
  };

  function detener() {
    if (terminada) return;
    terminada = true;
    clearTimeout(vuelta);
    clearTimeout(plazo);
    window.removeEventListener('online', alVolverLaRed);
    window.removeEventListener('pageshow', alVerse);
    document.removeEventListener('visibilitychange', alVerse);
    document.removeEventListener('resume', alVerse);
    sondeo?.detener();
  }

  anotarEspera(pedidaS);
  // Vencido el temporizador, el plazo pasó aunque la hora diga otra cosa: el reloj pudo atrasarse a media repetición.
  const plazo = setTimeout(
    () => {
      vencido = true;
      vencerSiToca();
    },
    Math.max(0, desde + PLAZO_DE_REPETIR_MS - Date.now()),
  );
  if (enPlazo()) {
    sondeo = arrancar(alInstante, pedidaS);
    window.addEventListener('online', alVolverLaRed);
    window.addEventListener('pageshow', alVerse);
    document.addEventListener('visibilitychange', alVerse);
    document.addEventListener('resume', alVerse);
  } else vencer();

  return { detener };
}
