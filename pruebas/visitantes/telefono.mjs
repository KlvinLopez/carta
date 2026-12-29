/**
 * El teléfono en la mano de un visitante (T-4.68, AC-46.6 y AC-46.7). Es **todo** lo que un visitante puede hacer:
 * mirar (una captura), tocar un punto, escribir, deslizar, volver atrás, esperar, enseñar la pantalla, anotar una duda
 * y terminar. No ve selectores, HTML, direcciones, red ni consola, y un fallo se le dice como lo vería una persona.
 *
 * Lo que se guarda (el registro y las capturas) es para quien revisa, no para el visitante: las capturas salen con las
 * cifras, los códigos, los QR y los campos tapados (la lista de la noche, `TAPAR`), y los textos pasan por `limpio`.
 */
import { join } from 'node:path';

import { limpio } from '../../frontend/scripts/comun.mjs';
import { TAPAR } from '../../frontend/scripts/noche-vigia.mjs';

export const ANCHO = 390;
export const ALTO = 844;

/** Lo que se tarda en asentar la pantalla tras un toque, como mucho. [supuestos] */
const RESPIRO_MS = 350;
const PLAZO_ASENTAR_MS = 4000;
/** El toque más largo que hace una persona esperando de una vez. */
const ESPERA_MAXIMA_S = 20; // [supuesto]
/** Cada cuánto se mira qué mensajes hay a la vista, y cuántos de los que duraron poco se cuentan de una vez. */
const MIRAR_AVISOS_MS = 100; // [supuesto]
const AVISOS_MAX = 5; // [supuesto]
const LETRAS_DE_UN_AVISO = 160; // [supuesto]

/** Cuando el teléfono suena: la app usa un oscilador, así que se cuenta lo que arranca. */
const OIR = () => {
  const proto = window.OscillatorNode?.prototype;
  if (!proto) return;
  const arrancar = proto.start;
  proto.start = function (...a) {
    window.__sono = (window.__sono ?? 0) + 1;
    return arrancar.apply(this, a);
  };
};

/**
 * Corre dentro de la página. Las capturas salen con la pantalla ya quieta, así que un aviso de dos segundos no queda en
 * ninguna: esto anota cada mensaje (`status` o `alert`) en cuanto **se ve**. No cuenta lo que es sólo para el lector de
 * pantalla (mide un píxel), lo transparente, lo que está fuera de la ventana ni lo que tiene otra cosa encima.
 */
const MIRAR_AVISOS = (cada) => {
  const aLaVista = (raiz) => {
    const trozos = [];
    const nodos = document.createTreeWalker(raiz, NodeFilter.SHOW_TEXT);
    for (let nodo = nodos.nextNode(); nodo; nodo = nodos.nextNode()) {
      const padre = nodo.parentElement;
      const texto = nodo.textContent.trim();
      if (!texto || !padre || getComputedStyle(padre).visibility === 'hidden') continue;
      const caja = padre.getBoundingClientRect();
      if (caja.width <= 1 || caja.height <= 1) continue;
      let opacidad = 1;
      for (let e = padre; e; e = e.parentElement) opacidad *= Number(getComputedStyle(e).opacity);
      if (opacidad < 0.1) continue;
      const rango = document.createRange();
      rango.selectNodeContents(nodo);
      const linea = rango.getClientRects()[0];
      const encima = linea && document.elementFromPoint(linea.left + linea.width / 2, linea.top + linea.height / 2);
      // Fuera de la ventana no hay nada en ese punto. Si no recibe toques, lo que hay es quien lo contiene.
      if (!encima || !(encima.contains(padre) || padre.contains(encima))) continue;
      trozos.push(texto);
    }
    return trozos.join(' ');
  };
  window.__avisosALaVista = () => [...document.querySelectorAll('[role="status"], [role="alert"]')].map(aLaVista).filter(Boolean);
  let antes = new Set();
  setInterval(() => {
    const ahora = new Set(window.__avisosALaVista());
    for (const texto of ahora) if (!antes.has(texto)) void window.__seLeyo?.(texto);
    antes = ahora;
  }, cada);
};

/** Lo que se guarda de un texto de la pantalla: sin secretos ni nada con forma de cifras o de código. */
const tachado = (texto) => limpio(texto).replace(/\d{4}-?[A-Z0-9]{4}|(?:\d[\s·]?){4,}\d/g, '···');

