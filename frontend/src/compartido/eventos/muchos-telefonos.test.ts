/**
 * Muchos teléfonos cuya línea se calla a la vez (T-4.89, ADR-018 punto 8): cuántas lecturas y cuántas líneas por segundo le
 * llegan al servidor. Cada teléfono es el canal de verdad con su propio documento y su propio azar; el servidor, el
 * simulado, con la ventana de reconexión que el de verdad da para esas líneas.
 *
 * Aquí corren mil. Para las tablas del informe:
 *   SALIDA=<archivo.jsonl> npx vitest run src/compartido/eventos/muchos-telefonos.test.ts
 */
import { appendFileSync } from 'node:fs';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { conSemilla } from '../../mocks/dosWorkers';
import { crearServidorDeLineas, LATIDO_MS, type ModoLinea } from '../../mocks/lineaSimulada';
import { iniciarCanal, type Canal } from './canal';

const SALIDA = process.env.SALIDA;
/** Lo que se tarda en contestar una lectura [supuesto]: basta con que no sea 0. */
const RESPUESTA_MS = 50;
/**
 * Lo que `Registro.ventana_reconexion` (`app/services/avisos.py`) contesta con esas líneas en un worker. Es una copia: la
 * compara con la de verdad `tests/unit/test_latido_con_plazo.py`, que lee estas cifras de aquí.
 */
const VENTANA_S = { 100: 5, 200: 5, 250: 5, 1000: 20, 2000: 40 } as const;
type Telefonos = keyof typeof VENTANA_S;
const TODOS = Object.keys(VENTANA_S).map(Number) as Telefonos[];
const avanzar = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

type AlVolver = Extract<ModoLinea, 'normal' | 'muda' | 'colgada'>;

/**
 * `enFase`: todas las líneas dijeron lo último a la vez (acaba de salir un aviso para todas): lo peor para el servidor. Si
 * no, cada una lleva su propio latido. `alVolver`: qué encuentran las líneas nuevas.
 */
async function sala({ telefonos, enFase, alVolver, seguirMs, intervaloMs = 3000 }: { telefonos: Telefonos; enFase: boolean; alVolver: AlVolver; seguirMs: number; intervaloMs?: number }) {
  const azar = conSemilla(telefonos);
  const servidor = crearServidorDeLineas(() => '"v1"', { latidoConVersion: true, ventanaReconexionS: VENTANA_S[telefonos] });
  const lecturas: { quien: number; en: number }[] = [];
  const aperturas: { quien: number; en: number }[] = [];
  const canales: Canal[] = [];
  for (let i = 0; i < telefonos; i += 1) {
    const suyo = conSemilla(i * 7919 + 1);
    canales.push(
      iniciarCanal({
        ruta: '/api/v1/p/sesion/eventos',
        abrir: (ruta) => {
          aperturas.push({ quien: i, en: Date.now() });
          return servidor.abrir(ruta);
        },
        leer: async () => {
          lecturas.push({ quien: i, en: Date.now() });
          await new Promise((r) => setTimeout(r, RESPUESTA_MS));
          return { tipo: 'ok', etag: '"v1"' };
        },
        intervaloDegradado: () => intervaloMs,
        azar: suyo,
        documento: Object.assign(new EventTarget(), { visibilityState: 'visible', hidden: false }) as unknown as Document,
        ventana: new EventTarget() as unknown as Window,
      }),
    );
    if (!enFase) await avanzar(Math.floor((azar() * 2 * LATIDO_MS) / telefonos));
  }
  await avanzar(2 * LATIDO_MS + 1000); // todas latieron
  if (enFase) {
    servidor.avisar('"v1"');
    await avanzar(100);
  }
  servidor.cambiarModo(alVolver);
  servidor.callar();
  const callo = Date.now();
  lecturas.length = aperturas.length = 0;
  await avanzar(seguirMs);
  for (const c of canales) c.detener();
  return { callo, lecturas, aperturas };
}

