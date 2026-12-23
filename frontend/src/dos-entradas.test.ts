// El build y el servidor de desarrollo con las dos direcciones (ADR-023 §4).
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { UserConfig } from 'vite';

import { destinoEnElPanel } from '../scripts/panel-en-desarrollo.mjs';

// `vite.config.ts` es del otro proyecto de TypeScript (tsconfig.node.json): se carga por su ruta, sin que `tsc` lo siga.
const RUTA = resolve(__dirname, '..', 'vite.config.ts');
const config = ((await import(/* @vite-ignore */ RUTA)) as { default: UserConfig }).default;

describe('vite.config.ts', () => {
  // Escrito como texto, Vite cambia el `Host` por el del destino y el filtro por dirección contestaría 410 al panel.
  it('el proxy de /api conserva el Host', () => {
    expect(config.server?.proxy).toEqual({ '/api': { target: 'http://localhost:8000', changeOrigin: false } });
  });

  it('el panel sale en su propio pase: ningún trozo compartido entra en la carta', () => {
    expect(config.environments?.panel?.consumer).toBe('client');
    expect(config.environments?.panel?.build).toMatchObject({ emptyOutDir: false, rollupOptions: { input: 'panel.html' } });
    expect(typeof config.builder?.buildApp).toBe('function');
  });

  it('construye la carta primero (vacía dist/) y después el panel', async () => {
    const orden: string[] = [];
    const environments = { client: { name: 'client' }, panel: { name: 'panel' } };
    await config.builder!.buildApp!({
      environments,
      build: async (e: { name: string }) => void orden.push(e.name),
    } as never);
    expect(orden).toEqual(['client', 'panel']);
  });
});

describe('panel-en-desarrollo.mjs', () => {
  it.each([
    ['/', { redirigir: '/admin' }],
    ['/?x=1', { redirigir: '/admin' }],
    ['/admin', { reescribir: '/panel.html' }],
    ['/admin/menu', { reescribir: '/panel.html' }],
    ['/admin/acceso?oobCode=abc', { reescribir: '/panel.html' }],
    ['/api/v1/admin/restaurantes', null],
    ['/src/admin/Area.tsx', null],
    ['/administrador', null],
  ])('en panel.localhost, %s', (url, esperado) => {
    expect(destinoEnElPanel('GET', 'panel.localhost:5173', url)).toEqual(esperado);
  });

  it('en la carta no toca nada, ni en el panel lo que no sea GET o HEAD', () => {
    expect(destinoEnElPanel('GET', 'localhost:5173', '/admin')).toBeNull();
    expect(destinoEnElPanel('POST', 'panel.localhost:5173', '/admin')).toBeNull();
    expect(destinoEnElPanel('HEAD', 'PANEL.localhost', '/admin')).toEqual({ reescribir: '/panel.html' });
    expect(destinoEnElPanel('GET', undefined, '/admin')).toBeNull();
  });
});
