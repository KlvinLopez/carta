#!/usr/bin/env node
/**
 * El movimiento del prototipo (T-4.11): graba a 390 px cada microinteracción del catálogo de
 * /diseno-visual §Movimiento contra los servicios simulados y **comprueba**, con código de salida ≠ 0 si falla:
 *
 *   1. la animación existe y corre (`document.getAnimations()` la ve por su nombre);
 *   2. sólo anima `transform`, `opacity` y (palomita) `stroke-dashoffset`, `visibility` o el brillo de fondo del esqueleto
 *      (regla 19), y ninguna animación finita pasa de 300 ms (regla 15; el confeti y la hoja son las excepciones);
 *   3. con la CPU cuatro veces más lenta no aparece ninguna tarea larga (> 50 ms, `PerformanceObserver('longtask')`)
 *      mientras corre una animación;
 *   4. con `prefers-reduced-motion: reduce` no se monta el confeti, el error del PIN se lee sin la sacudida y ninguna
 *      animación dura más de 1 ms (regla 21);
 *   5. ningún bucle infinito vive en un control que se toca (regla 22).
 *
 *   node frontend/scripts/capturas-movimiento.mjs [carpeta-de-salida]
 *
 * Deja en la carpeta (por omisión, la temporal del sistema; nunca dentro del repositorio): un video por contexto
 * (`video-*.webm`, 390×844) y, por microinteracción, cuadros PNG tomados cada ~50 ms (`<nombre>-NN.png`). Como las otras
 * capturas: levanta Vite con una página temporal (`captura-movimiento.html` + `captura-movimiento.tsx`, que se
 * borran al terminar) y usa Playwright; no es parte de la CI. Este guion es el único que abre el navegador con
 * movimiento: los demás usan `reducedMotion: 'reduce'` (regla 22).
 */
import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { abrirCampana, abrirMiMesa, abrirNavegador, CONFIRMAR, volverAlMenu, BARRA } from './comun.mjs';

const frontend = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const salida = resolve(process.argv[2] ?? join(tmpdir(), 'capturas-movimiento'));
mkdirSync(salida, { recursive: true });
const { createServer } = await import(pathToFileURL(join(frontend, 'node_modules', 'vite', 'dist', 'node', 'index.js')).href);

// Fuera de `frontend/src` y de lo que otros guiones copian (`construccion.mjs` copia todo `frontend/` menos `node_modules`
// y `dist`): con la página ahí, una copia a la vez fallaba con ENOENT al borrarse (T-4.137).
const carpetaDelGuion = join(frontend, 'node_modules', '.guiones', 'movimiento');
const html = join(carpetaDelGuion, 'captura-movimiento.html');
const tsx = join(carpetaDelGuion, 'captura-movimiento.tsx');
const limpiar = () => {
  rmSync(carpetaDelGuion, { recursive: true, force: true });
};
process.on('SIGINT', () => {
  limpiar();
  process.exit(130);
});

/** Propiedades que una animación puede mover (regla 19; `brillo` es el esqueleto, que sólo pinta). */
const PROPIEDADES_OK = new Set(['transform', 'opacity', 'offset', 'easing', 'composite', 'visibility', 'strokeDashoffset', 'backgroundPosition', 'computedOffset']);
/** Hasta cuándo puede durar una animación finita (regla 15): 300 ms; la hoja (320) y el confeti (1.7 s) son las excepciones. */
const EXCEPCIONES_DURACION = /sube|aparece|cae|abrir|agregado-sale/;

const fallos = [];
const falla = (m) => {
  fallos.push(m);
  console.error('✗', m);
};
const bien = (m) => console.log('✓', m);

