import type { components } from '../../compartido/api';

export type SinMovimiento = components['schemas']['MesasSinMovimiento'];
export type CambiosSinMovimiento = components['schemas']['MesasSinMovimientoCambios'];
export type ClaveZona = keyof SinMovimiento['sonidos'];
type CampoMinutos = `${ClaveZona}_min`;

export const campoDe = (clave: ClaveZona): CampoMinutos => `${clave}_min`;

/**
 * Las cuatro zonas, de menor a mayor: el orden en que van siempre los tiempos. Los nombres y los mensajes son los del
 * servidor (`app/services/sin_movimiento.py` y `app/schemas/sin_movimiento.py`): lo que el dueño lee antes de guardar es
 * lo mismo que le contestaría el 422. Los ata `tests/unit/test_textos_sin_movimiento.py`.
 */
export const ZONAS_SIN_MOVIMIENTO: { clave: ClaveZona; nombre: string; tras: string; ayuda?: string }[] = [
  { clave: 'amarillo', nombre: 'Amarillo', tras: 'del amarillo' },
  { clave: 'rojo', nombre: 'Rojo', tras: 'del rojo' },
  { clave: 'revisar', nombre: 'Revisar', tras: 'de revisar', ayuda: 'Ya conviene acercarse a la mesa.' },
  {
    clave: 'cerrar_primero',
    nombre: 'Cerrar primero',
    tras: 'de cerrar primero',
    ayuda: 'A quien vaya a dar la entrada en esa mesa, la app le propone cerrarla primero.',
  },
];

/** Tope de `MesasSinMovimientoCambios`; una prueba lo ata al contrato. */
export const MAX_MINUTOS = 720;
export const MENSAJE_MINUTOS = 'Escribe los minutos con un número entero, de 1 a 720.';
export const mensajeDeOrden = (nombre: string, tras: string, minutos: number) =>
  `${nombre} va después ${tras}, que está en ${minutos} min.`;

export const AVISO_APP_CERRADA = 'Con la app del personal cerrada no suena nada.';
/**
 * Hoy la app del personal todavía no suena ni avisa al llegar a «Revisar»: eso es T-4.56, que **quita esta frase** en su
 * PR. Las dos tareas llegan juntas a producción; mientras tanto, en staging, esta pantalla no promete lo que no hay.
 */
export const AVISO_TODAVIA_NO = '«Revisar» y los sonidos se guardan desde hoy y empezarán a funcionar con la próxima versión de la app del personal.';

/**
 * Sólo lo que el dueño ha cambiado; lo demás se lee siempre de lo guardado, que puede cambiar debajo (otra persona).
 * Escribir algo y devolverlo a como estaba no es un cambio (`editado` lo quita): si contara, guardar regresaría lo que
 * otra persona haya puesto después.
 */
export interface Ediciones {
  minutos: Partial<Record<ClaveZona, string>>;
  sonidos: Partial<Record<ClaveZona, boolean>>;
}
export const SIN_EDICIONES: Ediciones = { minutos: {}, sonidos: {} };

/** `e` con un renglón más editado, y sin los que quedan igual a lo guardado. */
export function editado(guardado: SinMovimiento, e: Ediciones, parte: Partial<Ediciones>): Ediciones {
  const minutos = { ...e.minutos, ...parte.minutos };
  const sonidos = { ...e.sonidos, ...parte.sonidos };
  for (const { clave } of ZONAS_SIN_MOVIMIENTO) {
    if (minutosDe(minutos[clave] ?? '') === guardado[campoDe(clave)]) delete minutos[clave];
    if (sonidos[clave] === guardado.sonidos[clave]) delete sonidos[clave];
  }
  return { minutos, sonidos };
}

/** Lo contrario del cuerpo del `PATCH`: con qué ediciones se llegó a él. */
export function edicionesDe(cuerpo: CambiosSinMovimiento): Ediciones {
  const minutos: Ediciones['minutos'] = {};
  for (const { clave } of ZONAS_SIN_MOVIMIENTO) {
    const valor = cuerpo[campoDe(clave)];
    if (valor !== undefined) minutos[clave] = String(valor);
  }
  return { minutos, sonidos: { ...cuerpo.sonidos } };
}

