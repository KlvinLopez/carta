import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA, errorSimulado } from '../mocks/servicioEntradaSimulado';
import { PLATILLO_A } from '../mocks/servicioOrdenSimulado';
import { abrirMiOrden, avanzar, montarMesa } from './orden/utilesPrueba';

const RUTA = `/m/${CODIGO_SEMILLA}/menu`;
const estados = (m: Awaited<ReturnType<typeof montarMesa>>) => m.entrada.llamadas.filter((l) => l.metodo === 'estado').length;

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

// El servidor da 403 `FUERA_DE_LA_MESA` a GET /p/sesion con el comensal retirado o flotante. Antes el teléfono lo trataba
// como un fallo genérico y, en modo degradado, sondeaba para siempre con el aviso «servidor» (code-review del PR 69).
describe('«Ya no estás en la mesa»', () => {
  // @ac AC-28.2
  it('en modo degradado, la lectura que da 403 pone la pantalla y detiene el canal: no se vuelve a preguntar', async () => {
    // Por omisión la línea de avisos no existe (404): el canal sondea por fase, 3 s armando.
    const m = await montarMesa(RUTA);
    await avanzar(3100);
    m.entrada.retirar();
    await avanzar(3100);
    expect(await screen.findByRole('heading', { name: 'Ya no estás en la mesa' })).toBeInTheDocument();
    const tras = estados(m);
    await avanzar(10 * 60_000);
    expect(estados(m)).toBe(tras); // nada sigue sondeando una mesa que ya no es suya
    expect(screen.queryByText(/Fue de nuestro lado/)).toBeNull(); // y no es el aviso «servidor»
    expect(m.entrada.lineas.abiertas()).toHaveLength(0);
  });

  // @ac AC-28.2
  it('con la línea abierta, el aviso `fin` por retirado pone la misma pantalla, sin otra lectura ni línea nueva', async () => {
    const m = await montarMesa(RUTA, { entrada: { linea: { modo: 'normal' } } });
    await waitFor(() => expect(m.entrada.lineas.abiertas()).toHaveLength(1));
    m.entrada.retirar();
    expect(await screen.findByRole('heading', { name: 'Ya no estás en la mesa' })).toBeInTheDocument();
    const lecturas = estados(m);
    const lineas = m.entrada.lineas.fuentes.length;
    await avanzar(10 * 60_000);
    expect(estados(m)).toBe(lecturas);
    expect(m.entrada.lineas.fuentes).toHaveLength(lineas);
  });

  it('un `cambio` cuya lectura da 403 también la pone y apaga el canal', async () => {
    const m = await montarMesa(RUTA, { entrada: { linea: { modo: 'normal' } } });
    m.entrada.fallarUnaVez('estado', errorSimulado(403, 'FUERA_DE_LA_MESA', 'Ya no estás en la mesa.'));
    m.entrada.lineas.avisar('"otro"');
    expect(await screen.findByRole('heading', { name: 'Ya no estás en la mesa' })).toBeInTheDocument();
    const lecturas = estados(m);
    await avanzar(5 * 60_000);
    expect(estados(m)).toBe(lecturas);
  });

  it('una acción de la orden que da 403 también lo saca, y su copia local desaparece', async () => {
    const m = await montarMesa(`/m/${CODIGO_SEMILLA}/platillo/${PLATILLO_A}`, { esperarMesa: false });
    await m.u.click(await screen.findByRole('button', { name: /^Agregar a mi orden/ }));
    await screen.findByText('Agregado a tu orden');
    expect(Object.keys(window.localStorage).some((k) => k.startsWith('carta:orden:v1'))).toBe(true);
    m.orden.fallarUnaVez('confirmar', errorSimulado(403, 'FUERA_DE_LA_MESA', 'Ya no estás en la mesa.'));
    await m.u.click(screen.getByRole('button', { name: 'Ver mi orden' }));
    const hoja = await screen.findByRole('dialog');
    await m.u.click(within(hoja).getByRole('button', { name: 'Confirmar mi orden' }));
    expect(await screen.findByRole('heading', { name: 'Ya no estás en la mesa' })).toBeInTheDocument();
    expect(Object.keys(window.localStorage).filter((k) => k.startsWith('carta:orden:v1'))).toEqual([]);
  });

  it('también la cuenta: un 403 al cerrarla lleva a la misma pantalla', async () => {
    const m = await montarMesa(RUTA);
    const hoja = await abrirMiOrden(m.u);
    await m.u.click(within(hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    const cuenta = await screen.findByRole('dialog', { name: 'Cerrar mi cuenta' });
    m.cuenta.fallarUnaVez('cerrar', errorSimulado(403, 'FUERA_DE_LA_MESA', 'Ya no estás en la mesa.'));
    await m.u.click(within(cuenta).getByRole('button', { name: 'Cerrar mi cuenta' }));
    expect(await screen.findByRole('heading', { name: 'Ya no estás en la mesa' })).toBeInTheDocument();
  });

  it('«Abrir la mesa de nuevo» vuelve a entrar (queda como comensal nuevo) y se recupera el canal', async () => {
    const m = await montarMesa(RUTA, { entrada: { linea: { modo: 'normal' } } });
    m.entrada.retirar();
    await screen.findByRole('heading', { name: 'Ya no estás en la mesa' });
    expect(m.entrada.llamadas.filter((l) => l.metodo === 'entrar')).toHaveLength(1);
    await m.u.click(screen.getByRole('button', { name: 'Abrir la mesa de nuevo' }));
    await waitFor(() => expect(m.entrada.llamadas.filter((l) => l.metodo === 'entrar')).toHaveLength(2));
  });
});
