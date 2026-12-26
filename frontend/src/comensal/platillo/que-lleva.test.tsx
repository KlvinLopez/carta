// T-4.82: «Algo de lo que lleva: … No es todo.» en el detalle del platillo (Spec 009, AC-47.12, .13, .14 y .17), y que lo que dice
// ahí cuente para lo que hay que preguntar, en la tarjeta y en el detalle (AC-47.3).
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ErrorApi } from '../../compartido/http';
import { errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { crearMenuSemilla } from '../../mocks/servicioMenuComensalSimulado';
import type { Filtros } from '../menu/filtros';
import type { MenuPublico, PlatilloPublico } from '../menu/servicioMenu';
import { INTERVALO_MENU_MS } from '../menu/useControladorMenu';
import { asentar, espiarDesplazamiento, idDe, montarSesion, rutaMenu, rutaPlatillo } from './utilesPrueba';

let desplazamiento: ReturnType<typeof espiarDesplazamiento>;
beforeEach(() => {
  window.localStorage.clear();
  desplazamiento = espiarDesplazamiento();
});
afterEach(() => {
  desplazamiento.restaurar();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const NOMBRE = 'Mole poblano';
const ID = idDe(NOMBRE);
const DEL_MOLE = 'almendra, cacahuate, ajonjolí, chocolate';
const con = (...alergenos: string[]): Filtros => ({ alergenos, etiquetas: [] });
const filaDe = (menu: MenuPublico) => menu.categorias.flatMap((c) => c.platillos).find((p) => p.id === ID)!;
function carta(cambios: Partial<PlatilloPublico>): MenuPublico {
  const menu = crearMenuSemilla();
  Object.assign(filaDe(menu), cambios);
  return menu;
}
/** Como lo guardó la versión anterior: sin la llave, no con un nulo. */
function cartaDeAntes(cambios: Partial<PlatilloPublico> = {}): MenuPublico {
  const menu = carta(cambios);
  for (const p of menu.categorias.flatMap((c) => c.platillos)) delete p.que_lleva;
  return menu;
}

const capa = () => document.querySelector<HTMLElement>('.capa')!;
/** El renglón, entero y como texto: `null` si no hay. */
const renglon = () => within(capa()).queryByText(/Algo de lo que lleva/)?.closest('p')?.textContent ?? null;
const losDice = () => within(capa()).queryAllByText(/^Dice "/).map((p) => p.textContent);

async function ver(menuServido: MenuPublico, filtros?: Filtros, enElServidor = menuServido) {
  const m = montarSesion(rutaPlatillo(ID), { menu: { menu: menuServido }, platillo: { menu: enElServidor }, filtros });
  await screen.findByRole('heading', { name: NOMBRE, level: 1 });
  await waitFor(() => expect(m.detalle.llamadas).toHaveLength(1));
  await asentar();
  return m;
}

describe('T-4.82 · el renglón en el detalle', () => {
  // @ac AC-47.12 AC-47.13
  it('lo dice con las palabras del restaurante, encima de «Contiene», y dice que no es todo en el mismo renglón', async () => {
    await ver(carta({ que_lleva: DEL_MOLE }));
    expect(renglon()).toBe(`Algo de lo que lleva: ${DEL_MOLE}. No es todo.`);
    const alergenos = within(capa()).getByRole('region', { name: 'Alérgenos' });
    const suyo = within(capa()).getByText(/Algo de lo que lleva/).closest('p')!;
    expect(alergenos).not.toContainElement(suyo);
    expect(suyo.nextElementSibling).toBe(alergenos);
    expect(alergenos).toHaveTextContent(/^Contiene: Ajonjolí, Nueces y frutos secos, Cacahuate\./);
  });

  // @ac AC-47.12 AC-47.13
  it.each([
    ['Almendra y cacahuate.', 'Almendra y cacahuate'],
    ['almendra,\n cacahuate\n\nchocolate ', 'almendra, cacahuate, chocolate'],
    ['Pasta de almendra; ', 'Pasta de almendra'],
    ['Queso 2.5 %…', 'Queso 2.5 %'],
  ])('«%s» se lee como una frase, sin dobles puntos ni renglones pegados', async (escrito, dice) => {
    await ver(carta({ que_lleva: escrito }));
    expect(renglon()).toBe(`Algo de lo que lleva: ${dice}. No es todo.`);
  });

  // Quien es alérgico también lee lo que hoy no hay, y sin nada marcado es cuando más falta hace.
  // @ac AC-47.12
  it.each<[string, Partial<PlatilloPublico>, string]>([
    ['agotado', { disponible: false }, 'Agotado hoy'],
    ['sin ningún alérgeno marcado', { alergenos: [] }, 'El restaurante no declaró alérgenos en este platillo.'],
    ['agotado y sin marcas', { disponible: false, alergenos: [] }, 'Agotado hoy'],
  ])('%s, también lo dice', async (_, cambios, seVe) => {
    await ver(carta({ ...cambios, que_lleva: DEL_MOLE }));
    expect(within(capa()).getByText(seVe)).toBeInTheDocument();
    expect(renglon()).toBe(`Algo de lo que lleva: ${DEL_MOLE}. No es todo.`);
  });

  // @ac AC-47.14
  it.each<[string, Partial<PlatilloPublico>]>([
    ['nulo', { que_lleva: null }],
    ['vacío', { que_lleva: '' }],
    ['sólo espacios', { que_lleva: ' \n ' }],
    ['sólo puntuación', { que_lleva: ' . ' }],
  ])('sin el dato (%s) no hay título, hueco ni aviso', async (_, cambios) => {
    const m = await ver(carta(cambios));
    expect(renglon()).toBeNull();
    expect(capa()).not.toHaveTextContent('No es todo');
    expect([...capa().querySelectorAll('p')].filter((p) => p.textContent!.trim() === '' && !p.closest('[aria-live]'))).toEqual([]);
    m.unmount();
  });

  // @ac AC-47.14
  it('ni con la carta que guardó la versión anterior, que no trae el dato, y no por eso pregunta sin parar', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { detalle } = await ver(cartaDeAntes(), undefined, carta({ que_lleva: null }));
    expect(renglon()).toBeNull();
    await act(async () => void (await vi.advanceTimersByTimeAsync(INTERVALO_MENU_MS * 3)));
    await asentar();
    expect(detalle.llamadas).toHaveLength(1);
  });

  // @ac AC-47.12
  it('la carta guardada no lo traía y el servidor sí: sale al contestar', async () => {
    await ver(cartaDeAntes(), undefined, carta({ que_lleva: DEL_MOLE }));
    expect(renglon()).toBe(`Algo de lo que lleva: ${DEL_MOLE}. No es todo.`);
  });

  // @ac AC-47.12
  it('la tarjeta del menú no lo enseña', async () => {
    montarSesion(rutaMenu, { menu: { menu: carta({ que_lleva: DEL_MOLE }) } });
    await screen.findAllByText(NOMBRE);
    expect(document.body).not.toHaveTextContent('Algo de lo que lleva');
    expect(document.body).not.toHaveTextContent('chocolate, ');
    expect(document.querySelector(`[data-platillo="${ID}"]`)).not.toHaveTextContent('almendra');
  });

  // @ac AC-47.17
  it('sin conexión, con la carta guardada, dice lo mismo', async () => {
    const m = montarSesion(rutaMenu, { menu: { menu: carta({ que_lleva: DEL_MOLE }) }, platillo: { menu: carta({ que_lleva: DEL_MOLE }) } });
    await screen.findAllByText(NOMBRE);
    m.detalle.fallarUnaVez(errorSimulado(0, 'SIN_RED'));
    await m.u.click(document.querySelector<HTMLElement>(`[data-platillo="${ID}"] button, button[data-platillo="${ID}"]`)!);
    expect(await screen.findByText(/^Sin conexión/)).toBeInTheDocument();
    expect(renglon()).toBe(`Algo de lo que lleva: ${DEL_MOLE}. No es todo.`);
  });
});

describe('T-4.82 · lo que dice ahí se pregunta, si no está marcado', () => {
  // @ac AC-47.3
  it('en la tarjeta y en el detalle, con sus palabras', async () => {
    const menu = carta({ descripcion: 'Con pollo', alergenos: [], que_lleva: 'chocolate, mazapán' });
    const { u } = await ver(menu, con('cacahuate'));
    expect(losDice()).toEqual(['Dice "mazapán": pregunta']);
    await u.click(within(capa()).getByRole('button', { name: 'Volver al menú' }));
    const tarjeta = [...document.querySelectorAll(`[data-platillo="${ID}"] p`)].map((p) => p.textContent);
    expect(tarjeta).toContain('Dice "mazapán": pregunta');
  });

  // @ac AC-47.3
  it('lo marcado no se pregunta', async () => {
    await ver(carta({ descripcion: 'Con pollo', que_lleva: DEL_MOLE }), con('cacahuate', 'frutos_secos', 'ajonjoli'));
    expect(losDice()).toEqual([]);
  });

  it('la búsqueda no lo lee, a propósito (Spec 009, «Fuera de alcance»)', async () => {
    const { u } = montarSesion(rutaMenu, { menu: { menu: carta({ descripcion: 'Con pollo', que_lleva: 'pepitoria' }) } });
    await screen.findAllByText(NOMBRE);
    await u.type(screen.getByRole('searchbox'), 'pepitoria');
    await waitFor(() => expect(screen.queryAllByText(NOMBRE)).toEqual([]));
  });
});

describe('T-4.82 · con el platillo abierto, un menú viejo no se lleva lo ya dicho', () => {
  async function abierto(antes: Partial<PlatilloPublico>, filtros?: Filtros, enElServidor = antes) {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const m = await ver(carta(antes), filtros, carta(enElServidor));
    return {
      ...m,
      cambia(menu: MenuPublico, solo?: 'menu') {
        m.menu.reemplazar(menu);
        if (solo !== 'menu') Object.assign(filaDe(m.detalle.menu), filaDe(menu));
      },
      async relee() {
        await act(async () => void (await vi.advanceTimersByTimeAsync(INTERVALO_MENU_MS)));
        await asentar();
      },
    };
  }
  const NO_CONTESTA: [string, ErrorApi | null][] = [
    ['tarda', null],
    ['contesta 500', errorSimulado(500, 'ERROR_INTERNO')],
    ['contesta 429', errorSimulado(429, 'DEMASIADAS_PETICIONES')],
    ['no se alcanza', errorSimulado(0, 'SIN_RED')],
  ];
  async function sinRespuesta({ detalle, relee }: Awaited<ReturnType<typeof abierto>>, error: ErrorApi | null, mirar: () => void) {
    if (error) detalle.fallarUnaVez(error);
    const soltar = detalle.retener();
    await relee();
    expect(detalle.llamadas).toHaveLength(2);
    mirar();
    if (!error) return soltar;
    soltar();
    await asentar();
    mirar();
    return soltar;
  }
  const dice = (lista: string) => `Algo de lo que lleva: ${lista}. No es todo.`;

  // @ac AC-47.12 AC-47.17
  it.each(NO_CONTESTA)('un menú sin el dato: se queda (%s)', async (_, error) => {
    const m = await abierto({ que_lleva: DEL_MOLE });
    m.cambia(carta({ que_lleva: null }), 'menu');
    await sinRespuesta(m, error, () => expect(renglon()).toBe(dice(DEL_MOLE)));
  });

  // @ac AC-47.12
  it.each(NO_CONTESTA)('un menú de la versión anterior, que ni lo trae: se queda (%s)', async (_, error) => {
    const m = await abierto({ que_lleva: DEL_MOLE });
    m.cambia(cartaDeAntes(), 'menu');
    await sinRespuesta(m, error, () => expect(renglon()).toBe(dice(DEL_MOLE)));
  });

  // @ac AC-47.12
  it.each(NO_CONTESTA)('un menú con menos cosas: no se va ninguna (%s)', async (_, error) => {
    const m = await abierto({ que_lleva: DEL_MOLE });
    m.cambia(carta({ que_lleva: 'chocolate, almendra' }), 'menu');
    await sinRespuesta(m, error, () => expect(renglon()).toBe(dice(DEL_MOLE)));
  });

  // @ac AC-47.12
  it.each(NO_CONTESTA)('un menú con otras: se suman a las dichas, sin repetir (%s)', async (_, error) => {
    const m = await abierto({ que_lleva: 'almendra, chocolate.' });
    m.cambia(carta({ que_lleva: 'Chocolate, soya' }), 'menu');
    await sinRespuesta(m, error, () => expect(renglon()).toBe(dice('almendra, chocolate, soya')));
  });

  // Con el signo a media lista la suma no acababa nunca, y se caía toda la pantalla del comensal.
  // @ac AC-47.12
  it.each([
    ['chiles secos…, chocolate', 'almendra, chocolate, chiles secos'],
    ['especias de la casa…, chile', 'almendra, chocolate, especias de la casa, chile'],
    ['chile (varios):, sal', 'almendra, chocolate, chile (varios), sal'],
    ['chile;, sal', 'almendra, chocolate, chile, sal'],
  ])('un menú con «%s» se suma una sola vez', async (llega, suma) => {
    const m = await abierto({ que_lleva: 'almendra, chocolate' });
    m.cambia(carta({ que_lleva: llega }), 'menu');
    const soltar = await sinRespuesta(m, null, () => expect(renglon()).toBe(dice(suma)));
    await m.relee();
    expect(renglon()).toBe(dice(suma));
    Object.assign(filaDe(m.detalle.menu), { que_lleva: llega });
    soltar();
    await asentar();
    expect(document.body).toHaveTextContent(NOMBRE);
  });

  // @ac AC-47.12
  it('uno que las trae todas y otras más se lee como lo escribió el restaurante', async () => {
    const m = await abierto({ que_lleva: 'almendra, chocolate' });
    m.cambia(carta({ que_lleva: 'chocolate, soya, almendra' }), 'menu');
    await sinRespuesta(m, null, () => expect(renglon()).toBe(dice('chocolate, soya, almendra')));
  });

  // @ac AC-47.3
  it.each(NO_CONTESTA)('y lo que decía se sigue preguntando (%s)', async (_, error) => {
    const m = await abierto({ descripcion: 'Con pollo', alergenos: [], que_lleva: 'cacahuate' }, con('cacahuate', 'soya'));
    expect(losDice()).toEqual(['Dice "cacahuate": pregunta']);
    m.cambia(carta({ descripcion: 'Con pollo', alergenos: [], que_lleva: 'soya' }), 'menu');
    await sinRespuesta(m, error, () => expect(losDice().join()).toMatch(/cacahuate.*soya|soya.*cacahuate/));
  });

  // @ac AC-47.12
  it('cuando el servidor contesta, manda: lo que el restaurante quitó se va', async () => {
    const m = await abierto({ que_lleva: DEL_MOLE });
    m.cambia(carta({ que_lleva: 'almendra' }));
    const soltar = await sinRespuesta(m, null, () => expect(renglon()).toBe(dice(DEL_MOLE)));
    soltar();
    await asentar();
    expect(renglon()).toBe(dice('almendra'));
  });

  // El dueño quitó «cacahuate», el servidor ya lo dijo y el menú todavía no. Lo vuelve a poner: el menú que llega es igual al último.
  describe('mientras el menú y el servidor no digan lo mismo', () => {
    const SIN = { descripcion: 'Con pollo', alergenos: [], que_lleva: 'almendra' };
    async function distintos(filtros?: Filtros) {
      const m = await abierto({ ...SIN, que_lleva: 'almendra, cacahuate' }, filtros, SIN);
      expect(renglon()).toBe(dice('almendra'));
      return m;
    }

    // @ac AC-47.12
    it('se pregunta con cada lectura del menú, aunque venga igual, y se deja de preguntar cuando coinciden', async () => {
      const { detalle, relee } = await distintos();
      await relee();
      expect(detalle.llamadas).toHaveLength(2);
      expect(renglon()).toBe(dice('almendra'));
      Object.assign(filaDe(detalle.menu), { que_lleva: 'almendra, cacahuate' });
      await relee();
      expect(renglon()).toBe(dice('almendra, cacahuate'));
      expect(detalle.llamadas).toHaveLength(3);
      await relee();
      await relee();
      expect(detalle.llamadas).toHaveLength(3);
    });

    // @ac AC-47.12
    it('mientras contesta se queda lo que dijo el servidor, sin parpadear', async () => {
      const { detalle, relee } = await distintos();
      const titulo = within(capa()).getByRole('heading', { level: 1 });
      const soltar = detalle.retener();
      await relee();
      expect(detalle.llamadas).toHaveLength(2);
      expect(renglon()).toBe(dice('almendra'));
      expect(within(capa()).getByRole('heading', { level: 1 })).toBe(titulo);
      soltar();
      await asentar();
      expect(renglon()).toBe(dice('almendra'));
    });

    // Nadie confirma que ya no lo lleve: se dice.
    // @ac AC-47.3 AC-47.12
    it('si esta vez no contesta, lo que trae el menú se suma', async () => {
      const { detalle, relee } = await distintos(con('cacahuate'));
      expect(losDice()).toEqual([]);
      detalle.fallarUnaVez(errorSimulado(500, 'ERROR_INTERNO'));
      await relee();
      expect(renglon()).toBe(dice('almendra, cacahuate'));
      expect(losDice()).toEqual(['Dice "cacahuate": pregunta']);
      await relee();
      expect(renglon()).toBe(dice('almendra'));
    });

    // @ac AC-47.12
    it('si ya no existe, se dice aunque el menú todavía lo traiga', async () => {
      const { detalle, relee } = await distintos();
      detalle.fallarUnaVez(errorSimulado(404, 'RECURSO_NO_ENCONTRADO'));
      await relee();
      expect(await screen.findByText(/ya no está/i)).toBeInTheDocument();
      expect(renglon()).toBeNull();
    });
  });
});
