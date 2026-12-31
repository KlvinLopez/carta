/**
 * T-4.148 (Spec 012): «Mi mesa» mientras se pide. La gente con quién falta, mi orden con foto y «Cantidad y nota», la orden de
 * otra persona en su lugar y el pie.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { PLATILLO_A, PLATILLO_B } from '../../mocks/servicioOrdenSimulado';
import { abrirCantidadYNota, abrirMiOrden, avanzar, montarMesa } from '../orden/utilesPrueba';
import { pasaElFreno, tocar } from './utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

const ruta = `/m/${CODIGO_SEMILLA}/menu`;
type Mesa = Awaited<ReturnType<typeof montarMesa>>;
/** El cambio de botón ignora los toques este rato (T-4.148: 600 ms). */
const FRENO_MS = 600;
/** El total va pegado al texto del botón con un espacio duro. */
const CONFIRMAR = /^Confirmar mi orden ·\s\$145\.00$/;

/** «Mi mesa» abierta, con `otros` comensales y, si se pide, con platillos en mi orden (puestos en el servidor). */
async function conLaMesa({ otros = 2, platillos = [PLATILLO_A], nota = null as string | null } = {}) {
  const m = await montarMesa(ruta, { entrada: { ocupados: otros } });
  for (const [n, p] of platillos.entries()) await act(async () => void (await m.orden.servicio.agregar(p, 1, n === 0 ? nota : null)));
  const hoja = await abrirMiOrden(m.u);
  if (platillos.length > 0) await within(hoja).findByRole('list');
  return { ...m, hoja, gente: m.entrada.miembros() };
}

const yo = (m: Mesa) => m.entrada.miembros().at(-1)!;
/** Cuánto lleva la barra, de 0 a 1. */
const avance = (hoja: HTMLElement) => Number(/scale\(([\d.]+) 1\)/.exec(hoja.querySelector('svg[data-avance] rect')!.getAttribute('transform')!)![1]);
const boton = (hoja: HTMLElement, nombre: string | RegExp) => within(hoja).getByRole('button', { name: nombre });
const hayBoton = (hoja: HTMLElement, nombre: string | RegExp) => within(hoja).queryByRole('button', { name: nombre });
const mia = (hoja: HTMLElement) => within(hoja).queryByRole('region', { name: 'Mi orden' });
const campoNota = (hoja: HTMLElement) => within(hoja).queryByLabelText('Nota para la cocina');

describe('la gente y quién falta', () => {
  // @ac AC-50.9
  it('cuenta, barra que avanza y quién falta; la lista de quien confirmó lleva su palomita', async () => {
    const m = await conLaMesa();
    const { hoja, entrada, gente } = m;
    const [beto, carla] = gente as [NonNullable<(typeof gente)[0]>, NonNullable<(typeof gente)[0]>];
    expect(within(hoja).getByText('0 de 3 listos')).toBeInTheDocument();
    expect(avance(hoja)).toBe(0);
    entrada.fijarMiembro(beto.id, { estado: 'listo', items: [] });
    expect(await within(hoja).findByText('1 de 3 listos')).toBeInTheDocument();
    expect(avance(hoja)).toBeCloseTo(1 / 3, 3);
    expect(within(hoja).getByText(`Faltan ${carla.alias} y tú`)).toBeInTheDocument();
    const suBoton = boton(hoja, `Ver la orden de ${beto.alias}`);
    expect(suBoton).toHaveAccessibleDescription('Ya confirmó su orden.');
    expect(suBoton.querySelector('[data-testid="palomita-de-listo"]')).not.toBeNull();
    expect(boton(hoja, `Ver la orden de ${carla.alias}`).querySelector('[data-testid="palomita-de-listo"]')).toBeNull();
    // Sólo falta una persona: la frase en singular.
    entrada.fijarMiembro(yo(m).id, { estado: 'listo' });
    expect(await within(hoja).findByText(`Falta ${carla.alias}`)).toBeInTheDocument();
    entrada.fijarMiembro(carla.id, { estado: 'listo', items: [] });
    entrada.fijarMiembro(yo(m).id, { estado: 'armando' });
    expect(await within(hoja).findByText('Faltas tú')).toBeInTheDocument();
  });

  // @ac AC-50.9
  it('desde la segunda orden sólo falta quien agregó algo y no ha confirmado (AC-29.2)', async () => {
    const { hoja, entrada, gente } = await conLaMesa();
    const [beto, carla] = [gente[0]!, gente[1]!];
    entrada.fijarComandas([{ id: '00000000-0000-4000-8000-0000000c0001', secuencia: 1, estado: 'servida', creada_en: '2026-11-30T20:15:00Z' }]);
    const tostadas = [{ platillo_id: PLATILLO_B, nombre: 'Tostadas de atún', cantidad: 1, notas: null }];
    entrada.fijarMiembro(carla.id, { estado: 'armando', items: tostadas });
    // El servidor simulado de la mesa no sabe de mi orden: se la pone la prueba.
    entrada.fijarMiembro(entrada.miembros().at(-1)!.id, { items: tostadas });
    expect(await within(hoja).findByText(`Faltan ${carla.alias} y tú`)).toBeInTheDocument();
    expect(within(hoja).queryByText(new RegExp(`Faltan .*${beto.alias}`))).toBeNull();
  });
});

