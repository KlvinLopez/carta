/**
 * Las comprobaciones del teléfono del mesero que trajo T-4.139, que `mesero.mjs` corre con `PASOS`:
 *
 * - `deslice` (para T-4.128, AC-14.2): entran tres pedidos mientras la mesa se desliza con inercia. Lo que se leía no salta ni
 *   la inercia se corta; con la lista quieta, «Atender» no se mueve.
 * - `atender` (para T-4.128): otro pedido de la mesa entra entre «Atender» y los botones de la mesa; un toque donde estaba
 *   «Atender», justo entonces, no atiende nada. Cuánto se movió y las capturas de antes y después quedan en la corrida.
 * - `agotado` (para T-4.83): con el teclado abierto en «Agotado», un toque en un nombre abre su ficha y sólo la suya.
 * - `tarjeta` (para T-4.71): la tarjeta de los avisos llega a «Mesas» sin mover lo que se veía, y un toque justo cuando llega no
 *   cae en «Activar avisos» ni en una mesa.
 *
 * Cada una mide desde dentro de la página (cuadro por cuadro, o anotando la hora de lo que aparece y del clic) y toca con el
 * dedo del teléfono. `ROTURAS` es lo que se le rompe a Carta en su control.
 */
import { comun, decir, esperar, esperarA } from './entorno.mjs';
import { prepararRastro, rastroDelUltimoToque } from './rastro.mjs';
import { puntoDe, tocarEnPunto, tocarHasta } from './telefono.mjs';

export const ROTURAS = {
  // Sin compensar (`conservarVista.ts`) y sin el anclaje que Chrome hace por su cuenta, para que también ahí se note.
  // Dos veces: el personal y «Pedidos» del panel llevan cada uno su copia.
  deslice: [[/(Math\.round\([\w$]+\(\)\+[\w$]+\.current\):0;)([\w$]+)!==0&&window\.scrollBy\(0,\2\)/g, '$1(document.documentElement.style.overflowAnchor="none")', 2]],
  // Sin la guarda de lo recién movido (`useRecienMovido`): el toque cae en el «Atender» del pedido que acaba de llegar.
  atender: [[/([\w$]+)\.current\.(todo|lasDemas)=Date\.now\(\)\+[\w$]+/g, '$1.current.$2=0', 4]],
  // La hoja que se corre al soltar el campo: el clic ya no cae donde bajó el dedo.
  agotado: [['placeholder:`Buscar platillo`', 'placeholder:`Buscar platillo`,ref:e=>{e&&!e.dataset.corre&&(e.dataset.corre="1",e.addEventListener("focusout",()=>{e.parentElement.style.paddingTop="160px"}),e.addEventListener("focusin",()=>{e.parentElement.style.paddingTop=""}))}', 1]],
  // Sin `useSinMoverLoDeAbajo`: ni desplaza lo que se corrió ni deja de atender el toque.
  // También dos copias de cada cosa: la del personal y la del panel.
  tarjeta: [
    [/[\w$]+<0&&window\.scrollBy\(0,Math\.round\([\w$]+\(\)\)\),/g, '', 2],
    [/([\w$]+)\.current\.(franja|abajo)=performance\.now\(\)\+600/g, '$1.current.$2=0', 4],
  ],
};

/** La medición de `inercia` usa la misma rotura que el control de `deslice`. */
ROTURAS.inercia = ROTURAS.deslice;

const nombreDeFicha = () => [...document.querySelectorAll('[role="dialog"] [data-platillo] button[aria-expanded="true"]')].map((b) => b.getAttribute('aria-label'));
const redondear = (n) => Math.round(n * 10) / 10;
const mediana = (l) => (l.length ? [...l].sort((a, b) => a - b)[Math.floor(l.length / 2)] : 0);

/** La página otra vez desde «Mesas», con la sesión que el teléfono ya tiene. */
async function recargar(telefono) {
  await telefono.mirar((ruta) => {
    window.__antes = true;
    location.assign(ruta);
  }, `/staff/${comun.SLUG}`);
  if (!(await esperarA(() => telefono.mirar(() => !window.__antes && document.readyState === 'complete').catch(() => false), { plazo: 30_000 }))) throw new Error('La página no se volvió a cargar.');
  await telefono.buscar({ empieza: 'Mesa 1, ' });
  // Recién cargada, el navegador todavía acomoda la ventana: un toque ahí puede no llegarle a la página.
  await esperar(2000);
}

// ── Agotado ────────────────────────────────────────────────────────────────────────────────────────────────────

export async function pasoAgotado({ telefono, comprobar, foto, VUELTAS, medidas }) {
  decir('▶ «Agotado»: un nombre con el teclado abierto');
  const CAMPO = { campo: 'Buscar platillo' };
  await tocarHasta(telefono, { boton: 'Agotado' }, () => telefono.hay(CAMPO));
  await tocarHasta(telefono, CAMPO, () => telefono.tecladoALaVista());
  await telefono.teclear('de');
  await esperar(2500);
  /** Los nombres que se ven enteros entre el campo y el borde de lo que no tapa el teclado. */
  const aLaVista = () =>
    telefono.mirar(() => {
      const campo = document.querySelector('[role="dialog"] input');
      const hasta = window.visualViewport.offsetTop + window.visualViewport.height;
      return [...document.querySelectorAll('[role="dialog"] [data-platillo] button[aria-expanded]')]
        .map((b) => ({ nombre: b.getAttribute('aria-label'), r: b.getBoundingClientRect() }))
        .filter(({ r }) => r.top >= campo.getBoundingClientRect().bottom && r.bottom <= hasta - 8)
        .map(({ nombre }) => nombre);
    });
  const arribaDe = (nombre) => telefono.mirar((n) => Math.round(document.querySelector(`[role="dialog"] button[aria-label="${n}"]`).getBoundingClientRect().top), nombre);
  const tocarNombre = async (nombre) => {
    const que = { boton: nombre };
    await prepararRastro(telefono, que);
    const antes = await arribaDe(nombre);
    await tocarEnPunto(telefono, await puntoDe(telefono, que));
    await esperar(1500);
    const r = await rastroDelUltimoToque(telefono);
    return { abiertas: await telefono.mirar(nombreDeFicha), conTeclado: await telefono.tecladoALaVista(), corrida: (await arribaDe(nombre)) - antes, llego: Boolean(r?.suClick), sucesos: r?.sucesos };
  };
  const vueltas = [];
  for (let vez = 0; vez < Math.min(VUELTAS, 3); vez += 1) {
    const nombres = await aLaVista();
    if (!nombres.length) throw new Error('Con el teclado abierto no se ve entero ningún nombre.');
    const nombre = nombres[vez % nombres.length];
    const abierto = await tocarNombre(nombre);
    if (vez === 0) await foto('agotado-con-teclado');
    // El mismo toque con el teclado ya guardado: cierra la ficha y la vuelve a abrir.
    await telefono.mirar(() => document.activeElement?.blur());
    await esperarA(async () => !(await telefono.tecladoALaVista()), { plazo: 10_000 });
    await esperar(1200);
    if ((await telefono.mirar(nombreDeFicha)).length) await tocarNombre(nombre);
    const sinTeclado = await tocarNombre(nombre);
    await tocarNombre(nombre); // se cierra para la siguiente
    vueltas.push({ nombre, abierto, sinTeclado });
    decir(`    «${nombre}»: con teclado ${JSON.stringify(abierto)} · sin teclado ${JSON.stringify(sinTeclado)}`);
    await tocarHasta(telefono, CAMPO, () => telefono.tecladoALaVista());
    await esperar(1500);
  }
  medidas.agotado = vueltas;
  const solaLaSuya = (v, cual) => v[cual].abiertas.length === 1 && v[cual].abiertas[0] === v.nombre;
  const cuenta = (f) => [vueltas.every(f), `${vueltas.filter(f).length} de ${vueltas.length}`];
  comprobar('con el teclado abierto, el primer toque en un nombre abre su ficha y sólo la suya', ...cuenta((v) => solaLaSuya(v, 'abierto') && v.abierto.llego));
  comprobar('y con el teclado cerrado, el mismo toque abre la misma ficha', ...cuenta((v) => solaLaSuya(v, 'sinTeclado') && v.sinTeclado.llego));
  await telefono.tocar({ boton: 'Cerrar' });
}

