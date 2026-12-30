#!/usr/bin/env node
/**
 * Capturas de la pantalla Menú (T-1.12) contra el servicio simulado: lista, editor, confirmación de
 * baja, guía de foto y recorte, y la tarjeta de encima con las mesas liberadas sin cobrar (T-4.54: una,
 * varias y el tope), a 390×844 y 1280×800 con deviceScaleFactor 2. No es parte de la CI.
 *
 *   node frontend/scripts/capturas-menu.mjs [carpeta-de-salida]
 *
 * Levanta Vite con una página temporal (`captura-menu.html` + `captura-menu.tsx`, que se borran al
 * terminar) y usa Playwright, que ya viene en el entorno de agente (`require('playwright')`).
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { abrirNavegador } from './comun.mjs';

const frontend = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const salida = resolve(process.argv[2] ?? join(tmpdir(), 'capturas-menu'));
mkdirSync(salida, { recursive: true });
const { createServer } = await import(pathToFileURL(join(frontend, 'node_modules', 'vite', 'dist', 'node', 'index.js')).href);

// Fuera de `frontend/src` y de lo que otros guiones copian (`construccion.mjs` copia todo `frontend/` menos `node_modules`
// y `dist`): con la página ahí, una copia a la vez fallaba con ENOENT al borrarse (T-4.137).
const carpetaDelGuion = join(frontend, 'node_modules', '.guiones', 'menu');
const html = join(carpetaDelGuion, 'captura-menu.html');
const tsx = join(carpetaDelGuion, 'captura-menu.tsx');

mkdirSync(carpetaDelGuion, { recursive: true });
writeFileSync(
  html,
  '<!doctype html><html lang="es"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/><title>captura</title></head><body><div id="app"></div><script type="module" src="./captura-menu.tsx"></script></body></html>',
);
writeFileSync(
  tsx,
  `import '../../../src/compartido/tokens.css';
import '../../../src/compartido/base.css';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { PantallaMenuConServicio } from '../../../src/admin/menu/PantallaMenu';
import { Pantalla } from '../../../src/compartido/pantalla/Pantalla';
import { TarjetaResumen } from '../../../src/admin/resumen/TarjetaResumen';
import { crearServicioMenuSimulado, muchosPlatillos, platillosSemilla } from '../../../src/mocks/servicioMenuSimulado';
import { crearServicioResumenSimulado, resumenSemilla, sinLiberadas } from '../../../src/mocks/servicioResumenSimulado';

const n = new URLSearchParams(location.search).get('n');
// ?l=N: la tarjeta con N mesas liberadas sin cobrar; con 20, además, «hubo más».
const l = Number(new URLSearchParams(location.search).get('l'));
const quien = ['Ernesto', 'Lupe', 'Toño', null];
const mesas = Array.from({ length: l }, (_, i) => ({
  mesa: [5, 2, 11, 8, 14][i % 5]!,
  dia: new Date(Date.UTC(2026, 10, 18 - i)).toISOString().slice(0, 10),
  hora: \`\${22 - (i % 4)}:\${String((10 + i * 7) % 60).padStart(2, '0')}\`,
  quien: quien[i % 4]!,
  fuiste_tu: i % 4 === 1,
  sin_pagar_centavos: [48000, 13000, 126550, 9000][i % 4]!,
}));
const cuentas = crearServicioResumenSimulado(resumenSemilla, { ...sinLiberadas, mesas, hay_mas: l >= 20 }).servicio;
const base = platillosSemilla.map((p) => (p.nombre === 'Pastor' ? { ...p, imagen_tipo: 'foto' as const, foto_thumb_url: '/icono-192.png' } : p));
const sim = crearServicioMenuSimulado({ platillos: n ? muchosPlatillos(Number(n)) : base });
createRoot(document.getElementById('app')!).render(
  <MemoryRouter>
    <Pantalla escritorio>
      <PantallaMenuConServicio
        servicio={sim.servicio}
        restaurante={{ id: 'r1', nombre: 'Taquería El Paso', slug: 'x', tema: 'vino', activo: true } as never}
        resumen={l ? <TarjetaResumen servicio={cuentas} rid="r1" /> : undefined}
      />
    </Pantalla>
  </MemoryRouter>,
);
`,
);
const servidor = await createServer({ root: frontend, server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
await servidor.listen();
const origen = `http://127.0.0.1:${servidor.httpServer.address().port}`;
const navegador = await abrirNavegador();
try {
  for (const [nombre, ancho, alto] of [['movil', 390, 844], ['escritorio', 1280, 800]]) {
    const ctx = await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: ancho, height: alto }, deviceScaleFactor: 2 });
    const p = await ctx.newPage();
    p.on('console', (m) => m.type() === 'error' && console.error('consola:', m.text()));
    await p.goto(`${origen}/node_modules/.guiones/menu/captura-menu.html`);
    await p.getByRole('heading', { name: /^Tacos/ }).waitFor();
    const guardar = (que) => p.screenshot({ path: join(salida, `${nombre}-${que}.png`), fullPage: que === 'lista' });
    await guardar('lista');
    await p.getByRole('button', { name: 'Editar Pastor' }).click();
    await p.getByRole('dialog').waitFor();
    await p.waitForTimeout(500);
    await guardar('editor');
    await p.getByRole('button', { name: 'Cambiar foto' }).click();
    await p.getByRole('list', { name: 'Guía para una buena foto' }).waitFor();
    await p.waitForTimeout(400);
    await guardar('foto-guia');
    // Una «foto» PNG de 4:3 dibujada en el propio navegador (la app sólo acepta JPG, PNG y HEIC).
    const png = await p.evaluate(() => {
      const l = document.createElement('canvas');
      l.width = 1600;
      l.height = 1200;
      const c = l.getContext('2d');
      c.fillStyle = '#c8a078';
      c.fillRect(0, 0, 1600, 1200);
      for (const [r, color] of [[450, '#f0ebe1'], [300, '#963c28']]) {
        c.fillStyle = color;
        c.beginPath();
        c.arc(800, 600, r, 0, 7);
        c.fill();
      }
      return l.toDataURL('image/png').split(',')[1];
    });
    await p.getByLabel('Elegir foto').setInputFiles({ name: 'plato.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
    await p.getByRole('img', { name: /Vista previa/ }).waitFor();
    await p.waitForTimeout(400);
    await guardar('foto-recorte');
    await p.keyboard.press('Escape'); // sin cambios en el formulario: cierra directo
    await p.getByRole('switch', { name: 'Activo: Suadero' }).click();
    await p.getByRole('dialog', { name: /Dar de baja/ }).waitFor();
    await p.waitForTimeout(400);
    await guardar('baja');

    // La tarjeta del inicio con las mesas liberadas sin cobrar (T-4.54).
    for (const l of [1, 3, 20]) {
      await p.goto(`${origen}/node_modules/.guiones/menu/captura-menu.html?l=${l}`);
      await p.getByRole('list', { name: 'Se liberaron sin cobrar' }).waitFor();
      await p.getByRole('heading', { name: /^Tacos/ }).waitFor();
      await p.waitForTimeout(500);
      await guardar(`liberadas-${l}`);
      const revisar = async (donde) => {
        const sobra = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        if (sobra > 0) throw new Error(`Liberadas: scroll horizontal de ${sobra} px (${nombre}, ${donde})`);
        const chicos = await p.locator('section:has(#titulo-liberadas) button').evaluateAll((els) =>
          els.map((el) => el.getBoundingClientRect().height).filter((h) => h < 44),
        );
        if (chicos.length > 0) throw new Error(`Liberadas: controles menores de 44 px (${nombre}, ${donde}): ${chicos}`);
      };
      await revisar(`plegada, ${l}`);
      if (l > 3) {
        await p.getByRole('button', { name: `Ver las ${l}` }).click();
        await p.screenshot({ path: join(salida, `${nombre}-liberadas-${l}-todas.png`), fullPage: true });
        await revisar(`abierta, ${l}`);
      }
    }
    await ctx.close();
  }
  console.log(`Capturas en ${salida}`);
} finally {
  await navegador.close();
  await servidor.close();
  rmSync(carpetaDelGuion, { recursive: true, force: true });
}
