import { separar } from '../../compartido/alergenos/palabras';
import { normalizar } from '../menu/busqueda';

/** Lo que cuelga de una cosa y no es de ella. */
const CUELGA = '[\\s,;:·•.…]+';
const AL_FINAL = new RegExp(`${CUELGA}$`, 'u');
const EN_LAS_ORILLAS = new RegExp(`^${CUELGA}|${CUELGA}$`, 'gu');

/** Lo que el restaurante escribió en «¿Qué lleva?», para leerlo seguido de «. No es todo.». Vacío si no escribió nada. */
export const enUnaFrase = (queLleva: string | null | undefined): string =>
  (queLleva ?? '')
    .split(/[\r\n]+/)
    .map((linea) => linea.trim().replace(AL_FINAL, ''))
    .filter(Boolean)
    .join(', ');

const cosasDe = (texto: string) => separar(texto).trozos.map((cosa) => cosa.replace(EN_LAS_ORILLAS, '')).filter(Boolean);

/**
 * Lo que ya se dijo que lleva, más lo que trae otra versión del platillo: suma y no quita. Si una de las dos ya lo dice todo se
 * queda tal como la escribió el restaurante. **Sumar otra vez lo mismo no cambia nada**: por eso cada cosa se compara y se añade sin
 * los signos que le cuelgan.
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
