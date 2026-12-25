import { FuenteSimulada } from './lineaSimulada';
import { PUERTA_VERSION_MS } from './workerAtrasado';

/** Entre dos repartos de avisos de un restaurante (`INTERVALO_LECTURA_RESTAURANTE_S`, `app/services/avisos.py`). */
const INTERVALO_REPARTO_MS = 500;
const LATIDO_MS = 25_000;

/** Un generador con semilla (mulberry32): la corrida que falle se puede repetir. */
export function conSemilla(semilla: number): () => number {
  let a = semilla >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Contestada {
  version: number;
  etag: string;
}

type Peticion = 'lectura' | 'linea' | 'accion';

interface Copia {
  version: number;
  empezo: number;
}

/**
 * El servidor de la entrega con **dos workers** y todo lo que tarda (T-4.87): la base va por una `version` que sube con
 * cada cambio; cada worker guarda una copia, se entera de los cambios con su propio retraso (uno de los dos, el
 * `atrasado`, unos `atrasoMs` tarde) y reparte `cambio` a sus líneas; cada petición le toca a cualquiera de los dos y
 * tarda en ir y en volver. Sirve para probar el teléfono con órdenes de llegada que nadie escribiría a mano. `fijo`
 * quita el azar del reparto a lo que nombra: a cuál le tocan las lecturas, la línea o las acciones.
 */
export function crearDosWorkers({ azar, atrasoMs, fijo = {} }: { azar: () => number; atrasoMs: number; fijo?: Partial<Record<Peticion, 'atrasado' | 'alDia'>> }) {
  const entre = (a: number, b: number) => a + azar() * (b - a);
  const esperar = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  const etagDe = (version: number) => `"v${version}"`;
  let version = 1;
  let peticiones = 0;
  let deLaBase = 0;
  let avisoViejo = false;

  const atrasado = azar() < 0.5 ? 0 : 1;
  const workers = [0, 1].map((i) => ({
    copia: null as Copia | null,
    generacion: 0,
    enterarse: 0,
    repartoEn: Number.NEGATIVE_INFINITY,
    reparto: undefined as ReturnType<typeof setTimeout> | undefined,
    lineas: new Set<Linea>(),
    retraso: () => (i === atrasado ? entre(0.8, 1) * atrasoMs : entre(0, 15)),
  }));
  type Worker = (typeof workers)[number];
  interface Linea {
    fuente: FuenteSimulada;
    /** Los mensajes de una línea llegan en orden. */
    llega: number;
    latido?: ReturnType<typeof setTimeout>;
  }

  async function foto(w: Worker, esperada: string | null): Promise<Copia> {
    const c = w.copia;
    if (c && (esperada === null || esperada === etagDe(c.version) || Date.now() - c.empezo < PUERTA_VERSION_MS)) return c;
    const generacion = w.generacion;
    const leida = { version, empezo: Date.now() };
    deLaBase += 1;
    await esperar(entre(2, 15));
    if (w.generacion === generacion && (!w.copia || w.copia.empezo < leida.empezo)) w.copia = leida;
    return leida;
  }

  function mandar(w: Worker, l: Linea, mensaje: () => void) {
    l.llega = Math.max(l.llega, Date.now() + entre(1, 40));
    setTimeout(() => {
      if (!l.fuente.cerrada) mensaje();
      else w.lineas.delete(l);
    }, l.llega - Date.now());
    clearTimeout(l.latido);
    l.latido = setTimeout(async () => {
      if (l.fuente.cerrada) return void w.lineas.delete(l);
      const c = await foto(w, null);
      mandar(w, l, () => l.fuente.emitir({ evento: 'latido', etag: etagDe(c.version) }));
    }, LATIDO_MS);
  }

  function enterarse(w: Worker) {
    w.copia = null;
    w.generacion += 1;
    if (w.reparto !== undefined) return;
    w.reparto = setTimeout(
      async () => {
        w.reparto = undefined;
        w.repartoEn = Date.now();
        const c = await foto(w, null);
        for (const l of w.lineas) mandar(w, l, () => l.fuente.emitir({ evento: 'cambio', etag: etagDe(c.version) }));
      },
      Math.max(0, w.repartoEn + INTERVALO_REPARTO_MS - Date.now()),
    );
  }

  /** Algo cambió en la base; `quien`, el worker que atendió la escritura, olvida su copia al confirmar. */
  function escribir(quien?: Worker) {
    version += 1;
    if (quien) {
      quien.copia = null;
      quien.generacion += 1;
    }
    for (const w of workers) {
      w.enterarse = Math.max(w.enterarse, Date.now() + w.retraso());
      setTimeout(() => enterarse(w), w.enterarse - Date.now());
    }
  }

  const alguno = (que: Peticion) => {
    const cual = fijo[que];
    if (cual) return workers[cual === 'atrasado' ? atrasado : 1 - atrasado]!;
    return workers[azar() < 0.5 ? 0 : 1]!;
  };
  const deIda = () => entre(1, azar() < 0.1 ? 400 : 60);

  return {
    version: () => version,
    etag: () => etagDe(version),
    /** La última respuesta traía justo la versión que se pidió, y ésa ya era vieja: la anunció la línea del atrasado. */
    avisoViejo: () => avisoViejo,
    cuentas: () => ({ peticiones, deLaBase }),
    escribir: () => escribir(),
    /** Una acción de esta pantalla: la atiende cualquier worker. */
    async actuar() {
      await esperar(deIda());
      escribir(alguno('accion'));
      await esperar(deIda());
    },
    /** Una lectura (`mesas`, `comandas` o el estado de la mesa): de qué versión es la copia que contestó. */
    async leer(signal: AbortSignal | undefined, esperada: string | null | undefined): Promise<Contestada> {
      peticiones += 1;
      const ida = esperar(deIda());
      const abortada = new Promise<never>((_, rechazar) => signal?.addEventListener('abort', () => rechazar(new DOMException('abortada', 'AbortError'))));
      const contestar = async () => {
        await ida;
        const c = await foto(alguno('lectura'), esperada ?? null);
        await esperar(deIda());
        avisoViejo = c.version < version && esperada === etagDe(c.version);
        return { version: c.version, etag: etagDe(c.version) };
      };
      return Promise.race([contestar(), abortada]);
    },
    abrirLinea(ruta: string): FuenteSimulada {
      const w = alguno('linea');
      const l: Linea = { fuente: new FuenteSimulada(ruta), llega: 0 };
      setTimeout(async () => {
        if (l.fuente.cerrada) return;
        l.fuente.conectar();
        w.lineas.add(l); // se suscribe y **después** dice por qué versión va
        const c = await foto(w, null);
        mandar(w, l, () => l.fuente.emitir({ evento: 'hola', etag: etagDe(c.version), ventana_reconexion_s: 5 }));
      }, deIda());
      return l.fuente;
    },
    /** El borde corta las líneas abiertas. */
    cortar() {
      for (const w of workers) for (const l of w.lineas) l.fuente.rechazar();
    },
  };
}
