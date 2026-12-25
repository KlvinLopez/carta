/**
 * T-4.25 · el dueño da la entrada y regresa una mesa marcada desde sus pedidos en vivo (`/admin/pedidos`, AC-42.10 y
 * AC-42.20): la misma vista del personal sobre `/admin/restaurantes/{rid}/pedidos`, con su token.
 */
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { crearCliente } from '../../compartido/http';
import { crearFetchPedidos } from '../../mocks/servicioPedidosSimulado';
import { crearServicioOpSimulado, idMesa, type OpSimulado } from '../../mocks/servicioOpSimulado';
import { VistaPedidos } from './PantallaPedidos';
import { crearServicioPedidos } from './servicio';

const RID = '00000000-0000-4000-8000-0000000000a1';
const BASE = `/api/v1/admin/restaurantes/${RID}`;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
});
afterEach(() => vi.useRealTimers());

function montar(preparar: (op: OpSimulado) => void, mesa: number) {
  const op = crearServicioOpSimulado({ rol: 'capitan', linea: { modo: 'normal' } });
  preparar(op);
  const simulado = crearFetchPedidos(op, { rid: RID });
  const api = crearCliente({ token: () => 'token-de-lupe', fetch: simulado.buscar });
  const servicio = crearServicioPedidos(api, RID, { crearFuente: (ruta) => op.linea.abrir(ruta) });
  const alerta = { sonar: vi.fn<() => void>(), soltar: vi.fn<() => void>() };
  const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  render(
    <MemoryRouter initialEntries={[`/admin/pedidos/mesa/${idMesa(mesa)}`]}>
      <Routes>
        <Route path="/admin/pedidos/*" element={<VistaPedidos servicio={servicio} nombre="Fonda Doña Lupe" alerta={alerta} />} />
      </Routes>
    </MemoryRouter>,
  );
  return { op, u, peticiones: simulado.peticiones };
}
const posts = (p: { metodo: string; ruta: string; cuerpo: unknown }[], fin: string) => p.filter((x) => x.metodo === 'POST' && x.ruta.endsWith(fin));

