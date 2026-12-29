// T-4.125: lo que el dueño contestó de un alérgeno en la lista y no quedó, cuando después dice otra cosa: ahí mismo, en la hoja del
// platillo o en otra pantalla. **La última palabra manda.**
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { platilloDe } from '../../mocks/servicioMenuSimulado';
import type { Platillo } from './tipos';
import { enCamino, laRed, montarMenu, nuncaLlego, pararElReloj, quedoSinRespuesta, SIN_RED, type M } from './utilesPrueba';

let avanzar: (ms: number) => void;
beforeEach(() => {
  avanzar = pararElReloj();
});
afterEach(() => vi.restoreAllMocks());
const pasaUnRato = () => avanzar(600);

async function montar(...parches: Partial<Platillo>[]) {
  const m = montarMenu({ platillos: parches.map((p, i) => platilloDe(i + 1, p)) });
  await screen.findByRole('heading', { name: /^Tacos/ });
  pasaUnRato();
  return m;
}
const boton = (nombre: string) => screen.getByRole('button', { name: nombre });
const hay = (nombre: string) => screen.queryByRole('button', { name: nombre }) !== null;
const cambios = (m: M) => m.sim.llamadasDe('cambiarPlatillo').map((l) => l.argumentos[1]);
const respira = () =>
  act(async () => {
    for (let i = 0; i < 60; i += 1) await Promise.resolve();
  });

/** Toca una respuesta de la lista y espera a que conteste, para bien o para mal. */
async function contestar(m: M, que: string, ...como: Parameters<typeof laRed>[2][]) {
  laRed(m, 'cambiarPlatillo', ...como);
  await m.u.click(boton(que));
  await respira();
  pasaUnRato();
}
/** «Disponible» se guarda bien, y su respuesta trae el platillo como está hoy. */
async function loDeHoy(m: M, nombre: string) {
  await m.u.click(screen.getByRole('switch', { name: `Disponible: ${nombre}` }));
  await respira();
  pasaUnRato();
}
/** Abre su hoja, cambia algo y guarda. `como`: qué le pasa al guardado. */
async function enLaHoja(m: M, nombre: string, hacer: (hoja: ReturnType<typeof within>) => Promise<unknown>, como?: Parameters<typeof laRed>[2]) {
  await m.u.click(boton(`Editar ${nombre}`));
  const hoja = within(await screen.findByRole('dialog'));
  await hacer(hoja);
  pasaUnRato();
  if (como) laRed(m, 'cambiarPlatillo', como);
  await m.u.click(hoja.getByRole('button', { name: 'Guardar cambios' }));
  await respira();
  pasaUnRato();
  if (como) {
    await m.u.click(hoja.getByRole('button', { name: 'Cancelar' }));
    await m.u.click(await screen.findByRole('button', { name: 'Descartar' }));
  }
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  await respira();
}
const cambiarPrecio = async (m: M, hoja: ReturnType<typeof within>, a: string) => {
  const precio = hoja.getByLabelText(/^Precio/);
  await m.u.clear(precio);
  await m.u.type(precio, a);
};

/** El primer toque en «Guardar cambios» marca lo que dice el texto y lo enseña: ahí se dice que no. */
async function decirQueNo(m: M, hoja: ReturnType<typeof within>, alergeno: string) {
  await m.u.click(hoja.getByRole('button', { name: 'Guardar cambios' }));
  const no = await hoja.findByRole('button', { name: `No lo lleva: ${alergeno}` });
  pasaUnRato();
  await m.u.click(no);
}

const TORTA: Partial<Platillo> = { nombre: 'Torta', descripcion: 'Con mayonesa y queso', alergenos: ['lacteos'] };
const [MARCAR, NO] = ['Marcar Huevo: Torta', 'No lo lleva: Huevo, Torta'];

