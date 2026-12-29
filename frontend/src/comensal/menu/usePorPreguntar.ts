import { useCallback, useMemo } from 'react';

import { lectorDe, type LoEscrito } from '../../compartido/alergenos/texto';
import { ALERGENOS_COMUNES, fueraDeLaLista, opcionesDe, palabrasPorPreguntar, sinRepetir, type Filtros } from './filtros';
import type { MenuPublico, PlatilloPublico } from './servicioMenu';

/** Lo que se lee de un platillo: todo su texto, también «¿Qué lleva?», que la tarjeta no enseña, y lo que el restaurante le marcó. */
export type PlatilloLeido = Pick<PlatilloPublico, 'nombre' | 'descripcion' | 'que_lleva' | 'alergenos'>;

/**
 * AC-47.3: por qué palabras hay que preguntar en un platillo, según los alérgenos filtrados. Es el único sitio que lo decide:
 * la tarjeta y el platillo abierto le pasan cada uno el texto que enseñan (el del platillo abierto puede ser más nuevo).
 * Sin menú (cayó, y el platillo se abrió con su enlace) valen los alérgenos de los filtros.
 */
export function usePorPreguntar(menu: MenuPublico | null, filtros: Filtros) {
  // Opciones del filtro, no claves: «nueces» y «almendra» son una sola.
  const delMenu = useMemo(() => [...new Set((menu?.categorias ?? []).flatMap((c) => c.platillos.flatMap((p) => p.alergenos.flatMap(opcionesDe))))], [menu]);
  /** Los alérgenos de la hoja de filtros, en su orden. */
  const alergenosOpciones = useMemo(() => sinRepetir([...new Set([...ALERGENOS_COMUNES, ...delMenu, ...filtros.alergenos])]), [delMenu, filtros]);
  /** Los descartados, en el orden de la hoja y no en el que se tocaron. */
  const descartados = useMemo(
    () => [...filtros.alergenos].sort((a, b) => alergenosOpciones.indexOf(a) - alergenosOpciones.indexOf(b)),
    [filtros, alergenosOpciones],
  );
  // Un filtro puesto en otra carta puede traer un alérgeno que aquí nadie marcó.
  const propias = JSON.stringify(fueraDeLaLista([...delMenu, ...filtros.alergenos]));
  // Cada texto se lee una sola vez, con el primer filtro: después sólo se busca en lo leído.
  const leer = useMemo(() => {
    const lector = lectorDe(JSON.parse(propias) as string[]);
    const leidos = new Map<string, LoEscrito>();
    return (textos: Parameters<typeof lector>[0]) => {
      const clave = JSON.stringify(textos);
      const escrito = leidos.get(clave) ?? lector(textos);
      leidos.set(clave, escrito);
      return escrito;
    };
  }, [propias]);
  const porPreguntar = useCallback(
    (p: PlatilloLeido): string[] => (descartados.length === 0 ? [] : palabrasPorPreguntar(leer([p.nombre, p.descripcion, p.que_lleva]), p.alergenos, descartados)),
    [leer, descartados],
  );
  return { alergenosOpciones, descartados, porPreguntar };
}
