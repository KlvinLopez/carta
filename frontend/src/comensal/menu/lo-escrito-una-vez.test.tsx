// T-4.81: los textos de la carta se leen una vez por menú, no en cada cambio de filtro.
import { screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { cartaDeLaSemilla, montarMenu } from './utilesPrueba';

const leidos = vi.hoisted(() => [] as unknown[]);
vi.mock('../../compartido/alergenos/texto', async (original) => {
  const real = await original<typeof import('../../compartido/alergenos/texto')>();
  return {
    ...real,
    lectorDe: (propias: string[]) => {
      const leer = real.lectorDe(propias);
      return (textos: string[]) => {
        leidos.push(textos);
        return leer(textos);
      };
    },
  };
});

// @ac AC-47.3
it('poner, cambiar y quitar filtros, o buscar, no vuelve a leerlos', async () => {
  const menu = cartaDeLaSemilla();
  menu.categorias[0]!.platillos[0]!.alergenos = ['Kiwi'];
  const { u } = montarMenu({ menu });
  await screen.findByRole('heading', { name: 'La Ceiba', level: 1 });
  const elegir = async (...nombres: string[]) => {
    await u.click(screen.getByRole('button', { name: /^Filtros/ }));
    const hoja = screen.getByRole('dialog', { name: 'Filtrar el menú' });
    for (const name of nombres) await u.click(within(hoja).getByRole('button', { name }));
    await u.click(within(hoja).getByRole('button', { name: /^Ver \d+ platillos?$/ }));
  };
  expect(leidos).toHaveLength(0);
  await elegir('Lácteos');
  expect(screen.getAllByText(/^Dice "/)).toHaveLength(3);
  await elegir('Huevo', 'Kiwi');
  await elegir('Lácteos');
  await u.type(screen.getByRole('searchbox'), 'chile');
  expect(leidos).toHaveLength(22);
});
