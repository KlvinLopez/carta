export const RESORTE: { masa: number; rigidez: number; amortiguacion: number };
export const PUNTOS: number;
export function posicion(t: number, resorte?: typeof RESORTE): number;
export function tiempoDeAsiento(resorte?: typeof RESORTE): number;
export function funcionLinear(resorte?: typeof RESORTE, puntos?: number): string;
