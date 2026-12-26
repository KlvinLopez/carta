// Cuánto puede tardar en leerse una comanda que llegó con el servidor caído, desde que el servidor se compone (T-4.95, ronda de
// revisión). Lo midió primero la maestra B. El servidor se compone en cada segundo de un rango, y se anota la peor espera hasta
// la primera lectura; además, cuántas lecturas hace una pantalla en 10 minutos de caída. No es una prueba del producto.
//
//   cp docs/plan/perf/2026-12-26-suena-una-vez/peor-espera.test.ts frontend/src/compartido/eventos/
//   cd frontend && ETIQUETA=ahora SALIDA=<archivo.jsonl> npx vitest run src/compartido/eventos/peor-espera.test.ts
//   rm src/compartido/eventos/peor-espera.test.ts
//
// Con otro código: lo mismo, con su `canal.ts`.
import { appendFileSync } from 'node:fs';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { crearServidorDeLineas } from '../../mocks/lineaSimulada';
import { iniciarCanal } from './canal';

beforeEach(() => void vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => void vi.useRealTimers());
const avanzar = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** Una pantalla con la línea sana y las lecturas fallando sin `Retry-After`; `comandas` llegan en 24 s. */
async function caida(comandas: number) {
  let [version, falla] = [1, false];
  const horas: number[] = [];
  const etag = () => `"v${version}"`;
  const lineas = crearServidorDeLineas(etag, { latidoConVersion: true });
  const canal = iniciarCanal({
    ruta: '/x',
    abrir: (r) => lineas.abrir(r),
    leer: async () => {
      horas.push(Date.now());
      return falla ? { tipo: 'fallo', reintentarEnS: null } : { tipo: 'ok', etag: etag() };
    },
    intervaloDegradado: () => 5000,
    azar: () => 0,
  });
  await avanzar(10);
  falla = true;
  for (let i = 0; i < comandas; i++) {
    version += 1;
    lineas.avisar();
    if (i < comandas - 1) await avanzar(24_000 / (comandas - 1));
  }
  return { horas, canal, sanar: () => (falla = false) };
}

it.each([
  ['seis comandas en 24 s', 6, 90],
  ['una sola comanda', 1, 200],
])('%s', async (caso, comandas, hasta) => {
  let peor = 0;
  for (let sana = 1; sana <= hasta; sana++) {
    const c = await caida(comandas);
    await avanzar(sana * 1000);
    c.sanar();
    const [desde, n] = [Date.now(), c.horas.length];
    await avanzar(120_000);
    expect(c.horas.length).toBeGreaterThan(n);
    peor = Math.max(peor, c.horas[n]! - desde);
    c.canal.detener();
  }
  const larga = await caida(comandas);
  const n = larga.horas.length;
  await avanzar(600_000);
  const fila = { etiqueta: process.env.ETIQUETA, caso, segundos: hasta, peorMs: peor, lecturasEn10Min: larga.horas.length - n };
  larga.canal.detener();
  if (process.env.SALIDA) appendFileSync(process.env.SALIDA, `${JSON.stringify(fila)}\n`);
});
