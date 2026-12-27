// T-4.82, vuelta adversarial: al tocar «Guardar cambios», o queda en la base lo que la hoja enseña, o la hoja se queda abierta y lo dice.
// Aquí, cuando la respuesta de un guardado se pierde y cuando el dueño quita algo y lo vuelve a poner (Spec 009, reglas 5 a 8).
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { platilloDe } from '../../mocks/servicioMenuSimulado';
import type { CambiosPlatillo, Platillo } from './tipos';
import { montarMenu, pararElReloj } from './utilesPrueba';

type M = ReturnType<typeof montarMenu>;

let avanzar: (ms: number) => void;
beforeEach(() => {
  avanzar = pararElReloj();
});
afterEach(() => vi.restoreAllMocks());
const pasaUnRato = () => avanzar(600);

const MOLE: Partial<Platillo> = { nombre: 'Mole negro', descripcion: 'Con pato', alergenos: ['cacahuate', 'ajonjoli'] };
const SIN_SABER = 'No sabemos si se guardó. Toca «Guardar cambios» otra vez para asegurarte.';
const NO_SABEMOS = `No pudimos conectar. ${SIN_SABER}`;
const SIN_RED = () => new ErrorApi(0, 'SIN_RED', 'No pudimos conectar.');

const abrirHoja = async (m: M) => {
  await m.u.click(screen.getByRole('button', { name: /^Editar / }));
  await screen.findByRole('dialog');
};
async function abrir(parche: Partial<Platillo> = MOLE) {
  const m = montarMenu({ platillos: [platilloDe(1, parche)] });
  await screen.findByRole('heading', { name: /^Tacos/ });
  pasaUnRato();
  await abrirHoja(m);
  return m;
}
const base = (m: M) => m.sim.platillos[0]!;
const hoja = () => screen.getByRole('dialog');
const categoria = () => within(hoja()).getByRole('combobox', { name: 'Categoría' });
const campo = (nombre: string) => within(hoja()).getByRole('textbox', { name: nombre });
const chips = (lista = 'Alérgenos') =>
  within(within(hoja()).getByRole('list', { name: lista }))
    .queryAllByRole('listitem')
    .map((li) => li.textContent!.replace('×', ''));
const cambios = (m: M) => m.sim.llamadasDe('cambiarPlatillo').map((l) => l.argumentos[1] as CambiosPlatillo);
const cerrada = () => waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
const quitar = (m: M, nombre: string) => m.u.click(within(hoja()).getByRole('button', { name: new RegExp(`Quitar.*${nombre}`, 'i') }));
const poner = (m: M, nombre: string, lista = 'Alérgenos') => m.u.type(campo(lista), `${nombre}{Enter}`);
async function escribir(m: M, nombre: string, texto: string) {
  await m.u.clear(campo(nombre));
  if (texto) await m.u.type(campo(nombre), texto);
}
async function guardar(m: M) {
  pasaUnRato();
  await m.u.click(within(hoja()).getByRole('button', { name: 'Guardar cambios' }));
}
const loDice = async (texto: string) => expect(await within(hoja()).findByText(texto)).toBeInTheDocument();

/**
 * La respuesta del próximo guardado no llega. `antes`: el cambio sí se aplicó; `nunca`: no; `tarde`: se aplica después de la siguiente
 * lectura, justo antes de que salga el siguiente guardado.
 */
