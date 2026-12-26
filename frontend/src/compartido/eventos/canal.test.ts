import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { validador } from '../../admin/gestion/utilesContrato';
import { crearServidorDeLineas, LATIDO_MS, type OpcionesLineas } from '../../mocks/lineaSimulada';
import contrato from '../../mocks/openapi.json';
import { iniciarCanal, leerMensaje, mismaVersion, PLAZO_SILENCIO_MS, type Canal, type Lectura, type MensajeLinea, type MotivoFin } from './canal';

const RUTA = '/api/v1/p/sesion/eventos';
const avanzar = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const MIN = 60_000;

function ocultar(oculto: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => oculto });
  document.dispatchEvent(new Event('visibilitychange'));
}

interface OpcionesBanco extends OpcionesLineas {
  intervalo?: number | null;
  azar?: number;
  /** El borde debilita el ETag de la lectura (`W/"v1"`), como Cloudflare al comprimir. */
  etagDebil?: boolean;
}

/** Un canal contra un «servidor» en memoria: la versión del estado sube con `escribir()`. */
function banco(op: OpcionesBanco = {}) {
  let version = 1;
  const etagVigente = () => `"v${version}"`;
  const lineas = crearServidorDeLineas(etagVigente, op);
  const lecturas: (string | null)[] = [];
  /** La versión que dijo esperar cada lectura (`X-Carta-Version`), en el mismo orden. */
  const esperadas: (string | null)[] = [];
  /** A qué hora salió cada una. */
  const salieronEn: number[] = [];
  /** Respuestas forzadas para las próximas lecturas (si no, la versión vigente); una promesa es una que tarda. */
  const forzadas: (Lectura | Promise<Lectura>)[] = [];
  let siempre: Lectura | null = null;
  let intervalo: number | null = op.intervalo === undefined ? 3000 : op.intervalo;
  const fines: MotivoFin[] = [];
  const canal: Canal = iniciarCanal({
    ruta: RUTA,
    abrir: (r) => lineas.abrir(r),
    leer: async (etag, _signal, esperada) => {
      lecturas.push(etag);
      esperadas.push(esperada);
      salieronEn.push(Date.now());
      const f = forzadas.shift() ?? siempre;
      if (f) return f;
      return { tipo: 'ok', etag: op.etagDebil ? `W/${etagVigente()}` : etagVigente() };
    },
    intervaloDegradado: () => intervalo,
    alFin: (m) => fines.push(m),
    azar: () => op.azar ?? 0.5,
  });
  return {
    canal,
    lineas,
    lecturas,
    esperadas,
    salieronEn,
    fines,
    forzadas,
    forzar: (...r: (Lectura | Promise<Lectura>)[]) => forzadas.push(...r),
    /** La próxima lectura se queda en vuelo hasta que la prueba la contesta con la versión que diga. */
    retener() {
      let contestar!: (etag: string) => void;
      forzadas.push(new Promise((r) => (contestar = (etag) => r({ tipo: 'ok', etag }))));
      return (etag: string) => contestar(etag);
    },
    fallarSiempre: (r: Lectura | null) => (siempre = r),
    fijarIntervalo: (ms: number | null) => (intervalo = ms),
    /** Una escritura confirmada: sube la versión y avisa a las líneas abiertas. */
    escribir() {
      version += 1;
      lineas.avisar();
    },
    subirVersionSinAviso() {
      version += 1;
    },
    etagVigente,
  };
}

let canales: Canal[] = [];
const montar = (op: OpcionesBanco = {}) => {
  const b = banco(op);
  canales.push(b.canal);
  return b;
};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  for (const c of canales) c.detener();
  canales = [];
  ocultar(false);
  vi.useRealTimers();
});

describe('mensajes de la línea', () => {
  it('el simulador manda mensajes que cumplen el contrato MensajeLinea (Ajv contra mocks/openapi.json)', async () => {
    const comprobar = validador('MensajeLinea');
    const b = montar({ latidoConVersion: true });
    await avanzar(10);
    b.escribir();
    b.lineas.latir();
    b.lineas.latir(null);
    b.lineas.terminar('sesion_cerrada');
    const enviados = b.lineas.enviados();
    expect(enviados.map((m) => m.evento)).toEqual(['hola', 'cambio', 'latido', 'latido', 'fin']);
    for (const m of enviados) {
      const r = comprobar(m);
      expect(r.valido, r.errores).toBe(true);
    }
  });

  it('descarta lo que no tiene la forma del contrato', () => {
    expect(leerMensaje('cambio', '{"evento":"cambio","etag":""}')).toBeNull();
    expect(leerMensaje('cambio', '{"evento":"hola","etag":"\\"a\\""}')).toBeNull();
    expect(leerMensaje('hola', '{"evento":"hola","etag":"\\"a\\"","ventana_reconexion_s":2}')).toBeNull();
    expect(leerMensaje('fin', '{"evento":"fin","motivo":"otro"}')).toBeNull();
    expect(leerMensaje('latido', 'no es json')).toBeNull();
    expect(leerMensaje('latido', '{"evento":"latido"}')).toEqual({ evento: 'latido', etag: null });
  });
});

describe('línea viva', () => {
  // @ac AC-40.2
  it('el hola con otra versión provoca una lectura; un cambio, una sola con su ETag; la misma versión, ninguna', async () => {
    const b = montar();
    await avanzar(10);
    expect(b.canal.modo).toBe('linea');
    expect(b.lecturas).toEqual([null]); // el hola trae "v1" y el teléfono no tenía nada
    b.escribir();
    await avanzar(10);
    expect(b.lecturas).toEqual([null, '"v1"']); // con If-None-Match
    b.lineas.avisar(b.etagVigente()); // un cambio con la versión que ya tiene
    await avanzar(10);
    expect(b.lecturas).toHaveLength(2);
  });

  // @ac AC-40.2
  it('una línea nueva cuyo hola trae la misma versión no provoca ninguna lectura', async () => {
    const b = montar();
    await avanzar(10);
    expect(b.lecturas).toHaveLength(1);
    b.lineas.cortar('cortar'); // corte de red de una línea de 1 s: se lee antes de recrearla
    await avanzar(10);
    const tras = b.lecturas.length;
    await avanzar(2000);
    expect(b.canal.modo).toBe('linea');
    expect(b.lineas.fuentes.filter((f) => !f.cerrada)).toHaveLength(1);
    expect(b.lecturas).toHaveLength(tras); // el hola de la línea nueva trae la misma versión
  });

  // @ac AC-40.2
  it('si la respuesta no trae la versión anunciada repite una vez a los 300 ms, y no más', async () => {
    const b = montar({ azar: 0 });
    await avanzar(10);
    b.forzar({ tipo: 'ok', etag: '"v1"' }, { tipo: 'ok', etag: '"v1"' }); // el otro worker contesta 304 viejo dos veces
    b.escribir();
    await avanzar(10);
    expect(b.lecturas).toHaveLength(2);
    await avanzar(250);
    expect(b.lecturas).toHaveLength(2);
    await avanzar(100);
    expect(b.lecturas).toHaveLength(3);
    await avanzar(5000);
    expect(b.lecturas).toHaveLength(3); // lo que siga atrasado lo corrige el respaldo
  });

  // @ac AC-40.7
  it('con latido sin versión, como mucho una lectura de respaldo cada 60 s sin aviso', async () => {
    const b = montar({ latidoConVersion: false });
    await avanzar(10);
    for (let t = 0; t < 10 * 4; t += 1) {
      await avanzar(15_000);
      if (t % 2 === 1) b.lineas.latir();
    }
    // 10 min: la del hola y una por minuto como mucho.
    expect(b.lecturas.length).toBeGreaterThanOrEqual(9);
    expect(b.lecturas.length).toBeLessThanOrEqual(11);
    const intervalos = b.lecturas.slice(1); // todas con If-None-Match
    expect(intervalos.every((e) => e === '"v1"')).toBe(true);
  });

  // @ac AC-40.7
  it('con latido con versión no hay respaldo; si el latido trae otra versión, una lectura', async () => {
    const b = montar({ latidoConVersion: true });
    await avanzar(10);
    for (let t = 0; t < 10 * 2; t += 1) {
      await avanzar(30_000);
      b.lineas.latir();
    }
    expect(b.lecturas).toHaveLength(1);
    b.subirVersionSinAviso(); // el aviso se perdió (la escucha del worker estuvo caída)
    b.lineas.latir();
    await avanzar(10);
    expect(b.lecturas).toEqual([null, '"v1"']);
  });
});

/** El aviso le llegó a la línea y la lectura cae en otro worker, que todavía no lo procesó (T-4.87). */
describe('la versión que se espera', () => {
  const vieja: Lectura = { tipo: 'ok', etag: '"v1"' };

  // @ac AC-40.2
  it('la lectura de un aviso dice qué versión espera, y su repetición también; la de volver, la que se ve; las demás, ninguna', async () => {
    const b = montar({ azar: 0 });
    await avanzar(10);
    expect(b.esperadas).toEqual(['"v1"']); // la del hola
    b.forzar(vieja);
    b.escribir();
    await avanzar(400);
    expect(b.esperadas).toEqual(['"v1"', '"v2"', '"v2"']);
    b.subirVersionSinAviso();
    b.lineas.latir(b.etagVigente());
    await avanzar(10);
    expect(b.esperadas.at(-1)).toBe('"v3"');
    window.dispatchEvent(new Event('online'));
    await avanzar(10);
    expect(b.esperadas).toHaveLength(5);
    expect(b.esperadas.at(-1)).toBe('"v3"');
    b.lineas.cortar('rechazar'); // la de antes de recrear la línea no viene de ningún aviso
    await avanzar(10);
    expect(b.esperadas).toHaveLength(6);
    expect(b.esperadas.at(-1)).toBeNull();
  });

  // @ac AC-40.2
  it.each([
    [0, 300],
    [0.5, 375],
    [0.999, 449],
  ])('con azar %s repite a los %i ms: ni antes de 300 ni todos a la vez', async (azar, ms) => {
    const b = montar({ azar });
    await avanzar(10);
    b.forzar(vieja);
    b.escribir();
    await avanzar(ms - 2);
    const antes = b.lecturas.length;
    await avanzar(4);
    expect([antes, b.lecturas.length]).toEqual([2, 3]);
  });

  // @ac AC-40.2
  it('si la repetición tampoco la trae, el siguiente latido con esa versión vuelve a leer', async () => {
    const b = montar({ azar: 0, latidoConVersion: true });
    await avanzar(10);
    b.forzar(vieja, vieja);
    b.escribir();
    await avanzar(24_000);
    expect(b.esperadas).toEqual(['"v1"', '"v2"', '"v2"']); // ni una más por su cuenta
    b.lineas.latir();
    await avanzar(10);
    expect(b.esperadas).toEqual(['"v1"', '"v2"', '"v2"', '"v2"']);
    b.lineas.latir();
    await avanzar(1000);
    expect(b.esperadas).toHaveLength(4);
  });

  // @ac AC-40.2
  it('un aviso más nuevo sustituye a la repetición pendiente: se pide el nuevo, una vez', async () => {
    const b = montar({ azar: 0 });
    await avanzar(10);
    b.forzar(vieja);
    b.escribir(); // "v2", y la lectura trae la de antes
    await avanzar(100);
    b.escribir(); // "v3" antes de que salte la repetición de "v2"
    await avanzar(2000);
    expect(b.esperadas).toEqual(['"v1"', '"v2"', '"v3"']);
  });

  // @ac AC-40.2
  it('un aviso con la versión que ya se tiene quita la repetición de la anterior', async () => {
    const b = montar({ azar: 0 });
    await avanzar(10);
    b.forzar({ tipo: 'ok', etag: '"v3"' }); // la lectura por "v2" ya trajo algo más nuevo
    b.escribir();
    await avanzar(100);
    b.lineas.avisar('"v3"');
    await avanzar(2000);
    expect(b.esperadas).toEqual(['"v1"', '"v2"']);
  });

  // @ac AC-40.2
  it.each([
    ['un latido', (b: ReturnType<typeof montar>) => b.lineas.latir('"v1"')],
    ['un hola', (b: ReturnType<typeof montar>) => b.lineas.fuentes.at(-1)!.emitir({ evento: 'hola', etag: '"v1"', ventana_reconexion_s: 5 })],
  ])('%s con la versión propia no la quita: puede ser de un worker atrasado', async (_nombre, decir) => {
    const b = montar({ azar: 0 });
    await avanzar(10);
    b.forzar(vieja);
    b.escribir();
    await avanzar(100);
    decir(b);
    await avanzar(2000);
    expect(b.esperadas.slice(0, 3)).toEqual(['"v1"', '"v2"', '"v2"']);
    // Y como la línea acabó diciendo otra cosa, una más por ésa: no se sabe cuál es la nueva.
    expect(b.esperadas.slice(3)).toEqual(['"v1"']);
  });

  // @ac AC-40.2
  it.each([
    ['un cambio', (b: ReturnType<typeof montar>) => b.escribir()],
    [
      'un latido',
      (b: ReturnType<typeof montar>) => {
        b.subirVersionSinAviso();
        b.lineas.latir('"v3"');
      },
    ],
  ])('la repetición de la versión vieja no ocupa el sitio de la nueva que trajo %s con una lectura en vuelo', async (_nombre, anunciar) => {
    const b = montar({ azar: 0 });
    await avanzar(10);
    let soltar = (_r: Lectura) => {};
    b.forzar(vieja, new Promise<Lectura>((r) => (soltar = r)) as unknown as Lectura);
    b.escribir(); // "v2": trae la de antes y deja su repetición a los 300 ms
    await avanzar(100);
    window.dispatchEvent(new Event('online')); // una lectura lenta, en vuelo
    await avanzar(100);
    anunciar(b); // "v3" se queda esperando a esa lectura
    await avanzar(1000); // y la repetición de "v2" ya habría saltado
    soltar(vieja);
    await avanzar(10);
    expect(b.esperadas).toEqual(['"v1"', '"v2"', '"v1"', '"v3"']);
  });

  // @ac AC-40.2
  it('«otra vez» no gasta la repetición: la lectura de verdad todavía puede repetirse', async () => {
    const b = montar({ azar: 0 });
    await avanzar(10);
    b.forzar({ tipo: 'otra_vez' }, vieja);
    b.escribir();
    await avanzar(10);
    expect(b.esperadas).toEqual(['"v1"', '"v2"', '"v2"']);
    await avanzar(2000);
    expect(b.esperadas).toEqual(['"v1"', '"v2"', '"v2"', '"v2"']);
  });

  // @ac AC-40.2
  it('si la lectura falla, la que la reintenta sigue esperando la misma versión', async () => {
    const b = montar({ azar: 0 });
    await avanzar(10);
    b.forzar({ tipo: 'fallo', reintentarEnS: null });
    b.escribir();
    await avanzar(10_000);
    expect(b.esperadas).toEqual(['"v1"', '"v2"', '"v2"']);
  });

  // @ac AC-40.6
  it.each([
    ['con la página oculta', () => ocultar(true)],
    ['tras detener el canal', (b: ReturnType<typeof montar>) => b.canal.detener()],
    ['tras el fin de la línea', (b: ReturnType<typeof montar>) => b.lineas.terminar('sesion_cerrada')],
  ])('%s no repite', async (_nombre, apagar) => {
    const b = montar({ azar: 0 });
    await avanzar(10);
    b.forzar(vieja);
    b.escribir();
    await avanzar(100);
    apagar(b);
    expect(vi.getTimerCount()).toBe(0);
    await avanzar(5000);
    expect(b.lecturas).toHaveLength(2);
  });

  // @ac AC-40.2
  it('lo que la pantalla leyó por su cuenta, si es más viejo que lo anunciado, se repite una vez', async () => {
    const b = montar({ azar: 0 });
    await avanzar(10);
    b.escribir();
    await avanzar(10);
    b.canal.pintada('"v1"'); // la contestó el worker atrasado
    await avanzar(280);
    expect(b.lecturas).toHaveLength(2);
    await avanzar(2000);
    expect(b.esperadas).toEqual(['"v1"', '"v2"', '"v2"']);
    // Igual si las dos mitades no eran del mismo piso.
    b.canal.pintada(null);
    await avanzar(2000);
    expect(b.esperadas).toEqual(['"v1"', '"v2"', '"v2"', '"v2"']);
  });

  // @ac AC-40.2
  // @ac AC-40.6
  it('tampoco la quita una lectura de vuelta que falla', async () => {
    const b = montar({ azar: 0 });
    await avanzar(10);
    b.forzar(vieja, { tipo: 'fallo', reintentarEnS: null });
    b.escribir();
    await avanzar(100);
    window.dispatchEvent(new Event('online'));
    await avanzar(250);
    expect(b.esperadas).toEqual(['"v1"', '"v2"', '"v1"', '"v2"']); // la última, la repetición, a su hora
  });

  // @ac AC-40.2
  it('si es lo último que se anunció, o el aviso de esa versión llega enseguida, no se lee de más', async () => {
    const b = montar({ azar: 0 });
    await avanzar(10);
    b.canal.pintada('"v1"');
    await avanzar(1000);
    b.subirVersionSinAviso(); // la acción ya confirmó: la pantalla la leyó antes de que llegara su aviso
    b.canal.pintada('"v2"');
    await avanzar(50);
    b.lineas.avisar('"v2"');
    await avanzar(2000);
    expect(b.esperadas).toEqual(['"v1"']);
  });

  // @ac AC-40.6
  it('con la página oculta no deja nada programado: al volver se lee de todos modos', async () => {
    const b = montar({ azar: 0 });
    await avanzar(10);
    ocultar(true);
    b.canal.pintada(null);
    expect(vi.getTimerCount()).toBe(0);
    await avanzar(5000);
    expect(b.lecturas).toHaveLength(1);
  });
});

