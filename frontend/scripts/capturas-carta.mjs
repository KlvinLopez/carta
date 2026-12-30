#!/usr/bin/env node
/**
 * Capturas del paso «Sube tu carta» cuando se pierde la respuesta (T-4.141), a 390×844 con deviceScaleFactor 2, contra el
 * servicio simulado. No es parte de la CI.
 *
 *   node frontend/scripts/capturas-carta.mjs [carpeta-de-salida]
 *
 * Como `capturas-admin.mjs`: levanta Vite con una página temporal, que se borra al terminar. Falla si algo se sale de
 * ancho o si un control mide menos de 44 px.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { abrirNavegador } from './comun.mjs';

const frontend = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const salida = resolve(process.argv[2] ?? join(tmpdir(), 'capturas-carta'));
mkdirSync(salida, { recursive: true });
const { createServer } = await import(pathToFileURL(join(frontend, 'node_modules', 'vite', 'dist', 'node', 'index.js')).href);

// Fuera de `frontend/src` y de lo que otros guiones copian (`construccion.mjs` copia todo `frontend/` menos `node_modules`
// y `dist`): con la página ahí, una copia a la vez fallaba con ENOENT al borrarse (T-4.137).
const carpetaDelGuion = join(frontend, 'node_modules', '.guiones', 'carta');
const html = join(carpetaDelGuion, 'captura-carta.html');
const tsx = join(carpetaDelGuion, 'captura-carta.tsx');
const TOMAS = [
  ['1-sigue-comprobando', 'perdida', /Lo seguimos comprobando/],
  ['2-toca-comprobar', 'otra', /toca «Comprobar»/],
  ['3-ya-nos-habia-llegado-leyendo', 'leyendo', /ya nos había llegado/],
  ['4-ya-nos-habia-llegado-leida', 'listo', /ya nos había llegado/],
  ['5-ya-nos-habia-llegado-no-se-pudo-leer', 'fallido', /ya nos había llegado/],
];

let servidor;
let navegador;
try {
  mkdirSync(carpetaDelGuion, { recursive: true });
  writeFileSync(
    html,
    '<!doctype html><html lang="es"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/><title>captura</title></head><body><div id="app"></div><script type="module" src="./captura-carta.tsx"></script></body></html>',
  );
  writeFileSync(
    tsx,
    `import '../../../src/compartido/tokens.css';
import '../../../src/compartido/base.css';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import PasoCarta from '../../../src/admin/alta/PasoCarta';
import type { Restaurante } from '../../../src/admin/alta/tipos';
import { Pantalla } from '../../../src/compartido/pantalla/Pantalla';
import { crearServicioSimulado } from '../../../src/mocks/servicioSimulado';

const caso = new URLSearchParams(location.search).get('caso');
const final = caso === 'fallido' ? 'fallido' : 'listo';
const sim = crearServicioSimulado({ final, consultasAntesDeTerminar: 0, sinTerminar: caso === 'leyendo' });
// Sin red del todo en las dos primeras; en las demás se pierde una respuesta y el toque siguiente la encuentra.
sim.perderRespuesta('subirCarta', caso === 'perdida' || caso === 'otra' ? 1000 : 1);
const nada = () => undefined;
createRoot(document.getElementById('app')!).render(
  <MemoryRouter>
    <Pantalla escritorio>
      <PasoCarta
        servicio={sim.servicio}
        restaurante={{ id: 'r1' } as Restaurante}
        alTenerBorrador={nada}
        alCapturarAMano={nada}
        importacionInicial={null}
        alCambiarImportacion={nada}
        alYaConfirmada={nada}
      />
    </Pantalla>
  </MemoryRouter>,
);
`,
  );
  servidor = await createServer({ root: frontend, server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
  await servidor.listen();
  const origen = `http://127.0.0.1:${servidor.httpServer.address().port}`;
  navegador = await abrirNavegador();
  const archivo = (name, letras) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(`%PDF-1.4\n${letras}`) });
  for (const [nombre, caso, texto] of TOMAS) {
    const contexto = await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    const p = await contexto.newPage();
    await p.goto(`${origen}/node_modules/.guiones/carta/captura-carta.html?caso=${caso}`);
    const subir = p.getByRole('button', { name: 'Subir y leer mi carta' });
    await p.locator('#archivo-carta').setInputFiles(archivo('carta-de-verano.pdf', 'a'));
    await subir.click();
    await p.getByText(/Lo seguimos comprobando/).waitFor();
    if (caso !== 'perdida') {
      await p.locator('#archivo-carta').setInputFiles(archivo('carta-de-invierno.pdf', 'una más larga'));
      await p.getByText(/toca «Comprobar»/).waitFor();
      if (caso !== 'otra') await subir.click();
    }
    await p.getByText(texto).waitFor();
    if (caso === 'listo' || caso === 'fallido') await p.getByRole('heading', { name: /^(¡Ya leímos tu carta!|No pudimos leer tu carta)$/ }).waitFor();
    await p.waitForTimeout(400);
    const deMas = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    const chicos = await p.locator('button, label[for=archivo-carta]').evaluateAll((els) => els.filter((el) => el.getBoundingClientRect().height < 44).map((el) => el.textContent));
    if (deMas > 0 || chicos.length > 0) throw new Error(`${nombre}: ${deMas} px de más, controles chicos: ${chicos.join(', ') || 'ninguno'}`);
    await p.screenshot({ path: join(salida, `${nombre}.png`), fullPage: true });
    await contexto.close();
  }
  console.log(`Capturas en ${salida}`);
} finally {
  await navegador?.close();
  await servidor?.close();
  rmSync(carpetaDelGuion, { recursive: true, force: true });
}
