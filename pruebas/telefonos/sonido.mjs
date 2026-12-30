#!/usr/bin/env node
/**
 * En qué queda el sonido de una página después de bloquear el teléfono (T-4.135). El iPhone simulado no saca sonido, así que
 * esto mide **estados**: qué dice `state`, si `currentTime` avanza, si `resume()` contesta y si un tono llega a su final. Que se
 * oiga sólo lo dice un iPhone de verdad (`docs/piloto/prueba-de-sonido.html`).
 *
 * - `PASOS=pagina`: una página que no es de Carta, con un contexto como el de la app. Tres formas: `quieta` (nadie le hace nada
 *   al ocultarse), `dormida` (`suspend()` al ocultarse y `resume()` al volver) y `terca` (`resume()` ya oculta).
 * - `PASOS=app`: la app del personal con un espía en `AudioContext`: cuántos contextos abre y cierra, y cuántas campanas pide
 *   y terminan, recién tocada, tras el bloqueo, tras otra app y tras tres minutos quieta.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { comun, decir, esperar, esperarA, levantar, SALIDA, secreto } from './entorno.mjs';
import { abrirTelefono, pasosDe, tocarHasta } from './telefono.mjs';

const PASOS = (process.env.PASOS || 'pagina,app').split(',');
const BLOQUEO_MS = Number(process.env.BLOQUEO_S ?? '60') * 1000;
const OTRA_APP_MS = Number(process.env.OTRA_APP_S ?? '20') * 1000;
const QUIETO_MS = Number(process.env.QUIETO_S ?? '180') * 1000;
const PERSONA = 'Marisol';

/** Lo que corre en la página ajena. Apunta sola, con su reloj: preguntar desde fuera tarda más que lo que se mide. */
const medidor = (forma) => {
  const m = (window.medida = { forma, sucesos: [], huecos: [] });
  let ctx = null;
  const foto = (c) => (c ? { estado: c.state, reloj: Math.round(c.currentTime * 1000) } : { estado: 'sin contexto', reloj: 0 });
  const apuntar = (que, c = ctx, mas = {}) => m.sucesos.push({ t: Date.now(), que, ...foto(c), ...mas });
  const reanudar = (c, quien) => {
    const en = Date.now();
    apuntar(`${quien}: se pide resume()`, c);
    c.resume().then(
      () => apuntar(`${quien}: resume() contestó`, c, { ms: Date.now() - en }),
      (e) => apuntar(`${quien}: resume() falló (${e.name})`, c, { ms: Date.now() - en }),
    );
  };
  const tono = (c, quien) => {
    const o = c.createOscillator();
    const g = c.createGain();
    g.gain.value = 0.1;
    o.connect(g);
    g.connect(c.destination);
    const en = Date.now();
    o.onended = () => apuntar(`${quien}: el tono terminó`, c, { ms: Date.now() - en });
    o.start(c.currentTime);
    o.stop(c.currentTime + 0.2);
  };
  const seguir = (c, quien) => [0, 250, 1000, 2000].forEach((ms) => setTimeout(() => apuntar(`${quien}: a los ${ms} ms`, c), ms));
  window.probar = (quien) => {
    if (!ctx) return apuntar(`${quien}: no hay contexto`);
    reanudar(ctx, quien);
    tono(ctx, quien);
    return seguir(ctx, quien);
  };
  document.getElementById('viejo').onclick = () => {
    if (!ctx) {
      ctx = new AudioContext();
      apuntar('nace el contexto');
      ctx.onstatechange = () => apuntar('statechange');
    }
    window.probar('tocando, el de antes');
  };
  document.getElementById('nuevo').onclick = () => {
    const c = new AudioContext();
    reanudar(c, 'tocando, uno nuevo');
    tono(c, 'tocando, uno nuevo');
    seguir(c, 'tocando, uno nuevo');
    setTimeout(() => c.close(), 2500);
  };
  document.addEventListener('visibilitychange', () => {
    apuntar(`la página queda ${document.visibilityState}`);
    if (!ctx) return;
    if (document.visibilityState === 'visible') {
      if (forma === 'dormida') reanudar(ctx, 'al volver');
      return seguir(ctx, 'al volver');
    }
    if (forma === 'dormida') ctx.suspend().then(() => apuntar('suspend() contestó'), (e) => apuntar(`suspend() falló (${e.name})`));
    if (forma === 'terca') setTimeout(() => reanudar(ctx, 'ya oculta'), 700);
    return undefined;
  });
  for (const e of ['pagehide', 'pageshow', 'freeze', 'resume']) window.addEventListener(e, () => apuntar(e));
  // Cuándo dejó de correr la página: un hueco entre dos latidos.
  let antes = Date.now();
  setInterval(() => {
    const ahora = Date.now();
    if (ahora - antes > 1500) m.huecos.push({ t: antes, ms: ahora - antes });
    antes = ahora;
  }, 200);
};
const pagina = (forma) => `<!doctype html><html lang="es"><meta name="viewport" content="width=device-width"><title>${forma}</title>
<style>button{display:block;margin:3rem 2rem;padding:1rem 2rem;font:600 1.4rem system-ui}</style>
<button id="viejo">Suena el de antes</button><button id="nuevo">Suena uno nuevo</button><script>(${medidor})(${JSON.stringify(forma)})</script></html>`;