// ── La tarjeta de los avisos ──────────────────────────────────────────────────────────────────────────────────

const TARJETA = '[aria-label="Avisos en este aparato"]';
const esDeLosAvisos = (p) => p.metodo === 'POST' && p.ruta.endsWith('/op/avisos/este');

/** Corre en la página: cuándo apareció la tarjeta, qué clics llegaron y si el toque pidió el permiso de avisos. */
const vigilarLaTarjeta = (selector) => {
  const v = (window.__tarjeta = { aparecio: null, clics: [], pidio: false });
  const mira = () => {
    if (v.aparecio === null && document.querySelector(selector)) v.aparecio = Date.now();
  };
  new MutationObserver(mira).observe(document.body, { subtree: true, childList: true });
  window.addEventListener('click', () => v.clics.push(Date.now()), true);
  // Sin la ventana del sistema, que taparía lo que sigue: basta con saber que se pidió.
  if (window.Notification) window.Notification.requestPermission = () => ((v.pidio = true), Promise.resolve('default'));
  mira();
};
const loDeLaTarjeta = (selector) => ({
  ...window.__tarjeta,
  mesaAbierta: [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === '← Mesas'),
  abierta: Boolean(document.querySelector(`${selector} details[open]`)),
});
/** Qué hay en el punto donde se va a tocar, antes de que llegue la tarjeta: la mesa, o lo que sea, y dónde está la mesa 1. */
const enElPunto = ({ x, y, tarjeta }) => {
  const e = document.elementFromPoint(x, y);
  const r = document.querySelector('button[aria-label^="Mesa 1,"]')?.getBoundingClientRect();
  return {
    mesa: e?.closest('button[aria-label^="Mesa "]')?.getAttribute('aria-label') ?? null,
    que: e ? `${e.tagName.toLowerCase()} «${e.textContent.trim().slice(0, 30)}»` : null,
    tarjeta: Boolean(document.querySelector(tarjeta)),
    mesa1: r ? [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)] : null,
    punto: [Math.round(x), Math.round(y)],
    desplazado: Math.round(window.scrollY),
  };
};
const lasMesas = () =>
  Object.fromEntries(
    [...document.querySelectorAll('button[aria-label^="Mesa "]')]
      .map((b) => [/^Mesa \d+/.exec(b.getAttribute('aria-label'))[0], b.getBoundingClientRect()])
      .filter(([, r]) => r.bottom > 0 && r.top < window.innerHeight)
      .map(([mesa, r]) => [mesa, r.top]),
  );

