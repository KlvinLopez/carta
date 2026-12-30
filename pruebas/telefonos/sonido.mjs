#!/usr/bin/env node
/**
 * En qué queda el sonido de una página tras un rato callada o tras bloquear el teléfono (T-4.135). El iPhone simulado no saca
 * sonido, así que esto mide **estados**: qué dice `state`, si `currentTime` avanza, en qué suceso del toque nace el contexto,
 * qué `resume()` contesta y si un tono llega a su final. Que se oiga sólo lo dice un iPhone de verdad.
 *
 * - `PASOS=prueba`: la página que lleva a un iPhone de verdad (`docs/piloto/prueba-de-sonido.html`), con esperas cortas.
 * - `PASOS=elegir`: la de elegir el sonido (`docs/piloto/elegir-sonido.html`), hasta el final, y qué tipos de sesión de audio acepta.
 * - `PASOS=recorrido`: lo que hizo Calvin en staging, sin bloquear nada: del panel a «Usar este teléfono», nombre, PIN, el título
 *   «Mesas», la mesa, «Dar entrada», y con la hoja de las cifras abierta y tres minutos sin tocar, la comanda.
 * - `PASOS=app`: la app del personal con un espía en `AudioContext`: cuántos contextos abre y cierra, y cuántas campanas pide
 *   y terminan, recién tocada, tras el bloqueo, tras otra app y tras tres minutos quieta.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { entrarAlPanel } from './duena.mjs';
import { comun, decir, esperar, esperarA, levantar, SALIDA, secreto } from './entorno.mjs';
import { abrirTelefono, pasosDe, tocarHasta } from './telefono.mjs';

const PASOS = (process.env.PASOS || 'prueba,recorrido,app').split(',');
const BLOQUEO_MS = Number(process.env.BLOQUEO_S ?? '60') * 1000;
const OTRA_APP_MS = Number(process.env.OTRA_APP_S ?? '20') * 1000;
const QUIETO_MS = Number(process.env.QUIETO_S ?? '180') * 1000;
const PERSONA = 'Marisol';
const EL_TITULO = 'type IN {"XCUIElementTypeStaticText", "XCUIElementTypeOther"} AND label == "Mesas" AND visible == 1';

/** El espía de la app: se pone antes del primer toque, que es cuando la app crea su contexto. */
const espiar = () => {
  if (window.__sonido) return;
  const s = (window.__sonido = { contextos: [], sucesos: [] });
  const De = window.AudioContext;
  const enQue = () => window.event?.type ?? 'sin toque';
  window.AudioContext = class extends De {
    constructor(...args) {
      super(...args);
      this.suyo = { ctx: this, nacio: Date.now(), en: enQue(), cerro: null, tonos: [] };
      s.contextos.push(this.suyo);
      s.sucesos.push({ t: Date.now(), que: `contexto ${s.contextos.length}: nace en ${enQue()}, ${this.state}` });
      this.addEventListener('statechange', () => s.sucesos.push({ t: Date.now(), que: `contexto ${s.contextos.indexOf(this.suyo) + 1}: ${this.state}` }));
    }
    createOscillator() {
      const o = super.createOscillator();
      const tono = { hz: 0, pedido: Date.now(), estado: this.state, reloj: Math.round(this.currentTime * 1000), termino: null, cancelado: null };
      this.suyo.tonos.push(tono);
      const { start, disconnect } = { start: o.start.bind(o), disconnect: o.disconnect.bind(o) };
      o.start = (t) => ((tono.hz = o.frequency.value), start(t));
      o.disconnect = (...a) => ((tono.cancelado ??= tono.termino ? null : Date.now()), disconnect(...a));
      o.addEventListener('ended', () => (tono.termino = Date.now()));
      return o;
    }
    createConstantSource() {
      s.sucesos.push({ t: Date.now(), que: `contexto ${s.contextos.indexOf(this.suyo) + 1}: algo inaudible en ${enQue()}` });
      return super.createConstantSource();
    }
    resume() {
      const [cual, en] = [`contexto ${s.contextos.indexOf(this.suyo) + 1}: resume() en ${enQue()}`, Date.now()];
      s.sucesos.push({ t: en, que: cual });
      const promesa = super.resume();
      promesa.then(
        () => s.sucesos.push({ t: Date.now(), que: `${cual} contestó a los ${Date.now() - en} ms` }),
        (e) => s.sucesos.push({ t: Date.now(), que: `${cual} falló (${e.name})` }),
      );
      return promesa;
    }
    close() {
      this.suyo.cerro = Date.now();
      return super.close();
    }
  };
  document.addEventListener('visibilitychange', () => s.sucesos.push({ t: Date.now(), que: document.visibilityState }));
  // `activación` es lo que el navegador exige para dejar arrancar un contexto nuevo: no todo `touchend` la trae.
  for (const e of ['pointerup', 'pointercancel', 'touchend', 'click'])
    document.addEventListener(e, () => s.sucesos.push({ t: Date.now(), que: `${e}, activación: ${navigator.userActivation?.isActive ?? 'no se sabe'}` }), { capture: true, passive: true });
};
const leerSonido = () =>
  window.__sonido && {
    ahora: Date.now(),
    sucesos: window.__sonido.sucesos,
    contextos: window.__sonido.contextos.map(({ ctx, ...lo }) => ({ ...lo, estado: ctx.state, reloj: Math.round(ctx.currentTime * 1000) })),
  };