describe('un «sí» que no quedó, después de decir que no', () => {
  const noEnLaHoja = async (m: M, hoja: ReturnType<typeof within>) => {
    await cambiarPrecio(m, hoja, '55');
    await decirQueNo(m, hoja, 'Huevo');
  };
  // @ac AC-47.5 AC-47.6
  it.each<[donde: string, negar: (m: M) => Promise<unknown>]>([
    ['en la hoja', (m) => enLaHoja(m, 'Torta', (hoja) => noEnLaHoja(m, hoja))],
    ['en la hoja, y no llegó', (m) => enLaHoja(m, 'Torta', (hoja) => noEnLaHoja(m, hoja), nuncaLlego)],
    ['en la lista', (m) => contestar(m, NO)],
    ['en la lista, y no llegó', (m) => contestar(m, NO, nuncaLlego)],
  ])('ya no viaja con la respuesta de otro alérgeno: %s', async (_, negar) => {
    const m = await montar(TORTA);
    await contestar(m, MARCAR, nuncaLlego);
    await negar(m);
    m.sim.platillos[0]!.que_lleva = 'cacahuate';
    await loDeHoy(m, 'Torta');
    await contestar(m, 'Marcar Cacahuate: Torta');
    expect(cambios(m).at(-1)).toEqual({ alergenos: ['lacteos', 'cacahuate'] });
  });

  // @ac AC-47.5 AC-47.6
  it('sin decir que no, sí viaja: la lista de alérgenos va entera y se llevaría la marca que viene en camino', async () => {
    const m = await montar({ ...TORTA, que_lleva: 'cacahuate' });
    await contestar(m, MARCAR, nuncaLlego);
    await contestar(m, 'Marcar Cacahuate: Torta');
    expect(cambios(m).at(-1)).toEqual({ alergenos: ['lacteos', 'cacahuate', 'huevo'] });
  });

  // @ac AC-47.5
  it('uno que el servidor rechazó no viaja: rechazaría también lo demás', async () => {
    const m = await montar({ ...TORTA, que_lleva: 'cacahuate' });
    await contestar(m, MARCAR, () => Promise.reject(new ErrorApi(422, 'VALIDACION', 'Eso no se puede guardar.')));
    await contestar(m, 'Marcar Cacahuate: Torta');
    expect(cambios(m).at(-1)).toEqual({ alergenos: ['lacteos', 'cacahuate'] });
    expect(hay(MARCAR)).toBe(true);
  });
});

