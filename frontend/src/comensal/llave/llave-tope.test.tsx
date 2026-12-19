import { screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { PLATILLO_A } from '../../mocks/servicioOrdenSimulado';
import { montarMesa } from '../orden/utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

describe('el tope de piezas por orden (AC-42.22)', () => {
  // @ac AC-42.22
  it('al pasar el tope lee «Para un pedido así, habla con tu mesero» y su orden sigue como estaba', async () => {
    const { u, orden } = await montarMesa(`/m/${CODIGO_SEMILLA}/platillo/${PLATILLO_A}`, { esperarMesa: false });
    await u.click(await screen.findByRole('button', { name: /^Agregar a mi orden/ }));
    await screen.findByText('Agregado a tu orden');
    orden.fallarUnaVez('agregar', errorSimulado(409, 'TOPE_DE_PIEZAS', 'Tu orden ya tiene demasiadas piezas.'));
    await u.click(screen.getByRole('button', { name: /^Agregar a mi orden/ }));
    expect(await screen.findByText('Para un pedido así, habla con tu mesero.')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('Algo salió mal');
    expect(orden.orden()!.items).toMatchObject([{ platillo_id: PLATILLO_A, cantidad: 1 }]);
    await u.click(screen.getByRole('button', { name: 'Ver mi orden' }));
    const dialogo = await screen.findByRole('dialog');
    expect(within(dialogo).getByRole('alert')).toHaveTextContent('Para un pedido así, habla con tu mesero.');
  });

  // @ac AC-42.22
  it('subir la cantidad de un ítem que pasa del tope dice lo mismo y no pinta la cantidad que el servidor rechazó', async () => {
    const { u, orden } = await montarMesa(`/m/${CODIGO_SEMILLA}/platillo/${PLATILLO_A}`, { esperarMesa: false });
    await u.click(await screen.findByRole('button', { name: /^Agregar a mi orden/ }));
    await screen.findByText('Agregado a tu orden');
    await u.click(screen.getByRole('button', { name: 'Ver mi orden' }));
    orden.fallarUnaVez('cambiar', errorSimulado(409, 'TOPE_DE_PIEZAS', 'x'));
    await u.click(await screen.findByRole('button', { name: 'Agregar uno de Guacamole de la casa' }));
    expect(await screen.findByText('Para un pedido así, habla con tu mesero.')).toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: 'Cantidad de Guacamole de la casa' })).getByText('1')).toBeInTheDocument();
  });
});
