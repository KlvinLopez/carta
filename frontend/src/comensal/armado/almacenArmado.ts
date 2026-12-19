import type { AlmacenOrden } from '../orden/almacenOrden';
import { esMiOrden, type MiOrden } from '../orden/servicioOrden';

const CLAVE = 'carta:armado:v1';
/** Lo armado y el momento en que se empezó a mirar el menú, sin tocar medio día, no se conservan. */
export const CADUCIDAD_ARMADO_MS = 12 * 60 * 60 * 1000;
/** AC-42.24: el servidor acota a [0, 120] min; el teléfono también (lectura 9). */
export const MAX_MINUTOS_MENU = 120;

interface Registro {
  /** El `slug` público del restaurante cuyo menú se ve (nunca el código de la mesa ni una llave: AC-42.11). */
  slug: string;
  /** Cuándo empezó a mirar este menú (ms desde 1970). */
  desde: number;
  guardado_en: number;
  orden: MiOrden | null;
}

/**
 * Lo que un teléfono arma **antes de unirse** a una mesa (AC-42.1): la orden y desde cuándo mira el menú. Es un `AlmacenOrden`
 * de la forma de siempre (`useOrden` lo usa con el `slug` donde va el id de la sesión), pero de **un solo lugar**: sólo hay
 * un restaurante a la vez. Así el QR de una llave, que se abre en otra pestaña y no trae el código de ninguna mesa, encuentra
 * lo armado (`leerCualquiera`) y lo sube al unirse; el servidor deja fuera lo que no sea de la mesa a la que entra.
 *
 * Sólo se guardan el `slug`, la orden y las horas: nunca el código de la mesa, las cifras ni el secreto de una llave.
 */
export interface AlmacenArmado extends AlmacenOrden {
  /** Anota que se ve el menú de este restaurante; la primera vez fija desde cuándo se mira. */
  marcarVisto(slug: string): void;
  /** Los minutos que este teléfono lleva mirando el menú, enteros y acotados a [0, 120]. */
  minutosVistos(): number;
  /** Lo armado sea de quien sea (el QR de la llave no sabe de qué restaurante venía): `null` si no hay nada. */
  leerCualquiera(): MiOrden | null;
  /** Ya se unió: lo armado subió y todo lo demás sobra. */
  limpiar(): void;
}

export function crearAlmacenArmado(
  almacen: () => Storage | null = () => (typeof localStorage === 'undefined' ? null : localStorage),
  ahora: () => number = () => Date.now(),
): AlmacenArmado {
  const con = <T,>(f: (s: Storage) => T, valor: T): T => {
    try {
      const s = almacen();
      return s ? f(s) : valor;
    } catch {
      return valor;
    }
  };
  const registro = (s: Storage): Registro | null => {
    const crudo = s.getItem(CLAVE);
    if (!crudo) return null;
    try {
      const v: unknown = JSON.parse(crudo);
      if (typeof v !== 'object' || v === null) throw new Error('forma');
      const { slug, desde, guardado_en: hora, orden } = v as Record<string, unknown>;
      const bien =
        typeof slug === 'string' &&
        slug.length <= 80 &&
        /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) &&
        typeof desde === 'number' &&
        Number.isFinite(desde) &&
        typeof hora === 'number' &&
        Number.isFinite(hora) &&
        ahora() - hora <= CADUCIDAD_ARMADO_MS &&
        hora <= ahora() + 60_000 &&
        desde <= ahora() + 60_000;
      if (!bien) throw new Error('vencido o ajeno');
      return { slug, desde, guardado_en: hora, orden: esMiOrden(orden) && orden.estado === 'armando' ? orden : null };
    } catch {
      s.removeItem(CLAVE);
      return null;
    }
  };
  const poner = (s: Storage, r: Registro) => s.setItem(CLAVE, JSON.stringify({ ...r, guardado_en: ahora() }));
  return {
    leer: (slug) => con((s) => (registro(s)?.slug === slug ? registro(s)!.orden : null), null),
    guardar: (slug, orden) =>
      con((s) => {
        const r = registro(s);
        poner(s, { slug, desde: r?.slug === slug ? r.desde : ahora(), guardado_en: 0, orden });
      }, undefined),
    // Vaciar la orden no es olvidar desde cuándo se mira el menú.
    borrar: (slug) =>
      con((s) => {
        const r = registro(s);
        if (r?.slug === slug) poner(s, { ...r, orden: null });
      }, undefined),
    // Otro restaurante: lo armado y el reloj de la visita anterior no valen.
    purgarOtras: (slug) =>
      con((s) => {
        const r = registro(s);
        if (r && r.slug !== slug) s.removeItem(CLAVE);
      }, undefined),
    marcarVisto: (slug) =>
      con((s) => {
        const r = registro(s);
        if (!r || r.slug !== slug) poner(s, { slug, desde: ahora(), guardado_en: 0, orden: null });
        else poner(s, r);
      }, undefined),
    minutosVistos: () =>
      con((s) => {
        const r = registro(s);
        if (!r) return 0;
        return Math.min(MAX_MINUTOS_MENU, Math.max(0, Math.round((ahora() - r.desde) / 60_000)));
      }, 0),
    leerCualquiera: () => con((s) => registro(s)?.orden ?? null, null),
    limpiar: () => con((s) => s.removeItem(CLAVE), undefined),
  };
}

export const almacenArmadoLocal: AlmacenArmado = crearAlmacenArmado();
