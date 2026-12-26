/**
 * Un `visualViewport` de mentira para las pruebas (jsdom no tiene teclado ni mide): `teclado(alto)` es lo que se ve con él
 * abierto y `sinTeclado()` lo quita. La página mide `ALTO_DE_LA_PAGINA`. Sólo lo importan las pruebas.
 */
import { act } from '@testing-library/react';
import { vi } from 'vitest';

export const ALTO_DE_LA_PAGINA = 800;

export class VistaDePrueba extends EventTarget {
  height = ALTO_DE_LA_PAGINA;
  offsetTop = 0;
  scale = 1;
  /** Los oyentes vivos, por evento. */
  readonly oyentes: [string, EventListenerOrEventListenerObject][] = [];

  override addEventListener(tipo: string, oyente: EventListenerOrEventListenerObject) {
    this.oyentes.push([tipo, oyente]);
    super.addEventListener(tipo, oyente);
  }

  override removeEventListener(tipo: string, oyente: EventListenerOrEventListenerObject) {
    const i = this.oyentes.findIndex(([t, o]) => t === tipo && o === oyente);
    if (i >= 0) this.oyentes.splice(i, 1);
    super.removeEventListener(tipo, oyente);
  }

  cambiar(medidas: Partial<Pick<VistaDePrueba, 'height' | 'offsetTop' | 'scale'>>, evento: 'resize' | 'scroll' = 'resize') {
    Object.assign(this, medidas);
    act(() => void this.dispatchEvent(new Event(evento)));
  }

  teclado(alto: number, offsetTop = 0) {
    this.cambiar({ height: alto, offsetTop });
  }

  sinTeclado() {
    this.cambiar({ height: ALTO_DE_LA_PAGINA, offsetTop: 0 });
  }
}

/** La deja puesta en `window`, con la página midiendo `ALTO_DE_LA_PAGINA`. Se deshace con `quitarVista()`. */
export function ponerVista(): VistaDePrueba {
  const vista = new VistaDePrueba();
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: vista });
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(ALTO_DE_LA_PAGINA);
  return vista;
}

export function quitarVista() {
  Reflect.deleteProperty(window, 'visualViewport');
  vi.restoreAllMocks();
}

/** Las medidas de un elemento, que jsdom deja en cero. */
export function medir(elemento: Element, arriba: number, alto: number) {
  elemento.getBoundingClientRect = () => ({ top: arriba, bottom: arriba + alto, height: alto, left: 0, right: 0, width: 0, x: 0, y: arriba, toJSON: () => ({}) });
}
