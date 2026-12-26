import { notasGuardadas, type AlmacenOrden } from '../orden/almacenOrden';
import type { NotasEscritas } from '../orden/nota';
import { esMiOrden, type MiOrden } from '../orden/servicioOrden';

const CLAVE = 'carta:armado:v1';
/** Lo armado y el momento en que se empezó a mirar el menú, sin tocar medio día, no se conservan. */
export const CADUCIDAD_ARMADO_MS = 12 * 60 * 60 * 1000;
/** AC-42.24: el servidor acota a [0, 120] min; el teléfono también (lectura 9). */
export const MAX_MINUTOS_MENU = 120;

interface Registro {
  /** El `slug` público del restaurante cuyo menú se ve (nunca el código de la mesa ni una llave: AC-42.11). */
  slug: string;
  /** Cuándo empezó a mirar este menú (ms desde 1970); `null` si ya se unió y no hay visita en curso. */
  desde: number | null;
  guardado_en: number;
  orden: MiOrden | null;
  /** Lo escrito en las notas y aún sin guardar en la orden. */
  notas?: NotasEscritas;
  /** Huella de la mesa escaneada (`marcaDeMesa`), nunca su código; falta en los registros de antes. */
  mesa?: string;
}

const FORMA_MARCA = /^[0-9a-f]{1,14}$/;

/**
 * Lo que un teléfono arma **antes de unirse** a una mesa (AC-42.1): la orden y desde cuándo mira el menú. Es un `AlmacenOrden`
 * de la forma de siempre (`useOrden` lo usa con el `slug` donde va el id de la sesión), pero de **un solo lugar**: sólo hay
 * un restaurante a la vez. Así el QR de una llave, que se abre en otra pestaña y no trae el código de ninguna mesa, encuentra
 * lo armado (`leerCualquiera`) y lo sube al unirse; el servidor deja fuera lo que no sea de la mesa a la que entra.
 *
 * Sólo se guardan el `slug`, la orden, las notas a medias, las horas y la huella de la mesa escaneada: nunca el código de la mesa, las cifras ni el
 * secreto de una llave. La huella es lo que deja enseñar sin red la copia del menú, y sólo por esa mesa (T-4.36). Es **una**: la
 * de la última mesa escaneada.
 */
export interface AlmacenArmado extends AlmacenOrden {
  /**
   * Anota que se ve el menú de este restaurante (y por qué mesa); la primera vez fija desde cuándo se mira. Con una orden ya
   * guardada no alarga su caducidad: las 12 h cuentan desde el último cambio de la orden (un teléfono puede ser de varios).
   */
  marcarVisto(slug: string, mesa?: string): void;
  /** El `slug` del menú que se vio al escanear la mesa de esta huella; `null` si no es la que se escaneó. */
  slugVisto(mesa: string): string | null;
  /** Olvida la huella, sin tocar lo demás, sólo si es la guardada: la de otra mesa no se toca. */
  olvidarMesa(mesa: string): void;
  /** Los minutos que este teléfono lleva mirando el menú, enteros y acotados a [0, 120]. */
  minutosVistos(): number;
  /** Lo armado sea de quien sea (el QR de la llave no sabe de qué restaurante venía): `null` si no hay nada. */
  leerCualquiera(): MiOrden | null;
  /** Lo escrito sin guardar de eso mismo. */
  notasDeCualquiera(): NotasEscritas;
  /** Ya se unió: lo armado subió y la visita terminó; sólo queda la huella de la mesa. */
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
      const { slug, desde, guardado_en: hora, orden, notas, mesa } = v as Record<string, unknown>;
      const bien =
        typeof slug === 'string' &&
        slug.length <= 80 &&
        /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) &&
        (desde === null || (typeof desde === 'number' && Number.isFinite(desde) && desde <= ahora() + 60_000)) &&
        typeof hora === 'number' &&
        Number.isFinite(hora) &&
        ahora() - hora <= CADUCIDAD_ARMADO_MS &&
        hora <= ahora() + 60_000;
      if (!bien) throw new Error('vencido o ajeno');
      const armada = esMiOrden(orden) && orden.estado === 'armando' ? orden : null;
      return {
        slug,
        desde,
        guardado_en: hora,
        orden: armada,
        notas: notasGuardadas(notas, armada),
        mesa: typeof mesa === 'string' && FORMA_MARCA.test(mesa) ? mesa : undefined,
      };
    } catch {
      s.removeItem(CLAVE);
      return null;
    }
  };
  const poner = (s: Storage, r: Registro) => s.setItem(CLAVE, JSON.stringify({ ...r, guardado_en: ahora() }));
  return {
    leer: (slug) => con((s) => (registro(s)?.slug === slug ? registro(s)!.orden : null), null),
    leerNotas: (slug) =>
      con((s) => {
        const r = registro(s);
        return r?.slug === slug ? (r.notas ?? {}) : {};
      }, {}),
    guardar: (slug, orden, notas) =>
      con((s) => {
        const r = registro(s);
        const mismo = r?.slug === slug ? r : null;
        poner(s, { slug, desde: mismo?.desde ?? ahora(), guardado_en: 0, orden, notas, mesa: mismo?.mesa });
      }, undefined),
    // Vaciar la orden no es olvidar desde cuándo se mira el menú.
    borrar: (slug) =>
      con((s) => {
        const r = registro(s);
        if (r?.slug === slug) poner(s, { ...r, orden: null, notas: undefined });
      }, undefined),
    // Leer ya descarta lo vencido o ilegible.
    purgarVencidas: () => con((s) => void registro(s), undefined),
    // Otro restaurante: lo armado y el reloj de la visita anterior no valen.
    purgarOtras: (slug) =>
      con((s) => {
        const r = registro(s);
        if (r && r.slug !== slug) s.removeItem(CLAVE);
      }, undefined),
    marcarVisto: (slug, mesa) =>
      con((s) => {
        const r = registro(s);
        if (!r || r.slug !== slug) return poner(s, { slug, desde: ahora(), guardado_en: 0, orden: null, mesa });
        const visto = { ...r, desde: r.desde ?? ahora(), mesa: mesa ?? r.mesa };
        if (r.orden) s.setItem(CLAVE, JSON.stringify(visto));
        else poner(s, visto);
      }, undefined),
    slugVisto: (mesa) =>
      con((s) => {
        const r = registro(s);
        return r?.mesa === mesa ? r.slug : null;
      }, null),
    olvidarMesa: (mesa) =>
      con((s) => {
        const r = registro(s);
        if (!r?.mesa || r.mesa !== mesa) return;
        // Sin visita ni orden no queda nada que guardar. Si queda, su caducidad no se alarga.
        if (r.desde === null && r.orden === null) s.removeItem(CLAVE);
        else s.setItem(CLAVE, JSON.stringify({ ...r, mesa: undefined }));
      }, undefined),
    minutosVistos: () =>
      con((s) => {
        const desde = registro(s)?.desde;
        if (desde === null || desde === undefined) return 0;
        return Math.min(MAX_MINUTOS_MENU, Math.max(0, Math.round((ahora() - desde) / 60_000)));
      }, 0),
    leerCualquiera: () => con((s) => registro(s)?.orden ?? null, null),
    notasDeCualquiera: () => con((s) => registro(s)?.notas ?? {}, {}),
    limpiar: () =>
      con((s) => {
        const r = registro(s);
        if (r?.mesa) poner(s, { slug: r.slug, desde: null, guardado_en: 0, orden: null, mesa: r.mesa });
        else s.removeItem(CLAVE);
      }, undefined),
  };
}

export const almacenArmadoLocal: AlmacenArmado = crearAlmacenArmado();
