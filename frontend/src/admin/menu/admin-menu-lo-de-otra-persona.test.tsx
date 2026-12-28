// T-4.82, ronda única: guardar una hoja nunca borra en silencio lo que puso otra persona. **Ante la duda, el alérgeno se queda** (Spec 009,
// reglas 5 a 8). Las reglas, en `loQueSeManda.ts`; con miles de secuencias, en `alergenos-al-azar.test.ts`.
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { platilloDe } from '../../mocks/servicioMenuSimulado';
import type { Platillo } from './tipos';
import { conLaHoja, montarMenu, NO_SABEMOS, perder, SIN_RED, type M } from './utilesPrueba';

const { abrir, abrirHoja, base, hoja, campo, chips, cambios, cerrada, quitar, poner, escribir, guardar, loDice, retenerLaLectura } =
  conLaHoja();

const MOLE: Partial<Platillo> = { nombre: 'Mole negro', descripcion: 'Con pato', precio: 85, alergenos: ['ajonjoli'] };
const OTRA_PANTALLA = 'No se guardó: alguien cambió este platillo en otra pantalla. Vuelve a cargar esta página para verlo.';
const editar = (nombre = 'Mole negro') => screen.getByRole('button', { name: `Editar ${nombre}` });
/** «Cancelar» y, si pregunta, «Descartar». */
async function descartar(m: M) {
  await m.u.click(within(hoja()).getByRole('button', { name: 'Cancelar' }));
  const boton = within(hoja()).queryByRole('button', { name: 'Descartar' });
  if (boton) await m.u.click(boton);
  await cerrada();
}
const aviso = () => screen.findByText(/No sabemos si se guardó lo último que cambiaste en «Mole negro»/);

