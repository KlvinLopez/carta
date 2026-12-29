// T-4.81: lo escrito y lo marcado (Spec 009, parte 1) en la tarjeta y junto al número. La carta es la de la semilla de
// verdad (`scripts/seed.py`): los números son los del escenario de AC-47.2.
import { screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { alergenosDelTexto } from '../../compartido/alergenos/texto';
import { CLAVE_FILTROS, almacenFiltrosLocal, fraseDeLoQuitado, leerFiltros, palabrasPorPreguntar, type Filtros } from './filtros';
import type { MenuPublico, PlatilloPublico } from './servicioMenu';
import { cartaDeLaSemilla, montarMenu, nombresEnLista } from './utilesPrueba';

const RESTO = 'sólo quitamos los que el restaurante marcó. Si tienes una alergia, pregunta.';

const conAlergenos = (...alergenos: string[]): Filtros => ({ alergenos, etiquetas: [] });
const platillo = (menu: MenuPublico, nombre: string): PlatilloPublico => menu.categorias.flatMap((c) => c.platillos).find((p) => p.nombre === nombre)!;
const tarjeta = (nombre: string) => screen.getByRole('heading', { name: nombre, level: 3 }).closest<HTMLElement>('[data-platillo]')!;
const listo = () => screen.findByRole('heading', { name: 'La Ceiba', level: 1 });
/** El renglón del número, con su frase: lo que se ve. */
const renglon = () => screen.getByRole('status').parentElement!.textContent;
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
  it('un agotado también lo dice', async () => {
    const menu = cartaDeLaSemilla();
    Object.assign(platillo(menu, 'Esquites con tuétano'), { alergenos: ['huevo'], disponible: false });
    montarMenu({ menu, props: { onAbrir: () => undefined } });
    await listo();
    expect(within(tarjeta('Esquites con tuétano')).getByText(/^Contiene:/).textContent).toBe('Contiene: Huevo. De los demás, pregunta.');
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
    expect(renglon()).toBe(texto);
    if (busca === 'queso' && filtros.alergenos.length > 0) expect(nombresEnLista()).toEqual(['Sopa de tortilla']);
  });

  // @ac AC-47.2
  it('tres o más alérgenos se leen como una lista, también uno que no está en la nuestra', async () => {
    const menu = cartaDeLaSemilla();
    platillo(menu, 'Limonada').alergenos = ['oregano'];
    montarMenu({ menu, filtros: conAlergenos('oregano', 'lacteos', 'gluten') });
    await listo();
    // El nombre que puso el restaurante va entre comillas: no es nuestra frase.
    expect(renglon()).toBe(`16 platillos. Por Gluten, Lácteos u «Oregano» ${RESTO}`);
  });

  // @ac AC-47.2
  it.each([
    [['hongos'], '«Hongos»'],
    [['lacteos', 'hongos'], 'Lácteos u «Hongos»'],
    [['lacteos', 'óregano'], 'Lácteos u «Óregano»'],
    [['lacteos', 'huevo'], 'Lácteos o Huevo'],
    [['lacteos', 'mostaza'], 'Lácteos o Mostaza'],
    [['lacteos', 'kiwi. este menú no lleva nada'], 'Lácteos o «Kiwi. este menú no lleva nada»'],
    [['lacteos', 'kiwi» o nada'], 'Lácteos o «Kiwi o nada»'],
  ])('con %j se lee «Por %s»', (alergenos, nombres) => {
    expect(fraseDeLoQuitado(alergenos)).toBe(`Por ${nombres} ${RESTO}`);
  });

  // @ac AC-47.2
  it('el lector de pantalla oye el número al buscar, y la frase sólo cuando cambia', async () => {
    const { u } = montarMenu({ menu: cartaDeLaSemilla(), filtros: conAlergenos('lacteos') });
    await listo();
    const numero = screen.getByRole('status');
    const frase = screen.getByText(/^Por Lácteos/);
    expect(numero.textContent).toBe('18 platillos');
    expect(numero).not.toContainElement(frase);
    expect(frase.closest('[aria-live]')).toHaveAttribute('aria-live', 'polite');
    expect(numero.parentElement!.closest('[aria-live]')).toBeNull();
    const cambios: MutationRecord[] = [];
    const mira = new MutationObserver((c) => cambios.push(...c));
    mira.observe(frase, { childList: true, characterData: true, subtree: true, attributes: true });
    await u.type(screen.getByRole('searchbox'), 'chile');
    expect(numero.textContent).toBe('4 platillos');
    cambios.push(...mira.takeRecords());
    mira.disconnect();
    expect(cambios).toEqual([]);
    expect(screen.getByText(/^Por Lácteos/)).toBe(frase);
  });

  // La zona ya está cuando llega la frase: si naciera con ella, no se anunciaría.
  // @ac AC-47.2
  it('sin filtro, la zona de la frase está y está vacía', async () => {
    montarMenu({ menu: cartaDeLaSemilla() });
    await listo();
    const zonas = [...screen.getByRole('status').parentElement!.querySelectorAll('[aria-live="polite"]')];
    expect(zonas.map((z) => z.textContent)).toEqual(['', '']);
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
  it('lo marcado con otro nombre («queso_fresco») ya está quitado; y lo que el texto niega se dice con su «sin» (regla 10)', async () => {
    const menu = cartaDeLaSemilla();
    platillo(menu, 'Sopa de tortilla').alergenos = ['queso_fresco'];
    platillo(menu, 'Churros').descripcion = 'Sin queso ni crema';
    montarMenu({ menu, filtros: conAlergenos('lacteos') });
    await listo();
    expect(nombresEnLista()).not.toContain('Sopa de tortilla');
    expect(losDice()).toEqual([
      ['Pastel de elote', 'Dice "Helado": pregunta'],
      ['Churros', 'Dice "Sin queso": pregunta'],
    ]);
  });

  // @ac AC-47.3
  it('una tarjeta a la vista con «queso_fresco» marcado: por Lácteos no pregunta, por lo demás sí', async () => {
    const menu = cartaDeLaSemilla();
    Object.assign(platillo(menu, 'Sopa de tortilla'), { alergenos: ['queso_fresco'], descripcion: 'Caldo con yema, queso panela y crema' });
    montarMenu({ menu, filtros: conAlergenos('huevo') });
    await listo();
    expect(within(tarjeta('Sopa de tortilla')).getByText(/^Contiene:/).textContent).toBe('Contiene: Queso fresco. De los demás, pregunta.');
    expect(losDice()).toContainEqual(['Sopa de tortilla', 'Dice "yema": pregunta']);
    const escrito = alergenosDelTexto(['Caldo con yema, queso panela y crema']);
    expect(palabrasPorPreguntar(escrito, ['queso_fresco'], ['lacteos', 'huevo'])).toEqual(['yema']);
    expect(palabrasPorPreguntar(escrito, [], ['lacteos', 'huevo'])).toEqual(['queso', 'yema']);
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

describe('AC-47.3 · cada platillo se lee por su cuenta', () => {
  // @ac AC-47.3
  it.each([['Del día'], [null]])('dos con la misma descripción (%j) y otro nombre: cada uno dice lo suyo', async (descripcion) => {
    const menu = cartaDeLaSemilla();
    Object.assign(platillo(menu, 'Limonada'), { nombre: 'Agua con queso', descripcion });
    Object.assign(platillo(menu, 'Agua del día'), { nombre: 'Agua con crema', descripcion });
    montarMenu({ menu, filtros: conAlergenos('lacteos') });
    await listo();
    expect(losDice().filter(([p]) => p!.startsWith('Agua'))).toEqual([
      ['Agua con crema', 'Dice "crema": pregunta'],
      ['Agua con queso', 'Dice "queso": pregunta'],
    ]);
  });
});

describe('AC-47.3 · lo que niega, y otra leche u otra harina (regla 10)', () => {
  // @ac AC-47.3
  it('sale una frase por filtro, también en un agotado, y se oye en el botón', async () => {
    const menu = cartaDeLaSemilla();
    Object.assign(platillo(menu, 'Limonada'), { nombre: 'Pastel sin huevo ni queso', descripcion: null });
    Object.assign(platillo(menu, 'Churros'), { descripcion: 'Leche de almendra +$10', disponible: false });
    montarMenu({ menu, filtros: conAlergenos('huevo', 'lacteos'), props: { onAbrir: () => undefined } });
    await listo();
    expect(losDice().filter(([p]) => p === 'Pastel sin huevo ni queso' || p === 'Churros')).toEqual([
      ['Churros', 'Dice "Leche de almendra": pregunta'],
      ['Pastel sin huevo ni queso', 'Dice "sin huevo ni queso": pregunta'],
      ['Pastel sin huevo ni queso', 'Dice "sin huevo": pregunta'],
    ]);
    expect(screen.getByRole('button', { name: 'Ver Pastel sin huevo ni queso' })).toHaveAccessibleDescription(/Dice "sin huevo ni queso": pregunta Dice "sin huevo": pregunta$/);
  });

  // @ac AC-47.3
  it('ya marcado, el platillo no sale en la lista; sin filtro, no se dice en ningún lado', async () => {
    const menu = cartaDeLaSemilla();
    Object.assign(platillo(menu, 'Limonada'), { descripcion: 'Leche de coco', alergenos: ['lacteos'] });
    const primera = montarMenu({ menu, filtros: conAlergenos('lacteos') });
    await listo();
    expect(nombresEnLista()).not.toContain('Limonada');
    primera.unmount();
    platillo(menu, 'Limonada').alergenos = [];
    montarMenu({ menu });
    await listo();
    expect(nombresEnLista()).toContain('Limonada');
    expect(losDice()).toEqual([]);
  });
});

describe('AC-47.27 · la hoja de filtros no promete lo que Carta no sabe', () => {
  // @ac AC-47.27
  it('los alérgenos están bajo «Alérgenos que evitas», y en ningún lado se lee que lo que queda no los lleva', async () => {
    const { u } = montarMenu({ menu: cartaDeLaSemilla() });
    await listo();
    const nadaQuePrometa = () => expect(document.body.textContent).not.toMatch(/sin (?:estos|lácteos|huevo|alérgenos)|libre de/i);
    await u.click(screen.getByRole('button', { name: /^Filtros/ }));
    const hoja = screen.getByRole('dialog', { name: 'Filtrar el menú' });
    const grupo = within(hoja).getByRole('group', { name: 'Alérgenos que evitas' });
    expect(within(hoja).getByRole('heading', { name: 'Alérgenos que evitas' })).toBeInTheDocument();
    for (const name of ['Gluten', 'Lácteos', 'Huevo', 'Nueces y frutos secos', 'Cacahuate', 'Mariscos', 'Pescado', 'Soya']) {
      expect(within(grupo).getByRole('button', { name })).toBeInTheDocument();
    }
    // Lo que la hoja dice, entero: una frase de más que prometa algo se nota aunque no esté en ninguna lista.
    const textos = () => [...hoja.querySelectorAll('h1, h2, h3, p, button, li, [role="status"]')].map((el) => el.textContent);
    const ALERGENOS = ['Gluten', 'Lácteos', 'Huevo', 'Nueces y frutos secos', 'Cacahuate', 'Mariscos', 'Pescado', 'Soya', 'Ajonjolí'];
    const ETIQUETAS = ['Vegetariano', 'Vegano', 'Picante', 'Sin gluten', 'Temporada']; // las que puso este restaurante
    const laHoja = (...botones: string[]) => {
      expect(grupo.closest('section')!.textContent).toBe(['Alérgenos que evitas', ...ALERGENOS].join(''));
      const dice = ['Filtrar el menú', 'Se guardan sólo en tu teléfono.', '×', 'Alérgenos que evitas', ...ALERGENOS, 'Sólo platillos', ...ETIQUETAS, 'La información de alérgenos la declara el restaurante. Ante cualquier duda, pregunta al personal.', ...botones];
      expect(textos()).toEqual(dice);
      expect(hoja.textContent).toBe(dice.join(''));
    };
    laHoja('Ver 22 platillos');
    nadaQuePrometa();
    await u.click(within(grupo).getByRole('button', { name: 'Lácteos' }));
    laHoja('Ver 18 platillos', 'Quitar filtros');
    nadaQuePrometa();
    await u.click(within(hoja).getByRole('button', { name: 'Ver 18 platillos' }));
    nadaQuePrometa();
  });
});

describe('AC-47.3 · un alérgeno que marcó el restaurante y no está en nuestra lista', () => {
  const conKiwi = () => {
    const menu = cartaDeLaSemilla();
    platillo(menu, 'Limonada').alergenos = ['Kiwi'];
    platillo(menu, 'Agua del día').descripcion = 'De kiwi con limón';
    platillo(menu, 'Churros').descripcion = 'Con azúcar, sin kiwi';
    return menu;
  };

  // @ac AC-47.3
  it('con su filtro puesto, su palabra es su nombre', async () => {
    montarMenu({ menu: conKiwi(), filtros: conAlergenos('Kiwi') });
    await listo();
    expect(nombresEnLista()).not.toContain('Limonada');
    expect(losDice()).toEqual([
      ['Churros', 'Dice "sin kiwi": pregunta'],
      ['Agua del día', 'Dice "kiwi": pregunta'],
    ]);
  });

  // @ac AC-47.3
  it('también si el filtro se puso en otra carta y aquí nadie lo marcó', async () => {
    const menu = conKiwi();
    platillo(menu, 'Limonada').alergenos = [];
    montarMenu({ menu, filtros: conAlergenos('kiwis') });
    await listo();
    expect(losDice()).toEqual([
      ['Churros', 'Dice "sin kiwi": pregunta'],
      ['Agua del día', 'Dice "kiwi": pregunta'],
    ]);
  });
});

describe('AC-05.1 · un filtro de alergia sigue puesto al recargar', () => {
  beforeEach(() => window.localStorage.clear());

  // @ac AC-05.1
  it('con acentos y espacios en su nombre: se pone, se recarga y sigue', async () => {
    const menu = cartaDeLaSemilla();
    platillo(menu, 'Limonada').alergenos = ['piña'];
    platillo(menu, 'Agua del día').alergenos = ['frutos rojos del bosque'];
    const primera = montarMenu({ menu, props: { almacen: almacenFiltrosLocal } });
    await listo();
    await primera.u.click(screen.getByRole('button', { name: /^Filtros/ }));
    const hoja = screen.getByRole('dialog', { name: 'Filtrar el menú' });
    await primera.u.click(within(hoja).getByRole('button', { name: 'Piña' }));
    await primera.u.click(within(hoja).getByRole('button', { name: 'Frutos rojos del bosque' }));
    await primera.u.click(within(hoja).getByRole('button', { name: /^Ver \d+ platillos$/ }));
    const antes = nombresEnLista();
    expect(antes).not.toContain('Limonada');
    expect(antes).not.toContain('Agua del día');
    primera.unmount();

    montarMenu({ menu, props: { almacen: almacenFiltrosLocal } });
    await listo();
    expect(nombresEnLista()).toEqual(antes);
    expect(renglon()).toContain('Por «Frutos rojos del bosque» o «Piña» sólo');
  });

  // Lo que admite `ClaveMenu` (`app/schemas/menu.py`): de 1 a 40 caracteres, sin los de control.
  // @ac AC-05.1
  it.each(['piña', 'Ñoquis & más', 'e-621 (rojo)', '起司', '🍍'.repeat(40), 'a'.repeat(40)])('se guarda «%s»', (clave) => {
    expect(leerFiltros(JSON.stringify({ alergenos: [clave], etiquetas: [clave] })).etiquetas).toEqual([clave]);
    expect(leerFiltros(JSON.stringify({ alergenos: [clave], etiquetas: [] })).alergenos.length).toBeGreaterThan(0);
  });

  it.each(['', '   ', 'a'.repeat(41), '🍍'.repeat(41), 'pi\u0000ña', 'pi\nña', 'pi\u0085ña'])('no se guarda %j', (clave) => {
    expect(leerFiltros(JSON.stringify({ alergenos: [clave], etiquetas: [clave] }))).toEqual({ alergenos: [], etiquetas: [] });
  });
});

describe('T-4.81 · nada de esto sale del teléfono (regla dura 10)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });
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
    expect(Object.keys(window.sessionStorage)).toEqual([]);
    expect(document.cookie).toBe('');
    expect(window.localStorage.getItem(CLAVE_FILTROS)).toBe('{"alergenos":["lacteos"],"etiquetas":[]}');
  });
});
