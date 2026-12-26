import { ErrorApi } from '../../compartido/http';

/** Cuánto esperar, en palabras, a partir de los segundos de `Retry-After` (T-4.1). */
export function esperaEnPalabras(segundos: number): string {
  if (segundos >= 6 * 3600) return 'Podrás volver a intentarlo mañana.';
  if (segundos >= 3600) {
    const horas = Math.round(segundos / 3600);
    return `Podrás volver a intentarlo en ${horas === 1 ? 'una hora' : `unas ${horas} horas`}.`;
  }
  if (segundos >= 60) {
    const minutos = Math.ceil(segundos / 60);
    return `Podrás volver a intentarlo en ${minutos === 1 ? 'un minuto' : `${minutos} minutos`}.`;
  }
  const s = Math.max(1, Math.ceil(segundos));
  return `Podrás volver a intentarlo en ${s === 1 ? 'un segundo' : `${s} segundos`}.`;
}

/**
 * Texto de un error de la API para mostrarlo al operador: el mensaje de la envoltura, nunca `detail`.
 * Un 429 (límite de `/admin` o cuota de importaciones, T-4.1) dice además cuánto esperar con su `Retry-After`.
 */
export function mensajeDe(error: unknown, porDefecto: string): string {
  if (!(error instanceof ErrorApi) || !error.message) return porDefecto;
  if (error.estado === 429 && error.reintentarEn !== null && error.reintentarEn > 0) {
    return `${error.message} ${esperaEnPalabras(error.reintentarEn)}`;
  }
  return error.message;
}

/** `true` si el error es un aborto de la petición (la pantalla se cerró): no hay nada que mostrar. */
export function fueAbortado(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

/** Lo que el servidor dice de un campo concreto (`detalles.errores[]`), si lo dijo. */
export function errorDeCampo(error: unknown, campo: string): string | null {
  if (!(error instanceof ErrorApi)) return null;
  const errores = error.detalles['errores'];
  if (!Array.isArray(errores)) return null;
  for (const item of errores as unknown[]) {
    if (typeof item !== 'object' || item === null) continue;
    const { campo: ruta, mensaje } = item as { campo?: unknown; mensaje?: unknown };
    if (typeof ruta === 'string' && typeof mensaje === 'string' && ruta.split('.').includes(campo)) return mensaje;
  }
  return null;
}

/** El `tipo` del primer error de `detalles.errores[]` (p. ej. `limite_de_mesas`). */
export function tipoDeError(error: unknown): string | null {
  if (!(error instanceof ErrorApi)) return null;
  const errores = error.detalles['errores'];
  if (!Array.isArray(errores)) return null;
  const primero = (errores as unknown[])[0];
  const tipo = typeof primero === 'object' && primero !== null ? (primero as { tipo?: unknown }).tipo : null;
  return typeof tipo === 'string' ? tipo : null;
}

export { largoEnPuntos } from '../../compartido/letras';

/** El servidor no aplicó nada (503, 408, 429 o la red cayó): el PIN tecleado sigue valiendo para reintentar. */
export function noSeAplico(error: unknown): boolean {
  return (
    error instanceof ErrorApi &&
    (error.estado === 0 || error.estado === 503 || error.estado === 408 || error.estado === 429)
  );
}

/** Un 4xx: el servidor contestó que no. Con 408 o 429, sin red, con un 5xx o con algo ilegible, no se sabe. */
export const dijoQueNo = (error: unknown): error is ErrorApi =>
  error instanceof ErrorApi && error.estado >= 400 && error.estado < 500 && error.estado !== 408 && error.estado !== 429;

export const sinSaber = (boton: string) => `No sabemos si se guardó. Toca «${boton}» otra vez para asegurarte.`;