const entero = (v) => Number.isFinite(v) && Number.isInteger(Math.round(v));

export class Telefono {
  /**
   * `mundo` es lo que pasa alrededor: `oir()` devuelve (y vacía) lo que la gente dijo desde la última vez y
   * `ensenar(pagina)` es la mesa mirando la pantalla. `carpeta` recibe las capturas tapadas.
   */
  static async abrir({ navegador, carpeta, mundo, letra = 100, tope, puedeEnsenar, espera = (ms) => new Promise((r) => setTimeout(r, ms)), opciones = {} }) {
    const contexto = await navegador.newContext({
      viewport: { width: ANCHO, height: ALTO },
      deviceScaleFactor: 1,
      hasTouch: true,
      isMobile: true,
      locale: 'es-MX',
      timezoneId: 'America/Mexico_City',
      ...opciones,
    });
    contexto.setDefaultTimeout(8000);
    await contexto.addInitScript(OIR);
    const telefono = new Telefono({ contexto, carpeta, mundo, letra, tope, puedeEnsenar, espera });
    await contexto.exposeBinding('__seLeyo', (_origen, texto) => void telefono.leidos.push(String(texto)));
    await contexto.addInitScript(MIRAR_AVISOS, MIRAR_AVISOS_MS);
    contexto.on('page', (p) => void telefono.#preparar(p));
    telefono.principal = await contexto.newPage();
    await telefono.#preparar(telefono.principal);
    return telefono;
  }

  constructor({ contexto, carpeta, mundo, letra, tope, puedeEnsenar, espera }) {
    Object.assign(this, { contexto, carpeta, mundo, letra, tope, puedeEnsenar, espera });
    this.pasos = 0;
    this.registro = [];
    this.dudas = [];
    this.fin = null;
    this.rechazadas = 0;
    this.enCamino = new Map();
    this.preparadas = new WeakSet();
    this.cdp = new WeakMap();
    this.capturas = 0;
    this.leidos = []; // lo que se vio aparecer desde la última captura
    this.enLaCaptura = []; // los mensajes que se veían en ella
  }

  async #preparar(pagina) {
    if (this.preparadas.has(pagina)) return;
    this.preparadas.add(pagina);
    const enCamino = new Set();
    this.enCamino.set(pagina, enCamino);
    pagina.on('request', (r) => {
      // La línea de avisos dura minutos y no es «la pantalla cargando».
      if (!r.url().includes('/eventos')) enCamino.add(r);
    });
    pagina.on('requestfinished', (r) => enCamino.delete(r));
    pagina.on('requestfailed', (r) => enCamino.delete(r));
    pagina.on('dialog', (d) => void d.dismiss().catch(() => {}));
    try {
      const sesion = await this.contexto.newCDPSession(pagina);
      this.cdp.set(pagina, sesion);
      if (this.letra !== 100) {
        const tamano = Math.round((16 * this.letra) / 100);
        await sesion.send('Page.enable');
        await sesion.send('Page.setFontSizes', { fontSizes: { standard: tamano, fixed: Math.round((13 * this.letra) / 100) } });
      }
    } catch {
      // la ventana de acceso puede cerrarse antes de tener sesión
    }
  }

  /** La pantalla de encima: si se abrió una ventana (la de Google), es la que la persona ve. */
  get pagina() {
    const abiertas = this.contexto.pages().filter((p) => !p.isClosed());
    return abiertas.at(-1) ?? this.principal;
  }