describe('la hoja contesta por un alérgeno si cambió algo suyo', () => {
  const FLAN: Partial<Platillo> = { nombre: 'Flan', que_lleva: 'leche' };
  // @ac AC-47.6 AC-47.9
  it('«No lo lleva» que se lleva la palabra del renglón: ni la pregunta ni el error viejo se quedan', async () => {
    const m = await montar(FLAN);
    await contestar(m, 'Marcar Lácteos: Flan', nuncaLlego);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    await enLaHoja(m, 'Flan', async (hoja) => {
      await cambiarPrecio(m, hoja, '55');
      await decirQueNo(m, hoja, 'Lácteos');
    });
    expect(m.sim.platillos[0]).toMatchObject({ alergenos: [], que_lleva: null });
    expect(screen.queryByText(/Lácteos/)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // @ac AC-47.6 AC-47.11
  it.each(['lacteos', 'leche'])('quitar la marca, se llame como se llame: %s', async (marca) => {
    const m = await montar({ nombre: 'Flan', descripcion: 'Con caramelo', alergenos: [marca], etiquetas: ['vegano'] });
    await contestar(m, 'Lleva lácteos: Flan', nuncaLlego);
    await enLaHoja(m, 'Flan', (hoja) => m.u.click(hoja.getByRole('button', { name: /^Quitar.*(Lácteos|Leche)/i })));
    expect(m.sim.platillos[0]).toMatchObject({ alergenos: [], etiquetas: ['vegano'] });
    expect(screen.queryByRole('list', { name: 'Platillos por revisar' })).not.toBeInTheDocument();
  });

  // @ac AC-47.9
  it.each<[string, Parameters<typeof laRed>[2]?]>([['quedó'], ['no llegó', nuncaLlego]])('guardar otra cosa no contesta por él, ni guardar otro platillo: %s', async (_, como) => {
    const m = await montar({ nombre: 'Esquites', descripcion: 'Con chile', etiquetas: ['vegano'], alergenos: ['huevo'] }, { nombre: 'Agua' });
    await contestar(m, 'Lleva huevo: Esquites', nuncaLlego);
    m.sim.platillos[0]!.alergenos = []; // otra persona quita la marca: sólo queda lo que se contestó aquí
    await loDeHoy(m, 'Esquites');
    for (const nombre of ['Agua', 'Esquites']) {
      await enLaHoja(m, nombre, (hoja) => cambiarPrecio(m, hoja, '55'), como);
      if (!como) expect(m.sim.platillos.find((p) => p.nombre === nombre)!.precio).toBe(55);
      expect(hay('Lleva huevo: Esquites')).toBe(true);
      expect(screen.getByRole('alert')).toHaveTextContent('No sabemos si se guardó.');
    }
  });
});

describe('la hoja que no contestó', () => {
  // @ac AC-47.6 AC-47.9
  it.each<[campo: string, platillo: Partial<Platillo>, alergeno: string, texto: string]>([
    ['Descripción', TORTA, 'Huevo', 'Con aderezo de la casa y queso'],
    ['¿Qué lleva?', { nombre: 'Torta', que_lleva: 'leche, sal' }, 'Lácteos', 'sal'],
    ['Nombre', { nombre: 'Torta de queso' }, 'Lácteos', 'Torta de la casa'],
  ])('borrar la palabra no es decir que no: «%s». La pregunta sigue con lo que pasó, y ahí se contesta', async (campo, platillo, alergeno, texto) => {
    const m = await montar(platillo);
    await contestar(m, `Marcar ${alergeno}: ${platillo.nombre}`, nuncaLlego);
    await enLaHoja(m, platillo.nombre!, async (hoja) => {
      await m.u.clear(hoja.getByRole('textbox', { name: campo }));
      await m.u.type(hoja.getByRole('textbox', { name: campo }), texto);
    });
    const { nombre, alergenos } = m.sim.platillos[0]!;
    expect(alergenos).toEqual(platillo.alergenos ?? []);
    expect(hay(`Marcar ${alergeno}: ${nombre}`)).toBe(true);
    expect(screen.getByRole('alert')).toHaveTextContent('No sabemos si se guardó.');
    await contestar(m, `No lo lleva: ${alergeno}, ${nombre}`);
    expect(screen.queryByRole('list', { name: 'Platillos por revisar' })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // @ac AC-47.6 AC-47.11
  it('ni quitar una marca que sólo se le parece: la leche de coco no dice nada de los lácteos', async () => {
    const m = await montar({ nombre: 'Curry', descripcion: 'Con arroz', alergenos: ['lacteos', 'leche_de_coco'], etiquetas: ['vegano'] });
    await contestar(m, 'Lleva lácteos: Curry', nuncaLlego);
    m.sim.platillos[0]!.alergenos = ['leche_de_coco']; // otra pantalla
    await loDeHoy(m, 'Curry');
    await enLaHoja(m, 'Curry', (hoja) => m.u.click(hoja.getByRole('button', { name: /^Quitar.*coco/i })));
    expect(m.sim.platillos[0]!.alergenos).toEqual([]);
    expect(hay('Lleva lácteos: Curry')).toBe(true);
  });

  // @ac AC-47.6 AC-47.9
  it.each<[string, Parameters<typeof enCamino>[0]?]>([['quedó'], ['quedó sin respuesta', quedoSinRespuesta]])(
    'lo que se contestó en la lista con la hoja en camino es más nuevo: sigue a la vista cuando la hoja %s',
    async (_, antes) => {
      const m = await montar(TORTA);
      const guardado = enCamino(antes);
      laRed(m, 'cambiarPlatillo', guardado.como);
      await m.u.click(boton('Editar Torta'));
      const hoja = within(await screen.findByRole('dialog'));
      await cambiarPrecio(m, hoja, '55');
      await decirQueNo(m, hoja, 'Huevo');
      pasaUnRato();
      await m.u.click(hoja.getByRole('button', { name: 'Guardar cambios' }));
      await m.u.keyboard('{Escape}');
      await m.u.click(await screen.findByRole('button', { name: 'Descartar' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      pasaUnRato();
      await m.u.click(boton(MARCAR));
      const OCUPADO = 'No se guardó: se estaba guardando otro cambio. Contesta otra vez.';
      expect(screen.getByRole('alert')).toHaveTextContent(OCUPADO);
      await guardado.soltar();
      await respira();
      expect(m.sim.platillos[0]).toMatchObject({ alergenos: ['lacteos'], precio: 55 });
      expect(hay(MARCAR)).toBe(true);
      expect(screen.getByRole('alert')).toHaveTextContent(OCUPADO);
    },
  );

  // @ac AC-47.9
  it.each([false, true])('si ahí quedó marcado, no es decir que no: la pregunta sigue con lo que pasó (quitado y vuelto a poner: %s)', async (deVuelta) => {
    const m = await montar(TORTA);
    await contestar(m, MARCAR, nuncaLlego);
    const guardar = vi.fn(nuncaLlego);
    await enLaHoja(
      m,
      'Torta',
      async (hoja) => {
        await cambiarPrecio(m, hoja, '55');
        if (deVuelta) {
          await decirQueNo(m, hoja, 'Huevo');
          return m.u.type(hoja.getByRole('textbox', { name: 'Alérgenos' }), 'Huevo{Enter}');
        }
        await m.u.click(hoja.getByRole('button', { name: 'Guardar cambios' })); // marca lo que dice el texto, y lo enseña
        await hoja.findByRole('button', { name: 'No lo lleva: Huevo' });
      },
      guardar,
    );
    expect(guardar).toHaveBeenCalledOnce();
    expect(hay(MARCAR)).toBe(true);
    expect(screen.getByRole('alert')).toHaveTextContent('No sabemos si se guardó.');
  });
});

describe('un «no» que no quedó', () => {
  const ESQUITES: Partial<Platillo> = { nombre: 'Esquites', descripcion: 'Con mayonesa' };
  const VEGANO: Partial<Platillo> = { nombre: 'Esquites', descripcion: 'Con chile', alergenos: ['huevo'], etiquetas: ['vegano'] };
  const [LLEVA, VEGANOS] = ['Lleva huevo: Esquites', 'Es vegano: Esquites'];
  const CAMBIO = 'Este platillo cambió: míralo otra vez.';

  // @ac AC-47.9
  it.each([true, false])('se dice, aunque antes hubiera un «sí» sin guardar (%s)', async (conUnSi) => {
    const m = await montar(VEGANO);
    if (conUnSi) {
      laRed(m, 'listarPlatillos', nuncaLlego);
      await contestar(m, LLEVA);
    }
    m.sim.platillos[0]!.etiquetas = [];
    await contestar(m, VEGANOS);
    expect(cambios(m)).toEqual([]);
    expect(screen.getByRole('alert')).toHaveTextContent(`Esquites. ${CAMBIO}`);
    expect(m.sim.platillos[0]!.alergenos).toEqual(['huevo']);
  });

  // @ac AC-47.9
  it('se dice, y no que «ya quedó marcado», si lo que se intentó marcar fue otro', async () => {
    const m = await montar({ ...TORTA, que_lleva: 'cacahuate' });
    await contestar(m, MARCAR, nuncaLlego);
    m.sim.platillos[0]!.alergenos = ['lacteos', 'cacahuate'];
    await contestar(m, 'No lo lleva: Cacahuate, Torta');
    expect(screen.getAllByRole('alert').map((x) => x.textContent)).toContain(CAMBIO);
  });

  // @ac AC-47.6 AC-47.11
  it.each<[string, (m: M) => void]>([
    ['ni salió', (m) => laRed(m, 'listarPlatillos', nuncaLlego)],
    ['salió y no llegó', (m) => laRed(m, 'cambiarPlatillo', nuncaLlego)],
  ])('puede entrar tarde detrás de dos «sí»: el segundo también lleva lo suyo, aunque el primero %s', async (_, elPrimero) => {
    const m = await montar(VEGANO);
    await contestar(m, VEGANOS, nuncaLlego);
    elPrimero(m);
    await contestar(m, LLEVA);
    await contestar(m, LLEVA);
    expect(cambios(m).at(-1)).toEqual({ etiquetas: [], alergenos: ['huevo'] });
  });

  // @ac AC-47.9
  it('si ya quedó así por otra persona, no hay nada que decir', async () => {
    const m = await montar(VEGANO);
    laRed(m, 'listarPlatillos', nuncaLlego);
    await contestar(m, LLEVA);
    m.sim.platillos[0]!.alergenos = [];
    await loDeHoy(m, 'Esquites');
    expect(screen.getByText(/no tiene marcado Huevo\. ¿Qué es cierto\?/)).toBeInTheDocument();
    await contestar(m, VEGANOS);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Platillos por revisar' })).not.toBeInTheDocument();
  });

  // @ac AC-47.9
  it('repetir el que sí quedó y se llevó la palabra: tampoco', async () => {
    const m = await montar({ nombre: 'Esquites', que_lleva: 'mayonesa, chile' });
    const no = 'No lo lleva: Huevo, Esquites';
    await contestar(m, no, quedoSinRespuesta);
    expect(m.sim.platillos[0]!.que_lleva).toBe('chile');
    await contestar(m, no);
    expect(cambios(m)).toHaveLength(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Platillos por revisar' })).not.toBeInTheDocument();
  });

  // @ac AC-47.9
  it('si «Marcar» entra tarde y se ve antes de que conteste el «no», dice que quedó marcado y cómo se quita', async () => {
    const m = await montar(ESQUITES);
    let entra = async () => {};
    await contestar(m, 'Marcar Huevo: Esquites', (real) => {
      entra = async () => void (await real());
      return Promise.reject(SIN_RED());
    });
    let falla = () => {};
    laRed(m, 'cambiarPlatillo', () => new Promise((_, no) => (falla = () => no(SIN_RED()))));
    await m.u.click(boton('No lo lleva: Huevo, Esquites'));
    await respira();
    await entra();
    await loDeHoy(m, 'Esquites');
    falla();
    await respira();
    expect(screen.getByRole('alert')).toHaveTextContent('Huevo ya quedó marcado. Si no lo lleva, toca el platillo y quítalo.');
  });

  // @ac AC-47.9 AC-47.11
  it.each([
    ['Es vegano: Curry', 'vegano', 'lacteos', 'leche_de_coco'],
    ['No lleva gluten: Curry', 'sin_gluten', 'gluten', 'harina_de_maiz'],
  ])('si sí quedó, no se pide quitar una marca que sólo se le parece: «%s»', async (es, etiqueta, seVa, seQueda) => {
    const m = await montar({ nombre: 'Curry', descripcion: 'Con arroz', alergenos: [seVa, seQueda], etiquetas: [etiqueta] });
    await contestar(m, es);
    expect(m.sim.platillos[0]).toMatchObject({ alergenos: [seQueda], etiquetas: [etiqueta] });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // @ac AC-47.11
  it('en cuanto se ve que quedó, se olvida: otro «Lleva huevo» más tarde manda sólo lo suyo', async () => {
    const m = await montar(VEGANO);
    await contestar(m, VEGANOS, quedoSinRespuesta);
    await loDeHoy(m, 'Esquites');
    expect(hay(VEGANOS)).toBe(false);
    m.sim.platillos[0]!.alergenos = ['huevo']; // otra pantalla
    await loDeHoy(m, 'Esquites');
    await contestar(m, LLEVA);
    expect(cambios(m).at(-1)).toEqual({ etiquetas: [] }); // con la duda puesta irían también las marcas
  });
});

describe('varios «sí» que no quedaron en el mismo platillo', () => {
  const VEGANO: Partial<Platillo> = { nombre: 'Esquites', descripcion: 'Con chile', alergenos: ['huevo', 'lacteos'], etiquetas: ['vegano'] };
  // @ac AC-47.9
  it('de dos platillos, el del que ya lo tiene marcado se va, y el del otro se queda', async () => {
    const m = await montar({ nombre: 'Flan', descripcion: 'Con mayonesa' }, TORTA);
    for (const que of ['Marcar Huevo: Flan', MARCAR]) await contestar(m, que, nuncaLlego);
    m.sim.platillos[0]!.alergenos = ['huevo']; // otra pantalla
    await loDeHoy(m, 'Flan');
    expect(hay('Marcar Huevo: Flan')).toBe(false);
    expect(hay(MARCAR)).toBe(true);
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  // @ac AC-47.9 AC-47.11
  it('contestar otro alérgeno no la quita, aunque ya nada más la sostenga', async () => {
    const m = await montar({ ...TORTA, descripcion: 'Con mayonesa y cacahuate' });
    m.sim.errores.listarPlatillos = SIN_RED(); // ni se leyó: no hay nada en camino
    await contestar(m, MARCAR);
    delete m.sim.errores.listarPlatillos;
    m.sim.platillos[0]!.descripcion = 'Con cacahuate';
    await contestar(m, 'Marcar Cacahuate: Torta');
    expect(m.sim.platillos[0]!.alergenos).toEqual(['lacteos', 'cacahuate']);
    expect(hay(MARCAR)).toBe(true);
    expect(screen.getByRole('alert')).toHaveTextContent('No pudimos conectar.');
  });

  // @ac AC-47.9
  it('cada uno sigue a la vista con lo que pasó, una sola vez, y se vuelve a decir si vuelve a pasar', async () => {
    const m = await montar(VEGANO);
    for (const que of ['Lleva huevo: Esquites', 'Lleva lácteos: Esquites', 'Lleva huevo: Esquites']) {
      const antes = screen.queryAllByRole('alert');
      await contestar(m, que, nuncaLlego);
      const ahora = screen.getAllByRole('alert');
      // Un lector de pantalla sólo anuncia lo que entra: el mismo texto en el mismo nodo no se oiría.
      expect(ahora.filter((x) => !antes.includes(x))).toHaveLength(1);
    }
    m.sim.platillos[0]!.alergenos = [];
    await loDeHoy(m, 'Esquites');
    expect(screen.getAllByRole('alert')).toHaveLength(2);
    for (const que of ['Lleva huevo: Esquites', 'Lleva lácteos: Esquites']) expect(screen.getAllByRole('button', { name: que })).toHaveLength(1);
  });
});