const { frente, servidor, apagar } = await levantar({ duena: true });
let telefono;
const { paso, foto, pasos } = pasosDe(() => telefono, SALIDA);
const resultados = [];
const mediciones = [];
const comprobar = (nombre, bien, detalle = '') => {
  resultados.push({ nombre, bien, detalle });
  decir(`  ${bien ? '✓' : '✗'} ${nombre}${detalle ? `: ${detalle}` : ''}`);
};
const guardar = () => writeFileSync(join(SALIDA, 'sonido.json'), comun.limpio(JSON.stringify({ resultados, mediciones, pasos }, null, 1)));

/** En el ensayo no hay cómo bloquear nada: se le dice a la página que está oculta, y con eso se prueba el guion. */
const fingir = (estado) =>
  telefono.mirar((e) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: e });
    document.dispatchEvent(new Event('visibilitychange'));
  }, estado);
const ausente = (irse, volver) => async (ms, durante = async () => undefined) => {
  await (telefono.navegador ? fingir('hidden') : irse());
  await esperar(ms / 2);
  await durante();
  await esperar(ms / 2);
  await (telefono.navegador ? fingir('visible') : volver());
};
const bloqueado = ausente(
  () => telefono.bloquear(),
  () => telefono.desbloquear(),
);
const enOtraApp = ausente(
  () => (telefono.sesion ? telefono.sesion.movil('pressButton', { name: 'home' }) : telefono.orden('input keyevent 3')),
  () => (telefono.volverASafari ? telefono.volverASafari() : telefono.orden('am start -n com.android.chrome/com.google.android.apps.chrome.Main')),
);

/** Una campana son dos tonos; cuenta la que llegó a su final, y aparte las que se pidieron y no terminaron. */
const campanas = (s, desde) => {
  const agudos = s.contextos.flatMap((c, i) => c.tonos.filter((t) => t.hz === 1175 && t.pedido >= desde).map((t) => ({ ...t, contexto: i + 1 })));
  return { completas: agudos.filter((t) => t.termino && !t.cancelado), otras: agudos.filter((t) => !t.termino || t.cancelado) };
};

