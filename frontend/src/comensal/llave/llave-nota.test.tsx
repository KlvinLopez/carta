/**
 * Lo armado con una nota que no cabe (T-4.97, AC-10.1 y AC-10.3): desde el menú no deja unirse y lleva al campo; con el QR
 * de una llave o al cambiarse de mesa no hay campo que corregir, así que la persona entra, ese platillo no sube y se le dice.
 * Y lo escrito sin guardar antes de unirse sube con ella.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA, crearServicioEntradaSimulado, MIEMBRO_EN_LA_OTRA, SESION_DE_LA_OTRA, type OpcionesEntradaSimulado } from '../../mocks/servicioEntradaSimulado';
import { PLATILLO_A, PLATILLO_B } from '../../mocks/servicioOrdenSimulado';
import type { AlmacenArmado } from '../armado/almacenArmado';
import { montarMesa } from '../orden/utilesPrueba';
import { soltarLlaveDelEnlace } from './enlace';
import { PantallaLlave } from './PantallaLlave';
import { almacenArmadoDePrueba, botonUnirme, CIFRAS, montarVisita, SECRETO } from './utilesPrueba';
import { pasaElFrenoDelAviso } from './utilesPrueba';
import { alMenu, MI_MESA, paginaAbierta } from '../mesa/utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  soltarLlaveDelEnlace();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.useRealTimers();
  soltarLlaveDelEnlace();
  window.history.pushState(null, '', '/');
});

/** Un guacamole y unas tostadas armadas, con estas notas guardadas. */
function armar(almacen: AlmacenArmado, notas: [string | null, string | null], escritas: Record<string, string> = {}) {
  const item = (id: string, platillo_id: string, nombre: string, precio: number, nota: string | null) => ({ id, platillo_id, nombre, cantidad: 1, notas: nota, precio_unitario: precio, subtotal: precio });
  almacen.marcarVisto('la-ceiba');
  almacen.guardar(
    'la-ceiba',
    { id: 'armado', estado: 'armando', subtotal: 330, items: [item('armado-1', PLATILLO_A, 'Guacamole de la casa', 145, notas[0]), item('armado-2', PLATILLO_B, 'Tostadas de atún', 185, notas[1])] },
    escritas,
  );
}

const campos = (hoja: HTMLElement) => within(hoja).getAllByRole<HTMLInputElement>('textbox', { name: 'Nota para la cocina' });
const escribir = (el: HTMLElement, texto: string) => fireEvent.change(el, { target: { value: texto } });
/** El campo del platillo `i`, abriendo su «Cantidad y nota»; sólo hay uno a la vez (T-4.148). */
const campoDe = (hoja: HTMLElement, i: number) => {
  const b = within(hoja).getAllByRole('button', { name: /^Cantidad y nota de / })[i]!;
  if (b.getAttribute('aria-expanded') !== 'true') fireEvent.click(b);
  return campos(hoja)[0]!;
};
const uniones = (m: { entrada: ReturnType<typeof crearServicioEntradaSimulado> }) => m.entrada.llamadas.filter((l) => l.metodo === 'unirse');
const LARGA = 'y'.repeat(141);
const AVISO_UNA = 'No subimos Tostadas de atún a tu orden: su nota pasa de 140 letras. Agrégalo otra vez con una más corta.';

async function abrirLoArmado(m: Awaited<ReturnType<typeof montarVisita>>) {
  await m.u.click(await screen.findByRole('button', { name: /^Mi orden/ }));
  return paginaAbierta(MI_MESA);
}

async function darCifras(m: Awaited<ReturnType<typeof montarVisita>>) {
  await m.u.type(await screen.findByLabelText('Las seis cifras de la entrada'), CIFRAS);
  await m.u.click(screen.getByRole('button', { name: 'Entrar a la mesa' }));
  await screen.findByRole('button', { name: /^Mi orden/ });
}

