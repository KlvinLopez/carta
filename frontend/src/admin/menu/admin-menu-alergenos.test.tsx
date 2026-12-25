// T-4.84: el editor marca los alérgenos que el texto nombra, a la vista y diciendo por qué palabra (Spec 009, AC-47.5, .6, .11
// y .20). Las reglas, sin pantalla, en `loEscrito.test.ts`.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { platilloDe } from '../../mocks/servicioMenuSimulado';
import type { Platillo } from './tipos';
import { ESPERA_TRAS_CAMBIO_MS } from './useToquePegado';
import { montarMenu } from './utilesPrueba';

type M = Awaited<ReturnType<typeof abrir>>;

/** El reloj del teléfono, que las pruebas adelantan: un toque pegado es cuestión de milisegundos. */
let adelanto = 0;
beforeEach(() => {
  adelanto = 0;
  const real = performance.now.bind(performance);
  vi.spyOn(performance, 'now').mockImplementation(() => real() + adelanto);
});
afterEach(() => vi.restoreAllMocks());
const pasaUnRato = () => void (adelanto += ESPERA_TRAS_CAMBIO_MS);

const ELOTE: Partial<Platillo> = { nombre: 'Elote', descripcion: 'Con sal' };

async function abrir(parche: Partial<Platillo> | null = ELOTE) {
  const m = montarMenu({ platillos: [platilloDe(1, parche ?? ELOTE)] });
  await screen.findByRole('heading', { name: /^Tacos/ });
  await m.u.click(screen.getByRole('button', { name: parche ? `Editar ${parche.nombre}` : 'Agregar platillo' }));
  await screen.findByRole('dialog');
  return m;
}
const hoja = () => screen.getByRole('dialog');
const campo = (nombre: string) => within(hoja()).getByRole('textbox', { name: nombre });
const chips = (nombre: string) =>
  within(within(hoja()).getByRole('list', { name: nombre }))
    .queryAllByRole('listitem')
    .map((li) => li.textContent!.replace('×', ''));
const avisos = () => within(hoja()).getByRole('list', { name: 'Avisos de los alérgenos' });
const guardar = () => within(hoja()).getByRole('button', { name: /^(Guardar cambios|Agregar platillo)$/ });
const cambios = (m: M) => m.sim.llamadasDe('cambiarPlatillo').map((l) => l.argumentos[1] as Record<string, unknown>);
const cerrada = () => waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
async function escribir(m: M, nombre: string, texto: string) {
  await m.u.clear(campo(nombre));
  await m.u.type(campo(nombre), texto);
}