const leido = async () => {
  const s = await telefono.mirar(leerSonido);
  if (!s) throw new Error('La app se volvió a cargar y el espía se fue con ella.');
  return s;
};
const viva = (s) => s.contextos.filter((c) => !c.cerro).map((c) => `contexto ${s.contextos.indexOf(c) + 1} ${c.estado}, reloj ${c.reloj}`).join(' y ') || 'ninguno';
const decirSucesos = (s, desde) => {
  for (const x of s.sucesos.filter((y) => y.t >= desde)) decir(`    +${String(x.t - desde).padStart(6)} ms  ${x.que}`);
};
const escribirPin = async () => {
  await tocarHasta(telefono, { boton: `Entrar como ${PERSONA}` }, () => telefono.hay({ boton: comun.PIN_DESARROLLO[0] }));
  for (const d of comun.PIN_DESARROLLO) await telefono.tocar({ boton: d });
  await telefono.tocar({ boton: 'Entrar' });
  await telefono.buscar({ empieza: 'Mesa 1, ' });
};
const elGuacamole = () => servidor.sql(`select p.id from platillo p join restaurante r on r.id = p.restaurante_id where r.slug = '${comun.SLUG}' and p.nombre = 'Guacamole de la casa'`);

/** La página de prueba, tal cual: que corra en el teléfono y apunte lo que hace falta. Contestar «Sí» no dice que sonó. */
async function medirPrueba() {
  const ruta = '/prueba-de-sonido.html?segundos=8';
  frente.paginas.set(ruta, readFileSync(new URL('../../docs/piloto/prueba-de-sonido.html', import.meta.url), 'utf8'));
  await telefono.abrir(`${frente.carta}${ruta}`);
  for (let n = 1; n <= 4; n += 1) {
    await paso(`la página de prueba, sonido ${n}`, async () => {
      if (!(await esperarA(() => telefono.mirar((x) => document.getElementById('paso')?.textContent === `Sonido ${x} de 4`, n).catch(() => false), { plazo: 30_000 }))) throw new Error('La página no pasó a este sonido.');
      await telefono.tocar({ boton: 'Empezar' });
      await telefono.buscar({ boton: 'Sí, sonó' }, { plazo: 40_000 });
      if (n === 1) await foto('prueba-pregunta');
      await telefono.tocar({ boton: 'Sí, sonó' });
    });
  }
  await telefono.buscar({ boton: 'Copiar' }, { plazo: 30_000 });
  const texto = await telefono.mirar(() => document.getElementById('resultado').value);
  mediciones.push({ donde: 'página de prueba', texto });
  for (const renglon of texto.split('\n')) decir(`    ${renglon}`);
  comprobar('la página de prueba llega al final con sus cuatro sonidos', texto.startsWith('Sonido tras 8 s callado: 1 sí · 2 sí · 3 sí · 4 sí\n'));
  comprobar('y en los cuatro el reloj del sonido avanza al sonar', (texto.match(/reloj \+1[0-9]{3} ms/g) ?? []).length === 4);
}