export async function pasoTarjeta({ telefono, frente, servidor, duena, comprobar, foto, medidas }) {
  decir('▶ La tarjeta de los avisos llega a «Mesas»');
  // Sólo en el ensayo: el Chromium sin cabeza da los avisos por bloqueados, y un teléfono de verdad empieza sin que se le haya preguntado.
  await telefono.pagina?.addInitScript(() => Object.defineProperty(window.Notification, 'permission', { get: () => 'default' }));
  // Con veinte mesas más, la página se puede desplazar hasta dejar arriba, sin verse, el sitio de la tarjeta.
  const rid = servidor.sql(`select id from restaurante where slug = '${comun.SLUG}'`);
  const creadas = await duena('POST', `/restaurantes/${rid}/mesas`, { cantidad: 20 });
  if (creadas.estado !== 201) throw new Error(`No se crearon las mesas: HTTP ${creadas.estado}`);
  const llegaLaTarjeta = async (soltar) => {
    soltar();
    if (!(await esperarA(() => telefono.mirar((s) => Boolean(document.querySelector(s)), TARJETA), { plazo: 70_000 }))) throw new Error('La tarjeta de los avisos no llegó.');
  };

  // a) Lo que se veía no se mueve.
  let soltar = frente.retener(esDeLosAvisos);
  await recargar(telefono);
  await telefono.mirar(() => window.scrollTo(0, 600));
  await esperar(1000);
  const sinTarjeta = !(await telefono.mirar((s) => Boolean(document.querySelector(s)), TARJETA));
  const antes = await telefono.mirar(lasMesas);
  await llegaLaTarjeta(soltar);
  await esperar(1500);
  const despues = await telefono.mirar(lasMesas);
  const arriba = await telefono.mirar((s) => document.querySelector(s).getBoundingClientRect().bottom <= 0, TARJETA);
  const corridas = Object.keys(antes).map((mesa) => (mesa in despues ? Math.abs(despues[mesa] - antes[mesa]) : Infinity));
  const peor = Math.max(...corridas);
  await foto('tarjeta-arriba');
  comprobar('la tarjeta de los avisos llega sin mover las mesas que se veían', sinTarjeta && arriba && corridas.length > 0 && peor <= 2, `${corridas.length} mesas a la vista; ${Number.isFinite(peor) ? `la que más se movió, ${redondear(peor)} px` : 'alguna dejó de verse'}`);

  // b) Un toque justo cuando llega. Primero se mira dónde queda el botón de la tarjeta, y ahí habrá antes una mesa.
  await recargar(telefono);
  await telefono.mirar(() => window.scrollTo(0, 0));
  if (!(await esperarA(() => telefono.mirar((s) => Boolean(document.querySelector(`${s} button, ${s} summary`)), TARJETA), { plazo: 30_000 }))) {
    await foto('tarjeta-sin-nada');
    throw new Error(`La tarjeta no tiene nada que tocar: ${await telefono.mirar((s) => `${window.Notification?.permission} · ${document.querySelector(s)?.textContent}`, TARJETA)}`);
  }
  await esperar(1000);
  const enLaPagina = await telefono.mirar((s) => {
    const control = document.querySelector(`${s} button, ${s} summary`);
    const [r, mesa] = [control.getBoundingClientRect(), document.querySelector('button[aria-label^="Mesa 1,"]').getBoundingClientRect()];
    // Donde el control y la columna de la mesa 1 se cruzan: en el iPhone el control ocupa todo el ancho y su centro cae
    // entre las dos columnas, donde no hay mesa (run 52673104133).
    const [desde, hasta] = [Math.max(r.left, mesa.left), Math.min(r.right, mesa.right)];
    return { x: hasta > desde ? (desde + hasta) / 2 : r.x + r.width / 2, y: r.y + r.height / 2, mesa: mesa.top, control: control.textContent.trim() };
  }, TARJETA);
  let punto;
  if (telefono.sesion) {
    const aPantalla = await telefono.aPantalla({ empieza: 'Mesa 1, ' }, enLaPagina.mesa);
    punto = { x: enLaPagina.x, y: aPantalla(enLaPagina.y) };
  } else {
    const r = await telefono.buscar({ empieza: 'Mesa 1, ' });
    const inicio = await telefono.inicioDeLaPagina(r.interior);
    punto = { x: inicio.x + enLaPagina.x * r.escala, y: inicio.y + enLaPagina.y * r.escala };
  }
  await foto('tarjeta-a-la-vista');

  /** Cuánto se espera para soltar tras empezar el toque; negativo, se suelta antes. Se ajusta solo. */
  let adelanto = 150;
  const vueltas = [];
  const pegados = () => vueltas.filter((v) => v.tras !== null && v.tras >= 0 && v.tras < 500);
  for (let vez = 1; vez <= 8 && pegados().length < 2; vez += 1) {
    soltar = frente.retener(esDeLosAvisos);
    await recargar(telefono);
    await telefono.mirar(() => window.scrollTo(0, 0));
    await esperar(500);
    const antesDeLlegar = await telefono.mirar(enElPunto, { ...enLaPagina, tarjeta: TARJETA });
    const debajo = antesDeLlegar.mesa;
    if (!debajo) decir(`    antes de llegar la tarjeta, en el punto: ${JSON.stringify(antesDeLlegar)}`);
    await telefono.mirar(vigilarLaTarjeta, TARJETA);
    if (adelanto >= 0) {
      const toque = tocarEnPunto(telefono, punto);
      await esperar(adelanto);
      soltar();
      await toque;
    } else {
      soltar();
      await esperar(-adelanto);
      await tocarEnPunto(telefono, punto);
    }
    await esperar(1500);
    const v = await telefono.mirar(loDeLaTarjeta, TARJETA);
    const tras = v.clics.length && v.aparecio !== null ? v.clics[0] - v.aparecio : null;
    vueltas.push({ vez, debajo, antesDeLlegar, tras, pidio: v.pidio, mesaAbierta: v.mesaAbierta, abierta: v.abierta });
    decir(`    vuelta ${vez}: en ese punto estaba «${debajo}»; el toque llegó ${tras === null ? 'no se sabe cuándo' : `${tras} ms tras aparecer la tarjeta`}${v.pidio ? '; pidió el permiso de avisos' : ''}${v.abierta ? '; abrió «Cómo ponerla»' : ''}${v.mesaAbierta ? '; abrió una mesa' : ''}`);
    // Que la siguiente caiga a unos 200 ms de llegada la tarjeta.
    if (tras !== null) adelanto = Math.max(-300, Math.min(3000, adelanto + (tras - 200)));
    else if (v.aparecio === null) adelanto = Math.max(-300, adelanto - 300);
  }
  medidas.tarjeta = { corridas, control: enLaPagina.control, vueltas };
  const quietos = pegados().filter((v) => !v.pidio && !v.abierta && !v.mesaAbierta);
  comprobar(
    'un toque en una mesa justo cuando llega la tarjeta no cae en su botón ni abre nada',
    pegados().length >= 2 && quietos.length === pegados().length && pegados().every((v) => v.debajo?.startsWith('Mesa ')),
    pegados().map((v) => `${v.tras} ms ${v.pidio ? 'pidió el permiso' : v.abierta ? `abrió «${enLaPagina.control}»` : v.mesaAbierta ? 'abrió una mesa' : 'sin efecto'}`).join(' · ') || 'ningún toque llegó pegado',
  );
  await recargar(telefono);
}

// ── El pedido que entra mientras el dedo desliza ───────────────────────────────────────────────────────────────

/**
 * Corre en la página: cuadro por cuadro, cuánto se movió en la pantalla **lo que se estaba leyendo** en el cuadro de antes (la
 * hoja de texto que había a dos quintos de la pantalla), cuánto va desplazado, cuánto mide la página y cuánto la ventana. Los
 * dos altos van aparte: al deslizar, la barra del navegador se esconde y la ventana cambia sin que haya llegado nada.
 */
const grabar = () => {
  const v = (window.__traza = []);
  const loLeido = () => {
    const [x, y] = [window.innerWidth / 2, window.innerHeight * 0.4];
    for (const [dx, dy] of [[0, 0], [0, 20], [0, -20], [-100, 0], [-100, 20], [-100, -20], [0, 40], [0, -40]]) {
      const e = document.elementFromPoint(x + dx, y + dy);
      if (e && !e.childElementCount && !e.closest('[data-fijo], [data-franja]')) return e;
    }
    return document.elementFromPoint(x, y);
  };
  let antes = null;
  const ver = () => {
    if (window.__traza !== v || v.length >= 900) return;
    const movido = antes?.nodo.isConnected ? antes.nodo.getBoundingClientRect().top - antes.arriba : null;
    v.push([performance.now(), window.scrollY, movido, document.documentElement.scrollHeight, window.innerHeight]);
    const nodo = loLeido();
    antes = nodo && { nodo, arriba: nodo.getBoundingClientRect().top };
    requestAnimationFrame(ver);
  };
  ver();
};
const loGrabado = () => [window.__traza, (window.__traza = null)][0];

/**
 * De la traza. `recorrido`: cuánto subió en la pantalla lo que se iba leyendo, sumando cuadro por cuadro; no depende de cuántos
 * cuadros pintó el teléfono. «Llegar» es que la página crezca lo de una comanda (la franja de otra mesa mide menos). Los ms
 * se cuentan desde que la lista arranca: `duro`, hasta que para; `entro`, hasta que la página cambia por primera vez (en el
 * iPhone la franja entra antes que la comanda, y ahí ya puede cortarse la inercia).
 */
function analizar(cuadros) {
  const recorrido = redondear(-cuadros.reduce((suma, c) => suma + (c[2] ?? 0), 0));
  const alFinal = cuadros.at(-1);
  const alFondo = alFinal[3] - alFinal[4] - alFinal[1] < 40;
  const movidos = cuadros.filter((c) => Math.abs(c[2] ?? 0) >= 1);
  const arranco = movidos[0]?.[0] ?? cuadros[0][0];
  const duro = Math.round((movidos.at(-1)?.[0] ?? arranco) - arranco);
  const comanda = cuadros.findIndex((c, n) => n > 1 && c[3] - cuadros[n - 1][3] >= 200);
  if (comanda < 0) return { llego: false, recorrido, alFondo, duro };
  const primero = cuadros.find((c) => c[3] - cuadros[0][3] >= 10);
  return { llego: true, recorrido, alFondo, duro, entro: Math.round(primero[0] - arranco), crecio: Math.round(alFinal[3] - cuadros[0][3]) };
}

/**
 * Lo que la lista avanzó por sí sola en cada cuadro de la traza: lo que subió `scrollY`, menos la compensación en los cuadros
 * en que la página creció y saltó eso mismo. Vale con y sin compensar.
 */
