/**
 * Un cliente mínimo de WebDriver para Appium (T-4.100), sin dependencias: `fetch` y lo que se usa.
 *
 * **Una persona toca el vidrio.** Todo toque de estos guiones es un gesto del sistema en unas coordenadas de la pantalla
 * (`tocarEn`), y todo texto sale de tocar las teclas del teclado (`teclear`). El contexto web sólo se usa para **mirar**
 * (`mirar`): un `element.click()` o un `value = …` por JavaScript no mueve el foco ni abre el teclado como un dedo, que
 * es justo lo que se quiere saber.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ELEMENTO = 'element-6066-11e4-a52e-4f735466cecf';
export const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

export class Sesion {
  static async abrir(base, capacidades, { plazo = 10 * 60_000 } = {}) {
    const r = await pedir(base, 'POST', '/session', { capabilities: { alwaysMatch: capacidades, firstMatch: [{}] } }, plazo);
    return new Sesion(base, r.sessionId, r.capabilities);
  }

  constructor(base, id, capacidades) {
    // Con Safari, Appium deja la sesión **dentro** de la página: el primer cambio al sistema hay que pedirlo.
    Object.assign(this, { base, id, capacidades, contexto: null });
  }

  orden(metodo, ruta, cuerpo, plazo = 90_000) {
    return pedir(this.base, metodo, `/session/${this.id}${ruta}`, cuerpo, plazo);
  }
  /** Una orden propia de Appium: `mobile: …`. */
  movil(nombre, args = {}) {
    return this.enNativo(() => this.orden('POST', '/execute/sync', { script: `mobile: ${nombre}`, args: [args] }));
  }
  cerrar() {
    return this.orden('DELETE', '');
  }

  // ── Mirar ──────────────────────────────────────────────────────────────────────────────────────────────────────

  async cambiar(contexto) {
    if (this.contexto === contexto) return;
    await this.orden('POST', '/context', { name: contexto });
    this.contexto = contexto;
  }
  contextos() {
    return this.orden('GET', '/contexts');
  }
  async enNativo(hacer) {
    await this.cambiar('NATIVE_APP');
    return hacer();
  }
  /** Corre una función **de lectura** dentro de la página y vuelve al sistema. */
  async mirar(funcion, ...args) {
    const paginas = (await this.contextos()).filter((c) => c !== 'NATIVE_APP');
    if (paginas.length === 0) throw new Error('El teléfono no tiene ninguna página web abierta.');
    await this.cambiar(paginas.at(-1));
    try {
      return await this.orden('POST', '/execute/sync', { script: `return (${funcion})(...arguments)`, args });
    } finally {
      await this.cambiar('NATIVE_APP');
    }
  }
  async captura(carpeta, nombre) {
    const png = await this.enNativo(() => this.orden('GET', '/screenshot'));
    const archivo = join(carpeta, `${nombre}.png`);
    writeFileSync(archivo, Buffer.from(png, 'base64'));
    return archivo;
  }
  fuente() {
    return this.enNativo(() => this.orden('GET', '/source'));
  }

  // ── Encontrar ──────────────────────────────────────────────────────────────────────────────────────────────────

  async todos(modo, valor) {
    const lista = await this.enNativo(() => this.orden('POST', '/elements', { using: modo, value: valor }));
    return lista.map((e) => e[ELEMENTO]);
  }
  rect(elemento) {
    return this.enNativo(() => this.orden('GET', `/element/${elemento}/rect`));
  }
  atributo(elemento, nombre) {
    return this.enNativo(() => this.orden('GET', `/element/${elemento}/attribute/${nombre}`));
  }
  /** Lo primero que aparezca antes del plazo; si no, falla diciendo qué se buscaba. */
  async hallar(modo, valor, { plazo = 30_000, que = valor } = {}) {
    const limite = Date.now() + plazo;
    let error = null;
    // Con la máquina ahogada, una sola búsqueda puede comerse el plazo entero sin haber mirado: siempre se busca dos veces.
    for (let vez = 0; ; vez += 1) {
      const [uno] = await this.todos(modo, valor).catch((e) => ((error = e), []));
      if (uno) return uno;
      if (vez > 0 && Date.now() > limite) throw new Error(`No apareció en la pantalla: ${que}${error ? ` (y al buscar: ${error.message.slice(0, 300)})` : ''}`);
      await esperar(300);
    }
  }

  // ── Tocar ──────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Un dedo que baja y sube en ese punto. `ms` es cuánto se queda: un toque de verdad no dura cero. */
  tocarEn(x, y, ms = 60) {
    return this.gesto([
      { type: 'pointerMove', duration: 0, x: Math.round(x), y: Math.round(y) },
      { type: 'pointerDown', button: 0 },
      { type: 'pause', duration: ms },
      { type: 'pointerUp', button: 0 },
    ]);
  }
  arrastrar(x, desde, hasta, ms = 400) {
    return this.gesto([
      { type: 'pointerMove', duration: 0, x: Math.round(x), y: Math.round(desde) },
      { type: 'pointerDown', button: 0 },
      { type: 'pause', duration: 80 },
      { type: 'pointerMove', duration: ms, x: Math.round(x), y: Math.round(hasta) },
      { type: 'pause', duration: 150 },
      { type: 'pointerUp', button: 0 },
    ]);
  }
  /** Dos dedos que se separan desde el centro de la pantalla. */
  pellizcar(x, y, de = 30, a = 130) {
    const dedo = (id, hacia) => ({
      type: 'pointer',
      id,
      parameters: { pointerType: 'touch' },
      actions: [
        { type: 'pointerMove', duration: 0, x: Math.round(x), y: Math.round(y + hacia * de) },
        { type: 'pointerDown', button: 0 },
        { type: 'pause', duration: 100 },
        { type: 'pointerMove', duration: 600, x: Math.round(x), y: Math.round(y + hacia * a) },
        { type: 'pause', duration: 150 },
        { type: 'pointerUp', button: 0 },
      ],
    });
    return this.enNativo(() => this.orden('POST', '/actions', { actions: [dedo('uno', -1), dedo('dos', 1)] }));
  }
  gesto(actions) {
    return this.enNativo(() => this.orden('POST', '/actions', { actions: [{ type: 'pointer', id: 'dedo', parameters: { pointerType: 'touch' }, actions }] }));
  }
}

async function pedir(base, metodo, ruta, cuerpo, plazo) {
  const r = await fetch(`${base}${ruta}`, {
    method: metodo,
    headers: { 'content-type': 'application/json' },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    signal: AbortSignal.timeout(plazo),
  });
  const { value } = await r.json();
  if (!r.ok) throw new Error(`Appium, ${metodo} ${ruta.replace(/session\/[^/]+/, 'session/…')}: ${value?.error ?? r.status} — ${String(value?.message ?? '').split('\n')[0]}`);
  return value;
}
