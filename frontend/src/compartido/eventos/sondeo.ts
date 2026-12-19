/**
 * Sondeo de una pantalla que **no tiene línea de avisos**: hoy, la espera del aparato del personal que el dueño todavía
 * no autoriza (`personal/AparatoNoAutorizado.tsx`, AC-41.2), que sin credencial no puede abrir `GET /op/eventos`
 * (ADR-018, punto 10). Vive junto a `canal.ts` porque es la misma regla: nada con la página oculta (AC-40.6).
 *
 * - Pregunta cada `cada` ms (5 s por omisión), esperando a que termine la lectura anterior: nunca dos a la vez. Con
 *   `primeraLecturaTrasCada` la primera también espera `cada` (quien lo arranca acaba de preguntar).
 * - Con la página oculta (`visibilitychange`, `pagehide`, `freeze`) cancela la lectura en vuelo y no deja
 *   temporizador. Al volver a verse, o al volver la red (`online`, `pageshow`, `resume`), lee enseguida; una guarda
 *   de 1 s frena las ráfagas de esos eventos.
 * - Un fallo (429, 5xx, sin red) retrocede al doble, hasta 30 s, o lo que pida `Retry-After` (hasta 300 s, como `aErrorApi`);
 *   volver a verse no se salta esa espera. Una vuelta que cae dentro de la guarda, si no queda nada vivo, se programa para
 *   cuando ésta cierre (como `volver` de `canal.ts`): nunca deja el sondeo muerto. `detenida` apaga el
 *   sondeo (la pantalla ya sabe qué mostrar); `otra_vez` vuelve a leer sin esperar.
 */
import type { Lectura } from './canal';

export const SONDEO_CADA_MS = 5000;
export const SONDEO_RETROCESO_MAX_MS = 30_000;
export const SONDEO_GUARDA_MS = 1000;
/** Lo máximo que se respeta de un `Retry-After`: el mismo tope de `aErrorApi`. */
export const SONDEO_RETRY_AFTER_MAX_MS = 300_000;

export interface OpcionesSondeo {
  leer: (etag: string | null, signal: AbortSignal) => Promise<Lectura>;
  cada?: number;
  /** La primera lectura espera `cada` en vez de ser inmediata (quien ya acaba de preguntar). Volver a verse sigue leyendo al instante. */
  primeraLecturaTrasCada?: boolean;
  documento?: Document;
  ventana?: Window;
}

export interface Sondeo {
  detener(): void;
}

export function iniciarSondeo({ leer, cada = SONDEO_CADA_MS, primeraLecturaTrasCada = false, documento = document, ventana = window }: OpcionesSondeo): Sondeo {
  let parado = false;
  let temporizador: ReturnType<typeof setTimeout> | null = null;
  let control: AbortController | null = null;
  let etag: string | null = null;
  let fallos = 0;
  let ultimaVuelta = -Infinity;
  /** Hasta cuándo el servidor pidió esperar (`Retry-After`) o el retroceso manda: ni volver a verse lo adelanta. */
  let proximoPermitidoEn = 0;
  const oculto = () => documento.visibilityState === 'hidden';

  function limpiar() {
    if (temporizador !== null) clearTimeout(temporizador);
    temporizador = null;
  }

  function programar(ms: number) {
    limpiar();
    if (parado || oculto()) return;
    temporizador = setTimeout(() => void ronda(), ms);
  }

  async function ronda() {
    temporizador = null;
    if (parado || oculto() || control) return;
    const mio = new AbortController();
    control = mio;
    let lectura: Lectura;
    try {
      lectura = await leer(etag, mio.signal);
    } catch {
      lectura = { tipo: 'fallo', reintentarEnS: null };
    }
    if (control === mio) control = null;
    if (parado || mio.signal.aborted) return; // ocultada o detenida mientras leía: ya no corresponde
    switch (lectura.tipo) {
      case 'ok':
        fallos = 0;
        proximoPermitidoEn = 0;
        etag = lectura.etag ?? etag;
        programar(cada);
        return;
      case 'otra_vez':
        programar(0);
        return;
      case 'detenida':
        detener();
        return;
      case 'fallo': {
        fallos += 1;
        const retroceso = Math.min(cada * 2 ** fallos, SONDEO_RETROCESO_MAX_MS);
        const espera = lectura.reintentarEnS ? Math.min(lectura.reintentarEnS * 1000, SONDEO_RETRY_AFTER_MAX_MS) : retroceso;
        proximoPermitidoEn = Date.now() + espera;
        programar(espera);
        return;
      }
    }
  }

  function alOcultar() {
    limpiar();
    control?.abort();
    control = null;
  }

  function alMostrar() {
    if (parado || oculto()) return;
    const ahora = Date.now();
    const hasta = Math.max(ultimaVuelta + SONDEO_GUARDA_MS, proximoPermitidoEn);
    if (ahora < hasta) {
      // Dentro de la guarda (o de la espera que pidió el servidor): si algo sigue vivo, ése lee; si no, se programa.
      if (control || temporizador !== null) return;
      temporizador = setTimeout(() => {
        temporizador = null;
        ultimaVuelta = Date.now();
        void ronda();
      }, hasta - ahora);
      return;
    }
    ultimaVuelta = ahora;
    limpiar();
    void ronda();
  }

  function alCambiarVisibilidad() {
    if (oculto()) alOcultar();
    else alMostrar();
  }

  function detener() {
    if (parado) return;
    parado = true;
    alOcultar();
    documento.removeEventListener('visibilitychange', alCambiarVisibilidad);
    documento.removeEventListener('freeze', alOcultar);
    documento.removeEventListener('resume', alMostrar);
    ventana.removeEventListener('pagehide', alOcultar);
    ventana.removeEventListener('pageshow', alMostrar);
    ventana.removeEventListener('online', alMostrar);
  }

  documento.addEventListener('visibilitychange', alCambiarVisibilidad);
  documento.addEventListener('freeze', alOcultar);
  documento.addEventListener('resume', alMostrar);
  ventana.addEventListener('pagehide', alOcultar);
  ventana.addEventListener('pageshow', alMostrar);
  ventana.addEventListener('online', alMostrar);

  // La primera lectura es inmediata si se ve; si nace oculta, espera a verse.
  if (!oculto()) {
    ultimaVuelta = Date.now();
    if (primeraLecturaTrasCada) programar(cada);
    else void ronda();
  }

  return { detener };
}
