#!/usr/bin/env node
/**
 * ¿Llega a Carta el ajuste de letra grande del teléfono? (T-4.130). No comprueba nada: **mide**. Con el ajuste de
 * fábrica y con cada uno de los de letra grande, cuánto mide en la pantalla cada texto a la vista de «Mi orden»,
 * «Cerrar mi cuenta», las mesas del personal y el menú del panel, en Safari de iOS (`UDID=…`) o en Chrome de Android.
 *
 * Lo que se compara es el alto de la línea contra el ancho de la página (`innerWidth`): un ajuste que amplía la página
 * entera no cambia ningún `font-size`, y sólo así se ve.
 *
 * Tres páginas que no son de Carta sirven de control: dicen si el ajuste se aplicó de verdad en ese teléfono, y qué
 * cambiaría si Carta lo pidiera (`<meta name="text-scale">`).
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { comun, decir, esperar, esperarA, levantar, SALIDA, secreto } from './entorno.mjs';
import { entrarAlPanel } from './duena.mjs';
import { simctl } from './simulador.mjs';
import { abrirTelefono, EN_IPHONE, escanear, pasosDe, tocarHasta, unirseConElQr } from './telefono.mjs';

const PLATILLO = 'Guacamole de la casa';
const { frente, servidor, apagar } = await levantar({ duena: true });
let telefono;
const { paso, foto, pasos } = pasosDe(() => telefono, SALIDA);
const medidas = {};
const notas = [];
const anotar = (texto) => {
  notas.push(texto);
  decir(`  ${texto}`);
};

// ── Las páginas de control ───────────────────────────────────────────────────────────────────────────────────────
const control = ({ pide = false, ajuste = true }) => `<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">${pide ? '<meta name="text-scale" content="scale">' : ''}
<style>${ajuste ? 'html{-webkit-text-size-adjust:100%;text-size-adjust:100%}' : ''}body{margin:8px;font-family:sans-serif}p{margin:4px 0}</style></head><body>
<p style="font-size:1rem">uno rem</p>
<p style="font-size:16px">dieciseis px</p>
<p style="font:-apple-system-body">cuerpo de Apple</p>
<p style="font-size:1rem">Un parrafo largo, como el aviso de alergenos o la nota de un platillo, para ver si el navegador agranda por su cuenta los bloques de texto anchos.</p>
<div id="entorno" style="width:calc(100px * env(preferred-text-scale, 0.5));height:4px;background:#000"></div>
<input value="campo" style="font-size:16px">
</body></html>`;
frente.paginas.set('/letra-sin-pedir', control({}));
frente.paginas.set('/letra-pidiendo', control({ pide: true }));
frente.paginas.set('/letra-suelta', control({ ajuste: false }));

/** Corre dentro de la página: cada texto de la hoja abierta (o de la página, sin hoja), con su letra y su alto. */
const medir = () => {
  const hoja = [...document.querySelectorAll('[role="dialog"]')].at(-1);
  const raiz = hoja ?? document.body;
  const textos = [];
  const veces = new Map();
  const oculto = (el) => {
    for (let e = el; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return true;
      const r = e.getBoundingClientRect();
      if (s.overflow !== 'visible' && (r.width <= 1 || r.height <= 1)) return true; // sólo para lectores de pantalla
    }
    return false;
  };
  const apuntar = (nombre, datos) => {
    const n = (veces.get(nombre) ?? 0) + 1;
    veces.set(nombre, n);
    textos.push({ t: n === 1 ? nombre : `${nombre} #${n}`, ...datos });
  };
  const andar = document.createTreeWalker(raiz, NodeFilter.SHOW_TEXT);
  for (let nodo = andar.nextNode(); nodo; nodo = andar.nextNode()) {
    const texto = nodo.textContent.replace(/\s+/g, ' ').trim();
    const de = nodo.parentElement;
    if (!texto || !de || ['SCRIPT', 'STYLE', 'TEXTAREA', 'OPTION'].includes(de.tagName) || oculto(de)) continue;
    const rango = document.createRange();
    rango.selectNodeContents(nodo);
    const [linea] = rango.getClientRects();
    if (!linea || linea.width < 2 || linea.height < 2) continue;
    apuntar(texto.slice(0, 32), { fs: Number.parseFloat(getComputedStyle(de).fontSize), alto: linea.height });
  }
  for (const campo of raiz.querySelectorAll('input:not([type="hidden"]), textarea, select')) {
    if (oculto(campo) || !campo.getClientRects().length) continue;
    const nombre = campo.getAttribute('aria-label') ?? campo.labels?.[0]?.textContent ?? campo.getAttribute('placeholder') ?? campo.name;
    apuntar(`[campo ${String(nombre).replace(/\s+/g, ' ').trim().slice(0, 24)}]`, { fs: Number.parseFloat(getComputedStyle(campo).fontSize), alto: null });
  }
  const html = document.documentElement;
  return {
    textos,
    raiz: getComputedStyle(html).fontSize,
    cuerpo: getComputedStyle(document.body).fontSize,
    ancho: innerWidth,
    alto: innerHeight,
    pantalla: screen.width,
    dpr: devicePixelRatio,
    escala: visualViewport.scale,
    ajuste: getComputedStyle(html).webkitTextSizeAdjust ?? getComputedStyle(html).textSizeAdjust ?? null,
    desborda: html.scrollWidth > innerWidth + 1,
    entorno: document.getElementById('entorno')?.getBoundingClientRect().width ?? null,
    navegador: navigator.userAgent,
    ruta: location.pathname.replace(/\/m\/[^/]+/, '/m/<código>'),
  };
};

