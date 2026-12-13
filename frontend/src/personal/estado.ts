import type { ComandaOp, MesaOp } from './servicio';

/**
 * Los estados que el personal ve en la lista (AC-28.1 y decisiones de Calvin del 7 y el 13 de diciembre):
 * «Armando» → «Comanda lista» → «En cocina» → «Atendida», más los del ciclo. Una comanda pendiente manda sobre
 * «Cuenta cerrada» y «Pagada». `abierta` es la mesa con gente y sin nada que decir todavía (nadie armando ni comandas).
 */
export type EstadoVisual = 'libre' | 'abierta' | 'armando' | 'lista' | 'en_cocina' | 'atendida' | 'cuenta_cerrada' | 'pagada';

export const ETIQUETA_ESTADO: Record<EstadoVisual, string> = {
  libre: 'Libre',
  abierta: 'Abierta',
  armando: 'Armando',
  lista: 'Comanda lista',
  en_cocina: 'En cocina',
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

/** Una comanda abierta es «Comanda lista»; una atendida, «En cocina»; sin pendientes manda el ciclo y luego lo que arma la mesa. */
export function estadoVisual(mesa: MesaOp, comandas?: readonly ComandaOp[] | null): EstadoVisual {
  if (mesa.estado === 'libre') return 'libre';
  const { abierta, atendida } = pendientesDe(mesa, comandas);
  if (abierta) return 'lista';
  if (atendida) return 'en_cocina';
  if (mesa.estado === 'cuenta_cerrada' || mesa.estado === 'pagada') return mesa.estado;
  if (mesa.platillos_sin_confirmar) return 'armando';
  return mesa.ultima_comanda?.estado === 'servida' ? 'atendida' : 'abierta';
}

export type Estatus = 'verde' | 'amarillo' | 'rojo';

/**
 * Verde, amarillo o rojo por los minutos sin acciones (AC-30.6), **calculado aquí** con la hora de la última acción
 * y los umbrales del restaurante: el reloj del teléfono mueve el color sin pedir nada al servidor. Una mesa libre no
 * tiene estatus. Es **aparte** de la alerta de llamada o demora (Spec 001, lectura 10).
 */
export function estatusDe(mesa: MesaOp, ajustes: { amarillo_min: number; rojo_min: number }, ahora: number): { color: Estatus; minutos: number } | null {
  if (mesa.estado === 'libre') return null;
  const minutos = minutosDesde(mesa.ultima_accion_en ?? mesa.abierta_en, ahora);
  if (minutos === null) return null;
  return { color: minutos >= ajustes.rojo_min ? 'rojo' : minutos >= ajustes.amarillo_min ? 'amarillo' : 'verde', minutos };
}

/** El recordatorio de AC-30.7: unos 30 min sin acciones, hasta que alguien toque «todo bien» (cuenta como acción). */
export const hayRecordatorio = (estatus: { minutos: number } | null, ajustes: { recordatorio_min: number }) =>
  estatus !== null && estatus.minutos >= ajustes.recordatorio_min;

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

