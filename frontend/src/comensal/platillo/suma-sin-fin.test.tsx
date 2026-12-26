// T-4.82: lo que escribe un restaurante no puede hacer que el detalle se pinte sin fin, ni aunque la suma se equivoque.
import { act, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { crearMenuSemilla } from '../../mocks/servicioMenuComensalSimulado';
import { INTERVALO_MENU_MS } from '../menu/useControladorMenu';
import { asentar, espiarDesplazamiento, idDe, montarSesion, rutaPlatillo } from './utilesPrueba';

// Una suma que siempre encuentra algo que añadir.
vi.mock('./queLleva', async (original) => ({
  ...(await original<typeof import('./queLleva')>()),
  sumarLoQueLleva: (dicho: string | null | undefined, nuevo: string | null | undefined) => `${dicho ?? ''}, ${nuevo ?? ''}`,
}));

let desplazamiento: ReturnType<typeof espiarDesplazamiento>;
beforeEach(() => {
  desplazamiento = espiarDesplazamiento();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  desplazamiento.restaurar();
  vi.useRealTimers();
});

// @ac AC-47.12
it('cada versión del menú se suma una sola vez', async () => {
  const id = idDe('Mole poblano');
  const con = (que_lleva: string) => {
    const menu = crearMenuSemilla();
    Object.assign(menu.categorias.flatMap((c) => c.platillos).find((p) => p.id === id)!, { que_lleva });
    return menu;
  };
  const m = montarSesion(rutaPlatillo(id), { menu: { menu: con('almendra') }, platillo: { menu: con('almendra') } });
  await screen.findByText(/Algo de lo que lleva/);
  await asentar();
  m.menu.reemplazar(con('chile'));
  m.detalle.retener();
  await act(async () => void (await vi.advanceTimersByTimeAsync(INTERVALO_MENU_MS)));
  await asentar();
  expect(within(document.querySelector<HTMLElement>('.capa')!).getByText(/Algo de lo que lleva/).closest('p')).toHaveTextContent('Algo de lo que lleva: almendra, chile. No es todo.');
});
