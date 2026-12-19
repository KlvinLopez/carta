import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Lectura } from './canal';
import { iniciarSondeo, SONDEO_GUARDA_MS, SONDEO_RETROCESO_MAX_MS, SONDEO_CADA_MS } from './sondeo';

let visibilidad: 'visible' | 'hidden' = 'visible';

function ocultar(valor: 'visible' | 'hidden') {
  visibilidad = valor;
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  visibilidad = 'visible';
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-07T20:00:00Z'));
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibilidad });
});
afterEach(() => {
  vi.useRealTimers();
});

const avanzar = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe('sondeo sin línea (la espera del aparato del personal)', () => {
  it('pregunta al abrir y cada 5 s mientras la página se ve, con el ETag de la respuesta anterior', async () => {
    const leer = vi.fn<(etag: string | null, signal: AbortSignal) => Promise<Lectura>>().mockImplementation(async () => ({ tipo: 'ok', etag: '"a"' }));
    const s = iniciarSondeo({ leer });
    await avanzar(0);
    expect(leer).toHaveBeenCalledTimes(1);
    expect(leer.mock.calls[0]![0]).toBeNull();
    await avanzar(SONDEO_CADA_MS);
    expect(leer).toHaveBeenCalledTimes(2);
    expect(leer.mock.calls[1]![0]).toBe('"a"');
    await avanzar(SONDEO_CADA_MS * 3);
    expect(leer).toHaveBeenCalledTimes(5);
    s.detener();
    await avanzar(SONDEO_CADA_MS * 3);
    expect(leer).toHaveBeenCalledTimes(5);
  });

  // @ac AC-40.6
  it('con la página oculta cancela la lectura en vuelo y no deja temporizador; al verse, lee enseguida', async () => {
    const señales: AbortSignal[] = [];
    const leer = vi.fn(async (_e: string | null, signal: AbortSignal): Promise<Lectura> => {
      señales.push(signal);
      return { tipo: 'ok', etag: null };
    });
    iniciarSondeo({ leer });
    await avanzar(0);
    expect(leer).toHaveBeenCalledTimes(1);
    ocultar('hidden');
    await avanzar(SONDEO_CADA_MS * 10);
    expect(leer).toHaveBeenCalledTimes(1); // nada con la página oculta
    expect(vi.getTimerCount()).toBe(0);
    ocultar('visible');
    await avanzar(0);
    expect(leer).toHaveBeenCalledTimes(2); // una lectura inmediata al volver
    await avanzar(SONDEO_CADA_MS);
    expect(leer).toHaveBeenCalledTimes(3);
  });

  it('una lectura en vuelo al ocultarse se cancela y su respuesta tardía no programa nada', async () => {
    let soltar!: (l: Lectura) => void;
    let señal!: AbortSignal;
    const leer = vi.fn((_e: string | null, signal: AbortSignal) => {
      señal = signal;
      return new Promise<Lectura>((r) => (soltar = r));
    });
    iniciarSondeo({ leer });
    await avanzar(0);
    ocultar('hidden');
    expect(señal.aborted).toBe(true);
    soltar({ tipo: 'ok', etag: '"x"' });
    await avanzar(SONDEO_CADA_MS * 3);
    expect(leer).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('nacida con la página oculta no pregunta hasta que se vea', async () => {
    visibilidad = 'hidden';
    const leer = vi.fn(async (): Promise<Lectura> => ({ tipo: 'ok', etag: null }));
    iniciarSondeo({ leer });
    await avanzar(SONDEO_CADA_MS * 3);
    expect(leer).not.toHaveBeenCalled();
    ocultar('visible');
    await avanzar(0);
    expect(leer).toHaveBeenCalledTimes(1);
  });

  it('una ráfaga de eventos de visibilidad o de red cuenta una sola vez (guarda de 1 s)', async () => {
    const leer = vi.fn(async (): Promise<Lectura> => ({ tipo: 'ok', etag: null }));
    iniciarSondeo({ leer });
    await avanzar(0);
    ocultar('hidden');
    ocultar('visible');
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('pageshow'));
    await avanzar(0);
    expect(leer.mock.calls.length).toBeLessThanOrEqual(2);
    await avanzar(SONDEO_GUARDA_MS + 10);
    window.dispatchEvent(new Event('online'));
    await avanzar(0);
    expect(leer.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it('un fallo retrocede al doble, hasta 30 s, y un acierto vuelve a 5 s', async () => {
    const respuestas: Lectura[] = [{ tipo: 'fallo', reintentarEnS: null }, { tipo: 'fallo', reintentarEnS: null }, { tipo: 'ok', etag: null }];
    const leer = vi.fn(async (): Promise<Lectura> => respuestas.shift() ?? { tipo: 'ok', etag: null });
    iniciarSondeo({ leer });
    await avanzar(0);
    expect(leer).toHaveBeenCalledTimes(1);
    await avanzar(SONDEO_CADA_MS * 2 - 1);
    expect(leer).toHaveBeenCalledTimes(1); // 10 s tras el primer fallo
    await avanzar(1);
    expect(leer).toHaveBeenCalledTimes(2);
    await avanzar(SONDEO_CADA_MS * 4); // 20 s tras el segundo
    expect(leer).toHaveBeenCalledTimes(3);
    await avanzar(SONDEO_CADA_MS);
    expect(leer).toHaveBeenCalledTimes(4);
    expect(SONDEO_RETROCESO_MAX_MS).toBe(30_000);
  });

  it('respeta un `cada` propio: con 8 s, nada a los 7.9 s y una lectura a los 8 s', async () => {
    const leer = vi.fn(async (): Promise<Lectura> => ({ tipo: 'ok', etag: null }));
    const s = iniciarSondeo({ leer, cada: 8000 });
    await avanzar(0);
    expect(leer).toHaveBeenCalledTimes(1);
    await avanzar(7900);
    expect(leer).toHaveBeenCalledTimes(1);
    await avanzar(100);
    expect(leer).toHaveBeenCalledTimes(2);
    s.detener();
  });

  it('con primeraLecturaTrasCada la primera lectura espera `cada` (quien lo arranca acaba de preguntar)', async () => {
    const leer = vi.fn(async (): Promise<Lectura> => ({ tipo: 'ok', etag: null }));
    const s = iniciarSondeo({ leer, cada: 5000, primeraLecturaTrasCada: true });
    await avanzar(4999);
    expect(leer).not.toHaveBeenCalled();
    await avanzar(1);
    expect(leer).toHaveBeenCalledTimes(1);
    await avanzar(5000);
    expect(leer).toHaveBeenCalledTimes(2);
    s.detener();
  });

  // @ac AC-40.6
  it('con primeraLecturaTrasCada, volver a verse sigue leyendo al instante', async () => {
    const leer = vi.fn(async (): Promise<Lectura> => ({ tipo: 'ok', etag: null }));
    const s = iniciarSondeo({ leer, cada: 5000, primeraLecturaTrasCada: true });
    await avanzar(2000);
    ocultar('hidden');
    await avanzar(60_000);
    expect(leer).not.toHaveBeenCalled(); // nada con la página oculta
    ocultar('visible');
    await avanzar(0);
    expect(leer).toHaveBeenCalledTimes(1);
    s.detener();
  });

  it('un 429 con Retry-After se respeta; «detenida» apaga el sondeo', async () => {
    const respuestas: Lectura[] = [{ tipo: 'fallo', reintentarEnS: 12 }, { tipo: 'detenida' }];
    const leer = vi.fn(async (): Promise<Lectura> => respuestas.shift()!);
    iniciarSondeo({ leer });
    await avanzar(0);
    await avanzar(11_999);
    expect(leer).toHaveBeenCalledTimes(1);
    await avanzar(1);
    expect(leer).toHaveBeenCalledTimes(2);
    await avanzar(SONDEO_CADA_MS * 6);
    expect(leer).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});
