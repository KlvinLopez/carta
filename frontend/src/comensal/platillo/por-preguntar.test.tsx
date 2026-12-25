// T-4.91: al abrir el platillo se lee lo mismo que en su tarjeta, «Dice "queso": pregunta», junto con el botón de agregar.
// Que se vea sin bajar la pantalla, con la letra grande y a 320 px, lo mide `scripts/verificar-textos.mjs` en un navegador.
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { crearMenuSemilla } from '../../mocks/servicioMenuComensalSimulado';
import { PLATILLO_B } from '../../mocks/servicioOrdenSimulado';
import type { Filtros } from '../menu/filtros';
import type { MenuPublico, PlatilloPublico } from '../menu/servicioMenu';
import { abrirMiOrden, montarMesa } from '../orden/utilesPrueba';
import { atrasDelNavegador, asentar, espiarDesplazamiento, idDe, montarSesion, rutaMenu, rutaPlatillo } from './utilesPrueba';

let desplazamiento: ReturnType<typeof espiarDesplazamiento>;
beforeEach(() => {
  window.localStorage.clear();
  desplazamiento = espiarDesplazamiento();
});
afterEach(() => {
  desplazamiento.restaurar();
  vi.useRealTimers();
});

const NOMBRE = 'Cochinita pibil';
const ID = idDe(NOMBRE);
const con = (...alergenos: string[]): Filtros => ({ alergenos, etiquetas: [] });
/** El menú de ejemplo con otro texto (u otra cosa) en «Cochinita pibil», que no tiene alérgenos marcados. */
function carta(cambios: Partial<PlatilloPublico>): MenuPublico {
  const menu = crearMenuSemilla();
  Object.assign(menu.categorias.flatMap((c) => c.platillos).find((p) => p.id === ID)!, cambios);
  return menu;
}
const lasDos = (menu: MenuPublico) => ({ menu: { menu }, platillo: { menu } });

