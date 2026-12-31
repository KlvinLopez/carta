import type { Partida } from '../cuenta/servicioCuenta';

/**
 * ¿Ya salió algo mío en una comanda? (B67). De esto depende dónde está «Cerrar mi cuenta»: en la campana o al final de
 * «Mi mesa». Con la comida entregada lo tienen la campana y el pie de «Mi mesa» (T-4.152), y en la página sale una sola vez.
 * Sin la cuenta leída, o con una API de antes, no se sabe: se queda en «Mi mesa».
 */
export const yaSalioAlgoMio = (partidas: Partida[] | undefined): boolean => partidas?.some((p) => p.ronda != null) === true;
