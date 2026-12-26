import { separar } from '../../compartido/alergenos/palabras';
import { normalizar } from '../menu/busqueda';

/** Lo que el restaurante escribió en «¿Qué lleva?», para leerlo seguido de «. No es todo.». Vacío si no escribió nada. */
export const enUnaFrase = (queLleva: string | null | undefined): string =>
  (queLleva ?? '')
    .split(/[\r\n]+/)
    .map((linea) => linea.trim().replace(/[\s,;:·.…]+$/u, ''))
    .filter(Boolean)
    .join(', ');

const cosasDe = (texto: string) => separar(texto).trozos.filter(Boolean);

/**
 * Lo que ya se dijo que lleva, más lo que trae otra versión del platillo: suma y no quita. Si una de las dos ya lo dice todo se
 * queda tal como la escribió el restaurante.
 */
export function sumarLoQueLleva(dicho: string | null | undefined, nuevo: string | null | undefined): string | null {
  const [antes, ahora] = [enUnaFrase(dicho), enUnaFrase(nuevo)];
  const faltanEn = (texto: string, otras: string) => {
    const estan = new Set(cosasDe(texto).map(normalizar));
    return cosasDe(otras).filter((cosa) => !estan.has(normalizar(cosa)));
  };
  if (faltanEn(ahora, antes).length === 0) return nuevo || null;
  return [antes, ...faltanEn(antes, ahora)].join(', ');
}