const pasosDe = (cuadros) =>
  cuadros.slice(1).map(([t, y, , alto], n) => {
    const [tAntes, yAntes, , altoAntes] = cuadros[n];
    const [dy, crece] = [y - yAntes, alto - altoAntes];
    return { t, tAntes, crece, paso: dy - (crece > 0 && dy >= 0.8 * crece ? crece : 0) };
  });
const arranqueDe = (pasos) => pasos.find((p) => Math.abs(p.paso) >= 1)?.t;
const sumaDe = (pasos) => pasos.reduce((suma, p) => suma + p.paso, 0);

/**
 * `resto`: cuánto siguió la lista desde que entró algo (la franja o la comanda). `quedaba`: cuánto le faltaba a esa misma
 * altura al deslizamiento sin pedidos, en la mediana. Se cuenta desde el cuadro de antes: en Android simulado un solo cuadro
 * trae la comanda y medio recorrido.
 */
function trasEntrar(pasos, sinPedidos) {
  const i = pasos.findIndex((p) => p.crece === 20 || p.crece >= 200);
  const arranco = arranqueDe(pasos);
  if (i < 0 || arranco === undefined) return {};
  const aLos = Math.max(0, pasos[i].tAntes - arranco);
  const quedaba = mediana(sinPedidos.map((b) => sumaDe(b.filter((p) => p.t - arranqueDe(b) > aLos))));
  return { resto: Math.round(sumaDe(pasos.slice(i))), quedaba: Math.round(quedaba) };
}

/** Lo menos que tiene que faltarle al deslizamiento para que se pueda decir que algo lo paró (supuesto). */
const QUEDABA_MINIMO = 60;
/** Lo más que puede separarse del dedo lo que está debajo. En Android simulado se midieron de -2 a 2 px (supuesto). */
const PEGADO_AL_DEDO = 20;

/**
 * En iPhone esto se mide y no se juzga: es un límite conocido de la compensación de T-4.128 (decidido el 30 de diciembre de
 * 2026, sin tocar el código). Las cifras de referencia son las del run 52683070990: si una medida nueva sale peor, se ve.
 */
const LIMITE = 'Límite conocido de T-4.128 en iPhone';
const DE_REFERENCIA = {
  inercia: 'De referencia: siguió 2 a 47 px de 20 a 268 en iOS 26 y 7 a 74 de 105 a 407 en iOS 18',
  dedo: 'De referencia: se fue 389 px en iOS 26 y 407 en iOS 18',
};

/** Un dedo que sube rápido un quinto de pantalla y se levanta sin frenar: la lista sigue sola sin llegar al fondo. */
async function lanzar(telefono) {
  if (telefono.sesion) {
    const { width, height } = await telefono.ventana();
    await telefono.sesion.gesto([
      { type: 'pointerMove', duration: 0, x: Math.round(width / 2), y: Math.round(height * 0.64) },
      { type: 'pointerDown', button: 0 },
      { type: 'pointerMove', duration: 150, x: Math.round(width / 2), y: Math.round(height * 0.44) },
      { type: 'pointerUp', button: 0 },
    ]);
  } else if (telefono.deslizar) {
    await telefono.deslizar(600, 450); // el ensayo: casi sin inercia
  } else {
    const r = await telefono.buscar({ boton: '← Mesas' });
    const inicio = await telefono.inicioDeLaPagina(r.interior);
    const [x, y] = [(px) => Math.round(inicio.x + px * r.escala), (px) => Math.round(inicio.y + px * r.escala)];
    await telefono.orden(`input swipe ${x(r.ancho / 2)} ${y(r.alto * 0.64)} ${x(r.ancho / 2)} ${y(r.alto * 0.44)} 150`);
  }
}

const DEDO_ARRIBA = '/__dedo-arriba';
const delPiso = (p) => p.metodo === 'GET' && /\/op\/(mesas|comandas)/.test(p.ruta);
/** Quién está sentado en la mesa 1: se sientan una vez, aunque corran los dos pasos. */
let sentados = null;

/** Lo que se pide por fuera del teléfono para que entre en su pantalla. */
async function laCocina({ servidor, otro, mesas, comensal }) {
  const platillos = servidor
    .sql(`select p.id from platillo p join restaurante r on r.id = p.restaurante_id where r.slug = '${comun.SLUG}' and p.disponible and p.activo order by p.nombre limit 5`)
    .split('\n')
    .filter(Boolean);
  sentados ??= [comensal, await comun.ComensalHttp.sentar(servidor, otro, mesas[0]), await comun.ComensalHttp.sentar(servidor, otro, mesas[0])];
  const enLaUno = sentados;
  /** Un pedido largo en la mesa 1: los tres piden cinco platillos y sale cuando confirma el último. */
  const pedidoLargo = async () => {
    for (const c of enLaUno) for (const id of platillos) await c.agregar(id);
    for (const c of enLaUno) await c.confirmar();
  };
  const unPedido = async (c) => {
    await c.agregar(platillos[0]);
    await c.confirmar();
  };
  const servirTodo = async () => {
    for (const { id } of (await otro.http.pedir('GET', '/comandas')).datos.comandas) {
      await otro.http.pedir('POST', `/comandas/${id}/atender`);
      await otro.http.pedir('POST', `/comandas/${id}/servir`);
    }
    await esperar(2500);
  };
  return { enLaUno, pedidoLargo, unPedido, servirTodo };
}

// ── La inercia, medida (para T-4.128; no juzga a Carta) ──────────────────────────────────────────────────────────

/** El bloque que queda bajo el dedo al bajarlo, y cuadro por cuadro dónde están los dos. */
const grabarElArrastre = (ruta) => {
  const v = (window.__arrastre = []);
  let dedo = null;
  let bloque = null;
  const opciones = { capture: true, passive: true };
  window.addEventListener(
    'touchstart',
    (e) => {
      dedo = e.touches[0].clientY;
      const tocado = document.elementFromPoint(e.touches[0].clientX, dedo);
      bloque = tocado?.closest('[data-miembro]') ?? tocado;
      void fetch(ruta, { cache: 'no-store' });
    },
    { ...opciones, once: true },
  );
  window.addEventListener('touchmove', (e) => (dedo = e.touches[0].clientY), opciones);
  window.addEventListener('touchend', () => (dedo = null), opciones);
  const ver = () => {
    if (window.__arrastre !== v || v.length >= 900) return;
    if (dedo !== null && bloque?.isConnected) v.push([performance.now(), dedo, bloque.getBoundingClientRect().top, document.documentElement.scrollHeight, window.scrollY]);
    requestAnimationFrame(ver);
  };
  ver();
};
const loArrastrado = () => [window.__arrastre, (window.__arrastre = null)][0];
const DEDO_ABAJO = '/__dedo-abajo';

