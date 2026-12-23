const PREFIJO = 'carta:cierre:v1:';
/** Lo que dura el pase del comensal sin usarse (supuesto): una marca más vieja no es de esta visita. */
export const CADUCIDAD_CIERRE_MS = 24 * 60 * 60 * 1000;

/** Lo que el teléfono recuerda de un cierre de cuenta hecho por el personal (AC-29.19). */
export interface MarcaDeCierre {
  /** `cerrada.en`: cada cierre tiene la suya, así que reabrir y volver a cerrar es otro. */
  en: string;
  /** La persona ya cerró la hoja: no vuelve a abrirse sola. */
  visto: boolean;
  /** Había algo que se armaba y no llegó a pedirse. */
  sinPedir: boolean;
}

export interface AlmacenCierre {
  leer(sesionId: string): MarcaDeCierre | null;
  guardar(sesionId: string, marca: MarcaDeCierre): void;
  borrar(sesionId: string): void;
  /** Al entrar en una sesión: quita la de cualquier otra y lo que ya no vale. */
  purgarOtras(sesionId: string): void;
}

/**
 * `localStorage` con la clave `carta:cierre:v1:<sesion_id>`: la hora del cierre, dos sí o no y cuándo se guardó; sin alias,
 * sin código de mesa y sin nada de quién es. Se borra al cerrarse la mesa con la app abierta, al entrar en otra sesión o al
 * leerla pasadas 24 h; si la persona no vuelve a abrir Carta en ese navegador, se queda. Un almacén bloqueado no tumba
 * nada: sólo se puede volver a abrir tras recargar.
 */
export function crearAlmacenCierre(
  almacen: () => Storage | null = () => (typeof localStorage === 'undefined' ? null : localStorage),
  ahora: () => number = () => Date.now(),
): AlmacenCierre {
  const con = <T,>(f: (s: Storage) => T, valor: T): T => {
    try {
      const s = almacen();
      return s ? f(s) : valor;
    } catch {
      return valor;
    }
  };
  /** La marca de un valor guardado, o `null` si no vale (forma o edad). */
  const leerValor = (crudo: string | null): MarcaDeCierre | null => {
    try {
      const v: unknown = JSON.parse(crudo ?? 'null');
      if (typeof v !== 'object' || v === null) return null;
      const { en, visto, sinPedir, guardado_en: hora } = v as Record<string, unknown>;
      if (typeof en !== 'string' || typeof hora !== 'number' || ahora() - hora > CADUCIDAD_CIERRE_MS) return null;
      return { en, visto: visto === true, sinPedir: sinPedir === true };
    } catch {
      return null;
    }
  };
  return {
    leer: (sesionId) =>
      con((s) => {
        const crudo = s.getItem(PREFIJO + sesionId);
        const marca = leerValor(crudo);
        if (marca === null && crudo !== null) s.removeItem(PREFIJO + sesionId);
        return marca;
      }, null),
    guardar: (sesionId, marca) => con((s) => s.setItem(PREFIJO + sesionId, JSON.stringify({ ...marca, guardado_en: ahora() })), undefined),
    borrar: (sesionId) => con((s) => s.removeItem(PREFIJO + sesionId), undefined),
    purgarOtras: (sesionId) =>
      con((s) => {
        for (const k of Object.keys(s)) {
          if (!k.startsWith(PREFIJO)) continue;
          if (k !== PREFIJO + sesionId || leerValor(s.getItem(k)) === null) s.removeItem(k);
        }
      }, undefined),
  };
}

export const almacenCierreLocal: AlmacenCierre = crearAlmacenCierre();
