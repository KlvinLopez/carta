// T-4.91: al abrir el platillo se lee lo mismo que en su tarjeta, «Dice "queso": pregunta», junto con el botón de agregar.
// Que se vea sin bajar la pantalla, con la letra grande y a 320 px, lo mide `scripts/verificar-textos.mjs` en un navegador.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ErrorApi } from '../../compartido/http';
import { errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { crearMenuSemilla } from '../../mocks/servicioMenuComensalSimulado';
import { PLATILLO_B } from '../../mocks/servicioOrdenSimulado';
import { crearServicioPlatilloSimulado } from '../../mocks/servicioPlatilloSimulado';
import type { Filtros } from '../menu/filtros';
import type { MenuPublico, PlatilloPublico } from '../menu/servicioMenu';
import { INTERVALO_MENU_MS } from '../menu/useControladorMenu';
import { analiticaFalsa } from '../menu/utilesPrueba';
import { abrirMiOrden, montarMesa } from '../orden/utilesPrueba';
import { PlatilloVista } from './Platillo';
import type { PlatilloDetalle, ServicioPlatillo } from './servicioPlatillo';
import { atrasDelNavegador, asentar, espiarDesplazamiento, idDe, montarSesion, rutaMenu, rutaPlatillo, vistas } from './utilesPrueba';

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
    // El precio sólo lo trae el servidor: con él se sabe que ya contestó.
    const { u, soltarDetalle } = montarSesion(rutaMenu, { menu: { menu: carta({ descripcion }) }, platillo: { menu: carta({ descripcion, precio: 321 }) }, filtros: con(...filtros), retener: ['detalle'] });
    await screen.findByRole('heading', { name: 'La Ceiba', level: 1 });
    expect(enLaTarjeta()).toEqual(lineas);
    await u.click(screen.getByRole('button', { name: `Ver ${NOMBRE}` }));
    await titulo();
    expect(within(capa()).queryByText('$321.00')).toBeNull();
    expect(losDice()).toEqual(lineas);
    soltarDetalle();
    await within(capa()).findByText('$321.00'); // y con la respuesta del servidor, igual
    expect(losDice()).toEqual(lineas);
  });

  // El dueño contestó «No lo lleva» por la crema, y su texto se queda (regla 7; Calvin, 26 de diciembre de 2026, B43). La respuesta es
  // suya y no llega a la carta (AC-47.7): quien evita Lácteos lee la palabra y pregunta.
  // @ac AC-47.3 AC-47.6
  it('«crema de kiwi» en «¿Qué lleva?», ya contestada: en la tarjeta y al abrirlo dice «Dice "crema": pregunta»', async () => {
    const menu = carta({ descripcion: 'Con pato', que_lleva: 'crema de kiwi, almendra', alergenos: ['frutos_secos'] });
    const { u } = montarSesion(rutaMenu, { ...lasDos(menu), filtros: con('lacteos') });
    await screen.findByRole('heading', { name: 'La Ceiba', level: 1 });
    expect(enLaTarjeta()).toEqual(['Dice "crema": pregunta']);
    await u.click(screen.getByRole('button', { name: `Ver ${NOMBRE}` }));
    await titulo();
    expect(losDice()).toEqual(['Dice "crema": pregunta']);
    expect(capa()).toHaveTextContent('crema de kiwi, almendra');
  });

  // @ac AC-47.3
  it('lo que nombra el nombre del platillo también se dice', async () => {
    const nombre = 'Tacos con queso';
    montarSesion(rutaPlatillo(ID), { ...lasDos(carta({ nombre, descripcion: 'Con sal' })), filtros: con('lacteos') });
    await titulo(nombre);
    expect(losDice()).toEqual(['Dice "queso": pregunta']);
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
    // Y se oye al abrir, como en uno que sí se puede pedir.
    await waitFor(() => expect(screen.getByRole('heading', { name: NOMBRE, level: 1 })).toHaveFocus());
    expect(screen.getByRole('heading', { name: NOMBRE, level: 1 })).toHaveAccessibleDescription('Dice "Sin queso": pregunta');
  });

  // @ac AC-47.3
  it('agotado y sin nada que preguntar no deja un pie vacío a la vista: sólo la zona que lo anunciaría', async () => {
    montarSesion(rutaPlatillo(ID), { ...lasDos(carta({ descripcion: 'Con sal', disponible: false })), filtros: con('lacteos') });
    await titulo();
    await asentar();
    // Que `data-vacio` no se vea ni ocupe lugar lo mide `scripts/verificar-textos.mjs`: aquí no hay hojas de estilo.
    const pie = capa().querySelector<HTMLElement>('.pie')!;
    expect(pie).toHaveAttribute('data-vacio', 'si');
    expect(pie).toHaveTextContent('');
    expect(within(pie).queryByRole('button')).toBeNull();
    expect(pie.querySelector('[tabindex]')).toBeNull();
    expect(pie.querySelector('[aria-live="polite"]')).toBeEmptyDOMElement();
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
  it('y un nombre más nuevo también', async () => {
    const nuevo = 'Cochinita con crema';
    const { soltarDetalle } = montarSesion(rutaPlatillo(ID), {
      menu: { menu: carta({ descripcion: 'Con sal' }) },
      platillo: { menu: carta({ nombre: nuevo, descripcion: 'Con sal' }) },
      filtros: con('lacteos'),
      retener: ['detalle'],
    });
    await titulo();
    expect(losDice()).toEqual([]);
    soltarDetalle();
    await titulo(nuevo);
    expect(losDice()).toEqual(['Dice "crema": pregunta']);
  });

  // @ac AC-47.3
  it.each([
    ['sin red', errorSimulado(0, 'SIN_RED'), /^Sin conexión\. Te mostramos lo que ya teníamos/],
    ['con el servidor caído', errorSimulado(500, 'ERROR_INTERNO'), /^No pudimos actualizar el platillo/],
  ])('si el detalle falla %s, se ve lo del menú y se sigue diciendo', async (_, error, aviso) => {
    montarSesion(rutaPlatillo(ID), { menu: { menu: carta({ descripcion: 'Con queso' }) }, platillo: { error }, filtros: con('lacteos') });
    await titulo();
    expect(await within(capa()).findByText(aviso)).toBeInTheDocument();
    expect(losDice()).toEqual(['Dice "queso": pregunta']);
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

describe('AC-47.3 · el restaurante lo cambia mientras el platillo está abierto', () => {
  const filaDe = (menu: MenuPublico) => menu.categorias.flatMap((c) => c.platillos).find((p) => p.id === ID)!;

  /** El platillo abierto y contestado por el servidor, con el reloj en la mano. */
  async function abierto(antes: Partial<PlatilloPublico>, filtros = con('lacteos')) {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const m = montarSesion(rutaPlatillo(ID), { menu: { menu: carta(antes) }, platillo: { menu: carta(antes) }, filtros });
    const h1 = await titulo();
    await waitFor(() => expect(m.detalle.llamadas).toHaveLength(1));
    await asentar();
    return {
      ...m,
      h1,
      /** El restaurante lo guarda. `solo`: a quién le llega. */
      cambia(cambios: Partial<PlatilloPublico>, solo?: 'menu') {
        m.menu.reemplazar(carta({ ...antes, ...cambios }));
        if (solo !== 'menu') Object.assign(filaDe(m.detalle.menu), cambios);
      },
      /** La siguiente relectura del menú. */
      async relee() {
        await act(async () => void (await vi.advanceTimersByTimeAsync(INTERVALO_MENU_MS)));
        await asentar();
      },
    };
  }

  // @ac AC-47.3
  it('el texto: se lee el nuevo y se dice, sin esqueleto, sin mover nada y sin contar otra vista', async () => {
    const { u, h1, cola, detalle, cambia, relee } = await abierto({ descripcion: 'Con sal' });
    expect(losDice()).toEqual([]);
    await u.click(within(capa()).getByRole('button', { name: 'Agregar uno' }));
    const conFoco = document.activeElement;
    capa().scrollTop = 120;
    cambia({ descripcion: 'Con sal y queso' });
    const soltar = detalle.retener(); // mientras el servidor contesta, ya se lee lo que trajo el menú
    await relee();
    expect(within(capa()).getByText('Con sal y queso')).toBeInTheDocument();
    expect(losDice()).toEqual(['Dice "queso": pregunta']);
    soltar();
    await asentar();
    expect(losDice()).toEqual(['Dice "queso": pregunta']);
    expect(detalle.llamadas).toHaveLength(2);
    expect(within(capa()).getByRole('heading', { level: 1 })).toBe(h1); // la misma pantalla, no otra
    expect(conFoco).toHaveFocus();
    expect(capa().scrollTop).toBe(120);
    expect(within(capa()).getByRole('group', { name: 'Cantidad' })).toHaveTextContent('2');
    expect(vistas(cola.registrar, 'dish_view')).toHaveLength(1);
  });

  // @ac AC-47.3
  it('la marca: «Contiene: Lácteos», y ya no dice que no declaró nada', async () => {
    const { cambia, relee } = await abierto({ descripcion: 'Con sal y queso' });
    expect(within(capa()).getByText('El restaurante no declaró alérgenos en este platillo.')).toBeInTheDocument();
    cambia({ alergenos: ['lacteos'] });
    await relee();
    expect(within(capa()).getByText(/^Contiene: Lácteos/)).toBeInTheDocument();
    expect(within(capa()).queryByText(/no declaró/)).toBeNull();
    expect(losDice()).toEqual([]);
  });

  // @ac AC-47.3
  it('un menú igual, o en el que sólo cambió otro platillo o si queda, no vuelve a pedir nada', async () => {
    const { menu, detalle, cambia, relee } = await abierto({ descripcion: 'Con sal' });
    const leido = menu.llamadas.length;
    await relee();
    const otro = carta({ descripcion: 'Con sal' });
    otro.categorias.flatMap((c) => c.platillos).find((p) => p.id !== ID)!.descripcion = 'Otra cosa';
    menu.reemplazar(otro);
    await relee();
    cambia({ disponible: false });
    await relee();
    expect(menu.llamadas.length).toBeGreaterThanOrEqual(leido + 3);
    expect(within(capa()).getByText('Agotado hoy')).toBeInTheDocument(); // eso ya lo dice el menú
    expect(detalle.llamadas).toHaveLength(1);
  });

  // @ac AC-47.3
  it('el menú se entera después que el detalle: no cambia nada ni se pide otra vez', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { menu, detalle } = montarSesion(rutaPlatillo(ID), { menu: { menu: carta({ descripcion: 'Con sal' }) }, platillo: { menu: carta({ descripcion: 'Con sal y queso' }) }, filtros: con('lacteos') });
    await titulo();
    await within(capa()).findByText('Con sal y queso');
    menu.reemplazar(carta({ descripcion: 'Con sal y queso' }));
    await act(async () => void (await vi.advanceTimersByTimeAsync(INTERVALO_MENU_MS)));
    await asentar();
    expect(losDice()).toEqual(['Dice "queso": pregunta']);
    expect(detalle.llamadas).toHaveLength(1);
  });

  // Una copia guardada puede llegar después de la nueva: por eso se le pregunta al servidor.
  // @ac AC-47.3
  it('si el menú trae una copia vieja, manda lo que contesta el servidor', async () => {
    const { detalle, cambia, relee } = await abierto({ descripcion: 'Con sal y queso' });
    cambia({ descripcion: 'Con sal' }, 'menu');
    await relee();
    expect(detalle.llamadas).toHaveLength(2);
    expect(losDice()).toEqual(['Dice "queso": pregunta']);
  });

  // @ac AC-47.3
  it.each([
    ['sin red', errorSimulado(0, 'SIN_RED')],
    ['con el servidor caído', errorSimulado(500, 'ERROR_INTERNO')],
  ])('si esa petición falla %s, se ve lo que añadió el menú y no se avisa', async (_, error) => {
    const { detalle, cambia, relee } = await abierto({ descripcion: 'Con sal' });
    cambia({ descripcion: 'Con sal y queso' });
    detalle.fallarUnaVez(error);
    await relee();
    expect(detalle.llamadas).toHaveLength(2);
    expect(within(capa()).getByText('Con sal y queso')).toBeInTheDocument();
    expect(losDice()).toEqual(['Dice "queso": pregunta']);
    // Nada de lo dicho se quitó y se vuelve a preguntar solo: ni un aviso ni un salto de la página.
    expect(within(capa()).queryByRole('button', { name: /^Reintentar/ })).toBeNull();
  });

  // @ac AC-47.3
  it('si cambia antes de que el servidor conteste la primera vez, no gana lo que ya venía en camino', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const contestan: ((p: PlatilloDetalle) => void)[] = [];
    const servicioPlatillo: ServicioPlatillo = { platillo: () => new Promise((listo) => contestan.push(listo)) };
    const antes = carta({ descripcion: 'Con sal' });
    const { menu } = montarSesion(rutaPlatillo(ID), { menu: { menu: antes }, servicioPlatillo, filtros: con('lacteos') });
    await titulo();
    menu.reemplazar(carta({ descripcion: 'Con sal y queso' }));
    await act(async () => void (await vi.advanceTimersByTimeAsync(INTERVALO_MENU_MS)));
    await act(async () => contestan[0]!({ ...filaDe(antes) }));
    expect(contestan).toHaveLength(2);
    expect(losDice()).toEqual(['Dice "queso": pregunta']);
  });

  // Cada worker guarda el menú hasta 30 s: después de uno nuevo puede llegar uno viejo. Mientras el servidor no conteste la
  // última pregunta, lo que trae el menú suma y no quita. Se mira antes de que conteste, no sólo al final.
  describe('mientras el servidor no contesta, nada de lo ya dicho se quita', () => {
    const contiene = () => within(capa()).getByText(/declaró alérgenos|^Contiene/).textContent!.split('. ')[0];
    const NO_CONTESTA: [string, ErrorApi | null][] = [
      ['tarda', null],
      ['contesta 500', errorSimulado(500, 'ERROR_INTERNO')],
      ['contesta 429', errorSimulado(429, 'DEMASIADAS_PETICIONES')],
      ['no se alcanza', errorSimulado(0, 'SIN_RED')],
    ];

    /** Llega el menú y se mira con la petición en camino y, si falla, también después. */
    async function sinRespuesta({ detalle, relee }: Awaited<ReturnType<typeof abierto>>, error: ErrorApi | null, mirar: () => void) {
      if (error) detalle.fallarUnaVez(error);
      const soltar = detalle.retener();
      await relee();
      expect(detalle.llamadas).toHaveLength(2);
      mirar();
      if (!error) return;
      soltar();
      await asentar();
      mirar();
    }

    // @ac AC-47.3
    it.each(NO_CONTESTA)('una marca (%s)', async (_, error) => {
      const m = await abierto({ alergenos: ['lacteos'] });
      expect(contiene()).toBe('Contiene: Lácteos');
      m.cambia({ alergenos: [] }, 'menu');
      await sinRespuesta(m, error, () => expect(contiene()).toBe('Contiene: Lácteos'));
    });

    // @ac AC-47.3
    it.each(NO_CONTESTA)('una palabra (%s)', async (_, error) => {
      const m = await abierto({ descripcion: 'Con sal y queso' });
      m.cambia({ descripcion: 'Con sal' }, 'menu');
      await sinRespuesta(m, error, () => expect(losDice()).toEqual(['Dice "queso": pregunta']));
    });

    // @ac AC-47.3
    it.each(NO_CONTESTA)('y lo que el menú añade sale de inmediato, junto a lo que quitó (%s)', async (_, error) => {
      const m = await abierto({ descripcion: 'Con sal', alergenos: ['lacteos'] }, con('lacteos', 'huevo'));
      m.cambia({ descripcion: 'Con sal y yema', alergenos: [] }, 'menu');
      await sinRespuesta(m, error, () => {
        expect(contiene()).toBe('Contiene: Lácteos');
        expect(losDice()).toEqual(['Dice "yema": pregunta']);
        expect(within(capa()).getByText('Con sal y yema')).toBeInTheDocument();
      });
    });

    // @ac AC-47.3
    it.each(NO_CONTESTA)('ni con otra palabra ni con otra marca en su lugar (%s)', async (_, error) => {
      const m = await abierto({ descripcion: 'Con queso', alergenos: ['soya'] }, con('lacteos', 'huevo'));
      m.cambia({ descripcion: 'Con crema y yema', alergenos: ['pescado'] }, 'menu');
      await sinRespuesta(m, error, () => {
        expect(contiene()).toBe('Contiene: Soya, Pescado');
        expect(losDice()).toEqual(['Dice "queso": pregunta', 'Dice "crema": pregunta', 'Dice "yema": pregunta']);
      });
    });

    // @ac AC-47.3
    it.each(NO_CONTESTA)('si lo que añade es la marca de lo que se preguntaba, la pregunta espera (%s)', async (_, error) => {
      const m = await abierto({ descripcion: 'Con sal y queso' });
      m.cambia({ alergenos: ['lacteos'] }, 'menu');
      await sinRespuesta(m, error, () => {
        expect(contiene()).toBe('Contiene: Lácteos');
        expect(losDice()).toEqual(['Dice "queso": pregunta']);
      });
    });

    // @ac AC-47.3
    it.each(NO_CONTESTA)('y no pregunta por lo que sigue marcado (%s)', async (_, error) => {
      const m = await abierto({ descripcion: 'Con queso', alergenos: ['lacteos'] });
      m.cambia({ descripcion: 'Con queso y crema', alergenos: [] }, 'menu');
      await sinRespuesta(m, error, () => {
        expect(contiene()).toBe('Contiene: Lácteos');
        expect(losDice()).toEqual([]);
      });
    });

    // @ac AC-47.3
    it.each([
      ['el de antes', 'Con sal'],
      ['otro', 'Con sal y agua'],
    ])('tampoco lo que dijo un menú que ya no es el último (llega %s)', async (_, descripcion) => {
      const m = await abierto({ descripcion: 'Con sal' });
      m.detalle.retener();
      m.cambia({ descripcion: 'Con sal y queso', alergenos: ['huevo'] }, 'menu');
      await m.relee();
      m.cambia({ descripcion, alergenos: [] }, 'menu');
      await m.relee();
      expect(losDice()).toEqual(['Dice "queso": pregunta']);
      expect(contiene()).toBe('Contiene: Huevo');
    });

    // Una marca que avisa se suma; una etiqueta que tranquiliza va al revés: sólo si la traen todas las versiones dichas.
    describe('la etiqueta que tranquiliza', () => {
      const etiquetas = () => ['Sin gluten', 'Vegano', 'Vegetariano', 'Sin lactosa', 'Picante', 'Temporada'].filter((t) => within(capa()).queryByText(t));

      it.each(NO_CONTESTA)('la que el servidor ya había quitado no vuelve con un menú viejo; las otras dos salen del menú (%s)', async (_, error) => {
        const m = await abierto({ etiquetas: ['temporada'] });
        m.cambia({ etiquetas: ['sin_gluten', 'vegano', 'vegetariano', 'sin_lactosa', 'picante'] }, 'menu');
        await sinRespuesta(m, error, () => expect(etiquetas()).toEqual(['Picante']));
      });

      it.each(NO_CONTESTA)('la que quita el menú se va de inmediato, y la que sigue en todos se queda (%s)', async (_, error) => {
        const m = await abierto({ etiquetas: ['sin_gluten', 'vegano'] });
        expect(etiquetas()).toEqual(['Sin gluten', 'Vegano']);
        m.cambia({ etiquetas: ['vegano'] }, 'menu');
        await sinRespuesta(m, error, () => expect(etiquetas()).toEqual(['Vegano']));
      });

      it('la que quitó un menú no vuelve con el siguiente, aunque el servidor la hubiera dicho antes', async () => {
        const m = await abierto({ etiquetas: ['sin_gluten'] });
        m.detalle.retener();
        m.cambia({ etiquetas: [] }, 'menu');
        await m.relee();
        m.cambia({ descripcion: 'Con sal' }, 'menu'); // con «Sin gluten» otra vez
        await m.relee();
        expect(within(capa()).getByText('Con sal')).toBeInTheDocument();
        expect(etiquetas()).toEqual([]);
      });

      it.each([
        ['la confirma', ['sin_gluten'], ['Sin gluten']],
        ['no la confirma', [], []],
      ])('la añadida espera al servidor, y manda él: %s', async (_, delServidor, salen) => {
        const m = await abierto({ etiquetas: [] });
        m.cambia({ etiquetas: delServidor });
        m.cambia({ etiquetas: ['sin_gluten'] }, 'menu');
        const soltar = m.detalle.retener();
        await m.relee();
        expect(m.detalle.llamadas).toHaveLength(2);
        expect(etiquetas()).toEqual([]);
        soltar();
        await asentar();
        expect(etiquetas()).toEqual(salen);
      });

      it('antes de la primera respuesta se enseñan las del menú, que es todo lo dicho', async () => {
        montarSesion(rutaPlatillo(ID), { ...lasDos(carta({ etiquetas: ['sin_gluten', 'temporada'] })), retener: ['detalle'] });
        await titulo();
        expect(etiquetas()).toEqual(['Sin gluten', 'Temporada']);
      });
    });

    // Lo dijo el servidor, no una copia: con el platillo abierto, un menú que todavía lo trae no lo devuelve.
    it('un 404 es definitivo: un cambio del menú ni vuelve a preguntar ni lo pinta', async () => {
      const m = await abierto({ descripcion: 'Con sal' });
      m.detalle.fallarUnaVez(errorSimulado(404, 'PLATILLO_NO_ENCONTRADO'));
      m.cambia({ descripcion: 'Con queso' }, 'menu');
      await m.relee();
      const yaNoEsta = screen.getByRole('heading', { name: 'Este platillo ya no está en el menú' });
      expect(m.detalle.llamadas).toHaveLength(2);
      const soltar = m.detalle.retener();
      m.cambia({ descripcion: 'Con crema' }, 'menu');
      await m.relee();
      expect(yaNoEsta).toBeInTheDocument();
      expect(within(capa()).queryByText('Con crema')).toBeNull();
      soltar();
      await asentar();
      expect(yaNoEsta).toBeInTheDocument();
      expect(m.detalle.llamadas).toHaveLength(2);
    });

    // @ac AC-47.3
    it('ni antes de que conteste la primera vez', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const { menu, detalle, soltarDetalle } = montarSesion(rutaPlatillo(ID), {
        menu: { menu: carta({ descripcion: 'Con queso', alergenos: ['soya'] }) },
        platillo: { menu: carta({ descripcion: 'Con sal' }) },
        filtros: con('lacteos'),
        retener: ['detalle'],
      });
      await titulo();
      menu.reemplazar(carta({ descripcion: 'Con sal' }));
      await act(async () => void (await vi.advanceTimersByTimeAsync(INTERVALO_MENU_MS)));
      expect(detalle.llamadas).toHaveLength(2);
      expect(contiene()).toBe('Contiene: Soya');
      expect(losDice()).toEqual(['Dice "queso": pregunta']);
      soltarDetalle();
      await asentar();
      expect(contiene()).toBe('El restaurante no declaró alérgenos en este platillo.');
      expect(losDice()).toEqual([]);
    });

    // @ac AC-47.3
    it('cuando contesta, manda: quita lo que ya no lleva', async () => {
      const m = await abierto({ descripcion: 'Con sal y queso', alergenos: ['huevo'] });
      m.cambia({ descripcion: 'Con sal', alergenos: [] });
      const soltar = m.detalle.retener();
      await m.relee();
      expect(contiene()).toBe('Contiene: Huevo');
      expect(losDice()).toEqual(['Dice "queso": pregunta']);
      soltar();
      await asentar();
      expect(contiene()).toBe('El restaurante no declaró alérgenos en este platillo.');
      expect(losDice()).toEqual([]);
    });

    // @ac AC-47.3
    it.each(NO_CONTESTA.slice(1))('si falla (%s), pregunta otra vez el reintento, y las lecturas del menú no suman peticiones, hasta que conteste', async (_, error) => {
      vi.spyOn(Math, 'random').mockReturnValue(0.5);
      const m = await abierto({ alergenos: ['lacteos'] });
      m.cambia({ alergenos: [] });
      for (const _vez of [1, 2, 3]) m.detalle.fallarUnaVez(error!);
      await m.relee(); // 25 s: pregunta por el cambio y falla
      expect(m.detalle.llamadas).toHaveLength(2);
      await m.relee(); // 50 s: el reintento, a los 33 y a los 49 (T-4.105)
      expect(m.detalle.llamadas).toHaveLength(4);
      expect(contiene()).toBe('Contiene: Lácteos');
      await m.relee(); // 75 s: el siguiente toca a los 81
      expect(m.detalle.llamadas).toHaveLength(4);
      expect(contiene()).toBe('Contiene: Lácteos');
      await m.relee();
      expect(m.detalle.llamadas).toHaveLength(5);
      expect(contiene()).toBe('El restaurante no declaró alérgenos en este platillo.');
      await m.relee();
      await act(async () => void window.dispatchEvent(new Event('online')));
      await asentar();
      expect(m.detalle.llamadas).toHaveLength(5); // ya contestó: ni otra lectura ni la red que vuelve preguntan más
    });

    // @ac AC-47.3
    it('si falla por algo que no es pasajero, el reintento no lo repite: pregunta cada lectura del menú, aunque venga igual, hasta que conteste', async () => {
      const m = await abierto({ alergenos: ['lacteos'] });
      m.cambia({ alergenos: [] });
      m.detalle.fallarUnaVez(errorSimulado(403, 'PROHIBIDO'));
      m.detalle.fallarUnaVez(errorSimulado(403, 'PROHIBIDO'));
      await m.relee();
      expect(m.detalle.llamadas).toHaveLength(2);
      await m.relee();
      expect(m.detalle.llamadas).toHaveLength(3); // una por lectura
      expect(contiene()).toBe('Contiene: Lácteos');
      await m.relee();
      expect(m.detalle.llamadas).toHaveLength(4);
      expect(contiene()).toBe('El restaurante no declaró alérgenos en este platillo.');
      await m.relee();
      await act(async () => void window.dispatchEvent(new Event('online')));
      await asentar();
      expect(m.detalle.llamadas).toHaveLength(4); // ya contestó: ni otra lectura ni la red que vuelve preguntan más
    });

    // @ac AC-47.3
    it('si tarda más que una lectura del menú, no la corta para preguntar otra vez', async () => {
      const m = await abierto({ alergenos: ['lacteos'] });
      m.cambia({ alergenos: [] });
      const soltar = m.detalle.retener();
      await m.relee();
      await m.relee();
      await m.relee();
      expect(m.detalle.llamadas).toHaveLength(2);
      soltar();
      await asentar();
      expect(contiene()).toBe('El restaurante no declaró alérgenos en este platillo.');
    });

    // @ac AC-47.3
    it.each([
      ['el reintento', errorSimulado(500, 'ERROR_INTERNO'), 8_000, 16_000],
      ['la lectura del menú', errorSimulado(403, 'PROHIBIDO'), INTERVALO_MENU_MS, INTERVALO_MENU_MS],
    ])('si falló la primera vez, su aviso no parpadea mientras insiste %s y se va cuando contesta', async (_quien, error, primera, segunda) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.spyOn(Math, 'random').mockReturnValue(0.5);
      const menu = carta({ alergenos: ['lacteos'] });
      const m = montarSesion(rutaPlatillo(ID), { ...lasDos(menu), filtros: con('lacteos'), retener: ['detalle'] });
      await titulo();
      for (const _ of [1, 2]) m.detalle.fallarUnaVez(error);
      m.soltarDetalle();
      const aviso = await within(capa()).findByText(/^No pudimos actualizar el platillo/);
      const soltar = m.detalle.retener();
      const pasan = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
      await pasan(primera);
      expect(m.detalle.llamadas).toHaveLength(2);
      expect(aviso).toBeInTheDocument();
      soltar();
      await asentar();
      expect(aviso).toBeInTheDocument();
      await pasan(segunda);
      await asentar();
      expect(m.detalle.llamadas).toHaveLength(3);
      expect(aviso).not.toBeInTheDocument();
    });

    // @ac AC-47.3
    it.each(NO_CONTESTA)('si el detalle contestó antes que un menú atrasado (%s)', async (_, error) => {
      const sim = crearServicioPlatilloSimulado({ menu: carta({ alergenos: ['huevo'] }) });
      const vista = (enMemoria: PlatilloPublico | null) => <PlatilloVista id={ID} servicio={sim.servicio} enMemoria={enMemoria} analitica={analiticaFalsa().analitica} onVolver={() => undefined} />;
      const { rerender } = render(vista(null));
      expect(await screen.findByText(/^Contiene: Huevo/)).toBeInTheDocument();
      if (error) sim.fallarUnaVez(error);
      const soltar = sim.retener();
      rerender(vista(filaDe(carta({}))));
      expect(screen.getByText(/^Contiene: Huevo/)).toBeInTheDocument();
      if (error) soltar();
      await asentar();
      expect(sim.llamadas).toHaveLength(2);
      expect(screen.getByText(/^Contiene: Huevo/)).toBeInTheDocument();
    });

    // @ac AC-47.3
    it('y si no contesta y el menú cambia cada vez, tampoco pregunta más de una vez por lectura', async () => {
      const m = await abierto({ alergenos: ['lacteos'] });
      for (const n of [2, 3, 4]) {
        m.cambia({ alergenos: n % 2 === 0 ? [] : ['huevo'] }, 'menu');
        // Con algo pasajero manda el reintento: cuántas salen lo cuenta `reintento-y-menu.test.tsx`.
        m.detalle.fallarUnaVez(errorSimulado(403, 'PROHIBIDO'));
        await m.relee();
        expect(m.detalle.llamadas).toHaveLength(n);
      }
      expect(contiene()).toBe('Contiene: Lácteos, Huevo');
    });
  });

  // Enlace directo con el menú caído: el detalle contesta solo, y al volver la red el menú se carga otra vez.
  describe('el menú caído vuelve con el platillo abierto', () => {
    const contiene = () => within(capa()).getByText(/declaró alérgenos|^Contiene/).textContent!.split('. ')[0];
    const vuelveLaRed = () => act(async () => void window.dispatchEvent(new Event('online')));
    const esqueleto = () => within(capa()).queryByText('Preparando el platillo…');

    async function conElMenuCaido(opciones: Parameters<typeof montarSesion>[1] = {}, menu = carta({ descripcion: 'Con sal' })) {
      const m = montarSesion(rutaPlatillo(ID), {
        menu: { menu },
        platillo: { menu: carta({ descripcion: 'Con queso', alergenos: ['huevo'] }) },
        filtros: con('lacteos'),
        ...opciones,
        retener: ['menu', ...(opciones.retener ?? [])],
      });
      m.menu.fallarUnaVez(errorSimulado(0, 'SIN_RED'));
      await waitFor(() => expect(m.menu.llamadas).toHaveLength(1));
      m.soltarMenu();
      await waitFor(() => expect(m.detalle.llamadas).toHaveLength(1));
      await asentar();
      return m;
    }

    // @ac AC-47.3
    it.each([
      ['tarda', null],
      ['contesta 500', errorSimulado(500, 'ERROR_INTERNO')],
      ['contesta 429', errorSimulado(429, 'DEMASIADAS_PETICIONES')],
      ['no se alcanza', errorSimulado(0, 'SIN_RED')],
    ])('con una copia atrasada: en ningún momento deja de decir lo que decía (%s)', async (_, error) => {
      const m = await conElMenuCaido();
      const dice = () => [contiene(), ...losDice()];
      const lodicho = ['Contiene: Huevo', 'Dice "queso": pregunta'];
      expect(dice()).toEqual(lodicho);
      const seLeyo: string[] = [];
      const ojo = new MutationObserver(() => seLeyo.push(capa().textContent!));
      ojo.observe(document.body, { subtree: true, childList: true, characterData: true });
      if (error) m.detalle.fallarUnaVez(error);
      const soltar = m.detalle.retener();
      const soltarMenu = m.menu.retener();
      await vuelveLaRed();
      expect(m.menu.llamadas).toHaveLength(2);
      expect(dice()).toEqual(lodicho); // el menú viene en camino
      soltarMenu();
      await within(capa()).findByText('Con sal');
      expect(dice()).toEqual(lodicho); // llegó atrasado, y el detalle no contesta
      if (error) soltar();
      await asentar();
      expect(dice()).toEqual(lodicho);
      expect(m.detalle.llamadas).toHaveLength(2);
      ojo.disconnect();
      expect(seLeyo.length).toBeGreaterThan(0);
      for (const texto of seLeyo) {
        expect(texto).toContain('Contiene: Huevo');
        expect(texto).toContain('Dice "queso": pregunta');
      }
    });

    // @ac AC-47.3
    it('no se vuelve a montar: cantidad, foco, desplazamiento y una sola vista', async () => {
      // Como en un navegador: el menú, `inert` bajo el platillo, no puede llevarse el foco a su título. jsdom no lo sabe.
      const enfocar = HTMLElement.prototype.focus;
      vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, opciones) {
        if (!this.closest('[inert]')) enfocar.call(this, opciones);
      });
      const m = await conElMenuCaido();
      const h1 = await titulo();
      await m.u.click(within(capa()).getByRole('button', { name: 'Agregar uno' }));
      const conFoco = document.activeElement;
      capa().scrollTop = 120;
      const soltarMenu = m.menu.retener();
      await vuelveLaRed();
      soltarMenu();
      await asentar();
      expect(m.menu.llamadas).toHaveLength(2);
      expect(within(capa()).getByRole('heading', { level: 1 })).toBe(h1);
      expect(within(capa()).getByRole('group', { name: 'Cantidad' })).toHaveTextContent('2');
      expect(conFoco).toHaveFocus();
      expect(capa().scrollTop).toBe(120);
      expect(vistas(m.cola.registrar, 'dish_view')).toHaveLength(1);
    });

    // @ac AC-47.3
    it('otro platillo que se abre mientras el menú carga enseña su esqueleto y no hereda nada', async () => {
      const m = await conElMenuCaido();
      await m.u.click(within(capa()).getByRole('button', { name: 'Volver al menú' }));
      const soltarMenu = m.menu.retener();
      await m.u.click(await screen.findByRole('button', { name: 'Reintentar' }));
      await m.u.click(screen.getByRole('button', { name: 'ir a otro platillo' }));
      await asentar();
      expect(esqueleto()).toBeInTheDocument();
      expect(within(capa()).queryByRole('heading', { level: 1 })).toBeNull();
      expect(m.detalle.llamadas.map((l) => l.id)).toEqual([ID]);
      const soltar = m.detalle.retener();
      soltarMenu();
      await titulo('Mole poblano');
      expect(contiene()).toBe('Contiene: Ajonjolí, Nueces y frutos secos, Cacahuate');
      expect(losDice()).toEqual([]);
      soltar();
    });

    // @ac AC-47.3
    it('otro platillo que se abre con el menú todavía caído pregunta lo suyo y no hereda nada', async () => {
      const m = await conElMenuCaido();
      const soltarMenu = m.menu.retener();
      await vuelveLaRed(); // el menú viene en camino, en silencio
      const soltar = m.detalle.retener();
      await m.u.click(screen.getByRole('button', { name: 'ir a otro platillo' }));
      await asentar();
      expect(esqueleto()).toBeInTheDocument();
      expect(within(capa()).queryByText(/^Contiene/)).toBeNull();
      expect(m.detalle.llamadas.map((l) => l.id)).toEqual([ID, idDe('Mole poblano')]);
      soltarMenu();
      await titulo('Mole poblano');
      expect(contiene()).toBe('Contiene: Ajonjolí, Nueces y frutos secos, Cacahuate');
      expect(losDice()).toEqual([]);
      soltar();
    });

    // @ac AC-47.3
    it.each([
      ['falló', async (m: Awaited<ReturnType<typeof conElMenuCaido>>) => {
        m.detalle.fallarUnaVez(errorSimulado(500, 'ERROR_INTERNO'));
        m.soltarDetalle();
        await screen.findByRole('heading', { name: 'Algo salió mal' });
      }, false],
      ['sigue en camino', async () => undefined, true],
    ])('si el detalle %s y el menú llega solo, se pinta lo del menú sin pasar por otra pantalla', async (_, detalle, enCamino) => {
      const m = await conElMenuCaido({ retener: ['detalle'] });
      await detalle(m);
      const antes = capa().textContent;
      const soltarMenu = m.menu.retener();
      await vuelveLaRed();
      expect(m.menu.llamadas).toHaveLength(2);
      expect(capa().textContent).toBe(antes); // el menú viene en camino, y no se anuncia
      soltarMenu();
      await titulo();
      expect(within(capa()).getByText('Con sal')).toBeInTheDocument();
      // La que venía en camino salió antes que el menú: se pregunta otra vez. Tras un fallo, la hará el reintento.
      expect(m.detalle.senales[0]!.aborted).toBe(enCamino);
      expect(m.detalle.llamadas).toHaveLength(enCamino ? 2 : 1);
      m.soltarDetalle();
    });

    // @ac AC-47.3
    it('si el menú llega sin ese platillo, ya no está en el menú, aunque estuviera abierto', async () => {
      const sinEl = crearMenuSemilla();
      for (const c of sinEl.categorias) c.platillos = c.platillos.filter((p) => p.id !== ID);
      const m = await conElMenuCaido({}, sinEl);
      await titulo();
      await vuelveLaRed();
      expect(await screen.findByRole('heading', { name: 'Este platillo ya no está en el menú' })).toBeInTheDocument();
      expect(within(capa()).queryByText(/^Contiene/)).toBeNull();
      expect(m.detalle.llamadas).toHaveLength(1);
    });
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
  it.each([true, false])('si cambia con la respuesta del servidor, se anuncia (disponible: %j)', async (disponible) => {
    const { soltarDetalle } = montarSesion(rutaPlatillo(ID), {
      menu: { menu: carta({ descripcion: 'Con sal', disponible }) },
      platillo: { menu: carta({ descripcion: 'Con sal y queso', disponible }) },
      filtros: con('lacteos'),
      retener: ['detalle'],
    });
    await titulo();
    const zona = capa().querySelector('.pie [aria-live="polite"]')!;
    expect(zona).toBeEmptyDOMElement();
    soltarDetalle();
    const linea = await within(capa()).findByText('Dice "queso": pregunta');
    expect(zona).toBeInTheDocument();
    expect(zona).toContainElement(linea);
  });

  // @ac AC-47.3
  it.each([
    ['se agota', true],
    ['vuelve a haber', false],
  ])('y si además %s en ese momento, la zona es la misma', async (_, antes) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { menu } = montarSesion(rutaPlatillo(ID), {
      menu: { menu: carta({ descripcion: 'Con sal', disponible: antes }) },
      platillo: { error: errorSimulado(500, 'ERROR_INTERNO') },
      filtros: con('lacteos'),
    });
    await titulo();
    await asentar();
    const zona = capa().querySelector('.pie [aria-live="polite"]')!;
    expect(zona).toBeEmptyDOMElement();
    menu.reemplazar(carta({ descripcion: 'Con sal y queso', disponible: !antes }));
    await act(async () => void (await vi.advanceTimersByTimeAsync(INTERVALO_MENU_MS)));
    expect(within(capa()).queryAllByText('Agotado hoy')).toHaveLength(antes ? 1 : 0);
    expect(zona).toBeInTheDocument();
    expect(zona).toContainElement(within(capa()).getByText('Dice "queso": pregunta'));
  });
});

