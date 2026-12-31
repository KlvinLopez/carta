/**
 * Un Android en un emulador, manejado como lo haría una persona (T-4.100): `adb` toca el vidrio, escribe y mira la
 * pantalla; el protocolo de Chrome (CDP) sólo se usa para **leer** la página y saber dónde está cada cosa.
 *
 * Aquí no hay Playwright: al conectarse a una página la hace creer que siempre está a la vista y con foco
 * (`Emulation.setFocusEmulationEnabled`), y lo que se prueba es justo qué pasa cuando deja de estarlo.
 */
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { prepararRastro, revisarUltimoToque } from './rastro.mjs';
import { esperar } from './webdriver.mjs';

const correr = promisify(execFile);
const CHROME = 'com.android.chrome';

/** Encuentra un control por lo que dice en voz alta (nombre accesible), dentro de la página. Se manda como texto por CDP. */
const donde = (que) => {
  if (que.texto) return document.body.innerText.replace(/\s+/g, ' ').includes(que.texto) ? { x: 0, y: 0 } : null;
  // El texto de dentro, como lo lee un lector de pantalla: sin lo que va `aria-hidden` (T-4.151).
  const deDentro = (e) => {
    const copia = e.cloneNode(true);
    for (const n of copia.querySelectorAll('[aria-hidden="true"]')) n.remove();
    return copia.textContent.trim();
  };
  const nombre = (e) => (e.getAttribute('aria-label') ?? [...(e.labels ?? [])].map((l) => l.textContent).join(' ') ?? '').trim() || deDentro(e);
  const texto = (e) => nombre(e).replace(/\s+/g, ' ');
  const roles = { boton: 'button, a[href], [role="button"]', campo: 'input, textarea' };
  const clase = que.campo ? 'campo' : 'boton';
  // `{ barra: true }`: la de abajo del menú, que dice lo que toca (AC-50.7).
  const barra = /^(Mi mesa|Orden confirmada|Sin pedir en esta orden|\d+ platillos?) ?(·|→|$)/;
  const cumple = (e) => (que.barra ? barra.test(texto(e)) : que.boton ? texto(e) === que.boton : que.empieza ? texto(e).startsWith(que.empieza) : texto(e).includes(que.campo));
  const seVe = (e) => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && !e.closest('[inert], [aria-hidden="true"]');
  };
  const e = [...document.querySelectorAll(roles[clase])].filter((x) => seVe(x) && cumple(x) && !x.disabled).at(-1);
  if (!e) return null;
  const r = e.getBoundingClientRect();
  const v = window.visualViewport;
  // Lo que está encima de su centro: si no es él ni algo suyo, lo tapa otra cosa (la barra de abajo del panel) o lo corta el
  // borde de una hoja que se desliza por dentro: ahí lo que hay en ese punto es la hoja, que lo contiene. Un campo sí puede
  // ir debajo de lo suyo (las casillas de las seis cifras).
  const encima = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  const tapado = Boolean(encima && !e.contains(encima) && !(que.campo && encima.contains(e)));
  return { tapado, x: r.x + r.width / 2 - v.offsetLeft, y: r.y + r.height / 2 - v.offsetTop, alto: v.height, ancho: v.width, escala: v.scale * devicePixelRatio, interior: innerHeight };
};

export class Android {
  static async conectar({ serie = 'emulator-5554', nombre = 'android', puertoCdp = 9333 } = {}) {
    const uno = new Android(serie, nombre, puertoCdp);
    await uno.adb('forward', `tcp:${puertoCdp}`, 'localabstract:chrome_devtools_remote');
    return uno;
  }

  constructor(serie, nombre, puertoCdp) {
    Object.assign(this, { serie, nombre, puertoCdp, margen: new Map() });
  }

  async adb(...args) {
    const { stdout } = await correr('adb', ['-s', this.serie, ...args], { maxBuffer: 64 * 1024 * 1024, timeout: 60_000, killSignal: 'SIGKILL' });
    return stdout;
  }
  /** Una orden dentro del teléfono, ya entre comillas para su propio intérprete. */
  orden(texto) {
    return this.adb('shell', texto);
  }

