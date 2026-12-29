import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { medir, ponerVista, quitarVista } from '../../compartido/vistaDePrueba';
import { crearServicioEntradaSimulado, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { crearTextosSimulados, SIN_TEXTOS, TEXTOS_PUBLICADOS } from '../../mocks/textosSimulados';
import { soltarLlaveDelEnlace } from '../llave/enlace';
import { HojaUnirme } from '../llave/HojaUnirme';
import { PantallaLlave } from '../llave/PantallaLlave';
import { almacenArmadoDePrueba, armarDosGuacamoles, botonUnirme, CIFRAS, montarVisita, SECRETO } from '../llave/utilesPrueba';
import { avanzar, montarMesa } from '../orden/utilesPrueba';
import { ESPERA_TRAS_LLEGAR_MS } from './AlUnirse';
import { crearPedirTextos } from './servicioTextos';
import { ContextoTextos, crearTextosDelComensal } from './textosDelComensal';

const RENGLONES = 'Renglones de prueba con sus condiciones y quién lo ve.';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  soltarLlaveDelEnlace();
  window.history.pushState(null, '', '/');
  vi.useRealTimers();
});

const publicados = (visto: number | null = null) => crearTextosSimulados({ respuesta: TEXTOS_PUBLICADOS, visto });
const renglones = () => screen.queryByText((_t, e) => e?.tagName === 'P' && e.textContent === RENGLONES);

/** Los renglones, el botón, el aviso entero y su interruptor, en ese orden. */
function comprobarLoQueSeLee(boton: HTMLElement) {
  const texto = renglones();
  expect(texto).not.toBeNull();
  const antes = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  const aviso = screen.getByRole('region', { name: 'Aviso de privacidad' });
  expect(antes(texto!, boton) && antes(boton, aviso)).toBe(true);
  expect(aviso).toHaveTextContent('Aviso de prueba');
  expect(aviso).toHaveTextContent('Último párrafo de prueba.');
  expect(aviso).not.toHaveTextContent('Nombre del archivo');
  expect(within(aviso).getByRole('switch', { name: 'Contar cómo uso el menú y si entro con el wifi' })).toBeChecked();
  const condiciones = within(texto!).getByRole('link', { name: 'condiciones' });
  expect(condiciones).toHaveAttribute('href', '/terminos#comensal');
  expect(condiciones).toHaveAttribute('target', '_blank');
  expect(condiciones).toHaveAttribute('rel', 'noopener noreferrer');
}

/** Cómo estaba el aviso en el momento en que salió la petición: de ahí sale la cabecera. */
function alUnirse(textos: ReturnType<typeof crearTextosSimulados>['textos'], servicio: { unirse: (...a: never[]) => Promise<unknown> }) {
  const vistos: string[] = [];
  const real = servicio.unirse;
  servicio.unirse = (...a) => (vistos.push(textos.leer().aviso.estado), real(...a));
  return vistos;
}

function montarLlave(textos: ReturnType<typeof crearTextosSimulados>['textos'], hash = `#${SECRETO}`) {
  window.history.pushState(null, '', `/m/llave${hash}`);
  const sim = crearServicioEntradaSimulado({ modo: 'llave' });
  sim.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 4 });
  const arm = almacenArmadoDePrueba();
  armarDosGuacamoles(arm.almacen);
  render(
    <MemoryRouter initialEntries={['/m/llave']}>
      <ContextoTextos.Provider value={textos}>
        <Routes>
          <Route path="/m/llave" element={<PantallaLlave servicio={sim.servicio} almacenArmado={arm.almacen} />} />
          <Route path="/m/mesa" element={<p>En la mesa</p>} />
        </Routes>
      </ContextoTextos.Provider>
    </MemoryRouter>,
  );
  return { sim, u: userEvent.setup({ advanceTimers: vi.advanceTimersByTime }) };
}

const RUTA_OCHO = '/m/codigo-de-la-mesa-ocho-aaaa';
const enOtraMesa = (puede_cambiarse = true) =>
  new ErrorApi(409, 'YA_EN_OTRA_MESA', 'm', { mesa_numero: 7, restaurante: { nombre: 'La Ceiba', slug: 'la-ceiba' }, puede_cambiarse, puede_llamar: true }, 'r', null);