describe('la gente que cambia de alto', () => {
  // @ac AC-50.26
  it('si la fila de la gente crece sola, un toque inmediato a lo de abajo no cuenta', async () => {
    let alto = 100;
    // jsdom no mide: se le dice cuánto mide la sección de la mesa.
    const medida = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.getAttribute('aria-label') === 'La mesa' ? alto : 0;
    });
    const { u, hoja, entrada, gente } = await conLaMesa();
    await pasaElFreno();
    alto = 122; // un nombre que pasa a dos renglones
    entrada.fijarMiembro(gente[0]!.id, { alias: 'Maximiliano de la Torre' });
    await within(hoja).findByRole('button', { name: 'Ver la orden de Maximiliano de la Torre' });
    await u.click(boton(hoja, /^Cantidad y nota de /));
    expect(campoNota(hoja)).toBeNull();
    await avanzar(FRENO_MS);
    await u.click(boton(hoja, /^Cantidad y nota de /));
    expect(campoNota(hoja)).not.toBeNull();
    medida.mockRestore();
  });
});

describe('mi orden con foto, precio y nota', () => {
  // @ac AC-50.9
  it('cada platillo lleva su foto o dibujo, su precio y la nota escrita, y el total junto al título', async () => {
    const { hoja, orden } = await conLaMesa({ platillos: [PLATILLO_A, PLATILLO_B], nota: 'Sin ajonjolí' });
    const region = mia(hoja)!;
    expect(within(region).getByRole('heading', { name: 'Mi orden' })).toBeInTheDocument();
    expect(within(region).getByTestId('subtotal')).toHaveTextContent('$330.00');
    const [guacamole, tostadas] = within(region).getAllByRole('listitem') as [HTMLElement, HTMLElement];
    expect(guacamole.querySelector('img')).toHaveAttribute('src', expect.stringContaining('/'));
    expect(within(guacamole).getByText('Guacamole de la casa')).toBeInTheDocument();
    expect(within(guacamole).getByText('$145.00')).toBeInTheDocument();
    expect(within(guacamole).getByText('«Sin ajonjolí»')).toBeInTheDocument();
    expect(within(tostadas).queryByText(/«/)).toBeNull();
    await act(async () => void (await orden.servicio.cambiar(orden.orden()!.items[0]!.id, { cantidad: 2 })));
    expect(await within(region).findByText('2 × Guacamole de la casa')).toBeInTheDocument();
    expect(within(region).getByTestId('subtotal')).toHaveTextContent('$475.00');
  });

  // @ac AC-50.9
  it('si el platillo ya no está en el menú, lleva el dibujo', async () => {
    const { hoja, orden } = await conLaMesa();
    const o = orden.orden()!;
    act(() => orden.fijar({ ...o, items: o.items.map((i) => ({ ...i, platillo_id: '00000000-0000-4000-8000-00000000ffff' })) }));
    await waitFor(() => expect(mia(hoja)!.querySelector('svg[data-clave="general"]')).not.toBeNull());
    expect(mia(hoja)!.querySelector('img')).toBeNull();
  });

  // @ac AC-50.29
  it('la nota escrita se lee sin abrir nada; «Cantidad y nota» abre la cantidad, «Quitar» y el campo, de a una', async () => {
    const { u, hoja } = await conLaMesa({ platillos: [PLATILLO_A, PLATILLO_B], nota: 'Sin ajonjolí' });
    expect(within(hoja).getByText('«Sin ajonjolí»')).toBeInTheDocument();
    expect(campoNota(hoja)).toBeNull();
    expect(within(hoja).queryByRole('group', { name: /^Cantidad de/ })).toBeNull();
    expect(hayBoton(hoja, 'Quitar')).toBeNull();
    const abrir = boton(hoja, 'Cantidad y nota de Guacamole de la casa');
    expect(abrir).toHaveAttribute('aria-expanded', 'false');
    await u.click(abrir);
    expect(abrir).toHaveAttribute('aria-expanded', 'true');
    expect(campoNota(hoja)).toHaveValue('Sin ajonjolí');
    expect(within(hoja).getByRole('group', { name: 'Cantidad de Guacamole de la casa' })).toBeInTheDocument();
    expect(boton(hoja, 'Quitar')).toBeInTheDocument();
    await u.click(boton(hoja, 'Cantidad y nota de Tostadas de atún'));
    expect(abrir).toHaveAttribute('aria-expanded', 'false');
    expect(within(hoja).getAllByLabelText('Nota para la cocina')).toHaveLength(1);
    expect(within(hoja).getByText('«Sin ajonjolí»')).toBeInTheDocument();
  });

  // @ac AC-50.29
  it('plegar con algo sin guardar lo guarda, aunque el campo no haya perdido el foco (iPhone)', async () => {
    const { hoja, orden, u } = await conLaMesa();
    await abrirCantidadYNota(u, hoja);
    fireEvent.change(campoNota(hoja)!, { target: { value: 'Sin cebolla' } });
    fireEvent.click(boton(hoja, 'Cantidad y nota de Guacamole de la casa'));
    await waitFor(() => expect(orden.orden()!.items[0]!.notas).toBe('Sin cebolla'));
    expect(await within(hoja).findByText('«Sin cebolla»')).toBeInTheDocument();
    expect(within(hoja).queryByText('Sin guardar')).toBeNull();
    expect(orden.llamadas.filter((l) => l.metodo === 'cambiar')).toHaveLength(1);
  });

  // @ac AC-50.29
  it('si plegarla no la pudo guardar, la nota se queda a la vista y se dice que está sin guardar', async () => {
    const { hoja, orden, u } = await conLaMesa();
    await abrirCantidadYNota(u, hoja);
    orden.fallarUnaVez('cambiar', errorSimulado(0, 'SIN_RED', 'Sin conexión.'));
    fireEvent.change(campoNota(hoja)!, { target: { value: 'Sin cebolla' } });
    fireEvent.click(boton(hoja, 'Cantidad y nota de Guacamole de la casa'));
    expect(await within(hoja).findByText('Sin guardar')).toBeInTheDocument();
    expect(within(hoja).getByText('«Sin cebolla»')).toBeInTheDocument();
    await u.click(boton(hoja, 'Cantidad y nota de Guacamole de la casa'));
    expect(campoNota(hoja)).toHaveValue('Sin cebolla');
  });

  // @ac AC-50.29
  it('una nota que no cabe se dice plegada, y «Confirmar» abre su campo sin mandar nada', async () => {
    const { u, hoja, orden } = await conLaMesa({ platillos: [PLATILLO_A, PLATILLO_B] });
    await abrirCantidadYNota(u, hoja, 'Tostadas de atún');
    fireEvent.change(campoNota(hoja)!, { target: { value: 'a'.repeat(143) } });
    await u.click(boton(hoja, 'Cantidad y nota de Tostadas de atún'));
    expect(within(hoja).getByText('Máximo 140 letras: sobran 3.')).toBeInTheDocument();
    expect(campoNota(hoja)).toBeNull();
    await tocar(u, boton(hoja, /^Confirmar mi orden/));
    expect(campoNota(hoja)).toHaveFocus();
    expect(campoNota(hoja)).toHaveValue('a'.repeat(143));
    expect(campoNota(hoja)!.closest('li')).toHaveTextContent('Tostadas de atún');
    expect(orden.llamadas.filter((l) => l.metodo === 'confirmar' || l.metodo === 'cambiar')).toHaveLength(0);
  });
});