/**
 * Lee la pestaña **que se ve**. Safari abre pestañas nuevas al seguir un enlace, y `mirar` toma la última de la lista, que
 * puede no ser ésa: la primera vuelta midió una de control mientras la captura enseñaba la carta.
 */
const mirarLaVisible = async (funcion) => {
  if (!EN_IPHONE) return telefono.mirar(funcion);
  const { sesion } = telefono;
  const correr = (script) => Promise.race([
    sesion.orden('POST', '/execute/sync', { script, args: [] }),
    esperar(15_000).then(() => {
      throw new Error('la pestaña no contestó en 15 s');
    }),
  ]);
  const vistas = [];
  try {
    for (const pagina of (await sesion.contextos()).filter((c) => c !== 'NATIVE_APP').reverse()) {
      try {
        await sesion.cambiar(pagina);
        const [ruta, estado] = await correr('return [location.host + location.pathname, document.visibilityState]');
        vistas.push(`${pagina} ${ruta.replace(/\/m\/[^/]+/, '/m/<código>')} ${estado}`);
        if (estado === 'visible') return await correr(`return (${funcion})()`);
      } catch (error) {
        vistas.push(`${pagina} ${error.message.slice(0, 80)}`);
      }
    }
  } finally {
    await sesion.cambiar('NATIVE_APP');
  }
  throw new Error(`ninguna pestaña se dice visible: ${vistas.join(' · ')}`);
};

let codigo;
/** Las pantallas que pide el encargo, cada una vuelta a cargar: así el ajuste de ahora es el que se aplica. */
const PANTALLAS = {
  'control-sin-pedir': async () => telefono.abrir(`${frente.carta}/letra-sin-pedir`),
  'control-pidiendo': async () => telefono.abrir(`${frente.carta}/letra-pidiendo`),
  'control-suelta': async () => telefono.abrir(`${frente.carta}/letra-suelta`),
  'mi-orden': async () => {
    await telefono.abrir(`${frente.carta}/m/${codigo}/menu`);
    await telefono.tocar({ empieza: 'Mi orden' }, { plazo: 60_000 });
    await telefono.buscar({ boton: 'Cerrar mi cuenta' });
  },
  'cerrar-mi-cuenta': async () => {
    await telefono.tocar({ boton: 'Cerrar mi cuenta' });
    await telefono.textoEnLaPagina('Propina');
  },
  'mesas-personal': async () => {
    await telefono.abrir(`${frente.carta}/staff/${comun.SLUG}`);
    await telefono.buscar({ empieza: 'Mesa 1, ' }, { plazo: 60_000 });
  },
  'menu-panel': async () => {
    await telefono.abrir(`${frente.panel}/admin`);
    await telefono.textoEnLaPagina(PLATILLO, { plazo: 60_000 });
  },
};

