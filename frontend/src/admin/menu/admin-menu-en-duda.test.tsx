/**
 * Un guardado sin respuesta clara deja lo mandado **en duda** (T-4.122): el servidor pudo aplicarlo. Lo que el dueño
 * vuelve a poner se vuelve a mandar aunque se vea como al abrir, y cerrar la hoja vuelve a leer el menú.
 * Cada caso mira la base simulada (`sim.platillos`), no sólo la pantalla.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { platillosSemilla, uuid } from '../../mocks/servicioMenuSimulado';
import type { CambiosPlatillo, Platillo } from './tipos';
import { montarMenu, pararElReloj } from './utilesPrueba';

afterEach(() => vi.restoreAllMocks());

const MOLE: Platillo = {
  ...platillosSemilla[0]!,
  nombre: 'Mole negro',
  descripcion: 'Con pollo',
  precio: 85,
  alergenos: ['ajonjoli', 'cacahuate'],
  etiquetas: ['picante'],
};

const SIN_CONEXION = () => new ErrorApi(0, 'SIN_CONEXION', 'No pudimos conectar.');

type Montaje = Awaited<ReturnType<typeof cargada>>;

async function cargada(parche: Partial<Platillo> = {}) {
  const m = montarMenu({ platillos: [{ ...MOLE, ...parche }, ...platillosSemilla.slice(1)] });
  await screen.findByRole('heading', { name: /^Tacos/ });
  return m;
}

/** El servidor aplica el primer cambio y su respuesta no llega. */
function perderRespuesta(m: Montaje, metodo: 'cambiarPlatillo' | 'crearPlatillo' = 'cambiarPlatillo', error = SIN_CONEXION()) {
  const deVerdad = m.sim.servicio[metodo] as (...a: unknown[]) => Promise<Platillo>;
  let falta = true;
  (m.sim.servicio as unknown as Record<string, unknown>)[metodo] = async (...argumentos: unknown[]) => {
    const respuesta = await deVerdad(...argumentos);
    if (!falta) return respuesta;
    falta = false;
    throw error;
  };
}

const enLaBase = (m: Montaje) => m.sim.platillos.find((p) => p.id === uuid(101))!;
const cambiosMandados = (m: Montaje) => m.sim.llamadasDe('cambiarPlatillo').map((l) => l.argumentos[1] as CambiosPlatillo);

async function abrir(m: Montaje, nombre = 'Mole negro') {
  await m.u.click(screen.getByRole('button', { name: `Editar ${nombre}` }));
  return screen.findByRole('dialog', { name: 'Editar platillo' });
}
const campo = (h: HTMLElement, nombre: string) => within(h).getByRole('textbox', { name: nombre });

async function escribir(m: Montaje, h: HTMLElement, nombre: string, valor: string) {
  await m.u.clear(campo(h, nombre));
  if (valor) await m.u.type(campo(h, nombre), valor);
}
const guardar = (m: Montaje, h: HTMLElement) => m.u.click(within(h).getByRole('button', { name: 'Guardar cambios' }));
const cerrada = () => waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

/** Guarda y espera a que la hoja diga lo que contestó, con la hoja abierta. */
async function guardarYFallar(m: Montaje, h: HTMLElement, mensaje: string | RegExp = 'No pudimos conectar.') {
  await guardar(m, h);
  await waitFor(() => expect(h).toHaveTextContent(mensaje));
}

const quitarCacahuate = (m: Montaje, h: HTMLElement) =>
  m.u.click(within(h).getByRole('button', { name: 'Quitar Cacahuate de alérgenos' }));
const ponerCacahuate = (m: Montaje, h: HTMLElement) => m.u.type(campo(h, 'Alérgenos'), 'cacahuate{Enter}');

const fila = (nombre = 'Mole negro') => screen.getByRole('button', { name: `Editar ${nombre}` }).closest('li')!;
const lecturas = (m: Montaje) => m.sim.llamadasDe('listarCategorias').length;

