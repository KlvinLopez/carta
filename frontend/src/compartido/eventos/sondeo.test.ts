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

describe('retroceso más largo y azar (el reintento del comensal que mira la copia, T-4.36)', () => {
  const fallando = () => vi.fn(async (): Promise<Lectura> => ({ tipo: 'fallo', reintentarEnS: null }));
  afterEach(() => void vi.restoreAllMocks());

  it('con `retrocesoMax` la espera dobla desde `cada` y se queda en el máximo: 8, 16, 32, 60 y 60 s', async () => {
    const leer = fallando();
    const s = iniciarSondeo({ leer, cada: 8000, retrocesoMax: 60_000, primeraLecturaTrasCada: true });
    for (const [espera, van] of [[8000, 1], [16_000, 2], [32_000, 3], [60_000, 4], [60_000, 5]] as const) {
      await avanzar(espera - 1);
      expect(leer).toHaveBeenCalledTimes(van - 1);
      await avanzar(1);
      expect(leer).toHaveBeenCalledTimes(van);
    }
    s.detener();
  });

  it.each([
    [0, 6400, 12_800],
    [0.5, 8000, 16_000],
    [1, 9600, 19_200],
  ])('con `azar` 0.2 y la suerte en %d, la primera espera son %i ms y la segunda %i ms', async (suerte, primera, segunda) => {
    vi.spyOn(Math, 'random').mockReturnValue(suerte);
    const leer = fallando();
    const s = iniciarSondeo({ leer, cada: 8000, retrocesoMax: 60_000, azar: 0.2, primeraLecturaTrasCada: true });
    await avanzar(primera - 1);
    expect(leer).toHaveBeenCalledTimes(0);
    await avanzar(1);
    expect(leer).toHaveBeenCalledTimes(1);
    await avanzar(segunda - 1);
    expect(leer).toHaveBeenCalledTimes(1);
    await avanzar(1);
    expect(leer).toHaveBeenCalledTimes(2);
    s.detener();
  });

  it('el azar nunca adelanta lo que pide `Retry-After`: sólo lo alarga', async () => {
    for (const [suerte, espera] of [[0, 100_000], [1, 120_000]] as const) {
      vi.spyOn(Math, 'random').mockReturnValue(suerte);
      const leer = vi.fn(async (): Promise<Lectura> => ({ tipo: 'fallo', reintentarEnS: 100 }));
      const s = iniciarSondeo({ leer, cada: 8000, azar: 0.2 });
      await avanzar(0);
      await avanzar(espera - 1);
      expect(leer).toHaveBeenCalledTimes(1);
      await avanzar(1);
      expect(leer).toHaveBeenCalledTimes(2);
      s.detener();
    }
  });

  it('con `retryAfterComoMinimo`, un `Retry-After` corto no impide que la espera crezca: 16 y 32 s con «en 2 s»', async () => {
    const leer = vi.fn(async (): Promise<Lectura> => ({ tipo: 'fallo', reintentarEnS: 2 }));
    const s = iniciarSondeo({ leer, cada: 8000, retrocesoMax: 60_000, primeraLecturaTrasCada: true, retryAfterComoMinimo: true });
    for (const [espera, van] of [[8000, 1], [16_000, 2], [32_000, 3]] as const) {
      await avanzar(espera - 1);
      expect(leer).toHaveBeenCalledTimes(van - 1);
      await avanzar(1);
      expect(leer).toHaveBeenCalledTimes(van);
    }
    s.detener();
  });

  it('sin `retryAfterComoMinimo`, el `Retry-After` manda aunque sea corto (la espera del aparato del personal)', async () => {
    const leer = vi.fn(async (): Promise<Lectura> => ({ tipo: 'fallo', reintentarEnS: 2 }));
    const s = iniciarSondeo({ leer });
    await avanzar(0);
    await avanzar(1999);
    expect(leer).toHaveBeenCalledTimes(1);
    await avanzar(1);
    expect(leer).toHaveBeenCalledTimes(2);
    s.detener();
  });

  it.each([
    [20, 20_000],
    [2, 8000],
    [null, 8000],
  ])('con `pedidoAlEmpezarS` %s, la primera lectura sale a los %i ms, y volver a verse no la adelanta si el servidor pidió esperar', async (pedido, primera) => {
    const leer = vi.fn(async (): Promise<Lectura> => ({ tipo: 'ok', etag: null }));
    const s = iniciarSondeo({ leer, cada: 8000, primeraLecturaTrasCada: true, pedidoAlEmpezarS: pedido });
    if (pedido === 20) {
      await avanzar(SONDEO_GUARDA_MS + 1);
      ocultar('hidden');
      ocultar('visible');
      await avanzar(0);
    }
    await avanzar(primera - 1 - (pedido === 20 ? SONDEO_GUARDA_MS + 1 : 0));
    expect(leer).toHaveBeenCalledTimes(0);
    await avanzar(1);
    expect(leer).toHaveBeenCalledTimes(1);
    s.detener();
  });

  it.each([
    [120, 120_000],
    [null, 2000],
  ])('nacido con la página oculta y `pedidoAlEmpezarS` %s, al verse lee a los %i ms de nacer', async (pedido, primera) => {
    visibilidad = 'hidden';
    const leer = vi.fn(async (): Promise<Lectura> => ({ tipo: 'ok', etag: null }));
    const s = iniciarSondeo({ leer, cada: 8000, primeraLecturaTrasCada: true, pedidoAlEmpezarS: pedido });
    await avanzar(2000);
    ocultar('visible');
    if (pedido !== null) {
      await avanzar(primera - 2000 - 1);
      expect(leer).not.toHaveBeenCalled();
      await avanzar(1);
    } else await avanzar(0);
    expect(leer).toHaveBeenCalledTimes(1);
    s.detener();
  });

  it.each([
    [undefined, 2],
    [() => true, 2],
    [() => false, 1],
  ])('un `online` en la primera espera, con `onlineAdelanta` %s, deja %i lecturas', async (onlineAdelanta, lecturas) => {
    const leer = vi.fn(async (): Promise<Lectura> => ({ tipo: 'ok', etag: null }));
    const s = iniciarSondeo({ leer, cada: 8000, onlineAdelanta });
    await avanzar(3000);
    window.dispatchEvent(new Event('online'));
    await avanzar(0);
    expect(leer).toHaveBeenCalledTimes(lecturas);
    s.detener();
  });

  // Con el reloj del aparato atrasado una hora, lo que falta se calculaba en más de una hora (T-4.106).
  it.each([
    ['tras un fallo', { tipo: 'fallo', reintentarEnS: 20 } as Lectura, null, 20_000],
    ['tras un fallo sin `Retry-After`', { tipo: 'fallo', reintentarEnS: null } as Lectura, null, 16_000],
    ['tras una lectura buena (la guarda)', { tipo: 'ok', etag: null } as Lectura, null, SONDEO_GUARDA_MS],
    ['nacido oculto con `pedidoAlEmpezarS`', null, 120, 120_000],
  ])('con el reloj atrasado una hora, al volver a verse %s no espera más de lo pedido', async (_, lectura, pedidoAlEmpezarS, tope) => {
    if (lectura === null) visibilidad = 'hidden';
    const leer = vi.fn(async (): Promise<Lectura> => lectura ?? { tipo: 'ok', etag: null });
    const s = iniciarSondeo({ leer, cada: 8000, primeraLecturaTrasCada: lectura === null, pedidoAlEmpezarS });
    await avanzar(0);
    if (lectura !== null) ocultar('hidden');
    const antes = leer.mock.calls.length;
    vi.setSystemTime(Date.now() - 3_600_000);
    ocultar('visible');
    await avanzar(tope - 1);
    expect(leer).toHaveBeenCalledTimes(antes);
    await avanzar(1);
    expect(leer).toHaveBeenCalledTimes(antes + 1);
    s.detener();
  });
});
