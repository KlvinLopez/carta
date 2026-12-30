#!/usr/bin/env node
/**
 * Capturas del correo comprobado (T-4.58): Ajustes en cada estado y la página del enlace, contra los servicios simulados,
 * a 320 y 390 px con deviceScaleFactor 2. Sale con 1 si algo se desborda o un control mide menos de 44 px. No es parte de
 * la CI.
 *
 *   node frontend/scripts/capturas-correo.mjs [carpeta-de-salida]
 *
 * Igual que `capturas-admin.mjs`: levanta Vite con una página temporal que se borra al terminar.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { abrirNavegador } from './comun.mjs';

const frontend = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const salida = resolve(process.argv[2] ?? join(tmpdir(), 'capturas-correo'));
mkdirSync(salida, { recursive: true });
const { createServer } = await import(pathToFileURL(join(frontend, 'node_modules', 'vite', 'dist', 'node', 'index.js')).href);

// Fuera de `frontend/src` y de lo que otros guiones copian (`construccion.mjs` copia todo `frontend/` menos `node_modules`
// y `dist`): con la página ahí, una copia a la vez fallaba con ENOENT al borrarse (T-4.137).
const carpetaDelGuion = join(frontend, 'node_modules', '.guiones', 'correo');
const html = join(carpetaDelGuion, 'captura-correo.html');
const tsx = join(carpetaDelGuion, 'captura-correo.tsx');
mkdirSync(carpetaDelGuion, { recursive: true });
writeFileSync(
  html,
  '<!doctype html><html lang="es"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/><title>captura</title></head><body><div id="app"></div><script type="module" src="./captura-correo.tsx"></script></body></html>',
);
writeFileSync(
  tsx,
  `import '../../../src/compartido/tokens.css';
import '../../../src/compartido/base.css';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { PantallaAjustesConServicio } from '../../../src/admin/ajustes/PantallaAjustes';
import PantallaCorreo from '../../../src/admin/correo/PantallaCorreo';
import { ErrorApi } from '../../../src/compartido/http';
import { Pantalla } from '../../../src/compartido/pantalla/Pantalla';
import { crearServicioAjustesSimulado, restauranteSemilla } from '../../../src/mocks/servicioAjustesSimulado';

const q = new URLSearchParams(location.search);
const estado = q.get('estado');
const enlace = q.get('enlace');
const NOMBRE = '«Taquería El Paso»';

function ajustes() {
  const gerente = estado === 'gerente';
  const tope = estado === 'tope';
  const sinLlave = estado === 'sin-llave';
  const email = estado === 'de_la_cuenta' ? restauranteSemilla.email : estado === 'vacio' ? null : 'caja@elpaso.example';
  const real = gerente ? 'comprobado' : tope ? 'esperando' : sinLlave ? 'falta' : estado;
  const restaurante = { ...restauranteSemilla, email };
  const sim = crearServicioAjustesSimulado({
    restaurante,
    rol: gerente ? 'otro' : 'propietario',
    correo: { estado: real as never, puede_mandar: !sinLlave, puede_desde: tope ? new Date(Date.now() + 20 * 3600_000).toISOString() : null },
  });
  return (
    <Pantalla escritorio>
      <PantallaAjustesConServicio servicio={sim.servicio} restaurante={restaurante} alGuardar={() => {}} />
    </Pantalla>
  );
}

const servicio = {
  ver: async () => {
    if (enlace === 'no-abrio') throw new ErrorApi(0, 'SIN_RED', 'No pudimos conectar con Carta. Revisa tu conexión.');
    return { restaurante: enlace === 'ya-no-sirve' ? null : NOMBRE };
  },
  aceptar: async () => {
    if (enlace === 'sin-respuesta') throw new ErrorApi(0, 'SIN_RED', 'x');
  },
  rechazar: async () => undefined,
};
createRoot(document.getElementById('app')!).render(
  <MemoryRouter>{enlace ? <PantallaCorreo inicial={enlace === 'sin-enlace' ? null : 'pase'} servicio={servicio} /> : ajustes()}</MemoryRouter>,
);
`,
);

const AJUSTES = ['de_la_cuenta', 'falta', 'esperando', 'comprobado', 'rechazado', 'vacio', 'tope', 'sin-llave', 'sin_saber', 'gerente'];
const ENLACE = [
  ['pregunta', null],
  ['si', 'Sí, avísenme aquí'],
  ['no', 'No es para mí'],
  ['sin-respuesta', 'Sí, avísenme aquí'],
  ['ya-no-sirve', null],
  ['sin-enlace', null],
  ['no-abrio', null],
];
const problemas = [];
const servidor = await createServer({ root: frontend, server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
let navegador;
try {
  await servidor.listen();
  const origen = `http://127.0.0.1:${servidor.httpServer.address().port}/node_modules/.guiones/correo/captura-correo.html`;
  navegador = await abrirNavegador();
  for (const ancho of [320, 390]) {
    const ctx = await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: ancho, height: 700 }, deviceScaleFactor: 2, locale: 'es-MX', timezoneId: 'America/Mexico_City' });
    const p = await ctx.newPage();
    p.on('console', (m) => m.type() === 'error' && problemas.push(`consola: ${m.text()}`));
    const revisar = async (que) => {
      const r = await p.evaluate(() => ({
        desborde: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        // Sólo lo de esta tarea: el formulario del correo o la página del enlace.
        bajos: [...(document.querySelector('form') ?? document).querySelectorAll('button, input, a')].filter((n) => n.offsetParent && n.getBoundingClientRect().height < 43.5).map((n) => n.outerHTML.slice(0, 90)),
      }));
      if (r.desborde > 0) problemas.push(`${que} a ${ancho} px se desborda ${r.desborde} px`);
      for (const n of r.bajos) problemas.push(`${que} a ${ancho} px: mide menos de 44 px ${n}`);
    };
    for (const estado of AJUSTES) {
      await p.goto(`${origen}?estado=${estado}`);
      await p.locator('[aria-live=polite] p').first().waitFor();
      await p.waitForTimeout(400); // la entrada de la pantalla
      await revisar(`ajustes ${estado}`);
      await p.getByRole('form', { name: 'Tu restaurante' }).screenshot({ path: join(salida, `${ancho}-ajustes-${estado}.png`) });
    }
    for (const [enlace, boton] of ENLACE) {
      await p.goto(`${origen}?enlace=${enlace}`);
      await p.getByRole('heading', { level: 1 }).waitFor();
      if (boton) {
        await p.waitForTimeout(700); // un toque pegado al cambio de pantalla no cuenta
        await p.getByRole('button', { name: boton }).click();
        await p.waitForTimeout(200);
      }
      await revisar(`enlace ${enlace}`);
      await p.screenshot({ path: join(salida, `${ancho}-enlace-${enlace}.png`) });
    }
    await ctx.close();
  }
} finally {
  await navegador?.close();
  await servidor.close();
  rmSync(carpetaDelGuion, { recursive: true, force: true });
}
console.log(`Capturas en ${salida}`);
for (const p of new Set(problemas)) console.log(`✗ ${p}`);
process.exitCode = problemas.length > 0 ? 1 : 0;
