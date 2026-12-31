import type { ControladorOrden } from '../orden/useOrden';

/** El número de cada tarjeta del menú: lo de mi orden en todos sus renglones, más los «+» y «−» que van en camino. */
export function cuantosLlevo({ orden, adelanto }: Pick<ControladorOrden, 'orden' | 'adelanto'>): Map<string, number> {
  const cuantos = new Map<string, number>();
  const viva = orden?.estado === 'armando' || orden?.estado === 'confirmada' ? orden.items : [];
  for (const i of viva) cuantos.set(i.platillo_id, (cuantos.get(i.platillo_id) ?? 0) + i.cantidad);
  for (const [id, delta] of adelanto.porPlatillo) cuantos.set(id, Math.max(0, (cuantos.get(id) ?? 0) + delta));
  return cuantos;
}