describe('las cuatro formas de unirse dicen lo mismo antes de tocar el botón (AC-49.8)', () => {
  // @ac AC-49.8
  it('con las cifras: y lo que se ve al tocar queda como enseñado antes de que salga la petición', async () => {
    const s = publicados();
    const m = await montarVisita({ textos: s.textos });
    m.entrada.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 4 });
    const vistos = alUnirse(s.textos, m.entrada.servicio);
    await m.u.click(await botonUnirme());
    const entrar = screen.getByRole('button', { name: 'Entrar a la mesa' });
    comprobarLoQueSeLee(entrar);
    expect(s.guardado()).toBeNull(); // abrir la hoja y cerrarla no es haberlo aceptado
    await avanzar(ESPERA_TRAS_LLEGAR_MS);
    await m.u.type(screen.getByLabelText('Las seis cifras de la entrada'), CIFRAS);
    await m.u.click(entrar);
    await screen.findByRole('button', { name: /^Mi orden/ });
    expect(vistos).toEqual(['ensenado']);
    expect(s.guardado()).toBe('3');
    expect(screen.queryByRole('button', { name: 'Leer el aviso' })).toBeNull(); // no se le enseña otra vez en la mesa
  });

  // @ac AC-49.8
  it('con el enlace de la llave, que no tiene menú ni pie: los pide al abrirse', async () => {
    const s = publicados();
    const { sim, u } = montarLlave(s.textos);
    const vistos = alUnirse(s.textos, sim.servicio);
    await screen.findByText((_t, e) => e?.tagName === 'P' && e.textContent === RENGLONES);
    const unirme = screen.getByRole('button', { name: 'Unirme a la mesa' });
    comprobarLoQueSeLee(unirme);
    await avanzar(ESPERA_TRAS_LLEGAR_MS);
    await u.click(unirme);
    await screen.findByText('En la mesa');
    expect(vistos).toEqual(['ensenado']);
  });

  it('una llave sin secreto no une a nadie: no pide los textos', async () => {
    const s = crearTextosSimulados();
    montarLlave(s.textos, '');
    await screen.findByRole('heading', { name: 'Esta entrada ya no vale' });
    await avanzar(1_000);
    expect(s.peticiones()).toBe(0);
  });

  // @ac AC-49.8
  it('sin código (la variante cómoda): el botón del menú ya no une solo, abre la misma hoja sin casillas', async () => {
    const s = publicados();
    const m = await montarVisita({ textos: s.textos, entrada: { variante: 'comoda' } });
    m.entrada.abrirVentanaComoda(true);
    const unirme = await botonUnirme();
    await avanzar(60_000);
    await m.u.click(unirme);
    const entrar = await screen.findByRole('button', { name: 'Entrar a la mesa' });
    comprobarLoQueSeLee(entrar);
    expect(screen.queryByLabelText('Las seis cifras de la entrada')).toBeNull();
    expect(screen.queryByText(/apunta la cámara/)).toBeNull();
    expect(m.entrada.llamadas.filter((l) => l.metodo === 'unirse')).toHaveLength(0);
    // El segundo de un doble toque no lo da por leído, aunque los textos llegaran hace rato: cuenta desde que se ven.
    await m.u.click(entrar);
    expect(m.entrada.llamadas.filter((l) => l.metodo === 'unirse')).toHaveLength(0);
    await avanzar(ESPERA_TRAS_LLEGAR_MS);
    await m.u.click(entrar);
    await screen.findByRole('button', { name: /^Mi orden/ });
    expect(s.guardado()).toBe('3');
  });

  // @ac AC-49.8
  it('sin código, si ya hace falta una llave: la misma hoja pide las cifras y dice por qué una sola vez', async () => {
    const s = publicados();
    const m = await montarVisita({ textos: s.textos, entrada: { variante: 'comoda' } });
    m.entrada.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 4 });
    await m.u.click(await botonUnirme());
    await avanzar(ESPERA_TRAS_LLEGAR_MS);
    await m.u.click(screen.getByRole('button', { name: 'Entrar a la mesa' }));
    const campo = await screen.findByLabelText('Las seis cifras de la entrada');
    expect(screen.getAllByText('Para pedir desde tu teléfono, tu mesero te da la entrada a tu mesa.')).toHaveLength(1);
    await m.u.type(campo, CIFRAS);
    await m.u.click(screen.getByRole('button', { name: 'Entrar a la mesa' }));
    expect(await screen.findByRole('button', { name: /^Mi orden/ })).toBeInTheDocument();
  });

  // @ac AC-49.8
  it('sin código, un corte se dice en la hoja y el mismo botón lo repite', async () => {
    const m = await montarVisita({ textos: publicados().textos, entrada: { variante: 'comoda' } });
    m.entrada.abrirVentanaComoda(true);
    m.entrada.fallarUnaVez('unirse', errorSimulado(0, 'SIN_RED'));
    await m.u.click(await botonUnirme());
    await avanzar(ESPERA_TRAS_LLEGAR_MS);
    await m.u.click(screen.getByRole('button', { name: 'Entrar a la mesa' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Sin conexión.');
    expect(screen.queryByLabelText('Las seis cifras de la entrada')).toBeNull();
    await m.u.click(screen.getByRole('button', { name: 'Entrar a la mesa' }));
    expect(await screen.findByRole('button', { name: /^Mi orden/ })).toBeInTheDocument();
  });

  // @ac AC-49.8
  it('«Cambiarme a esta mesa»: los renglones van antes de ese botón y no de «Seguir», que no une a nadie', async () => {
    const s = publicados();
    const m = await montarMesa(RUTA_OCHO, { esperarMesa: false, textos: s.textos, preparar: ({ entrada }) => entrada.fallarUnaVez('entrar', enOtraMesa()) });
    const cambiarme = await screen.findByRole('button', { name: 'Cambiarme a esta mesa' });
    await screen.findByText((_t, e) => e?.tagName === 'P' && e.textContent === RENGLONES);
    comprobarLoQueSeLee(cambiarme);
    const seguir = screen.getByRole('button', { name: 'Seguir en la mesa 7' });
    expect(seguir.compareDocumentPosition(renglones()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await avanzar(ESPERA_TRAS_LLEGAR_MS);
    await m.u.click(cambiarme);
    expect(s.guardado()).toBe('3');
  });

  // @ac AC-49.8
  it('si la pantalla cambia sola y el botón sale bajo el dedo, ese toque no cambia a nadie de mesa', async () => {
    const m = await montarMesa(RUTA_OCHO, {
      esperarMesa: false,
      textos: publicados().textos,
      preparar: ({ entrada }) => {
        entrada.fallarUnaVez('entrar', enOtraMesa());
        entrada.fallarUnaVez('unirse', errorSimulado(0, 'SIN_RED'));
      },
    });
    const intentos = () => m.entrada.llamadas.filter((l) => l.metodo === 'unirse').length;
    await screen.findByText((_t, e) => e?.tagName === 'P' && e.textContent === RENGLONES);
    await avanzar(ESPERA_TRAS_LLEGAR_MS);
    await m.u.click(await screen.findByRole('button', { name: 'Cambiarme a esta mesa' }));
    await screen.findByRole('heading', { name: 'Estamos confirmando tu cambio de mesa' });
    m.entrada.fallarUnaVez('unirse', new ErrorApi(409, 'OTRO', 'm', { sigue_en_mesa: 7 }, 'r', null));
    await screen.findByRole('heading', { name: 'Sigues en la mesa 7' }, { timeout: 60_000 });
    const antes = intentos();
    const cambiarme = screen.getByRole('button', { name: 'Cambiarme a esta mesa' });
    await m.u.click(cambiarme);
    expect(intentos()).toBe(antes);
    await avanzar(ESPERA_TRAS_LLEGAR_MS);
    await m.u.click(cambiarme);
    expect(intentos()).toBe(antes + 1);
  });

  // @ac AC-49.8
  it('si no puede cambiarse no se une a nada: ni renglones ni aviso', async () => {
    const s = publicados();
    await montarMesa(RUTA_OCHO, { esperarMesa: false, textos: s.textos, preparar: ({ entrada }) => entrada.fallarUnaVez('entrar', enOtraMesa(false)) });
    await screen.findByRole('button', { name: 'Llamar a mi mesero' });
    await avanzar(1_000);
    expect(s.peticiones()).toBe(1);
    expect(renglones()).toBeNull();
    expect(screen.queryByRole('region', { name: 'Aviso de privacidad' })).toBeNull();
  });
});

describe('apagar el conteo ahí mismo, y leer sin perder nada (AC-49.8)', () => {
  // @ac AC-49.8
  it('el interruptor es el de «Mis ajustes», los renglones no cambian y las cifras se quedan', async () => {
    const m = await montarVisita({ textos: publicados().textos });
    await m.u.click(await botonUnirme());
    const campo = screen.getByLabelText('Las seis cifras de la entrada');
    await m.u.type(campo, '482');
    const interruptor = screen.getByRole('switch', { name: 'Contar cómo uso el menú y si entro con el wifi' });
    await m.u.click(interruptor);
    await m.u.click(within(renglones()!).getByRole('link', { name: 'condiciones' }));
    expect(campo).toHaveValue('482');
    expect(renglones()).not.toBeNull();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('una copia sin fecha dice que todavía no vale', async () => {
    const m = await montarVisita({ textos: crearTextosSimulados({ respuesta: { ...TEXTOS_PUBLICADOS, en_revision: true } }).textos });
    await m.u.click(await botonUnirme());
    expect(screen.getByRole('region', { name: 'Aviso de privacidad' })).toHaveTextContent('Texto en revisión: todavía no vale');
  });
});

describe('unirse nunca espera a los textos (AC-49.11)', () => {
  // @ac AC-49.11
  it('sin contestar, el botón une como hoy y no los da por enseñados aunque lleguen con la petición en camino', async () => {
    const s = crearTextosSimulados();
    const m = await montarVisita({ textos: s.textos });
    m.entrada.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 4 });
    const soltar = m.entrada.retener('unirse');
    const vistos = alUnirse(s.textos, m.entrada.servicio);
    await m.u.click(await botonUnirme());
    await m.u.type(screen.getByLabelText('Las seis cifras de la entrada'), CIFRAS);
    await m.u.click(screen.getByRole('button', { name: 'Entrar a la mesa' }));
    expect(vistos).toEqual(['no_se_sabe']);
    await act(async () => s.contestar(TEXTOS_PUBLICADOS));
    await act(async () => soltar());
    await screen.findByRole('button', { name: /^Mi orden/ });
    expect(s.guardado()).toBeNull();
    expect(await screen.findByRole('button', { name: 'Leer el aviso' })).toBeInTheDocument();
  });

  // @ac AC-49.11
  it('un aviso mal formado no detiene a nadie: la hoja sigue ahí, une como hoy y se vuelve a pedir', async () => {
    const roto = { ...TEXTOS_PUBLICADOS, aviso: { version: 3, bloques: [null, ...TEXTOS_PUBLICADOS.aviso!.bloques] } };
    const buscar = vi.fn(async () => new Response(JSON.stringify(roto), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const textos = crearTextosDelComensal({ pedir: crearPedirTextos(buscar as unknown as typeof fetch) });
    const m = await montarVisita({ textos });
    m.entrada.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 4 });
    await vi.waitFor(() => expect(buscar).toHaveBeenCalledTimes(1));
    await m.u.click(await botonUnirme());
    await m.u.type(screen.getByLabelText('Las seis cifras de la entrada'), CIFRAS);
    expect(renglones()).toBeNull();
    await m.u.click(screen.getByRole('button', { name: 'Entrar a la mesa' }));
    await screen.findByRole('button', { name: /^Mi orden/ });
    expect(textos.leer().aviso.estado).toBe('no_se_sabe');
    await avanzar(60_000);
    expect(buscar.mock.calls.length).toBeGreaterThan(1);
    textos.detener();
  });

  // @ac AC-49.11
  it('si llegan mientras escribe, las cifras y el foco se quedan, y el toque pegado a su llegada no une a nadie', async () => {
    const s = crearTextosSimulados();
    const m = await montarVisita({ textos: s.textos });
    m.entrada.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 4 });
    await m.u.click(await botonUnirme());
    const campo = screen.getByLabelText('Las seis cifras de la entrada');
    await m.u.type(campo, CIFRAS);
    const entrar = screen.getByRole('button', { name: 'Entrar a la mesa' });
    await act(async () => s.contestar(TEXTOS_PUBLICADOS));
    expect(renglones()).not.toBeNull();
    expect(campo).toHaveValue(CIFRAS);
    expect(campo).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Entrar a la mesa' })).toBe(entrar); // el mismo, no otro
    await m.u.click(entrar);
    expect(m.entrada.llamadas.filter((l) => l.metodo === 'unirse')).toHaveLength(0);
    await avanzar(ESPERA_TRAS_LLEGAR_MS);
    await m.u.click(entrar);
    await screen.findByRole('button', { name: /^Mi orden/ });
    expect(s.guardado()).toBe('3');
  });

  // @ac AC-49.9
  it('si llegan con el teclado abierto, la hoja se desplaza hasta que se vuelven a ver las casillas, los renglones y el botón', async () => {
    const vista = ponerVista();
    try {
      const s = crearTextosSimulados();
      s.textos.pedir(() => Promise.reject(new Error('la prueba pone la suya')));
      render(
        <ContextoTextos.Provider value={s.textos}>
          <HojaUnirme abierta onCerrar={() => undefined} numeroMesa={7} onUnirse={vi.fn()} />
        </ContextoTextos.Provider>,
      );
      const campo = screen.getByLabelText('Las seis cifras de la entrada');
      const contenido = screen.getByRole('dialog').lastElementChild as HTMLElement;
      const entrar = screen.getByRole('button', { name: 'Entrar a la mesa' });
      medir(contenido, 100, 300);
      medir(campo, 200, 64);
      medir(entrar, 272, 48);
      vi.spyOn(HTMLParagraphElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: 272, bottom: 330, height: 58 } as DOMRect);
      act(() => campo.focus());
      vista.teclado(450);
      expect(contenido.scrollTop).toBe(0);
      medir(entrar, 372, 48); // los renglones lo empujan
      await act(async () => s.contestar(TEXTOS_PUBLICADOS));
      expect(contenido.scrollTop).toBe(372 + 48 + 8 - 400);
    } finally {
      quitarVista();
      vi.restoreAllMocks();
    }
  });
});

