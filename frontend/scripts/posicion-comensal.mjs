#!/usr/bin/env node
/**
 * Al volver del detalle de un platillo, la tarjeta que se abrió debe quedar en la misma posición de la
 * ventana (T-2.6, ronda de revisión). jsdom no calcula alturas (y `content-visibility: auto` las estima),
 * así que se mide en Chromium real con un menú de 132 y de 222 platillos en 4 categorías.
 *
 *   node frontend/scripts/posicion-comensal.mjs [carpeta-de-salida]
 *
 * Por cada tamaño abre las tarjetas 5, 45 y 100 (y 200 con 222) desplazando con la rueda hasta dejarlas
 * a ~400 px de la ventana, toca, vuelve (botón de la pantalla y atrás del navegador, también con una
 * búsqueda escrita) y falla (código de salida ≠ 0) si |top_después − top_antes| > 4 px. Imprime los números.
 * Lo mismo al abrir «Mi mesa» y «Mi cuenta» (T-4.147), que además no dejan que el menú se mueva debajo, y cuya flecha y
 * campana reciben su toque con la página arriba y abajo del todo.
 * También mide los milisegundos por fotograma al desplazar la lista (p95) con 222 platillos.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { BARRA, abrirMiCuenta, abrirMiMesa, abrirNavegador } from './comun.mjs';

const frontend = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const salida = resolve(process.argv[2] ?? join(tmpdir(), 'posicion-comensal'));
mkdirSync(salida, { recursive: true });
const { createServer } = await import(pathToFileURL(join(frontend, 'node_modules', 'vite', 'dist', 'node', 'index.js')).href);

// Fuera de `frontend/src` y de lo que otros guiones copian (`construccion.mjs` copia todo `frontend/` menos `node_modules`
// y `dist`): con la página ahí, una copia a la vez fallaba con ENOENT al borrarse (T-4.137).
const carpetaDelGuion = join(frontend, 'node_modules', '.guiones', 'posicion');
const html = join(carpetaDelGuion, 'captura-posicion.html');
const tsx = join(carpetaDelGuion, 'captura-posicion.tsx');
const limpiar = () => {
  rmSync(carpetaDelGuion, { recursive: true, force: true });
};
process.on('SIGINT', () => {
  limpiar();
  process.exit(130);
});
const TOLERANCIA_PX = 4;
let servidor;
let navegador;
const fallos = [];
try {
  mkdirSync(carpetaDelGuion, { recursive: true });
  writeFileSync(html, '<!doctype html><html lang="es"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/><title>posición</title></head><body><div id="app"></div><script type="module" src="./captura-posicion.tsx"></script></body></html>');
  writeFileSync(
    tsx,
    `import '../../../src/compartido/tokens.css';
import '../../../src/compartido/base.css';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { SesionMesa } from '../../../src/comensal/SesionMesa';
import { CODIGO_SEMILLA, crearServicioEntradaSimulado } from '../../../src/mocks/servicioEntradaSimulado';
import { crearMenuGrande, crearServicioMenuSimulado } from '../../../src/mocks/servicioMenuComensalSimulado';
import { crearServicioPlatilloSimulado } from '../../../src/mocks/servicioPlatilloSimulado';
import { analiticaSimulada } from '../../../src/mocks/analiticaSimulada';
import { crearServicioOrdenSimulado } from '../../../src/mocks/servicioOrdenSimulado';
import { crearServicioCuentaSimulado } from '../../../src/mocks/servicioCuentaSimulado';

const n = Number(new URLSearchParams(location.search).get('n') ?? 132);
const menu = crearMenuGrande(n, Math.ceil(n / 4));
// Para medir alturas: el primer platillo con etiqueta, el segundo sin ella y el tercero agotado y con etiqueta.
const primeros = menu.categorias[0]!.platillos;
primeros[0]!.etiquetas = ['vegetariano'];
primeros[2]!.etiquetas = ['vegetariano'];
primeros[2]!.disponible = false;
history.replaceState(null, '', '/m/' + CODIGO_SEMILLA + '/menu');
const sesion = crearServicioEntradaSimulado();
const entrada = sesion.servicio;
const catalogo = Object.fromEntries(menu.categorias.flatMap((c) => c.platillos.map((p) => [p.id, { nombre: p.nombre, precio: Number(p.precio) }])));
const orden = crearServicioOrdenSimulado({ catalogo, alCambiar: (o) => sesion.fijarMiOrden(o) });
const cuenta = crearServicioCuentaSimulado({});
const menuSim = crearServicioMenuSimulado({ menu }).servicio;
const platillo = crearServicioPlatilloSimulado({ menu }).servicio;
const analitica = analiticaSimulada();
let filtros = { alergenos: [], etiquetas: [] };
const almacen = { leer: () => filtros, guardar: (f) => { filtros = f; } };
createRoot(document.getElementById('app')!).render(
  <BrowserRouter>
    <Routes>
      <Route path="/m/:codigo/*" element={<SesionMesa codigo={CODIGO_SEMILLA} servicio={entrada} servicioMenu={menuSim} servicioPlatillo={platillo} servicioOrden={orden.servicio} servicioCuenta={cuenta.servicio} analitica={analitica} almacenFiltros={almacen} />} />
    </Routes>
  </BrowserRouter>,
);
`,
  );
  servidor = await createServer({ root: frontend, server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
  await servidor.listen();
  const origen = `http://127.0.0.1:${servidor.httpServer.address().port}`;
  navegador = await abrirNavegador();
  const ctx = await navegador.newContext({ reducedMotion: 'reduce', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true });
  const pagina = await ctx.newPage();
  pagina.on('console', (m) => m.type() === 'error' && console.error('consola:', m.text()));
  await pagina.route('https://fotos.carta.example/**', (ruta) =>
    ruta.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="180"><rect width="240" height="180" fill="#c9a96b"/></svg>' }),
  );

  const tarjetas = () => pagina.locator('section[id^="categoria-"] [data-platillo]');
  const abrirMenu = async (n) => {
    await pagina.goto(`${origen}/node_modules/.guiones/posicion/captura-posicion.html?n=${n}`);
    await pagina.getByRole('searchbox', { name: 'Buscar en el menú' }).waitFor();
    await pagina.waitForTimeout(400);
  };
  /** Desplaza con la rueda, como una persona (las secciones se van pintando), hasta dejar la tarjeta a ~400 px. */
  const llevarTarjetaA400 = async (indice) => {
    for (let i = 0; i < 400; i += 1) {
      const top = await tarjetas().nth(indice).evaluate((el) => el.getBoundingClientRect().top);
      if (top > 300 && top < 500) return top;
      await pagina.mouse.move(195, 400);
      await pagina.mouse.wheel(0, top > 500 ? Math.min(top - 400, 900) : Math.max(top - 400, -900));
      await pagina.waitForTimeout(40);
    }
    throw new Error(`no se pudo dejar la tarjeta ${indice} a 400 px`);
  };
  const topDe = (indice) => tarjetas().nth(indice).evaluate((el) => el.getBoundingClientRect().top);
  const enfocadaEs = (nombre) => pagina.evaluate((n) => document.activeElement?.getAttribute('aria-label') === n, nombre);

  // T-4.149: una tarjeta mide lo mismo con «+», con «− 1 +» y con la orden confirmada, lleve etiqueta o no: si no, al
  // confirmar o al salir la ronda todo el menú se corre bajo el dedo.
  for (const [ancho, alto, letra] of [[390, 844, 100], [320, 568, 200], [390, 844, 200], [320, 568, 150], [412, 915, 200]]) {
    const caso = `alturas a ${ancho} px y letra al ${letra} %`;
    const alturas = async () => {
      await pagina.setViewportSize({ width: ancho, height: alto });
      await pagina.evaluate((v) => document.documentElement.style.setProperty('font-size', `${v}%`, 'important'), letra);
      const medidas = [];
      for (const i of [0, 1, 2]) {
        await tarjetas().nth(i).scrollIntoViewIfNeeded();
        await pagina.waitForTimeout(300);
        medidas.push(await tarjetas().nth(i).evaluate((e) => Math.round(e.getBoundingClientRect().height)));
      }
      await pagina.evaluate(() => document.documentElement.style.removeProperty('font-size'));
      await pagina.setViewportSize({ width: 390, height: 844 });
      return medidas.join(', ');
    };
    await abrirMenu(132);
    const mas = (i) => tarjetas().nth(i).getByRole('button', { name: /^Agregar / });
    await mas(0).waitFor();
    const conMas = await alturas();
    for (const i of [0, 1]) {
      await mas(i).scrollIntoViewIfNeeded();
      await mas(i).tap();
      await tarjetas().nth(i).getByRole('button', { name: /^Quitar uno de / }).waitFor();
    }
    const conNumero = await alturas();
    await (await abrirMiMesa(pagina)).getByRole('button', { name: /^Confirmar mi orden/ }).tap();
    await pagina.getByRole('button', { name: /^Deshacer confirmación/ }).waitFor();
    await pagina.getByRole('button', { name: 'Volver al menú' }).first().tap();
    await pagina.locator('main[data-pagina]').waitFor({ state: 'detached' });
    if ((await pagina.getByRole('button', { name: /^Agregar / }).count()) !== 0) fallos.push(`${caso}: con la orden confirmada sigue habiendo «+», así que no se probó`);
    const confirmada = await alturas();
    console.log(`${caso}: con «+» ${conMas} · con «− 1 +» ${conNumero} · confirmada ${confirmada}`);
    if (conNumero !== conMas) fallos.push(`${caso}: con «− 1 +» las tarjetas miden ${conNumero} y con «+» ${conMas}`);
    if (confirmada !== conMas) fallos.push(`${caso}: con la orden confirmada miden ${confirmada} y con «+» ${conMas}`);
  }

  const casos = [
    { n: 132, indices: [5, 45, 100] },
    { n: 222, indices: [5, 45, 100, 200] },
  ];
  const resultados = [];
  for (const { n, indices } of casos) {
    for (const indice of indices) {
      for (const como of ['pantalla', 'navegador', 'busqueda']) {
        await abrirMenu(n);
        let nombre;
        if (como === 'busqueda') {
          // Con una búsqueda activa la lista es más corta: la tarjeta 3 de «Platillo 1» (≈ 10 coincidencias).
          await pagina.getByRole('searchbox', { name: 'Buscar en el menú' }).fill('Platillo 1');
          await pagina.waitForTimeout(300);
        }
        const total = await tarjetas().count();
        const i = como === 'busqueda' ? Math.min(indice, Math.floor(total / 3)) : indice;
        const antes = await llevarTarjetaA400(i);
        nombre = await tarjetas().nth(i).locator('button[data-cubre]').getAttribute('aria-label');
        await tarjetas().nth(i).tap();
        await pagina.getByRole('heading', { level: 1, name: nombre.replace(/^Ver /, '') }).waitFor();
        await pagina.waitForTimeout(300);
        if (n === 132 && indice === 45 && como === 'pantalla') {
          await pagina.screenshot({ path: join(salida, 'detalle-sobre-el-menu.png') }); // la capa tapa al menú sin moverlo
          const ocultoBajoLaCapa = await pagina.evaluate(() => {
            const tapado = document.querySelector('[inert]');
            return { inert: tapado !== null, scrollY: window.scrollY };
          });
          if (!ocultoBajoLaCapa.inert) fallos.push('el menú bajo el detalle no está inert');
        }
        if (como === 'navegador') await pagina.goBack();
        else await pagina.getByRole('button', { name: 'Volver al menú' }).tap();
        await pagina.getByRole('searchbox', { name: 'Buscar en el menú' }).waitFor();
        await pagina.waitForTimeout(1000);
        const despues = await topDe(i);
        const desvio = Math.round((despues - antes) * 10) / 10;
        const enfocada = await enfocadaEs(nombre);
        resultados.push(`${n} platillos · tarjeta ${i} · ${como}: antes ${Math.round(antes)} px, después ${Math.round(despues)} px, desvío ${desvio} px, foco ${enfocada ? 'sí' : 'NO'}`);
        if (Math.abs(desvio) > TOLERANCIA_PX) fallos.push(`${n} platillos, tarjeta ${i}, ${como}: la tarjeta quedó a ${Math.round(despues)} px en vez de ${Math.round(antes)} px (desvío ${desvio} px)`);
        if (!enfocada) fallos.push(`${n} platillos, tarjeta ${i}, ${como}: el foco no volvió a la tarjeta`);
      }
    }
  }

  // «Mi mesa» y «Mi cuenta», encima del menú a media lista. En un teléfono bajo, para que la página tenga qué desplazar.
  await pagina.setViewportSize({ width: 390, height: 560 });
  for (const cual of ['Mi mesa', 'Mi cuenta']) {
    for (const como of ['flecha', 'navegador']) {
      const caso = `${cual} · ${como}`;
      await abrirMenu(132);
      const antes = await llevarTarjetaA400(45);
      const pagina1 = await abrirMiMesa(pagina);
      const encima = cual === 'Mi mesa' ? pagina1 : await abrirMiCuenta(pagina);
      if (!(await pagina.evaluate(() => document.querySelector('[inert]') !== null))) fallos.push(`${caso}: el menú de debajo no está inert`);
      const menuEn = () => pagina.evaluate(() => Math.round(document.querySelector('section[id^="categoria-"]').getBoundingClientRect().top));
      const enEl = await menuEn();
      const reciben = async (donde) => {
        const tapados = await encima.evaluate((e) =>
          [...e.querySelectorAll('button[data-salida]')]
            .filter((b) => {
              const c = b.getBoundingClientRect();
              return !b.contains(document.elementFromPoint(c.x + c.width / 2, c.y + c.height / 2));
            })
            .map((b) => b.getAttribute('aria-label')),
        );
        const cuantos = await encima.locator('button[data-salida]').count();
        if (cuantos !== 2) fallos.push(`${caso}, ${donde}: ${cuantos} botones en el encabezado, y son la flecha y la campana`);
        for (const t of tapados) fallos.push(`${caso}, ${donde}: algo tapa «${t}»`);
      };
      const desliza = () => encima.evaluate((e) => e.querySelector('header + div').scrollTop);
      await reciben('arriba del todo');
      await pagina.mouse.move(195, 300);
      for (let i = 0; i < 12; i += 1) {
        await pagina.mouse.wheel(0, 300); // más de lo que mide la página: lo que sobra no pasa al menú
        await pagina.waitForTimeout(40);
      }
      const bajo = await desliza();
      if (bajo === 0) fallos.push(`${caso}: la página no se deslizó, así que no se probó nada`);
      await reciben('abajo del todo');
      if ((await menuEn()) !== enEl) fallos.push(`${caso}: el menú se movió debajo de la página`);
      for (let paso = cual === 'Mi mesa' ? 1 : 2; paso > 0; paso -= 1) {
        if (como === 'navegador') await pagina.goBack();
        else await pagina.locator('main[data-pagina]').getByRole('button', { name: paso === 2 ? 'Volver a mi mesa' : 'Volver al menú' }).tap();
        await pagina.waitForTimeout(700);
      }
      await pagina.locator('main[data-pagina]').waitFor({ state: 'detached' });
      await pagina.waitForTimeout(1000);
      const desvio = Math.round(((await topDe(45)) - antes) * 10) / 10;
      const foco = await pagina.evaluate((forma) => new RegExp(forma).test(document.activeElement?.textContent ?? ''), BARRA.source);
      resultados.push(`132 platillos · ${caso}: la página bajó ${Math.round(bajo)} px, desvío del menú ${desvio} px, foco ${foco ? 'en la barra' : 'NO en la barra'}`);
      if (Math.abs(desvio) > TOLERANCIA_PX) fallos.push(`${caso}: el menú volvió ${desvio} px movido`);
      if (!foco) fallos.push(`${caso}: el foco no volvió a la barra`);
    }
  }
  await pagina.setViewportSize({ width: 390, height: 844 });
  console.log(resultados.join('\n'));

  // Fluidez del desplazamiento con 222 platillos: milisegundos por fotograma (p95).
  await abrirMenu(222);
  const cdp = await ctx.newCDPSession(pagina);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 }); // un teléfono de gama media
  const ms = await pagina.evaluate(async () => {
    const tiempos = [];
    let previo = performance.now();
    let pasos = 0;
    await new Promise((listo) => {
      const paso = (t) => {
        tiempos.push(t - previo);
        previo = t;
        window.scrollBy(0, 60);
        pasos += 1;
        if (pasos < 240) requestAnimationFrame(paso);
        else listo(null);
      };
      requestAnimationFrame(paso);
    });
    tiempos.sort((a, b) => a - b);
    return { p50: tiempos[Math.floor(tiempos.length * 0.5)], p95: tiempos[Math.floor(tiempos.length * 0.95)] };
  });
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  console.log(`desplazamiento con 222 platillos y la CPU ×4: p50 ${ms.p50.toFixed(1)} ms, p95 ${ms.p95.toFixed(1)} ms por fotograma`);

  if (fallos.length > 0) {
    console.error('Posición al volver: FALLA\n - ' + fallos.join('\n - '));
    process.exitCode = 1;
  } else {
    console.log(`Posición al volver: ok (desvío ≤ ${TOLERANCIA_PX} px en todos los casos)`);
  }
} finally {
  await navegador?.close();
  await servidor?.close();
  limpiar();
}
