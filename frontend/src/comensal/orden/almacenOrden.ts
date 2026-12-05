import type { MiOrden } from "./servicioOrden";

const PREFIJO = "carta:orden:v1:";

/** Dónde se guarda la orden en curso del teléfono (AC-10.3). */
export interface AlmacenOrden {
  leer(sesionId: string): MiOrden | null;
  guardar(sesionId: string, orden: MiOrden): void;
  borrar(sesionId: string): void;
  /** Quita lo guardado de cualquier otra sesión. */
  purgarOtras(sesionId: string): void;
}

function esOrdenGuardada(v: unknown): v is MiOrden {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.id === "string" &&
    o.estado === "armando" &&
    typeof o.subtotal === "number" &&
    Array.isArray(o.items)
  );
}

/**
 * `localStorage` con la clave `carta:orden:v1:<sesion_id>`: sin alias ni código de mesa. Sólo se guarda una orden
 * que se arma; confirmada ya vive en el servidor y se borra. Un almacén bloqueado o lleno no tumba nada.
 */
export function crearAlmacenOrden(
  almacen: () => Storage | null = () =>
    typeof localStorage === "undefined" ? null : localStorage,
): AlmacenOrden {
  const con = <T>(f: (s: Storage) => T, valor: T): T => {
    try {
      const s = almacen();
      return s ? f(s) : valor;
    } catch {
      return valor;
    }
  };
  return {
    leer: (sesionId) =>
      con((s) => {
        const crudo = s.getItem(PREFIJO + sesionId);
        if (!crudo) return null;
        try {
          const v: unknown = JSON.parse(crudo);
          return esOrdenGuardada(v) ? v : null;
        } catch {
          return null;
        }
      }, null),
    guardar: (sesionId, orden) =>
      con(
        (s) => s.setItem(PREFIJO + sesionId, JSON.stringify(orden)),
        undefined,
      ),
    borrar: (sesionId) =>
      con((s) => s.removeItem(PREFIJO + sesionId), undefined),
    purgarOtras: (sesionId) =>
      con((s) => {
        for (const k of Object.keys(s))
          if (k.startsWith(PREFIJO) && k !== PREFIJO + sesionId)
            s.removeItem(k);
      }, undefined),
  };
}

export const almacenOrdenLocal: AlmacenOrden = crearAlmacenOrden();
