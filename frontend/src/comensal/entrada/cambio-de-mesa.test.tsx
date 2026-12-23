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
const SIN_CONFIRMAR = 'Estamos confirmando tu cambio de mesa';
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
async function anaEnLaOcho({ entrada }: { entrada?: OpcionesEntradaSimulado } = {}) {
  window.localStorage.setItem('carta:invitado:v1', JSON.stringify({ miembro: MIEMBRO_EN_LA_OTRA, sesion: SESION_DE_LA_OTRA }));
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
  it('en cuanto entra a la 8 lee su mesa: con esa lectura el servidor deja de aceptar el pase de la 7', async () => {
    const m = await anaEnLaOcho();
    expect(veces(m, 'estado')).toBe(0);
    await m.u.click(boton(CAMBIARME));
    await sentadoEnLaOcho();
    await avanzar(50);
    expect(veces(m, 'estado')).toBeGreaterThanOrEqual(1);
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
    ['con un código que no es', {}, (m) => m.entrada.fallarUnaVez('unirse', errorSimulado(409, 'CODIGO_INCORRECTO')), /Ese código no es, así que no pudiste entrar a la mesa 8/],
    ['con un código que ya no vale', {}, (m) => m.entrada.vencerLlave(), /La entrada que te dieron para la mesa 8 ya no vale. Pide que te den otra/],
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
  it.each<[string, (m: Mesa) => void, string]>([
    ['que no es', (m) => m.entrada.fallarUnaVez('unirse', errorSimulado(409, 'CODIGO_INCORRECTO')), 'Escribir el código otra vez'],
    ['de una llave que otra sustituyó', () => undefined, 'Escribir el código otra vez'],
    ['que ahora hace falta', (m) => m.entrada.fallarUnaVez('unirse', errorSimulado(409, 'LLAVE_NECESARIA')), 'Escribir el código'],
  ])('con un código %s puede escribir otro sin volver a escanear, y con el bueno se cambia', async (_caso, alterar, ofrece) => {
    const m = await anaEnLaOcho();
    m.entrada.darLlave({ cifras: '111222', secreto: 'otro-secreto-de-prueba', cupo: 1 });
    alterar(m);
    await m.u.click(boton(CAMBIARME));
    await titulo(SIGUES);
    expect(screen.queryByRole('button', { name: CAMBIARME })).toBeNull(); // el mismo código no va a valer
    await m.u.click(boton(ofrece));
    await escribirElCodigo(m, '111222');
    await titulo('Ya estás en la mesa 7 de La Ceiba');
    await m.u.click(boton(CAMBIARME));
    await sentadoEnLaOcho();
    expect(m.entrada.otraMesa()).toBe('fuera');
  });

  // @ac AC-34.6
  it('con un rechazo que no conoce se puede volver a intentar ahí mismo, y es otro intento', async () => {
    const m = await anaEnLaOcho();
    m.entrada.fallarUnaVez('unirse', errorSimulado(422, 'PAYLOAD_INVALIDO'));
    await m.u.click(boton(CAMBIARME));
    await titulo(SIGUES);
    expect(screen.queryByRole('button', { name: /código/ })).toBeNull();
    await m.u.click(boton(CAMBIARME));
    await sentadoEnLaOcho();
    const [, primera, segunda] = uniones(m);
    expect(segunda!.clave).not.toBe(primera!.clave);
  });

  // @ac AC-34.6
  it.each<[string, OpcionesEntradaSimulado, (m: Mesa) => void, string]>([
    ['llena', { ocupados: 12 }, () => undefined, 'Esta mesa ya está completa'],
    ['cerrando su cuenta', {}, (m) => m.entrada.cerrarCuentaDeLaMesa(), 'Esta mesa está cerrando su cuenta'],
  ])('si la 7 ya se había cerrado y la 8 está %s, no dice que sigue en la 7: sale la pantalla de siempre', async (_caso, entrada, alterar, dice) => {
    const m = await anaEnLaOcho({ entrada });
    m.entrada.cerrarLaOtra();
    alterar(m);
    await m.u.click(boton(CAMBIARME));
    expect(await titulo(dice)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Seguir/ })).toBeNull();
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
  /** Ni que se cambió ni que no: sin saberlo no se ofrece volver a una mesa que quizá ya dejó, ni se culpa a la conexión. */
  async function noAfirmaNada() {
    expect(await titulo(SIN_CONFIRMAR)).toHaveFocus();
    expect(screen.getByText(/Todavía no nos confirman el cambio\. Lo seguimos intentando/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Sigues en|Ya estás en|no se hizo|conexión|señal/);
    expect(screen.queryByRole('button', { name: /^Seguir/ })).toBeNull();
    expect(screen.queryByRole('button', { name: CAMBIARME })).toBeNull();
  }
  /** Todo lo que salió desde que tocó «Cambiarme» es el mismo intento: misma clave y mismo cuerpo. */
  function esUnSoloIntento(m: Mesa, veces: number) {
    const [, primera, ...repetidas] = uniones(m);
    expect(repetidas).toHaveLength(veces);
    for (const r of repetidas) expect(r).toEqual(primera);
  }

  // @ac AC-34.6
  it.each([
    ['no llegó nada', 'entera'],
    ['llegó la cookie nueva y el cuerpo cortado', 'sin_cuerpo'],
  ] as const)('el cambio se hizo y %s: al repetirlo recoge la misma entrada, sin gastar otro lugar', async (_caso, como) => {
    const m = await anaEnLaOcho();
    m.entrada.perderRespuesta(como);
    await m.u.click(boton(CAMBIARME));
    await noAfirmaNada();
    expect(veces(m, 'estado')).toBe(0); // no se lee en qué mesa está: podría cambiar justo después
    await avanzar(4_000);
    await sentadoEnLaOcho();
    esUnSoloIntento(m, 1);
    expect(m.entrada.lugaresUsados()).toBe(1);
    expect(m.entrada.miembros()).toHaveLength(1);
  });

  // @ac AC-34.6
  it.each([
    ['sin red', SIN_RED],
    ['un 408', errorSimulado(408, 'TIEMPO')],
    ['un 500', errorSimulado(500, 'ERROR_INTERNO')],
    ['un 503 de mesa ocupada', errorSimulado(503, 'SERVICIO_OCUPADO', 'Ocupado.', 2)],
  ])('%s y el cambio no se había hecho: la repetición lo hace, sin otro toque', async (_caso, error) => {
    const m = await anaEnLaOcho();
    m.entrada.fallarUnaVez('unirse', error);
    await m.u.click(boton(CAMBIARME));
    await noAfirmaNada();
    expect(m.entrada.otraMesa()).toBe('dentro');
    await avanzar(4_000);
    await sentadoEnLaOcho();
    esUnSoloIntento(m, 1);
    expect(m.entrada.otraMesa()).toBe('fuera');
  });

  // @ac AC-34.6
  it('si al repetirlo la 8 ya no lo acepta, entonces sí lo dice: sigue en la 7 y por qué', async () => {
    const m = await anaEnLaOcho();
    m.entrada.fallarUnaVez('unirse', SIN_RED);
    await m.u.click(boton(CAMBIARME));
    await noAfirmaNada();
    m.entrada.cerrarCuentaDeLaMesa();
    await avanzar(4_000);
    expect(await titulo(SIGUES)).toHaveFocus();
    expect(screen.getByText(/La mesa 8 está cerrando su cuenta/)).toBeInTheDocument();
  });

  // @ac AC-34.6
  it('un 429 mientras lo repite no contesta por el intento de antes: sigue sin afirmar nada y espera lo que pide', async () => {
    const m = await anaEnLaOcho();
    m.entrada.perderRespuesta();
    await m.u.click(boton(CAMBIARME));
    await titulo(SIN_CONFIRMAR);
    m.entrada.fallarUnaVez('unirse', errorSimulado(429, 'DEMASIADAS_PETICIONES', 'Vamos rápido.', 20));
    await avanzar(4_000);
    expect(uniones(m)).toHaveLength(3);
    await noAfirmaNada();
    await avanzar(14_000);
    expect(uniones(m)).toHaveLength(3); // `Retry-After: 20`
    await avanzar(12_000);
    await sentadoEnLaOcho();
    esUnSoloIntento(m, 2);
  });

  // @ac AC-34.6
  it('mientras no haya respuesta sigue sin afirmar nada; al volver la red lo repite enseguida', async () => {
    const m = await anaEnLaOcho();
    m.entrada.perderRespuesta();
    await m.u.click(boton(CAMBIARME));
    m.entrada.fallarUnaVez('unirse', SIN_RED);
    m.entrada.fallarUnaVez('unirse', SIN_RED);
    await avanzar(12_000);
    expect(uniones(m)).toHaveLength(4);
    await noAfirmaNada();
    const antes = Date.now();
    act(() => void window.dispatchEvent(new Event('online')));
    await sentadoEnLaOcho();
    expect(Date.now() - antes).toBeLessThan(2_000); // el retroceso llevaba ya ≥ 8 s de espera
    esUnSoloIntento(m, 3);
  });

  // @ac AC-34.6
  it('si la red vuelve con una repetición colgada, no la espera: manda otra, que es el mismo intento', async () => {
    const m = await anaEnLaOcho();
    m.entrada.perderRespuesta();
    await m.u.click(boton(CAMBIARME));
    await titulo(SIN_CONFIRMAR);
    const soltar = m.entrada.retener('unirse');
    await avanzar(4_000);
    expect(uniones(m)).toHaveLength(3); // colgada
    act(() => void window.dispatchEvent(new Event('online')));
    await avanzar(500);
    expect(uniones(m)).toHaveLength(4);
    soltar();
    await sentadoEnLaOcho();
    esUnSoloIntento(m, 2);
    expect(m.entrada.lugaresUsados()).toBe(1);
  });

  // @ac AC-34.6
  it('con la página oculta no repite nada; al volver a verla, enseguida', async () => {
    const m = await anaEnLaOcho();
    m.entrada.perderRespuesta();
    await m.u.click(boton(CAMBIARME));
    await titulo(SIN_CONFIRMAR);
    const ver = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await avanzar(30_000);
    expect(uniones(m)).toHaveLength(2);
    ver.mockRestore();
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await sentadoEnLaOcho();
    esUnSoloIntento(m, 1);
  });

  // @ac AC-34.6
  it('«Intentarlo ahora» lo repite sin esperar', async () => {
    const m = await anaEnLaOcho();
    m.entrada.perderRespuesta();
    await m.u.click(boton(CAMBIARME));
    await titulo(SIN_CONFIRMAR);
    expect(uniones(m)).toHaveLength(2);
    await m.u.click(boton('Intentarlo ahora'));
    await sentadoEnLaOcho();
    esUnSoloIntento(m, 1);
  });

  // @ac AC-34.6
  it('si mientras tanto validaron su pago en la 7, la repetición entra a la 8 igual: no queda nadie de más', async () => {
    const m = await anaEnLaOcho();
    m.entrada.fallarUnaVez('unirse', SIN_RED);
    await m.u.click(boton(CAMBIARME));
    await titulo(SIN_CONFIRMAR);
    m.entrada.cerrarLaOtra('fuera');
    await avanzar(4_000);
    await sentadoEnLaOcho();
    expect(m.entrada.miembros()).toHaveLength(1);
  });

  // @ac AC-34.6
  // @ac AC-42.11
  it('las cifras no se guardan en el teléfono en ningún momento del cambio', async () => {
    const m = await anaEnLaOcho();
    const guardado = () => JSON.stringify({ ...window.localStorage }) + JSON.stringify({ ...window.sessionStorage });
    m.entrada.perderRespuesta();
    await m.u.click(boton(CAMBIARME));
    await titulo(SIN_CONFIRMAR);
    expect(guardado()).not.toContain(CIFRAS);
    await avanzar(4_000);
    await sentadoEnLaOcho();
    expect(guardado()).not.toContain(CIFRAS);
    expect(guardado()).not.toContain('cambiarme');
  });
});
