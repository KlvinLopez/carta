/**
 * La propina del comensal (Spec 001, US-37). Es un dato **declarado**, nunca un cobro (AC-37.9): el teléfono
 * la calcula sobre el consumo que dice el servidor (AC-37.4, nunca sobre otra propina) y sólo manda el monto
 * en centavos al cerrar la cuenta o al cambiarla (AC-37.5, AC-37.8). Antes de cerrar la cuenta no viaja nada
 * (regla dura 10): el porcentaje por defecto vive únicamente en `carta:propina:v1`.
 */

/** Lo mismo que `PROPINA_MAXIMA_CENTAVOS` de `app/schemas/ciclo.py`. */
export const PROPINA_MAXIMA_CENTAVOS = 100_000_000;
export const PORCENTAJES_RAPIDOS = [10, 15, 20] as const;
const CLAVE = 'carta:propina:v1';

/** Lo que el comensal eligió en el checkout. `null` (sin elegir) no es lo mismo que «sin propina». */
export type EleccionPropina = { tipo: 'porcentaje'; porcentaje: number } | { tipo: 'monto'; centavos: number } | { tipo: 'ninguna' };

/** Lo que guarda el teléfono: sólo el porcentaje por defecto (0 = «sin propina»), sin nada de la persona. */
export interface AlmacenPropina {
  /** `null` mientras no haya elegido: no hay ninguna propina preseleccionada (AC-37.1). */
  leer(): number | null;
  guardar(porcentaje: number): void;
  olvidar(): void;
}

const valido = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 100;

export function crearAlmacenPropina(almacen: () => Storage | null = () => (typeof window === 'undefined' ? null : window.localStorage)): AlmacenPropina {
  return {
    leer() {
      try {
        const crudo = almacen()?.getItem(CLAVE);
        if (!crudo) return null;
        const dato: unknown = JSON.parse(crudo);
        // Cualquiera pudo tocar el almacenamiento: algo que no sea `{ v: 1, porcentaje: entero 0–100 }` se ignora.
        if (typeof dato === 'object' && dato !== null && (dato as { v?: unknown }).v === 1 && valido((dato as { porcentaje?: unknown }).porcentaje)) {
          return (dato as { porcentaje: number }).porcentaje;
        }
        return null;
      } catch {
        return null;
      }
    },
    guardar(porcentaje) {
      if (!valido(porcentaje)) return;
      try {
        almacen()?.setItem(CLAVE, JSON.stringify({ v: 1, porcentaje }));
      } catch {
        // Sin almacenamiento (modo privado): la elección sólo vale en esta pantalla.
      }
    },
    olvidar() {
      try {
        almacen()?.removeItem(CLAVE);
      } catch {
        // nada que olvidar
      }
    },
  };
}

export const almacenPropinaLocal = crearAlmacenPropina();

/** El porcentaje guardado como elección inicial del checkout: `null` si nunca eligió (AC-37.1). */
export function eleccionInicial(porcentajeGuardado: number | null): EleccionPropina | null {
  if (porcentajeGuardado === null) return null;
  return porcentajeGuardado === 0 ? { tipo: 'ninguna' } : { tipo: 'porcentaje', porcentaje: porcentajeGuardado };
}

/** Propina en centavos sobre el **consumo** (AC-37.4); `null` si todavía no eligió. Nunca negativa ni sobre el tope. */
export function calcularPropina(consumoCentavos: number, eleccion: EleccionPropina | null): number | null {
  if (eleccion === null) return null;
  const crudo =
    eleccion.tipo === 'porcentaje' ? Math.round((consumoCentavos * eleccion.porcentaje) / 100) : eleccion.tipo === 'monto' ? eleccion.centavos : 0;
  return Math.min(Math.max(0, crudo), PROPINA_MAXIMA_CENTAVOS);
}

/** «45», «45.5», «45,50» → centavos; `null` si no es un monto en pesos con hasta dos decimales. */
export function montoACentavos(texto: string): number | null {
  const limpio = texto.trim().replace(',', '.');
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(limpio)) return null;
  const centavos = Math.round(Number(limpio) * 100);
  return centavos <= PROPINA_MAXIMA_CENTAVOS ? centavos : null;
}

/** «15» → 15 (porcentaje entero de 0 a 100); `null` si no lo es. */
export function porcentajeValido(texto: string): number | null {
  const limpio = texto.trim();
  if (!/^\d{1,3}$/.test(limpio)) return null;
  const n = Number(limpio);
  return n <= 100 ? n : null;
}

/** Por qué un monto escrito no vale: no tiene la forma de un monto en pesos, o pasa del máximo que acepta el servidor. */
export function errorDeMonto(texto: string): 'formato' | 'maximo' {
  const limpio = texto.trim().replace(',', '.');
  return /^\d+(\.\d{1,2})?$/.test(limpio) && Number(limpio) * 100 > PROPINA_MAXIMA_CENTAVOS ? 'maximo' : 'formato';
}