  async asentar() {
    await this.espera(RESPIRO_MS);
    const limite = Date.now() + PLAZO_ASENTAR_MS;
    while (Date.now() < limite) {
      let quieta = false;
      try {
        quieta =
          (this.enCamino.get(this.pagina)?.size ?? 0) === 0 &&
          (await this.pagina.evaluate(() =>
            document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity),
          ));
      } catch {
        // navegando
      }
      if (quieta) return;
      await this.espera(100);
    }
  }

  async #imagen() {
    const bytes = await this.pagina.screenshot({ type: 'png', animations: 'disabled', caret: 'initial', timeout: 8000 });
    return bytes.toString('base64');
  }

  /** La captura que se guarda, con lo delicado tapado. Devuelve el nombre del archivo, o `null` si no se pudo. */
  async guardarCaptura(motivo) {
    this.capturas += 1;
    const nombre = `${String(this.capturas).padStart(2, '0')}-${motivo}.jpg`;
    const pagina = this.pagina;
    try {
      await pagina.screenshot({
        path: join(this.carpeta, nombre),
        type: 'jpeg',
        quality: 60,
        mask: TAPAR.map((s) => pagina.locator(s)),
        maskColor: '#4F1728',
        animations: 'disabled',
        timeout: 8000,
      });
      return nombre;
    } catch {
      return null;
    }
  }

  /** Para quien revisa (nunca para el visitante): cómo se llama la pantalla que hay delante. */
  async nombreDePantalla() {
    try {
      return tachado(
        await this.pagina.evaluate(() => {
          const visible = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
          const rotulo = (e) => e.getAttribute('aria-label') || document.getElementById(e.getAttribute('aria-labelledby') ?? '')?.textContent;
          const dialogo = [...document.querySelectorAll('[role="dialog"]')].filter(visible).at(-1);
          const titulo = [...document.querySelectorAll('h1, h2')].find(visible)?.textContent ?? '';
          if (dialogo) return `hoja «${(rotulo(dialogo) ?? '').trim()}» sobre «${titulo.trim()}»`;
          return `«${titulo.trim()}»`;
        }),
      );
    } catch {
      return '(sin pantalla)';
    }
  }

  async #oido() {
    const lineas = await this.mundo.oir();
    let sono = 0;
    try {
      sono = await this.pagina.evaluate(() => {
        const n = window.__sono ?? 0;
        window.__sono = 0;
        return n;
      });
    } catch {
      // navegando
    }
    return [...(sono > 0 ? ['Tu teléfono sonó.'] : []), ...lineas];
  }

  /** Con el teclado del PIN delante, dónde se tocó **es** el PIN: esos toques se guardan sin coordenadas (AC-46.10). */
  async #hayTecladoDelPin() {
    try {
      return await this.pagina.evaluate(() => [...document.querySelectorAll('button')].filter((b) => /^\d$/.test(b.textContent.trim())).length >= 10);
    } catch {
      return false;
    }
  }

  /**
   * Los mensajes que se vieron desde la captura anterior y en ésta ya no están: quien tiene el teléfono sí los leyó.
   * El que sigue a la vista ya va en la captura, y «(5 s)» y «(4 s)» son el mismo mensaje.
   */
  async #loQueDuroPoco() {
    let ahora = [];
    try {
      ahora = await this.pagina.evaluate(() => window.__avisosALaVista?.() ?? []);
    } catch {
      // navegando
    }
    const sinNumeros = (t) => t.replace(/\d+/g, '#');
    const yaEnCaptura = new Set([...this.enLaCaptura, ...ahora].map(sinNumeros));
    this.enLaCaptura = ahora;
    const idos = new Map(this.leidos.splice(0).filter((t) => !yaEnCaptura.has(sinNumeros(t))).map((t) => [sinNumeros(t), t]));
    return [...idos.values()].slice(-AVISOS_MAX).map((t) => tachado(t).slice(0, LETRAS_DE_UN_AVISO));
  }

  /** Lo común a toda acción que mira o toca: cuenta el paso, hace, deja asentar y devuelve lo que se ve y se oye. */
  async #accion(nombre, datos, hacer) {
    if (this.fin) return { texto: 'Ya terminaste.' };
    if (this.pasos >= this.tope) {
      this.rechazadas += 1;
      return { texto: `Se acabó tu turno: ya hiciste ${this.tope} acciones. Usa \`terminar\` y di qué querías y qué no lograste.` };
    }
    this.pasos += 1;
    const paso = this.pasos;
    const antes = await this.nombreDePantalla();
    // Lo que pasó mientras se montaba su mundo, antes de que mirara el teléfono por primera vez, no lo vio.
    if (paso === 1) this.leidos.length = 0;
    const enElPin = nombre === 'tocar' && (await this.#hayTecladoDelPin());
    let nota = '';
    try {
      nota = (await hacer()) ?? '';
    } catch {
      nota = 'El teléfono no respondió a eso.';
    }
    await this.asentar();
    const oido = await this.#oido();
    let imagen = null;
    try {
      imagen = await this.#imagen();
    } catch {
      nota = `${nota} La pantalla no se ve ahora; vuelve a mirar.`.trim();
    }
    const unMomento = await this.#loQueDuroPoco();
    const captura = await this.guardarCaptura(`paso-${String(paso).padStart(2, '0')}`);
    const avisos = [];
    if (this.tope - this.pasos === 10) avisos.push('(Se te acaba el turno: te quedan 10 acciones.)');
    this.registro.push({ paso, accion: nombre, ...(enElPin ? { sinCoordenadas: 'teclado del PIN' } : datos), pantalla: antes, queda: await this.nombreDePantalla(), nota, ...(unMomento.length > 0 ? { unMomento } : {}), oido, captura });
    const texto = [nota, ...unMomento.map((l) => `Un momento se leyó: «${l}»`), ...oido.map((l) => (l.startsWith('«') ? `Oyes: ${l}` : l)), ...avisos].filter(Boolean).join('\n');
    return { texto, imagen };
  }

  mirar() {
    return this.#accion('mirar', {}, async () => {});
  }

  tocar({ x, y }) {
    return this.#accion('tocar', { x, y }, async () => {
      if (!entero(x) || !entero(y) || x < 0 || y < 0 || x >= ANCHO || y >= ALTO) return 'Ahí no hay pantalla: fuera del teléfono.';
      await this.pagina.touchscreen.tap(x, y);
    });
  }

  escribir({ texto = '', borrar_antes: borrarAntes = false }) {
    // Lo que sean sólo cifras pudo ser el PIN o las de la entrada, también de una en una: no se anota.
    const anotado = /^[\d\s·-]+$/.test(String(texto)) ? '<cifras>' : limpio(String(texto));
    return this.#accion('escribir', { texto: anotado, borrar_antes: borrarAntes }, async () => {
      const hayCampo = await this.pagina.evaluate(() => {
        const a = document.activeElement;
        return Boolean(a && (a.isContentEditable || a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && !['button', 'checkbox', 'radio', 'submit'].includes(a.type))));
      });
      if (!hayCampo) return 'No hay dónde escribir: no está abierto el teclado. Toca primero donde quieras escribir.';
      if (borrarAntes) {
        await this.pagina.keyboard.press('Control+A');
        await this.pagina.keyboard.press('Backspace');
      }
      await this.pagina.keyboard.type(String(texto), { delay: 20 });
    });
  }

  deslizar({ direccion, x = ANCHO / 2, y = ALTO / 2 }) {
    return this.#accion('deslizar', { direccion, x, y }, async () => {
      // El dedo va al revés de lo que se quiere ver: para ver lo de abajo, sube.
      const [dx, dy] = { abajo: [0, -420], arriba: [0, 420], izquierda: [260, 0], derecha: [-260, 0] }[direccion] ?? [0, -420];
      const dentro = (v, max) => Math.min(Math.max(v, 30), max - 30);
      const desde = { x: dentro((entero(x) ? x : ANCHO / 2) - dx / 2, ANCHO), y: dentro((entero(y) ? y : ALTO / 2) - dy / 2, ALTO) };
      const sesion = this.cdp.get(this.pagina);
      const dedo = (type, punto) => sesion.send('Input.dispatchTouchEvent', { type, touchPoints: punto ? [punto] : [] });
      // Toque a toque: `synthesizeScrollGesture` no mueve la página en este Chromium sin ventana (medido).
      await dedo('touchStart', desde);
      for (let i = 1; i <= 14; i += 1) {
        await dedo('touchMove', { x: dentro(desde.x + (dx * i) / 14, ANCHO), y: dentro(desde.y + (dy * i) / 14, ALTO) });
      }
      await this.espera(120); // el dedo se detiene antes de levantarse: sin impulso
      await dedo('touchEnd');
    });
  }

  volver() {
    return this.#accion('volver', {}, async () => {
      await this.pagina.goBack({ timeout: 5000 }).catch(() => null);
      if (this.pagina.url() === 'about:blank') {
        await this.pagina.goForward({ timeout: 5000 }).catch(() => null);
        return 'Atrás te sacó de la aplicación; la volviste a abrir.';
      }
    });
  }

  esperar({ segundos }) {
    const s = Math.min(Math.max(Number(segundos) || 3, 1), ESPERA_MAXIMA_S);
    return this.#accion('esperar', { segundos: s }, async () => {
      await this.espera(s * 1000);
    });
  }

  ensenar() {
    return this.#accion('enseñar la pantalla', {}, async () => {
      if (!this.puedeEnsenar) return 'No tienes a quién enseñársela.';
      await this.mundo.ensenar(this.pagina);
      await this.espera(2500);
      return 'Le enseñas tu pantalla a la gente de la mesa.';
    });
  }

  async dudar({ duda }) {
    if (this.fin) return { texto: 'Ya terminaste.' };
    const numero = this.dudas.length + 1;
    const captura = await this.guardarCaptura(`duda-${String(numero).padStart(2, '0')}`);
    this.dudas.push({ numero, paso: this.pasos, pantalla: await this.nombreDePantalla(), texto: limpio(String(duda ?? '')), captura });
    return { texto: 'Anotado. Sigue.' };
  }

  async terminar({ queria, logrado, resumen }) {
    if (this.fin) return { texto: 'Ya terminaste.' };
    const captura = await this.guardarCaptura('final');
    this.fin = { queria: limpio(String(queria ?? '')), logrado: String(logrado ?? 'no'), resumen: limpio(String(resumen ?? '')), paso: this.pasos, pantalla: await this.nombreDePantalla(), captura };
    return { texto: 'Gracias, terminaste. No hagas nada más.' };
  }

  /** Lo que pasó, **sin tachar**: quien lo recibe lo pasa por `tacharTodo` antes de escribirlo. */
  datos(extra) {
    return { pasos: this.pasos, tope: this.tope, rechazadas: this.rechazadas, registro: this.registro, dudas: this.dudas, fin: this.fin, ...extra };
  }

  async cerrar() {
    await this.contexto.close();
  }
}

