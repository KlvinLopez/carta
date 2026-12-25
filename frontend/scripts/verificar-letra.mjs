#!/usr/bin/env node
/**
 * El panel con la letra grande y en un teléfono angosto (T-4.88), contra uvicorn con dos workers. Google y Firebase se
 * simulan: nada sale a internet.
 *
 *   npm --prefix frontend ci
 *   node frontend/scripts/verificar-letra.mjs              # comprueba
 *   node frontend/scripts/verificar-letra.mjs <carpeta>    # además guarda capturas de la barra y la tabla
 *
 * A 320, 375 y 390 px, con la letra al 100 % y al 200 % (la del navegador, no el zoom):
 * - **comprueba** la barra de secciones y la tabla de las cuentas: ningún texto encima de otro, partido, fuera de su
 *   botón o celda ni de la pantalla (se comparan las cajas de los textos: el `scrollWidth` de la página no ve dos rótulos
 *   encimados), cada sección de 44 px o más y la barra sin tapar lo último;
 * - **apunta**, sin ponerse en rojo, lo mismo en las demás pantallas del panel: son de otras tareas.
 *
 * Las cuentas de la tarjeta se contestan fijas y grandes: la medida no depende del día ni de la semilla.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { abrirNavegador, decir, esperarA, limpio, prepararServidor, resumirMotor, SLUG, WEBKIT } from './comun.mjs';
import { construir } from './construccion.mjs';
import { CORREO_DE_LA_DUENA, POLITICA_DE_ACCESO, proveedor, PROVEEDOR_FALSO, tokenDeDuena } from './frente.mjs';
import { DE_GOOGLE_CODIGO } from './google.mjs';

const CAPTURAS = process.argv[2] ? resolve(process.argv[2]) : null;
const ANCHOS = [320, 375, 390];
const LETRAS = [100, 200];
const ALTO = 844;

const fallos = [];
let corridos = 0;
/** Cuántos pasos corre este guion, corridos más saltados: si no salen éstos, está en rojo. Quien añade uno, cambia el número. */
const PASOS = 45;
function comprobar(nombre, condicion, detalle = '') {
  corridos += 1;
  decir(`  ${condicion ? '✓' : '✗'} ${nombre}${!condicion && detalle ? ` — ${detalle}` : ''}`);
  if (!condicion) fallos.push(nombre);
}

// ── Las cuentas, fijas ───────────────────────────────────────────────────────────────────────────────────────────

const periodo = (desde, mesas, comensales, comandas) => ({ desde, hasta: '2026-11-18', mesas, comensales, comandas });
const RESUMEN = { zona_horaria: 'America/Mexico_City', hoy: periodo('2026-11-18', 38, 112, 96), semana: periodo('2026-11-16', 254, 1043, 812), metricas: null };

// ── Medir ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** La letra del navegador: lo de `capturas-comensal.mjs`, por el DOM porque la política del panel veta un `<style>`. */
const ponerLetra = (pagina, letra) =>
  pagina.evaluate((pct) => document.documentElement.style.setProperty('font-size', `${pct}%`, 'important'), letra);

/**
 * Ancho y letra, y se espera a que la página se quede quieta. Con menos movimiento `base.css` deja toda transición en
 * 1 ms, también la del tamaño de letra, que así baja un nivel del árbol por cuadro: con dos cuadros se medía la de antes.
 */
async function acomodar(pagina, ancho, letra) {
  await pagina.setViewportSize({ width: ancho, height: ALTO });
  await ponerLetra(pagina, letra);
  await pagina.evaluate(async () => {
    await document.fonts.ready;
    const cuadro = () => new Promise((listo) => requestAnimationFrame(listo));
    const enMarcha = () => document.getAnimations().some((a) => a.playState !== 'finished' && a.effect.getComputedTiming().iterations !== Infinity);
    for (let i = 0; i < 120; i++) {
      await cuadro();
      await cuadro();
      if (!enMarcha()) break;
    }
    scrollTo(0, 0);
  });
}

/**
 * Los textos a la vista dentro de `raiz`, comparados entre sí y con sus cajas. Cada falta, en una frase con sus px:
 * encimados (dos textos en el mismo sitio), partidos (una palabra en dos renglones), fuera de su botón, enlace o celda,
 * fuera de la pantalla y cortados (con puntos suspensivos o recortados).
 */
