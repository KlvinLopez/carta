// El cableado de `main.tsx` (T-2.7): la guardia de recarga recibe «liberar el worker» y el registro se invoca.
import { describe, expect, it, vi } from 'vitest';

const instalar = vi.fn();
const registrar = vi.fn();
const liberar = vi.fn().mockResolvedValue(undefined);
const pasos: string[] = [];

vi.mock('./App', () => ({
  App: () => {
    pasos.push('pintar');
    return null;
  },
}));
// Una promesa que nunca se cumple: si la carta esperara a la limpieza, no se pintaría.
vi.mock('./compartido/sesionVieja', () => ({
  vigilarSesionDelPanel: () => {
    pasos.push('limpiar');
    return new Promise(() => {});
  },
}));
vi.mock('./pwa/registro', () => ({ registrarServiceWorker: () => registrar(), liberarServiceWorker: () => liberar() }));
vi.mock('./recarga', () => ({ instalarGuardiaDeRecarga: (...a: unknown[]) => instalar(...a) }));

describe('main.tsx', () => {
  // @ac AC-43.12
  it('pide vaciar lo que dejó el panel antes de pintar la carta, y no espera a que termine', async () => {
    document.body.innerHTML = '<div id="app"></div>';
    await import('./main');
    await vi.waitFor(() => expect(pasos).toContain('pintar'));
    expect(pasos[0]).toBe('limpiar');
  });

  it('instala la guardia con «liberar el worker» y registra el service worker', async () => {
    vi.resetModules();
    instalar.mockClear();
    registrar.mockClear();
    document.body.innerHTML = '<div id="app"></div>';
    await import('./main');
    expect(registrar).toHaveBeenCalledTimes(1);
    expect(instalar).toHaveBeenCalledTimes(1);
    expect(instalar.mock.calls[0]![0]).toBe(window);
    const alFallar = instalar.mock.calls[0]![1] as () => Promise<void>;
    await alFallar();
    expect(liberar).toHaveBeenCalledTimes(1);
  });
});
