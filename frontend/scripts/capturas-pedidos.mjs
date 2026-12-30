#!/usr/bin/env node
/**
 * Capturas de los pedidos en vivo del dueño (T-3.7, AC-39.2) contra el servicio simulado, dentro del armazón del panel
 * (navegación lateral de 220 px y contenido de 1120 px), en 1440×900 (computadora) y 375×667 (teléfono), con
 * deviceScaleFactor 2. No es parte de la CI.
 *
 *   node frontend/scripts/capturas-pedidos.mjs [carpeta-de-salida]
 *
 * Como `capturas-personal.mjs`: Vite con una página temporal (`captura-pedidos.html` + `captura-pedidos.tsx`, que se
 * borran al terminar) y Playwright. **Falla** (código ≠ 0) si hay scroll horizontal, si un control mide menos de 44 px
 * de alto, o si en 1440×900 la lista de mesas y el detalle de la mesa elegida no están lado a lado o algún botón del
 * detalle queda fuera de la ventana sin desplazar.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { abrirNavegador } from './comun.mjs';

const frontend = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const salida = resolve(process.argv[2] ?? join(tmpdir(), 'capturas-pedidos'));
mkdirSync(salida, { recursive: true });
const { createServer } = await import(pathToFileURL(join(frontend, 'node_modules', 'vite', 'dist', 'node', 'index.js')).href);

// Fuera de `frontend/src` y de lo que otros guiones copian (`construccion.mjs` copia todo `frontend/` menos `node_modules`
// y `dist`): con la página ahí, una copia a la vez fallaba con ENOENT al borrarse (T-4.137).
const carpetaDelGuion = join(frontend, 'node_modules', '.guiones', 'pedidos');
const html = join(carpetaDelGuion, 'captura-pedidos.html');
const tsx = join(carpetaDelGuion, 'captura-pedidos.tsx');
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
  writeFileSync(html, '<!doctype html><html lang="es"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/><title>captura</title></head><body><div id="app"></div><script type="module" src="./captura-pedidos.tsx"></script></body></html>');
  writeFileSync(
    tsx,
    `import '../../../src/compartido/tokens.css';
import '../../../src/compartido/base.css';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { crearCliente } from '../../../src/compartido/http';
import { estilosPantalla as e } from '../../../src/compartido/pantalla/Pantalla';
import a from '../../../src/admin/armazon/Armazon.module.css';
import { IconoAjustes, IconoMenu, IconoMesas, IconoPedidos, IconoPersonal } from '../../../src/admin/armazon/iconos';
import { VistaPedidos } from '../../../src/admin/pedidos/PantallaPedidos';
import { crearServicioPedidos } from '../../../src/admin/pedidos/servicio';
import { crearServicioOpSimulado, idMesa } from '../../../src/mocks/servicioOpSimulado';
import { crearFetchPedidos } from '../../../src/mocks/servicioPedidosSimulado';

const RID = '00000000-0000-4000-8000-0000000000a1';
const p = new URLSearchParams(location.search).get('p') ?? 'lista';
const op = crearServicioOpSimulado({ linea: { modo: 'normal' }, rol: 'capitan' });
op.abrirMesa(2, [
  { alias: 'Ana', orden: 'lista', consumo: 48000 },
  { alias: 'Luis', orden: 'armando', consumo: 14500 },
]);
op.abrirMesa(3, [
  { alias: 'Beto', cuenta: 'cuenta_cerrada', consumo: 48000, propina: 7200, avisoPagado: true },
  { alias: 'Carla', cuenta: 'cuenta_cerrada', consumo: 20000 },
]);
op.abrirMesa(4, [{ alias: 'Eva', cuenta: 'pagada', consumo: 9000 }]);
op.crearLlamada(2, false);
const { buscar } = crearFetchPedidos(op, { rid: RID });
const servicio = crearServicioPedidos(crearCliente({ token: () => 'captura', fetch: buscar }), RID, { crearFuente: (r) => op.linea.abrir(r) });
const ruta = '/admin/pedidos' + (p === 'mesa-3' ? '/mesa/' + idMesa(3) : '');
const nav = [['Menú', <IconoMenu />], ['Mesas', <IconoMesas />], ['Personal', <IconoPersonal />], ['Pedidos', <IconoPedidos />], ['Ajustes', <IconoAjustes />]];
createRoot(document.getElementById('app')!).render(
  <MemoryRouter initialEntries={[ruta]}>
    <div className={a.armazon}>
      <nav className={a.navegacion} aria-label="Secciones del panel">
        {nav.map(([t, i]) => <a key={t as string} className={a.enlace} aria-current={t === 'Pedidos' ? 'page' : undefined} href="#">{i}{t}</a>)}
      </nav>
      <main className={'pantalla ' + a.contenido}>
        <header className={a.cabecera}><span className={a.marca}>Carta</span><span className={a.nombreFijo}>Fonda Doña Lupe</span></header>
        <div className={e.lista}>
          <Routes>
            <Route path="/admin/pedidos/*" element={<VistaPedidos servicio={servicio} nombre="Fonda Doña Lupe" />} />
          </Routes>
        </div>
      </main>
    </div>
  </MemoryRouter>,
);
`,
  );
  servidor = await createServer({ root: frontend, server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
  await servidor.listen();
  const origen = `http://127.0.0.1:${servidor.httpServer.address().port}`;
  navegador = await abrirNavegador();
  const ctx = await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const pagina = await ctx.newPage();
  pagina.on('console', (m) => m.type() === 'error' && console.error('consola:', m.text()));
  const fallos = [];
  const medir = async (etiqueta) => {
    const chicos = await pagina.evaluate(() =>
      [...document.querySelectorAll('main button, main [role="button"], main input, main a[href]')]
        .map((el) => ({ el, r: el.getBoundingClientRect(), css: getComputedStyle(el) }))
        .filter(({ el, r, css }) => r.width > 0 && r.height > 0 && css.visibility !== 'hidden' && !el.closest('[inert]'))
        .filter(({ el }) => !String(el.className).includes('tocable'))
        .filter(({ r }) => r.height < 43.5)
        .map(({ el, r }) => `${(el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 40)} (${Math.round(r.height)} px)`),
    );
    for (const c of chicos) fallos.push(`${etiqueta}: control de menos de 44 px de alto: ${c}`);
    const [ancho, visible] = await pagina.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
    if (ancho > visible + 1) fallos.push(`${etiqueta}: scroll horizontal (${ancho} > ${visible})`);
  };
  for (const [ancho, alto] of [[1440, 900], [375, 667]]) {
    await pagina.setViewportSize({ width: ancho, height: alto });
    for (const que of ['lista', 'mesa-3']) {
      await pagina.goto(`${origen}/node_modules/.guiones/pedidos/captura-pedidos.html?p=${que}`);
      await pagina.getByRole('heading', { name: que === 'lista' ? 'Mesas' : 'Mesa 3' }).waitFor();
      await pagina.waitForTimeout(600);
      await pagina.screenshot({ path: join(salida, `pedidos-${que}-${ancho}x${alto}.png`), fullPage: ancho !== 1440 });
      await medir(`${que} ${ancho}×${alto}`);
      if (ancho === 1440 && que === 'mesa-3') {
        const r = await pagina.evaluate(() => {
          const caja = (s) => document.querySelector(s)?.getBoundingClientRect();
          const lista = caja('[data-con-mesa] > div:first-child');
          const detalle = caja('[data-con-mesa] > div:last-child');
          const fuera = [...document.querySelectorAll('[data-con-mesa] > div:last-child button')]
            .filter((b) => b.getBoundingClientRect().bottom > innerHeight || b.getBoundingClientRect().top < 0)
            .map((b) => (b.getAttribute('aria-label') || b.textContent || '').trim().slice(0, 40));
          return { lista, detalle, fuera };
        });
        if (!r.lista || !r.detalle || r.lista.width === 0 || r.detalle.width === 0 || r.lista.right > r.detalle.left) {
          fallos.push('1440×900: la lista y el detalle no están lado a lado');
        }
        for (const b of r.fuera) fallos.push(`1440×900: botón del detalle fuera de la ventana sin desplazar: ${b}`);
      }
    }
  }
  if (fallos.length > 0) {
    console.error('Comprobaciones fallidas:\n - ' + fallos.join('\n - '));
    process.exitCode = 1;
  } else {
    console.log('Comprobaciones de 1440×900 (dos columnas, botones a la vista), tamaño táctil y scroll horizontal: ok');
  }
  console.log(`Capturas en ${salida}`);
} finally {
  await navegador?.close();
  await servidor?.close();
  limpiar();
}