const medirTodo = async (ajuste, cuales = Object.keys(PANTALLAS)) => {
  decir(`▶ ${ajuste}`);
  medidas[ajuste] = {};
  for (const nombre of cuales) {
    try {
      await PANTALLAS[nombre]();
      await esperar(1500);
      medidas[ajuste][nombre] = await mirarLaVisible(medir);
      await telefono.captura(SALIDA, `${ajuste}__${nombre}`);
      const m = medidas[ajuste][nombre];
      decir(`  ${nombre} (${m.ruta}): raíz ${m.raiz}, body ${m.cuerpo}, página ${m.ancho}×${m.alto} (pantalla ${m.pantalla}, dpr ${m.dpr}, escala ${m.escala}), ${m.textos.length} textos, ${resumen(ajuste, nombre)}${m.entorno === null ? '' : `, env ${m.entorno}`}`);
    } catch (error) {
      medidas[ajuste][nombre] = { error: error.message };
      anotar(`${ajuste} · ${nombre}: no se pudo medir (${error.message.slice(0, 200)})`);
      await telefono.captura(SALIDA, `${ajuste}__${nombre}__fallo`).catch(() => undefined);
    }
  }
};

/** Cuántos textos crecieron en la pantalla respecto de fábrica, y entre qué y qué. */
const resumen = (ajuste, nombre) => {
  const antes = medidas.fabrica?.[nombre];
  const ahora = medidas[ajuste]?.[nombre];
  if (ajuste === 'fabrica' || !antes?.textos || !ahora?.textos) return 'referencia';
  const de = new Map(antes.textos.map((t) => [t.t, t]));
  const razones = ahora.textos.flatMap((t) => {
    const a = de.get(t.t);
    if (!a) return [];
    return [t.alto && a.alto ? t.alto / ahora.ancho / (a.alto / antes.ancho) : t.fs / ahora.ancho / (a.fs / antes.ancho)];
  });
  if (!razones.length) return 'ninguno comparable';
  const crecieron = razones.filter((r) => r >= 1.05).length;
  return `crecieron ${crecieron} de ${razones.length} (×${Math.min(...razones).toFixed(2)} a ×${Math.max(...razones).toFixed(2)})`;
};

// ── Los ajustes del teléfono ─────────────────────────────────────────────────────────────────────────────────────

const enElIphone = async () => {
  const udid = process.env.UDID;
  let ayuda = '';
  try {
    ayuda = simctl('ui', udid, 'help');
  } catch (error) {
    ayuda = `${error.stdout ?? ''}${error.stderr ?? ''}${error.message}`;
  }
  writeFileSync(join(SALIDA, 'simctl-ui.txt'), ayuda);
  decir(ayuda);
  const deFabrica = simctl('ui', udid, 'content_size').trim();
  anotar(`iPhone, content_size de fábrica: ${deFabrica}`);
  for (const [ajuste, valor] of [['ios-sistema-xxxl', 'extra-extra-extra-large'], ['ios-sistema-accesibilidad-xl', 'accessibility-extra-large']]) {
    try {
      simctl('ui', udid, 'content_size', valor);
      anotar(`${ajuste}: content_size = ${simctl('ui', udid, 'content_size').trim()}`);
      await esperar(3000);
      await medirTodo(ajuste);
    } catch (error) {
      anotar(`${ajuste}: no se pudo poner (${error.message.slice(0, 300)})`);
    }
  }
  simctl('ui', udid, 'content_size', deFabrica || 'large');
  await esperar(3000);
  await letraDeSafari();
};

/**
 * El botón de Safari que abre el menú de la página cambia con la versión y con el acomodo de la barra. Primero el de la
 * página («aA»); «Más» (⋯) sólo si ése no está: los dos conviven en iOS 26.
 */
const DE_LA_PAGINA = 'type == "XCUIElementTypeButton" AND visible == 1 AND (name IN {"PageFormatMenuButton", "PageMenuButton"} OR label IN {"Menú de página", "Page Menu", "Configuración de la página", "Page Settings"})';
const MAS = 'type == "XCUIElementTypeButton" AND visible == 1 AND (name IN {"MoreMenuButton", "OverflowMenuButton"} OR label IN {"Más", "More"})';
const abrirMenuDePagina = async (que) => telefono.tocarBarra((await telefono.hay(DE_LA_PAGINA)) ? DE_LA_PAGINA : MAS, { que });
/** El control de la letra de la página («Tamaño del texto»): en iOS 18 y 26 el de agrandar se llama `Increment`. */
const AGRANDAR = '(name == "Increment" OR label == "textformat.size.larger" OR name CONTAINS[c] "increase" OR label CONTAINS[c] "increase" OR label CONTAINS[c] "aumentar" OR label CONTAINS[c] "agrandar" OR name CONTAINS[c] "zoomin" OR label CONTAINS[c] "acercar" OR label CONTAINS[c] "más grande") AND visible == 1';

