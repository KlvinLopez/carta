/**
 * A quién se espera para mandar la orden de la mesa (T-4.148, AC-29.2). Lo usan la fila de la gente, el pie de «Mi mesa» y la
 * barra del menú: cada una pinta lo suyo y ninguna vuelve a decidir quién falta ni cómo se le nombra.
 */
import { nombresDeLaMesa } from '../cuenta/nombres';
import type { SesionEstado } from '../entrada/servicio';
import { enLista } from '../orden/textos';

/**
 * Cuántos se nombran antes de decir sólo cuántos faltan, contando «tú» [supuesto: tres nombres caben en dos renglones a 320 px
 * con la letra normal; lo confirma Calvin con las capturas].
 */
export const NOMBRES_QUE_CABEN = 3;

/** AC-11.6: «N de M listos» sólo dice algo antes de la primera comanda o con algo sin enviar; salida la ronda, vuelve a 0. */
export const hayQueContar = (estado: SesionEstado): boolean => (estado.comandas ?? []).length === 0 || estado.miembros.some((m) => (m.items?.length ?? 0) > 0);

export interface AQuienSeEspera {
  /** Quienes detienen la orden, en el orden de la mesa; la persona de este teléfono, si es una de ellas, al final. */
  ids: string[];
  /** «Falta Carla», «Faltan Beto y tú», «Faltas tú», «Faltan 4 y tú»; `null` si no falta nadie. */
  frase: string | null;
  /** Lo mismo sin la persona de este teléfono, para «Esperando a …»: «Carla», «Beto y Carla», «4 personas»; `null` si nadie más. */
  otros: string | null;
}

/**
 * En la primera orden detiene quien no ha confirmado; desde la segunda, sólo quien además agregó algo (AC-29.2). Sólo cuenta quien
 * está en la mesa pidiendo: una cuenta cerrada o pagada, o una que quedó en la mesa, no detienen a nadie.
 */
export function aQuienSeEspera(estado: SesionEstado): AQuienSeEspera {
  const primera = (estado.comandas ?? []).length === 0;
  const detienen = estado.miembros.filter((m) => m.estado === 'armando' && (primera || (m.items?.length ?? 0) > 0));
  const nombres = nombresDeLaMesa(estado.miembros);
  const demas = detienen.filter((m) => m.id !== estado.yo);
  const yo = detienen.length > demas.length;
  const ids = [...demas.map((m) => m.id), ...(yo ? [estado.yo] : [])];
  const suyos = demas.map((m) => nombres.get(m.id)!);
  const caben = ids.length <= NOMBRES_QUE_CABEN;
  const otros = demas.length === 0 ? null : caben ? enLista(suyos) : `${demas.length} personas`;
  if (ids.length === 0) return { ids, frase: null, otros };
  const lista = caben ? enLista([...suyos, ...(yo ? ['tú'] : [])]) : `${demas.length}${yo ? ' y tú' : ''}`;
  const verbo = ids.length > 1 ? 'Faltan' : yo ? 'Faltas' : 'Falta';
  return { ids, frase: `${verbo} ${lista}`, otros };
}
