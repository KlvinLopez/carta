/**
 * El aviso de una lectura fallida de la cuenta se quita solo cuando el servidor vuelve (T-4.96, AC-13.5), también con la
 * hoja abierta y la cuenta sin cerrar; y la lectura que contesta no borra lo que se le respondió a la persona por algo
 * que intentó.
 */
import { act, renderHook, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi, ESTADO_SIN_RED } from '../../compartido/http';
import { CODIGO_SEMILLA } from '../../mocks/servicioEntradaSimulado';
import { crearServicioCuentaSimulado } from '../../mocks/servicioCuentaSimulado';
import type { SesionEstado } from '../entrada/servicio';
import { abrirMiOrden, avanzar, montarMesa, screen } from '../orden/utilesPrueba';
import { useCuenta } from './useCuenta';

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  ocultar(false);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function ocultar(oculto: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => oculto });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (oculto ? 'hidden' : 'visible') });
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
}

const GENERICO = 'No pudimos completar la acción. Inténtalo de nuevo.';
const SIN_CONEXION = 'Sin conexión. Tu cuenta sigue como estaba; inténtalo de nuevo cuando vuelva la red.';
const EN_10_MIN = 22;
const ocupado = () => new ErrorApi(503, 'SERVICIO_OCUPADO', 'x');
const sinRed = () => new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x');
const seVe = (texto: string) => screen.queryByText(texto) !== null;

async function conLaHoja() {
  const m = await montarMesa(`/m/${CODIGO_SEMILLA}/menu`);
  await m.u.click(within(await abrirMiOrden(m.u)).getByRole('button', { name: 'Cerrar mi cuenta' }));
  const hoja = await screen.findByRole('dialog', { name: 'Cerrar mi cuenta' });
  await avanzar(1000);
  const lecturas = () => m.cuenta.llamadas.filter((l) => l.metodo === 'obtener').length;
  const cambiaLaMesa = async () => {
    act(() => m.entrada.fijarFase('armando'));
    await avanzar(200);
  };
  return { ...m, hoja, lecturas, cambiaLaMesa };
}
const caida = (cuenta: ReturnType<typeof crearServicioCuentaSimulado>, veces = 100, error = ocupado) => {
  for (let i = 0; i < veces; i++) cuenta.fallarUnaVez('obtener', error());
};
async function pasan(ms: number) {
  for (let queda = ms; queda > 0; queda -= 60_000) await avanzar(Math.min(queda, 60_000));
}

