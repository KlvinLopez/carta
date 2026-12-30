#!/usr/bin/env node
/**
 * El panel, el comensal y el personal con la letra grande y en un teléfono angosto (T-4.88, T-4.90, T-4.92, T-4.130), contra
 * uvicorn con dos workers. Google y
 * Firebase se simulan: nada sale a internet.
 *
 *   npm --prefix frontend ci
 *   node frontend/scripts/verificar-letra.mjs              # comprueba
 *   node frontend/scripts/verificar-letra.mjs <carpeta>    # además guarda las capturas, también a 430, 768 y 1100 px
 *
 * A 320, 375 y 390 px, con la letra al 100 % y al 200 % (la del navegador, no el zoom), **comprueba** la barra de
 * secciones, la tabla de las cuentas y cada pantalla y hoja del panel: ningún texto encima de otro, partido, cortado,
 * fuera de su botón o celda ni de la pantalla (se comparan las cajas de los textos: el `scrollWidth` de la página no ve
 * dos rótulos encimados), ningún rótulo pegado al borde de su botón, y ningún control de menos de 44 px ni encimado con otro.
 * Y que **todo texto crezca** con la letra: lo que no, va en `NO_CRECEN` con su motivo (T-4.130). En la barra, además, cada sección de
 * 44 px o más y sin tapar lo último. **Una pantalla u hoja nueva del panel entra en la lista de `main`** y una del comensal,
 * en `letra-comensal.mjs`; una del personal, en `letra-personal.mjs`.
 *
 * **En WebKit** se miden 320 y 390 px (375 lo mide Chromium): los pasos que faltan se saltan diciéndolo, así que el número de
 * pasos es el mismo en los dos motores. El crecimiento de la letra lo mide ahí sólo a 390 px, por el plazo del guion.
 *
 * Las pantallas van en grupos que corren **a la vez**, cada uno con su contexto y su página: tres del panel contra un
 * servidor y los del comensal contra otro (en fila pasaba del minuto en Chromium). Cada grupo junta sus líneas y las dice al
 * terminar.
 *
 * Las cuentas de la tarjeta se contestan fijas y grandes: la medida no depende del día ni de la semilla.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { AGENTE_ANDROID, yaRecibeEnAndroid } from './avisos-de-guion.mjs';
import { abrirNavegador, decir, esperar, limpio, pedir, PersonalDeGuion, prepararServidor, RAIZ, resumirMotor, saltar, SLUG, TEXTOS_ENCENDIDOS, WEBKIT } from './comun.mjs';
import { construir } from './construccion.mjs';
import { CORREO_DE_LA_DUENA, POLITICA_DE_ACCESO, proveedor, PROVEEDOR_FALSO, tokenDeDuena } from './frente.mjs';
import { DE_GOOGLE_CODIGO } from './google.mjs';
import { escenariosDelComensal } from './letra-comensal.mjs';
import { leerTextosPublicados } from './textos-publicados.mjs';
import { escenariosDelPersonal } from './letra-personal.mjs';
import { aceptarPorLaApi, dosAvisos } from './textos-del-panel.mjs';

const CAPTURAS = process.argv[2] ? resolve(process.argv[2]) : null;
const ANCHOS = [320, 375, 390];
const LETRAS = [100, 200];
const ALTO = 844;
/**
 * WebKit tarda seis o siete veces más que Chromium (de 384 a más de 600 s con los mismos pasos, según la máquina que
 * toque; 29 de diciembre de 2026): mide lo más apretado, 320 px al 200 %, y el teléfono común a las dos letras. Lo demás
 * lo mide Chromium.
 */
const omitido = (ancho, letra) => WEBKIT && (ancho === 375 || (ancho === 320 && letra === 100));
const POR_QUE_OMITIDO = 'WebKit mide 320 px al 200 % y 390 px; lo demás lo mide Chromium.';

const fallos = [];
let corridos = 0;
/** Cuántos pasos corre este guion, corridos más saltados: si no salen éstos, está en rojo. Quien añade uno, cambia el número. */
const PASOS = 1010;

// ── Las cuentas, fijas ───────────────────────────────────────────────────────────────────────────────────────────

const periodo = (desde, mesas, comensales, comandas) => ({ desde, hasta: '2026-11-18', mesas, comensales, comandas });
const RESUMEN = { zona_horaria: 'America/Mexico_City', hoy: periodo('2026-11-18', 38, 112, 96), semana: periodo('2026-11-16', 254, 1043, 812), metricas: null };

// ── Medir ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** En qué se va el tiempo (ms sumados entre los grupos, que corren a la vez): se dice al final, para no adivinar. */
const tiempos = { abrir: 0, acomodar: 0, cuadros: 0, crecer: 0, medir: 0 };

/** La letra del navegador: lo de `capturas-comensal.mjs`, por el DOM porque la política del panel veta un `<style>`. */
const ponerLetra = (pagina, letra) =>
  pagina.evaluate((pct) => document.documentElement.style.setProperty('font-size', `${pct}%`, 'important'), letra);

/**
 * Ancho y letra, y se espera a que la página se quede quieta. Con menos movimiento `base.css` deja toda transición en
 * 1 ms, también la del tamaño de letra, que así baja un nivel del árbol por cuadro: con dos cuadros se medía la de antes,
 * y esperar a que bajaran todos era casi todo el tiempo del guion. Mientras se acomoda no hay transiciones.
 */
async function acomodar(pagina, ancho, letra) {
  const desde = Date.now();
  await pagina.evaluate(() => {
    if (document.adoptedStyleSheets.includes(window.sinTransiciones)) return;
    window.sinTransiciones = new CSSStyleSheet();
    window.sinTransiciones.replaceSync('*, *::before, *::after { transition: none !important; }');
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, window.sinTransiciones];
  });
  await pagina.setViewportSize({ width: ancho, height: ALTO });
  await ponerLetra(pagina, letra);
  const vueltas = await pagina.evaluate(async () => {
    await document.fonts.ready;
    const cuadro = () => new Promise((listo) => requestAnimationFrame(listo));
    const enMarcha = () => document.getAnimations().some((a) => a.playState !== 'finished' && a.effect.getComputedTiming().iterations !== Infinity);
    let i = 0;
    do {
      await cuadro();
      await cuadro();
      i += 1;
    } while (enMarcha() && i < 120);
    scrollTo(0, 0);
    return i;
  });
  tiempos.acomodar += Date.now() - desde;
  tiempos.cuadros += 2 * vueltas;
}

/**
 * En las del comensal se pinta todo, también lo lejano (`content-visibility: auto`): sin esto no se mide ni sale en la
 * captura. Una hoja construida, porque la política no admite un `<style>`.
 */
const TODO_PINTADO = () => {
  window.todoPintado = new CSSStyleSheet();
  window.todoPintado.replaceSync('* { content-visibility: visible !important; }');
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, window.todoPintado];
  // Dos cuadros: las consultas de contenedor de lo que nunca se pintó se resuelven al pintarse; medir antes daba rojos
  // que iban y venían.
  return new Promise((listo) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(listo))));
};
const SIN_TODO_PINTADO = () => {
  document.adoptedStyleSheets = document.adoptedStyleSheets.filter((otra) => otra !== window.todoPintado);
};

/**
 * Lo que está mal dentro de `raiz`, en frases con sus px. **Los textos a la vista**, comparados entre sí y con sus cajas:
 * encimados (dos en el mismo sitio), partidos (una palabra en dos renglones; una dirección o un correo, que no caben, sí
 * pueden), fuera de su botón, enlace, celda o renglón, pegados al borde (un botón o enlace con 8 px de relleno o más a
 * los lados deja 8 px o más a cada lado: en la curva de la píldora, menos se ve tocando), fuera de la pantalla, y cortados (recortados, con puntos
 * suspensivos, o la pista de un campo que no cabe en él). **Los controles**: de menos de 44 px (con lo que un `::after`
 * les extiende), encimados entre sí o fuera de la caja que los lleva. Lo que una caja con `overflow: hidden` esconde no
 * cuenta como encimado: sale como cortado.
 *
 * **En las pantallas del comensal** (`comensal`, T-4.92) se mide la pantalla entera: se apaga `content-visibility`
 * mientras se mide, y luego cada caja que desplaza se baja hasta el final, que es donde se ve lo que queda **siempre** bajo
 * una barra. Bajar paso a paso costaba diez veces más y en WebKit no cabía en el plazo del guion. Lo que ahí es a propósito
 * no es una falta, y se distingue por lo que es en el DOM, nunca por su texto:
 *   - lo `inert` (la página bajo una hoja o bajo el platillo) no se ve ni se toca;
 *   - una tira que se desplaza a lo ancho (`flex` en un renglón sin `wrap`: el carrusel, las categorías) lleva cosas fuera
 *     de la vista; una caja que desplaza **sin** ser tira y se sale a lo ancho sí es una falta;
 *   - lo recortado con `-webkit-line-clamp` está recortado de alto a propósito;
 *   - una barra fija o pegada (menos de tres cuartos de la ventana) va sobre lo que se desplaza; la falta es que algo quede
 *     siempre bajo una barra del pie, o que la barra no quepa en la ventana;
 *   - una palabra más ancha que la pantalla entera no puede caber en un renglón: se parte y se lee completa.
 */