describe('una lectura que termina se compara con lo último que dijo la línea viva', () => {
  // @ac AC-40.2
  it('un aviso que no pidió nada, porque la pantalla ya tenía esa versión, cuenta igual si la que volaba pinta algo más viejo', async () => {
    const b = montar({ azar: 0 });
    await avanzar(10);
    const contestar = b.retener();
    b.escribir(); // «v2»: su lectura se queda en vuelo
    await avanzar(10);
    b.subirVersionSinAviso(); // «v3», que la pantalla lee por su cuenta antes que el aviso
    b.canal.pintada('"v3"');
    b.lineas.avisar();
    await avanzar(10);
    contestar('"v2"');
    await avanzar(280);
    expect(b.esperadas).toEqual(['"v1"', '"v2"']);
    await avanzar(5000);
    expect(b.esperadas).toEqual(['"v1"', '"v2"', '"v3"']);
    expect(b.lecturas.at(-1)).toBe('"v2"');
  });

  // @ac AC-40.2
  it('también si la que volaba era la repetición: la de una versión no gasta la de la siguiente', async () => {
    const b = montar({ azar: 0 });
    await avanzar(10);
    b.forzar({ tipo: 'ok', etag: '"v1"' });
    b.escribir();
    await avanzar(10);
    const contestar = b.retener();
    await avanzar(300); // la repetición de «v2», en vuelo
    expect(b.esperadas).toEqual(['"v1"', '"v2"', '"v2"']);
    b.subirVersionSinAviso();
    b.canal.pintada('"v3"');
    b.lineas.avisar();
    contestar('"v2"');
    await avanzar(5000);
    expect(b.esperadas).toEqual(['"v1"', '"v2"', '"v2"', '"v3"']);
  });

  // @ac AC-40.2
  // @ac AC-40.6
  it('al volver la red con la línea viva dice qué versión se ve y, si trae una más vieja, repite una vez', async () => {
    const b = montar({ azar: 0 });
    await avanzar(10);
    b.escribir();
    await avanzar(10);
    b.forzar({ tipo: 'ok', etag: '"v1"' });
    window.dispatchEvent(new Event('online'));
    await avanzar(10);
    expect(b.esperadas).toEqual(['"v1"', '"v2"', '"v2"']);
    await avanzar(5000);
    expect(b.esperadas).toEqual(['"v1"', '"v2"', '"v2"', '"v2"']);
    expect(b.lecturas.at(-1)).toBe('"v1"');
  });

  // @ac AC-40.6
  it('lo que dijo una línea que ya se cerró no cuenta: al volver de oculta se lee una vez aunque haya cambiado', async () => {
    const b = montar({ azar: 0 });
    await avanzar(10);
    ocultar(true);
    b.subirVersionSinAviso();
    b.lineas.cambiarModo('colgada'); // la línea nueva todavía no habla
    ocultar(false);
    await avanzar(5000);
    expect(b.esperadas).toEqual(['"v1"', '"v1"']); // la segunda, la de la vuelta: que no sea más vieja que lo que se ve
  });

  // @ac AC-40.4
  it('tampoco lo de la línea de antes del cierre programado, mientras el navegador reconecta', async () => {
    const b = montar({ azar: 0, latidoConVersion: true });
    await avanzar(10);
    b.lineas.latir();
    await avanzar(9 * MIN);
    b.lineas.cambiarModo('colgada');
    b.lineas.cortar('cortar');
    b.subirVersionSinAviso();
    window.dispatchEvent(new Event('online'));
    await avanzar(5000);
    expect(b.esperadas).toEqual(['"v1"', '"v1"']);
  });

  // @ac AC-40.2
  it('el hola que llega con una lectura fallida pendiente también es lo último que dijo la línea', async () => {
    const b = montar({ azar: 0, modo: 'colgada' });
    b.forzar({ tipo: 'fallo', reintentarEnS: null });
    window.dispatchEvent(new Event('online'));
    await avanzar(10);
    const f = b.lineas.fuentes[0]!;
    f.conectar();
    f.emitir({ evento: 'hola', etag: '"v1"', ventana_reconexion_s: 5 });
    await avanzar(10);
    expect(b.esperadas).toEqual([null, '"v1"']);
    b.canal.pintada('"v0"');
    await avanzar(5000);
    expect(b.esperadas).toEqual([null, '"v1"', '"v1"']);
  });

  // @ac AC-40.7
  it('gastada la repetición de una versión, cada latido que la dice lee una vez y no vuelve a repetir', async () => {
    const b = montar({ azar: 0, latidoConVersion: true });
    await avanzar(10);
    b.fallarSiempre({ tipo: 'ok', etag: null }); // nunca sabe de qué versión es
    b.escribir();
    await avanzar(5000);
    expect(b.esperadas).toEqual(['"v1"', '"v2"', '"v2"']);
    b.lineas.latir();
    await avanzar(5000);
    expect(b.esperadas).toEqual(['"v1"', '"v2"', '"v2"', '"v2"']);
    b.lineas.latir();
    await avanzar(5000);
    expect(b.esperadas).toHaveLength(5);
  });

  // @ac AC-40.2
  it('una versión que vuelve (algo que se puso y se quitó) estrena su repetición con el aviso', async () => {
    const b = montar({ azar: 0 });
    await avanzar(10);
    b.forzar({ tipo: 'ok', etag: '"v1"' });
    b.escribir();
    await avanzar(1000); // «v2» gastó la suya
    b.forzar({ tipo: 'ok', etag: '"v1"' });
    b.lineas.avisar('"v1"');
    await avanzar(1000);
    const n = b.lecturas.length;
    b.forzar({ tipo: 'ok', etag: '"v1"' });
    b.lineas.avisar('"v2"');
    await avanzar(1000);
    expect(b.esperadas.slice(n)).toEqual(['"v2"', '"v2"']);
  });

  // @ac AC-40.4
  it('si la línea se corta con la lectura en vuelo, cuenta lo que se anunció al pedirla', async () => {
    const b = montar({ azar: 0 });
    await avanzar(10);
    const contestar = b.retener();
    b.escribir();
    await avanzar(10);
    b.lineas.cambiarModo('colgada');
    b.lineas.cortar('cortar'); // el navegador reconecta solo, y tarda
    contestar('"v1"');
    await avanzar(1000);
    expect(b.esperadas).toEqual(['"v1"', '"v2"', '"v2"']);
  });

  // @ac AC-40.2
  it.each([
    ['una línea nueva que dice la misma', (b: ReturnType<typeof montar>) => b.lineas.cortar('cortar')],
    ['volver a la red', () => window.dispatchEvent(new Event('online'))],
  ])('una versión que ya gastó su repetición la estrena con %s', async (_nombre, volver) => {
    const b = montar({ azar: 0 });
    await avanzar(10);
    b.fallarSiempre({ tipo: 'ok', etag: '"v1"' }); // el worker atrasado no se entera nunca
    b.escribir();
    await avanzar(1000);
    expect(b.esperadas).toEqual(['"v1"', '"v2"', '"v2"']);
    await avanzar(9 * MIN); // la edad de un cierre programado: el navegador reconecta solo, sin leer antes
    const n = b.lecturas.length;
    volver(b);
    await avanzar(5000);
    expect(b.lecturas).toHaveLength(n + 2); // la suya, que vuelve a traer «v1», y una más
    expect(b.esperadas.at(-1)).toBe('"v2"');
  });

  describe('la lectura de volver dice qué versión se ve', () => {
    const volverLaRed = () => window.dispatchEvent(new Event('online'));

    // @ac AC-40.6
    it('aunque tenga que esperar a la que ya volaba', async () => {
      const b = montar({ azar: 0 });
      await avanzar(10);
      const contestar = b.retener();
      b.escribir();
      await avanzar(10);
      volverLaRed();
      contestar('"v2"');
      await avanzar(5000);
      expect(b.esperadas).toEqual(['"v1"', '"v2"', '"v2"']);
    });

    // @ac AC-40.6
    it.each([
      ['falle y se reintente', { tipo: 'fallo', reintentarEnS: null }],
      ['haya que pedirla otra vez', { tipo: 'otra_vez' }],
    ] as const)('aunque %s', async (_nombre, primera) => {
      const b = montar({ azar: 0 });
      await avanzar(10);
      b.forzar(primera);
      volverLaRed();
      await avanzar(10_000);
      expect(b.esperadas).toEqual(['"v1"', '"v1"', '"v1"']);
    });

    // @ac AC-40.6
    it('y también con la línea reemplazada por otra pestaña', async () => {
      const b = montar({ azar: 0 });
      await avanzar(10);
      b.lineas.terminar('reemplazada');
      await avanzar(1000);
      const n = b.lecturas.length;
      volverLaRed();
      await avanzar(10);
      expect(b.esperadas.slice(n)).toEqual(['"v1"']);
    });
  });
});

