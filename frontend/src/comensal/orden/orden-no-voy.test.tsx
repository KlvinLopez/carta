import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { PLATILLO_A } from '../../mocks/servicioOrdenSimulado';
import type { SesionEstado } from '../entrada/servicio';
import { LoQueSePide } from '../mesa/LoQueSePide';
import type { ControladorOrden } from './useOrden';
import { abrirMiOrden, montarMesa } from './utilesPrueba';
import { pasaElFreno, verMiOrden } from '../mesa/utilesPrueba';

const RUTA = `/m/${CODIGO_SEMILLA}/menu`;
const claves = (m: Awaited<ReturnType<typeof montarMesa>>) => m.orden.llamadas.filter((l) => l.metodo === 'noVoyAPedir').map((l) => l.argumentos[0]);

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

describe('«No voy a pedir» en la ronda 1 (AC-11.5)', () => {
  // @ac AC-11.5
  it('con la orden vacía y ninguna comanda, el botón está en Mi orden; confirma una orden vacía y la pinta «lista»', async () => {
    const m = await montarMesa(RUTA);
    const hoja = await abrirMiOrden(m.u);
    await m.u.click(within(hoja).getByRole('button', { name: 'No voy a pedir' }));
    expect(await within(hoja).findByText(/Listo: no vas a pedir en esta ronda/)).toBeInTheDocument();
    // No es «orden vacía»: ni el aviso de agregar un platillo, ni el subtotal, ni «Confirmar».
    expect(within(hoja).queryByText(/Todavía no has agregado nada/)).toBeNull();
    expect(within(hoja).queryByRole('button', { name: 'Confirmar mi orden' })).toBeNull();
    expect(m.orden.orden()).toMatchObject({ estado: 'confirmada', items: [] });
    // Sin cuerpo y con una clave de idempotencia.
    expect(claves(m)).toHaveLength(1);
    expect(claves(m)[0]).toMatch(/^[0-9a-f-]{16,}$/);
  });

  // @ac AC-11.5
  it('«Deshacer» lo revierte como a una confirmación: vuelve a poder pedir y la clave siguiente es otra', async () => {
    const m = await montarMesa(RUTA);
    const hoja = await abrirMiOrden(m.u);
    await m.u.click(within(hoja).getByRole('button', { name: 'No voy a pedir' }));
    await m.u.click(await within(hoja).findByRole('button', { name: 'Deshacer' }));
    await waitFor(() => expect(m.orden.orden()!.estado).toBe('armando'));
    expect(await within(hoja).findByRole('button', { name: 'No voy a pedir' })).toBeInTheDocument();
    await pasaElFreno(); // volvió el pie con «Confirmar»
    await m.u.click(within(hoja).getByRole('button', { name: 'No voy a pedir' }));
    await within(hoja).findByText(/Listo: no vas a pedir/);
    const [primera, segunda] = claves(m);
    expect(segunda).not.toBe(primera); // la clave es de un intento
  });

  // @ac AC-11.5
  it('con platillos en la orden no se ofrece (se confirma o se quitan): el servidor daría 409 `ORDEN_CON_PLATILLOS`', async () => {
    const m = await montarMesa(`/m/${CODIGO_SEMILLA}/platillo/${PLATILLO_A}`, { esperarMesa: false });
    await m.u.click(await screen.findByRole('button', { name: /^Agregar · / }));
    await screen.findByText('Agregado a tu orden');
    const hoja = await verMiOrden(m.u);
    expect(within(hoja).getByRole('button', { name: 'Confirmar mi orden' })).toBeInTheDocument();
    expect(within(hoja).queryByRole('button', { name: 'No voy a pedir' })).toBeNull();
  });

  // @ac AC-11.5
  it('un 409 `ORDEN_CON_PLATILLOS` (otra pestaña agregó algo) se explica sin tumbar la pantalla', async () => {
    const m = await montarMesa(RUTA);
    const hoja = await abrirMiOrden(m.u);
    m.orden.fallarUnaVez('noVoyAPedir', errorSimulado(409, 'ORDEN_CON_PLATILLOS', 'Tu orden tiene platillos.'));
    await m.u.click(within(hoja).getByRole('button', { name: 'No voy a pedir' }));
    expect(await within(hoja).findByRole('alert')).toHaveTextContent('Tu orden ya tiene platillos: confírmala o quita lo que agregaste.');
  });

  // @ac AC-11.5
  it('sólo en la ronda 1: con una comanda ya enviada el botón no está', async () => {
    const m = await montarMesa(RUTA);
    m.entrada.fijarComandas([{ id: '00000000-0000-4000-8000-0000000c0001', secuencia: 1, estado: 'abierta', creada_en: '2026-12-07T20:15:00Z' }]);
    const hoja = await abrirMiOrden(m.u);
    await within(hoja).findByRole('status', { name: 'Las rondas de la mesa' });
    expect(within(hoja).queryByRole('button', { name: 'No voy a pedir' })).toBeNull();
  });

  // @ac AC-11.5
  it('un 409 `RONDA_YA_ENVIADA` (la mesa ya mandó comanda) oculta el botón y no se muestra como error', async () => {
    const m = await montarMesa(RUTA);
    const hoja = await abrirMiOrden(m.u);
    m.orden.fijarRondaEnviada(true);
    await m.u.click(within(hoja).getByRole('button', { name: 'No voy a pedir' }));
    await waitFor(() => expect(within(hoja).queryByRole('button', { name: 'No voy a pedir' })).toBeNull());
    expect(within(hoja).queryByRole('alert')).toBeNull();
    expect(claves(m)).toHaveLength(1);
  });

  // @ac AC-11.5
  it('la clave es de un intento: tras un corte de red se reintenta con la misma', async () => {
    const m = await montarMesa(RUTA);
    const hoja = await abrirMiOrden(m.u);
    m.orden.fallarUnaVez('noVoyAPedir', errorSimulado(0, 'SIN_RED', 'Sin conexión.'));
    await m.u.click(within(hoja).getByRole('button', { name: 'No voy a pedir' }));
    expect(await within(hoja).findByRole('alert')).toHaveTextContent('Sin conexión');
    await m.u.click(within(hoja).getByRole('button', { name: 'No voy a pedir' }));
    await within(hoja).findByText(/Listo: no vas a pedir/);
    const [a, b] = claves(m);
    expect(b).toBe(a); // el mismo intento tras un fallo transitorio
  });

  // @ac AC-11.5
  it('tras un 4xx definitivo el siguiente toque es otro intento, con otra clave', async () => {
    const n = await montarMesa(RUTA);
    const hojaN = await abrirMiOrden(n.u);
    n.orden.fallarUnaVez('noVoyAPedir', errorSimulado(409, 'ORDEN_CON_PLATILLOS', 'Tiene platillos.'));
    await n.u.click(within(hojaN).getByRole('button', { name: 'No voy a pedir' }));
    await within(hojaN).findByRole('alert');
    await n.u.click(within(hojaN).getByRole('button', { name: 'No voy a pedir' }));
    const [c, d] = claves(n);
    expect(d).not.toBe(c); // un 4xx definitivo es otro intento
  });

  // @ac AC-11.5
  it('sigue la cola de acciones: un «Deshacer» pedido mientras «No voy a pedir» sigue en vuelo no es pisado por su respuesta', async () => {
    const m = await montarMesa(RUTA);
    const hoja = await abrirMiOrden(m.u);
    const suelta = m.orden.retener('noVoyAPedir');
    await m.u.click(within(hoja).getByRole('button', { name: 'No voy a pedir' }));
    suelta();
    await within(hoja).findByText(/Listo: no vas a pedir/);
    await m.u.click(within(hoja).getByRole('button', { name: 'Deshacer' }));
    await waitFor(() => expect(m.orden.orden()!.estado).toBe('armando'));
    expect(within(hoja).queryByText(/Listo: no vas a pedir/)).toBeNull();
  });

  // @ac AC-11.5
  it('la orden de otro que dijo «no voy a pedir» se ve como listo, no como «nada todavía»', async () => {
    const m = await montarMesa(RUTA);
    const otro = m.entrada.sentarOtro();
    m.entrada.fijarMiembro(otro.id, { estado: 'listo', items: [] });
    const hoja = await abrirMiOrden(m.u);
    await m.u.click(await within(hoja).findByRole('button', { name: `Ver la orden de ${otro.alias}` }));
    expect(await within(hoja).findByText('No va a pedir en esta ronda.')).toBeInTheDocument();
  });
});

