// La pantalla de un robot: emula `frontend/src/compartido/eventos/canal.ts` (T-3.21) con la misma
// regla para cada caso, para que la carga y las ráfagas por IP sean las del teléfono real.
//
// - `hola`, `cambio` y el latido con versión piden la lectura sólo si la versión no es la suya, y la
//   lectura dice cuál espera (`X-Carta-Version`, T-4.87); si lo que queda no es lo último que dijo la
//   línea viva, repite una vez por versión entre 300 y 450 ms después, y un `cambio` más nuevo
//   sustituye a esa repetición. Un robot no se oculta ni pierde la red: no lee «al volver».
// - Cierre programado del servidor (la línea vivió ≥ 7 min 55 s): el navegador reconecta solo a los
//   `retry` (3 s), sin leer.
// - Corte de una línea sana (> 30 s): espera al azar dentro de la ventana del `hola` (corte masivo),
//   lee y reabre. Otro corte: lee y reabre con retroceso de 1 s, 2 s. Tres fallos: modo degradado
//   (sondeo con el intervalo de la pantalla) y la línea cada 60 s.
// - `fin`: con `reemplazada`, lee y queda degradado; con otro motivo, se detiene.
// - Con `sinLinea` (escenario «modo degradado»), sólo sondea.
import { espera } from "./red.mjs";

export const REPETIR_LECTURA_MS = 300;
export const REPETIR_LECTURA_AZAR_MS = 150;
export const LINEA_SANA_MS = 30_000;
export const VIDA_MINIMA_LINEA_MS = 8 * 60_000 - 5_000;
export const PLAZO_HOLA_MS = 15_000;
export const VENTANA_MINIMA_MS = 5_000;
export const FALLOS_ANTES_DE_DEGRADAR = 3;
export const REINTENTO_DEGRADADO_MS = 60_000;
export const RETRY_NATIVO_MS = 3000;

