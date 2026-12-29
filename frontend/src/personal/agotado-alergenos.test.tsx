import { fireEvent } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi, ESTADO_SIN_RED } from '../compartido/http';
import type { OpSimulado } from '../mocks/servicioOpSimulado';
import { ESPERA_TRAS_MOVERSE_MS } from './Mesas';
import type { PlatilloOp } from './servicio';
import { avanzar, montar, screen } from './utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const COCINA = 'Si es por una alergia, pregunta en la cocina antes de contestar.';
const NO_DIJO = 'El restaurante no dijo qué alérgenos lleva.';

const nombre = (platillo: string) => screen.getByRole('button', { name: platillo });
const interruptor = (platillo: string) => screen.getByRole('switch', { name: `${platillo}: agotado` });
/** Lo que se lee al abrir ese platillo, párrafo por párrafo; vacío con la ficha cerrada. */
const ficha = (platillo: string) => [...interruptor(platillo).parentElement!.querySelectorAll('[aria-live] p')].map((p) => p.textContent);
/** Deja pasar lo que dura la guarda: el siguiente toque ya es de la persona y no el segundo de un doble toque. */
const pasarLaGuarda = () => avanzar(ESPERA_TRAS_MOVERSE_MS + 1);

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
      'Contiene: Nueces y frutos secos, Cacahuate, Hoja santa',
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
    expect(ficha('Cochinita pibil')[0]).toBe('Contiene: Proto, Constructor, Polvo de hadas, Gluten');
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
  const COMPLETA = ['Contiene: Nueces y frutos secos, Cacahuate, Hoja santa', 'Algo de lo que lleva: achiote, naranja agria, cebolla morada. No es todo.', COCINA];

  // @ac AC-47.19
  it('siguen al marcar, con la respuesta y si falla; también si contesta un servidor que no los manda', async () => {
    const { op, u } = await conAgotado();
    await u.click(nombre('Cochinita pibil'));
    await pasarLaGuarda();
    const soltar = op.retener('marcarDisponible');
    await u.click(interruptor('Cochinita pibil'));
    expect(interruptor('Cochinita pibil')).toHaveAttribute('aria-checked', 'true');
    expect(ficha('Cochinita pibil')).toEqual(COMPLETA);
    sinElDato(op.platillos[0]!);
    soltar();
    await avanzar(10);
    expect(nombre('Cochinita pibil')).toHaveAccessibleDescription(/Lo marcó/);
    expect(ficha('Cochinita pibil')).toEqual(COMPLETA);
    op.fallarSiguiente('marcarDisponible', new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x'));
    await u.click(interruptor('Cochinita pibil'));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(interruptor('Cochinita pibil')).toHaveAttribute('aria-checked', 'true');
    expect(ficha('Cochinita pibil')).toEqual(COMPLETA);
  });

  // @ac AC-47.19
  it('lo que corrigió el dueño sale con la respuesta del interruptor y con la siguiente búsqueda, aunque se esté marcando o falle', async () => {
    const { op, u } = await conAgotado();
    await u.click(nombre('Cochinita pibil'));
    await pasarLaGuarda();
    op.platillos[0]!.alergenos = ['gluten'];
    await u.click(interruptor('Cochinita pibil'));
    await avanzar(10);
    expect(ficha('Cochinita pibil')[0]).toBe('Contiene: Gluten');

    const soltar = op.retener('marcarDisponible');
    op.fallarSiguiente('marcarDisponible', new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x'));
    await u.click(interruptor('Cochinita pibil'));
    op.platillos[0]!.alergenos = ['huevo'];
    await u.type(screen.getByRole('searchbox', { name: 'Buscar platillo' }), 'coch');
    await avanzar(400);
    // La búsqueda no deshace el toque que va en camino, pero sí trae la carta de ahora.
    expect(interruptor('Cochinita pibil')).toHaveAttribute('aria-checked', 'false');
    expect(ficha('Cochinita pibil')[0]).toBe('Contiene: Huevo');
    soltar();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(interruptor('Cochinita pibil')).toHaveAttribute('aria-checked', 'true');
    expect(ficha('Cochinita pibil')[0]).toBe('Contiene: Huevo');
  });
});