/** Arrastra despacio cuatro décimas de pantalla, con el dedo puesto todo el rato. */
async function arrastrarDespacio(telefono) {
  if (telefono.sesion) {
    const { width, height } = await telefono.ventana();
    const [x, y] = [Math.round(width / 2), (parte) => Math.round(height * parte)];
    await telefono.sesion.gesto([
      { type: 'pointerMove', duration: 0, x, y: y(0.75) },
      { type: 'pointerDown', button: 0 },
      { type: 'pointerMove', duration: 3000, x, y: y(0.35) },
      { type: 'pause', duration: 800 },
      { type: 'pointerUp', button: 0 },
    ]);
  } else if (telefono.deslizar) {
    await telefono.deslizar(750, 350, 3000); // el ensayo: un dedo de Chromium
  } else {
    const r = await telefono.buscar({ boton: '← Mesas' });
    const inicio = await telefono.inicioDeLaPagina(r.interior);
    const [x, y] = [(px) => Math.round(inicio.x + px * r.escala), (px) => Math.round(inicio.y + px * r.escala)];
    await telefono.orden(`input swipe ${x(r.ancho / 2)} ${y(r.alto * 0.75)} ${x(r.ancho / 2)} ${y(r.alto * 0.35)} 3800`);
  }
}

/**
 * De un arrastre: a cuánto del dedo iba el bloque antes de que entrara el pedido y a cuánto después. 0 de diferencia es que
 * lo sigue; con lo que mide una comanda, que se le fue.
 */
function separacion(cuadros) {
  const i = cuadros.findIndex((c) => c[3] - cuadros[0][3] >= 200);
  if (i < 5 || cuadros.length - i < 5) return { conDato: false, cuadros: cuadros.length };
  const distancia = (c) => c[2] - c[1];
  const antes = mediana(cuadros.slice(Math.max(0, i - 10), i).map(distancia));
  const despues = cuadros.slice(i + 2).map(distancia);
  return {
    conDato: true,
    seSepara: Math.round(mediana(despues) - antes),
    loMas: Math.round(despues.reduce((m, d) => (Math.abs(d - antes) > Math.abs(m) ? d - antes : m), 0)),
    dedoAlEntrar: Math.round(cuadros[i][0] - cuadros[0][0]),
    dedoDespues: Math.round(cuadros[i][1] - cuadros.at(-1)[1]),
  };
}

/**
 * De un deslizamiento: lo que avanzó la lista **por sí sola**, sumando `scrollY` sólo en los cuadros donde la página no cambió
 * de alto (en los otros va la compensación). Vale igual con y sin compensar. `sigue`: cuánto y cuántos ms más se movió
 * después del primer cambio de la página.
 */
function avance(cuadros) {
  const pasos = cuadros.slice(1).map((c, n) => ({ t: c[0], dy: c[1] - cuadros[n][1], cambio: c[3] !== cuadros[n][3] }));
  const solos = pasos.filter((p) => !p.cambio);
  const movidos = solos.filter((p) => Math.abs(p.dy) >= 1);
  const suma = (l) => Math.round(l.reduce((total, p) => total + p.dy, 0));
  const primero = pasos.find((p) => p.cambio);
  const despues = primero ? movidos.filter((p) => p.t > primero.t) : [];
  return {
    avanzo: suma(solos),
    duro: Math.round((movidos.at(-1)?.t ?? 0) - (movidos[0]?.t ?? 0)),
    ...(primero && {
      entro: Math.round(primero.t - (movidos[0]?.t ?? 0)),
      sigue: { px: suma(despues), ms: Math.round((despues.at(-1)?.t ?? primero.t) - primero.t) },
    }),
  };
}

const CADA = 5;

export async function pasoInercia(contexto) {
  const { telefono, frente, servidor, otro, mesas, comprobar, foto, medidas } = contexto;
  decir('▶ La inercia, medida: sin pedidos, con tres, con uno y con el dedo puesto');
  const { enLaUno, pedidoLargo, unPedido, servirTodo } = await laCocina(contexto);
  const enOtras = [await comun.ComensalHttp.sentar(servidor, otro, mesas[1]), await comun.ComensalHttp.sentar(servidor, otro, mesas[2])];
  const tres = async () => {
    for (const c of [enLaUno[0], ...enOtras]) await unPedido(c);
  };
  const uno = () => unPedido(enLaUno[0]);
  await pedidoLargo();
  await tocarHasta(telefono, { empieza: 'Mesa 1, ' }, () => telefono.hay({ boton: 'Atender' }));
  await esperar(2000);

  const enLasPersonas = async () => {
    await telefono.mirar(() => (document.body.style.paddingBottom = '3000px'));
    await telefono.mirar(() => window.scrollTo(0, 0));
    await esperar(500);
    await telefono.mirar(() => window.scrollBy(0, document.querySelector('[data-miembro]').getBoundingClientRect().top - window.innerHeight * 0.3));
    await esperar(1500);
  };
  const trazas = [];
  const casos = {};
  const anotar = (caso, v) => {
    (casos[caso] ??= []).push(v);
    decir(`    ${caso}: ${JSON.stringify(v)}`);
  };

  let soltar = null;
  let sueltas = null;
  frente.paginas.set(DEDO_ARRIBA, (_, salida) => {
    sueltas ??= soltar?.() ?? null;
    salida.writeHead(204).end();
  });
  // Con el dedo puesto, el pedido sale un segundo después de bajarlo: a media pasada.
  frente.paginas.set(DEDO_ABAJO, (_, salida) => {
    const esta = soltar;
    setTimeout(() => (sueltas ??= esta?.() ?? null), 1000);
    salida.writeHead(204).end();
  });
  const reponer = async () => {
    await servirTodo();
    await pedidoLargo();
    await esperar(2500);
  };
  const deslizar = async (caso, pedir) => {
    await enLasPersonas();
    soltar = pedir && frente.retener(delPiso);
    sueltas = null;
    if (pedir) {
      await pedir();
      await esperar(1500);
    }
    await telefono.mirar(grabar);
    if (pedir) await telefono.mirar((ruta) => window.addEventListener('touchend', () => fetch(ruta, { cache: 'no-store' }), { once: true, capture: true, passive: true }), DEDO_ARRIBA);
    await lanzar(telefono);
    await esperar(3000);
    const porElDedo = !pedir || sueltas !== null;
    if (pedir) sueltas ??= soltar();
    const cuadros = await telefono.mirar(loGrabado);
    trazas.push({ caso, cuadros: cuadros.map(([t, y, , alto, ventana]) => [Math.round(t - cuadros[0][0]), Math.round(y), alto, ventana]) });
    anotar(caso, { ...avance(cuadros), ...(pedir && { porElDedo }) });
    if (pedir) await reponer();
  };
  for (let vez = 0; vez < CADA; vez += 1) await deslizar('sinPedidos', null);
  for (let vez = 0; vez < CADA; vez += 1) await deslizar('conTres', tres);
  await foto('inercia-tras-deslizar');
  for (let vez = 0; vez < CADA; vez += 1) await deslizar('conUno', uno);

  for (let vez = 0; vez < CADA; vez += 1) {
    await enLasPersonas();
    await telefono.mirar(() => window.scrollBy(0, -200));
    await esperar(500);
    soltar = frente.retener(delPiso);
    sueltas = null;
    await uno();
    await esperar(1500);
    await telefono.mirar(grabarElArrastre, DEDO_ABAJO);
    await arrastrarDespacio(telefono);
    await esperar(1500);
    sueltas ??= soltar();
    const cuadros = await telefono.mirar(loArrastrado);
    trazas.push({ caso: 'arrastre', cuadros: cuadros.map(([t, dedo, arriba, alto, y]) => [Math.round(t - cuadros[0][0]), Math.round(dedo), Math.round(arriba), alto, Math.round(y)]) });
    anotar('arrastre', separacion(cuadros));
    await reponer();
  }
  frente.paginas.delete(DEDO_ARRIBA);
  frente.paginas.delete(DEDO_ABAJO);

  medidas.inercia = { casos, trazas };
  const lista = (caso, f) => (casos[caso] ?? []).map(f).join(' · ');
  decir(`    avanzó (px) sin pedidos: ${lista('sinPedidos', (v) => v.avanzo)}; con tres: ${lista('conTres', (v) => v.avanzo)}; con uno: ${lista('conUno', (v) => v.avanzo)}`);
  decir(`    siguió tras el primer cambio, con tres: ${lista('conTres', (v) => (v.sigue ? `${v.sigue.px} px en ${v.sigue.ms} ms` : '–'))}; con uno: ${lista('conUno', (v) => (v.sigue ? `${v.sigue.px} px en ${v.sigue.ms} ms` : '–'))}`);
  decir(`    con el dedo puesto, se separó (px): ${lista('arrastre', (v) => (v.conDato ? v.seSepara : 'sin dato'))}`);
  const conPedidos = [...(casos.conTres ?? []), ...(casos.conUno ?? [])];
  comprobar(
    'la medición tiene sus vueltas con dato (no juzga a Carta: las cifras van arriba)',
    conPedidos.filter((v) => v.sigue && v.porElDedo).length >= 2 * CADA - 2,
    `${conPedidos.filter((v) => v.sigue && v.porElDedo).length} de ${2 * CADA} deslizamientos; ${(casos.arrastre ?? []).filter((v) => v.conDato).length} de ${CADA} arrastres`,
  );
}

