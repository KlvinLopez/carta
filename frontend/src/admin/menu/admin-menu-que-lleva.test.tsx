// T-4.82: «¿Qué lleva?» en el editor del platillo y en la lista de lo que falta revisar (Spec 009, AC-47.15 y reglas 5 a 9).
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { platilloDe } from '../../mocks/servicioMenuSimulado';
import type { Platillo } from './tipos';
import { montarMenu, pararElReloj } from './utilesPrueba';

type M = ReturnType<typeof montarMenu>;

let avanzar: (ms: number) => void;
beforeEach(() => {
  avanzar = pararElReloj();
});
afterEach(() => vi.restoreAllMocks());
const pasaUnRato = () => avanzar(600);

const MOLE: Partial<Platillo> = { nombre: 'Mole negro', descripcion: 'Con pato' };
const AYUDA =
  'Opcional. Te lo recomendamos en moles, salsas y empanizados. Pon lo que siempre lleva y tu descripción no dice, como la ' +
  'almendra del mole. Si no estás seguro de algo, no lo pongas.';

async function montar(...parches: Partial<Platillo>[]) {
  const m = montarMenu({ platillos: parches.map((p, i) => platilloDe(i + 1, p)) });
  await screen.findByRole('heading', { name: /^Tacos/ });
  pasaUnRato();
  return m;
}
async function abrir(parche: Partial<Platillo> | null = MOLE) {
  const m = await montar(parche ?? { nombre: 'Arroz' });
  await m.u.click(screen.getByRole('button', { name: parche ? `Editar ${parche.nombre}` : 'Agregar platillo' }));
  await screen.findByRole('dialog');
  return m;
}
const hoja = () => screen.getByRole('dialog');
const campo = (nombre: string) => within(hoja()).getByRole('textbox', { name: nombre });
const renglon = () => campo('¿Qué lleva?');
const chips = () =>
  within(within(hoja()).getByRole('list', { name: 'Alérgenos' }))
    .queryAllByRole('listitem')
    .map((li) => li.textContent!.replace('×', ''));
const avisos = () => within(hoja()).getByRole('list', { name: 'Avisos de los alérgenos' });
const guardar = () => within(hoja()).getByRole('button', { name: /^(Guardar cambios|Agregar platillo)$/ });
const mandados = (m: M, metodo: 'cambiarPlatillo' | 'crearPlatillo' = 'cambiarPlatillo') =>
  m.sim.llamadasDe(metodo).map((l) => l.argumentos[1] as Record<string, unknown>);
const cerrada = () => waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
async function escribir(m: M, nombre: string, texto: string) {
  await m.u.clear(campo(nombre));
  if (texto) await m.u.type(campo(nombre), texto);
}
async function tocarGuardar(m: M) {
  pasaUnRato();
  await m.u.click(guardar());
}

describe('T-4.82 · el renglón en el editor', () => {
  // @ac AC-47.15
  it('va después de la descripción, con su ayuda, y lo guardado se ve al abrir', async () => {
    await abrir({ ...MOLE, que_lleva: 'almendra, chocolate', alergenos: ['frutos_secos'] });
    expect(renglon()).toHaveValue('almendra, chocolate');
    expect(renglon()).toHaveAccessibleDescription(AYUDA);
    expect(renglon()).not.toBeRequired();
    const campos = within(hoja()).getAllByRole('textbox');
    expect(campos[campos.indexOf(campo('Descripción')) + 1]).toBe(renglon());
  });

  // @ac AC-47.15
  it('nunca se exige: un mole vacío se crea y se guarda, sin mandar el campo', async () => {
    const m = await abrir(null);
    await escribir(m, 'Nombre', 'Mole negro');
    await escribir(m, 'Precio', '385');
    await tocarGuardar(m);
    await cerrada();
    // La versión anterior lo rechazaría: sin nada escrito no viaja.
    expect(Object.keys(mandados(m, 'crearPlatillo')[0]!)).not.toContain('que_lleva');
  });

  // @ac AC-47.15
  it('escribirlo marca sus alérgenos, los enseña antes de guardar y viaja con ellos', async () => {
    const m = await abrir(null);
    await escribir(m, 'Nombre', 'Mole negro');
    await escribir(m, 'Precio', '385');
    await escribir(m, '¿Qué lleva?', '  almendra, cacahuate, ajonjolí, chocolate ');
    expect(chips()).toEqual([]);
    await tocarGuardar(m);
    expect(mandados(m, 'crearPlatillo')).toEqual([]);
    expect(chips()).toEqual(['Nueces y frutos secos', 'Cacahuate', 'Ajonjolí']);
    expect(avisos()).toHaveTextContent('Marcamos Nueces y frutos secos porque escribiste "almendra"');
    await tocarGuardar(m);
    await cerrada();
    expect(mandados(m, 'crearPlatillo')).toEqual([
      expect.objectContaining({
        que_lleva: 'almendra, cacahuate, ajonjolí, chocolate',
        alergenos: ['frutos_secos', 'cacahuate', 'ajonjoli'],
      }),
    ]);
  });

  // @ac AC-47.15
  it('guardar otra cosa no lo manda, y borrarlo manda un nulo', async () => {
    const con = { ...MOLE, que_lleva: 'almendra', alergenos: ['frutos_secos'] };
    const m = await abrir(con);
    await escribir(m, 'Precio', '400');
    await tocarGuardar(m);
    await cerrada();
    pasaUnRato();
    await m.u.click(screen.getByRole('button', { name: 'Editar Mole negro' }));
    await screen.findByRole('dialog');
    await escribir(m, '¿Qué lleva?', '');
    await tocarGuardar(m);
    await cerrada();
    expect(mandados(m)).toEqual([{ precio: 400 }, { que_lleva: null }]);
    expect(m.sim.platillos[0]).toMatchObject({ que_lleva: null, alergenos: ['frutos_secos'] });
  });

  // @ac AC-47.15
  it('más de 300 letras no se guarda y lo dice en su campo', async () => {
    const m = await abrir({ ...MOLE, que_lleva: 'x'.repeat(301) });
    await tocarGuardar(m);
    expect(renglon()).toHaveAccessibleDescription('Máximo 300 letras.');
    expect(mandados(m)).toEqual([]);
    expect(renglon()).toHaveAttribute('maxlength', '300');
  });

  // @ac AC-47.15
  it('lo escrito sin guardar no se pierde al cerrar: se pregunta', async () => {
    const m = await abrir();
    await escribir(m, '¿Qué lleva?', 'chocolate');
    await m.u.click(within(hoja()).getByRole('button', { name: 'Cancelar' }));
    expect(screen.getByRole('dialog', { name: '¿Descartar los cambios?' })).toBeInTheDocument();
    await m.u.click(screen.getByRole('button', { name: 'Seguir editando' }));
    expect(renglon()).toHaveValue('chocolate');
  });
});