/** La página para elegir el sonido: que llegue al final y qué tipos de sesión de audio admite este iOS. Aquí nada se oye. */
async function medirElegir() {
  const ruta = '/elegir-sonido.html';
  frente.paginas.set(ruta, readFileSync(new URL('../../docs/piloto/elegir-sonido.html', import.meta.url), 'utf8'));
  await telefono.abrir(`${frente.carta}${ruta}`);
  const tipos = (await telefono.mirar(() => 'audioSession' in navigator)) ? 4 : 0; // Chrome no los tiene, y la página se los salta
  await paso('la página para elegir, los cinco sonidos', async () => {
    for (const [i, nombre] of ['El de hoy', 'El de hoy, a todo', 'Dos notas largas', 'Tres golpes', 'Dos notas, tres veces'].entries()) {
      await telefono.tocar({ boton: `Oír el ${i + 1}, ${nombre}` });
      await esperar(1500);
    }
    await foto('elegir-sonidos');
    await telefono.tocar({ boton: 'Elegir el 4, Tres golpes' });
    await telefono.tocar({ boton: 'Apenas' });
    if (tipos) await telefono.tocar({ boton: 'Sí, está en silencio' }, { plazo: 20_000 });
  });
  for (let k = 1; k <= tipos; k += 1) {
    await paso(`la página para elegir, sesión de audio ${k}`, async () => {
      if (!(await esperarA(() => telefono.mirar((x) => document.getElementById('paso')?.textContent.endsWith(`prueba ${x} de 4`) || document.getElementById('paso')?.textContent === 'Listo', k).catch(() => false), { plazo: 30_000 }))) throw new Error('La página no pasó a esta prueba.');
      await telefono.tocar({ boton: 'Oír' });
      if (!(await esperarA(() => telefono.hay({ boton: 'No' }), { plazo: 8000 }))) return; // ese tipo no existe aquí: la página sigue sola
      await telefono.tocar({ boton: 'No' });
      await telefono.tocar({ boton: 'Siguió igual' });
    });
  }
  await telefono.buscar({ boton: 'Copiar' }, { plazo: 30_000 });
  await foto('elegir-final');
  const texto = await telefono.mirar(() => document.getElementById('resultado').value);
  mediciones.push({ donde: 'página para elegir', texto });
  for (const renglon of texto.split('\n')) decir(`    ${renglon}`);
  await telefono.tocar({ boton: 'Copiar' });
  comprobar('la página para elegir llega al final y copia', await esperarA(() => telefono.mirar(() => document.getElementById('paso').textContent === 'Copiado'), { plazo: 5000 }), await telefono.mirar(() => document.getElementById('paso').textContent));
  comprobar('y en cada sesión de audio que existe el reloj avanza al sonar', (texto.match(/: se oyó no; .*running, reloj \+1\d{3} ms/g) ?? []).length === tipos - (texto.match(/no existe aquí/g) ?? []).length);
}

/** El camino que hizo Calvin en su iPhone, con la pantalla encendida todo el tiempo. */
async function medirRecorrido() {
  await paso('la dueña entra a su panel', () => entrarAlPanel(telefono, frente));
  await paso('Personal → Usar este teléfono → Sí, usarlo', async () => {
    await telefono.abrir(`${frente.panel}/admin/personal`);
    await telefono.tocar({ boton: 'Usar este teléfono' }, { plazo: 40_000 });
    await telefono.buscar({ boton: 'Sí, usarlo' }, { plazo: 40_000 });
    await telefono.mirar(espiar);
    await esperar(1500); // el botón no contesta a un toque pegado a su aparición
    await telefono.tocar({ boton: 'Sí, usarlo' });
    await telefono.buscar({ boton: `Entrar como ${PERSONA}` }, { plazo: 30_000 });
  });
  await paso('nombre y PIN', escribirPin);
  if (telefono.sesion) await paso('tocar el título «Mesas»', () => telefono.tocarBarra(EL_TITULO, { que: 'el título «Mesas»' }));
  const mesa = servidor.mesas()[0];
  const cifras = await paso('la mesa y «Dar entrada»', async () => {
    await telefono.tocar({ empieza: 'Mesa 1, ' });
    await telefono.tocar({ boton: 'Dar entrada' });
    const leer = () => telefono.mirar(() => /(\d\D*){6}/.exec(document.querySelector('[aria-label^="Cifras de la llave: "]')?.getAttribute('aria-label') ?? '')?.[0]?.replace(/\D/g, '') ?? null).catch(() => null);
    let seis = null;
    if (!(await esperarA(async () => Boolean((seis = await leer())), { plazo: 20_000 }))) throw new Error('No enseña las seis cifras.');
    return secreto(seis, 'cifras');
  });
  const tocado = await leido();
  decir(`    tras el último toque: ${viva(tocado)}`);
  decirSucesos(tocado, tocado.sucesos[0]?.t ?? 0);
  const comensal = await comun.ComensalHttp.conCifras(servidor, mesa, cifras);
  await paso(`${QUIETO_MS / 1000} s sin tocar`, () => esperar(QUIETO_MS));
  const antes = await leido();
  await comensal.agregar(elGuacamole());
  await comensal.confirmar();
  await esperar(6000);
  const s = await leido();
  mediciones.push({ donde: 'recorrido', tocado, antes, despues: s });
  guardar();
  decir(`    al llegar la comanda: ${viva(antes)}; seis segundos después: ${viva(s)}`);
  decirSucesos(s, antes.ahora);
  const tonos = s.contextos.flatMap((c, i) => c.tonos.map((t) => ({ ...t, contexto: i + 1 })));
  for (const t of tonos) decir(`    tono de ${t.hz} Hz en el contexto ${t.contexto}: pedido con «${t.estado}» y reloj ${t.reloj}; ${t.termino ? `terminó a los ${t.termino - t.pedido} ms` : 'no terminó'}`);
  await foto('recorrido-comanda');
  comprobar('por el camino de Calvin, la app pide sus dos tonos', tonos.length === 2, `${tonos.length} tonos`);
  comprobar('por el camino de Calvin, los dos llegan a su final', tonos.length === 2 && tonos.every((t) => t.termino && !t.cancelado));
}

