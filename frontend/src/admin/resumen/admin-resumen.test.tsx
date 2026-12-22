import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { crearCliente, ErrorApi } from '../../compartido/http';
import { crearServicioMenuSimulado } from '../../mocks/servicioMenuSimulado';
import { crearServicioResumenSimulado, resumenSemilla } from '../../mocks/servicioResumenSimulado';
import { metodosDe, validador } from '../gestion/utilesContrato';
import { PantallaMenuConServicio } from '../menu/PantallaMenu';
import { RESTAURANTE } from '../menu/utilesPrueba';
import { crearServicioResumen, type Resumen } from './servicio';
import { TarjetaResumen } from './TarjetaResumen';

const RID = RESTAURANTE.id;

function montar(sim = crearServicioResumenSimulado()) {
  const vista = render(<TarjetaResumen servicio={sim.servicio} rid={RID} />);
  return { sim, u: userEvent.setup(), ...vista };
}
const fila = (nombre: string) => {
  const celdas = within(screen.getByRole('row', { name: new RegExp(`^${nombre}`) })).getAllByRole('cell');
  return celdas.map((c) => c.textContent);
};
const cargada = () => waitFor(() => expect(screen.getByRole('table')).toHaveAttribute('aria-busy', 'false'));

async function visibilidad(oculta: boolean) {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(oculta);
  await act(async () => void document.dispatchEvent(new Event('visibilitychange')));
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('la tarjeta del inicio del panel', () => {
  // @ac AC-24.3
  it('dice las mesas, los comensales que entraron y las comandas de hoy y de la semana, y nada más', async () => {
    const { container } = montar();
    await cargada();
    expect(screen.getAllByRole('columnheader').map((c) => c.textContent)).toEqual(['Mesas', 'Comensales que entraron', 'Comandas']);
    expect(fila('Hoy')).toEqual(['12', '31', '19']);
    expect(fila('Esta semana')).toEqual(['48', '1,204', '77']);
    expect(container.textContent).toBe('MesasComensales que entraronComandasHoy123119Esta semana481,20477');
  });

  // @ac AC-24.3
  it('un día sin nadie dice 0, y mientras carga no dice 0', async () => {
    const nadie = { ...resumenSemilla.hoy, mesas: 0, comensales: 0, comandas: 0 };
    montar(crearServicioResumenSimulado({ ...resumenSemilla, hoy: nadie, semana: nadie }));
    expect(fila('Hoy')).toEqual(['–', '–', '–']);
    await cargada();
    expect(fila('Hoy')).toEqual(['0', '0', '0']);
  });

  // @ac AC-24.3
  it('se lee al entrar y al volver a la pestaña, sin sondeo', async () => {
    vi.useFakeTimers();
    const { sim, unmount } = montar();
    await act(async () => void (await vi.advanceTimersByTimeAsync(3_600_000)));
    expect(sim.pedidos).toEqual([RID]);
    expect(vi.getTimerCount()).toBe(0);

    await visibilidad(true);
    expect(sim.pedidos).toHaveLength(1);
    sim.poner({ ...resumenSemilla, hoy: { ...resumenSemilla.hoy, mesas: 13 } });
    await visibilidad(false);
    expect(sim.pedidos).toHaveLength(2);
    expect(fila('Hoy')[0]).toBe('13');

    unmount();
    await visibilidad(false);
    expect(sim.pedidos).toHaveLength(2);
  });

  // @ac AC-24.3
  it('si la lectura falla lo dice, no deja las cuentas de antes y se reintenta', async () => {
    const { sim, u } = montar();
    await cargada();
    sim.poner(new ErrorApi(503, 'SERVICIO_OCUPADO', 'Las cuentas tardan más de lo normal.', {}));
    await visibilidad(false);
    expect(screen.getByRole('alert')).toHaveTextContent('Las cuentas tardan más de lo normal.');
    expect(screen.queryByRole('table')).toBeNull();
    sim.poner(resumenSemilla);
    await u.click(screen.getByRole('button', { name: 'Reintentar' }));
    await cargada();
    expect(fila('Hoy')).toEqual(['12', '31', '19']);
  });

  it('una lectura vieja que llega tarde no pisa a la nueva', async () => {
    const respuestas: ((r: Resumen) => void)[] = [];
    const servicio = { leer: () => new Promise<Resumen>((res) => void respuestas.push(res)) };
    render(<TarjetaResumen servicio={servicio} rid={RID} />);
    await visibilidad(false);
    const con = (mesas: number) => ({ ...resumenSemilla, hoy: { ...resumenSemilla.hoy, mesas } });
    await act(async () => respuestas[1]!(con(2)));
    await act(async () => respuestas[0]!(con(1)));
    expect(fila('Hoy')[0]).toBe('2');
  });
});

describe('la tarjeta encima del menú', () => {
  const conMenu = (resumen: Parameters<typeof TarjetaResumen>[0]['servicio']) =>
    render(
      <MemoryRouter>
        <PantallaMenuConServicio
          servicio={crearServicioMenuSimulado().servicio}
          restaurante={RESTAURANTE}
          resumen={<TarjetaResumen servicio={resumen} rid={RID} />}
        />
      </MemoryRouter>,
    );

  it('no vuelve a leer cuando llega el menú', async () => {
    const sim = crearServicioResumenSimulado();
    conMenu(sim.servicio);
    await screen.findByLabelText('Buscar platillo');
    await cargada();
    expect(sim.pedidos).toHaveLength(1);
  });

  it.each([
    ['falla', () => Promise.reject(new TypeError('sin red'))],
    ['responde otra cosa', () => Promise.resolve({ hoy: null } as unknown as Resumen)],
    ['responde vacío', () => Promise.resolve(undefined as unknown as Resumen)],
  ])('si %s, el menú sigue ahí', async (_, leer) => {
    conMenu({ leer });
    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos cargar las cuentas de hoy.');
    expect(await screen.findByLabelText('Buscar platillo')).toBeInTheDocument();
  });
});

describe('el servicio contra el contrato', () => {
  it('pide el resumen de su restaurante, sin rango', async () => {
    const pedir = vi.fn(async (_url: URL | string, _init?: RequestInit) =>
      new Response(JSON.stringify(resumenSemilla), { headers: { 'Content-Type': 'application/json' } }),
    );
    const cliente = crearCliente({ token: () => 'tok', fetch: pedir as unknown as typeof fetch });
    expect(await crearServicioResumen(cliente).leer(RID)).toEqual(resumenSemilla);
    const url = new URL(String(pedir.mock.calls[0]![0]));
    expect([url.pathname, url.search]).toEqual([`/api/v1/admin/restaurantes/${RID}/resumen`, '']);
    expect(metodosDe('/admin/restaurantes/{rid}/resumen')).toEqual(['get']);
    expect(validador('ResumenRestaurante')(resumenSemilla)).toEqual({ valido: true, errores: '[]' });
  });
});
