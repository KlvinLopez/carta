import type { NotasEscritas } from './nota';
import { esMiOrden, type MiOrden } from './servicioOrden';

const PREFIJO = 'carta:orden:v1:';
/** Una orden guardada que nadie tocó en medio día no se carga: las notas libres no se quedan en el teléfono. */
export const CADUCIDAD_ORDEN_MS = 12 * 60 * 60 * 1000;

/** Lo escrito que se puede creer de un valor guardado: texto, y de un ítem que sigue en la orden. */
export function notasGuardadas(crudo: unknown, orden: MiOrden | null): NotasEscritas {
  if (!orden || typeof crudo !== 'object' || crudo === null || Array.isArray(crudo)) return {};
  const ids = new Set(orden.items.map((i) => i.id));
  return Object.fromEntries(Object.entries(crudo).filter((e): e is [string, string] => ids.has(e[0]) && typeof e[1] === 'string'));
}

/** Dónde se guarda la orden en curso del teléfono (AC-10.3). */
export interface AlmacenOrden {
  leer(sesionId: string): MiOrden | null;
  /** Las notas escritas y sin guardar de esa orden. */
  leerNotas(sesionId: string): NotasEscritas;
  /** La orden y, con ella, lo escrito sin guardar: se guardan y se borran juntas. */
  guardar(sesionId: string, orden: MiOrden, notas?: NotasEscritas): void;
  borrar(sesionId: string): void;
  /** Quita lo guardado de cualquier otra sesión. */
  purgarOtras(sesionId: string): void;
  /** Quita lo vencido o ilegible de cualquier sesión: al abrir la carta sin mesa nadie más lo haría. */
  purgarVencidas(): void;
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
  /** La orden de un valor guardado y sus notas, o `null` si no vale (forma, estado o edad). */
  const leerValor = (crudo: string | null): { orden: MiOrden; notas: NotasEscritas } | null => {
    if (!crudo) return null;
    try {
      const v: unknown = JSON.parse(crudo);
      if (typeof v !== 'object' || v === null) return null;
      const { guardado_en: hora, orden, notas } = v as { guardado_en?: unknown; orden?: unknown; notas?: unknown };
      if (typeof hora !== 'number' || !Number.isFinite(hora) || ahora() - hora > CADUCIDAD_ORDEN_MS || hora > ahora() + 60_000) return null;
      return esMiOrden(orden) && orden.estado === 'armando' ? { orden, notas: notasGuardadas(notas, orden) } : null;
    } catch {
      return null;
    }
  };
  /** Quita del teléfono lo guardado que no vale y, además, lo que diga `sobra`. */
  const purgar = (s: Storage, sobra: (clave: string) => boolean = () => false) => {
    for (const k of Object.keys(s)) {
      if (k.startsWith(PREFIJO) && (sobra(k) || leerValor(s.getItem(k)) === null)) s.removeItem(k);
    }
  };
  return {
    leer: (sesionId) =>
      con((s) => {
        const crudo = s.getItem(PREFIJO + sesionId);
        const valor = leerValor(crudo);
        if (valor === null && crudo !== null) s.removeItem(PREFIJO + sesionId);
        return valor?.orden ?? null;
      }, null),
    leerNotas: (sesionId) => con((s) => leerValor(s.getItem(PREFIJO + sesionId))?.notas ?? {}, {}),
    guardar: (sesionId, orden, notas) =>
      con((s) => s.setItem(PREFIJO + sesionId, JSON.stringify({ guardado_en: ahora(), orden, notas: notas && Object.keys(notas).length > 0 ? notas : undefined })), undefined),
    borrar: (sesionId) => con((s) => s.removeItem(PREFIJO + sesionId), undefined),
    // Lo de otras sesiones y lo vencido o ilegible de cualquiera se va.
    purgarOtras: (sesionId) => con((s) => purgar(s, (k) => k !== PREFIJO + sesionId), undefined),
    purgarVencidas: () => con((s) => purgar(s), undefined),
  };
}

export const almacenOrdenLocal: AlmacenOrden = crearAlmacenOrden();