/** El espía de la app: se pone antes del primer toque, que es cuando la app crea su contexto. */
const espiar = () => {
  if (window.__sonido) return;
  const s = (window.__sonido = { contextos: [], sucesos: [] });
  const De = window.AudioContext;
  window.AudioContext = class extends De {
    constructor(...args) {
      super(...args);
      this.suyo = { ctx: this, nacio: Date.now(), cerro: null, tonos: [] };
      s.contextos.push(this.suyo);
      this.addEventListener('statechange', () => s.sucesos.push({ t: Date.now(), que: `contexto ${s.contextos.indexOf(this.suyo) + 1}: ${this.state}` }));
    }
    createOscillator() {
      const o = super.createOscillator();
      const tono = { hz: 0, pedido: Date.now(), termino: null, cancelado: null };
      this.suyo.tonos.push(tono);
      const { start, disconnect } = { start: o.start.bind(o), disconnect: o.disconnect.bind(o) };
      o.start = (t) => ((tono.hz = o.frequency.value), start(t));
      o.disconnect = (...a) => ((tono.cancelado ??= tono.termino ? null : Date.now()), disconnect(...a));
      o.addEventListener('ended', () => (tono.termino = Date.now()));
      return o;
    }
    close() {
      this.suyo.cerro = Date.now();
      return super.close();
    }
  };
  document.addEventListener('visibilitychange', () => s.sucesos.push({ t: Date.now(), que: document.visibilityState }));
  for (const e of ['touchend', 'click']) document.addEventListener(e, () => s.sucesos.push({ t: Date.now(), que: e }), { capture: true, passive: true });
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

const bloqueado = async (ms, durante = async () => undefined) => {
  await telefono.bloquear();
  await esperar(ms / 2);
  await durante();
  await esperar(ms / 2);
  await telefono.desbloquear();
};
const enOtraApp = async (ms, durante = async () => undefined) => {
  if (telefono.sesion) await telefono.sesion.movil('pressButton', { name: 'home' });
  else if (telefono.navegador) await telefono.bloquear();
  else await telefono.orden('input keyevent 3');
  await esperar(ms / 2);
  await durante();
  await esperar(ms / 2);
  if (telefono.volverASafari) await telefono.volverASafari();
  else if (!telefono.navegador) await telefono.orden('am start -n com.android.chrome/com.google.android.apps.chrome.Main');
};

async function medirPagina() {
  for (const forma of ['quieta', 'dormida', 'terca']) {
    const ruta = `/sonido-${forma}`;
    frente.paginas.set(ruta, pagina(forma));
    decir(`▶ Una página ajena, ${forma}`);
    await telefono.abrir(`${frente.carta}${ruta}`);
    await telefono.buscar({ boton: 'Suena el de antes' }, { plazo: 60_000 });
    const situaciones = [
      ['recién tocado', async () => undefined],
      [`tras bloquear ${BLOQUEO_MS / 1000} s`, () => bloqueado(BLOQUEO_MS)],
      ...(forma === 'terca' ? [] : [[`tras ${OTRA_APP_MS / 1000} s en otra app`, () => enOtraApp(OTRA_APP_MS)], [`tras ${QUIETO_MS / 1000} s quieto`, () => esperar(QUIETO_MS)]]),
    ];
    await telefono.tocar({ boton: 'Suena el de antes' });
    await esperar(3000);
    for (const [cuando, hacer] of situaciones) {
      const desde = await telefono.mirar(() => window.medida.sucesos.length);
      await paso(`${forma}: ${cuando}`, hacer);
      await esperar(3500);
      await telefono.mirar(() => window.probar('sin tocar'));
      await esperar(3000);
      await telefono.tocar({ boton: 'Suena el de antes' });
      await esperar(3000);
      await telefono.tocar({ boton: 'Suena uno nuevo' });
      await esperar(3500);
      const medida = await telefono.mirar(() => window.medida ?? null);
      if (!medida) throw new Error('La página se volvió a cargar y se perdió lo medido.');
      const sucesos = medida.sucesos.slice(desde);
      mediciones.push({ donde: 'página', forma, cuando, sucesos, huecos: medida.huecos });
      for (const s of sucesos) decir(`    +${String(s.t - sucesos[0].t).padStart(6)} ms  ${s.que}${s.ms === undefined ? '' : ` a los ${s.ms} ms`} · ${s.estado}, reloj ${s.reloj}`);
      guardar();
    }
    decir(`    la página dejó de correr: ${medidaDeHuecos(mediciones.at(-1).huecos)}`);
  }
  comprobar('se midieron las tres formas', true);
}
const medidaDeHuecos = (huecos) => huecos.map((h) => `${(h.ms / 1000).toFixed(1)} s`).join(' · ') || 'nunca';

/** Una campana son dos tonos; cuenta la que llegó a su final, y aparte las que se pidieron y no terminaron. */
const campanas = (s, desde) => {
  const agudos = s.contextos.flatMap((c, i) => c.tonos.filter((t) => t.hz === 1175 && t.pedido >= desde).map((t) => ({ ...t, contexto: i + 1 })));
  return { completas: agudos.filter((t) => t.termino && !t.cancelado), otras: agudos.filter((t) => !t.termino || t.cancelado) };
};

async function medirApp() {
  await telefono.abrir(`${frente.carta}/staff/${comun.SLUG}`);
  const codigoEnPantalla = () => telefono.mirar(() => /[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}/.exec(document.querySelector('[aria-label^="Código QR de "]')?.getAttribute('aria-label') ?? '')?.[0] ?? null);
  await paso('autorizar el teléfono y entrar', async () => {
    if (!(await esperarA(async () => Boolean(await codigoEnPantalla().catch(() => null)), { plazo: 40_000, paso: 300 }))) throw new Error('El teléfono no enseña ningún código.');
    await telefono.mirar(espiar);
    await servidor.aprobarAparato(secreto(await codigoEnPantalla(), 'codigo-de-aparato'), 'Teléfono de prueba');
    await tocarHasta(telefono, { boton: `Entrar como ${PERSONA}` }, () => telefono.hay({ boton: comun.PIN_DESARROLLO[0] }));
    for (const d of comun.PIN_DESARROLLO) await telefono.tocar({ boton: d });
    await telefono.tocar({ boton: 'Entrar' });
    await telefono.buscar({ empieza: 'Mesa 1, ' });
  });
  const otro = await comun.PersonalDeGuion.entrar(servidor, { persona: 'Lupita', aparato: 'El del guion' });
  const platillo = servidor.sql(`select p.id from platillo p join restaurante r on r.id = p.restaurante_id where r.slug = '${comun.SLUG}' and p.nombre = 'Guacamole de la casa'`);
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
  const sonido = async () => {
    const s = await telefono.mirar(leerSonido);
    if (!s) throw new Error('La app se volvió a cargar y el espía se fue con ella.');
    return s;
  };
  const decirCampanas = ({ completas, otras }) => `${completas.length} completa${completas.length === 1 ? '' : 's'}${otras.length ? ` y ${otras.length} que no terminó` : ''}`;
  let abiertosALaVez = 0;
  /** Lo que pasa en un ausentarse: la comanda llega durante, se vuelve, se espera sin tocar y luego se toca una mesa. */
  async function ronda(cuando, irse, { estrena }) {
    decir(`▶ La app, ${cuando}`);
    const antes = await sonido();
    const desde = antes.ahora;
    await paso(cuando, () => irse(pedir));
    await esperar(5000);
    const sinTocar = await sonido();
    await telefono.tocar({ empieza: 'Mesa 1, ' });
    await esperar(3000);
    const tocado = await sonido();
    await telefono.tocar({ boton: '← Mesas' });
    await servir();
    const otraVez = (await sonido()).ahora;
    await pedir();
    await telefono.buscar({ empieza: 'Mesa 1, Comanda lista' }, { plazo: 30_000 });
    await esperar(3000);
    const despues = await sonido();
    await servir();
    abiertosALaVez = Math.max(abiertosALaVez, ...[sinTocar, tocado, despues].map((s) => s.contextos.filter((c) => !c.cerro).length));
    mediciones.push({ donde: 'app', cuando, antes, sinTocar, tocado, despues });
    guardar();
    const viva = (s) => s.contextos.filter((c) => !c.cerro).map((c) => `contexto ${s.contextos.indexOf(c) + 1} ${c.estado}, reloj ${c.reloj}`).join(' y ') || 'ninguno';
    decir(`    antes: ${viva(antes)}; al volver, sin tocar: ${viva(sinTocar)}; tras tocar: ${viva(tocado)}`);
    for (const s of tocado.sucesos.filter((x) => x.t >= desde)) decir(`    +${String(s.t - desde).padStart(6)} ms  ${s.que}`);
    comprobar(`${cuando}: la comanda suena una sola vez`, campanas(tocado, desde).completas.length === 1, `sin tocar, ${decirCampanas(campanas(sinTocar, desde))}; tras tocar, ${decirCampanas(campanas(tocado, desde))}`);
    if (estrena) comprobar(`${cuando}: el primer toque estrena contexto y cierra el de antes`, tocado.contextos.length === antes.contextos.length + 1 && tocado.contextos.filter((c) => !c.cerro).length === 1, `${antes.contextos.length} → ${tocado.contextos.length}, ${tocado.contextos.filter((c) => !c.cerro).length} abierto(s)`);
    const luego = campanas(despues, otraVez);
    const elVivo = despues.contextos.findLastIndex((c) => !c.cerro) + 1;
    comprobar(`${cuando}: la siguiente suena una vez, en el contexto vivo`, luego.completas.length === 1 && luego.completas[0].contexto === elVivo, `${decirCampanas(luego)}, contexto ${luego.completas.map((t) => t.contexto).join(',') || '–'} de ${despues.contextos.length}`);
  }
  await ronda('recién tocada', async (durante) => durante(), { estrena: false });
  await ronda(`tras bloquear ${BLOQUEO_MS / 1000} s`, (durante) => bloqueado(BLOQUEO_MS, durante), { estrena: true });
  await foto('app-tras-bloqueo');
  await ronda(`tras ${OTRA_APP_MS / 1000} s en otra app`, (durante) => enOtraApp(OTRA_APP_MS, durante), { estrena: true });
  await ronda(`tras ${QUIETO_MS / 1000} s quieta`, async (durante) => (await esperar(QUIETO_MS), durante()), { estrena: false });
  comprobar('nunca hubo dos contextos abiertos a la vez', abiertosALaVez === 1, `${abiertosALaVez} a la vez`);
}

try {
  telefono = await paso('el navegador abierto', () => abrirTelefono(frente));
  if (PASOS.includes('app')) await medirApp();
  if (PASOS.includes('pagina')) await medirPagina();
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