const faltasEn = (pagina, raiz) =>
  pagina.evaluate((selector) => {
    const ancho = document.documentElement.clientWidth;
    const redondo = (n) => Math.round(n);
    const escondido = (el) => {
      if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return true;
      const caja = el.getBoundingClientRect();
      return caja.width <= 1 || caja.height <= 1; // lo que sólo oye el lector de pantalla
    };
    const trozos = [];
    const partidos = [];
    const base = document.querySelector(selector);
    if (!base) return null;
    const paseo = document.createTreeWalker(base, NodeFilter.SHOW_TEXT);
    for (let nodo = paseo.nextNode(); nodo; nodo = paseo.nextNode()) {
      const el = nodo.parentElement;
      if (!el || el.closest('svg, select, option') || escondido(el)) continue;
      for (const palabra of nodo.data.matchAll(/\S+/g)) {
        const rango = document.createRange();
        rango.setStart(nodo, palabra.index);
        rango.setEnd(nodo, palabra.index + palabra[0].length);
        const cajas = [...rango.getClientRects()].filter((c) => c.width > 0.5);
        // Un guion propio («auto-servicio») puede partir: no es cortar una palabra.
        if (cajas.length > 1 && !palabra[0].includes('-') && new Set(cajas.map((c) => redondo(c.top))).size > 1) partidos.push(`«${palabra[0]}»`);
        for (const c of cajas) trozos.push({ nodo, el, texto: palabra[0], l: c.left, r: c.right, t: c.top, b: c.bottom });
      }
    }
    const encimados = new Map();
    for (let i = 0; i < trozos.length; i++) {
      for (let j = i + 1; j < trozos.length; j++) {
        const a = trozos[i];
        const b = trozos[j];
        if (a.nodo === b.nodo) continue;
        const dx = Math.min(a.r, b.r) - Math.max(a.l, b.l);
        const dy = Math.min(a.b, b.b) - Math.max(a.t, b.t);
        if (dx > 1 && dy > 0.3 * Math.min(a.b - a.t, b.b - b.t)) encimados.set(`«${a.texto}» y «${b.texto}»`, redondo(dx));
      }
    }
    const salidos = new Map();
    const fuera = new Map();
    for (const t of trozos) {
      const caja = t.el.closest('a, button, th, td, label, li')?.getBoundingClientRect();
      const sobra = caja ? Math.max(caja.left - t.l, t.r - caja.right) : 0;
      if (sobra > 1) salidos.set(`«${t.texto}»`, redondo(sobra));
      const lejos = Math.max(-t.l, t.r - ancho);
      if (lejos > 1) fuera.set(`«${t.texto}»`, redondo(lejos));
    }
    const cortados = [];
    for (const el of [base, ...base.querySelectorAll('*')]) {
      if (el.closest('select') || escondido(el) || !el.textContent.trim()) continue;
      const estilo = getComputedStyle(el);
      const recorta = estilo.overflowX !== 'visible' && estilo.overflowX !== 'auto' && estilo.overflowX !== 'scroll';
      const sobra = el.scrollWidth - el.clientWidth;
      if (recorta && sobra > 1) cortados.push(`«${el.textContent.trim().slice(0, 30)}» ${sobra} px`);
    }
    const lista = (mapa, que) => (mapa.size ? [`${que} ${[...mapa].map(([k, px]) => `${k} ${px} px`).join(', ')}`] : []);
    return [
      ...lista(encimados, 'encimados:'),
      ...(partidos.length ? [`partidos: ${[...new Set(partidos)].join(', ')}`] : []),
      ...lista(salidos, 'se salen de su caja:'),
      ...lista(fuera, 'fuera de la pantalla:'),
      ...(cortados.length ? [`cortados: ${cortados.join(', ')}`] : []),
    ];
  }, raiz);

const NAV = 'nav[aria-label="Secciones del panel"]';
const TABLA = 'table[aria-label="Tu restaurante hoy y esta semana"]';

/** Cuánto separa, como poco, a dos nombres de un mismo renglón: sin separación se leen como una palabra [supuesto]. */
const ENTRE_NOMBRES = 4;

