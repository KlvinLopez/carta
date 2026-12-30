import { fireEvent } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi, ESTADO_SIN_RED } from '../compartido/http';
import type { OpSimulado } from '../mocks/servicioOpSimulado';
import { ESPERA_TRAS_MOVERSE_MS } from './Mesas';
import type { PlatilloOp } from './servicio';
import { avanzar, montar, ocultar, screen } from './utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  ocultar(false);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const COCINA = 'Si es por una alergia, pregunta en la cocina antes de contestar.';
const NO_DIJO = 'El restaurante no dijo qué alérgenos lleva.';
/** Sin esto, lo marcado parecería la lista completa (B63). */
const contiene = (marcados: string) => `Contiene: ${marcados}. De los demás alérgenos el restaurante no dijo nada.`;

const nombre = (platillo: string) => screen.getByRole('button', { name: platillo });
const interruptor = (platillo: string) => screen.getByRole('switch', { name: `${platillo}: agotado` });
/** Lo que se lee al abrir ese platillo, párrafo por párrafo; vacío con la ficha cerrada. */
const ficha = (platillo: string) => [...interruptor(platillo).parentElement!.querySelectorAll('[aria-live] p')].map((p) => p.textContent);
/** Deja pasar lo que dura la guarda: el siguiente toque ya es de la persona y no el segundo de un doble toque. */
const pasarLaGuarda = () => avanzar(ESPERA_TRAS_MOVERSE_MS + 1);

/** El servidor dijo que no: sin respuesta se buscaría otra vez (T-4.142). */
const rechazado = () => new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'x');

async function conAgotado(preparar?: (op: OpSimulado) => void) {
  const r = await montar({ preparar });
  await r.u.click(screen.getByRole('button', { name: 'Agotado' }));
  await avanzar(400);
  await screen.findByRole('switch', { name: 'Pozole rojo: agotado' });
  return r;
}
/** Como contesta un servidor anterior a T-4.83: sin los campos. */
const sinElDato = (p: PlatilloOp) => {
  delete p.alergenos;
  delete p.que_lleva;
};

describe('AC-47.19: en «Agotado», tocar el nombre dice los alérgenos y qué lleva', () => {
  // @ac AC-47.19
  it('con alérgenos: «Contiene» con los nombres que lee el comensal y en su orden, qué lleva y la cocina', async () => {
    const { u } = await conAgotado();
    expect(ficha('Cochinita pibil')).toEqual([]);
    await u.click(nombre('Cochinita pibil'));
    expect(ficha('Cochinita pibil')).toEqual([
      contiene('Nueces y frutos secos, Cacahuate, Hoja santa'),
      'Algo de lo que lleva: achiote, naranja agria, cebolla morada. No es todo.',
      COCINA,
    ]);
  });

  // @ac AC-47.19
  it('sin ninguno marcado dice que el restaurante no lo dijo, nunca «Contiene», y qué lleva si lo escribió', async () => {
    const { u } = await conAgotado((op) => (op.platillos[2]!.alergenos = []) && (op.platillos[2]!.que_lleva = 'leche'));
    await u.click(nombre('Pozole rojo'));
    expect(ficha('Pozole rojo')).toEqual([NO_DIJO, COCINA]);
    await pasarLaGuarda();
    await u.click(nombre('Flan de cajeta'));
    expect(ficha('Flan de cajeta')).toEqual([NO_DIJO, 'Algo de lo que lleva: leche. No es todo.', COCINA]);
  });

  // @ac AC-47.19
  it('si el servidor no lo manda (uno de antes) no dice que el restaurante calló: sólo manda a la cocina', async () => {
    const { u } = await conAgotado((op) => {
      sinElDato(op.platillos[0]!);
      op.platillos[1]!.alergenos = null;
    });
    await u.click(nombre('Cochinita pibil'));
    expect(ficha('Cochinita pibil')).toEqual([COCINA]);
    await pasarLaGuarda();
    await u.click(nombre('Pozole rojo'));
    expect(ficha('Pozole rojo')).toEqual([COCINA]);
  });

  // @ac AC-47.19
  it('una clave que no conocemos se lee igual y no rompe la fila', async () => {
    const { u } = await conAgotado((op) => (op.platillos[0]!.alergenos = ['__proto__', 'constructor', 'polvo_de_hadas', 'gluten']));
    await u.click(nombre('Cochinita pibil'));
    expect(ficha('Cochinita pibil')[0]).toBe(contiene('Proto, Constructor, Polvo de hadas, Gluten'));
  });
});

