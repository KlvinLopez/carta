/**
 * Cambiar la cantidad o la nota de un platillo que ya no está en mi orden (T-4.142): el servidor da el mismo 404 que por uno
 * que salió del menú. Cuál de los dos fue lo dice la mesa, leída otra vez; el teléfono no lo adivina.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { PLATILLO_A, PLATILLO_B } from '../../mocks/servicioOrdenSimulado';
import { abrirMiOrden, avanzar, montarMesa, CONFIRMAR, abrirCantidadYNota } from './utilesPrueba';

const NO_ESTA = '«Guacamole de la casa» ya no está en tu orden.';
const NO_ESTA_NI_SU_NOTA = '«Guacamole de la casa» ya no está en tu orden, y la nota que escribiste no se guardó.';
const NO_DISPONIBLE = 'Ese platillo ya no está disponible hoy.';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

/** Dos platillos en «Mi orden» abierta, y una línea que no dice nada: lo de otra pestaña sólo se sabe leyendo la mesa. */
async function conDosPlatillos(opciones: Parameters<typeof montarMesa>[1] = {}) {
  const m = await montarMesa(`/m/${CODIGO_SEMILLA}/menu`, {
    entrada: { linea: { modo: 'muda' } },
    orden: { alCambiar: () => undefined },
    ...opciones,
    preparar: ({ entrada, orden }) => {
      void orden.servicio.agregar(PLATILLO_A, 1, null).then(() => orden.servicio.agregar(PLATILLO_B, 1, null)).then(() => entrada.fijarMiOrden(orden.orden()));
    },
  });
  const hoja = await abrirMiOrden(m.u);
  await within(hoja).findByText('Guacamole de la casa');
  await abrirCantidadYNota(m.u, hoja, 'Guacamole de la casa');
  const [guacamole, tostadas] = m.orden.orden()!.items.map((i) => i.id) as [string, string];
  return { ...m, hoja, guacamole, tostadas };
}
type Mesa = Awaited<ReturnType<typeof conDosPlatillos>>;

/** La otra pestaña quitó el guacamole y este teléfono no se enteró. */
async function quitadoEnOtraPestana(m: Mesa) {
  await m.orden.servicio.quitar(m.guacamole);
  m.entrada.fijarMiOrden(m.orden.orden());
}
const nota = (m: Mesa) => within(m.hoja).getAllByRole<HTMLInputElement>('textbox', { name: 'Nota para la cocina' })[0]!;
const alerta = (m: Mesa) => within(m.hoja).findByRole('alert');
const uno = (m: Mesa) => within(m.hoja).getByRole('button', { name: 'Agregar uno de Guacamole de la casa' });

