/**
 * Un teléfono de mentira para ensayar un guion aquí, sin emulador (T-4.100): el Chromium de Playwright con la misma
 * interfaz que el Android. Encuentra en segundos los errores **del guion** (un botón que ya no se llama así, un paso
 * fuera de orden) antes de gastar diez minutos de una máquina. **No prueba nada de un teléfono:** no hay teclado,
 * bloqueo, avisos, cámara ni Safari.
 *
 *     ENSAYO=1 node pruebas/telefonos/nota.mjs
 *
 * En la prueba del iPhone hace de aparato del mesero, con el Chrome de la Mac: dos iPhones a la vez no caben ahí.
 */
import { createRequire } from 'node:module';
import { join } from 'node:path';

import { Android } from './android.mjs';

export class Ensayo extends Android {
  static async abrir({ opciones = [], nombre = 'ensayo', channel } = {}) {
    const { chromium } = createRequire(import.meta.url)('playwright');
    const uno = new Ensayo('ninguna', nombre, 0);
    // Sin las variables del proxy: en la nube, el navegador iría por él aunque se le diga que no.
    const env = Object.fromEntries(Object.entries(process.env).filter(([n]) => !/proxy/i.test(n)));
    uno.navegador = await chromium.launch({ env, channel, args: ['--no-proxy-server', ...opciones] });
    const contexto = await uno.navegador.newContext({ viewport: { width: 412, height: 800 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, locale: 'es-MX', timezoneId: 'America/Mexico_City', permissions: ['clipboard-read', 'clipboard-write'] });
    uno.pagina = await contexto.newPage();
    return uno;
  }
  abrir(url) {
    return this.pagina.goto(url, { waitUntil: 'commit' });
  }
  mirar(funcion, ...args) {
    return this.pagina.evaluate(`(${funcion})(...${JSON.stringify(args)})`);
  }
  async tocarEn(x, y) {
    await this.pagina.touchscreen.tap(x / 2, y / 2);
  }
  /** Lo único que `tocar` le pide a `adb` es deslizar. */
  async orden(texto) {
    const [, , , y1, , y2] = texto.split(' ');
    if (!texto.startsWith('input swipe')) throw new Error(`El ensayo no sabe hacer «${texto}».`);
    await this.pagina.mouse.move(206, Number(y1) / 2);
    await this.pagina.mouse.wheel(0, (Number(y1) - Number(y2)) / 2);
  }
  /** Para `hoja.mjs`, que es del iPhone: un dedo de verdad de Chromium, que sí empieza donde se le dice. */
  async deslizar(desde, hasta, ms = 0) {
    const cdp = await this.pagina.context().newCDPSession(this.pagina);
    const mandar = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: 206, y }] });
    await mandar('touchStart', desde);
    const pasos = ms ? 60 : 12;
    for (let i = 1; i <= pasos; i += 1) {
      await mandar('touchMove', desde + ((hasta - desde) * i) / pasos);
      if (ms) await new Promise((listo) => setTimeout(listo, ms / pasos));
    }
    await mandar('touchEnd');
    await cdp.detach();
  }
  async aPantalla() {
    return (y) => Math.round(y);
  }
  tocarBarra(que) {
    return this.tocar({ boton: /label == "([^"]+)"/.exec(que)[1] });
  }
  async inicioDeLaPagina() {
    return { x: 0, y: 0 };
  }
  tecladoALaVista() {
    return this.mirar(() => /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName ?? ''));
  }
  async teclear(texto) {
    if (!(await this.tecladoALaVista())) throw new Error('No hay ningún campo con el cursor: nadie podría escribir.');
    await this.pagina.keyboard.type(texto, { delay: 20 });
  }
  escribirDeGolpe(_que, texto) {
    return this.teclear(texto);
  }
  cerrarTeclado() {
    return this.mirar(() => document.activeElement?.blur());
  }
  aprenderElCampo(campo, _letras, boton) {
    return { campo, boton };
  }
  async deCorrido({ campo, boton }, pasos) {
    for (const p of pasos) {
      if (p === 'campo') await this.tocar(campo);
      else if (p === 'boton') await this.tocar(boton);
      else if (p === 'guardar') await this.cerrarTeclado();
      else await this.pagina.keyboard.press(p === 'borrar' ? 'Backspace' : p);
    }
  }
  async captura(carpeta, nombre) {
    const path = join(carpeta, `${nombre}.png`);
    await this.pagina.screenshot({ path });
    return path;
  }
  loQueTapa() {
    return { teclado: null };
  }
  atras() {
    return this.pagina.goBack();
  }
  async bloquear() {}
  async desbloquear() {}
  async medidas() {
    return { ancho: 824, alto: 1600 };
  }
  cerrar() {
    return this.navegador.close();
  }
}
