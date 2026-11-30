import type { SesionEstado } from '../entrada/servicio';

/**
 * Intervalo del modo degradado del comensal según la fase de la mesa (ADR-018 punto 6, AC-40.5): 3 s armando
 * y con su cuenta cerrada, 12 s esperando la comanda, 45 s con la ronda servida y nada con su cuenta pagada
 * (sólo al volver a primer plano o a la red: decisión F3-3 de Calvin). La fase sale de `GET /p/sesion`: el
 * `estado` del propio miembro, las órdenes a medias (la propia y las de los demás) y las comandas de la mesa.
 * Armar va antes que esperar: una ronda nueva se arma en 3 s aunque la anterior siga en cocina. Sin estado
 * todavía, como armando.
 */
export const INTERVALO_ARMANDO_MS = 3000;
export const INTERVALO_ESPERANDO_MS = 12_000;
export const INTERVALO_SERVIDA_MS = 45_000;

export type FaseMesa = 'armando' | 'esperando_comanda' | 'servida' | 'cuenta_cerrada' | 'pagada';

export function faseDeMesa(estado: SesionEstado | null): FaseMesa {
  if (!estado) return 'armando';
  const yo = estado.miembros.find((m) => m.id === estado.yo);
  if (yo?.estado === 'pagada') return 'pagada';
  if (yo?.estado === 'cuenta_cerrada') return 'cuenta_cerrada';
  // Alguien arma una ronda (la suya o la de otro miembro con su orden a medias): sus ítems y el «listo» de los demás
  // deben verse en 3 s aunque la comanda anterior siga abierta, atendida o servida (AC-29.2).
  const yoArmando = estado.mi_orden?.estado === 'armando' && estado.mi_orden.items.length > 0;
  const otroArmando = estado.miembros.some((m) => m.id !== estado.yo && m.estado === 'armando' && (m.items?.length ?? 0) > 0);
  if (yoArmando || otroArmando) return 'armando';
  const comandas = estado.comandas ?? [];
  if (comandas.some((c) => c.estado === 'abierta' || c.estado === 'atendida')) return 'esperando_comanda';
  if (comandas.some((c) => c.estado === 'servida')) return 'servida';
  return 'armando';
}

const INTERVALOS: Record<FaseMesa, number | null> = {
  armando: INTERVALO_ARMANDO_MS,
  cuenta_cerrada: INTERVALO_ARMANDO_MS,
  esperando_comanda: INTERVALO_ESPERANDO_MS,
  servida: INTERVALO_SERVIDA_MS,
  pagada: null,
};

export function intervaloPorFase(estado: SesionEstado | null): number | null {
  return INTERVALOS[faseDeMesa(estado)];
}
