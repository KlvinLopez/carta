import { act, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Inicio } from '../../compartido/pantalla/Inicio';
import { PLATILLO_A } from '../../mocks/servicioOrdenSimulado';
import { crearTextosSimulados, SIN_TEXTOS, TEXTOS_PUBLICADOS } from '../../mocks/textosSimulados';
import { almacenArmadoDePrueba, armarDosGuacamoles, montarVisita } from '../llave/utilesPrueba';
import { abrirMiOrden, montarMesa, abrirCantidadYNota } from '../orden/utilesPrueba';
import { ContextoTextos } from './textosDelComensal';
import { alMenu, MI_MESA, paginaAbierta } from '../mesa/utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

const CUATRO = [
  ['Aviso de privacidad', '/privacidad'],
  ['Condiciones', '/terminos#comensal'],
  ['Acerca de Carta', '/acerca'],
  ['Reclamar una foto', '/derechos-de-autor'],
];
/** Los cuatro enlaces, cada uno en otra pestaña: la de Carta se queda como estaba, con lo armado. */
function comprobarLosCuatro() {
  const enlaces = within(screen.getByRole('navigation', { name: 'Textos legales' })).getAllByRole('link');
  expect(enlaces.map((a) => [a.textContent, a.getAttribute('href')])).toEqual(CUATRO);
  for (const a of enlaces) expect([a.getAttribute('target'), a.getAttribute('rel')]).toEqual(['_blank', 'noopener noreferrer']);
}
const portada = (textos: ReturnType<typeof crearTextosSimulados>['textos']) =>
  render(
    <MemoryRouter>
      <ContextoTextos.Provider value={textos}>
        <Inicio />
      </ContextoTextos.Provider>
    </MemoryRouter>,
  );

describe('los textos completos, a un toque (AC-49.4)', () => {
  // @ac AC-49.4
  it('al pie del menú, sin perder lo armado', async () => {
    const { almacen } = almacenArmadoDePrueba();
    armarDosGuacamoles(almacen);
    await montarVisita({ almacenArmado: almacen, textos: crearTextosSimulados({ respuesta: TEXTOS_PUBLICADOS }).textos });
    await screen.findByRole('navigation', { name: 'Textos legales' });
    comprobarLosCuatro();
    expect(screen.getByRole('contentinfo')).toContainElement(screen.getByRole('navigation', { name: 'Textos legales' }));
    act(() => screen.getByRole('link', { name: 'Aviso de privacidad' }).click());
    expect(almacen.leerCualquiera()?.items).toHaveLength(1);
  });

  // @ac AC-49.4
  it('en la portada, que los pide ella', async () => {
    portada(crearTextosSimulados({ respuesta: TEXTOS_PUBLICADOS }).textos);
    await screen.findByRole('navigation', { name: 'Textos legales' });
    comprobarLosCuatro();
  });

  // @ac AC-49.5
  it('sin publicar, el pie del menú sólo tiene lo de siempre', async () => {
    const s = crearTextosSimulados({ respuesta: SIN_TEXTOS });
    await montarVisita({ textos: s.textos });
    await vi.waitFor(() => expect(s.textos.leer().aviso.estado).toBe('no_hace_falta'));
    const pie = screen.getByRole('contentinfo');
    expect(within(pie).getByRole('button', { name: 'Mis ajustes' })).toBeInTheDocument();
    expect(within(pie).queryByRole('navigation')).toBeNull();
    expect(pie.innerHTML).not.toMatch(/privacidad|terminos|acerca|derechos-de-autor/);
  });

  // @ac AC-49.5
  it('sin publicar, la portada es la misma que sin saber nada: ni un enlace', async () => {
    const s = crearTextosSimulados({ respuesta: SIN_TEXTOS });
    const { container } = portada(s.textos);
    const antes = container.innerHTML;
    await vi.waitFor(() => expect(s.textos.leer().aviso.estado).toBe('no_hace_falta'));
    expect(container.innerHTML).toBe(antes);
    expect(screen.queryAllByRole('link')).toHaveLength(0);
  });
});

describe('junto a la nota para la cocina (AC-49.12)', () => {
  /** En la mesa con un guacamole en su orden, y «Mi orden» abierta. */
  async function conMiOrden(s: ReturnType<typeof crearTextosSimulados>) {
    const m = await montarMesa(undefined, { textos: s.textos });
    await act(async () => void (await m.orden.servicio.agregar(PLATILLO_A, 1, null)));
    await vi.waitFor(() => expect(s.textos.leer().aviso.estado).not.toBe('no_se_sabe'));
    const hoja = await abrirMiOrden(m.u);
    await abrirCantidadYNota(m.u, hoja);
    return within(hoja).findByLabelText('Nota para la cocina');
  }

  // @ac AC-49.12
  it('la frase va tras quién la lee, y el lector la oye con el campo', async () => {
    expect(await conMiOrden(crearTextosSimulados({ respuesta: TEXTOS_PUBLICADOS }))).toHaveAccessibleDescription('La leen tu mesa y el personal. Frase de prueba bajo la nota.');
  });

  // @ac AC-49.12
  it('también antes de unirse; y si llega con la página abierta espera a la siguiente vez, para no mover nada bajo el dedo', async () => {
    const { almacen } = almacenArmadoDePrueba();
    armarDosGuacamoles(almacen);
    const s = crearTextosSimulados();
    const m = await montarVisita({ almacenArmado: almacen, textos: s.textos });
    await vi.waitFor(() => expect(s.peticiones()).toBe(1));
    const nota = () => screen.getByLabelText('Nota para la cocina');
    await m.u.click(await screen.findByRole('button', { name: /^Mi orden/ }));
    await abrirCantidadYNota(m.u, await paginaAbierta(MI_MESA));
    await act(async () => s.contestar(TEXTOS_PUBLICADOS));
    expect(nota()).toHaveAccessibleDescription('La leen tu mesa y el personal.');
    await alMenu(m.u);
    await m.u.click(screen.getByRole('button', { name: /^Mi orden/ }));
    await abrirCantidadYNota(m.u, await paginaAbierta(MI_MESA));
    expect(nota()).toHaveAccessibleDescription('La leen tu mesa y el personal. Frase de prueba bajo la nota.');
  });

  // @ac AC-49.5
  it('sin publicar dice sólo lo de siempre', async () => {
    const campo = await conMiOrden(crearTextosSimulados({ respuesta: SIN_TEXTOS }));
    expect(document.getElementById(campo.getAttribute('aria-describedby')!.split(' ')[0]!)!.innerHTML).toBe('La leen tu mesa y el personal.');
  });
});