/** Los cinco enlaces (nombre, su caja y la de su texto) y el tamaño de su letra. */
const barra = (pagina) =>
  pagina.evaluate((selector) => {
    const enlaces = [...document.querySelectorAll(`${selector} a`)];
    return {
      letra: parseFloat(getComputedStyle(enlaces[0]).fontSize),
      enlaces: enlaces.map((a) => {
        const c = a.getBoundingClientRect();
        const rango = document.createRange();
        rango.selectNodeContents(a.lastChild);
        const texto = rango.getBoundingClientRect();
        return { nombre: a.textContent.trim(), ancho: c.width, alto: c.height, arriba: c.top, izquierda: texto.left, derecha: texto.right };
      }),
      altoBarra: document.querySelector(selector).getBoundingClientRect().height,
    };
  }, NAV);

/**
 * Si la barra está al pie de la ventana al llegar y al bajar hasta el final, y cuántos px de lo último del contenido
 * quedan debajo de ella.
 */
const alPie = (pagina) =>
  pagina.evaluate(async (selector) => {
    const barra = document.querySelector(selector);
    const despegada = () => Math.round(Math.abs(barra.getBoundingClientRect().bottom - innerHeight));
    const antes = despegada();
    scrollTo(0, document.documentElement.scrollHeight);
    await new Promise((listo) => requestAnimationFrame(() => requestAnimationFrame(listo)));
    let abajo = 0;
    for (const el of document.querySelector('main').querySelectorAll('*')) {
      // Sólo lo que se lee o se toca: el relleno del final no es contenido.
      const propio = [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.data.trim());
      if (!propio && !el.matches('a, button, input, select, textarea, img, svg')) continue;
      if (!el.checkVisibility({ visibilityProperty: true })) continue;
      const c = el.getBoundingClientRect();
      if (c.height > 1) abajo = Math.max(abajo, c.bottom);
    }
    return { despegada: Math.max(antes, despegada()), tapado: Math.max(0, Math.round(abajo - barra.getBoundingClientRect().top)) };
  }, NAV);

/**
 * La tabla, en columnas (las tres cuentas en un renglón) o reacomodada (hoy y la semana lado a lado): en las dos, las
 * cifras que no están donde les toca. En columnas, bajo su cuenta y en el renglón de su periodo; reacomodada, en la
 * columna de su periodo, debajo de su cuenta y antes de la siguiente.
 */
const cifrasEnSuSitio = (pagina) =>
  pagina.evaluate((selector) => {
    const caja = (el) => el.getBoundingClientRect();
    const centro = (c) => c.left + c.width / 2;
    const cuentas = [...document.querySelectorAll(`${selector} thead th`)].map((th) => ({ nombre: th.textContent, ...caja(th).toJSON() }));
    const columnas = new Set(cuentas.map((c) => Math.round(c.top))).size === 1;
    const mal = [];
    for (const fila of document.querySelectorAll(`${selector} tbody tr`)) {
      const periodo = caja(fila.querySelector('th'));
      fila.querySelectorAll('td').forEach((td, m) => {
        const c = caja(td);
        const cuenta = cuentas[m];
        const siguiente = cuentas[m + 1];
        const bien = columnas
          ? Math.abs(centro(c) - (cuenta.left + cuenta.width / 2)) < 2 && c.top < periodo.bottom && c.bottom > periodo.top
          : Math.abs(centro(c) - centro(periodo)) < 2 && c.top >= cuenta.bottom - 1 && (!siguiente || c.bottom <= siguiente.top + 1);
        if (!bien) mal.push(`${td.textContent} (${cuenta.nombre})`);
      });
    }
    return { columnas, mal };
  }, TABLA);

// ── El panel ─────────────────────────────────────────────────────────────────────────────────────────────────────

