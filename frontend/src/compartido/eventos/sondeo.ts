/**
 * Sondeo de una pantalla que **no tiene línea de avisos** (T-3.15): la espera de la solicitud de entrada, cuyo
 * dueño todavía no es miembro y por eso no puede abrir `GET /p/sesion/eventos` (ADR-018, punto 10). Vive junto a
 * `canal.ts` porque es la misma regla: nada con la página oculta.
 *
 * - Pregunta cada `cada` ms (5 s en la solicitud), esperando a que termine la lectura anterior: nunca dos a la vez.
 * - Con la página oculta (`visibilitychange`, `pagehide`, `freeze`) cancela la lectura en vuelo y no deja
 *   temporizador. Al volver a verse, o al volver la red (`online`, `pageshow`, `resume`), lee enseguida; una guarda
 *   de 1 s frena las ráfagas de esos eventos.
 * - Un fallo (429, 5xx, sin red) retrocede al doble, hasta 30 s, o lo que pida `Retry-After`; `detenida` apaga el
 *   sondeo (la pantalla ya sabe qué mostrar); `otra_vez` vuelve a leer sin esperar.
 */
import type { Lectura } from './canal';

export const SONDEO_SOLICITUD_MS = 5000;
export const SONDEO_RETROCESO_MAX_MS = 30_000;
export const SONDEO_GUARDA_MS = 1000;

export interface OpcionesSondeo {
  leer: (etag: string | null, signal: AbortSignal) => Promise<Lectura>;
  cada?: number;
  documento?: Document;
  ventana?: Window;
}

export interface Sondeo {
  detener(): void;
}

export function iniciarSondeo({ leer, cada = SONDEO_SOLICITUD_MS, documento = document, ventana = window }: OpcionesSondeo): Sondeo {
  let parado = false;
  let temporizador: ReturnType<typeof setTimeout> | null = null;
  let control: AbortController | null = null;
  let etag: string | null = null;
  let fallos = 0;
  let ultimaVuelta = -Infinity;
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
        programar(lectura.reintentarEnS ? Math.min(lectura.reintentarEnS * 1000, SONDEO_RETROCESO_MAX_MS) : retroceso);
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
    if (ahora - ultimaVuelta < SONDEO_GUARDA_MS) return;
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
    void ronda();
  }

  return { detener };
}
