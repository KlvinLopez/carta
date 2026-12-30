/**
 * AC-34.7: «Ya estás en la mesa 3», atrasada. En otra pestaña la persona ya pasó a la 5: nada de lo que se toque aquí se hace
 * allá, y lo que diga la pantalla es de la mesa en la que está.
 */
import { act, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { errorSimulado } from '../../../mocks/servicioEntradaSimulado';
import { avanzar } from '../../orden/utilesPrueba';
import type { SesionMesa } from '../../SesionMesa';
import { abrirPestana, avisarDelEspejo, aviso, CODIGO_DE_LA_3, dosMesas, enLaMesa, loDe, NO_SE_HIZO, ponerVisible, props, tocar, yaEstasEnLa3, type DosMesas } from './utilesPrueba';

vi.mock('../../SesionMesa', async (original) => {
  const real = await original<{ SesionMesa: typeof SesionMesa }>();
  return { SesionMesa: (p: ComponentProps<typeof SesionMesa>) => <real.SesionMesa {...p} {...props.actuales} /> };
});

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  window.history.replaceState(null, '', '/');
});

const EN_LA_5 = 'Ya estás en la mesa 5 de La Ceiba';
const titulo = (nombre: string) => screen.findByRole('heading', { name: nombre });
const hay = (nombre: string) => screen.queryByRole('button', { name: nombre }) !== null;
const llamadas = (d: DosMesas) => [d.la3, d.la5, d.la8].map((m) => m.orden.avisosAlMesero());

describe('«Llamar a mi mesero» llama en la mesa que dice la pantalla, o no llama (AC-34.7)', () => {
  // @ac AC-34.7
  it('si ya está en otra, no se llama en ninguna y se lee en cuál está', async () => {
    const d = await dosMesas({ puedeCambiarse: false });
    const u = await yaEstasEnLa3(d);
    d.pasarA(d.la5);
    await tocar(u, 'Llamar a mi mesero')();
    await titulo(EN_LA_5);
    expect(llamadas(d)).toEqual([0, 0, 0]);
    expect(aviso()).toBe(NO_SE_HIZO);
    expect(screen.queryByText(/va para allá/)).toBeNull();
  });

  // @ac AC-34.7
  it('si sigue en ella, llama ahí', async () => {
    const d = await dosMesas({ puedeCambiarse: false });
    const u = await yaEstasEnLa3(d);
    await tocar(u, 'Llamar a mi mesero')();
    await screen.findByText('Avisamos al personal de la mesa 3: va para allá.');
    expect(llamadas(d)).toEqual([1, 0, 0]);
    expect(d.la3.orden.salidas).toEqual([{ metodo: 'llamarMesero', sesion: d.la3.entrada.sesion() }]);
  });

  // @ac AC-34.7
  it('una llamada que quizá salió en la de antes no se da por no hecha', async () => {
    const d = await dosMesas({ puedeCambiarse: false });
    const u = await yaEstasEnLa3(d);
    d.la3.orden.fallarUnaVez('llamarMesero', errorSimulado(0, 'SIN_CONEXION'));
    await tocar(u, 'Llamar a mi mesero')();
    d.pasarA(d.la5);
    await tocar(u, 'Llamar a mi mesero')();
    await titulo(EN_LA_5);
    expect(llamadas(d)).toEqual([0, 0, 0]);
    expect(aviso()).toBe('');
  });
});