describe('AC-47.19: el nombre y el interruptor no se confunden', () => {
  // @ac AC-47.19
  it('tocar el nombre no marca nada ni pide nada; el interruptor sigue a un toque y no abre la ficha', async () => {
    const { op, u } = await conAgotado();
    const antes = op.llamadas.length;
    await u.click(nombre('Cochinita pibil'));
    await avanzar(1000);
    expect(op.llamadas.slice(antes).filter((l) => l.metodo === 'platillos' || l.metodo === 'marcarDisponible' || l.metodo === 'mesa')).toEqual([]);
    expect(interruptor('Cochinita pibil')).toHaveAttribute('aria-checked', 'false');
    await u.click(interruptor('Pozole rojo'));
    expect(interruptor('Pozole rojo')).toHaveAttribute('aria-checked', 'true');
    expect(ficha('Pozole rojo')).toEqual([]);
  });

  // @ac AC-47.19
  it('el nombre es un botón aparte que dice si está abierto, se queda con el foco y se cierra con otro toque', async () => {
    const { op, u } = await conAgotado((o) => Object.assign(o.platillos[0]!, { disponible: false, no_disponible_por: 'Ana Ruiz' }));
    const boton = nombre('Cochinita pibil');
    expect(boton).toHaveAttribute('aria-expanded', 'false');
    expect(boton).toHaveAccessibleDescription(/Platos fuertes\s*Lo marcó Ana Ruiz/);
    // Lo que se ve dentro de un botón entra en su nombre (WCAG 2.5.3): la categoría y quién lo marcó van fuera de éste.
    expect(boton).toBeEmptyDOMElement();
    await u.click(boton);
    expect(boton).toHaveAttribute('aria-expanded', 'true');
    expect(boton).toHaveFocus();
    await pasarLaGuarda();
    await u.click(boton);
    expect(boton).toHaveAttribute('aria-expanded', 'false');
    expect(ficha('Cochinita pibil')).toEqual([]);
    expect(op.cuantas('marcarDisponible')).toBe(0);
  });

  // @ac AC-47.19
  it('un doble toque en el nombre lo deja abierto, y un toque pegado no marca otro platillo que llegó bajo el dedo', async () => {
    const { op, u } = await conAgotado();
    await u.dblClick(nombre('Cochinita pibil'));
    expect(nombre('Cochinita pibil')).toHaveAttribute('aria-expanded', 'true');
    await avanzar(ESPERA_TRAS_MOVERSE_MS - 200);
    await u.click(interruptor('Pozole rojo'));
    await u.click(interruptor('Cochinita pibil'));
    expect(op.cuantas('marcarDisponible')).toBe(0);
    await pasarLaGuarda();
    // Cerrar también mueve la lista.
    await u.click(nombre('Cochinita pibil'));
    await u.click(interruptor('Pozole rojo'));
    expect(op.cuantas('marcarDisponible')).toBe(0);
    await pasarLaGuarda();
    await u.click(interruptor('Pozole rojo'));
    expect(op.cuantas('marcarDisponible')).toBe(1);
  });

  // @ac AC-47.19
  it('el teclado y un lector de pantalla no apuntan a un lugar: no esperan', async () => {
    const { op, u } = await conAgotado();
    await u.click(nombre('Cochinita pibil'));
    fireEvent.click(interruptor('Cochinita pibil'), { detail: 0 });
    expect(op.cuantas('marcarDisponible')).toBe(1);
    fireEvent.click(nombre('Pozole rojo'), { detail: 0 });
    expect(ficha('Pozole rojo')).toEqual([NO_DIJO, COCINA]);
  });

  // @ac AC-47.19
  it('la ficha se anuncia sin interrumpir: su sitio ya está en la fila antes de abrirla', async () => {
    const { u } = await conAgotado();
    const sitio = interruptor('Cochinita pibil').parentElement!.querySelector('[aria-live="polite"]');
    expect(sitio).toBeEmptyDOMElement();
    await u.click(nombre('Cochinita pibil'));
    expect(sitio).toHaveTextContent(COCINA);
  });

  // @ac AC-47.19
  it('abrir uno no cierra el otro, y cerrar la hoja los olvida sin frenar el primer toque al volver', async () => {
    const { op, u } = await conAgotado();
    await u.click(nombre('Cochinita pibil'));
    await pasarLaGuarda();
    await u.click(nombre('Pozole rojo'));
    expect(ficha('Cochinita pibil')).toHaveLength(3);
    expect(ficha('Pozole rojo')).toHaveLength(2);
    await u.keyboard('{Escape}');
    await avanzar(1000);
    await u.click(screen.getByRole('button', { name: 'Agotado' }));
    await avanzar(400);
    expect(ficha('Cochinita pibil')).toEqual([]);
    await u.click(interruptor('Pozole rojo'));
    expect(op.cuantas('marcarDisponible')).toBe(1);
  });
});