async function main() {
  const carpeta = mkdtempSync(join(tmpdir(), 'carta-letra-'));
  const limpiar = () => rmSync(carpeta, { recursive: true, force: true });
  process.on('exit', limpiar);
  let servidor;
  let navegador;
  try {
    const dist = await construir(carpeta, 'hoy');
    const token = tokenDeDuena();
    const google = proveedor({ token, uid: 'duena', dominios: ['panel.localhost'] });
    servidor = await prepararServidor({ dist, token, entorno: { ...POLITICA_DE_ACCESO } });
    const { origenPanel, sql } = servidor;
    const rid = sql(`select id from restaurante where slug = '${SLUG}'`);
    const mesaId = sql(`select id from mesa where restaurante_id = '${rid}' order by numero limit 1`);

    // Chromium, con las letras a píxel entero, como las pinta la máquina de la CI: son las más anchas («Comensales» mide
    // 78 px y no 75), y así lo que aquí sale en verde no sale allá en rojo.
    navegador = await abrirNavegador(WEBKIT ? undefined : { args: ['--font-render-hinting=full'] });
    const contexto = await navegador.newContext({
      locale: 'es-MX',
      reducedMotion: 'reduce',
      viewport: { width: 390, height: ALTO },
      ...(CAPTURAS && { deviceScaleFactor: 2 }),
      ...(WEBKIT && { serviceWorkers: 'block' }),
    });
    contexto.setDefaultTimeout(20_000);
    // Nada sale a internet: Google y Firebase, simulados; lo demás no contesta.
    await contexto.route(
      (url) => !/^(?:.+\.)?localhost$/.test(url.hostname),
      async (ruta) => {
        const url = new URL(ruta.request().url());
        if (!['identitytoolkit.googleapis.com', 'securetoken.googleapis.com', ...DE_GOOGLE_CODIGO].includes(url.hostname)) return ruta.abort();
        const salida = {
          writeHead(estado, cabeceras = {}) {
            Object.assign(this, { status: estado, headers: cabeceras });
            return this;
          },
          end(cuerpo = '') {
            void ruta.fulfill({ status: this.status, headers: this.headers, body: cuerpo }).catch(() => {});
          },
        };
        return google.atender({ method: ruta.request().method(), url: url.pathname + url.search, headers: { host: url.hostname } }, salida, ruta.request().postData() ?? '');
      },
    );
    await contexto.route('**/api/v1/admin/restaurantes/*/resumen', (ruta) => ruta.fulfill({ json: RESUMEN }));
    const pagina = await contexto.newPage();

    /** Cada pantalla se abre y se mide con las cuatro medidas. `lista` prueba que se abrió. */
    async function recorrer(nombre, ruta, lista, raiz = 'main') {
      await pagina.setViewportSize({ width: 390, height: ALTO });
      await pagina.goto(`${origenPanel}${ruta}`);
      const abrio = await lista(pagina).waitFor().then(() => true, () => false);
      comprobar(`${nombre}: se abre`, abrio);
      if (!abrio) return;
      for (const ancho of ANCHOS) {
        for (const letra of LETRAS) {
          await acomodar(pagina, ancho, letra);
          const faltas = await faltasEn(pagina, raiz);
          const sobra = await pagina.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          if (sobra > 1) faltas.push(`la página desborda ${sobra} px`);
          if (faltas.length) decir(`  · apunta ${nombre}, ${ancho} px al ${letra} % — ${faltas.join('; ')}`);
        }
      }
      await ponerLetra(pagina, 100);
    }

    const titulo = (texto) => (p) => p.getByRole('heading', { name: texto }).first();

    // El acceso se mide antes de entrar; lo demás, con la sesión de la dueña.
    console.log('1. Entrar');
    await recorrer('el acceso', '/admin/acceso', (p) => p.locator('#correo-acceso'));
    await pagina.setViewportSize({ width: 390, height: ALTO });
    await pagina.locator('#correo-acceso').fill(CORREO_DE_LA_DUENA);
    await pagina.getByRole('button', { name: 'Enviar enlace' }).click();
    await pagina.getByText('Te enviamos un enlace a').waitFor();
    await pagina.goto(`${google.enlaces.at(-1)}?apiKey=${PROVEEDOR_FALSO.VITE_FIREBASE_API_KEY}&oobCode=uno&mode=signIn&lang=es`);
    await pagina.getByRole('heading', { name: 'Menú', exact: true }).waitFor();

    console.log('2. La barra y la tabla');
    await pagina.goto(`${origenPanel}/admin/menu`);
    await pagina.locator(TABLA).getByText('1,043').waitFor();
    // Y la lista: si llega después de bajar al final, «lo último» queda miles de px más abajo (rojo en la CI).
    await pagina.getByRole('button', { name: /^Editar / }).first().waitFor();
    await pagina.locator(`${NAV} a`).nth(4).waitFor();
    if (CAPTURAS) mkdirSync(CAPTURAS, { recursive: true });
    for (const ancho of ANCHOS) {
      for (const letra of LETRAS) {
        const donde = `${ancho} px al ${letra} %`;
        await acomodar(pagina, ancho, letra);
        const { letra: px, enlaces, altoBarra } = await barra(pagina);
        comprobar(`${donde}: la letra está al ${letra} %`, Math.abs(px - (12 * letra) / 100) < 0.5, `${px} px`);
        if (CAPTURAS) await pagina.screenshot({ path: join(CAPTURAS, `letra-${ancho}x${letra}-arriba.png`) });

        const enBarra = await faltasEn(pagina, NAV);
        for (const [i, e] of enlaces.slice(1).entries()) {
          const antes = enlaces[i];
          const hueco = e.izquierda - antes.derecha;
          if (Math.abs(e.arriba - antes.arriba) < 1 && hueco < ENTRE_NOMBRES) enBarra.push(`pegados: «${antes.nombre}» y «${e.nombre}» (${Math.round(hueco)} px)`);
        }
        comprobar(
          `${donde}: la barra enseña sus cinco nombres enteros, sin encimarse`,
          enlaces.map((e) => e.nombre).join() === 'Menú,Mesas,Personal,Pedidos,Ajustes' && enBarra.length === 0,
          enBarra.join('; '),
        );
        const chicos = enlaces.filter((e) => e.ancho < 44 || e.alto < 44);
        comprobar(`${donde}: cada sección mide 44 px o más`, chicos.length === 0, chicos.map((e) => `${e.nombre} ${e.ancho}×${e.alto}`).join(', '));
        const enTabla = await faltasEn(pagina, TABLA);
        comprobar(`${donde}: la tabla de las cuentas, sin encimarse ni cortarse`, enTabla?.length === 0, enTabla?.join('; '));
        const tabla = await cifrasEnSuSitio(pagina);
        comprobar(`${donde}: cada cifra, con su cuenta y su periodo`, tabla.mal.length === 0, tabla.mal.join(', '));
        if (ancho === 390 && letra === 100) {
          const anchos = enlaces.map((e) => e.ancho);
          comprobar(
            `${donde}: como siempre, la barra en un renglón de 72 px y la tabla en columnas`,
            new Set(enlaces.map((e) => Math.round(e.arriba))).size === 1 && Math.max(...anchos) - Math.min(...anchos) < 1 && Math.abs(altoBarra - 72) < 1 && tabla.columnas,
            `${altoBarra} px; ${anchos.map(Math.round).join(', ')}`,
          );
        }
        const pie = await alPie(pagina);
        comprobar(`${donde}: la barra va al pie de la ventana y no tapa lo último`, pie.despegada <= 1 && pie.tapado === 0, `despegada ${pie.despegada} px, tapa ${pie.tapado} px`);
        if (CAPTURAS) await pagina.screenshot({ path: join(CAPTURAS, `letra-${ancho}x${letra}-abajo.png`) });
      }
    }

    console.log('3. Las demás pantallas (se apunta, no falla)');
    await recorrer('el menú', '/admin/menu', (p) => p.getByRole('button', { name: /^Editar / }).first());
    await recorrer('las mesas', '/admin/mesas', titulo('Mesas'));
    await recorrer('el personal', '/admin/personal', (p) => p.getByRole('button', { name: /^Editar a / }).first());
    await recorrer('los pedidos', '/admin/pedidos', titulo(/Pedidos/));
    await recorrer('una mesa en pedidos', `/admin/pedidos/mesa/${mesaId}`, titulo(/Mesa \d+/));
    await recorrer('los ajustes', '/admin/ajustes', titulo('Ajustes'));
    await recorrer('el alta', '/admin/alta', (p) => p.getByRole('heading').first());
  } finally {
    await navegador?.close();
    await servidor?.detener();
    process.off('exit', limpiar);
    limpiar();
  }

  if (fallos.length) {
    console.log(`\n${fallos.length} comprobación(es) fallaron.`);
    process.exitCode = 1;
    return;
  }
  if (corridos === PASOS) console.log('\nTodo en verde.');
}

await main().catch((error) => {
  console.error(limpio(error?.stack ?? error).split('\n').slice(0, 12).join('\n'));
  process.exitCode = 1;
});
resumirMotor(corridos, PASOS);
