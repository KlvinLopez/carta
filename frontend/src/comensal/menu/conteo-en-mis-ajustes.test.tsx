/**
 * «Mis ajustes» desde el pie del menú y el interruptor «Contar cómo uso el menú» (T-4.109), con la cola de verdad: lo que
 * se mira es lo que sale del teléfono.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { crearColaAnalitica, type EventoAnalitica, type OpcionesEnvio } from '../analitica/cola';
import { montarVisita, unirseConCifras } from '../llave/utilesPrueba';
import { avanzar, montarMesa } from '../orden/utilesPrueba';
import { BARRA, MI_MESA, paginaAbierta } from '../mesa/utilesPrueba';

function colaDeVerdad() {
  const enviar = vi.fn(async (_e: EventoAnalitica[], _o: OpcionesEnvio) => undefined);
  const documento = new EventTarget() as EventTarget & { visibilityState: DocumentVisibilityState };
  documento.visibilityState = 'visible';
  const cola = crearColaAnalitica({ enviar, enLaMesa: false, documento: documento as unknown as Document, ventana: new EventTarget() as unknown as Window });
  const tipos = () => enviar.mock.calls.flatMap(([lote]) => lote.map((e) => e.tipo));
  return { cola, enviar, tipos };
}

const botonDelPie = () => screen.findByRole('button', { name: 'Mis ajustes' });
const hoja = () => screen.findByRole('dialog', { name: 'Mis ajustes' });
const interruptor = async () => within(await hoja()).getByRole('switch', { name: 'Contar cómo uso el menú' });
const cerrarLaHoja = async () => fireEvent.click(within(await hoja()).getByRole('button', { name: 'Cerrar mis ajustes' }));

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.localStorage.clear();
});
afterEach(() => vi.useRealTimers());

describe('antes de unirse a una mesa', () => {
  // @ac AC-48.9
  it('el pie del menú abre «Mis ajustes», sin «Salir de la mesa», y al cerrar el foco vuelve a su botón', async () => {
    await montarVisita({ analitica: colaDeVerdad().cola });
    const boton = await botonDelPie();
    await avanzar(10); // el título toma el foco al aparecer, antes de que nadie toque nada
    fireEvent.click(boton); // como en Safari: tocar un botón no le da el foco
    const dialogo = await hoja();
    expect(within(dialogo).getByRole('heading', { name: 'Mi propina por defecto' })).toBeInTheDocument();
    expect(within(dialogo).queryByRole('button', { name: 'Salir de la mesa' })).toBeNull();
    expect((await interruptor()).getAttribute('aria-checked')).toBe('true');
    await cerrarLaHoja();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(boton);
  });

  // @ac AC-48.9
  it('apagado antes de unirse, lo que ya había visto no sale del teléfono', async () => {
    const c = colaDeVerdad();
    const m = await montarVisita({ analitica: c.cola });
    await m.u.click(await botonDelPie());
    await m.u.click(await interruptor());
    expect((await interruptor()).getAttribute('aria-checked')).toBe('false');
    await cerrarLaHoja();
    await unirseConCifras(m);
    await avanzar(10_000);
    act(() => c.cola.vaciar());
    expect(c.enviar).not.toHaveBeenCalled();
  });

  it('encendido, como viene de fábrica, lo que vio antes sale al unirse', async () => {
    const c = colaDeVerdad();
    const m = await montarVisita({ analitica: c.cola });
    await botonDelPie();
    await unirseConCifras(m);
    expect(c.tipos()).toContain('menu_view');
  });

  it('el texto dice qué se cuenta y qué no', async () => {
    const m = await montarVisita({ analitica: colaDeVerdad().cola });
    await m.u.click(await botonDelPie());
    expect(await interruptor()).toHaveAccessibleDescription(
      'Para mejorar el menú: qué abres y cuántas veces, si buscas o filtras y cuánto lo miras antes de unirte. Nunca qué buscaste ni tus alérgenos.',
    );
  });

  it('lo que se cambió en otra pestaña se ve al abrir la hoja', async () => {
    const c = colaDeVerdad();
    const m = await montarVisita({ analitica: c.cola });
    await m.u.click(await botonDelPie());
    await cerrarLaHoja();
    act(() => c.cola.contar(false));
    await m.u.click(await botonDelPie());
    await waitFor(async () => expect((await interruptor()).getAttribute('aria-checked')).toBe('false'));
  });

  it('lo que se apagó se ve apagado al volver a abrir la hoja, y se puede volver a encender', async () => {
    const c = colaDeVerdad();
    const m = await montarVisita({ analitica: c.cola });
    await m.u.click(await botonDelPie());
    await m.u.click(await interruptor());
    await cerrarLaHoja();
    await m.u.click(await botonDelPie());
    expect((await interruptor()).getAttribute('aria-checked')).toBe('false');
    await m.u.click(await interruptor());
    expect(c.cola.seCuenta()).toBe(true);
  });
});

describe('ya en la mesa', () => {
  // @ac AC-48.8
  it('se apaga desde «Mi mesa» y lo que abre después no sale', async () => {
    const c = colaDeVerdad();
    const m = await montarMesa(undefined, { analitica: c.cola });
    await avanzar(10_000);
    c.enviar.mockClear();
    await m.u.click(screen.getByRole('button', { name: BARRA }));
    await m.u.click(within(await paginaAbierta(MI_MESA)).getByRole('button', { name: 'Mis ajustes' }));
    await m.u.click(await interruptor());
    act(() => {
      c.cola.registrar('dish_view', '00000000-0000-4000-8000-000000001001');
      c.cola.vaciar();
    });
    await avanzar(10_000);
    expect(c.enviar).not.toHaveBeenCalled();
  });

  it('desde el pie del menú trae «Salir de la mesa», y al salir la hoja se va y no vuelve sola', async () => {
    const m = await montarVisita({ analitica: colaDeVerdad().cola });
    await botonDelPie();
    await unirseConCifras(m);
    await m.u.click(await botonDelPie());
    const dialogo = await hoja();
    await m.u.click(within(dialogo).getByRole('button', { name: 'Salir de la mesa' }));
    await m.u.click(within(dialogo).getByRole('button', { name: 'Sí, salir de la mesa' }));
    await screen.findByRole('heading', { name: 'Saliste de la mesa' });
    expect(screen.queryByRole('dialog')).toBeNull();
    // Quien vuelve a entrar vuelve a mirar el menú, sin la hoja que dejó abierta.
    await m.u.click(screen.getByRole('button', { name: 'Volver a entrar' }));
    await screen.findByRole('button', { name: 'Unirme a la mesa 7' });
    await botonDelPie();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
