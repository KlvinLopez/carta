/**
 * Por qué el navegador cancela un toque (T-4.100). Con rastro se vio `touchcancel` sin `click` en «Unirme a la mesa» de la
 * barra del menú. Cuatro páginas que cambian una sola cosa, alternadas en el mismo teléfono, con el mismo botón en el mismo
 * sitio y el toque entre 1.5 y 4 s después de abrir la pestaña:
 *
 * - `A`: el menú de Carta, como está.
 * - `B`: una página ajena con un solo botón. Si ésta también pierde, es Safari o el simulador.
 * - `C`: una página ajena larga, con la barra fija de Carta y un carrusel con `scroll-snap`. Si pierde y B no, es la forma.
 * - `D`: el menú de Carta con el carrusel en `overflow: hidden`. Dice si es el carrusel.
 *
 * El toque va desnudo: la página se pone ella el rastro y lo manda ella al servidor de prueba, y el punto del dedo se mide una
 * vez al empezar. Entre abrir la pestaña y tocar no se le pide nada a Appium, y nunca se entra al contexto de la página.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { comun, decir, esperar, levantar, SALIDA } from './entorno.mjs';
import { anotarToques } from './rastro.mjs';
import { abrirTelefono, pasosDe } from './telefono.mjs';

const POR_PAGINA = Number(process.env.VUELTAS ?? '50');
/** Al pasar este plazo se deja de tocar y se cuenta lo hecho: el trabajo no se queda sin resultados por su límite. */
const LIMITE_MS = Number(process.env.LIMITE_MIN ?? '55') * 60_000;
const NOMBRES = {
  A: 'el menú de Carta, como está',
  B: 'una página ajena con un botón',
  C: 'una página ajena larga, con barra fija y carrusel',
  D: 'el menú de Carta sin carrusel que deslice',
};
/** Cuadrado latino equilibrado: cada página sigue una vez a cada una de las otras. */
const ORDENES = ['ABDC', 'BCAD', 'CDBA', 'DACB'];

const RAIZ = "const r = document.getElementById('root'); for (const t of ['touchstart', 'touchmove']) r.addEventListener(t, () => {}, { passive: true });";
const BOTON = (numero) => `<button style="min-height:48px;padding:0 24px;border:0;border-radius:999px;background:#4F1728;color:#fff;font:600 16px -apple-system">Unirme a la mesa ${numero}</button>`;
/** Las medidas y posiciones de `.barra` (`comensal/llave`) y del carrusel (`comensal/menu`). */
const BARRA = 'position:fixed;left:0;right:0;bottom:0;z-index:20;display:flex;justify-content:center;padding:12px 16px calc(12px + env(safe-area-inset-bottom,0px))';
const guion = (vez) => `<script src="/rastro.js?vez=${vez}"></script>`;
const pagina = (vez, cuerpo) => `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">${guion(vez)}</head><body style="margin:0"><div id="root">${cuerpo}</div><script>${RAIZ}</script>`;
const minima = (vez, numero) => pagina(vez, `<div style="${BARRA}">${BOTON(numero)}</div>`);
const larga = (vez, numero) => {
  const bloque = (alto) => `<div style="height:${alto}px;margin:16px;border-radius:20px;background:#eee4d8"></div>`;
  const tarjeta = '<div style="flex:none;width:240px;height:300px;scroll-snap-align:start;border-radius:20px;background:#d8c3a5"></div>';
  const carrusel = `<div style="display:flex;gap:16px;overflow-x:auto;padding:4px 4px 16px;scroll-snap-type:x proximity;scrollbar-width:none;overscroll-behavior-x:contain">${tarjeta.repeat(3)}</div>`;
  return pagina(vez, `${bloque(360)}${carrusel}${bloque(200).repeat(16)}<div style="${BARRA};pointer-events:none"><span style="pointer-events:auto">${BOTON(numero)}</span></div>`);
};

const { frente, servidor, apagar } = await levantar();
let telefono;
const { paso, foto, pasos } = pasosDe(() => telefono, SALIDA);
const resultados = [];
const vueltas = [];
const guardar = () => writeFileSync(join(SALIDA, 'cancela.json'), comun.limpio(JSON.stringify({ resultados, vueltas, pasos }, null, 1)));

/** Lo que manda la página: el rastro, 1.2 s después del primer dedo (o a los 8 s si no le llega ninguno), y se cierra. */
const guionDeRastro = (vez, numero) => `(${anotarToques})(${JSON.stringify(`Unirme a la mesa ${numero}`)}, 'boton');
(() => {
  // Las de calibrar (desde la 9000) se quedan abiertas mientras se mide dónde está el botón.
  if (${vez} > 9000) return;
  let mandado = false;
  const mandar = () => {
    if (mandado) return;
    mandado = true;
    const carrusel = document.querySelector('[class*="_carrusel_"]');
    fetch('/rastro-resultado?vez=${vez}', { method: 'POST', body: JSON.stringify({ ...window.__toques.ver(), carrusel: carrusel && getComputedStyle(carrusel).overflowX }) })
      .finally(() => { document.activeElement?.blur(); window.close(); });
  };
  for (const tipo of ['pointerdown', 'touchstart']) addEventListener(tipo, () => setTimeout(mandar, 1200), { capture: true, passive: true, once: true });
  setTimeout(mandar, 8000);
})();`;