/** Los minutos escritos, o `null` si no son un entero de 1 a 720. */
export function minutosDe(texto: string): number | null {
  const limpio = texto.trim();
  if (!/^[0-9]{1,6}$/.test(limpio)) return null;
  const n = Number(limpio);
  return n >= 1 && n <= MAX_MINUTOS ? n : null;
}

export const textoDe = (guardado: SinMovimiento, e: Ediciones, clave: ClaveZona): string =>
  e.minutos[clave] ?? String(guardado[campoDe(clave)]);
export const suenaDe = (guardado: SinMovimiento, e: Ediciones, clave: ClaveZona): boolean =>
  e.sonidos[clave] ?? guardado.sonidos[clave];

export interface ErrorDeZona {
  mensaje: string;
  /** Choca con un tiempo que el dueño no cambió aquí: antes de decirlo hay que leer si sigue siendo ése. */
  conLoGuardado: boolean;
}
export type ErroresDeZona = Partial<Record<ClaveZona, ErrorDeZona>>;

/**
 * El error de cada renglón. El de orden es siempre de la zona que va **después**, como en el servidor, y sólo se dice
 * si los dos tiempos se entienden.
 */
export function erroresSinMovimiento(guardado: SinMovimiento, e: Ediciones): ErroresDeZona {
  const errores: ErroresDeZona = {};
  let anterior: { clave: ClaveZona; minutos: number | null; tras: string } | null = null;
  for (const { clave, nombre, tras } of ZONAS_SIN_MOVIMIENTO) {
    const minutos = minutosDe(textoDe(guardado, e, clave));
    if (minutos === null) errores[clave] = { mensaje: MENSAJE_MINUTOS, conLoGuardado: false };
    else if (anterior && anterior.minutos !== null && minutos <= anterior.minutos) {
      const conLoGuardado = e.minutos[clave] === undefined || e.minutos[anterior.clave] === undefined;
      errores[clave] = { mensaje: mensajeDeOrden(nombre, anterior.tras, anterior.minutos), conLoGuardado };
    }
    anterior = { clave, minutos, tras };
  }
  return errores;
}

/**
 * El cuerpo del `PATCH`: sólo lo que cambió de verdad. Unos minutos que no se entienden cuentan como cambio, sin valor.
 * Lo que va en `enDuda` (se mandó y no se sabe si quedó) se manda siempre, aunque se vea igual a lo guardado: el servidor
 * puede tener otra cosa.
 */
export function cambiosSinMovimiento(
  guardado: SinMovimiento,
  e: Ediciones,
  enDuda: CambiosSinMovimiento = {},
): { hay: boolean; cuerpo: CambiosSinMovimiento } {
  const cuerpo: CambiosSinMovimiento = {};
  const sonidos: NonNullable<CambiosSinMovimiento['sonidos']> = {};
  let hay = false;
  for (const { clave } of ZONAS_SIN_MOVIMIENTO) {
    const minutos = minutosDe(textoDe(guardado, e, clave));
    if (minutos !== guardado[campoDe(clave)] || enDuda[campoDe(clave)] !== undefined) {
      hay = true;
      if (minutos !== null) cuerpo[campoDe(clave)] = minutos;
    }
    const suena = suenaDe(guardado, e, clave);
    if (suena !== guardado.sonidos[clave] || enDuda.sonidos?.[clave] !== undefined) {
      hay = true;
      sonidos[clave] = suena;
    }
  }
  if (Object.keys(sonidos).length > 0) cuerpo.sonidos = sonidos;
  return { hay, cuerpo };
}

/** ¿Lo guardado ya es lo que se mandó? */
export const yaQuedo = (guardado: SinMovimiento, cuerpo: CambiosSinMovimiento): boolean =>
  ZONAS_SIN_MOVIMIENTO.every(
    ({ clave }) =>
      (cuerpo[campoDe(clave)] ?? guardado[campoDe(clave)]) === guardado[campoDe(clave)] &&
      (cuerpo.sonidos?.[clave] ?? guardado.sonidos[clave]) === guardado.sonidos[clave],
  );
