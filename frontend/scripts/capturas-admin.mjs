#!/usr/bin/env node
/**
 * Capturas de Mesas, Personal y Ajustes (T-1.13) contra los servicios simulados, a 375×667 y
 * 1440×900 con deviceScaleFactor 2. No es parte de la CI.
 *
 *   node frontend/scripts/capturas-admin.mjs [carpeta-de-salida]
 *
 * Igual que `capturas-menu.mjs`: levanta Vite con una página temporal (`captura-admin.html` +
 * `captura-admin.tsx`, que se borran al terminar) y usa Playwright.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { abrirNavegador } from './comun.mjs';

const frontend = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const salida = resolve(process.argv[2] ?? join(tmpdir(), 'capturas-admin'));
mkdirSync(salida, { recursive: true });
const { createServer } = await import(pathToFileURL(join(frontend, 'node_modules', 'vite', 'dist', 'node', 'index.js')).href);

// Fuera de `frontend/src` y de lo que otros guiones copian (`construccion.mjs` copia todo `frontend/` menos `node_modules`
// y `dist`): con la página ahí, una copia a la vez fallaba con ENOENT al borrarse (T-4.137).
const carpetaDelGuion = join(frontend, 'node_modules', '.guiones', 'admin');
const html = join(carpetaDelGuion, 'captura-admin.html');
const tsx = join(carpetaDelGuion, 'captura-admin.tsx');

mkdirSync(carpetaDelGuion, { recursive: true });
writeFileSync(
  html,
  '<!doctype html><html lang="es"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/><title>captura</title></head><body><div id="app"></div><script type="module" src="./captura-admin.tsx"></script></body></html>',
);
writeFileSync(
  tsx,
  `import '../../../src/compartido/tokens.css';
import '../../../src/compartido/base.css';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { PantallaAjustesConServicio } from '../../../src/admin/ajustes/PantallaAjustes';
import { PantallaMesasConServicio } from '../../../src/admin/mesas/PantallaMesas';
import { PantallaPersonalConServicio } from '../../../src/admin/personal/PantallaPersonal';
import { Pantalla } from '../../../src/compartido/pantalla/Pantalla';
import { crearServicioAjustesSimulado, restauranteSemilla } from '../../../src/mocks/servicioAjustesSimulado';
import { crearServicioMesasSimulado } from '../../../src/mocks/servicioMesasSimulado';
import { crearServicioPersonalSimulado } from '../../../src/mocks/servicioPersonalSimulado';
import { crearServicioAparatosSimulado } from '../../../src/mocks/servicioAparatosSimulado';
import { crearServicioCapitanLiberaSimulado } from '../../../src/mocks/servicioCapitanLiberaSimulado';

const pantalla = new URLSearchParams(location.search).get('p');
const r = restauranteSemilla;
const vista =
  pantalla === 'aparatos' ? (
    <PantallaPersonalConServicio
      servicio={crearServicioPersonalSimulado().servicio}
      servicioAparatos={crearServicioAparatosSimulado({ pendientes: 2 }).servicio}
      servicioCapitan={crearServicioCapitanLiberaSimulado().servicio}
      restaurante={r}
    />
  ) : pantalla === 'personal' ? (
    <PantallaPersonalConServicio servicio={crearServicioPersonalSimulado().servicio} restaurante={r} />
  ) : pantalla === 'ajustes' ? (
    <PantallaAjustesConServicio servicio={crearServicioAjustesSimulado().servicio} restaurante={r} alGuardar={() => {}} />
  ) : (
    <PantallaMesasConServicio servicio={crearServicioMesasSimulado().servicio} restaurante={r} />
  );
createRoot(document.getElementById('app')!).render(
  <MemoryRouter>
    <Pantalla escritorio>{vista}</Pantalla>
  </MemoryRouter>,
);
`,
);
const servidor = await createServer({ root: frontend, server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
await servidor.listen();
const origen = `http://127.0.0.1:${servidor.httpServer.address().port}`;
const navegador = await abrirNavegador();
try {
  for (const [nombre, ancho, alto] of [['movil', 375, 667], ['escritorio', 1440, 900]]) {
    const ctx = await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: ancho, height: alto }, deviceScaleFactor: 2 });
    const p = await ctx.newPage();
    p.on('console', (m) => m.type() === 'error' && console.error('consola:', m.text()));
    const guardar = (que, completa = false) => p.screenshot({ path: join(salida, `${nombre}-${que}.png`), fullPage: completa });
    const reposo = () => p.waitForTimeout(500);

    await p.goto(`${origen}/node_modules/.guiones/admin/captura-admin.html?p=mesas`);
    await p.getByRole('heading', { name: 'Mesa 1' }).waitFor();
    await guardar('mesas-lista', true);
    await p.getByRole('button', { name: 'Agregar mesas' }).click();
    await p.getByRole('dialog').waitFor();
    await reposo();
    await guardar('mesas-agregar');
    await p.keyboard.press('Escape');
    await p.getByRole('button', { name: 'Regenerar código de la mesa 2' }).click();
    await p.getByRole('dialog').waitFor();
    await reposo();
    await guardar('mesas-regenerar');

    await p.goto(`${origen}/node_modules/.guiones/admin/captura-admin.html?p=personal`);
    await p.getByRole('heading', { name: 'Valeria Ruiz' }).waitFor();
    await guardar('personal-lista', true);
    await p.getByRole('button', { name: 'Agregar persona' }).click();
    await p.getByRole('dialog').waitFor();
    await p.getByLabel('Nombre').fill('Rosa Gil');
    await p.getByLabel('PIN (4 a 6 números)').fill('482913');
    await reposo();
    await guardar('personal-alta');
    await p.keyboard.press('Escape');
    await p.getByRole('button', { name: 'Dar de baja a Luis Ortega' }).click();
    await p.getByRole('dialog').waitFor();
    await reposo();
    await guardar('personal-baja');
    await p.keyboard.press('Escape');
    await p.getByRole('button', { name: /Dados de baja/ }).click();
    await guardar('personal-bajas');

    // Aparatos autorizados (T-3.28): sin scroll horizontal y con controles de 44 px o más, también en las hojas.
    const revisar = async (donde) => {
      const ancho = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (ancho > 0) throw new Error(`Aparatos: scroll horizontal de ${ancho} px (${nombre}, ${donde})`);
      const chicos = await p.locator('section[aria-label="Aparatos autorizados"] button, section[aria-label="Permiso del capitán"] button, [role=dialog] button, [role=dialog] input').evaluateAll((els) =>
        els.map((el) => [el.getAttribute('aria-label') || el.textContent?.trim().slice(0, 30), el.getBoundingClientRect().height]).filter(([, alto]) => alto > 0 && alto < 44),
      );
      if (chicos.length > 0) throw new Error(`Aparatos: controles menores de 44 px (${nombre}, ${donde}): ${JSON.stringify(chicos)}`);
    };
    await p.goto(`${origen}/node_modules/.guiones/admin/captura-admin.html?p=aparatos`);
    await p.getByRole('heading', { name: 'Tablet de la barra' }).waitFor();
    await reposo();
    await revisar('lista');
    await guardar('aparatos-lista', true);
    // El interruptor del dueño (T-4.46), encendido: la fila entera se toca.
    const permiso = p.getByRole('switch', { name: 'El capitán puede liberar mesas con consumo sin cobrar' });
    await permiso.click();
    await p.locator('[role=switch][aria-checked=true]').waitFor();
    await permiso.scrollIntoViewIfNeeded();
    await reposo();
    await guardar('permiso-capitan');
    await p.getByRole('button', { name: 'Autorizar un aparato' }).click();
    await p.getByRole('dialog').waitFor();
    await p.getByLabel('Código del aparato').fill('K7QM-3XRA');
    await reposo();
    await revisar('autorizar');
    await guardar('aparatos-autorizar');
    await p.keyboard.press('Escape');
    await p.getByRole('button', { name: 'Dar de baja Tablet de la barra' }).click();
    await p.getByRole('dialog').waitFor();
    await reposo();
    await revisar('baja');
    await guardar('aparatos-baja');
    await p.keyboard.press('Escape');

    await p.goto(`${origen}/node_modules/.guiones/admin/captura-admin.html?p=ajustes`);
    await p.getByRole('heading', { name: 'Tu restaurante' }).waitFor();
    await p.getByRole('button', { name: 'Copiar entrada del personal' }).waitFor();
    await guardar('ajustes', true);
    await p.getByLabel(/Logo/).fill('http://logo.example.com/a.png');
    await p.getByRole('button', { name: 'Guardar cambios' }).click();
    await p.getByText(/debe empezar con https/).waitFor();
    await guardar('ajustes-error', true);

    // Horario (T-3.19): con interruptor por día, horas y zona; toda área tocable mide ≥ 44 px.
    await p.getByRole('switch', { name: /Horario de atención/ }).click();
    await p.getByRole('switch', { name: 'Cerrado: Viernes' }).click();
    await p.getByLabel('Viernes: abre').fill('18:00');
    await p.getByLabel('Viernes: cierra').fill('02:00');
    await p.getByText('Cierra de madrugada, ya el día siguiente.').waitFor();
    await reposo();
    const chicos = await p.locator('section[aria-labelledby="titulo-horario"]').locator('button, input[type=time], select, label:has(input[type=radio])').evaluateAll((els) =>
      els.map((el) => [el.getAttribute('aria-label') || el.textContent?.trim().slice(0, 30), el.getBoundingClientRect().height]).filter(([, alto]) => alto > 0 && alto < 44),
    );
    if (chicos.length > 0) throw new Error(`Horario: controles menores de 44 px (${nombre}): ${JSON.stringify(chicos)}`);
    // B2: la pista apagada de un día se distingue de su tarjeta (no basta el círculo blanco).
    const mismoColor = await p.evaluate(() => {
      const apagada = document.querySelector('section[aria-labelledby="titulo-horario"] li span[data-encendido="false"]');
      const tarjeta = apagada?.closest('li');
      if (!apagada || !tarjeta) return 'sin pista apagada';
      return getComputedStyle(apagada).backgroundColor === getComputedStyle(tarjeta).backgroundColor ? 'igual' : null;
    });
    if (mismoColor) throw new Error(`Horario: la pista apagada no se distingue de su tarjeta (${nombre}): ${mismoColor}`);
    await p.locator('section[aria-labelledby="titulo-horario"]').screenshot({ path: join(salida, `${nombre}-ajustes-horario.png`) });
    await ctx.close();
  }
  console.log(`Capturas en ${salida}`);
} finally {
  await navegador.close();
  await servidor.close();
  rmSync(carpetaDelGuion, { recursive: true, force: true });
}
