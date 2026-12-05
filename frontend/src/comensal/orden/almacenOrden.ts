import { esMiOrden, type MiOrden } from './servicioOrden';

const PREFIJO = 'carta:orden:v1:';
/** Una orden guardada que nadie tocó en medio día no se carga: las notas libres no se quedan en el teléfono. */
export const CADUCIDAD_ORDEN_MS = 12 * 60 * 60 * 1000;

/** Dónde se guarda la orden en curso del teléfono (AC-10.3). */
export interface AlmacenOrden {
  leer(sesionId: string): MiOrden | null;
  guardar(sesionId: string, orden: MiOrden): void;
  borrar(sesionId: string): void;
  /** Quita lo guardado de cualquier otra sesión. */
  purgarOtras(sesionId: string): void;
}

/**
 * `localStorage` con la clave `carta:orden:v1:<sesion_id>`: sin alias ni código de mesa. Sólo se guarda una orden
 * que se arma, con su hora (`guardado_en`); confirmada ya vive en el servidor y se borra. Un valor ilegible, de forma
 * inválida o vencido se descarta y se borra. Un almacén bloqueado o lleno no tumba nada.
 */
export function crearAlmacenOrden(
  almacen: () => Storage | null = () => (typeof localStorage === 'undefined' ? null : localStorage),
  ahora: () => number = () => Date.now(),
): AlmacenOrden {
  const con = <T,>(f: (s: Storage) => T, valor: T): T => {
    try {
      const s = almacen();
      return s ? f(s) : valor;
    } catch {
      return valor;
    }
  };
  /** La orden de un valor guardado, o `null` si no vale (forma, estado o edad). */
  const leerValor = (crudo: string | null): MiOrden | null => {
    if (!crudo) return null;
    try {
      const v: unknown = JSON.parse(crudo);
      if (typeof v !== 'object' || v === null) return null;
      const { guardado_en: hora, orden } = v as { guardado_en?: unknown; orden?: unknown };
      if (typeof hora !== 'number' || !Number.isFinite(hora) || ahora() - hora > CADUCIDAD_ORDEN_MS || hora > ahora() + 60_000) return null;
      return esMiOrden(orden) && orden.estado === 'armando' ? orden : null;
    } catch {
      return null;
    }
  };
  return {
    leer: (sesionId) =>
      con((s) => {
        const crudo = s.getItem(PREFIJO + sesionId);
        const orden = leerValor(crudo);
        if (orden === null && crudo !== null) s.removeItem(PREFIJO + sesionId);
        return orden;
      }, null),
    guardar: (sesionId, orden) => con((s) => s.setItem(PREFIJO + sesionId, JSON.stringify({ guardado_en: ahora(), orden })), undefined),
    borrar: (sesionId) => con((s) => s.removeItem(PREFIJO + sesionId), undefined),
    // Lo de otras sesiones y lo vencido o ilegible de cualquiera se va.
    purgarOtras: (sesionId) =>
      con((s) => {
        for (const k of Object.keys(s)) {
          if (!k.startsWith(PREFIJO)) continue;
          if (k !== PREFIJO + sesionId || leerValor(s.getItem(k)) === null) s.removeItem(k);
        }
      }, undefined),
  };
}

export const almacenOrdenLocal: AlmacenOrden = crearAlmacenOrden();