function perder(m: M, seAplica: 'antes' | 'nunca' | 'tarde' = 'antes', error: unknown = SIN_RED()) {
  const real = m.sim.servicio.cambiarPlatillo.bind(m.sim.servicio);
  let perdida = false;
  let enCamino: (() => Promise<unknown>) | null = null;
  m.sim.servicio.cambiarPlatillo = async (id, c) => {
    if (!perdida) {
      perdida = true;
      if (seAplica === 'antes') await real(id, c);
      if (seAplica === 'tarde') enCamino = () => real(id, c);
      throw error;
    }
    await enCamino?.();
    enCamino = null;
    return real(id, c);
  };
}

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
  it('un «No lo lleva», igual: la otra lo marcó y aquí se marca y se vuelve a quitar', async () => {
    const no = [{ alergeno: 'huevo', trozo: 'Con mayonesa' }];
    const m = await abrir({ nombre: 'Esquites', descripcion: 'Con mayonesa', no_lo_lleva: no });
    Object.assign(base(m), { alergenos: ['huevo'], no_lo_lleva: [] });
    await poner(m, 'Huevo');
    await quitar(m, 'Huevo');
    await guardar(m);
    await cerrada();
    expect(base(m)).toMatchObject({ alergenos: [], no_lo_lleva: no });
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
  it('sin red para verlo, lo dice; y si se abre otra vez, lo que se ve es lo que se guarda', async () => {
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
    expect(chips()).toEqual(['Cacahuate', 'Ajonjolí']);
    await escribir(m, 'Precio', '120');
    await guardar(m);
    await cerrada();
    expect(base(m)).toMatchObject({ precio: 120, alergenos: ['ajonjoli', 'cacahuate'] });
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

  /** La lectura que se hace al cerrar no contesta hasta que se suelta, con lo que había al pedirla. */
  function retenerLaLectura(m: M) {
    const real = m.sim.servicio.listarPlatillos.bind(m.sim.servicio);
    let soltar = () => {};
    m.sim.servicio.listarPlatillos = async (...a) => {
      m.sim.servicio.listarPlatillos = real;
      const leido = structuredClone(await real(...a));
      await new Promise<void>((r) => (soltar = r));
      return leido;
    };
    return () => act(async () => soltar());
  }

  // @ac AC-47.5
  it('esa lectura no pinta encima de lo que ya guardó otra hoja', async () => {
    const m = await abrir({ ...MOLE, precio: 100 });
    perder(m);
    await escribir(m, 'Precio', '120');
    await guardar(m);
    await loDice(NO_SABEMOS);
    const soltar = retenerLaLectura(m);
    await cancelar(m);
    await abrirHoja(m);
    await escribir(m, 'Precio', '140');
    await guardar(m);
    await cerrada();
    await soltar();
    expect(screen.getByText('$140.00')).toBeInTheDocument();
  });

  // @ac AC-47.9
  it('ni encima de lo que se contestó en la lista mientras tanto', async () => {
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
    /** Se crea, y la respuesta no llega. `cuando`: hasta entonces sigue en camino. */
    async function mandarSinSaber(cuando: Promise<void> = Promise.resolve()) {
      const m = montarMenu({ platillos: [platilloDe(1, MOLE)] });
      await screen.findByRole('heading', { name: /^Tacos/ });
      const real = m.sim.servicio.crearPlatillo.bind(m.sim.servicio);
      m.sim.servicio.crearPlatillo = async (rid, datos) => {
        m.sim.servicio.crearPlatillo = real;
        await real(rid, datos);
        await cuando;
        throw SIN_RED();
      };
      await m.u.click(screen.getByRole('button', { name: 'Agregar platillo' }));
      await screen.findByRole('dialog');
      await m.u.type(campo('Nombre'), 'Gringa');
      await m.u.type(campo('Precio'), '60');
      await agregar(m);
      return m;
    }
    async function crearSinSaber() {
      const m = await mandarSinSaber();
      await loDice('No pudimos conectar.');
      return m;
    }
    const agregar = (m: M) => m.u.click(within(hoja()).getByRole('button', { name: 'Agregar platillo' }));
    const descartar = async (m: M) => {
      await m.u.click(within(hoja()).getByRole('button', { name: 'Cancelar' }));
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
    it('y también si después se agrega con otro nombre', async () => {
      const m = await crearSinSaber();
      await escribir(m, 'Nombre', 'Gringa de pastor');
      await agregar(m);
      await cerrada();
      expect(await screen.findAllByRole('button', EDITAR)).toHaveLength(1);
      expect(screen.getAllByRole('button', { name: 'Editar Gringa de pastor' })).toHaveLength(1);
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
    it.each(['Gringa', 'Mole negro'])('un guardado que contesta tarde no cierra la hoja que se abrió después: %s', async (otra) => {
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

      await abrirLa(m, otra);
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
});