const botonesDe = (xml) =>
  [...xml.matchAll(/<XCUIElementType(Button|Cell|MenuItem|Slider|Stepper|StaticText)\b([^>]*)>/g)]
    .map(([, clase, a]) => {
      const de = (n) => new RegExp(` ${n}="([^"]*)"`).exec(a)?.[1] ?? '';
      return de('visible') === 'false' ? null : `${clase} name=«${de('name')}» label=«${de('label')}»`;
    })
    .filter(Boolean);

/** El «aA» de Safari. Se apunta lo que enseña cada menú: si no hay por dónde, se dice que no se pudo medir. */
const letraDeSafari = async () => {
  const ver = async (cuando) => {
    const xml = await telefono.fuente();
    writeFileSync(join(SALIDA, `safari-${cuando}.xml`), comun.limpio(xml));
    await telefono.captura(SALIDA, `safari-${cuando}`);
    decir(`  Safari, ${cuando}:\n    ${botonesDe(xml).slice(-60).join('\n    ')}`);
  };
  try {
    await PANTALLAS['control-sin-pedir']();
    await esperar(3000);
    await ver('barra');
    await abrirMenuDePagina('el menú de la página de Safari');
    await esperar(1500);
    await ver('menu');
    if (!(await telefono.hay(AGRANDAR))) {
      // En algunas versiones la letra está un paso más adentro.
      const dentro = 'type IN {"XCUIElementTypeButton", "XCUIElementTypeCell"} AND visible == 1 AND (label CONTAINS[c] "menú de página" OR label CONTAINS[c] "page menu" OR name IN {"PageMenuButton", "PageFormatMenuButton"} OR label CONTAINS[c] "zoom" OR label CONTAINS[c] "texto")';
      await telefono.tocarBarra(dentro, { que: 'el submenú de la página' });
      await esperar(1500);
      await ver('submenu');
    }
    // Hasta el 150 %: los pasos de Safari son 115, 125 y 150.
    for (let vez = 0; vez < 3; vez += 1) {
      await telefono.tocarBarra(AGRANDAR, { que: 'agrandar la letra en Safari' });
      await esperar(1200);
    }
    await ver('agrandada');
    await telefono.sesion.tocarEn(200, 200); // fuera del menú, para cerrarlo
    const ancho = await mirarLaVisible(() => innerWidth);
    anotar(`ios-safari-aa: tocado tres veces «agrandar»; la página de control mide ahora ${ancho} de ancho`);
    // El ajuste de Safari es por sitio: la carta y el panel son dos, y cada uno se pone por su lado.
    await medirTodo('ios-safari-aa', ['control-sin-pedir', 'control-pidiendo', 'control-suelta', 'mi-orden', 'cerrar-mi-cuenta', 'mesas-personal']);
    await telefono.abrir(`${frente.panel}/admin`);
    await telefono.textoEnLaPagina(PLATILLO, { plazo: 60_000 });
    await abrirMenuDePagina('el menú de la página de Safari, en el panel');
    await esperar(1500);
    for (let vez = 0; vez < 3; vez += 1) {
      await telefono.tocarBarra(AGRANDAR, { que: 'agrandar la letra en Safari, en el panel' });
      await esperar(1200);
    }
    await ver('agrandada-panel');
    await telefono.sesion.tocarEn(200, 200);
    const panel = await mirarLaVisible(() => innerWidth);
    anotar(`ios-safari-aa: en el panel la página mide ${panel} de ancho`);
    Object.assign((medidas['ios-safari-aa'] ??= {}), await soloUna('ios-safari-aa', 'menu-panel'));
  } catch (error) {
    anotar(`ios-safari-aa: no se pudo medir (${error.message.slice(0, 300)})`);
    await ver('fallo').catch(() => undefined);
  }
};

const soloUna = async (ajuste, nombre) => {
  const antes = medidas[ajuste];
  await medirTodo(ajuste, [nombre]);
  const suya = medidas[ajuste];
  medidas[ajuste] = antes;
  return suya;
};

