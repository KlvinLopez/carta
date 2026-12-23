import type { SesionEstado } from '../entrada/servicio';

/** Cómo se nombra a cada quien de la mesa: «Ana», o «Ana ●2» si hay dos (AC-31.9). El mismo número que ve el mesero. */
export type Nombres = ReadonlyMap<string, string>;

const igualar = (alias: string | null | undefined) => (alias ?? 'Comensal').toLocaleLowerCase('es');

/**
 * La regla del servidor (`app/services/comanda.py`): cuenta a quienes siguen en la mesa o dejaron en ella su cuenta, en el
 * orden en que entraron (que es el de `miembros`), y numera sólo los nombres repetidos.
 */
export function nombresDeLaMesa(miembros: SesionEstado['miembros']): Nombres {
  const veces = new Map<string, number>();
  for (const m of miembros) veces.set(igualar(m.alias), (veces.get(igualar(m.alias)) ?? 0) + 1);
  const van = new Map<string, number>();
  return new Map(
    miembros.map((m) => {
      const alias = m.alias ?? 'Comensal';
      if ((veces.get(igualar(m.alias)) ?? 0) < 2) return [m.id, alias];
      const numero = (van.get(igualar(m.alias)) ?? 0) + 1;
      van.set(igualar(m.alias), numero);
      // Espacio que no se parte: a 320 px el número no se queda solo en el renglón siguiente.
      return [m.id, `${alias}\u00a0●${numero}`];
    }),
  );
}

/** «Ana ●1» si mi nombre es el de alguna de las cuentas que quedaron (se llama por su número a «tú» también); si no, `null`. */
export function miNombreRepetido(estado: SesionEstado, deCuentas: readonly { alias: string | null }[]): string | null {
  const yo = estado.miembros.find((m) => m.id === estado.yo);
  if (!yo || !deCuentas.some((c) => igualar(c.alias) === igualar(yo.alias))) return null;
  return nombresDeLaMesa(estado.miembros).get(yo.id) ?? null;
}
