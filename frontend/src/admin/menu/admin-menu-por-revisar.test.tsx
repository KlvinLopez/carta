// T-4.84: la lista de lo ya publicado que nombra un alérgeno sin marcar o que se contradice (Spec 009, AC-47.9, .10, .11, .21).
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { platilloDe } from '../../mocks/servicioMenuSimulado';
import { PLATILLOS_A_LA_VISTA } from './PorRevisar';
import type { Platillo } from './tipos';
import { enCamino, laRed, montarMenu, nuncaLlego, pararElReloj, perder, quedoSinRespuesta, SIN_RED, type M } from './utilesPrueba';

let avanzar: (ms: number) => void;
beforeEach(() => {
  avanzar = pararElReloj();
});
afterEach(() => vi.restoreAllMocks());
/** Los 600 ms escritos: con la constante importada, cambiarla no se notaría. */
const pasaUnRato = () => avanzar(600);

const ESQUITES: Partial<Platillo> = { nombre: 'Esquites', descripcion: 'Con mayonesa' };
const SOPA: Partial<Platillo> = { nombre: 'Sopa', descripcion: 'Con queso panela y crema' };

async function montar(...parches: Partial<Platillo>[]) {
  const m = montarMenu({ platillos: parches.map((p, i) => platilloDe(i + 1, p)) });
  await screen.findByRole('heading', { name: /^Tacos/ });
  pasaUnRato();
  return m;
}
const lista = () => screen.queryByRole('list', { name: 'Platillos por revisar' });
const nombres = () => (lista() ? within(lista()!).getAllByRole('heading', { level: 3 }).map((h) => h.textContent) : []);
const boton = (nombre: string) => screen.getByRole('button', { name: nombre });
const cambios = (m: Awaited<ReturnType<typeof montar>>) => m.sim.llamadasDe('cambiarPlatillo').map((l) => l.argumentos);
const CIERRE =
  'Ya no quedan palabras por revisar. Tu carta no dice todo: pregunta en la cocina por los moles, las salsas y los empanizados.';

describe('T-4.84 · lo publicado que falta revisar', () => {
  // @ac AC-47.9
  it('dice cuáles y por qué, una pregunta por alérgeno, y nada cambia hasta tocar', async () => {
    const m = await montar(ESQUITES, SOPA, { nombre: 'Agua' }, { ...ESQUITES, nombre: 'De baja', activo: false });
    expect(screen.getByRole('heading', { name: 'Revisa los alérgenos de 2 platillos' })).toBeInTheDocument();
    expect(nombres()).toEqual(['Esquites', 'Sopa']);
    expect(lista()).toHaveTextContent('Dice "mayonesa" y no tiene marcado Huevo.');
    expect(lista()).toHaveTextContent('Dice "queso", "panela" y "crema" y no tiene marcado Lácteos.');
    expect(within(lista()!).getAllByRole('button', { name: /^Marcar / })).toHaveLength(2);
    expect(cambios(m)).toEqual([]);
  });

  // @ac AC-47.9
  it('«Marcar» marca ése y sólo ése; «No lo lleva» guarda la respuesta', async () => {
    const m = await montar(ESQUITES, SOPA);
    await m.u.click(boton('Marcar Huevo: Esquites'));
    await waitFor(() => expect(nombres()).toEqual(['Sopa']));
    pasaUnRato();
    await m.u.click(boton('No lo lleva: Lácteos, Sopa'));
    await waitFor(() => expect(lista()).toBeNull());
    const [[, uno], [, dos]] = cambios(m) as [[string, unknown], [string, Record<string, unknown>]];
    expect(uno).toEqual({ alergenos: ['huevo'] });
    expect(Object.keys(dos)).toEqual(['no_lo_lleva']);
  });

  // @ac AC-47.9
  it('al irse una, el toque pegado no contesta la que quedó en su lugar', async () => {
    const m = await montar(ESQUITES, SOPA);
    await m.u.click(boton('Marcar Huevo: Esquites'));
    await waitFor(() => expect(nombres()).toEqual(['Sopa']));
    avanzar(599);
    await m.u.click(boton('Marcar Lácteos: Sopa'));
    await act(() => new Promise((ok) => setTimeout(ok, 50)));
    expect(cambios(m)).toHaveLength(1);
    avanzar(600);
    await m.u.click(boton('Marcar Lácteos: Sopa'));
    await waitFor(() => expect(cambios(m)).toHaveLength(2));
  });

  // @ac AC-47.9
  it('con una respuesta en camino, la otra del mismo platillo no sale: espera y se guardan las dos', async () => {
    const m = await montar({ nombre: 'Esquites', descripcion: 'Con mayonesa y queso' });
    const real = m.sim.servicio.cambiarPlatillo;
    let soltar = () => {};
    m.sim.servicio.cambiarPlatillo = async (...a) => {
      const respuesta = await real(...a);
      await new Promise<void>((ok) => (soltar = ok));
      return respuesta;
    };
    await m.u.click(boton('Marcar Huevo: Esquites'));
    await waitFor(() => expect(cambios(m)).toHaveLength(1));
    pasaUnRato();
    await m.u.click(boton('Marcar Lácteos: Esquites'));
    await act(() => new Promise((ok) => setTimeout(ok, 50)));
    expect(cambios(m)).toHaveLength(1);
    soltar();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Marcar Huevo: Esquites' })).not.toBeInTheDocument());
    pasaUnRato();
    await m.u.click(boton('Marcar Lácteos: Esquites'));
    await waitFor(() => expect(cambios(m)).toHaveLength(2));
    soltar();
    await waitFor(() => expect(lista()).toBeNull());
    expect(m.sim.platillos[0]!.alergenos).toEqual(['huevo', 'lacteos']);
  });

  // @ac AC-47.9
  it('si el platillo ya no aparece en ninguna parte, no se escribe y se dice', async () => {
    const m = await montar(ESQUITES);
    m.sim.platillos.splice(0, 1);
    await m.u.click(boton('Marcar Huevo: Esquites'));
    expect(await within(lista()!).findByRole('alert')).toHaveTextContent('Vuelve a cargar esta página');
    expect(cambios(m)).toEqual([]);
  });

  // @ac AC-47.9
  it('con muchos enseña unos y el resto a un toque', async () => {
    const m = await montar(...Array.from({ length: 8 }, (_, i) => ({ ...ESQUITES, nombre: `Esquites ${i + 1}` })));
    expect(nombres()).toHaveLength(PLATILLOS_A_LA_VISTA);
    await m.u.click(boton('Ver 3 platillos más'));
    expect(nombres()).toHaveLength(8);
  });

  // @ac AC-47.9
  it('si no se pudo, lo dice y la pregunta se queda', async () => {
    const m = await montar(ESQUITES);
    m.sim.fallar('cambiarPlatillo', new ErrorApi(0, 'SIN_RED', 'No hay conexión.'));
    await m.u.click(boton('Marcar Huevo: Esquites'));
    expect(await within(lista()!).findByRole('alert')).toHaveTextContent('No hay conexión.');
    pasaUnRato();
    await m.u.click(boton('Marcar Huevo: Esquites'));
    await waitFor(() => expect(lista()).toBeNull());
  });

  // @ac AC-47.9
  it('si el platillo cambió en otra pantalla, la respuesta no se escribe sobre otra cosa', async () => {
    const m = await montar(ESQUITES);
    m.sim.platillos[0]!.descripcion = 'Con queso';
    await m.u.click(boton('No lo lleva: Huevo, Esquites'));
    expect(await within(lista()!).findByRole('alert')).toHaveTextContent('Este platillo cambió: míralo otra vez.');
    expect(lista()).toHaveTextContent('Dice "queso" y no tiene marcado Lácteos.');
    expect(cambios(m)).toEqual([]);
  });

  // @ac AC-47.9
  it('no borra lo que otra pantalla marcó entretanto', async () => {
    const m = await montar(ESQUITES);
    m.sim.platillos[0]!.alergenos = ['cacahuate'];
    await m.u.click(boton('Marcar Huevo: Esquites'));
    await waitFor(() => expect(cambios(m)).toHaveLength(1));
    expect(cambios(m)[0]![1]).toEqual({ alergenos: ['cacahuate', 'huevo'] });
  });
});

