// El hueco de la variante «pedir lo que se ve» (T-4.95, punto 4), que encontró la maestra B: la lectura de respaldo no dice qué
// versión espera, así que un worker atrasado puede contestarla con lo de antes, y la variante lo toma por más nuevo.
// Anota cuánto tarda la pantalla en volver a lo último. No es una prueba del producto. Para correrla, en un árbol sin la
// variante y en otro con ella (`git apply docs/plan/perf/2026-12-26-suena-una-vez/variantes/pedir-lo-que-se-ve.patch`):
//
//   cp docs/plan/perf/2026-12-26-suena-una-vez/hueco-de-la-variante.test.ts frontend/src/compartido/eventos/
//   cd frontend && ETIQUETA=ahora SALIDA=<archivo.jsonl> npx vitest run src/compartido/eventos/hueco-de-la-variante.test.ts
//   rm src/compartido/eventos/hueco-de-la-variante.test.ts
import { appendFileSync } from 'node:fs';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { crearServidorDeLineas } from '../../mocks/lineaSimulada';
import { iniciarCanal } from './canal';

beforeEach(() => void vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => void vi.useRealTimers());

it('la de respaldo la contesta un worker atrasado', async () => {
  const [ANTES, VIGENTE] = ['"v2"', '"v3"'];
  const lineas = crearServidorDeLineas(() => VIGENTE, { latidoConVersion: false });
  let atrasado = false;
  let seVe: string | null = null;
  const pedidas: (string | null)[] = [];
  const canal = iniciarCanal({
    ruta: '/api/v1/p/sesion/eventos',
    abrir: (r) => lineas.abrir(r),
    leer: async (_etag, _signal, esperada) => {
      pedidas.push(esperada);
      // El atrasado da su copia, salvo que le digan que esperan otra versión: entonces lee la base (AC-40.2).
      seVe = atrasado && (esperada === null || esperada === ANTES) ? ANTES : VIGENTE;
      return { tipo: 'ok', etag: seVe };
    },
    intervaloDegradado: () => 3000,
    alFin: () => undefined,
    azar: () => 0.5,
  });
  await vi.advanceTimersByTimeAsync(1000);
  expect(seVe).toBe(VIGENTE);

  atrasado = true;
  pedidas.length = 0;
  while (pedidas.length === 0) await vi.advanceTimersByTimeAsync(50); // la de respaldo
  expect([pedidas[0], seVe]).toEqual([null, ANTES]);
  let ms = 0;
  while (seVe === ANTES && ms < 10 * 60_000) {
    await vi.advanceTimersByTimeAsync(50);
    ms += 50;
  }
  canal.detener();
  const fila = { etiqueta: process.env.ETIQUETA, repite: pedidas[1], enLoViejoMs: seVe === ANTES ? null : ms, miradoMs: ms };
  if (process.env.SALIDA) appendFileSync(process.env.SALIDA, `${JSON.stringify(fila)}\n`);
});