const sinW = (e) => (e ? e.replace(/^W\//, "") : e);
export const mismaVersion = (a, b) => a !== null && b !== null && sinW(a) === sinW(b);

export class Canal {
  /**
   * @param {object} op
   * @param {import('./red.mjs').Red} op.red
   * @param {object} op.robot  robot con `ip` y `cookies`
   * @param {string} op.ruta   ruta de la línea
   * @param {(etag: string|null, esperada: string|null) => Promise<{tipo: 'ok'|'fallo'|'detenida', etag?: string|null}>} op.leer
   *        `etag: null` en la respuesta: leyó, pero no puede decir de qué versión es (mesas y comandas distintas)
   * @param {() => number|null} op.intervaloDegradado  ms del sondeo degradado
   * @param {(motivo: string) => void} [op.alFin]
   * @param {object} [op.med]  `Medidas` (cuenta líneas, aperturas, cortes)
   */
  constructor(op) {
    Object.assign(this, op);
    this.etag = null;
    this.fuente = null;
    this.holaEn = null;
    this.ventanaMs = VENTANA_MINIMA_MS;
    this.fallosLinea = 0;
    this.degradado = false;
    this.parado = false;
    this.leyendo = null;
    this.otraLectura = null;
    this.timers = new Set();
    this.latidoConVersion = false;
    this.ultimaAnunciada = null; // de la línea viva
    this.yaRepetida = null;
  }

  iniciar({ sinLinea = false } = {}) {
    this.sinLinea = sinLinea;
    if (sinLinea) {
      this.degradado = true;
      this.pedirLectura(null).then(() => this.programarSondeo());
      return;
    }
    this.abrirLinea();
  }

  detener() {
    this.parado = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.cerrarLinea();
  }

  temporizador(ms, fn) {
    const t = setTimeout(() => {
      this.timers.delete(t);
      if (!this.parado) fn();
    }, ms);
    this.timers.add(t);
    return t;
  }

  cancelar(t) {
    if (t) {
      clearTimeout(t);
      this.timers.delete(t);
    }
  }

  // ---- Lecturas -----------------------------------------------------------

  async pedirLectura(anunciado) {
    if (this.parado) return null;
    if (this.leyendo) {
      // Una en vuelo: la siguiente se encadena (con la última versión anunciada).
      this.otraLectura ??= { anunciado: null };
      if (anunciado !== null) {
        this.cancelar(this.tRepetir);
        this.otraLectura = { anunciado };
      }
      return this.leyendo;
    }
    if (anunciado !== null) this.cancelar(this.tRepetir);
    this.leyendo = (async () => {
      let r;
      try {
        r = await this.leer(this.etag, anunciado);
      } catch {
        r = { tipo: "fallo" };
      }
      this.leyendo = null;
      if (this.parado) return r;
      if (r.tipo === "detenida") {
        this.detener();
        this.alFin?.("detenida");
        return r;
      }
      if (r.tipo === "ok") {
        this.etag = r.etag === undefined ? this.etag : r.etag;
        const vigente = this.ultimaAnunciada ?? anunciado;
        if (vigente !== null && vigente !== this.yaRepetida && !mismaVersion(this.etag, vigente)) {
          this.cancelar(this.tRepetir);
          const ms = REPETIR_LECTURA_MS + Math.floor(Math.random() * REPETIR_LECTURA_AZAR_MS);
          this.tRepetir = this.temporizador(ms, () => {
            this.med?.contar("repeticion");
            if (mismaVersion(this.etag, vigente)) return;
            this.yaRepetida = vigente;
            this.pedirLectura(vigente);
          });
        }
      }
      if (this.otraLectura) {
        const s = this.otraLectura;
        this.otraLectura = null;
        this.pedirLectura(s.anunciado);
      }
      return r;
    })();
    return this.leyendo;
  }

  anunciar(etag) {
    if (!etag) return;
    this.ultimaAnunciada = etag;
    if (!mismaVersion(etag, this.etag)) this.pedirLectura(etag);
    else this.alAnuncioIgual?.();
  }

  // ---- La línea -------------------------------------------------------------

  cerrarLinea() {
    this.ultimaAnunciada = null;
    if (this.fuente) {
      const f = this.fuente;
      this.fuente = null;
      f.cerrar();
    }
    this.cancelar(this.tPlazo);
  }

  abrirLinea() {
    if (this.parado || this.fuente) return;
    this.holaEn = null;
    let fuente;
    this.med?.contar("linea_abierta");
    fuente = this.red.linea(this.robot, this.ruta, {
      alMensaje: (evento, datos) => {
        if (this.fuente !== fuente || this.parado) return;
        if (evento === "hola") this.alHola(datos);
        else if (evento === "cambio") {
          this.cancelar(this.tRepetir);
          this.yaRepetida = null;
          this.anunciar(datos?.etag ?? null);
        }
        else if (evento === "latido") {
          this.latidoConVersion = Boolean(datos?.etag);
          if (datos?.etag) this.anunciar(datos.etag);
          this.med?.contar("latido");
        } else if (evento === "fin") this.alFinDeLinea(datos?.motivo ?? "desconocido");
      },
      alCerrar: (motivo) => {
        if (this.fuente !== fuente || this.parado) return;
        this.fuente = null;
        this.ultimaAnunciada = null;
        this.cancelar(this.tPlazo);
        this.alCerrarLinea(motivo);
      },
    });
    this.fuente = fuente;
    this.cancelar(this.tPlazo);
    this.tPlazo = this.temporizador(PLAZO_HOLA_MS, () => {
      if (this.fuente === fuente && this.holaEn === null) {
        this.cerrarLinea();
        this.alFallarLinea(false);
      }
    });
  }

  alHola(m) {
    this.cancelar(this.tPlazo);
    this.holaEn = performance.now();
    this.yaRepetida = null;
    this.med?.contar("hola");
    this.med?.alHola?.(this);
    this.ventanaMs = Math.max(VENTANA_MINIMA_MS, (m?.ventana_reconexion_s ?? 5) * 1000);
    if (this.degradado) {
      this.degradado = false;
      this.cancelar(this.tSondeo);
      this.cancelar(this.tLinea);
    }
    this.anunciar(m?.etag ?? null);
  }

  alFinDeLinea(motivo) {
    this.med?.contar(`fin_${motivo}`);
    this.cerrarLinea();
    if (motivo === "reemplazada") {
      this.pedirLectura(null);
      this.entrarDegradado();
      return;
    }
    this.detener();
    this.alFin?.(motivo);
  }

  alCerrarLinea(motivo) {
    const vivio = this.holaEn === null ? 0 : performance.now() - this.holaEn;
    if (motivo === "fin_servidor" && this.holaEn !== null && vivio >= VIDA_MINIMA_LINEA_MS) {
      // Cierre programado: el navegador reconecta solo tras `retry`, sin leer.
      this.med?.contar("cierre_programado");
      this.tLinea = this.temporizador(RETRY_NATIVO_MS, () => this.abrirLinea());
      return;
    }
    this.med?.contar(`corte_${motivo.startsWith("http_") ? motivo : "red"}`);
    this.alFallarLinea(this.holaEn !== null && vivio > LINEA_SANA_MS);
  }

  alFallarLinea(sana) {
    this.fallosLinea = sana ? 0 : this.fallosLinea + 1;
    if (this.parado) return;
    if (this.degradado) {
      this.programarReintentoLinea();
      return;
    }
    if (sana) {
      this.med?.contar("corte_masivo");
      this.tLinea = this.temporizador(Math.floor(Math.random() * this.ventanaMs), () => this.recrearTrasLeer());
      return;
    }
    this.recrearTrasLeer();
  }

  async recrearTrasLeer() {
    const r = await this.pedirLectura(null);
    if (this.parado || this.fuente) return;
    if (r?.tipo === "ok") {
      if (this.fallosLinea >= FALLOS_ANTES_DE_DEGRADAR) {
        this.entrarDegradado();
        return;
      }
      const ms = this.fallosLinea === 0 ? 0 : 1000 * 2 ** (this.fallosLinea - 1);
      this.tLinea = this.temporizador(ms, () => this.abrirLinea());
    } else if (r?.tipo === "fallo") {
      this.entrarDegradado();
    }
  }

  // ---- Modo degradado -------------------------------------------------------

  entrarDegradado() {
    if (!this.degradado) this.med?.contar("degradado");
    this.degradado = true;
    this.cerrarLinea();
    this.programarSondeo();
    this.programarReintentoLinea();
  }

  programarSondeo() {
    this.cancelar(this.tSondeo);
    if (this.parado || !this.degradado) return;
    const ms = this.intervaloDegradado();
    if (ms === null) return;
    this.tSondeo = this.temporizador(ms, async () => {
      await this.pedirLectura(null);
      if (this.degradado) this.programarSondeo();
    });
  }

  programarReintentoLinea() {
    if (this.sinLinea) return;
    this.cancelar(this.tLinea);
    this.tLinea = this.temporizador(REINTENTO_DEGRADADO_MS, () => this.abrirLinea());
  }
}

export { espera };