/** Las herramientas tal como las ve el visitante. Sólo nombres y palabras de teléfono. */
export function herramientas(puedeEnsenar) {
  const punto = {
    x: { type: 'number', description: `De izquierda a derecha, de 0 a ${ANCHO - 1}, como en la captura.` },
    y: { type: 'number', description: `De arriba abajo, de 0 a ${ALTO - 1}, como en la captura.` },
  };
  const objeto = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
  return [
    { name: 'mirar', description: 'Mirar la pantalla del teléfono.', inputSchema: objeto({}) },
    { name: 'tocar', description: 'Tocar un punto de la pantalla con el dedo.', inputSchema: objeto(punto, ['x', 'y']) },
    {
      name: 'escribir',
      description: 'Escribir con el teclado en el campo que tocaste.',
      inputSchema: objeto({ texto: { type: 'string' }, borrar_antes: { type: 'boolean', description: 'Borrar lo que haya antes de escribir.' } }, ['texto']),
    },
    {
      name: 'deslizar',
      description: 'Deslizar el dedo para ver más. «abajo» enseña lo que está más abajo.',
      inputSchema: objeto({ direccion: { type: 'string', enum: ['abajo', 'arriba', 'izquierda', 'derecha'] }, x: punto.x, y: punto.y }, ['direccion']),
    },
    { name: 'volver', description: 'El botón de atrás del teléfono.', inputSchema: objeto({}) },
    { name: 'esperar', description: `Esperar unos segundos (máximo ${ESPERA_MAXIMA_S}).`, inputSchema: objeto({ segundos: { type: 'number' } }, ['segundos']) },
    ...(puedeEnsenar ? [{ name: 'ensenar', description: 'Girar el teléfono y enseñarle la pantalla a la gente de la mesa.', inputSchema: objeto({}) }] : []),
    { name: 'dudar', description: 'Anotar algo que te hace dudar en la pantalla que tienes delante.', inputSchema: objeto({ duda: { type: 'string' } }, ['duda']) },
    {
      name: 'terminar',
      description: 'Terminar: qué querías hacer y si lo lograste.',
      inputSchema: objeto({ queria: { type: 'string' }, logrado: { type: 'string', enum: ['si', 'a_medias', 'no'] }, resumen: { type: 'string', description: 'Cómo te fue, en pocas líneas.' } }, ['queria', 'logrado', 'resumen']),
    },
  ];
}