/** Cuándo pidió cada página su rastro y qué mandó después. */
const pidio = new Map();
const llego = new Map();
function preparar(vez, numero) {
  frente.paginas.set(`/rastro.js?vez=${vez}`, (_, salida) => {
    pidio.set(vez, Date.now());
    salida.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' }).end(guionDeRastro(vez, numero));
  });
  frente.paginas.set(`/rastro-resultado?vez=${vez}`, (peticion, salida) => {
    const trozos = [];
    peticion.on('data', (t) => trozos.push(t));
    peticion.on('end', () => {
      llego.set(vez, JSON.parse(Buffer.concat(trozos).toString('utf8')));
      salida.writeHead(204).end();
    });
  });
}
const hasta = async (cosa, plazo) => {
  for (const limite = Date.now() + plazo; !cosa() && Date.now() < limite; ) await esperar(50);
  return cosa();
};

/** La dirección de cada vuelta; a la página ajena se la deja puesta. */
function direccion(cual, vez, mesa) {
  preparar(vez, mesa.numero);
  if (cual === 'A' || cual === 'D') return `/m/${mesa.codigo}?vez=${vez}&rastro=${vez}${cual === 'D' ? '&sin-carrusel' : ''}`;
  const ruta = `/pagina-ajena?vez=${vez}`;
  frente.paginas.set(ruta, (cual === 'B' ? minima : larga)(vez, mesa.numero));
  return ruta;
}

/** El centro del botón en la pantalla. */
async function puntoDe(que) {
  if (telefono.sesion) {
    const r = await telefono.quieto(que, { plazo: 90_000 });
    return [r.x + r.width / 2, r.y + r.height / 2];
  }
  const r = await telefono.buscar(que, { plazo: 60_000 });
  const inicio = await telefono.inicioDeLaPagina(r.interior);
  return [inicio.x + r.x * r.escala, inicio.y + r.y * r.escala];
}
const dedo = ([x, y]) => (telefono.sesion ? telefono.sesion.tocarEn(x, y) : telefono.tocarEn(x, y));

/** Qué le pasó a un toque, por lo que le llegó a la página. */
const clase = (rastro) => {
  if (!rastro) return 'sin rastro';
  if (!rastro.sucesos.length) return 'sin sucesos';
  if (!/bajo el dedo «Unirme a la mesa/.test(rastro.sucesos[0])) return 'antes de tiempo';
  if (rastro.suClick) return 'bien';
  return rastro.sucesos.some((s) => /^(touch|pointer)cancel /.test(s)) ? 'cancelado' : 'sin click';
};