  // ── Chrome ─────────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * Chrome recién estrenado, sin sus pantallas de bienvenida (`--disable-fre`, lo mismo que hace ChromeDriver) y, si se
   * dan, con las reglas de nombres del frente. Todo lo demás es el Chrome que trae la imagen.
   */
  async prepararChrome({ opciones = [], limpio = true } = {}) {
    if (limpio) await this.orden(`pm clear ${CHROME}`);
    await this.orden(`am set-debug-app --persistent ${CHROME}`);
    // Sin esto, Chrome tapa la primera página con «Chrome notifications make things easier». El permiso **del sitio** sigue
    // preguntándose: ése es el que se prueba.
    await this.orden(`pm grant ${CHROME} android.permission.POST_NOTIFICATIONS`);
    // Chrome parte este archivo por espacios: el valor que lleve uno va entre comillas dobles.
    const linea = ['_', '--disable-fre', '--no-default-browser-check', '--no-first-run', '--disable-features=Translate', ...opciones.map((o) => o.replace(/=(.* .*)$/, '="$1"'))].join(' ');
    await this.orden(`echo '${linea}' > /data/local/tmp/chrome-command-line && chmod 644 /data/local/tmp/chrome-command-line`);
    const version = /versionName=(\S+)/.exec(await this.orden(`dumpsys package ${CHROME}`))?.[1];
    return version;
  }
  /** Como quien toca un enlace fuera del navegador (el QR de la mesa). */
  async abrir(url) {
    const antes = (await this.paginas().catch(() => [])).map((p) => p.id);
    await this.orden(`am start -W -a android.intent.action.VIEW -d '${url}' ${CHROME}`);
    // Se queda una sola pestaña: con varias, no se sabría cuál se está mirando.
    const limite = Date.now() + 15_000;
    for (;;) {
      const nuevas = (await this.paginas().catch(() => [])).filter((p) => !antes.includes(p.id));
      if (nuevas.length || Date.now() > limite) {
        if (nuevas.length) await Promise.all(antes.map((id) => fetch(`http://127.0.0.1:${this.puertoCdp}/json/close/${id}`).catch(() => undefined)));
        return;
      }
      await esperar(200);
    }
  }
  async paginas() {
    const r = await fetch(`http://127.0.0.1:${this.puertoCdp}/json/list`, { signal: AbortSignal.timeout(10_000) });
    return (await r.json()).filter((p) => p.type === 'page');
  }
  /** Lee la página a la vista. `quien` elige cuál si hay varias: por omisión, la primera (la más reciente). */
  async mirar(funcion, ...args) {
    const [pagina] = await this.paginas();
    if (!pagina) throw new Error('Chrome no tiene ninguna página abierta.');
    return evaluar(pagina.webSocketDebuggerUrl, `(${funcion})(...${JSON.stringify(args)})`);
  }

  /** Lo mismo en cada página abierta: la pestaña y, si la hay, la ventana de la app de un ícono. */
  async enCada(funcion) {
    return Promise.all((await this.paginas()).map((p) => evaluar(p.webSocketDebuggerUrl, `(${funcion})()`).catch((e) => e.message)));
  }

  // ── La pantalla del sistema ────────────────────────────────────────────────────────────────────────────────────