describe('línea cerrada: leer antes de recrear', () => {
  // @ac AC-40.4
  it('un 410 en la lectura detiene la línea sin bucle', async () => {
    const b = montar();
    await avanzar(10);
    b.fallarSiempre({ tipo: 'detenida' });
    b.lineas.cortar('rechazar');
    await avanzar(5 * MIN);
    expect(b.canal.modo).toBe('detenido');
    expect(b.lecturas).toHaveLength(2);
    expect(b.lineas.fuentes).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  // @ac AC-40.4
  it('fin: detiene la línea y avisa el motivo, sin recrearla ni leer', async () => {
    const b = montar();
    await avanzar(10);
    const n = b.lecturas.length;
    b.lineas.terminar('sesion_cerrada');
    await avanzar(5 * MIN);
    expect(b.fines).toEqual(['sesion_cerrada']);
    expect(b.canal.modo).toBe('detenido');
    expect(b.lineas.fuentes).toHaveLength(1);
    expect(b.lecturas).toHaveLength(n);
    expect(vi.getTimerCount()).toBe(0);
  });

  // @ac AC-40.4
  it('identidad que ya no vale al abrir: un solo fin sin hola detiene la línea, sin bucle', async () => {
    const b = montar({ modo: 'fin_al_abrir', motivoAlAbrir: 'retirado' });
    await avanzar(5 * MIN);
    expect(b.fines).toEqual(['retirado']);
    expect(b.canal.modo).toBe('detenido');
    expect(b.lineas.fuentes).toHaveLength(1);
    expect(b.lecturas).toHaveLength(0);
  });

  // @ac AC-40.4
  it('fin «reemplazada»: lee una vez, sigue por sondeo y reintenta la línea a los 60 s, sin reabrir en bucle', async () => {
    const b = montar();
    await avanzar(10);
    const n = b.lecturas.length;
    b.lineas.terminar('reemplazada');
    await avanzar(10);
    expect(b.fines).toEqual(['reemplazada']);
    expect(b.lecturas).toHaveLength(n + 1);
    expect(b.canal.modo).toBe('degradado');
    await avanzar(55_000);
    expect(b.lineas.fuentes).toHaveLength(1);
    expect(b.lecturas.length).toBeGreaterThanOrEqual(n + 18); // sondeo de 3 s
    await avanzar(6000);
    expect(b.lineas.fuentes).toHaveLength(2);
    expect(b.canal.modo).toBe('linea');
  });

  // @ac AC-40.4
  it('corte masivo de una línea sana: espera al azar dentro de la ventana del servidor', async () => {
    const b = montar({ ventanaReconexionS: 40, azar: 0.5 });
    await avanzar(10);
    await avanzar(31_000);
    b.lineas.cortar('rechazar'); // 502 del borde en un despliegue
    await avanzar(19_000);
    expect(b.lecturas).toHaveLength(1);
    expect(b.lineas.fuentes).toHaveLength(1);
    await avanzar(1500);
    expect(b.lecturas).toHaveLength(2); // lee y recrea a los 20 s (0.5 × 40 s)
    expect(b.lineas.fuentes).toHaveLength(2);
    expect(b.canal.modo).toBe('linea');
  });

  // @ac AC-40.4
  it('el cierre programado (8–12 min) lo reconecta el navegador sin lectura si la versión es la misma', async () => {
    const b = montar();
    await avanzar(10);
    await avanzar(10 * MIN);
    const antes = b.lecturas.length;
    b.lineas.cortar('cortar'); // fin de la vida de la línea con `retry: 3000`
    await avanzar(3100);
    expect(b.lineas.fuentes).toHaveLength(1); // la misma fuente: la reconectó el navegador
    expect(b.canal.modo).toBe('linea');
    expect(b.lecturas).toHaveLength(antes);
  });

  // @ac AC-40.4
  it('un 5xx o un 429 al leer pasan al modo degradado con retroceso y respetan Retry-After', async () => {
    const b = montar();
    await avanzar(10);
    b.fallarSiempre({ tipo: 'fallo', reintentarEnS: 20 });
    b.lineas.cortar('rechazar');
    await avanzar(10);
    expect(b.canal.modo).toBe('degradado');
    const n = b.lecturas.length;
    await avanzar(19_000);
    expect(b.lecturas).toHaveLength(n);
    await avanzar(2000);
    expect(b.lecturas).toHaveLength(n + 1);
    b.fallarSiempre(null);
    await avanzar(5 * MIN);
    expect(b.canal.modo).toBe('linea'); // volvió con el reintento de 60 s
  });
});

describe('modo degradado', () => {
  // @ac AC-40.5
  it.each([['no_existe'], ['prohibida']] as const)(
    'con la línea en %s permanente: 3 intentos, sondeo por fase y un intento cada 60 s, sin tormenta (5 min)',
    async (modo) => {
      const b = montar({ modo });
      await avanzar(5 * MIN);
      expect(b.canal.modo).toBe('degradado');
      // 3 intentos al empezar (0, 1 s, 2 s después) y uno por minuto: ≤ 8 en 5 min.
      expect(b.lineas.fuentes.length).toBeGreaterThanOrEqual(6);
      expect(b.lineas.fuentes.length).toBeLessThanOrEqual(8);
      // Sondeo de 3 s (fase «armando») más las lecturas de los 3 intentos.
      expect(b.lecturas.length).toBeGreaterThanOrEqual(95);
      expect(b.lecturas.length).toBeLessThanOrEqual(104);
    },
  );

  // @ac AC-40.5
  it('vuelve a la línea en cuanto conecta y deja de sondear', async () => {
    const b = montar({ modo: 'prohibida' });
    await avanzar(10_000);
    expect(b.canal.modo).toBe('degradado');
    b.lineas.cambiarModo('normal');
    await avanzar(MIN);
    expect(b.canal.modo).toBe('linea');
    const n = b.lecturas.length;
    await avanzar(50_000);
    expect(b.lecturas).toHaveLength(n);
  });

  // @ac AC-40.5
  it('el intervalo sigue la fase de la mesa: 12 s esperando la comanda, 45 s servida', async () => {
    const b = montar({ modo: 'no_existe', intervalo: 12_000 });
    await avanzar(10_000);
    const n = b.lecturas.length;
    await avanzar(48_000);
    expect(b.lecturas.length - n).toBe(4);
    b.fijarIntervalo(45_000);
    await avanzar(12_000); // la lectura en curso ya programó con 12 s
    const m = b.lecturas.length;
    await avanzar(90_000);
    expect(b.lecturas.length - m).toBe(2);
  });

  // @ac AC-40.5
  it('con la línea caída y su cuenta pagada no hace ninguna petición hasta que la pestaña vuelve a verse', async () => {
    const b = montar({ modo: 'no_existe', intervalo: null });
    await avanzar(10_000);
    expect(b.canal.modo).toBe('degradado');
    const lineas = b.lineas.fuentes.length;
    const lecturas = b.lecturas.length;
    await avanzar(10 * MIN);
    expect(b.lineas.fuentes).toHaveLength(lineas);
    expect(b.lecturas).toHaveLength(lecturas);
    ocultar(true);
    ocultar(false);
    await avanzar(10);
    expect(b.lecturas).toHaveLength(lecturas + 1); // al volver; esa misma lectura decide sobre la línea que falla
  });

  // @ac AC-40.5
  it('una línea que nunca contesta (borde con búfer) cuenta como intento fallido a los 15 s', async () => {
    const b = montar({ modo: 'colgada' });
    await avanzar(15_100);
    expect(b.lineas.fuentes[0]!.cerrada).toBe(true);
    await avanzar(1000); // lee y reintenta con 1 s de retroceso
    expect(b.lineas.fuentes).toHaveLength(2);
    expect(b.lineas.fuentes[0]!.cerrada).toBe(true);
    await avanzar(40_000);
    expect(b.canal.modo).toBe('degradado');
  });
});

describe('página oculta', () => {
  // @ac AC-40.6
  it('al ocultarse no queda línea, lectura ni temporizador; al volver, lectura y línea inmediatas', async () => {
    const b = montar();
    await avanzar(10);
    ocultar(true);
    expect(b.lineas.fuentes.every((f) => f.cerrada)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    const n = b.lecturas.length;
    await avanzar(10 * MIN);
    expect(b.lecturas).toHaveLength(n);
    expect(b.lineas.fuentes).toHaveLength(1);
    ocultar(false);
    expect(b.lecturas).toHaveLength(n + 1); // inmediata, sin azar
    expect(b.lineas.fuentes).toHaveLength(2);
    await avanzar(10);
    expect(b.canal.modo).toBe('linea');
  });

  // @ac AC-40.6
  it('también en modo degradado; pagehide y freeze cierran igual', async () => {
    const b = montar({ modo: 'no_existe' });
    await avanzar(10_000);
    window.dispatchEvent(new Event('pagehide'));
    expect(vi.getTimerCount()).toBe(0);
    window.dispatchEvent(new Event('pageshow'));
    await avanzar(10);
    document.dispatchEvent(new Event('freeze'));
    expect(vi.getTimerCount()).toBe(0);
    const n = b.lecturas.length;
    await avanzar(5 * MIN);
    expect(b.lecturas).toHaveLength(n);
  });

  // @ac AC-40.6
  it('al volver la red, lectura inmediata (varios online seguidos cuentan una vez)', async () => {
    const b = montar();
    await avanzar(10);
    const n = b.lecturas.length;
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('online'));
    await avanzar(10);
    expect(b.lecturas).toHaveLength(n + 1);
  });
});

describe('ronda de revisión', () => {
  it('compara versiones sin el prefijo W/: un ETag debilitado por el borde no provoca lecturas por latido (B1)', async () => {
    expect(mismaVersion('W/"v1"', '"v1"')).toBe(true);
    expect(mismaVersion('"v1"', '"v2"')).toBe(false);
    expect(mismaVersion(null, '"v1"')).toBe(false);
    const b = montar({ etagDebil: true, latidoConVersion: true });
    await avanzar(10);
    expect(b.lecturas).toHaveLength(1);
    for (let i = 0; i < 10; i += 1) {
      await avanzar(25_000);
      b.lineas.latir();
    }
    await avanzar(1000);
    expect(b.lecturas).toHaveLength(1);
    b.escribir(); // un cambio de verdad: una lectura, sin repetición
    await avanzar(1000);
    expect(b.lecturas).toHaveLength(2);
  });

  // @ac AC-40.6
  it('una ráfaga de ocultar y mostrar cuenta como mucho una vuelta por segundo y no reinicia los 3 intentos (B2)', async () => {
    const b = montar({ modo: 'no_existe' });
    await avanzar(10_000);
    expect(b.canal.modo).toBe('degradado');
    const lecturas = b.lecturas.length;
    const lineas = b.lineas.fuentes.length;
    for (let i = 0; i < 100; i += 1) {
      ocultar(true);
      await avanzar(25);
      ocultar(false);
      await avanzar(25);
    }
    await avanzar(10);
    // 5 s de ráfaga: ≤ 6 vueltas (una por segundo, más la aplazada), no 100.
    expect(b.lecturas.length - lecturas).toBeLessThanOrEqual(6 + 6);
    expect(b.lineas.fuentes.length - lineas).toBeLessThanOrEqual(6);
    await avanzar(60_000);
    expect(b.canal.modo).toBe('degradado');
  });

  // @ac AC-40.5
  it('con la línea en 404 sigue conectando tras dos fallos y sólo tras el tercero pasa al modo degradado', async () => {
    const b = montar({ modo: 'no_existe' });
    await avanzar(1500);
    expect(b.lineas.fuentes).toHaveLength(2);
    expect(b.canal.modo).toBe('conectando');
    await avanzar(1600);
    expect(b.lineas.fuentes).toHaveLength(3);
    expect(b.canal.modo).toBe('degradado');
  });

  // @ac AC-40.4
  it('una línea con hola que muere a los 10 s es un fallo normal (sin azar); a los 31 s, corte masivo', async () => {
    const b = montar({ ventanaReconexionS: 40, azar: 0.99 });
    await avanzar(10);
    await avanzar(10_000);
    const n = b.lecturas.length;
    b.lineas.cortar('rechazar');
    await avanzar(10);
    expect(b.lecturas).toHaveLength(n + 1); // lee enseguida, sin esperar al azar
    await avanzar(1100);
    expect(b.lineas.fuentes).toHaveLength(2); // con el retroceso de 1 s de un intento fallido
    await avanzar(31_000);
    const m = b.lecturas.length;
    b.lineas.cortar('rechazar');
    await avanzar(30_000);
    expect(b.lecturas).toHaveLength(m); // corte masivo: hasta 39.6 s al azar
  });

  // @ac AC-40.6
  it('pageshow lee enseguida; resume tras freeze también', async () => {
    const b = montar();
    await avanzar(10);
    window.dispatchEvent(new Event('pagehide'));
    const n = b.lecturas.length;
    window.dispatchEvent(new Event('pageshow'));
    expect(b.lecturas).toHaveLength(n + 1);
    await avanzar(2000);
    document.dispatchEvent(new Event('freeze'));
    const m = b.lecturas.length;
    document.dispatchEvent(new Event('resume'));
    expect(b.lecturas).toHaveLength(m + 1);
  });

  // @ac AC-40.5
  it('en degradado, ocultar y mostrar da 3 intentos nuevos y una línea que conecta vuelve a «linea»', async () => {
    const b = montar({ modo: 'no_existe' });
    await avanzar(10_000);
    expect(b.canal.modo).toBe('degradado');
    const antes = b.lineas.fuentes.length;
    ocultar(true);
    await avanzar(2000);
    ocultar(false);
    await avanzar(4000);
    expect(b.lineas.fuentes.length - antes).toBe(3);
    expect(b.canal.modo).toBe('degradado');
    b.lineas.cambiarModo('normal');
    ocultar(true);
    await avanzar(2000);
    ocultar(false);
    await avanzar(10);
    expect(b.canal.modo).toBe('linea');
  });

  // @ac AC-40.5
  it('el hola apaga el sondeo degradado: ninguna lectura en los 3 s siguientes (C2)', async () => {
    const b = montar({ modo: 'prohibida' });
    await avanzar(10_000);
    b.lineas.cambiarModo('normal');
    const lineas = b.lineas.fuentes.length;
    while (b.lineas.fuentes.length === lineas) await avanzar(500);
    await avanzar(10);
    expect(b.canal.modo).toBe('linea');
    const n = b.lecturas.length;
    await avanzar(3000);
    expect(b.lecturas).toHaveLength(n);
  });

  // @ac AC-40.5
  it('si su cuenta se paga en el modo degradado, el reintento de la línea a los 60 s no abre nada (C4)', async () => {
    const b = montar({ modo: 'no_existe' });
    await avanzar(10_000);
    const lineas = b.lineas.fuentes.length;
    b.fijarIntervalo(null);
    await avanzar(5 * 60_000);
    expect(b.lineas.fuentes).toHaveLength(lineas);
  });

  it('detener quita los oyentes: volver a primer plano o a la red ya no hace nada (C4)', async () => {
    const b = montar();
    await avanzar(10);
    const quitarDoc = vi.spyOn(document, 'removeEventListener');
    const quitarVentana = vi.spyOn(window, 'removeEventListener');
    b.canal.detener();
    // Sin fuga: cada pestaña que entra y sale de una mesa no deja oyentes colgados del documento.
    expect(quitarDoc.mock.calls.map((c) => c[0]).sort()).toEqual(['freeze', 'resume', 'visibilitychange']);
    expect(quitarVentana.mock.calls.map((c) => c[0]).sort()).toEqual(['online', 'pagehide', 'pageshow']);
    quitarDoc.mockRestore();
    quitarVentana.mockRestore();
    const n = b.lecturas.length;
    ocultar(true);
    ocultar(false);
    window.dispatchEvent(new Event('pageshow'));
    document.dispatchEvent(new Event('resume'));
    window.dispatchEvent(new Event('online'));
    await avanzar(MIN);
    expect(b.lecturas).toHaveLength(n);
    expect(b.lineas.fuentes).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('ronda 2 de revisión', () => {
  // @ac AC-40.6
  it('tras «reemplazada», un online lee pero no reabre la línea antes del reintento de 60 s (E)', async () => {
    const b = montar();
    await avanzar(10);
    b.lineas.terminar('reemplazada');
    await avanzar(2000);
    const n = b.lecturas.length;
    for (const evento of ['online', 'pageshow']) window.dispatchEvent(new Event(evento));
    document.dispatchEvent(new Event('resume'));
    await avanzar(10);
    expect(b.lecturas).toHaveLength(n + 1);
    expect(b.lineas.fuentes).toHaveLength(1);
    expect(b.canal.modo).toBe('degradado');
    await avanzar(55_000);
    expect(b.lineas.fuentes).toHaveLength(1);
    await avanzar(5000);
    expect(b.lineas.fuentes).toHaveLength(2); // el reintento de 60 s
    expect(b.canal.modo).toBe('linea');
  });

  // @ac AC-40.6
  it('tras «reemplazada», volver a tener delante esta pestaña reabre la línea en el acto (E)', async () => {
    const b = montar();
    await avanzar(10);
    b.lineas.terminar('reemplazada');
    await avanzar(2000);
    ocultar(true);
    ocultar(false);
    await avanzar(10);
    expect(b.lineas.fuentes).toHaveLength(2);
    expect(b.canal.modo).toBe('linea');
  });

  it('tras «reemplazada», resume después de freeze sigue sondeando y reintenta a los 60 s (E)', async () => {
    const b = montar();
    await avanzar(10);
    b.lineas.terminar('reemplazada');
    await avanzar(2000);
    document.dispatchEvent(new Event('freeze'));
    document.dispatchEvent(new Event('resume'));
    const n = b.lecturas.length;
    await avanzar(10_000);
    expect(b.lecturas.length).toBeGreaterThanOrEqual(n + 3);
    await avanzar(55_000);
    expect(b.canal.modo).toBe('linea');
  });

  // @ac AC-40.6
  it('el reintento de 60 s no abre una línea si la página está oculta aunque no llegara visibilitychange (F)', async () => {
    const b = montar({ modo: 'no_existe' });
    await avanzar(10_000);
    const lineas = b.lineas.fuentes.length;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    await avanzar(2 * MIN);
    expect(b.lineas.fuentes).toHaveLength(lineas);
  });
});

describe('la línea vuelve con una lectura fallida pendiente (T-4.56)', () => {
  // @ac AC-40.5
  it('el hola lee aunque la versión sea la misma: el sondeo se apagó y nadie más volvería a pedirla', async () => {
    const b = montar({ latidoConVersion: true });
    await avanzar(10);
    b.fallarSiempre({ tipo: 'fallo', reintentarEnS: null });
    b.lineas.cambiarModo('no_existe');
    b.lineas.cortar();
    await avanzar(100_000);
    expect(b.canal.modo).toBe('degradado');
    b.lineas.cambiarModo('normal'); // vuelve la línea; las lecturas aún fallan
    for (let i = 0; i < 140 && b.canal.modo !== 'linea'; i++) await avanzar(500);
    expect(b.canal.modo).toBe('linea');
    const n = b.lecturas.length;
    b.fallarSiempre(null);
    for (let i = 0; i < 12; i++) {
      b.lineas.latir();
      await avanzar(25_000);
    }
    expect(b.lecturas.length).toBe(n + 1); // la que faltaba, y ninguna más
  });

  // @ac AC-40.2
  // @ac AC-40.5
  it('si algo cambió durante el corte y esa lectura cae en un worker atrasado, repite a los 300 ms', async () => {
    const b = montar({ latidoConVersion: true, azar: 0 });
    await avanzar(10);
    b.fallarSiempre({ tipo: 'fallo', reintentarEnS: null });
    b.lineas.cambiarModo('no_existe');
    b.lineas.cortar();
    await avanzar(100_000);
    b.subirVersionSinAviso(); // entró una comanda sin que este aparato se enterara
    b.fallarSiempre(null);
    b.forzar(...Array<Lectura>(20).fill({ tipo: 'fallo', reintentarEnS: null }));
    b.lineas.cambiarModo('colgada'); // el hola lo manda la prueba
    let f = b.lineas.fuentes.at(-1)!;
    for (let i = 0; i < 140 && b.lineas.fuentes.at(-1) === f; i++) await avanzar(500);
    f = b.lineas.fuentes.at(-1)!;
    b.forzadas.length = 0;
    b.forzar({ tipo: 'ok', etag: '"v1"' }); // la lectura del hola cae en el worker atrasado
    const n = b.lecturas.length;
    f.conectar();
    f.emitir({ evento: 'hola', etag: b.etagVigente(), ventana_reconexion_s: 5 });
    await avanzar(10);
    expect(b.canal.modo).toBe('linea');
    expect(b.lecturas).toHaveLength(n + 1);
    await avanzar(300);
    expect(b.lecturas).toHaveLength(n + 2); // sin la repetición, la comanda espera al latido (25 s)
    await avanzar(5000);
    expect(b.lecturas).toHaveLength(n + 2);
  });
});

describe('ronda 3 de revisión (code-review del PR 54)', () => {
  const oculta = (si: boolean) => Object.defineProperty(document, 'hidden', { configurable: true, get: () => si });

  // @ac AC-40.7
  it('una lectura fallida con la línea viva y latido con versión se reintenta con retroceso (1)', async () => {
    const b = montar({ latidoConVersion: true });
    await avanzar(10);
    b.forzar({ tipo: 'fallo', reintentarEnS: null });
    window.dispatchEvent(new Event('online'));
    await avanzar(10);
    const n = b.lecturas.length;
    b.lineas.latir(); // mismo ETag: no lee
    await avanzar(2500);
    expect(b.lecturas).toHaveLength(n);
    await avanzar(600);
    expect(b.lecturas).toHaveLength(n + 1); // a los 3 s
    await avanzar(5 * MIN);
    expect(b.lecturas).toHaveLength(n + 1); // ya leyó bien: nada más
  });

  // @ac AC-40.7
  it('el reintento tras un 429 respeta Retry-After (1)', async () => {
    const b = montar({ latidoConVersion: true });
    await avanzar(10);
    b.forzar({ tipo: 'fallo', reintentarEnS: 20 });
    window.dispatchEvent(new Event('online'));
    await avanzar(10);
    const n = b.lecturas.length;
    await avanzar(19_500);
    expect(b.lecturas).toHaveLength(n);
    await avanzar(600);
    expect(b.lecturas).toHaveLength(n + 1);
  });

  // @ac AC-40.2
  it('una lectura de vuelta que cae en el worker atrasado no cancela la repetición de la versión anunciada (a)', async () => {
    const b = montar({ azar: 0 });
    await avanzar(10);
    b.forzar({ tipo: 'ok', etag: '"v1"' }, { tipo: 'ok', etag: '"v1"' });
    b.escribir(); // anuncia "v2"; la lectura cae en el worker atrasado
    await avanzar(100);
    const n = b.lecturas.length;
    window.dispatchEvent(new Event('online')); // otra lectura, sin anunciado, también atrasada
    await avanzar(10);
    expect(b.lecturas).toHaveLength(n + 1);
    await avanzar(300);
    expect(b.lecturas).toHaveLength(n + 2); // la repetición de "v2" sigue en pie
    expect(b.lecturas.at(-1)).toBe('"v1"');
  });

  // @ac AC-40.2
  it('la primera lectura tras el hola cae en un worker atrasado: repite una vez a los 300 ms (G)', async () => {
    const b = montar({ modo: 'colgada', azar: 0 }); // el hola lo manda la prueba
    await avanzar(10);
    b.lineas.fuentes[0]!.conectar();
    b.forzar({ tipo: 'ok', etag: '"v0"' });
    b.lineas.fuentes[0]!.emitir({ evento: 'hola', etag: '"v1"', ventana_reconexion_s: 5 });
    await avanzar(10);
    expect(b.lecturas).toEqual([null]);
    await avanzar(300);
    expect(b.lecturas).toEqual([null, '"v0"']);
    await avanzar(5000);
    expect(b.lecturas).toHaveLength(2);
  });

  // @ac AC-40.2
  it('si la lectura trae otra versión que la anunciada (de otro worker), repite una vez y no más (G)', async () => {
    const b = montar({ azar: 0 });
    await avanzar(10);
    b.subirVersionSinAviso();
    b.subirVersionSinAviso(); // el servidor va en "v3"
    b.forzar({ tipo: 'ok', etag: '"v2"' }); // la lectura cae en un worker que va en "v2"
    b.lineas.avisar('"v3"');
    await avanzar(10);
    expect(b.lecturas).toEqual([null, '"v1"']);
    await avanzar(300);
    expect(b.lecturas).toEqual([null, '"v1"', '"v2"']);
    await avanzar(5000);
    expect(b.lecturas).toHaveLength(3);
  });

  // @ac AC-40.6
  it('el retroceso entre intentos y la espera del corte masivo no abren nada con la página oculta (c)', async () => {
    const b = montar({ modo: 'no_existe' });
    await avanzar(10); // primer intento fallido; el segundo espera 1 s
    oculta(true);
    await avanzar(5000);
    expect(b.lineas.fuentes).toHaveLength(1);
    oculta(false);

    const c = montar({ ventanaReconexionS: 40, azar: 0.5 });
    await avanzar(31_000);
    const n = c.lecturas.length;
    const lineas = c.lineas.fuentes.length;
    c.lineas.cortar('rechazar');
    oculta(true);
    await avanzar(30_000);
    expect(c.lecturas).toHaveLength(n);
    expect(c.lineas.fuentes).toHaveLength(lineas);
  });
});

/**
 * La línea sigue abierta y no dice nada: la red se cayó sin cerrarla, o hay algo en medio que se la quedó (T-4.89). El
 * servidor late tras 25 s sin mandar otra cosa, así que 40 s de silencio no los da una línea sana.
 */
describe('la línea que se queda callada (T-4.89)', () => {
  const HOLA: MensajeLinea = { evento: 'hola', etag: '"v1"', ventana_reconexion_s: 5 };
  /** Una línea a mano: sólo dice lo que la prueba le manda, y nunca late sola. */
  async function aMano(op: OpcionesBanco = {}) {
    const b = montar({ azar: 0, ...op, modo: 'colgada' });
    await avanzar(10);
    const f = b.lineas.fuentes[0]!;
    f.conectar();
    f.emitir(HOLA);
    await avanzar(10);
    return { b, f };
  }
  const abiertas = (b: ReturnType<typeof montar>) => b.lineas.fuentes.filter((f) => !f.cerrada).length;

  // La única fuente de los 25 s es el servidor (`LATIDO_ADR_S`): los publica en el contrato, y `sincronizar` (y su job en
  // la CI) impide que el JSON quede atrás. Si uno de los dos números cambia solo, esto falla.
  // @ac AC-40.13
  it('el plazo es el silencio más largo de una línea sana, el que publica el contrato, más 15 s de margen', () => {
    const latido = (contrato.components.schemas.Latido as Record<string, unknown>)['x-tras-silencio-s'];
    expect(latido).toBe(25);
    expect(PLAZO_SILENCIO_MS).toBe((Number(latido) + 15) * 1000);
    expect(LATIDO_MS).toBe(Number(latido) * 1000); // el servidor simulado late cuando el de verdad
  });

  // @ac AC-40.13
  it('calla después de un latido: a los 40 s lee, y ve lo que cambió, y abre otra', async () => {
    const b = montar({ latidoConVersion: true, azar: 0 });
    await avanzar(25_010);
    expect(b.lineas.enviados().map((m) => m.evento)).toEqual(['hola', 'latido']);
    b.lineas.callar();
    b.escribir(); // el aviso sale y no llega
    await avanzar(39_900);
    expect(b.lecturas).toEqual([null]);
    await avanzar(200);
    expect(b.lecturas).toEqual([null, '"v1"']);
    expect(b.esperadas.at(-1)).toBeNull(); // no nace de un aviso: no espera ninguna versión
    expect(b.lineas.fuentes[0]!.cerrada).toBe(true);
    await avanzar(1000);
    expect(b.canal.modo).toBe('linea');
    await avanzar(5 * MIN);
    expect(b.lineas.fuentes).toHaveLength(2);
    expect(b.lecturas).toHaveLength(2); // una sola lectura: el `hola` de la nueva ya no trae nada que leer
  });

  // @ac AC-40.13
  it.each<[string, MensajeLinea]>([
    ['un `hola`', HOLA],
    ['un `cambio`', { evento: 'cambio', etag: '"v1"' }],
    ['un latido con versión', { evento: 'latido', etag: '"v1"' }],
    ['un latido sin versión', { evento: 'latido', etag: null }],
  ])('%s reinicia el plazo, y sólo hasta 40 s después', async (_nombre, mensaje) => {
    const { f } = await aMano();
    for (let i = 0; i < 3; i += 1) {
      await avanzar(39_000);
      expect(f.cerrada).toBe(false);
      f.emitir(mensaje);
    }
    await avanzar(39_900);
    expect(f.cerrada).toBe(false);
    await avanzar(200);
    expect(f.cerrada).toBe(true);
  });

  // @ac AC-40.13
  it('un mensaje que este código no entiende también dice que la línea vive', async () => {
    const { f } = await aMano();
    await avanzar(39_000);
    f.emitirCrudo('cambio', '{"evento":"cambio","version":7}');
    await avanzar(39_000);
    expect(f.cerrada).toBe(false);
  });

  // @ac AC-40.13
  // @ac AC-40.4
  it('la que el navegador reconecta tras el cierre programado y no manda `hola` se da por caída', async () => {
    const b = montar({ latidoConVersion: true, azar: 0 });
    await avanzar(9 * MIN);
    b.lineas.cambiarModo('colgada');
    b.lineas.cortar('cortar');
    b.subirVersionSinAviso();
    await avanzar(14_900);
    expect(b.lecturas).toHaveLength(1);
    expect(b.lineas.fuentes[0]!.cerrada).toBe(false);
    await avanzar(200);
    expect(b.lineas.fuentes[0]!.cerrada).toBe(true);
    expect(b.lecturas).toHaveLength(2);
    b.lineas.cambiarModo('normal');
    await avanzar(MIN);
    expect(b.canal.modo).toBe('linea');
    expect(b.lecturas).toHaveLength(2);
  });

  // @ac AC-40.13
  // @ac AC-40.4
  it('el plazo empieza otra vez cuando el navegador la reconecta: no le descuenta lo que llevaba callada', async () => {
    const { b, f } = await aMano({ latidoConVersion: true });
    for (let i = 0; i < 24; i += 1) {
      await avanzar(20_000);
      f.emitir({ evento: 'latido', etag: '"v1"' });
    }
    await avanzar(30_000); // se perdió un latido y justo entonces el servidor la cierra
    f.cortar();
    await avanzar(12_000); // la red va lenta: el `hola` llega 42 s después del último mensaje
    expect(f.cerrada).toBe(false);
    f.conectar();
    f.emitir(HOLA);
    await avanzar(1000);
    expect(b.canal.modo).toBe('linea');
    expect(b.lecturas).toHaveLength(1);
    expect(b.lineas.fuentes).toHaveLength(1);
  });

  // @ac AC-40.13
  // @ac AC-40.4
  it('siempre espera al azar dentro de la ventana del servidor antes de leer', async () => {
    const b = montar({ latidoConVersion: true, ventanaReconexionS: 40, azar: 0.5 });
    await avanzar(25_010);
    b.lineas.callar();
    await avanzar(40_000 + 19_900);
    expect(b.lineas.fuentes[0]!.cerrada).toBe(true);
    expect(b.lecturas).toHaveLength(1);
    await avanzar(200);
    expect(b.lecturas).toHaveLength(2);
  });

  // @ac AC-40.13
  // @ac AC-40.5
  it('la que saluda y calla tres veces pasa a preguntar, y ya no deja de preguntar mientras la línea no diga algo más', async () => {
    const b = montar({ modo: 'muda', latidoConVersion: true, azar: 0 });
    await avanzar(2 * MIN);
    expect(b.canal.modo).not.toBe('degradado');
    expect(b.lineas.fuentes).toHaveLength(3);
    await avanzar(10_000);
    expect(b.canal.modo).toBe('degradado');
    // Cada 60 s prueba otra línea, que saluda y vuelve a callarse: mientras tanto se sigue preguntando cada 3 s.
    let sinPreguntar = 0;
    for (let i = 0; i < 100; i += 1) {
      const n = b.lecturas.length;
      await avanzar(3100);
      if (b.lecturas.length === n) sinPreguntar += 1;
    }
    expect(sinPreguntar).toBe(0);
    expect(b.lineas.fuentes.length).toBeGreaterThanOrEqual(5);
    // La red se compuso: con el primer latido de la línea nueva se deja de preguntar.
    b.lineas.cambiarModo('normal');
    await avanzar(2 * MIN);
    expect(b.canal.modo).toBe('linea');
    const n = b.lecturas.length;
    await avanzar(50_000);
    expect(b.lecturas).toHaveLength(n);
  });

  // @ac AC-40.13
  // @ac AC-40.5
  it('el primer mensaje que no es `hola` la da por buena: la cuenta de tres empieza otra vez', async () => {
    const b = montar({ modo: 'muda', azar: 0 });
    await avanzar(80_000); // calló una vez y va por la segunda
    b.lineas.cambiarModo('normal');
    await avanzar(MIN); // la tercera late
    expect(b.canal.modo).toBe('linea');
    b.lineas.cambiarModo('muda');
    b.lineas.callar();
    await avanzar(100_000); // y se calla dos veces más
    expect(b.canal.modo).not.toBe('degradado');
    await avanzar(MIN);
    expect(b.canal.modo).toBe('degradado');
  });

  /** Dos intentos que no conectan y, al tercero, una línea sana. */
  async function dosFallosYUnaSana(op: OpcionesBanco = {}) {
    const b = montar({ modo: 'no_existe', latidoConVersion: true, azar: 0, ...op });
    while (b.lineas.fuentes.length < 2) await avanzar(100);
    b.lineas.cambiarModo('normal');
    while (b.lineas.abiertas().length === 0) await avanzar(100);
    expect(b.lineas.fuentes).toHaveLength(3);
    return b;
  }

  // @ac AC-40.13
  // @ac AC-40.5
  it('un silencio tras una hora sana es el primer fallo, no el tercero: los de antes de esa hora ya no van seguidos', async () => {
    const b = await dosFallosYUnaSana();
    await avanzar(60 * MIN);
    b.lineas.cambiarModo('muda');
    b.lineas.callar();
    await avanzar(41_000);
    expect(b.canal.modo).toBe('linea');
    expect(b.lineas.fuentes).toHaveLength(4);
    await avanzar(42_000); // la que abrió saluda y calla: el segundo
    expect(b.canal.modo).not.toBe('degradado');
    await avanzar(43_000);
    expect(b.canal.modo).toBe('degradado');
  });

  // @ac AC-40.13
  // @ac AC-40.5
  it('la que habló, se cerró a su hora, volvió a saludar y calló también vivió sana: los dos de antes no cuentan', async () => {
    const b = await dosFallosYUnaSana();
    await avanzar(9 * MIN);
    b.lineas.cambiarModo('muda');
    b.lineas.cortar('cortar'); // el cierre programado: el navegador la reconecta y ella saluda
    await avanzar(3010 + 40_100);
    expect(b.lineas.fuentes[2]!.cerrada).toBe(true);
    await avanzar(2000);
    expect(b.canal.modo).toBe('linea');
    expect(b.lineas.fuentes).toHaveLength(4);
  });

  // @ac AC-40.13
  // @ac AC-40.5
  it('la que sólo saludó y calló no vivió sana: con dos intentos fallidos antes, es el tercero', async () => {
    const b = await dosFallosYUnaSana({ modo: 'no_existe' });
    b.lineas.callar();
    await avanzar(41_000);
    expect(b.canal.modo).toBe('degradado');
  });

  // @ac AC-40.13
  // @ac AC-40.5
  it('la que dice algo que no se entiende y calla, tres veces, también pasa a preguntar', async () => {
    const b = montar({ modo: 'colgada', azar: 0 });
    for (let i = 0; i < 3; i += 1) {
      while (b.lineas.fuentes.length <= i) await avanzar(100);
      const f = b.lineas.fuentes[i]!;
      f.conectar();
      f.emitir(HOLA);
      await avanzar(1000);
      f.emitirCrudo('cambio', '{"evento":"cambio","version":7}');
      await avanzar(40_100);
    }
    expect(b.canal.modo).toBe('degradado');
  });

  // @ac AC-40.5
  it('una línea que vivió más de 30 s pone la cuenta en cero: hacen falta otros tres fallos', async () => {
    const b = await dosFallosYUnaSana();
    await avanzar(31_000);
    b.lineas.cambiarModo('no_existe');
    b.lineas.cortar('rechazar');
    while (b.lineas.fuentes.length < 5) await avanzar(10); // dos más que no conectan
    await avanzar(100);
    expect(b.canal.modo).not.toBe('degradado');
    await avanzar(10_000);
    expect(b.canal.modo).toBe('degradado');
    expect(b.lineas.fuentes).toHaveLength(6);
  });

  // @ac AC-40.13
  // @ac AC-40.5
  it('la nueva que habla vuelve a ser de fiar: si luego se pasa a preguntar por otra cosa, el `hola` basta para dejarlo', async () => {
    const b = montar({ latidoConVersion: true, azar: 0 });
    await avanzar(25_010);
    b.lineas.callar();
    await avanzar(41_000);
    expect(b.lineas.fuentes).toHaveLength(2);
    await avanzar(25_010); // la nueva late
    b.lineas.cambiarModo('no_existe');
    b.lineas.cortar('rechazar');
    await avanzar(20_000);
    expect(b.canal.modo).toBe('degradado');
    b.lineas.cambiarModo('muda');
    await avanzar(MIN);
    expect(b.canal.modo).toBe('linea');
    const n = b.lecturas.length;
    await avanzar(10_000);
    expect(b.lecturas).toHaveLength(n);
  });

  describe('la lectura que falló mientras la línea no era de fiar', () => {
    const FALLO: Lectura = { tipo: 'fallo', reintentarEnS: null };
    /** Calla una línea, las lecturas fallan y se pasa a preguntar; la siguiente línea ya saludó y las lecturas siguen fallando. */
    async function preguntandoConFallos(op: OpcionesBanco = {}) {
      const b = montar({ latidoConVersion: true, azar: 0, ...op });
      await avanzar(25_010);
      b.fallarSiempre(FALLO);
      b.lineas.callar();
      await avanzar(41_000);
      expect(b.canal.modo).toBe('degradado');
      while (b.lineas.abiertas().length === 0) await avanzar(100);
      await avanzar(20_000);
      expect(b.canal.modo).toBe('degradado');
      return b;
    }

    // @ac AC-40.13
    // @ac AC-40.5
    it('el primer latido deja de preguntar y lee, aunque traiga la misma versión: si no, nadie más volvería a leer', async () => {
      const b = await preguntandoConFallos();
      b.fallarSiempre(null);
      const n = b.lecturas.length;
      while (b.canal.modo === 'degradado') await avanzar(100);
      await avanzar(10);
      expect(b.lecturas).toHaveLength(n + 1);
      expect(b.esperadas.at(-1)).toBe('"v1"'); // y dice cuál espera: la contesta cualquier worker
      await avanzar(5 * MIN);
      expect(b.lecturas).toHaveLength(n + 1); // y ya está al día
    });

    // @ac AC-40.5
    it('mientras se sigue preguntando, un mensaje de la línea no pide otra lectura: el fallo lo reintenta el sondeo', async () => {
      const b = montar({ modo: 'no_existe', latidoConVersion: true, azar: 0, intervalo: 5000 });
      while (b.canal.modo !== 'degradado') await avanzar(100);
      b.lineas.cambiarModo('colgada');
      const intentos = b.lineas.fuentes.length;
      while (b.lineas.fuentes.length === intentos) await avanzar(100);
      b.forzar(FALLO);
      const n = b.lecturas.length;
      while (b.lecturas.length === n) await avanzar(100);
      const linea = b.lineas.fuentes.at(-1)!;
      linea.conectar();
      linea.emitir({ evento: 'latido', etag: b.etagVigente() }); // todavía sin su `hola`: no apaga el sondeo
      await avanzar(5500);
      expect([linea.cerrada, b.canal.modo]).toEqual([false, 'degradado']);
      expect(b.lecturas).toHaveLength(n + 1);
      await avanzar(1000); // a los 6 s, el sondeo
      expect(b.lecturas).toHaveLength(n + 2);
    });

    // @ac AC-40.13
    it('si esa lectura también falla, se reintenta con retroceso hasta que sale', async () => {
      const b = await preguntandoConFallos();
      while (b.canal.modo === 'degradado') await avanzar(100);
      const n = b.lecturas.length;
      await avanzar(2 * MIN);
      expect(b.canal.modo).toBe('linea');
      expect(b.lecturas.length).toBeGreaterThan(n);
      b.fallarSiempre(null);
      await avanzar(MIN);
      const m = b.lecturas.length;
      await avanzar(5 * MIN);
      expect(b.lecturas).toHaveLength(m);
    });

    // @ac AC-40.13
    // @ac AC-40.5
    it('si el servidor pidió esperar, el primer latido no se lo salta: se lee cuando dijo', async () => {
      const b = montar({ modo: 'muda', latidoConVersion: true, azar: 0 });
      while (b.canal.modo !== 'degradado') await avanzar(100);
      b.lineas.cambiarModo('normal');
      while (b.lineas.abiertas().length === 0) await avanzar(100);
      await avanzar(10_000);
      b.forzar({ tipo: 'fallo', reintentarEnS: 60 }); // un 429 mientras pregunta
      const n = b.lecturas.length;
      while (b.lecturas.length === n) await avanzar(100);
      const dijo = Date.now();
      while (b.canal.modo === 'degradado') await avanzar(100);
      expect(Date.now() - dijo).toBeLessThan(20_000);
      await avanzar(dijo + 59_800 - Date.now());
      expect(b.lecturas).toHaveLength(n + 1);
      await avanzar(20_000);
      expect(b.lecturas).toHaveLength(n + 2);
      expect(b.esperadas.at(-1)).toBe('"v1"'); // la última que dijo la línea
      await avanzar(5 * MIN);
      expect(b.lecturas).toHaveLength(n + 2);
    });

    // @ac AC-40.13
    // @ac AC-40.5
    it('con la cuenta pagada, un fallo se reintenta hasta que una contesta, y ahí se deja de preguntar', async () => {
      const b = montar({ latidoConVersion: true, azar: 0, intervalo: null });
      await avanzar(25_010);
      b.lineas.callar();
      b.forzar(FALLO, FALLO);
      await avanzar(40_100);
      expect(b.lecturas).toHaveLength(2);
      await avanzar(60 * MIN);
      expect(b.lecturas).toHaveLength(4); // otra que falla y la que contesta
      expect(b.forzadas).toHaveLength(0);
    });

    // @ac AC-40.5
    it('con la cuenta pagada y las lecturas buenas, al quedarse sin línea no se pregunta nada', async () => {
      const b = montar({ modo: 'no_existe', azar: 0, intervalo: null });
      while (b.canal.modo !== 'degradado') await avanzar(100);
      const n = b.lecturas.length;
      await avanzar(60 * MIN);
      expect(b.lecturas).toHaveLength(n);
    });

    // @ac AC-40.13
    // @ac AC-40.7
    it('si el mensaje ya pide leer, una sola lectura: la de esa versión', async () => {
      const b = await preguntandoConFallos();
      b.fallarSiempre(null);
      const n = b.lecturas.length;
      b.escribir();
      await avanzar(5000);
      expect(b.lecturas).toHaveLength(n + 1);
      expect(b.esperadas.at(-1)).toBe('"v2"');
      expect(b.canal.modo).toBe('linea');
    });

    // @ac AC-40.13
    // @ac AC-40.7
    it('con la línea sana, un latido no adelanta el reintento de una lectura que falló: respeta el `Retry-After`', async () => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(10);
      b.forzar({ tipo: 'fallo', reintentarEnS: 50 });
      window.dispatchEvent(new Event('online'));
      await avanzar(10);
      expect(b.lecturas).toHaveLength(2);
      await avanzar(49_000); // pasa un latido
      expect(b.lecturas).toHaveLength(2);
      await avanzar(1000);
      expect(b.lecturas).toHaveLength(3);
    });

    // @ac AC-40.13
    it('si lo que llega es un `fin`, no se lee', async () => {
      const b = await preguntandoConFallos();
      const n = b.lecturas.length;
      b.lineas.terminar('retirado');
      await avanzar(MIN);
      expect(b.lecturas).toHaveLength(n);
      expect(b.fines).toEqual(['retirado']);
    });
  });

  // @ac AC-40.13
  // @ac AC-40.6
  it('al volver la red, la línea muda se conserva hasta los 40 s de su último mensaje y desde ahí se cambia', async () => {
    const b = montar({ modo: 'muda', azar: 0 });
    await avanzar(30_000);
    window.dispatchEvent(new Event('online'));
    await avanzar(10);
    expect(b.lineas.fuentes).toHaveLength(1);
    vi.setSystemTime(Date.now() + 11_000); // durmió: el reloj corrió y los temporizadores no
    window.dispatchEvent(new Event('pageshow'));
    await avanzar(10);
    expect(b.lineas.fuentes).toHaveLength(2);
  });

  // @ac AC-40.5
  it('una línea que dice algo y se corta enseguida, tres veces, también pasa a preguntar: el silencio no cambió esa cuenta', async () => {
    const b = montar({ azar: 0 });
    for (let i = 0; i < 3; i += 1) {
      while (b.lineas.abiertas().length === 0) await avanzar(100);
      b.escribir();
      await avanzar(2000);
      b.lineas.cortar('rechazar');
      await avanzar(10);
    }
    expect(b.canal.modo).toBe('degradado');
  });

  // @ac AC-40.13
  // @ac AC-40.5
  it('una línea nueva que sólo saluda y calla no hereda que la de antes había hablado: suma otro fallo', async () => {
    const b = montar({ azar: 0 });
    await avanzar(10);
    b.escribir(); // ésta sí habló
    await avanzar(10);
    b.lineas.cambiarModo('muda');
    b.lineas.cortar('rechazar'); // y se cortó enseguida: el primer fallo
    await avanzar(1100);
    expect(b.lineas.fuentes).toHaveLength(2);
    b.lineas.cambiarModo('no_existe');
    await avanzar(40_000); // la segunda saludó y calló: el segundo
    await avanzar(5000); // y la tercera ni conecta
    expect(b.canal.modo).toBe('degradado');
    expect(b.lineas.fuentes).toHaveLength(3);
  });

  // @ac AC-40.13
  // @ac AC-40.6
  it('oculta no cuenta nada; al volver, una lectura, una línea y el plazo desde cero', async () => {
    const b = montar({ latidoConVersion: true, azar: 0 });
    await avanzar(25_010);
    b.lineas.callar();
    await avanzar(39_000);
    ocultar(true);
    expect(vi.getTimerCount()).toBe(0);
    await avanzar(10 * MIN);
    expect(b.lecturas).toHaveLength(1);
    b.lineas.cambiarModo('muda');
    ocultar(false);
    await avanzar(39_900);
    expect(b.lecturas).toHaveLength(2);
    expect(b.lineas.fuentes).toHaveLength(2);
    expect(b.lineas.fuentes[1]!.cerrada).toBe(false);
    await avanzar(200);
    expect(b.lineas.fuentes[1]!.cerrada).toBe(true); // 40 s de ésta, no lo que le quedaba a la de antes
  });

  // @ac AC-40.13
  // @ac AC-40.5
  it('volver a la app le devuelve la confianza: si luego falla y pasa a preguntar, el `hola` basta para dejar de hacerlo', async () => {
    const b = montar({ latidoConVersion: true, azar: 0 });
    await avanzar(25_010);
    b.lineas.callar();
    b.lineas.cambiarModo('no_existe');
    await avanzar(40_100);
    ocultar(true);
    ocultar(false);
    await avanzar(20_000);
    expect(b.canal.modo).toBe('degradado');
    b.lineas.cambiarModo('muda');
    await avanzar(60_000);
    expect(b.canal.modo).toBe('linea');
    const n = b.lecturas.length;
    await avanzar(10_000);
    expect(b.lecturas).toHaveLength(n);
  });

  // @ac AC-40.6
  it('oculta mientras espera al azar: no lee, y al volver una lectura y una línea', async () => {
    const b = montar({ latidoConVersion: true, ventanaReconexionS: 40, azar: 0.5 });
    await avanzar(25_010);
    b.lineas.callar();
    await avanzar(50_000);
    expect(abiertas(b)).toBe(0);
    ocultar(true);
    expect(vi.getTimerCount()).toBe(0);
    await avanzar(5 * MIN);
    expect(b.lecturas).toHaveLength(1);
    ocultar(false);
    await avanzar(MIN);
    expect(b.lecturas).toHaveLength(2);
    expect(b.lineas.fuentes).toHaveLength(2);
  });

  // @ac AC-40.13
  // @ac AC-40.6
  it('vuelve la red mientras espera al azar: lee y abre en el acto, y nada más', async () => {
    const b = montar({ latidoConVersion: true, ventanaReconexionS: 40, azar: 0.5 });
    await avanzar(25_010);
    b.lineas.callar();
    await avanzar(50_000);
    window.dispatchEvent(new Event('online'));
    await avanzar(10);
    expect(b.canal.modo).toBe('linea');
    await avanzar(MIN);
    expect(b.lecturas).toHaveLength(2);
    expect(b.lineas.fuentes).toHaveLength(2);
  });

  describe('el reloj del teléfono', () => {
    const HORA = 60 * MIN;
    const relojes: [string, () => void][] = [
      ['detenido', () => void vi.spyOn(Date, 'now').mockReturnValue(Date.now())],
      ['adelantado una hora', () => vi.setSystemTime(Date.now() + HORA)],
      ['atrasado una hora', () => vi.setSystemTime(Date.now() - HORA)],
    ];
    afterEach(() => vi.restoreAllMocks());

    // @ac AC-40.13
    it.each(relojes)('%s: la línea callada cae a los 40 s, con una lectura y una línea', async (_nombre, mover) => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(25_010);
      b.lineas.callar();
      await avanzar(20_000);
      mover();
      await avanzar(19_900);
      expect(b.lineas.fuentes[0]!.cerrada).toBe(false);
      await avanzar(200);
      expect(b.lineas.fuentes[0]!.cerrada).toBe(true);
      await avanzar(MIN);
      expect(b.lecturas).toHaveLength(2);
      expect(b.lineas.fuentes).toHaveLength(2);
    });

    // @ac AC-40.13
    // @ac AC-40.7
    it.each(relojes)('%s: la línea sana no se toca', async (_nombre, mover) => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(20_000);
      mover();
      await avanzar(5 * MIN);
      expect(b.lecturas).toHaveLength(1);
      expect(b.lineas.fuentes).toHaveLength(1);
    });

    // El teléfono durmió con la página a la vista y sin avisar que se ocultaba: los temporizadores no corrieron y el reloj
    // sí. La línea que dejó abierta ya no es de fiar.
    // @ac AC-40.13
    // @ac AC-40.6
    it('despierta tras una hora y vuelve la red: una lectura y una línea nueva, sin esperar otros 40 s', async () => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(25_010);
      b.lineas.callar();
      vi.setSystemTime(Date.now() + HORA);
      window.dispatchEvent(new Event('online'));
      await avanzar(10);
      expect(b.lineas.fuentes[0]!.cerrada).toBe(true);
      expect(b.canal.modo).toBe('linea');
      await avanzar(2 * MIN);
      expect(b.lecturas).toHaveLength(2);
      expect(b.lineas.fuentes).toHaveLength(2);
    });

    // @ac AC-40.13
    // @ac AC-40.5
    it('si el reloj retrocede con la línea sana, su silencio sigue siendo el primer fallo', async () => {
      const b = await dosFallosYUnaSana();
      await avanzar(60 * MIN);
      vi.setSystemTime(Date.now() - HORA - MIN); // antes de que saludara
      await avanzar(26_000); // y late
      b.lineas.callar();
      await avanzar(42_000);
      expect(b.lineas.fuentes[2]!.cerrada).toBe(true);
      expect(b.canal.modo).toBe('linea');
      expect(b.lineas.fuentes).toHaveLength(4);
    });

    // @ac AC-40.6
    it('si el reloj retrocede con la app oculta, al volver se lee y se abre la línea igual', async () => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(5000);
      window.dispatchEvent(new Event('online')); // hubo una vuelta antes
      await avanzar(1000);
      ocultar(true);
      vi.setSystemTime(Date.now() - HORA);
      ocultar(false);
      await avanzar(1100);
      expect(b.canal.modo).toBe('linea');
    });
  });
});

describe('una lectura que falló no se adelanta ni se olvida (T-4.95)', () => {
  const FALLO: Lectura = { tipo: 'fallo', reintentarEnS: null };
  /** Anota a qué hora sale cada lectura desde ahora, en segundos desde la primera, durante `ms`. */
  async function horas(b: ReturnType<typeof montar>, ms: number) {
    const salieron: number[] = [];
    let vistas = b.lecturas.length;
    const inicio = Date.now();
    for (let t = 0; t < ms; t += 100) {
      await avanzar(100);
      for (; vistas < b.lecturas.length; vistas++) salieron.push(Date.now() - inicio);
    }
    return salieron.map((x) => Math.round(x / 1000));
  }

  describe('la que hizo la pantalla por su cuenta (`fallida`)', () => {
    // @ac AC-40.5
    it('con la línea sana se reintenta a los 3 s, sin algo más viejo que lo que se ve, y ahí se acaba', async () => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(10);
      b.canal.fallida(null);
      expect(await horas(b, 5 * MIN)).toEqual([3]);
      expect(b.esperadas.at(-1)).toBe('"v1"');
    });

    // @ac AC-40.5
    it('si el reintento también falla, espera cada vez más, hasta 60 s', async () => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(10);
      b.fallarSiempre(FALLO);
      b.canal.fallida(null);
      expect(await horas(b, 220_000)).toEqual([3, 9, 21, 45, 93, 153, 213]);
      b.fallarSiempre(null);
      expect(await horas(b, 10 * MIN)).toHaveLength(1);
    });

    // @ac AC-40.5
    it('respeta el `Retry-After`, y ningún latido se lo salta', async () => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(10);
      b.canal.fallida(40);
      b.subirVersionSinAviso(); // el latido de los 25 s trae algo que no se ha visto, y aun así espera
      expect(await horas(b, 5 * MIN)).toEqual([40]);
      expect(b.esperadas.at(-1)).toBe('"v2"');
    });

    // @ac AC-40.5
    it('también se reintenta si el reintento de otro fallo ya no hizo falta', async () => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(10);
      b.canal.fallida(60);
      await avanzar(1000);
      b.escribir(); // el `cambio` se lee bien y quita ese reintento
      await avanzar(10);
      b.canal.fallida(null);
      expect(await horas(b, 5 * MIN)).toEqual([3]);
    });

    // @ac AC-40.2
    // @ac AC-40.5
    it('si la pantalla ya va por delante de lo que anunció su línea, pide lo que se ve y no lo anunciado', async () => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(10);
      b.forzar({ tipo: 'ok', etag: '"v9"' }, { tipo: 'ok', etag: '"v9"' });
      b.canal.pintada('"v9"'); // una acción propia, contestada por el worker que va al día
      await avanzar(1000);
      b.canal.fallida(null);
      await avanzar(3100);
      expect(b.esperadas.at(-1)).toBe('"v9"');
    });

    // @ac AC-40.2
    // @ac AC-40.5
    it('sin `Retry-After`, la repetición que estaba por salir sale a su hora', async () => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(10);
      b.forzar({ tipo: 'ok', etag: '"v1"' }); // el worker atrasado: queda una repetición a los 300 ms
      b.escribir();
      await avanzar(100);
      b.canal.fallida(null);
      const n = b.lecturas.length;
      await avanzar(400);
      expect(b.lecturas).toHaveLength(n + 1);
      expect(b.esperadas.at(-1)).toBe('"v2"');
    });

    // @ac AC-40.5
    it('con un reintento ya pendiente no lo adelanta, no lo atrasa ni pone otro', async () => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(10);
      b.fallarSiempre(FALLO);
      b.canal.fallida(null);
      await avanzar(1000);
      for (let i = 0; i < 5; i++) b.canal.fallida(null); // cinco toques más mientras el servidor no responde
      expect(await horas(b, 20_000)).toEqual([2, 8, 20]);
    });

    // @ac AC-40.5
    it('con un reintento ya pendiente, un `Retry-After` lo aplaza y no pierde la versión que esperaba', async () => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(10);
      b.forzar(FALLO);
      b.escribir(); // el aviso de la versión 2: su lectura falla y queda por reintentar
      await avanzar(1000);
      b.canal.fallida(20);
      expect(await horas(b, 5 * MIN)).toEqual([20]);
      expect(b.esperadas.at(-1)).toBe('"v2"');
    });

    // @ac AC-40.2
    // @ac AC-40.5
    it('aplazado por un `Retry-After`, sigue diciendo qué versión se ve', async () => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(10);
      b.canal.fallida(null);
      await avanzar(1000);
      b.canal.fallida(20);
      expect(await horas(b, 5 * MIN)).toEqual([20]);
      expect(b.esperadas.at(-1)).toBe('"v1"');
    });

    // @ac AC-40.5
    it('aplazarlo no reinicia ni infla el retroceso de los siguientes', async () => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(10);
      b.fallarSiempre(FALLO);
      b.canal.fallida(null);
      await avanzar(22_000); // salieron a los 3, 9 y 21 s; el siguiente, 24 s después
      b.canal.fallida(50);
      expect(await horas(b, 100_000)).toEqual([50, 98]); // y el otro, 48 s después
    });

    // @ac AC-40.5
    it('un `Retry-After` corto no acorta otro más largo que ya corría, tampoco para un latido con otra versión', async () => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(10);
      b.canal.fallida(50);
      await avanzar(1000);
      b.canal.fallida(5);
      b.subirVersionSinAviso();
      expect(await horas(b, 5 * MIN)).toEqual([49]);
      expect(b.esperadas.at(-1)).toBe('"v2"');
    });

    // @ac AC-40.5
    it.each([1, 4, 6])('con %i fallos antes, un `Retry-After` más largo que lo que falta mueve el reintento justo hasta ahí', async (fallos) => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(10);
      b.fallarSiempre(FALLO);
      b.canal.fallida(null); // con la misma versión: sólo cuenta el retroceso
      while (b.lecturas.length < fallos) await avanzar(100);
      const espera = Math.min(3 * 2 ** (fallos - 1), 60) * 1000;
      b.fallarSiempre(null);
      await avanzar(espera - 2000); // faltan 2 s
      b.canal.fallida(20);
      expect(await horas(b, 5 * MIN)).toEqual([20]);
    });

    // @ac AC-40.5
    it.each([0, 4])('preguntando y con %i fallos antes, igual', async (fallos) => {
      const b = montar({ modo: 'no_existe', azar: 0, intervalo: 5000 });
      while (b.canal.modo !== 'degradado') await avanzar(100);
      if (fallos > 0) b.fallarSiempre(FALLO);
      const n = b.lecturas.length;
      while (b.lecturas.length < n + Math.max(fallos, 1)) await avanzar(100);
      b.fallarSiempre(null);
      await avanzar((fallos > 0 ? 3 * 2 ** fallos : 5) * 1000 - 2000); // faltan 2 s
      b.canal.fallida(20);
      expect((await horas(b, 60_000))[0]).toBe(20);
    });

    // @ac AC-40.5
    it('un reintento que sale después de lo pedido no se mueve, pero un latido con otra versión espera lo pedido', async () => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(10);
      b.fallarSiempre(FALLO);
      b.canal.fallida(null);
      while (b.lecturas.length < 6) await avanzar(100); // el siguiente, a los 60 s
      b.fallarSiempre(null);
      b.canal.fallida(40);
      b.subirVersionSinAviso();
      const [primera, ...otras] = await horas(b, 5 * MIN);
      expect(primera).toBeGreaterThanOrEqual(40); // el primer latido después de los 40 s
      expect(primera).toBeLessThan(60);
      expect(otras).toEqual([]);
    });

    // @ac AC-40.5
    // @ac AC-40.2
    it('la primera que contesta olvida lo pedido: un latido con otra versión ya no espera', async () => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(10);
      b.forzar({ tipo: 'fallo', reintentarEnS: 60 });
      b.escribir();
      await avanzar(5000);
      b.escribir(); // un `cambio` lee en el acto, y contesta
      await avanzar(10);
      b.subirVersionSinAviso();
      expect(await horas(b, 60_000)).toEqual([25]);
      expect(b.esperadas.at(-1)).toBe('"v4"');
    });

    // @ac AC-40.5
    it('un fallo que no pide esperar no olvida lo que pidió el anterior', async () => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(10);
      b.forzar({ tipo: 'fallo', reintentarEnS: 60 }, FALLO);
      b.escribir();
      await avanzar(5000);
      b.escribir(); // un `cambio` lee en el acto, y falla sin decir cuánto
      expect(b.lecturas).toHaveLength(3);
      expect(await horas(b, 5 * MIN)).toEqual([55]);
    });

    // @ac AC-40.5
    it('lo que pidió el servidor ya pasó y hay un reintento en camino: otro fallo no lo adelanta', async () => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(10);
      b.fallarSiempre(FALLO);
      b.canal.fallida(5);
      await avanzar(6000); // salió a los 5 s y falló: el siguiente, a los 11
      b.canal.fallida(null);
      expect(await horas(b, 20_000)).toEqual([5, 17]);
    });

    // @ac AC-40.5
    it('y preguntando, tampoco adelanta el sondeo', async () => {
      const b = montar({ latidoConVersion: true, azar: 0, intervalo: 45_000 });
      await avanzar(10);
      b.lineas.cambiarModo('no_existe');
      b.lineas.terminar('reemplazada');
      await avanzar(10);
      b.fallarSiempre(FALLO);
      b.canal.fallida(5);
      await avanzar(46_000); // el sondeo salió a los 45 s y falló: el siguiente, a los 90
      b.canal.fallida(null);
      expect(await horas(b, 60_000)).toEqual([44]);
    });

    /** Preguntando cada 7 s (con 5, el sondeo cae a la vez que el reintento de la línea y lee él). */
    async function preguntando(modo: 'no_existe' | 'muda') {
      const b = montar({ modo, latidoConVersion: true, azar: 0, intervalo: 7000 });
      while (b.canal.modo !== 'degradado') await avanzar(100);
      b.lineas.cambiarModo('normal');
      return b;
    }

    // @ac AC-40.5
    it('preguntando, si la línea vuelve antes del sondeo y con la misma versión, se lee', async () => {
      const b = await preguntando('no_existe');
      await avanzar(58_000); // la línea se vuelve a intentar a los 60 s, y el sondeo salió a los 56
      const n = b.lecturas.length;
      b.canal.fallida(null);
      await avanzar(3000);
      expect(b.canal.modo).toBe('linea');
      expect(b.lecturas).toHaveLength(n + 1);
      expect(await horas(b, 10 * MIN)).toEqual([]);
    });

    // @ac AC-40.5
    // @ac AC-40.13
    it.each([['en el acto', null], ['cuando el servidor pidió', 20]] as const)('y si la que vuelve tras un silencio habla antes del sondeo, se lee %s', async (_caso, pide) => {
      const b = await preguntando('muda');
      while (b.lineas.abiertas().length === 0) await avanzar(100);
      const latido = Date.now() + 25_000;
      let n = b.lecturas.length;
      while (latido - Date.now() > 6500 || b.lecturas.length === n) {
        n = b.lecturas.length;
        await avanzar(100);
        if (latido - Date.now() < 200) throw new Error('No hubo un sondeo justo antes del latido.');
      }
      n = b.lecturas.length;
      const desde = Date.now();
      b.canal.fallida(pide);
      while (b.canal.modo === 'degradado') await avanzar(100);
      if (pide === null) await avanzar(100);
      else {
        expect(b.lecturas).toHaveLength(n);
        await avanzar(desde + pide * 1000 + 200 - Date.now());
      }
      expect(b.lecturas).toHaveLength(n + 1);
      expect(await horas(b, 10 * MIN)).toEqual([]);
    });

    // @ac AC-40.5
    // @ac AC-40.13
    it.each([
      ['lo que falta de lo que pidió el servidor, no otra vez el retroceso', 0, 5],
      ['un minuto como mucho, si el reloj retrocedió', 60 * MIN, 60],
    ])('tras varios fallos, la línea que habla otra vez espera %s', async (_caso, retrocede, espera) => {
      const b = await preguntando('muda');
      b.fallarSiempre(FALLO);
      while (b.lineas.abiertas().length > 0) await avanzar(100);
      const n = b.lecturas.length;
      while (b.lecturas.length < n + 3) await avanzar(100);
      b.fallarSiempre({ tipo: 'fallo', reintentarEnS: 30 });
      while (b.lineas.abiertas().length === 0) await avanzar(100);
      const saludo = Date.now(); // con el `hola` se leyó, y el servidor pide 30 s
      b.fallarSiempre(null);
      vi.setSystemTime(Date.now() - retrocede);
      while (b.canal.modo === 'degradado') await avanzar(100); // el latido, a los 25
      expect(Math.round((Date.now() + retrocede - saludo) / 1000)).toBe(25);
      expect(await horas(b, 10 * MIN)).toEqual([espera]);
    });

    // @ac AC-40.5
    it('la repetición que estaba por salir tampoco se salta el `Retry-After`, y lo que esperaba llega', async () => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(10);
      b.forzar({ tipo: 'ok', etag: '"v1"' }); // el worker atrasado: queda una repetición a los 300 ms
      b.escribir();
      await avanzar(100);
      b.canal.fallida(20);
      // Una sola: si no hubiera quedado al día, el latido de los 25 s pediría otra.
      expect(await horas(b, 5 * MIN)).toEqual([20]);
    });

    // @ac AC-40.5
    it('tampoco si el `Retry-After` llega en una lectura del canal', async () => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(2000);
      b.forzar({ tipo: 'ok', etag: '"v1"' }, { tipo: 'fallo', reintentarEnS: 20 });
      b.escribir(); // el worker atrasado: queda una repetición a los 300 ms
      await avanzar(100);
      window.dispatchEvent(new Event('online')); // y la de volver la red choca con el límite
      await avanzar(10);
      expect(await horas(b, 5 * MIN)).toEqual([20]);
    });

    // @ac AC-40.5
    // @ac AC-40.7
    it('ni la de respaldo de una línea cuyo latido no trae versión', async () => {
      const b = montar({ latidoConVersion: false, azar: 0 });
      await avanzar(50_000); // la de respaldo sale a los 60 s de la última
      b.canal.fallida(40);
      expect(await horas(b, 60_000)).toEqual([40]);
    });

    // @ac AC-40.5
    it('preguntando, el sondeo sigue a su hora; con `Retry-After`, espera lo que pidió', async () => {
      const b = montar({ modo: 'no_existe', azar: 0, intervalo: 5000 });
      while (b.canal.modo !== 'degradado') await avanzar(100);
      const n = b.lecturas.length;
      while (b.lecturas.length === n) await avanzar(100);
      b.canal.fallida(null);
      expect(await horas(b, 12_000)).toEqual([5, 10]);
      b.canal.fallida(30);
      expect((await horas(b, 40_000))[0]).toBe(30);
    });

    // @ac AC-40.5
    it('con la cuenta pagada, que no pregunta, se reintenta hasta que una contesta', async () => {
      const b = montar({ modo: 'no_existe', azar: 0, intervalo: null });
      while (b.canal.modo !== 'degradado') await avanzar(100);
      b.canal.fallida(null);
      const n = b.lecturas.length;
      await avanzar(60 * MIN);
      expect(b.lecturas).toHaveLength(n + 1);
    });

    // @ac AC-40.6
    it('con la página oculta no deja nada programado: al volver se lee de todos modos', async () => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(10);
      ocultar(true);
      b.canal.fallida(null);
      expect(vi.getTimerCount()).toBe(0);
      ocultar(false);
      await avanzar(10);
      expect(b.lecturas).toHaveLength(2);
      expect(await horas(b, 5 * MIN)).toEqual([]);
    });

    // @ac AC-40.5
    it('con una lectura del canal en vuelo manda ésa: si contesta, no hay nada que reintentar', async () => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(10);
      const contestar = b.retener();
      b.escribir();
      await avanzar(10);
      b.canal.fallida(null);
      contestar('"v2"');
      expect(await horas(b, 5 * MIN)).toEqual([]);
    });

    it('con el canal detenido no hace nada', async () => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(10);
      b.canal.detener();
      b.canal.fallida(5);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe('preguntando, falla una lectura que no es la del sondeo', () => {
    /** Otra pestaña se quedó con la línea: ésta lee una vez y sigue preguntando, sin línea. */
    async function reemplazada(intervalo: number | null, primera?: Lectura) {
      const b = montar({ latidoConVersion: true, azar: 0, intervalo });
      await avanzar(2000);
      b.lineas.cambiarModo('no_existe');
      if (primera) b.forzar(primera);
      b.lineas.terminar('reemplazada');
      await avanzar(10);
      return b;
    }
    const vuelveLaRed = () => window.dispatchEvent(new Event('online'));

    // @ac AC-40.5
    it.each(['la que se lee al reemplazar la línea', 'la de volver la red'])('con la cuenta pagada, si falla %s se reintenta hasta que una contesta', async (cual) => {
      const alReemplazar = cual.includes('reemplazar');
      const b = await reemplazada(null, alReemplazar ? FALLO : undefined);
      if (!alReemplazar) {
        b.forzar(FALLO);
        vuelveLaRed();
        await avanzar(10);
      }
      expect(b.lecturas).toHaveLength(alReemplazar ? 2 : 3);
      b.forzar(FALLO); // el primer reintento también falla
      expect(await horas(b, 10_000)).toEqual([6]);
      expect(vi.getTimerCount()).toBe(1); // sólo el que sigue
      expect(await horas(b, 60 * MIN)).toEqual([8]); // 12 s después de ése; contesta, y ahí se acaba
      expect(vi.getTimerCount()).toBe(0);
    });

    // @ac AC-40.5
    it('con la cuenta pagada, si otra lectura contesta antes del reintento, ya no se lee', async () => {
      const b = await reemplazada(null, FALLO);
      await avanzar(2000);
      vuelveLaRed();
      await avanzar(10);
      expect(b.lecturas).toHaveLength(3);
      expect(await horas(b, 10 * MIN)).toEqual([]);
    });

    // @ac AC-40.5
    it.each([
      ['pide más de lo que falta para el sondeo: sale cuando pidió', 30, [30]],
      ['pide menos: el sondeo sigue a su hora', 3, [5, 50]],
      ['no pide nada: el sondeo sigue a su hora', null, [5, 50]],
    ])('el servidor %s', async (_caso, pide, salen) => {
      const b = await reemplazada(45_000);
      await avanzar(40_000);
      b.forzar({ tipo: 'fallo', reintentarEnS: pide });
      const n = b.lecturas.length;
      vuelveLaRed();
      expect(b.lecturas).toHaveLength(n + 1);
      expect(await horas(b, 70_000)).toEqual(salen);
    });
  });

  describe('un latido con otra versión sólo espera lo que pidió el servidor', () => {
    // @ac AC-40.5
    it('con las lecturas fallando, lee aunque el retroceso pida más; la que contesta espera la última', async () => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(10);
      b.fallarSiempre(FALLO);
      b.escribir();
      expect(await horas(b, 130_000)).toEqual([3, 9, 21, 25, 50, 75, 100, 125]);
      b.subirVersionSinAviso(); // lo de la versión 3 lo dirá un latido
      b.fallarSiempre(null);
      expect(await horas(b, 5 * MIN)).toEqual([20]);
      expect(b.esperadas.at(-1)).toBe('"v3"');
    });

    // @ac AC-40.5
    // @ac AC-13.2
    it.each([
      ['seis comandas en 24 s', 6, 90],
      ['una sola comanda y una caída larga', 1, 200],
    ])('tras una caída con %s, sane cuando sane el servidor, se lee en 25 s o menos', async (_caso, comandas, hasta) => {
      let peor = 0;
      for (let sana = 1; sana <= hasta; sana++) {
        const b = montar({ latidoConVersion: true, azar: 0 });
        await avanzar(10);
        b.fallarSiempre(FALLO);
        for (let i = 0; i < comandas; i++) {
          b.escribir();
          if (i < comandas - 1) await avanzar(24_000 / (comandas - 1));
        }
        await avanzar(sana * 1000);
        b.fallarSiempre(null);
        const desde = Date.now();
        const n = b.salieronEn.length;
        await avanzar(2 * MIN);
        expect(b.salieronEn.length).toBeGreaterThan(n);
        expect(b.esperadas[n]).toBe(b.etagVigente()); // y trae la última
        peor = Math.max(peor, b.salieronEn[n]! - desde);
        b.canal.detener();
      }
      expect(peor).toBeLessThanOrEqual(25_000);
      expect(peor).toBeGreaterThan(20_000); // si no, el retroceso ya no espera nada
    });

    // @ac AC-40.5
    it('no se salta el `Retry-After`', async () => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(10);
      b.forzar({ tipo: 'fallo', reintentarEnS: 60 });
      b.escribir();
      expect(await horas(b, 5 * MIN)).toEqual([60]);
      expect(b.esperadas.at(-1)).toBe('"v2"');
    });

    // @ac AC-40.5
    it('ni sale en cuanto falla la lectura que volaba cuando llegó; si ésa contesta, sí se lee la que dijo', async () => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(10);
      let fallar!: () => void;
      b.forzar(new Promise((r) => (fallar = () => r({ tipo: 'fallo', reintentarEnS: 20 })))); // antes del siguiente latido
      b.escribir();
      await avanzar(10);
      b.subirVersionSinAviso();
      b.lineas.latir();
      fallar();
      expect(await horas(b, 100_000)).toEqual([20]);
      expect(b.esperadas.at(-1)).toBe('"v3"');

      const contestar = b.retener();
      b.escribir();
      await avanzar(10);
      b.subirVersionSinAviso();
      b.lineas.latir();
      contestar('"v4"');
      await avanzar(10);
      expect(b.esperadas.slice(-2)).toEqual(['"v4"', '"v5"']);
    });

    // @ac AC-40.13
    // @ac AC-40.5
    it('el que devuelve la confianza a la línea tampoco, si el servidor pidió esperar y además hay otra versión', async () => {
      const b = montar({ modo: 'muda', latidoConVersion: true, azar: 0 });
      while (b.canal.modo !== 'degradado') await avanzar(100);
      b.lineas.cambiarModo('normal');
      while (b.lineas.abiertas().length === 0) await avanzar(100);
      await avanzar(10_000);
      b.forzar({ tipo: 'fallo', reintentarEnS: 60 });
      const n = b.lecturas.length;
      while (b.lecturas.length === n) await avanzar(100);
      const dijo = Date.now();
      b.subirVersionSinAviso();
      while (b.canal.modo === 'degradado') await avanzar(100); // el latido, con la versión nueva
      await avanzar(dijo + 59_800 - Date.now());
      expect(b.lecturas).toHaveLength(n + 1);
      await avanzar(400); // lo que faltaba, no otra vez los 60 s
      expect(b.esperadas.slice(n + 1)).toEqual(['"v2"']);
    });

    // @ac AC-40.2
    it.each([['solo', ''], ['después de un latido', 'antes'], ['justo antes de un latido', 'después']])('un `cambio` que llega %s con una lectura en curso sí sale en cuanto ésa falla', async (_caso, latido) => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(10);
      let fallar!: () => void;
      b.forzar(new Promise((r) => (fallar = () => r(FALLO))));
      b.escribir();
      await avanzar(10);
      if (latido === 'antes') b.lineas.latir();
      b.escribir();
      if (latido === 'después') b.lineas.latir();
      const n = b.lecturas.length;
      fallar();
      await avanzar(10);
      expect(b.lecturas).toHaveLength(n + 1);
      expect(b.esperadas.at(-1)).toBe('"v3"');
    });

    // @ac AC-40.5
    // @ac AC-40.6
    it('volver la red con una lectura en curso que falla lee en el acto', async () => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(2000);
      let fallar!: () => void;
      b.forzar(new Promise((r) => (fallar = () => r(FALLO))));
      b.escribir();
      await avanzar(10);
      window.dispatchEvent(new Event('online'));
      const n = b.lecturas.length;
      fallar();
      await avanzar(10);
      expect(b.lecturas).toHaveLength(n + 1);
    });

    // @ac AC-40.2
    it('un latido que llega con el reintento en curso se lee en cuanto ése contesta', async () => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(10);
      b.forzar(FALLO);
      b.escribir();
      await avanzar(2000);
      const contestar = b.retener();
      await avanzar(1100);
      b.subirVersionSinAviso();
      b.lineas.latir();
      contestar('"v2"');
      await avanzar(10);
      expect(b.esperadas.at(-1)).toBe('"v3"');
    });

    // @ac AC-40.2
    it('un `cambio` sí se lee en el acto: trae algo nuevo', async () => {
      const b = montar({ latidoConVersion: true, azar: 0 });
      await avanzar(10);
      b.forzar(FALLO, FALLO, FALLO, FALLO);
      b.escribir();
      await avanzar(22_000); // el siguiente reintento sale 24 s después
      const n = b.lecturas.length;
      b.escribir();
      await avanzar(10);
      expect(b.lecturas).toHaveLength(n + 1);
      expect(b.esperadas.at(-1)).toBe('"v3"');
    });
  });
});