/** Lo más que llegó en un segundo cualquiera (ventana que se desliza, no segundos del reloj). */
function pico(sucesos: { en: number }[]): number {
  const t = sucesos.map((s) => s.en).sort((a, b) => a - b);
  let mayor = 0;
  for (let i = 0, j = 0; i < t.length; i += 1) {
    while (t[i]! - t[j]! >= 1000) j += 1;
    mayor = Math.max(mayor, i - j + 1);
  }
  return mayor;
}
const ultima = (sucesos: { en: number }[], desde: number) => Math.max(...sucesos.map((s) => s.en)) - desde;
const porTelefono = (sucesos: { quien: number }[], telefonos: number) => {
  const cuenta = new Array<number>(telefonos).fill(0);
  for (const s of sucesos) cuenta[s.quien]! += 1;
  return cuenta;
};

describe('mil líneas que se callan a la vez', () => {
  // @ac AC-40.13
  // @ac AC-40.4
  it('cada teléfono hace una lectura y abre una línea, repartidos en la ventana del servidor', async () => {
    const telefonos = 1000;
    const ventanaS = VENTANA_S[telefonos];
    const { callo, lecturas, aperturas } = await sala({ telefonos, enFase: true, alVolver: 'normal', seguirMs: 3 * 60_000 });
    expect(new Set(porTelefono(lecturas, telefonos))).toEqual(new Set([1]));
    expect(new Set(porTelefono(aperturas, telefonos))).toEqual(new Set([1]));
    // Repartidas al parejo serían 50 por segundo; al azar, el peor segundo tiene más. A la vez serían mil.
    expect(pico(lecturas)).toBeLessThanOrEqual(80);
    expect(pico(aperturas)).toBeLessThanOrEqual(80);
    expect(ultima(lecturas, callo)).toBeLessThanOrEqual(40_000 + ventanaS * 1000);
  }, 120_000);

  // @ac AC-40.13
  // @ac AC-40.5
  it('si las líneas nuevas saludan y también se callan, a la tercera todos preguntan y ninguno insiste con la línea más de una vez por minuto', async () => {
    const telefonos = 200;
    const { callo, aperturas, lecturas } = await sala({ telefonos, enFase: true, alVolver: 'muda', seguirMs: 10 * 60_000, intervaloMs: 12_000 });
    const tarde = aperturas.filter((a) => a.en - callo > 4 * 60_000);
    expect(Math.max(...porTelefono(tarde, telefonos))).toBeLessThanOrEqual(6);
    const minuto = lecturas.filter((l) => l.en - callo > 8 * 60_000 && l.en - callo <= 9 * 60_000);
    expect(Math.min(...porTelefono(minuto, telefonos))).toBeGreaterThanOrEqual(4); // una cada 12 s, sin huecos
    expect(Math.max(...porTelefono(minuto, telefonos))).toBeLessThanOrEqual(6);
  }, 120_000);
});

/** Las tablas del informe (no exigen nada). */
if (SALIDA) {
  describe('para el informe', () => {
    const casos = TODOS.filter((t) => t !== 200).flatMap((telefonos) => [true, false].map((enFase) => ({ telefonos, enFase })));
    it.each(casos)('$telefonos teléfonos, en fase: $enFase', async ({ telefonos, enFase }) => {
      const { callo, lecturas, aperturas } = await sala({ telefonos, enFase, alVolver: 'normal', seguirMs: 3 * 60_000 });
      const linea = {
        telefonos,
        enFase,
        ventana_s: VENTANA_S[telefonos],
        lecturas: lecturas.length,
        aperturas: aperturas.length,
        pico_lecturas_s: pico(lecturas),
        pico_aperturas_s: pico(aperturas),
        primera_lectura_ms: Math.min(...lecturas.map((l) => l.en)) - callo,
        ultima_lectura_ms: ultima(lecturas, callo),
        ultima_apertura_ms: ultima(aperturas, callo),
      };
      appendFileSync(SALIDA, `${JSON.stringify(linea)}\n`);
    }, 600_000);
  });
}
