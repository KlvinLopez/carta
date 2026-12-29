// T-4.82: «¿Qué lleva?» en el editor del platillo y en la lista de lo que falta revisar (Spec 009, AC-47.15 y reglas 5 a 9).
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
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
  it.each([
    ['¿Qué lleva?', 'que_lleva'],
    ['Descripción', 'descripcion'],
  ])('lo pegado en «%s» con caracteres raros se marca y viaja como se va a guardar', async (nombre, llega) => {
    const m = await abrir({ nombre: 'Mole negro' });
    fireEvent.change(campo(nombre), { target: { value: 'que\u0007so\tpan' } });
    await tocarGuardar(m); // el primero enseña lo que se marcó
    expect(chips()).toEqual(['Lácteos', 'Gluten']);
    await tocarGuardar(m);
    await cerrada();
    expect(mandados(m)).toHaveLength(1);
    expect(mandados(m)[0]).toMatchObject({ [llega]: 'queso pan', alergenos: ['lacteos', 'gluten'] });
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

  /** Lo que alguien copia de su recetario: 405 letras, y los alérgenos al final. */
  const RECETA = 'x'.repeat(364) + ', cacahuate tostado, almendra y ajonjolí.';

  // @ac AC-47.15
  it('pegar de más no corta nada: dice cuánto sobra al dejar el campo, y no se guarda mientras sobre', async () => {
    expect(RECETA).toHaveLength(405);
    const m = await abrir();
    await m.u.click(renglon());
    await m.u.paste(RECETA);
    expect(renglon()).toHaveValue(RECETA);
    expect(renglon()).toHaveAccessibleDescription(AYUDA); // a medio escribir no se dice nada
    await m.u.tab();
    expect(renglon()).toHaveAccessibleDescription('Máximo 300 letras: sobran 105.');
    expect(renglon()).toBeInvalid();
    expect(chips()).toEqual(['Cacahuate', 'Nueces y frutos secos', 'Ajonjolí']);
    for (let i = 0; i < 2; i += 1) await tocarGuardar(m);
    expect(mandados(m)).toEqual([]);
    // Al ir borrando la cuenta baja, y al caber se va.
    fireEvent.change(renglon(), { target: { value: RECETA.slice(104) } });
    expect(renglon()).toHaveAccessibleDescription('Máximo 300 letras: sobra 1.');
    fireEvent.change(renglon(), { target: { value: RECETA.slice(105) } });
    expect(renglon()).toHaveAccessibleDescription(AYUDA);
    await tocarGuardar(m);
    await cerrada();
    expect(mandados(m)).toEqual([expect.objectContaining({ que_lleva: RECETA.slice(105), alergenos: ['cacahuate', 'frutos_secos', 'ajonjoli'] })]);
  });

  // El aviso está junto al campo, muy arriba del botón: sin el foco, tocar Guardar no hace nada que se vea.
  // @ac AC-47.15
  it.each<[string, [campo: string, texto: string][], string]>([
    ['sobran letras', [['¿Qué lleva?', RECETA]], '¿Qué lleva?'],
    ['falta el nombre', [['Nombre', ' ']], 'Nombre'],
    ['el precio está mal', [['Precio', 'mucho']], 'Precio'],
    ['hay varios, el primero de arriba', [['Precio', 'mucho'], ['¿Qué lleva?', RECETA], ['Descripción', 'x'.repeat(1001)]], 'Descripción'],
  ])('al tocar Guardar el foco va a lo que lo detiene: %s', async (_, escritos, enfocado) => {
    const m = await abrir();
    for (const [rotulo, value] of escritos) fireEvent.change(campo(rotulo), { target: { value } });
    for (let i = 0; i < 2; i += 1) {
      guardar().focus();
      await tocarGuardar(m);
      expect(campo(enfocado)).toHaveFocus();
      expect(campo(enfocado)).toBeInvalid();
    }
    expect(mandados(m)).toEqual([]);
  });

  // @ac AC-47.15
  it('y a lo que rechazó el servidor', async () => {
    const m = await abrir();
    m.sim.fallar('cambiarPlatillo', new ErrorApi(409, 'YA_EXISTE', 'Ya hay un platillo con ese nombre.', {}));
    await escribir(m, 'Nombre', 'Otro');
    await tocarGuardar(m);
    await waitFor(() => expect(campo('Nombre')).toHaveFocus());
    expect(campo('Nombre')).toHaveAccessibleDescription('Ya hay un platillo con ese nombre.');
  });

  // @ac AC-47.15 AC-47.20
  it('si lo detienen las letras de más, abajo ya no pide mirar lo marcado', async () => {
    const m = await abrir();
    fireEvent.change(renglon(), { target: { value: 'almendra' } });
    await m.u.click(guardar());
    expect(hoja()).toHaveTextContent('Todavía no se guarda: mira lo que marcamos arriba');
    fireEvent.change(renglon(), { target: { value: RECETA } });
    await tocarGuardar(m);
    expect(hoja()).not.toHaveTextContent('Todavía no se guarda');
    expect(renglon()).toHaveAccessibleDescription('Máximo 300 letras: sobran 105.');
  });

  // @ac AC-47.15
  it.each([
    ['Nombre', 200, 'nombre'],
    ['Descripción', 1000, 'descripcion'],
    ['¿Qué lleva?', 300, 'que_lleva'],
  ])('%s: caben %i letras contadas como en el servidor, sin las orillas; una más se dice al dejar el campo y al guardar', async (rotulo, tope, campoDeApi) => {
    const m = await abrir();
    const poner = (value: string) => fireEvent.change(campo(rotulo), { target: { value } });
    expect(campo(rotulo)).not.toHaveAttribute('maxlength'); // el navegador cortaría lo pegado sin decirlo
    poner(`  ${'🥜'.repeat(tope + 1)} `);
    await tocarGuardar(m);
    expect(campo(rotulo)).toHaveAccessibleDescription(`Máximo ${tope} letras: sobra 1.`);
    expect(mandados(m)).toEqual([]);
    poner('🥜');
    fireEvent.blur(campo(rotulo));
    poner(`  ${'🥜'.repeat(tope + 2)} `);
    expect(campo(rotulo)).toBeValid();
    fireEvent.blur(campo(rotulo));
    expect(campo(rotulo)).toHaveAccessibleDescription(`Máximo ${tope} letras: sobran 2.`);
    poner(`  ${'🥜'.repeat(tope)} `);
    await tocarGuardar(m);
    await cerrada();
    expect(mandados(m)).toEqual([{ [campoDeApi]: '🥜'.repeat(tope) }]);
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

describe('T-4.82 · «No lo lleva» saca del renglón sólo lo que es exactamente la palabra', () => {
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

  const decir = (palabras: string) => expect(avisos()).toHaveTextContent(`Marcamos Nueces y frutos secos porque escribiste ${palabras}`);
  const noLleva = () => within(avisos()).getByRole('button', { name: 'No lo lleva: Nueces y frutos secos' });

  // En una computadora el campo pierde el foco al tocar el botón; en un iPhone puede que no.
  // @ac AC-47.6 AC-47.20
  it.each([
    ['con el campo perdiendo el foco antes del toque', (m: M) => m.u.click(noLleva())],
    ['sin que el campo pierda el foco', async () => void fireEvent.click(noLleva())],
  ])('«No lo lleva» no contesta por una palabra que el aviso no enseñaba (%s)', async (_, tocar) => {
    const m = await abrir();
    await escribir(m, '¿Qué lleva?', 'almendra, chocolate');
    await m.u.tab();
    decir('"almendra"');
    pasaUnRato();
    await m.u.click(renglon());
    await m.u.keyboard(', nuez');
    expect(renglon()).toHaveValue('almendra, chocolate, nuez');
    pasaUnRato();
    await tocar(m);
    expect(renglon()).toHaveValue('almendra, chocolate, nuez');
    decir('"almendra" y "nuez"');
    // El segundo toque de un doble toque tampoco: nadie ha leído «nuez».
    await tocar(m);
    expect(renglon()).toHaveValue('almendra, chocolate, nuez');
    pasaUnRato();
    await tocar(m);
    expect(renglon()).toHaveValue('chocolate');
    expect(chips()).toEqual([]);
  });

  // @ac AC-47.11 AC-47.20
  it('«Es vegano», tampoco', async () => {
    const m = await abrir({ ...MOLE, etiquetas: ['vegano'] });
    await escribir(m, '¿Qué lleva?', 'crema, chocolate');
    await m.u.tab();
    await m.u.click(renglon());
    await m.u.keyboard(', queso');
    pasaUnRato();
    const vegano = () => within(avisos()).getByRole('button', { name: /Es vegano/ });
    fireEvent.click(vegano());
    expect(renglon()).toHaveValue('crema, chocolate, queso');
    pasaUnRato();
    fireEvent.click(vegano());
    expect(renglon()).toHaveValue('chocolate');
  });

  // Marcado por el dueño: el panel no puso ninguna palabra en el aviso.
  // @ac AC-47.11 AC-47.20
  it('«Es vegano» tampoco, cuando la marca es del dueño: antes dice por qué palabra contesta', async () => {
    const m = await abrir({ ...MOLE, descripcion: 'Con pollo', alergenos: ['huevo'], etiquetas: ['vegano'] });
    expect(avisos()).toHaveTextContent('Está marcado Huevo, pero tiene la etiqueta «Vegano».');
    await m.u.click(renglon());
    await m.u.paste('lechuga, mayonesa');
    expect(avisos()).toHaveTextContent('Está marcado Huevo, pero'); // a medio escribir no cambia
    pasaUnRato();
    const vegano = () => within(avisos()).getByRole('button', { name: /Es vegano/ });
    fireEvent.click(vegano());
    expect(renglon()).toHaveValue('lechuga, mayonesa');
    expect(avisos()).toHaveTextContent('Está marcado Huevo y dice "mayonesa", pero tiene la etiqueta «Vegano».');
    fireEvent.click(vegano()); // el segundo de un doble toque
    expect(renglon()).toHaveValue('lechuga, mayonesa');
    pasaUnRato();
    fireEvent.click(vegano());
    expect(renglon()).toHaveValue('lechuga');
    expect(chips()).toEqual([]);
  });

  // @ac AC-47.6
  it('lo que se contestó en el renglón se vuelve a preguntar si aparece en la descripción', async () => {
    const m = await abrir({ nombre: 'Mole negro', descripcion: null });
    await escribir(m, '¿Qué lleva?', 'mayonesa');
    await m.u.tab();
    pasaUnRato();
    await m.u.click(within(avisos()).getByRole('button', { name: 'No lo lleva: Huevo' }));
    expect(renglon()).toHaveValue('');
    await escribir(m, 'Descripción', 'mayonesa');
    await m.u.tab();
    expect(chips()).toEqual(['Huevo']);
    expect(avisos()).toHaveTextContent('Marcamos Huevo porque escribiste "mayonesa"');
  });

  // Calvin, 26 de diciembre de 2026 (B43): se queda escrita, y quien es alérgico al kiwi lo lee.
  // @ac AC-47.6
  it('«crema de kiwi» se queda: guardar, volver a abrir y volver a guardar no pregunta; «crema de mamey», sí', async () => {
    const m = await abrir();
    await escribir(m, '¿Qué lleva?', 'crema de kiwi, almendra');
    await m.u.tab();
    pasaUnRato();
    await m.u.click(within(avisos()).getByRole('button', { name: 'No lo lleva: Lácteos' }));
    expect(renglon()).toHaveValue('crema de kiwi, almendra');
    expect(chips()).toEqual(['Nueces y frutos secos']);
    await tocarGuardar(m);
    await cerrada();
    const contestada = { que_lleva: 'crema de kiwi, almendra', alergenos: ['frutos_secos'], no_lo_lleva: [{ alergeno: 'lacteos', trozo: 'crema de kiwi' }] };
    expect(m.sim.platillos[0]).toMatchObject(contestada);
    expect(screen.queryByRole('list', { name: 'Platillos por revisar' })).toBeNull();

    const reabrir = async () => {
      await m.u.click(screen.getByRole('button', { name: 'Editar Mole negro' }));
      await screen.findByRole('dialog');
    };
    await reabrir();
    expect(within(avisos()).queryAllByRole('listitem')).toEqual([]);
    await escribir(m, 'Precio', '99');
    await tocarGuardar(m);
    await cerrada();
    expect(mandados(m).at(-1)).toEqual({ precio: 99 });
    expect(m.sim.platillos[0]).toMatchObject(contestada);

    await reabrir();
    await escribir(m, '¿Qué lleva?', 'crema de mamey, almendra');
    await m.u.tab();
    expect(avisos()).toHaveTextContent('Marcamos Lácteos porque escribiste "crema"');
    expect(chips()).toEqual(['Nueces y frutos secos', 'Lácteos']);
  });

  // @ac AC-47.6 AC-47.11
  it('«Es vegano» con «queso vegano»: se quedan el texto y la etiqueta, se va la marca y no vuelve a pedir que escoja', async () => {
    const m = await abrir({ ...MOLE, etiquetas: ['vegano'] });
    await escribir(m, '¿Qué lleva?', 'queso vegano, chocolate');
    await tocarGuardar(m);
    expect(mandados(m)).toEqual([]);
    pasaUnRato();
    await m.u.click(within(avisos()).getByRole('button', { name: /Es vegano/ }));
    expect(renglon()).toHaveValue('queso vegano, chocolate');
    expect(chips()).toEqual([]);
    expect(within(avisos()).queryAllByRole('listitem')).toEqual([]);
    await tocarGuardar(m);
    await cerrada();
    expect(m.sim.platillos[0]).toMatchObject({ que_lleva: 'queso vegano, chocolate', alergenos: [], etiquetas: ['vegano'], no_lo_lleva: [{ alergeno: 'lacteos', trozo: 'queso vegano' }] });
    expect(screen.queryByRole('list', { name: 'Platillos por revisar' })).toBeNull();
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
    await waitFor(() => expect(screen.getByRole('switch', { name: /Disponible/ })).not.toHaveAttribute('aria-busy'));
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
    await waitFor(() => expect(screen.getByRole('switch', { name: /Disponible/ })).not.toHaveAttribute('aria-busy'));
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

  // @ac AC-47.15
  it('otro campo que no conoce dice su propio mensaje, no el del renglón', async () => {
    const m = await abrir();
    m.sim.fallar('cambiarPlatillo', rechazo({ ...NO_CONOCE, campo: 'body.descripcion', mensaje: 'No se admite.' }));
    await escribir(m, 'Descripción', 'Con pollo');
    await tocarGuardar(m);
    await waitFor(() => expect(campo('Descripción')).toHaveAccessibleDescription('No se admite.'));
    expect(renglon()).toHaveAccessibleDescription(AYUDA);
  });
});