describe('lo que quedó en duda se vuelve a mandar (T-4.122)', () => {
  // @ac AC-16.1
  it('el alérgeno que se quitó sin respuesta y se vuelve a poner queda en la base', async () => {
    const m = await cargada();
    perderRespuesta(m);
    const h = await abrir(m);
    await quitarCacahuate(m, h);
    await guardarYFallar(m, h);
    expect(enLaBase(m).alergenos).toEqual(['ajonjoli']); // el servidor sí lo aplicó

    await ponerCacahuate(m, h);
    await guardar(m, h);
    await cerrada();
    expect(enLaBase(m).alergenos).toEqual(['ajonjoli', 'cacahuate']);
    expect(cambiosMandados(m)[1]).toEqual({ alergenos: ['ajonjoli', 'cacahuate'] });
  });

  // @ac AC-16.1
  it('el precio que se regresa al de antes es el que se cobra', async () => {
    const m = await cargada();
    perderRespuesta(m);
    const h = await abrir(m);
    await escribir(m, h, 'Precio', '58');
    await guardarYFallar(m, h);
    expect(enLaBase(m).precio).toBe(58);

    await escribir(m, h, 'Precio', '85');
    await guardar(m, h);
    await cerrada();
    expect(enLaBase(m).precio).toBe(85);
    expect(within(fila()).getByText('$85.00')).toBeInTheDocument();
  });

  // @ac AC-16.1
  it.each([
    ['otra vez lo mismo', '58', 58],
    ['un tercer precio', '70', 70],
  ])('el reintento manda lo que se ve en la hoja, no lo que había al abrirla: %s', async (_, escrito, queda) => {
    const m = await cargada();
    perderRespuesta(m);
    const h = await abrir(m);
    await escribir(m, h, 'Precio', '58');
    await guardarYFallar(m, h);

    await escribir(m, h, 'Precio', escrito);
    await guardar(m, h);
    await cerrada();
    expect(enLaBase(m).precio).toBe(queda);
    expect(cambiosMandados(m)[1]).toEqual({ precio: queda });
  });

  // @ac AC-16.1
  it.each<[keyof CambiosPlatillo, (m: Montaje, h: HTMLElement) => Promise<unknown>, (m: Montaje, h: HTMLElement) => Promise<unknown>]>([
    ['nombre', (m, h) => escribir(m, h, 'Nombre', 'Mole rojo'), (m, h) => escribir(m, h, 'Nombre', 'Mole negro')],
    ['descripcion', (m, h) => escribir(m, h, 'Descripción', ''), (m, h) => escribir(m, h, 'Descripción', 'Con pollo')],
    [
      'categoria_id',
      (m, h) => m.u.selectOptions(within(h).getByRole('combobox', { name: 'Categoría' }), 'Postres'),
      (m, h) => m.u.selectOptions(within(h).getByRole('combobox', { name: 'Categoría' }), 'Tacos'),
    ],
    [
      'etiquetas',
      (m, h) => m.u.click(within(h).getByRole('button', { name: 'Quitar Picante de etiquetas' })),
      (m, h) => m.u.type(campo(h, 'Etiquetas'), 'picante{Enter}'),
    ],
  ])('%s: lo que se regresa también viaja', async (clave, cambiar, regresar) => {
    const m = await cargada();
    perderRespuesta(m);
    const h = await abrir(m);
    await cambiar(m, h);
    await guardarYFallar(m, h);
    expect(enLaBase(m)[clave as keyof Platillo]).not.toEqual(MOLE[clave as keyof Platillo]);

    await regresar(m, h);
    await guardar(m, h);
    await cerrada();
    expect(enLaBase(m)[clave as keyof Platillo]).toEqual(MOLE[clave as keyof Platillo]);
    expect(cambiosMandados(m)[1]).toEqual({ [clave]: MOLE[clave as keyof Platillo] });
  });

  // @ac AC-16.1 AC-47.15
  it('que_lleva: lo que se regresa también viaja', async () => {
    const m = await cargada({ que_lleva: 'chile ancho' });
    perderRespuesta(m);
    const h = await abrir(m);
    await escribir(m, h, '¿Qué lleva?', 'pasilla');
    await guardarYFallar(m, h);
    expect(enLaBase(m).que_lleva).toBe('pasilla');

    await escribir(m, h, '¿Qué lleva?', 'chile ancho');
    await guardar(m, h);
    await cerrada();
    expect(enLaBase(m).que_lleva).toBe('chile ancho');
    expect(cambiosMandados(m)[1]).toEqual({ que_lleva: 'chile ancho' });
  });

  // @ac AC-16.1 AC-47.6
  it('no_lo_lleva: lo que se regresa también viaja', async () => {
    const avanzar = pararElReloj(); // recién cambiado un aviso, «Guardar cambios» no responde a un toque pegado
    const m = await cargada({ descripcion: 'Con cacahuate', no_lo_lleva: [] });
    perderRespuesta(m);
    const h = await abrir(m);
    await quitarCacahuate(m, h); // el texto lo nombra: quitarlo es decir «No lo lleva»
    avanzar(600);
    await guardarYFallar(m, h);
    expect(enLaBase(m)).toMatchObject({ alergenos: ['ajonjoli'], no_lo_lleva: [{ alergeno: 'cacahuate' }] });

    await ponerCacahuate(m, h);
    avanzar(600);
    await guardar(m, h);
    await cerrada();
    expect(enLaBase(m)).toMatchObject({ alergenos: ['ajonjoli', 'cacahuate'], no_lo_lleva: [] });
    expect(cambiosMandados(m)[1]).toEqual({ alergenos: ['ajonjoli', 'cacahuate'], no_lo_lleva: [] });
  });

  // @ac AC-16.1
  it.each([
    [500, 'ERROR_INTERNO'],
    [503, 'SERVICIO_OCUPADO'],
    [429, 'DEMASIADAS_PETICIONES'],
    [408, 'TIEMPO_AGOTADO'],
    [200, 'RESPUESTA_INVALIDA'],
  ])('un %s (%s) tampoco es un no', async (estado, codigo) => {
    const m = await cargada();
    perderRespuesta(m, 'cambiarPlatillo', new ErrorApi(estado, codigo, 'Algo falló.'));
    const h = await abrir(m);
    await quitarCacahuate(m, h);
    await guardarYFallar(m, h, 'Algo falló.');
    await ponerCacahuate(m, h);
    await guardar(m, h);
    await cerrada();
    expect(enLaBase(m).alergenos).toEqual(['ajonjoli', 'cacahuate']);
  });

  // @ac AC-16.1
  it('lo que no es un error del servidor tampoco es un no', async () => {
    const m = await cargada();
    perderRespuesta(m, 'cambiarPlatillo', new TypeError('boom') as ErrorApi);
    const h = await abrir(m);
    await quitarCacahuate(m, h);
    await guardarYFallar(m, h, 'No sabemos si se guardó.');
    await ponerCacahuate(m, h);
    await guardar(m, h);
    await cerrada();
    expect(enLaBase(m).alergenos).toEqual(['ajonjoli', 'cacahuate']);
  });

  // @ac AC-16.1
  it('un 422 es un no: lo que se regresa no vuelve a viajar', async () => {
    const m = await cargada();
    m.sim.fallar('cambiarPlatillo', new ErrorApi(422, 'PAYLOAD_INVALIDO', 'Revisa los datos.'));
    const h = await abrir(m);
    await quitarCacahuate(m, h);
    await guardarYFallar(m, h, 'Revisa los datos.');
    await ponerCacahuate(m, h);
    await guardar(m, h);
    await cerrada();
    expect(cambiosMandados(m)).toHaveLength(1);
    expect(enLaBase(m).alergenos).toEqual(['ajonjoli', 'cacahuate']);
  });

  // @ac AC-16.1
  it('la duda sigue aunque el siguiente intento reciba un 422 por otro campo', async () => {
    const m = await cargada();
    perderRespuesta(m);
    const h = await abrir(m);
    await quitarCacahuate(m, h);
    await guardarYFallar(m, h);

    m.sim.fallar('cambiarPlatillo', new ErrorApi(422, 'PAYLOAD_INVALIDO', 'Revisa los datos.'));
    await ponerCacahuate(m, h);
    await escribir(m, h, 'Precio', '90');
    await guardarYFallar(m, h, 'Revisa los datos.');
    expect(enLaBase(m).alergenos).toEqual(['ajonjoli']); // el 422 no aplicó nada

    await escribir(m, h, 'Precio', '85');
    await guardar(m, h);
    await cerrada();
    expect(enLaBase(m).alergenos).toEqual(['ajonjoli', 'cacahuate']);
    // El precio sólo viajó en un intento que recibió un no: no quedó en duda.
    expect(cambiosMandados(m)[2]).toEqual({ alergenos: ['ajonjoli', 'cacahuate'] });
  });

  // @ac AC-16.1
  it('las dudas de dos intentos se suman', async () => {
    const m = await cargada();
    m.sim.fallar('cambiarPlatillo', SIN_CONEXION(), SIN_CONEXION());
    const h = await abrir(m);
    await quitarCacahuate(m, h);
    await guardarYFallar(m, h);
    await ponerCacahuate(m, h);
    await escribir(m, h, 'Precio', '58');
    await guardarYFallar(m, h);
    await escribir(m, h, 'Precio', '85');
    await guardar(m, h);
    await cerrada();
    expect(cambiosMandados(m)[2]).toEqual({ alergenos: ['ajonjoli', 'cacahuate'], precio: 85 });
  });

  // @ac AC-16.1
  it('lo que ni salió, porque el platillo tenía otro cambio en camino, no queda en duda', async () => {
    const m = await cargada();
    const antes = lecturas(m);
    const deVerdad = m.sim.servicio.cambiarPlatillo.bind(m.sim.servicio);
    let soltar = () => {};
    const respuesta = new Promise<void>((sigue) => (soltar = sigue));
    m.sim.servicio.cambiarPlatillo = async (id, cambios) => {
      await respuesta;
      return deVerdad(id, cambios);
    };
    await m.u.click(screen.getByRole('switch', { name: 'Disponible: Mole negro' }));
    const h = await abrir(m);
    await escribir(m, h, 'Precio', '58');
    await guardarYFallar(m, h, 'se está guardando otro cambio');

    soltar();
    await waitFor(() => expect(cambiosMandados(m)).toHaveLength(1)); // el interruptor, y nada más
    await escribir(m, h, 'Precio', '85');
    await guardar(m, h);
    await cerrada();
    expect(cambiosMandados(m)).toHaveLength(1);
    expect(lecturas(m)).toBe(antes);
  });

  // @ac AC-16.1
  it('sin ninguna duda, guardar sin cambios sigue sin mandar nada ni volver a leer', async () => {
    const m = await cargada();
    const antes = lecturas(m);
    const h = await abrir(m);
    await guardar(m, h);
    await cerrada();
    expect(cambiosMandados(m)).toHaveLength(0);
    expect(lecturas(m)).toBe(antes);
  });

  // @ac AC-16.1
  it('un guardado que sale bien quita la duda: no vuelve a leer, ni en la hoja que se abre después', async () => {
    const m = await cargada();
    perderRespuesta(m);
    const antes = lecturas(m);
    let h = await abrir(m);
    await quitarCacahuate(m, h);
    await guardarYFallar(m, h);
    await guardar(m, h);
    await cerrada();

    h = await abrir(m);
    await m.u.click(within(h).getByRole('button', { name: 'Cancelar' }));
    await cerrada();
    expect(lecturas(m)).toBe(antes);
  });
});

