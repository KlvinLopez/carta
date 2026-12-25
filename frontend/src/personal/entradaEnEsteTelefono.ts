/**
 * El teléfono no puede leer la cookie de la persona (`HttpOnly`): recuerda cuándo se entró con PIN en él, y sólo
 * entonces abre el piso sin preguntar (T-4.69). Sin esa marca el primer paso es la lista de nombres, que no pide persona.
 * Guarda el restaurante y la hora: nunca quién, ni el PIN. No autoriza nada: el servidor decide con sus cookies.
 */
const CLAVE = 'carta:personal:v1';

/** Lo que dura `carta_personal` desde que se entra; no se renueva (`app/core/seguridad.py`, atada por prueba). */
export const VIGENCIA_ENTRADA_MS = 12 * 60 * 60 * 1000;

export function anotarEntrada(slug: string, ahora = Date.now()): void {
  try {
    window.localStorage.setItem(CLAVE, JSON.stringify({ slug, desde: ahora }));
  } catch {
    // Almacenamiento bloqueado o lleno: la próxima carga pide el PIN.
  }
}

export function hayEntradaVigente(slug: string, ahora = Date.now()): boolean {
  try {
    const marca = JSON.parse(window.localStorage.getItem(CLAVE) ?? 'null') as { slug?: unknown; desde?: unknown } | null;
    if (marca?.slug !== slug || typeof marca.desde !== 'number') return false;
    const pasado = ahora - marca.desde;
    // Con el reloj movido hacia atrás la cuenta no dice nada.
    return pasado >= 0 && pasado < VIGENCIA_ENTRADA_MS;
  } catch {
    return false;
  }
}

export function olvidarEntrada(): void {
  try {
    window.localStorage.removeItem(CLAVE);
  } catch {
    // Sin almacenamiento no había marca.
  }
}