const capa = () => document.querySelector<HTMLElement>('.capa')!;
const titulo = (nombre = NOMBRE) => screen.findByRole('heading', { name: nombre, level: 1 });
/** Las líneas del detalle abierto, en orden. */
const losDice = () => within(capa()).queryAllByText(/^Dice "/).map((p) => p.textContent);
const enLaTarjeta = () => [...document.querySelectorAll(`[data-platillo="${ID}"] p`)].map((p) => p.textContent).filter((t) => t?.startsWith('Dice "'));

describe('AC-47.3 · al abrir el platillo', () => {
  // Las filas del escenario: el texto, el filtro y lo que se lee.
  const FILAS: [string, string[], string[]][] = [
    ['Caldo, queso panela, crema', ['lacteos'], ['Dice "queso": pregunta']],
    ['Risotto de hongos, sin mantequilla', ['lacteos'], ['Dice "sin mantequilla": pregunta']],
    ['Latte. Leche de almendra +$10', ['lacteos'], ['Dice "Leche de almendra": pregunta']],
    ['Con leche de coco', ['lacteos'], ['Dice "leche de coco": pregunta']],
    ['Flan. Leche de coco, leche condensada', ['lacteos'], ['Dice "leche": pregunta']],
    ['Pastel sin huevo ni queso', ['lacteos'], ['Dice "sin huevo ni queso": pregunta']],
    ['Pan sin gluten', ['gluten'], ['Dice "sin gluten": pregunta']],
    ['Sin queso, con crema', ['lacteos'], ['Dice "crema": pregunta']],
    ['Cerveza clara', ['huevo'], []],
    // Dos filtros: una por cada uno, en el orden de la hoja
    ['Con yema y queso', ['huevo', 'lacteos'], ['Dice "queso": pregunta', 'Dice "yema": pregunta']],
  ];

  // @ac AC-47.3
  it.each(FILAS)('«%s» con %j: %j, igual que su tarjeta', async (descripcion, filtros, lineas) => {
    const { u } = montarSesion(rutaMenu, { ...lasDos(carta({ descripcion })), filtros: con(...filtros) });
    await screen.findByRole('heading', { name: 'La Ceiba', level: 1 });
    expect(enLaTarjeta()).toEqual(lineas);
    await u.click(screen.getByRole('button', { name: `Ver ${NOMBRE}` }));
    await titulo();
    expect(losDice()).toEqual(lineas);
    await asentar(); // y con la respuesta del servidor, igual
    expect(losDice()).toEqual(lineas);
  });

  // @ac AC-47.3
  it('va en el mismo pie que el botón de agregar, que no se mueve al bajar', async () => {
    montarSesion(rutaPlatillo(ID), { ...lasDos(carta({ descripcion: 'Con queso' })), filtros: con('lacteos') });
    await titulo();
    const pie = (await within(capa()).findByRole('button', { name: /^Agregar a mi orden/ })).closest('.pie')!;
    expect(within(pie as HTMLElement).getByText('Dice "queso": pregunta')).toBeInTheDocument();
  });

  // @ac AC-47.3
  it('sin filtro de alérgeno no se lee nada, tampoco con una etiqueta; y lo de siempre se queda', async () => {
    const menu = carta({ descripcion: 'Con queso, sin crema', etiquetas: ['vegetariano'] });
    montarSesion(rutaPlatillo(ID), { ...lasDos(menu), filtros: { alergenos: [], etiquetas: ['vegetariano'] } });
    const h1 = await titulo();
    await asentar();
    expect(losDice()).toEqual([]);
    expect(capa()).not.toHaveTextContent(/Dice/);
    expect(h1).not.toHaveAccessibleDescription();
    expect(within(capa()).getByText('El restaurante no declaró alérgenos en este platillo.')).toBeInTheDocument();
  });

  // @ac AC-47.3
  it('con el filtro, «El restaurante no declaró…» y «Contiene: …» siguen ahí', async () => {
    const sinMarcar = montarSesion(rutaPlatillo(ID), { ...lasDos(carta({ descripcion: 'Con queso' })), filtros: con('lacteos') });
    await titulo();
    expect(within(capa()).getByText('El restaurante no declaró alérgenos en este platillo.')).toBeInTheDocument();
    expect(losDice()).toEqual(['Dice "queso": pregunta']);
    sinMarcar.unmount();
    montarSesion(rutaPlatillo(ID), { ...lasDos(carta({ descripcion: 'Con queso', alergenos: ['huevo'] })), filtros: con('lacteos') });
    await titulo();
    expect(within(capa()).getByText(/^Contiene:/).textContent).toBe('Contiene: Huevo. De los demás alérgenos el restaurante no dijo nada: pregunta.');
    expect(losDice()).toEqual(['Dice "queso": pregunta']);
  });

  // Desde la orden de otra persona se abre también lo que el filtro quitó de la lista.
  // @ac AC-47.3
  it('con el alérgeno ya marcado no pregunta: lo dice «Contiene»', async () => {
    montarSesion(rutaPlatillo(ID), { ...lasDos(carta({ descripcion: 'Leche de coco, queso', alergenos: ['queso_fresco'] })), filtros: con('lacteos') });
    await titulo();
    await asentar();
    expect(within(capa()).getByText(/^Contiene: Queso fresco/)).toBeInTheDocument();
    expect(losDice()).toEqual([]);
  });

  // @ac AC-47.3
  it('agotado también lo dice, aunque no haya botón', async () => {
    montarSesion(rutaPlatillo(ID), { ...lasDos(carta({ descripcion: 'Sin queso', disponible: false })), filtros: con('lacteos') });
    await titulo();
    expect(within(capa()).getByText('Hoy no se puede pedir este platillo.')).toBeInTheDocument();
    expect(within(capa()).queryByRole('button', { name: /^Agregar/ })).toBeNull();
    expect(losDice()).toEqual(['Dice "Sin queso": pregunta']);
    expect(within(capa()).getByText(/^Dice "/).closest('.pie')).not.toBeNull();
  });

  // @ac AC-47.3
  it('agotado y sin nada que preguntar no deja un pie vacío', async () => {
    montarSesion(rutaPlatillo(ID), { ...lasDos(carta({ descripcion: 'Con sal', disponible: false })), filtros: con('lacteos') });
    await titulo();
    await asentar();
    expect(capa().querySelector('.pie')).toBeNull();
  });

  // @ac AC-47.3
  it('un alérgeno que puso el restaurante en otro platillo: su palabra es su nombre, como en la lista', async () => {
    const menu = carta({ descripcion: 'Salsa de kiwi' });
    menu.categorias[0]!.platillos[0]!.alergenos = ['Kiwi'];
    montarSesion(rutaPlatillo(ID), { ...lasDos(menu), filtros: con('Kiwi') });
    await titulo();
    expect(losDice()).toEqual(['Dice "kiwi": pregunta']);
  });
});

describe('AC-47.3 · se lee sobre el texto que se ve ahí', () => {
  // @ac AC-47.3
  it('el servidor trae un texto más nuevo que el menú: lo que nombra ahora se dice, y lo que ya no, se va', async () => {
    const { soltarDetalle } = montarSesion(rutaPlatillo(ID), {
      menu: { menu: carta({ descripcion: 'Con queso' }) },
      platillo: { menu: carta({ descripcion: 'Con mole de cacahuate' }) },
      filtros: con('lacteos', 'cacahuate'),
      retener: ['detalle'],
    });
    await titulo();
    expect(losDice()).toEqual(['Dice "queso": pregunta']);
    soltarDetalle();
    await within(capa()).findByText('Con mole de cacahuate');
    expect(losDice()).toEqual(['Dice "cacahuate": pregunta']);
  });

  // @ac AC-47.3
  it('y una marca más nueva también: deja de preguntar', async () => {
    const { soltarDetalle } = montarSesion(rutaPlatillo(ID), {
      menu: { menu: carta({ descripcion: 'Con queso' }) },
      platillo: { menu: carta({ descripcion: 'Con queso', alergenos: ['lacteos'] }) },
      filtros: con('lacteos'),
      retener: ['detalle'],
    });
    await titulo();
    expect(losDice()).toEqual(['Dice "queso": pregunta']);
    soltarDetalle();
    await within(capa()).findByText(/^Contiene: Lácteos/);
    expect(losDice()).toEqual([]);
  });

  // @ac AC-47.3
  it('con el menú caído, el detalle se abre igual y lo dice', async () => {
    montarSesion(rutaPlatillo(ID), {
      menu: { error: errorSimulado(500, 'ERROR_INTERNO') },
      platillo: { menu: carta({ descripcion: 'Con kiwi, sin huevo ni queso' }) },
      filtros: con('lacteos', 'kiwi'),
    });
    await titulo();
    expect(losDice()).toEqual(['Dice "sin huevo ni queso": pregunta', 'Dice "kiwi": pregunta']);
  });

  // @ac AC-47.3
  it('quitar el filtro en el menú lo quita del platillo', async () => {
    const { u } = montarSesion(rutaMenu, { ...lasDos(carta({ descripcion: 'Con queso' })), filtros: con('lacteos') });
    await screen.findByRole('heading', { name: 'La Ceiba', level: 1 });
    await u.click(screen.getByRole('button', { name: `Ver ${NOMBRE}` }));
    await titulo();
    expect(losDice()).toHaveLength(1);
    await atrasDelNavegador(u);
    await u.click(await screen.findByRole('button', { name: /^Filtros/ }));
    const hoja = screen.getByRole('dialog', { name: 'Filtrar el menú' });
    await u.click(within(hoja).getByRole('button', { name: 'Quitar filtros' }));
    await u.click(within(hoja).getByRole('button', { name: /^Ver \d+ platillos$/ }));
    await u.click(screen.getAllByRole('button', { name: `Ver ${NOMBRE}` })[0]!);
    await titulo();
    expect(losDice()).toEqual([]);
  });
});

describe('AC-47.3 · con el lector de pantalla', () => {
  // @ac AC-47.3
  it('se lee al abrir: es la descripción del título, que recibe el foco', async () => {
    montarSesion(rutaPlatillo(ID), { ...lasDos(carta({ descripcion: 'Con yema, sin queso' })), filtros: con('lacteos', 'huevo') });
    const h1 = await titulo();
    await waitFor(() => expect(h1).toHaveFocus());
    expect(h1).toHaveAccessibleDescription('Dice "sin queso": pregunta Dice "yema": pregunta');
  });

  // El foco ya estaba en el título: lo que llega después se anuncia en su propia zona.
  // @ac AC-47.3
  it('si cambia con la respuesta del servidor, se anuncia', async () => {
    const { soltarDetalle } = montarSesion(rutaPlatillo(ID), {
      menu: { menu: carta({ descripcion: 'Con sal' }) },
      platillo: { menu: carta({ descripcion: 'Con sal y queso' }) },
      filtros: con('lacteos'),
      retener: ['detalle'],
    });
    await titulo();
    const pie = within(capa()).getByRole('button', { name: /^Agregar a mi orden/ }).closest('.pie')!;
    const zona = pie.querySelector('[aria-live="polite"]')!;
    expect(zona).toBeEmptyDOMElement();
    soltarDetalle();
    const linea = await within(capa()).findByText('Dice "queso": pregunta');
    expect(zona).toContainElement(linea);
  });
});

describe('AC-47.3 · en la mesa', () => {
  /** Con el filtro de Lácteos puesto en la hoja, y el platillo B con un texto que el menú aún no tiene. */
  async function conFiltro() {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const m = await montarMesa(rutaMenu, { entrada: { ocupados: 1 } });
    const b = m.platillo.menu.categorias.flatMap((c) => c.platillos).find((p) => p.id === PLATILLO_B)!;
    Object.assign(b, { descripcion: 'Atún, sin mayonesa ni queso', alergenos: [] });
    await m.u.click(await screen.findByRole('button', { name: /^Filtros/ }));
    const hoja = screen.getByRole('dialog', { name: 'Filtrar el menú' });
    await m.u.click(within(hoja).getByRole('button', { name: 'Lácteos' }));
    await m.u.click(within(hoja).getByRole('button', { name: /^Ver \d+ platillos$/ }));
    return { ...m, nombre: b.nombre };
  }

  // @ac AC-47.3
  it('al abrirlo desde la orden de otra persona', async () => {
    const { u, entrada, nombre } = await conFiltro();
    const hoja = await abrirMiOrden(u);
    const otro = entrada.miembros()[0]!;
    entrada.fijarMiembro(otro.id, { estado: 'listo', items: [{ platillo_id: PLATILLO_B, nombre, cantidad: 1, notas: null }] });
    await u.click(await within(hoja).findByRole('button', { name: `Ver la orden de ${otro.alias}` }));
    await u.click(await within(hoja).findByRole('button', { name: `1 × ${nombre}: ver el platillo` }));
    await titulo(nombre);
    expect(await within(capa()).findByText('Dice "sin mayonesa ni queso": pregunta')).toBeInTheDocument();
  });

  // @ac AC-47.3
  it('con mi cuenta cerrada, junto a por qué ya no se agrega', async () => {
    const { u, cuenta, nombre } = await conFiltro();
    cuenta.cerrarPorPersonal('Marisol');
    await screen.findByRole('dialog');
    await u.keyboard('{Escape}');
    await u.click((await screen.findAllByRole('button', { name: `Ver ${nombre}` }))[0]!);
    const cerrada = await within(capa()).findByText('Tu cuenta está cerrada: ya no puedes agregar platillos.');
    const pie = cerrada.closest<HTMLElement>('.pie')!;
    expect(await within(pie).findByText('Dice "sin mayonesa ni queso": pregunta')).toBeInTheDocument();
  });
});

describe('AC-47.7 · la respuesta «No lo lleva» del dueño no cambia nada en el teléfono', () => {
  // @ac AC-47.7
  it('si llegara con el platillo, la tarjeta y el detalle dirían lo mismo, y nada de «sin lácteos»', async () => {
    const respuesta = { no_lo_lleva: [{ alergeno: 'lacteos', trozo: 'queso panela' }, { alergeno: 'huevo', trozo: 'mayonesa vegana' }] };
    const menu = carta({ descripcion: 'Con queso panela, mayonesa vegana', ...(respuesta as Partial<PlatilloPublico>) });
    const { u } = montarSesion(rutaMenu, { ...lasDos(menu), filtros: con('lacteos', 'huevo') });
    await screen.findByRole('heading', { name: 'La Ceiba', level: 1 });
    const lineas = ['Dice "queso": pregunta', 'Dice "mayonesa": pregunta'];
    expect(enLaTarjeta()).toEqual(lineas);
    await u.click(screen.getByRole('button', { name: `Ver ${NOMBRE}` }));
    await titulo();
    await asentar();
    expect(losDice()).toEqual(lineas);
    expect(document.body.textContent).not.toMatch(/no lo lleva|sin (?:lácteos|huevo|queso)/i);
  });
});