describe('la hoja de la cuenta sin cerrar', () => {
  // @ac AC-13.5
  it('el aviso se quita solo a los 3 s, sin que la mesa cambie, y no se sigue leyendo', async () => {
    const m = await conLaHoja();
    caida(m.cuenta, 1);
    await m.cambiaLaMesa();
    expect(seVe(GENERICO)).toBe(true);
    const antes = m.lecturas();
    await avanzar(2_500);
    expect([m.lecturas() - antes, seVe(GENERICO)]).toEqual([0, true]);
    await avanzar(500);
    expect([m.lecturas() - antes, seVe(GENERICO)]).toEqual([1, false]);
    await pasan(600_000);
    expect(m.lecturas() - antes).toBe(1);
  });

  // @ac AC-13.5
  it('control: con el servidor todavía caído el aviso sigue y salen sólo las lecturas del retroceso', async () => {
    const m = await conLaHoja();
    caida(m.cuenta);
    await m.cambiaLaMesa();
    const antes = m.lecturas();
    await pasan(600_000);
    expect([m.lecturas() - antes, seVe(GENERICO)]).toEqual([EN_10_MIN, true]);
  });

  // @ac AC-13.5
  it('un 404 se dice y no insiste', async () => {
    const m = await conLaHoja();
    m.cuenta.fallarUnaVez('obtener', new ErrorApi(404, 'CUENTA_NO_ENCONTRADA', 'x'));
    await m.cambiaLaMesa();
    const antes = m.lecturas();
    await pasan(600_000);
    expect([m.lecturas() - antes, seVe(GENERICO)]).toEqual([0, true]);
  });

  // @ac AC-28.3
  it('con la página oculta no sale ninguna; al cerrar la hoja, tampoco', async () => {
    const m = await conLaHoja();
    caida(m.cuenta);
    await m.cambiaLaMesa();
    ocultar(true);
    let antes = m.lecturas();
    await pasan(600_000);
    expect(m.lecturas() - antes).toBe(0);
    ocultar(false);
    await avanzar(5_000);
    await m.u.click(within(m.hoja).getByRole('button', { name: 'Cerrar la hoja de mi cuenta' }));
    antes = m.lecturas();
    await pasan(600_000);
    expect(m.lecturas() - antes).toBe(0);
  });

  // @ac AC-13.5
  it('la lectura que contesta no borra lo que se le respondió a la persona', async () => {
    const m = await conLaHoja();
    m.cuenta.fallarUnaVez('cerrar', sinRed());
    await m.u.click(within(m.hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    await screen.findByText(SIN_CONEXION);
    const antes = m.lecturas();
    await m.cambiaLaMesa();
    expect([m.lecturas() - antes, seVe(SIN_CONEXION)]).toEqual([1, true]);
  });

  // @ac AC-13.5
  it('una lectura que falla después no sustituye la respuesta, ni la repetición que contesta la borra', async () => {
    const m = await conLaHoja();
    m.cuenta.fallarUnaVez('cerrar', sinRed());
    await m.u.click(within(m.hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    await screen.findByText(SIN_CONEXION);
    caida(m.cuenta, 1);
    await m.cambiaLaMesa();
    const antes = m.lecturas();
    expect([seVe(SIN_CONEXION), seVe(GENERICO)]).toEqual([true, false]);
    await avanzar(3_100);
    expect([m.lecturas() - antes, seVe(SIN_CONEXION)]).toEqual([1, true]);
  });

  // @ac AC-13.5
  it('la respuesta a la persona se va al cerrar la hoja: al volver a abrirla no está', async () => {
    const m = await conLaHoja();
    m.cuenta.fallarUnaVez('cerrar', sinRed());
    await m.u.click(within(m.hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    await screen.findByText(SIN_CONEXION);
    await m.u.click(within(m.hoja).getByRole('button', { name: 'Cerrar la hoja de mi cuenta' }));
    await avanzar(1000);
    await m.u.click(within(await abrirMiOrden(m.u)).getByRole('button', { name: 'Cerrar mi cuenta' }));
    await screen.findByRole('dialog', { name: 'Cerrar mi cuenta' });
    await avanzar(1000);
    expect(seVe(SIN_CONEXION)).toBe(false);
  });
});

describe('useCuenta', () => {
  const estado = (yo: string, mio: string) => ({ id: 'S', yo, miembros: [{ id: yo, alias: 'x', estado: mio }], total_miembros: 1, listos: 0 }) as unknown as SesionEstado;

  // @ac AC-13.5
  it('con una acción en camino no se repite la lectura; al contestar, sí', async () => {
    const sim = crearServicioCuentaSimulado();
    await sim.servicio.cerrar(0, null);
    const cerrada = estado('a', 'cuenta_cerrada');
    caida(sim, 1);
    const { result } = renderHook(() => useCuenta({ estado: cerrada, servicio: sim.servicio, activa: true }));
    await avanzar(100);
    expect(result.current.aviso).toBe('generico');
    const lecturas = () => sim.llamadas.filter((l) => l.metodo === 'obtener').length;
    const antes = lecturas();
    const soltar = sim.retener('yaPague');
    act(() => void result.current.yaPague());
    await pasan(120_000);
    expect(lecturas() - antes).toBe(0);
    await act(async () => soltar());
    await pasan(60_000);
    expect(lecturas() - antes).toBe(1);
    expect(result.current.aviso).toBeNull();
  });

  // @ac AC-13.5
  it('otra persona en el teléfono no hereda la respuesta que se le dio a la anterior', async () => {
    const sim = crearServicioCuentaSimulado();
    const { result, rerender } = renderHook((p: { estado: SesionEstado }) => useCuenta({ estado: p.estado, servicio: sim.servicio, activa: true }), { initialProps: { estado: estado('a', 'armando') } });
    await avanzar(100);
    sim.fallarUnaVez('cerrar', sinRed());
    await act(async () => void (await result.current.cerrar(0)));
    expect(result.current.aviso).toBe('sin_conexion');
    rerender({ estado: estado('b', 'armando') });
    await avanzar(100);
    expect(result.current.aviso).toBeNull();
  });
});