describe('T-4.82 · «No lo lleva» saca esa cosa del renglón', () => {
  // @ac AC-47.6 AC-47.15
  it.each([
    ['con «No lo lleva»', (m: M) => m.u.click(within(avisos()).getByRole('button', { name: 'No lo lleva: Soya' }))],
    ['con la ×', (m: M) => m.u.click(within(hoja()).getByRole('button', { name: /^Quitar Soya/ }))],
  ])('%s: «almendra, soya» queda «almendra», y así se guarda', async (_, quitar) => {
    const m = await abrir();
    await escribir(m, '¿Qué lleva?', 'almendra, soya');
    await m.u.tab();
    pasaUnRato();
    await quitar(m);
    expect(renglon()).toHaveValue('almendra');
    expect(chips()).toEqual(['Nueces y frutos secos']);
    await tocarGuardar(m);
    await cerrada();
    expect(mandados(m)).toEqual([{ que_lleva: 'almendra', alergenos: ['frutos_secos'] }]);
  });

  // @ac AC-47.6
  it('«mazapán» sin cacahuate se queda, con Nueces marcado', async () => {
    const m = await abrir();
    await escribir(m, '¿Qué lleva?', 'mazapán');
    await m.u.tab();
    expect(chips().sort()).toEqual(['Cacahuate', 'Nueces y frutos secos']);
    pasaUnRato();
    await m.u.click(within(avisos()).getByRole('button', { name: 'No lo lleva: Cacahuate' }));
    expect(renglon()).toHaveValue('mazapán');
    await tocarGuardar(m);
    await cerrada();
    expect(m.sim.platillos[0]).toMatchObject({
      que_lleva: 'mazapán',
      alergenos: ['frutos_secos'],
      no_lo_lleva: [{ alergeno: 'cacahuate', trozo: 'mazapán' }],
    });
  });

  // @ac AC-47.11
  it('«Es vegano» también', async () => {
    const m = await abrir({ ...MOLE, etiquetas: ['vegano'] });
    await escribir(m, '¿Qué lleva?', 'crema, chocolate');
    await m.u.tab();
    pasaUnRato();
    await m.u.click(within(avisos()).getByRole('button', { name: /Es vegano/ }));
    expect(renglon()).toHaveValue('chocolate');
  });

  // @ac AC-47.9 AC-47.21
  it('desde la lista de lo publicado, y «Disponible», que salió antes, no lo regresa', async () => {
    const m = await montar({ ...MOLE, que_lleva: 'almendra, soya', alergenos: ['frutos_secos'] });
    expect(screen.getByRole('list', { name: 'Platillos por revisar' })).toHaveTextContent('Dice "soya" y no tiene marcado Soya.');
    const { cambiarPlatillo } = m.sim.servicio;
    let soltar = () => {};
    m.sim.servicio.cambiarPlatillo = async (id, datos, signal) => {
      const respuesta = await cambiarPlatillo(id, datos, signal);
      if ('disponible' in datos) await new Promise<void>((ok) => (soltar = ok));
      return respuesta;
    };
    await m.u.click(screen.getByRole('switch', { name: /Disponible/ }));
    await waitFor(() => expect(mandados(m)).toHaveLength(1));
    // Con «Disponible» en camino el platillo espera: la otra respuesta sale cuando vuelve.
    m.sim.servicio.cambiarPlatillo = cambiarPlatillo;
    soltar();
    await waitFor(() => expect(screen.getByRole('switch', { name: /Disponible/ })).toBeEnabled());
    await m.u.click(screen.getByRole('button', { name: 'No lo lleva: Soya, Mole negro' }));
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Platillos por revisar' })).toBeNull());
    expect(mandados(m)[1]).toEqual({ que_lleva: 'almendra' });
    await m.u.click(screen.getByRole('button', { name: 'Editar Mole negro' }));
    expect(within(await screen.findByRole('dialog')).getByRole('textbox', { name: '¿Qué lleva?' })).toHaveValue('almendra');
  });

  // @ac AC-47.21
  it('la respuesta de «Disponible» que salió después y vuelve tarde no regresa «soya» al renglón', async () => {
    const m = await montar({ ...MOLE, que_lleva: 'almendra, soya', alergenos: ['frutos_secos'] });
    const { cambiarPlatillo, listarPlatillos } = m.sim.servicio;
    const soltar: Record<string, () => void> = {};
    const espera = (que: string) => new Promise<void>((ok) => (soltar[que] = ok));
    m.sim.servicio.listarPlatillos = async (...a) => {
      await espera('relectura');
      return listarPlatillos(...a);
    };
    m.sim.servicio.cambiarPlatillo = async (id, datos, signal) => {
      const respuesta = await cambiarPlatillo(id, datos, signal);
      if ('disponible' in datos) await espera('disponible');
      return respuesta;
    };
    await m.u.click(screen.getByRole('button', { name: 'No lo lleva: Soya, Mole negro' }));
    await m.u.click(screen.getByRole('switch', { name: /Disponible/ }));
    await waitFor(() => expect(mandados(m)).toHaveLength(1));
    soltar.relectura!();
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Platillos por revisar' })).toBeNull());
    soltar.disponible!();
    await waitFor(() => expect(screen.getByRole('switch', { name: /Disponible/ })).toBeEnabled());
    expect(screen.queryByRole('list', { name: 'Platillos por revisar' })).toBeNull();
    await m.u.click(screen.getByRole('button', { name: 'Editar Mole negro' }));
    expect(within(await screen.findByRole('dialog')).getByRole('textbox', { name: '¿Qué lleva?' })).toHaveValue('almendra');
  });
});