describe('AC-47.19: el interruptor no se lleva los alérgenos', () => {
  const COMPLETA = [contiene('Nueces y frutos secos, Cacahuate, Hoja santa'), 'Algo de lo que lleva: achiote, naranja agria, cebolla morada. No es todo.', COCINA];

  // @ac AC-47.19
  it('siguen al marcar, con la respuesta y si falla; también si contesta un servidor que no los manda', async () => {
    const { op, u } = await conAgotado();
    await u.click(nombre('Cochinita pibil'));
    await pasarLaGuarda();
    const soltar = op.retener('marcarDisponible');
    sinElDato(op.platillos[0]!); // antes del toque: el simulador arma la respuesta y después la retiene
    await u.click(interruptor('Cochinita pibil'));
    expect(interruptor('Cochinita pibil')).toHaveAttribute('aria-checked', 'true');
    expect(ficha('Cochinita pibil')).toEqual(COMPLETA);
    soltar();
    await avanzar(10);
    expect(nombre('Cochinita pibil')).toHaveAccessibleDescription(/Lo marcó/);
    expect(ficha('Cochinita pibil')).toEqual(COMPLETA);
    op.fallarSiguiente('marcarDisponible', rechazado());
    await u.click(interruptor('Cochinita pibil'));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(interruptor('Cochinita pibil')).toHaveAttribute('aria-checked', 'true');
    expect(ficha('Cochinita pibil')).toEqual(COMPLETA);
  });

  // @ac AC-47.19
  it('la ficha sale siempre de una búsqueda: ni la respuesta del interruptor ni su fallo pisan lo que trajo una más nueva', async () => {
    const { op, u } = await conAgotado();
    await u.click(nombre('Cochinita pibil'));
    await pasarLaGuarda();
    const buscar = async (texto: string) => {
      await u.type(screen.getByRole('searchbox', { name: 'Buscar platillo' }), texto);
      await avanzar(400);
    };
    // La respuesta salió del servidor antes de que el dueño corrigiera, y llega después de la búsqueda.
    let contestar!: (p: PlatilloOp) => void;
    const deAntes = structuredClone({ ...op.platillos[0]!, disponible: false, no_disponible_por: 'Ana Ruiz' });
    vi.spyOn(op.servicio, 'marcarDisponible').mockImplementationOnce(() => new Promise((ok) => (contestar = ok)));
    await u.click(interruptor('Cochinita pibil'));
    op.platillos[0]!.alergenos = ['huevo'];
    await buscar('coch');
    // La búsqueda no deshace el toque que va en camino, pero sí trae la carta de ahora.
    expect(interruptor('Cochinita pibil')).toHaveAttribute('aria-checked', 'true');
    expect(ficha('Cochinita pibil')[0]).toBe(contiene('Huevo'));
    contestar(deAntes);
    await avanzar(10);
    expect(nombre('Cochinita pibil')).toHaveAccessibleDescription(/Lo marcó Ana Ruiz/);
    expect(ficha('Cochinita pibil')[0]).toBe(contiene('Huevo'));

    await pasarLaGuarda();
    const soltar = op.retener('marcarDisponible');
    op.fallarSiguiente('marcarDisponible', rechazado());
    await u.click(interruptor('Cochinita pibil'));
    op.platillos[0]!.alergenos = ['gluten'];
    await buscar('i');
    expect(ficha('Cochinita pibil')[0]).toBe(contiene('Gluten'));
    soltar();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(interruptor('Cochinita pibil')).toHaveAttribute('aria-checked', 'true');
    expect(ficha('Cochinita pibil')[0]).toBe(contiene('Gluten'));
  });
});