const faltasEn = async (pagina, raiz, comensal = false) => {
  if (comensal) await pagina.evaluate(TODO_PINTADO);
  const faltas = await pagina.evaluate(async ({ selector, comensal, conFoco }) => {
    const ancho = document.documentElement.clientWidth;
    const redondo = (n) => Math.round(n);
    const base = document.querySelector(selector);
    if (!base) return null;
    const escondido = (el) => {
      if (comensal && el.closest('[inert]')) return true;
      if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return true;
      // Lo que sólo oye el lector de pantalla: la caja de 1 px, y lo que va dentro de ella aunque mida más.
      for (let de = el; de; de = de.parentElement) {
        const caja = de.getBoundingClientRect();
        if ((caja.width <= 1 || caja.height <= 1) && (de === el || getComputedStyle(de).overflowX !== 'visible')) return true;
      }
      return false;
    };
    const nombreDe = (el) => `«${(el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 30)}»`;
    /** La parte de un rectángulo que las cajas que recortan o desplazan dejan ver. */
    const aLaVista = (el, c) => {
      let { left: l, right: r, top: t, bottom: b } = c;
      for (let de = el; de && de !== base.parentElement; de = de.parentElement) {
        const estilo = getComputedStyle(de);
        const marco = de.getBoundingClientRect();
        // La propia caja no recorta su texto a lo ancho: eso es «cortado», no «escondido».
        if (estilo.overflowX !== 'visible') [l, r] = [Math.max(l, marco.left), Math.min(r, marco.right)];
        // En las del comensal una caja que desplaza no esconde nada a lo alto: se llega bajando, y se mide entero.
        const desplaza = comensal && ['auto', 'scroll'].includes(estilo.overflowY);
        if (estilo.overflowY !== 'visible' && !desplaza) [t, b] = [Math.max(t, marco.top), Math.min(b, marco.bottom)];
      }
      return r - l > 0.5 && b - t > 0.5 ? { l, r, t, b } : null;
    };
    const lienzo = document.createElement('canvas').getContext('2d');
    const anchoDe = (el, texto) => {
      const letra = getComputedStyle(el);
      lienzo.font = `${letra.fontWeight} ${letra.fontSize} ${letra.fontFamily}`;
      return lienzo.measureText(texto).width;
    };
    /** El ancho de lectura de la pantalla u hoja: el de su contenido, sin el relleno. */
    const disponible = (el) => {
      const de = el.closest('[role="dialog"], main') ?? base;
      const e = getComputedStyle(de);
      return de.clientWidth - parseFloat(e.paddingLeft) - parseFloat(e.paddingRight);
    };
    /** Una tira que se desplaza a lo ancho a propósito: un renglón `flex` que no envuelve. */
    const esTira = (el) => {
      const e = getComputedStyle(el);
      return ['auto', 'scroll'].includes(e.overflowX) && e.display.includes('flex') && e.flexDirection === 'row' && e.flexWrap === 'nowrap';
    };
    /** Lo que va en una tira se alcanza desplazándola: no se le pide estar entero a la vista. */
    const enTira = (el) => {
      for (let de = el.parentElement; de; de = de.parentElement) if (esTira(de)) return true;
      return false;
    };
    // Lo que se acumula al bajar: por nombre y, de las medidas, la más grande.
    const encimados = new Map();
    const salidos = new Map();
    const fuera = new Map();
    const pegados = new Map();
    const partidos = new Set();
    const cortados = new Set();
    const chicos = new Set();
    const pisados = new Set();
    const desbordan = [];
    const noCaben = new Set();
    const desplazan = new Set();
    const mayor = (mapa, k, v) => mapa.set(k, Math.max(v, mapa.get(k) ?? 0));

    // La pista de un campo puede llevar su propia letra (`::placeholder`). Se pregunta si este motor la sabe decir.
    const sabeDeLaPista = (() => {
      const hoja = new CSSStyleSheet();
      hoja.replaceSync('.sonda-de-pista::placeholder { font-size: 7px }');
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, hoja];
      const campo = Object.assign(document.createElement('input'), { className: 'sonda-de-pista', placeholder: 'x' });
      document.body.append(campo);
      const si = getComputedStyle(campo, '::placeholder').fontSize === '7px';
      campo.remove();
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((otra) => otra !== hoja);
      return si;
    })();
    /** Las barras fijas o pegadas de ahora: lo que va en una puede ir sobre lo que se desplaza. */
    const barrasDeAhora = () =>
      [...document.querySelectorAll('body *')].filter((el) => {
        if (el.closest('[inert]') || !['fixed', 'sticky'].includes(getComputedStyle(el).position)) return false;
        const c = el.getBoundingClientRect();
        return c.height > 1 && c.height < innerHeight * 0.75;
      });
    const medir = () => {
    const barras = comensal ? barrasDeAhora() : [];
    const barraDe = (el) => {
      for (let de = el; de; de = de.parentElement) if (barras.includes(de)) return de;
      return null;
    };
    const aparte = (a, b) => (barraDe(a) === null) !== (barraDe(b) === null);
    /**
     * Todas las cajas que desplazan a lo alto y recortan a `el`, de dentro hacia fuera. A un `absolute` o `fixed` sólo lo
     * recorta la caja que además lo contiene: la que desplaza sin estar colocada lo deja pintarse fuera.
     */
    const ventanasDe = (el) => {
      const ventanas = [];
      let suelto = null; // cómo salió del flujo lo que se va subiendo, hasta llegar a la caja que lo contiene
      for (let de = el; de && de !== document.body; de = de.parentElement) {
        const e = getComputedStyle(de);
        const contieneTodo = [e.transform, e.translate, e.rotate, e.scale, e.perspective, e.filter, e.backdropFilter].some((v) => v && v !== 'none') || /paint|layout|strict|content/.test(e.contain);
        if (suelto !== null && !contieneTodo && !(suelto === 'absolute' && e.position !== 'static')) continue;
        if (['auto', 'scroll'].includes(e.overflowY) && de.scrollHeight > de.clientHeight + 1) ventanas.push(de);
        suelto = ['absolute', 'fixed'].includes(e.position) ? e.position : null;
      }
      return ventanas;
    };
    /**
     * El alto en que dos cajas se pisan. De las ventanas que no comparten, sólo en lo que dejan ver: lo que una hoja subió
     * por detrás de su encabezado está recortado y no se encima con él (T-4.137).
     */
    const altoCompartido = (a, b, unas, otras) => {
      const marcos = [...unas.filter((v) => !otras.includes(v)), ...otras.filter((v) => !unas.includes(v))].map((v) => v.getBoundingClientRect());
      return Math.min(a.b, b.b, ...marcos.map((m) => m.bottom)) - Math.max(a.t, b.t, ...marcos.map((m) => m.top));
    };
    for (const barra of barras) {
      const c = barra.getBoundingClientRect();
      // Una pegada no sale de su caja: si la caja apenas asoma por abajo, la barra asoma con ella y no es que no quepa.
      const asoma = getComputedStyle(barra).position === 'sticky' && barra.parentElement.getBoundingClientRect().bottom > innerHeight + 1;
      if (c.top < -1 || (c.bottom > innerHeight + 1 && !asoma)) noCaben.add(`una barra de ${redondo(c.height)} px («${barra.textContent.trim().slice(0, 30)}»)`);
    }
    const trozos = [];
    const paseo = document.createTreeWalker(base, NodeFilter.SHOW_TEXT);
    for (let nodo = paseo.nextNode(); nodo; nodo = paseo.nextNode()) {
      const el = nodo.parentElement;
      if (!el || el.closest('svg, select, option, textarea') || escondido(el)) continue;
      for (const palabra of nodo.data.matchAll(/\S+/g)) {
        const rango = document.createRange();
        rango.setStart(nodo, palabra.index);
        rango.setEnd(nodo, palabra.index + palabra[0].length);
        const cajas = [...rango.getClientRects()].filter((c) => c.width > 0.5);
        // Un guion propio («auto-servicio») puede partir, y una dirección o un correo también: no es cortar una palabra.
        const puede = /-|@|:\/\/|\/\w|\w\.[a-z]{2,}(\/|$)/i.test(palabra[0]);
        const visibles = cajas.flatMap((c) => {
          const v = aLaVista(el, c);
          return v ? [{ ...v, alto: c.height }] : [];
        });
        if (cajas.length > 1 && !puede && new Set(cajas.map((c) => redondo(c.top))).size > 1) {
          // Del comensal sólo lo que se ve y cabría entero en un renglón con otro acomodo; en un título, una palabra de
          // largo corriente (12 letras o menos) cabe siempre con otro tamaño: no se parte.
          const deTitulo = el.closest('h1, h2, h3') !== null && palabra[0].length <= 12;
          if (!comensal || (visibles.length > 0 && (deTitulo || anchoDe(el, palabra[0]) <= disponible(el) - 16))) partidos.add(`«${palabra[0]}»`);
        }
        const ventanas = ventanasDe(el);
        for (const v of visibles) trozos.push({ nodo, el, ventanas, texto: palabra[0], ...v });
      }
    }
    for (let i = 0; i < trozos.length; i++) {
      for (let j = i + 1; j < trozos.length; j++) {
        const a = trozos[i];
        const b = trozos[j];
        if (a.nodo === b.nodo || (comensal && aparte(a.el, b.el))) continue;
        const dx = Math.min(a.r, b.r) - Math.max(a.l, b.l);
        const dy = altoCompartido(a, b, a.ventanas, b.ventanas);
        // Contra el alto entero del texto: el que asoma por el borde de la ventana no se «encima» con el renglón de arriba.
        if (dx > 1 && dy > 0.3 * Math.min(a.alto, b.alto)) mayor(encimados, `«${a.texto}» y «${b.texto}»`, redondo(dx));
      }
    }
    for (const t of trozos) {
      const control = t.el.closest('a, button, th, td, label, li');
      let renglon = t.el;
      while (renglon !== base && getComputedStyle(renglon).display === 'inline') renglon = renglon.parentElement;
      for (const marco of [control, renglon]) {
        if (!marco) continue;
        const caja = marco.getBoundingClientRect();
        const sobra = Math.max(caja.left - t.l, t.r - caja.right);
        if (sobra > 1) mayor(salidos, `«${t.texto}»`, redondo(sobra));
      }
      const mando = t.el.closest('a, button');
      if (mando && base.contains(mando)) {
        const relleno = getComputedStyle(mando);
        const caja = mando.getBoundingClientRect();
        const aire = Math.min(t.l - caja.left, caja.right - t.r);
        // Sólo lo que promete aire: una sección de la barra lleva 4 px y sus nombres los separa su propio paso.
        if (parseFloat(relleno.paddingLeft) >= 8 && parseFloat(relleno.paddingRight) >= 8 && aire < 7.5) {
          pegados.set(`«${t.texto}»`, Math.min(redondo(aire), pegados.get(`«${t.texto}»`) ?? 8));
        }
      }
      const lejos = Math.max(-t.l, t.r - ancho);
      if (lejos > 1) mayor(fuera, `«${t.texto}»`, redondo(lejos));
    }

    for (const el of [base, ...base.querySelectorAll('*')]) {
      if (el.closest('select, svg') || escondido(el)) continue;
      const estilo = getComputedStyle(el);
      if (el.matches('input, select')) {
        const pista = !el.matches('select') && !el.value;
        const texto = el.matches('select')
          ? el.selectedOptions[0]?.text
          : ['text', 'search', 'email', 'tel', 'number', 'password'].includes(el.type) && (pista ? sabeDeLaPista && el.placeholder : el.value.length <= 6 && el.value);
        if (texto) {
          const letra = pista ? getComputedStyle(el, '::placeholder') : estilo;
          lienzo.font = `${letra.fontWeight} ${letra.fontSize} ${letra.fontFamily}`;
          const flecha = el.matches('select') && estilo.appearance !== 'none' ? 16 : 0;
          // No `clientWidth`: en un campo, Chromium ya le quita el relleno y WebKit no.
          const relleno = ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'].reduce((suma, lado) => suma + parseFloat(estilo[lado]), 0);
          const sobra = lienzo.measureText(texto).width - (el.offsetWidth - relleno - flecha);
          if (sobra > 1) cortados.add(`${el.matches('select') ? 'lo elegido' : 'en el campo'} «${texto}» ${redondo(sobra)} px`);
        }
        continue;
      }
      if (!el.textContent.trim()) continue;
      // Lo que se lee (sin lo que no se pinta, como `<noscript>`).
      const dicho = ((comensal && el.innerText) || el.textContent).trim().replace(/\s+/g, ' ').slice(0, 30);
      const recorta = (eje) => ['hidden', 'clip'].includes(eje);
      const ancho_ = el.scrollWidth - el.clientWidth;
      if (recorta(estilo.overflowX) && ancho_ > 1) cortados.add(`«${dicho}» ${ancho_} px`);
      const alto = el.scrollHeight - el.clientHeight;
      // Lo que rebasa por abajo el rabillo de una «j» (menos de 0.1 em) no es un renglón cortado; lo de `line-clamp`, tampoco.
      const aPosta = comensal && !['', 'none'].includes(estilo.webkitLineClamp ?? '');
      if (!aPosta && recorta(estilo.overflowY) && alto > Math.max(2, 0.1 * parseFloat(estilo.fontSize))) cortados.add(`«${dicho}» ${alto} px de alto`);
    }

    // ── Controles ────────────────────────────────────────────────────────────────────────────────────────────────
    const masAlla = (el) => {
      const { content, position, top, bottom, left, right } = getComputedStyle(el, '::after');
      if (content === 'none' || position !== 'absolute') return [0, 0];
      const mas = (v) => Math.max(0, -parseFloat(v) || 0);
      return [mas(left) + mas(right), mas(top) + mas(bottom)];
    };
    const controles = [...base.querySelectorAll('a[href], button, input, select, textarea')].filter(
      (el) => !escondido(el) && !(el.matches('input[type="checkbox"], input[type="radio"]') && el.closest('label')),
    );
    for (const el of controles) {
      const c = el.getBoundingClientRect();
      const [ex, ey] = masAlla(el);
      if (c.width + ex < 43.5 || c.height + ey < 43.5) chicos.add(`${nombreDe(el)} ${redondo(c.width + ex)}×${redondo(c.height + ey)}`);
    }
    const sueltos = controles.filter((el) => getComputedStyle(el).position !== 'absolute');
    for (let i = 0; i < sueltos.length; i++) {
      for (let j = i + 1; j < sueltos.length; j++) {
        if (sueltos[i].contains(sueltos[j]) || sueltos[j].contains(sueltos[i])) continue;
        if (comensal && aparte(sueltos[i], sueltos[j])) continue;
        // Lo que ya salió de la zona que desplaza no está encima de nada.
        const [a, b] = [sueltos[i], sueltos[j]].map((el) => aLaVista(el, el.getBoundingClientRect()));
        if (!a || !b) continue;
        const dx = Math.min(a.r, b.r) - Math.max(a.l, b.l);
        const dy = altoCompartido(a, b, ventanasDe(sueltos[i]), ventanasDe(sueltos[j]));
        if (dx > 1 && dy > 1) pisados.add(`${nombreDe(sueltos[i])} y ${nombreDe(sueltos[j])} ${redondo(dx)}×${redondo(dy)}`);
      }
    }
    // Lo que sobresale de la caja que lo lleva (un botón más ancho que su tarjeta, sin salirse de la pantalla). Se
    // toleran los márgenes negativos de la «×» y del asa; se dice sólo el de más afuera.
    const conTexto = [...base.querySelectorAll('*')].filter((el) => !el.closest('svg, select') && !escondido(el) && getComputedStyle(el).position !== 'absolute');
    if (comensal) {
      for (const el of conTexto) {
        const e = getComputedStyle(el);
        if (!['auto', 'scroll'].includes(e.overflowX) || esTira(el)) continue;
        const sobra = el.scrollWidth - el.clientWidth;
        if (sobra > 1) desplazan.add(`${nombreDe(el)} ${sobra} px`);
      }
    }
    for (const el of conTexto) {
      const padre = el.parentElement;
      if (padre === null || getComputedStyle(padre).display === 'contents' || desbordan.some(([d]) => d.contains(el))) continue;
      if (comensal && esTira(padre)) continue;
      const c = el.getBoundingClientRect();
      const p = padre.getBoundingClientRect();
      const sobra = Math.max(p.left - c.left, c.right - p.right);
      if (sobra > 10) desbordan.push([el, `${nombreDe(el)} ${redondo(sobra)} px`]);
    }
    };

    /**
     * Lo que queda **siempre** bajo una barra del pie: con cada caja bajada hasta el final, lo que todavía esté debajo ya no
     * puede subir más. De una hoja sólo se baja lo suyo; lo de una tira se alcanza desplazándola.
     */
    const bajoElPie = () => {
      const enHoja = base.closest('[role="dialog"]') !== null;
      const cajas = (enHoja ? [base, ...base.querySelectorAll('*')] : [document.scrollingElement, ...document.querySelectorAll('body *')]).filter(
        (el) => !el.closest('[inert]') && (el === document.scrollingElement || ['auto', 'scroll'].includes(getComputedStyle(el).overflowY)),
      );
      for (const caja of cajas) caja.scrollTop = caja.scrollHeight;
      const barras = barrasDeAhora();
      const alPie = barras
        .map((barra) => ({ barra, c: barra.getBoundingClientRect() }))
        .filter(({ c }) => c.bottom >= innerHeight - 40 && c.top > innerHeight * 0.2);
      const debajo = new Set();
      const mirar = (el, c, nombre) => {
        if (barras.some((barra) => barra.contains(el)) || enTira(el) || !aLaVista(el, c)) return;
        if (alPie.some(({ c: m }) => c.bottom > m.top + 2 && c.top < m.bottom && c.right > m.left && c.left < m.right)) debajo.add(nombre);
      };
      const paseo = document.createTreeWalker(base, NodeFilter.SHOW_TEXT);
      for (let nodo = paseo.nextNode(); alPie.length && nodo; nodo = paseo.nextNode()) {
        const el = nodo.parentElement;
        if (!el || el.closest('svg, select, option, textarea') || escondido(el)) continue;
        for (const palabra of nodo.data.matchAll(/\S+/g)) {
          const rango = document.createRange();
          rango.setStart(nodo, palabra.index);
          rango.setEnd(nodo, palabra.index + palabra[0].length);
          const c = rango.getBoundingClientRect();
          if (c.width > 0.5) mirar(el, c, `«${palabra[0]}»`);
        }
      }
      if (alPie.length) {
        for (const el of base.querySelectorAll('a[href], button, input, select, textarea')) {
          if (!escondido(el)) mirar(el, el.getBoundingClientRect(), nombreDe(el));
        }
      }
      for (const caja of cajas) caja.scrollTop = 0;
      return [...debajo];
    };

    /**
     * El anillo de selección (`box-shadow` con extensión y sin desenfoque) y el de foco (`outline`) caben enteros en toda
     * caja que recorta. El de foco se mira enfocando, uno por uno, los controles de la hoja abierta, y sólo en Chromium: en
     * WebKit el guion ya es el que más pesa de los que corren a la vez, y la geometría es el mismo CSS.
     */
    const anillosCortados = () => {
      const deSombra = (el) => {
        const sombra = getComputedStyle(el).boxShadow;
        if (sombra === 'none') return 0;
        return Math.max(0, ...sombra.split(/,(?![^(]*\))/).map((una) => {
          const [, , desenfoque, extension] = (una.match(/-?[\d.]+px/g) ?? []).map(parseFloat);
          return !una.includes('inset') && desenfoque === 0 ? extension : 0;
        }));
      };
      const deFoco = (el) => {
        const e = getComputedStyle(el);
        return e.outlineStyle === 'none' || e.opacity === '0' ? 0 : Math.max(0, parseFloat(e.outlineOffset) + parseFloat(e.outlineWidth));
      };
      const cortados = new Map();
      const mirar = (el, anillo, cual) => {
        const c = el.getBoundingClientRect();
        for (let caja = el.parentElement; anillo > 0 && caja && caja !== document.body; caja = caja.parentElement) {
          const e = getComputedStyle(caja);
          if (e.overflowX === 'visible' && e.overflowY === 'visible') continue;
          const r = caja.getBoundingClientRect();
          const izquierda = r.left + caja.clientLeft;
          const derecha = izquierda + caja.clientWidth;
          // A lo ancho, sólo de lo que se ve entero: lo que una tira dejó fuera se alcanza desplazándola.
          const entero = c.left >= izquierda - 1 && c.right <= derecha + 1;
          const aLoAncho = entero ? Math.max(izquierda - (c.left - anillo), c.right + anillo - derecha) : 0;
          // A lo alto, contra todo lo que la caja puede desplazar, no contra lo que enseña ahora.
          const desde = c.top - r.top - caja.clientTop + caja.scrollTop;
          const aLoAlto = Math.max(anillo - desde, desde + c.height + anillo - Math.max(caja.scrollHeight, caja.clientHeight));
          const sobra = Math.max(aLoAncho, aLoAlto);
          if (sobra > 0.75) mayor(cortados, `${nombreDe(el)} (${cual})`, redondo(sobra));
        }
      };
      for (const el of [base, ...base.querySelectorAll('*')]) {
        const extension = deSombra(el);
        if (extension > 0 && !el.closest('[inert], svg') && !escondido(el)) mirar(el, extension, 'selección');
      }
      // La raíz puede ser toda la página (las del comensal) con la hoja abierta encima.
      const hoja = base.closest('[role="dialog"]') ?? [...base.querySelectorAll('[role="dialog"]')].find((una) => !una.closest('[inert]'));
      const controles = hoja && conFoco
        ? [...hoja.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]')].filter((el) => !escondido(el))
        : [];
      const antes = document.activeElement;
      const teniaAnillo = antes?.matches(':focus-visible') ?? false;
      let conAnillo = 0;
      for (const el of controles) {
        el.focus({ preventScroll: true, focusVisible: true });
        if (document.activeElement !== el || !el.matches(':focus-visible')) continue;
        conAnillo += 1;
        mirar(el, Math.max(deFoco(el), deSombra(el)), 'foco');
      }
      // El foco se devuelve como estaba: las capturas no cambian por haber mirado.
      document.activeElement?.blur();
      antes?.focus({ preventScroll: true, focusVisible: teniaAnillo });
      return { cortados, sinFoco: controles.length > 0 && conAnillo === 0 };
    };

    medir();
    const tapados = comensal ? bajoElPie() : [];
    const anillos = anillosCortados();

    const lista = (mapa, que) => (mapa.size ? [`${que} ${[...mapa].map(([k, px]) => `${k} ${px} px`).join(', ')}`] : []);
    const suelta = (cosas, que) => (cosas.length ? [`${que} ${[...new Set(cosas)].join(', ')}`] : []);
    return [
      ...lista(encimados, 'encimados:'),
      ...suelta([...partidos], 'partidos:'),
      ...lista(salidos, 'se salen de su caja:'),
      ...lista(pegados, 'pegados al borde de su botón, con'),
      ...lista(fuera, 'fuera de la pantalla:'),
      ...suelta([...cortados], 'cortados:'),
      ...suelta([...chicos], 'menos de 44 px:'),
      ...suelta([...pisados], 'controles encimados:'),
      ...suelta(desbordan.map(([, t]) => t), 'sobresalen:'),
      ...suelta([...desplazan], 'se desplazan a lo ancho:'),
      ...suelta([...noCaben], 'no caben en la ventana:'),
      ...suelta(tapados.slice(0, 12), 'siempre tapados:'),
      ...lista(anillos.cortados, 'anillos cortados:'),
      ...suelta(anillos.sinFoco ? ['ningún control de la hoja enseñó su anillo'] : [], 'no se pudo mirar el foco:'),
    ];
  }, { selector: raiz, comensal, conFoco: !WEBKIT });
  if (comensal) await pagina.evaluate(SIN_TODO_PINTADO);
  return faltas;
};