describe('cerrar con algo en duda vuelve a leer el menú (T-4.122)', () => {
  /** Deja el precio en 58 en la base, con la respuesta perdida y la hoja abierta. */
  async function conDuda(m: Montaje) {
    perderRespuesta(m);
    const h = await abrir(m);
    await escribir(m, h, 'Precio', '58');
    await guardarYFallar(m, h);
    expect(within(fila()).getByText('$85.00')).toBeInTheDocument(); // detrás de la hoja sigue lo de antes
    return h;
  }
  const listaAlDia = () => waitFor(() => expect(within(fila()).getByText('$58.00')).toBeInTheDocument());

  // @ac AC-16.1
  it('con «Cancelar» y con la hoja como se abrió, sin preguntar si descartar', async () => {
    const m = await cargada();
    const h = await conDuda(m);
    await escribir(m, h, 'Precio', '85');
    await m.u.click(within(h).getByRole('button', { name: 'Cancelar' }));
    await cerrada();
    await listaAlDia();
  });

  // @ac AC-16.1
  it('con Escape, con la hoja como se abrió', async () => {
    const m = await cargada();
    const h = await conDuda(m);
    await escribir(m, h, 'Precio', '85');
    await m.u.keyboard('{Escape}');
    await cerrada();
    await listaAlDia();
  });

  // @ac AC-16.1
  it('con «Descartar», después de la pregunta de siempre', async () => {
    const m = await cargada();
    const h = await conDuda(m);
    await m.u.click(within(h).getByRole('button', { name: 'Cancelar' }));
    await m.u.click(await screen.findByRole('button', { name: 'Descartar' }));
    await cerrada();
    await listaAlDia();
  });

  // @ac AC-16.1
  it('un platillo nuevo que sí se creó aparece en la lista, una sola vez', async () => {
    const m = await cargada();
    perderRespuesta(m, 'crearPlatillo');
    await m.u.click(screen.getByRole('button', { name: 'Agregar platillo' }));
    const h = await screen.findByRole('dialog', { name: 'Nuevo platillo' });
    await m.u.type(campo(h, 'Nombre'), 'Gringa');
    await m.u.type(campo(h, 'Precio'), '60');
    await m.u.click(within(h).getByRole('button', { name: 'Agregar platillo' }));
    await waitFor(() => expect(h).toHaveTextContent('No pudimos conectar.'));
    expect(screen.queryByRole('button', { name: 'Editar Gringa' })).not.toBeInTheDocument();

    await m.u.click(within(h).getByRole('button', { name: 'Cancelar' }));
    await m.u.click(await screen.findByRole('button', { name: 'Descartar' }));
    await cerrada();
    expect(await screen.findAllByRole('button', { name: 'Editar Gringa' })).toHaveLength(1);
  });

  // @ac AC-16.1
  it('si esa lectura falla la lista sigue a la vista y lo dice, con «Reintentar»', async () => {
    const m = await cargada();
    const h = await conDuda(m);
    m.sim.errores.listarPlatillos = SIN_CONEXION();
    await m.u.click(within(h).getByRole('button', { name: 'Cancelar' }));
    await m.u.click(await screen.findByRole('button', { name: 'Descartar' }));
    const aviso = await screen.findByRole('alert');
    expect(aviso).toHaveTextContent('No sabemos si se guardó lo último que cambiaste en «Mole negro».');
    expect(within(fila()).getByText('$85.00')).toBeInTheDocument();
    delete m.sim.errores.listarPlatillos;
    await m.u.click(within(aviso).getByRole('button', { name: 'Reintentar' }));
    await listaAlDia();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // @ac AC-16.1
  it('sin nada en duda, cerrar no vuelve a leer: ni limpio, ni descartando, ni tras un 422', async () => {
    const m = await cargada();
    const antes = lecturas(m);
    let h = await abrir(m);
    await m.u.keyboard('{Escape}');
    await cerrada();

    h = await abrir(m);
    await escribir(m, h, 'Precio', '58');
    await m.u.click(within(h).getByRole('button', { name: 'Cancelar' }));
    await m.u.click(await screen.findByRole('button', { name: 'Descartar' }));
    await cerrada();

    m.sim.fallar('cambiarPlatillo', new ErrorApi(422, 'PAYLOAD_INVALIDO', 'Revisa los datos.'));
    h = await abrir(m);
    await escribir(m, h, 'Precio', '58');
    await guardarYFallar(m, h, 'Revisa los datos.');
    await m.u.click(within(h).getByRole('button', { name: 'Cancelar' }));
    await m.u.click(await screen.findByRole('button', { name: 'Descartar' }));
    await cerrada();
    expect(lecturas(m)).toBe(antes);
  });
});