describe('AC-47.19: no se leen alérgenos de hace rato', () => {
  const CARGANDO = 'Cargando los platillos…';
  const sinRed = () => new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x');
  const abrir = async (u: Awaited<ReturnType<typeof montar>>['u']) => {
    await u.click(screen.getByRole('button', { name: 'Agotado' }));
    await avanzar(400);
  };

  // @ac AC-47.19
  it('al reabrir la hoja no queda ningún platillo de antes: dice que está cargando, o que no hay red', async () => {
    const { op, u } = await conAgotado();
    await u.keyboard('{Escape}');
    op.platillos[1]!.alergenos = ['cacahuate'];
    op.fallarSiguiente('platillos', sinRed());
    await abrir(u);
    expect(screen.getByRole('alert')).toHaveTextContent('Sin conexión');
    expect(screen.queryByRole('button', { name: 'Pozole rojo' })).not.toBeInTheDocument();
    expect(screen.queryByText(CARGANDO)).not.toBeInTheDocument();

    await u.keyboard('{Escape}');
    const soltar = op.retener('platillos');
    await abrir(u);
    expect(screen.getByRole('status')).toHaveTextContent(CARGANDO);
    expect(screen.queryByRole('button', { name: 'Pozole rojo' })).not.toBeInTheDocument();
    soltar();
    await avanzar(10);
    expect(screen.queryByText(CARGANDO)).not.toBeInTheDocument();
    await u.click(nombre('Pozole rojo'));
    expect(ficha('Pozole rojo')[0]).toBe(contiene('Cacahuate'));
  });

  // @ac AC-47.19
  it('al volver a la página con una ficha a la vista la olvida y busca otra vez lo que dice el campo', async () => {
    const { op, u } = await conAgotado();
    await u.type(screen.getByRole('searchbox', { name: 'Buscar platillo' }), 'poz');
    await avanzar(400);
    await pasarLaGuarda();
    await u.click(nombre('Pozole rojo'));
    expect(ficha('Pozole rojo')[0]).toBe(NO_DIJO);
    const antes = op.cuantas('platillos');
    ocultar(true);
    await avanzar(3_600_000);
    expect(op.cuantas('platillos')).toBe(antes);
    op.platillos[1]!.alergenos = ['cacahuate'];
    const soltar = op.retener('platillos');
    ocultar(false);
    expect(screen.queryByText(NO_DIJO)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pozole rojo' })).not.toBeInTheDocument();
    expect(screen.getByText(CARGANDO)).toBeInTheDocument();
    await avanzar(400);
    soltar();
    await avanzar(10);
    expect(op.llamadas.filter((l) => l.metodo === 'platillos').slice(antes).map((l) => l.argumentos[0])).toEqual(['poz']);
    expect(nombre('Pozole rojo')).toHaveAttribute('aria-expanded', 'false');
    await pasarLaGuarda();
    await u.click(nombre('Pozole rojo'));
    expect(ficha('Pozole rojo')[0]).toBe(contiene('Cacahuate'));
  });

  // @ac AC-47.19
  it('volver no calla un «no» del servidor que llegó con la página oculta', async () => {
    const { op, u } = await conAgotado();
    const soltar = op.retener('marcarDisponible');
    op.fallarSiguiente('marcarDisponible', new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'x'));
    await u.click(interruptor('Pozole rojo'));
    ocultar(true);
    soltar();
    await avanzar(10);
    ocultar(false);
    await avanzar(400);
    expect(screen.getByRole('alert')).toHaveTextContent('Demasiadas acciones seguidas. Espera un momento.');
    expect(interruptor('Pozole rojo')).toHaveAttribute('aria-checked', 'false');
  });

  // @ac AC-47.19
  it('volver no calla que algo no quedó; y con la hoja cerrada no pide nada', async () => {
    const { op, u } = await conAgotado();
    const soltar = op.retener('marcarDisponible');
    op.fallarSiguiente('marcarDisponible', sinRed());
    await u.click(interruptor('Pozole rojo'));
    ocultar(true);
    soltar();
    await avanzar(10);
    ocultar(false);
    await avanzar(400);
    expect(screen.getByRole('alert')).toHaveTextContent('«Pozole rojo» sigue disponible.');
    expect(interruptor('Pozole rojo')).toHaveAttribute('aria-checked', 'false');
    await u.keyboard('{Escape}');
    const antes = op.cuantas('platillos');
    ocultar(true);
    ocultar(false);
    await avanzar(1000);
    expect(op.cuantas('platillos')).toBe(antes);
  });
});