// ── Que cada texto crezca (T-4.130) ──────────────────────────────────────────────────────────────────────────────

/** Crece «con la letra» lo que al 200 % mide al menos un cuarto más que al 100 % [supuesto]: un tope en `vw` puede frenar. */
const CRECE = 1.25;
/** Lo que no crece a propósito, por lo que es en el DOM, y por qué. Corta: cada renglón nuevo dice su motivo. */
const NO_CRECEN = [
  { selector: '[data-testid="iniciales"]', motivo: 'las iniciales van en un círculo de tamaño fijo (Avatar)' },
];

/**
 * Con la letra al 100 % apunta la de cada texto y campo a la vista de toda la página; con la grande (`crece` contra eso)
 * dice cuáles no crecieron. Todo en una sola ida a la página, y con todo pintado: lo que `content-visibility` salta
 * conserva el estilo de la medida anterior.
 */
const crecimiento = async ({ excepciones, crece, apuntar }) => {
  const todo = new CSSStyleSheet();
  todo.replaceSync('* { content-visibility: visible !important; }');
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, todo];
  await new Promise((listo) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(listo))));
  const letraDe = (el) => parseFloat(getComputedStyle(el).fontSize);
  let quietos = [];
  if (apuntar) {
    const suyos = [...document.body.querySelectorAll('*')].filter(
      (el) =>
        !el.closest('svg, [inert]') &&
        !excepciones.some((selector) => el.matches(selector)) &&
        (el.matches('input:not([type="hidden"], [type="range"], [type="checkbox"], [type="radio"], [type="file"]), textarea, select') || [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.data.trim())) &&
        el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
        el.getBoundingClientRect().width > 1,
    );
    window.letraDeAntes = suyos.map((el) => ({ el, px: letraDe(el) }));
  } else {
    quietos = (window.letraDeAntes ?? []).flatMap(({ el, px }) => {
      const ahora = letraDe(el);
      if (!el.isConnected || ahora >= px * crece) return [];
      const dice = el.textContent.trim() || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.tagName.toLowerCase();
      return [`«${dice.replace(/\s+/g, ' ').slice(0, 30)}» ${px}→${ahora} px`];
    });
  }
  document.adoptedStyleSheets = document.adoptedStyleSheets.filter((otra) => otra !== todo);
  return quietos;
};
/** WebKit mide el crecimiento sólo a 390 px (un tope en `vw` a 320 lo ve Chromium): en los tres anchos no cabía en el plazo. */
const mideElCrecimiento = (ancho) => !WEBKIT || ancho === 390;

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

