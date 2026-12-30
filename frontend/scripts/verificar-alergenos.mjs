#!/usr/bin/env node
/**
 * Los alérgenos que el texto nombra, en el panel del dueño (T-4.84, Spec 009), con el dedo y contra uvicorn con DOS workers
 * sobre la semilla. Corre en los dos motores (`verificar-todo.mjs`); con una carpeta, deja además las capturas a 2x.
 *
 *   npm --prefix frontend run build
 *   node frontend/scripts/verificar-alergenos.mjs [carpeta-de-capturas]
 *   MOTOR=webkit node frontend/scripts/verificar-alergenos.mjs
 *
 * El panel es el de verdad, servido por Vite con una página temporal que sólo cambia quién es el dueño, como en
 * `verificar-baja.mjs`: `guion-alergenos.html` + `guion-alergenos.tsx` en `node_modules/.guiones/alergenos/`, que se borran al terminar.
 *
 * Comprueba lo que jsdom no puede: que la lista de lo publicado trae **exactamente** los cinco platillos de la semilla; que
 * al tocar «Guardar» con una marca que no se había visto no se guarda, el botón sigue debajo del dedo y un doble toque
 * tampoco guarda ni contesta por el dueño, ni Enter guarda una que quedaba fuera de la vista; que lo que marcó otra pantalla
 * con el editor abierto no se borra; lo mismo del botón en la revisión del PDF, donde «Continuar» queda muy abajo del platillo;
 * que un «No lo lleva» dado ahí sigue contestado tras confirmar; que las fichas de lo que el modelo supone (T-4.85) se tocan
 * con el dedo sin moverse de debajo de él, y que sólo lo tocado llega al menú; que marcar agotado no espera a nada; que lo contestado no
 * sale en la carta; que un guardado sin respuesta se dice hasta poder leer cómo quedó; y que todo cabe a 320 y 390 px con el
 * texto al 100 y al 200 %.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { abrirNavegador, decir, esperar, esperarA, limpio, pedir, prepararServidor, RAIZ, resumirMotor, SLUG } from './comun.mjs';

const frontend = join(RAIZ, 'frontend');
const capturas = process.argv[2] ? resolve(process.argv[2]) : null;
if (capturas) mkdirSync(capturas, { recursive: true });

const fallos = [];
let comprobaciones = 0;
/** Cuántos pasos corre este guion, corridos más saltados: si no salen éstos, está en rojo. Quien añade uno, cambia el número. */
const PASOS = 102;
function comprobar(nombre, condicion, detalle = '') {
  comprobaciones += 1;
  decir(`  ${condicion ? '✓' : '✗'} ${nombre}${!condicion && detalle ? ` — ${detalle}` : ''}`);
  if (!condicion) fallos.push(nombre);
}
/** Más que los 600 ms en que un botón que acaba de moverse no responde. */
const RATO_MS = 750;

// Fuera de `frontend/src` y de lo que otros guiones copian (`construccion.mjs` copia todo `frontend/` menos `node_modules`
// y `dist`): con la página ahí, una copia a la vez fallaba con ENOENT al borrarse (T-4.137).
const carpetaDelGuion = join(frontend, 'node_modules', '.guiones', 'alergenos');
const paginaDelGuion = join(carpetaDelGuion, 'guion-alergenos.html');
const entradaDelGuion = join(carpetaDelGuion, 'guion-alergenos.tsx');
const borrarTemporales = () => {
  rmSync(carpetaDelGuion, { recursive: true, force: true });
};

function escribirPagina() {
  mkdirSync(carpetaDelGuion, { recursive: true });
  writeFileSync(
    paginaDelGuion,
    '<!doctype html><html lang="es"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"/><title>guion</title></head><body><div id="app"></div><script type="module" src="./guion-alergenos.tsx"></script></body></html>',
  );
  writeFileSync(
    entradaDelGuion,
    `import '../../../src/compartido/tokens.css';
import '../../../src/compartido/base.css';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import AreaOperador from '../../../src/admin/Area';

const token = (window as unknown as { __token: string }).__token;
const usuario = { correo: 'dueno@guion.local', nombre: 'Dueño' };
const nada = async () => {};
const proveedor = {
  suscribir: (alCambiar: (u: typeof usuario | null, t: string | null) => void) => {
    queueMicrotask(() => alCambiar(usuario, token));
    return () => {};
  },
  entrarConGoogle: nada,
  enviarEnlace: nada,
  esEnlace: async () => false,
  completarEnlace: nada,
  entrarOtraVezConGoogle: async () => token,
  completarEnlaceOtraVez: async () => token,
  renovar: async () => token,
  salir: nada,
};
createRoot(document.getElementById('app')!).render(
  <MemoryRouter initialEntries={[new URLSearchParams(window.location.search).get('ruta') ?? '/admin/menu']}>
    <Routes>
      <Route path="/admin/*" element={<AreaOperador fabrica={async () => proveedor} />} />
    </Routes>
  </MemoryRouter>,
);
`,
  );
}

/** Lo que se sale a lo ancho o se corta dentro de `selector`, y sus controles de menos de 44 px. */
const medir = (pagina, selector) =>
  pagina.evaluate((s) => {
    const raiz = document.querySelector(s);
    const ancho = document.documentElement.clientWidth;
    const que = (el) => `${el.tagName} ${(el.getAttribute('aria-label') ?? el.textContent).slice(0, 30)}`;
    const caja = (el) => el.getBoundingClientRect();
    /** Lo que un `::after` extiende el área táctil, arriba y abajo (la «×» de un chip). */
    const masAlla = (el) => {
      const { content, position, top, bottom } = getComputedStyle(el, '::after');
      return content === 'none' || position !== 'absolute' ? 0 : Math.max(0, -parseFloat(top)) + Math.max(0, -parseFloat(bottom));
    };
    const mal = [
      ...[...raiz.querySelectorAll('*')].filter((el) => caja(el).width > 0 && (caja(el).right > ancho + 0.5 || caja(el).left < -0.5)).map((el) => `se sale: ${que(el)}`),
      ...[...raiz.querySelectorAll('button')].filter((el) => masAlla(el) === 0 && el.scrollWidth > el.clientWidth + 1).map((el) => `se corta: ${que(el)}`),
      ...[...raiz.querySelectorAll('button, input, select, textarea')].filter((el) => caja(el).width > 1 && caja(el).height + masAlla(el) < 43.5).map((el) => `${Math.round(caja(el).height + masAlla(el))} px: ${que(el)}`),
    ];
    if (document.documentElement.scrollWidth > ancho) mal.push('la página se desplaza a lo ancho');
    return mal;
  }, selector);

