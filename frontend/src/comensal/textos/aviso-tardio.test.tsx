import { act, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA } from '../../mocks/servicioEntradaSimulado';
import { crearTextosSimulados, TEXTOS_PUBLICADOS } from '../../mocks/textosSimulados';
import { abrirMiOrden, avanzar, montarMesa } from '../orden/utilesPrueba';
import { montarVisita } from '../llave/utilesPrueba';
import { ESPERA_TRAS_LLEGAR_MS } from './AlUnirse';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

const RUTA_DEL_MENU = `/m/${CODIGO_SEMILLA}/menu`;
const leer = () => screen.queryByRole('button', { name: 'Leer el aviso' });

/** En la mesa, sin que los textos hayan contestado; `llegan` los contesta. */
async function enLaMesa() {
  const s = crearTextosSimulados();
  const m = await montarMesa(undefined, { textos: s.textos });
  await vi.waitFor(() => expect(s.peticiones()).toBe(1)); // con el menú ya pintado
  return { ...m, ...s, llegan: () => act(async () => s.contestar(TEXTOS_PUBLICADOS)) };
}

describe('quien se unió sin que el aviso llegara lo ve en la mesa (AC-49.11)', () => {
  // @ac AC-49.11
  it('sale una tarjeta con su título, sin mover el foco ni abrir nada; leerlo lo da por enseñado', async () => {
    const m = await enLaMesa();
    expect(leer()).toBeNull();
    const foco = document.activeElement;
    await m.llegan();
    const pila = screen.getByRole('region', { name: 'Avisos de la mesa' });
    expect(pila).toHaveTextContent('Aviso de prueba');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(foco);
    expect(m.guardado()).toBeNull(); // que salga la tarjeta no es haberlo enseñado
    await m.u.click(leer()!);
    expect(screen.queryByRole('dialog')).toBeNull(); // pegado a que saliera: iba a otra cosa
    await avanzar(ESPERA_TRAS_LLEGAR_MS);
    await m.u.click(leer()!);
    const hoja = screen.getByRole('dialog', { name: 'Aviso de prueba' });
    expect(hoja).toHaveTextContent('Primer párrafo de prueba.');
    expect(hoja).toHaveTextContent('Último párrafo de prueba.');
    expect(within(hoja).getAllByText('Aviso de prueba')).toHaveLength(1);
    expect(within(hoja).getByRole('switch', { name: 'Contar cómo uso el menú' })).toBeInTheDocument();
    expect(m.guardado()).toBe('3');
    await m.u.click(within(hoja).getByRole('button', { name: 'Entendido' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(leer()).toBeNull();
    expect(document.activeElement).not.toBe(document.body); // el foco no se pierde con la tarjeta
  });

  // @ac AC-49.11
  it('«Ahora no» la quita mientras no recargue y no lo da por enseñado', async () => {
    const m = await enLaMesa();
    await m.llegan();
    await avanzar(ESPERA_TRAS_LLEGAR_MS);
    await m.u.click(screen.getByRole('button', { name: 'Ahora no' }));
    expect(leer()).toBeNull();
    expect(m.guardado()).toBeNull();
    m.vista.unmount();
    await montarMesa(undefined, { textos: crearTextosSimulados({ respuesta: TEXTOS_PUBLICADOS }).textos });
    expect(await screen.findByRole('button', { name: 'Leer el aviso' })).toBeInTheDocument();
  });

  // @ac AC-49.11
  it('a quien ya vio esta versión no se le vuelve a poner', async () => {
    const s = crearTextosSimulados({ respuesta: TEXTOS_PUBLICADOS, visto: 3 });
    await montarMesa(undefined, { textos: s.textos });
    await avanzar(1_000);
    expect(s.textos.leer().publicados).not.toBeNull();
    expect(leer()).toBeNull();
  });

  // @ac AC-49.10
  it('a quien sólo ve el menú no se le pone nada delante, ni mirando ni buscando', async () => {
    const m = await montarVisita({ textos: crearTextosSimulados({ respuesta: TEXTOS_PUBLICADOS }).textos });
    await m.u.type(await screen.findByRole('searchbox', { name: 'Buscar en el menú' }), 'mole');
    await avanzar(5_000);
    expect(leer()).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Avisos de la mesa' })).toBeNull();
  });

  // @ac AC-49.11
  it('con «Mi orden» abierta espera a que se cierre', async () => {
    const m = await enLaMesa();
    await abrirMiOrden(m.u);
    await m.llegan();
    expect(leer()).toBeNull();
    await m.u.keyboard('{Escape}');
    await avanzar(ESPERA_TRAS_LLEGAR_MS);
    await m.u.click(leer()!);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });
});

describe('la hoja del aviso y la de la cuenta (AC-49.11, AC-29.19)', () => {
  // @ac AC-49.11
  it('si el personal cierra su cuenta mientras lo lee, queda una sola hoja: la de la cuenta', async () => {
    const m = await enLaMesa();
    await m.llegan();
    await avanzar(ESPERA_TRAS_LLEGAR_MS);
    await m.u.click(leer()!);
    m.cuenta.cerrarPorPersonal('Marisol', 4800);
    expect(await screen.findByRole('dialog', { name: 'Mi cuenta' })).toBeInTheDocument();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });
});

describe('el menú no espera a los textos (AC-49.11)', () => {
  // @ac AC-49.11
  it('se piden cuando el menú ya se pintó, no antes, y el menú se usa sin que contesten', async () => {
    const s = crearTextosSimulados();
    let soltar = () => {};
    const m = await montarMesa(RUTA_DEL_MENU, { textos: s.textos, preparar: ({ menu }) => void (soltar = menu.retener()) });
    await avanzar(3_000);
    expect([m.menu.llamadas.length > 0, s.peticiones()]).toEqual([true, 0]); // el menú viene en camino: nada compite con él
    await act(async () => soltar());
    expect((await screen.findAllByText('Guacamole de la casa')).length).toBeGreaterThan(0);
    await vi.waitFor(() => expect(s.peticiones()).toBe(1));
    await m.u.type(screen.getByRole('searchbox', { name: 'Buscar en el menú' }), 'atún');
    await vi.waitFor(() => expect(screen.queryAllByText('Guacamole de la casa')).toHaveLength(0));
  });
});
