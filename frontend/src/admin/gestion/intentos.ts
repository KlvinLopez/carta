/**
 * Lo que se pidió crear y no se sabe si quedó (T-4.134): la clave del intento y lo mínimo para nombrarlo, nunca un
 * domicilio, un teléfono, un correo ni un código de mesa. Va en `localStorage`, así que lo comparten las pestañas del
 * panel y sobrevive a recargar: con la misma clave el servidor devuelve lo que ya creó y no crea otro.
 *
 * Es de quien lo pidió: se olvida al salir, al cerrarse la sesión y al entrar otra cuenta (`acceso/Sesion.tsx`).
 */
const PREFIJO = 'carta.panel.intento.';
/** Menos que las 24 h que el servidor recuerda la clave (`idempotencia.VIGENCIA`): después, con ella crearía otro. */
export const VIGENCIA_INTENTO_MS = 23 * 60 * 60 * 1000;

export interface Intento {
  clave: string;
  /** `Date.now()` de la primera vez que se mandó. */
  desde: number;
  datos: unknown;
  /** Cuándo se supo que quedó. Sirve a otra pestaña que ya tenía el formulario abierto y no se enteró. */
  quedo?: number;
}

/** Lo que no se pudo guardar: vale mientras dure la página. */
const aqui = new Map<string, string>();

function leer(lugar: string): string | null {
  try {
    return window.localStorage.getItem(PREFIJO + lugar) ?? aqui.get(lugar) ?? null;
  } catch {
    return aqui.get(lugar) ?? null;
  }
}

function borrar(lugar: string): void {
  aqui.delete(lugar);
  try {
    window.localStorage.removeItem(PREFIJO + lugar);
  } catch {
    // sin almacenamiento sólo estaba en la página
  }
}

/** Lo vencido (o con el reloj movido) ya no sirve: se borra aquí. */
export function leerIntento(lugar: string): Intento | null {
  try {
    const v = JSON.parse(leer(lugar) ?? 'null') as Partial<Intento> | null;
    if (!v || typeof v.clave !== 'string' || !v.clave || typeof v.desde !== 'number') return null;
    const edad = Date.now() - v.desde;
    if (edad < 0 || edad >= VIGENCIA_INTENTO_MS) {
      borrar(lugar);
      return null;
    }
    return { clave: v.clave, desde: v.desde, datos: v.datos, ...(typeof v.quedo === 'number' && { quedo: v.quedo }) };
  } catch {
    return null;
  }
}

export function guardarIntento(lugar: string, intento: Intento): void {
  const crudo = JSON.stringify(intento);
  try {
    window.localStorage.setItem(PREFIJO + lugar, crudo);
    aqui.delete(lugar);
  } catch {
    aqui.set(lugar, crudo);
  }
}

/** Sólo si sigue siendo el de esa clave: otra pestaña pudo empezar otro. */
export function olvidarIntento(lugar: string, clave: string): void {
  if (leerIntento(lugar)?.clave === clave) borrar(lugar);
}

export function olvidarIntentos(): void {
  aqui.clear();
  try {
    for (const clave of Object.keys(window.localStorage)) if (clave.startsWith(PREFIJO)) window.localStorage.removeItem(clave);
  } catch {
    // sin almacenamiento no había nada más
  }
}
