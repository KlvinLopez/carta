export interface Reserva {
  readonly puerto: number;
  readonly retenido: boolean;
  soltar(): Promise<void>;
}

export const PUERTOS_DE_GUION: { desde: number; hasta: number };
export function reservarPuerto(azar?: () => number): Promise<Reserva>;
export function lanzarEn<T>(reserva: Reserva, lanzar: () => T): Promise<T>;
