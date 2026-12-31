/** Un iPhone simulado, manejado como lo haría una persona: tocar lo que se ve y escribir con el teclado en pantalla (T-4.100). */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { decir, esperarA } from './entorno.mjs';
import { prepararRastro, revisarUltimoToque } from './rastro.mjs';
import { esperar, Sesion } from './webdriver.mjs';

const comillas = (texto) => `"${String(texto).replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
/** Un control por lo que dice en voz alta: el árbol de accesibilidad, que es lo que lee VoiceOver. */
export const boton = (texto) => `type == "XCUIElementTypeButton" AND label == ${comillas(texto)}`;
export const botonQueEmpieza = (texto) => `type == "XCUIElementTypeButton" AND label BEGINSWITH ${comillas(texto)}`;
export const textoQueDice = (texto) => `label CONTAINS ${comillas(texto)}`;
/** Lo mismo que entiende `android.mjs`: `{ boton }`, `{ empieza }`, `{ barra }`, `{ campo }` o `{ texto }`; un predicado pasa tal cual. */
export function predicado(que) {
  if (typeof que === 'string') return que;
  // Para VoiceOver, un enlace no es «botón», y un botón que se queda apretado (`aria-pressed`) es «interruptor».
  const botonOEnlace = 'type IN {"XCUIElementTypeButton", "XCUIElementTypeLink", "XCUIElementTypeSwitch"}';
  if (que.barra) return `${botonOEnlace} AND label MATCHES '(Mi mesa|Orden confirmada|Sin pedir en esta ronda|[0-9]+ platillos?)( ?[·→].*)?'`;
  if (que.boton) return `${botonOEnlace} AND label == ${comillas(que.boton)}`;
  if (que.empieza) return `${botonOEnlace} AND label BEGINSWITH ${comillas(que.empieza)}`;
  if (que.campo) return `type IN {"XCUIElementTypeTextField", "XCUIElementTypeSecureTextField", "XCUIElementTypeTextView"} AND label CONTAINS ${comillas(que.campo)}`;
  return textoQueDice(que.texto);
}
/** Lo que Safari pone abajo cuando no hay teclado: en iOS 18 son dos barras, y un dedo que sube desde ahí abre las pestañas. */
const altoDeLaBarra = (udid) => {
  try {
    return Number.parseInt(execFileSync('xcrun', ['simctl', 'getenv', udid, 'SIMULATOR_RUNTIME_VERSION'], { encoding: 'utf8', timeout: 20_000 }), 10) < 26 ? 135 : 90;
  } catch {
    return 90;
  }
};
const TECLADO = 'type == "XCUIElementTypeKeyboard"';
const GUARDAR_TECLADO = 'type == "XCUIElementTypeButton" AND (name == "Done" OR label IN {"Done", "OK", "Listo", "Aceptar", "listo"})';
const CONSEJO = 'type == "XCUIElementTypeStaticText" AND (label CONTAINS "View Bookmarks" OR label BEGINSWITH "Accede a tus marcadores")';

export class Iphone {
  static async abrir({ udid, nombre = 'iphone', wda, appium = 'http://127.0.0.1:4723', idioma = {}, extra = {} }) {
    const pedir = () => Sesion.abrir(appium, {
      platformName: 'iOS',
      browserName: 'Safari',
      'appium:automationName': 'XCUITest',
      'appium:udid': udid,
      'appium:noReset': true,
      // Sin la ventana del simulador, Appium lo apagaría y lo volvería a encender (dos minutos y medio) para abrirla.
      'appium:isHeadless': process.env.SIMULADOR_A_LA_VISTA !== '1',
      // Sin teclado físico: en un simulador, con él conectado no sale el de la pantalla.
      'appium:connectHardwareKeyboard': false,
      'appium:forceSimulatorSoftwareKeyboardPresence': true,
      'appium:webviewConnectTimeout': 120_000,
      'appium:newCommandTimeout': 600,
      // Sin que Appium copie el registro entero del iPhone: en tres núcleos, eso solo se come casi uno.
      'appium:skipLogCapture': true,
      // Sin esperar a que la página se quede quieta: una pantalla en vivo de Carta nunca lo está del todo.
      'appium:waitForIdleTimeout': 0,
      'appium:settings[animationCoolOffTimeout]': 0,
      'appium:simulatorStartupTimeout': 300_000,
      'appium:wdaLaunchTimeout': 240_000,
      ...(wda ? { 'appium:usePreinstalledWDA': true, 'appium:prebuiltWDAPath': wda } : {}),
      ...idioma,
      ...extra,
    });
    // Un simulador recién encendido, en una máquina de tres núcleos, a veces no abre Safari a tiempo: se vuelve a pedir.
    for (let vez = 1; ; vez += 1) {
      try {
        return new Iphone(await pedir(), udid, nombre);
      } catch (error) {
        if (vez === 3) throw error;
        console.log(`    (Safari no abrió a la ${vez}.ª: ${error.message.slice(0, 160)}…)`);
        await esperar(5000);
      }
    }
  }

  constructor(sesion, udid, nombre) {
    Object.assign(this, { sesion, udid, nombre, barra: altoDeLaBarra(udid) });
  }

  buscar(que, opciones) {
    return this.sesion.hallar('-ios predicate string', predicado(que), opciones);
  }
  async hay(que) {
    return (await this.sesion.todos('-ios predicate string', predicado(que))).length > 0;
  }
  textoEnLaPagina(texto, opciones) {
    return this.buscar({ texto }, { que: `«${texto}»`, ...opciones });
  }
  mirar(funcion, ...args) {
    return this.sesion.mirar(funcion, ...args);
  }
  captura(carpeta, nombre) {
    return this.sesion.captura(carpeta, nombre);
  }
  async tecladoALaVista() {
    return (await this.alturaDelTeclado()) !== null;
  }
  ventana() {
    return this.sesion.enNativo(() => this.sesion.orden('GET', '/window/rect'));
  }

  /** Dónde empieza lo que tapa la página (el teclado y la barra que Safari le pone encima), o `null` si no hay teclado. */
  async alturaDelTeclado() {
    const [teclado] = await this.sesion.todos('-ios predicate string', TECLADO);
    if (!teclado) return null;
    const barra = await this.sesion.todos('-ios predicate string', 'type == "XCUIElementTypeToolbar"');
    const arriba = await Promise.all([teclado, ...barra].map((e) => this.sesion.rect(e).then((r) => (r.height > 0 && r.y > 200 ? r.y : Infinity), () => Infinity)));
    return Math.min(...arriba);
  }

  /** Dónde empieza cada cosa que flota sobre la página con el teclado abierto, en puntos de la pantalla. */
  async loQueTapa() {
    const de = async (cual) => {
      const rects = await Promise.all((await this.sesion.todos('-ios predicate string', cual)).map((e) => this.sesion.rect(e).catch(() => null)));
      const abajo = rects.filter((r) => r && r.height > 0 && r.y > 200).map((r) => r.y);
      return abajo.length ? Math.round(Math.min(...abajo)) : null;
    };
    return { direccion: await de('name BEGINSWITH "CapsuleNavigationBar"'), barra: await de('type == "XCUIElementTypeToolbar"'), teclado: await de(TECLADO) };
  }
  /** Convierte una altura de la página (`getBoundingClientRect`) en una de la pantalla: con un control que se ve en las dos. */
  async aPantalla(que, enLaPagina) {
    const r = await this.quieto(que);
    return (y) => Math.round(y - enLaPagina + r.y);
  }

  /** Dónde está un control cuando deja de moverse: una hoja o un menú que sube recibe el toque en otro renglón. */
  async quieto(que, opciones) {
    let antes = null;
    for (let vez = 0; ; vez += 1) {
      const r = await this.sesion.rect(await this.buscar(que, opciones)).catch((e) => (vez < 12 ? null : Promise.reject(e)));
      if (r && antes && Math.abs(r.x - antes.x) < 1 && Math.abs(r.y - antes.y) < 1) return r;
      if (vez === 20) throw new Error(`No se queda quieto: ${opciones?.que ?? predicado(que)}`);
      antes = r;
      await esperar(120);
    }
  }

  /**
   * Toca el centro de un control. Si queda debajo del teclado o fuera de la pantalla, desliza como lo haría una persona,
   * dentro de lo que se ve, hasta tenerlo a la vista. Devuelve cuántas veces hubo que deslizar.
   */
  async tocar(que, opciones) {
    if (typeof que !== 'string') {
      await this.buscar(que, opciones);
      await prepararRastro(this, que);
    }
    const { height: alto, width: ancho } = await this.ventana();
    let antes = null;
    let asomado = false;
    // El consejo de Safari sale cuando quiere, también a media visita, y tapa lo que está abajo. Sale una sola vez.
    // Con la máquina ahogada el primer toque en su «X» puede no contar: se insiste hasta que ya no esté.
    for (let vez = 0; !this.sinConsejo && vez < 5 && (await this.cerrarConsejo()); vez += 1) {
      await esperar(1200);
      this.sinConsejo = !(await this.hay(CONSEJO));
    }
    for (let deslices = 0; ; deslices += 1) {
      const r = await this.quieto(que, opciones);
      const y = r.y + r.height / 2;
      const techo = 70;
      const teclado = await this.alturaDelTeclado();
      const piso = teclado ?? alto - this.barra; // la barra de Safari flota sobre la página
      if (y > techo && y < piso - 4) {
        // En el panel, la barra de la propia página tapa lo que quede cerca del borde de abajo: se sube un poco. Fuera de él
        // no: deslizar esconde la barra de Safari y mueve los botones que flotan.
        if (this.barraAbajo && !asomado && teclado === null && y > piso - 110) {
          asomado = true;
          await this.sesion.arrastrar(ancho / 2, piso - 140, piso - 270);
          await esperar(500);
          continue;
        }
        await this.toqueSeguro(que, r.x + r.width / 2, y);
        return deslices;
      }
      // Deslizar no lo mueve: flota sobre la página. Si se ve, se toca donde está.
      if (deslices >= 2 && antes !== null && Math.abs(antes - y) < 2 && teclado === null && y > techo && y < alto - 34) {
        await this.toqueSeguro(que, r.x + r.width / 2, y);
        return deslices;
      }
      if (deslices === 14 || (deslices >= 2 && antes !== null && Math.abs(antes - y) < 2)) throw new Error(`No se pudo traer a la vista: ${opciones?.que ?? predicado(que)} (y=${Math.round(y)}, visible de ${techo} a ${Math.round(piso)}).`);
      antes = y;
      const paso = Math.min(Math.abs(y - (techo + piso) / 2), (piso - techo) * 0.6);
      // Por el centro de lo que se ve: cerca del borde de abajo de una hoja, el dedo mueve la página de atrás.
      const medio = (techo + piso) / 2;
      const [desde, hasta] = y >= piso - 4 ? [medio + paso / 2, medio - paso / 2] : [medio - paso / 2, medio + paso / 2];
      await this.sesion.arrastrar(ancho / 2, desde, hasta);
      await esperar(500);
    }
  }

  /**
   * En una máquina ahogada el simulador se queda tieso un minuto y el toque se pierde. Como haría una persona: si el teléfono
   * se quedó pasmado y el control sigue donde estaba, se toca otra vez. Se dice, para que no pase por bueno.
   */
  async toqueSeguro(que, x, y) {
    const en = Date.now();
    await this.sesion.tocarEn(x, y);
    if (Date.now() - en < 25_000) return;
    console.log(`    (el simulador se quedó tieso ${Math.round((Date.now() - en) / 1000)} s al tocar)`);
    await esperar(3000);
    const [sigue] = await this.sesion.todos('-ios predicate string', predicado(que));
    const ahora = sigue ? await this.sesion.rect(sigue).catch(() => null) : null;
    if (ahora && Math.abs(ahora.y + ahora.height / 2 - y) < 2) await this.sesion.tocarEn(x, y);
  }

  /** Un dedo que va por la mitad de la pantalla de una altura a otra, en puntos. */
  async deslizar(desde, hasta) {
    const { width } = await this.ventana();
    await this.sesion.arrastrar(width / 2, desde, hasta);
  }

  async pellizcar() {
    const { width, height } = await this.ventana();
    await this.sesion.pellizcar(width / 2, height / 2);
    await esperar(1000);
  }

  /** Toca un control del sistema (la barra de Safari, un menú, un permiso) donde está, sin deslizar la página. */
  async tocarBarra(que, opciones) {
    const r = await this.quieto(que, { plazo: 12_000, ...opciones });
    await this.sesion.tocarEn(r.x + r.width / 2, r.y + r.height / 2);
  }
  /**
   * Toca un renglón de una hoja que pinta otro proceso (el menú Compartir). iOS da su sitio contado desde el borde de esa
   * hoja y no desde el de la pantalla: tocar ahí cae un renglón arriba. Se suma dónde empieza la hoja; si con eso no pasa
   * lo que se esperaba (`listo`), se prueba sin sumarlo.
   */
  async tocarEnHoja(que, listo, opciones) {
    const hoja = 'type == "XCUIElementTypeOther" AND name IN {"ShareSheet.RemoteContainerView", "ActivityListView"}';
    const r = await this.quieto(que, { plazo: 12_000, ...opciones });
    const [caja] = await this.sesion.todos('-ios predicate string', hoja);
    const borde = caja ? await this.sesion.rect(caja) : { x: 0, y: 0 };
    for (const [dx, dy] of borde.y > 0 ? [[borde.x, borde.y], [0, 0]] : [[0, 0]]) {
      await this.sesion.tocarEn(r.x + dx + r.width / 2, r.y + dy + r.height / 2);
      const limite = Date.now() + 8000;
      while (Date.now() < limite) {
        if (await listo()) return;
        await esperar(500);
      }
    }
    throw new Error(`Se tocó y no pasó nada: ${opciones?.que ?? predicado(que)}`);
  }
  /** El botón de atrás de Safari. */
  atras() {
    return this.tocarBarra('type == "XCUIElementTypeButton" AND (name == "BackButton" OR label IN {"Back", "Atrás", "Volver"})', { que: 'el botón de atrás de Safari' });
  }
  /** El botón de un lado y volver a abrirlo. El simulador no pide cara ni código. */
  bloquear() {
    return this.sesion.movil('lock');
  }
  async desbloquear() {
    await this.sesion.movil('unlock');
  }

  /** Escribe tocando tecla por tecla el teclado que está en la pantalla. Si no hay teclado, falla: nadie podría escribir. */
  async teclear(texto) {
    await this.sesion.hallar('-ios predicate string', TECLADO, { plazo: 8_000, que: 'el teclado en pantalla' });
    for (const letra of texto) {
      const etiquetas = letra === ' ' ? ['space', 'espacio'] : [letra, letra.toUpperCase()];
      const tecla = etiquetas.map((e) => `name == ${comillas(e)}`).join(' OR ');
      const suya = `type == "XCUIElementTypeKey" AND (${tecla})`;
      if (/[0-9a-z]/i.test(letra) && !(await this.hay(suya))) {
        await esperar(400); // tras un espacio, el teclado vuelve solo a las letras
        const [otras] = (await this.hay(suya)) ? [] : await this.sesion.todos('-ios predicate string', 'type == "XCUIElementTypeKey" AND name == "more"');
        if (otras) {
          const r = await this.sesion.rect(otras); // «123» o «ABC»
          await this.sesion.tocarEn(r.x + r.width / 2, r.y + r.height / 2, 40);
          await esperar(300);
        }
      }
      const elemento = await this.buscar(suya, { plazo: 6_000, que: `la tecla «${letra}»` });
      const r = await this.sesion.rect(elemento);
      await this.sesion.tocarEn(r.x + r.width / 2, r.y + r.height / 2, 40);
    }
  }

  /** Guarda el teclado como lo haría una persona: con el «OK» que Safari pone encima. */
  /** Un texto largo por el teclado del sistema, sin tocar tecla por tecla: sirve cuando lo que se mira es la página, no los toques. */
  async escribirDeGolpe(que, texto) {
    const campo = await this.buscar(que);
    await this.sesion.enNativo(() => this.sesion.orden('POST', `/element/${campo}/value`, { text: texto }));
  }
  async cerrarTeclado() {
    await this.tocarBarra(GUARDAR_TECLADO, { plazo: 6000, que: 'el botón que guarda el teclado' });
  }

  /**
   * Escribir de corrido, a la velocidad de una persona: buscar cada tecla tarda un segundo en la Mac de GitHub, así que
   * primero se aprende dónde está todo y después se toca en un solo gesto. Empieza y termina con el teclado cerrado.
   */
  async aprenderElCampo(que, letras, boton) {
    const centro = (r) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
    const abrir = async (campo) => {
      await this.sesion.tocarEn(campo.x, campo.y);
      await this.sesion.hallar('-ios predicate string', TECLADO, { plazo: 8_000, que: 'el teclado en pantalla' });
      await esperar(1000);
    };
    // Al abrir el teclado Safari desliza la hoja para que el campo se vea, y al cerrarlo no la regresa: se abre y se cierra
    // hasta que el campo queda dos veces en el mismo sitio.
    let campo = centro(await this.quieto(que));
    for (let vez = 0; vez < 4; vez += 1) {
      await abrir(campo);
      await this.cerrarTeclado();
      await esperar(1200);
      const ahora = centro(await this.quieto(que));
      const igual = Math.abs(ahora.y - campo.y) < 2;
      campo = ahora;
      if (igual) break;
    }
    const alBoton = centro(await this.quieto(boton));
    await abrir(campo);
    const teclas = {};
    for (const letra of new Set(letras)) teclas[letra] = centro(await this.quieto(`type == "XCUIElementTypeKey" AND (name == ${comillas(letra)} OR name == ${comillas(letra.toUpperCase())})`));
    teclas.borrar = centro(await this.quieto('type == "XCUIElementTypeKey" AND name == "delete"'));
    const guardar = centro(await this.quieto(GUARDAR_TECLADO));
    await this.cerrarTeclado();
    await esperar(1200);
    return { campo, teclas, guardar, boton: alBoton };
  }
  /**
   * `pasos`: `campo` (tocarlo y esperar a que suba el teclado, que en la Mac de GitHub tarda más de un segundo), `guardar`
   * (el teclado), `boton` o la tecla (una letra, o `borrar`). Un toque por pedido, medio segundo cada uno: con varias teclas en
   * un solo gesto, el iPhone repetía unas y se comía otras.
   */
  async deCorrido({ campo, teclas, guardar, boton }, pasos) {
    for (const p of pasos) {
      const donde = p === 'campo' ? campo : p === 'guardar' ? guardar : p === 'boton' ? boton : teclas[p];
      await this.sesion.tocarEn(donde.x, donde.y, 40);
      if (p !== 'campo') continue;
      await this.sesion.hallar('-ios predicate string', TECLADO, { plazo: 8_000, que: 'el teclado en pantalla' });
      await esperar(400);
    }
  }
  fuente() {
    return this.sesion.fuente();
  }
  async cerrar() {
    await revisarUltimoToque(this);
    return this.sesion.cerrar();
  }

  /**
   * La primera vez, Safari tapa media página con un consejo suyo («Ver marcadores, menú Compartir…»). Se cierra sólo si
   * está: la barra de abajo también tiene una «X», y ésa detiene la carga de la página.
   */
  async cerrarConsejo() {
    const [texto] = await this.sesion.todos('-ios predicate string', CONSEJO);
    if (!texto) return false;
    const suyo = await this.sesion.rect(texto).catch(() => null);
    const equis = 'type == "XCUIElementTypeButton" AND (label IN {"Cerrar", "cerrar", "Close", "close"} OR name CONTAINS[c] "close")';
    for (const una of await this.sesion.todos('-ios predicate string', equis)) {
      const r = await this.sesion.rect(una);
      // La suya está a la derecha de su título, a la misma altura: las hojas de Carta también tienen «Cerrar».
      if (!suyo || r.x < suyo.x || Math.abs(r.y + r.height / 2 - suyo.y) > 70) continue;
      await this.sesion.tocarEn(r.x + r.width / 2, r.y + r.height / 2);
      await esperar(600);
      return true;
    }
    return false;
  }

  // ── El ícono en la pantalla de inicio ──────────────────────────────────────────────────────────────────────────

  /** Pone la página de Safari en la pantalla de inicio: «…» → Compartir → Agregar a Inicio → Agregar. `ver` guarda lo que se ve. */
  async ponerEnInicio(ver = async () => undefined) {
    const dice = (...textos) => `label IN {${textos.map(comillas).join(', ')}}`;
    const compartir = `(name == "ShareButton" OR ${dice('Compartir', 'Share')}) AND visible == 1`;
    if (!(await this.hay(`type == "XCUIElementTypeButton" AND ${compartir}`))) {
      const menu = () => this.tocarBarra(`type == "XCUIElementTypeButton" AND (name IN {"MoreMenuButton", "PageMenuButton", "OverflowMenuButton"} OR ${dice('Más', 'More', 'Menú de página')})`, { que: 'el botón «…» de Safari' });
      await menu();
      await esperar(1200);
      // En una Mac cargada, un toque en la barra de Safari justo al cerrar su consejo se pierde: si el menú no salió, otra vez.
      if (!(await esperarA(() => this.hay(`type == "XCUIElementTypeButton" AND ${compartir}`), { plazo: 6000, paso: 500 }))) {
        await ver('menu-que-no-salio');
        decir('  ▪ el botón «…» de Safari no abrió su menú: se toca otra vez');
        await menu();
        await esperar(1200);
      }
      await ver('menu-de-safari');
    }
    await this.tocarBarra(compartir, { que: '«Compartir»' });
    await esperar(2000);
    await ver('compartir');
    const agregar = `${dice('Agregar a Inicio', 'Agregar a la pantalla de inicio', 'Agregar a pantalla de inicio', 'Add to Home Screen')} AND visible == 1`;
    const { width, height } = await this.ventana();
    for (let vez = 0; vez < 6 && !(await this.hay(agregar)); vez += 1) {
      await this.sesion.arrastrar(width / 2, height * 0.85, height * 0.35);
      await esperar(1000);
    }
    await ver('compartir-abajo');
    const boton = `type == "XCUIElementTypeButton" AND ${dice('Agregar', 'Add')}`;
    await this.tocarEnHoja(`type == "XCUIElementTypeCell" AND ${agregar}`, () => this.hay(boton), { que: '«Agregar a Inicio»' });
    await esperar(1500);
    await ver('agregar');
    await this.tocarEnHoja(boton, async () => !(await this.hay(boton)), { que: '«Agregar»' });
    await esperar(2000);
  }
  /**
   * Lo que iOS guardó de cada acceso de la pantalla de inicio (su `Info.plist`): con qué nombre, qué dirección abre y si
   * abre sin la barra de Safari. El nombre y la dirección salen del manifiesto que Safari leyó, no de lo que la página dice.
   */
  accesos() {
    const carpeta = join(homedir(), 'Library/Developer/CoreSimulator/Devices', process.env.UDID ?? '', 'data/Library/WebClips');
    if (!existsSync(carpeta)) return [];
    return readdirSync(carpeta)
      .filter((d) => d.endsWith('.webclip'))
      .map((id) => {
        const texto = execFileSync('plutil', ['-p', join(carpeta, id, 'Info.plist')], { encoding: 'utf8' });
        const de = (clave) => new RegExp(`"${clave}" => (?:"([^"]*)"|(\\S+))`).exec(texto)?.slice(1).find(Boolean) ?? 'no está';
        return { id, nombre: de('Title'), ruta: de('URL').replace(/^https:\/\/[^/]+/, ''), sinBarra: ['1', 'true'].includes(de('FullScreen')) };
      });
  }
  /** Pone la página en la pantalla de inicio y devuelve el acceso nuevo (`null` si no apareció). */
  async ponerEnInicioYLeer(ver) {
    const antes = new Set(this.accesos().map((a) => a.id));
    await this.ponerEnInicio(ver);
    let nuevo = null;
    await esperarA(async () => Boolean((nuevo = this.accesos().find((a) => !antes.has(a.id)) ?? null)), { plazo: 20_000 });
    return nuevo;
  }
  /** Vuelve a Safari, donde estaba: desde iOS 26, al tocar «Agregar» el iPhone se va solo a la pantalla de inicio. */
  async volverASafari() {
    await this.sesion.movil('activateApp', { bundleId: 'com.apple.mobilesafari' });
    await esperar(1500);
  }
  /**
   * Va a la pantalla de inicio y toca ese ícono. Contesta si se abrió: con el ícono todavía a la vista, el toque no hizo nada
   * (pasó en la Biblioteca de apps) y se intenta una vez más desde el principio (T-4.139).
   */
  async abrirIcono(nombre, ver = async () => undefined) {
    const icono = `type == "XCUIElementTypeIcon" AND label == ${comillas(nombre)}`;
    for (let intento = 1; intento <= 2; intento += 1) {
      await this.sesion.movil('pressButton', { name: 'home' });
      await esperar(1500);
      await this.sesion.movil('activateApp', { bundleId: 'com.apple.springboard' });
      for (let vez = 0; vez < 3 && !(await this.hay(`${icono} AND visible == 1`)); vez += 1) {
        await this.sesion.movil('swipe', { direction: 'left' });
        await esperar(1000);
      }
      await ver('inicio');
      await this.tocarBarra(icono, { que: `el ícono «${nombre}»` });
      await esperar(2500);
      if (await esperarA(async () => !(await this.hay(`${icono} AND visible == 1`)), { plazo: 6000, paso: 500 })) return true;
      decir(`  ▪ el ícono «${nombre}» no se abrió${intento === 1 ? ': se intenta otra vez' : ''}`);
    }
    return false;
  }

  /** Abre una dirección como quien toca un enlace fuera de Safari (el QR de la mesa). */
  abrir(url) {
    return this.sesion.movil('deepLink', { url, bundleId: 'com.apple.mobilesafari' });
  }
}
