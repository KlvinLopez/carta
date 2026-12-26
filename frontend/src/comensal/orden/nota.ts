import { letrasQueSobran } from '../../compartido/letras';
import type { MiOrden } from './servicioOrden';

/** El tope de la nota para la cocina (AC-10.1). Lo que no cabe no se corta: se dice y no se manda. */
export const MAX_NOTA = 140;

/** Lo escrito y aún sin guardar, por ítem de la orden. */
export type NotasEscritas = Record<string, string>;

export const sobranEnLaNota = (texto: string): number => letrasQueSobran(texto, MAX_NOTA);

/** Un tabulador o un salto pegados son caracteres de control, que el servidor rechaza (`SIN_CONTROL`): van como espacio. */
export const limpiarNota = (texto: string): string => texto.replace(/\p{Cc}/gu, ' ');

/** Algo que se ve: ni espacio ni formato invisible (la regla del servidor para «ningún carácter visible»). */
const VISIBLE = /[^\s\p{Cf}]/u;

/** La nota tal como se manda: limpia y recortada; sin nada visible es una nota vacía. El `\u200d` que une emojis se queda. */
export function notaParaEnviar(texto: string): string {
  const limpia = limpiarNota(texto).trim();
  return VISIBLE.test(limpia) ? limpia : '';
}

/** La nota de un ítem tal como se ve en su campo: lo escrito, o lo guardado. */
export const notaALaVista = (item: MiOrden['items'][number], escritas: NotasEscritas): string => escritas[item.id] ?? item.notas ?? '';
