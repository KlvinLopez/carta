// T-4.82, vuelta adversarial: al tocar «Guardar cambios», o queda en la base lo que la hoja enseña, o la hoja se queda abierta y lo dice.
// Aquí, cuando la respuesta de un guardado se pierde y cuando el dueño quita algo y lo vuelve a poner (Spec 009, reglas 5 a 8).
import { act, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { crearServicioMenuSimulado, platilloDe } from '../../mocks/servicioMenuSimulado';
import type { CambiosPlatillo, Platillo } from './tipos';
import { useMenu } from './useMenu';
import { conLaHoja, MOLE, montarMenu, NO_SABEMOS, perder, RESTAURANTE, SIN_RED, SIN_SABER, type M } from './utilesPrueba';

const {
  abrir,
  abrirHoja,
  base,
  hoja,
  categoria,
  campo,
  chips,
  cambios,
  cerrada,
  quitar,
  poner,
  escribir,
  guardar,
  loDice,
  retenerLaLectura,
  pasaUnRato,
} = conLaHoja();

describe('T-4.82 · lo que se quitó y se vuelve a poner se guarda', () => {
  // @ac AC-47.5
  it('a: se quitó, se aplicó y la respuesta se perdió', async () => {
    const m = await abrir();
    perder(m);
    await quitar(m, 'Cacahuate');
    await guardar(m);
    await loDice(NO_SABEMOS);
    expect(base(m).alergenos).toEqual(['ajonjoli']);
    await poner(m, 'Cacahuate');
    await guardar(m);
    await cerrada();
    expect(base(m).alergenos).toEqual(['ajonjoli', 'cacahuate']);
  });

  // @ac AC-47.5
  it('b: la otra pantalla lo quitó; aquí se quita y se vuelve a poner', async () => {
    const m = await abrir();
    base(m).alergenos = ['ajonjoli'];
    await quitar(m, 'Cacahuate');
    await poner(m, 'Cacahuate');
    await guardar(m);
    await cerrada();
    expect(base(m).alergenos).toEqual(['ajonjoli', 'cacahuate']);
  });

  // @ac AC-47.5 AC-47.6
  it('c: y si el texto lo nombra, tampoco se queda el «No lo lleva»', async () => {
    const m = await abrir({ ...MOLE, descripcion: 'Con cacahuate' });
    perder(m);
    await quitar(m, 'Cacahuate');
    await guardar(m);
    await loDice(NO_SABEMOS);
    expect(base(m)).toMatchObject({ alergenos: ['ajonjoli'], no_lo_lleva: [{ alergeno: 'cacahuate', trozo: 'Con cacahuate' }] });
    await poner(m, 'Cacahuate');
    await guardar(m);
    await cerrada();
    expect(base(m)).toMatchObject({ alergenos: ['ajonjoli', 'cacahuate'], no_lo_lleva: [] });
  });

  // @ac AC-47.5 AC-47.6
  it('c, si además otra pantalla contestó otra cosa entretanto', async () => {
    const m = await abrir({ ...MOLE, descripcion: 'Con cacahuate y queso', alergenos: ['cacahuate', 'lacteos'] });
    perder(m);
    await quitar(m, 'Cacahuate');
    await guardar(m);
    await loDice(NO_SABEMOS);
    base(m).no_lo_lleva!.push({ alergeno: 'soya', trozo: 'Con cacahuate y queso' });
    await poner(m, 'Cacahuate');
    await guardar(m);
    await cerrada();
    expect(base(m)).toMatchObject({ alergenos: ['lacteos', 'cacahuate'], no_lo_lleva: [{ alergeno: 'soya' }] });
    expect(base(m).no_lo_lleva).toHaveLength(1);
  });

  // @ac AC-47.5
  it('d: aunque la hoja quede igual que al abrirse', async () => {
    const m = await abrir({ ...MOLE, alergenos: ['ajonjoli', 'cacahuate'] });
    perder(m);
    await quitar(m, 'Cacahuate');
    await guardar(m);
    await loDice(NO_SABEMOS);
    await poner(m, 'Cacahuate');
    expect(chips()).toEqual(['Ajonjolí', 'Cacahuate']);
    await guardar(m);
    await cerrada();
    expect(base(m).alergenos).toEqual(['ajonjoli', 'cacahuate']);
  });

  // @ac AC-47.5
  it('una etiqueta, igual', async () => {
    const m = await abrir({ ...MOLE, etiquetas: ['picante', 'de_la_casa'] });
    base(m).etiquetas = ['de_la_casa'];
    await quitar(m, 'Picante');
    await poner(m, 'Picante', 'Etiquetas');
    await guardar(m);
    await cerrada();
    expect(base(m).etiquetas).toEqual(['de_la_casa', 'picante']);
  });

  // @ac AC-47.6
  it('un «No lo lleva», no: la otra lo marcó y, aunque aquí se marque y se vuelva a quitar, la marca se queda', async () => {
    const no = [{ alergeno: 'huevo', trozo: 'Con mayonesa' }];
    const m = await abrir({ nombre: 'Esquites', descripcion: 'Con mayonesa', no_lo_lleva: no });
    Object.assign(base(m), { alergenos: ['huevo'], no_lo_lleva: [] });
    await poner(m, 'Huevo');
    await quitar(m, 'Huevo');
    await guardar(m);
    await cerrada();
    expect(base(m)).toMatchObject({ alergenos: ['huevo'], no_lo_lleva: [] });
  });

  // @ac AC-47.5
  it('lo que la otra quitó y aquí nadie tocó sigue sin volver, tampoco tras una respuesta perdida', async () => {
    const m = await abrir();
    base(m).alergenos = ['ajonjoli'];
    perder(m);
    await poner(m, 'Soya');
    await guardar(m);
    await loDice(NO_SABEMOS);
    await guardar(m);
    await cerrada();
    expect(base(m).alergenos).toEqual(['ajonjoli', 'soya']);
  });

  // @ac AC-47.5
  it('quitar y volver a poner, sin que nadie más tocara nada, no manda nada', async () => {
    const m = await abrir({ ...MOLE, alergenos: ['ajonjoli', 'cacahuate'] });
    await quitar(m, 'Cacahuate');
    await poner(m, 'Cacahuate');
    await guardar(m);
    await cerrada();
    expect(cambios(m)).toEqual([]);
  });
});

describe('T-4.82 · tras una respuesta perdida', () => {
  // @ac AC-47.5
  it('si al final no había nada que mandar, Menú enseña lo que se leyó', async () => {
    const m = await abrir({ ...MOLE, alergenos: ['ajonjoli', 'cacahuate'] });
    base(m).nombre = 'Mole de la casa';
    await quitar(m, 'Cacahuate');
    await poner(m, 'Cacahuate');
    await guardar(m);
    await cerrada();
    expect(cambios(m)).toEqual([]);
    expect(screen.getByRole('button', { name: 'Editar Mole de la casa' })).toBeInTheDocument();
  });

  // @ac AC-47.15
  it('seguir escribiendo en «¿Qué lleva?» no culpa a otra pantalla', async () => {
    const m = await abrir({ ...MOLE, alergenos: ['cacahuate'] });
    perder(m);
    await escribir(m, '¿Qué lleva?', 'chile ancho');
    await guardar(m);
    await loDice(NO_SABEMOS);
    await m.u.type(campo('¿Qué lleva?'), ', chocolate');
    await guardar(m);
    await cerrada();
    expect(base(m).que_lleva).toBe('chile ancho, chocolate');
  });

  // @ac AC-47.15
  it('ni un carácter que no se ve, que el servidor quita al guardar', async () => {
    const m = await abrir();
    const real = m.sim.servicio.cambiarPlatillo.bind(m.sim.servicio);
    m.sim.servicio.cambiarPlatillo = (id, c) => real(id, { ...c, ...(c.que_lleva ? { que_lleva: c.que_lleva.replace(/\u200b/g, '') } : {}) });
    perder(m);
    await m.u.click(campo('¿Qué lleva?'));
    await m.u.paste('chile\u200b ancho');
    await guardar(m);
    await loDice(NO_SABEMOS);
    await guardar(m);
    await cerrada();
    expect(base(m).que_lleva).toBe('chile ancho');
  });

  // @ac AC-47.15
  it('ni si el primer envío entra después del segundo', async () => {
    const m = await abrir();
    const real = m.sim.servicio.cambiarPlatillo.bind(m.sim.servicio);
    let salidos = 0;
    let elPrimero = async () => {};
    m.sim.servicio.cambiarPlatillo = async (id, c) => {
      salidos += 1;
      if (salidos === 1) elPrimero = async () => void (await real(id, c));
      if (salidos <= 2) throw SIN_RED();
      return real(id, c);
    };
    await escribir(m, '¿Qué lleva?', 'chile ancho');
    await guardar(m);
    await loDice(NO_SABEMOS);
    await m.u.type(campo('¿Qué lleva?'), ', chocolate');
    await guardar(m);
    await waitFor(() => expect(salidos).toBe(2));
    await loDice(NO_SABEMOS);
    await elPrimero();
    await guardar(m);
    await cerrada();
    expect(base(m).que_lleva).toBe('chile ancho, chocolate');
  });

  // @ac AC-47.15
  it('lo que sale va como lo guarda el servidor', async () => {
    const m = await abrir({ ...MOLE, que_lleva: 'sal' });
    await escribir(m, 'Nombre', '');
    await m.u.paste('Mole  \u200bde\u00a0olla ');
    await m.u.clear(campo('Descripción'));
    await m.u.paste('\ufeffCon pollo\u200b');
    await m.u.clear(campo('¿Qué lleva?'));
    await m.u.paste('\u200b');
    await guardar(m);
    await cerrada();
    expect(cambios(m)).toEqual([{ nombre: 'Mole de olla', descripcion: 'Con pollo', que_lleva: null }]);
  });

  // @ac AC-47.15
  it('si las dos pantallas cambiaron el renglón, no se guarda y se dice, también si aquí se dejó como estaba', async () => {
    const m = await abrir({ ...MOLE, que_lleva: 'chile' });
    perder(m, 'nunca');
    await escribir(m, '¿Qué lleva?', 'chile ancho');
    await guardar(m);
    await loDice(NO_SABEMOS);
    base(m).que_lleva = 'chile, cacahuate';
    await escribir(m, '¿Qué lleva?', 'chile');
    await guardar(m);
    expect(await within(hoja()).findByText(/alguien cambió este platillo en otra pantalla/)).toBeInTheDocument();
    expect(base(m).que_lleva).toBe('chile, cacahuate');
  });

  // @ac AC-47.5
  it.each(['antes', 'nunca', 'tarde'] as const)('un precio que se regresa a como estaba queda como se ve (el primero se aplica: %s)', async (seAplica) => {
    const m = await abrir({ ...MOLE, precio: 100 });
    perder(m, seAplica);
    await escribir(m, 'Precio', '120');
    await guardar(m);
    await loDice(NO_SABEMOS);
    await escribir(m, 'Precio', '100');
    await guardar(m);
    await cerrada();
    expect(base(m).precio).toBe(100);
  });

  // @ac AC-47.5
  it.each(['nunca', 'tarde'] as const)('lo que está en duda sale otra vez aunque se vea igual (el primero se aplica: %s)', async (seAplica) => {
    const m = await abrir({ ...MOLE, alergenos: ['ajonjoli', 'cacahuate'] });
    perder(m, seAplica);
    await quitar(m, 'Cacahuate');
    await guardar(m);
    await loDice(NO_SABEMOS);
    await poner(m, 'Cacahuate');
    await guardar(m);
    await cerrada();
    expect(base(m).alergenos).toEqual(['ajonjoli', 'cacahuate']);
  });

  // @ac AC-47.5
  it('una marca del panel que se guardó y ya ninguna palabra pide también se va', async () => {
    const m = await abrir({ ...MOLE, alergenos: [] });
    perder(m);
    await escribir(m, 'Descripción', 'Con queso');
    await m.u.tab();
    await guardar(m);
    await loDice(NO_SABEMOS);
    expect(base(m)).toMatchObject({ descripcion: 'Con queso', alergenos: ['lacteos'] });
    await escribir(m, 'Descripción', 'Con pato');
    await m.u.tab();
    expect(chips()).toEqual([]);
    await guardar(m);
    await cerrada();
    expect(base(m)).toMatchObject({ descripcion: 'Con pato', alergenos: [] });
  });

  // @ac AC-47.5
  it('un rechazo claro en medio no olvida lo que estaba en duda', async () => {
    const m = await abrir({ ...MOLE, alergenos: ['cacahuate'] });
    perder(m);
    await escribir(m, '¿Qué lleva?', 'chile ancho');
    await guardar(m);
    await loDice(NO_SABEMOS);
    await m.u.type(campo('¿Qué lleva?'), ', chocolate');
    m.sim.fallar('cambiarPlatillo', new ErrorApi(409, 'CONFLICTO', 'Ya tienes un platillo con ese nombre.'));
    await guardar(m);
    await loDice('Ya tienes un platillo con ese nombre.');
    await guardar(m);
    await cerrada();
    expect(base(m).que_lleva).toBe('chile ancho, chocolate');
  });

  // @ac AC-47.5
  it('sin red para releer no se cierra ni se da por perdido lo primero', async () => {
    const m = await abrir({ ...MOLE, alergenos: ['ajonjoli', 'cacahuate'] });
    perder(m);
    await quitar(m, 'Cacahuate');
    await guardar(m);
    await loDice(NO_SABEMOS);
    await poner(m, 'Cacahuate');
    m.sim.errores.listarPlatillos = SIN_RED();
    await guardar(m);
    await loDice(NO_SABEMOS);
    expect(cambios(m)).toHaveLength(1);
    delete m.sim.errores.listarPlatillos;
    await guardar(m);
    await cerrada();
    expect(base(m).alergenos).toEqual(['ajonjoli', 'cacahuate']);
  });

  // @ac AC-47.5
  it('a los 15 s sin respuesta también lo dice, y deja de esperar', async () => {
    const m = await abrir({ ...MOLE, precio: 100 });
    let senal: AbortSignal | undefined;
    m.sim.servicio.cambiarPlatillo = (_id, _c, signal) => {
      senal = signal;
      return new Promise(() => {});
    };
    await escribir(m, 'Precio', '120');
    pasaUnRato();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(within(hoja()).getByRole('button', { name: 'Guardar cambios' }));
      await act(() => vi.advanceTimersByTimeAsync(14_000));
      expect(hoja()).not.toHaveTextContent('No sabemos');
      await act(() => vi.advanceTimersByTimeAsync(1_100));
      expect(hoja()).toHaveTextContent(SIN_SABER);
      expect(senal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  // @ac AC-47.5
  it.each<[caso: string, error: unknown, dice: string]>([
    ['sin red', SIN_RED(), NO_SABEMOS],
    ['un 500', new ErrorApi(500, 'ERROR_INTERNO', 'Algo falló.'), `Algo falló. ${SIN_SABER}`],
    ['un 503', new ErrorApi(503, 'SERVICIO_OCUPADO', 'Algo falló.'), `Algo falló. ${SIN_SABER}`],
    ['un 408', new ErrorApi(408, 'TIEMPO_AGOTADO', 'Algo falló.'), `Algo falló. ${SIN_SABER}`],
    ['un 429, que dice cuánto esperar', new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'Demasiados cambios seguidos.', {}, null, 120), 'Demasiados cambios seguidos. Podrás volver a intentarlo en 2 minutos.'],
    ['una respuesta que no se pudo leer', new ErrorApi(200, 'RESPUESTA_INVALIDA', 'Algo falló.'), `Algo falló. ${SIN_SABER}`],
    ['algo que no es del servidor', new TypeError('x'), SIN_SABER],
  ])('%s no es un no: lo que se regresa sale otra vez', async (_caso, error, dice) => {
    const m = await abrir({ ...MOLE, precio: 85 });
    perder(m, 'antes', error);
    await escribir(m, 'Precio', '58');
    await guardar(m);
    await loDice(dice);
    expect(base(m).precio).toBe(58);
    await escribir(m, 'Precio', '85');
    await guardar(m);
    await cerrada();
    expect(base(m).precio).toBe(85);
  });

  // @ac AC-47.5 AC-47.15
  it.each<[campo: keyof CambiosPlatillo, cambiar: (m: M) => Promise<unknown>, regresar: (m: M) => Promise<unknown>]>([
    ['nombre', (m) => escribir(m, 'Nombre', 'Mole rojo'), (m) => escribir(m, 'Nombre', 'Mole negro')],
    ['descripcion', (m) => escribir(m, 'Descripción', ''), (m) => escribir(m, 'Descripción', 'Con pato')],
    ['que_lleva', (m) => escribir(m, '¿Qué lleva?', 'sal'), (m) => escribir(m, '¿Qué lleva?', 'chile ancho')],
    ['precio', (m) => escribir(m, 'Precio', '58'), (m) => escribir(m, 'Precio', '85')],
    ['categoria_id', (m) => m.u.selectOptions(categoria(), 'Postres'), (m) => m.u.selectOptions(categoria(), 'Tacos')],
    ['alergenos', (m) => quitar(m, 'Ajonjolí'), (m) => poner(m, 'Ajonjolí')],
    ['etiquetas', (m) => quitar(m, 'Picante'), (m) => poner(m, 'Picante', 'Etiquetas')],
  ])('«%s»: se cambia, se pierde la respuesta, se regresa y se guarda', async (clave, cambiar, regresar) => {
    const m = await abrir({ ...MOLE, que_lleva: 'chile ancho', precio: 85, etiquetas: ['picante'] });
    const alAbrir = base(m)[clave as keyof Platillo];
    perder(m);
    await cambiar(m);
    await guardar(m);
    await loDice(NO_SABEMOS);
    expect(base(m)[clave as keyof Platillo]).not.toEqual(alAbrir);
    await regresar(m);
    await guardar(m);
    await cerrada();
    expect(base(m)[clave as keyof Platillo]).toEqual(alAbrir);
    expect(cambios(m).at(-1)).toEqual({ [clave]: alAbrir });
  });

  // @ac AC-47.5
  it('un 409 por otro campo no suelta la duda: el precio que se regresó también sale', async () => {
    const m = await abrir({ ...MOLE, precio: 85 });
    perder(m);
    await escribir(m, 'Precio', '58');
    await guardar(m);
    await loDice(NO_SABEMOS);
    await escribir(m, 'Precio', '85');
    await escribir(m, 'Nombre', 'Pozole');
    m.sim.fallar('cambiarPlatillo', new ErrorApi(409, 'CONFLICTO', 'Ya tienes un platillo con ese nombre.'));
    await guardar(m);
    await loDice('Ya tienes un platillo con ese nombre.');
    await escribir(m, 'Nombre', 'Mole negro');
    await guardar(m);
    await cerrada();
    expect(base(m)).toMatchObject({ nombre: 'Mole negro', precio: 85 });
  });

  // @ac AC-47.5
  it('guardado por fin, la hoja siguiente ya no relee ni manda nada de más', async () => {
    const m = await abrir({ ...MOLE, precio: 100 });
    perder(m);
    await escribir(m, 'Precio', '120');
    await guardar(m);
    await loDice(NO_SABEMOS);
    await guardar(m);
    await cerrada();
    const lecturas = m.sim.llamadasDe('listarPlatillos').length;
    await abrirHoja(m);
    await escribir(m, 'Precio', '130');
    await guardar(m);
    await cerrada();
    expect(cambios(m).at(-1)).toEqual({ precio: 130 });
    expect(m.sim.llamadasDe('listarPlatillos')).toHaveLength(lecturas);
  });
});

describe('T-4.82 · lo que no llegó a salir no queda en duda', () => {
  /** Regresa el precio y guarda: otra persona ya lo había cambiado, y su precio se queda. */
  async function regresarElPrecio(m: M) {
    base(m).precio = 130;
    await escribir(m, 'Precio', '85');
    await guardar(m);
    await cerrada();
    expect(base(m).precio).toBe(130);
    expect(cambios(m).every((x) => x.precio === undefined)).toBe(true);
  }

  // @ac AC-47.5
  it('se estaba guardando otro cambio', async () => {
    const m = await abrir({ ...MOLE, precio: 85 });
    await m.u.click(within(hoja()).getByRole('button', { name: 'Cancelar' }));
    const real = m.sim.servicio.cambiarPlatillo.bind(m.sim.servicio);
    let soltar = () => {};
    m.sim.servicio.cambiarPlatillo = async (id, c) => {
      await new Promise<void>((r) => (soltar = r));
      return real(id, c);
    };
    await m.u.click(screen.getByRole('switch', { name: 'Disponible: Mole negro' }));
    await abrirHoja(m);
    await escribir(m, 'Precio', '58');
    await guardar(m);
    await loDice('Espera un momento: se está guardando otro cambio.');
    await act(async () => soltar());
    await regresarElPrecio(m);
  });

  // @ac AC-47.5
  it('otra pantalla había cambiado lo mismo', async () => {
    const m = await abrir({ ...MOLE, precio: 85, que_lleva: 'sal' });
    base(m).que_lleva = 'sal, cacahuate';
    await escribir(m, 'Precio', '58');
    await escribir(m, '¿Qué lleva?', 'chile ancho');
    await guardar(m);
    await loDice('No se guardó: alguien cambió este platillo en otra pantalla. Vuelve a cargar esta página para verlo.');
    await escribir(m, '¿Qué lleva?', 'sal');
    await regresarElPrecio(m);
  });

  // @ac AC-47.5
  it('no hubo red para releer', async () => {
    const m = await abrir({ ...MOLE, precio: 85 });
    m.sim.errores.listarPlatillos = SIN_RED();
    await escribir(m, 'Precio', '58');
    await escribir(m, 'Descripción', 'Con pollo');
    await guardar(m);
    await loDice('No pudimos conectar.');
    delete m.sim.errores.listarPlatillos;
    await escribir(m, 'Descripción', 'Con pato');
    await regresarElPrecio(m);
  });
});

describe('T-4.82 · lo que no debía cambiar', () => {
  // @ac AC-47.5
  it('sin cambios, guardar cierra aunque «Disponible» todavía vaya en camino', async () => {
    const m = await abrir();
    await m.u.click(within(hoja()).getByRole('button', { name: 'Cancelar' }));
    const real = m.sim.servicio.cambiarPlatillo.bind(m.sim.servicio);
    let soltar = () => {};
    m.sim.servicio.cambiarPlatillo = async (id, c) => {
      await new Promise<void>((r) => (soltar = r));
      return real(id, c);
    };
    await m.u.click(screen.getByRole('switch', { name: 'Disponible: Mole negro' }));
    await abrirHoja(m);
    await guardar(m);
    await cerrada();
    soltar();
    await waitFor(() => expect(base(m).disponible).toBe(false));
  });

  // @ac AC-47.6 AC-47.11
  it('un toque que contestaría por palabras que no se habían enseñado las enseña, y no decide nada', async () => {
    await abrir({ nombre: 'Quesadilla', descripcion: 'Con queso', alergenos: ['lacteos'], etiquetas: ['vegano'] });
    const avisos = () => within(hoja()).getByRole('list', { name: 'Avisos de los alérgenos' });
    expect(avisos()).toHaveTextContent('dice "queso"');
    fireEvent.change(campo('Descripción'), { target: { value: 'Con queso y crema' } });
    pasaUnRato();
    fireEvent.click(within(avisos()).getByRole('button', { name: 'Es vegano' }));
    expect(avisos()).toHaveTextContent('dice "queso" y "crema"');
    expect(chips()).toEqual(['Lácteos']);
  });

  // @ac AC-47.5
  it('lo que marca y quita el panel solo no borra lo que otra pantalla marcó', async () => {
    const m = await abrir({ ...MOLE, alergenos: [] });
    await escribir(m, 'Descripción', 'Con queso');
    await m.u.tab();
    expect(chips()).toEqual(['Lácteos']);
    await escribir(m, 'Descripción', 'Con pollo');
    await m.u.tab();
    expect(chips()).toEqual([]);
    base(m).alergenos = ['lacteos'];
    await guardar(m);
    await cerrada();
    expect(base(m)).toMatchObject({ descripcion: 'Con pollo', alergenos: ['lacteos'] });
  });

  // @ac AC-47.5
  it('ni lo borra si el guardado con esa marca se rechazó', async () => {
    const m = await abrir({ ...MOLE, alergenos: [] });
    await escribir(m, 'Descripción', 'Con queso');
    await m.u.tab();
    m.sim.fallar('cambiarPlatillo', new ErrorApi(409, 'CONFLICTO', 'Ya tienes un platillo con ese nombre.'));
    await guardar(m);
    await loDice('Ya tienes un platillo con ese nombre.');
    base(m).alergenos = ['lacteos'];
    await escribir(m, 'Descripción', 'Con pollo');
    await m.u.tab();
    await guardar(m);
    await cerrada();
    expect(base(m)).toMatchObject({ descripcion: 'Con pollo', alergenos: ['lacteos'] });
  });

  // @ac AC-47.11
  it('«Lleva huevo» es una decisión: si la otra quitó la marca, se guarda', async () => {
    const m = await abrir({ nombre: 'Torta', descripcion: 'Con pollo', alergenos: ['huevo'], etiquetas: ['vegano'] });
    base(m).alergenos = [];
    pasaUnRato();
    await m.u.click(within(hoja()).getByRole('button', { name: 'Lleva huevo' }));
    await guardar(m);
    await cerrada();
    expect(base(m)).toMatchObject({ alergenos: ['huevo'], etiquetas: [] });
  });

  // @ac AC-47.11
  it('«Es vegano», igual: la respuesta que quitó la otra vuelve', async () => {
    const respuesta = { alergeno: 'huevo', trozo: 'Con mayonesa' };
    const m = await abrir({ ...MOLE, descripcion: 'Con mayonesa', etiquetas: ['vegano'], no_lo_lleva: [respuesta] });
    await poner(m, 'Huevo');
    pasaUnRato();
    await m.u.click(within(hoja()).getByRole('button', { name: 'Es vegano' }));
    expect(chips()).not.toContain('Huevo');
    base(m).no_lo_lleva = [];
    await guardar(m);
    await cerrada();
    expect(base(m)).toMatchObject({ alergenos: MOLE.alergenos, etiquetas: ['vegano'], no_lo_lleva: [respuesta] });
  });

  // @ac AC-47.5
  it('escribir uno que ya estaba también lo es', async () => {
    const m = await abrir();
    base(m).alergenos = ['ajonjoli'];
    await poner(m, 'Cacahuate');
    await guardar(m);
    await cerrada();
    expect(base(m).alergenos).toEqual(['ajonjoli', 'cacahuate']);
  });

  // @ac AC-47.5
  it('una etiqueta, igual', async () => {
    const m = await abrir({ ...MOLE, etiquetas: ['picante'] });
    base(m).etiquetas = [];
    await poner(m, 'Picante', 'Etiquetas');
    await guardar(m);
    await cerrada();
    expect(base(m).etiquetas).toEqual(['picante']);
  });

  // @ac AC-47.5 AC-47.6
  it('lo que el panel marcó en el mismo toque no es una decisión', async () => {
    const m = await abrir({ ...MOLE, alergenos: [] });
    await escribir(m, 'Descripción', 'Con mayonesa');
    await m.u.tab();
    pasaUnRato();
    // Sin salir del campo: el toque lee «queso», lo marca y contesta por Huevo.
    fireEvent.change(campo('Descripción'), { target: { value: 'Con mayonesa y queso' } });
    fireEvent.click(within(hoja()).getByRole('button', { name: 'No lo lleva: Huevo' }));
    pasaUnRato();
    if (chips().includes('Huevo')) fireEvent.click(within(hoja()).getByRole('button', { name: 'No lo lleva: Huevo' }));
    expect(chips()).toEqual(['Lácteos']);
    await escribir(m, 'Descripción', 'Con pollo');
    await m.u.tab();
    expect(chips()).toEqual([]);
    base(m).alergenos = ['lacteos'];
    await guardar(m);
    await cerrada();
    expect(base(m)).toMatchObject({ descripcion: 'Con pollo', alergenos: ['lacteos'] });
  });

  // @ac AC-47.5
  it('y sin «Agregar», igual', async () => {
    const m = await abrir({ ...MOLE, etiquetas: ['picante'] });
    Object.assign(base(m), { alergenos: ['ajonjoli'], etiquetas: [] });
    await m.u.type(campo('Alérgenos'), 'Cacahuate');
    await m.u.type(campo('Etiquetas'), 'Picante');
    await guardar(m);
    await cerrada();
    expect(base(m)).toMatchObject({ alergenos: ['ajonjoli', 'cacahuate'], etiquetas: ['picante'] });
  });
});

describe('T-4.82 · cerrar la hoja sin saber si se guardó', () => {
  const cancelar = async (m: M) => {
    await m.u.click(within(hoja()).getByRole('button', { name: 'Cancelar' }));
    expect(hoja()).toHaveTextContent('No sabemos si se guardó lo que ya mandaste.');
    await m.u.click(within(hoja()).getByRole('button', { name: 'Descartar' }));
    await cerrada();
  };

  // @ac AC-47.5
  it('Menú enseña lo que haya quedado', async () => {
    const m = await abrir();
    perder(m);
    await quitar(m, 'Cacahuate');
    await guardar(m);
    await loDice(NO_SABEMOS);
    await cancelar(m);
    await waitFor(() => expect(screen.queryByText('Cacahuate')).not.toBeInTheDocument());
    await abrirHoja(m);
    expect(chips()).toEqual(['Ajonjolí']);
  });

  // @ac AC-47.5
  it('sin red para verlo, lo dice; y si se abre otra vez, se ve lo que quedó', async () => {
    const m = await abrir({ ...MOLE, precio: 100 });
    perder(m);
    await quitar(m, 'Cacahuate');
    await guardar(m);
    await loDice(NO_SABEMOS);
    m.sim.errores.listarPlatillos = SIN_RED();
    await cancelar(m);
    expect(await screen.findByRole('alert')).toHaveTextContent('No sabemos si se guardó lo último que cambiaste en «Mole negro».');
    delete m.sim.errores.listarPlatillos;
    await abrirHoja(m);
    expect(chips()).toEqual(['Ajonjolí']);
    await escribir(m, 'Precio', '120');
    await guardar(m);
    await cerrada();
    expect(base(m)).toMatchObject({ precio: 120, alergenos: ['ajonjoli'] });
  });

  // @ac AC-47.5
  it('ni sin red al cerrar: lo que otra persona cambió después se queda', async () => {
    const m = await abrir({ ...MOLE, precio: 100 });
    perder(m);
    await escribir(m, 'Precio', '120');
    await guardar(m);
    await loDice(NO_SABEMOS);
    m.sim.errores.listarPlatillos = SIN_RED();
    await cancelar(m);
    await screen.findByRole('alert');
    delete m.sim.errores.listarPlatillos;
    base(m).precio = 130;
    await abrirHoja(m);
    await escribir(m, 'Nombre', 'Mole');
    await guardar(m);
    await cerrada();
    expect(base(m)).toMatchObject({ nombre: 'Mole', precio: 130 });
  });

  // @ac AC-47.9
  it('esa lectura no pinta encima de lo que se contestó en la lista mientras tanto', async () => {
    const m = await abrir({ ...MOLE, descripcion: 'Con mayonesa', precio: 100 });
    // Que se pierda antes de aplicarse: en la lista sigue la pregunta.
    perder(m, 'nunca');
    await escribir(m, 'Precio', '120');
    await guardar(m); // este toque sólo enseña que se marcó Huevo
    expect(chips()).toContain('Huevo');
    await guardar(m);
    await loDice(NO_SABEMOS);
    const soltar = retenerLaLectura(m);
    await cancelar(m);
    await m.u.click(await screen.findByRole('button', { name: 'Marcar Huevo: Mole negro' }));
    await waitFor(() => expect(base(m).alergenos).toContain('huevo'));
    await soltar();
    expect(screen.queryByRole('button', { name: 'Marcar Huevo: Mole negro' })).not.toBeInTheDocument();
  });

  // @ac AC-47.5
  it('lo que otra persona cambió después no se regresa por una duda de otra hoja', async () => {
    const m = await abrir({ ...MOLE, precio: 100 });
    perder(m);
    await escribir(m, 'Precio', '120');
    await guardar(m);
    await loDice(NO_SABEMOS);
    await cancelar(m);
    await waitFor(() => expect(screen.getByText('$120.00')).toBeInTheDocument());
    await abrirHoja(m);
    base(m).precio = 130;
    await escribir(m, 'Nombre', 'Mole');
    await guardar(m);
    await cerrada();
    expect(base(m)).toMatchObject({ nombre: 'Mole', precio: 130 });
  });

  // @ac AC-47.5
  it('también con la hoja como se abrió, que se cierra sin preguntar', async () => {
    const m = await abrir({ ...MOLE, precio: 85 });
    perder(m);
    await escribir(m, 'Precio', '58');
    await guardar(m);
    await loDice(NO_SABEMOS);
    await escribir(m, 'Precio', '85');
    await m.u.click(within(hoja()).getByRole('button', { name: 'Cancelar' }));
    await cerrada();
    expect(await screen.findByText('$58.00')).toBeInTheDocument();
  });

  describe('un platillo nuevo', () => {
    /** La respuesta de la próxima alta no llega. `cuando`: hasta entonces sigue en camino. */
    function perderElAlta(m: M, seAplica = true, cuando: Promise<void> = Promise.resolve()) {
      const real = m.sim.servicio.crearPlatillo.bind(m.sim.servicio);
      m.sim.servicio.crearPlatillo = async (...a) => {
        m.sim.servicio.crearPlatillo = real;
        if (seAplica) await real(...a);
        await cuando;
        throw SIN_RED();
      };
    }
    async function llenar(m: M, nombre = 'Gringa') {
      await m.u.click(screen.getByRole('button', { name: /^Agregar (un )?platillo$/ }));
      await screen.findByRole('dialog');
      await m.u.type(campo('Nombre'), nombre);
      await m.u.type(campo('Precio'), '60');
    }
    async function montarUno(platillos = [platilloDe(1, MOLE)]) {
      const m = montarMenu({ platillos });
      await screen.findByRole('button', { name: /^Agregar (un )?platillo$/ });
      return m;
    }
    async function mandarSinSaber(cuando?: Promise<void>) {
      const m = await montarUno();
      perderElAlta(m, true, cuando);
      await llenar(m);
      await agregar(m);
      return m;
    }
    const SIN_SABER_NUEVO = 'No pudimos conectar. No sabemos si se guardó. Toca «Agregar platillo» otra vez para asegurarte.';
    async function crearSinSaber() {
      const m = await mandarSinSaber();
      await loDice(SIN_SABER_NUEVO);
      return m;
    }
    const agregar = (m: M) => m.u.click(within(hoja()).getByRole('button', { name: 'Agregar platillo' }));
    const nombres = (m: M) => m.sim.platillos.map((p) => p.nombre);
    const precios = (m: M) => m.sim.platillos.map((p) => Number(p.precio));
    const YA_ESTA =
      '«Gringa» ya está en tu carta. Si es el mismo, toca «Cancelar» y edítalo en la lista. Si es otro, toca «Agregar platillo» otra vez.';
    const DADO_DE_BAJA =
      '«Gringa» ya se había agregado y está dado de baja. Si lo quieres en tu carta, toca «Cancelar» y reactívalo desde «Dados de baja». Si es otro, toca «Agregar platillo» otra vez.';
    const descartar = async (m: M) => {
      await m.u.click(within(hoja()).getByRole('button', { name: 'Cancelar' }));
      expect(hoja()).toHaveTextContent('No sabemos si se guardó lo que ya mandaste.');
      await m.u.click(within(hoja()).getByRole('button', { name: 'Descartar' }));
      await cerrada();
    };
    const EDITAR = { name: 'Editar Gringa' };

    // @ac AC-47.5
    it('que sí se creó aparece al cerrar, una sola vez', async () => {
      const m = await crearSinSaber();
      const pantalla = screen.getByRole('heading', { name: /^Tacos/ });
      expect(screen.queryByRole('button', EDITAR)).not.toBeInTheDocument();
      await descartar(m);
      expect(await screen.findAllByRole('button', EDITAR)).toHaveLength(1);
      expect(pantalla).toBeInTheDocument(); // la pantalla no se volvió a montar
      const lecturas = m.sim.llamadasDe('listarPlatillos').length;
      await m.u.click(screen.getByRole('button', { name: 'Agregar platillo' }));
      await m.u.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancelar' }));
      await cerrada();
      expect(m.sim.llamadasDe('listarPlatillos')).toHaveLength(lecturas);
    });

    // @ac AC-47.5
    it('y si se toca «Agregar platillo» otra vez, ya está: se cierra sin mandar nada', async () => {
      const m = await crearSinSaber();
      await agregar(m);
      await cerrada();
      expect(nombres(m)).toEqual(['Mole negro', 'Gringa']);
      expect(screen.getAllByRole('button', EDITAR)).toHaveLength(1);
      expect(m.sim.llamadasDe('crearPlatillo')).toHaveLength(1);
      expect(cambios(m)).toEqual([]);
    });

    const claves = (m: M) => m.sim.llamadasDe('crearPlatillo').map((l) => l.argumentos[2]);

    // @ac AC-16.1
    it('que el navegador mandó dos veces con un solo toque se crea una vez, y se cierra como siempre', async () => {
      const m = await montarUno();
      const real = m.sim.servicio.crearPlatillo;
      m.sim.servicio.crearPlatillo = async (...a) => {
        await real(...a);
        return real(...a);
      };
      await llenar(m);
      await agregar(m);
      await cerrada();
      expect(nombres(m)).toEqual(['Mole negro', 'Gringa']);
      expect(claves(m)).toEqual([expect.any(String), claves(m)[0]]);
    });

    // @ac AC-16.1
    it('que llega después de haber mirado la carta no se duplica: el toque siguiente lo encuentra', async () => {
      const m = await montarUno();
      const real = m.sim.servicio.crearPlatillo;
      let llega = async () => {};
      m.sim.servicio.crearPlatillo = async (...a) => {
        llega = async () => void (await real(...a));
        m.sim.servicio.crearPlatillo = async (...b) => {
          await llega(); // confirma entre la lectura de la lista y este envío
          return real(...b);
        };
        throw SIN_RED();
      };
      await llenar(m);
      await agregar(m);
      await loDice(SIN_SABER_NUEVO);
      await agregar(m);
      await cerrada();
      expect(nombres(m)).toEqual(['Mole negro', 'Gringa']);
    });

    // @ac AC-16.1
    it('y si para entonces la hoja decía otra cosa, dice que ése ya está; otro toque crea el segundo', async () => {
      const m = await montarUno();
      const real = m.sim.servicio.crearPlatillo;
      m.sim.servicio.crearPlatillo = async (...a) => {
        m.sim.servicio.crearPlatillo = async (...b) => {
          m.sim.servicio.crearPlatillo = real;
          await real(...a);
          return real(...b);
        };
        throw SIN_RED();
      };
      await llenar(m);
      await agregar(m);
      await loDice(SIN_SABER_NUEVO);
      await escribir(m, 'Precio', '65');
      await agregar(m);
      await loDice(YA_ESTA);
      expect(precios(m)).toEqual([21, 60]);
      pasaUnRato();
      await agregar(m);
      await cerrada();
      expect(precios(m)).toEqual([21, 60, 65]);
      expect(new Set(claves(m)).size).toBe(2);
    });

    // @ac AC-16.1
    it('que sí se creó y otra pantalla dio de baja no se cierra como si estuviera en la carta', async () => {
      const m = await crearSinSaber();
      m.sim.platillos.at(-1)!.activo = false;
      await agregar(m);
      await loDice(DADO_DE_BAJA);
      expect(m.sim.platillos.filter((p) => p.nombre === 'Gringa')).toHaveLength(1);
      expect(screen.queryByRole('button', EDITAR)).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Dados de baja (1)' })).toBeInTheDocument(); // ahí está, como dice el aviso
      pasaUnRato();
      await agregar(m); // es otro: otro intento
      await cerrada();
      expect(m.sim.platillos.filter((p) => p.nombre === 'Gringa').map((p) => p.activo)).toEqual([false, true]);
      expect(new Set(claves(m)).size).toBe(2);
    });

    // @ac AC-16.1
    it('que Carta rechazó y se corrige es el mismo intento sólo si antes había uno en duda', async () => {
      const m = await montarUno();
      m.sim.fallar('crearPlatillo', new ErrorApi(422, 'PAYLOAD_INVALIDO', 'Revisa el precio.'));
      await llenar(m);
      await agregar(m);
      await loDice('Revisa el precio.');
      m.sim.fallar('crearPlatillo', SIN_RED());
      pasaUnRato();
      await agregar(m);
      await loDice(SIN_SABER_NUEVO);
      m.sim.fallar('crearPlatillo', new ErrorApi(422, 'PAYLOAD_INVALIDO', 'Revisa el precio.'));
      pasaUnRato();
      await agregar(m);
      await loDice('Revisa el precio.');
      pasaUnRato();
      await agregar(m);
      await cerrada();
      const [una, dos, tres, cuatro] = claves(m);
      expect(una).not.toBe(dos); // a lo primero le dijeron que no: no queda nada en duda
      expect([tres, cuatro]).toEqual([dos, dos]);
      expect(nombres(m)).toEqual(['Mole negro', 'Gringa']);
    });

    // @ac AC-47.5
    it('si no se había creado, otro toque sí lo crea', async () => {
      const m = await montarUno();
      perderElAlta(m, false);
      await llenar(m);
      await agregar(m);
      await loDice(SIN_SABER_NUEVO);
      const lecturas = m.sim.llamadasDe('listarPlatillos').length;
      await agregar(m);
      await cerrada();
      expect(nombres(m)).toEqual(['Mole negro', 'Gringa']);
      expect(await screen.findAllByRole('button', EDITAR)).toHaveLength(1);
      expect(m.sim.llamadasDe('listarPlatillos')).toHaveLength(lecturas + 1); // al cerrar ya no hay duda
    });

    // @ac AC-47.5
    it('ni uno idéntico que ya estaba en la carta', async () => {
      const m = await montarUno([platilloDe(1, { nombre: 'Gringa', precio: 60 })]);
      const real = m.sim.servicio.crearPlatillo;
      m.sim.servicio.crearPlatillo = async (_, datos) => {
        m.sim.servicio.crearPlatillo = real;
        Object.assign(m.sim.platillos[0]!, datos); // idéntico en todo lo que se manda
        throw SIN_RED();
      };
      await llenar(m);
      await agregar(m);
      await loDice(SIN_SABER_NUEVO);
      await agregar(m);
      await cerrada();
      expect(nombres(m)).toEqual(['Gringa', 'Gringa']);
    });

    // @ac AC-47.5
    it('si se cerró sin poder verlo y se vuelve a agregar con el mismo nombre, se dice; otro toque crea el segundo', async () => {
      const m = await crearSinSaber();
      m.sim.errores.listarPlatillos = SIN_RED();
      await descartar(m);
      expect(await screen.findByText(/No sabemos si se agregó «Gringa»/)).toBeInTheDocument();
      delete m.sim.errores.listarPlatillos;
      await llenar(m);
      await escribir(m, 'Precio', '65');
      await escribir(m, 'Descripción', 'Grande');
      await agregar(m);
      await loDice(YA_ESTA);
      expect(screen.queryByText(/No sabemos si se agregó/)).not.toBeInTheDocument();
      expect(precios(m)).toEqual([21, 60]);
      const lecturas = m.sim.llamadasDe('listarPlatillos').length;
      pasaUnRato();
      await agregar(m);
      await cerrada();
      expect(precios(m)).toEqual([21, 60, 65]);
      expect(m.sim.llamadasDe('listarPlatillos')).toHaveLength(lecturas); // ya se había dicho: no se mira otra vez
    });

    // @ac AC-47.5
    it('sin red para ver si se creó, no se manda otra vez y se dice', async () => {
      const m = await crearSinSaber();
      m.sim.errores.listarPlatillos = SIN_RED();
      await escribir(m, 'Precio', '65');
      await agregar(m);
      await waitFor(() => expect(within(hoja()).getByRole('button', { name: 'Agregar platillo' })).toBeEnabled());
      await loDice(SIN_SABER_NUEVO);
      expect(m.sim.llamadasDe('crearPlatillo')).toHaveLength(1);
      delete m.sim.errores.listarPlatillos;
      await agregar(m);
      await loDice(YA_ESTA);
      expect(precios(m)).toEqual([21, 60]);
    });

    describe('«Agregar platillo» nunca edita uno que ya existe', () => {
      /** La primera alta no llegó, y otra persona agrega uno que esta página no ha visto. */
      async function conElDeOtra(suyo: Partial<Platillo>, llenarla: (m: M) => Promise<unknown> = async () => {}) {
        const m = await montarUno();
        perderElAlta(m, false);
        await llenar(m);
        await llenarla(m);
        await agregar(m);
        await loDice(SIN_SABER_NUEVO);
        m.sim.platillos.push(platilloDe(9, { nombre: 'Gringa', descripcion: null, precio: 60, categoria_id: null, alergenos: [], etiquetas: [], ...suyo }));
        return m;
      }
      const elSuyo = (m: M) => m.sim.platillos.find((p) => p.id === platilloDe(9).id)!;

      // @ac AC-47.5
      it('el de otra persona conserva su alérgeno, aunque aquí se quite de la hoja', async () => {
        const m = await conElDeOtra({ alergenos: ['huevo'] }, (x) => poner(x, 'Huevo'));
        await quitar(m, 'Huevo');
        await agregar(m);
        await loDice(YA_ESTA);
        expect(elSuyo(m).alergenos).toEqual(['huevo']);
        expect([m.sim.llamadasDe('crearPlatillo'), cambios(m)]).toEqual([[], []]);
        expect(screen.getAllByRole('button', { ...EDITAR, hidden: true })).toHaveLength(1);
      });

      // @ac AC-47.5
      it('y no desaparece si la hoja pasa a ser otro platillo: el siguiente toque lo crea', async () => {
        const m = await conElDeOtra({ alergenos: ['huevo'] });
        await escribir(m, 'Nombre', 'Agua mineral');
        await escribir(m, 'Precio', '30');
        await agregar(m);
        await loDice(YA_ESTA);
        pasaUnRato();
        await agregar(m);
        await cerrada();
        expect(m.sim.platillos.map((p) => [p.nombre, Number(p.precio), p.alergenos])).toEqual([
          ['Mole negro', 21, ['cacahuate', 'ajonjoli']],
          ['Gringa', 60, ['huevo']],
          ['Agua mineral', 30, []],
        ]);
      });

      // @ac AC-47.5
      it('uno que se llama de otro modo no la detiene, y aparece en la lista', async () => {
        const m = await conElDeOtra({ nombre: 'Volcán' });
        await agregar(m);
        await cerrada();
        expect(nombres(m)).toEqual(['Mole negro', 'Volcán', 'Gringa']);
        expect(screen.getAllByRole('button', { name: 'Editar Volcán' })).toHaveLength(1);
      });

      // @ac AC-47.5
      it('si alguien tocó el nuestro antes del segundo intento, tampoco se crean dos sin decirlo', async () => {
        const m = await crearSinSaber();
        m.sim.platillos.at(-1)!.alergenos = ['huevo'];
        await agregar(m);
        await loDice(YA_ESTA);
        expect(m.sim.platillos.at(-1)).toMatchObject({ nombre: 'Gringa', alergenos: ['huevo'] });
        expect(nombres(m)).toHaveLength(2);
      });

      // @ac AC-47.5
      it('lo que se borró de la hoja también cuenta: ya no es igual', async () => {
        const m = await montarUno();
        perderElAlta(m);
        await llenar(m);
        await escribir(m, '¿Qué lleva?', 'Chile');
        await agregar(m);
        await loDice(SIN_SABER_NUEVO);
        await escribir(m, '¿Qué lleva?', '');
        await agregar(m);
        await loDice(YA_ESTA);
      });

      // @ac AC-47.5
      it('si entre los que se llaman así hay uno tal cual, ya está', async () => {
        const m = await conElDeOtra({ precio: 75 });
        m.sim.platillos.push(platilloDe(8, { ...elSuyo(m), id: platilloDe(8).id, precio: 60 }));
        await agregar(m);
        await cerrada();
        expect(precios(m)).toEqual([21, 75, 60]);
      });

      // @ac AC-47.5
      it('el nombre se compara como lo guarda el servidor, también si a `guardar` le llega sin limpiar', async () => {
        // El editor ya lo manda limpio: por eso se prueba sin él.
        const { servicio, platillos, llamadasDe } = crearServicioMenuSimulado({ platillos: [platilloDe(1, MOLE)] });
        const real = servicio.crearPlatillo;
        servicio.crearPlatillo = async (rid, datos) => {
          await real(rid, { ...datos, nombre: 'Taco al pastor' });
          throw SIN_RED();
        };
        const { result } = renderHook(() => useMenu(servicio, RESTAURANTE.id));
        await waitFor(() => expect(result.current.estado.tipo).toBe('listo'));
        const conDosEspacios = { nombre: 'Taco  al pastor', descripcion: null, que_lleva: null, precio: 60, categoria_id: null, alergenos: [], etiquetas: [], no_lo_lleva: [] };
        const guardarlo = () => act(() => result.current.guardar(null, conDosEspacios, null, new Set()));
        await expect(guardarlo()).rejects.toThrow('No sabemos si se guardó');
        await guardarlo();
        expect(platillos.map((x) => x.nombre)).toEqual(['Mole negro', 'Taco al pastor']);
        expect(llamadasDe('crearPlatillo')).toHaveLength(1);
      });

      // @ac AC-47.5
      it('si una lectura lo trae mientras su alta sigue en camino, sigue siendo el que se mandó', async () => {
        const m = await crearSinSaber(); // la Gringa: al cerrar se busca, y esa lectura trae también el Volcán
        const real = m.sim.servicio.listarPlatillos;
        let leer = () => {};
        m.sim.servicio.listarPlatillos = async (...a) => {
          m.sim.servicio.listarPlatillos = real;
          await new Promise<void>((sigue) => (leer = sigue));
          return real(...a);
        };
        await descartar(m);
        let noContesta = () => {};
        perderElAlta(m, true, new Promise((sigue) => (noContesta = sigue)));
        await llenar(m, 'Volcán');
        await agregar(m);
        await act(async () => leer());
        expect(await screen.findAllByRole('button', { name: 'Editar Volcán', hidden: true })).toHaveLength(1);
        await act(async () => noContesta());
        await loDice(SIN_SABER_NUEVO);
        await agregar(m);
        await cerrada();
        expect(nombres(m)).toEqual(['Mole negro', 'Gringa', 'Volcán']);
      });

      // @ac AC-47.20
      it('un toque pegado al aviso no crea nada ni lo quita', async () => {
        const m = await crearSinSaber();
        await escribir(m, 'Precio', '65');
        await agregar(m);
        await loDice(YA_ESTA);
        await agregar(m);
        await loDice(YA_ESTA);
        expect(precios(m)).toEqual([21, 60]);
      });

      // @ac AC-47.5
      it('dicho que ya está, «¿Descartar?» no dice que no se sabe; y si el segundo tampoco contesta, sí', async () => {
        const m = await crearSinSaber();
        await escribir(m, 'Precio', '65');
        await agregar(m);
        await loDice(YA_ESTA);
        await m.u.click(within(hoja()).getByRole('button', { name: 'Cancelar' }));
        expect(hoja()).toHaveTextContent('Lo que escribiste no se ha guardado.');
        await m.u.click(within(hoja()).getByRole('button', { name: 'Seguir editando' }));
        perderElAlta(m);
        pasaUnRato();
        await agregar(m);
        await loDice(SIN_SABER_NUEVO);
        await agregar(m); // el segundo sí quedó, tal cual
        await cerrada();
        expect(precios(m)).toEqual([21, 60, 65]);
      });

      // @ac AC-47.5
      it('si la lectura del cierre lo trae primero, la de «Agregar» también lo encuentra', async () => {
        const m = await crearSinSaber();
        const soltarElCierre = retenerLaLectura(m);
        await descartar(m);
        const soltarLaSuya = retenerLaLectura(m);
        await llenar(m);
        await escribir(m, 'Precio', '65');
        await agregar(m);
        await soltarElCierre();
        await soltarLaSuya();
        await loDice(YA_ESTA);
        expect(precios(m)).toEqual([21, 60]);
      });
    });

    // @ac AC-47.5
    it('agregar otro mientras se busca el primero no pinta ninguno dos veces', async () => {
      const m = await crearSinSaber();
      const soltar = retenerLaLectura(m);
      await descartar(m);
      await llenar(m, 'Volcán');
      await agregar(m);
      await cerrada();
      await soltar();
      expect(await screen.findAllByRole('button', EDITAR)).toHaveLength(1);
      expect(screen.getAllByRole('button', { name: 'Editar Volcán' })).toHaveLength(1);
      expect(nombres(m)).toEqual(['Mole negro', 'Gringa', 'Volcán']);
    });

    // @ac AC-47.5
    it('ni si la búsqueda trae al otro antes de que conteste su alta', async () => {
      const m = await crearSinSaber();
      const { crearPlatillo, listarPlatillos } = m.sim.servicio;
      let leer = () => {};
      let contestar = () => {};
      m.sim.servicio.listarPlatillos = async (...a) => {
        await new Promise<void>((sigue) => (leer = sigue));
        return listarPlatillos(...a);
      };
      m.sim.servicio.crearPlatillo = async (...a) => {
        const creado = await crearPlatillo(...a);
        await new Promise<void>((sigue) => (contestar = sigue));
        return creado;
      };
      await descartar(m); // empieza a buscar la Gringa
      await llenar(m, 'Volcán');
      await agregar(m);
      await act(async () => leer()); // y ya trae los dos
      expect(await screen.findAllByRole('button', { ...EDITAR, hidden: true })).toHaveLength(1);
      await act(async () => contestar());
      await cerrada();
      expect(screen.getAllByRole('button', { name: 'Editar Volcán' })).toHaveLength(1);
    });

    /** Se busca la Gringa, y mientras otra alta tampoco contesta. La búsqueda se hizo antes: no trae el Volcán. */
    async function otroEnDuda() {
      const m = await crearSinSaber();
      const soltar = retenerLaLectura(m);
      await descartar(m);
      perderElAlta(m);
      await llenar(m, 'Volcán');
      await agregar(m);
      await loDice(SIN_SABER_NUEVO);
      return { m, soltar };
    }

    // @ac AC-47.5
    it('otro que queda en duda mientras se busca el primero no se olvida: no se crea dos veces', async () => {
      const { m, soltar } = await otroEnDuda();
      await soltar();
      expect(await screen.findAllByRole('button', { ...EDITAR, hidden: true })).toHaveLength(1);
      await agregar(m);
      await cerrada();
      expect(nombres(m)).toEqual(['Mole negro', 'Gringa', 'Volcán']);
    });

    // @ac AC-47.5
    it('y si su hoja se cierra antes de que termine esa búsqueda, también aparece', async () => {
      const { m, soltar } = await otroEnDuda();
      await descartar(m);
      expect(await screen.findAllByRole('button', { name: 'Editar Volcán' })).toHaveLength(1);
      await soltar();
      expect(screen.getAllByRole('button', EDITAR)).toHaveLength(1);
      expect(screen.getAllByRole('button', { name: 'Editar Volcán' })).toHaveLength(1);
    });

    // @ac AC-47.5
    it('y si ese otro sí se aclara, el primero, que nadie había podido ver, aparece también', async () => {
      const m = await crearSinSaber();
      m.sim.errores.listarPlatillos = SIN_RED();
      await descartar(m);
      await screen.findByText(/No sabemos si se agregó «Gringa»/);
      delete m.sim.errores.listarPlatillos;
      perderElAlta(m);
      await llenar(m, 'Volcán');
      await agregar(m);
      await loDice(SIN_SABER_NUEVO);
      await agregar(m);
      await cerrada();
      expect(screen.getAllByRole('button', EDITAR)).toHaveLength(1);
      expect(screen.getAllByRole('button', { name: 'Editar Volcán' })).toHaveLength(1);
      expect(screen.queryByText(/No sabemos si se agregó/)).not.toBeInTheDocument();
    });

    // @ac AC-47.5
    it('una búsqueda que falla cuando otra ya lo encontró no deja un aviso', async () => {
      const m = await crearSinSaber();
      const real = m.sim.servicio.listarPlatillos;
      let fallar = () => {};
      m.sim.servicio.listarPlatillos = async () => {
        m.sim.servicio.listarPlatillos = real;
        await new Promise<void>((sigue) => (fallar = sigue));
        throw SIN_RED();
      };
      await descartar(m);
      perderElAlta(m);
      await llenar(m, 'Volcán');
      await agregar(m);
      await loDice(SIN_SABER_NUEVO);
      await descartar(m);
      expect(await screen.findAllByRole('button', EDITAR)).toHaveLength(1);
      await act(async () => fallar());
      expect(screen.queryByText(/No sabemos si se agregó/)).not.toBeInTheDocument();
    });

    // @ac AC-47.5
    it('un «no» del servidor no deja nada en duda: al cerrar no se busca', async () => {
      const m = await montarUno();
      m.sim.fallar('crearPlatillo', new ErrorApi(409, 'CONFLICTO', 'Eso no se puede.'));
      await llenar(m);
      await agregar(m);
      await loDice('Eso no se puede.');
      const lecturas = m.sim.llamadasDe('listarPlatillos').length;
      await m.u.click(within(hoja()).getByRole('button', { name: 'Cancelar' }));
      expect(hoja()).toHaveTextContent('Lo que escribiste no se ha guardado.');
      await m.u.click(within(hoja()).getByRole('button', { name: 'Descartar' }));
      await cerrada();
      expect(m.sim.llamadasDe('listarPlatillos')).toHaveLength(lecturas);
    });

    // @ac AC-47.5
    it('con la carta vacía el aviso también se ve', async () => {
      const m = await montarUno([]);
      perderElAlta(m);
      await llenar(m);
      await agregar(m);
      await loDice(SIN_SABER_NUEVO);
      m.sim.errores.listarPlatillos = SIN_RED();
      await descartar(m);
      const aviso = await screen.findByRole('alert');
      expect(aviso).toHaveTextContent('No sabemos si se agregó «Gringa».');
      delete m.sim.errores.listarPlatillos;
      await m.u.click(within(aviso).getByRole('button', { name: 'Reintentar' }));
      expect(await screen.findAllByRole('button', EDITAR)).toHaveLength(1);
    });

    // @ac AC-47.5
    it('y si se cerró con la petición en camino', async () => {
      let soltar = () => {};
      const m = await mandarSinSaber(new Promise((r) => (soltar = r)));
      await m.u.keyboard('{Escape}');
      const boton = within(hoja()).queryByRole('button', { name: 'Descartar' });
      if (boton) await m.u.click(boton);
      await cerrada();
      expect(screen.queryByRole('button', EDITAR)).not.toBeInTheDocument();
      await act(async () => soltar());
      expect(await screen.findAllByRole('button', EDITAR)).toHaveLength(1);
    });

    // @ac AC-47.5
    it('sin red para verlo, lo dice', async () => {
      const m = await crearSinSaber();
      m.sim.errores.listarPlatillos = SIN_RED();
      await descartar(m);
      const aviso = await screen.findByRole('alert');
      expect(aviso).toHaveTextContent('No sabemos si se agregó «Gringa».');
      delete m.sim.errores.listarPlatillos;
      await m.u.click(within(aviso).getByRole('button', { name: 'Reintentar' }));
      expect(await screen.findAllByRole('button', EDITAR)).toHaveLength(1);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  // @ac AC-47.5
  it('si se cierra con el guardado en camino, espera a saber en qué quedó', async () => {
    const m = await abrir({ ...MOLE, precio: 100 });
    const real = m.sim.servicio.cambiarPlatillo.bind(m.sim.servicio);
    let perderla = () => {};
    m.sim.servicio.cambiarPlatillo = async (id, c) => {
      await real(id, c);
      return new Promise((_si, no) => (perderla = () => no(SIN_RED())));
    };
    await escribir(m, 'Precio', '120');
    await guardar(m);
    await m.u.keyboard('{Escape}');
    const descartar = within(hoja()).queryByRole('button', { name: 'Descartar' });
    if (descartar) await m.u.click(descartar);
    await cerrada();
    expect(screen.getByText('$100.00')).toBeInTheDocument();
    await act(async () => perderla());
    expect(await screen.findByText('$120.00')).toBeInTheDocument();
  });

  describe('con dos platillos', () => {
    const abrirLa = async (m: M, nombre: string) => {
      await m.u.click(screen.getByRole('button', { name: `Editar ${nombre}` }));
      await screen.findByRole('dialog');
    };
    async function montarDos() {
      const m = montarMenu({ platillos: [platilloDe(1, { ...MOLE, precio: 100 }), platilloDe(2, { nombre: 'Gringa', precio: 60 })] });
      await screen.findByRole('heading', { name: /^Tacos/ });
      return m;
    }
    /** Cambia el precio, se aplica, la respuesta se pierde y se cierra sin red para verlo. */
    async function cerrarSinSaber(m: M, nombre: string, precio: string) {
      delete m.sim.errores.listarPlatillos;
      perder(m);
      await abrirLa(m, nombre);
      await escribir(m, 'Precio', precio);
      await guardar(m);
      await loDice(NO_SABEMOS);
      m.sim.errores.listarPlatillos = SIN_RED();
      await cancelar(m);
    }
    const avisos = () => screen.queryAllByRole('alert').map((x) => x.textContent);
    const DE = (nombre: string) => `No sabemos si se guardó lo último que cambiaste en «${nombre}».Reintentar`;

    // @ac AC-47.5
    it('cada uno tiene su aviso, y otra acción no lo borra', async () => {
      const m = await montarDos();
      await cerrarSinSaber(m, 'Mole negro', '120');
      await waitFor(() => expect(avisos()).toEqual([DE('Mole negro')]));
      await cerrarSinSaber(m, 'Gringa', '70');
      await waitFor(() => expect(avisos()).toEqual([DE('Mole negro'), DE('Gringa')]));

      const reintentar = () => m.u.click(within(screen.getAllByRole('alert')[0]!).getByRole('button', { name: 'Reintentar' }));
      await reintentar(); // sigue sin red
      expect(avisos()).toEqual([DE('Mole negro'), DE('Gringa')]);

      m.sim.fallar('cambiarPlatillo', new ErrorApi(409, 'CONFLICTO', 'Eso no se puede.'));
      pasaUnRato(); // el aviso acaba de mover las filas
      await m.u.click(screen.getByRole('switch', { name: 'Disponible: Gringa' }));
      await waitFor(() => expect(avisos()).toHaveLength(3));

      delete m.sim.errores.listarPlatillos;
      await reintentar();
      expect(await screen.findByText('$120.00')).toBeInTheDocument();
      expect(avisos()[0]).toBe(DE('Gringa'));
      expect(screen.getByText('$60.00')).toBeInTheDocument(); // el otro sigue sin saberse
    });

    // @ac AC-47.5
    it('mientras vuelve a leer lo dice, y no pregunta dos veces', async () => {
      const m = await montarDos();
      await cerrarSinSaber(m, 'Mole negro', '120');
      const boton = await screen.findByRole('button', { name: 'Reintentar' });
      delete m.sim.errores.listarPlatillos;
      const real = m.sim.servicio.listarPlatillos.bind(m.sim.servicio);
      let soltar = () => {};
      const contesta = new Promise<void>((sigue) => (soltar = sigue));
      m.sim.servicio.listarPlatillos = async (...a) => {
        await contesta;
        return real(...a);
      };
      const lecturas = m.sim.llamadasDe('listarPlatillos').length;
      await m.u.click(boton);
      expect(boton).toHaveAttribute('aria-busy', 'true');
      await m.u.click(boton);
      await act(async () => soltar());
      expect(await screen.findByText('$120.00')).toBeInTheDocument();
      expect(m.sim.llamadasDe('listarPlatillos')).toHaveLength(lecturas + 1);
    });

    // @ac AC-47.5
    it('se quita solo si después sí se guarda', async () => {
      const m = await montarDos();
      await cerrarSinSaber(m, 'Mole negro', '120');
      await waitFor(() => expect(avisos()).toHaveLength(1));
      delete m.sim.errores.listarPlatillos;
      await abrirLa(m, 'Mole negro');
      await escribir(m, 'Precio', '130');
      await guardar(m);
      await cerrada();
      expect(avisos()).toEqual([]);
      expect(await screen.findByText('$130.00')).toBeInTheDocument();
    });

    // @ac AC-47.5
    it('un guardado que contesta tarde no cierra la hoja que se abrió después', async () => {
      const m = await montarDos();
      const real = m.sim.servicio.cambiarPlatillo.bind(m.sim.servicio);
      let soltar = () => {};
      const contesta = new Promise<void>((sigue) => (soltar = sigue));
      m.sim.servicio.cambiarPlatillo = async (id, c) => {
        const respuesta = await real(id, c);
        await contesta;
        return respuesta;
      };
      await abrirLa(m, 'Mole negro');
      await escribir(m, 'Precio', '120');
      await guardar(m);
      await m.u.keyboard('{Escape}');
      const descartar = within(hoja()).queryByRole('button', { name: 'Descartar' });
      if (descartar) await m.u.click(descartar);
      await cerrada();

      await abrirLa(m, 'Gringa');
      await escribir(m, 'Descripción', 'Recién escrito');
      await act(async () => soltar());
      expect(await screen.findByText('$120.00')).toBeInTheDocument(); // el guardado sí terminó
      expect(campo('Descripción')).toHaveValue('Recién escrito');
    });
  });

  // @ac AC-47.5
  it('sin nada en duda, cerrar no relee', async () => {
    const m = await abrir();
    const lecturas = m.sim.llamadasDe('listarPlatillos').length;
    await m.u.click(within(hoja()).getByRole('button', { name: 'Cancelar' }));
    await cerrada();
    expect(m.sim.llamadasDe('listarPlatillos')).toHaveLength(lecturas);
  });

  /** Una hoja con algo en duda que se cierra: cada campo que cambió se ve en la lista. */
  // @ac AC-47.5
  it.each<[campo: string, cambia: (m: M) => Promise<unknown>, seVe: () => Promise<unknown>]>([
    ['el nombre', (m) => escribir(m, 'Nombre', 'Mole de la casa'), () => screen.findByRole('button', { name: 'Editar Mole de la casa' })],
    [
      'la descripción',
      (m) => escribir(m, 'Descripción', 'Con pollo'),
      // Sin mayonesa en el texto, ya no hay qué revisar.
      () => waitFor(() => expect(screen.queryByRole('list', { name: 'Platillos por revisar' })).not.toBeInTheDocument()),
    ],
    [
      'la categoría',
      (m) => m.u.selectOptions(categoria(), 'Postres'),
      async () => within(await screen.findByRole('region', { name: /^Postres/ })).getByRole('button', { name: /^Editar Mole/ }),
    ],
  ])('la lista enseña %s que sí quedó', async (_, cambia, seVe) => {
    const m = await abrir({ ...MOLE, descripcion: 'Con mayonesa' });
    expect(screen.getByRole('list', { name: 'Platillos por revisar', hidden: true })).toBeInTheDocument();
    perder(m);
    await cambia(m);
    if (chips().includes('Huevo')) await quitar(m, 'Huevo');
    await guardar(m);
    if (within(hoja()).queryByText(NO_SABEMOS) === null) await guardar(m);
    await loDice(NO_SABEMOS);
    await cancelar(m);
    await seVe();
  });
});

describe('T-4.82 · un servidor que contesta que no, o que no contesta', () => {
  // @ac AC-47.5
  it('si con algo en duda la relectura contesta que no, se dice eso y nada más', async () => {
    const m = await abrir();
    perder(m);
    await quitar(m, 'Cacahuate');
    await guardar(m);
    await loDice(NO_SABEMOS);
    m.sim.errores.listarPlatillos = new ErrorApi(403, 'SIN_PERMISO', 'Ya no puedes editar esta carta.');
    await guardar(m);
    await loDice('Ya no puedes editar esta carta.');
    expect(cambios(m)).toHaveLength(1);
  });

  /** Lo que se pide desde ahora no contesta. */
  const callar = (m: M, metodo: 'listarPlatillos' | 'crearPlatillo') =>
    void Object.assign(m.sim.servicio, { [metodo]: () => new Promise(() => {}) });
  async function trasElPlazo(toca: () => HTMLElement, todavia: () => void) {
    pasaUnRato();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(toca());
      await act(() => vi.advanceTimersByTimeAsync(14_000));
      todavia();
      await act(() => vi.advanceTimersByTimeAsync(1_100));
    } finally {
      vi.useRealTimers();
    }
  }
  const boton = (nombre: string) => within(hoja()).getByRole('button', { name: nombre });

  // @ac AC-47.5
  it('al guardar, la relectura espera 15 s como mucho y devuelve el botón', async () => {
    const m = await abrir();
    await quitar(m, 'Cacahuate');
    callar(m, 'listarPlatillos');
    await trasElPlazo(
      () => boton('Guardar cambios'),
      () => expect(boton('Guardar cambios')).toHaveAttribute('aria-busy', 'true'),
    );
    await loDice('Carta tardó demasiado en responder. Inténtalo de nuevo.');
    expect(boton('Guardar cambios')).toBeEnabled();
    expect(boton('Guardar cambios')).not.toHaveAttribute('aria-busy', 'true');
  });

  // @ac AC-47.5
  it('al cerrar, también, y deja el aviso', async () => {
    const m = await abrir();
    perder(m);
    await quitar(m, 'Cacahuate');
    await guardar(m);
    await loDice(NO_SABEMOS);
    callar(m, 'listarPlatillos');
    await m.u.click(boton('Cancelar'));
    await trasElPlazo(
      () => boton('Descartar'),
      () => expect(screen.queryByRole('alert')).not.toBeInTheDocument(),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('No sabemos si se guardó lo último que cambiaste en «Mole negro».');
  });

  describe('un platillo nuevo', () => {
    const NUEVO = 'Carta tardó demasiado en responder. Inténtalo de nuevo. No sabemos si se guardó. Toca «Agregar platillo» otra vez para asegurarte.';
    async function lleno() {
      const m = montarMenu({ platillos: [platilloDe(1, MOLE)] });
      await screen.findByRole('heading', { name: /^Tacos/ });
      await m.u.click(screen.getByRole('button', { name: 'Agregar platillo' }));
      await screen.findByRole('dialog');
      await m.u.type(campo('Nombre'), 'Gringa');
      await m.u.type(campo('Precio'), '60');
      return m;
    }
    const agregarYEsperar = () =>
      trasElPlazo(
        () => boton('Agregar platillo'),
        () => expect(boton('Agregar platillo')).toHaveAttribute('aria-busy', 'true'),
      );

    // @ac AC-47.5
    it('el alta, igual', async () => {
      const m = await lleno();
      callar(m, 'crearPlatillo');
      await agregarYEsperar();
      await loDice(NUEVO);
      expect(boton('Agregar platillo')).toBeEnabled();
    });

    // @ac AC-47.5
    it('y ver si ya se creó, al tocar otra vez o al cerrar', async () => {
      const m = await lleno();
      m.sim.fallar('crearPlatillo', SIN_RED());
      await agregarSinMas(m);
      await loDice(/^No pudimos conectar\./);
      callar(m, 'listarPlatillos');
      await agregarYEsperar();
      await loDice(NUEVO);
      await m.u.click(boton('Cancelar'));
      await trasElPlazo(
        () => boton('Descartar'),
        () => expect(screen.queryByRole('alert')).not.toBeInTheDocument(),
      );
      expect(await screen.findByRole('alert')).toHaveTextContent('No sabemos si se agregó «Gringa».');
    });
    const agregarSinMas = (m: M) => m.u.click(boton('Agregar platillo'));
  });

  // @ac AC-47.9
  it('con una respuesta de la lista en camino, la hoja no guarda encima: espera', async () => {
    const m = montarMenu({ platillos: [platilloDe(1, { ...MOLE, descripcion: 'Con mayonesa', precio: 100 })] });
    await screen.findByRole('heading', { name: /^Tacos/ });
    pasaUnRato();
    const real = m.sim.servicio.cambiarPlatillo.bind(m.sim.servicio);
    let soltar = () => {};
    m.sim.servicio.cambiarPlatillo = async (...a) => {
      m.sim.servicio.cambiarPlatillo = real;
      const respuesta = await real(...a);
      await new Promise<void>((sigue) => (soltar = sigue));
      return respuesta;
    };
    await m.u.click(screen.getByRole('button', { name: 'Marcar Huevo: Mole negro' }));
    await waitFor(() => expect(cambios(m)).toHaveLength(1));
    await abrirHoja(m);
    await escribir(m, 'Precio', '120');
    await m.u.tab();
    await guardar(m);
    if (within(hoja()).queryByText(/Espera un momento/) === null) await guardar(m);
    await loDice('Espera un momento: se está guardando otro cambio.');
    expect(cambios(m)).toHaveLength(1);
    await act(async () => soltar());
    await guardar(m);
    await cerrada();
    expect(base(m)).toMatchObject({ precio: 120, alergenos: ['cacahuate', 'ajonjoli', 'huevo'] });
  });
});