describe('T-4.82 · tras una marcha atrás con la pestaña abierta', () => {
  const NO_CONOCE = { campo: 'body.que_lleva', mensaje: 'Extra inputs are not permitted', tipo: 'extra_forbidden' };
  const rechazo = (...errores: object[]) => new ErrorApi(422, 'PAYLOAD_INVALIDO', 'Revisa los datos.', { errores });
  const DICE = 'Por ahora no podemos guardar este renglón. Déjalo como estaba para guardar lo demás.';

  // @ac AC-47.15
  it.each([
    ['sólo el renglón', [NO_CONOCE]],
    ['también las respuestas', [NO_CONOCE, { ...NO_CONOCE, campo: 'body.no_lo_lleva' }]],
  ])('el servidor no lo conoce (%s): se dice en su campo, no se pierde nada, y al vaciarlo se guarda lo demás', async (_, errores) => {
    const m = await abrir();
    m.sim.fallar('cambiarPlatillo', rechazo(...errores));
    await escribir(m, 'Precio', '400');
    await escribir(m, '¿Qué lleva?', 'chocolate');
    await tocarGuardar(m);
    await waitFor(() => expect(renglon()).toHaveAccessibleDescription(DICE));
    expect(renglon()).toHaveValue('chocolate');
    expect(mandados(m)).toHaveLength(1);
    await escribir(m, '¿Qué lleva?', '');
    await tocarGuardar(m);
    await cerrada();
    expect(mandados(m)[1]).toEqual({ precio: 400 });
  });

  // @ac AC-47.15
  it('otro error del renglón se dice con sus palabras', async () => {
    const m = await abrir();
    m.sim.fallar('cambiarPlatillo', rechazo({ ...NO_CONOCE, tipo: 'string_too_long', mensaje: 'Máximo 300 caracteres.' }));
    await escribir(m, '¿Qué lleva?', 'chocolate');
    await tocarGuardar(m);
    await waitFor(() => expect(renglon()).toHaveAccessibleDescription('Máximo 300 caracteres.'));
  });
});
