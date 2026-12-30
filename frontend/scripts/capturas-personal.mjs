#!/usr/bin/env node
/**
 * Capturas de la app del personal (T-3.16: ciclo, estatus y correcciones) contra el servicio simulado, en
 * 375×667, 390×844 y 820×1180 con deviceScaleFactor 2. No es parte de la CI.
 *
 *   node frontend/scripts/capturas-personal.mjs [carpeta-de-salida]
 *
 * Como `capturas-comensal.mjs`: levanta Vite con una página temporal (`captura-personal.html` + `captura-personal.tsx`,
 * que se borran al terminar) y usa Playwright. Genera: lista, mesa-armando (recordatorio de 30 min), mesa-cuentas
 * (cuentas cerradas con consumo, propina y total), hoja-validar, hoja-validar-cambio (el total cambió antes de tocar, T-4.31), hoja-correcciones, hoja-pasar y
 * mesa-pagada (con «Mesa limpia»), y (T-3.29) aparato (el aviso con el código y su QR) y aparato-limite (el tope de códigos esperando), y (T-4.25) dar-entrada (la llave con su QR), cerrar-primero y mesa-etiquetas (marca, dudas y etiquetas de la comanda). **Falla** (código ≠ 0) si hay scroll horizontal o si un control tocable mide menos de 44 px de alto.
 * Desde T-4.26 (Spec 004, A14) ya no hay solicitudes de entrada ni aviso de la mesa por limpiar que capturar.
 * Y (T-4.32) fases y fases-cocina (el nombre de cada fase con su reloj, con el texto más largo), pago-sin-registrar (en
 * la mesa y en la lista) y pago-mesa-liberada. Falla también si un texto queda cortado.
 * Y (T-4.56) las mesas sin movimiento: sin-movimiento (el aviso en la lista), sin-movimiento-mesa, sin-movimiento-en-la-mesa
 * (con una cuenta que quedó en la mesa), hoja-seguro (antes de cerrar la cuenta), hoja-no-se-puede-cerrar y
 * hoja-cerrar-sin-movimiento («Dar entrada» a una mesa quieta).
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { abrirNavegador } from './comun.mjs';

const frontend = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const salida = resolve(process.argv[2] ?? join(tmpdir(), 'capturas-personal'));
mkdirSync(salida, { recursive: true });
const { createServer } = await import(pathToFileURL(join(frontend, 'node_modules', 'vite', 'dist', 'node', 'index.js')).href);

// Fuera de `frontend/src` y de lo que otros guiones copian (`construccion.mjs` copia todo `frontend/` menos `node_modules`
// y `dist`): con la página ahí, una copia a la vez fallaba con ENOENT al borrarse (T-4.137).
const carpetaDelGuion = join(frontend, 'node_modules', '.guiones', 'personal');
const html = join(carpetaDelGuion, 'captura-personal.html');
const tsx = join(carpetaDelGuion, 'captura-personal.tsx');
const limpiar = () => {
  rmSync(carpetaDelGuion, { recursive: true, force: true });
};
process.on('SIGINT', () => {
  limpiar();
  process.exit(130);
});
let servidor;
let navegador;
try {
  mkdirSync(carpetaDelGuion, { recursive: true });
  writeFileSync(html, '<!doctype html><html lang="es"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/><title>captura</title></head><body><div id="app"></div><script type="module" src="./captura-personal.tsx"></script></body></html>');
  writeFileSync(
    tsx,
    `import '../../../src/compartido/tokens.css';
import '../../../src/compartido/base.css';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AppPersonal } from '../../../src/personal/Area';
import { anotarEntrada } from '../../../src/personal/entradaEnEsteTelefono';
import { ErrorApi } from '../../../src/compartido/http';
import { crearServicioOpSimulado, idMesa } from '../../../src/mocks/servicioOpSimulado';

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
op.abrirMesa(4, [{ alias: 'Eva', cuenta: 'pagada', consumo: 9000 }]);
op.ultimaAccion(4, 60);
op.abrirMesa(1, [{ alias: 'Hugo', orden: 'armando' }]);
op.ultimaAccion(1, 60);
const hace = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
if (p === 'fases') {
  op.abrirMesa(1, [{ alias: 'Ana', orden: 'lista' }, { alias: 'Beto', orden: 'lista' }, { alias: 'Sofía', orden: 'no_va_a_pedir' }, { alias: 'Luis', orden: 'armando' }]);
  op.abrirMesa(2, [{ alias: 'Ana', orden: 'enviada', consumo: 14500 }], { ultima_servida_en: hace(125) });
  op.abrirMesa(3, [{ alias: 'Beto', cuenta: 'cuenta_cerrada', consumo: 48000 }], { cuenta_cerrada_en: hace(6) });
  op.abrirMesa(4, [{ alias: 'Eva', cuenta: 'pagada', consumo: 9000 }], { pagada_en: hace(125) });
}
if (p === 'fases-cocina') {
  op.abrirMesa(2, [{ alias: 'Ana', orden: 'enviada' }]);
  op.crearComanda(2, undefined, 125);
  op.abrirMesa(3, [{ alias: 'Beto', orden: 'enviada' }]);
  await op.servicio.atenderComanda(op.crearComanda(3, undefined, 125).id);
}
if (p.startsWith('quieta')) {
  op.ultimaAccion(1, 125);
  op.ultimaAccion(2, p === 'quieta-entrada' ? 130 : 95); // «cerrar primero» está en 120
}
if (p === 'quieta-flotante') {
  op.abrirMesa(2, [{ alias: 'Maximiliano', numeroAlias: 1, cuenta: 'flotante', consumo: 148000 }, { alias: 'Sofía', orden: 'armando', consumo: 14500 }]);
  op.ultimaAccion(2, 95);
}
(window as unknown as { __op: typeof op }).__op = op;
if (p === 'mesa-etiquetas') {
  op.crearComanda(2, undefined, 2, false, { telefonos_en_la_mesa: 5, confirma_en_la_mesa: true });
  op.dudar(2, 'Sofía', 2);
  op.marcar(2);
}
const mesa = p === 'quieta' ? 0 : p.startsWith('quieta') ? 2 : p.startsWith('fases') ? 0 : p === 'dar-entrada' ? 1 : p === 'cerrar-primero' ? 4 : p === 'mesa-etiquetas' ? 2 : p.startsWith('mesa-2') || p.startsWith('hoja-corr') || p.startsWith('hoja-pasar') ? 2 : p.startsWith('mesa-4') ? 4 : p.startsWith('mesa-3') || p.startsWith('hoja-validar') ? 3 : 0;
const ruta = '/staff/la-ceiba' + (mesa ? '/mesa/' + idMesa(mesa) : '');
// Alguien ya entró con su PIN en este teléfono: se abre el piso, sin pasar por los nombres (T-4.69).
anotarEntrada('la-ceiba');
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
  navegador = await abrirNavegador();
  const ctx = await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: 375, height: 667 }, deviceScaleFactor: 2 });
  const pagina = await ctx.newPage();
  pagina.on('console', (m) => m.type() === 'error' && console.error('consola:', m.text()));
  const fallos = [];
  const guardar = (que) => pagina.screenshot({ path: join(salida, `${que}.png`), fullPage: true });
  const medir = async (etiqueta) => {
    // Un texto cortado: se sale de su caja o de un ancestro que lo recorta.
    const cortados = await pagina.evaluate(() =>
      [...document.querySelectorAll('body *')]
        .filter((el) => el.children.length === 0 && el.textContent.trim() && el.clientWidth !== 1 && el.getClientRects().length > 0 && !el.closest('[inert]'))
        .filter((el) => {
          const r = el.getBoundingClientRect();
          for (let a = el; a && a !== document.body; a = a.parentElement) {
            const css = getComputedStyle(a);
            if (css.overflowX === 'visible' || css.overflowX === 'auto' || css.overflowX === 'scroll') continue;
            const caja = a.getBoundingClientRect();
            if (a.scrollWidth > a.clientWidth + 1 || r.right > caja.right + 1 || r.left < caja.left - 1) return true;
          }
          return r.right > document.documentElement.clientWidth + 1;
        })
        .map((el) => el.textContent.trim().slice(0, 60)),
    );
    for (const c of cortados) fallos.push(`${etiqueta}: texto cortado: ${c}`);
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
  /** El cobro de Beto se manda, la hoja se cierra a mano y el servidor lo rechaza porque la propina cambió. */
  const cobroSinRegistrar = async () => {
    await pagina.getByRole('heading', { name: 'Mesa 3' }).waitFor();
    await pagina.getByRole('button', { name: 'Validar el pago de Beto' }).click();
    await pagina.getByRole('button', { name: 'Sí, cobré $552.00' }).waitFor();
    await pagina.evaluate(() => {
      window.__op.cambiarPropina(3, 'Beto', 9600);
      window.__soltar = window.__op.retener('validarPago');
    });
    await pagina.getByRole('button', { name: 'Sí, cobré $552.00' }).click();
    await pagina.getByRole('button', { name: 'Cerrar: el pago ya se envió' }).click();
    await pagina.evaluate(() => window.__soltar());
    await pagina.getByText('El pago de Beto no quedó registrado: su cuenta cambió.', { exact: false }).waitFor();
  };
  const pasos = {
    fases: async () => {
      await pagina.getByRole('button', { name: 'Mesa 1, Ordenando' }).getByText(/Ordenando\s·\s3\sde\s4\slistos/).waitFor();
      await pagina.getByText(/Sobremesa\s·\s125\smin/).waitFor();
      await pagina.getByText(/Pagando\s·\s6\smin/).waitFor();
      await pagina.getByText(/Por limpiar\s·\s125\smin/).waitFor();
    },
    'fases-cocina': async () => {
      await pagina.getByText(/Comanda lista\s·\s125\smin/).first().waitFor();
      await pagina.getByText(/En cocina\s·\s125\smin/).first().waitFor();
    },
    'pago-sin-registrar': cobroSinRegistrar,
    'pago-en-la-lista': async () => {
      await cobroSinRegistrar();
      await pagina.getByRole('button', { name: '← Mesas' }).click();
      await pagina.getByRole('button', { name: 'Mesa 3: revisa el pago de Beto.' }).waitFor();
    },
    'pago-mesa-liberada': async () => {
      await cobroSinRegistrar();
      // La libera la dueña desde su panel: con consumo por cobrar, un capitán no puede si ella no lo encendió (AC-36.8).
      await pagina.evaluate(() => window.__op.comoDueno(() => window.__op.servicio.liberar(window.__op.mesas[2].id, window.__op.mesas[2].sesion_id, true)));
      await pagina.getByText('Esta mesa ya se liberó.', { exact: false }).waitFor();
    },
    lista: async () => {
      await pagina.getByRole('heading', { name: 'Mesas' }).waitFor();
      await pagina.getByText('Avisó que pagó').waitFor();
    },
    'mesa-armando': async () => {
      await pagina.getByRole('heading', { name: 'Mesa 2' }).waitFor();
      await pagina.getByText(/¿Todo bien con la mesa\?/).waitFor();
    },
    'mesa-cuentas': async () => {
      await pagina.getByRole('heading', { name: 'Mesa 3' }).waitFor();
      await pagina.getByText(/consumo \$480\.00 · propina \$72\.00 · cobrar \$552\.00/).waitFor();
    },
    'hoja-validar': async () => {
      await pagina.getByRole('heading', { name: 'Mesa 3' }).waitFor();
      await pagina.getByRole('button', { name: 'Validar el pago de Beto' }).click();
      await pagina.getByRole('dialog').waitFor();
    },
    'hoja-validar-cambio': async () => {
      await pagina.getByRole('heading', { name: 'Mesa 3' }).waitFor();
      await pagina.getByRole('button', { name: 'Validar el pago de Beto' }).click();
      await pagina.getByRole('button', { name: 'Sí, cobré $552.00' }).waitFor();
      await pagina.evaluate(() => window.__op.cambiarPropina(3, 'Beto', 9600)); // la pantalla todavía no lo sabe
      await pagina.getByRole('button', { name: 'Sí, cobré $552.00' }).click();
      await pagina.getByRole('dialog').getByRole('alert').waitFor();
      await pagina.getByRole('button', { name: 'Ver el total nuevo ($576.00)' }).waitFor();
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
    'mesa-pagada': async () => {
      await pagina.getByRole('heading', { name: 'Mesa 4' }).waitFor();
      await pagina.getByRole('button', { name: 'Mesa limpia', exact: true }).waitFor();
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
    'sin-movimiento': async () => {
      await pagina.getByRole('button', { name: 'Todo bien en la mesa 2' }).waitFor();
    },
    'sin-movimiento-mesa': async () => {
      await pagina.getByRole('region', { name: 'Sin movimiento' }).getByRole('button', { name: 'Cerrar la cuenta' }).waitFor();
    },
    'sin-movimiento-en-la-mesa': async () => {
      await pagina.getByRole('region', { name: 'Sin movimiento' }).getByRole('button', { name: /^Ir a la cuenta de / }).waitFor();
    },
    'hoja-seguro': async () => {
      await pagina.getByRole('region', { name: 'Sin movimiento' }).getByRole('button', { name: 'Cerrar la cuenta' }).click();
      await pagina.getByRole('dialog', { name: '¿Seguro? La mesa 2 ya no podrá pedir más' }).waitFor();
    },
    'hoja-no-se-puede-cerrar': async () => {
      await pagina.getByRole('button', { name: 'Cerrar todas las cuentas' }).click();
      await pagina.getByRole('dialog', { name: 'La mesa 2 no se puede cerrar todavía' }).waitFor();
    },
    'hoja-cerrar-sin-movimiento': async () => {
      await pagina.getByRole('button', { name: 'Dar entrada', exact: true }).click();
      await pagina.getByRole('dialog', { name: 'Mesa 2: ciérrala primero' }).waitFor();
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
  const url = { lista: 'lista', 'mesa-armando': 'mesa-2', 'mesa-cuentas': 'mesa-3', 'hoja-validar': 'hoja-validar', 'hoja-validar-cambio': 'hoja-validar-cambio', 'hoja-correcciones': 'hoja-corr', 'hoja-pasar': 'hoja-pasar', 'mesa-pagada': 'mesa-4', 'dar-entrada': 'dar-entrada', 'cerrar-primero': 'cerrar-primero', 'mesa-etiquetas': 'mesa-etiquetas', aparato: 'aparato', 'aparato-limite': 'aparato-limite', fases: 'fases', 'fases-cocina': 'fases-cocina', 'pago-sin-registrar': 'mesa-3', 'pago-en-la-lista': 'mesa-3', 'pago-mesa-liberada': 'mesa-3', 'sin-movimiento': 'quieta', 'sin-movimiento-mesa': 'quieta-mesa', 'sin-movimiento-en-la-mesa': 'quieta-flotante', 'hoja-seguro': 'quieta-mesa', 'hoja-no-se-puede-cerrar': 'quieta-flotante', 'hoja-cerrar-sin-movimiento': 'quieta-entrada' };
  for (const [ancho, alto] of [[375, 667], [390, 844], [820, 1180]]) {
    await pagina.setViewportSize({ width: ancho, height: alto });
    for (const [nombre, esperar] of Object.entries(pasos)) {
      await pagina.goto(`${origen}/node_modules/.guiones/personal/captura-personal.html?p=${url[nombre]}`);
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
