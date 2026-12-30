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
vi.mock('./observabilidad', () => ({ iniciarObservabilidad: () => pasos.push(`sentry ${window.location.hash}`) }));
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

  // @ac AC-41.16
  it('el secreto de «Usar este teléfono» sale de la barra antes de que cargue Sentry y de pintar', async () => {
    vi.resetModules();
    pasos.length = 0;
    const secreto = 'Zx9_'.repeat(10) + 'abc';
    window.history.replaceState(null, '', `/staff/la-ceiba#pase=${secreto}`);
    document.body.innerHTML = '<div id="app"></div>';
    await import('./main');
    await vi.waitFor(() => expect(pasos).toContain('pintar'));
    expect(window.location.href).toMatch(/\/staff\/la-ceiba$/);
    expect(pasos.indexOf('sentry ')).toBeGreaterThan(-1);
    expect(pasos.indexOf('sentry ')).toBeLessThan(pasos.indexOf('pintar'));
    // La app del personal llega después, en su trozo: lo lee de la memoria.
    const { leerEnlaceDeEsteTelefono } = await import('./personal/enlace');
    expect(leerEnlaceDeEsteTelefono()).toEqual({ secreto });
    window.history.replaceState(null, '', '/');
  });

  // @ac AC-45.36
  it.each([
    ['/staff/la-ceiba', '/staff/la-ceiba/app.webmanifest'],
    ['/m/abc', '/manifest.webmanifest'],
  ])('en %s el manifiesto queda puesto antes de pintar y de que llegue el área', async (ruta, manifiesto) => {
    vi.resetModules();
    window.history.replaceState(null, '', ruta);
    document.head.innerHTML = '<link rel="manifest" href="/manifest.webmanifest">';
    document.body.innerHTML = '<div id="app"></div>';
    await import('./main');
    expect(document.querySelector('link')!.getAttribute('href')).toBe(manifiesto);
    window.history.replaceState(null, '', '/');
    document.head.innerHTML = '';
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
