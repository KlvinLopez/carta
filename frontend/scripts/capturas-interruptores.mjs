#!/usr/bin/env node
/**
 * «Disponible» y «Activo» del panel con la red cortada a media petición (T-4.125): la lista de verdad (Vite) contra uvicorn con dos
 * workers y la semilla, a 390 y a 1280 px (el toque que iba a otro, a 360). Dice qué enseña la fila y qué quedó en la base, y sale con 1 si no es lo que debe.
 *
 *   npm --prefix frontend ci
 *   node frontend/scripts/capturas-interruptores.mjs [carpeta]     menos de un minuto y medio; con carpeta, deja las capturas
 *
 * Comprueba además que un aviso que sale o se va solo no hace caer el toque en otro platillo (`elementFromPoint` y un toque de verdad),
 * ni contesta otra pregunta de «Por revisar»; que un doble toque en «Dados de baja» reactiva uno solo;
 * que cabe a 320 px con la letra al 200 %, y que funciona lo que dice el mensaje de un alérgeno que ya quedó marcado. A mano, no en la CI.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { abrirNavegador, decir, esperar, prepararServidor, RAIZ } from './comun.mjs';

const frontend = join(RAIZ, 'frontend');
const carpeta = process.argv[2] ? resolve(process.argv[2]) : null;
if (carpeta) mkdirSync(carpeta, { recursive: true });
// Fuera de `frontend/src` y de lo que otros guiones copian (`construccion.mjs` copia todo `frontend/` menos `node_modules`
// y `dist`): con la página ahí, una copia a la vez fallaba con ENOENT al borrarse (T-4.137).
const carpetaDelGuion = join(frontend, 'node_modules', '.guiones', 'interruptores');
const html = join(carpetaDelGuion, 'guion-interruptores.html');
const tsx = join(carpetaDelGuion, 'guion-interruptores.tsx');
const borrarTemporales = () => rmSync(carpetaDelGuion, { recursive: true, force: true });
process.on('exit', borrarTemporales);

const fallos = [];
function comprobar(que, bien, detalle = '') {
  decir(`${bien ? '✓' : '✗'} ${que}${detalle ? ` — ${detalle}` : ''}`);
  if (!bien) fallos.push(que);
}

mkdirSync(carpetaDelGuion, { recursive: true });
writeFileSync(html, '<!doctype html><html lang="es"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/><title>guion</title></head><body><div id="app"></div><script type="module" src="./guion-interruptores.tsx"></script></body></html>');
writeFileSync(
  tsx,
  `import '../../../src/compartido/tokens.css';
import '../../../src/compartido/base.css';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import AreaOperador from '../../../src/admin/Area';
const token = (window as unknown as { __token: string }).__token;
const usuario = { correo: 'dueno@guion.local', nombre: 'Dueño' };
const nada = async () => {};
const proveedor = {
  suscribir: (al: (u: typeof usuario | null, t: string | null) => void) => { queueMicrotask(() => al(usuario, token)); return () => {}; },
  entrarConGoogle: nada, enviarEnlace: nada, esEnlace: async () => false, completarEnlace: nada,
  entrarOtraVezConGoogle: async () => token, completarEnlaceOtraVez: async () => token, renovar: async () => token, salir: nada,
};
createRoot(document.getElementById('app')!).render(
  <MemoryRouter initialEntries={['/admin/menu']}><Routes><Route path="/admin/*" element={<AreaOperador fabrica={async () => proveedor} />} /></Routes></MemoryRouter>,
);
`,
);

const SIGUE = 'por ahora sigue lo de antes';
const NO_SE_SABE = 'No sabemos si se guardó';
/** Qué pasa con la escritura y con la lectura que sigue. `cortada`: no llega; `perdida`: se guarda y su respuesta no vuelve; `callada`: igual, y nadie corta. */
const CASOS = [
  { nombre: 'se guardó y se perdió la respuesta', escritura: 'perdida', lectura: 'bien', queda: true, aviso: null },
  { nombre: 'nunca llegó', escritura: 'cortada', lectura: 'bien', queda: false, aviso: SIGUE },
  { nombre: 'se guardó, y tampoco se pudo leer', escritura: 'perdida', lectura: 'cortada', queda: false, aviso: NO_SE_SABE },
  { nombre: 'nadie contesta', escritura: 'callada', lectura: 'bien', queda: true, aviso: null, dura: 18_000 },
];

