import { act, cleanup, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { CODIGO_SEMILLA, errorSimulado, MIEMBRO_EN_LA_OTRA, SESION_DE_LA_OTRA, type OpcionesEntradaSimulado } from '../../mocks/servicioEntradaSimulado';
import { PLATILLO_A } from '../../mocks/servicioOrdenSimulado';
import { almacenArmadoDePrueba, armarDosGuacamoles, CIFRAS, SECRETO } from '../llave/utilesPrueba';
import { avanzar, montarMesa } from '../orden/utilesPrueba';
import type { DatosUnirse } from './servicio';
import { BARRA } from '../mesa/utilesPrueba';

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
/** Nada afirma que siga en la mesa de antes ni ofrece volver a ella. */
const noDiceQueSigue = () => {
  expect(document.body.textContent).not.toMatch(/Sigues en|siguen como estaban/);
  expect(screen.queryByRole('button', { name: /^Seguir/ })).toBeNull();
};
const sentadoEnLaOcho = () => screen.findByRole('button', { name: BARRA });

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
    ['con un rechazo que no conoce', {}, (m) => m.entrada.fallarUnaVez('unirse', errorSimulado(409, 'ALGO_NUEVO')), /No pudimos cambiarte a la mesa 8/],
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
    m.entrada.fallarUnaVez('unirse', errorSimulado(409, 'ALGO_NUEVO'));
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
    ['con el QR regenerado', {}, (m) => m.entrada.fallarUnaVez('unirse', errorSimulado(404, 'MESA_NO_ENCONTRADA')), 'No encontramos esta mesa'],
    ['de un restaurante que se dio de baja', {}, (m) => m.entrada.fallarUnaVez('unirse', errorSimulado(410, 'SESION_CERRADA')), 'La mesa se cerró'],
  ])('si la 7 ya se había cerrado y la 8 está %s, no dice que sigue en la 7: sale la pantalla de siempre', async (_caso, entrada, alterar, dice) => {
    const m = await anaEnLaOcho({ entrada });
    m.entrada.cerrarLaOtra();
    alterar(m);
    // La pantalla entra una sola vez: montarla dos la anuncia dos veces, y quien la encontró se queda con la que se fue.
    const montadas = new Set<Element>();
    const mira = new MutationObserver(() => screen.queryAllByRole('heading', { name: dice }).forEach((h) => montadas.add(h)));
    mira.observe(document.body, { childList: true, subtree: true });
    await m.u.click(boton(CAMBIARME));
    expect(await titulo(dice)).toBeInTheDocument();
    await avanzar(50);
    mira.disconnect();
    expect(montadas.size).toBe(1);
    expect(await titulo(dice)).toHaveFocus();
    noDiceQueSigue();
  });

  // @ac AC-34.6
  // @ac AC-34.3
  it.each<[string, 'cerrada' | 'fuera', (m: Mesa) => void, RegExp]>([
    ['se cerró y el código no es', 'cerrada', (m) => m.entrada.fallarUnaVez('unirse', errorSimulado(409, 'CODIGO_INCORRECTO')), /Ese código no es/],
    ['ya se pagó y la llave ya no vale', 'fuera', () => undefined, /Esa entrada ya no vale: pide otra/],
    ['se cerró y ahora hace falta la llave', 'cerrada', (m) => m.entrada.fallarUnaVez('unirse', errorSimulado(409, 'LLAVE_NECESARIA')), /tu mesero te da la entrada a tu mesa/],
    ['se cerró y el rechazo es uno que no conoce', 'cerrada', (m) => m.entrada.fallarUnaVez('unirse', errorSimulado(422, 'PAYLOAD_INVALIDO')), /No pudimos unirte a la mesa/],
  ])('si la 7 %s, vuelve a ver la 8 con las casillas abiertas y el motivo, y con otro código entra', async (_caso, como, alterar, motivo) => {
    const m = await anaEnLaOcho();
    m.entrada.cerrarLaOtra(como);
    m.entrada.darLlave({ cifras: '111222', secreto: 'otro-secreto-de-prueba', cupo: 1 });
    alterar(m);
    await m.u.click(boton(CAMBIARME));
    const hoja = await screen.findByRole('dialog');
    expect(within(hoja).getByText(motivo)).toBeInTheDocument();
    noDiceQueSigue();
    expect(m.almacen.leerCualquiera()?.items).toHaveLength(1);
    await escribirElCodigo(m, '111222');
    await sentadoEnLaOcho();
    expect(uniones(m).at(-1)!.datos).not.toHaveProperty('cambiarme'); // ya no se cambia de ninguna: entra como cualquiera
    expect(m.entrada.lugaresUsados()).toBe(1);
  });

  // @ac AC-34.6
  // @ac AC-34.3
  it('lo mismo si llegó aquí sin haber abierto las casillas (el servidor ya la hacía en la 8): se abren', async () => {
    const irAMesa = vi.fn();
    const m = await montarMesa(`/m/${CODIGO_SEMILLA}/menu`, {
      esperarMesa: false,
      irAMesa,
      entrada: { modo: 'llave', numeroMesa: 8, otraMesa: { numero: 7 } },
      preparar: ({ entrada }) => vi.spyOn(entrada.servicio, 'ver').mockResolvedValueOnce({ mesa_numero: 8, restaurante: LA_CEIBA, abierto: true, variante: 'segura', soy_comensal: true }),
    });
    await titulo('Ya estás en la mesa 7 de La Ceiba');
    m.entrada.cerrarLaOtra();
    await m.u.click(boton(CAMBIARME));
    expect(within(await screen.findByRole('dialog')).getByText(/tu mesero te da la entrada a tu mesa/)).toBeInTheDocument();
    noDiceQueSigue();
  });

  // @ac AC-34.6
  it('el número es el que da el servidor en el rechazo, no el que se leyó al escanear', async () => {
    const m = await anaEnLaOcho();
    m.entrada.fallarUnaVez('unirse', new ErrorApi(409, 'SESION_LLENA', 'La mesa 8 está llena.', { mesa_numero: 8, sigue_en_mesa: 9 }, 'req', null));
    m.entrada.cerrarLaOtra();
    await m.u.click(boton(CAMBIARME));
    await titulo('Sigues en la mesa 9');
    expect(boton('Seguir en la mesa 9')).toBeEnabled();
    expect(document.body.textContent).not.toContain('mesa 7');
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
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Hubo muchos intentos seguidos y no te cambiamos\. Espera unos segundos y vuelve a intentarlo\.$/);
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
    await avanzar(6_000);
    expect(uniones(m)).toHaveLength(3); // colgada desde hace más de un segundo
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

/** Cuánto se repite solo, y qué pasa después (AC-34.6): el reloj es el de verdad, que sigue con la página oculta. */
describe('tres minutos sin respuesta (AC-34.6)', () => {
  const SIN_SABER = 'No pudimos confirmar tu cambio de mesa';
  const VER_MI_MESA = 'Ver mi mesa';
  const TRES_MIN = 180_000;
  const ERROR_500 = errorSimulado(500, 'ERROR_INTERNO');
  const siempreFalla = (m: Mesa, error = ERROR_500, veces = 200) => {
    for (let i = 0; i < veces; i += 1) m.entrada.fallarUnaVez('unirse', error);
  };
  const ocultar = () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
  };
  const volverAVerla = async () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pageshow'));
      window.dispatchEvent(new Event('online'));
    });
    await avanzar(1_500);
  };
  /** Lo que ve quien ya no sabe si se cambió: ni una mesa ni la otra, y dos salidas. */
  async function yaNoInsiste() {
    expect(await titulo(SIN_SABER)).toHaveFocus();
    expect(screen.getByText(/no sabemos si te cambiaste/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Sigues en|Ya estás en|mesa [78]|Lo seguimos intentando/);
    expect(boton('Intentarlo ahora')).toBeEnabled();
    expect(boton(VER_MI_MESA)).toBeEnabled();
  }
  /** La petición se perdió (o la respuesta) y pasaron los tres minutos sin que nadie contestara. */
  async function sinSaber(m: Mesa, antes: () => void = () => siempreFalla(m, SIN_RED, 1)) {
    antes();
    await m.u.click(boton(CAMBIARME));
    await titulo(SIN_CONFIRMAR);
    ocultar();
    vi.setSystemTime(Date.now() + TRES_MIN);
    await volverAVerla();
    await yaNoInsiste();
  }
  afterEach(() => vi.restoreAllMocks());

  // @ac AC-34.6
  it('con un 500 que no se quita deja de insistir a los tres minutos, y ya no sale nada ni al volver la red o la pestaña', async () => {
    const m = await anaEnLaOcho();
    siempreFalla(m);
    await m.u.click(boton(CAMBIARME));
    await titulo(SIN_CONFIRMAR);
    await avanzar(TRES_MIN - 12_000);
    const antes = uniones(m).length;
    expect(antes).toBeGreaterThan(10);
    await avanzar(12_000);
    await yaNoInsiste();
    const alVencer = uniones(m).length;
    expect(alVencer).toBeLessThanOrEqual(antes + 2);
    await avanzar(600_000);
    ocultar();
    await volverAVerla();
    expect(uniones(m)).toHaveLength(alVencer);
    await yaNoInsiste();
  });

  // @ac AC-34.6
  it('cinco horas con la página oculta: al volver a verla no la cambia de mesa sin que toque nada', async () => {
    const m = await anaEnLaOcho();
    m.entrada.fallarUnaVez('unirse', SIN_RED); // la petición se perdió: el cambio no se hizo
    await m.u.click(boton(CAMBIARME));
    await titulo(SIN_CONFIRMAR);
    ocultar();
    vi.setSystemTime(Date.now() + 5 * 3_600_000); // los temporizadores, congelados
    await volverAVerla();
    await yaNoInsiste();
    expect(uniones(m)).toHaveLength(2);
    expect(m.entrada.otraMesa()).toBe('dentro');
  });

  // @ac AC-34.6
  it('también si lo que quedó colgado las cinco horas fue el propio toque', async () => {
    const m = await anaEnLaOcho();
    m.entrada.fallarUnaVez('unirse', SIN_RED);
    const soltar = m.entrada.retener('unirse');
    await m.u.click(boton(CAMBIARME));
    ocultar();
    vi.setSystemTime(Date.now() + 5 * 3_600_000);
    await volverAVerla();
    soltar();
    await avanzar(10);
    await yaNoInsiste();
    await avanzar(60_000);
    expect(uniones(m)).toHaveLength(2);
  });

  // @ac AC-34.6
  it('con el reloj del teléfono atrasado no se sabe cuánto pasó: tampoco sale nada solo', async () => {
    const m = await anaEnLaOcho();
    siempreFalla(m, SIN_RED, 1);
    await m.u.click(boton(CAMBIARME));
    await titulo(SIN_CONFIRMAR);
    ocultar();
    vi.setSystemTime(Date.now() - 3_600_000);
    await volverAVerla();
    await yaNoInsiste();
    expect(uniones(m)).toHaveLength(2);
  });

  // @ac AC-34.6
  it('si el reloj se atrasa a media repetición sin quedar antes del toque, el plazo es el de verdad', async () => {
    const m = await anaEnLaOcho();
    siempreFalla(m);
    await m.u.click(boton(CAMBIARME));
    await titulo(SIN_CONFIRMAR);
    await avanzar(170_000);
    vi.setSystemTime(Date.now() - 165_000); // para el reloj sólo pasaron unos segundos
    await avanzar(12_000);
    await yaNoInsiste();
    const alVencer = uniones(m).length;
    await avanzar(200_000);
    ocultar();
    await volverAVerla();
    expect(uniones(m)).toHaveLength(alVencer);
  });

  // @ac AC-34.6
  it('y si al vencer así había una en camino, se espera lo que conteste y no sale otra', async () => {
    const m = await anaEnLaOcho();
    siempreFalla(m, SIN_RED, 1);
    await m.u.click(boton(CAMBIARME));
    const soltar = m.entrada.retener('unirse');
    await avanzar(20_000);
    expect(uniones(m)).toHaveLength(3);
    vi.setSystemTime(Date.now() - 15_000);
    await avanzar(170_000);
    expect(screen.getByRole('heading', { name: SIN_CONFIRMAR })).toBeInTheDocument();
    siempreFalla(m);
    soltar();
    await avanzar(1_000);
    await yaNoInsiste();
    await avanzar(60_000);
    expect(uniones(m)).toHaveLength(3);
  });

  // @ac AC-34.6
  it('una repetición que sigue en camino al cumplirse el plazo se espera: lo que conteste vale', async () => {
    const m = await anaEnLaOcho();
    siempreFalla(m, SIN_RED, 1);
    await m.u.click(boton(CAMBIARME));
    const soltar = m.entrada.retener('unirse');
    await avanzar(TRES_MIN + 5_000);
    expect(uniones(m)).toHaveLength(3); // el toque de «Unirme», el de «Cambiarme» y la que está en camino
    expect(screen.getByRole('heading', { name: SIN_CONFIRMAR })).toBeInTheDocument();
    soltar();
    await sentadoEnLaOcho();
    expect(m.entrada.lugaresUsados()).toBe(1);
  });

  // @ac AC-34.6
  it('«Intentarlo ahora» sale en el momento, es el mismo intento y abre otros tres minutos', async () => {
    const m = await anaEnLaOcho();
    await sinSaber(m);
    siempreFalla(m, ERROR_500, 60);
    await m.u.click(boton('Intentarlo ahora'));
    await titulo(SIN_CONFIRMAR);
    expect(uniones(m)).toHaveLength(3);
    await avanzar(TRES_MIN - 15_000);
    expect(uniones(m).length).toBeGreaterThan(10); // otra vez solo
    expect(screen.getByRole('heading', { name: SIN_CONFIRMAR })).toBeInTheDocument();
    await avanzar(15_000);
    await yaNoInsiste();
    const [, primera, ...repetidas] = uniones(m);
    for (const r of repetidas) expect(r).toEqual(primera);
  });

  // @ac AC-34.6
  it('mientras repite, «Intentarlo ahora» también vuelve a contar desde ese toque', async () => {
    const m = await anaEnLaOcho();
    siempreFalla(m, ERROR_500, 90);
    await m.u.click(boton(CAMBIARME));
    await titulo(SIN_CONFIRMAR);
    await avanzar(120_000);
    await m.u.click(boton('Intentarlo ahora'));
    await avanzar(120_000);
    expect(screen.getByRole('heading', { name: SIN_CONFIRMAR })).toBeInTheDocument();
    await avanzar(65_000);
    await yaNoInsiste();
  });

  // @ac AC-34.6
  it('«Ver mi mesa» si el cambio sí se hizo: entra a la 8 con su lugar, y lo armado ya subió', async () => {
    const m = await anaEnLaOcho();
    m.entrada.noSuben([PLATILLO_A]);
    await sinSaber(m, () => m.entrada.perderRespuesta());
    await m.u.click(boton(VER_MI_MESA));
    await sentadoEnLaOcho();
    expect(uniones(m)).toHaveLength(2); // sólo se leyó
    expect(m.entrada.miembros()).toHaveLength(1);
    expect(m.entrada.lugaresUsados()).toBe(1);
    expect(m.almacen.leerCualquiera()).toBeNull();
    expect(await screen.findByText(/Guacamole de la casa/, { selector: '[role="status"] *, [role="alert"] *, [role="status"], [role="alert"]' })).toBeInTheDocument();
    expect(m.irAMesa).not.toHaveBeenCalled();
  });

  // @ac AC-34.6
  it('«Ver mi mesa» si no se hizo: vuelve a la 7, con lo que tenía confirmado', async () => {
    const m = await anaEnLaOcho();
    await sinSaber(m);
    await m.u.click(boton(VER_MI_MESA));
    expect(m.irAMesa).toHaveBeenCalledWith(LA_CEIBA);
    expect(uniones(m)).toHaveLength(2);
    expect(m.entrada.otraMesa()).toBe('dentro');
    cleanup();
    await montarMesa('/m/mesa', { pase: { restaurante: LA_CEIBA }, sims: { entrada: m.entrada, orden: m.orden } });
    expect(await titulo('Estás en la mesa 7')).toBeInTheDocument();
  });

  // @ac AC-34.6
  it('«Ver mi mesa» si no se hizo y la 7 ya se cerró: ve el menú de la 8, con lo armado, y puede unirse', async () => {
    const m = await anaEnLaOcho();
    await sinSaber(m);
    m.entrada.cerrarLaOtra();
    await m.u.click(boton(VER_MI_MESA));
    expect(await screen.findByRole('button', { name: 'Unirme a la mesa 8' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
    noDiceQueSigue();
    expect(m.almacen.leerCualquiera()?.items).toHaveLength(1);
    expect(uniones(m)).toHaveLength(2);
  });

  // En la variante cómoda `entrar` sienta en la mesa nueva a quien está libre: sólo se llama si `ver` dice que ya es suya.
  // @ac AC-34.6
  it.each([
    ['sigue en la 7', false],
    ['su pase ya no abre ninguna', true],
  ])('«Ver mi mesa» no une a nadie a la 8 si `ver` no la reconoce: %s', async (_caso, laSieteSeCerro) => {
    const m = await anaEnLaOcho();
    await sinSaber(m);
    if (laSieteSeCerro) m.entrada.cerrarLaOtra();
    const vistas = veces(m, 'ver');
    await m.u.click(boton(VER_MI_MESA));
    if (laSieteSeCerro) await screen.findByRole('button', { name: 'Unirme a la mesa 8' });
    else expect(m.irAMesa).toHaveBeenCalledWith(LA_CEIBA);
    expect(veces(m, 'ver')).toBeGreaterThan(vistas);
    expect(veces(m, 'entrar')).toBe(0);
    expect(uniones(m)).toHaveLength(2);
  });

  // @ac AC-34.6
  it.each([
    ['ver', SIN_RED],
    ['estado', errorSimulado(503, 'SERVICIO_OCUPADO')],
    ['estado', errorSimulado(429, 'DEMASIADAS_PETICIONES')],
  ] as const)('«Ver mi mesa» sin poder preguntar (`%s`): lo dice, no la mueve y se puede volver a tocar', async (metodo, error) => {
    const m = await anaEnLaOcho();
    await sinSaber(m);
    m.entrada.fallarUnaVez(metodo, error);
    await m.u.click(boton(VER_MI_MESA));
    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos abrir tu mesa');
    await yaNoInsisteTras();
    await m.u.click(boton(VER_MI_MESA));
    expect(m.irAMesa).toHaveBeenCalledWith(LA_CEIBA);

    async function yaNoInsisteTras() {
      expect(await titulo(SIN_SABER)).toBeInTheDocument();
      expect(m.irAMesa).not.toHaveBeenCalled();
      expect(boton('Intentarlo ahora')).toBeEnabled();
    }
  });

  // @ac AC-34.6
  it('cinco avisos de red en medio segundo son una sola petición', async () => {
    const m = await anaEnLaOcho();
    siempreFalla(m, SIN_RED, 3);
    await m.u.click(boton(CAMBIARME));
    await avanzar(12_000);
    const antes = uniones(m).length;
    const soltar = m.entrada.retener('unirse');
    for (let i = 0; i < 5; i += 1) {
      act(() => void window.dispatchEvent(new Event('online')));
      await avanzar(100);
    }
    expect(uniones(m)).toHaveLength(antes + 1);
    await avanzar(2_000);
    expect(uniones(m)).toHaveLength(antes + 1);
    soltar();
    await sentadoEnLaOcho();
  });

  // @ac AC-34.6
  it('si la red vuelve cuando acaba de fallar una, la siguiente espera a que pase un segundo', async () => {
    const m = await anaEnLaOcho();
    siempreFalla(m, SIN_RED, 1);
    await m.u.click(boton(CAMBIARME));
    await titulo(SIN_CONFIRMAR);
    for (let i = 0; i < 5; i += 1) act(() => void window.dispatchEvent(new Event('online')));
    await avanzar(700);
    expect(uniones(m)).toHaveLength(2);
    await avanzar(500);
    expect(uniones(m)).toHaveLength(3);
    await sentadoEnLaOcho();
  });

  // @ac AC-34.6
  it.each([
    ['el del propio toque', 0],
    ['el de una repetición', 1],
  ])('la vuelta de la red no se salta un `Retry-After` pendiente: %s', async (_caso, fallosAntes) => {
    const m = await anaEnLaOcho();
    siempreFalla(m, SIN_RED, fallosAntes);
    m.entrada.fallarUnaVez('unirse', errorSimulado(503, 'SERVICIO_OCUPADO', 'Ocupado.', 20));
    await m.u.click(boton(CAMBIARME));
    await titulo(SIN_CONFIRMAR);
    if (fallosAntes) await avanzar(4_000);
    const antes = uniones(m).length;
    for (let i = 0; i < 8; i += 1) {
      act(() => void window.dispatchEvent(new Event('online')));
      await avanzar(2_000);
    }
    expect(uniones(m)).toHaveLength(antes);
    await avanzar(5_500);
    await sentadoEnLaOcho();
    expect(uniones(m)).toHaveLength(antes + 1);
  });
});