describe('«Unirme» desde el menú con una nota que no cabe (AC-10.1)', () => {
  // @ac AC-10.1
  it('el de la hoja no sigue y lleva el foco a ese campo', async () => {
    const { almacen } = almacenArmadoDePrueba();
    armar(almacen, [null, null]);
    const m = await montarVisita({ almacenArmado: almacen });
    m.entrada.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 4 });
    const hoja = await abrirLoArmado(m);
    escribir(campoDe(hoja, 1), LARGA);
    campoDe(hoja, 0); // se toca «Unirme» con la de abajo plegada: la tiene que abrir
    await m.u.click(within(hoja).getByRole('button', { name: 'Unirme a la mesa 7' }));
    await waitFor(() => expect(document.activeElement).toBe(campos(hoja)[0]));
    expect(campos(hoja)[0]!.closest('li')).toHaveTextContent('Tostadas de atún');
    expect(screen.queryByLabelText('Las seis cifras de la entrada')).toBeNull();
    expect(uniones(m)).toHaveLength(0);
    expect(campos(hoja)[0]).toHaveValue(LARGA);
  });

  // @ac AC-10.1
  it('el de la barra abre «Mi orden» con el foco en ese campo', async () => {
    const { almacen } = almacenArmadoDePrueba();
    armar(almacen, [null, null], { 'armado-2': LARGA });
    const m = await montarVisita({ almacenArmado: almacen });
    m.entrada.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 4 });
    await screen.findByRole('button', { name: /^Mi orden · 2/ }); // lo armado ya se leyó del teléfono
    await m.u.click(await botonUnirme());
    const hoja = await paginaAbierta(MI_MESA);
    await waitFor(() => expect(document.activeElement).toBe(campos(hoja)[0]));
    expect(campos(hoja)[0]!.closest('li')).toHaveTextContent('Tostadas de atún');
    expect(screen.queryByLabelText('Las seis cifras de la entrada')).toBeNull();
    expect(uniones(m)).toHaveLength(0);
  });

  // @ac AC-10.1
  it('con la variante cómoda el de la barra tampoco manda nada', async () => {
    const { almacen } = almacenArmadoDePrueba();
    armar(almacen, [null, null], { 'armado-2': LARGA });
    const m = await montarVisita({ almacenArmado: almacen, entrada: { variante: 'comoda' } });
    await screen.findByRole('button', { name: /^Mi orden · 2/ });
    await m.u.click(await botonUnirme());
    await paginaAbierta(MI_MESA);
    expect(uniones(m)).toHaveLength(0);
  });
});

describe('lo escrito antes de unirse (AC-10.3)', () => {
  // @ac AC-10.3
  it('sin salir del campo, sube con la persona', async () => {
    const { almacen } = almacenArmadoDePrueba();
    armar(almacen, [null, null]);
    const m = await montarVisita({ almacenArmado: almacen });
    m.entrada.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 4 });
    const hoja = await abrirLoArmado(m);
    escribir(campoDe(hoja, 0), '  sin chile  ');
    await alMenu(m.u); // cerrar sin salir antes del campo
    await m.u.click(await botonUnirme());
    await darCifras(m);
    expect(m.entrada.subidos()).toEqual([
      { platillo_id: PLATILLO_A, cantidad: 1, notas: 'sin chile' },
      { platillo_id: PLATILLO_B, cantidad: 1 },
    ]);
  });

  // @ac AC-10.3
  it('sobrevive a recargar antes de unirse', async () => {
    const { almacen } = almacenArmadoDePrueba();
    armar(almacen, [null, null]);
    const m = await montarVisita({ almacenArmado: almacen });
    const hoja = await abrirLoArmado(m);
    escribir(campoDe(hoja, 1), 'z'.repeat(150));
    cleanup();
    const otra = await montarVisita({ almacenArmado: almacen });
    const de = await abrirLoArmado(otra);
    expect(await within(de).findByText('Máximo 140 letras: sobran 10.')).toBeInTheDocument(); // plegada también se dice
    expect(campoDe(de, 1)).toHaveValue('z'.repeat(150));
  });
});