describe('la orden de otra persona', () => {
  const conSusEnchiladas = async () => {
    const m = await conLaMesa();
    const beto = m.gente[0]!;
    m.entrada.fijarMiembro(beto.id, { estado: 'listo', items: [{ platillo_id: PLATILLO_B, nombre: 'Tostadas de atún', cantidad: 2, notas: 'Sin crema' }] });
    await within(m.hoja).findByText('1 de 3 listos');
    return { ...m, beto };
  };

  // @ac AC-50.10
  it('sale en el lugar de la mía, sólo para verla, y «Ver mi orden» regresa', async () => {
    const { u, hoja, beto } = await conSusEnchiladas();
    await tocar(u, boton(hoja, `Ver la orden de ${beto.alias}`));
    expect(within(hoja).getByRole('heading', { name: `La orden de ${beto.alias}` })).toBeInTheDocument();
    expect(mia(hoja)).toBeNull();
    expect(within(hoja).getByText('2 × Tostadas de atún')).toBeInTheDocument();
    expect(within(hoja).getByText('«Sin crema»')).toBeInTheDocument();
    expect(within(hoja).getByText('Ya confirmó su orden.', { selector: 'p' })).toBeInTheDocument();
    expect(campoNota(hoja)).toBeNull();
    expect(hayBoton(hoja, /^Cantidad y nota|^Quitar|^Agregar uno/)).toBeNull();
    await tocar(u, boton(hoja, 'Ver mi orden'));
    expect(mia(hoja)).not.toBeNull();
    expect(within(hoja).queryByRole('heading', { name: `La orden de ${beto.alias}` })).toBeNull();
  });

  // @ac AC-50.10
  it('mi círculo regresa a mi orden en lugar de cambiar mi nombre, y después sí lo cambia', async () => {
    const { u, hoja, beto } = await conSusEnchiladas();
    await tocar(u, boton(hoja, `Ver la orden de ${beto.alias}`));
    await tocar(u, boton(hoja, /^Tú, .*Ver mi orden$/));
    expect(mia(hoja)).not.toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    await tocar(u, boton(hoja, /^Tú, .*Cambiar mi nombre$/));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  // @ac AC-50.10
  it('si sale la orden de la mesa mientras la veo, se vuelve a la mía', async () => {
    const { u, hoja, entrada, beto } = await conSusEnchiladas();
    await tocar(u, boton(hoja, `Ver la orden de ${beto.alias}`));
    entrada.fijarComandas([{ id: '00000000-0000-4000-8000-0000000c0001', secuencia: 1, estado: 'abierta', creada_en: '2026-11-30T20:15:00Z' }]);
    await waitFor(() => expect(within(hoja).queryByRole('heading', { name: `La orden de ${beto.alias}` })).toBeNull());
    expect(boton(hoja, /^Tú, /)).toHaveAttribute('data-elegida');
    expect(boton(hoja, `Ver la orden de ${beto.alias}`)).toHaveAttribute('aria-pressed', 'false');
  });

  // @ac AC-50.29
  it('viendo la suya, «Confirmar» con una nota mía que no cabe regresa a mi orden y abre ese campo', async () => {
    const { u, hoja, beto, orden } = await conSusEnchiladas();
    await abrirCantidadYNota(u, hoja, 'Guacamole de la casa');
    fireEvent.change(campoNota(hoja)!, { target: { value: 'a'.repeat(143) } });
    await tocar(u, boton(hoja, `Ver la orden de ${beto.alias}`));
    expect(campoNota(hoja)).toBeNull();
    await tocar(u, boton(hoja, /^Confirmar mi orden/));
    expect(within(hoja).queryByRole('heading', { name: `La orden de ${beto.alias}` })).toBeNull();
    expect(campoNota(hoja)).toHaveFocus();
    expect(campoNota(hoja)).toHaveValue('a'.repeat(143));
    expect(orden.llamadas.filter((l) => l.metodo === 'confirmar' || l.metodo === 'cambiar')).toHaveLength(0);
  });

  // @ac AC-50.26
  it('si cambia su orden, un toque inmediato no cuenta', async () => {
    const { u, hoja, entrada, beto } = await conSusEnchiladas();
    await tocar(u, boton(hoja, `Ver la orden de ${beto.alias}`));
    await pasaElFreno();
    entrada.fijarMiembro(beto.id, {
      estado: 'listo',
      items: [
        { platillo_id: PLATILLO_A, nombre: 'Guacamole de la casa', cantidad: 1, notas: null },
        { platillo_id: PLATILLO_B, nombre: 'Tostadas de atún', cantidad: 2, notas: 'Sin crema' },
      ],
    });
    await within(hoja).findByText('Guacamole de la casa');
    await u.click(boton(hoja, 'Ver mi orden'));
    expect(within(hoja).getByRole('heading', { name: `La orden de ${beto.alias}` })).toBeInTheDocument();
    await avanzar(FRENO_MS);
    await u.click(boton(hoja, 'Ver mi orden'));
    expect(mia(hoja)).not.toBeNull();
  });

  // @ac AC-50.26
  it('si esa persona se va, mi orden vuelve sola y un toque inmediato no cuenta', async () => {
    const { u, hoja, entrada, beto, orden } = await conSusEnchiladas();
    await tocar(u, boton(hoja, `Ver la orden de ${beto.alias}`));
    await pasaElFreno();
    entrada.fijarMiembro(beto.id, { estado: 'retirado' } as never);
    await waitFor(() => expect(mia(hoja)).not.toBeNull());
    await u.click(boton(hoja, 'Cantidad y nota de Guacamole de la casa'));
    expect(campoNota(hoja)).toBeNull();
    expect(orden.orden()!.items).toHaveLength(1);
  });
});

describe('el pie', () => {
  // @ac AC-50.26
  it('el pie que se va o que aparece solo no deja que un toque inmediato haga algo', async () => {
    const { u, hoja, orden } = await conLaMesa();
    const quitar = () => act(async () => void (await orden.servicio.quitar(orden.orden()!.items[0]!.id)));
    // Otra pestaña la vacía: el pie se va y lo de debajo queda donde estaba el dedo.
    await quitar();
    await u.click(await within(hoja).findByRole('button', { name: 'No voy a pedir' }));
    expect(orden.llamadas.filter((l) => l.metodo === 'noVoyAPedir')).toHaveLength(0);
    await pasaElFreno();
    // Vuelve a haber un platillo en la misma orden: el pie sale solo.
    await act(async () => void (await orden.servicio.agregar(PLATILLO_A, 1, null)));
    const confirmar = await within(hoja).findByRole('button', { name: CONFIRMAR });
    await u.click(confirmar);
    expect(orden.llamadas.filter((l) => l.metodo === 'confirmar')).toHaveLength(0);
    await tocar(u, confirmar);
    await within(hoja).findByRole('button', { name: 'Cambiar orden' });
  });

  // @ac AC-50.26
  it('que llegue la orden vacía de quien no había pedido nada no mueve nada: el toque siguiente cuenta', async () => {
    const { u, hoja, orden, gente } = await conLaMesa({ platillos: [] });
    expect(orden.orden()).toBeNull();
    const noVoy = await within(hoja).findByRole('button', { name: 'No voy a pedir' });
    await pasaElFreno();
    const yo = gente.at(-1)!;
    await act(async () => orden.fijar({ id: '00000000-0000-4000-8000-000000000001', miembro_id: yo.id, estado: 'armando', items: [], subtotal: 0 } as never));
    await u.click(noVoy);
    expect(orden.llamadas.filter((l) => l.metodo === 'noVoyAPedir')).toHaveLength(1);
  });

  // @ac AC-50.11
  it('confirmar dice el total; después, a quién se espera y «Cambiar orden», que vuelve a armar', async () => {
    const m = await conLaMesa();
    const { u, hoja, gente, orden } = m;
    const confirmar = boton(hoja, CONFIRMAR);
    await u.click(confirmar);
    const cambiar = await within(hoja).findByRole('button', { name: 'Cambiar orden' });
    const espera = within(hoja).getByText(new RegExp(`^Esperando a ${gente[0]!.alias} y ${gente[1]!.alias}…$`));
    expect(espera).toHaveAttribute('role', 'status');
    expect(hayBoton(hoja, /^Confirmar/)).toBeNull();
    // Confirma una de las dos: se espera sólo a la otra, con su nombre.
    m.entrada.fijarMiembro(gente[0]!.id, { estado: 'listo', items: [] });
    expect(await within(hoja).findByText(`Esperando a ${gente[1]!.alias}…`)).toBeInTheDocument();
    await pasaElFreno();
    await tocar(u, cambiar);
    expect(await within(hoja).findByRole('button', { name: CONFIRMAR })).toBeInTheDocument();
    expect(orden.llamadas.filter((l) => l.metodo === 'deshacer')).toHaveLength(1);
    expect(within(hoja).queryByText(/^Esperando a /)).toBeNull();
  });

  // @ac AC-50.11
  it('apagarse y encenderse no le quita el foco a «Confirmar», aunque el navegador se lo quite al apagarlo', async () => {
    const { u, hoja, orden } = await conLaMesa();
    orden.fallarUnaVez('confirmar', errorSimulado(503, 'SERVICIO_OCUPADO', 'Ocupado.'));
    const soltar = orden.retener('confirmar');
    const confirmar = boton(hoja, CONFIRMAR);
    act(() => confirmar.focus());
    await u.keyboard('{Enter}');
    await waitFor(() => expect(confirmar).toBeDisabled());
    // jsdom deja el foco en un botón apagado; Chromium lo manda a `body`.
    act(() => confirmar.blur());
    expect(document.activeElement).toBe(document.body);
    await act(async () => soltar());
    await waitFor(() => expect(confirmar).toBeEnabled());
    expect(confirmar).toHaveFocus();
  });

  // @ac AC-50.11
  it('quien confirma con el teclado queda en «Mi orden», que dice lo que pasó', async () => {
    const { u, hoja } = await conLaMesa();
    act(() => boton(hoja, CONFIRMAR).focus());
    await u.keyboard('{Enter}');
    await within(hoja).findByRole('button', { name: 'Cambiar orden' });
    await waitFor(() => expect(mia(hoja)).toHaveFocus());
  });

  // @ac AC-50.11
  it('dos personas con el mismo nombre se distinguen como en el resto de la mesa', async () => {
    const m = await conLaMesa();
    const [a, b] = [m.gente[0]!, m.gente[1]!];
    m.entrada.fijarMiembro(a.id, { alias: 'Ana' });
    m.entrada.fijarMiembro(b.id, { alias: 'Ana' });
    await m.u.click(await within(m.hoja).findByRole('button', { name: /^Confirmar mi orden/ }));
    expect(await within(m.hoja).findByText('Esperando a Ana ●1 y Ana ●2…')).toBeInTheDocument();
    expect(boton(m.hoja, /^Ver la orden de Ana\s●2$/)).toBeInTheDocument();
  });

  // @ac AC-50.11
  it('cuando sólo falta mi confirmación, el botón lo dice', async () => {
    const { hoja, entrada, gente } = await conLaMesa();
    entrada.fijarMiembro(gente[0]!.id, { estado: 'listo', items: [] });
    entrada.fijarMiembro(gente[1]!.id, { estado: 'listo', items: [] });
    expect(await within(hoja).findByRole('button', { name: /^Confirmar\. Sólo faltas tú ·\s\$145\.00$/ })).toBeInTheDocument();
  });

  // @ac AC-50.11
  it('a solas no dice que sólo faltas tú', async () => {
    const { hoja } = await conLaMesa({ otros: 0 });
    expect(boton(hoja, CONFIRMAR)).toBeInTheDocument();
  });

  // @ac AC-50.26
  it('«Cambiar orden» aparece donde estaba «Confirmar»: un segundo toque enseguida no deshace', async () => {
    const { u, hoja, orden } = await conLaMesa();
    const confirmar = boton(hoja, /^Confirmar mi orden/);
    await u.click(confirmar);
    const cambiar = await within(hoja).findByRole('button', { name: 'Cambiar orden' });
    expect(cambiar).toBe(confirmar); // el mismo botón, así que el dedo sigue encima
    await avanzar(450);
    await u.click(cambiar);
    expect(orden.llamadas.filter((l) => l.metodo === 'deshacer')).toHaveLength(0);
    await avanzar(FRENO_MS);
    await u.click(cambiar);
    expect(orden.llamadas.filter((l) => l.metodo === 'deshacer')).toHaveLength(1);
  });

  // @ac AC-50.26
  it('cuando otra persona confirma y la frase del pie cambia, un toque inmediato no cuenta', async () => {
    const { u, hoja, gente, entrada, orden } = await conLaMesa();
    await u.click(boton(hoja, /^Confirmar mi orden/));
    await within(hoja).findByRole('button', { name: 'Cambiar orden' });
    await pasaElFreno();
    entrada.fijarMiembro(gente[0]!.id, { estado: 'listo', items: [] });
    await within(hoja).findByText(`Esperando a ${gente[1]!.alias}…`);
    await u.click(boton(hoja, 'Cambiar orden'));
    expect(orden.llamadas.filter((l) => l.metodo === 'deshacer')).toHaveLength(0);
    await avanzar(FRENO_MS);
    await u.click(boton(hoja, 'Cambiar orden'));
    expect(orden.llamadas.filter((l) => l.metodo === 'deshacer')).toHaveLength(1);
  });

  // @ac AC-50.11
  it('con la orden vacía no hay botón de confirmar: está «Explorar el menú» y «No voy a pedir»', async () => {
    const { u, hoja } = await conLaMesa({ platillos: [] });
    expect(within(hoja).getByText('Tu orden está vacía')).toBeInTheDocument();
    expect(boton(hoja, 'No voy a pedir')).toBeInTheDocument();
    expect(hayBoton(hoja, /^Confirmar/)).toBeNull();
    await tocar(u, boton(hoja, 'Explorar el menú'));
    await waitFor(() => expect(hoja).not.toBeInTheDocument());
  });
});

describe('los botones de la gente dicen lo que se ve (T-4.151, WCAG 2.5.3)', () => {
  // @ac AC-50.9
  it('el nombre sale del contenido, sin `aria-label`, y «Ya confirmó su orden.» es su descripción', async () => {
    const m = await conLaMesa();
    const [beto] = m.gente as [(typeof m.gente)[number]];
    m.entrada.fijarMiembro(beto.id, { estado: 'listo', items: [] });
    await within(m.hoja).findByText('1 de 3 listos');
    const mio = boton(m.hoja, `Tú, ${yo(m).alias}. Cambiar mi nombre`);
    const suyo = boton(m.hoja, `Ver la orden de ${beto.alias}`);
    for (const b of [mio, suyo]) expect(b).not.toHaveAttribute('aria-label');
    expect(suyo).toHaveAccessibleDescription('Ya confirmó su orden.');
    // Lo que se ve no se lee dos veces: va en un solo texto.
    expect(within(mio).getByText('Tú')).toHaveAttribute('aria-hidden', 'true');
    await act(async () => void suyo.click());
    await pasaElFreno();
    expect(boton(m.hoja, `Tú, ${yo(m).alias}. Ver mi orden`)).toBeInTheDocument();
  });
});

describe('un cambio de tamaño se mide cuando ocurre (T-4.151)', () => {
  let alto = 100;
  let avisar: () => void = () => undefined;
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!;
  beforeEach(() => {
    alto = 100;
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.getAttribute('aria-label') === 'La mesa' ? alto : 0;
      },
    });
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly f: () => void) {}
        observe(caja: Element) {
          if (caja.getAttribute('aria-label') === 'La mesa') avisar = this.f;
        }
        disconnect() {}
      },
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', original);
  });

  /** Toca el círculo de otra persona con el dedo (`detail` 1) y dice si se atendió. */
  const tocarA = async (hoja: HTMLElement, alias: string) => {
    const b = boton(hoja, `Ver la orden de ${alias}`);
    fireEvent.click(b, { detail: 1 });
    await avanzar(50);
    return b.getAttribute('aria-pressed') === 'true';
  };

  // @ac AC-50.29
  it.each([
    ['uno que no mueve nada no frena', 150, true],
    ['uno que sí cambia el alto frena', 200, false],
  ])('girado el teléfono y pasado el rato, un pintado: %s', async (_caso, altoDespues, atiende) => {
    const m = await conLaMesa();
    const [beto, carla] = m.gente as [(typeof m.gente)[number], (typeof m.gente)[number]];
    await pasaElFreno();
    alto = 150;
    await act(async () => avisar());
    await pasaElFreno();
    alto = altoDespues;
    m.entrada.fijarMiembro(beto.id, { alias: 'Bety' });
    await within(m.hoja).findByText('Bety');
    expect(await tocarA(m.hoja, carla.alias)).toBe(atiende);
  });
});
