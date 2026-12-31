/**
 * T-4.131 (decisión B59, enmienda de AC-37.10): con la cuenta cerrada se le dice a la persona que enseñe la pantalla para
 * pagar. Se quita en cuanto avisa que pagó o el personal valida, y no sale si no hay nada que pagar.
 */
import { act, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA } from '../../mocks/servicioEntradaSimulado';
import type { OpcionesCuentaSimulado } from '../../mocks/servicioCuentaSimulado';
import { abrirMiOrden, avanzar, montarMesa } from '../orden/utilesPrueba';
import { paginaAbierta, pasaElFreno } from '../mesa/utilesPrueba';

const RUTA = `/m/${CODIGO_SEMILLA}/menu`;
const FRASE = 'Enséñale esta pantalla a tu mesero para pagar.';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

async function cerrada(opciones: OpcionesCuentaSimulado = {}) {
  const mesa = await montarMesa(RUTA, { cuenta: opciones });
  const hojaOrden = await abrirMiOrden(mesa.u);
  await mesa.u.click(within(hojaOrden).getByRole('button', { name: 'Cerrar mi cuenta' }));
  const hoja = await paginaAbierta('Cerrar mi cuenta');
  await mesa.u.click(within(hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
  const tarjeta = await screen.findByRole('region', { name: 'Para enseñar al mesero' });
  return { ...mesa, tarjeta };
}

describe('«Enséñale esta pantalla a tu mesero para pagar.» (AC-37.10)', () => {
  // @ac AC-37.10
  it('al cerrar la cuenta se lee arriba de los totales', async () => {
    const { tarjeta } = await cerrada();
    const frase = within(tarjeta).getByText(FRASE);
    expect(frase.compareDocumentPosition(within(tarjeta).getByTestId('consumo'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  // @ac AC-37.10
  it('sin consumo y con una propina que puso el personal, sale: hay algo que pagar', async () => {
    const mesa = await montarMesa(RUTA, { cuenta: { partidas: [] } });
    await act(async () => mesa.cuenta.cerrarPorPersonal('Marisol', 5000));
    await avanzar(0);
    const tarjeta = await screen.findByRole('region', { name: 'Para enseñar al mesero' });
    expect(within(tarjeta).getByTestId('consumo')).toHaveTextContent('$0.00');
    expect(within(tarjeta).getByText(FRASE)).toBeInTheDocument();
  });

  // @ac AC-37.10
  it('también cuando la cerró el personal', async () => {
    const mesa = await montarMesa(RUTA);
    await act(async () => mesa.cuenta.cerrarPorPersonal('Marisol'));
    await avanzar(0);
    const tarjeta = await screen.findByRole('region', { name: 'Para enseñar al mesero' });
    expect(within(tarjeta).getByText('Marisol cerró tu cuenta.')).toBeInTheDocument();
    expect(within(tarjeta).getByText(FRASE)).toBeInTheDocument();
  });

  // @ac AC-37.10
  it('se quita al avisar que ya pagó', async () => {
    const { u, tarjeta } = await cerrada();
    expect(within(tarjeta).getByText(FRASE)).toBeInTheDocument();
    await pasaElFreno(); // al cerrarla los botones cambian de lugar
    await u.click(screen.getByRole('button', { name: 'Ya pagué' }));
    await within(tarjeta).findByText(/Avisamos a tu mesero que ya pagaste/);
    expect(screen.queryByText(FRASE)).toBeNull();
  });

  // @ac AC-37.10
  it('se quita cuando el personal valida el pago, sin que la persona haya avisado', async () => {
    const { cuenta, tarjeta } = await cerrada();
    expect(within(tarjeta).getByText(FRASE)).toBeInTheDocument();
    await act(async () => cuenta.validarPago('Marisol'));
    await within(tarjeta).findByText(/validó tu pago/);
    expect(screen.queryByText(FRASE)).toBeNull();
  });

  // @ac AC-37.10
  it('con la cuenta en $0 no sale', async () => {
    const { tarjeta } = await cerrada({ partidas: [] });
    expect(within(tarjeta).getByTestId('total')).toHaveTextContent('$0.00');
    expect(screen.queryByText(FRASE)).toBeNull();
  });
});
