import { pasaElFrenoDelAviso } from '../llave/utilesPrueba';
import { act, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA } from '../../mocks/servicioEntradaSimulado';
import { crearTextosSimulados, TEXTOS_PUBLICADOS } from '../../mocks/textosSimulados';
import { abrirMiOrden, avanzar, montarMesa } from '../orden/utilesPrueba';
import { montarVisita } from '../llave/utilesPrueba';
import { analiticaFalsa } from '../menu/utilesPrueba';
import { ESPERA_TRAS_LLEGAR_MS } from './AlUnirse';
import { HojaAvisoTardio } from './AvisoTardio';

type Usuario = Awaited<ReturnType<typeof montarMesa>>['u'];

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

const RUTA_DEL_MENU = `/m/${CODIGO_SEMILLA}/menu`;
const leer = () => screen.queryByRole('button', { name: 'Leer el aviso' });

/** En la mesa, sin que los textos hayan contestado; `llegan` los contesta. */
async function enLaMesa(ruta?: string, opciones: Parameters<typeof montarMesa>[1] = {}) {
  const s = crearTextosSimulados();
  const m = await montarMesa(ruta, { ...opciones, textos: s.textos });
  await vi.waitFor(() => expect(s.peticiones()).toBe(1)); // con el menú ya pintado
  return { ...m, ...s, llegan: () => act(async () => s.contestar(TEXTOS_PUBLICADOS)) };
}

/** Los textos ya publicados, como los pinta una pantalla. */
const PUBLICADOS = { enRevision: false, version: 3, aviso: TEXTOS_PUBLICADOS.aviso!.bloques.slice(1), alUnirse: [], bajoLaNota: [] };

describe('quien se unió sin que el aviso llegara lo ve en la mesa (AC-49.11)', () => {
  // @ac AC-49.11
  it('sale una tarjeta con su título, sin mover el foco ni abrir nada; el conteo empieza al tocar «Entendido»', async () => {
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
    expect(screen.queryByRole('button', { name: 'Leer el aviso', hidden: true })).toBeNull(); // no se queda asomada detrás
    const hoja = screen.getByRole('dialog', { name: 'Aviso de prueba' });
    expect(hoja).toHaveTextContent('Primer párrafo de prueba.');
    expect(hoja).toHaveTextContent('Último párrafo de prueba.');
    expect(within(hoja).getAllByText('Aviso de prueba')).toHaveLength(1);
    expect(within(hoja).getByRole('switch', { name: 'Contar cómo uso el menú y si entro con el wifi' })).toBeInTheDocument();
    expect(m.guardado()).toBeNull(); // tenerlo delante no es haber dicho que sí (AC-49.11)
    const entendido = within(hoja).getByRole('button', { name: 'Entendido' });
    await m.u.click(entendido);
    expect(m.guardado()).toBeNull(); // el segundo de un doble toque en «Leer el aviso»
    expect(hoja).toBeInTheDocument();
    await avanzar(ESPERA_TRAS_LLEGAR_MS);
    await m.u.click(entendido);
    expect(m.guardado()).toBe('3');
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
  it.each([
    ['la ×', (u: Usuario) => u.click(screen.getByRole('button', { name: 'Cerrar el aviso' }))],
    ['tocar fuera', (u: Usuario) => u.click(screen.getByTestId('fondo-hoja'))],
    ['Escape', (u: Usuario) => u.keyboard('{Escape}')],
  ])('cerrarlo con %s es lo mismo que «Ahora no»: ni queda dicho que sí ni insiste', async (_nombre, cerrar) => {
    const m = await enLaMesa();
    await m.llegan();
    await avanzar(ESPERA_TRAS_LLEGAR_MS);
    await m.u.click(leer()!);
    await cerrar(m.u); // el segundo de un doble toque cae fuera de la hoja: no la cierra
    expect(screen.getByRole('dialog', { name: 'Aviso de prueba' })).toBeInTheDocument();
    await avanzar(ESPERA_TRAS_LLEGAR_MS);
    await cerrar(m.u);
    expect(screen.queryByRole('dialog')).toBeNull();
    await avanzar(60_000);
    expect(leer()).toBeNull();
    expect(m.guardado()).toBeNull();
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

  // @ac AC-49.11
  it('con un platillo abierto no tapa «Volver al menú»: sale al volver', async () => {
    const m = await enLaMesa(RUTA_DEL_MENU);
    await m.u.click((await screen.findAllByRole('button', { name: /Guacamole de la casa/ }))[0]!);
    const volver = await screen.findByRole('button', { name: 'Volver al menú' });
    await m.llegan();
    await avanzar(1_000);
    expect(leer()).toBeNull();
    await m.u.click(volver);
    expect(leer()).toBeInTheDocument();
  });

  // @ac AC-49.11
  it('con otro aviso en el mismo sitio espera a que lo cierren', async () => {
    const m = await enLaMesa(undefined, { noSubieron: ['Guacamole de la casa'] });
    await m.llegan();
    expect(leer()).toBeNull();
    await pasaElFrenoDelAviso();
    await m.u.click(screen.getByRole('button', { name: 'Entendido' }));
    expect(leer()).toBeInTheDocument();
  });

  // @ac AC-49.11
  it('con su cuenta abierta espera a que la cierre', async () => {
    const m = await enLaMesa();
    m.cuenta.cerrarPorPersonal('Marisol', 4800);
    await screen.findByRole('dialog', { name: 'Mi cuenta' });
    await m.llegan();
    expect(leer()).toBeNull();
    await m.u.keyboard('{Escape}');
    expect(leer()).toBeInTheDocument();
  });

  // @ac AC-49.11
  it('si deja de estar en la mesa mientras lo lee, la hoja se quita: ahí no hay nada que contar', async () => {
    const m = await enLaMesa();
    await m.llegan();
    await avanzar(ESPERA_TRAS_LLEGAR_MS);
    await m.u.click(leer()!);
    m.entrada.retirar();
    expect(await screen.findByRole('heading', { name: 'Ya no estás en la mesa' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(m.guardado()).toBeNull();
  });

  it('al cerrarla el foco va al título que se puede leer, no al del menú que un platillo tiene debajo', () => {
    const pantalla = (abierta: boolean) => (
      <>
        <div {...({ inert: '' } as object)}>
          <main>
            <h1 tabIndex={-1}>La Ceiba</h1>
          </main>
        </div>
        <main>
          <h1 tabIndex={-1}>Guacamole de la casa</h1>
        </main>
        <HojaAvisoTardio textos={PUBLICADOS} abierta={abierta} onEntendido={() => undefined} onCerrar={() => undefined} analitica={analiticaFalsa().analitica} />
      </>
    );
    const { rerender } = render(pantalla(true));
    rerender(pantalla(false));
    expect(screen.getByRole('heading', { name: 'Guacamole de la casa' })).toHaveFocus();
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
