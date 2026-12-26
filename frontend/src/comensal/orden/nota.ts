import { letrasQueSobran } from '../../compartido/letras';
import type { MiOrden } from './servicioOrden';

/** El tope de la nota para la cocina (AC-10.1). Lo que no cabe no se corta: se dice y no se manda. */
export const MAX_NOTA = 140;

/** Lo escrito y aún sin guardar, por ítem de la orden. */
export type NotasEscritas = Record<string, string>;

export const sobranEnLaNota = (texto: string): number => letrasQueSobran(texto, MAX_NOTA);

/** La nota de un ítem tal como se ve en su campo: lo escrito, o lo guardado. */
export const notaALaVista = (item: MiOrden['items'][number], escritas: NotasEscritas): string => escritas[item.id] ?? item.notas ?? '';
