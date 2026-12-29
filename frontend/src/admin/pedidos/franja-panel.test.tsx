import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { crearCliente } from '../../compartido/http';
import { crearServicioOpSimulado, idMesa, type OpSimulado } from '../../mocks/servicioOpSimulado';
import { crearFetchPedidos } from '../../mocks/servicioPedidosSimulado';
import { ESPERA_TRAS_MOVERSE_MS } from '../../personal/Mesas';
import { alertaFalsa, avanzar, ocultar } from '../../personal/utilesPrueba';
import estilos from './Pedidos.module.css';
import { VistaPedidos } from './PantallaPedidos';
import { crearServicioPedidos } from './servicio';

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  ocultar(false);
});
afterEach(() => {
  window.localStorage.clear();
  vi.useRealTimers();
});

const RID = '00000000-0000-4000-8000-0000000000a1';
const franja = () => document.querySelector<HTMLButtonElement>('[data-franja] button');

async function panel(ruta: string, preparar?: (o: OpSimulado) => void) {
  const op = crearServicioOpSimulado({ rol: 'capitan', linea: { modo: 'normal' } });
  op.abrirMesa(2, [{ alias: 'Ana' }]);
  op.abrirMesa(3, [{ alias: 'Beto' }]);
  op.abrirMesa(4, [{ alias: 'Carla' }]);
  preparar?.(op);
  const api = crearCliente({ token: () => 'token-de-guion', fetch: crearFetchPedidos(op, { rid: RID }).buscar });
  const servicio = crearServicioPedidos(api, RID, { crearFuente: (r) => op.linea.abrir(r) });
  const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  render(
    <MemoryRouter initialEntries={[ruta]}>
      <Routes>
        <Route path="/admin/pedidos/*" element={<VistaPedidos servicio={servicio} nombre="La Ceiba" alerta={alertaFalsa()} />} />
      </Routes>
    </MemoryRouter>,
  );
  await screen.findByRole('heading', { name: 'Mesas' });
  await avanzar(100);
  return { op, u };
}

describe('la franja en los pedidos en vivo del panel', () => {
  // @ac AC-14.2
  it('con la lista a la vista no sale; con una mesa abierta sí, y pasa de una mesa a otra', async () => {
    const { op, u } = await panel('/admin/pedidos');
    op.crearLlamada(2);
    await avanzar(1000);
    expect(franja()).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: /^Mesa 3,/ }));
    await screen.findByRole('heading', { name: 'Mesa 3' });
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    expect(franja()!.textContent!.replace(/\u00a0/g, ' ')).toBe('La mesa 2 llama · Ver');
    fireEvent.click(franja()!);
    await screen.findByRole('heading', { name: 'Mesa 2' });
    await avanzar(100);
    expect(franja()).not.toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByText('La mesa llama').closest('section'));
  });

  // @ac AC-13.7
  it('pasar de una mesa a otra no es moverse: el primer toque en la nueva cuenta', async () => {
    const { op, u } = await panel(`/admin/pedidos/mesa/${idMesa(3)}`, (o) => o.crearComanda(2));
    await avanzar(1000);
    await u.click(screen.getByRole('button', { name: /^Mesa 2,/ }));
    await screen.findByRole('heading', { name: 'Mesa 2' });
    await u.click(screen.getByRole('button', { name: 'Atender' }));
    await avanzar(500);
    expect(op.cuantas('atenderComanda')).toBe(1);
  });

  // @ac AC-14.2
  it('en una pantalla ancha, con la lista al lado, la hoja de estilo la quita', async () => {
    const { op } = await panel(`/admin/pedidos/mesa/${idMesa(3)}`);
    op.crearLlamada(2);
    await avanzar(1000);
    expect(franja()!.closest(`.${estilos.soloAngosto}`)).not.toBeNull();
  });

  // @ac AC-14.2
  it('quien pierde el acceso deja de verla', async () => {
    const { op } = await panel(`/admin/pedidos/mesa/${idMesa(3)}`);
    op.crearLlamada(2);
    await avanzar(1000);
    expect(franja()).toBeInTheDocument();
    await act(async () => op.linea.terminar('acceso_revocado'));
    expect(franja()).not.toBeInTheDocument();
  });
});
