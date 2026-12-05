import { within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA } from '../../mocks/servicioEntradaSimulado';
import { abrirMiOrden, montarMesa } from './utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

const ruta = `/m/${CODIGO_SEMILLA}/menu`;

describe('sesión grupal', () => {
  // @ac AC-11.4
  it('«N de M listos» se actualiza por el canal cuando otro confirma', async () => {
    const { u, entrada } = await montarMesa(ruta, { entrada: { ocupados: 2 } });
    const hoja = await abrirMiOrden(u);
    expect(within(hoja).getByText('0 de 3 listos')).toBeInTheDocument();
    const otro = entrada.miembros()[0]!;
    entrada.fijarMiembro(otro.id, { estado: 'listo', items: null });
    expect(await within(hoja).findByText('1 de 3 listos')).toBeInTheDocument();
  });

  // @ac AC-09.1
  it('al tocar un avatar se ve su orden platillo por platillo, en modo consulta', async () => {
    const { u, entrada } = await montarMesa(ruta, { entrada: { ocupados: 1 } });
    const hoja = await abrirMiOrden(u);
    const otro = entrada.miembros()[0]!;
    entrada.fijarMiembro(otro.id, {
      estado: 'armando',
      items: [
        { nombre: 'Flan napolitano', cantidad: 2, notas: 'Sin caramelo' },
        { nombre: 'Café de olla', cantidad: 1, notas: null },
      ],
    });
    await u.click(await within(hoja).findByRole('button', { name: `Ver la orden de ${otro.alias}` }));
    const consulta = await within(hoja).findByRole('heading', { name: `La orden de ${otro.alias}` });
    const zona = consulta.parentElement!;
    expect(within(zona).getByText(/2 × Flan napolitano/)).toBeInTheDocument();
    expect(within(zona).getByText(/Sin caramelo/)).toBeInTheDocument();
    expect(within(zona).getByText(/1 × Café de olla/)).toBeInTheDocument();
  });

  // @ac AC-09.2
  it('en la orden de otro no hay controles de edición, sólo texto', async () => {
    const { u, entrada } = await montarMesa(ruta, { entrada: { ocupados: 1 } });
    const hoja = await abrirMiOrden(u);
    const otro = entrada.miembros()[0]!;
    entrada.fijarMiembro(otro.id, { estado: 'armando', items: [{ nombre: 'Flan napolitano', cantidad: 2, notas: null }] });
    await u.click(await within(hoja).findByRole('button', { name: `Ver la orden de ${otro.alias}` }));
    const zona = (await within(hoja).findByRole('heading', { name: `La orden de ${otro.alias}` })).parentElement!;
    expect(within(zona).queryAllByRole('button')).toHaveLength(0);
    expect(within(zona).queryAllByRole('textbox')).toHaveLength(0);
  });

  // @ac AC-09.1
  it('de un comensal sin ítems a la vista se dice si ya confirmó o todavía no agrega nada', async () => {
    const { u, entrada } = await montarMesa(ruta, { entrada: { ocupados: 1 } });
    const hoja = await abrirMiOrden(u);
    const otro = entrada.miembros()[0]!;
    await u.click(await within(hoja).findByRole('button', { name: `Ver la orden de ${otro.alias}` }));
    expect(await within(hoja).findByText('Todavía no agrega nada.')).toBeInTheDocument();
    entrada.fijarMiembro(otro.id, { estado: 'listo', items: null });
    expect(await within(hoja).findByText('Ya confirmó su orden.')).toBeInTheDocument();
  });
});
