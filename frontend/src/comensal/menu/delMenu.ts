import { useMemo } from 'react';

import type { ControladorMenu } from './useControladorMenu';
import type { PlatilloPublico } from './servicioMenu';

export type PlatilloDelMenu = PlatilloPublico & { categoria_nombre: string };
/** El platillo que se llama así en el menú que el teléfono ya tiene: su foto o su dibujo, sin otra petición. `null` si ya no está o el menú no ha llegado. */
export type DelMenu = (platilloId: string) => PlatilloDelMenu | null;

export function useDelMenu({ estado }: Pick<ControladorMenu, 'estado'>): DelMenu {
  const menu = estado.fase === 'listo' ? estado.menu : null;
  return useMemo(() => {
    const porId = new Map((menu?.categorias ?? []).flatMap((c) => c.platillos.map((p) => [p.id, { ...p, categoria_nombre: c.nombre }] as const)));
    return (id) => porId.get(id) ?? null;
  }, [menu]);
}