/** Chrome lee la letra del sistema al arrancar: se cierra sin borrarle nada y se vuelve a abrir. */
const reiniciarChrome = async () => {
  // Sin pestañas guardadas: al volver, la que se mire es la recién abierta.
  for (const { id } of await telefono.paginas().catch(() => [])) await fetch(`http://127.0.0.1:${telefono.puertoCdp}/json/close/${id}`).catch(() => undefined);
  await esperar(500);
  await telefono.orden('am force-stop com.android.chrome');
  await esperar(2000);
};

const enElAndroid = async () => {
  if (process.env.ENSAYO) return anotar('En el ensayo no hay ajustes del sistema que cambiar.');
  const letra = async () => (await telefono.orden('settings get system font_scale')).trim();
  anotar(`Android, font_scale de fábrica: ${await letra()}`);
  for (const [ajuste, valor] of [['android-sistema-130', '1.3'], ['android-sistema-200', '2.0']]) {
    await telefono.orden(`settings put system font_scale ${valor}`);
    anotar(`${ajuste}: font_scale = ${await letra()}`);
    await reiniciarChrome();
    await medirTodo(ajuste);
  }
  await telefono.orden('settings put system font_scale 1.0');
  await reiniciarChrome();
  await zoomDeChrome();
};

const dicho = (n) => `${n.texto} ${n.descripcion}`.trim();
/** Ajustes → Accesibilidad → zoom predeterminado, por la pantalla de Chrome, como una persona. */
const zoomDeChrome = async () => {
  const ver = async (cuando) => {
    const nodos = await telefono.pantalla();
    decir(`  Chrome, ${cuando}: ${nodos.map((n) => (dicho(n) || n.clase.endsWith('SeekBar') ? `${dicho(n)} [${n.clase.split('.').at(-1)} ${n.x1},${n.y1}-${n.x2},${n.y2}]` : '')).filter(Boolean).join(' · ')}`);
    await telefono.captura(SALIDA, `chrome-${cuando}`);
    return nodos;
  };
  try {
    await telefono.abrir(`${frente.carta}/letra-sin-pedir`);
    await esperar(3000);
    await ver('pagina');
    await telefono.tocarEnPantalla((n) => /menu_button$/.test(n.id) || /^(Más opciones|More options|Personalizar y controlar Google Chrome|Customize and control Google Chrome)$/i.test(n.descripcion), { que: 'el menú ⋮ de Chrome' });
    await esperar(1500);
    await ver('menu');
    const AJUSTES = (n) => /^(Configuración|Ajustes|Settings)$/i.test(dicho(n));
    if (!(await telefono.pantalla()).some(AJUSTES)) {
      const { ancho, alto } = await telefono.medidas();
      await telefono.orden(`input swipe ${Math.round(ancho * 0.7)} ${Math.round(alto * 0.7)} ${Math.round(ancho * 0.7)} ${Math.round(alto * 0.3)} 300`);
      await esperar(1000);
    }
    await telefono.tocarEnPantalla(AJUSTES, { que: '«Configuración»' });
    await esperar(1500);
    await ver('configuracion');
    const ACCESIBILIDAD = (n) => /^(Accesibilidad|Accessibility)$/i.test(n.texto);
    for (let vez = 0; vez < 5 && !(await telefono.pantalla()).some(ACCESIBILIDAD); vez += 1) {
      const { ancho, alto } = await telefono.medidas();
      await telefono.orden(`input swipe ${Math.round(ancho / 2)} ${Math.round(alto * 0.75)} ${Math.round(ancho / 2)} ${Math.round(alto * 0.3)} 400`);
      await esperar(1000);
    }
    await telefono.tocarEnPantalla(ACCESIBILIDAD, { que: '«Accesibilidad»' });
    await esperar(1500);
    const dentro = await ver('accesibilidad');
    const barra = dentro.find((n) => n.clase.endsWith('SeekBar') || /seekbar|slider/i.test(`${n.id} ${n.clase}`));
    if (!barra) throw new Error('En Accesibilidad de Chrome no hay un control deslizante.');
    // Dos tercios del recorrido; lo que quede se lee de la propia pantalla.
    await telefono.tocarEn(barra.x1 + (barra.x2 - barra.x1) * 0.7, (barra.y1 + barra.y2) / 2);
    await esperar(1500);
    const puesto = await ver('zoom-puesto');
    anotar(`android-chrome-zoom: ${puesto.map(dicho).filter((t) => /%|zoom/i.test(t)).join(' · ')}`);
    for (let vez = 0; vez < 3; vez += 1) {
      await telefono.orden('input keyevent 4');
      await esperar(700);
    }
    await reiniciarChrome();
    await medirTodo('android-chrome-zoom');
  } catch (error) {
    anotar(`android-chrome-zoom: no se pudo medir (${error.message.slice(0, 300)})`);
    await ver('fallo').catch(() => undefined);
  }
};