const servidor = await prepararServidor();
let vite;
let navegador;
try {
  const { createServer } = await import(pathToFileURL(join(frontend, 'node_modules', 'vite', 'dist', 'node', 'index.js')).href);
  vite = await createServer({ root: frontend, cacheDir: join(frontend, 'node_modules', '.vite-interruptores'), server: { port: 0, host: '127.0.0.1', proxy: { '/api': { target: `http://localhost:${servidor.puerto}` } } }, logLevel: 'error' });
  await vite.listen();
  const panel = `http://panel.localhost:${vite.httpServer.address().port}/node_modules/.guiones/interruptores/guion-interruptores.html`;
  navegador = await abrirNavegador();
  const deLaBase = (nombre) => JSON.parse(servidor.sql(`select json_build_object('disponible', disponible, 'activo', activo, 'alergenos', alergenos) from platillo where nombre = '${nombre}'`));
  const captura = async (p, nombre) => carpeta && p.screenshot({ path: join(carpeta, `${nombre}.png`) });

  /** La lista en una página nueva. `red`: qué hacer con lo que se pida desde que se pone; `null`, dejarlo pasar. */
  async function abrir({ ancho, alto = ancho < 600 ? 844 : 800, dedo = ancho < 600 }) {
    const contexto = await navegador.newContext({ locale: 'es-MX', reducedMotion: 'reduce', viewport: { width: ancho, height: alto }, hasTouch: dedo, deviceScaleFactor: carpeta ? 2 : 1 });
    contexto.setDefaultTimeout(30_000);
    await contexto.addInitScript((t) => void (window.__token = t), servidor.token);
    const p = await contexto.newPage();
    const red = { caso: null, peticiones: [] };
    await p.route('**/api/v1/admin/**', async (ruta) => {
      const pet = ruta.request();
      if (!red.caso) return ruta.continue();
      await red.caso.hasta;
      const como = pet.method() === 'GET' ? red.caso.lectura : red.caso.escritura;
      red.peticiones.push(pet.method());
      if (como === 'bien') return ruta.continue();
      if (como !== 'cortada') await servidor.admin(pet.method(), new URL(pet.url()).pathname.replace('/api/v1/admin', ''), pet.postDataJSON() ?? undefined);
      if (como !== 'callada') return ruta.abort('connectionreset');
    });
    await p.goto(panel);
    await p.locator('[data-fila]').first().waitFor();
    return { p, red, cerrar: () => contexto.close() };
  }
  const interruptor = (p, etiqueta, nombre) => p.getByRole('switch', { name: `${etiqueta}: ${nombre}`, exact: true });
  const nombres = servidor.sql(`select nombre from platillo where activo and disponible and restaurante_id = (select id from restaurante where slug = 'la-ceiba') order by nombre`).split('\n');
  const tomar = () => nombres.shift();

  /** Un toque con la red de `caso`: lo que enseña la fila con el tiempo, y lo que quedó. */
  async function unToque(ancho, etiqueta, caso, nombre) {
    const lineas = [];
    const { p, red, cerrar } = await abrir({ ancho });
    const campo = etiqueta.toLowerCase();
    red.caso = caso;
    const boton = interruptor(p, etiqueta, nombre);
    const inicio = Date.now();
    await boton.click();
    if (etiqueta === 'Activo') await p.getByRole('button', { name: 'Dar de baja' }).click();
    const seVe = () =>
      p.evaluate(([e, n]) => {
        const el = [...document.querySelectorAll('[role=switch]')].find((x) => x.getAttribute('aria-label') === `${e}: ${n}`);
        const aviso = [...document.querySelectorAll('[role=alert]')].map((x) => x.textContent).join(' | ');
        if (!el) return { estado: 'fuera de «Activos»', aviso, responde: true, camino: false, valor: false };
        return { estado: el.getAttribute('aria-checked') === 'true' ? 'encendido' : 'apagado', aviso, responde: !el.disabled, camino: el.getAttribute('aria-busy') === 'true', valor: el.getAttribute('aria-checked') === 'true' };
      }, [etiqueta, nombre]);
    let ultimo;
    let siempreResponde = true;
    let antes = '';
    while (Date.now() - inicio < (caso.dura ?? 3_000)) {
      ultimo = await seVe();
      siempreResponde &&= ultimo.responde;
      const linea = `${ultimo.estado}${ultimo.camino ? ' (guardando)' : ''}; aviso: ${ultimo.aviso || 'ninguno'}`;
      if (linea !== antes) lineas.push(`     ${((Date.now() - inicio) / 1000).toFixed(1)} s: ${linea}`);
      antes = linea;
      await esperar(50);
    }
    const base = deLaBase(nombre)[campo];
    await p.locator('[data-fila]', { has: boton }).first().scrollIntoViewIfNeeded({ timeout: 500 }).catch(() => undefined);
    await captura(p, `${ancho}-${campo}-${CASOS.indexOf(caso)}`);
    const bien = ultimo.valor === !caso.queda && !ultimo.camino && siempreResponde && (caso.aviso ? ultimo.aviso.includes(caso.aviso) : ultimo.aviso === '');
    comprobar(`${ancho} px, ${etiqueta}, ${caso.nombre}: ${caso.queda ? 'se ve lo que se tocó' : 'se ve lo de antes y lo dice'}`, bien, `en la base, ${base ? 'encendido' : 'apagado'}; ${red.peticiones.join(', ')}\n${lineas.join('\n')}`);
    await cerrar();
  }

  /** El dedo que iba al interruptor de otro platillo cuando salió, o se fue, el aviso de éste. */
  async function elToqueQueIbaAOtro(ancho) {
    const { p, red, cerrar } = await abrir({ ancho, alto: 1400 });
    // El primero de «Bebidas»: debajo tiene cuatro filas, casi todas del mismo alto.
    const nombre = await p.evaluate(() => {
      const listas = [...document.querySelectorAll('ul')].filter((u) => u.querySelectorAll(':scope > [data-fila]').length > 3);
      return listas.at(-1).querySelector('[role=switch]').getAttribute('aria-label').replace('Disponible: ', '');
    });
    await interruptor(p, 'Disponible', nombre).evaluate((el) => el.closest('[data-fila]').scrollIntoView({ block: 'start' }));
    await esperar(300);
    const puntos = () =>
      p.evaluate(() => [...document.querySelectorAll('[role=switch]')].flatMap((el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        // El centro y las orillas: el dedo no cae siempre en medio.
        return [0.5, 0.05, 0.95].map((parte) => ({ de: el.getAttribute('aria-label'), x: x + width / 2, y: y + height * parte }));
      }).filter(({ y }) => y > 0 && y < innerHeight));
    const enBase = () => servidor.sql(`select coalesce(string_agg(nombre, ', ' order by nombre), 'ninguno') from platillo where not disponible or not activo`);
    /** Espera a que cambie el aviso y toca donde estaba un interruptor que ahora es de otro platillo. */
    const tocarDonde = async (momento, provocar, hayAviso) => {
      const antes = await puntos();
      await provocar();
      await p.waitForFunction((hay) => (document.querySelector('[role=alert]') !== null) === hay, hayAviso, { polling: 'raf' });
      const cayo = await p.evaluate(
        (lista) =>
          lista
            .map(({ de, x, y }) => ({ de, x, y, ahora: document.elementFromPoint(x, y)?.closest('[role=switch]')?.getAttribute('aria-label') ?? null }))
            .filter(({ de, ahora }) => ahora && ahora !== de),
        antes,
      );
      const base = enBase();
      const uno = cayo[0];
      if (uno) await (ancho < 600 ? p.touchscreen.tap(uno.x, uno.y) : p.mouse.click(uno.x, uno.y));
      await esperar(400);
      comprobar(`${ancho} px, ${momento} el aviso: hay ocasión de tocar otro platillo`, cayo.length > 0, uno ? `donde estaba «${uno.de}» ahora está «${uno.ahora}»` : 'ninguno cambió de lugar por otro');
      comprobar(`${ancho} px, ${momento} el aviso: ese toque no cambia nada`, enBase() === base && (await p.getByRole('dialog').count()) === 0, `agotados: ${enBase()}`);
    };
    await tocarDonde('al salir', async () => {
      red.caso = CASOS[2];
      await interruptor(p, 'Disponible', nombre).click();
    }, true);
    await captura(p, `${ancho}-toque`);
    await esperar(700);
    red.caso = null;
    await tocarDonde('al irse', () => p.getByRole('button', { name: `Reintentar: ${nombre}` }).click(), false);
    await esperar(700);
    const [abajo] = (await puntos()).filter(({ de }) => de.startsWith('Disponible: ') && !de.endsWith(`: ${nombre}`));
    await (ancho < 600 ? p.touchscreen.tap(abajo.x, abajo.y) : p.mouse.click(abajo.x, abajo.y));
    await esperar(800);
    const otro = abajo.de.replace('Disponible: ', '');
    comprobar(`${ancho} px, control: pasados los 600 ms, el toque sí cambia el platillo`, deLaBase(otro).disponible === false, otro);
    await cerrar();
    regresar([nombre, otro]);
  }
  const regresar = (cuales) =>
    servidor.sql(`update platillo set disponible = true, no_disponible_desde = null, activo = true where nombre in (${cuales.map((n) => `'${n}'`).join(', ')})`);

  /** A 320 px con la letra al 200 %: el aviso no tapa nada, y todo se puede tocar. */
  async function conLetraGrande(nombre) {
    const { p, red, cerrar } = await abrir({ ancho: 320, alto: 568 });
    await p.evaluate(() => void (document.documentElement.style.fontSize = '200%'));
    red.caso = { escritura: 'cortada', lectura: 'cortada' };
    await interruptor(p, 'Disponible', nombre).click();
    await p.getByRole('alert').waitFor();
    const mal = await p.getByRole('alert').evaluate((aviso) => {
      const fila = aviso.closest('[data-fila]');
      const caja = (el) => el.getBoundingClientRect();
      const encima = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
      const ancho = document.documentElement.clientWidth;
      return [
        ...[...fila.querySelectorAll('[role=switch]')].filter((el) => encima(caja(el), caja(aviso))).map((el) => `tapa ${el.getAttribute('aria-label')}`),
        ...[...fila.querySelectorAll('*')].filter((el) => caja(el).width > 1 && (caja(el).right > ancho + 0.5 || caja(el).left < -0.5)).map((el) => `se sale ${el.tagName}`),
        ...[...aviso.querySelectorAll('button')].filter((el) => caja(el).height < 43.5 || el.scrollWidth > el.clientWidth + 1).map((el) => `no cabe ${el.textContent}`),
        ...(document.documentElement.scrollWidth > ancho ? ['la página se desplaza a lo ancho'] : []),
      ];
    });
    comprobar('320 px con la letra al 200 %: el aviso cabe y no tapa los interruptores', mal.length === 0, mal.join(' | '));
    await p.getByRole('alert').scrollIntoViewIfNeeded();
    await captura(p, '320-letra-200');
    await cerrar();
  }

  /** «Marcar» sin respuesta, que sí quedó, y después «No lo lleva»: lo que dice el mensaje, al pie de la letra. */
  async function loQueDiceElMensaje() {
    const { p, red, cerrar } = await abrir({ ancho: 390 });
    const lista = p.getByRole('list', { name: 'Platillos por revisar' });
    const marcar = lista.getByRole('button', { name: /^Marcar / }).first();
    const [, alergeno, nombre] = /^Marcar (.+): (.+)$/.exec(await marcar.getAttribute('aria-label'));
    red.caso = { escritura: 'perdida', lectura: 'bien' };
    await marcar.click();
    await lista.getByRole('alert').waitFor();
    red.caso = null;
    await esperar(700);
    await lista.getByRole('button', { name: `No lo lleva: ${alergeno}, ${nombre}` }).click();
    const mensaje = p.getByRole('alert').filter({ hasText: 'ya quedó marcado' });
    await mensaje.waitFor();
    comprobar('«No lo lleva» después de un «Marcar» que quedó: la marca se queda y se dice dónde se quita', deLaBase(nombre).alergenos.length > 0, (await mensaje.innerText()).replace(/\s+/g, ' '));
    await mensaje.scrollIntoViewIfNeeded();
    await captura(p, '390-ya-quedo-marcado');
    await p.getByRole('button', { name: `Editar ${nombre}`, exact: true }).click();
    const hoja = p.getByRole('dialog');
    await hoja.getByRole('button', { name: new RegExp(`Quitar.*${alergeno}|${alergeno}.*quitar|^${alergeno}`, 'i') }).first().click();
    await esperar(700);
    await hoja.getByRole('button', { name: 'Guardar cambios' }).click();
    await hoja.waitFor({ state: 'hidden' });
    const { alergenos } = deLaBase(nombre);
    await p.reload();
    await p.locator('[data-fila]').first().waitFor();
    const vuelve = await p.getByRole('button', { name: `Marcar ${alergeno}: ${nombre}` }).count();
    comprobar('y siguiéndolo se quita: no se marca otra vez al guardar, ni se vuelve a preguntar', !alergenos.includes(alergeno.toLowerCase()) && vuelve === 0, `en la base, [${alergenos.join(', ')}]`);
    await cerrar();
  }

  /** Lo que hay hoy en ese punto de la pantalla. */
  const queHay = (p, { x, y }) => p.evaluate(([a, b]) => document.elementFromPoint(a, b)?.closest('button')?.getAttribute('aria-label') ?? null, [x, y]);
  /** El centro y las orillas: el dedo no cae siempre en medio. */
  const puntosDe = async (cual) => {
    const { x, y, width, height } = await cual.boundingBox();
    return [0.5, 0.05, 0.95].map((parte) => ({ x: x + width / 2, y: y + height * parte }));
  };

  /** Un aviso sale encima de «Por revisar» cuando el dedo ya iba a una respuesta. */
  async function elToqueQueIbaAUnaPregunta() {
    const { p, red, cerrar } = await abrir({ ancho: 360, alto: 1400 }); // sin desplazar: Chromium compensaría lo que sale arriba, y Safari no
    const lista = p.getByRole('list', { name: 'Platillos por revisar' });
    const respuestas = () => servidor.sql(`select string_agg(nombre || alergenos::text || no_lo_lleva::text, ' ' order by nombre) from platillo`);
    let cortar;
    red.caso = { escritura: 'cortada', lectura: 'bien', hasta: new Promise((ya) => (cortar = ya)) };
    // El de nombre más largo: su aviso ocupa un renglón más, y con eso un botón queda donde estaba otro.
    const id = await p.evaluate(() => {
      const largo = (f) => f.querySelector('[role=switch]').getAttribute('aria-label').length;
      return [...document.querySelectorAll('[data-fila]')].sort((a, b) => largo(b) - largo(a))[0].dataset.id;
    });
    const fila = p.locator(`[data-fila][data-id="${id}"]`);
    await fila.getByRole('switch', { name: /^Disponible/ }).click();
    await p.locator('section', { has: fila }).getByRole('button', { expanded: true }).first().click(); // su categoría, cerrada: el aviso sale arriba
    await p.evaluate(() => scrollTo(0, 0));
    await esperar(700);
    const puntos = [];
    for (const cual of await lista.getByRole('button', { name: /^(No lo lleva|Marcar)/ }).all()) {
      const de = await cual.getAttribute('aria-label');
      puntos.push(...(await puntosDe(cual)).map((x) => ({ de, ...x })));
    }
    const antes = respuestas();
    cortar();
    await p.getByRole('alert').waitFor();
    let caso = null;
    for (const punto of puntos) {
      const ahora = await queHay(p, punto);
      if (ahora && ahora !== punto.de && puntos.some((x) => x.de === ahora)) caso ??= { ...punto, ahora };
    }
    red.caso = null;
    if (caso) await p.touchscreen.tap(caso.x, caso.y);
    await esperar(500);
    comprobar('360 px, sale un aviso arriba de «Por revisar»: hay ocasión de contestar otra pregunta', caso !== null, caso ? `donde estaba «${caso.de}» ahora está «${caso.ahora}»` : '');
    comprobar('y ese toque no contesta nada', respuestas() === antes);
    await captura(p, '360-aviso-sobre-por-revisar');
    await cerrar();
  }

  /** Doble toque en «Activo» de un dado de baja: su fila se va y la siguiente sube a su lugar. */
  async function elDobleToqueEnLasBajas() {
    const [uno, otro, tercero] = servidor
      .sql(`select nombre from (select nombre, orden, count(*) over (partition by categoria_id) as n, categoria_id from platillo where activo and disponible and alergenos::text in ('{}', '[]')) x where n >= 3 order by categoria_id, orden limit 3`)
      .split('\n');
    servidor.sql(`update platillo set activo = false where nombre in ('${uno}', '${otro}', '${tercero}')`);
    const { p, cerrar } = await abrir({ ancho: 390 });
    await p.getByRole('button', { name: /^Dados de baja/ }).click();
    const primero = p.getByRole('switch', { name: /^Activo: / }).first();
    const nombre = (await primero.getAttribute('aria-label')).replace('Activo: ', '');
    const puntos = await puntosDe(primero);
    await p.touchscreen.tap(puntos[0].x, puntos[0].y);
    await interruptor(p, 'Activo', nombre).waitFor({ state: 'detached' });
    let [punto, ahora] = [puntos[0], null];
    for (const x of puntos) {
      const hay = await queHay(p, x);
      if (!ahora && hay?.startsWith('Activo: ')) [punto, ahora] = [x, hay];
    }
    await p.touchscreen.tap(punto.x, punto.y);
    await esperar(700);
    const siguen = [uno, otro, tercero].filter((n) => !deLaBase(n).activo);
    comprobar('390 px, doble toque en «Activo» de un dado de baja: el segundo cae en otro platillo', ahora !== null && ahora !== `Activo: ${nombre}`, `«${ahora}»`);
    comprobar('y sólo se reactiva el que se tocó', deLaBase(nombre).activo && siguen.length === 2, `siguen de baja: ${siguen.join(', ')}`);
    await cerrar();
    regresar([uno, otro, tercero]);
  }

  // Uno tras otro: miran toda la base.
  // En teléfono, a 360 px y no a 390: ahí el aviso empuja 133 px y las filas miden 147, así que el toque cae en la de junto (a 390 son 100).
  for (const ancho of [360, 1280]) await elToqueQueIbaAOtro(ancho);
  await elToqueQueIbaAUnaPregunta();
  await elDobleToqueEnLasBajas();
  await Promise.all([conLetraGrande(tomar()), loQueDiceElMensaje()]);
  const toques = [390, 1280].flatMap((ancho) => ['Disponible', 'Activo'].flatMap((etiqueta) => CASOS.map((caso) => [ancho, etiqueta, caso])));
  // De cuatro en cuatro. Cada uno en su platillo y, al terminar, como estaba.
  toques.sort((a, b) => (a[2].dura ?? 0) - (b[2].dura ?? 0)); // los que esperan 15 s, juntos
  for (let i = 0; i < toques.length; i += 4) {
    const tanda = toques.slice(i, i + 4).map((x) => [...x, tomar()]);
    await Promise.all(tanda.map((x) => unToque(...x)));
    regresar(tanda.map((x) => x[3]));
    nombres.push(...tanda.map((x) => x[3]));
  }
  if (carpeta) decir(`Capturas: ${relative(RAIZ, carpeta)}`);
} catch (error) {
  decir('✗ Se interrumpió:', error instanceof Error ? error.message : error);
  fallos.push('interrumpido');
} finally {
  await navegador?.close();
  await vite?.close();
  await servidor.detener();
}
decir(fallos.length > 0 ? `\n${fallos.length} fallaron: ${fallos.join('; ')}` : '\nTodo como debe.');
process.exit(fallos.length > 0 ? 1 : 0);
