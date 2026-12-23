import { act, cleanup, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { CODIGO_SEMILLA, errorSimulado, MIEMBRO_EN_LA_OTRA, SESION_DE_LA_OTRA, type OpcionesEntradaSimulado } from '../../mocks/servicioEntradaSimulado';
import { PLATILLO_A } from '../../mocks/servicioOrdenSimulado';
import { almacenArmadoDePrueba, armarDosGuacamoles, CIFRAS, SECRETO } from '../llave/utilesPrueba';
import { avanzar, montarMesa } from '../orden/utilesPrueba';
import type { DatosUnirse } from './servicio';

/**
 * AC-34.6 (T-4.45): Ana sigue en la mesa 7 con sus tacos confirmados, escanea la 8, escribe las cifras de su llave y toca
 * «Cambiarme a esta mesa». Una sola llamada: o entra a la 8, o sigue en la 7 y lee por qué.
 */
const LA_CEIBA = { nombre: 'La Ceiba', slug: 'la-ceiba' };
const CAMBIARME = 'Cambiarme a esta mesa';
const SIGUES = 'Sigues en la mesa 7';
const REVISANDO = 'Estamos revisando en qué mesa quedaste';
const SIN_RED = errorSimulado(0, 'SIN_RED', 'Sin red.');

const boton = (nombre: string | RegExp) => screen.getByRole('button', { name: nombre });
const titulo = (nombre: string) => screen.findByRole('heading', { name: nombre });
const sentadoEnLaOcho = () => screen.findByRole('button', { name: /^Mi orden/ });

type Mesa = Awaited<ReturnType<typeof montarMesa>>;
const uniones = (m: Mesa) => m.entrada.llamadas.filter((l) => l.metodo === 'unirse').map((l) => ({ datos: l.argumentos[0] as DatosUnirse, clave: l.argumentos[1] as string }));
const veces = (m: Mesa, metodo: string) => m.entrada.llamadas.filter((l) => l.metodo === metodo).length;

async function escribirElCodigo(m: Mesa, cifras = CIFRAS) {
  await m.u.type(await screen.findByLabelText('Las seis cifras de la entrada'), cifras);
  await m.u.click(boton('Entrar a la mesa'));
}

/** Hasta «Ya estás en la mesa 7», con dos guacamoles armados mientras veía el menú de la 8. */
async function anaEnLaOcho({ entrada, conEspejo = true }: { entrada?: OpcionesEntradaSimulado; conEspejo?: boolean } = {}) {
  if (conEspejo) window.localStorage.setItem('carta:invitado:v1', JSON.stringify({ miembro: MIEMBRO_EN_LA_OTRA, sesion: SESION_DE_LA_OTRA }));
  const { almacen } = almacenArmadoDePrueba();
  armarDosGuacamoles(almacen);
  const irAMesa = vi.fn();
  const m = await montarMesa(`/m/${CODIGO_SEMILLA}/menu`, {
    esperarMesa: false,
    irAMesa,
    almacenArmado: almacen,
    entrada: { modo: 'llave', numeroMesa: 8, otraMesa: { numero: 7 }, linea: { modo: 'normal' }, ...entrada },
  });
  m.entrada.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 2 });
  await m.u.click(await screen.findByRole('button', { name: 'Unirme a la mesa 8' }));
  await escribirElCodigo(m);
  await titulo('Ya estás en la mesa 7 de La Ceiba');
  return { ...m, irAMesa, almacen };
}

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

