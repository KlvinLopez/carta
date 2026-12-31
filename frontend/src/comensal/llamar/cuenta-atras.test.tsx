/**
 * La cuenta atrás de la llamada es de toda la mesa (T-4.151, AC-50.15): sale de `llamada_en` y de la hora del servidor, una sola
 * vez por cada llamada, y con ella se aclara la duda de una llamada cuya respuesta se perdió.
 */
import { screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { diferido } from '../orden/utilesPrueba';
import { avanzar, montarMesa } from '../orden/utilesPrueba';
import { abrirCampana, llamarAlMesero } from '../mesa/utilesPrueba';

const RUTA = `/m/${CODIGO_SEMILLA}/menu`;
type Mesa = Awaited<ReturnType<typeof montarMesa>>;

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

/** La mesa trae una llamada de hace `ms` (según el reloj del servidor). */
const llamaronHace = (m: Mesa, ms: number) => m.entrada.fijarLlamada(new Date(m.entrada.horaDelServidor() - ms).toISOString());
/** La cifra que se ve en la hoja, sin lo que oye el lector. */
const cuentaEn = (hoja: HTMLElement) => hoja.querySelector('[data-cuenta]')?.textContent ?? null;
/** «2:00» de hace un instante: mientras se abre la hoja pasa algún segundo. */
const DOS_MINUTOS = /^Mesero avisado · otra llamada en (2:00|1:5[789])$/;
const segundosEn = (hoja: HTMLElement) => {
  const [m, s] = /(\d+):(\d\d)$/.exec(cuentaEn(hoja)!)!.slice(1).map(Number);
  return m! * 60 + s!;
};
const llamar = (hoja: HTMLElement) => within(hoja).queryByRole('button', { name: 'Llamar al mesero' });
const claves = (m: Mesa) => m.orden.llamadas.filter((l) => l.metodo === 'llamarMesero').map((l) => l.argumentos[0]);
/** Otra lectura de la mesa sin que cambie la llamada. */
const otraLectura = async (m: Mesa) => {
  m.entrada.sentarOtro();
  await avanzar(400);
};

describe('toda la mesa ve que el mesero ya está avisado', () => {
  // @ac AC-50.15
  it('quien no llamó lee cuánto falta', async () => {
    const m = await montarMesa(RUTA);
    llamaronHace(m, 60_000);
    await avanzar(400);
    const hoja = await abrirCampana(m.u);
    expect(cuentaEn(hoja)).toMatch(DOS_MINUTOS);
    expect(within(hoja).getByRole('button', { name: 'Mesero avisado. Otra llamada en 2 minutos.' })).toBeDisabled();
    expect(llamar(hoja)).toBeNull();
    expect(screen.getByRole('button', { name: 'Pedir algo al mesero. Ya está avisado' })).toBeInTheDocument();
  });

  // @ac AC-50.15
  it.each([
    ['adelantado', 600_000],
    ['atrasado', -600_000],
  ])('con el reloj del teléfono %s la cuenta sale de la hora del servidor', async (_como, desfase) => {
    const m = await montarMesa(RUTA, { entrada: { desfaseDelServidorMs: desfase } });
    llamaronHace(m, 60_000);
    await avanzar(400);
    expect(cuentaEn(await abrirCampana(m.u))).toMatch(DOS_MINUTOS);
  });

  // @ac AC-50.15
  it('nunca pasa de 3 minutos, aunque el reloj del servidor diga que la llamada es de más adelante', async () => {
    const m = await montarMesa(RUTA);
    llamaronHace(m, -60_000);
    await avanzar(400);
    expect(cuentaEn(await abrirCampana(m.u))).toBe('Mesero avisado · otra llamada en 3:00');
  });

  // @ac AC-50.15
  it('se cuenta una vez por llamada: otra lectura con otra hora del servidor no hace brincar la cifra', async () => {
    const m = await montarMesa(RUTA);
    llamaronHace(m, 60_000);
    await avanzar(400);
    const hoja = await abrirCampana(m.u);
    const antes = segundosEn(hoja);
    m.entrada.fijarDesfase(40_000);
    await otraLectura(m);
    expect(antes - segundosEn(hoja)).toBeLessThanOrEqual(2);
  });

  // @ac AC-50.15
  it('una llamada de hace más de 3 minutos no apaga el botón', async () => {
    const m = await montarMesa(RUTA);
    llamaronHace(m, 181_000);
    await avanzar(400);
    expect(llamar(await abrirCampana(m.u))).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Pedir algo al mesero' })).toBeInTheDocument();
  });

  // @ac AC-50.15
  it('a los 3 minutos se apaga sola, sin preguntar nada', async () => {
    const m = await montarMesa(RUTA);
    llamaronHace(m, 170_000);
    await avanzar(400);
    const hoja = await abrirCampana(m.u);
    const lecturas = m.entrada.llamadas.filter((l) => l.metodo === 'estado').length;
    await avanzar(11_000);
    expect(llamar(hoja)).toBeEnabled();
    expect(m.entrada.llamadas.filter((l) => l.metodo === 'estado')).toHaveLength(lecturas);
  });

  // @ac AC-50.15
  it('la cuenta de quien llamó es la misma: lo que la mesa trae de su llamada no la reinicia ni la hace brincar', async () => {
    const m = await montarMesa(RUTA);
    const hoja = await llamarAlMesero(m.u);
    await avanzar(30_000);
    m.entrada.fijarDesfase(-4_000);
    await otraLectura(m);
    expect(cuentaEn(hoja)).toMatch(/otra llamada en 2:(29|30)$/);
  });

  // @ac AC-50.15
  it('un reintento que resultó ser la primera llamada corre sus 3 minutos desde ahí, no desde el primer toque', async () => {
    const m = await montarMesa(RUTA);
    m.orden.fallarUnaVez('llamarMesero', errorSimulado(0, 'SIN_RED', 'x')); // éste no llegó
    const hoja = await llamarAlMesero(m.u);
    await avanzar(100_000);
    await m.u.click(llamar(hoja)!);
    expect(claves(m)[1]).toBe(claves(m)[0]);
    await within(hoja).findByRole('button', { name: /^Mesero avisado/ });
    await avanzar(400);
    expect(cuentaEn(hoja)).toMatch(/otra llamada en (3:00|2:59)$/);
  });

  // @ac AC-50.15
  it('sin el dato (una API de antes) no se apaga la espera de quien acaba de llamar', async () => {
    const m = await montarMesa(RUTA);
    const hoja = await llamarAlMesero(m.u);
    m.entrada.fijarLlamada(null);
    await avanzar(400);
    expect(cuentaEn(hoja)).toMatch(/otra llamada en (3:00|2:59)$/);
  });
});

describe('«No sabemos si…» se aclara cuando la mesa enseña la llamada (T-4.142)', () => {
  const sinRed = () => errorSimulado(0, 'SIN_RED', 'x');

  // @ac AC-50.15
  it('respuesta perdida: la mesa trae la llamada y sale «Mesero avisado», sin aviso de duda', async () => {
    const m = await montarMesa(RUTA);
    m.orden.perderRespuesta('llamarMesero', sinRed());
    const hoja = await llamarAlMesero(m.u);
    await within(hoja).findByRole('button', { name: /^Mesero avisado/ });
    expect(within(hoja).queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/tu mesero recibió el aviso/)).toBeNull();
  });

  // @ac AC-50.15
  it('si la mesa lo enseñó antes de que se perdiera la respuesta, la duda no llega a verse', async () => {
    const m = await montarMesa(RUTA);
    const respuesta = diferido<never>();
    m.orden.servicio.llamarMesero = () => {
      m.entrada.fijarLlamada();
      return respuesta.promesa;
    };
    const hoja = await llamarAlMesero(m.u);
    await avanzar(400);
    respuesta.rechazar(sinRed());
    await avanzar(400);
    expect(within(hoja).queryByRole('alert')).toBeNull();
    expect(cuentaEn(hoja)).toMatch(/otra llamada en (3:00|2:59)$/);
  });

  // @ac AC-50.15
  it('aclarada la duda, la clave se suelta: pasada la espera, otro toque es otra llamada', async () => {
    const m = await montarMesa(RUTA);
    m.orden.fallarUnaVez('llamarMesero', sinRed());
    const hoja = await llamarAlMesero(m.u);
    // Otra persona había llamado hace 100 s y este teléfono no lo sabía: la espera acaba antes de que la clave caduque sola.
    llamaronHace(m, 100_000);
    await avanzar(400);
    expect(within(hoja).queryByRole('alert')).toBeNull();
    await avanzar(81_000);
    expect(within(hoja).queryByRole('alert')).toBeNull(); // acabada esa espera, la duda no vuelve
    await m.u.click(llamar(hoja)!);
    expect(claves(m)).toHaveLength(2);
    expect(claves(m)[1]).not.toBe(claves(m)[0]);
  });

  // @ac AC-50.15
  it('no la aclara la misma que se veía al tocar: no dice si este aviso llegó', async () => {
    const m = await montarMesa(RUTA, { orden: { alLlamar: () => undefined } });
    llamaronHace(m, 10_000);
    await avanzar(400);
    // El reloj del teléfono salta 200 s: su cuenta se acaba y el botón vuelve, pero para el servidor la llamada sigue viva.
    vi.setSystemTime(Date.now() + 200_000);
    m.entrada.fijarDesfase(-200_000);
    await otraLectura(m);
    await avanzar(1_000);
    m.orden.perderRespuesta('llamarMesero', sinRed());
    const hoja = await llamarAlMesero(m.u);
    await otraLectura(m);
    expect(await within(hoja).findByRole('alert')).toHaveTextContent('no sabemos si tu mesero recibió el aviso');
    expect(llamar(hoja)).toBeEnabled();
  });

  // @ac AC-50.15
  it('no la aclara una de antes, que ya venció', async () => {
    const m = await montarMesa(RUTA, { orden: { alLlamar: () => undefined } });
    m.orden.perderRespuesta('llamarMesero', sinRed());
    const hoja = await llamarAlMesero(m.u);
    llamaronHace(m, 240_000);
    await otraLectura(m);
    expect(await within(hoja).findByRole('alert')).toHaveTextContent('no sabemos si tu mesero recibió el aviso');
    expect(llamar(hoja)).toBeEnabled();
  });
});