export async function pasoDeslice(contexto) {
  const { telefono, frente, servidor, otro, mesas, comprobar, sinJuzgar, foto, VUELTAS, medidas } = contexto;
  const enIphone = Boolean(telefono.sesion);
  decir('▶ Tres pedidos entran mientras la mesa se desliza');
  const { enLaUno, pedidoLargo, unPedido, servirTodo } = await laCocina(contexto);
  const enOtras = [await comun.ComensalHttp.sentar(servidor, otro, mesas[1]), await comun.ComensalHttp.sentar(servidor, otro, mesas[2])];
  /** Tres cosas que entran a la vez: otro pedido de la mesa 1 y uno de cada una de las otras dos. */
  const tresPedidos = async () => {
    for (const c of [enLaUno[0], ...enOtras]) await unPedido(c);
  };
  const alto = () => telefono.mirar(() => document.documentElement.scrollHeight);
  const creceConTres = async (pedir) => {
    const antes = await alto();
    await pedir();
    await esperarA(async () => (await alto()) !== antes, { plazo: 15_000 });
    await esperar(2000);
    return (await alto()) - antes;
  };
  await pedidoLargo();
  await tocarHasta(telefono, { empieza: 'Mesa 1, ' }, () => telefono.hay({ boton: 'Atender' }));
  await esperar(2000);

  /**
   * Desde las personas de la mesa: lo que entra se pinta arriba de ellas. Con sitio de sobra debajo, puesto por la prueba:
   * si la lista llega al fondo, ahí termina la inercia y los dos recorridos salen iguales.
   */
  const enLasPersonas = async () => {
    await telefono.mirar(() => (document.body.style.paddingBottom = '3000px'));
    await telefono.mirar(() => window.scrollTo(0, 0));
    await esperar(500);
    await telefono.mirar(() => window.scrollBy(0, document.querySelector('[data-miembro]').getBoundingClientRect().top - window.innerHeight * 0.3));
    await esperar(1500);
  };
  const trazas = [];
  const grabado = async () => {
    const cuadros = await telefono.mirar(loGrabado);
    // Los cuadros enteros quedan en la corrida: un rojo se mira ahí antes de repetirlo.
    trazas.push(cuadros.map(([t, y, movido, alto, ventana]) => [Math.round(t - cuadros[0][0]), Math.round(y), movido === null ? null : redondear(movido), alto, ventana]));
    return analizar(cuadros);
  };
  // Primero, el mismo dedo sin que llegue nada: a dónde va a parar lo que se lee.
  const sinPedidos = [];
  const duran = [];
  for (let vez = 0; vez < 5; vez += 1) {
    await enLasPersonas();
    await telefono.mirar(grabar);
    await lanzar(telefono);
    await esperar(3000);
    const v = await grabado();
    if (v.alFondo) throw new Error('Sin pedidos la lista llegó al fondo: no hay con qué comparar.');
    sinPedidos.push(v.recorrido);
    duran.push(v.duro);
  }
  const base = mediana(sinPedidos);
  const pasosSinPedidos = trazas.map(pasosDe);
  const inercia = mediana(duran);
  decir(`    sin pedidos, lo leído sube ${sinPedidos.join(' · ')} px, en ${duran.join(' · ')} ms`);

  // Después, con pedidos. Se sueltan cuando la página avisa que el dedo se levantó: la orden de deslizar no vuelve hasta que
  // la lista para.
  let soltar = null;
  let sueltas = null;
  frente.paginas.set(DEDO_ARRIBA, (_, salida) => {
    sueltas ??= soltar?.() ?? null;
    salida.writeHead(204).end();
  });
  const vueltas = [];
  /** Las que llegaron cuando, sin pedidos, la lista todavía se habría movido, y sin tocar el fondo. */
  const enMarcha = () => vueltas.filter((v) => v.llego && v.porElDedo && v.entro < inercia - 200 && !v.alFondo);
  /** De ésas, las que entraron cuando todavía faltaba tramo: son las que dicen si la lista se paró. */
  const juzgables = () => enMarcha().filter((v) => v.quedaba >= QUEDABA_MINIMO);
  for (let vez = 1; vez <= Math.min(VUELTAS, 5) && (enMarcha().length < 3 || juzgables().length < 3); vez += 1) {
    await enLasPersonas();
    soltar = frente.retener(delPiso);
    sueltas = null;
    await tresPedidos();
    await esperar(1500); // el teléfono ya pidió el piso, y la respuesta espera en el camino
    await telefono.mirar(grabar);
    await telefono.mirar((ruta) => window.addEventListener('touchend', () => fetch(ruta, { cache: 'no-store' }), { once: true, capture: true, passive: true }), DEDO_ARRIBA);
    await lanzar(telefono);
    await esperar(1000);
    const porElDedo = sueltas !== null;
    sueltas ??= soltar();
    await esperar(porElDedo ? 2000 : 3000);
    const v = { vez, sueltas, porElDedo, ...(await grabado()) };
    Object.assign(v, trasEntrar(pasosDe(trazas.at(-1)), pasosSinPedidos));
    vueltas.push(v);
    decir(`    ${JSON.stringify(v)}`);
    if (vez === 1) await foto('tras-deslizar');
    await servirTodo();
    await pedidoLargo();
    await esperar(2500);
  }
  frente.paginas.delete(DEDO_ARRIBA);

  // Con el dedo puesto: el pedido sale un segundo después de bajarlo y se mira si lo que está debajo lo sigue.
  let porSoltar = null;
  frente.paginas.set(DEDO_ABAJO, (_, salida) => {
    const esta = porSoltar;
    setTimeout(() => esta?.(), 1000);
    salida.writeHead(204).end();
  });
  const arrastres = [];
  for (let vez = 0; vez < 3; vez += 1) {
    await enLasPersonas();
    await telefono.mirar(() => window.scrollBy(0, -200));
    await esperar(500);
    porSoltar = frente.retener(delPiso);
    await unPedido(enLaUno[0]);
    await esperar(1500);
    await telefono.mirar(grabarElArrastre, DEDO_ABAJO);
    await arrastrarDespacio(telefono);
    await esperar(1500);
    porSoltar();
    arrastres.push(separacion(await telefono.mirar(loArrastrado)));
    await servirTodo();
    await pedidoLargo();
    await esperar(2500);
  }
  frente.paginas.delete(DEDO_ABAJO);
  decir(`    con el dedo puesto: ${JSON.stringify(arrastres)}`);
  await telefono.mirar(() => (document.body.style.paddingBottom = ''));

  // Con la lista quieta, leyendo a media comanda: «Atender» va pegado abajo y entran otros tres.
  await telefono.mirar(() => window.scrollTo(0, 0));
  await esperar(500);
  await telefono.mirar(() => window.scrollBy(0, window.innerHeight * 0.3));
  await esperar(1500);
  /** Se apuntan los dos nodos, no lo que dicen: el pedido nuevo trae otro «Atender». */
  const apuntar = () =>
    telefono.mirar(() => {
      const atender = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Atender');
      let leido = null;
      for (let dy = 0; !leido || leido.childElementCount; dy += 12) {
        leido = document.elementFromPoint(window.innerWidth / 3, window.innerHeight * 0.4 + dy);
        if (dy > 120) break;
      }
      window.__quieto = [atender, leido].map((n) => ({ n, arriba: n.getBoundingClientRect().top }));
      return { atender: atender.getBoundingClientRect().top, leido: leido.textContent.trim().slice(0, 40) };
    });
  const cuanto = () => telefono.mirar(() => window.__quieto.map(({ n, arriba }) => (n.isConnected ? Math.round(Math.abs(n.getBoundingClientRect().top - arriba) * 10) / 10 : null)));
  const apuntado = await apuntar();
  const crecio = await creceConTres(tresPedidos);
  const [atender, leido] = await cuanto();
  await foto('quieta');

  medidas.deslice = { duran, sinPedidos, vueltas, arrastres, quieta: { ...apuntado, atenderMovido: atender, leidoMovido: leido, crecio }, trazas };

  const conInercia = enMarcha();
  const lista = (f) => vueltas.map(f).join(' · ');
  comprobar(
    'los pedidos llegan con la lista todavía moviéndose',
    conInercia.length >= 3,
    `sin pedidos se mueve ${inercia} ms; ${lista((v) => (v.llego ? `a los ${v.entro} ms${v.porElDedo ? '' : ', sin aviso del dedo'}${v.alFondo ? ', ya al fondo' : ''}` : 'no se vio llegar'))}`,
  );
  // Sin compensar, lo leído acaba una comanda más abajo (más de 300 px). El dedo no sale igual dos veces (en Android simulado,
  // 100 px de diferencia sin pedidos), así que se comparan las medianas con media comanda de margen: esto ve un salto o una
  // inercia cortada de ese tamaño, no uno menor (de eso se ocupa la comprobación que sigue). Si sin pedidos ya varía más que eso, no hay con qué medir y sale en rojo.
  const margen = Math.round(mediana(conInercia.map((v) => v.crecio)) / 2);
  // Sin el más alto ni el más bajo: en Android simulado un deslizamiento de cada tantos casi no arranca.
  const sinExtremos = [...sinPedidos].sort((a, b) => a - b).slice(1, -1);
  const ruido = Math.round(sinExtremos.at(-1) - sinExtremos[0]);
  const lejos = Math.round(Math.abs(mediana(conInercia.map((v) => v.recorrido)) - base));
  /** Lo que mide la inercia: en iPhone queda anotado con su motivo; en Android se juzga. */
  const deLaInercia = (nombre, bien, detalle) =>
    enIphone ? sinJuzgar(nombre, `${detalle}. ${LIMITE}: un pedido para la lista que se desliza. ${DE_REFERENCIA.inercia}`) : comprobar(nombre, bien, detalle);
  deLaInercia(
    'lo que se leía no salta: acaba a menos de media comanda de donde habría acabado sin los pedidos',
    conInercia.length > 0 && ruido < margen && lejos < margen,
    conInercia.length === 0
      ? 'ningún pedido llegó con la lista en marcha'
      : `sin pedidos subió ${sinPedidos.join(' · ')} px; con ellos ${conInercia.map((v) => `${v.recorrido} px`).join(' · ')}; entre medianas, ${lejos} px de ${margen}` +
          (ruido < margen ? '' : `; no se puede medir: sin pedidos ya varía ${ruido} px`),
  );
  const juzgadas = juzgables();
  deLaInercia(
    'lo que entra no para la lista: sigue al menos la mitad de lo que le faltaba sin los pedidos',
    juzgadas.length >= 2 && mediana(juzgadas.map((v) => v.resto / v.quedaba)) >= 0.5,
    juzgadas.length < 2
      ? `no se puede medir: sólo ${juzgadas.length} vueltas entraron con ${QUEDABA_MINIMO} px o más por recorrer`
      : juzgadas.map((v) => `a los ${v.entro} ms siguió ${v.resto} px de ${v.quedaba}`).join(' · '),
  );
  const conDato = arrastres.filter((a) => a.conDato);
  const [delDedo, seFue] = ['con el dedo puesto entra un pedido y lo que está debajo sigue al dedo', conDato.map((a) => a.seSepara)];
  if (enIphone) sinJuzgar(delDedo, `se fue ${seFue.join(' · ') || 'sin dato'} px. ${LIMITE}: con el dedo puesto la compensación no hace nada. ${DE_REFERENCIA.dedo}`);
  else
    comprobar(
      delDedo,
      conDato.length >= 2 && Math.abs(mediana(seFue)) <= PEGADO_AL_DEDO,
      conDato.length >= 2 ? `se separó ${seFue.join(' · ')} px` : `no se puede medir: sólo ${conDato.length} arrastres con dato`,
    );
  comprobar(
    'con la lista quieta, ni «Atender» ni lo que se lee se mueven más de 2 px',
    crecio > 0 && atender !== null && leido !== null && atender <= 2 && leido <= 2,
    `«Atender» ${atender} px y lo leído ${leido} px; la página creció ${crecio} px`,
  );
  await servirTodo();
  await telefono.mirar(() => window.scrollTo(0, 0));
  await telefono.tocar({ boton: '← Mesas' });
  await telefono.buscar({ empieza: 'Mesa 1, ' });
}

