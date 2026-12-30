// El cableado de `main.tsx` (T-2.7): la guardia de recarga recibe «liberar el worker» y el registro se invoca.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const instalar = vi.fn();
const registrar = vi.fn();
const liberar = vi.fn().mockResolvedValue(undefined);
const pasos: string[] = [];
/** Los manifiestos que tenía la página cada vez que se pintó. */
const alPintar: (string | null)[][] = [];
const enlaces = () => Array.from(document.querySelectorAll('link[rel="manifest"]'), (l) => l.getAttribute('href'));
/** La cabecera del `index.html` de verdad: una puesta a mano trae lo que la prueba quiera creer. */
const cabeceraDelHtml = () => new DOMParser().parseFromString(readFileSync(join(__dirname, '../index.html'), 'utf8'), 'text/html').head.innerHTML;

vi.mock('./App', () => ({
  App: () => {
    pasos.push('pintar');
    alPintar.push(enlaces());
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
    ['/', '/manifest.webmanifest'],
  ])('en %s, desde el index.html de verdad, hay un solo manifiesto al pintar y el área no ha llegado', async (ruta, manifiesto) => {
    vi.resetModules();
    alPintar.length = 0;
    window.history.replaceState(null, '', ruta);
    document.head.innerHTML = cabeceraDelHtml();
    document.body.innerHTML = '<div id="app"></div>';
    await import('./main');
    expect(enlaces()).toEqual([manifiesto]);
    await vi.waitFor(() => expect(alPintar.length).toBeGreaterThan(0));
    expect(alPintar[0]).toEqual([manifiesto]);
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