describe('T-4.82 · lo que se contesta sobre un platillo que ya no es el que se vio', () => {
  const NO_LO_LLEVA = [{ alergeno: 'huevo', trozo: 'Con mayonesa' }];
  const cambioEnOtra = (nombre = 'Esquites') => `${nombre}. Este platillo cambió: míralo otra vez.`;

  // @ac AC-47.9
  it('«No lo lleva» sin respuesta y, tras arrepentirse, «Marcar»: lo marca', async () => {
    const m = await montar(ESQUITES);
    const real = m.sim.servicio.cambiarPlatillo;
    m.sim.servicio.cambiarPlatillo = async (...a) => {
      m.sim.servicio.cambiarPlatillo = real;
      await real(...a);
      throw new ErrorApi(0, 'SIN_RED', 'No hay conexión.');
    };
    await m.u.click(boton('No lo lleva: Huevo, Esquites'));
    expect(await within(lista()!).findByRole('alert')).toHaveTextContent('No hay conexión.');
    pasaUnRato();
    await m.u.click(boton('Marcar Huevo: Esquites'));
    expect(await screen.findByText(CIERRE)).toBeInTheDocument();
    expect(m.sim.platillos[0]).toMatchObject({ alergenos: ['huevo'], no_lo_lleva: [] });
  });

  // @ac AC-47.9
  it.each<[que: string, toque: string, parche: Partial<Platillo>]>([
    ['«No lo lleva», y ya estaba contestado', 'No lo lleva: Huevo, Esquites', { no_lo_lleva: NO_LO_LLEVA }],
    ['«Marcar», y ya estaba marcado', 'Marcar Huevo: Esquites', { alergenos: ['huevo'] }],
  ])('%s: no hay nada que guardar ni que decir', async (_, toque, parche) => {
    const m = await montar(ESQUITES);
    Object.assign(m.sim.platillos[0]!, parche);
    await m.u.click(boton(toque));
    expect(await screen.findByText(CIERRE)).toBeInTheDocument();
    expect(cambios(m)).toEqual([]);
  });

  // @ac AC-47.9 AC-47.10
  it.each<[que: string, toque: string, parche: Partial<Platillo>]>([
    ['«No lo lleva» de algo que ya no nombra', 'No lo lleva: Huevo, Esquites', { descripcion: 'Con chile' }],
    ['«No lo lleva» de algo que otra persona marcó', 'No lo lleva: Huevo, Esquites', { alergenos: ['huevo'] }],
  ])('%s: la fila se va, el aviso no, y el cierre espera a que se lea', async (_, toque, parche) => {
    const m = await montar(ESQUITES);
    Object.assign(m.sim.platillos[0]!, parche);
    await m.u.click(boton(toque));
    expect(await screen.findByRole('alert')).toHaveTextContent(cambioEnOtra());
    expect(lista()).toBeNull();
    expect(screen.queryByText(CIERRE)).not.toBeInTheDocument();
    expect(cambios(m)).toEqual([]);
    expect(screen.getByRole('region', { name: 'Lo que no se guardó' })).toHaveFocus();
    pasaUnRato();
    await m.u.click(boton('Entendido: Esquites'));
    expect(screen.getByText(CIERRE)).toHaveFocus();
  });

  // @ac AC-47.9
  it('«Marcar» algo que ya no nombra: no se escribe a ciegas, y la pregunta se queda con lo que pasó hasta que se conteste', async () => {
    const m = await montar(ESQUITES);
    m.sim.platillos[0]!.descripcion = 'Con chile';
    await m.u.click(boton('Marcar Huevo: Esquites'));
    expect(await within(lista()!).findByRole('alert')).toHaveTextContent('Este platillo cambió: míralo otra vez.');
    expect(lista()).toHaveTextContent('No tiene marcado Huevo.');
    expect(cambios(m)).toEqual([]);
    pasaUnRato();
    await m.u.click(boton('Marcar Huevo: Esquites'));
    expect(await screen.findByText(CIERRE)).toBeInTheDocument();
    expect(m.sim.platillos[0]).toMatchObject({ alergenos: ['huevo'], descripcion: 'Con chile' });
  });

  // @ac AC-47.9
  it('«No lo lleva» de otra palabra que la que hay hoy: no se guarda, se dice y la pregunta sigue', async () => {
    const m = await montar(ESQUITES);
    m.sim.platillos[0]!.descripcion = 'Con huevo cocido';
    await m.u.click(boton('No lo lleva: Huevo, Esquites'));
    expect(await within(lista()!).findByRole('alert')).toHaveTextContent('Este platillo cambió: míralo otra vez.');
    expect(lista()).toHaveTextContent('Dice "huevo" y no tiene marcado Huevo.');
    expect(cambios(m)).toEqual([]);
  });

  // @ac AC-47.9
  it('contestar otro no borra un aviso sin leer', async () => {
    const m = await montar(ESQUITES, SOPA);
    m.sim.platillos[0]!.descripcion = 'Con chile';
    await m.u.click(boton('No lo lleva: Huevo, Esquites'));
    expect(await screen.findByRole('alert')).toHaveTextContent(cambioEnOtra());
    expect(nombres()).toEqual(['Sopa']);
    pasaUnRato();
    await m.u.click(boton('Marcar Lácteos: Sopa'));
    await waitFor(() => expect(lista()).toBeNull());
    expect(screen.getByRole('alert')).toHaveTextContent(cambioEnOtra());
    expect(screen.queryByText(CIERRE)).not.toBeInTheDocument();
  });

  // @ac AC-47.9
  it('un aviso que estaba en su fila se va con ella', async () => {
    const m = await montar(ESQUITES);
    m.sim.fallar('cambiarPlatillo', new ErrorApi(0, 'SIN_RED', 'No hay conexión.'));
    await m.u.click(boton('Marcar Huevo: Esquites'));
    await within(lista()!).findByRole('alert');
    await m.u.click(boton('Editar Esquites'));
    const hoja = await screen.findByRole('dialog');
    const guardar = () => m.u.click(within(hoja).getByRole('button', { name: 'Guardar cambios' }));
    pasaUnRato();
    await m.u.type(within(hoja).getByRole('textbox', { name: 'Alérgenos' }), 'Huevo{Enter}');
    pasaUnRato();
    await guardar();
    expect(await screen.findByText(CIERRE)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // @ac AC-47.11
  it('si ahora se contradice con una etiqueta que no se enseñó, «Marcar» no marca: hay que escoger', async () => {
    const m = await montar(ESQUITES);
    m.sim.platillos[0]!.etiquetas = ['vegano'];
    await m.u.click(boton('Marcar Huevo: Esquites'));
    expect(await within(lista()!).findByRole('alert')).toHaveTextContent('Este platillo cambió: míralo otra vez.');
    expect(cambios(m)).toEqual([]);
  });
});

describe('T-4.82 · lo que se contesta y el servidor no responde', () => {
  type M = Awaited<ReturnType<typeof montar>>;
  const TARDO = 'Carta tardó demasiado en responder. Inténtalo de nuevo.';
  const NO_SE_SABE = `${TARDO} No sabemos si se guardó. Contesta otra vez para asegurarte.`;
  const MARCAR = 'Marcar Huevo: Esquites';
  const NO_LO_LLEVA = 'No lo lleva: Huevo, Esquites';
  const MARCADO: Partial<Platillo> = { alergenos: ['huevo'], no_lo_lleva: [] };
  const CONTESTADO: Partial<Platillo> = { alergenos: [], no_lo_lleva: [{ alergeno: 'huevo', trozo: 'Con mayonesa' }] };

  type Cuelga = 'la lectura' | 'el guardado, que no quedó' | 'el guardado, que sí quedó';
  /** La próxima petición se queda colgada: ni contesta ni falla. */
  function colgar(m: M, que: Cuelga) {
    const metodo = que === 'la lectura' ? 'listarPlatillos' : 'cambiarPlatillo';
    const real = m.sim.servicio[metodo] as (...a: unknown[]) => Promise<unknown>;
    const visto: { senal?: AbortSignal } = {};
    const colgada = async (...a: unknown[]) => {
      Object.assign(m.sim.servicio, { [metodo]: real });
      visto.senal = a[2] as AbortSignal | undefined;
      if (que === 'el guardado, que sí quedó') await real(...a);
      return new Promise(() => {});
    };
    Object.assign(m.sim.servicio, { [metodo]: colgada });
    return visto;
  }
  /** Toca y deja pasar el plazo. Los 15 s escritos: con la constante importada, cambiarla no se notaría. */
  async function tocarYEsperar(toque: string) {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
    try {
      fireEvent.click(boton(toque));
      await act(() => vi.advanceTimersByTimeAsync(14_000));
      expect(boton(toque)).toBeDisabled();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(1_100));
    } finally {
      vi.useRealTimers();
    }
    pasaUnRato();
  }

  // @ac AC-47.9
  it.each<[cuelga: Cuelga, toque: string, dice: string, queda: Partial<Platillo>, guardados: number]>([
    ['la lectura', MARCAR, TARDO, MARCADO, 1],
    ['la lectura', NO_LO_LLEVA, TARDO, CONTESTADO, 1],
    ['el guardado, que no quedó', MARCAR, NO_SE_SABE, MARCADO, 1],
    ['el guardado, que no quedó', NO_LO_LLEVA, NO_SE_SABE, CONTESTADO, 1],
    // Si quedó, el segundo toque lo ve al leer y no escribe.
    ['el guardado, que sí quedó', MARCAR, NO_SE_SABE, MARCADO, 1],
    ['el guardado, que sí quedó', NO_LO_LLEVA, NO_SE_SABE, CONTESTADO, 1],
  ])('se cuelga %s (%s): a los 15 s dice lo que sabe, y tocar otra vez sirve', async (cuelga, toque, dice, queda, guardados) => {
    const m = await montar(ESQUITES);
    const visto = colgar(m, cuelga);
    await tocarYEsperar(toque);
    expect(within(lista()!).getByRole('alert').textContent).toBe(dice);
    if (cuelga !== 'la lectura') expect(visto.senal?.aborted).toBe(true);
    await m.u.click(boton(toque));
    expect(await screen.findByText(CIERRE)).toBeInTheDocument();
    expect(m.sim.platillos[0]).toMatchObject(queda);
    expect(cambios(m)).toHaveLength(guardados);
  });

  // @ac AC-47.9 AC-47.11
  it.each<[toque: string, queda: Partial<Platillo>]>([
    ['Lleva huevo: Esquites', { alergenos: ['huevo'], etiquetas: [] }],
    ['Es vegano: Esquites', { alergenos: [], etiquetas: ['vegano'] }],
  ])('también al escoger «%s»', async (toque, queda) => {
    const m = await montar({ ...ESQUITES, alergenos: ['huevo'], etiquetas: ['vegano'] });
    colgar(m, 'el guardado, que sí quedó');
    await tocarYEsperar(toque);
    expect(within(lista()!).getByRole('alert').textContent).toBe(NO_SE_SABE);
    await m.u.click(boton(toque));
    expect(await screen.findByText(CIERRE)).toBeInTheDocument();
    expect(m.sim.platillos[0]).toMatchObject(queda);
    expect(cambios(m)).toHaveLength(1);
  });

  // @ac AC-47.9
  it('un no del servidor se dice tal cual: ahí sí se sabe', async () => {
    const m = await montar(ESQUITES);
    m.sim.fallar('cambiarPlatillo', new ErrorApi(422, 'VALIDACION', 'Eso no se puede guardar.'));
    await m.u.click(boton(MARCAR));
    expect((await within(lista()!).findByRole('alert')).textContent).toBe('Eso no se puede guardar.');
  });

  // @ac AC-47.9 AC-47.21
  it.each([MARCAR, NO_LO_LLEVA])('«%s» que sí quedó y ya se ve en la lista: no se dice que no se guardó', async (toque) => {
    const m = await montar(ESQUITES);
    colgar(m, 'el guardado, que sí quedó');
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
    try {
      fireEvent.click(boton(toque));
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      fireEvent.click(screen.getByRole('switch', { name: /Disponible/ })); // su respuesta trae ya lo contestado
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(lista()).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(14_000));
    } finally {
      vi.useRealTimers();
    }
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText(CIERRE)).toBeInTheDocument();
  });

  // @ac AC-47.9 AC-47.5
  it.each<Cuelga>(['la lectura', 'el guardado, que no quedó', 'el guardado, que sí quedó'])(
    'se cuelga %s al marcar: después se guarda otro alérgeno desde la hoja, y el marcado sigue',
    async (cuelga) => {
      const m = await montar(ESQUITES);
      colgar(m, cuelga);
      await tocarYEsperar(MARCAR);
      await m.u.click(boton('Editar Esquites'));
      const hoja = await screen.findByRole('dialog');
      const guardar = async () => {
        pasaUnRato();
        await m.u.click(within(hoja).getByRole('button', { name: 'Guardar cambios' }));
      };
      expect(within(hoja).queryByRole('button', { name: /Quitar.*Huevo/i })).not.toBeInTheDocument(); // enseña la lista vieja
      pasaUnRato();
      await m.u.type(within(hoja).getByRole('textbox', { name: 'Alérgenos' }), 'Cacahuate{Enter}');
      await guardar();
      if (screen.queryByRole('dialog')) await guardar(); // la hoja marcó Huevo por el texto y pide otro toque
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect([...m.sim.platillos[0]!.alergenos].sort()).toEqual(['cacahuate', 'huevo']);
    },
  );
});