describe('«Cambiarme a esta mesa» sólo la saca de la mesa que veía (AC-34.6, AC-34.7)', () => {
  // @ac AC-34.7
  it('si ya está en otra, no la deja: se lee en cuál está y se decide otra vez', async () => {
    const d = await dosMesas();
    const u = await yaEstasEnLa3(d);
    d.pasarA(d.la5);
    const de5 = loDe(d.la5);
    await tocar(u, 'Cambiarme a esta mesa')();
    await titulo(EN_LA_5);
    expect(aviso()).toBe(NO_SE_HIZO);
    // El segundo toque de un doble toque iba a la pantalla que decía la 3.
    await tocar(u, 'Cambiarme a esta mesa')();
    expect(d.esta()).toBe(5);
    expect(loDe(d.la5)).toBe(de5);
    await avanzar(700);
    await tocar(u, 'Cambiarme a esta mesa')();
    await enLaMesa(8);
    const [, primera, segunda] = d.alUnirse;
    expect(d.alUnirse.map((i) => i.sesion)).toEqual([undefined, d.la3.entrada.sesion(), d.la5.entrada.sesion()]);
    expect(segunda!.clave).not.toBe(primera!.clave);
    expect(aviso()).not.toContain(NO_SE_HIZO);
  });

  // @ac AC-34.7
  it('una llamada que quizá quedó no se niega, y tampoco calla la siguiente, que no se hizo', async () => {
    const d = await dosMesas({ puedeCambiarse: false });
    const u = await yaEstasEnLa3(d);
    const llamar = async () => {
      await tocar(u, 'Llamar a mi mesero')();
      await avanzar(700);
    };
    d.la3.orden.fallarUnaVez('llamarMesero', errorSimulado(0, 'SIN_CONEXION'));
    await llamar();
    d.la3.orden.fallarUnaVez('llamarMesero', errorSimulado(409, 'SESION_NO_VIGENTE')); // y al preguntar resulta ser la 3
    await llamar();
    await titulo('Ya estás en la mesa 3 de La Ceiba');
    expect(aviso()).toBe('');
    d.pasarA(d.la5);
    await llamar();
    await titulo(EN_LA_5);
    expect(aviso()).toBe(NO_SE_HIZO);
  });

  // @ac AC-34.6 AC-34.7
  it('sin respuesta se repite el mismo intento con la mesa que se veía, y lo que quizá se hizo no se niega', async () => {
    const d = await dosMesas();
    const u = await yaEstasEnLa3(d);
    vi.spyOn(d.la8.entrada.servicio, 'entrar').mockRejectedValueOnce(errorSimulado(0, 'SIN_CONEXION'));
    await tocar(u, 'Cambiarme a esta mesa')();
    await titulo('Estamos confirmando tu cambio de mesa');
    d.pasarA(d.la5);
    // Lo que otra pestaña guarde no lo interrumpe: lo que diga el servidor de este intento manda.
    await avisarDelEspejo();
    await titulo('Estamos confirmando tu cambio de mesa');
    await avanzar(10_000);
    await titulo(EN_LA_5);
    const [, primera, segunda] = d.alUnirse;
    expect(segunda).toEqual(primera);
    expect(d.esta()).toBe(5);
    expect(aviso()).toBe('');
  });

  // @ac AC-34.6 AC-34.7
  it('si sigue en ella, se cambia como siempre', async () => {
    const d = await dosMesas();
    const u = await yaEstasEnLa3(d);
    await tocar(u, 'Cambiarme a esta mesa')();
    await enLaMesa(8);
    expect(d.alUnirse.at(-1)).toMatchObject({ cambiarme: true, sesion: d.la3.entrada.sesion() });
    expect(aviso()).toBe('');
  });
});