describe('T-4.82 · ante la duda, el alérgeno se queda', () => {
  // @ac AC-47.5
  it('a: guardado sin saberlo y reabierto antes de terminar de leer, cambiar el precio no lo quita', async () => {
    const m = await abrir(MOLE);
    perder(m);
    await poner(m, 'Cacahuate');
    await guardar(m);
    await loDice(NO_SABEMOS);
    const soltar = retenerLaLectura(m);
    await descartar(m);
    await m.u.click(editar());
    await soltar();
    await screen.findByRole('dialog');
    await escribir(m, 'Precio', '90');
    await guardar(m);
    await cerrada();
    expect(base(m)).toMatchObject({ precio: 90, alergenos: ['ajonjoli', 'cacahuate'] });
  });

  // @ac AC-47.5
  it.each(['antes de reabrir', 'después de reabrir'])('b: no se aplicó, y lo marca otra persona %s', async (cuando) => {
    const m = await abrir(MOLE);
    perder(m, 'nunca');
    await poner(m, 'Huevo');
    await guardar(m);
    await loDice(NO_SABEMOS);
    await descartar(m);
    if (cuando === 'antes de reabrir') base(m).alergenos = ['ajonjoli', 'huevo'];
    await abrirHoja(m);
    if (cuando === 'después de reabrir') base(m).alergenos = ['ajonjoli', 'huevo'];
    await escribir(m, 'Precio', '90');
    await guardar(m);
    await cerrada();
    expect(base(m)).toMatchObject({ precio: 90, alergenos: ['ajonjoli', 'huevo'] });
  });

  // @ac AC-47.5
  it.each(['', 'Con pollo'])('c: se puso por error y se quitó sin guardar, y otra persona lo marcó (se cambia además: «%s»)', async (otraCosa) => {
    const m = await abrir(MOLE);
    await poner(m, 'Huevo');
    await quitar(m, 'Huevo');
    base(m).alergenos = ['ajonjoli', 'huevo'];
    if (otraCosa) await escribir(m, 'Descripción', otraCosa);
    await guardar(m);
    await cerrada();
    expect(base(m).alergenos).toEqual(['ajonjoli', 'huevo']);
    expect(cambios(m).every((x) => x.alergenos === undefined)).toBe(true);
  });

  // @ac AC-47.5
  it('d: lo marcó el panel, no se aplicó y lo marca otra persona: no se sabe de quién es, no se guarda y se dice', async () => {
    const m = await abrir(MOLE);
    perder(m, 'nunca');
    await escribir(m, 'Descripción', 'Con pato y mayonesa');
    await m.u.tab();
    expect(chips()).toEqual(['Ajonjolí', 'Huevo']);
    await guardar(m);
    await loDice(NO_SABEMOS);
    base(m).alergenos = ['ajonjoli', 'huevo'];
    await escribir(m, 'Descripción', 'Con pato y arroz');
    await m.u.tab();
    expect(chips()).toEqual(['Ajonjolí']);
    await guardar(m);
    await loDice(OTRA_PANTALLA);
    expect(base(m)).toMatchObject({ descripcion: 'Con pato', alergenos: ['ajonjoli', 'huevo'] });
  });

  // @ac AC-47.5
  it('si lo que se mandó está hoy entero, sí es de esta hoja: quitarlo lo quita', async () => {
    const m = await abrir(MOLE);
    perder(m);
    await poner(m, 'Huevo');
    await escribir(m, 'Precio', '90');
    await guardar(m);
    await loDice(NO_SABEMOS);
    await quitar(m, 'Huevo');
    await guardar(m);
    await cerrada();
    expect(base(m)).toMatchObject({ precio: 90, alergenos: ['ajonjoli'] });
  });

  // @ac AC-47.5
  it('y sigue siendo suyo tras un segundo envío perdido, que ya lo encontró en la base', async () => {
    const m = await abrir(MOLE);
    perder(m);
    await poner(m, 'Huevo');
    await escribir(m, 'Precio', '88');
    await guardar(m);
    await loDice(NO_SABEMOS);
    perder(m);
    await escribir(m, 'Precio', '90');
    await guardar(m);
    await waitFor(() => expect(base(m).precio).toBe(90));
    await loDice(NO_SABEMOS);
    await quitar(m, 'Huevo');
    await guardar(m);
    await cerrada();
    expect(base(m)).toMatchObject({ precio: 90, alergenos: ['ajonjoli'] });
  });

  // @ac AC-47.6
  it('«No lo lleva» no quita lo que marcó otra persona, ni deja la respuesta junto a la marca', async () => {
    const m = await abrir(MOLE);
    await escribir(m, 'Descripción', 'Con pato y mayonesa');
    await m.u.tab();
    await quitar(m, 'Huevo'); // el texto lo nombra: vale como «No lo lleva»
    base(m).alergenos = ['ajonjoli', 'huevo'];
    await guardar(m);
    await cerrada();
    expect(base(m)).toMatchObject({ descripcion: 'Con pato y mayonesa', alergenos: ['ajonjoli', 'huevo'], no_lo_lleva: [] });
  });

  /** Quita algo, no se aplica, cierra, reabre con ello puesto, y otra persona (o el envío, tarde) lo quita. */
  async function quitadoConLaHojaCerrada(parche: Partial<Platillo>, que: string, queda: Partial<Platillo>) {
    const m = await abrir({ ...MOLE, ...parche });
    perder(m, 'nunca');
    await quitar(m, que);
    await guardar(m);
    await loDice(NO_SABEMOS);
    await descartar(m);
    await abrirHoja(m);
    Object.assign(base(m), queda);
    await escribir(m, 'Precio', '90');
    await guardar(m);
    await cerrada();
    expect(base(m).precio).toBe(90);
    return base(m);
  }

  // @ac AC-47.5
  it('un alérgeno que quizá quitó una hoja ya cerrada vuelve, si ésta lo enseña', async () => {
    expect(await quitadoConLaHojaCerrada({}, 'Ajonjolí', { alergenos: [] })).toMatchObject({ alergenos: ['ajonjoli'] });
  });

  // @ac AC-47.5
  it('una etiqueta que tranquiliza, no', async () => {
    expect(await quitadoConLaHojaCerrada({ etiquetas: ['sin_gluten'] }, 'Sin gluten', { etiquetas: [] })).toMatchObject({ etiquetas: [] });
  });
});