// ── Un toque sobre «Atender» recién movido ────────────────────────────────────────────────────────────────────

const PENDIENTES = '[data-ancla$=":pendiente"]';

/** Corre en la página: cuándo apareció el segundo pedido sin atender y qué clics llegaron, con su hora. */
const vigilarElSegundo = (pendientes) => {
  const v = (window.__segundo = { aparecio: null, clics: [] });
  new MutationObserver(() => {
    if (v.aparecio === null && document.querySelectorAll(pendientes).length > 1) v.aparecio = Date.now();
  }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-ancla'] });
  window.addEventListener('click', () => v.clics.push(Date.now()), true);
};
/** El centro del único «Atender», en la medida de la página; se apunta su nodo para saber después cuánto se movió. */
const apuntarAtender = () => {
  const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Atender');
  const r = b.getBoundingClientRect();
  window.__atender = { b, arriba: r.top };
  return { x: r.x + r.width / 2, y: r.y + r.height / 2, alto: document.documentElement.scrollHeight };
};
const loQueHayEn = ({ x, y, pendientes }) => {
  const e = document.elementFromPoint(x, y);
  const b = e?.closest('button');
  const cual = [...document.querySelectorAll(pendientes)].findIndex((c) => c.contains(b));
  return {
    ...window.__segundo,
    debajo: b?.textContent.trim() ?? null,
    que: b ? null : e && `${e.tagName.toLowerCase()} «${e.textContent.trim().slice(0, 30)}»`,
    pedido: cual < 0 ? null : cual + 1,
    movido: window.__atender.b.isConnected ? Math.round((window.__atender.b.getBoundingClientRect().top - window.__atender.arriba) * 10) / 10 : null,
  };
};

export async function pasoAtender(contexto) {
  const { telefono, frente, comprobar, foto, medidas } = contexto;
  decir('▶ Otro pedido de la mesa mueve «Atender»: un toque justo ahí');
  const { enLaUno, pedidoLargo, unPedido, servirTodo } = await laCocina(contexto);
  const atendidos = () => frente.peticiones.filter((p) => p.metodo === 'POST' && /\/op\/comandas\/[^/]+\/atender$/.test(p.ruta)).length;
  await servirTodo();
  await pedidoLargo();
  await tocarHasta(telefono, { empieza: 'Mesa 1, ' }, () => telefono.hay({ boton: 'Atender' }));
  /** Un pedido largo sin atender, con su «Atender» sin pegar a tres quintos de la pantalla y las acciones de la mesa debajo. */
  const preparar = async () => {
    await servirTodo();
    await pedidoLargo();
    await esperar(2500);
    await telefono.mirar(() => window.scrollTo(0, 0));
    await esperar(500);
    await telefono.mirar((p) => window.scrollBy(0, document.querySelector(p).getBoundingClientRect().bottom - window.innerHeight * 0.6), PENDIENTES);
    await esperar(1500);
  };

  // Cuánto se mueve, con su captura de antes y de después.
  await preparar();
  const antes = await telefono.mirar(apuntarAtender);
  await foto('atender-antes');
  await unPedido(enLaUno[1]);
  if (!(await esperarA(() => telefono.mirar((p) => document.querySelectorAll(p).length > 1, PENDIENTES), { plazo: 30_000 }))) throw new Error('El segundo pedido no llegó.');
  await esperar(2000);
  const tras = await telefono.mirar(loQueHayEn, { ...antes, pendientes: PENDIENTES });
  const crecio = (await telefono.mirar(() => document.documentElement.scrollHeight)) - antes.alto;
  await foto('atender-despues');
  const seMovio = `«Atender» se movió ${tras.movido} px (la página creció ${crecio} px) y en su sitio quedó «${tras.debajo}» del pedido ${tras.pedido ?? '–'}`;
  decir(`    ${seMovio}`);

  // Y el toque: justo cuando llega, y pasados los 600 ms.
  /** Cuánto se espera para soltar tras empezar el toque; negativo, se suelta antes. Se ajusta solo. */
  let adelanto = 150;
  const vueltas = [];
  const pegados = () => vueltas.filter((v) => v.tras !== null && v.tras >= 0 && v.tras < 500);
  /** Los pegados que cayeron en el botón: uno en el aire no habría atendido nada de ningún modo. */
  const enElBoton = () => pegados().filter((v) => v.debajo === 'Atender' || v.debajo === 'Servida');
  const tardios = () => vueltas.filter((v) => v.tras !== null && v.tras >= 700 && v.debajo === 'Atender');
  for (let vez = 1; vez <= 12 && (enElBoton().length < 2 || tardios().length < 1); vez += 1) {
    const tarde = enElBoton().length >= 2;
    await preparar();
    const punto = await puntoDe(telefono, { boton: 'Atender' });
    const enLaPagina = await telefono.mirar(apuntarAtender);
    const soltar = frente.retener(delPiso);
    await unPedido(enLaUno[1]);
    await esperar(1500); // el teléfono ya pidió el piso, y la respuesta espera en el camino
    await telefono.mirar(vigilarElSegundo, PENDIENTES);
    const ya = atendidos();
    const espera = tarde ? -1500 : adelanto;
    if (espera >= 0) {
      const toque = tocarEnPunto(telefono, punto);
      await esperar(espera);
      soltar();
      await toque;
    } else {
      soltar();
      await esperar(-espera);
      await tocarEnPunto(telefono, punto);
    }
    await esperar(2000);
    const v = await telefono.mirar(loQueHayEn, { ...enLaPagina, pendientes: PENDIENTES });
    const en = v.clics.length && v.aparecio !== null ? v.clics[0] - v.aparecio : null;
    vueltas.push({ vez, tras: en, atendio: atendidos() - ya, debajo: v.debajo, que: v.que, movido: v.movido });
    decir(`    vuelta ${vez}: el toque llegó ${en === null ? 'no se sabe cuándo' : `${en} ms tras entrar el pedido`}; ${atendidos() - ya ? 'atendió' : 'no atendió nada'}; ahí hay «${v.debajo ?? v.que}»`);
    if (vez === 1) await foto('atender-tras-el-toque');
    // Que la siguiente caiga a unos 200 ms de llegado el pedido.
    if (!tarde && en !== null) adelanto = Math.max(-300, Math.min(3000, adelanto + (en - 200)));
    else if (!tarde && v.aparecio === null) adelanto = Math.max(-300, adelanto - 300);
  }
  medidas.atender = { movido: tras.movido, crecio, enElSitio: { boton: tras.debajo, pedido: tras.pedido }, vueltas };
  const lista = (l) => l.map((v) => `${v.tras} ms ${v.atendio ? 'atendió' : 'sin efecto'}`).join(' · ') || 'ningún toque llegó en su tramo';
  comprobar(
    'un toque donde estaba «Atender», justo cuando entra otro pedido de la mesa, no atiende nada',
    enElBoton().length >= 2 && pegados().every((v) => v.atendio === 0) && enElBoton().every((v) => v.debajo === 'Atender'),
    `${seMovio}; ${lista(enElBoton())}`,
  );
  comprobar('y pasados los 600 ms, el mismo toque sí atiende', tardios().length >= 1 && tardios().every((v) => v.atendio === 1), lista(tardios()));
  await servirTodo();
  await telefono.mirar(() => window.scrollTo(0, 0));
  await telefono.tocar({ boton: '← Mesas' });
  await telefono.buscar({ empieza: 'Mesa 1, ' });
}
