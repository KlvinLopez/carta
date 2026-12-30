import { screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CIFRAS, montarVisita, unirseConCifras } from '../llave/utilesPrueba';
import { avanzar } from '../orden/utilesPrueba';
import { crearColaAnalitica, type EventoAnalitica, type OpcionesEnvio } from './cola';

/** La cola de verdad, que empieza fuera de la mesa como la de la pestaña, con un envío que se puede mirar. */
function colaDeFuera() {
  const enviar = vi.fn(async (_e: EventoAnalitica[], _o: OpcionesEnvio) => undefined);
  const documento = new EventTarget() as EventTarget & { visibilityState: DocumentVisibilityState };
  documento.visibilityState = 'visible';
  const ventana = new EventTarget();
  const cola = crearColaAnalitica({ enviar, enLaMesa: false, documento: documento as unknown as Document, ventana: ventana as unknown as Window });
  const tipos = () => enviar.mock.calls.flatMap(([lote]) => lote.map((e) => e.tipo));
  const ocultarPagina = () => {
    documento.visibilityState = 'hidden';
    documento.dispatchEvent(new Event('visibilitychange'));
    ventana.dispatchEvent(new Event('pagehide'));
  };
  return { cola, enviar, tipos, ocultarPagina };
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.localStorage.clear();
});
afterEach(() => vi.useRealTimers());

describe('T-4.69: la cola fuera de la mesa', () => {
  it('al salir de la mesa lo que quedaba sin mandar se tira: no sale con la mesa siguiente', async () => {
    const { cola, enviar, tipos, ocultarPagina } = colaDeFuera();
    cola.situar('la-ceiba', true);
    cola.registrar('search');
    cola.situar('la-ceiba', false); // salió antes de los 5 s
    ocultarPagina();
    expect(enviar).not.toHaveBeenCalled();
    cola.registrar('menu_view'); // lo que mira ya fuera sí espera a la siguiente
    cola.situar('la-ceiba', true);
    expect(tipos()).toEqual(['menu_view']);
  });

  it('guarda sin mandar, ni con el reloj ni al ocultarse la página, y manda todo junto al unirse', async () => {
    const { cola, enviar, tipos, ocultarPagina } = colaDeFuera();
    cola.situar('la-ceiba', false);
    cola.registrar('menu_view');
    cola.registrar('search');
    await avanzar(60_000);
    ocultarPagina();
    cola.vaciar();
    expect(enviar).not.toHaveBeenCalled();

    cola.situar('la-ceiba', true);
    expect(tipos()).toEqual(['menu_view', 'search']);
    cola.registrar('filter');
    await avanzar(5_000);
    expect(tipos()).toEqual(['menu_view', 'search', 'filter']);
  });

  it('con el tope de siempre: no guarda más de 100 y los manda de 50 en 50', () => {
    const { cola, enviar } = colaDeFuera();
    for (let i = 0; i < 130; i++) cola.registrar('search');
    cola.situar('la-ceiba', true);
    expect(enviar.mock.calls.map(([lote]) => lote.length)).toEqual([50, 50]);
  });

  it('al dejar la mesa vuelve a guardar, y lo de un restaurante no se manda a otro', async () => {
    const { cola, enviar, tipos } = colaDeFuera();
    cola.situar('la-ceiba', true);
    cola.registrar('menu_view');
    cola.situar('la-ceiba', false);
    await avanzar(60_000);
    cola.situar(null, false);
    expect(enviar).not.toHaveBeenCalled();

    cola.situar('otro', false);
    cola.registrar('search');
    cola.situar('otro', true);
    expect(tipos()).toEqual(['search']);
  });
});

describe('AC-34.7: lo que se vio en una mesa no se cuenta en otra', () => {
  // @ac AC-34.7
  it('cada lote dice en qué mesa se vio; fuera de una no dice ninguna', async () => {
    const { cola, enviar } = colaDeFuera();
    cola.registrar('menu_view');
    cola.situar('la-ceiba', true, 'sesion-3'); // lo que miró antes de unirse también es de ésta
    cola.registrar('search');
    await avanzar(5_000);
    expect(enviar.mock.calls.map(([, o]) => o.sesion)).toEqual(['sesion-3', 'sesion-3']);
    cola.situar('la-ceiba', false);
    cola.situar('la-ceiba', true);
    cola.registrar('filter');
    await avanzar(5_000);
    expect(enviar.mock.calls[2]![1]).not.toHaveProperty('sesion');
  });

  // @ac AC-34.7
  it('al pasar de una mesa a otra, lo pendiente de la primera se tira aunque nunca se quede sin mesa', async () => {
    const { cola, enviar, tipos } = colaDeFuera();
    cola.situar('la-ceiba', true, 'sesion-3');
    cola.registrar('search');
    cola.situar('la-ceiba', true, 'sesion-5');
    cola.registrar('filter');
    await avanzar(5_000);
    expect(tipos()).toEqual(['filter']);
    expect(enviar.mock.calls[0]![1].sesion).toBe('sesion-5');
    // Volver a decir la misma no tira nada.
    cola.registrar('search');
    cola.situar('la-ceiba', true, 'sesion-5');
    await avanzar(5_000);
    expect(tipos()).toEqual(['filter', 'search']);
  });
});

describe('T-4.69: quien sólo mira el menú no manda analítica', () => {
  it('mientras mira no sale nada; al unirse sale lo que juntó, sin el término buscado ni los filtros', async () => {
    const { cola, enviar, tipos, ocultarPagina } = colaDeFuera();
    const m = await montarVisita({ analitica: cola });
    const buscador = await screen.findByRole('searchbox');
    // El menú pone el foco en su título al montarse, en un efecto: se deja correr antes de teclear.
    await avanzar(10);
    await m.u.type(buscador, 'guaca');
    await avanzar(30_000);
    ocultarPagina();
    expect(enviar).not.toHaveBeenCalled();

    await unirseConCifras(m);
    await avanzar(10);
    expect(tipos()).toEqual(['menu_view', 'search']);
    const mandado = JSON.stringify(enviar.mock.calls.map(([lote]) => lote));
    expect(mandado).not.toContain('guaca');
    expect(mandado).not.toContain(CIFRAS);
  });

  it('si nunca se une, no sale nada', async () => {
    const { cola, enviar, ocultarPagina } = colaDeFuera();
    const m = await montarVisita({ analitica: cola });
    await screen.findByRole('button', { name: 'Unirme a la mesa 7' });
    await m.u.click((await screen.findAllByRole('button', { name: /Guacamole de la casa/ }))[0]!);
    await avanzar(120_000);
    ocultarPagina();
    m.vista.unmount();
    expect(enviar).not.toHaveBeenCalled();
  });
});