let servidor;
let navegador;
try {
  mkdirSync(carpetaDelGuion, { recursive: true });
  writeFileSync(
    html,
    '<!doctype html><html lang="es"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/><title>captura</title></head><body><div id="app"></div><script type="module" src="./captura-movimiento.tsx"></script></body></html>',
  );
  writeFileSync(
    tsx,
    `import '../../../src/compartido/tokens.css';
import '../../../src/compartido/base.css';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { SesionMesa } from '../../../src/comensal/SesionMesa';
import { AppPersonal } from '../../../src/personal/Area';
import { anotarEntrada } from '../../../src/personal/entradaEnEsteTelefono';
import { CODIGO_SEMILLA, crearServicioEntradaSimulado } from '../../../src/mocks/servicioEntradaSimulado';
import { crearServicioMenuSimulado } from '../../../src/mocks/servicioMenuComensalSimulado';
import { crearServicioPlatilloSimulado } from '../../../src/mocks/servicioPlatilloSimulado';
import { analiticaSimulada } from '../../../src/mocks/analiticaSimulada';
import { crearServicioOrdenSimulado } from '../../../src/mocks/servicioOrdenSimulado';
import { crearServicioCuentaSimulado } from '../../../src/mocks/servicioCuentaSimulado';
import { crearServicioOpSimulado } from '../../../src/mocks/servicioOpSimulado';

const p = new URLSearchParams(location.search).get('p');
const analitica = analiticaSimulada();
const sinSonido = { sonar: () => undefined, soltar: () => undefined };

// Tareas largas (> 50 ms) con su instante: el guion las compara con las animaciones que corren.
window.__largas = [];
new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__largas.push({ inicio: e.startTime, fin: e.startTime + e.duration }))).observe({ entryTypes: ['longtask'] });
// Todo lo que se animó, con las propiedades de sus cuadros clave y su duración.
window.__animaciones = new Map();
const mirar = () => {
  for (const a of document.getAnimations()) {
    const nombre = a.animationName ?? a.transitionProperty ?? 'otra';
    const t = a.effect?.getTiming();
    const props = new Set();
    for (const k of a.effect?.getKeyframes?.() ?? []) for (const x of Object.keys(k)) props.add(x);
    const previo = window.__animaciones.get(nombre);
    window.__animaciones.set(nombre, { nombre, duracion: t?.duration ?? 0, iteraciones: t?.iterations ?? 1, props: [...new Set([...(previo?.props ?? []), ...props])], clase: (a.effect?.target?.className ?? '').toString(), etiqueta: a.effect?.target?.tagName ?? '', desde: previo?.desde ?? performance.now(), enControl: !!a.effect?.target?.matches?.('button:not(:disabled), [role="button"], a[href], input') });
  }
};
setInterval(mirar, 16);

if (p === 'personal' || p === 'personal-pin') {
  const op = crearServicioOpSimulado({ linea: { modo: 'normal' }, autenticado: p === 'personal' });
  window.__op = op;
  // Con sesión, el piso se abre sin pasar por los nombres (T-4.69).
  if (p === 'personal') anotarEntrada('la-ceiba');
  createRoot(document.getElementById('app')!).render(
    <MemoryRouter initialEntries={['/staff/la-ceiba']}>
      <Routes>
        <Route path="/staff/:slug/*" element={<AppPersonal servicio={op.servicio} alerta={sinSonido} />} />
      </Routes>
    </MemoryRouter>,
  );
} else {
  const entrada = crearServicioEntradaSimulado({ linea: { modo: 'normal' }, ocupados: 1 });
  // Como el servidor: con mi orden confirmada quedo «listo», y mi círculo lleva la palomita.
  const orden = crearServicioOrdenSimulado({
    alCambiar: (o) => {
      entrada.fijarMiOrden(o);
      const yo = entrada.miembros().at(-1);
      if (o && yo) entrada.fijarMiembro(yo.id, { estado: o.estado === 'confirmada' ? 'listo' : 'armando' });
    },
  });
  const cuenta = crearServicioCuentaSimulado({ alCambiar: (c) => entrada.fijarFase(c.estado === 'pagada' ? 'pagada' : c.estado === 'cuenta_cerrada' ? 'cuenta_cerrada' : 'armando') });
  window.__sim = { entrada, orden, cuenta };
  createRoot(document.getElementById('app')!).render(
    <MemoryRouter initialEntries={['/m/' + CODIGO_SEMILLA + '/menu']}>
      <Routes>
        <Route path="/m/:codigo/*" element={<SesionMesa codigo={CODIGO_SEMILLA} servicio={entrada.servicio} servicioMenu={crearServicioMenuSimulado().servicio} servicioPlatillo={crearServicioPlatilloSimulado().servicio} servicioOrden={orden.servicio} servicioCuenta={cuenta.servicio} analitica={analitica} />} />
      </Routes>
    </MemoryRouter>,
  );
}
`,
  );
  servidor = await createServer({ root: frontend, server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
  await servidor.listen();
  const origen = `http://127.0.0.1:${servidor.httpServer.address().port}`;
  navegador = await abrirNavegador();

  /** Un contexto de 390×844 (con o sin movimiento), con video y la CPU a 1/4 (el teléfono de gama media del brief). */
  async function abrir(reducido) {
    const ctx = await navegador.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 1,
      hasTouch: true,
      reducedMotion: reducido ? 'reduce' : 'no-preference',
      recordVideo: { dir: join(salida, reducido ? 'video-reducido' : 'video'), size: { width: 390, height: 844 } },
    });
    const pagina = await ctx.newPage();
    pagina.on('pageerror', (e) => console.error('error de página:', e.message));
    pagina.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && console.error('consola:', m.text()));
    await pagina.route('https://fotos.carta.example/**', (r) => r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="180"><rect width="240" height="180" fill="#c9a77a"/><circle cx="120" cy="90" r="46" fill="#f3e3c4"/></svg>' }));
    const cdp = await ctx.newCDPSession(pagina);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    return { ctx, pagina };
  }

  /**
   * Corre `accion` mientras toma cuadros cada ~50 ms (hasta `cuadros`) y espera a que se vea una animación cuyo nombre
   * case con `nombre`. Si hay una tarea larga que se traslape con alguna animación de la ventana, falla.
   */
  async function correr(pagina, id, accion, { animacion, cuadros = 8, infinita = false, reducido = false, esperaMs = 1500 }) {
    const inicio = await pagina.evaluate(() => performance.now());
    let tomando = true;
    const nombresCuadros = [];
    const bucle = (async () => {
      for (let i = 0; i < cuadros && tomando; i += 1) {
        const archivo = join(salida, `${reducido ? 'reducido-' : ''}${id}-${String(i).padStart(2, '0')}.png`);
        await pagina.screenshot({ path: archivo, animations: 'allow', caret: 'initial' }).catch(() => undefined);
        nombresCuadros.push(archivo);
        await pagina.waitForTimeout(50);
      }
    })();
    await accion();
    const visto = await pagina
      .waitForFunction((n) => [...window.__animaciones.keys()].some((k) => new RegExp(n).test(k)), animacion.source, { timeout: esperaMs })
      .then(() => true, () => false);
    // Lo finito termina solo; un bucle se corta dejando de mirar (se juzga por su ventana).
    if (!infinita) await pagina.waitForFunction(() => document.getAnimations().every((a) => a.effect?.getTiming().iterations === Infinity || a.playState === 'finished'), null, { timeout: 4000 }).catch(() => undefined);
    else await pagina.waitForTimeout(400);
    tomando = false;
    await bucle;
    const fin = await pagina.evaluate(() => performance.now());
    const info = await pagina.evaluate((n) => [...window.__animaciones.values()].filter((x) => new RegExp(n).test(x.nombre)), animacion.source);
    // Sólo cuentan las tareas largas que se traslapan con la animación ya en marcha: el trabajo que la dispara (montar la
    // pantalla, cargar un módulo en el servidor de desarrollo) no es del movimiento.
    // …y hasta que la animación termina (un bucle, hasta el final de la ventana).
    const hasta = info.length && info.every((x) => Number.isFinite(x.iteraciones)) ? Math.min(fin, Math.max(...info.map((x) => x.desde + x.duracion)) + 50) : fin;
    const desde = info.length ? Math.min(...info.map((x) => x.desde)) : inicio;
    const largas = await pagina.evaluate(([a, b]) => window.__largas.filter((t) => t.fin >= a && t.inicio <= b).map((t) => `${Math.round(t.fin - t.inicio)} (a los ${Math.round(t.inicio - a)})`), [Math.max(desde, inicio), hasta]);
    return { visto, info, largas };
  }

  // ───────────────────────── Comensal, con movimiento ─────────────────────────
  {
    const { ctx, pagina } = await abrir(false);
    await pagina.goto(`${origen}/node_modules/.guiones/movimiento/captura-movimiento.html?p=comensal`);
    await pagina.getByRole('button', { name: BARRA }).waitFor();
    await pagina.waitForTimeout(1200);

    const revisar = (id, r, { bucleEnControl = false } = {}) => {
      if (!r.visto) return falla(`${id}: no apareció la animación esperada`);
      for (const x of r.info) {
        const malas = x.props.filter((q) => !PROPIEDADES_OK.has(q));
        if (malas.length) falla(`${id}: «${x.nombre}» anima ${malas.join(', ')} (regla 19)`);
        if (Number.isFinite(x.iteraciones) && x.duracion > 300 && !EXCEPCIONES_DURACION.test(x.nombre)) falla(`${id}: «${x.nombre}» dura ${x.duracion} ms (regla 15)`);
        if (!Number.isFinite(x.iteraciones) && x.enControl && !bucleEnControl) falla(`${id}: «${x.nombre}» es un bucle infinito dentro de un control (regla 22)`);
      }
      if (r.largas.length) falla(`${id}: tareas largas con la CPU a 1/4 mientras corre la animación: ${r.largas.join(', ')} ms tras empezar`);
      if (r.visto && !r.largas.length && !fallos.some((f) => f.startsWith(`${id}:`))) bien(`${id}: ${r.info.map((x) => `${x.nombre} ${Math.round(x.duracion)} ms`).join(', ')}`);
    };

    // 1. Toque que se hunde: `:active` con escala 0.96 (regla 16). Se mide el transform calculado con el botón pulsado.
    const filtros = pagina.getByRole('button', { name: 'Filtros' });
    const caja = await filtros.boundingBox();
    await pagina.mouse.move(caja.x + caja.width / 2, caja.y + caja.height / 2);
    await pagina.mouse.down();
    await pagina.waitForTimeout(300);
    const hundido = await filtros.evaluate((e) => getComputedStyle(e).transform);
    await pagina.mouse.up();
    if (hundido === 'none' || !/matrix\(0\.9[5-7]/.test(hundido)) falla(`toque: el botón pulsado no se hunde a 0.96 (${hundido})`);
    else bien('toque: el botón pulsado se hunde a 0.96');
    await pagina.getByRole('dialog').waitFor({ state: 'detached', timeout: 800 }).catch(() => undefined);
    await pagina.keyboard.press('Escape');
    await pagina.waitForTimeout(500);

    // 2. Aviso «Agregado a tu orden» (entra con resorte, sale en 150 ms) y número que rebota en la barra.
    await pagina.getByRole('button', { name: 'Ver Guacamole de la casa' }).first().click();
    await pagina.getByRole('button', { name: /^Agregar · / }).waitFor();
    revisar('aviso-agregado', await correr(pagina, 'aviso-agregado', () => pagina.getByRole('button', { name: /^Agregar · / }).click(), { animacion: /agregado-entra/ }));
    await pagina.waitForFunction(() => [...window.__animaciones.keys()].some((k) => /agregado-sale/.test(k)), null, { timeout: 4000 }).then(() => bien('aviso-agregado: sale en 150 ms (agregado-sale)'), () => falla('aviso-agregado: no salió solo'));
    await pagina.getByRole('button', { name: 'Volver' }).first().click();
    await pagina.getByRole('button', { name: BARRA }).waitFor();
    await pagina.evaluate(() => window.__animaciones.clear());
    revisar('numero-rebota', await correr(pagina, 'numero-rebota', async () => {
      await pagina.getByRole('button', { name: 'Ver Guacamole de la casa' }).first().click();
      await pagina.getByRole('button', { name: /^Agregar · / }).click();
      await pagina.getByRole('button', { name: 'Volver' }).first().click();
    }, { animacion: /rebota/, cuadros: 6 }));

    // 3. Confirmar: el mismo botón cambia de rótulo y aparece la palomita.
    await abrirMiMesa(pagina);
    await pagina.evaluate(() => window.__animaciones.clear());
    revisar('rotulo-y-palomita', await correr(pagina, 'rotulo-y-palomita', () => pagina.getByRole('button', { name: CONFIRMAR }).click(), { animacion: /entra|traza/ }));
    // La palomita va en mi círculo (T-4.148) y llega con la lectura de la mesa, después del rótulo.
    await pagina.waitForFunction(() => [...window.__animaciones.keys()].some((k) => /traza/.test(k)), null, { timeout: 4000 }).catch(() => undefined);
    const trazo = await pagina.evaluate(() => window.__animaciones.has('traza') || [...window.__animaciones.keys()].some((k) => /traza/.test(k)));
    if (!trazo) falla('palomita: no se dibujó el trazo');
    const rotulo = await pagina.evaluate(() => [...window.__animaciones.keys()].some((k) => /entra$/.test(k) || /_entra_/.test(k)));
    if (!rotulo) falla('rótulo: «Confirmar mi orden» → «Cambiar orden» no animó');

    // 4. Llamar al mesero, desde la campana: el anillo late junto al texto de la espera (no sobre el botón).
    await abrirCampana(pagina);
    await pagina.waitForTimeout(700);
    await pagina.evaluate(() => window.__animaciones.clear());
    revisar('anillo', await correr(pagina, 'anillo', () => pagina.getByRole('button', { name: 'Llamar al mesero' }).click(), { animacion: /anillo/, infinita: true, cuadros: 6 }));

    await pagina.keyboard.press('Escape');
    await pagina.getByRole('dialog').waitFor({ state: 'detached' });
    // 5. «N de M listos» (rebota): otro comensal confirma. Antes de que salga la ronda: después no se enseña (AC-11.6).
    await pagina.evaluate(() => window.__animaciones.clear());
    revisar('listos', await correr(pagina, 'listos', () => pagina.evaluate(() => {
      const m = window.__sim.entrada.sentarOtro();
      window.__sim.entrada.fijarMiembro(m.id, { estado: 'listo', items: [] });
    }), { animacion: /rebota/, cuadros: 6 }));

    // 6. Rondas: en la cocina (brillo indeterminado) y servida (rebota y confeti).
    const fila = (estado) => ({ id: '00000000-0000-4000-8000-0000000c0001', secuencia: 1, estado, creada_en: '2026-11-30T20:15:00Z' });
    // La orden sale, como en el servidor: mi orden deja de estar viva. Recién salida se enseña el aviso (T-4.152).
    await pagina.evaluate((f) => {
      window.__sim.orden.cerrarRonda();
      window.__sim.entrada.fijarComandas([f]);
    }, fila('abierta'));
    await pagina.waitForTimeout(800);
    await pagina.getByRole('button', { name: 'Ver cómo va mi orden' }).click();
    await pagina.waitForTimeout(800);
    await pagina.evaluate(() => window.__animaciones.clear());
    revisar('en-preparacion', await correr(pagina, 'en-preparacion', () => pagina.evaluate((f) => window.__sim.entrada.fijarComandas([f]), fila('atendida')), { animacion: /cocina/, infinita: true, cuadros: 6 }));
    await pagina.evaluate(() => window.__animaciones.clear());
    revisar('confeti', await correr(pagina, 'confeti', () => pagina.evaluate((f) => window.__sim.entrada.fijarComandas([f]), fila('servida')), { animacion: /cae/, cuadros: 14, esperaMs: 3500 }));
    const piezas = await pagina.evaluate(() => document.querySelectorAll('[data-testid="confeti"] > span').length);
    if (piezas > 34) falla(`confeti: ${piezas} piezas (máximo 34)`);
    await pagina.waitForTimeout(2200);
    if ((await pagina.getByTestId('confeti').count()) !== 0) falla('confeti: sigue montado pasados 1.9 s');
    else bien(`confeti: ${piezas} piezas y se desmonta solo`);
    // Un confeti nunca tapa un control: el contenedor no recibe toques.
    const eventos = await pagina.evaluate(() => getComputedStyle(document.body).pointerEvents);
    if (eventos === 'none') falla('el body quedó sin toques');

    // 7. «validó tu pago»: palomita y confeti, una vez.
    await volverAlMenu(pagina);
    await pagina.evaluate(async () => {
      await window.__sim.cuenta.servicio.cerrar(7200, null);
    });
    await pagina.getByRole('button', { name: /cuenta/i }).first().click().catch(() => undefined);
    await pagina.waitForTimeout(800);
    await pagina.evaluate(() => window.__animaciones.clear());
    revisar('pago-validado', await correr(pagina, 'pago-validado', () => pagina.evaluate(() => window.__sim.cuenta.validarPago('Tú')), { animacion: /traza|cae/, cuadros: 10, esperaMs: 3500 }));

    await ctx.close();
  }

  // ───────────────────────── Personal, con movimiento ─────────────────────────
  {
    const { ctx, pagina } = await abrir(false);
    await pagina.goto(`${origen}/node_modules/.guiones/movimiento/captura-movimiento.html?p=personal-pin`);
    await pagina.getByRole('button', { name: /^Entrar como/ }).first().click();
    for (const d of '9999') await pagina.getByRole('button', { name: d, exact: true }).click();
    await pagina.evaluate(() => window.__animaciones.clear());
    const r = await correr(pagina, 'sacudida-pin', () => pagina.getByRole('button', { name: 'Entrar', exact: true }).click(), { animacion: /sacude/ });
    if (!r.visto) falla('sacudida-pin: no apareció la sacudida');
    else {
      const x = r.info[0];
      if (x.duracion > 300) falla(`sacudida-pin: dura ${x.duracion} ms`);
      if (r.largas.length) falla(`sacudida-pin: tareas largas ${r.largas.join(', ')} ms`);
      if (!(await pagina.getByRole('alert').textContent())?.includes('PIN incorrecto')) falla('sacudida-pin: el error no se dice con texto');
      else bien(`sacudida-pin: ${Math.round(x.duracion)} ms y el texto «PIN incorrecto» a la vista`);
    }
    await ctx.close();
  }
  {
    const { ctx, pagina } = await abrir(false);
    await pagina.goto(`${origen}/node_modules/.guiones/movimiento/captura-movimiento.html?p=personal`);
    await pagina.getByRole('heading', { name: 'Mesas' }).waitFor();
    await pagina.waitForTimeout(800);
    // Alerta de mesa: llega una comanda en la mesa 2 y su punto lleva la onda; la tarjeta que se toca no se anima.
    await pagina.evaluate(() => window.__animaciones.clear());
    const r = await correr(pagina, 'alerta-mesa', () => pagina.evaluate(() => window.__op.crearComanda(2)), { animacion: /onda/, infinita: true, cuadros: 6, esperaMs: 6000 });
    if (!r.visto) falla('alerta-mesa: no apareció la onda');
    else {
      const x = r.info[0];
      if (x.enControl) falla('alerta-mesa: la onda vive dentro de un control');
      const tarjetaAnimada = await pagina.evaluate(() => [...document.querySelectorAll('[data-resaltada="true"]')].some((e) => e.getAnimations().some((a) => a.effect?.getTiming().iterations === Infinity)));
      if (tarjetaAnimada) falla('alerta-mesa: la tarjeta de la mesa tiene un bucle (regla 22)');
      else bien('alerta-mesa: onda en el punto y ningún bucle en la tarjeta que se toca');
    }
    // Cambio de rótulo del personal: «Atender» → «Servida», sin esperar al canal.
    await pagina.getByRole('button', { name: /^Mesa 2,/ }).click();
    await pagina.getByRole('heading', { name: 'Mesa 2' }).waitFor();
    await pagina.evaluate(() => window.__animaciones.clear());
    const atender = pagina.getByRole('button', { name: 'Atender', exact: true }).first();
    await atender.waitFor();
    const r2 = await correr(pagina, 'rotulo-personal', () => atender.click(), { animacion: /entra/ });
    if (!r2.visto) falla('rotulo-personal: «Atender» → «Servida» no animó');
    else if (r2.largas.length) falla(`rotulo-personal: tareas largas ${r2.largas.join(', ')} ms`);
    else bien(`rotulo-personal: ${Math.round(r2.info[0].duracion)} ms`);
    await ctx.close();
  }

  // ───────────────────── Con movimiento reducido (regla 21) ─────────────────────
  {
    const { ctx, pagina } = await abrir(true);
    await pagina.goto(`${origen}/node_modules/.guiones/movimiento/captura-movimiento.html?p=comensal`);
    await pagina.getByRole('button', { name: BARRA }).waitFor();
    await pagina.waitForTimeout(600);
    const fila = (estado) => ({ id: '00000000-0000-4000-8000-0000000c0001', secuencia: 1, estado, creada_en: '2026-11-30T20:15:00Z' });
    await pagina.evaluate((f) => window.__sim.entrada.fijarComandas([f]), fila('atendida'));
    await pagina.waitForTimeout(400);
    await pagina.evaluate((f) => window.__sim.entrada.fijarComandas([f]), fila('servida'));
    await pagina.waitForTimeout(600);
    if ((await pagina.getByTestId('confeti').count()) !== 0) falla('reducido: se montó el confeti');
    else bien('reducido: no se monta el confeti');
    await abrirMiMesa(pagina);
    const largas = await pagina.evaluate(() => [...window.__animaciones.values()].filter((x) => Number.isFinite(x.iteraciones) && x.duracion > 1).map((x) => `${x.nombre} ${x.duracion} ms`));
    if (largas.length) falla(`reducido: animaciones de más de 1 ms: ${largas.join(', ')}`);
    else bien('reducido: ninguna animación finita pasa de 1 ms');
    await ctx.close();
  }
  {
    const { ctx, pagina } = await abrir(true);
    await pagina.goto(`${origen}/node_modules/.guiones/movimiento/captura-movimiento.html?p=personal-pin`);
    await pagina.getByRole('button', { name: /^Entrar como/ }).first().click();
    for (const d of '9999') await pagina.getByRole('button', { name: d, exact: true }).click();
    await pagina.getByRole('button', { name: 'Entrar', exact: true }).click();
    await pagina.getByRole('alert').waitFor();
    const texto = await pagina.getByRole('alert').textContent();
    const color = await pagina.getByRole('alert').evaluate((e) => getComputedStyle(e).color);
    const sacudida = await pagina.evaluate(() => [...document.getAnimations()].filter((a) => /sacude/.test(a.animationName ?? '') && a.effect.getTiming().duration > 1).length);
    if (!texto?.includes('PIN incorrecto') || color === 'rgb(26, 26, 26)') falla(`reducido: el error del PIN no se lee sin la sacudida (${texto}, ${color})`);
    else if (sacudida) falla('reducido: la sacudida sigue corriendo');
    else bien('reducido: el error del PIN se lee con texto y color, sin sacudida');
    await ctx.close();
  }

  // Los videos de Playwright se nombran al azar: quedan por carpeta, y se renombran para que se sepa de qué contexto son.
  for (const carpeta of ['video', 'video-reducido']) {
    try {
      readdirSync(join(salida, carpeta)).forEach((n, i) => renameSync(join(salida, carpeta, n), join(salida, `${carpeta}-${i + 1}.webm`)));
      rmSync(join(salida, carpeta), { recursive: true, force: true });
    } catch {
      /* sin videos */
    }
  }
  console.log(`\nCuadros y videos en ${salida}`);
} finally {
  await navegador?.close();
  await servidor?.close();
  limpiar();
}
if (fallos.length) {
  console.error(`\n${fallos.length} comprobación(es) fallaron.`);
  process.exit(1);
}
console.log('\nCapturas de movimiento en verde.');
