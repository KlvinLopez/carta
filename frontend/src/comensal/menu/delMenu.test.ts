import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { crearMenuSemilla } from '../../mocks/servicioMenuComensalSimulado';
import { useDelMenu } from './delMenu';
import type { ControladorMenu } from './useControladorMenu';

const MENU = crearMenuSemilla();
const conMenu = (menu: typeof MENU): Pick<ControladorMenu, 'estado'> => ({ estado: { fase: 'listo', menu } as ControladorMenu['estado'] });

describe('el platillo del menú que ya está en el teléfono (Spec 012)', () => {
  it('por su id, con su foto y su categoría; uno que ya no está, o un menú que no ha llegado, es «no hay»', () => {
    const [categoria] = MENU.categorias;
    const [platillo] = categoria.platillos;
    const { result, rerender } = renderHook((p: Pick<ControladorMenu, 'estado'>) => useDelMenu(p), { initialProps: { estado: { fase: 'cargando' } } as Pick<ControladorMenu, 'estado'> });
    expect(result.current(platillo.id)).toBeNull();

    rerender(conMenu(MENU));
    expect(result.current(platillo.id)).toEqual({ ...platillo, categoria_nombre: categoria.nombre });

    rerender(conMenu({ ...MENU, categorias: MENU.categorias.slice(1) }));
    expect(result.current(platillo.id)).toBeNull();
  });
});
