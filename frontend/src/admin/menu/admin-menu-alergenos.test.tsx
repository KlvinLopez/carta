// T-4.84: el editor marca los alérgenos que el texto nombra, a la vista y diciendo por qué palabra (Spec 009, AC-47.5, .6, .11
// y .20). Las reglas, sin pantalla, en `loEscrito.test.ts`.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { platilloDe, uuid } from '../../mocks/servicioMenuSimulado';
import type { Platillo } from './tipos';
import { montarMenu, pararElReloj } from './utilesPrueba';

type M = Awaited<ReturnType<typeof abrir>>;

let avanzar: (ms: number) => void;
beforeEach(() => {
  avanzar = pararElReloj();
});
afterEach(() => vi.restoreAllMocks());
/** Los 600 ms escritos: con la constante importada, cambiarla no se notaría. */
const pasaUnRato = () => avanzar(600);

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
/** El platillo como queda en el servidor. */
const guardado = (m: M) => m.sim.platillos[0]!;
/** Escribe un chip y Enter. */
const agregar = (m: M, campoDe: string, texto: string) => m.u.type(campo(campoDe), `${texto}{Enter}`);
/** Se detuvo aquí mismo: ni escribe ni sale a preguntar cómo está hoy, tampoco un momento después del toque. */
async function noSale(m: M) {
  const lecturas = m.sim.llamadasDe('listarPlatillos').length;
  await act(() => new Promise((ok) => setTimeout(ok, 50)));
  expect(cambios(m)).toEqual([]);
  expect(m.sim.llamadasDe('listarPlatillos')).toHaveLength(lecturas);
  expect(within(hoja()).queryByText(/otra pantalla/)).not.toBeInTheDocument();
}
/** Lo dice, no escribe nada y el editor sigue abierto con lo escrito. */
async function noSeGuardo(m: M) {
  expect(await within(hoja()).findByText(/alguien cambió este platillo en otra pantalla/)).toBeInTheDocument();
  expect(cambios(m)).toEqual([]);
}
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

describe('T-4.84 · una marca del panel que el dueño escribe a mano ya es suya', () => {
  // @ac AC-47.5
  it.each([
    ['con Enter', (m: M) => agregar(m, 'Alérgenos', 'huevo')],
    ['entre otras', (m: M) => agregar(m, 'Alérgenos', 'soya, Huevo')],
  ])('%s: no se va al cambiar el texto', async (_, escribirla) => {
    const m = await abrir();
    await escribir(m, 'Descripción', 'Con mayonesa');
    await m.u.tab();
    expect(avisos()).toHaveTextContent('Marcamos Huevo');
    await escribirla(m);
    expect(avisos()).toBeEmptyDOMElement();
    await escribir(m, 'Descripción', 'Con aderezo de la casa');
    await m.u.tab();
    expect(chips('Alérgenos')).toContain('Huevo');
    pasaUnRato();
    await m.u.click(guardar());
    await cerrada();
    expect(guardado(m).alergenos).toContain('huevo');
  });

  // @ac AC-47.5
  it('y sin «Agregar»: cuenta al guardar, aunque el primer intento se detenga por otra cosa', async () => {
    const m = await abrir();
    await escribir(m, 'Descripción', 'Con mayonesa');
    await m.u.tab();
    await m.u.type(campo('Alérgenos'), 'huevo');
    await escribir(m, 'Precio', 'abc');
    pasaUnRato();
    await m.u.click(guardar());
    await escribir(m, 'Precio', '40');
    await escribir(m, 'Descripción', 'Con aderezo de la casa');
    await m.u.tab();
    expect(chips('Alérgenos')).toEqual(['Huevo']);
    pasaUnRato();
    await m.u.click(guardar());
    await cerrada();
    expect(guardado(m).alergenos).toEqual(['huevo']);
  });
});