describe('T-4.82 · dos dueños a la vez sobre la misma lista', () => {
  /** La otra persona marca huevo, encima de lo que haya en la base. */
  const laOtraMarcaHuevo = (m: M) => {
    base(m).alergenos = [...base(m).alergenos, 'huevo'];
  };
  const ordenados = (m: M) => [...base(m).alergenos].sort();

  // @ac AC-47.5
  it.each(['sin nada perdido', 'con un envío perdido que se aplicó', 'con un envío perdido que no se aplicó'])(
    'pongo uno y quito otro, %s: queda lo mío y lo suyo',
    async (antes) => {
      const m = await abrir(MOLE);
      if (antes !== 'sin nada perdido') {
        perder(m, antes.endsWith('no se aplicó') ? 'nunca' : undefined);
        await escribir(m, 'Precio', '90');
        await guardar(m);
        await loDice(NO_SABEMOS);
      }
      laOtraMarcaHuevo(m);
      await poner(m, 'Kiwi');
      await quitar(m, 'Ajonjolí');
      await guardar(m);
      await cerrada();
      expect(ordenados(m)).toEqual(['huevo', 'kiwi']);
    },
  );

  // @ac AC-47.5
  it.each(['se aplicó', 'no se aplicó'])('se reintenta sin tocar nada más, y el primero %s: quedan los dos', async (que) => {
    const m = await abrir(MOLE);
    perder(m, que === 'se aplicó' ? undefined : 'nunca');
    await poner(m, 'Kiwi');
    await guardar(m);
    await loDice(NO_SABEMOS);
    laOtraMarcaHuevo(m);
    await guardar(m);
    await cerrada();
    expect(ordenados(m)).toEqual(['ajonjoli', 'huevo', 'kiwi']);
  });

  // @ac AC-47.5
  it('se reintenta habiéndolo quitado, y el envío ya no está entero: no se guarda, se dice y lo de la otra persona sigue', async () => {
    const m = await abrir(MOLE);
    perder(m);
    await poner(m, 'Kiwi');
    await guardar(m);
    await loDice(NO_SABEMOS);
    laOtraMarcaHuevo(m);
    await quitar(m, 'Kiwi');
    await guardar(m);
    await loDice(OTRA_PANTALLA);
    expect(ordenados(m)).toEqual(['ajonjoli', 'huevo', 'kiwi']);
  });
});