describe('AC-47.19: la ficha entera a la vista y ningún toque en otra fila', () => {
  // @ac AC-47.19
  it('al abrir trae a la vista la fila entera, lo justo; ni cerrarla ni marcar mueven la lista', async () => {
    const traer = vi.fn(function (this: Element, _o?: ScrollIntoViewOptions) {});
    Element.prototype.scrollIntoView = traer as typeof Element.prototype.scrollIntoView;
    try {
      const { u } = await conAgotado();
      traer.mockClear();
      await u.click(nombre('Pozole rojo'));
      expect(traer.mock.calls).toEqual([[{ block: 'nearest' }]]);
      const fila = traer.mock.contexts[0] as Element;
      expect(fila.contains(nombre('Pozole rojo'))).toBe(true);
      expect(fila).toHaveTextContent(COCINA);
      expect(fila.contains(interruptor('Flan de cajeta'))).toBe(false);
      await pasarLaGuarda();
      await u.click(interruptor('Pozole rojo'));
      await pasarLaGuarda();
      await u.click(nombre('Pozole rojo'));
      await avanzar(10);
      expect(traer).toHaveBeenCalledTimes(1);
    } finally {
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    }
  });

  // @ac AC-47.19
  it('un aviso que aparece o se va, u otros resultados, mueven las filas: el toque pegado no cuenta', async () => {
    const { op, u } = await conAgotado();
    op.fallarSiguiente('marcarDisponible', rechazado());
    // La primera lista no movió nada: este toque sí cuenta.
    await u.click(interruptor('Pozole rojo'));
    expect(op.cuantas('marcarDisponible')).toBe(1);
    await screen.findByRole('alert');
    await u.click(interruptor('Flan de cajeta'));
    await u.click(nombre('Flan de cajeta'));
    expect(op.cuantas('marcarDisponible')).toBe(1);
    expect(ficha('Flan de cajeta')).toEqual([]);
    await pasarLaGuarda();
    // Marcar otro quita el aviso: las filas suben.
    await u.click(interruptor('Flan de cajeta'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await u.click(interruptor('Cochinita pibil'));
    expect(op.cuantas('marcarDisponible')).toBe(2);
    await pasarLaGuarda();
    await u.type(screen.getByRole('searchbox', { name: 'Buscar platillo' }), 'o');
    await avanzar(400);
    op.platillos.reverse();
    await u.type(screen.getByRole('searchbox', { name: 'Buscar platillo' }), '{Backspace}');
    await avanzar(400);
    await u.click(interruptor('Cochinita pibil'));
    expect(op.cuantas('marcarDisponible')).toBe(2);
    await pasarLaGuarda();
    await u.click(interruptor('Cochinita pibil'));
    expect(op.cuantas('marcarDisponible')).toBe(3);
  });
});
