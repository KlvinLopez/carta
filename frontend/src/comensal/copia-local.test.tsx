import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA, errorSimulado } from '../mocks/servicioEntradaSimulado';
import { PLATILLO_A } from '../mocks/servicioOrdenSimulado';
import { marcaDeMesa } from './entrada/espejo';
import { CADUCIDAD_ORDEN_MS } from './orden/almacenOrden';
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

/** Lo que hay guardado en el teléfono, todo junto. */
const guardado = () => JSON.stringify({ ...window.localStorage }) + JSON.stringify({ ...window.sessionStorage });

// Lo escrito en la nota y aún sin guardar va junto a la copia de la orden, y se va con ella.
describe('lo escrito sin guardar al dejar de estar en la mesa', () => {
  // @ac AC-10.3
  it.each<[string, (m: Awaited<ReturnType<typeof conOrdenGuardada>>) => void, string]>([
    ['la mesa se cierra', (m) => m.entrada.cerrar(), 'La mesa se cerró'],
    ['lo retiran', (m) => m.entrada.retirar(), 'Ya no estás en la mesa'],
  ])('%s: no queda en ningún almacén, ni vuelve cuando contesta lo que iba en camino', async (_caso, sacar, titulo) => {
    const m = await conOrdenGuardada({ entrada: { linea: { modo: 'normal' } } });
    const campo = within(m.hoja).getByLabelText('Nota para la cocina');
    const soltar = m.orden.retener('cambiar');
    fireEvent.change(campo, { target: { value: 'soy alérgica al cacahuate' } });
    fireEvent.blur(campo);
    expect(guardado()).toContain('cacahuate');
    sacar(m);
    await screen.findByRole('heading', { name: titulo });
    expect(copias()).toEqual([]);
    expect(guardado()).not.toContain('cacahuate');
    soltar();
    await avanzar(500);
    expect(copias()).toEqual([]);
    expect(guardado()).not.toContain('cacahuate');
  });

  // @ac AC-10.3
  it('cuando el personal la quita y el teléfono se entera al guardar la nota (403), tampoco queda', async () => {
    const m = await conOrdenGuardada();
    m.orden.fallarUnaVez('cambiar', errorSimulado(403, 'FUERA_DE_LA_MESA', 'Ya no estás en la mesa.'));
    const campo = within(m.hoja).getByLabelText('Nota para la cocina');
    fireEvent.change(campo, { target: { value: 'soy alérgica al cacahuate' } });
    expect(guardado()).toContain('cacahuate');
    fireEvent.blur(campo);
    await screen.findByRole('heading', { name: 'Ya no estás en la mesa' });
    expect(copias()).toEqual([]);
    expect(guardado()).not.toContain('cacahuate');
  });

  // @ac AC-10.3
  it('al salir de la mesa por decisión propia tampoco queda', async () => {
    const m = await conOrdenGuardada();
    fireEvent.change(within(m.hoja).getByLabelText('Nota para la cocina'), { target: { value: 'sin cacahuate' } });
    expect(guardado()).toContain('cacahuate');
    await m.u.click(within(m.hoja).getByRole('button', { name: 'Mis ajustes' }));
    const ajustes = await screen.findByRole('dialog', { name: 'Mis ajustes' });
    await m.u.click(within(ajustes).getByRole('button', { name: 'Salir de la mesa' }));
    await m.u.click(within(ajustes).getByRole('button', { name: 'Sí, salir de la mesa' }));
    await screen.findByRole('heading', { name: 'Saliste de la mesa' });
    expect(guardado()).not.toContain('cacahuate');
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

// La mesa se cerró con la app cerrada: nadie avisó al teléfono, que sigue con la copia (y sus notas libres).
describe('lo que quedó de una mesa que se cerró con la app cerrada', () => {
  const SESION = '00000000-0000-4000-8000-00000000aaaa';
  const OTRA = '00000000-0000-4000-8000-00000000bbbb';
  const copia = (sesion: string, haceMs = 0) =>
    window.localStorage.setItem(
      `carta:orden:v1:${sesion}`,
      JSON.stringify({
        guardado_en: Date.now() - haceMs,
        orden: { id: sesion, estado: 'armando', subtotal: 1, items: [{ id: 'i', platillo_id: PLATILLO_A, nombre: 'x', cantidad: 1, notas: 'soy alérgica al cacahuate', precio_unitario: 1, subtotal: 1 }] },
      }),
    );
  const recordar = (sesion: string, mesa: string) => window.localStorage.setItem(ESPEJO, JSON.stringify({ miembro: SESION, sesion, slug: 'la-ceiba', mesa }));
  /** Se vuelve a escanear: el servidor dice que en esta mesa sólo se está mirando. */
  const escanear = async () => {
    await montarMesa(`/m/${CODIGO_SEMILLA}/menu`, { entrada: { modo: 'llave' }, esperarMesa: false });
    await screen.findByRole('button', { name: /^Unirme/ });
  };

  // @ac AC-10.3
  it('sólo mirando y con el recuerdo de esta mesa: se borra la copia de aquella sesión', async () => {
    copia(SESION);
    recordar(SESION, marcaDeMesa(CODIGO_SEMILLA));
    await escanear();
    await avanzar(100);
    expect(copias()).toEqual([]);
  });

  // @ac AC-10.3
  it('la de otra mesa no se toca hasta que venza', async () => {
    copia(SESION);
    recordar(SESION, marcaDeMesa('otra-mesa'));
    await escanear();
    await avanzar(100);
    expect(copias()).toEqual([`carta:orden:v1:${SESION}`]);
  });

  // @ac AC-10.3
  it('al abrir sin mesa se van las vencidas y las ilegibles de cualquier sesión', async () => {
    copia(SESION, CADUCIDAD_ORDEN_MS + 1000);
    copia(OTRA);
    window.localStorage.setItem('carta:orden:v1:rota', '{no es json');
    await escanear();
    await avanzar(100);
    expect(copias()).toEqual([`carta:orden:v1:${OTRA}`]);
  });

  // @ac AC-10.3
  it('estando en la mesa, su copia no se borra', async () => {
    const m = await conOrdenGuardada();
    await avanzar(100);
    expect(copias()).toHaveLength(1);
    m.vista.unmount();
  });
});
