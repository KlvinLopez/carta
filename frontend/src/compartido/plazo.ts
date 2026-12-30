import { ErrorApi, ESTADO_SIN_RED } from './http';

/** Cuánto se espera una respuesta del panel (y de «Carta Avisos») antes de darla por perdida [supuesto, ronda de T-4.46]. */
export const PLAZO_MS = 15_000;
const PLAZO_VENCIDO = 'PLAZO_VENCIDO';

export const vencio = (error: unknown) => error instanceof ErrorApi && error.codigo === PLAZO_VENCIDO;

/** Espera como mucho `plazo`: después corta la petición y falla como si no hubiera respuesta. */
export function conPlazo<T>(pedir: (signal: AbortSignal) => Promise<T>, exterior?: AbortSignal, plazo = PLAZO_MS): Promise<T> {
  const control = new AbortController();
  const cortar = () => control.abort();
  exterior?.addEventListener('abort', cortar);
  return new Promise<T>((resolver, rechazar) => {
    const reloj = setTimeout(() => {
      rechazar(new ErrorApi(ESTADO_SIN_RED, PLAZO_VENCIDO, 'Carta tardó demasiado en responder. Inténtalo de nuevo.'));
      cortar();
    }, plazo);
    void pedir(control.signal)
      .then(resolver, rechazar)
      .finally(() => {
        clearTimeout(reloj);
        exterior?.removeEventListener('abort', cortar);
      });
  });
}