try {
  const mesero = await comun.PersonalDeGuion.entrar(servidor, { persona: 'Lupita', aparato: 'El del guion' });
  const mesa = servidor.mesas()[0];
  codigo = mesa.codigo;
  telefono = await paso('el navegador abierto', () => abrirTelefono(frente));

  // ── Una mesa con una orden servida y otra por confirmar: así las dos hojas traen de todo ───────────────────────
  await paso('escanear la mesa', () => escanear(telefono, `${frente.carta}/m/${codigo}`, mesa.numero));
  await paso('unirse con el QR que enseña el mesero', async () => unirseConElQr(telefono, `${frente.carta}${(await mesero.darEntrada(mesa.numero)).rutaLlave}`));
  const agregar = async () => {
    await telefono.tocar({ boton: `Ver ${PLATILLO}` });
    await telefono.tocar({ empieza: 'Agregar a mi orden' });
    await telefono.textoEnLaPagina('Agregado a tu orden');
    await telefono.tocar({ boton: 'Volver al menú' });
  };
  await paso('pedir un platillo, confirmarlo y que lo sirvan', async () => {
    await agregar();
    await telefono.tocar({ empieza: 'Mi orden' });
    await tocarHasta(telefono, { boton: 'Confirmar mi orden' }, () => frente.peticiones.some((p) => p.ruta.endsWith('/orden/confirmar') && p.estado === 200));
    let comandas = [];
    await esperarA(async () => (comandas = (await mesero.http.pedir('GET', '/comandas')).datos.comandas).length > 0, { plazo: 20_000 });
    for (const { id } of comandas) await mesero.http.pedir('POST', `/comandas/${id}/servir`);
  });
  await paso('dejar otro por confirmar', async () => {
    await telefono.abrir(`${frente.carta}/m/${codigo}/menu`);
    await telefono.buscar({ boton: `Ver ${PLATILLO}` }, { plazo: 60_000 });
    await agregar();
  });
  await paso('autorizar este teléfono como del personal y entrar', async () => {
    await telefono.abrir(`${frente.carta}/staff/${comun.SLUG}`);
    const leer = () => telefono.mirar(() => /[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}/.exec(document.querySelector('[aria-label^="Código QR de "]')?.getAttribute('aria-label') ?? '')?.[0] ?? null).catch(() => null);
    let visto = null;
    await esperarA(async () => Boolean((visto = await leer())), { plazo: 60_000 });
    await telefono.cerrarConsejo?.();
    await servidor.aprobarAparato(secreto(visto, 'codigo-de-aparato'), 'El de la medida');
    await telefono.buscar({ boton: 'Entrar como Marisol' }, { plazo: 30_000 });
    await tocarHasta(telefono, { boton: 'Entrar como Marisol' }, () => telefono.hay({ boton: comun.PIN_DESARROLLO[0] }));
    for (const d of comun.PIN_DESARROLLO) await telefono.tocar({ boton: d });
    await telefono.tocar({ boton: 'Entrar' });
    await telefono.buscar({ empieza: 'Mesa 1, ' });
  });
  await paso('entrar al panel con el enlace del correo', () => entrarAlPanel(telefono, frente));
  await foto('listo-para-medir');

  await medirTodo('fabrica');
  if (EN_IPHONE) await enElIphone();
  else await enElAndroid();
} catch (error) {
  anotar(`el guion no llegó al final: ${error.message}`);
  decir(error.stack);
  process.exitCode = 1;
} finally {
  writeFileSync(join(SALIDA, 'letra.json'), comun.limpio(JSON.stringify({ telefono: EN_IPHONE ? 'iPhone' : 'Android', notas, medidas, pasos }, null, 1)));
  await telefono?.cerrar().catch(() => undefined);
  await apagar();
}
process.exit(process.exitCode ?? 0);
