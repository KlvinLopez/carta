/**
 * Al salir la ronda la hoja «Mi orden» vuelve arriba (T-4.124). Con el teclado abierto, «Confirmar mi orden» queda debajo:
 * la persona desliza hasta él, y al desaparecer la lista la hoja se quedaba abajo, con lo de después fuera de la vista. Desde
 * T-4.152 lo que sigue es «Ver cómo va mi orden», y al pasar de ahí a la cocina se empieza otra vez desde arriba.
 * jsdom no mide ni desliza: la prueba pone el desplazamiento a mano, que es lo que hace el dedo.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA } from '../../mocks/servicioEntradaSimulado';
import { PLATILLO_A } from '../../mocks/servicioOrdenSimulado';
import { abrirMiOrden, avanzar, montarMesa, CONFIRMAR } from './utilesPrueba';
import { MI_MESA, paginaAbierta, verMiOrden, zonaDeComoVa } from '../mesa/utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

const comanda = (estado: 'abierta' | 'atendida', n = 1) => ({ id: `00000000-0000-4000-8000-0000000c000${n}`, secuencia: n, estado, creada_en: '2026-11-30T20:15:00Z' });

/** La hoja abierta con un platillo por confirmar. */
async function conUnPlatillo() {
  const mesa = await montarMesa(`/m/${CODIGO_SEMILLA}/platillo/${PLATILLO_A}`, { esperarMesa: false });
  await mesa.u.click(await screen.findByRole('button', { name: /^Agregar · / }));
  await screen.findByText('Agregado a tu orden');
  const hoja = await verMiOrden(mesa.u);
  await within(hoja).findByRole('button', { name: CONFIRMAR });
  /** Lo que se desliza: el contenido, o la hoja entera cuando queda muy poco a la vista (`data-teclado="bajo"`). */
  const contenido = hoja.querySelector(':scope > header + *') as HTMLElement;
  return { ...mesa, hoja, contenido };
}

type Mesa = Awaited<ReturnType<typeof conUnPlatillo>>;

/** La ronda salió: ya no hay orden viva y la mesa trae la comanda. */
async function saleLaRonda({ orden, entrada, hoja }: Mesa) {
  orden.cerrarRonda();
  entrada.fijarComandas([comanda('abierta')]);
  await within(hoja).findByRole('button', { name: 'Ver cómo va mi orden' });
}

async function confirmar({ u, hoja }: Mesa) {
  await u.click(within(hoja).getByRole('button', { name: CONFIRMAR }));
  await within(hoja).findByRole('button', { name: 'Cambiar orden' });
}

describe('al salir la ronda la hoja vuelve arriba (T-4.124)', () => {
  // @ac AC-29.2
  it('aunque se hubiera bajado hasta «Confirmar»: el aviso y «Ver cómo va mi orden» quedan a la vista', async () => {
    const mesa = await conUnPlatillo();
    mesa.contenido.scrollTop = 357;
    document.documentElement.scrollTop = 80; // el menú de atrás, donde se dejó
    await confirmar(mesa);
    expect(mesa.contenido.scrollTop).toBe(357); // confirmada y esperando a los demás, no se mueve
    await saleLaRonda(mesa);
    expect(mesa.contenido.scrollTop).toBe(0);
    expect(document.documentElement.scrollTop).toBe(80); // detrás de la hoja nada se mueve
    document.documentElement.scrollTop = 0;
  });

  // @ac AC-29.2
  it('también cuando lo deslizado es la hoja entera (muy poco a la vista)', async () => {
    const mesa = await conUnPlatillo();
    mesa.hoja.scrollTop = 200;
    await confirmar(mesa);
    await saleLaRonda(mesa);
    expect(mesa.hoja.scrollTop).toBe(0);
  });

  // @ac AC-29.2
  it('con el dedo apretado no se mueve nada', async () => {
    const mesa = await conUnPlatillo();
    mesa.contenido.scrollTop = 357;
    await confirmar(mesa);
    fireEvent.touchStart(mesa.contenido, { touches: [{ identifier: 1 }] });
    await saleLaRonda(mesa);
    expect(mesa.contenido.scrollTop).toBe(357);
    fireEvent.touchEnd(mesa.contenido, { touches: [] });
    await avanzar(1000);
    expect(mesa.contenido.scrollTop).toBe(357); // al soltar tampoco: ya está mirando ahí
  });

  // @ac AC-29.2
  it('con el dedo ya levantado sí vuelve arriba', async () => {
    const mesa = await conUnPlatillo();
    mesa.contenido.scrollTop = 357;
    await confirmar(mesa);
    fireEvent.touchStart(mesa.contenido, { touches: [{ identifier: 1 }] });
    fireEvent.touchCancel(mesa.contenido, { touches: [] });
    await saleLaRonda(mesa);
    expect(mesa.contenido.scrollTop).toBe(0);
  });

  // @ac AC-29.2
  it('al pasar del aviso a la cocina, lo nuevo se ve desde arriba', async () => {
    const mesa = await conUnPlatillo();
    await confirmar(mesa);
    await saleLaRonda(mesa);
    mesa.contenido.scrollTop = 100;
    mesa.entrada.fijarComandas([comanda('atendida')]);
    await within(mesa.hoja).findByRole('heading', { name: 'Tu comida se está preparando' });
    expect(mesa.contenido.scrollTop).toBe(0);
  });

  // @ac AC-29.2
  it('quien desliza mirando cómo va se queda donde está cuando cambia otra cosa', async () => {
    const mesa = await conUnPlatillo();
    await confirmar(mesa);
    await saleLaRonda(mesa);
    mesa.entrada.fijarComandas([comanda('atendida')]);
    await within(mesa.hoja).findByRole('heading', { name: 'Tu comida se está preparando' });
    mesa.contenido.scrollTop = 100;
    mesa.entrada.fijarComandas([comanda('atendida'), comanda('abierta', 2)]);
    await waitFor(() => zonaDeComoVa('otras', mesa.hoja));
    expect(mesa.contenido.scrollTop).toBe(100);
  });

  // @ac AC-29.2
  it('con «No voy a pedir» no se mueve', async () => {
    const mesa = await montarMesa(`/m/${CODIGO_SEMILLA}/menu`);
    await abrirMiOrden(mesa.u);
    const hoja = await paginaAbierta(MI_MESA);
    const contenido = hoja.querySelector(':scope > header + *') as HTMLElement;
    await mesa.u.click(await within(hoja).findByRole('button', { name: 'No voy a pedir' }));
    await within(hoja).findByRole('button', { name: 'Deshacer' });
    contenido.scrollTop = 50;
    mesa.orden.cerrarRonda();
    mesa.entrada.fijarComandas([comanda('abierta')]);
    await within(hoja).findByRole('button', { name: 'Ver cómo va mi orden' });
    expect(contenido.scrollTop).toBe(50);
  });
});