describe('un 404 al cambiar un platillo', () => {
  // @ac AC-10.2
  it('la cantidad de uno que se quitó en otra pestaña: ya no está en tu orden, y se deja de ver', async () => {
    const m = await conDosPlatillos();
    await quitadoEnOtraPestana(m);
    await m.u.click(uno(m));
    expect((await alerta(m)).textContent).toBe(NO_ESTA);
    expect(within(m.hoja).queryByRole('button', { name: 'Cantidad y nota de Guacamole de la casa' })).toBeNull();
    expect(screen.queryByText(NO_DISPONIBLE)).toBeNull();
  });

  // @ac AC-10.6
  it('su nota: se dice que no se guardó', async () => {
    const m = await conDosPlatillos();
    await quitadoEnOtraPestana(m);
    fireEvent.change(nota(m), { target: { value: 'sin cebolla' } });
    fireEvent.blur(nota(m));
    expect((await alerta(m)).textContent).toBe(NO_ESTA_NI_SU_NOTA);
  });

  // @ac AC-10.6
  it('su nota y luego su cantidad, seguidas: lo de la nota no se calla', async () => {
    const m = await conDosPlatillos();
    await quitadoEnOtraPestana(m);
    const soltar = m.orden.retener('cambiar');
    fireEvent.change(nota(m), { target: { value: 'sin cebolla' } });
    fireEvent.blur(nota(m));
    fireEvent.click(uno(m));
    soltar();
    expect((await alerta(m)).textContent).toBe(NO_ESTA_NI_SU_NOTA);
    await avanzar(300);
    expect((await alerta(m)).textContent).toBe(NO_ESTA_NI_SU_NOTA);
  });

  // @ac AC-10.6
  it('mientras la mesa no contesta no se dice nada, tampoco «no pudimos»', async () => {
    const m = await conDosPlatillos();
    await quitadoEnOtraPestana(m);
    const soltar = m.entrada.retener('estado');
    fireEvent.change(nota(m), { target: { value: 'sin cebolla' } });
    fireEvent.click(within(m.hoja).getByRole('button', { name: CONFIRMAR }));
    await avanzar(1_000);
    expect(m.orden.llamadas.some((l) => l.metodo === 'cambiar')).toBe(true);
    expect(within(m.hoja).queryByRole('alert')).toBeNull();
    soltar();
    await waitFor(async () => expect((await alerta(m)).textContent).toBe(NO_ESTA_NI_SU_NOTA));
  });

  // @ac AC-10.6
  it('borrar su nota no pierde nada escrito', async () => {
    const m = await conDosPlatillos();
    fireEvent.change(nota(m), { target: { value: 'sin cebolla' } });
    fireEvent.blur(nota(m));
    await waitFor(() => expect(m.orden.orden()!.items[0]!.notas).toBe('sin cebolla'));
    await quitadoEnOtraPestana(m);
    fireEvent.change(nota(m), { target: { value: '' } });
    fireEvent.blur(nota(m));
    expect((await alerta(m)).textContent).toBe(NO_ESTA);
  });

  // @ac AC-10.6
  it('al confirmar con una nota suya escrita: no confirma y dice por qué', async () => {
    const m = await conDosPlatillos();
    await quitadoEnOtraPestana(m);
    fireEvent.change(nota(m), { target: { value: 'sin cebolla' } });
    fireEvent.click(within(m.hoja).getByRole('button', { name: CONFIRMAR }));
    await waitFor(async () => expect((await alerta(m)).textContent).toBe(NO_ESTA_NI_SU_NOTA));
    expect(m.orden.clavesConfirmar()).toHaveLength(0);
    await waitFor(() => expect(within(m.hoja).getByRole('button', { name: CONFIRMAR })).toBeEnabled());
  });

  // @ac AC-10.2
  it('uno que salió del menú y sigue en la orden: ya no está disponible', async () => {
    const m = await conDosPlatillos();
    m.orden.darDeBaja(PLATILLO_A);
    await m.u.click(uno(m));
    expect((await alerta(m)).textContent).toBe(NO_DISPONIBLE);
    expect(within(m.hoja).getByRole('group', { name: 'Cantidad de Guacamole de la casa' })).toHaveTextContent('1');
  });

  // @ac AC-11.1
  it('con la ronda ya en la cocina: enseña la ronda y no habla del platillo', async () => {
    const m = await conDosPlatillos();
    m.orden.cerrarRonda();
    m.entrada.fijarMiOrden(null);
    m.entrada.fijarComandas([{ id: '00000000-0000-4000-8000-0000000c0001', secuencia: 1, estado: 'abierta', creada_en: '2026-12-30T20:15:00Z' }]);
    await m.u.click(uno(m));
    expect(await within(m.hoja).findByText('Tu ronda ya salió. ¿Quieres algo más?')).toBeInTheDocument();
    expect(within(m.hoja).queryByRole('alert')).toBeNull();
  });

  // @ac AC-10.6
  it('con una lectura de antes todavía en camino: decide la que salió después del 404', async () => {
    const m = await conDosPlatillos({ entrada: { linea: { modo: 'normal' } } });
    const soltar = m.entrada.retener('estado');
    await quitadoEnOtraPestana(m); // el aviso llega y su lectura queda en camino
    await avanzar(50);
    const dichos = new Set<string>();
    const mira = new MutationObserver(() => void dichos.add(within(m.hoja).queryByRole('alert')?.textContent ?? ''));
    mira.observe(m.hoja, { childList: true, subtree: true, characterData: true });
    fireEvent.change(nota(m), { target: { value: 'Alergia al cacahuate' } });
    fireEvent.blur(nota(m));
    await avanzar(50);
    soltar();
    const soltarLaSiguiente = m.entrada.retener('estado'); // la que el canal pide después: en un solo paso, `act` junta los pintados
    await avanzar(50);
    soltarLaSiguiente();
    await avanzar(500);
    mira.disconnect();
    expect((await alerta(m)).textContent).toBe(NO_ESTA_NI_SU_NOTA);
    expect([...dichos].filter(Boolean)).toEqual([NO_ESTA_NI_SU_NOTA]);
    expect(within(m.hoja).queryByText('Guacamole de la casa')).toBeNull();
  });

  // @ac AC-10.6
  it('si la mesa no se pudo leer y el platillo se va después, la nota perdida se dice igual', async () => {
    const m = await conDosPlatillos({ entrada: { linea: { modo: 'normal' } } });
    await m.orden.servicio.quitar(m.guacamole);
    m.entrada.fallarUnaVez('estado', errorSimulado(0, 'SIN_RED', 'x'));
    fireEvent.change(nota(m), { target: { value: 'Alergia al cacahuate' } });
    fireEvent.blur(nota(m));
    expect((await alerta(m)).textContent).toBe('No pudimos completar la acción. Inténtalo de nuevo.');
    m.entrada.fijarMiOrden(m.orden.orden());
    await waitFor(async () => expect((await alerta(m)).textContent).toBe(NO_ESTA_NI_SU_NOTA));
  });

  // @ac AC-10.6
  it('una nota a medio escribir de un platillo que se quita en otra pestaña: se dice al irse', async () => {
    const m = await conDosPlatillos({ entrada: { linea: { modo: 'normal' } } });
    fireEvent.change(nota(m), { target: { value: 'Alergia al cacahuate' } });
    await quitadoEnOtraPestana(m);
    await waitFor(async () => expect((await alerta(m)).textContent).toBe(NO_ESTA_NI_SU_NOTA));
  });

  // @ac AC-10.6
  it('dos con su nota sin guardar que se quitan a la vez: se dicen los dos', async () => {
    const m = await conDosPlatillos({ entrada: { linea: { modo: 'normal' } } });
    // Dos veces: al salir del campo y al plegarlo para abrir el del otro platillo.
    m.orden.fallarUnaVez('cambiar', errorSimulado(0, 'SIN_RED', 'x'));
    m.orden.fallarUnaVez('cambiar', errorSimulado(0, 'SIN_RED', 'x'));
    fireEvent.change(nota(m), { target: { value: 'Alergia al cacahuate' } });
    fireEvent.blur(nota(m));
    await alerta(m);
    fireEvent.click(within(m.hoja).getByRole('button', { name: /^Cantidad y nota de Tostadas/ }));
    await avanzar(100);
    fireEvent.change(nota(m), { target: { value: 'Sin sal' } });
    for (const { id } of m.orden.orden()!.items) await m.orden.servicio.quitar(id);
    m.entrada.fijarMiOrden(m.orden.orden());
    await waitFor(async () =>
      expect((await alerta(m)).textContent).toMatch(/^«Guacamole de la casa» y «.+» ya no están en tu orden, y las notas que escribiste no se guardaron\.$/),
    );
  });

  // @ac AC-10.2
  it('la primera lectura puede salir de una copia de antes de quitarlo: no dice que se agotó', async () => {
    const m = await conDosPlatillos();
    const deAntes = m.orden.orden();
    await m.orden.servicio.quitar(m.guacamole);
    m.entrada.fijarMiOrden(deAntes);
    const soltar = m.entrada.retener('estado');
    await m.u.click(uno(m));
    await avanzar(50);
    soltar();
    await avanzar(1);
    expect(within(m.hoja).queryByRole('alert')).toBeNull();
    m.entrada.fijarMiOrden(m.orden.orden(), false);
    const dichos = new Set<string>();
    const mira = new MutationObserver(() => void dichos.add(within(m.hoja).queryByRole('alert')?.textContent ?? ''));
    mira.observe(m.hoja, { childList: true, subtree: true, characterData: true });
    await avanzar(500);
    mira.disconnect();
    expect([...dichos].filter(Boolean)).toEqual([NO_ESTA]);
  });

  // @ac AC-10.2
  it('si lo quitó esta persona, su nota se va sin decir nada, también si la respuesta se perdió', async () => {
    const m = await conDosPlatillos({ entrada: { linea: { modo: 'normal' } } });
    fireEvent.change(nota(m), { target: { value: 'Alergia al cacahuate' } });
    m.orden.perderRespuesta('quitar');
    await m.u.click(within(m.hoja).getAllByRole('button', { name: 'Quitar' })[0]!);
    await alerta(m); // «Sin conexión»: el platillo vuelve a verse
    m.entrada.fijarMiOrden(m.orden.orden());
    await waitFor(() => expect(within(m.hoja).queryByText('Guacamole de la casa')).toBeNull());
    await avanzar(100);
    expect(within(m.hoja).queryByRole('alert')).toBeNull();
  });

  // @ac AC-10.2
  it('si la mesa no se puede leer, no inventa cuál de las dos fue', async () => {
    const m = await conDosPlatillos();
    await quitadoEnOtraPestana(m);
    m.entrada.fallarUnaVez('estado', errorSimulado(0, 'SIN_RED', 'x'));
    await m.u.click(uno(m));
    expect((await alerta(m)).textContent).toBe('No pudimos completar la acción. Inténtalo de nuevo.');
  });
});
