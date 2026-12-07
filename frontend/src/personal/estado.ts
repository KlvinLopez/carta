import type { ComandaOp, MesaOp } from './servicio';

/** Los estados que el personal ve en la lista (AC-28.1). Los del ciclo (cuenta cerrada, pagada) los pinta T-3.16. */
export type EstadoVisual = 'libre' | 'armando' | 'lista' | 'atendida' | 'cuenta_cerrada' | 'pagada';

export const ETIQUETA_ESTADO: Record<EstadoVisual, string> = {
  libre: 'Libre',
  armando: 'Armando',
  lista: 'Comanda lista',
  atendida: 'Atendida',
  cuenta_cerrada: 'Cuenta cerrada',
  pagada: 'Pagada',
};

/** `abierta` del contrato se reparte según la última comanda: sin comanda abierta ni atendida, la mesa sigue armando. */
export function estadoVisual(mesa: MesaOp): EstadoVisual {
  if (mesa.estado === 'libre' || mesa.estado === 'cuenta_cerrada' || mesa.estado === 'pagada') return mesa.estado;
  const comanda = mesa.ultima_comanda?.estado;
  if (comanda === 'abierta') return 'lista';
  if (comanda === 'atendida') return 'atendida';
  return 'armando';
}

/** Minutos enteros desde `desde` (nunca negativos: el reloj del teléfono puede ir atrasado). */
export function minutosDesde(desde: string | null | undefined, ahora: number): number | null {
  if (!desde) return null;
  const t = Date.parse(desde);
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.floor((ahora - t) / 60_000));
}

export function textoMinutos(min: number | null): string {
  if (min === null) return '';
  if (min < 1) return 'Hace menos de 1 min';
  if (min < 60) return `Hace ${min} min`;
  return `Hace ${Math.floor(min / 60)} h ${min % 60} min`;
}

/** La comanda de una mesa cuyo tiempo corre (la que aún no se sirvió). */
export function comandaEnCurso(mesa: MesaOp): MesaOp['ultima_comanda'] {
  const c = mesa.ultima_comanda;
  return c && (c.estado === 'abierta' || c.estado === 'atendida') ? c : null;
}

export const pendiente = (c: Pick<ComandaOp, 'estado'>) => c.estado === 'abierta' || c.estado === 'atendida';
