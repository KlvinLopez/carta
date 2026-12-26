/**
 * Cuándo dijo algo la pantalla (T-4.100): un observador dentro de la página que sólo mira y anota la hora de cada cambio.
 * Preguntar desde fuera cada tanto mediría lo que tarda la pregunta, no lo que tarda la pantalla.
 */
import { esperar } from './webdriver.mjs';

const instalar = () => {
  const ahora = Date.now();
  if (window.__vigia) return ahora;
  const v = (window.__vigia = { cambios: [], ultimo: null });
  const leer = () => {
    const texto = `${document.body.innerText}|${[...document.querySelectorAll('[aria-label]')].map((e) => e.getAttribute('aria-label')).join('|')}`;
    if (texto !== v.ultimo) v.cambios.push([Date.now(), document.visibilityState, (v.ultimo = texto)]);
  };
  new MutationObserver(leer).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true });
  document.addEventListener('visibilitychange', () => {
    v.ultimo = null;
    leer();
  });
  leer();
  return ahora;
};
/** Desde cuándo, a partir de `desde` (hora del teléfono) y con la página a la vista, se lee algo que case con `patron`. */
const desdeCuando = (patron, desde) => {
  const casa = new RegExp(patron);
  if (!window.__vigia) return -1; // la página volvió a cargarse y el observador se fue con ella
  const { cambios } = window.__vigia;
  for (let i = 0; i < cambios.length; i += 1) {
    const [t, visible, texto] = cambios[i];
    const hasta = cambios[i + 1]?.[0] ?? Infinity;
    if (hasta >= desde && visible === 'visible' && casa.test(texto)) return Math.max(t, desde);
  }
  return null;
};

export class Vigia {
  constructor(telefono) {
    this.telefono = telefono;
    this.desfase = 0;
  }
  /** Se instala en la página de ahora. El reloj del teléfono puede no ser el de la máquina: se mide el desfase. */
  async mirar() {
    let mejor = Infinity;
    for (let i = 0; i < 4; i += 1) {
      const antes = Date.now();
      const alla = await this.telefono.mirar(instalar);
      const ida = Date.now() - antes;
      if (ida < mejor) [mejor, this.desfase] = [ida, alla - (antes + ida / 2)];
    }
    this.duda = Math.round(mejor / 2);
    return this;
  }
  /** Milisegundos desde `desde` (hora de la máquina) hasta que la pantalla lo dijo, o `null` si no lo dijo a tiempo. */
  async tardo(patron, desde, { plazo = 15_000 } = {}) {
    const limite = Date.now() + plazo;
    for (;;) {
      const t = await this.telefono.mirar(desdeCuando, patron, desde + this.desfase).catch(() => null);
      if (t === -1) {
        // Se vuelve a poner. Lo que mida desde ahora es «a más tardar»: cuenta también lo que tardó en notarse.
        this.recargas = (this.recargas ?? 0) + 1;
        await this.mirar().catch(() => undefined);
        continue;
      }
      if (t !== null) return Math.max(0, Math.round(t - this.desfase - desde));
      if (Date.now() > limite) return null;
      await esperar(300);
    }
  }
}
