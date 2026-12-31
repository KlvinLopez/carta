import { screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA } from '../../mocks/servicioEntradaSimulado';
import { PLATILLO_A, PLATILLO_B } from '../../mocks/servicioOrdenSimulado';
import { abrirMiOrden, montarMesa } from './utilesPrueba';
import { hayPagina } from '../mesa/utilesPrueba';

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
        { platillo_id: PLATILLO_B, nombre: 'Flan napolitano', cantidad: 2, notas: 'Sin caramelo' },
        { platillo_id: PLATILLO_A, nombre: 'Café de olla', cantidad: 1, notas: null },
      ],
    });
    await u.click(await within(hoja).findByRole('button', { name: `Ver la orden de ${otro.alias}` }));
    const consulta = await within(hoja).findByRole('heading', { name: `La orden de ${otro.alias}` });
    const zona = consulta.parentElement!;
    expect(within(zona).getByText(/2 × Flan napolitano/)).toBeInTheDocument();
    expect(within(zona).getByText(/Sin caramelo/)).toBeInTheDocument();
    expect(within(zona).getByText('Café de olla')).toBeInTheDocument(); // de uno solo no se escribe «1 ×» (maqueta)
  });

  // @ac AC-09.2
  it('en la orden de otro no hay controles de edición: sólo enlaces a ver el platillo', async () => {
    const { u, entrada } = await montarMesa(ruta, { entrada: { ocupados: 1 } });
    const hoja = await abrirMiOrden(u);
    const otro = entrada.miembros()[0]!;
    entrada.fijarMiembro(otro.id, { estado: 'armando', items: [{ platillo_id: PLATILLO_B, nombre: 'Flan napolitano', cantidad: 2, notas: null }] });
    await u.click(await within(hoja).findByRole('button', { name: `Ver la orden de ${otro.alias}` }));
    const zona = (await within(hoja).findByRole('heading', { name: `La orden de ${otro.alias}` })).parentElement!;
    // Un solo botón por platillo y es para VER su detalle: ni pasos de cantidad, ni «Quitar», ni notas.
    const botones = within(zona).getAllByRole('button');
    expect(botones.map((b) => b.getAttribute('aria-label'))).toEqual(['2 × Flan napolitano: ver el platillo']);
    // Lo que se ve va dentro del nombre (WCAG 2.5.3).
    expect(botones[0]).toHaveTextContent('2 × Flan napolitano');
    expect(within(zona).queryByRole('button', { name: /quitar|agregar|más|menos/i })).toBeNull();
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
    // En su tarjeta; el círculo lo dice aparte a quien no ve la palomita.
    expect(await within(hoja).findByText('Ya confirmó su orden.', { selector: 'p' })).toBeInTheDocument();
  });
});

describe('contrato final de T-3.2', () => {
  // @ac AC-09.1
  it('de quien ya está listo se pintan sus ítems y tocar uno abre el detalle del platillo por su platillo_id', async () => {
    const { u, entrada } = await montarMesa(ruta, { entrada: { ocupados: 1 } });
    const hoja = await abrirMiOrden(u);
    const otro = entrada.miembros()[0]!;
    entrada.fijarMiembro(otro.id, { estado: 'listo', items: [{ platillo_id: PLATILLO_B, nombre: 'Tostadas de atún', cantidad: 1, notas: null }] });
    await u.click(await within(hoja).findByRole('button', { name: `Ver la orden de ${otro.alias}` }));
    await u.click(await within(hoja).findByRole('button', { name: '1 × Tostadas de atún: ver el platillo' }));
    expect(await screen.findByRole('heading', { name: 'Tostadas de atún', level: 1 })).toBeInTheDocument();
    expect(hayPagina()).toBeNull();
  });

  // @ac AC-09.1
  it('una orden viva sin ítems ([]) y el null se leen como «todavía no agrega nada»; un flotante se pinta sin cuenta', async () => {
    const { u, entrada } = await montarMesa(ruta, { entrada: { ocupados: 2 } });
    const hoja = await abrirMiOrden(u);
    const [a, b] = entrada.miembros();
    entrada.fijarMiembro(a!.id, { estado: 'armando', items: [] });
    entrada.fijarMiembro(b!.id, { estado: 'flotante', items: null });
    await u.click(await within(hoja).findByRole('button', { name: `Ver la orden de ${a!.alias}` }));
    expect(await within(hoja).findByText('Todavía no agrega nada.')).toBeInTheDocument();
    expect(within(hoja).getByRole('button', { name: `Ver la orden de ${b!.alias}` })).toBeInTheDocument();
  });
});