describe('T-4.84 · «No lo lleva»', () => {
  // @ac AC-47.6
  it('quitar «Crema de cacahuate» no contesta por la mantequilla: Lácteos se marca y se dice', async () => {
    const m = await abrir({ nombre: 'Hot cakes', descripcion: 'Con mantequilla y crema de cacahuate' });
    await agregar(m, 'Alérgenos', 'crema de cacahuate');
    await agregar(m, 'Alérgenos', 'cacahuate');
    await m.u.click(within(hoja()).getByRole('button', { name: /Quitar Crema de cacahuate/i }));
    await m.u.click(campo('Nombre'));
    await m.u.tab();
    expect(chips('Alérgenos')).toEqual(['Cacahuate', 'Lácteos']);
    expect(avisos()).toHaveTextContent('Marcamos Lácteos porque escribiste "mantequilla"');
    pasaUnRato();
    await m.u.click(guardar());
    await cerrada();
    expect(guardado(m)).toMatchObject({ alergenos: ['cacahuate', 'lacteos'], no_lo_lleva: [] });
  });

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
  it('también en el primer platillo de una carta vacía', async () => {
    const m = montarMenu({ platillos: [] });
    await m.u.click(await screen.findByRole('button', { name: 'Agregar un platillo' }));
    await m.u.type(campo('Nombre'), 'Esquites con mayonesa');
    await m.u.type(campo('Precio'), '40');
    pasaUnRato();
    await m.u.click(within(avisos()).getByRole('button', { name: 'No lo lleva: Huevo' }));
    pasaUnRato();
    await m.u.click(guardar());
    await cerrada();
    expect(guardado(m)).toMatchObject({ alergenos: [], no_lo_lleva: [{ alergeno: 'huevo', trozo: 'Esquites con mayonesa' }] });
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

describe('T-4.84 · tras una marcha atrás, crear un platillo con un «No lo lleva»', () => {
  const crear = async (m: M) => {
    await m.u.type(campo('Nombre'), 'Esquites con mayonesa');
    await m.u.type(campo('Precio'), '40');
    pasaUnRato();
    await m.u.click(within(avisos()).getByRole('button', { name: 'No lo lleva: Huevo' }));
    pasaUnRato();
    await m.u.click(guardar());
  };
  const creados = (m: M) => m.sim.llamadasDe('crearPlatillo').map((l) => l.argumentos[1] as Record<string, unknown>);
  const LA_CLAVE = { campo: 'body.no_lo_lleva', mensaje: 'x', tipo: 'extra_forbidden' };
  const rechazo = (...errores: object[]) => new ErrorApi(422, 'PAYLOAD_INVALIDO', 'Revisa los datos.', { errores });

  // @ac AC-47.6
  it('si la carta que cargó no trae las respuestas, no las manda', async () => {
    const m = montarMenu({ platillos: [platilloDe(1, { ...ELOTE, no_lo_lleva: undefined })] });
    await screen.findByRole('heading', { name: /^Tacos/ });
    await m.u.click(screen.getByRole('button', { name: 'Agregar platillo' }));
    await crear(m);
    await cerrada();
    expect(creados(m)).toEqual([expect.not.objectContaining({ no_lo_lleva: expect.anything() })]);
  });

  // @ac AC-47.6
  it('si la cargó antes, el rechazo de la clave no detiene: va otra vez sin ella', async () => {
    const m = await abrir(null);
    m.sim.fallar('crearPlatillo', rechazo(LA_CLAVE));
    await crear(m);
    await cerrada();
    const [primero, segundo, ...mas] = creados(m);
    expect(mas).toEqual([]);
    expect(segundo).toEqual({ ...primero, no_lo_lleva: undefined });
  });

  // @ac AC-47.6
  it.each([
    ['una respuesta que no casa', [{ ...LA_CLAVE, campo: 'body.no_lo_lleva.0', tipo: 'respuesta_sin_platillo' }]],
    ['una respuesta con algo de más', [{ ...LA_CLAVE, campo: 'body.no_lo_lleva.0.color' }]],
    ['demasiadas', [{ ...LA_CLAVE, tipo: 'too_long' }]],
    ['otra clave', [{ ...LA_CLAVE, campo: 'body.color' }]],
    ['la clave y además otra cosa', [LA_CLAVE, { ...LA_CLAVE, campo: 'body.color' }]],
  ])('otro rechazo (%s) se dice y no se repite', async (_, errores) => {
    const m = await abrir(null);
    m.sim.fallar('crearPlatillo', rechazo(...errores));
    await crear(m);
    expect(await within(hoja()).findByText('Revisa los datos.')).toBeInTheDocument();
    expect(creados(m)).toHaveLength(1);
  });

  // @ac AC-47.6
  it('se repite una sola vez, y al editar también', async () => {
    const m = await abrir({ ...ELOTE, descripcion: 'Con mayonesa' });
    m.sim.errores.cambiarPlatillo = rechazo(LA_CLAVE);
    await m.u.click(campo('Nombre'));
    await m.u.tab();
    pasaUnRato();
    await m.u.click(within(avisos()).getByRole('button', { name: 'No lo lleva: Huevo' }));
    await escribir(m, 'Precio', '50');
    pasaUnRato();
    await m.u.click(guardar());
    expect(await within(hoja()).findByText('Revisa los datos.')).toBeInTheDocument();
    expect(cambios(m)).toEqual([{ precio: 50, no_lo_lleva: [expect.objectContaining({ alergeno: 'huevo' })] }, { precio: 50 }]);
  });
});

describe('T-4.84 · el toque de «Guardar» no guarda una marca que nadie vio', () => {
  // @ac AC-47.20
  it('con Enter y el precio mal, la marca que salió fuera de la vista no cuenta como vista', async () => {
    const m = await abrir();
    await escribir(m, 'Precio', 'abc');
    await escribir(m, 'Nombre', 'Elote con mayonesa');
    await m.u.keyboard('{Enter}');
    expect(within(hoja()).getByText(/Escribe un precio válido/)).toBeInTheDocument();
    expect(avisos()).not.toHaveFocus();
    pasaUnRato();
    await escribir(m, 'Precio', '40');
    pasaUnRato();
    await m.u.keyboard('{Enter}');
    await noSale(m);
    expect(avisos()).toHaveFocus();
    pasaUnRato();
    fireEvent.submit(guardar().closest('form')!);
    await cerrada();
    expect(guardado(m).alergenos).toEqual(['huevo']);
  });

  // @ac AC-47.20
  it('el primer toque la enseña; uno pegado no cuenta; el siguiente guarda', async () => {
    const m = await abrir();
    await escribir(m, 'Descripción', 'Con mayonesa');
    await m.u.click(guardar());
    expect(avisos()).toHaveTextContent('Marcamos Huevo');
    expect(within(hoja()).getByRole('alert')).toHaveTextContent('Todavía no se guarda');
    await m.u.click(guardar());
    await m.u.click(guardar());
    await noSale(m);
    pasaUnRato();
    await m.u.click(guardar());
    await cerrada();
    expect(cambios(m)).toEqual([{ descripcion: 'Con mayonesa', alergenos: ['huevo'] }]);
  });

  // @ac AC-47.20
  it.each([
    [599, false],
    [600, true],
  ])('a los %i ms de enseñarla, ¿el toque guarda? %s', async (ms, guarda) => {
    const m = await abrir();
    await escribir(m, 'Descripción', 'Con mayonesa');
    await m.u.click(guardar());
    avanzar(ms);
    await m.u.click(guardar());
    if (!guarda) return noSale(m);
    await cerrada();
    expect(cambios(m)).toHaveLength(1);
  });

  // @ac AC-47.20
  it('los toques seguidos vuelven a contar desde cero', async () => {
    const m = await abrir();
    await escribir(m, 'Descripción', 'Con mayonesa');
    await m.u.click(guardar());
    for (let i = 0; i < 3; i += 1) {
      avanzar(300);
      await m.u.click(guardar());
    }
    await noSale(m);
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
    await noSale(m);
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
    await noSale(m);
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
    await noSale(m);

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
    await noSale(m);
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
    await noSeGuardo(m);
  });

  // @ac AC-47.5
  it('tampoco si además lo cambió de categoría', async () => {
    const m = await abrir({ nombre: 'Mole', descripcion: 'Con pollo' });
    Object.assign(guardado(m), { categoria_id: uuid(3), alergenos: ['cacahuate'] });
    await agregar(m, 'Alérgenos', 'ajonjoli');
    pasaUnRato();
    await m.u.click(guardar());
    await cerrada();
    expect(cambios(m)).toEqual([{ alergenos: ['cacahuate', 'ajonjoli'] }]);
  });

  // @ac AC-47.5
  it('ni si lo dio de baja', async () => {
    const m = await abrir({ nombre: 'Mole', descripcion: 'Con pollo' });
    Object.assign(guardado(m), { activo: false, alergenos: ['cacahuate'] });
    await agregar(m, 'Alérgenos', 'ajonjoli');
    pasaUnRato();
    await m.u.click(guardar());
    await cerrada();
    expect(guardado(m).alergenos).toEqual(['cacahuate', 'ajonjoli']);
  });

  // @ac AC-47.11
  it('de otra categoría, «Vegano» no se guarda junto al Huevo que marcó la otra', async () => {
    const m = await abrir();
    Object.assign(guardado(m), { categoria_id: uuid(3), alergenos: ['huevo'] });
    await agregar(m, 'Etiquetas', 'vegano');
    pasaUnRato();
    await m.u.click(guardar());
    await noSeGuardo(m);
  });

  // @ac AC-47.5
  it('si ya no aparece en ninguna parte, no se guarda y se dice', async () => {
    const m = await abrir();
    m.sim.platillos.splice(0, 1);
    await agregar(m, 'Alérgenos', 'ajonjoli');
    pasaUnRato();
    await m.u.click(guardar());
    await noSeGuardo(m);
  });

  // @ac AC-47.6
  it('un «No lo lleva» no vale para el texto que escribió la otra', async () => {
    const m = await abrir({ nombre: 'Esquites', descripcion: 'Con mayonesa vegana', alergenos: ['huevo'] });
    guardado(m).descripcion = 'Con mayonesa y huevo de rancho';
    await m.u.click(within(hoja()).getByRole('button', { name: /Quitar.*Huevo/i }));
    pasaUnRato();
    await m.u.click(guardar());
    await noSeGuardo(m);
    expect(guardado(m).alergenos).toEqual(['huevo']);
  });

  // @ac AC-47.5
  it('ni mi texto nuevo se publica sin la marca que la otra quitó por el de antes', async () => {
    const m = await abrir({ nombre: 'Esquites', descripcion: 'Con mayonesa', alergenos: ['huevo'] });
    Object.assign(guardado(m), { alergenos: [], no_lo_lleva: [{ alergeno: 'huevo', trozo: 'Con mayonesa' }] });
    await escribir(m, 'Descripción', 'Con huevo de rancho');
    await m.u.tab();
    pasaUnRato();
    await m.u.click(guardar());
    await noSeGuardo(m);
    expect(guardado(m).descripcion).toBe('Con mayonesa');
  });

  // @ac AC-47.5
  it('lo que la otra cambió sin chocar con lo mío no me detiene', async () => {
    const m = await abrir();
    Object.assign(guardado(m), { descripcion: 'Con queso', alergenos: ['lacteos'], precio: 80 });
    await escribir(m, 'Nombre', 'Elote grande');
    pasaUnRato();
    await m.u.click(guardar());
    await cerrada();
    expect(cambios(m)).toEqual([{ nombre: 'Elote grande' }]);
  });

  // @ac AC-47.5
  it('cambiar sólo el precio o la categoría no relee ni manda las marcas', async () => {
    const m = await abrir({ ...ELOTE, alergenos: ['soya'] });
    const antes = m.sim.llamadasDe('listarPlatillos').length;
    await escribir(m, 'Precio', '50');
    await m.u.selectOptions(within(hoja()).getByRole('combobox', { name: 'Categoría' }), uuid(3));
    await m.u.click(guardar());
    await cerrada();
    expect(cambios(m)).toEqual([{ precio: 50, categoria_id: uuid(3) }]);
    expect(m.sim.llamadasDe('listarPlatillos')).toHaveLength(antes);
  });
});
