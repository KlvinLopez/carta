// El build y el servidor de desarrollo con las dos direcciones (ADR-023 §4).
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ProxyOptions, UserConfig } from 'vite';

import { destinoEnElPanel } from '../scripts/panel-en-desarrollo.mjs';
import { avisosSinPanel } from '../scripts/sin-panel.mjs';

// `vite.config.ts` es del otro proyecto de TypeScript (tsconfig.node.json): se carga por su ruta, sin que `tsc` lo siga.
const RUTA = resolve(__dirname, '..', 'vite.config.ts');
const config = ((await import(/* @vite-ignore */ RUTA)) as { default: UserConfig }).default;

describe('vite.config.ts', () => {
  /** El `Host` con el que la petición sale del proxy de `/api` hacia la API, con la configuración de verdad. */
  function hostQueLlega(delNavegador: string | undefined): string | undefined {
    const opciones = (config.server!.proxy as Record<string, ProxyOptions>)['/api']!;
    const oyentes: Record<string, (salida: unknown, entrada: unknown) => void> = {};
    opciones.configure!({ on: (evento: string, f: (salida: unknown, entrada: unknown) => void) => void (oyentes[evento] = f) } as never, opciones);
    // Con `changeOrigin: false`, el proxy sale con el `Host` del navegador y los oyentes lo pueden cambiar.
    let host = delNavegador;
    oyentes.proxyReq!({ setHeader: (_n: string, v: string) => void (host = v) }, { headers: { host: delNavegador } });
    return host;
  }

  // Escrito como texto, Vite cambia todo `Host` por el del destino y el filtro contestaría 410 al panel.
  it('el proxy de /api apunta a la API sin cambiar el origen por su cuenta', () => {
    expect(config.server?.proxy).toMatchObject({ '/api': { target: 'http://localhost:8000', changeOrigin: false } });
  });

  it.each(['panel.localhost:5173', 'panel.localhost', 'PANEL.localhost:5173'])('el panel llega con su nombre: %s', (host) => {
    expect(hostQueLlega(host)).toBe(host);
  });

  // `vite --host` abierto desde un teléfono manda la IP de la máquina, un nombre que el filtro no conoce (404).
  it.each(['192.168.1.20:5173', 'localhost:5173', '127.0.0.1:5173', '[::1]:5173', 'mi-maquina.local:5173', undefined])(
    'cualquier otro nombre llega como la carta: %s',
    (host) => {
      expect(hostQueLlega(host)).toBe('localhost');
    },
  );

  it('el panel sale en su propio pase: ningún trozo compartido entra en la carta', () => {
    expect(config.environments?.panel?.consumer).toBe('client');
    expect(config.environments?.panel?.build).toMatchObject({ emptyOutDir: false, rollupOptions: { input: 'panel.html' } });
    expect(typeof config.builder?.buildApp).toBe('function');
  });

  // @ac AC-45.28
  it('la página de avisos y su worker se construyen aparte, sin el panel y con el worker en un solo archivo', () => {
    expect(config.environments?.avisos?.build).toMatchObject({ emptyOutDir: false, assetsDir: 'panel-assets', rollupOptions: { input: 'avisos.html' } });
    expect(config.environments?.workerAvisos?.build).toMatchObject({
      emptyOutDir: false,
      rollupOptions: { input: 'src/avisos/worker/entrada.ts', output: { format: 'iife', entryFileNames: 'admin/avisos/sw.js' } },
    });
  });

  it.each([
    ['avisos', '/repo/frontend/src/admin/acceso/proveedor.ts', true],
    ['avisos', '/repo/frontend/src/observabilidad/index.ts', true],
    ['avisos', '/repo/frontend/node_modules/@firebase/auth/dist/index.js', true],
    ['workerAvisos', '/repo/frontend/node_modules/@sentry/browser/index.js', true],
    ['avisos', '/repo/frontend/src/avisos/pagina/PaginaAvisos.tsx', false],
    ['workerAvisos', '/repo/frontend/src/avisos/worker/worker.ts', false],
  ])('la guarda de %s con %s', (entorno, modulo, rechaza) => {
    const guarda = avisosSinPanel() as unknown as {
      applyToEnvironment: (e: { name: string }) => boolean;
      generateBundle: (this: { getModuleIds: () => string[]; error: (m: string) => never }) => void;
    };
    expect(guarda.applyToEnvironment({ name: entorno })).toBe(true);
    expect(guarda.applyToEnvironment({ name: 'panel' })).toBe(false);
    const construir = () =>
      guarda.generateBundle.call({
        getModuleIds: () => [modulo],
        error: (m: string) => {
          throw new Error(m);
        },
      });
    if (rechaza) expect(construir).toThrow(modulo);
    else expect(construir).not.toThrow();
  });

  it('la carta se construye con la guarda que rechaza cualquier módulo del panel', () => {
    const nombres = (config.plugins as unknown[]).flat(2).map((p) => (p as { name?: string }).name);
    expect(nombres).toContain('carta-sin-panel-en-la-carta');
  });

  it('construye la carta primero (vacía dist/) y después el panel', async () => {
    const orden: string[] = [];
    const environments = { client: { name: 'client' }, panel: { name: 'panel' }, avisos: { name: 'avisos' }, workerAvisos: { name: 'workerAvisos' } };
    await config.builder!.buildApp!({
      environments,
      build: async (e: { name: string }) => void orden.push(e.name),
    } as never);
    expect(orden).toEqual(['client', 'panel', 'avisos', 'workerAvisos']);
  });
});

describe('panel-en-desarrollo.mjs', () => {
  it.each([
    ['/', { redirigir: '/admin' }],
    ['/?x=1', { redirigir: '/admin' }],
    ['/admin', { reescribir: '/panel.html' }],
    ['/admin/menu', { reescribir: '/panel.html' }],
    ['/admin/acceso?oobCode=abc', { reescribir: '/panel.html' }],
    ['/admin/avisos', { redirigir: '/admin/avisos/' }],
    ['/admin/avisos/', { reescribir: '/avisos.html' }],
    ['/admin/avisos/app.webmanifest', null],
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

// `import.meta.env` a secas (o con índice) hace que Vite copie **todas** las `VITE_*` en ese sitio: desde la entrada de la
// carta se irían con ella la configuración de Firebase del panel, y el presupuesto sólo lo vería donde esas variables
// existen (staging y producción), no en la CI.
describe('las variables de construcción en la carta', () => {
  const carpeta = resolve(process.cwd(), 'src');
  const fuentes = (readdirSync(carpeta, { recursive: true }) as string[])
    .map((r) => r.replaceAll('\\', '/'))
    .filter((r) => /\.tsx?$/.test(r) && !/\.test\.|^(?:admin|mocks|pruebas)\//.test(r));

  it('fuera del panel, cada variable se pide por su nombre', () => {
    expect(fuentes).toContain('observabilidad/index.ts');
    // Sin las líneas de comentario, que sí pueden nombrarlo.
    const codigo = (r: string) => readFileSync(join(carpeta, r), 'utf8').replace(/^\s*(?:\/\/|\/?\*).*$/gm, '');
    const enteras = fuentes.filter((r) => /import\.meta\.env(?![.\w])/.test(codigo(r)));
    expect(enteras).toEqual([]);
  });
});
