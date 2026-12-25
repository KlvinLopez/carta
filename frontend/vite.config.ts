import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { defineConfig } from 'vitest/config';

import { entradasDelArmazon } from './scripts/armazon.mjs';
import { hostParaLaApi, panelEnDesarrollo } from './scripts/panel-en-desarrollo.mjs';
import { sinMocksEnProduccion } from './scripts/sin-mocks.mjs';
import { avisosSinPanel, sinPanelEnLaCarta } from './scripts/sin-panel.mjs';

// Dos páginas en el mismo build, cada una para su dirección (ADR-023 §4):
//  - `index.html`, la carta (`/m` y `/staff`). El personal entra con React.lazy (su propio trozo); el área del
//    comensal va en la entrada (T-2.5, AC-01.1): como React.lazy costaba un salto de red más en la carga en frío del
//    90 % del tráfico.
//  - `panel.html`, el panel (`/admin`), sin manifiesto ni service worker.
//  - `avisos.html`, «Carta Avisos» (`/admin/avisos/`, ADR-025 §2), con su manifiesto (`public/admin/avisos/`) y su worker,
//    que se construye solo en `admin/avisos/sw.js`: un archivo sin imports, que no escucha `fetch` ni guarda nada.
// Cada página se construye en su propio pase (`environments`): en uno solo, lo que comparten (React, el router, los
// componentes) saldría en trozos aparte y la carta pasaría de 3 archivos iniciales a 4 o más. No comparten caché del
// navegador (son dos orígenes), así que repetirlo no le cuesta nada a nadie.
// Marcha atrás del service worker: `VITE_SW_APAGADO=1 npm run build` genera un `sw.js` que se da de baja, vacía las
// cachés y toma el control en una carga (con `skipWaiting`), y la página deja de registrar uno nuevo. Ver deploy/README.md.
const swApagado = process.env.VITE_SW_APAGADO === '1';

/**
 * Los tres trozos de área se llaman igual (`Area`): se distinguen por la carpeta para que el armazón del service worker
 * pueda precargar sólo el del comensal.
 */
function nombreDeTrozo(carpeta: string) {
  return (chunk: { name: string; moduleIds: string[] }): string => {
    if (chunk.name !== 'Area') return `${carpeta}/[name]-[hash].js`;
    const modulos = chunk.moduleIds.map((m) => m.replaceAll('\\', '/'));
    const area = ['comensal', 'personal', 'admin'].find((a) => modulos.some((m) => m.endsWith(`/src/${a}/Area.tsx`)));
    return area ? `${carpeta}/Area-${area}-[hash].js` : `${carpeta}/Area-[hash].js`;
  };
}

/**
 * El panel no comparte carpeta con la carta. Tras una marcha atrás, en su dirección queda el service worker de la
 * versión anterior, que contesta `/assets/` desde una caché que cualquier script de esa carta puede escribir: con el
 * panel ahí, su primera carga al volver a avanzar ejecutaría lo que hubiera sembrado (ADR-023).
 */
const CARPETA_DEL_PANEL = 'panel-assets';

/** El service worker es de la carta: en el pase del panel el plugin no corre. */
function soloEnLaCarta(plugins: Plugin[]): Plugin[] {
  return plugins.map((plugin) => ({ ...plugin, applyToEnvironment: (entorno) => entorno.name === 'client' }));
}

export default defineConfig({
  define: swApagado ? { 'import.meta.env.VITE_SW_APAGADO': JSON.stringify('1') } : {},
  plugins: [
    react(),
    sinMocksEnProduccion(),
    sinPanelEnLaCarta(),
    avisosSinPanel(),
    panelEnDesarrollo(),
    // Service worker (T-2.7): `src/sw.ts` con Workbox; el plugin sólo lo compila e inyecta la lista de
    // precarga. Sin registro automático (la CSP no admite scripts en línea; registra `src/pwa/registro.ts`),
    // sin manifest generado (el de `public/` ya existe) y apagado en `vite dev` y en vitest.
    ...soloEnLaCarta(VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      injectRegister: false,
      manifest: false,
      selfDestroying: swApagado,
      devOptions: { enabled: false },
      injectManifest: {
        // Se filtra a mano (scripts/armazon.mjs): sólo lo que necesita el comensal, nada de /admin ni Firebase.
        globPatterns: ['**/*.{js,css,html,woff2,png,svg,webmanifest}'],
        manifestTransforms: [entradasDelArmazon],
        maximumFileSizeToCacheInBytes: 600 * 1024,
      },
    })),
  ],
  environments: {
    // `client` (el de siempre) es la carta; éste, el panel, sobre el mismo `dist/`.
    panel: {
      consumer: 'client',
      build: {
        emptyOutDir: false,
        copyPublicDir: false,
        assetsDir: CARPETA_DEL_PANEL,
        rollupOptions: { input: 'panel.html', output: { chunkFileNames: nombreDeTrozo(CARPETA_DEL_PANEL) } },
      },
    },
    // La página de avisos es del panel (misma dirección y misma carpeta de trozos), pero se construye aparte: no debe
    // compartir trozos con él, o bajaría con ella lo del panel.
    avisos: {
      consumer: 'client',
      build: {
        emptyOutDir: false,
        copyPublicDir: false,
        assetsDir: CARPETA_DEL_PANEL,
        rollupOptions: { input: 'avisos.html', output: { chunkFileNames: nombreDeTrozo(CARPETA_DEL_PANEL) } },
      },
    },
    workerAvisos: {
      consumer: 'client',
      build: {
        emptyOutDir: false,
        copyPublicDir: false,
        modulePreload: false,
        rollupOptions: { input: 'src/avisos/worker/entrada.ts', output: { format: 'iife', entryFileNames: 'admin/avisos/sw.js' } },
      },
    },
  },
  builder: {
    // La carta primero: vacía `dist/` y deja el worker hecho antes de que exista nada del panel.
    async buildApp(constructor) {
      await constructor.build(constructor.environments.client!);
      await constructor.build(constructor.environments.panel!);
      await constructor.build(constructor.environments.avisos!);
      await constructor.build(constructor.environments.workerAvisos!);
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    cssCodeSplit: true,
    rollupOptions: {
      output: { chunkFileNames: nombreDeTrozo('assets') },
    },
  },
  server: {
    port: 5173,
    // En desarrollo la API corre aparte; en producción comparten dominio (ADR-010, ADR-015).
    // La API sabe por el `Host` si le habla la carta o el panel: `panel.localhost` se conserva y cualquier otro nombre
    // (la IP de la máquina con `vite --host` desde un teléfono) llega como `localhost`.
    proxy: {
      '/api': {
        target: 'http://localhost:8000',
        changeOrigin: false,
        configure: (proxy) => void proxy.on('proxyReq', (salida, entrada) => void salida.setHeader('host', hostParaLaApi(entrada.headers.host))),
      },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/pruebas/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    css: { modules: { classNameStrategy: 'non-scoped' } },
  },
});