describe('AC-47.3 · los avisos del pie, en una caja que se recorre', () => {
  const NO_SE_AGREGO = 'Sin conexión. Podrás agregarlo cuando vuelva la red.';
  /** Sólo el platillo, con frases o sin ellas y con «Agregar» fallando siempre. */
  async function platilloSuelto(frases: string[]) {
    const { servicio } = crearServicioPlatilloSimulado({ menu: carta({}) });
    const vista = (f: string[]) => <PlatilloVista id={ID} servicio={servicio} analitica={analiticaFalsa().analitica} onAgregar={() => Promise.resolve(false)} avisoOrden={NO_SE_AGREGO} porPreguntar={() => f} onVolver={() => undefined} />;
    const { rerender } = render(vista(frases));
    await titulo();
    return { u: userEvent.setup(), cambian: (f: string[]) => rerender(vista(f)) };
  }
  const laCaja = () => screen.queryByRole('group', { name: 'Avisos de este platillo' });

  // @ac AC-47.3
  it('tiene nombre y se llega con el teclado: del título, a ella y luego a los botones', async () => {
    const { u } = await platilloSuelto(['sin queso', 'yema']);
    expect(within(laCaja()!).getAllByText(/^Dice "/)).toHaveLength(2);
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
    await u.tab();
    expect(laCaja()).toHaveFocus();
    await u.tab({ shift: true });
    await u.tab();
    await u.tab();
    expect(screen.getByRole('button', { name: 'Agregar uno' })).toHaveFocus(); // «Quitar uno» está apagado: hay una pieza
  });

  // @ac AC-47.3
  it('sin nada que decir no hay caja ni parada del teclado, y la zona que anuncia sigue ahí', async () => {
    await platilloSuelto([]);
    expect(laCaja()).toBeNull();
    expect(document.querySelector('.pie [tabindex="0"]')).toBeNull();
    expect(document.querySelector('.pie [aria-live="polite"]')).toBeEmptyDOMElement();
  });

  // @ac AC-47.3
  it('si no se pudo agregar, se dice en la misma caja, arriba y a la vista aunque estuviera recorrida', async () => {
    const { u, cambian } = await platilloSuelto(['sin queso', 'yema']);
    laCaja()!.scrollTop = 40;
    await u.click(screen.getByRole('button', { name: /^Agregar a mi orden/ }));
    const aviso = await within(laCaja()!).findByRole('alert');
    expect(aviso).toHaveTextContent(NO_SE_AGREGO);
    expect([...laCaja()!.querySelectorAll('p')].map((p) => p.textContent)).toEqual([NO_SE_AGREGO, 'Dice "sin queso": pregunta', 'Dice "yema": pregunta']);
    expect(laCaja()!.scrollTop).toBe(0);
    // Y se queda donde la persona la deje: ni cambiar la cantidad ni un menú que se vuelve a leer la mueven.
    laCaja()!.scrollTop = 25;
    await u.click(screen.getByRole('button', { name: 'Agregar uno' }));
    cambian(['queso', 'yema']);
    expect(within(laCaja()!).getByText('Dice "queso": pregunta')).toBeInTheDocument();
    expect(laCaja()!.scrollTop).toBe(25);
  });
});

describe('AC-47.3 · mientras se agrega y después', () => {
  const FRASES = ['Dice "sin queso": pregunta'];
  const NO_SE_AGREGO = 'Sin conexión. Podrás agregarlo cuando vuelva la red.';

  // @ac AC-47.3
  it.each([
    ['se agregó', true],
    ['no se pudo', false],
  ])('sigue ahí mientras el servidor contesta y cuando %s', async (_, bien) => {
    const { servicio } = crearServicioPlatilloSimulado({ menu: carta({}) });
    let contestar: (ok: boolean) => void = () => undefined;
    const onAgregar = () => new Promise<boolean>((listo) => (contestar = listo));
    render(
      <div className="capa">
        <PlatilloVista id={ID} servicio={servicio} analitica={analiticaFalsa().analitica} onAgregar={onAgregar} avisoOrden={NO_SE_AGREGO} porPreguntar={() => ['sin queso']} onVolver={() => undefined} />
      </div>,
    );
    await titulo();
    const u = userEvent.setup();
    const boton = screen.getByRole('button', { name: /^Agregar a mi orden/ });
    await u.click(boton);
    expect(boton).toBeDisabled(); // en camino
    expect(losDice()).toEqual(FRASES);
    await act(async () => contestar(bien));
    expect(await screen.findByText(bien ? 'Agregado a tu orden' : NO_SE_AGREGO)).toBeInTheDocument();
    expect(losDice()).toEqual(FRASES);
  });

  // @ac AC-47.3
  it('un aviso de que no se pudo no vuelve a salir si se agota y luego vuelve a haber', async () => {
    const { servicio } = crearServicioPlatilloSimulado({ menu: carta({}) });
    const vista = (disponible: boolean) => (
      <PlatilloVista id={ID} servicio={servicio} enMemoria={{ ...carta({ disponible }).categorias.flatMap((c) => c.platillos).find((p) => p.id === ID)!, categoria_nombre: 'Platos fuertes' }} analitica={analiticaFalsa().analitica} onAgregar={() => Promise.resolve(false)} avisoOrden={NO_SE_AGREGO} porPreguntar={() => ['sin queso']} onVolver={() => undefined} />
    );
    const { rerender } = render(vista(true));
    await titulo();
    await userEvent.setup().click(screen.getByRole('button', { name: /^Agregar a mi orden/ }));
    expect(await screen.findByText(NO_SE_AGREGO)).toBeInTheDocument();
    rerender(vista(false));
    expect(screen.queryByText(NO_SE_AGREGO)).toBeNull();
    rerender(vista(true));
    expect(screen.getByRole('button', { name: /^Agregar a mi orden/ })).toBeEnabled();
    expect(screen.queryByText(NO_SE_AGREGO)).toBeNull();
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

  // @ac AC-47.3
  it('agotado y con mi cuenta cerrada a la vez, también', async () => {
    const { u, cuenta, menu, nombre } = await conFiltro();
    cuenta.cerrarPorPersonal('Marisol');
    await screen.findByRole('dialog');
    await u.keyboard('{Escape}');
    await u.click((await screen.findAllByRole('button', { name: `Ver ${nombre}` }))[0]!);
    await within(capa()).findByText('Dice "sin mayonesa ni queso": pregunta');
    // Se agota con el platillo abierto: desde el menú, uno agotado ya no se abre.
    const agotado = crearMenuSemilla();
    agotado.categorias.flatMap((c) => c.platillos).find((p) => p.id === PLATILLO_B)!.disponible = false;
    menu.reemplazar(agotado);
    await act(async () => void (await vi.advanceTimersByTimeAsync(INTERVALO_MENU_MS)));
    expect(within(capa()).getByText('Hoy no se puede pedir este platillo.')).toBeInTheDocument();
    expect(within(capa()).queryByText(/^Tu cuenta está cerrada/)).toBeNull(); // un solo motivo: hoy no hay
    expect(within(capa()).getByText('Dice "sin mayonesa ni queso": pregunta')).toBeInTheDocument();
    expect(within(capa()).queryByRole('button', { name: /^Agregar/ })).toBeNull();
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