describe('T-4.84 · al salir de un campo', () => {
  // @ac AC-47.5
  it('marca Huevo por «mayonesa», dice por qué y no aparece nada mientras se escribe', async () => {
    const m = await abrir();
    await escribir(m, 'Descripción', 'Con mayonesa');
    expect(chips('Alérgenos')).toEqual([]);
    expect(avisos()).toBeEmptyDOMElement();
    await m.u.tab();
    expect(chips('Alérgenos')).toEqual(['Huevo']);
    expect(avisos()).toHaveTextContent('Marcamos Huevo porque escribiste "mayonesa"');
    // Seguir escribiendo no lo cambia hasta volver a salir.
    await escribir(m, 'Descripción', 'Con sal');
    expect(avisos()).toHaveTextContent('Marcamos Huevo porque escribiste "mayonesa"');
    await m.u.tab();
    expect(avisos()).toBeEmptyDOMElement();
    expect(chips('Alérgenos')).toEqual([]);
  });

  // @ac AC-47.5
  it('abrir un platillo no marca nada, y descartar lo que sólo marcó el panel no pregunta', async () => {
    const m = await abrir({ nombre: 'Esquites', descripcion: 'Con mayonesa' });
    expect(chips('Alérgenos')).toEqual([]);
    await m.u.click(campo('Nombre'));
    await m.u.tab();
    expect(chips('Alérgenos')).toEqual(['Huevo']);
    await m.u.click(within(hoja()).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  // @ac AC-47.5
  it('una marca ya guardada no la quita el panel aunque cambie el texto', async () => {
    const m = await abrir({ nombre: 'Esquites', descripcion: 'Con mayonesa', alergenos: ['huevo'] });
    await escribir(m, 'Descripción', 'Con sal');
    await m.u.tab();
    expect(chips('Alérgenos')).toEqual(['Huevo']);
    await m.u.click(guardar());
    await cerrada();
    expect(cambios(m)).toEqual([{ descripcion: 'Con sal' }]);
  });
});

describe('T-4.84 · «No lo lleva»', () => {
  // @ac AC-47.6
  it('quita la marca, viaja con su trozo y no vuelve a preguntar al cambiar el precio', async () => {
    const m = await abrir();
    await escribir(m, 'Descripción', 'Con mayonesa de chile');
    await m.u.tab();
    pasaUnRato();
    await m.u.click(within(avisos()).getByRole('button', { name: 'No lo lleva: Huevo' }));
    expect(chips('Alérgenos')).toEqual([]);
    await escribir(m, 'Precio', '99');
    await m.u.tab();
    expect(avisos()).toBeEmptyDOMElement();
    pasaUnRato();
    await m.u.click(guardar());
    await cerrada();
    expect(cambios(m)).toEqual([
      { descripcion: 'Con mayonesa de chile', precio: 99, no_lo_lleva: [{ alergeno: 'huevo', trozo: expect.stringContaining('mayonesa') }] },
    ]);

    // Al volver a abrirlo sigue contestado; con otro trozo, se pregunta.
    await m.u.click(screen.getByRole('button', { name: 'Editar Elote' }));
    await escribir(m, 'Precio', '100');
    await m.u.tab();
    expect(avisos()).toBeEmptyDOMElement();
    await escribir(m, 'Descripción', 'Con mayonesa de la casa');
    await m.u.tab();
    expect(avisos()).toHaveTextContent('Marcamos Huevo porque escribiste "mayonesa"');
  });

  // @ac AC-47.6
  it('quitar la marca con la × vale lo mismo, y descartarlo sí pregunta', async () => {
    const m = await abrir({ nombre: 'Esquites', descripcion: 'Con mayonesa', alergenos: ['huevo'] });
    await m.u.click(within(hoja()).getByRole('button', { name: /Quitar.*Huevo/i }));
    await m.u.click(campo('Nombre'));
    await m.u.tab();
    expect(chips('Alérgenos')).toEqual([]);
    await m.u.click(within(hoja()).getByRole('button', { name: 'Cancelar' }));
    expect(screen.getByRole('dialog', { name: '¿Descartar los cambios?' })).toBeInTheDocument();
    await m.u.click(screen.getByRole('button', { name: 'Seguir editando' }));
    await m.u.click(guardar());
    await cerrada();
    expect(cambios(m)).toEqual([{ alergenos: [], no_lo_lleva: [{ alergeno: 'huevo', trozo: expect.any(String) }] }]);
  });

  // @ac AC-47.6
  it('en un platillo nuevo viaja al crearlo', async () => {
    const m = await abrir(null);
    await m.u.type(campo('Nombre'), 'Esquites con mayonesa');
    await m.u.type(campo('Precio'), '40');
    pasaUnRato();
    await m.u.click(within(avisos()).getByRole('button', { name: 'No lo lleva: Huevo' }));
    pasaUnRato();
    await m.u.click(guardar());
    await cerrada();
    const [, cuerpo] = m.sim.llamadasDe('crearPlatillo')[0]!.argumentos as [string, Record<string, unknown>];
    expect(cuerpo).toMatchObject({ alergenos: [], no_lo_lleva: [{ alergeno: 'huevo' }] });
  });

  // @ac AC-47.6
  it('contra un servidor que no manda las respuestas, guardar no las manda ni se rompe', async () => {
    const m = await abrir({ ...ELOTE, no_lo_lleva: undefined });
    await escribir(m, 'Descripción', 'Con mayonesa');
    await m.u.tab();
    pasaUnRato();
    await m.u.click(within(avisos()).getByRole('button', { name: 'No lo lleva: Huevo' }));
    pasaUnRato();
    await m.u.click(guardar());
    await cerrada();
    expect(cambios(m)).toEqual([{ descripcion: 'Con mayonesa' }]);
  });
});

describe('T-4.84 · el toque de «Guardar» no guarda una marca que nadie vio', () => {
  // @ac AC-47.20
  it('el primer toque la enseña; uno pegado no cuenta; el siguiente guarda', async () => {
    const m = await abrir();
    await escribir(m, 'Descripción', 'Con mayonesa');
    await m.u.click(guardar());
    expect(avisos()).toHaveTextContent('Marcamos Huevo');
    expect(within(hoja()).getByRole('alert')).toHaveTextContent('Todavía no se guarda');
    await m.u.click(guardar());
    await m.u.click(guardar());
    expect(cambios(m)).toEqual([]);
    pasaUnRato();
    await m.u.click(guardar());
    await cerrada();
    expect(cambios(m)).toEqual([{ descripcion: 'Con mayonesa', alergenos: ['huevo'] }]);
  });

  // @ac AC-47.20
  it('los toques seguidos vuelven a contar desde cero', async () => {
    const m = await abrir();
    await escribir(m, 'Descripción', 'Con mayonesa');
    await m.u.click(guardar());
    for (let i = 0; i < 3; i += 1) {
      adelanto += ESPERA_TRAS_CAMBIO_MS / 2;
      await m.u.click(guardar());
    }
    expect(cambios(m)).toEqual([]);
  });

  // @ac AC-47.20
  it('si ya estaba a la vista, el primer toque guarda', async () => {
    const m = await abrir();
    await escribir(m, 'Descripción', 'Con mayonesa');
    await m.u.tab();
    pasaUnRato();
    await m.u.click(guardar());
    await cerrada();
    expect(cambios(m)).toHaveLength(1);
  });

  // @ac AC-47.20
  it('con Enter tampoco guarda, y el foco va a lo que se marcó', async () => {
    const m = await abrir();
    await escribir(m, 'Nombre', 'Elote con mayonesa');
    await m.u.keyboard('{Enter}');
    expect(cambios(m)).toEqual([]);
    expect(avisos()).toHaveFocus();
    pasaUnRato();
    fireEvent.submit(guardar().closest('form')!);
    await cerrada();
    expect(cambios(m)).toEqual([{ nombre: 'Elote con mayonesa', alergenos: ['huevo'] }]);
  });

  // @ac AC-47.20
  it('sin lugar para otra marca lo dice y no guarda', async () => {
    const llenos = Array.from({ length: 30 }, (_, i) => `cosa_${i}`);
    const m = await abrir({ ...ELOTE, alergenos: llenos });
    await escribir(m, 'Descripción', 'Con mayonesa');
    await m.u.click(guardar());
    expect(within(hoja()).getByRole('alert')).toHaveTextContent('Ya hay 30 alérgenos y falta marcar Huevo');
    expect(cambios(m)).toEqual([]);
  });
});

describe('T-4.84 · lo que se contradice no se guarda', () => {
  const VEGANO = { ...ELOTE, etiquetas: ['vegano'] };

  // @ac AC-47.11
  it.each([
    ['Lleva huevo', { descripcion: 'Con mayonesa', alergenos: ['huevo'], etiquetas: [] }],
    ['Es vegano', { descripcion: 'Con mayonesa', no_lo_lleva: [{ alergeno: 'huevo', trozo: expect.any(String) }] }],
  ])('hasta escoger «%s»', async (boton, esperado) => {
    const m = await abrir(VEGANO);
    await escribir(m, 'Descripción', 'Con mayonesa');
    await m.u.tab();
    expect(avisos()).toHaveTextContent('Marcamos Huevo porque escribiste "mayonesa", pero tiene la etiqueta «Vegano». ¿Qué es cierto?');
    expect(within(avisos()).queryByRole('button', { name: /No lo lleva/ })).not.toBeInTheDocument();
    pasaUnRato();
    await m.u.click(guardar());
    pasaUnRato();
    await m.u.click(guardar());
    expect(within(hoja()).getByRole('alert')).toHaveTextContent('escoge arriba qué es cierto');
    expect(cambios(m)).toEqual([]);

    await m.u.click(within(avisos()).getByRole('button', { name: boton }));
    expect(avisos()).toBeEmptyDOMElement();
    pasaUnRato();
    await m.u.click(guardar());
    await cerrada();
    expect(cambios(m)).toEqual([esperado]);
  });

  // @ac AC-47.11
  it('también si la etiqueta se escribió sin «Agregar» o se pone después', async () => {
    const m = await abrir({ ...ELOTE, alergenos: ['huevo'] });
    await m.u.type(campo('Etiquetas'), 'vegana');
    await m.u.click(guardar());
    expect(avisos()).toHaveTextContent('Está marcado Huevo, pero tiene la etiqueta «Vegana»');
    expect(cambios(m)).toEqual([]);
  });

  // @ac AC-47.11
  it('un toque pegado no escoge', async () => {
    const m = await abrir(VEGANO);
    await escribir(m, 'Descripción', 'Con mayonesa');
    await m.u.tab();
    await m.u.click(within(avisos()).getByRole('button', { name: 'Lleva huevo' }));
    expect(chips('Etiquetas')).toEqual(['Vegano']);
  });
});

describe('T-4.84 · lo que otra pantalla marcó mientras el editor estaba abierto', () => {
  // @ac AC-47.5
  it('no se borra al guardar', async () => {
    const m = await abrir();
    m.sim.platillos[0]!.alergenos = ['cacahuate'];
    await escribir(m, 'Descripción', 'Con mayonesa');
    await m.u.tab();
    pasaUnRato();
    await m.u.click(guardar());
    await cerrada();
    expect(cambios(m)).toEqual([{ descripcion: 'Con mayonesa', alergenos: ['cacahuate', 'huevo'] }]);
  });

  // @ac AC-47.11
  it('si junto con lo mío se contradice, no se guarda y se dice', async () => {
    const m = await abrir();
    m.sim.platillos[0]!.etiquetas = ['vegano'];
    await escribir(m, 'Descripción', 'Con mayonesa');
    await m.u.tab();
    pasaUnRato();
    await m.u.click(guardar());
    expect(await within(hoja()).findByText(/alguien cambió los alérgenos o las etiquetas/)).toBeInTheDocument();
    expect(cambios(m)).toEqual([]);
  });

  // @ac AC-47.5
  it('cambiar sólo el precio no relee ni manda las marcas', async () => {
    const m = await abrir({ ...ELOTE, alergenos: ['soya'] });
    const antes = m.sim.llamadasDe('listarPlatillos').length;
    await escribir(m, 'Precio', '50');
    await m.u.click(guardar());
    await cerrada();
    expect(cambios(m)).toEqual([{ precio: 50 }]);
    expect(m.sim.llamadasDe('listarPlatillos')).toHaveLength(antes);
  });
});