try {
  const mesero = await comun.PersonalDeGuion.entrar(servidor);
  telefono = await paso('el navegador abierto', () => abrirTelefono(frente));
  const mesas = servidor.mesas().slice(0, 4);
  for (const m of mesas) await mesero.darEntrada(m.numero);
  frente.paginas.set('/sin-carrusel.css', { tipo: 'text/css', cuerpo: '[class*="_carrusel_"] { overflow: hidden !important; }' });
  frente.reescrituras.set('rastro=', (html, ruta) => {
    const vez = /rastro=(\d+)/.exec(ruta)[1];
    const sin = ruta.includes('sin-carrusel') ? '<link rel="stylesheet" href="/sin-carrusel.css">' : '';
    return html.replace('<head>', `<head>${guion(vez)}`).replace('</head>', `${sin}</head>`);
  });

  // Dónde queda el botón en cada página. La primera carga instala el worker y trae las fotos: no cuenta.
  const puntos = {};
  let nuevo = 9000;
  await telefono.abrir(`${frente.carta}${direccion('A', (nuevo += 1), mesas[0])}`);
  await telefono.buscar({ boton: `Unirme a la mesa ${mesas[0].numero}` }, { plazo: 120_000 });
  await telefono.cerrarConsejo?.();
  await esperar(3000);
  for (const cual of 'ABCD') {
    await telefono.abrir(`${frente.carta}${direccion(cual, (nuevo += 1), mesas[0])}`);
    await esperar(2000);
    puntos[cual] = await puntoDe({ boton: `Unirme a la mesa ${mesas[0].numero}` });
    await foto(`${cual}-donde`);
    decir(`  · ${cual}: el botón en ${puntos[cual].map(Math.round)}`);
  }

  const empezo = Date.now();
  let vez = 0;
  /** Lo que pasa entre pedir el toque y la edad de la página a la que llega el dedo, medido sobre la marcha. */
  let ajuste = 1500;
  for (let bloque = 0; bloque < POR_PAGINA && Date.now() - empezo < LIMITE_MS; bloque += 1) {
    const mesa = mesas[bloque % mesas.length];
    for (const cual of ORDENES[bloque % ORDENES.length]) {
      vez += 1;
      try {
        const ruta = direccion(cual, vez, mesa);
        // Repartido por igual entre las cuatro, sin azar: se repite igual si se vuelve a correr.
        const edadQuerida = 2000 + ((bloque * 7) % 16) * 100;
        await telefono.abrir(`${frente.carta}${ruta}`);
        await hasta(() => pidio.has(vez), 20_000);
        await esperar(Math.max(0, (pidio.get(vez) ?? 0) + edadQuerida - ajuste - Date.now()));
        const pedido = Date.now();
        await dedo(puntos[cual]);
        const rastro = await hasta(() => llego.get(vez), 12_000);
        const primero = rastro?.sucesos.find((s) => /^(pointerdown|touchstart) /.test(s));
        const desde = primero ? Number(primero.split(' ')[1]) : null;
        const edad = primero ? rastro.edad + desde : null;
        if (primero && pidio.has(vez)) ajuste = 0.8 * ajuste + 0.2 * (edad - (pedido - pidio.get(vez)));
        const como = clase(rastro);
        vueltas.push({ vez, cual, mesa: mesa.numero, edad, como, carrusel: rastro?.carrusel ?? null, tardaElDedo: primero ? rastro.instalado + desde - pedido : null, sucesos: rastro?.sucesos.map((s) => s.split(' ')[0]).join(' ') ?? null, animando: /animando \[(.*)\]$/.exec(primero ?? '')?.[1] ?? null, ...(como === 'bien' && vez > 4 ? {} : { rastro }) });
        if (como !== 'bien') {
          decir(`  · ${vez} ${cual}: ${como} (página de ${edad === null ? '?' : (edad / 1000).toFixed(1)} s) ${JSON.stringify(rastro)}`);
          if (vueltas.filter((v) => v.como !== 'bien').length <= 30) await foto(`${cual}-vuelta${vez}`);
          await telefono.cerrarConsejo?.();
        } else if (vez <= 4) await foto(`${cual}-vuelta${vez}`);
        await esperar(500);
      } catch (error) {
        vueltas.push({ vez, cual, como: 'tropiezo', error: error.message.slice(0, 300) });
        decir(`  ⚠ ${vez} ${cual}: ${error.message.slice(0, 200)}`);
        if (vueltas.slice(-8).filter((v) => v.como === 'tropiezo').length === 8) throw new Error('Ocho tropiezos seguidos: el teléfono ya no responde.');
      }
      if (vez % 20 === 0) {
        guardar();
        decir(`  · ${vez} toques en ${((Date.now() - empezo) / 60_000).toFixed(1)} min`);
      }
    }
  }
} catch (error) {
  resultados.push({ nombre: 'el guion llegó al final', bien: false, detalle: error.message.slice(0, 300) });
  decir(`  ✗ ${error.stack}`);
} finally {
  for (const [cual, nombre] of Object.entries(NOMBRES)) {
    const todas = vueltas.filter((v) => v.cual === cual);
    if (!todas.length) continue;
    // Sólo cuentan los toques que cayeron sobre el botón: lo demás no dice nada de si el navegador los cancela.
    const suyas = todas.filter((v) => ['bien', 'cancelado', 'sin click'].includes(v.como));
    const de = (como) => todas.filter((v) => v.como === como).length;
    const edades = suyas.map((v) => v.edad).sort((a, b) => a - b);
    const fuera = ['antes de tiempo', 'sin sucesos', 'sin rastro', 'tropiezo'].filter(de).map((c) => `${de(c)} ${c}`).join(', ');
    const detalle = `${de('cancelado')} cancelados${de('sin click') ? `, ${de('sin click')} sin click` : ''} de ${suyas.length}${edades.length ? ` (página de ${(edades[0] / 1000).toFixed(1)} a ${(edades.at(-1) / 1000).toFixed(1)} s, mediana ${(edades[Math.floor(edades.length / 2)] / 1000).toFixed(1)})` : ''}${fuera ? `; no cuentan: ${fuera}` : ''}`;
    const bien = suyas.length > 0 && de('bien') === suyas.length;
    resultados.push({ nombre: `${cual}, ${nombre}: todos los toques cuentan`, bien, detalle });
    decir(`  ${bien ? '✓' : '✗'} ${cual}, ${nombre}: ${detalle}`);
  }
  guardar();
  await telefono?.cerrar().catch(() => undefined);
  await apagar();
}
const mal = resultados.filter((r) => !r.bien);
decir(`\n${resultados.length - mal.length} de ${resultados.length} comprobaciones bien.`);
process.exit(mal.length ? 1 : 0);
