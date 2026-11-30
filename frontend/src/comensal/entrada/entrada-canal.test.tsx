import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA, crearServicioEntradaSimulado, type OpcionesEntradaSimulado } from '../../mocks/servicioEntradaSimulado';
import { PantallaEntrada } from './PantallaEntrada';
import { llamadasA } from './utilesPrueba';

const avanzar = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

function ocultar(oculto: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => oculto });
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

async function montar(opciones: OpcionesEntradaSimulado = {}) {
  const sim = crearServicioEntradaSimulado(opciones);
  const vista = render(<PantallaEntrada codigo={CODIGO_SEMILLA} servicio={sim.servicio} />);
  await screen.findByRole('heading', { name: 'Estás en la mesa 7' });
  return { sim, vista };
}

const lecturas = (sim: ReturnType<typeof crearServicioEntradaSimulado>) => llamadasA(sim, 'estado').length;

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  ocultar(false);
  vi.useRealTimers();
});

describe('la mesa por el canal de avisos', () => {
  // @ac AC-02.3
  it('quien se sienta aparece en ≤ 3 s por el aviso, sin sondeo mientras la línea vive', async () => {
    const { sim } = await montar({ linea: { modo: 'normal' } });
    await waitFor(() => expect(screen.getByText('Comensal 1')).toBeInTheDocument());
    const n = lecturas(sim);
    await avanzar(50_000);
    expect(lecturas(sim)).toBe(n);
    sim.sentarOtro();
    await avanzar(10);
    await waitFor(() => expect(screen.getByText('2 personas en la mesa')).toBeInTheDocument());
    expect(lecturas(sim)).toBe(n + 1);
    expect(llamadasA(sim, 'estado').at(-1)!.argumentos[0]).toMatch(/^"/); // con If-None-Match
  });

  // @ac AC-40.2
  it('si la lectura no trae la versión anunciada (cayó en otro worker), repite una vez a los 300 ms y no más', async () => {
    const { sim } = await montar({ linea: { modo: 'normal' } });
    await waitFor(() => expect(screen.getByText('Comensal 1')).toBeInTheDocument());
    const n = lecturas(sim);
    sim.lineas.avisar('"version-de-otro-worker"'); // la lectura contesta con la versión que el worker conoce
    await avanzar(10);
    await waitFor(() => expect(lecturas(sim)).toBe(n + 1));
    await avanzar(400);
    expect(lecturas(sim)).toBe(n + 2);
    await avanzar(10_000);
    expect(lecturas(sim)).toBe(n + 2);
  });

  // @ac AC-40.5
  it('con la ruta de eventos en 403 la mesa funciona: modo degradado de 3 s y sin tormenta en 5 min', async () => {
    const { sim } = await montar({ linea: { modo: 'prohibida' } });
    await avanzar(10_000);
    sim.sentarOtro();
    await avanzar(3100);
    await waitFor(() => expect(screen.getByText('2 personas en la mesa')).toBeInTheDocument());
    expect(screen.queryByRole('alert')).toBeNull();
    await avanzar(5 * 60_000);
    expect(sim.lineas.fuentes.length).toBeLessThanOrEqual(3 + 6);
    expect(lecturas(sim)).toBeLessThanOrEqual(5 * 20 + 3 + 6);
  });

  // @ac AC-40.5
  it('con la ruta de eventos en 404 (la de hoy, antes de T-3.20) la mesa funciona igual', async () => {
    const { sim } = await montar();
    await avanzar(10_000);
    sim.sentarOtro();
    await avanzar(3100);
    await waitFor(() => expect(screen.getByText('2 personas en la mesa')).toBeInTheDocument());
    sim.lineas.cambiarModo('normal'); // T-3.20 se despliega
    await avanzar(60_000);
    const n = lecturas(sim);
    await avanzar(30_000);
    expect(lecturas(sim)).toBe(n); // ya va por la línea
    expect(sim.lineas.abiertas()).toHaveLength(1);
  });

  // @ac AC-40.4
  it('la mesa se cierra: fin, la lectura da 410 y se ve «La mesa se cerró» sin volver a abrir la línea', async () => {
    const { sim } = await montar({ linea: { modo: 'normal' } });
    await waitFor(() => expect(screen.getByText('Comensal 1')).toBeInTheDocument());
    sim.cerrar();
    expect(await screen.findByRole('heading', { name: 'La mesa se cerró' })).toBeInTheDocument();
    const n = lecturas(sim);
    const lineas = sim.lineas.fuentes.length;
    await avanzar(5 * 60_000);
    expect(lecturas(sim)).toBe(n);
    expect(sim.lineas.fuentes).toHaveLength(lineas);
  });

  // @ac AC-40.4
  it('retirado al abrir la línea: un solo fin, «La mesa se cerró», sin reentrada ni otra línea', async () => {
    const { sim } = await montar({ linea: { modo: 'fin_al_abrir', motivoAlAbrir: 'retirado' } });
    expect(await screen.findByRole('heading', { name: 'La mesa se cerró' })).toBeInTheDocument();
    await avanzar(5 * 60_000);
    expect(llamadasA(sim, 'entrar')).toHaveLength(1);
    expect(sim.lineas.fuentes).toHaveLength(1);
    expect(lecturas(sim)).toBe(0);
  });

  // @ac AC-40.4
  it('una línea cerrada con el token vencido: la lectura da 401 y hay una sola reentrada, con su línea nueva', async () => {
    const { sim } = await montar({ linea: { modo: 'normal' } });
    await waitFor(() => expect(screen.getByText('Comensal 1')).toBeInTheDocument());
    sim.expirarToken();
    sim.lineas.cortar('rechazar');
    await avanzar(100);
    await waitFor(() => expect(llamadasA(sim, 'entrar')).toHaveLength(2));
    await avanzar(1000);
    expect(sim.lineas.abiertas()).toHaveLength(1);
    expect(llamadasA(sim, 'entrar')).toHaveLength(2);
  });

  // @ac AC-40.6
  it('con la página oculta no hay línea ni lecturas; al volver, una lectura inmediata', async () => {
    const { sim } = await montar({ linea: { modo: 'normal' } });
    await waitFor(() => expect(sim.lineas.abiertas()).toHaveLength(1));
    ocultar(true);
    expect(sim.lineas.abiertas()).toHaveLength(0);
    const n = lecturas(sim);
    sim.sentarOtro();
    await avanzar(10 * 60_000);
    expect(lecturas(sim)).toBe(n);
    ocultar(false);
    expect(lecturas(sim)).toBe(n + 1);
    await waitFor(() => expect(screen.getByText('2 personas en la mesa')).toBeInTheDocument());
    await waitFor(() => expect(sim.lineas.abiertas()).toHaveLength(1));
  });

  it('desmontar cierra la línea y no deja lecturas', async () => {
    const { sim, vista } = await montar({ linea: { modo: 'normal' } });
    await waitFor(() => expect(sim.lineas.abiertas()).toHaveLength(1));
    vista.unmount();
    expect(sim.lineas.abiertas()).toHaveLength(0);
    const n = lecturas(sim);
    await avanzar(5 * 60_000);
    expect(lecturas(sim)).toBe(n);
  });
});