// @ac AC-11.5
describe('«No voy a pedir» sin el estado de la mesa', () => {
  const controlador = (extra = {}) =>
    ({ orden: null, aviso: null, notasPerdidas: [], rondaYaEnviada: false, enCierre: false, segundosDeLlamada: 0, noVoyAPedir: vi.fn(), llamarMesero: vi.fn(), ...extra }) as unknown as ControladorOrden;
  const hoja = (estado: SesionEstado | null) =>
    render(<LoQueSePide controlador={controlador()} estado={estado} delMenu={() => null} onPedir={() => undefined} />);
  const base = { id: 'S', yo: 'y', miembros: [], total_miembros: 1, listos: 0 };

  it('con el estado aún sin llegar (una recarga en la ronda 2) el botón no está', () => {
    hoja(null);
    expect(screen.queryByRole('button', { name: 'No voy a pedir' })).toBeNull();
  });

  it('con la ronda 2 (ya hay comanda) tampoco, y con la ronda 1 sí', () => {
    hoja({ ...base, comandas: [{ id: 'c', secuencia: 1, estado: 'abierta', creada_en: '2026-12-07T20:00:00Z' }] } as unknown as SesionEstado);
    expect(screen.queryByRole('button', { name: 'No voy a pedir' })).toBeNull();
    cleanup();
    hoja({ ...base, comandas: [] } as unknown as SesionEstado);
    expect(screen.getByRole('button', { name: 'No voy a pedir' })).toBeInTheDocument();
  });
});