async function medirApp() {
  await telefono.abrir(`${frente.carta}/staff/${comun.SLUG}`);
  const codigoEnPantalla = () => telefono.mirar(() => /[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}/.exec(document.querySelector('[aria-label^="Código QR de "]')?.getAttribute('aria-label') ?? '')?.[0] ?? null);
  await paso('autorizar el teléfono y entrar', async () => {
    if (!(await esperarA(async () => Boolean(await codigoEnPantalla().catch(() => null)), { plazo: 40_000, paso: 300 }))) throw new Error('El teléfono no enseña ningún código.');
    await telefono.mirar(espiar);
    await servidor.aprobarAparato(secreto(await codigoEnPantalla(), 'codigo-de-aparato'), 'Teléfono de prueba');
    await escribirPin();
  });
  const otro = await comun.PersonalDeGuion.entrar(servidor, { persona: 'Lupita', aparato: 'El del guion' });
  const platillo = elGuacamole();
  const comensal = await comun.ComensalHttp.sentar(servidor, otro, servidor.mesas()[0]);
  const pedir = async () => {
    await comensal.agregar(platillo);
    await comensal.confirmar();
  };
  const servir = async () => {
    for (const { id } of (await otro.http.pedir('GET', '/comandas')).datos.comandas) {
      await otro.http.pedir('POST', `/comandas/${id}/atender`);
      await otro.http.pedir('POST', `/comandas/${id}/servir`);
    }
    await telefono.buscar({ empieza: 'Mesa 1, Atendida' }, { plazo: 30_000 });
  };
  const decirCampanas = ({ completas, otras }) => `${completas.length} completa${completas.length === 1 ? '' : 's'}${otras.length ? ` y ${otras.length} que no terminó` : ''}`;
  let abiertosALaVez = 0;
  const tocarUnaMesa = async () => {
    await telefono.tocar({ empieza: 'Mesa 1, ' });
    await esperar(3000);
    return () => telefono.tocar({ boton: '← Mesas' });
  };
  /** Lo que tocó Calvin: el título, que no es un botón. Fuera del iPhone, una mesa. */
  const tocarLaPalabra = async () => {
    if (!telefono.sesion) return tocarUnaMesa();
    await telefono.tocarBarra(EL_TITULO, { que: 'el título «Mesas»' });
    await esperar(3000);
    return async () => undefined;
  };
  /** Un dedo que desliza y después toca: deslizar no debe dejar la página sin sonido. */
  const deslizarYTocar = async () => {
    await telefono.deslizar?.(520, 420);
    await esperar(1500);
    const s = await leido();
    decir(`    tras deslizar: ${s.contextos.length} contextos, el último ${s.contextos.at(-1).estado}, reloj ${s.contextos.at(-1).reloj}`);
    return tocarUnaMesa();
  };
  /** Lo que pasa en un ausentarse: la comanda llega durante, se vuelve, se espera sin tocar y luego se toca. */
  async function ronda(cuando, irse, { estrena, toque = tocarUnaMesa }) {
    decir(`▶ La app, ${cuando}`);
    const antes = await leido();
    const desde = antes.ahora;
    await paso(cuando, () => irse(pedir));
    await esperar(5000);
    const sinTocar = await leido();
    const regresar = await toque();
    const tocado = await leido();
    await regresar();
    await servir();
    const otraVez = (await leido()).ahora;
    await pedir();
    await telefono.buscar({ empieza: 'Mesa 1, Comanda lista' }, { plazo: 30_000 });
    await esperar(3000);
    const despues = await leido();
    await servir();
    abiertosALaVez = Math.max(abiertosALaVez, ...[sinTocar, tocado, despues].map((s) => s.contextos.filter((c) => !c.cerro).length));
    mediciones.push({ donde: 'app', cuando, antes, sinTocar, tocado, despues });
    guardar();
    decir(`    antes: ${viva(antes)}; al volver, sin tocar: ${viva(sinTocar)}; tras tocar: ${viva(tocado)}`);
    decirSucesos(tocado, desde);
    comprobar(`${cuando}: la comanda suena una sola vez`, campanas(tocado, desde).completas.length === 1, `sin tocar, ${decirCampanas(campanas(sinTocar, desde))}; tras tocar, ${decirCampanas(campanas(tocado, desde))}`);
    if (estrena) comprobar(`${cuando}: el primer toque estrena contexto y cierra el de antes`, tocado.contextos.length === antes.contextos.length + 1 && tocado.contextos.filter((c) => !c.cerro).length === 1, `${antes.contextos.length} → ${tocado.contextos.length}, ${tocado.contextos.filter((c) => !c.cerro).length} abierto(s)`);
    const luego = campanas(despues, otraVez);
    const elVivo = despues.contextos.findLastIndex((c) => !c.cerro) + 1;
    comprobar(`${cuando}: la siguiente suena una vez, en el contexto vivo`, luego.completas.length === 1 && luego.completas[0].contexto === elVivo, `${decirCampanas(luego)}, contexto ${luego.completas.map((t) => t.contexto).join(',') || '–'} de ${despues.contextos.length}`);
  }
  await ronda('recién tocada', async (durante) => durante(), { estrena: false });
  await ronda(`tras bloquear ${BLOQUEO_MS / 1000} s`, (durante) => bloqueado(BLOQUEO_MS, durante), { estrena: true, toque: tocarLaPalabra });
  await foto('app-tras-bloqueo');
  await ronda(`tras ${OTRA_APP_MS / 1000} s en otra app`, (durante) => enOtraApp(OTRA_APP_MS, durante), { estrena: true, toque: deslizarYTocar });
  await ronda(`tras ${QUIETO_MS / 1000} s quieta`, async (durante) => (await esperar(QUIETO_MS), durante()), { estrena: false });
  comprobar('nunca hubo dos contextos abiertos a la vez', abiertosALaVez === 1, `${abiertosALaVez} a la vez`);
}

try {
  telefono = await paso('el navegador abierto', () => abrirTelefono(frente));
  if (PASOS.includes('prueba')) await medirPrueba();
  if (PASOS.includes('elegir')) await medirElegir();
  if (PASOS.includes('recorrido')) await medirRecorrido();
  if (PASOS.includes('app')) await medirApp();
} catch (error) {
  comprobar('el guion llegó al final', false, error.message);
  decir(error.stack);
} finally {
  guardar();
  await telefono?.cerrar().catch(() => undefined);
  await apagar();
}
const mal = resultados.filter((r) => !r.bien);
decir(`\n${resultados.length - mal.length} de ${resultados.length} comprobaciones bien.`);
process.exit(mal.length ? 1 : 0);
