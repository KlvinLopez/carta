// T-4.81: lo escrito y lo marcado (Spec 009, parte 1) en la tarjeta y junto al número. La carta es la de la semilla de
// verdad (`scripts/seed.py`): los números son los del escenario de AC-47.2.
import { screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CLAVE_FILTROS, almacenFiltrosLocal, type Filtros } from './filtros';
import type { MenuPublico, PlatilloPublico } from './servicioMenu';
import { cartaDeLaSemilla, montarMenu, nombresEnLista } from './utilesPrueba';

const RESTO = 'sólo quitamos los que el restaurante marcó. Si tienes una alergia, pregunta.';

const conAlergenos = (...alergenos: string[]): Filtros => ({ alergenos, etiquetas: [] });
const platillo = (menu: MenuPublico, nombre: string): PlatilloPublico => menu.categorias.flatMap((c) => c.platillos).find((p) => p.nombre === nombre)!;
const tarjeta = (nombre: string) => screen.getByRole('heading', { name: nombre, level: 3 }).closest<HTMLElement>('[data-platillo]')!;
const listo = () => screen.findByRole('heading', { name: 'La Ceiba', level: 1 });
/** Los «Dice …» de toda la lista, con su platillo. */
const losDice = () => screen.queryAllByText(/^Dice "/).map((p) => [p.closest('[data-platillo]')!.querySelector('h3')!.textContent, p.textContent]);

describe('AC-47.1 · «Contiene» no se lee como la lista completa', () => {
  // @ac AC-47.1
  it('con algo marcado, la tarjeta dice que de los demás hay que preguntar', async () => {
    const menu = cartaDeLaSemilla();
    platillo(menu, 'Esquites con tuétano').alergenos = ['huevo'];
    montarMenu({ menu, props: { onAbrir: () => undefined } });
    await listo();
    const esquites = tarjeta('Esquites con tuétano');
    expect(within(esquites).getByText(/^Contiene:/).textContent).toBe('Contiene: Huevo. De los demás, pregunta.');
    expect(within(tarjeta('Chile en nogada')).getByText(/^Contiene:/).textContent).toBe('Contiene: Nueces, Lácteos. De los demás, pregunta.');
    // Quien usa lector de pantalla lo oye en el botón de ese platillo.
    expect(within(esquites).getByRole('button')).toHaveAccessibleDescription(/Contiene: Huevo\. De los demás, pregunta\./);
  });

  // @ac AC-47.1
  it('con nada marcado, la tarjeta no dice nada, como hoy', async () => {
    montarMenu({ menu: cartaDeLaSemilla() });
    await listo();
    expect(tarjeta('Limonada')).not.toHaveTextContent(/Contiene|pregunta/);
  });
});

describe('AC-47.2 · la frase junto al número', () => {
  const CASOS: [string, Filtros, string, string][] = [
    ['Lácteos', conAlergenos('lacteos'), '', `18 platillos. Por Lácteos ${RESTO}`],
    ['Lácteos y Huevo', conAlergenos('lacteos', 'huevo'), '', `17 platillos. Por Lácteos o Huevo ${RESTO}`],
    ['Huevo y luego Lácteos', conAlergenos('huevo', 'lacteos'), '', `17 platillos. Por Lácteos o Huevo ${RESTO}`],
    ['Lácteos y la etiqueta Vegetariano', { alergenos: ['lacteos'], etiquetas: ['vegetariano'] }, '', `2 platillos. Por Lácteos ${RESTO}`],
    ['Lácteos, y busca «chile»', conAlergenos('lacteos'), 'chile', `4 platillos. Por Lácteos ${RESTO}`],
    ['Lácteos, y busca «queso»', conAlergenos('lacteos'), 'queso', `1 platillo. Por Lácteos ${RESTO}`],
    // Lo mismo que antes: no queda ninguno, o no hay filtro de alérgeno.
    ['Lácteos, y no queda ninguno', conAlergenos('lacteos'), 'enchiladas', 'Sin resultados'],
    ['sólo la etiqueta Vegetariano', { alergenos: [], etiquetas: ['vegetariano'] }, '', '4 platillos'],
    ['sólo una búsqueda', conAlergenos(), 'queso', '3 platillos'],
    ['nada', conAlergenos(), '', ''],
  ];

  // @ac AC-47.2
  it.each(CASOS)('%s', async (_caso, filtros, busca, texto) => {
    const { u } = montarMenu({ menu: cartaDeLaSemilla(), filtros });
    await listo();
    if (busca) await u.type(screen.getByRole('searchbox'), busca);
    // En la zona que el lector de pantalla anuncia al cambiar.
    expect(screen.getByRole('status').textContent).toBe(texto);
    if (busca === 'queso' && filtros.alergenos.length > 0) expect(nombresEnLista()).toEqual(['Sopa de tortilla']);
  });

  // @ac AC-47.2
  it('tres o más alérgenos se leen como una lista, también uno que no está en la nuestra', async () => {
    const menu = cartaDeLaSemilla();
    platillo(menu, 'Limonada').alergenos = ['oregano'];
    montarMenu({ menu, filtros: conAlergenos('oregano', 'lacteos', 'gluten') });
    await listo();
    expect(screen.getByRole('status').textContent).toBe(`16 platillos. Por Gluten, Lácteos u Oregano ${RESTO}`);
  });
});

describe('AC-47.3 · «Dice "queso": pregunta»', () => {
  // @ac AC-47.3
  it('con Lácteos puesto, tres platillos a la vista dicen su palabra: la primera de cada uno', async () => {
    montarMenu({ menu: cartaDeLaSemilla(), filtros: conAlergenos('lacteos') });
    await listo();
    expect(nombresEnLista()).toHaveLength(18);
    expect(losDice()).toEqual([
      ['Sopa de tortilla', 'Dice "queso": pregunta'],
      ['Pastel de elote', 'Dice "Helado": pregunta'],
      ['Churros', 'Dice "cajeta": pregunta'],
    ]);
  });

  // @ac AC-47.3
  it('con dos filtros puestos, una por cada uno; con uno, sólo la suya', async () => {
    const menu = cartaDeLaSemilla();
    platillo(menu, 'Sopa de tortilla').descripcion = 'Caldo con yema, mayonesa, queso panela y crema';
    montarMenu({ menu, filtros: conAlergenos('huevo', 'lacteos') });
    await listo();
    expect(losDice().filter(([p]) => p === 'Sopa de tortilla')).toEqual([
      ['Sopa de tortilla', 'Dice "queso": pregunta'],
      ['Sopa de tortilla', 'Dice "yema": pregunta'],
    ]);
    expect(losDice()).toContainEqual(['Esquites con tuétano', 'Dice "mayonesa": pregunta']);
  });

  // @ac AC-47.3
  it('una palabra que vale por dos alérgenos filtrados se dice una vez', async () => {
    const menu = cartaDeLaSemilla();
    platillo(menu, 'Limonada').descripcion = 'Con mazapán';
    montarMenu({ menu, filtros: conAlergenos('frutos_secos', 'cacahuate') });
    await listo();
    expect(losDice()).toEqual([['Limonada', 'Dice "mazapán": pregunta']]);
  });

  // @ac AC-47.3
  it('sin filtro de alérgeno no sale, tampoco con una etiqueta o una búsqueda; al quitarlo se va', async () => {
    const { u } = montarMenu({ menu: cartaDeLaSemilla(), filtros: { alergenos: ['lacteos'], etiquetas: [] } });
    await listo();
    expect(losDice()).toHaveLength(3);
    await u.click(screen.getByRole('button', { name: /^Filtros/ }));
    const hoja = screen.getByRole('dialog', { name: 'Filtrar el menú' });
    await u.click(within(hoja).getByRole('button', { name: 'Quitar filtros' }));
    await u.click(within(hoja).getByRole('button', { name: 'Vegetariano' }));
    await u.click(within(hoja).getByRole('button', { name: /^Ver \d+ platillos$/ }));
    expect(losDice()).toEqual([]);
    await u.type(screen.getByRole('searchbox'), 'queso');
    expect(losDice()).toEqual([]);
  });

  // @ac AC-47.3
  it('sólo por el alérgeno filtrado: con Gluten puesto, el queso no se dice', async () => {
    montarMenu({ menu: cartaDeLaSemilla(), filtros: conAlergenos('gluten') });
    await listo();
    expect(losDice()).toEqual([]);
  });

  // @ac AC-47.3
  it('lo marcado con otro nombre («queso_fresco») ya está quitado, y lo que el texto niega no se dice', async () => {
    const menu = cartaDeLaSemilla();
    platillo(menu, 'Sopa de tortilla').alergenos = ['queso_fresco'];
    platillo(menu, 'Churros').descripcion = 'Sin queso ni crema';
    montarMenu({ menu, filtros: conAlergenos('lacteos') });
    await listo();
    expect(nombresEnLista()).not.toContain('Sopa de tortilla');
    expect(tarjeta('Churros').textContent).not.toMatch(/Dice/);
    expect(losDice()).toEqual([['Pastel de elote', 'Dice "Helado": pregunta']]);
  });

  // @ac AC-47.3
  it('se oye en el botón de ese platillo, y un agotado también lo dice', async () => {
    const menu = cartaDeLaSemilla();
    platillo(menu, 'Churros').disponible = false;
    montarMenu({ menu, filtros: conAlergenos('lacteos'), props: { onAbrir: () => undefined } });
    await listo();
    expect(screen.getByRole('button', { name: 'Ver Sopa de tortilla' })).toHaveAccessibleDescription(/Dice "queso": pregunta/);
    expect(screen.getByRole('button', { name: 'Ver Guacamole de la casa' })).not.toHaveAccessibleDescription(/Dice/);
    expect(within(tarjeta('Churros')).getByText('Dice "cajeta": pregunta')).toBeInTheDocument();
  });

  // @ac AC-47.3
  it('la palabra se lee de lo que está escrito, también en el nombre y en una variante', async () => {
    const menu = cartaDeLaSemilla();
    platillo(menu, 'Limonada').nombre = 'Limonada con crema';
    platillo(menu, 'Agua del día').descripcion = 'Fresca\nChica $45 · Con leche $60.50';
    montarMenu({ menu, filtros: conAlergenos('lacteos') });
    await listo();
    expect(losDice()).toContainEqual(['Limonada con crema', 'Dice "crema": pregunta']);
    expect(losDice()).toContainEqual(['Agua del día', 'Dice "leche": pregunta']);
  });
});

describe('T-4.81 · nada de esto sale del teléfono (regla dura 10)', () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(() => vi.unstubAllGlobals());

  // @ac AC-47.3
  it('ni una petición, ni la palabra en la analítica, ni nada más guardado que los filtros', async () => {
    const buscar = vi.fn();
    const baliza = vi.fn();
    vi.stubGlobal('fetch', buscar);
    vi.stubGlobal('navigator', Object.assign(Object.create(window.navigator), { sendBeacon: baliza }));
    const { u, cola } = montarMenu({ menu: cartaDeLaSemilla(), props: { almacen: almacenFiltrosLocal } });
    await listo();
    await u.click(screen.getByRole('button', { name: /^Filtros/ }));
    const hoja = screen.getByRole('dialog', { name: 'Filtrar el menú' });
    await u.click(within(hoja).getByRole('button', { name: 'Lácteos' }));
    await u.click(within(hoja).getByRole('button', { name: 'Ver 18 platillos' }));
    expect(losDice()).toHaveLength(3);
    expect(buscar).not.toHaveBeenCalled();
    expect(baliza).not.toHaveBeenCalled();
    expect(cola.registrar.mock.calls).toEqual([['menu_view'], ['filter']]);
    expect(Object.keys(window.localStorage)).toEqual([CLAVE_FILTROS]);
    expect(window.localStorage.getItem(CLAVE_FILTROS)).toBe('{"alergenos":["lacteos"],"etiquetas":[]}');
  });
});