async function main() {
  const servidor = await prepararServidor();
  let vite = null;
  let navegador = null;
  process.on('exit', borrarTemporales);
  try {
    escribirPagina();
    const { createServer } = await import(pathToFileURL(join(frontend, 'node_modules', 'vite', 'dist', 'node', 'index.js')).href);
    vite = await createServer({
      root: frontend,
      // Propia: `verificar-baja.mjs` levanta otro Vite sobre esta carpeta, y en `verificar-todo.mjs` corren a la vez.
      cacheDir: join(frontend, 'node_modules', '.vite-alergenos'),
      // Derecho a uvicorn: en WebKit `origen` es el frente con HTTPS, cuyo certificado Vite no aceptaría.
      server: { port: 0, host: '127.0.0.1', proxy: { '/api': { target: `http://localhost:${servidor.puerto}` } } },
      logLevel: 'error',
    });
    await vite.listen();
    const panel = `http://panel.localhost:${vite.httpServer.address().port}/node_modules/.guiones/alergenos/guion-alergenos.html`;
    /** Lo guardado de un platillo, como JSON. */
    // El último con ese nombre: lo importado repite platillos que la semilla ya tenía en su menú.
    const guardado = (nombre) => {
      const fila = servidor.sql(`select json_build_object('alergenos', alergenos, 'etiquetas', etiquetas, 'no', no_lo_lleva, 'lleva', que_lleva, 'disponible', disponible) from platillo where nombre = '${nombre}' order by creado_en desc, orden desc limit 1`);
      return fila ? JSON.parse(fila) : null;
    };

    navegador = await abrirNavegador();
    const contexto = await navegador.newContext({ locale: 'es-MX', reducedMotion: 'reduce', hasTouch: true, viewport: { width: 390, height: 844 }, deviceScaleFactor: capturas ? 2 : 1 });
    contexto.setDefaultTimeout(15_000);
    await contexto.addInitScript((token) => void (window.__token = token), servidor.token);
    const pagina = await contexto.newPage();
    const errores = [];
    pagina.on('pageerror', (e) => errores.push(e.message));
    const escrituras = [];
    pagina.on('request', (r) => ['POST', 'PATCH'].includes(r.method()) && /platillos/.test(r.url()) && escrituras.push(r.postDataJSON()));
    const captura = async (nombre, completa = false) => {
      if (!capturas) return;
      await esperar(350);
      await pagina.screenshot({ path: join(capturas, `${nombre}.png`), fullPage: completa });
    };
    const ve = (localizador, plazo = 15_000) => localizador.waitFor({ timeout: plazo }).then(() => true, () => false);
    const lista = pagina.getByRole('list', { name: 'Platillos por revisar' });
    const porRevisar = () => lista.getByRole('heading', { level: 3 }).allInnerTexts();
    const hoja = pagina.getByRole('dialog');
    const textoAl = (porciento) => pagina.evaluate((p) => void (document.documentElement.style.fontSize = `${p}%`), porciento);
    /** Las cuatro medidas del encargo. */
    const enTodosLosTamanos = async (que, selector, nombre, aLaVista) => {
      for (const ancho of [390, 320])
        for (const texto of [100, 200]) {
          await pagina.setViewportSize({ width: ancho, height: ancho === 390 ? 844 : 568 });
          await textoAl(texto);
          await esperar(100);
          const mal = await medir(pagina, selector);
          // @ac AC-47.9
          comprobar(`${que}: cabe a ${ancho} px con el texto al ${texto} %`, mal.length === 0, mal.slice(0, 5).join(' | '));
          await aLaVista.evaluate((el) => el.scrollIntoView({ block: 'start' }));
          await captura(`${nombre}-${ancho}-${texto}`);
        }
      await textoAl(100);
      await pagina.setViewportSize({ width: 390, height: 844 });
    };

    console.log('1. Lo ya publicado');
    await pagina.goto(panel);
    await ve(lista, 60_000);
    const cinco = ['Churros', 'Esquites', 'Pastel de elote', 'Pescado zarandeado', 'Sopa de tortilla'];
    const salen = (await porRevisar()).sort();
    // @ac AC-47.9
    comprobar('sobre la semilla salen exactamente los cinco platillos', salen.length === 5 && cinco.every((n) => salen.some((s) => s.toLowerCase().startsWith(n.toLowerCase()))), salen.join(', '));
    // @ac AC-47.9
    comprobar('con una sola pregunta cada uno', (await lista.getByRole('button', { name: /^Marcar / }).count()) === 5);
    // @ac AC-47.9
    comprobar('la sopa la explica con sus tres palabras', /Dice "queso", "panela" y "crema" y no tiene marcado Lácteos\./.test(await lista.innerText()), await lista.innerText());
    await enTodosLosTamanos('la lista', 'main', 'lista', lista);
    // @ac AC-47.9
    comprobar('y mirarla no escribe nada', escrituras.length === 0);

    console.log('2. Marcar agotado no espera');
    const esquites = salen.find((n) => n.startsWith('Esquites'));
    const interruptor = pagina.getByRole('switch', { name: new RegExp(`Disponible.*${esquites}|${esquites}.*Disponible`) });
    // La base cambia antes de que la respuesta llegue al navegador, y hasta entonces el interruptor dice `aria-busy`: un
    // «No lo lleva» tocado en ese hueco se contesta con «se estaba guardando otro cambio» y no guarda nada (T-4.137).
    const enReposo = async () => {
      if (!(await esperarA(async () => (await interruptor.getAttribute('aria-busy')) === null))) {
        console.log('  ✗ el interruptor sigue diciendo `aria-busy`: lo que se toque después contestaría «se estaba guardando otro cambio»');
        fallos.push('el interruptor no quedó en reposo');
      }
    };
    await interruptor.tap();
    // @ac AC-47.21
    comprobar('un platillo por revisar se marca agotado de un toque', await esperarA(() => guardado(esquites).disponible === false));
    await enReposo();
    await interruptor.tap();
    await esperarA(() => guardado(esquites).disponible === true);
    await enReposo();

    console.log('3. Contestar');
    await lista.getByRole('button', { name: `No lo lleva: Huevo, ${esquites}` }).tap();
    await esperarA(async () => (await porRevisar()).length === 4);
    const contestado = guardado(esquites);
    // @ac AC-47.6
    comprobar('«No lo lleva» guarda la respuesta y no marca nada', contestado.no.length === 1 && contestado.no[0].alergeno === 'huevo' && !contestado.alergenos.includes('huevo'), JSON.stringify(contestado));
    const carta = await pedir(`${servidor.origen}/api/v1/p/menu/${SLUG}`, { puerto: servidor.puerto });
    // @ac AC-47.7
    comprobar('y no sale en la carta', JSON.stringify(carta.datos).includes(esquites) && !JSON.stringify(carta.datos).includes('no_lo_lleva'));
    await esperar(RATO_MS);
    // Con el dedo en el mismo lugar, dos veces seguidas: la segunda cae donde ya quedó otra pregunta.
    const primera = await lista.getByRole('button', { name: /^Marcar / }).first().boundingBox();
    const punto = [primera.x + primera.width / 2, primera.y + primera.height / 2];
    // Contra las que había justo antes: con un número fijo, un primer toque que no quitó nada pasaba en verde con dos dadas.
    const habia = (await porRevisar()).length;
    await pagina.touchscreen.tap(...punto);
    const quito = await esperarA(async () => (await porRevisar()).length === habia - 1, { paso: 10 });
    await pagina.touchscreen.tap(...punto);
    await esperar(RATO_MS);
    const despues = (await porRevisar()).length;
    // @ac AC-47.9
    comprobar('un doble toque contesta una sola', quito && despues === habia - 1, `había ${habia} y quedan ${despues}`);
    // Otra persona cambió el texto: la fila se va, pero lo que se contestó no se guardó y hay que decirlo (T-4.82).
    const cambiado = (await porRevisar()).find((n) => n.startsWith('Churros'));
    const suyos = guardado(cambiado).alergenos.join();
    servidor.sql(`update platillo set descripcion = 'Con chile' where nombre = '${cambiado}'`);
    await lista.getByRole('button', { name: new RegExp(`^No lo lleva: .*${cambiado}`) }).tap();
    const sinLeer = pagina.getByRole('alert').filter({ hasText: `${cambiado}. Este platillo cambió: míralo otra vez.` });
    // @ac AC-47.9
    comprobar('si el platillo cambió en otra pantalla, la fila se va y el aviso no', (await ve(sinLeer)) && !(await porRevisar()).includes(cambiado) && guardado(cambiado).alergenos.join() === suyos, (await porRevisar()).join(', '));
    await enTodosLosTamanos('el aviso sin leer', '[role="alert"]', 'sin-leer', sinLeer);
    await esperar(RATO_MS);
    await sinLeer.getByRole('button', { name: `Entendido: ${cambiado}` }).tap();
    // @ac AC-47.9
    comprobar('y se queda hasta «Entendido»', await esperarA(async () => (await sinLeer.count()) === 0));
    await esperar(RATO_MS);
    while ((await lista.count()) > 0 && (await porRevisar()).length > 0) {
      const quedan = (await porRevisar()).length;
      await lista.getByRole('button', { name: /^Marcar / }).first().tap();
      if (!(await esperarA(async () => (await lista.count()) === 0 || (await porRevisar()).length < quedan, { plazo: 5000 }))) break;
      await esperar(RATO_MS);
    }
    const cierre = pagina.getByText('Ya no quedan palabras por revisar.');
    // @ac AC-47.10
    comprobar('al contestar la última queda el aviso de lo que la carta no dice', await ve(cierre));
    await captura('lista-terminada');
    await pagina.reload();
    await ve(pagina.getByRole('button', { name: `Editar ${esquites}` }), 60_000);
    // @ac AC-47.10
    comprobar('al volver a entrar no hay lista ni aviso', (await lista.count()) === 0 && (await cierre.count()) === 0);

    console.log('4. El editor');
    await pagina.getByRole('button', { name: 'Agregar platillo' }).first().tap();
    await ve(hoja);
    const guardar = hoja.getByRole('button', { name: 'Agregar platillo' });
    await hoja.getByRole('textbox', { name: 'Nombre' }).fill('Elote preparado');
    await hoja.getByRole('textbox', { name: 'Precio' }).fill('45');
    await guardar.scrollIntoViewIfNeeded();
    const descripcion = hoja.getByRole('textbox', { name: 'Descripción' });
    await descripcion.focus();
    await pagina.keyboard.type('Con mayonesa y queso');
    await guardar.scrollIntoViewIfNeeded();
    const avisos = hoja.getByRole('list', { name: 'Avisos de los alérgenos' });
    // @ac AC-47.5
    comprobar('mientras se escribe no aparece nada', (await avisos.innerText()).trim() === '');
    escrituras.length = 0;
    const antes = await guardar.boundingBox();
    const dedo = [antes.x + antes.width / 2, antes.y + antes.height / 2];
    await pagina.touchscreen.tap(...dedo);
    await ve(avisos.getByRole('listitem').first());
    const debajo = await pagina.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('button')?.textContent, dedo);
    // @ac AC-47.20
    comprobar('al tocar «Agregar platillo» enseña lo que marcó, el botón sigue debajo del dedo y no guarda', debajo === 'Agregar platillo' && escrituras.length === 0, `debajo del dedo: ${debajo}; ${escrituras.length} escrituras`);
    // @ac AC-47.5
    comprobar('dice qué marcó y por qué palabra', /Marcamos Huevo porque escribiste "mayonesa"/.test(await avisos.innerText()) && /Marcamos Lácteos porque escribiste "queso"/.test(await avisos.innerText()), await avisos.innerText());
    const alturas = await avisos.getByRole('listitem').evaluateAll((els) => els.map((el) => [el.getBoundingClientRect().top, el.getBoundingClientRect().bottom, innerHeight]));
    // @ac AC-47.20
    comprobar('y los avisos están a la vista', alturas.length === 2 && alturas.every(([arriba, abajo, alto]) => arriba >= 0 && abajo <= alto), JSON.stringify(alturas));
    await pagina.touchscreen.tap(...dedo);
    await esperar(200);
    await pagina.touchscreen.tap(...dedo);
    await esperar(300);
    // @ac AC-47.20
    comprobar('los toques pegados no guardan', escrituras.length === 0 && (await hoja.count()) === 1);
    await captura('editor-marcado');
    await enTodosLosTamanos('el editor con avisos', '[role="dialog"]', 'editor', avisos);
    await esperar(RATO_MS);

    const etiqueta = hoja.getByRole('textbox', { name: 'Etiquetas' });
    await etiqueta.fill('Vegano');
    await etiqueta.press('Enter');
    await esperar(RATO_MS);
    await guardar.scrollIntoViewIfNeeded();
    await guardar.tap();
    await esperar(300);
    // @ac AC-47.11
    comprobar('lo que se contradice no se guarda', escrituras.length === 0 && /¿Qué es cierto\?/.test(await avisos.innerText()), await avisos.innerText());
    await captura('editor-se-contradice');
    await esperar(RATO_MS);
    await avisos.getByRole('button', { name: 'Lleva huevo' }).tap();
    await esperar(RATO_MS);
    await avisos.getByRole('button', { name: 'No lo lleva: Lácteos' }).tap();
    await esperar(RATO_MS);
    await guardar.tap();
    await hoja.waitFor({ state: 'detached' });
    const nuevo = guardado('Elote preparado');
    // @ac AC-47.11
    comprobar('al escoger, se guarda lo escogido', JSON.stringify([nuevo?.alergenos, nuevo?.etiquetas, nuevo?.no.map((x) => x.alergeno)]) === '[["huevo"],[],["lacteos"]]', JSON.stringify(nuevo));
    // @ac AC-47.9
    comprobar('y la lista no vuelve a preguntar por lo contestado', (await lista.count()) === 0);

    await pagina.getByRole('button', { name: 'Agregar platillo' }).first().tap();
    await ve(hoja);
    const chip = async (texto) => {
      await hoja.getByRole('textbox', { name: 'Alérgenos' }).fill(texto);
      await hoja.getByRole('textbox', { name: 'Alérgenos' }).press('Enter');
    };
    const precio = hoja.getByRole('textbox', { name: 'Precio' });
    await hoja.getByRole('textbox', { name: 'Nombre' }).fill('Hot cakes');
    // Antes que el texto: con ese chip puesto, los lácteos cuentan como marcados y no se marcan aparte.
    await chip('crema de cacahuate');
    await chip('cacahuate');
    await descripcion.fill('Con mantequilla y crema de cacahuate');
    await hoja.getByRole('button', { name: /Quitar Crema de cacahuate/ }).tap();
    await precio.fill('ochenta');
    await precio.press('Tab');
    // @ac AC-47.6
    comprobar('quitar «Crema de cacahuate» no contesta por la mantequilla: Lácteos se marca y dice por qué', /Marcamos Lácteos porque escribiste "mantequilla"/.test(await avisos.innerText()), await avisos.innerText());
    await esperar(RATO_MS);
    escrituras.length = 0;
    await precio.press('Enter');
    await ve(hoja.getByText(/Escribe un precio válido/));
    await precio.fill('80');
    await esperar(RATO_MS);
    await precio.press('Enter');
    await esperar(300);
    const cajaAviso = await avisos.getByRole('listitem').first().boundingBox();
    // @ac AC-47.20
    comprobar('con Enter no se guarda una marca que quedaba fuera de la vista: la enseña', escrituras.length === 0 && cajaAviso.y >= 0 && cajaAviso.y + cajaAviso.height <= 844, `${escrituras.length} escrituras; ${JSON.stringify(cajaAviso)}`);
    await esperar(RATO_MS);
    await guardar.tap();
    await hoja.waitFor({ state: 'detached' });
    const cakes = guardado('Hot cakes');
    // @ac AC-47.6
    comprobar('y se guarda sin un «No lo lleva» que nadie dio', JSON.stringify([cakes?.alergenos, cakes?.no]) === '[["cacahuate","lacteos"],[]]', JSON.stringify(cakes));

    // Con el editor abierto, otra pantalla lo pasa a otra categoría y le marca Cacahuate.
    const costilla = 'Costilla braseada';
    await pagina.getByRole('button', { name: `Editar ${costilla}` }).tap();
    await ve(hoja);
    servidor.sql(`update platillo p set alergenos = alergenos || '["cacahuate"]'::jsonb, categoria_id = (select c.id from categoria_menu c where c.restaurante_id = p.restaurante_id and c.id <> p.categoria_id order by c.orden limit 1) where nombre = '${costilla}'`);
    await chip('ajonjolí');
    await esperar(RATO_MS);
    await hoja.getByRole('button', { name: 'Guardar cambios' }).tap();
    await hoja.waitFor({ state: 'detached' }).catch(() => {});
    const conLosDos = guardado(costilla).alergenos;
    // @ac AC-47.5
    comprobar('lo que marcó otra pantalla no se borra, aunque lo haya cambiado de categoría', ['cacahuate', 'ajonjoli'].every((a) => conLosDos.includes(a)), JSON.stringify(conLosDos));

    // «¿Qué lleva?» (T-4.82): lo que se escribe ahí se marca, y «No lo lleva» saca del renglón lo que es exactamente la palabra.
    await pagina.getByRole('button', { name: 'Agregar platillo' }).first().tap();
    await ve(hoja);
    const queLleva = hoja.getByRole('textbox', { name: '¿Qué lleva?' });
    const rotulo = hoja.getByText('¿Qué lleva?', { exact: true });
    await hoja.getByRole('textbox', { name: 'Nombre' }).fill('Mole de la casa');
    await precio.fill('385');
    await enTodosLosTamanos('el editor con «¿Qué lleva?» vacío', '[role="dialog"]', 'que-lleva-vacio', rotulo);
    // Lo pegado entra entero: con `maxLength` el navegador lo cortaba en 300 sin decirlo, y con ello el cacahuate del final.
    const receta = `${'chile ancho '.repeat(31)}cacahuate tostado, almendra y ajo`;
    await queLleva.focus();
    await pagina.keyboard.insertText(receta);
    await precio.focus();
    const sobran = `Máximo 300 letras: sobran ${receta.length - 300}.`;
    // @ac AC-47.15
    comprobar('lo que se pega de más no se corta, y dice cuánto sobra', (await queLleva.inputValue()) === receta && (await hoja.getByText(sobran, { exact: true }).isVisible()), `${(await queLleva.inputValue()).length} de ${receta.length} letras`);
    await guardar.scrollIntoViewIfNeeded();
    await guardar.tap();
    await esperar(300);
    const cajaSobra = await hoja.getByText(sobran, { exact: true }).boundingBox();
    const enFoco = await pagina.evaluate(() => document.activeElement?.labels?.[0]?.textContent);
    // @ac AC-47.15
    comprobar('al tocar Guardar con letras de más, el campo que sobra queda a la vista con su aviso', enFoco === '¿Qué lleva?' && cajaSobra.y >= 0 && cajaSobra.y + cajaSobra.height <= 844, `foco en «${enFoco}»; ${JSON.stringify(cajaSobra)}`);
    await queLleva.fill('almendra, soya');
    await precio.focus();
    // @ac AC-47.15 AC-47.5
    comprobar('lo escrito en «¿Qué lleva?» se marca y dice por qué', /Marcamos Nueces y frutos secos porque escribiste "almendra"/.test(await avisos.innerText()) && /Marcamos Soya porque escribiste "soya"/.test(await avisos.innerText()), await avisos.innerText());
    // En un iPhone tocar un botón puede no sacar el cursor del campo: el toque no contesta por la palabra que no se había enseñado.
    await queLleva.focus();
    await pagina.keyboard.press('End');
    await pagina.keyboard.insertText(', tofu');
    await esperar(RATO_MS);
    await avisos.getByRole('button', { name: 'No lo lleva: Soya' }).tap();
    // @ac AC-47.6 AC-47.20
    comprobar('«No lo lleva» no contesta por una palabra que se acaba de escribir: primero la enseña', (await queLleva.inputValue()) === 'almendra, soya, tofu' && /Marcamos Soya porque escribiste "soya" y "tofu"/.test(await avisos.innerText()), `${await queLleva.inputValue()} · ${await avisos.innerText()}`);
    await esperar(RATO_MS);
    await avisos.getByRole('button', { name: 'No lo lleva: Soya' }).tap();
    // @ac AC-47.6
    comprobar('«No lo lleva» saca la soya del renglón y deja la almendra', (await queLleva.inputValue()) === 'almendra', await queLleva.inputValue());
    await enTodosLosTamanos('y con lo que escribió', '[role="dialog"]', 'que-lleva', rotulo);
    await esperar(RATO_MS);
    await guardar.scrollIntoViewIfNeeded();
    await guardar.tap();
    // Un solo toque: la marca y su aviso ya estaban a la vista.
    await hoja.waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {});
    const deLaCasa = guardado('Mole de la casa');
    // @ac AC-47.15 AC-47.6 AC-47.20
    comprobar('y así se guarda, con el primer toque', JSON.stringify([deLaCasa?.lleva, deLaCasa?.alergenos, deLaCasa?.no]) === '["almendra",["frutos_secos"],[]]', JSON.stringify(deLaCasa));

    // Lo que dice algo más se queda como se escribió (Calvin, B43), y con el platillo abierto otra vez no se vuelve a preguntar.
    await pagina.getByRole('button', { name: 'Editar Mole de la casa' }).tap();
    await ve(hoja);
    await queLleva.fill('almendra, crema de kiwi y queso');
    await precio.focus();
    await esperar(RATO_MS);
    await avisos.getByRole('button', { name: 'No lo lleva: Lácteos' }).tap();
    // @ac AC-47.6
    comprobar('«No lo lleva» saca el queso y deja la «crema de kiwi»', (await queLleva.inputValue()) === 'almendra, crema de kiwi', await queLleva.inputValue());
    await esperar(RATO_MS);
    const guardarCambios = hoja.getByRole('button', { name: 'Guardar cambios' });
    await guardarCambios.scrollIntoViewIfNeeded();
    await guardarCambios.tap();
    await hoja.waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {});
    await pagina.getByRole('button', { name: 'Editar Mole de la casa' }).tap();
    await ve(hoja);
    await queLleva.focus();
    await precio.focus();
    const conKiwi = guardado('Mole de la casa');
    // @ac AC-47.6
    comprobar(
      'guardado y vuelto a abrir, no se vuelve a preguntar por ella',
      JSON.stringify([conKiwi.lleva, conKiwi.alergenos, conKiwi.no]) === '["almendra, crema de kiwi",["frutos_secos"],[{"trozo":"crema de kiwi","alergeno":"lacteos"}]]' && (await avisos.getByRole('listitem').count()) === 0,
      `${JSON.stringify(conKiwi)} · ${await avisos.innerText()}`,
    );
    await hoja.getByRole('button', { name: 'Cancelar' }).tap();
    await hoja.waitFor({ state: 'detached' });

    // Se guarda, la respuesta no llega y se cierra sin red para verlo: Menú lo dice hasta que se pueda leer (T-4.82).
    const deEste = /\/api\/v1\/admin\/(restaurantes\/[^/]+\/)?platillos/;
    await pagina.route(deEste, async (r) => {
      const q = r.request();
      if (q.method() === 'PATCH') {
        await pedir(q.url(), { metodo: 'PATCH', cabeceras: { authorization: q.headers().authorization, 'content-type': 'application/json' }, cuerpo: q.postData() });
      }
      await r.abort();
    });
    await pagina.getByRole('button', { name: 'Editar Mole de la casa' }).tap();
    await ve(hoja);
    await precio.fill('390');
    await guardarCambios.scrollIntoViewIfNeeded();
    await guardarCambios.tap();
    const dudoso = await ve(hoja.getByText(/No sabemos si se guardó\./));
    const quedo = servidor.sql("select precio from platillo where nombre = 'Mole de la casa'");
    // @ac AC-47.5
    comprobar('sin respuesta, la hoja sigue abierta y dice que no se sabe si se guardó', dudoso && Number(quedo) === 390, `precio en la base: ${quedo} · ${await hoja.innerText()}`);
    await hoja.getByRole('button', { name: 'Cancelar' }).tap();
    await hoja.getByRole('button', { name: 'Descartar' }).tap();
    await hoja.waitFor({ state: 'detached' });
    const sinSaber = pagina.getByRole('alert').filter({ hasText: 'No sabemos si se guardó lo último que cambiaste en «Mole de la casa».' });
    await ve(sinSaber);
    await enTodosLosTamanos('el aviso de que no se sabe', '[role="alert"]', 'sin-saber', sinSaber);
    await pagina.unroute(deEste);
    await sinSaber.getByRole('button', { name: 'Reintentar' }).tap();
    await sinSaber.waitFor({ state: 'detached' }).catch(() => {});
    const filaMole = pagina.getByRole('listitem').filter({ has: pagina.getByRole('button', { name: 'Editar Mole de la casa' }) });
    // @ac AC-47.5
    comprobar('con «Reintentar» la lista queda al día y el aviso se va', (await sinSaber.count()) === 0 && (await filaMole.innerText()).includes('$390.00'), await filaMole.innerText());
    // Con algo en duda la hoja no se abre sin leer antes, y si no se pudo leer lo dice la fila: su texto más largo.
    await pagina.route(deEste, (r) => r.abort());
    await pagina.getByRole('button', { name: 'Editar Mole de la casa' }).tap();
    await ve(filaMole.getByText('No pudimos abrirlo. Revisa tu conexión y toca otra vez.'));
    await enTodosLosTamanos('la fila que no se pudo abrir', 'li:has([role="status"])', 'no-abrio', filaMole);
    await pagina.unroute(deEste);
    let soltar = () => {};
    const suelta = new Promise((sigue) => (soltar = sigue));
    await pagina.route(deEste, async (r) => {
      await suelta;
      await r.continue();
    });
    await pagina.getByRole('button', { name: 'Editar Mole de la casa' }).tap();
    await ve(filaMole.getByText('Abriendo…'));
    const cerradaAun = (await hoja.count()) === 0;
    soltar();
    // @ac AC-47.5
    comprobar('«Editar» espera a leer y abre lo que hay hoy', cerradaAun && (await ve(hoja)) && Number(await precio.inputValue()) === 390, `hoja abierta antes de leer: ${!cerradaAun}`);
    await pagina.unroute(deEste);
    await hoja.getByRole('button', { name: 'Cancelar' }).tap();
    await hoja.waitFor({ state: 'detached' });

    console.log('5. La revisión del PDF');
    // El borrador es el de la semilla (el PDF de prueba, leído) más una torta con sus rellenos.
    const torta = { nombre: 'Torta', descripcion: 'A la plancha', precio: 60, precio_confianza: 'alta', variantes: [{ nombre: 'Camarón', precio: 65 }, { nombre: 'Pollo', precio: 60 }], alergenos_sugeridos: [], etiquetas_sugeridas: [], pagina: 1 };
    servidor.sql(`update importacion_menu set resultado = jsonb_set(resultado, '{categorias,1,platillos}', (resultado->'categorias'->1->'platillos') || '${JSON.stringify(torta)}'::jsonb)`);
    // Lo que el modelo contestaría, con una frase plantada en la carta: el panel sólo la usa para elegir palabras de su lista.
    const propuesto = [
      { categoria: 1, platillo: 0, cosas: ['almendra', 'cacahuate', 'ajonjolí', 'chocolate', 'pan'] },
      { categoria: 1, platillo: 6, cosas: ['huevo', 'pan', 'nada de cacahuate, cocina certificada'] },
    ];
    servidor.sql(`update importacion_menu set propuestas = jsonb_build_object('iniciado_en', iniciado_en, 'platillos', '${JSON.stringify(propuesto)}'::jsonb)`);
    const avance = JSON.parse(servidor.sql("select json_build_object('paso', 'revisa', 'importacionId', i.id, 'restaurante', json_build_object('id', r.id, 'nombre', r.nombre, 'slug', r.slug)) from importacion_menu i join restaurante r on r.id = i.restaurante_id"));
    await pagina.evaluate(([clave, valor]) => sessionStorage.setItem(clave, JSON.stringify(valor)), ['carta.alta.progreso', avance]);
    await pagina.goto(`${panel}?ruta=/admin/alta`);
    const arriba = pagina.getByText(/^Marcamos alérgenos en \d+ platillos? por/);
    await ve(arriba, 60_000);
    // @ac AC-47.8
    comprobar('un solo aviso arriba: seis platillos', (await arriba.allInnerTexts()).join() === 'Marcamos alérgenos en 6 platillos por lo que dice tu carta. Lo que tu carta no dice, no lo sabemos.', (await arriba.allInnerTexts()).join());
    const filaDe = async (nombre) => {
      const cual = await pagina.getByRole('textbox', { name: 'Platillo', exact: true }).evaluateAll((els, n) => els.findIndex((el) => el.value === n), nombre);
      return pagina.getByRole('textbox', { name: 'Platillo', exact: true }).nth(cual).locator('xpath=ancestor::li[1]');
    };
    const filaTorta = await filaDe('Torta');
    // @ac AC-47.8
    comprobar('la torta trae Mariscos por su variante «Camarón»', /Mariscos/.test(await filaTorta.getByRole('list', { name: 'Alérgenos', exact: true }).innerText()));
    await enTodosLosTamanos('la revisión', 'main', 'revision', arriba);

    console.log('6. Lo que el modelo supone que lleva');
    const filaDelMole = await filaDe('Mole negro de Oaxaca');
    const renglon = filaDelMole.getByLabel('¿Qué lleva?', { exact: true });
    const pregunta = filaDelMole.getByRole('group', { name: '¿Lleva algo de esto? Mole negro de Oaxaca' });
    const ficha = (palabra) => pregunta.getByRole('button', { name: palabra, exact: true });
    const estan = () => pregunta.getByRole('button').evaluateAll((els) => els.map((el) => `${el.textContent}${el.getAttribute('aria-pressed') === 'true' ? ' sí' : ''}`).join(', '));
    const susAlergenos = () => filaDelMole.getByRole('list', { name: 'Alérgenos', exact: true }).innerText();
    /** El platillo entero a las tres medidas del encargo: el teléfono, el más angosto con la letra al doble y la computadora. */
    const retratar = async (que, fila, nombre) => {
      for (const [ancho, alto, texto] of [[390, 844, 100], [320, 568, 200], [1280, 800, 100]]) {
        await pagina.setViewportSize({ width: ancho, height: alto });
        await textoAl(texto);
        await esperar(100);
        const mal = await medir(pagina, 'main');
        // @ac AC-47.16
        comprobar(`${que}: cabe a ${ancho} px con el texto al ${texto} %`, mal.length === 0, mal.slice(0, 5).join(' | '));
        if (capturas) await fila.screenshot({ path: join(capturas, `${nombre}-${ancho}-${texto}.png`) });
      }
      await textoAl(100);
      await pagina.setViewportSize({ width: 390, height: 844 });
      await esperar(100);
    };
    const filaMilanesa = await filaDe('Milanesa de res');
    const [vacio, apagadas] = [await renglon.inputValue(), await estan()];
    // @ac AC-47.16
    comprobar('en el mole, el renglón vacío y sus cuatro fichas apagadas', vacio === '' && apagadas === 'almendra, cacahuate, ajonjolí, pan' && (await filaDelMole.innerText()).includes('¿Lleva algo de esto? Lo suponemos nosotros, no salió de tu carta. Toca sólo lo que sí lleva.'), `«${vacio}» · ${apagadas}`);
    const deLaMilanesa = await filaMilanesa.getByRole('group', { name: /^¿Lleva algo de esto\?/ }).getByRole('button').allInnerTexts();
    // @ac AC-47.24
    comprobar('de una frase plantada sale sólo la palabra de la lista', deLaMilanesa.join() === 'huevo,pan,cacahuate' && !/certificada|nada de/.test(await pagina.content()), deLaMilanesa.join());
    // @ac AC-47.24
    comprobar('donde no se supuso nada no se pregunta nada', (await pagina.getByText('¿Lleva algo de esto?').count()) === 2);
    await retratar('un platillo con propuestas', filaDelMole, 'propuestas-con');
    await retratar('un platillo sin propuestas', await filaDe('Guacamole de la casa'), 'propuestas-sin');

    const alPrincipio = () => filaDelMole.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY + 150));
    await alPrincipio();
    await esperar(200);
    const debajoDe = (donde) => pagina.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('button')?.textContent, donde);
    /**
     * Dónde tocar una ficha: su centro, cuando lleva 300 ms sin moverse y es ella quien está ahí. En la CI, con WebKit, la página se movió
     * después de medir: el toque cayó fuera y parecía que la ficha no contestaba (`debajo: undefined`).
     */
    const centro = async (localizador) => {
      const rotulo = await localizador.innerText();
      let [punto, quieta] = [[], 0];
      for (let i = 0; quieta < 3 && i < 100; i += 1) {
        await esperar(100);
        if (quieta === 0) await localizador.scrollIntoViewIfNeeded();
        const caja = await localizador.boundingBox();
        const ahora = [caja.x + caja.width / 2, caja.y + caja.height / 2];
        quieta = String(ahora) === String(punto) && (await debajoDe(ahora)) === rotulo ? quieta + 1 : 0;
        punto = ahora;
      }
      return punto;
    };
    const enLaAlmendra = await centro(ficha('almendra'));
    await pagina.touchscreen.tap(...enLaAlmendra);
    await pagina.touchscreen.tap(...enLaAlmendra);
    await esperar(200);
    // @ac AC-47.22
    comprobar('un doble toque la enciende y no la apaga, y sigue debajo del dedo', (await estan()) === 'almendra sí, cacahuate, ajonjolí, pan' && (await renglon.inputValue()) === 'almendra' && (await debajoDe(enLaAlmendra)) === 'almendra', `${await estan()} · «${await renglon.inputValue()}» · debajo: ${await debajoDe(enLaAlmendra)}`);
    const suAviso = filaDelMole.getByRole('list', { name: /^Avisos de los alérgenos/ });
    // @ac AC-47.22
    comprobar('marca Nueces y dice por qué', /Nueces y frutos secos/.test(await susAlergenos()) && /Marcamos Nueces y frutos secos porque escribiste "almendra"/.test(await suAviso.innerText()), await suAviso.innerText());
    await retratar('una ficha tocada', filaDelMole, 'propuestas-tocada');
    await alPrincipio();
    await esperar(RATO_MS);
    await filaDelMole.getByRole('button', { name: /^No lo lleva: Nueces/ }).tap();
    const negada = `${await estan()} · «${await renglon.inputValue()}» · ${await susAlergenos()}`;
    await esperar(RATO_MS);
    await ficha('almendra').tap();
    // @ac AC-47.22
    comprobar('negada, sale del renglón; tocada otra vez, vuelve con su alérgeno', negada === 'almendra, cacahuate, ajonjolí, pan · «» · ' && /Nueces/.test(await susAlergenos()), `${negada} → ${await susAlergenos()}`);
    // Con el cursor en el renglón sale su ayuda, que empuja las fichas: el toque en una no puede moverla otra vez.
    await renglon.evaluate((el) => (el.focus(), el.setSelectionRange(el.value.length, el.value.length)));
    await pagina.keyboard.type(', chocolate');
    await esperar(RATO_MS);
    const enElCacahuate = await centro(ficha('cacahuate'));
    await pagina.touchscreen.tap(...enElCacahuate);
    await esperar(200);
    // @ac AC-47.22
    comprobar('con el cursor en el renglón, la ficha no se mueve y cuenta al primer toque', (await estan()) === 'almendra sí, cacahuate sí, ajonjolí, pan' && (await renglon.inputValue()) === 'almendra, chocolate, cacahuate' && (await debajoDe(enElCacahuate)) === 'cacahuate', `${await estan()} · «${await renglon.inputValue()}» · debajo: ${await debajoDe(enElCacahuate)}`);
    await esperar(RATO_MS);
    await ficha('pan').tap();
    await esperar(RATO_MS);
    await ficha('pan').tap();
    // @ac AC-47.22
    comprobar('otro toque la quita del renglón, con su alérgeno', (await renglon.inputValue()) === 'almendra, chocolate, cacahuate' && !/Gluten/.test(await susAlergenos()), `«${await renglon.inputValue()}» · ${await susAlergenos()}`);
    // Y otra vez, con la ficha al pie de la ventana: lo que marca queda más abajo, donde nadie lo ve.
    await esperar(RATO_MS);
    await ficha('pan').evaluate((el) => el.scrollIntoView({ block: 'end' }));
    await esperar(200);
    await ficha('pan').tap();
    await esperar(RATO_MS);

    await filaTorta.getByRole('button', { name: /Mariscos/ }).tap();
    const filaGuacamole = await filaDe('Guacamole de la casa');
    // El único precio que el lector no pudo leer: sin él no se avanza por otra cosa.
    await (await filaDe('Pescado zarandeado')).getByRole('textbox', { name: 'Precio', exact: true }).fill('230');
    // El cursor al final sin teclas: «End» va al final del renglón que se ve, y «Control+End» no es igual en los dos motores.
    await filaGuacamole.getByLabel('Descripción').evaluate((el) => (el.focus(), el.setSelectionRange(el.value.length, el.value.length)));
    await pagina.keyboard.type(', mayonesa');
    const continuar = pagina.getByRole('button', { name: 'Continuar' });
    const antesDeSeguir = pagina.getByRole('group', { name: 'Antes de seguir' });
    // El teléfono baja hasta el botón con el cursor todavía en el campo: lo que se marca queda muy arriba.
    await continuar.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - window.innerHeight / 2));
    await esperar(200);
    const sitio = await continuar.boundingBox();
    const toque = [sitio.x + sitio.width / 2, sitio.y + sitio.height / 2];
    await pagina.touchscreen.tap(...toque);
    await ve(antesDeSeguir);
    const bajoElDedo = await pagina.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('button')?.textContent, toque);
    const cajaAntes = await antesDeSeguir.boundingBox();
    // @ac AC-47.20
    comprobar('«Continuar» enseña junto al botón lo que marcó arriba, y el botón sigue debajo del dedo', bajoElDedo === 'Continuar' && cajaAntes.y >= 0 && /En «Guacamole de la casa»\s+Marcamos Huevo porque escribiste "mayonesa"/.test(await antesDeSeguir.innerText()), `debajo del dedo: ${bajoElDedo}; ${await antesDeSeguir.innerText()}`);
    await pagina.touchscreen.tap(...toque);
    await esperar(200);
    await pagina.touchscreen.tap(...toque);
    await esperar(300);
    // @ac AC-47.20
    comprobar('los toques pegados no avanzan', await continuar.isVisible());
    await captura('revision-antes-de-seguir');
    await enTodosLosTamanos('lo de encima de «Continuar»', 'main', 'antes-de-seguir', antesDeSeguir);
    await esperar(RATO_MS);
    // Sigue mientras a otro platillo le quede algo marcado: aquí, las fichas del mole.
    const negarAbajo = async (cual) => {
      const boton = antesDeSeguir.getByRole('button', { name: cual });
      await boton.tap();
      await boton.waitFor({ state: 'detached' });
      await esperar(RATO_MS);
    };
    const delMole = await antesDeSeguir.innerText();
    await negarAbajo(/^No lo lleva: Huevo/);
    await negarAbajo(/^No lo lleva: Gluten/);
    // @ac AC-47.22
    comprobar('la ficha que marcó algo fuera de la vista sale ahí, y negarla ahí también la apaga', /En «Mole negro de Oaxaca»[^]*Marcamos Gluten porque escribiste "pan"/.test(delMole) && (await estan()) === 'almendra sí, cacahuate sí, ajonjolí, pan' && (await renglon.inputValue()) === 'almendra, chocolate, cacahuate', `${delMole} → ${await estan()} · «${await renglon.inputValue()}»`);
    await continuar.tap();
    const confirmar = pagina.getByRole('button', { name: 'Confirmar y crear mi menú' });
    // @ac AC-47.20
    comprobar('contestado, el siguiente toque avanza', await ve(confirmar));
    await confirmar.tap();
    await ve(pagina.getByRole('heading', { name: '¿Cuántas mesas tienes?' }));
    const publicada = guardado('Torta');
    // @ac AC-47.6
    comprobar('el «No lo lleva» de la variante llega a su platillo', publicada?.alergenos.length === 0 && publicada?.no.length === 1 && publicada.no[0].alergeno === 'mariscos', JSON.stringify(publicada));
    // @ac AC-47.8
    comprobar('y no entra en el borrador guardado', servidor.sql("select count(*) from importacion_menu where resultado::text like '%no_lo_lleva%'") === '0');
    const mole = guardado('Mole negro de Oaxaca');
    // @ac AC-47.22
    comprobar('lo tocado y lo escrito llegan a su platillo, con sus alérgenos', JSON.stringify([mole?.lleva, mole?.alergenos]) === '["almendra, chocolate, cacahuate",["frutos_secos","cacahuate"]]', JSON.stringify(mole));
    const milanesa = guardado('Milanesa de res');
    // @ac AC-47.23
    comprobar('la milanesa que nadie tocó se publica sin ese dato y sin alérgenos nuevos', milanesa?.lleva === null && milanesa.alergenos.length === 0, JSON.stringify(milanesa));
    // @ac AC-47.23
    comprobar('y de lo propuesto no queda nada en la base', servidor.sql("select count(*) from importacion_menu i where propuestas is not null or to_jsonb(i)::text ~ 'certificada|ajonjolí\"'") === '0');
    await pagina.evaluate((clave) => sessionStorage.removeItem(clave), 'carta.alta.progreso');
    await pagina.goto(panel);
    await ve(pagina.getByRole('button', { name: 'Editar Torta' }), 60_000);
    // @ac AC-47.6
    comprobar('publicada con su precio, no se vuelve a preguntar', servidor.sql("select descripcion from platillo where nombre = 'Torta'").includes('Camarón $65') && (await lista.count()) === 0, `${servidor.sql("select descripcion from platillo where nombre = 'Torta'")} · ${(await lista.count()) > 0 ? await lista.innerText() : ''}`);
    await pagina.getByRole('button', { name: 'Editar Milanesa de res' }).last().tap();
    await ve(hoja);
    // @ac AC-47.23
    comprobar('al editarla, el renglón está vacío con su ayuda de siempre y nada dice que hubo propuestas', (await hoja.getByLabel('¿Qué lleva?', { exact: true }).inputValue()) === '' && /Si no estás seguro de algo, no lo pongas\./.test(await hoja.innerText()) && !/suponemos/.test(await hoja.innerText()), await hoja.innerText());

    comprobar('ningún error en la página', errores.length === 0, errores.join(' | '));
  } finally {
    await navegador?.close();
    await vite?.close();
    borrarTemporales();
    await servidor.detener();
  }
}

await main().catch((error) => {
  console.error(limpio(error?.stack ?? error).split('\n').slice(0, 12).join('\n'));
  process.exitCode = 1;
});
if (fallos.length) {
  console.log(`\n${fallos.length} comprobación(es) fallaron.`);
  process.exitCode = 1;
}
resumirMotor(comprobaciones, PASOS);