describe('«Cambiarme a esta mesa» en un solo paso (AC-34.6)', () => {
  // @ac AC-34.6
  it('sale de la 7 y entra a la 8 en el mismo toque, sin «salir» aparte y sin escribir las cifras otra vez', async () => {
    const m = await anaEnLaOcho();
    await m.u.click(boton(CAMBIARME));
    await sentadoEnLaOcho();
    const [primera, segunda, ...mas] = uniones(m);
    expect(mas).toEqual([]);
    expect(veces(m, 'salir')).toBe(0);
    expect(primera!.datos).not.toHaveProperty('cambiarme'); // sin tocar el botón nunca se manda
    expect(segunda!.datos).toEqual({ ...primera!.datos, cambiarme: true });
    expect(segunda!.datos.cifras).toBe(CIFRAS);
    expect(m.entrada.otraMesa()).toBe('fuera');
    expect(m.entrada.lugaresUsados()).toBe(1);
  });

  // @ac AC-34.6
  it('lo armado sube con el cambio, sale del teléfono, y lo que no subió se dice con su nombre', async () => {
    const m = await anaEnLaOcho();
    m.entrada.noSuben([PLATILLO_A]);
    await m.u.click(boton(CAMBIARME));
    await sentadoEnLaOcho();
    expect(uniones(m)[1]!.datos.orden).toEqual([expect.objectContaining({ platillo_id: PLATILLO_A, cantidad: 2 })]);
    expect(m.almacen.leerCualquiera()).toBeNull();
    expect(await screen.findByText(/Guacamole de la casa/, { selector: '[role="status"] *, [role="alert"] *, [role="status"], [role="alert"]' })).toBeInTheDocument();
  });

  // @ac AC-34.6
  it.each<[string, OpcionesEntradaSimulado, (m: Mesa) => void, RegExp]>([
    ['llena', { ocupados: 12 }, () => undefined, /La mesa 8 ya está completa/],
    ['cerrando su cuenta', {}, (m) => m.entrada.cerrarCuentaDeLaMesa(), /La mesa 8 está cerrando su cuenta/],
    ['con un código que ya no vale', {}, (m) => m.entrada.vencerLlave(), /Ese código no es, así que no pudiste entrar a la mesa 8/],
    ['con el QR regenerado', {}, (m) => m.entrada.fallarUnaVez('unirse', errorSimulado(404, 'MESA_NO_ENCONTRADA')), /La mesa 8 ya no está disponible/],
    ['de un restaurante que se dio de baja', {}, (m) => m.entrada.fallarUnaVez('unirse', errorSimulado(410, 'SESION_CERRADA')), /La mesa 8 ya no está disponible/],
    ['con la ventana cómoda cerrada', {}, (m) => m.entrada.fallarUnaVez('unirse', errorSimulado(409, 'LLAVE_NECESARIA')), /Para entrar a la mesa 8, tu mesero te da la entrada/],
    ['con un rechazo que no conoce', {}, (m) => m.entrada.fallarUnaVez('unirse', errorSimulado(422, 'PAYLOAD_INVALIDO')), /No pudimos cambiarte a la mesa 8/],
  ])('la 8 %s: dice cuál y por qué, sigue en la 7 y «Seguir en la mesa 7» funciona', async (_caso, entrada, alterar, motivo) => {
    const m = await anaEnLaOcho({ entrada });
    alterar(m);
    await m.u.click(boton(CAMBIARME));
    expect(await titulo(SIGUES)).toHaveFocus();
    expect(screen.getByText(motivo)).toHaveTextContent('lo que pediste en la mesa 7 siguen como estaban');
    expect(m.entrada.otraMesa()).toBe('dentro');
    expect(m.entrada.lugaresUsados()).toBe(0);
    expect(m.almacen.leerCualquiera()?.items).toHaveLength(1); // lo armado tampoco se pierde
    await m.u.click(boton(SIGUES.replace('Sigues', 'Seguir')));
    expect(m.irAMesa).toHaveBeenCalledWith(LA_CEIBA);
    // Vuelve de verdad: la mesa 7 se lee con el pase que no cambió.
    cleanup();
    await montarMesa('/m/mesa', { pase: { restaurante: LA_CEIBA }, sims: { entrada: m.entrada, orden: m.orden } });
    expect(await titulo('Estás en la mesa 7')).toBeInTheDocument();
  });

  // @ac AC-34.6
  it('con un código que no es, «Escribir el código otra vez» abre las casillas y con el bueno se cambia', async () => {
    const m = await anaEnLaOcho();
    m.entrada.darLlave({ cifras: '111222', secreto: 'otro-secreto-de-prueba', cupo: 1 });
    await m.u.click(boton(CAMBIARME));
    await titulo(SIGUES);
    await m.u.click(boton('Escribir el código otra vez'));
    await escribirElCodigo(m, '111222');
    await titulo('Ya estás en la mesa 7 de La Ceiba');
    await m.u.click(boton(CAMBIARME));
    await sentadoEnLaOcho();
    expect(m.entrada.otraMesa()).toBe('fuera');
  });

  // @ac AC-34.6
  it('si mientras tanto pidió algo en la 7, no se mueve: puede llamar a su mesero', async () => {
    const m = await anaEnLaOcho();
    m.entrada.conCargosPorPagar('Tienes platillos por servir; habla con La Ceiba.');
    await m.u.click(boton(CAMBIARME));
    expect(await screen.findByRole('alert')).toHaveTextContent('Mientras tanto pediste algo en la mesa 7');
    expect(screen.queryByRole('button', { name: CAMBIARME })).toBeNull();
    expect(boton('Seguir en la mesa 7')).toBeEnabled();
    expect(m.entrada.otraMesa()).toBe('dentro');
    await m.u.click(boton('Llamar a mi mesero'));
    expect(await screen.findByText(/Avisamos al personal de la mesa 7/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // @ac AC-34.6
  it('el límite de intentos se dice sin mover nada, y se puede volver a tocar', async () => {
    const m = await anaEnLaOcho();
    m.entrada.fallarUnaVez('unirse', errorSimulado(429, 'DEMASIADAS_PETICIONES', 'Vamos rápido.', 5));
    await m.u.click(boton(CAMBIARME));
    expect(await screen.findByRole('alert')).toHaveTextContent('Hubo muchos intentos seguidos. Sigues en la mesa 7');
    await m.u.click(boton(CAMBIARME));
    await sentadoEnLaOcho();
  });

  // @ac AC-34.6
  it('dos toques son un solo cambio y, con el cambio en camino, «Seguir» no lleva a la mesa que quizá ya dejó', async () => {
    const m = await anaEnLaOcho();
    const soltar = m.entrada.retener('unirse');
    const cambiarme = boton(CAMBIARME);
    // Dentro de un solo `act` React no pinta entre los dos toques: el segundo llega con «cambiando» todavía en falso.
    act(() => {
      cambiarme.click();
      cambiarme.click();
      boton('Seguir en la mesa 7').click();
    });
    expect(m.irAMesa).not.toHaveBeenCalled();
    soltar();
    await sentadoEnLaOcho();
    expect(uniones(m)).toHaveLength(2);
  });

  // @ac AC-34.6
  it('si resulta que ya está en otra mesa distinta, la pantalla lo dice con sus datos', async () => {
    const m = await anaEnLaOcho();
    m.entrada.fallarUnaVez('unirse', new ErrorApi(409, 'YA_EN_OTRA_MESA', 'Ya estás en la mesa 9.', { mesa_numero: 9, restaurante: LA_CEIBA, puede_cambiarse: true }, 'req', null));
    await m.u.click(boton(CAMBIARME));
    await titulo('Ya estás en la mesa 9 de La Ceiba');
    expect(boton('Seguir en la mesa 9')).toBeEnabled();
    expect(boton(CAMBIARME)).toBeEnabled();
  });
});

describe('la respuesta que se pierde (AC-34.6)', () => {
  /** Ni que se cambió ni que no: sin saberlo no se ofrece volver a una mesa que quizá ya dejó. */
  async function noAfirmaNada() {
    expect(await titulo(REVISANDO)).toHaveFocus();
    expect(document.body.textContent).not.toMatch(/Sigues en|Ya estás en|no se hizo/);
    expect(screen.queryByRole('button', { name: /^Seguir/ })).toBeNull();
    expect(screen.queryByRole('button', { name: CAMBIARME })).toBeNull();
  }

  // @ac AC-34.6
  it.each([
    ['recordando su mesa', true],
    ['sin poder recordarla', false],
  ])('el cambio se hizo y no llegó la respuesta (%s): al saberlo recoge la misma entrada, sin gastar otro lugar', async (_caso, conEspejo) => {
    const m = await anaEnLaOcho({ conEspejo });
    m.entrada.perderRespuesta();
    await m.u.click(boton(CAMBIARME));
    await noAfirmaNada();
    await avanzar(4_000);
    await sentadoEnLaOcho();
    const [, primera, repetida, ...mas] = uniones(m);
    expect(mas).toEqual([]);
    expect(repetida).toEqual(primera); // misma clave y mismo cuerpo
    expect(m.entrada.lugaresUsados()).toBe(1);
    expect(m.entrada.miembros()).toHaveLength(1);
  });

  // @ac AC-34.6
  it.each([
    ['recordando su mesa', true],
    ['sin poder recordarla', false],
  ])('llegó la cookie nueva y el cuerpo cortado (%s): su estado ya es el de la 8', async (_caso, conEspejo) => {
    const m = await anaEnLaOcho({ conEspejo });
    m.entrada.perderRespuesta('sin_cuerpo');
    await m.u.click(boton(CAMBIARME));
    await noAfirmaNada();
    await avanzar(4_000);
    await sentadoEnLaOcho();
    expect(m.entrada.lugaresUsados()).toBe(1);
  });

  // @ac AC-34.6
  it.each([
    ['sin red', SIN_RED],
    ['un 408', errorSimulado(408, 'TIEMPO')],
    ['un 500', errorSimulado(500, 'ERROR_INTERNO')],
    ['un 503 de mesa ocupada', errorSimulado(503, 'SERVICIO_OCUPADO', 'Ocupado.', 2)],
  ])('%s y el cambio no se hizo: lo lee, dice que sigue en la 7, y otro toque es el mismo intento', async (_caso, error) => {
    const m = await anaEnLaOcho();
    m.entrada.fallarUnaVez('unirse', error);
    await m.u.click(boton(CAMBIARME));
    await noAfirmaNada();
    await avanzar(4_000);
    await titulo(SIGUES);
    expect(screen.getByText(/Se cortó la conexión y el cambio no se hizo/)).toBeInTheDocument();
    expect(uniones(m)).toHaveLength(2); // revisar no cambia de mesa a nadie
    await m.u.click(boton(CAMBIARME));
    await sentadoEnLaOcho();
    expect(uniones(m)[2]).toEqual(uniones(m)[1]);
  });

  // @ac AC-34.6
  it('mientras no haya red sigue sin afirmar nada; al volver pregunta enseguida', async () => {
    const m = await anaEnLaOcho();
    m.entrada.perderRespuesta();
    m.entrada.fallarUnaVez('estado', SIN_RED);
    m.entrada.fallarUnaVez('estado', SIN_RED);
    await m.u.click(boton(CAMBIARME));
    await avanzar(12_000);
    expect(veces(m, 'estado')).toBe(2);
    await noAfirmaNada();
    const antes = Date.now();
    act(() => void window.dispatchEvent(new Event('online')));
    await sentadoEnLaOcho();
    expect(Date.now() - antes).toBeLessThan(2_000); // el retroceso llevaba ya ≥ 8 s de espera
  });

  // @ac AC-34.6
  it('si la red vuelve con una pregunta colgada, no la espera: vuelve a preguntar', async () => {
    const m = await anaEnLaOcho();
    m.entrada.perderRespuesta();
    await m.u.click(boton(CAMBIARME));
    await titulo(REVISANDO);
    const soltar = m.entrada.retener('estado');
    await avanzar(4_000);
    expect(veces(m, 'estado')).toBe(1); // colgada
    act(() => void window.dispatchEvent(new Event('online')));
    await avanzar(500);
    expect(veces(m, 'estado')).toBe(2);
    soltar();
    await sentadoEnLaOcho();
    expect(m.entrada.lugaresUsados()).toBe(1);
  });

  // @ac AC-34.6
  it('«Revisar ahora» pregunta sin esperar', async () => {
    const m = await anaEnLaOcho();
    m.entrada.perderRespuesta();
    await m.u.click(boton(CAMBIARME));
    await titulo(REVISANDO);
    expect(veces(m, 'estado')).toBe(0);
    await m.u.click(boton('Revisar ahora'));
    await sentadoEnLaOcho();
  });

  // @ac AC-34.6
  it('si al revisar la 7 ya se cerró y la 8 no lo acepta, no ofrece volver a la 7: sale la pantalla de siempre', async () => {
    const m = await anaEnLaOcho();
    m.entrada.fallarUnaVez('unirse', SIN_RED);
    await m.u.click(boton(CAMBIARME));
    await titulo(REVISANDO);
    m.entrada.cerrarLaOtra();
    m.entrada.cerrarCuentaDeLaMesa();
    await avanzar(4_000);
    expect(await titulo('Esta mesa está cerrando su cuenta')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Seguir/ })).toBeNull();
  });

  // @ac AC-34.6
  it('si la 7 ya se cerró y el código dejó de valer, vuelve al menú de la 8 para pedir otra entrada', async () => {
    const m = await anaEnLaOcho();
    m.entrada.fallarUnaVez('unirse', SIN_RED);
    await m.u.click(boton(CAMBIARME));
    await titulo(REVISANDO);
    m.entrada.cerrarLaOtra('fuera');
    m.entrada.vencerLlave();
    await avanzar(4_000);
    expect(await screen.findByLabelText('Las seis cifras de la entrada')).toBeInTheDocument();
  });

  // @ac AC-34.6
  // @ac AC-42.11
  it('las cifras no se guardan en el teléfono en ningún momento del cambio', async () => {
    const m = await anaEnLaOcho();
    const guardado = () => JSON.stringify({ ...window.localStorage }) + JSON.stringify({ ...window.sessionStorage });
    m.entrada.perderRespuesta();
    await m.u.click(boton(CAMBIARME));
    await titulo(REVISANDO);
    expect(guardado()).not.toContain(CIFRAS);
    await avanzar(4_000);
    await sentadoEnLaOcho();
    expect(guardado()).not.toContain(CIFRAS);
    expect(guardado()).not.toContain('cambiarme');
  });
});