describe('«Ya estás en la mesa 3» también pregunta sin que nadie toque (AC-34.7)', () => {
  const avisos: [string, () => Promise<unknown>][] = [
    ['otra pestaña guardó otra mesa', avisarDelEspejo],
    ['se vuelve a esta pestaña', async () => (await ponerVisible(false), ponerVisible(true))],
    ['se vuelve con «atrás»', () => act(async () => void window.dispatchEvent(new Event('pageshow')))],
  ];

  // @ac AC-34.7
  it.each(avisos)('%s: dice la 5, sin dar nada por no hecho', async (_, enterarse) => {
    const d = await dosMesas({ puedeCambiarse: false });
    await yaEstasEnLa3(d);
    d.pasarA(d.la5);
    await enterarse();
    await titulo(EN_LA_5);
    expect(aviso()).toBe('');
    expect(d.alUnirse).toHaveLength(1);
  });

  // @ac AC-34.6 AC-34.7
  it('con «Cambiarme» en camino no se pregunta: en cuál está lo contesta él', async () => {
    const d = await dosMesas();
    const u = await yaEstasEnLa3(d);
    const preguntas = () => d.la5.entrada.llamadas.filter((l) => l.metodo === 'estado').length;
    d.pasarA(d.la5);
    const contestar = d.retenerRespuesta('unirse');
    await tocar(u, 'Cambiarme a esta mesa')();
    await avisarDelEspejo();
    await avanzar(5_000);
    expect(preguntas()).toBe(0);
    await titulo('Ya estás en la mesa 3 de La Ceiba');
    await act(async () => contestar());
    await titulo(EN_LA_5);
    expect(aviso()).toBe(NO_SE_HIZO);
  });

  // @ac AC-34.6 AC-34.7
  it('un cambio que quedó sin confirmar calla la pregunta 3 minutos, y no más', async () => {
    const d = await dosMesas();
    const u = await yaEstasEnLa3(d);
    vi.spyOn(d.la8.entrada.servicio, 'entrar').mockRejectedValue(errorSimulado(0, 'SIN_CONEXION'));
    await tocar(u, 'Cambiarme a esta mesa')();
    await avanzar(180_000);
    await titulo('No pudimos confirmar tu cambio de mesa');
    d.pasarA(d.la5);
    await avisarDelEspejo();
    await avanzar(1_000);
    await titulo('No pudimos confirmar tu cambio de mesa');
    await ponerVisible(false);
    await avanzar(180_000);
    await ponerVisible(true);
    await titulo(EN_LA_5);
  });

  // @ac AC-34.7
  it('un cambio que quedó sin confirmar no calla la pregunta una vez abierta la mesa', async () => {
    const d = await dosMesas();
    const u = await yaEstasEnLa3(d);
    const entrar = d.la8.entrada.servicio.entrar;
    vi.spyOn(d.la8.entrada.servicio, 'entrar').mockRejectedValue(errorSimulado(0, 'SIN_CONEXION'));
    await tocar(u, 'Cambiarme a esta mesa')(); // sí quedó; lo que no llega es la respuesta
    await titulo('Estamos confirmando tu cambio de mesa');
    await avanzar(180_000);
    await titulo('No pudimos confirmar tu cambio de mesa');
    vi.mocked(d.la8.entrada.servicio.entrar).mockImplementation(entrar);
    await tocar(u, 'Ver mi mesa')();
    await enLaMesa(8);
    d.pasarA(d.la5);
    await avisarDelEspejo();
    await titulo(EN_LA_5);
  });

  // @ac AC-34.7
  it.each<[string, (d: DosMesas) => Promise<unknown>]>([
    ['se confirmó', async (d) => (await enLaMesa(8), d.pasarA(d.la5), avisarDelEspejo())],
    ['fue que no', async (d) => expect(d.alUnirse).toHaveLength(3)],
  ])('ni uno que al final %s, si después va de una mesa a otra', async (caso, enterarse) => {
    const d = await dosMesas();
    const u = await yaEstasEnLa3(d);
    vi.spyOn(d.la8.entrada.servicio, 'entrar').mockRejectedValueOnce(errorSimulado(0, 'SIN_CONEXION'));
    await tocar(u, 'Cambiarme a esta mesa')();
    await titulo('Estamos confirmando tu cambio de mesa');
    if (caso === 'fue que no') d.pasarA(d.la5);
    await avanzar(10_000);
    await enterarse(d);
    await titulo(EN_LA_5);
    d.pasarA(d.la3);
    await avisarDelEspejo();
    await titulo('Ya estás en la mesa 3 de La Ceiba');
  });

  // @ac AC-34.7
  it('y «Seguir en la mesa 5» la abre sin volver a decirlo', async () => {
    const d = await dosMesas({ puedeCambiarse: false });
    const u = abrirPestana(d, `/m/${CODIGO_DE_LA_3}/menu`);
    await enLaMesa(3);
    d.pasarA(d.la5);
    await avisarDelEspejo();
    await titulo(EN_LA_5);
    await avanzar(700);
    await tocar(u, 'Seguir en la mesa 5')();
    await enLaMesa(5);
    expect(aviso()).toBe('');
  });

  // @ac AC-34.7
  it('si resulta ser la misma, conserva sus botones y no vuelve a preguntar por lo mismo', async () => {
    const d = await dosMesas();
    await yaEstasEnLa3(d);
    d.pasarA(d.la5);
    d.cookieDe(d.la3); // la cookie regresó; lo guardado, no
    const preguntas = () => d.la3.entrada.llamadas.filter((l) => l.metodo === 'estado').length;
    const antes = preguntas();
    for (let vez = 0; vez < 8; vez++) await avisarDelEspejo();
    await titulo('Ya estás en la mesa 3 de La Ceiba');
    expect(preguntas()).toBe(antes + 1);
    expect(hay('Cambiarme a esta mesa')).toBe(true);
    expect(aviso()).toBe('');
  });
});

// @ac AC-34.7
it('contra la API de antes, que no dice de qué sesión habla, todo sale como siempre', async () => {
  const d = await dosMesas({ comparaLaMesa: false, puedeCambiarse: false });
  const u = await yaEstasEnLa3(d);
  d.pasarA(d.la5);
  await avisarDelEspejo();
  await tocar(u, 'Llamar a mi mesero')();
  await screen.findByText('Avisamos al personal de la mesa 3: va para allá.');
  expect(d.la5.orden.salidas).toEqual([{ metodo: 'llamarMesero', sesion: undefined }]);
});
