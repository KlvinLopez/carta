// La entrada del panel (ADR-023 §4): `panel.html` + `panel.tsx`. Sin manifiesto, sin registrar el service worker, y
// quitando el que encuentre con sus cachés (una marcha atrás lo instala también en la dirección del panel).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const instalar = vi.fn();
const registrar = vi.fn();
const liberar = vi.fn().mockResolvedValue(undefined);
const observar = vi.fn();
const limpiar = vi.fn();

vi.mock('./admin/PanelApp', () => ({ PanelApp: () => null }));
vi.mock('./pwa/registro', () => ({ registrarServiceWorker: () => registrar(), liberarServiceWorker: (...a: unknown[]) => liberar(...a) }));
vi.mock('./recarga', () => ({ instalarGuardiaDeRecarga: (...a: unknown[]) => instalar(...a) }));
vi.mock('./observabilidad', () => ({ iniciarObservabilidad: () => observar() }));
vi.mock('./compartido/sesionVieja', () => ({ vigilarSesionDelPanel: () => limpiar() }));

const html = (nombre: string) => readFileSync(resolve(process.cwd(), nombre), 'utf8').replace(/<!--[\s\S]*?-->/g, '');

beforeEach(() => {
  vi.resetModules();
  for (const f of [instalar, registrar, liberar, observar, limpiar]) f.mockClear();
  document.body.innerHTML = '<div id="app"></div>';
});

describe('panel.tsx', () => {
  // @ac AC-43.14
  it('al arrancar quita el worker que encuentre con sus cachés, no registra ninguno y no recarga', async () => {
    // Un navegador con workers: registrar directamente, sin pasar por `pwa/registro`, también se vería.
    const register = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { register } });
    try {
      await import('./panel');
      window.dispatchEvent(new Event('load'));
      await vi.dynamicImportSettled();
      // Sin argumentos: el navegador y las cachés de verdad.
      expect(liberar).toHaveBeenCalledTimes(1);
      expect(liberar).toHaveBeenCalledWith();
      expect(registrar).not.toHaveBeenCalled();
      expect(register).not.toHaveBeenCalled();
      expect(observar).toHaveBeenCalledTimes(1);
    } finally {
      Reflect.deleteProperty(navigator, 'serviceWorker');
    }
  });

  it('no vacía la sesión: en esta dirección es la del dueño', async () => {
    await import('./panel');
    expect(limpiar).not.toHaveBeenCalled();
  });

  it('la guardia de recarga también quita el worker antes de recargar', async () => {
    await import('./panel');
    expect(instalar).toHaveBeenCalledTimes(1);
    expect(instalar.mock.calls[0]![0]).toBe(window);
    liberar.mockClear();
    await (instalar.mock.calls[0]![1] as () => Promise<void>)();
    expect(liberar).toHaveBeenCalledTimes(1);
  });
});

describe('panel.html', () => {
  it('monta panel.tsx, y la carta sigue montando main.tsx', () => {
    expect(html('panel.html')).toContain('src="/src/panel.tsx"');
    expect(html('index.html')).toContain('src="/src/main.tsx"');
  });

  it('no trae manifiesto ni se declara instalable', () => {
    expect(html('panel.html')).not.toMatch(/rel="manifest"|web-app-capable/);
  });

  it('trae los íconos, las fuentes precargadas y el mismo arranque que la carta, sin nada en línea', () => {
    const panel = html('panel.html');
    const carta = html('index.html');
    const arranque = (h: string) => /<div class="arranque">[\s\S]*?<\/a>\s*<\/div>\s*<\/div>/.exec(h)?.[0];
    expect(arranque(panel)).toBeTruthy();
    expect(arranque(panel)).toBe(arranque(carta));
    for (const enlace of carta.match(/<link rel="(?:icon|apple-touch-icon|preload)"[^>]*>/g)!) expect(panel).toContain(enlace);
    expect(panel).not.toMatch(/<style|<script(?![^>]*\bsrc=)| style="/);
  });
});
