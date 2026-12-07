import { screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA, errorSimulado } from '../mocks/servicioEntradaSimulado';
import { PLATILLO_A } from '../mocks/servicioOrdenSimulado';
import { avanzar, montarMesa } from './orden/utilesPrueba';

const copias = () => Object.keys(window.localStorage).filter((k) => k.startsWith('carta:orden:v1'));
const ESPEJO = 'carta:invitado:v1';

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

/** Una orden armada con una nota libre: queda su copia en el teléfono, que no debe sobrevivir a salir de la mesa. */
async function conOrdenGuardada(opciones: Parameters<typeof montarMesa>[1] = {}) {
  const m = await montarMesa(`/m/${CODIGO_SEMILLA}/platillo/${PLATILLO_A}`, { esperarMesa: false, ...opciones });
  await m.u.click(await screen.findByRole('button', { name: /^Agregar a mi orden/ }));
  await screen.findByText('Agregado a tu orden');
  await m.u.click(screen.getByRole('button', { name: 'Ver mi orden' }));
  const hoja = await screen.findByRole('dialog');
  await m.u.type(within(hoja).getByLabelText('Nota para la cocina'), 'sin cebolla');
  await m.u.tab();
  expect(copias()).toHaveLength(1);
  expect(window.localStorage.getItem(ESPEJO)).not.toBeNull();
  return { ...m, hoja };
}

// Salir de la mesa no deja en el teléfono ni la orden (con notas libres) ni el recuerdo de la mesa.
describe('la copia local al dejar de estar en la mesa', () => {
  // @ac AC-34.4
  it('«Saliste de la mesa»: se borra la copia de la orden y el espejo', async () => {
    const m = await conOrdenGuardada();
    await m.u.click(within(m.hoja).getByRole('button', { name: 'Mis ajustes' }));
    const ajustes = await screen.findByRole('dialog', { name: 'Mis ajustes' });
    await m.u.click(within(ajustes).getByRole('button', { name: 'Salir de la mesa' }));
    await m.u.click(within(ajustes).getByRole('button', { name: 'Sí, salir de la mesa' }));
    await screen.findByRole('heading', { name: 'Saliste de la mesa' });
    expect(copias()).toEqual([]);
    expect(window.localStorage.getItem(ESPEJO)).toBeNull();
  });

  // @ac AC-28.2
  it('`fin` por retirado con la línea abierta: se borra la copia de la orden y el espejo', async () => {
    const m = await conOrdenGuardada({ entrada: { linea: { modo: 'normal' } } });
    m.entrada.retirar();
    await screen.findByRole('heading', { name: 'Ya no estás en la mesa' });
    expect(copias()).toEqual([]);
    expect(window.localStorage.getItem(ESPEJO)).toBeNull();
  });

  // @ac AC-28.2
  it('un 403 de la lectura en modo degradado: se borra la copia de la orden y el espejo', async () => {
    const m = await conOrdenGuardada();
    m.entrada.retirar();
    await avanzar(3100);
    await screen.findByRole('heading', { name: 'Ya no estás en la mesa' });
    expect(copias()).toEqual([]);
    expect(window.localStorage.getItem(ESPEJO)).toBeNull();
  });

  // @ac AC-28.2
  it('un 403 de una acción de la cuenta: se borra la copia de la orden y el espejo', async () => {
    const m = await conOrdenGuardada();
    await m.u.click(within(m.hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    const cuenta = await screen.findByRole('dialog', { name: 'Cerrar mi cuenta' });
    m.cuenta.fallarUnaVez('cerrar', errorSimulado(403, 'FUERA_DE_LA_MESA', 'Ya no estás en la mesa.'));
    await m.u.click(within(cuenta).getByRole('button', { name: 'Cerrar mi cuenta' }));
    await screen.findByRole('heading', { name: 'Ya no estás en la mesa' });
    expect(copias()).toEqual([]);
    expect(window.localStorage.getItem(ESPEJO)).toBeNull();
  });
});

describe('el primero en llegar gana', () => {
  // @ac AC-29.5
  it('un 403 tardío de «cerrar mi cuenta» no pisa «La mesa se cerró» que ya dijo el canal', async () => {
    const m = await montarMesa(`/m/${CODIGO_SEMILLA}/menu`, { entrada: { linea: { modo: 'normal' } } });
    const hojaOrden = await screen.findByRole('button', { name: /^Mi orden/ });
    await m.u.click(hojaOrden);
    const orden = await screen.findByRole('dialog');
    await m.u.click(within(orden).getByRole('button', { name: 'Cerrar mi cuenta' }));
    const cuenta = await screen.findByRole('dialog', { name: 'Cerrar mi cuenta' });
    const suelta = m.cuenta.retener('cerrar');
    m.cuenta.fallarUnaVez('cerrar', errorSimulado(403, 'FUERA_DE_LA_MESA', 'Ya no estás en la mesa.'));
    await m.u.click(within(cuenta).getByRole('button', { name: 'Cerrar mi cuenta' }));
    m.entrada.cerrar(); // el canal dice `fin` por `sesion_cerrada`
    await screen.findByRole('heading', { name: 'La mesa se cerró' });
    suelta();
    await avanzar(500);
    expect(screen.getByRole('heading', { name: 'La mesa se cerró' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Ya no estás en la mesa' })).toBeNull();
  });
});
