#!/usr/bin/env node
/**
 * Capturas de la app del personal (T-3.16: ciclo, estatus, solicitudes y correcciones) contra el servicio simulado, en
 * 375×667 y 820×1180 con deviceScaleFactor 2. No es parte de la CI.
 *
 *   node frontend/scripts/capturas-personal.mjs [carpeta-de-salida]
 *
 * Como `capturas-comensal.mjs`: levanta Vite con una página temporal (`captura-personal.html` + `src/captura-personal.tsx`,
 * que se borran al terminar) y usa Playwright. Genera: lista, mesa-armando (recordatorio de 30 min), mesa-cuentas
 * (cuentas cerradas con consumo, propina y total, solicitudes), hoja-validar, hoja-correcciones, hoja-pasar y
 * mesa-por-limpiar, y (T-3.29) aparato (el aviso con el código y su QR) y aparato-limite (el tope de códigos esperando), y (T-4.25) dar-entrada (la llave con su QR), cerrar-primero y mesa-etiquetas (marca, dudas y etiquetas de la comanda). **Falla** (código ≠ 0) si hay scroll horizontal o si un control tocable mide menos de 44 px de alto.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const frontend = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const salida = resolve(process.argv[2] ?? join(tmpdir(), 'capturas-personal'));
mkdirSync(salida, { recursive: true });
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { createServer } = await import(pathToFileURL(join(frontend, 'node_modules', 'vite', 'dist', 'node', 'index.js')).href);

const html = join(frontend, 'captura-personal.html');
const tsx = join(frontend, 'src', 'captura-personal.tsx');
const limpiar = () => {
  rmSync(html, { force: true });
  rmSync(tsx, { force: true });
};
process.on('SIGINT', () => {
  limpiar();
  process.exit(130);
});
let servidor;
let navegador;
try {
  writeFileSync(html, '<!doctype html><html lang="es"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/><title>captura</title></head><body><div id="app"></div><script type="module" src="/src/captura-personal.tsx"></script></body></html>');
  writeFileSync(
    tsx,
    `import './compartido/tokens.css';
import './compartido/base.css';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AppPersonal } from './personal/Area';
import { ErrorApi } from './compartido/http';
import { crearServicioOpSimulado, idMesa } from './mocks/servicioOpSimulado';

const p = new URLSearchParams(location.search).get('p') ?? 'lista';
const op = crearServicioOpSimulado({ linea: { modo: 'normal' }, rol: 'capitan', aparato: p.startsWith('aparato') ? 'sin_autorizar' : 'autorizado' });
if (p === 'aparato-limite') op.fallarSiguiente('pedirCodigoAparato', new ErrorApi(409, 'DEMASIADOS_CODIGOS', 'Hay muchos códigos esperando en este restaurante. Habla con el dueño: él puede descartarlos.'));
op.abrirMesa(2, [
  { alias: 'Ana', orden: 'lista', consumo: 48000 },
  { alias: 'Ana', orden: 'armando', consumo: 14500, numeroAlias: 2 },
  { alias: 'Sofía', orden: 'no_va_a_pedir' },
]);
op.miembros[idMesa(2)][0].numero_alias = 1;
op.ultimaAccion(2, 32);
op.abrirMesa(3, [
  { alias: 'Beto', cuenta: 'cuenta_cerrada', consumo: 48000, propina: 7200, avisoPagado: true },
  { alias: 'Carla', cuenta: 'cuenta_cerrada', consumo: 20000 },
]);
op.crearSolicitud(3, 'Mateo', 'entrada_cerrada', false);
op.crearSolicitud(3, 'Dani', 'rojo', false);
op.crearSolicitud(3, 'Rocío', 'fuera_de_horario', false);
op.crearSolicitud(3, 'Tomás', 'muchas_entradas', false);
op.abrirMesa(4, [{ alias: 'Eva', cuenta: 'pagada', consumo: 9000 }]);
op.avisarMesaPorLimpiar(4, false);
op.ultimaAccion(4, 60);
op.crearSolicitud(4, 'Pía', 'rojo', false);
op.abrirMesa(1, [{ alias: 'Hugo', orden: 'armando' }]);
op.ultimaAccion(1, 60);
op.crearSolicitud(1, 'Luis', 'rojo', false);
if (p === 'mesa-etiquetas') {
  op.crearComanda(2, undefined, 2, false, { telefonos_en_la_mesa: 5, confirma_en_la_mesa: true });
  op.dudar(2, 'Sofía', 2);
  op.marcar(2);
}
const mesa = p === 'dar-entrada' ? 1 : p === 'cerrar-primero' ? 4 : p === 'mesa-etiquetas' ? 2 : p.startsWith('mesa-2') || p.startsWith('hoja-corr') || p.startsWith('hoja-pasar') ? 2 : p.startsWith('mesa-4') ? 4 : p === 'solicitud-rojo' ? 1 : p === 'solicitud-rojo-pagada' ? 4 : p.startsWith('mesa-3') || p.startsWith('hoja-validar') ? 3 : 0;
const ruta = '/staff/la-ceiba' + (mesa ? '/mesa/' + idMesa(mesa) : '');
createRoot(document.getElementById('app')!).render(
  <MemoryRouter initialEntries={[ruta]}>
    <Routes>
      <Route path="/staff/:slug/*" element={<AppPersonal servicio={op.servicio} />} />
    </Routes>
  </MemoryRouter>,
);
`,
  );
  servidor = await createServer({ root: frontend, server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
  await servidor.listen();
  const origen = `http://127.0.0.1:${servidor.httpServer.address().port}`;
  navegador = await chromium.launch();
  const ctx = await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: 375, height: 667 }, deviceScaleFactor: 2 });
  const pagina = await ctx.newPage();
  pagina.on('console', (m) => m.type() === 'error' && console.error('consola:', m.text()));
  const fallos = [];
  const guardar = (que) => pagina.screenshot({ path: join(salida, `${que}.png`), fullPage: true });
  const medir = async (etiqueta) => {
    const chicos = await pagina.evaluate(() =>
      [...document.querySelectorAll('button, [role="button"], input, a[href]')]
        .map((el) => ({ el, r: el.getBoundingClientRect(), css: getComputedStyle(el) }))
        .filter(({ el, r, css }) => r.width > 0 && r.height > 0 && css.visibility !== 'hidden' && !el.closest('[inert]'))
        .filter(({ el }) => !String(el.className).includes('tocable')) // el chip tocable extiende su área a 46 px con ::after
        .filter(({ r }) => r.height < 43.5)
        .map(({ el, r }) => `${(el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 40)} (${Math.round(r.height)} px)`),
    );
    for (const c of chicos) fallos.push(`${etiqueta}: control de menos de 44 px de alto: ${c}`);
    const [ancho, visible] = await pagina.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
    if (ancho > visible + 1) fallos.push(`${etiqueta}: scroll horizontal (${ancho} > ${visible})`);
  };
  const pasos = {
    lista: async () => {
      await pagina.getByRole('heading', { name: 'Mesas' }).waitFor();
      await pagina.getByText('Mesa 4: alguien quiere sentarse. Márcala limpia').waitFor();
    },
    'mesa-armando': async () => {
      await pagina.getByRole('heading', { name: 'Mesa 2' }).waitFor();
      await pagina.getByText(/¿Todo bien con la mesa\?/).waitFor();
    },
    'mesa-cuentas': async () => {
      await pagina.getByRole('heading', { name: 'Mesa 3' }).waitFor();
      await pagina.getByText(/consumo \$480\.00 · propina \$72\.00 · cobrar \$552\.00/).waitFor();
      await pagina.getByText(/muchas entradas desde la misma red/).waitFor();
    },
    'hoja-validar': async () => {
      await pagina.getByRole('heading', { name: 'Mesa 3' }).waitFor();
      await pagina.getByRole('button', { name: 'Validar el pago de Beto' }).click();
      await pagina.getByRole('dialog').waitFor();
    },
    'hoja-correcciones': async () => {
      await pagina.getByRole('heading', { name: 'Mesa 2' }).waitFor();
      await pagina.getByRole('button', { name: 'Correcciones de Sofía' }).click();
      await pagina.getByRole('dialog').waitFor();
    },
    'hoja-pasar': async () => {
      await pagina.getByRole('heading', { name: 'Mesa 2' }).waitFor();
      await pagina.getByRole('button', { name: 'Correcciones de Ana ●2' }).click();
      await pagina.getByRole('button', { name: 'Pasar la cuenta' }).click();
      await pagina.getByRole('button', { name: /^Pasar a / }).first().waitFor();
    },
    'mesa-por-limpiar': async () => {
      await pagina.getByRole('heading', { name: 'Mesa 4' }).waitFor();
      await pagina.getByText('Mesa 4: alguien quiere sentarse. Márcala limpia').waitFor();
    },
    'solicitud-rojo': async () => {
      await pagina.getByRole('heading', { name: 'Mesa 1' }).waitFor();
      await pagina.getByRole('button', { name: 'Liberar', exact: true }).waitFor();
    },
    'solicitud-rojo-pagada': async () => {
      await pagina.getByRole('heading', { name: 'Mesa 4' }).waitFor();
      await pagina.getByRole('button', { name: 'Mesa limpia', exact: true }).first().waitFor();
    },
    'dar-entrada': async () => {
      await pagina.getByRole('heading', { name: 'Mesa 1' }).waitFor();
      await pagina.getByRole('button', { name: 'Dar entrada', exact: true }).click();
      await pagina.getByRole('dialog', { name: 'Mesa 1: dar entrada' }).waitFor();
      await pagina.getByRole('img', { name: 'Código QR de la llave de la mesa' }).waitFor();
    },
    'cerrar-primero': async () => {
      await pagina.getByRole('heading', { name: 'Mesa 4' }).waitFor();
      await pagina.getByRole('button', { name: 'Dar entrada', exact: true }).click();
      await pagina.getByRole('dialog', { name: 'Mesa 4: ciérrala primero' }).waitFor();
    },
    'mesa-etiquetas': async () => {
      await pagina.getByRole('heading', { name: 'Mesa 2' }).waitFor();
      await pagina.getByText('Confirma en la mesa').waitFor();
      await pagina.getByText('5 teléfonos en la mesa').waitFor();
      await pagina.getByText('Marcada: no había nadie').waitFor();
    },
    aparato: async () => {
      await pagina.getByRole('img', { name: /^Código QR de / }).waitFor();
      await pagina.getByText('Enséñaselo en persona.', { exact: false }).waitFor();
    },
    'aparato-limite': async () => {
      await pagina.getByRole('alert').getByText('Habla con el dueño', { exact: false }).waitFor();
      await pagina.getByRole('button', { name: 'Volver a intentar' }).waitFor();
    },
  };
  const url = { lista: 'lista', 'mesa-armando': 'mesa-2', 'mesa-cuentas': 'mesa-3', 'hoja-validar': 'hoja-validar', 'hoja-correcciones': 'hoja-corr', 'hoja-pasar': 'hoja-pasar', 'mesa-por-limpiar': 'mesa-4', 'solicitud-rojo': 'solicitud-rojo', 'solicitud-rojo-pagada': 'solicitud-rojo-pagada', 'dar-entrada': 'dar-entrada', 'cerrar-primero': 'cerrar-primero', 'mesa-etiquetas': 'mesa-etiquetas', aparato: 'aparato', 'aparato-limite': 'aparato-limite' };
  for (const [ancho, alto] of [[375, 667], [820, 1180]]) {
    await pagina.setViewportSize({ width: ancho, height: alto });
    for (const [nombre, esperar] of Object.entries(pasos)) {
      await pagina.goto(`${origen}/captura-personal.html?p=${url[nombre]}`);
      await esperar();
      await pagina.waitForTimeout(600);
      await guardar(`${nombre}-${ancho}x${alto}`);
      await medir(`${nombre} ${ancho}×${alto}`);
    }
  }
  if (fallos.length > 0) {
    console.error('Comprobaciones fallidas:\n - ' + fallos.join('\n - '));
    process.exitCode = 1;
  } else {
    console.log('Comprobaciones de tamaño táctil y de scroll horizontal: ok');
  }
  console.log(`Capturas en ${salida}`);
} finally {
  await navegador?.close();
  await servidor?.close();
  limpiar();
}
