import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Lectura } from './canal';
import { iniciarSondeo, SONDEO_SOLICITUD_MS } from './sondeo';

let visibilidad: 'visible' | 'hidden' = 'visible';
beforeEach(() => {
  visibilidad = 'visible';
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-07T20:00:00Z'));
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibilidad });
});
afterEach(() => vi.useRealTimers());
const avanzar = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const cambiar = (v: 'visible' | 'hidden') => {
  visibilidad = v;
  document.dispatchEvent(new Event('visibilitychange'));
};

describe('propuestas de la lente: sondeo de la solicitud', () => {
  // @ac AC-33.2
  it('pagehide (iOS manda la página al fondo sin visibilitychange) cancela la lectura y apaga el temporizador', async () => {
    const leer = vi.fn(async (): Promise<Lectura> => ({ tipo: 'ok', etag: null }));
    const s = iniciarSondeo({ leer });
    await avanzar(0);
    expect(vi.getTimerCount()).toBe(1);
    window.dispatchEvent(new Event('pagehide'));
    expect(vi.getTimerCount()).toBe(0);
    await avanzar(SONDEO_SOLICITUD_MS * 5);
    expect(leer).toHaveBeenCalledTimes(1);
    s.detener();
  });

  // @ac AC-33.2
  it('la guarda de 1 s: visibilitychange y online casi a la vez dan una sola lectura', async () => {
    const leer = vi.fn(async (): Promise<Lectura> => ({ tipo: 'ok', etag: null }));
    const s = iniciarSondeo({ leer });
    await avanzar(0);
    cambiar('hidden');
    await avanzar(2000);
    cambiar('visible');
    await avanzar(100); // la lectura ya terminó: sólo la guarda de 1 s frena la siguiente
    window.dispatchEvent(new Event('online'));
    await avanzar(100);
    expect(leer).toHaveBeenCalledTimes(2); // la inicial y una al volver, no dos
    s.detener();
  });

  // @ac AC-33.2
  it('ocultar y mostrar en menos de 1 s no deja el sondeo muerto: la vuelta se programa para cuando cierre la guarda', async () => {
    const leer = vi.fn(async (): Promise<Lectura> => ({ tipo: 'ok', etag: null }));
    const s = iniciarSondeo({ leer });
    await avanzar(200);
    cambiar('hidden');
    await avanzar(200);
    cambiar('visible'); // a los 400 ms: dentro de la guarda y sin nada vivo
    await avanzar(10 * 60_000);
    expect(leer.mock.calls.length).toBeGreaterThan(1);
    expect(leer.mock.calls.length).toBeGreaterThan(50); // y sigue cada 5 s, no una sola vez
    s.detener();
  });

  // @ac AC-33.2
  it('un Retry-After de 120 s se respeta entero (hasta 300 s), no se recorta a 30 s', async () => {
    const respuestas: Lectura[] = [{ tipo: 'fallo', reintentarEnS: 120 }];
    const leer = vi.fn(async (): Promise<Lectura> => respuestas.shift() ?? { tipo: 'ok', etag: null });
    const s = iniciarSondeo({ leer });
    await avanzar(0);
    await avanzar(31_000);
    expect(leer).toHaveBeenCalledTimes(1);
    await avanzar(90_000); // 121 s en total
    expect(leer).toHaveBeenCalledTimes(2);
    s.detener();
  });

  // @ac AC-33.2
  it('tras un 429 de 60 s, ocultar y mostrar a los 5 s no lee hasta los 60 s', async () => {
    const respuestas: Lectura[] = [{ tipo: 'fallo', reintentarEnS: 60 }];
    const leer = vi.fn(async (): Promise<Lectura> => respuestas.shift() ?? { tipo: 'ok', etag: null });
    const s = iniciarSondeo({ leer });
    await avanzar(0);
    await avanzar(5000);
    cambiar('hidden');
    cambiar('visible');
    await avanzar(54_000);
    expect(leer).toHaveBeenCalledTimes(1); // 59 s: todavía no
    await avanzar(1500);
    expect(leer).toHaveBeenCalledTimes(2); // y a los 60 s, sí
    s.detener();
  });
});