/**
 * La medida de lo encimado, sobre una página hecha para eso: sin estos tres casos, un cambio en `ventanasDe` puede callar un
 * encimado de verdad o inventar uno sin que ninguna pantalla lo diga (T-4.137).
 */
async function comprobarLaMedida({ pagina, titulo, comprobar }) {
  titulo('0. La medida de lo encimado');
  const medirPagina = async (cuerpo, subir = 0) => {
    await pagina.setContent(`<!doctype html><meta charset="utf-8"><body style="margin:0;font:16px/20px sans-serif"><div id="medida">${cuerpo}</div></body>`);
    await pagina.evaluate((px) => {
      for (const caja of document.querySelectorAll('[data-sube]')) caja.scrollTop = px;
    }, subir);
    return (await faltasEn(pagina, '#medida', true)).join('; ');
  };
  const hoja = (dentro) => `<header style="height:44px"><button style="width:120px;height:44px;border:0">Cerrar</button></header><div data-sube style="overflow-y:auto;height:200px">${dentro}<div style="height:400px"></div></div>`;
  const subido = await medirPagina(hoja('<p style="margin:0">Subido</p>'), 25);
  comprobar('lo que una hoja subió detrás de su encabezado no se encima con él', !/encimad/.test(subido), subido);
  const campo = await medirPagina(hoja('<textarea style="display:block;width:200px;height:60px;margin:0">uno\ndos\ntres\ncuatro\ncinco</textarea>'), 40);
  comprobar('un campo con desplazamiento propio, subido igual, tampoco', !/encimad/.test(campo), campo);
  const suelto = await medirPagina('<div style="position:relative"><p style="margin:0;height:30px">Título</p><div style="overflow-y:auto;height:60px"><p style="position:absolute;top:0;left:0;margin:0">Encima</p><div style="height:200px"></div></div></div>');
  comprobar('un texto absoluto pintado sobre el título, fuera de la caja que desplaza, sí cuenta', /encimados: «Título» y «Encima»/.test(suelto), suelto || 'sin faltas');
}

