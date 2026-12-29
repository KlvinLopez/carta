#!/usr/bin/env node
/**
 * Cuánto tarda en llegar al servidor la petición del menú que sigue a una que no contesta, con **una versión de Carta de
 * verdad** (T-4.123, punto 6). La versión (`v0.2.0`, un commit…) se construye de su árbol y contesta con **su propia
 * API** sobre una base de hoy, así que su pantalla funciona como funcionaba. Delante va un proxy que deja sin contestar
 * una petición del menú y deja pasar las demás.
 *
 * Uso, desde la raíz, con la base de pruebas lista y el build de hoy hecho (`npm --prefix frontend run build`):
 *   node docs/plan/perf/2026-12-28-menu-retenido.mjs v0.2.0 [más referencias…]
 *
 * Es Chromium de escritorio, HTTP/1.1 por `localhost` y un servidor que nunca contesta esa petición: no es un teléfono,
 * ni HTTP/2, ni una red mala. Cada vuelta: un teléfono nuevo abre `/m/<código>/menu`, espera a que su worker tenga la
 * copia, se deja colgada la siguiente petición del menú, recarga y se mira durante 45 s. El código de mesa no se imprime.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, request as peticionHttp } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { abrirNavegador, decir, esperar, esperarA, limpio, prepararServidor, SLUG } from '../../../frontend/scripts/comun.mjs';

const VUELTAS = 3;
const VENTANA_MS = 45_000;
const referencias = process.argv.slice(2);
if (referencias.length === 0) {
  console.error('Uso: node docs/plan/perf/2026-12-28-menu-retenido.mjs <referencia de git> [más…]');
  process.exit(2);
}
const RAIZ = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const correr = (programa, args, cwd) => execFileSync(programa, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });

/** El árbol de la referencia, con sus dependencias de entonces y su build. */
function construir(carpeta, referencia, indice) {
  const arbol = join(carpeta, String(indice));
  const paquete = `${arbol}.tar`;
  correr('git', ['archive', '--format=tar', '-o', paquete, `${referencia}^{commit}`], RAIZ);
  mkdirSync(arbol);
  correr('tar', ['-x', '-f', paquete, '-C', arbol]);
  const frontend = join(arbol, 'frontend');
  correr('npm', ['ci', '--no-audit', '--no-fund'], frontend);
  correr('npx', ['vite', 'build'], frontend);
  return { arbol, dist: join(frontend, 'dist') };
}

/** Proxy delante de la API del puerto `puerto`. El menú sale sin `max-age`, o la caché HTTP contestaría por el servidor. */
function proxy(puerto) {
  const estado = { delMenu: null };
  const frente = createServer((req, res) => {
    const esElMenu = /^\/api\/v1\/p\/menu\//.test(req.url ?? '');
    const reenviar = () => {
      const saliente = peticionHttp({ host: '127.0.0.1', port: puerto, path: req.url, method: req.method, headers: req.headers }, (r) => {
        res.writeHead(r.statusCode ?? 502, esElMenu ? { ...r.headers, 'cache-control': 'no-cache' } : r.headers);
        r.pipe(res);
      });
      saliente.on('error', () => res.destroy());
      req.pipe(saliente);
    };
    if (esElMenu && estado.delMenu) estado.delMenu(res, reenviar);
    else reenviar();
  });
  return new Promise((listo) => frente.listen(0, '127.0.0.1', () => listo({ frente, estado, origen: `http://localhost:${frente.address().port}` })));
}

async function medir(navegador, delante, codigo) {
  const contexto = await navegador.newContext({ viewport: { width: 390, height: 844 }, locale: 'es-MX' });
  let retenida = null;
  try {
    const pagina = await contexto.newPage();
    delante.estado.delMenu = null;
    await pagina.goto(`${delante.origen}/m/${codigo}/menu`, { waitUntil: 'load' });
    await pagina.getByRole('heading', { name: 'La Ceiba', level: 1 }).waitFor({ timeout: 20_000 });
    const conCopia = await esperarA(
      () => pagina.evaluate(async (url) => Boolean(navigator.serviceWorker.controller && (await caches.match(url))), `${delante.origen}/api/v1/p/menu/${SLUG}`),
      { plazo: 40_000 },
    );
    if (!conCopia) throw new Error('El worker no llegó a tener la copia del menú.');
    const llegadas = [];
    let cerradaEn = null;
    delante.estado.delMenu = (res, seguir) => {
      llegadas.push(Date.now());
      if (llegadas.length > 1) return seguir();
      retenida = res;
      res.on('close', () => (cerradaEn = Date.now()));
    };
    await pagina.reload({ waitUntil: 'load' });
    await esperarA(() => llegadas.length > 0, { plazo: 30_000 });
    if (llegadas.length === 0) throw new Error('La recarga no pidió el menú.');
    await esperar(llegadas[0] + VENTANA_MS - Date.now());
    const s = (hora) => (hora === null || hora === undefined ? null : ((hora - llegadas[0]) / 1000).toFixed(1));
    return { llegadas: llegadas.slice(1).map(s), cerrada: s(cerradaEn), enPantalla: (await pagina.locator('section[id^="categoria-"] h3').count()) > 0 };
  } finally {
    delante.estado.delMenu = null;
    retenida?.destroy();
    await contexto.close();
  }
}

const carpeta = mkdtempSync(join(tmpdir(), 'carta-retenido-'));
let servidor;
let navegador;
let fallo = false;
try {
  servidor = await prepararServidor();
  navegador = await abrirNavegador();
  const [mesa] = servidor.mesas();
  const filas = [];
  for (const [i, referencia] of referencias.entries()) {
    decir(`· construyendo ${referencia}…`);
    const version = construir(carpeta, referencia, i);
    const api = await servidor.arrancarOtra({ ...version, nombre: `ref-${i}` });
    const delante = await proxy(api.puerto);
    try {
      for (let vuelta = 1; vuelta <= VUELTAS; vuelta += 1) {
        const r = await medir(navegador, delante, mesa.codigo);
        filas.push(`| \`${referencia}\` | ${vuelta} | ${r.llegadas[0] ?? 'ninguna'} | ${r.cerrada ?? 'seguía abierta'} | ${r.llegadas.length} | ${r.enPantalla ? 'sí' : 'no'} |`);
        decir(filas.at(-1));
      }
    } finally {
      delante.frente.closeAllConnections();
      delante.frente.close();
    }
  }
  decir(`\nChromium ${navegador.version()}, ventana de ${VENTANA_MS / 1000} s desde que llega la petición que no se contesta.\n`);
  decir('| Versión | Vuelta | La siguiente del menú llegó al servidor a los (s) | La retenida se cerró a los (s) | Llegaron después | Menú en pantalla |\n|---|---|---|---|---|---|');
  for (const fila of filas) decir(fila);
} catch (error) {
  fallo = true;
  decir('✗', limpio(error instanceof Error ? error.message : error));
} finally {
  await navegador?.close();
  await servidor?.detener();
  rmSync(carpeta, { recursive: true, force: true });
}
process.exit(fallo ? 1 : 0);