  /** Todo lo que se ve, con lo que dice y dónde está. `uiautomator` falla mientras algo se mueve: se reintenta. */
  async pantalla() {
    for (let vez = 0; ; vez += 1) {
      const xml = await this.orden('uiautomator dump /sdcard/v.xml >/dev/null 2>&1; cat /sdcard/v.xml; rm -f /sdcard/v.xml').catch(() => '');
      if (xml.includes('<hierarchy')) {
        return [...xml.matchAll(/<node ([^>]*?)\/?>/g)].map(([, a]) => {
          const de = (n) => (new RegExp(` ${n}="([^"]*)"`).exec(` ${a}`)?.[1] ?? '').replaceAll('&quot;', '"').replaceAll('&amp;', '&').replaceAll('&#10;', '\n');
          const [x1, y1, x2, y2] = (/\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(de('bounds')) ?? []).slice(1).map(Number);
          return { texto: de('text'), descripcion: de('content-desc'), id: de('resource-id'), clase: de('class'), paquete: de('package'), x1, y1, x2, y2 };
        });
      }
      if (vez === 5) throw new Error('El teléfono no deja leer su pantalla.');
      await esperar(700);
    }
  }
  /** Espera algo en la pantalla del sistema (un permiso, un aviso) y lo devuelve. */
  async verEnPantalla(cumple, { plazo = 20_000, que = 'eso' } = {}) {
    const limite = Date.now() + plazo;
    for (;;) {
      const uno = (await this.pantalla().catch(() => [])).find(cumple);
      if (uno) return uno;
      if (Date.now() > limite) throw new Error(`No apareció en la pantalla del teléfono: ${que}`);
      await esperar(400);
    }
  }
  async tocarEnPantalla(cumple, opciones) {
    const n = await this.verEnPantalla(cumple, opciones);
    await this.tocarEn((n.x1 + n.x2) / 2, (n.y1 + n.y2) / 2);
    return n;
  }
  async tecladoALaVista() {
    return /mInputShown=true/.test(await this.orden('dumpsys input_method'));
  }
  /** Dónde empieza el teclado, en pixeles de la pantalla. En Chrome de Android nada más flota sobre la página. */
  async loQueTapa() {
    const ventana = (await this.orden('dumpsys window windows')).split(/\n(?= {2}Window #)/).find((w) => / InputMethod}/.test(w)) ?? '';
    const [, y] = /touchable region=SkRegion\(\(\d+,(\d+),/.exec(ventana) ?? [];
    return { teclado: y ? Number(y) : null };
  }
  async aPantalla() {
    const v = await this.mirar(() => ({ arriba: visualViewport.offsetTop, escala: visualViewport.scale * devicePixelRatio, interior: innerHeight }));
    const inicio = await this.inicioDeLaPagina(v.interior);
    return (y) => Math.round(inicio.y + (y - v.arriba) * v.escala);
  }
  async captura(carpeta, nombre) {
    const { stdout } = await correr('adb', ['-s', this.serie, 'exec-out', 'screencap', '-p'], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, timeout: 30_000 });
    const archivo = join(carpeta, `${nombre}.png`);
    writeFileSync(archivo, stdout);
    // De un fallo se guarda también qué cerró Android: que Chrome desaparezca no se explica con una foto.
    if (nombre === 'fallo') writeFileSync(join(carpeta, 'fallo-android.txt'), await this.orden('logcat -b crash,events,system -d -t 600').catch((e) => e.message));
    return archivo;
  }

  /** Guarda el teclado como lo haría una persona: con el botón de atrás. */
  async cerrarTeclado() {
    if (await this.tecladoALaVista()) await this.orden('input keyevent 4');
  }
  async cerrar() {
    await revisarUltimoToque(this);
    await this.orden(`am force-stop ${CHROME}`);
  }

  // ── Tocar y escribir ───────────────────────────────────────────────────────────────────────────────────────────

  tocarEn(x, y) {
    return this.orden(`input tap ${Math.round(x)} ${Math.round(y)}`);
  }
  /** Escribe donde está el cursor. Con el teclado a la vista, como si vinieran de él; si no lo está, falla. */
  async teclear(texto) {
    const limite = Date.now() + 10_000; // recién apagada la cámara, el teclado tarda unos segundos en subir
    while (!(await this.tecladoALaVista()) && Date.now() < limite) await esperar(300);
    if (!(await this.tecladoALaVista())) throw new Error('No salió el teclado: nadie podría escribir.');
    for (const letra of texto) await this.orden(letra === ' ' ? 'input keyevent 62' : `input text '${letra}'`);
  }
  /** Escribir de corrido (lo que en el iPhone pide aprender antes dónde está cada tecla). */
  aprenderElCampo(campo, _letras, boton) {
    return { campo, boton };
  }
  async deCorrido({ campo, boton }, pasos) {
    for (const p of pasos) {
      if (p === 'campo') await this.tocar(campo);
      else if (p === 'boton') await this.tocar(boton);
      else if (p === 'guardar') await this.cerrarTeclado();
      else if (p === 'borrar') await this.orden('input keyevent 67');
      else await this.teclear(p);
    }
  }
  /** Dónde empieza la página en la pantalla: debajo de la barra de Chrome, que se esconde al bajar. */
  async inicioDeLaPagina(interior) {
    if (!this.margen.has(interior)) {
      // Recién abierta, o con un cartel de Chrome entrando, la lista de lo que se ve puede salir sin la página.
      const web = await this.verEnPantalla((n) => n.clase === 'android.webkit.WebView', { que: 'la página' });
      this.margen.set(interior, { x: web.x1, y: web.y1 });
    }
    return this.margen.get(interior);
  }
  async hay(que) {
    return (await this.mirar(donde, que).catch(() => null)) !== null;
  }
  async buscar(que, { plazo = 30_000 } = {}) {
    const limite = Date.now() + plazo;
    for (;;) {
      const r = await this.mirar(donde, que).catch(() => null);
      if (r) return r;
      if (Date.now() > limite) throw new Error(`No apareció en la página: ${JSON.stringify(que)}`);
      await esperar(200);
    }
  }
  async textoEnLaPagina(texto, { plazo = 30_000 } = {}) {
    const limite = Date.now() + plazo;
    for (;;) {
      if (await this.mirar((t) => document.body.innerText.replace(/\s+/g, ' ').includes(t), texto).catch(() => false)) return;
      if (Date.now() > limite) throw new Error(`La página no dice «${texto}».`);
      await esperar(200);
    }
  }
  /** Toca un control de la página. Si no se ve (o lo tapa el teclado), desliza dentro de lo que sí se ve. */
  async tocar(que, opciones) {
    await this.buscar(que, opciones);
    await prepararRastro(this, que);
    let antes = null;
    let quieto = 0;
    let alDeslizar = null;
    for (let deslices = 0; ; ) {
      const r = await this.buscar(que, opciones);
      quieto = antes && Math.abs(antes.y - r.y) < 1 && Math.abs(antes.x - r.x) < 1 ? quieto + 1 : 0;
      antes = r;
      if (quieto < 2) {
        await esperar(150); // una hoja que está subiendo: se toca cuando se queda quieta. Dos veces: ahogada, se atora un instante a medio subir
        continue;
      }
      const inicio = await this.inicioDeLaPagina(r.interior);
      if (r.y > 12 && r.y < r.alto - 12 && !r.tapado) {
        await this.tocarEn(inicio.x + r.x * r.escala, inicio.y + r.y * r.escala);
        return deslices;
      }
      if (deslices === 20 || (deslices >= 2 && alDeslizar !== null && Math.abs(alDeslizar - r.y) < 2)) throw new Error(`No se pudo traer a la vista: ${JSON.stringify(que)}`);
      alDeslizar = r.y;
      const paso = Math.min(Math.abs(r.y - r.alto / 2), r.alto * 0.6);
      const [desde, hasta] = r.y > r.alto / 2 ? [r.alto * 0.85, r.alto * 0.85 - paso] : [r.alto * 0.15, r.alto * 0.15 + paso];
      const enPantalla = (y) => Math.round(inicio.y + y * r.escala);
      const x = Math.round(inicio.x + (r.ancho * r.escala) / 2);
      await this.orden(`input swipe ${x} ${enPantalla(desde)} ${x} ${enPantalla(hasta)} 400`);
      deslices += 1;
      antes = null;
      quieto = 0;
      await esperar(500);
    }
  }

  /** El gesto o el botón de atrás del sistema. */
  atras() {
    return this.orden('input keyevent 4');
  }

  // ── Bloquear, dormir, avisos ───────────────────────────────────────────────────────────────────────────────────

  async bloquear() {
    await this.orden('input keyevent 223'); // apagar la pantalla, como el botón de un lado
  }
  async desbloquear() {
    await this.orden('input keyevent 224');
    await this.orden('wm dismiss-keyguard');
    if (!this.pin) return;
    await esperar(1000);
    await this.orden(`input text ${this.pin}`);
    await this.orden('input keyevent 66');
    await esperar(800);
  }
  /** Con número para desbloquear, como un teléfono de verdad: sin él, el emulador no tiene pantalla de bloqueo. */
  async ponerPin(pin) {
    await this.orden(`locksettings set-pin ${pin}`);
    this.pin = pin;
  }
  /** Sigue la pantalla de bloqueo puesta. */
  async bloqueado() {
    return /(?:mDreamingLockscreen|isKeyguardShowing|mShowingLockscreen)=true/.test(await this.orden('dumpsys window'));
  }
  /**
   * Quita Chrome de las apps recientes, deslizando su tarjeta hacia arriba. Si la tarjeta no se va, se le pide al sistema
   * que quite esa tarea, que es lo que hace el gesto. Devuelve cómo se fue, o `null` si sigue ahí.
   */
  async cerrarDeRecientes(foto) {
    const esta = async () => /Recent #\d+: .*com\.android\.chrome/.test(await this.orden('dumpsys activity recents'));
    const { ancho, alto } = await this.medidas();
    for (let vez = 0; vez < 4 && (await esta()); vez += 1) {
      await this.orden('input keyevent 3');
      await esperar(600);
      await this.orden('input keyevent 187');
      await esperar(1800);
      if (vez === 0) await foto?.();
      await this.orden(`input swipe ${Math.round(ancho * 0.4)} ${Math.round(alto * 0.6)} ${Math.round(ancho * 0.4)} ${Math.round(alto * 0.08)} ${200 + vez * 150}`);
      await esperar(1200);
    }
    let como = 'deslizando su tarjeta';
    if (await esta()) {
      como = 'pidiéndole al sistema que quite su tarea';
      const recientes = await this.orden('dumpsys activity recents');
      for (const [, id] of recientes.matchAll(/Recent #\d+: Task\{\S+ #(\d+)[^\n]*com\.android\.chrome/g)) await this.orden(`am stack remove ${id}`);
      await esperar(1500);
    }
    await this.orden('input keyevent 3');
    return (await esta()) ? null : como;
  }
  /** Los avisos que el teléfono tiene puestos de Chrome: lo que se vería al bajar la cortina. */
  async avisosDeChrome() {
    const todo = await this.orden('dumpsys notification --noredact');
    return todo
      .split(/NotificationRecord\(/)
      .slice(1)
      .filter((b) => b.includes(`pkg=${CHROME}`))
      .map((b) => ({
        actualizado: /mUpdateTimeMs=(\d+)/.exec(b)?.[1] ?? null,
        titulo: /android\.title=\w+ \((.*?)\)\n/.exec(b)?.[1] ?? null,
        cuerpo: /android\.text=\w+ \((.*?)\)\n/.exec(b)?.[1] ?? null,
        canal: /channel=(\S+)/.exec(b)?.[1] ?? null,
        visible: /\bvis(?:ibility)?=(\S+)/.exec(b)?.[1] ?? null,
      }));
  }
  /** Cuándo puso el sistema el aviso cuyo título case: cambia cada vez que llega otro, aunque sustituya al anterior. */
  async marcaDelAviso(titulo) {
    return (await this.avisosDeChrome()).find((a) => titulo.test(a.titulo ?? ''))?.actualizado ?? null;
  }
  /** El tamaño de la pantalla, en los puntos en que se toca. */
  async medidas() {
    const [, ancho, alto] = /(\d+)x(\d+)/.exec(await this.orden('wm size'));
    return { ancho: Number(ancho), alto: Number(alto) };
  }
}

/** Evalúa una expresión en la página y se desconecta: no queda nada enganchado que cambie cómo se porta. */
async function evaluar(direccion, expresion) {
  const ws = new WebSocket(direccion);
  try {
    await new Promise((listo, falla) => {
      ws.onopen = listo;
      ws.onerror = () => falla(new Error('Chrome no dejó mirar la página.'));
    });
    const respuesta = new Promise((listo, falla) => {
      ws.onmessage = ({ data }) => {
        const m = JSON.parse(data);
        if (m.id === 1) listo(m);
      };
      ws.onclose = () => falla(new Error('La página se fue mientras se miraba.'));
      setTimeout(() => falla(new Error('La página no contestó en 15 s.')), 15_000).unref();
    });
    ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expresion, returnByValue: true, awaitPromise: true } }));
    const { result, error } = await respuesta;
    if (error || result.exceptionDetails) throw new Error(`En la página: ${error?.message ?? result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`);
    return result.result.value;
  } finally {
    ws.onclose = null;
    ws.close();
  }
}
