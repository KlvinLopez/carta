/**
 * «Contar cómo uso el menú» (AC-48.8, AC-48.9): la elección vive sólo en este teléfono (`carta:conteo:v1`) y vale para
 * cualquier restaurante. **Sólo la lee la cola** (`cola.ts`), que es la única que decide si algo se cuenta.
 *
 * `apagados` sube cada vez que se apaga: con él, otra pestaña sabe que lo que tenía pendiente es de antes de un «no»,
 * aunque ya se haya vuelto a encender cuando le toca mandarlo. `desde` es la hora en que se volvió a encender.
 *
 * Si el teléfono no deja escribir (modo privado), la elección se queda en memoria y dura lo que la página.
 */
export const CLAVE_CONTEO = 'carta:conteo:v1';
/** Encendido de fábrica. Si legal pidiera lo contrario, sólo cambia esto. */
export const CONTAR_DE_FABRICA = true;

export interface EleccionConteo {
  contar: boolean;
  apagados: number;
  /** Cuándo se volvió a encender (ms); `null` si nunca se apagó. */
  desde: number | null;
}

export interface AlmacenConteo {
  leer(): EleccionConteo;
  guardar(contar: boolean, ahoraMs: number): void;
}

const DE_FABRICA: EleccionConteo = { contar: CONTAR_DE_FABRICA, apagados: 0, desde: null };
/** Hay algo guardado que no se entiende: ante la duda no se cuenta. */
const EN_DUDA: EleccionConteo = { contar: false, apagados: 0, desde: null };

function interpretar(crudo: string): EleccionConteo {
  try {
    const dato = JSON.parse(crudo) as { v?: unknown; contar?: unknown; apagados?: unknown; desde?: unknown } | null;
    if (dato?.v !== 1 || typeof dato.contar !== 'boolean' || typeof dato.apagados !== 'number') return EN_DUDA;
    if (dato.desde !== null && typeof dato.desde !== 'number') return EN_DUDA;
    return { contar: dato.contar, apagados: dato.apagados, desde: dato.desde };
  } catch {
    return EN_DUDA;
  }
}

export function crearAlmacenConteo(almacen: () => Pick<Storage, 'getItem' | 'setItem'> = () => window.localStorage): AlmacenConteo {
  let sinGuardar: EleccionConteo | null = null; // sólo si el teléfono no dejó escribir

  function leer(): EleccionConteo {
    if (sinGuardar) return sinGuardar;
    let crudo: string | null;
    try {
      crudo = almacen().getItem(CLAVE_CONTEO);
    } catch {
      return DE_FABRICA;
    }
    return crudo === null ? DE_FABRICA : interpretar(crudo);
  }

  return {
    leer,
    guardar(contar, ahoraMs) {
      const antes = leer();
      const eleccion: EleccionConteo = {
        contar,
        apagados: contar ? antes.apagados : antes.apagados + 1,
        desde: contar && !antes.contar ? ahoraMs : antes.desde,
      };
      try {
        almacen().setItem(CLAVE_CONTEO, JSON.stringify({ v: 1, ...eleccion }));
        sinGuardar = null;
      } catch {
        sinGuardar = eleccion;
      }
    },
  };
}