describe('sin publicar, las cuatro son las de hoy (AC-49.5)', () => {
  // @ac AC-49.5
  it.each([
    ['sin publicar', SIN_TEXTOS],
    ['sin saber', undefined],
  ])('%s: el mismo HTML que antes de los textos, y la entrada sin código une con un toque', async (_nombre, respuesta) => {
    const s = crearTextosSimulados({ respuesta });
    const m = await montarVisita({ textos: s.textos, entrada: { variante: 'comoda' } });
    m.entrada.abrirVentanaComoda(true);
    await m.u.click(await botonUnirme());
    await screen.findByRole('button', { name: /^Mi orden/ });
    expect(screen.queryByRole('region', { name: 'Aviso de privacidad' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Leer el aviso' })).toBeNull();
  });

  // @ac AC-49.5
  it('la hoja de las cifras sólo tiene lo de siempre', () => {
    render(
      <ContextoTextos.Provider value={crearTextosSimulados().textos}>
        <HojaUnirme abierta onCerrar={() => undefined} numeroMesa={7} onUnirse={vi.fn()} />
      </ContextoTextos.Provider>,
    );
    const caja = screen.getByRole('dialog').lastElementChild!.firstElementChild!;
    expect(caja.className.trim().split(/\s+/)).toHaveLength(1);
    expect([...caja.children].map((e) => e.tagName)).toEqual(['P', 'DIV', 'P', 'BUTTON']);
  });
});