describe('con el QR de una llave no hay campo que corregir (AC-10.1)', () => {
  function Destino() {
    const { state } = useLocation() as { state: { noSubieron?: string[]; notaLarga?: string[] } | null };
    return <p>En la mesa: {JSON.stringify({ noSubieron: state?.noSubieron, notaLarga: state?.notaLarga })}</p>;
  }
  async function unirsePorElQr(nota: string, opciones: OpcionesEntradaSimulado = {}) {
    const arm = almacenArmadoDePrueba();
    armar(arm.almacen, [null, null], { 'armado-2': nota });
    const sim = crearServicioEntradaSimulado({ modo: 'llave', ...opciones });
    sim.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 4 });
    window.history.pushState(null, '', `/m/llave#${SECRETO}`);
    const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(
      <BrowserRouter>
        <Routes>
          <Route path="/m/llave" element={<PantallaLlave servicio={sim.servicio} almacenArmado={arm.almacen} />} />
          <Route path="/m/mesa" element={<Destino />} />
        </Routes>
      </BrowserRouter>,
    );
    await u.click(await screen.findByRole('button', { name: 'Unirme a la mesa' }));
    return { sim, arm, u };
  }

  // @ac AC-10.1
  it('cambiándose de mesa con ese QR, igual: entra a la nueva y viaja el nombre', async () => {
    const { sim, u } = await unirsePorElQr(LARGA, { numeroMesa: 8, otraMesa: { numero: 7 } });
    await u.click(await screen.findByRole('button', { name: 'Cambiarme a esta mesa' }));
    expect(await screen.findByText(/En la mesa:/)).toHaveTextContent('"notaLarga":["Tostadas de atún"]');
    expect(sim.subidos()).toEqual([{ platillo_id: PLATILLO_A, cantidad: 1 }]);
    expect(sim.otraMesa()).toBe('fuera');
  });

  // @ac AC-10.1
  it.each<[number]>([[141], [1001]])('con una nota de %i letras la persona entra, ese platillo no sube y viaja su nombre', async (largo) => {
    const { sim, arm } = await unirsePorElQr('y'.repeat(largo));
    expect(await screen.findByText(/En la mesa:/)).toHaveTextContent('{"noSubieron":[],"notaLarga":["Tostadas de atún"]}');
    expect(sim.subidos()).toEqual([{ platillo_id: PLATILLO_A, cantidad: 1 }]);
    expect(arm.almacen.leerCualquiera()).toBeNull();
  });
});

describe('la mesa dice lo que no subió por su nota (AC-10.1)', () => {
  async function conPase(alNavegar: unknown) {
    const sim = crearServicioEntradaSimulado({ modo: 'llave' });
    sim.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 4 });
    const entrada = await sim.servicio.unirse({ llave: SECRETO, minutosMenu: 0, orden: [] }, 'clave-1');
    const orden = (await import('../../mocks/servicioOrdenSimulado')).crearServicioOrdenSimulado();
    const m = await montarMesa('/m/mesa', { sims: { entrada: sim, orden }, pase: { entrada }, esperarMesa: false, alNavegar });
    return { ...m, sim };
  }

  // @ac AC-10.1
  it('con lo que dejó `/m/llave` en la navegación, una vez, y se cierra', async () => {
    const m = await conPase({ notaLarga: ['Tostadas de atún'] });
    expect(await screen.findByText(AVISO_UNA)).toBeInTheDocument();
    expect(screen.queryByText(/No pudimos subir a tu orden/)).toBeNull();
    await pasaElFrenoDelAviso();
    await m.u.click(screen.getByRole('button', { name: 'Entendido' }));
    expect(screen.queryByText(AVISO_UNA)).toBeNull();
  });

  // @ac AC-10.1
  it('con dos, las nombra a las dos; un estado mal formado se ignora', async () => {
    await conPase({ notaLarga: ['Guacamole de la casa', 'Tostadas de atún'] });
    expect(await screen.findByText('No subimos Guacamole de la casa, Tostadas de atún a tu orden: sus notas pasan de 140 letras. Agrégalos otra vez con notas más cortas.')).toBeInTheDocument();
    cleanup();
    await conPase({ notaLarga: 'Tostadas de atún' });
    await screen.findByRole('button', { name: /^Mi orden/ });
    expect(screen.queryByText(/pasa de 140 letras|pasan de 140 letras/)).toBeNull();
  });
});

describe('al cambiarse de mesa (AC-34.6)', () => {
  // @ac AC-10.1
  it('«Unirme» desde el menú de la otra mesa también se detiene en el campo', async () => {
    window.localStorage.setItem('carta:invitado:v1', JSON.stringify({ miembro: MIEMBRO_EN_LA_OTRA, sesion: SESION_DE_LA_OTRA }));
    const { almacen } = almacenArmadoDePrueba();
    armar(almacen, [null, null], { 'armado-2': LARGA });
    const m = await montarMesa(`/m/${CODIGO_SEMILLA}/menu`, {
      esperarMesa: false,
      irAMesa: vi.fn(),
      almacenArmado: almacen,
      entrada: { modo: 'llave', numeroMesa: 8, otraMesa: { numero: 7 }, linea: { modo: 'normal' } },
    });
    await m.u.click(await screen.findByRole('button', { name: 'Unirme a la mesa 8' }));
    await paginaAbierta(MI_MESA);
    expect(uniones(m)).toHaveLength(0);
  });
});
