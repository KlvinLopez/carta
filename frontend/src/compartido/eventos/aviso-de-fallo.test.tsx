/**
 * El aviso de fallo se va cuando todo vuelve a estar sano (T-4.89, ronda de revisión): `usePiso` de verdad, con su canal,
 * contra líneas simuladas. La línea calla, las lecturas fallan y se pasa a preguntar; cuando el servidor se compone, la
 * pantalla del personal tiene que leer y quitar «reintentando», aunque ninguna versión haya cambiado.
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';

import { crearServidorDeLineas } from '../../mocks/lineaSimulada';
import type { ComandasOp, MesasOp, ServicioPiso } from '../../personal/servicio';
import { usePiso } from '../../personal/usePiso';
import { ErrorApi } from '../http';

const avanzar = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

// @ac AC-40.13
// @ac AC-40.5
it.each([0, 0.9999])('con la línea otra vez sana, el aviso de fallo se quita en menos de 30 s y no se lee de más (azar %d)', async (suerte) => {
  const azar = vi.spyOn(Math, 'random').mockReturnValue(suerte); // la espera al azar tras el silencio, en sus dos extremos
  onTestFinished(() => azar.mockRestore());
  const lineas = crearServidorDeLineas(() => '"v1"', { latidoConVersion: true });
  let falla = false;
  let lecturas = 0;
  const contestar = <T,>(etag: string | null, datos: T) => {
    lecturas += 1;
    if (falla) return Promise.reject(new ErrorApi(503, 'SERVICIO_OCUPADO', 'ocupado'));
    return Promise.resolve(etag === '"v1"' ? { sinCambios: true as const, fecha: null, version: '"v1"' } : { sinCambios: false as const, datos, etag: '"v1"', fecha: null, version: '"v1"' });
  };
  const servicio = {
    mesas: (etag) => contestar(etag, { yo: { permisos: [] }, mesas: [] } as unknown as MesasOp),
    comandas: (etag) => contestar(etag, { llamadas: [], comandas: [] } as unknown as ComandasOp),
    abrirLinea: () => lineas.abrir('/api/v1/op/eventos'),
  } as Partial<ServicioPiso> as ServicioPiso;
  const { result, unmount } = renderHook(() => usePiso({ servicio, alerta: { sonar: () => {}, soltar: () => {} }, alNoAutorizado: () => {}, alFin: () => {} }));
  await avanzar(26_000);
  expect(result.current.aviso).toBeNull();

  falla = true;
  lineas.callar();
  await avanzar(50_000);
  expect(result.current.aviso).toBe('servidor');
  while (lineas.abiertas().length === 0) await avanzar(100);
  await avanzar(1000); // la línea nueva saludó, y su lectura también falló
  expect(result.current.aviso).toBe('servidor');

  falla = false;
  await avanzar(30_000);
  expect(result.current.aviso).toBeNull();
  expect(result.current.enLinea()).toBe(true);
  const n = lecturas;
  await avanzar(10 * 60_000);
  expect(lecturas).toBe(n);
  unmount();
});

/** `usePiso` con la línea sana: `falla` es lo que contesta la siguiente lectura de las mesas (una vez). */
async function conLaLineaSana() {
  let version = 1;
  const etag = () => `"v${version}"`;
  const lineas = crearServidorDeLineas(etag, { latidoConVersion: true });
  const fallos: ErrorApi[] = [];
  let lecturas = 0;
  let suelta: Promise<void> | null = null;
  const servicio = {
    mesas: async (suyo) => {
      lecturas += 1;
      const f = fallos.shift();
      const espera = suelta;
      suelta = null;
      await espera;
      if (f) return Promise.reject(f);
      return Promise.resolve(suyo === etag() ? { sinCambios: true as const, fecha: null } : { sinCambios: false as const, datos: { yo: { permisos: [] }, mesas: [] } as unknown as MesasOp, etag: etag(), fecha: null });
    },
    comandas: (suyo) =>
      Promise.resolve(suyo === etag() ? { sinCambios: true as const, fecha: null, version: etag() } : { sinCambios: false as const, datos: { llamadas: [], comandas: [] } as unknown as ComandasOp, etag: etag(), fecha: null, version: etag() }),
    abrirLinea: () => lineas.abrir('/api/v1/op/eventos'),
  } as Partial<ServicioPiso> as ServicioPiso;
  const h = renderHook(() => usePiso({ servicio, alerta: { sonar: () => {}, soltar: () => {} }, alNoAutorizado: () => {}, alFin: () => {} }));
  await avanzar(1000);
  return {
    lineas,
    fallos,
    /** La siguiente lectura no contesta hasta llamar lo que devuelve. */
    retener: () => {
      let soltar!: () => void;
      suelta = new Promise((r) => (soltar = r));
      return soltar;
    },
    lecturas: () => lecturas,
    aviso: () => h.result.current.aviso,
    recargar: () => act(async () => void (await h.result.current.recargar())),
    escribir: () => {
      version += 1;
      act(() => lineas.avisar());
    },
  };
}

// Reproducido por la maestra el 26 de diciembre: una hora después el aviso seguía puesto, con cero lecturas (T-4.95).
// @ac AC-40.5
it('la lectura de una acción propia falla con la línea sana: se reintenta a los 3 s y el aviso se va con la que contesta', async () => {
  const p = await conLaLineaSana();
  p.fallos.push(new ErrorApi(503, 'SERVICIO_OCUPADO', 'ocupado'));
  await p.recargar();
  const n = p.lecturas();
  expect(p.aviso()).toBe('servidor');
  await avanzar(2900);
  expect([p.aviso(), p.lecturas() - n]).toEqual(['servidor', 0]);
  await avanzar(200);
  expect([p.aviso(), p.lecturas() - n]).toEqual([null, 1]);
  await avanzar(60 * 60_000);
  expect(p.lecturas() - n).toBe(1);
});

// @ac AC-40.5
it('si a esa lectura le piden esperar, no se vuelve a preguntar antes, ni por otro toque ni por un latido', async () => {
  const p = await conLaLineaSana();
  p.fallos.push(new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'x', {}, null, 40));
  await p.recargar();
  const n = p.lecturas();
  await avanzar(39_000);
  expect([p.aviso(), p.lecturas() - n]).toEqual(['servidor', 0]);
  await avanzar(1100);
  expect([p.aviso(), p.lecturas() - n]).toEqual([null, 1]);
});

// @ac AC-40.5
it('si la lectura que falló era también la del canal, cuenta una vez: el reintento sale a los 3 s y no a los 6', async () => {
  const p = await conLaLineaSana();
  const soltar = p.retener();
  p.escribir(); // el canal lee
  p.escribir(); // y al terminar leerá otra vez: ésa la comparte la acción
  const accion = p.recargar();
  await avanzar(10);
  const n = p.lecturas();
  p.fallos.push(new ErrorApi(503, 'SERVICIO_OCUPADO', 'ocupado'));
  soltar();
  await accion;
  await avanzar(10);
  expect([p.aviso(), p.lecturas() - n]).toEqual(['servidor', 1]);
  await avanzar(3100);
  expect([p.aviso(), p.lecturas() - n]).toEqual([null, 2]);
  await avanzar(60_000);
  expect(p.lecturas() - n).toBe(2);
});