describe('Doña Lupe da la entrada desde su panel (AC-42.10)', () => {
  // @ac AC-42.10
  it('con la mesa libre: la misma llave, con las mismas reglas, sin pasar por ningún aparato', async () => {
    const { u, peticiones } = montar(() => {}, 1);
    await screen.findByRole('heading', { name: 'Mesa 1' });
    await u.click(screen.getByRole('button', { name: 'Dar entrada' }));
    expect(await screen.findByRole('group', { name: /^Cifras de la llave: 4 8 2 9 2 0$/ })).toHaveTextContent('482 920');
    // El panel muestra lista y detalle a la vez: «Entraron» está en la hoja y en la tarjeta de la mesa.
    expect(within(screen.getByRole('dialog')).getByText('Entraron 0 de 4')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Código QR de la llave de la mesa' })).toBeInTheDocument();
    const [dada] = posts(peticiones, '/dar-entrada');
    expect(dada).toMatchObject({ ruta: `${BASE}/pedidos/mesas/${idMesa(1)}/dar-entrada`, cuerpo: { sesion_id: null }, autorizacion: 'Bearer token-de-lupe' });
  });

  // @ac AC-42.10
  it('con una mesa abierta manda la sesión que vio, y con la cuenta cerrada ofrece cerrar primero', async () => {
    const { op, u, peticiones } = montar((o) => o.abrirMesa(2, [{ alias: 'Ana' }]), 2);
    await screen.findByRole('heading', { name: 'Mesa 2' });
    await u.click(screen.getByRole('button', { name: 'Dar entrada' }));
    await screen.findByRole('dialog', { name: 'Mesa 2: dar entrada' });
    expect(posts(peticiones, '/dar-entrada')[0]!.cuerpo).toEqual({ sesion_id: op.mesas[1]!.sesion_id });
  });

  // @ac AC-42.10
  it('T-4.69: la respuesta que llega al pasar de la mesa 1 a la 2 no abre la llave de la 1 sobre la 2', async () => {
    const { op, u } = montar(() => {}, 1);
    await screen.findByRole('heading', { name: 'Mesa 1' });
    const soltar = op.retener('darEntrada');
    await u.click(screen.getByRole('button', { name: 'Dar entrada' }));
    await u.click(screen.getByRole('button', { name: /^Mesa 2, / }));
    await screen.findByRole('heading', { name: 'Mesa 2' });
    await act(async () => soltar());
    await act(async () => void (await vi.advanceTimersByTimeAsync(1_000)));
    expect(op.llamadas.filter((l) => l.metodo === 'darEntrada')).toHaveLength(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Mesa 2' })).toBeInTheDocument();
  });

  // @ac AC-42.18
  it('con la mesa pagada, «Mesa limpia» antes de dar la entrada', async () => {
    const { u, peticiones } = montar((o) => o.abrirMesa(2, [{ alias: 'Ana', cuenta: 'pagada', consumo: 14500 }]), 2);
    await screen.findByRole('heading', { name: 'Mesa 2' });
    await u.click(screen.getByRole('button', { name: 'Dar entrada' }));
    const hoja = await screen.findByRole('dialog', { name: 'Mesa 2: ciérrala primero' });
    expect(within(hoja).getByRole('button', { name: 'Mesa limpia' })).toBeInTheDocument();
    expect(posts(peticiones, '/dar-entrada')).toHaveLength(0);
  });
});

describe('la mesa marcada «No había nadie» y su regreso (AC-42.20)', () => {
  // @ac AC-42.20
  it('el dueño la libera con «No había nadie», la ve marcada y sólo él puede regresarla', async () => {
    const { u, peticiones } = montar((o) => o.abrirMesa(2, [{ alias: 'Ana' }]), 2);
    await screen.findByRole('heading', { name: 'Mesa 2' });
    await u.click(screen.getByRole('button', { name: 'Liberar la mesa' }));
    await u.click(await screen.findByRole('button', { name: 'No había nadie en la mesa' }));
    await u.click(screen.getByRole('button', { name: 'Liberar' }));
    const marca = await screen.findByLabelText('Mesa marcada');
    expect(posts(peticiones, '/liberar')[0]!.cuerpo).toMatchObject({ con_cargos: false, motivo: 'no_habia_nadie' });
    await u.click(within(marca).getByRole('button', { name: 'Regresar la mesa' }));
    await u.click(await screen.findByRole('button', { name: 'Sí, regresarla' }));
    await vi.waitFor(() => expect(screen.queryByLabelText('Mesa marcada')).not.toBeInTheDocument());
    expect(posts(peticiones, '/regresar')[0]).toMatchObject({ ruta: `${BASE}/pedidos/mesas/${idMesa(2)}/regresar`, autorizacion: 'Bearer token-de-lupe' });
  });

  // @ac AC-42.20
  it('con consumo por pagar, a quien puede liberarla con cargos no se le ofrece «No había nadie»', async () => {
    const { u } = montar((o) => o.abrirMesa(2, [{ alias: 'Ana', consumo: 14500 }]), 2);
    await screen.findByRole('heading', { name: 'Mesa 2' });
    await u.click(screen.getByRole('button', { name: 'Liberar con cargos' }));
    await screen.findByRole('dialog', { name: 'Liberar con cargos' });
    expect(screen.queryByRole('button', { name: 'No había nadie en la mesa' })).not.toBeInTheDocument();
  });

  // @ac AC-42.20
  it('la marca de otra persona también se ve en la lista de mesas', async () => {
    const { op } = montar((o) => o.marcar(3, 'personal', 'Marisol'), 1);
    await screen.findByRole('heading', { name: 'Mesa 1' });
    expect(await screen.findByRole('button', { name: /^Mesa 3,/ })).toHaveAccessibleDescription(/Marcada: no había nadie/);
    expect(op.mesas[2]!.marcada).not.toBeNull();
    await act(async () => {});
  });
});