// ── Una ventana ──────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Su contexto, su página y las líneas que dirá al terminar (`decirTodo`): los grupos corren a la vez y sin esto se
 * mezclarían. Cada uno entra con su propia sesión.
 */
async function abrirGrupo({ navegador, google, origenPanel, comensal: delComensal = false }) {
  const lineas = [];
  const titulo = (texto) => lineas.push(texto);
  const comprobar = (nombre, condicion, detalle = '') => {
    corridos += 1;
    lineas.push(`  ${condicion ? '✓' : '✗'} ${nombre}${!condicion && detalle ? ` — ${detalle}` : ''}`);
    if (!condicion) fallos.push(nombre);
  };
  const decirTodo = () => lineas.splice(0).forEach((linea) => decir(linea));

  const contexto = await navegador.newContext({
    locale: 'es-MX',
    reducedMotion: 'reduce',
    viewport: { width: 390, height: ALTO },
    // Con el dedo, como en un teléfono: salen también los botones que sólo tiene un teléfono («Usar este teléfono»).
    hasTouch: true,
    ...(CAPTURAS && { deviceScaleFactor: 2 }),
    // El comensal pone respuestas a mano (`route`), que el service worker no dejaría ver.
    ...((WEBKIT || delComensal) && { serviceWorkers: 'block' }),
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
  // El alta avisa antes de salir de ella; aquí se sale.
  pagina.on('dialog', (d) => void d.accept());

  /** Lo último que la API le contestó a esta página, para el rojo: método, ruta y estado; nunca cuerpos ni cabeceras. */
  const respuestas = [];
  const sinContestar = new Map();
  const deLaApi = (peticion) => {
    const { pathname } = new URL(peticion.url());
    return pathname.startsWith('/api/') ? `${peticion.method()} ${pathname}` : null;
  };
  const anotar = (peticion, estado) => {
    const que = deLaApi(peticion);
    sinContestar.delete(peticion);
    if (que && respuestas.push({ que, estado, en: Date.now() }) > 12) respuestas.shift();
  };
  pagina.on('request', (p) => {
    const que = deLaApi(p);
    if (que) sinContestar.set(p, { que, en: Date.now() });
    // Con la página nueva, lo que pidió la de antes ya no va a contestar; y se apunta, porque parte la lista en dos.
    else if (p.isNavigationRequest() && p.frame() === pagina.mainFrame()) {
      sinContestar.clear();
      if (respuestas.push({ que: 'se cargó la página', estado: '', en: Date.now() }) > 12) respuestas.shift();
    }
  });
  pagina.on('response', (r) => anotar(r.request(), r.status()));
  pagina.on('requestfailed', (p) => anotar(p, 'falló'));

  /**
   * Para entender un rojo que sólo sale en la CI: primero lo que dice cada hoja abierta (van al final del `body`: en el
   * texto de la página no se llega a ellas), después la página y las respuestas, con los segundos que hace de cada una.
   */
  const loQueSeVeia = async () => {
    const enPantalla = await pagina
      .evaluate(() => {
        const dicho = (el) => (el?.innerText ?? '').replace(/\s+/g, ' ').trim();
        const foco = document.activeElement;
        return {
          hojas: [...document.querySelectorAll('[role="dialog"]')].map((hoja) => {
            const nombre = hoja.getAttribute('aria-label') ?? dicho(document.getElementById(hoja.getAttribute('aria-labelledby')));
            const texto = dicho(hoja);
            return { nombre, texto: texto.length > 900 ? `${texto.slice(0, 600)} … ${texto.slice(-300)}` : texto };
          }),
          texto: dicho(document.getElementById('app') ?? document.body).slice(0, 300),
          buscador: document.querySelector('input[type="search"]')?.value ?? null,
          foco: foco && `${foco.tagName.toLowerCase()} ${foco.getAttribute('aria-label') ?? ''}`.trim(),
          filtros: localStorage.getItem('carta:filtros:v1'),
        };
      })
      .then(JSON.stringify)
      .catch((e) => `no se pudo leer (${String(e.message).split('\n')[0]})`);
    const hace = (en) => `${((Date.now() - en) / 1000).toFixed(1)} s`;
    const lista = respuestas.map(({ que, estado, en }) => `${`${que} ${estado}`.trim()} (hace ${hace(en)})`).join(' · ') || 'ninguna';
    const pendientes = [...sinContestar.values()].map(({ que, en }) => `${que} (hace ${hace(en)})`).join(' · ') || 'ninguna';
    return `${enPantalla} · Respuestas de la API: ${lista} · Sin contestar: ${pendientes}`;
  };

  /**
   * Una pantalla u hoja: `abrir` la deja puesta (a 390 px y al 100 %) y se mide en los seis tamaños. `raiz` es lo que se
   * mide: `main`, o la hoja. Con carpeta, deja la captura de cada tamaño y, de las hojas, la hoja entera.
   */
  async function pantalla(nombre, abrir, raiz = 'main', { comensal = false } = {}) {
    await pagina.setViewportSize({ width: 390, height: ALTO });
    await ponerLetra(pagina, 100);
    let error = '';
    const alAbrir = Date.now();
    const abrio = await abrir().then(
      () => true,
      (e) => {
        // La primera línea no dice qué se esperaba: eso va en el registro de la llamada.
        const [primera, ...resto] = String(e.message).replace(/\x1b\[[\d;]*m/g, '').split('\n');
        const registro = resto.map((linea) => linea.trim().replace(/^- /, '')).filter((linea) => linea && linea !== 'Call log:');
        const esperaba = registro.find((linea) => linea.startsWith('waiting for'));
        error = [primera, ...new Set([esperaba, registro.at(-1)].filter(Boolean))].join(' | ');
        return false;
      },
    );
    tiempos.abrir += Date.now() - alAbrir;
    comprobar(`${nombre}: se abre`, abrio, abrio ? '' : `${error} · Se veía: ${await loQueSeVeia()}`);
    if (!abrio) return;
    const archivo = nombre.normalize('NFD').replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/gi, '-').toLowerCase();
    const enHoja = raiz !== 'main' && !comensal;
    const quietos = new Set();
    for (const ancho of ANCHOS) {
      for (const letra of LETRAS) {
        if (omitido(ancho, letra)) {
          saltar(`${nombre}, ${ancho} px al ${letra} %`, POR_QUE_OMITIDO);
          continue;
        }
        await acomodar(pagina, ancho, letra);
        if (mideElCrecimiento(ancho)) {
          const desde = Date.now();
          const opciones = { excepciones: NO_CRECEN.map((e) => e.selector), crece: CRECE, apuntar: letra === 100 };
          for (const uno of await pagina.evaluate(crecimiento, opciones)) quietos.add(uno);
          tiempos.crecer += Date.now() - desde;
        }
        const alMedir = Date.now();
        const faltas = (await faltasEn(pagina, raiz, comensal)) ?? [`no está ${raiz}`];
        tiempos.medir += Date.now() - alMedir;
        const sobra = await pagina.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        if (sobra > 1) faltas.push(`la página desborda ${sobra} px`);
        comprobar(`${nombre}, ${ancho} px al ${letra} %`, faltas.length === 0, faltas.join('; '));
        if (CAPTURAS) await retratar(`${archivo}-${ancho}x${letra}`, enHoja, comensal);
      }
    }
    comprobar(`${nombre}: todo texto crece con la letra`, quietos.size === 0, [...quietos].join(', '));
    // Con la letra normal y más ancho, para comparar antes y después: ahí nada debe moverse.
    if (CAPTURAS) {
      for (const ancho of [430, 768, 1100]) {
        await acomodar(pagina, ancho, 100);
        await retratar(`${archivo}-${ancho}x100`, enHoja, comensal);
      }
    }
    await ponerLetra(pagina, 100);
    await pagina.setViewportSize({ width: 390, height: ALTO });
  }
  /** Una hoja no crece más del 88 % de la ventana: se retrata con una ventana muy alta, para verla entera. */
  async function retratar(archivo, enHoja, comensal) {
    const { width, height } = pagina.viewportSize();
    // Las del comensal también se agrandan, para que las hojas se vean enteras, y se pinta todo lo lejano.
    if (enHoja || comensal) await pagina.setViewportSize({ width, height: 2600 });
    if (comensal) await pagina.evaluate(TODO_PINTADO);
    // La hoja mide en `dvh`: se le dan dos cuadros para volver a medirse antes del retrato.
    await pagina.evaluate(() => new Promise((listo) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(listo, 150)))));
    await pagina.screenshot({ path: join(CAPTURAS, `${archivo}.png`), fullPage: !enHoja });
    if (comensal) await pagina.evaluate(SIN_TODO_PINTADO);
    if (enHoja || comensal) await pagina.setViewportSize({ width, height });
  }

  async function medirBarraYTabla() {
    await pagina.goto(`${origenPanel}/admin/menu`);
    await pagina.locator(TABLA).getByText('1,043').waitFor();
    // Y la lista: si llega después de bajar al final, «lo último» queda miles de px más abajo (rojo en la CI).
    await pagina.getByRole('button', { name: /^Editar / }).first().waitFor();
    await pagina.locator(`${NAV} a`).nth(4).waitFor();
    for (const ancho of ANCHOS) {
      for (const letra of LETRAS) {
        const donde = `${ancho} px al ${letra} %`;
        if (omitido(ancho, letra)) {
          for (const que of ['la letra', 'la barra', 'las secciones', 'la tabla', 'las cifras', 'el pie']) saltar(`${donde}: ${que}`, POR_QUE_OMITIDO);
          continue;
        }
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
  }

  const hoja = pagina.getByRole('dialog');
  /** Más que los 600 ms en que un botón que acaba de aparecer o de moverse no responde (T-4.84). */
  const RATO_MS = 700;
  const ir = async (ruta, lista) => {
    await pagina.goto(new URL(ruta, origenPanel).href);
    await lista.waitFor();
  };
  const tocar = async (boton, lista = hoja) => {
    await boton.click();
    await lista.waitFor();
  };
  const boton = (nombre) => pagina.getByRole('button', { name: nombre });

  return { pagina, titulo, comprobar, decirTodo, pantalla, medirBarraYTabla, ir, tocar, boton, hoja, esperarUnRato: () => esperar(RATO_MS) };
}

// ── El panel ─────────────────────────────────────────────────────────────────────────────────────────────────────

async function main() {
  const carpeta = mkdtempSync(join(tmpdir(), 'carta-letra-'));
  const limpiar = () => rmSync(carpeta, { recursive: true, force: true });
  process.on('exit', limpiar);
  let servidor;
  let servidorComensal;
  let servidorPersonal;
  let navegador;
  try {
    const dist = await construir(carpeta, 'hoy');
    const token = tokenDeDuena();
    const google = proveedor({ token, uid: 'duena', dominios: ['panel.localhost'] });
    // Con la llave de los avisos, Ajustes trae también «Avisos» y «Conectar un iPhone», y «Mesas» del personal, su tarjeta (T-4.71).
    const AVISOS = { AVISOS_LLAVE: randomBytes(32).toString('base64') };
    // Con los textos legales publicados, Personal y Ajustes traen además lo del aviso del equipo (T-4.115).
    servidor = await prepararServidor({ dist, token, entorno: { ...POLITICA_DE_ACCESO, ...TEXTOS_ENCENDIDOS, ...AVISOS } });
    // El del comensal, aparte: lo que hacen sus teléfonos no cambia las pantallas del panel mientras se miden.
    servidorComensal = await prepararServidor({ dist, workers: 1 });
    servidorPersonal = await prepararServidor({ dist, entorno: { ...TEXTOS_ENCENDIDOS, ...AVISOS }, workers: 1 });
    const { origenPanel, sql } = servidor;
    const rid = sql(`select id from restaurante where slug = '${SLUG}'`);
    const mesaId = sql(`select id from mesa where restaurante_id = '${rid}' order by numero limit 1`);
    // Con los términos aceptados la franja no sale (T-4.117): al llegar frena los toques, y se mide en su propia pantalla.
    await aceptarPorLaApi(servidor, rid);

    // Chromium, con las letras a píxel entero, como las pinta la máquina de la CI: son las más anchas («Comensales» mide
    // 78 px y no 75), y así lo que aquí sale en verde no sale allá en rojo.
    navegador = await abrirNavegador(WEBKIT ? undefined : { args: ['--font-render-hinting=full'] });
    if (CAPTURAS) mkdirSync(CAPTURAS, { recursive: true });
    /** El último enlace pedido. Cada código sirve una vez: quien lo abre pone el suyo. */
    const enlaceDelCorreo = (codigo) => `${google.enlaces.at(-1)}?apiKey=${PROVEEDOR_FALSO.VITE_FIREBASE_API_KEY}&oobCode=${codigo}&mode=signIn&lang=es`;
    const nuevoGrupo = () => abrirGrupo({ navegador, google, origenPanel });
    const grupos = [await nuevoGrupo(), await nuevoGrupo(), await nuevoGrupo()];
    // Los que no miden el acceso entran **antes** de empezar: los enlaces del correo van a una sola lista, y el último
    // tiene que ser el del que entra.
    for (const [i, g] of grupos.slice(1).entries()) {
      await g.ir('/admin/acceso', g.pagina.locator('#correo-acceso'));
      await g.pagina.locator('#correo-acceso').fill(CORREO_DE_LA_DUENA);
      await g.tocar(g.boton('Enviar enlace'), g.pagina.getByText('Te enviamos un enlace a'));
      await g.ir(enlaceDelCorreo(`antes-${i}`), g.pagina.getByRole('heading', { name: 'Menú', exact: true }));
    }

    // El acceso se mide antes de entrar; lo demás, con la sesión de la dueña. El alta va en orden, en su grupo.
    const entradaYMenu = async (g) => {
      const { pagina, pantalla, medirBarraYTabla, ir, tocar, boton, hoja, esperarUnRato } = g;
      await comprobarLaMedida(g);
      g.titulo('1. Entrar');
      await pantalla('el acceso', () => ir('/admin/acceso', pagina.getByRole('region', { name: 'Aviso de privacidad' })));
      await pantalla('el acceso con el enlace enviado', async () => {
        await ir('/admin/acceso', pagina.locator('#correo-acceso'));
        await pagina.locator('#correo-acceso').fill(CORREO_DE_LA_DUENA);
        await tocar(boton('Enviar enlace'), pagina.getByText('Te enviamos un enlace a'));
      });
      // El enlace abierto donde no se guardó el correo (otro navegador): pide confirmarlo, y con él se entra.
      const enlace = enlaceDelCorreo('el-que-se-mide');
      await pantalla('el acceso, confirmar el correo', async () => {
        await pagina.evaluate(() => sessionStorage.clear());
        await ir(enlace, boton('Terminar de entrar'));
      });
      await pagina.locator('#correo-confirmar').fill(CORREO_DE_LA_DUENA);
      await boton('Terminar de entrar').click();
      await pagina.getByRole('heading', { name: 'Menú', exact: true }).waitFor();

      g.titulo('2. La barra y la tabla');
      await medirBarraYTabla();

      g.titulo('3. El menú');
      const menu = () => ir('/admin/menu', boton(/^Editar /).first());
      await pantalla('el menú', async () => {
        await menu();
        await pagina.locator(TABLA).getByText('1,043').waitFor();
        await pagina.getByRole('list', { name: 'Platillos por revisar' }).waitFor();
      });
      const editor = async () => {
        await menu();
        await tocar(boton('Editar Guacamole de la casa'));
      };
      await pantalla('el editor de un platillo', editor, '[role="dialog"]');
      await pantalla(
        'la foto del platillo',
        async () => {
          await editor();
          await tocar(hoja.getByRole('button', { name: /^(Cambiar|Agregar) foto$/ }), hoja.getByRole('button', { name: 'Elegir foto' }).or(hoja.getByText('Elegir foto')).first());
        },
        '[role="dialog"]',
      );
      await pantalla(
        'el recorte de la foto',
        async () => {
          await editor();
          await hoja.getByRole('button', { name: /^(Cambiar|Agregar) foto$/ }).click();
          await hoja.locator('input[type="file"]').setInputFiles(join(RAIZ, 'tests', 'fixtures', 'fotos', 'guacamole-de-la-casa.jpg'));
          await hoja.getByRole('img', { name: 'Vista previa de la foto recortada' }).waitFor();
        },
        '[role="dialog"]',
      );
      const conAvisos = async () => {
        await menu();
        await tocar(boton('Agregar platillo').first());
        await hoja.getByRole('textbox', { name: 'Nombre' }).fill('Elote preparado');
        await hoja.getByRole('textbox', { name: 'Precio' }).fill('45');
        await hoja.getByRole('textbox', { name: 'Descripción' }).fill('Con mayonesa y queso');
        await tocar(hoja.getByRole('button', { name: 'Agregar platillo' }), hoja.getByRole('list', { name: 'Avisos de los alérgenos' }).getByRole('listitem').first());
      };
      await pantalla('el editor con avisos de alérgenos', conAvisos, '[role="dialog"]');
      await pantalla(
        'el editor que se contradice',
        async () => {
          await conAvisos();
          const etiqueta = hoja.getByRole('textbox', { name: 'Etiquetas' });
          await etiqueta.fill('Vegano');
          await etiqueta.press('Enter');
          await esperarUnRato();
          await tocar(hoja.getByRole('button', { name: 'Agregar platillo' }), hoja.getByText(/¿Qué es cierto\?/).first());
        },
        '[role="dialog"]',
      );
      await pantalla(
        'descartar los cambios',
        async () => {
          await menu();
          await tocar(boton('Agregar platillo').first());
          await hoja.getByRole('textbox', { name: 'Nombre' }).fill('Elote preparado');
          await tocar(hoja.getByRole('button', { name: 'Cancelar' }), hoja.getByText('¿Descartar los cambios?'));
        },
        '[role="dialog"]',
      );
      await pantalla(
        'la baja de un platillo',
        async () => {
          await menu();
          await tocar(pagina.getByRole('switch', { name: 'Activo: Guacamole de la casa' }));
        },
        '[role="dialog"]',
      );

      g.titulo('4. Los pedidos');
      await pantalla('los pedidos', () => ir('/admin/pedidos', pagina.getByRole('heading', { name: /Pedidos/ }).first()));
      await pantalla('una mesa en pedidos', () => ir(`/admin/pedidos/mesa/${mesaId}`, pagina.getByRole('heading', { name: /Mesa \d+/ }).first()));
    };
    const mesasYPersonal = async (g) => {
      const { pagina, pantalla, ir, tocar, boton, hoja } = g;
      g.titulo('5. Las mesas');
      const mesas = () => ir('/admin/mesas', boton(/^Regenerar código de la mesa/).first());
      await pantalla('las mesas', mesas);
      await pantalla(
        'agregar mesas',
        async () => {
          await mesas();
          await tocar(boton('Agregar mesas').first());
        },
        '[role="dialog"]',
      );
      const regenerar = async () => {
        await mesas();
        await tocar(boton(/^Regenerar código de la mesa/).first());
      };
      await pantalla('regenerar el código', regenerar, '[role="dialog"]');
      await pantalla('las mesas con un código nuevo', async () => {
        await regenerar();
        await tocar(hoja.getByRole('button', { name: 'Regenerar código' }), pagina.getByText(/^Código nuevo para la mesa/));
      });

      g.titulo('6. El personal');
      // Un aparato autorizado y un código esperando: la sección de aparatos se ve entera.
      await PersonalDeGuion.entrar(servidor, { aparato: 'Teléfono de la barra' });
      await pedir(`${servidor.origen}/api/v1/op/aparatos/codigo`, { metodo: 'POST', puerto: servidor.puerto, cabeceras: { 'Content-Type': 'application/json' }, cuerpo: JSON.stringify({ slug: SLUG }) });
      const personal = () => ir('/admin/personal', boton('Editar a Marisol'));
      await pantalla('el personal', async () => {
        await personal();
        await boton('Renombrar Teléfono de la barra').waitFor();
      });
      const hojaDelPersonal = (nombre, que) =>
        pantalla(
          nombre,
          async () => {
            await personal();
            await tocar(que().first());
          },
          '[role="dialog"]',
        );
      await pantalla('el aviso que leerá tu equipo', async () => {
        await personal();
        await tocar(boton('Leer el aviso'), pagina.getByRole('heading', { name: 'En la pantalla del PIN' }));
      });
      await hojaDelPersonal('agregar a una persona', () => boton('Agregar persona'));
      await hojaDelPersonal('editar a una persona', () => boton('Editar a Marisol'));
      await hojaDelPersonal('cambiar un PIN', () => boton('Cambiar el PIN de Marisol'));
      await hojaDelPersonal('dar de baja a una persona', () => boton('Dar de baja a Marisol'));
      await hojaDelPersonal('autorizar un aparato', () => boton('Autorizar un aparato'));
      await hojaDelPersonal('renombrar un aparato', () => boton('Renombrar Teléfono de la barra'));
      await hojaDelPersonal('dar de baja un aparato', () => boton('Dar de baja Teléfono de la barra'));
      await hojaDelPersonal('descartar los códigos', () => boton('Descartar'));
    };
    const ajustesYAlta = async (g) => {
      const { pagina, pantalla, ir, tocar, boton, esperarUnRato } = g;
      g.titulo('7. La franja y los ajustes');
      await pantalla('la franja, con dos cosas que decir', async () => {
        await pagina.route('**/avisos-legales', (r) => r.fulfill({ json: dosAvisos }));
        await ir('/admin/mesas', boton('Acepto'));
      });
      await pantalla('la franja en Pedidos, abierta', async () => {
        await ir('/admin/pedidos', boton('Ver'));
        await esperar(700); // lo que acaba de llegar no atiende un toque
        await tocar(boton('Ver'), boton('Acepto'));
      });
      // Cerrada, con el nombre más largo que cabe en su renglón.
      await pantalla('la franja en Pedidos, cerrada', async () => {
        await pagina.route('**/avisos-legales', (r) => r.fulfill({ json: { ...dosAvisos, avisos: dosAvisos.avisos.slice(0, 1) } }));
        await ir('/admin/pedidos', boton('Ver'));
      });
      await pagina.unroute('**/avisos-legales');
      const ajustes = () => ir('/admin/ajustes', pagina.getByRole('heading', { name: 'Avisos' }));
      await pantalla('los ajustes', async () => {
        await ajustes();
        await boton('Conectar un iPhone').waitFor();
        await pagina.getByRole('link', { name: 'Ir a Mesas' }).or(pagina.getByRole('heading', { name: 'Tus enlaces' })).first().waitFor();
      });
      await pantalla(
        'conectar un iPhone',
        async () => {
          await ajustes();
          await tocar(boton('Conectar un iPhone'));
        },
        '[role="dialog"]',
      );
      await pantalla(
        'dar de baja el restaurante',
        async () => {
          await ajustes();
          await tocar(boton(/^Dar de baja/).last());
        },
        '[role="dialog"]',
      );

      g.titulo('8. El alta');
      const [restaurante, importacionId] = sql(
        `select json_build_object('id', r.id, 'nombre', r.nombre, 'slug', r.slug), i.id from importacion_menu i join restaurante r on r.id = i.restaurante_id where r.id = '${rid}'`,
      ).split('|');
      const lasMesas = servidor.mesas().slice(0, 3).map(({ numero, codigo }) => ({ id: `m${numero}`, numero, capacidad: 4, activa: true, url: `${servidor.origen}/m/${codigo}`, codigo_publico: codigo }));
      const equipo = [
        { id: 'p1', nombre: 'Marisol', rol: 'capitan' },
        { id: 'p2', nombre: 'Juan Carlos Hernández', rol: 'mesero' },
      ];
      /** El asistente en el paso que se pida, como si se reanudara. */
      const alta = async (avance, lista) => {
        // Una página del mismo origen sin la aplicación: deja el alta (que si no reescribe su avance) y no hay un panel a
        // medio abrir que mande al acceso mientras se salta a la siguiente (en WebKit interrumpía la navegación).
        await pagina.goto(`${origenPanel}/health`);
        await pagina.evaluate(([clave, valor]) => (valor ? sessionStorage.setItem(clave, valor) : sessionStorage.removeItem(clave)), [
          'carta.alta.progreso',
          avance && JSON.stringify({ restaurante: JSON.parse(restaurante), importacionId: null, menuCreado: false, mesas: [], equipo: [], ...avance }),
        ]);
        await ir('/admin/alta', lista);
      };
      const paso = (nombre) => pagina.getByRole('heading', { name: nombre });
      await pantalla('el alta, tu restaurante', () => alta(null, boton('Acepto y sigo')));
      await pantalla('el alta, tu carta', () => alta({ paso: 'carta' }, pagina.getByText('Elegir archivo PDF').or(pagina.locator('input[type="file"]')).first()));
      await pantalla('el alta, con un archivo elegido', async () => {
        await alta({ paso: 'carta' }, pagina.locator('input[type="file"]'));
        await pagina.locator('input[type="file"]').setInputFiles({ name: 'carta-de-la-ceiba-de-temporada.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF\n') });
        await boton(/^Subir/).waitFor();
      });
      await pantalla('el alta, la carta leída', () => alta({ paso: 'carta', importacionId }, boton('Revisar mi carta')));
      const revisa = () => alta({ paso: 'revisa', importacionId }, boton('Continuar'));
      // Con lo que el modelo supone de un platillo (T-4.85): la pregunta y sus fichas se miden como lo demás.
      sql(`update importacion_menu set propuestas = jsonb_build_object('iniciado_en', iniciado_en, 'platillos', '[{"categoria":0,"platillo":0,"cosas":["almendra","frutos del mar","pan","queso","ajonjolí","cacahuate"]}]'::jsonb) where id = '${importacionId}'`);
      await pantalla('el alta, la revisión', async () => {
        await revisa();
        await pagina.getByText(/^¿Lleva algo de esto\?/).waitFor();
        await pagina.getByText(/^Marcamos alérgenos en/).waitFor();
      });
      const antesDeSeguir = async () => {
        await revisa();
        // Con algo que decir: el precio que el lector no pudo leer y una descripción que nombra un alérgeno sin marcar.
        const platillos = pagina.getByRole('textbox', { name: 'Platillo', exact: true });
        const filaDe = async (nombre) =>
          platillos.nth(await platillos.evaluateAll((els, n) => els.findIndex((el) => el.value === n), nombre)).locator('xpath=ancestor::li[1]');
        await (await filaDe('Pescado zarandeado')).getByRole('textbox', { name: 'Precio', exact: true }).fill('230');
        await (await filaDe('Guacamole de la casa')).getByLabel('Descripción').evaluate((el) => (el.focus(), el.setSelectionRange(el.value.length, el.value.length)));
        await pagina.keyboard.type(', mayonesa');
        await tocar(boton('Continuar'), pagina.getByRole('group', { name: 'Antes de seguir' }));
      };
      await pantalla('el alta, antes de seguir', antesDeSeguir);
      await pantalla('el alta, confirmar', async () => {
        await antesDeSeguir();
        await esperarUnRato();
        await tocar(boton('Continuar'), boton('Confirmar y crear mi menú'));
      });
      await pantalla('el alta, las mesas', () => alta({ paso: 'mesas' }, paso('¿Cuántas mesas tienes?')));
      await pantalla('el alta, el personal', async () => {
        await alta({ paso: 'personal', mesas: lasMesas }, paso(/^Tu equipo$/));
        await tocar(boton('Leer el aviso'), pagina.getByRole('heading', { name: 'En la pantalla del PIN' }));
      });
      await pantalla('el alta, listo', () => alta({ paso: 'listo', mesas: lasMesas, equipo, menuCreado: true }, paso(/list[oa]/i)));
      // Los ajustes de un Android que ya recibe, con los dos renglones de la batería (T-4.126). Va al final: el teléfono
      // simulado se queda puesto en esta página.
      await pagina.evaluate(() => sessionStorage.removeItem('carta.alta.progreso'));
      await pagina.addInitScript(yaRecibeEnAndroid, AGENTE_ANDROID);
      await pagina.route('**/api/v1/admin/avisos/este', (ruta) => ruta.fulfill({ json: { conectado: true, telefono_id: null } }));
      await pantalla('los ajustes, con avisos en un Android', async () => {
        await ajustes();
        await pagina.getByText(/Batería → Sin restricciones/).waitFor();
      });
    };

    const comensales = escenariosDelComensal(servidorComensal, await leerTextosPublicados(servidorComensal));
    const delComensal = [...comensales, ...escenariosDelPersonal(servidorPersonal)];
    for (let i = 0; i < delComensal.length; i++) grupos.push(await abrirGrupo({ navegador, google, origenPanel, comensal: true }));

    // Si uno se cae, los demás terminan y dicen lo suyo antes de apagar el servidor.
    // En WebKit los del comensal van de uno en uno (T-4.137). A la vez, en la CI sus páginas pintaban 2 cuadros por segundo
    // (mediana) y un toque tardaba 2 s en darse o no llegaba, porque Playwright espera dos cuadros con el botón quieto. En
    // fila pintan 24, abrir la cuenta baja de 2.3 s a 0.4 y el guion tarda unos 40 s más.
    let turno = Promise.resolve();
    const enFila = (correr) => {
      const suyo = turno.then(correr);
      turno = suyo.catch(() => {});
      return suyo;
    };
    const finales = await Promise.allSettled(
      [entradaYMenu, mesasYPersonal, ajustesYAlta, ...delComensal].map((correr, i) => {
        const este = () => correr(grupos[i]).finally(grupos[i].decirTodo);
        return WEBKIT && comensales.includes(correr) ? enFila(este) : este();
      }),
    );
    const caidos = finales.filter((final) => final.status === 'rejected');
    for (const { reason } of caidos.slice(1)) console.error(limpio(reason?.stack ?? reason).split('\n').slice(0, 12).join('\n'));
    if (caidos.length) throw caidos[0].reason;
  } finally {
    await navegador?.close();
    await servidor?.detener();
    await servidorComensal?.detener();
    await servidorPersonal?.detener();
    process.off('exit', limpiar);
    limpiar();
  }

  const s = (ms) => `${Math.round(ms / 1000)} s`;
  console.log(`\nTiempos sumados: abrir ${s(tiempos.abrir)}, acomodar ${s(tiempos.acomodar)} (${tiempos.cuadros} cuadros), crecer ${s(tiempos.crecer)}, medir ${s(tiempos.medir)}.`);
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
