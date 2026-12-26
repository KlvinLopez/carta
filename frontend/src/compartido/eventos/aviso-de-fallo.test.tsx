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