describe('T-4.125 · la respuesta contraria, después de una que quizá quedó', () => {
  const VEGANO: Partial<Platillo> = { ...ESQUITES, alergenos: ['huevo'], etiquetas: ['vegano'] };
  /** La marca la puso el dueño: el texto no la nombra. */
  const SIN_NOMBRARLO: Partial<Platillo> = { ...VEGANO, descripcion: 'Con chile' };
  const EN_EL_RENGLON: Partial<Platillo> = { nombre: 'Esquites', que_lleva: 'mayonesa, chile' };
  const [MARCAR, NO, LLEVA, VEGANOS] = ['Marcar Huevo: Esquites', 'No lo lleva: Huevo, Esquites', 'Lleva huevo: Esquites', 'Es vegano: Esquites'];

  /** Contesta `uno` sin que llegue la respuesta y después `dos`. `tarde`: el primero entra justo antes que el segundo. */
  async function contestar(p: Partial<Platillo>, cuando: 'antes' | 'tarde', uno: string, dos: string, entretanto?: (p: Platillo) => void) {
    const m = await montar(p);
    perder(m, cuando);
    await m.u.click(screen.getAllByRole('button', { name: uno })[0]!); // con dos preguntas, «Es vegano» sale en las dos
    await within(lista()!).findByRole('alert');
    entretanto?.(m.sim.platillos[0]!);
    pasaUnRato();
    await m.u.click(boton(dos));
    if (!entretanto) await waitFor(() => expect(screen.queryByRole('button', { name: dos })).not.toBeInTheDocument());
    return m;
  }

  // @ac AC-47.11 AC-47.9
  it.each<[que: string, p: Partial<Platillo>, cuando: 'antes' | 'tarde', no: string, si: string]>([
    ['el «no» entra tarde', ESQUITES, 'tarde', NO, MARCAR],
    ['el «no» sí había quedado', ESQUITES, 'antes', NO, MARCAR],
    ['el «no» entra tarde y quita la palabra', EN_EL_RENGLON, 'tarde', NO, MARCAR],
    ['el «no» había quedado y quitó la palabra', EN_EL_RENGLON, 'antes', NO, MARCAR],
    ['«Es vegano» entra tarde', VEGANO, 'tarde', VEGANOS, LLEVA],
    ['«Es vegano» sí había quedado', VEGANO, 'antes', VEGANOS, LLEVA],
    ['«Es vegano» entra tarde y el texto no lo nombra', SIN_NOMBRARLO, 'tarde', VEGANOS, LLEVA],
    ['«Es vegano» había quedado y el texto no lo nombra', SIN_NOMBRARLO, 'antes', VEGANOS, LLEVA],
  ])('contestar que sí lo lleva lo deja marcado: %s', async (_, p, cuando, no, si) => {
    const m = await contestar(p, cuando, no, si);
    await waitFor(() => expect(m.sim.platillos[0]!.alergenos).toEqual(['huevo']));
    expect(m.sim.platillos[0]).toMatchObject({ etiquetas: [], no_lo_lleva: [] });
    expect(await screen.findByText(CIERRE)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(within(screen.getByRole('button', { name: 'Editar Esquites' }).closest('li')!).getByText('Huevo')).toBeInTheDocument();
  });

  // @ac AC-47.11
  it.each([
    ['«Lleva huevo»', LLEVA, { alergenos: ['huevo'], etiquetas: [] }],
    ['«Es vegano»', VEGANOS, { alergenos: [], etiquetas: ['vegano'] }],
  ])('repetir %s cuando sí había quedado: no escribe ni dice que lo cambió otra pantalla', async (_, boton_, queda) => {
    const m = await contestar(SIN_NOMBRARLO, 'antes', boton_, boton_);
    expect(await screen.findByText(CIERRE)).toBeInTheDocument();
    expect(cambios(m)).toHaveLength(1);
    expect(m.sim.platillos[0]).toMatchObject(queda);
  });

  // @ac AC-47.6
  it('la palabra que el «no» iba a quitar tarde se queda, como se veía al contestar que sí', async () => {
    const m = await contestar(EN_EL_RENGLON, 'tarde', NO, MARCAR);
    await waitFor(() => expect(m.sim.platillos[0]!.alergenos).toEqual(['huevo']));
    expect(m.sim.platillos[0]!.que_lleva).toBe('mayonesa, chile');
  });

  // @ac AC-47.9
  it('si además lo cambió otra persona, «Lleva huevo» no escribe encima', async () => {
    const m = await contestar(SIN_NOMBRARLO, 'antes', VEGANOS, LLEVA, (p) => void (p.alergenos = ['gluten']));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Este platillo cambió: míralo otra vez.'));
    expect(m.sim.platillos[0]).toMatchObject({ alergenos: ['gluten'], etiquetas: ['vegano'] });
    expect(boton(LLEVA)).toBeInTheDocument(); // sigue sin constar que lo lleva
  });

  // @ac AC-47.6
  it.each<[que: string, p: Partial<Platillo>, cuando: 'antes' | 'tarde', si: string, no: string]>([
    ['«Marcar» sí había quedado', ESQUITES, 'antes', MARCAR, NO],
    ['«Marcar» entra tarde', ESQUITES, 'tarde', MARCAR, NO],
    ['«Lleva huevo» sí había quedado', VEGANO, 'antes', LLEVA, VEGANOS],
  ])('contestar que no, después de un «sí» que quedó, no quita la marca y dice dónde se quita: %s', async (_, p, cuando, si, no) => {
    const m = await contestar(p, cuando, si, no);
    const aviso = await screen.findByRole('alert');
    expect(aviso).toHaveTextContent(
      si === LLEVA
        ? 'Huevo ya quedó marcado y se quitó «Vegano». Si no lo lleva, toca el platillo y corrígelo.'
        : 'Huevo ya quedó marcado. Si no lo lleva, toca el platillo y quítalo.',
    );
    // Al marcarse, la pregunta se fue: el mensaje se queda hasta «Entendido».
    expect(screen.queryByRole('button', { name: no })).not.toBeInTheDocument();
    expect(within(aviso).getByRole('button', { name: 'Entendido: Esquites' })).toBeInTheDocument();
    expect(m.sim.platillos[0]!.alergenos).toEqual(['huevo']);
    expect(within(screen.getByRole('button', { name: 'Editar Esquites' }).closest('li')!).getByText('Huevo')).toBeInTheDocument();
  });

  /** Lo que dice el mensaje, al pie de la letra: tocar el platillo, quitar la marca y guardar. El texto sigue nombrando el huevo. */
  // @ac AC-47.6
  it('lo que dice el mensaje funciona: al guardar no se vuelve a marcar', async () => {
    const m = await contestar(ESQUITES, 'antes', MARCAR, NO);
    await screen.findByRole('alert');
    await m.u.click(screen.getByRole('button', { name: 'Editar Esquites' }));
    const hoja = await screen.findByRole('dialog');
    await m.u.click(within(hoja).getByRole('button', { name: /Huevo/ }));
    pasaUnRato();
    await m.u.click(within(hoja).getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(m.sim.platillos[0]).toMatchObject({ alergenos: [], descripcion: ESQUITES.descripcion });
    expect(screen.queryByRole('button', { name: NO })).not.toBeInTheDocument();
  });

  describe('la lista de alérgenos viaja entera: la respuesta a uno no se lleva la marca del otro', () => {
    const DOS: Partial<Platillo> = { ...ESQUITES, descripcion: 'Con mayonesa y queso' };
    const DOS_VEGANO: Partial<Platillo> = { ...DOS, alergenos: ['huevo', 'lacteos'], etiquetas: ['vegano'] };
    const con = (que: string, a: string) => `${que}: ${a}`;
    const marcas = (m: M) => [...m.sim.platillos[0]!.alergenos].sort();

    // @ac AC-47.11
    it.each<[que: string, p: Partial<Platillo>, uno: string, dos: string, quedan: string[]]>([
      ['«Marcar» Lácteos después de «Marcar» Huevo', DOS, MARCAR, con('Marcar Lácteos', 'Esquites'), ['huevo', 'lacteos']],
      ['«Marcar» Huevo después de «Marcar» Lácteos', DOS, con('Marcar Lácteos', 'Esquites'), MARCAR, ['huevo', 'lacteos']],
      ['«Marcar» Lácteos después de «No lo lleva» Huevo', DOS, NO, con('Marcar Lácteos', 'Esquites'), ['lacteos']],
      ['«No lo lleva» Lácteos después de «Marcar» Huevo', DOS, MARCAR, 'No lo lleva: Lácteos, Esquites', ['huevo']],
      ['«Lleva» lácteos después de «Es vegano» por el huevo', DOS_VEGANO, VEGANOS, 'Lleva lácteos: Esquites', ['lacteos']],
    ])('%s, y el primero entra tarde', async (_, p, uno, dos, quedan) => {
      const m = await contestar(p, 'tarde', uno, dos);
      await waitFor(() => expect(marcas(m)).toEqual(quedan));
      expect(screen.queryByRole('button', { name: dos })).not.toBeInTheDocument();
    });

    // @ac AC-47.11
    it('un «no» que quita la marca de Gluten no se lleva la de Huevo que venía en camino', async () => {
      const m = await montar({ ...DOS, descripcion: 'Con mayonesa', alergenos: ['gluten'], etiquetas: ['sin_gluten'] });
      perder(m, 'tarde');
      await m.u.click(boton(MARCAR));
      await within(lista()!).findByRole('alert');
      pasaUnRato();
      await m.u.click(boton('No lleva gluten: Esquites'));
      await waitFor(() => expect(marcas(m)).toEqual(['huevo']));
    });
  });

  // @ac AC-47.11
  it('una duda que ya se resolvió se olvida: otro «Lleva huevo», media hora después, manda sólo lo suyo', async () => {
    const m = await montar(VEGANO);
    perder(m, 'antes');
    await m.u.click(boton(VEGANOS));
    await within(lista()!).findByRole('alert');
    pasaUnRato();
    await m.u.click(boton(VEGANOS)); // la lectura dice que sí había quedado
    await screen.findByText(CIERRE);
    // Otra pantalla lo marca otra vez, y ésta se entera por la respuesta de «Disponible».
    Object.assign(m.sim.platillos[0]!, { alergenos: ['huevo'] });
    pasaUnRato();
    await m.u.click(screen.getByRole('switch', { name: 'Disponible: Esquites' }));
    await screen.findByRole('button', { name: LLEVA });
    pasaUnRato();
    await m.u.click(boton(LLEVA));
    await waitFor(() => expect(m.sim.platillos[0]!.etiquetas).toEqual([]));
    expect(cambios(m).at(-1)![1]).toEqual({ etiquetas: [], no_lo_lleva: [] }); // con la duda puesta irían también las marcas
  });

  // @ac AC-47.11
  it('«Es vegano» después de un «Lleva huevo» que entra tarde: se queda la etiqueta', async () => {
    const m = await contestar(VEGANO, 'tarde', LLEVA, VEGANOS);
    await waitFor(() => expect(m.sim.platillos[0]).toMatchObject({ alergenos: [], etiquetas: ['vegano'] }));
  });

  // @ac AC-47.11
  it('«Lleva huevo» cuando otra pantalla quitó la marca y la palabra: no se marca, y se dice', async () => {
    const m = await montar(VEGANO);
    Object.assign(m.sim.platillos[0]!, { alergenos: [], descripcion: 'Con chile' });
    await m.u.click(boton(LLEVA));
    expect(await screen.findByRole('alert')).toHaveTextContent('Este platillo cambió: míralo otra vez.');
    expect(cambios(m)).toEqual([]);
    expect(m.sim.platillos[0]).toMatchObject({ alergenos: [], etiquetas: ['vegano'] });
  });
});

describe('T-4.84 · al terminar', () => {
  // @ac AC-47.10
  it('queda el aviso de lo que la carta no dice', async () => {
    const m = await montar(ESQUITES);
    await m.u.click(boton('No lo lleva: Huevo, Esquites'));
    expect(await screen.findByText(CIERRE)).toHaveFocus();
  });

  // @ac AC-47.10
  it('quien nunca tuvo pendientes no lo ve', async () => {
    await montar({ nombre: 'Agua' });
    expect(screen.queryByText(CIERRE)).not.toBeInTheDocument();
    expect(lista()).toBeNull();
  });
});

describe('T-4.84 · lo que se contradice, en la lista', () => {
  // @ac AC-47.11
  it('«Marcar» en uno vegano no marca: pide escoger', async () => {
    const m = await montar({ ...ESQUITES, etiquetas: ['vegano'] });
    await m.u.click(boton('Marcar Huevo: Esquites'));
    expect(cambios(m)).toEqual([]);
    expect(lista()).toHaveTextContent('Dice "mayonesa", pero tiene la etiqueta «Vegano». ¿Qué es cierto?');
    // Un doble toque en «Marcar» cae donde ahora está «Lleva huevo».
    await m.u.click(boton('Lleva huevo: Esquites'));
    expect(cambios(m)).toEqual([]);
    pasaUnRato();
    await m.u.click(boton('Lleva huevo: Esquites'));
    await waitFor(() => expect(cambios(m)).toHaveLength(1));
    expect(cambios(m)[0]![1]).toEqual({ alergenos: ['huevo'], etiquetas: [] });
  });

  // @ac AC-47.11
  it('lo publicado que ya se contradice también sale', async () => {
    const m = await montar({ nombre: 'Tlayuda', alergenos: ['lacteos'], etiquetas: ['vegano'] });
    expect(lista()).toHaveTextContent('Está marcado Lácteos, pero tiene la etiqueta «Vegano». ¿Qué es cierto?');
    await m.u.click(boton('Es vegano: Tlayuda'));
    await waitFor(() => expect(cambios(m)).toHaveLength(1));
    expect(cambios(m)[0]![1]).toEqual({ alergenos: [] });
  });
});

describe('T-4.84 · marcar agotado no se detiene por nada de esto', () => {
  // @ac AC-47.21
  it('un platillo por revisar y que se contradice se marca agotado de un toque', async () => {
    const m = await montar({ ...ESQUITES, etiquetas: ['vegano'], alergenos: ['lacteos'] });
    await m.u.click(screen.getByRole('switch', { name: /Disponible.*Esquites|Esquites.*Disponible/ }));
    await waitFor(() => expect(cambios(m)).toHaveLength(1));
    expect(cambios(m)[0]![1]).toEqual({ disponible: false });
  });

  // @ac AC-47.21
  it('marcar uno no vuelve a leer los textos de los demás', async () => {
    const m = await montar(ESQUITES, { nombre: 'Tetelas', descripcion: 'Con quesillo' });
    let leidas = 0;
    const real = String.prototype.normalize;
    vi.spyOn(String.prototype, 'normalize').mockImplementation(function (this: string, forma?: string) {
      if (String(this) === 'quesillo') leidas += 1;
      return real.call(this, forma);
    });
    await m.u.click(screen.getByRole('switch', { name: /Disponible.*Esquites|Esquites.*Disponible/ }));
    await waitFor(() => expect(cambios(m)).toHaveLength(1));
    expect(leidas).toBe(0);
    expect(nombres()).toEqual(['Esquites', 'Tetelas']);
  });

  // @ac AC-47.21
  it('con una respuesta en camino también, y ninguna de las dos pisa a la otra', async () => {
    const m = await montar(ESQUITES);
    const real = m.sim.servicio.cambiarPlatillo;
    const sueltas: (() => void)[] = [];
    m.sim.servicio.cambiarPlatillo = async (id, datos, signal) => {
      const respuesta = await real(id, datos, signal);
      await new Promise<void>((ok) => sueltas.push(ok));
      return respuesta;
    };
    await m.u.click(screen.getByRole('switch', { name: /Disponible.*Esquites|Esquites.*Disponible/ }));
    expect(sueltas).toHaveLength(1);
    // La respuesta espera a que termine lo del agotado: lo dice, y no se pierde.
    await m.u.click(boton('Marcar Huevo: Esquites'));
    expect(await within(lista()!).findByRole('alert')).toHaveTextContent('No se guardó: se estaba guardando otro cambio. Contesta otra vez.');
    sueltas.shift()!();
    await waitFor(() => expect(screen.getByRole('switch', { name: /Disponible/ })).not.toHaveAttribute('aria-busy'));
    pasaUnRato();
    await m.u.click(boton('Marcar Huevo: Esquites'));
    await waitFor(() => expect(sueltas).toHaveLength(1));
    // Al revés: con la respuesta del alérgeno en camino, «Disponible» sale de inmediato.
    await m.u.click(screen.getByRole('switch', { name: /Disponible/ }));
    await waitFor(() => expect(sueltas).toHaveLength(2));
    sueltas.shift()!();
    await waitFor(() => expect(lista()).toBeNull());
    sueltas.shift()!();
    await waitFor(() => expect(screen.getByRole('switch', { name: /Disponible/ })).not.toHaveAttribute('aria-busy'));
    expect(screen.getByRole('switch', { name: /Disponible/ })).toBeChecked();
    expect(lista()).toBeNull();
  });

  // @ac AC-47.21
  it('la respuesta de «Disponible» que salió antes no regresa la marca que se acaba de poner', async () => {
    const m = await montar(ESQUITES);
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
    await m.u.click(boton('Marcar Huevo: Esquites'));
    await m.u.click(screen.getByRole('switch', { name: /Disponible/ }));
    await waitFor(() => expect(cambios(m)).toHaveLength(1));
    soltar.relectura!();
    await waitFor(() => expect(lista()).toBeNull());
    soltar.disponible!();
    await waitFor(() => expect(screen.getByRole('switch', { name: /Disponible/ })).not.toHaveAttribute('aria-busy'));
    expect(lista()).toBeNull();
    expect(screen.getByRole('switch', { name: /Disponible/ })).not.toBeChecked();
  });

  // @ac AC-47.21
  it('ni la respuesta del alérgeno que salió antes regresa el agotado que se acaba de marcar', async () => {
    const m = await montar(ESQUITES);
    const { cambiarPlatillo } = m.sim.servicio;
    let soltar = () => {};
    m.sim.servicio.cambiarPlatillo = async (id, datos, signal) => {
      const respuesta = await cambiarPlatillo(id, datos, signal);
      if (!('disponible' in datos)) await new Promise<void>((ok) => (soltar = ok));
      return respuesta;
    };
    await m.u.click(boton('Marcar Huevo: Esquites'));
    await waitFor(() => expect(cambios(m)).toHaveLength(1));
    const disponible = () => screen.getByRole('switch', { name: /Disponible/ });
    await m.u.click(disponible());
    await waitFor(() => expect(cambios(m)).toHaveLength(2));
    await waitFor(() => expect(disponible()).not.toHaveAttribute('aria-busy'));
    expect(disponible()).not.toBeChecked();
    soltar();
    await waitFor(() => expect(lista()).toBeNull());
    expect(disponible()).not.toBeChecked();
  });

  // @ac AC-47.21
  it('buscando un platillo la lista no estorba, y al borrar la búsqueda vuelve', async () => {
    const m = await montar(ESQUITES, SOPA);
    const busqueda = screen.getByRole('searchbox');
    await m.u.type(busqueda, 'sopa');
    expect(lista()).toBeNull();
    await m.u.clear(busqueda);
    expect(nombres()).toEqual(['Esquites', 'Sopa']);
  });
});

describe('T-4.82 · si el servidor vuelve a una versión que no conoce «No lo lleva», con la lista abierta', () => {
  const FRASE = 'Por ahora no podemos guardar esa respuesta: la pregunta se queda aquí. Inténtalo más tarde.';
  /** Deja de mandar las respuestas y «¿Qué lleva?», y rechaza las claves que no conoce. */
  function marchaAtras(m: Awaited<ReturnType<typeof montar>>) {
    for (const p of m.sim.platillos) {
      delete p.no_lo_lleva;
      delete p.que_lleva;
    }
    const real = m.sim.servicio.cambiarPlatillo.bind(m.sim.servicio);
    m.sim.servicio.cambiarPlatillo = async (id, c) => {
      const ajenas = Object.keys(c).filter((k) => ['no_lo_lleva', 'que_lleva'].includes(k));
      if (ajenas.length > 0) {
        const errores = ajenas.map((k) => ({ campo: `body.${k}`, mensaje: 'x', tipo: 'extra_forbidden' }));
        throw new ErrorApi(422, 'PAYLOAD_INVALIDO', 'Revisa los datos.', { errores });
      }
      return real(id, c);
    };
  }

  // @ac AC-47.9
  it('«Marcar» se guarda, y lo demás sigue por revisar', async () => {
    const m = await montar(ESQUITES, SOPA);
    marchaAtras(m);
    await m.u.click(boton('Marcar Huevo: Esquites'));
    await waitFor(() => expect(nombres()).toEqual(['Sopa']));
    expect(m.sim.platillos[0]!.alergenos).toEqual(['huevo']);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // @ac AC-47.9
  it('y si al mismo platillo le queda otra palabra, también sigue', async () => {
    const m = await montar({ nombre: 'Esquites', descripcion: 'Con mayonesa y queso' });
    marchaAtras(m);
    await m.u.click(boton('Marcar Huevo: Esquites'));
    await waitFor(() => expect(m.sim.platillos[0]!.alergenos).toEqual(['huevo']));
    expect(await screen.findByRole('button', { name: 'Marcar Lácteos: Esquites' })).toBeInTheDocument();
    expect(screen.queryByText(CIERRE)).not.toBeInTheDocument();
  });

  // @ac AC-47.9
  it('«Marcar» también cuando se llevaría una respuesta de antes', async () => {
    const m = await montar({ ...ESQUITES, no_lo_lleva: [{ alergeno: 'lacteos', trozo: 'crema' }] });
    marchaAtras(m);
    await m.u.click(boton('Marcar Huevo: Esquites'));
    expect(await screen.findByText(CIERRE)).toBeInTheDocument();
    expect(m.sim.platillos[0]!.alergenos).toEqual(['huevo']);
  });

  // @ac AC-47.9 AC-47.10
  it('«No lo lleva» no se puede guardar: se dice y la fila se queda', async () => {
    const m = await montar(ESQUITES);
    marchaAtras(m);
    await m.u.click(boton('No lo lleva: Huevo, Esquites'));
    expect(await within(lista()!).findByRole('alert')).toHaveTextContent(FRASE);
    expect(nombres()).toEqual(['Esquites']);
    expect(cambios(m)).toEqual([]);
  });

  // @ac AC-47.11
  it('«Es vegano» tampoco, y la marca sigue: sin la respuesta quedaría sin marcar y sin decirlo', async () => {
    const m = await montar({ ...ESQUITES, alergenos: ['huevo'], etiquetas: ['vegano'] });
    marchaAtras(m);
    await m.u.click(boton('Es vegano: Esquites'));
    expect(await within(lista()!).findByRole('alert')).toHaveTextContent(FRASE);
    expect(m.sim.platillos[0]!.alergenos).toEqual(['huevo']);
  });

  // @ac AC-47.10
  it('tocar «Disponible» no dice que ya no queda nada', async () => {
    const m = await montar(ESQUITES);
    marchaAtras(m);
    await m.u.click(screen.getByRole('switch', { name: 'Disponible: Esquites' }));
    await waitFor(() => expect(m.sim.platillos[0]!.disponible).toBe(false));
    expect(screen.queryByText(CIERRE)).not.toBeInTheDocument();
    expect(nombres()).toEqual(['Esquites']);
  });

  // @ac AC-47.10
  it('ni volver a leer la categoría cuando no se pudo reordenar', async () => {
    const m = await montar(ESQUITES, { nombre: 'Agua' });
    marchaAtras(m);
    m.sim.fallar('reordenarPlatillos', new ErrorApi(503, 'X', 'Inténtalo de nuevo.'));
    screen.getByRole('button', { name: 'Reordenar Esquites' }).focus();
    await m.u.keyboard('{ArrowDown}');
    expect(await screen.findByText('Inténtalo de nuevo.')).toBeInTheDocument();
    expect(screen.queryByText(CIERRE)).not.toBeInTheDocument();
    expect(nombres()).toEqual(['Esquites']);
  });
});

describe('T-4.125 · un «sí lo lleva» que no quedó no se pierde', () => {
  const VEGANO: Partial<Platillo> = { nombre: 'Esquites', descripcion: 'Con chile', alergenos: ['huevo'], etiquetas: ['vegano'] };
  const [LLEVA, VEGANOS] = ['Lleva huevo: Esquites', 'Es vegano: Esquites'];
  const disponible = (nombre = 'Esquites') => screen.getByRole('switch', { name: `Disponible: ${nombre}` });
  const esquites = (m: M) => m.sim.platillos[0]!;
  /** «Es vegano» entra sin que llegue la respuesta, y «Lleva huevo» no llega nunca. */
  async function seArrepiente(m: M) {
    laRed(m, 'cambiarPlatillo', quedoSinRespuesta, nuncaLlego);
    await m.u.click(boton(VEGANOS));
    await within(lista()!).findByRole('alert');
    pasaUnRato();
    await m.u.click(boton(LLEVA));
    await waitFor(() => expect(cambios(m)).toHaveLength(1)); // el segundo no entró
    await waitFor(() => expect(boton(LLEVA)).toBeEnabled());
    pasaUnRato();
  }

  // @ac AC-47.9 AC-47.6
  it('la respuesta de «Disponible» lo trae sin la marca: la pregunta y lo que pasó siguen a la vista, y contestar otra vez lo marca', async () => {
    const m = await montar(VEGANO);
    await seArrepiente(m);
    await m.u.click(disponible());
    await waitFor(() => expect(esquites(m).disponible).toBe(false));
    await waitFor(() => expect(disponible()).not.toHaveAttribute('aria-busy'));
    expect(esquites(m)).toMatchObject({ alergenos: [], etiquetas: ['vegano'] });
    expect(screen.queryByText(CIERRE)).not.toBeInTheDocument();
    expect(within(lista()!).getByRole('alert')).toHaveTextContent('No sabemos si se guardó.');
    expect(lista()).toHaveTextContent('Tiene la etiqueta «Vegano» y no tiene marcado Huevo. ¿Qué es cierto?');
    pasaUnRato();
    await m.u.click(boton(LLEVA));
    expect(await screen.findByText(CIERRE)).toBeInTheDocument();
    expect(esquites(m)).toMatchObject({ alergenos: ['huevo'], etiquetas: [] });
  });

  // @ac AC-47.9 AC-47.6
  it('si ni siquiera se pudo leer, tampoco', async () => {
    const m = await montar(VEGANO);
    laRed(m, 'cambiarPlatillo', quedoSinRespuesta);
    await m.u.click(boton(VEGANOS));
    await within(lista()!).findByRole('alert');
    pasaUnRato();
    m.sim.errores.listarPlatillos = SIN_RED();
    await m.u.click(boton(LLEVA));
    await waitFor(() => expect(within(lista()!).getByRole('alert')).toHaveTextContent('No pudimos conectar.'));
    delete m.sim.errores.listarPlatillos;
    pasaUnRato();
    await m.u.click(disponible());
    await waitFor(() => expect(disponible()).not.toHaveAttribute('aria-busy'));
    expect(esquites(m)).toMatchObject({ disponible: false, alergenos: [] });
    expect(boton(LLEVA)).toBeInTheDocument();
    expect(within(lista()!).getByRole('alert')).toHaveTextContent('No pudimos conectar.');
  });

  // @ac AC-47.9 AC-47.11
  it('contestar otro alérgeno del mismo platillo tampoco la quita', async () => {
    const m = await montar({ ...VEGANO, descripcion: 'Con cacahuate' });
    await seArrepiente(m);
    await m.u.click(boton('Marcar Cacahuate: Esquites'));
    // Con «Vegano» puesto, el cacahuate no choca: se guarda solo, con el huevo, que quizá venía en camino.
    await waitFor(() => expect([...esquites(m).alergenos].sort()).toEqual(['cacahuate', 'huevo']));
    await waitFor(() => expect(boton(LLEVA)).toBeEnabled());
    expect(esquites(m).etiquetas).toEqual(['vegano']); // falta esto para que «Lleva huevo» conste
    expect(within(lista()!).getByRole('alert')).toBeInTheDocument();
    pasaUnRato();
    await m.u.click(boton(LLEVA));
    expect(await screen.findByText(CIERRE)).toBeInTheDocument();
    expect([...esquites(m).alergenos].sort()).toEqual(['cacahuate', 'huevo']);
  });

  // @ac AC-47.9 AC-47.11
  it('contestar otra cosa sí: «Es vegano» la quita, y queda como se contestó', async () => {
    const m = await montar(VEGANO);
    await seArrepiente(m);
    await m.u.click(disponible());
    await waitFor(() => expect(disponible()).not.toHaveAttribute('aria-busy'));
    pasaUnRato();
    await m.u.click(boton(VEGANOS));
    expect(await screen.findByText(CIERRE)).toBeInTheDocument();
    expect(esquites(m)).toMatchObject({ alergenos: [], etiquetas: ['vegano'] });
  });

  // @ac AC-47.9
  it('en cuanto consta que lo lleva se va sola, aunque lo haya marcado otra pantalla', async () => {
    const m = await montar(VEGANO);
    await seArrepiente(m);
    Object.assign(esquites(m), { alergenos: ['huevo'], etiquetas: [] });
    await m.u.click(disponible());
    expect(await screen.findByText(CIERRE)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    // Y se olvida: si después otra persona quita la marca, ya no es cosa de lo que se contestó aquí.
    esquites(m).alergenos = [];
    pasaUnRato();
    await m.u.click(disponible());
    await waitFor(() => expect(disponible()).not.toHaveAttribute('aria-busy'));
    expect(screen.getByText(CIERRE)).toBeInTheDocument();
  });

  // @ac AC-47.9
  it('quitarlo desde su hoja también es contestar', async () => {
    const m = await montar(VEGANO);
    laRed(m, 'cambiarPlatillo', nuncaLlego);
    await m.u.click(boton(LLEVA));
    await within(lista()!).findByRole('alert');
    pasaUnRato();
    await m.u.click(boton('Editar Esquites'));
    const hoja = await screen.findByRole('dialog');
    await m.u.click(within(hoja).getByRole('button', { name: /Quitar.*Huevo/ }));
    pasaUnRato();
    await m.u.click(within(hoja).getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText(CIERRE)).toBeInTheDocument();
    expect(esquites(m)).toMatchObject({ alergenos: [], etiquetas: ['vegano'] });
  });

  // @ac AC-47.9
  it('y al marcarlo desde su hoja', async () => {
    const m = await montar(VEGANO);
    await seArrepiente(m);
    await m.u.click(disponible());
    await waitFor(() => expect(disponible()).not.toHaveAttribute('aria-busy'));
    await m.u.click(boton('Editar Esquites'));
    const hoja = await screen.findByRole('dialog');
    await m.u.click(within(hoja).getByRole('button', { name: /Quitar.*Vegano/ }));
    await m.u.type(within(hoja).getByRole('textbox', { name: 'Alérgenos' }), 'Huevo{Enter}');
    pasaUnRato();
    await m.u.click(within(hoja).getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText(CIERRE)).toBeInTheDocument();
    expect(esquites(m)).toMatchObject({ alergenos: ['huevo'], etiquetas: [] });
  });

  // @ac AC-47.9
  it('no se queda detrás de «Ver más»: si otro platillo le gana su lugar, su pregunta se sigue enseñando', async () => {
    const tacos = Array.from({ length: PLATILLOS_A_LA_VISTA }, (_, i): Partial<Platillo> => ({ ...ESQUITES, nombre: `Taco ${i + 1}` }));
    const ultimo = `Taco ${PLATILLOS_A_LA_VISTA}`;
    const m = await montar({ ...ESQUITES, nombre: 'Nuevo', activo: false }, ...tacos);
    laRed(m, 'cambiarPlatillo', nuncaLlego);
    await m.u.click(boton(`Marcar Huevo: ${ultimo}`));
    await within(lista()!).findByRole('alert');
    pasaUnRato();
    await m.u.click(screen.getByRole('button', { name: /^Dados de baja/ }));
    await m.u.click(screen.getByRole('switch', { name: 'Activo: Nuevo' }));
    await waitFor(() => expect(m.sim.platillos[0]!.activo).toBe(true));
    await m.u.click(screen.getByRole('button', { name: /^Activos/ }));
    expect(nombres()).toEqual(['Nuevo', ...tacos.map((x) => x.nombre)]);
  });

  // @ac AC-47.9
  it('un «no» que se pierde no deja nada pendiente: la pregunta vuelve sola', async () => {
    const m = await montar(ESQUITES);
    laRed(m, 'cambiarPlatillo', nuncaLlego);
    await m.u.click(boton('No lo lleva: Huevo, Esquites'));
    await within(lista()!).findByRole('alert');
    // Otra persona quita la palabra: ya no hay nada que preguntar.
    esquites(m).descripcion = 'Con chile';
    pasaUnRato();
    await m.u.click(disponible());
    expect(await screen.findByText(CIERRE)).toBeInTheDocument();
  });

  // @ac AC-47.6
  it('«No lo lleva» dos veces, con un «Marcar» que entró tarde: no se calla que quedó marcado', async () => {
    const m = await montar(ESQUITES);
    let marcar: () => Promise<unknown>;
    laRed(
      m,
      'cambiarPlatillo',
      async (real) => {
        marcar = real;
        throw SIN_RED();
      },
      async (real) => {
        await marcar();
        return quedoSinRespuesta(real);
      },
    );
    const NO = 'No lo lleva: Huevo, Esquites';
    for (const que of ['Marcar Huevo: Esquites', NO]) {
      await m.u.click(boton(que));
      await within(lista()!).findByRole('alert');
      await waitFor(() => expect(boton(que)).toBeEnabled());
      pasaUnRato();
    }
    expect(esquites(m)).toMatchObject({ alergenos: ['huevo'], no_lo_lleva: [{ alergeno: 'huevo' }] });
    await m.u.click(boton(NO));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('Huevo ya quedó marcado. Si no lo lleva, toca el platillo y quítalo.'),
    );
    expect(cambios(m)).toHaveLength(2);
  });

  // @ac AC-47.6 AC-47.11
  it('«…y se quitó «Vegano»» sólo se dice si hoy no la tiene: al contestar que no, pudo regresar', async () => {
    const m = await montar({ ...ESQUITES, etiquetas: ['vegano'] });
    perder(m, 'tarde');
    await m.u.click(boton('Marcar Huevo: Esquites'));
    await m.u.click(boton(LLEVA));
    pasaUnRato();
    await m.u.click(boton(LLEVA));
    await within(lista()!).findByRole('alert');
    pasaUnRato();
    await m.u.click(boton(VEGANOS));
    await waitFor(() => expect(cambios(m).length).toBe(2));
    expect(esquites(m)).toMatchObject({ alergenos: ['huevo'], etiquetas: ['vegano'] });
    const aviso = await screen.findByRole('alert');
    expect(aviso).toHaveTextContent('Huevo ya quedó marcado. Si no lo lleva, toca el platillo y quítalo.');
  });
});

describe('T-4.125 · dos mensajes sin leer', () => {
  // @ac AC-47.9 AC-47.21
  it('«Entendido» cierra el que se leyó: el siguiente ocupa su lugar y un doble toque no se lo lleva', async () => {
    const m = await montar(ESQUITES, { ...ESQUITES, nombre: 'Tostada' });
    for (const [i, nombre] of ['Esquites', 'Tostada'].entries()) {
      m.sim.platillos[i]!.descripcion = 'Con chile';
      await m.u.click(boton(`No lo lleva: Huevo, ${nombre}`));
      await screen.findByRole('button', { name: `Entendido: ${nombre}` });
      pasaUnRato();
    }
    await m.u.click(boton('Entendido: Esquites'));
    await m.u.click(boton('Entendido: Tostada'));
    expect(boton('Entendido: Tostada')).toBeInTheDocument();
    pasaUnRato();
    await m.u.click(boton('Entendido: Tostada'));
    expect(screen.getByText(CIERRE)).toBeInTheDocument();
  });
});

describe('T-4.125 · lo que sale encima de la lista la mueve: el toque no contesta otra pregunta', () => {
  const DOS: Partial<Platillo> = { nombre: 'Esquites', descripcion: 'Con mayonesa y queso panela' };
  // @ac AC-47.6 AC-47.21
  it('un aviso de arriba sale mientras se iba a contestar: esos 600 ms no cuentan', async () => {
    const m = await montar(DOS, { nombre: 'Agua', categoria_id: '00000000-0000-4000-8000-000000000002' });
    const agotar = enCamino(nuncaLlego);
    laRed(m, 'cambiarPlatillo', agotar.como);
    await m.u.click(screen.getByRole('switch', { name: 'Disponible: Agua' }));
    await m.u.click(screen.getByRole('button', { name: /^Bebidas/ })); // su fila deja de verse: lo suyo sale arriba
    pasaUnRato();
    await agotar.soltar();
    expect(await screen.findByRole('alert')).toHaveTextContent('«Agua»');
    await m.u.click(boton('No lo lleva: Lácteos, Esquites'));
    await m.u.click(boton('Marcar Huevo: Esquites'));
    await act(async () => {});
    expect(cambios(m)).toEqual([]);
    pasaUnRato();
    await m.u.click(boton('Marcar Huevo: Esquites'));
    await waitFor(() => expect(m.sim.platillos[0]!.alergenos).toEqual(['huevo']));
  });
});