describe('T-4.82 · una hoja no se abre con datos viejos', () => {
  /** El precio se cambia a 120 y se cierra la hoja sin saber si quedó; la relectura sigue en camino. */
  async function cerradaSinSaber() {
    const m = await abrir(MOLE);
    perder(m);
    await escribir(m, 'Precio', '120');
    await guardar(m);
    await loDice(NO_SABEMOS);
    const soltar = retenerLaLectura(m);
    await descartar(m);
    return { m, soltar };
  }

  // @ac AC-47.5
  it('con algo en duda, «Editar» espera a leer; mientras, está ocupado', async () => {
    const { m, soltar } = await cerradaSinSaber();
    const lecturas = m.sim.llamadasDe('listarPlatillos').length;
    await m.u.click(editar());
    await m.u.click(editar());
    expect(editar()).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByText('Abriendo…')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await soltar();
    await screen.findByRole('dialog');
    expect(campo('Precio')).toHaveValue('120');
    expect(m.sim.llamadasDe('listarPlatillos')).toHaveLength(lecturas); // la misma lectura
    await escribir(m, 'Nombre', 'Mole');
    await guardar(m);
    await cerrada();
    expect(base(m)).toMatchObject({ nombre: 'Mole', precio: 120 });
    expect(editar('Mole')).not.toHaveAttribute('aria-busy');
  });

  // @ac AC-47.5
  it('y vuelve a leer aunque ya se hubiera leído al cerrar', async () => {
    const { m, soltar } = await cerradaSinSaber();
    await soltar();
    expect(await screen.findByText('$120.00')).toBeInTheDocument();
    base(m).alergenos = ['ajonjoli', 'huevo'];
    await abrirHoja(m);
    expect(chips()).toEqual(['Ajonjolí', 'Huevo']);
  });

  // @ac AC-47.5
  it('sin red no se abre: la fila lo dice, cada vez, y el aviso se queda con «Reintentar»', async () => {
    const { m, soltar } = await cerradaSinSaber();
    m.sim.errores.listarPlatillos = SIN_RED();
    await soltar();
    await screen.findByText('$120.00');
    const fila = editar().closest('li')!;
    for (const vez of [1, 2]) {
      const reten = retenerLaLectura(m, SIN_RED());
      await m.u.click(editar());
      const zona = within(fila).getByRole('status'); // el lector oye el cambio de texto de una zona que ya estaba
      expect(zona, `vez ${vez}`).toHaveTextContent('Abriendo…');
      await reten();
      expect(zona, `vez ${vez}`).toHaveTextContent('No pudimos abrirlo. Revisa tu conexión y toca otra vez.');
      expect(zona).toBeInTheDocument();
    }
    expect(await aviso()).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(editar()).not.toHaveAttribute('aria-busy');
    delete m.sim.errores.listarPlatillos;
    await m.u.click(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(within(fila).queryByRole('status')).not.toBeInTheDocument(); // ya se sabe cómo quedó
    await abrirHoja(m);
    expect(campo('Precio')).toHaveValue('120');
  });

  // @ac AC-47.5
  it('lo que dijo la fila no vuelve con otra duda que nadie ha intentado abrir', async () => {
    const { m, soltar } = await cerradaSinSaber();
    await soltar();
    m.sim.errores.listarPlatillos = SIN_RED();
    await m.u.click(editar());
    const NO_ABRIO = /No pudimos abrirlo/;
    expect(await screen.findByText(NO_ABRIO)).toBeInTheDocument();
    delete m.sim.errores.listarPlatillos;
    await abrirHoja(m);
    expect(screen.queryByText(NO_ABRIO)).not.toBeInTheDocument();
    perder(m);
    await escribir(m, 'Precio', '130');
    await guardar(m);
    await loDice(NO_SABEMOS);
    m.sim.errores.listarPlatillos = SIN_RED();
    await descartar(m);
    expect(await aviso()).toBeInTheDocument();
    expect(screen.queryByText(NO_ABRIO)).not.toBeInTheDocument();
  });

  // @ac AC-47.5
  it('si no contesta, a los 15 s deja de esperar y lo dice', async () => {
    const { m, soltar } = await cerradaSinSaber();
    await soltar();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      m.sim.servicio.listarPlatillos = () => new Promise(() => {});
      await act(async () => editar().click());
      await act(() => vi.advanceTimersByTimeAsync(15_100));
      expect(await aviso()).toBeInTheDocument();
      expect(editar()).not.toHaveAttribute('aria-busy');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  // @ac AC-47.5
  it('con el guardado todavía en camino, espera también a que conteste', async () => {
    const m = await abrir(MOLE);
    const real = m.sim.servicio.cambiarPlatillo.bind(m.sim.servicio);
    let soltar = () => {};
    m.sim.servicio.cambiarPlatillo = async (id, c) => {
      const respuesta = await real(id, c);
      await new Promise<void>((sigue) => (soltar = sigue));
      return respuesta;
    };
    await escribir(m, 'Precio', '120');
    await guardar(m);
    await m.u.keyboard('{Escape}');
    const boton = within(hoja()).queryByRole('button', { name: 'Descartar' });
    if (boton) await m.u.click(boton);
    await cerrada();
    await m.u.click(editar());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await act(async () => soltar());
    await screen.findByRole('dialog');
    expect(campo('Precio')).toHaveValue('120');
  });

  // @ac AC-47.5
  it.each(['Editar Gringa', 'Agregar platillo'])('si mientras tanto se toca «%s», el que tardaba no le quita la hoja', async (otra) => {
    const m = montarMenu({ platillos: [platilloDe(1, MOLE), platilloDe(2, { nombre: 'Gringa', precio: 60 })] });
    await screen.findByRole('heading', { name: /^Tacos/ });
    perder(m);
    await m.u.click(editar());
    await escribir(m, 'Precio', '120');
    await guardar(m);
    await loDice(NO_SABEMOS);
    const soltar = retenerLaLectura(m);
    await descartar(m);
    await m.u.click(editar());
    await m.u.click(screen.getByRole('button', { name: otra }));
    expect(editar()).not.toHaveAttribute('aria-busy');
    await escribir(m, 'Descripción', 'Recién escrito');
    await soltar();
    expect(await screen.findByText('$120.00')).toBeInTheDocument();
    expect(campo('Descripción')).toHaveValue('Recién escrito');
    await descartar(m);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('T-4.82 · la hoja que esperaba no se abre encima de lo que se esté haciendo', () => {
  async function esperandoAlMole() {
    const m = montarMenu({ platillos: [platilloDe(1, MOLE), platilloDe(2, { nombre: 'Tinga' })] });
    await screen.findByRole('heading', { name: /^Tacos/ });
    perder(m);
    await m.u.click(editar());
    await escribir(m, 'Precio', '120');
    await guardar(m);
    await loDice(NO_SABEMOS);
    const soltar = retenerLaLectura(m);
    await descartar(m);
    return { m, soltar };
  }
  const buscador = () => screen.getByRole('searchbox', { name: 'Buscar platillo' });

  // @ac AC-47.5
  it.each(['con el foco dentro', 'sin el foco en ningún sitio'])('con otro diálogo abierto, no (%s)', async (foco) => {
    const { m, soltar } = await esperandoAlMole();
    await m.u.click(editar());
    await m.u.click(screen.getByRole('switch', { name: /Activo.*Tinga/ }));
    expect(hoja()).toHaveTextContent('Tinga');
    if (foco === 'sin el foco en ningún sitio') act(() => (document.activeElement as HTMLElement).blur());
    await soltar();
    expect(await screen.findByText('$120.00')).toBeInTheDocument();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(hoja()).toHaveTextContent('Tinga');
  });

  // @ac AC-47.5
  it('si se está escribiendo en el buscador, tampoco: el foco se queda ahí', async () => {
    const { m, soltar } = await esperandoAlMole();
    await m.u.click(editar());
    await m.u.type(buscador(), 'Mo');
    await soltar();
    expect(await screen.findByText('$120.00')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(buscador()).toHaveFocus();
    expect(editar()).not.toHaveAttribute('aria-busy');
  });

  // @ac AC-47.5
  it('si se toca algo de otra fila, tampoco', async () => {
    const { m, soltar } = await esperandoAlMole();
    await m.u.click(editar());
    await m.u.click(screen.getByRole('switch', { name: /Disponible.*Tinga/ }));
    await soltar();
    expect(await screen.findByText('$120.00')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(m.sim.platillos[1]!.disponible).toBe(false);
  });

  // @ac AC-47.5
  it('en un iPhone, donde tocar un botón no le da el foco, el buscador que lo tenía no la detiene', async () => {
    const { m, soltar } = await esperandoAlMole();
    await m.u.type(buscador(), 'Mole');
    fireEvent.click(editar());
    await soltar();
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  // @ac AC-47.5
  it('con el foco en otro control de su fila o en ningún sitio, se abre', async () => {
    for (const donde of ['en su fila', 'en ningún sitio']) {
      const { m, soltar } = await esperandoAlMole();
      await m.u.click(editar());
      act(() => (donde === 'en su fila' ? screen.getByRole('switch', { name: /Disponible.*Mole negro/ }).focus() : (document.activeElement as HTMLElement).blur()));
      await soltar();
      expect(await screen.findByRole('dialog'), donde).toBeInTheDocument();
      cleanup();
    }
  });
});

describe('T-4.82 · lo que otra persona escribió tampoco se pisa', () => {
  // @ac AC-47.5
  it.each<[campo: 'Nombre' | 'Descripción' | '¿Qué lleva?', clave: 'nombre' | 'descripcion' | 'que_lleva', suyo: string]>([
    ['Nombre', 'nombre', 'Mole de la casa'],
    ['Descripción', 'descripcion', 'Con pato. A veces lleva kiwi'],
    ['¿Qué lleva?', 'que_lleva', 'chile ancho, cacahuate'],
  ])('%s: si las dos pantallas lo cambiaron, no se guarda y se dice', async (nombre, clave, suyo) => {
    const m = await abrir(MOLE);
    base(m)[clave] = suyo;
    await escribir(m, nombre, 'Otra cosa');
    await guardar(m);
    await loDice(OTRA_PANTALLA);
    expect(base(m)[clave]).toBe(suyo);
    expect(cambios(m)).toEqual([]);
  });

  // @ac AC-47.5
  it('si sólo lo cambió la otra, se guarda lo mío y lo suyo se queda', async () => {
    const m = await abrir(MOLE);
    base(m).nombre = 'Mole de la casa';
    await escribir(m, 'Descripción', 'Con pollo');
    await guardar(m);
    await cerrada();
    expect(base(m)).toMatchObject({ nombre: 'Mole de la casa', descripcion: 'Con pollo' });
  });

  // @ac AC-47.5
  it('si las dos escribieron lo mismo, no hay nada que perder', async () => {
    const m = await abrir(MOLE);
    base(m).descripcion = 'Con pollo';
    await escribir(m, 'Descripción', 'Con pollo');
    await guardar(m);
    await cerrada();
    expect(base(m).descripcion).toBe('Con pollo');
  });

  // @ac AC-47.5
  it('el precio y la categoría, no: manda lo último que se escribe', async () => {
    const m = await abrir(MOLE);
    base(m).precio = 130;
    await escribir(m, 'Precio', '90');
    await guardar(m);
    await cerrada();
    expect(base(m).precio).toBe(90);
  });
});
