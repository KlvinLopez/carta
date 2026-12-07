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

/** Lo mínimo de una comanda para pintar la mesa. */
type ResumenComanda = Pick<ComandaOp, 'estado' | 'creada_en'>;

/**
 * Las comandas pendientes de la **sesión viva** de la mesa. Con `comandas` (la lectura de `GET /op/comandas`, que
 * trae todas las abiertas y atendidas del restaurante) una ronda anterior sin atender no se esconde detrás de una
 * posterior ya servida; sin ellas (todavía no llegaron) se usa `ultima_comanda`, la de mayor `secuencia`.
 */
function pendientesDe(mesa: MesaOp, comandas?: readonly ComandaOp[] | null): { abierta: ResumenComanda | null; atendida: ResumenComanda | null } {
  const mas_reciente = (lista: readonly ResumenComanda[]) =>
    lista.reduce<ResumenComanda | null>((a, c) => (a === null || Date.parse(c.creada_en) > Date.parse(a.creada_en) ? c : a), null);
  if (!comandas) {
    const c = mesa.ultima_comanda;
    return { abierta: c?.estado === 'abierta' ? c : null, atendida: c?.estado === 'atendida' ? c : null };
  }
  const propias = mesa.sesion_id ? comandas.filter((c) => c.sesion_id === mesa.sesion_id && c.mesa_id === mesa.id) : [];
  return {
    abierta: mas_reciente(propias.filter((c) => c.estado === 'abierta')),
    atendida: mas_reciente(propias.filter((c) => c.estado === 'atendida')),
  };
}

/** Una abierta es «Comanda lista»; si no, una atendida es «Atendida»; si no, lo que diga la mesa (`servida` es «Armando»). */
export function estadoVisual(mesa: MesaOp, comandas?: readonly ComandaOp[] | null): EstadoVisual {
  const { abierta, atendida } = pendientesDe(mesa, comandas);
  if (abierta) return 'lista';
  if (atendida) return 'atendida';
  return mesa.estado === 'abierta' ? 'armando' : mesa.estado;
}

/** La comanda cuyo tiempo corre: la abierta más reciente de la sesión (AC-28.1) y, sin ninguna, la atendida más reciente. */
export function comandaEnCurso(mesa: MesaOp, comandas?: readonly ComandaOp[] | null): ResumenComanda | null {
  const { abierta, atendida } = pendientesDe(mesa, comandas);
  return abierta ?? atendida;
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

