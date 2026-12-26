/** Un iPhone simulado, manejado como lo haría una persona: tocar lo que se ve y escribir con el teclado en pantalla (T-4.100). */
import { esperar, Sesion } from './webdriver.mjs';

const comillas = (texto) => `"${String(texto).replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
/** Un control por lo que dice en voz alta: el árbol de accesibilidad, que es lo que lee VoiceOver. */
export const boton = (texto) => `type == "XCUIElementTypeButton" AND label == ${comillas(texto)}`;
export const botonQueEmpieza = (texto) => `type == "XCUIElementTypeButton" AND label BEGINSWITH ${comillas(texto)}`;
export const textoQueDice = (texto) => `label CONTAINS ${comillas(texto)}`;
const TECLADO = 'type == "XCUIElementTypeKeyboard"';

export class Iphone {
  static async abrir({ udid, nombre = 'iphone', wda, appium = 'http://127.0.0.1:4723', idioma = {}, extra = {} }) {
    const sesion = await Sesion.abrir(appium, {
      platformName: 'iOS',
      browserName: 'Safari',
      'appium:automationName': 'XCUITest',
      'appium:udid': udid,
      'appium:noReset': true,
      // Sin teclado físico: en un simulador, con él conectado no sale el de la pantalla.
      'appium:connectHardwareKeyboard': false,
      'appium:forceSimulatorSoftwareKeyboardPresence': true,
      'appium:webviewConnectTimeout': 30_000,
      'appium:newCommandTimeout': 600,
      'appium:simulatorStartupTimeout': 300_000,
      'appium:wdaLaunchTimeout': 240_000,
      ...(wda ? { 'appium:usePreinstalledWDA': true, 'appium:prebuiltWDAPath': wda } : {}),
      ...idioma,
      ...extra,
    });
    return new Iphone(sesion, udid, nombre);
  }

  constructor(sesion, udid, nombre) {
    Object.assign(this, { sesion, udid, nombre });
  }

  buscar(predicado, opciones) {
    return this.sesion.hallar('-ios predicate string', predicado, opciones);
  }
  async hay(predicado) {
    return (await this.sesion.todos('-ios predicate string', predicado)).length > 0;
  }
  ventana() {
    return this.sesion.enNativo(() => this.sesion.orden('GET', '/window/rect'));
  }

  /** Dónde empieza el teclado, o `null` si no está en la pantalla. */
  async alturaDelTeclado() {
    const [teclado] = await this.sesion.todos('-ios predicate string', TECLADO);
    return teclado ? (await this.sesion.rect(teclado)).y : null;
  }

  /**
   * Toca el centro de un control. Si queda debajo del teclado o fuera de la pantalla, desliza como lo haría una persona,
   * dentro de lo que se ve, hasta tenerlo a la vista. Devuelve cuántas veces hubo que deslizar.
   */
  async tocar(predicado, opciones) {
    const { height: alto, width: ancho } = await this.ventana();
    for (let deslices = 0; ; deslices += 1) {
      const elemento = await this.buscar(predicado, opciones);
      const r = await this.sesion.rect(elemento);
      const y = r.y + r.height / 2;
      const techo = 70;
      const piso = (await this.alturaDelTeclado()) ?? alto - 90; // la barra de Safari flota sobre la página
      if (y > techo && y < piso - 4) {
        await this.sesion.tocarEn(r.x + r.width / 2, y);
        return deslices;
      }
      if (deslices === 8) throw new Error(`No se pudo traer a la vista: ${opciones?.que ?? predicado} (y=${Math.round(y)}, visible de ${techo} a ${Math.round(piso)}).`);
      const paso = Math.min(Math.abs(y - (techo + piso) / 2), (piso - techo) * 0.6);
      const [desde, hasta] = y >= piso - 4 ? [piso - 30, piso - 30 - paso] : [techo + 30, techo + 30 + paso];
      await this.sesion.arrastrar(ancho / 2, desde, hasta);
      await esperar(500);
    }
  }

  /** Escribe tocando tecla por tecla el teclado que está en la pantalla. Si no hay teclado, falla: nadie podría escribir. */
  async teclear(texto) {
    await this.sesion.hallar('-ios predicate string', TECLADO, { plazo: 8_000, que: 'el teclado en pantalla' });
    for (const letra of texto) {
      const etiquetas = letra === ' ' ? ['space', 'espacio'] : [letra, letra.toUpperCase()];
      const tecla = etiquetas.map((e) => `name == ${comillas(e)}`).join(' OR ');
      const elemento = await this.buscar(`type == "XCUIElementTypeKey" AND (${tecla})`, { plazo: 6_000, que: `la tecla «${letra}»` });
      const r = await this.sesion.rect(elemento);
      await this.sesion.tocarEn(r.x + r.width / 2, r.y + r.height / 2, 40);
    }
  }

  /** Abre una dirección como quien toca un enlace fuera de Safari (el QR de la mesa). */
  abrir(url) {
    return this.sesion.movil('deepLink', { url, bundleId: 'com.apple.mobilesafari' });
  }
}
