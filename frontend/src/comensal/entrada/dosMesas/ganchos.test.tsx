/** AC-34.7: lo que las pantallas no dejan ver de los ganchos cuando la mesa cambia con algo en camino. */
import { act, fireEvent, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { errorSimulado } from '../../../mocks/servicioEntradaSimulado';
import { crearServicioCuentaSimulado } from '../../../mocks/servicioCuentaSimulado';
import { crearServicioOrdenSimulado, PLATILLO_A } from '../../../mocks/servicioOrdenSimulado';
import { useCuenta } from '../../cuenta/useCuenta';
import { useTomarCuenta } from '../../cuenta/useTomarCuenta';
import { crearAlmacenOrden } from '../../orden/almacenOrden';
import type { ServicioOrden } from '../../orden/servicioOrden';
import { useOrden } from '../../orden/useOrden';
import { usePorDecir, useSinToquesTrasCambiar } from '../CambioDeMesa';
import { conLaMesaQueSeVe, DE_LA_ORDEN } from '../mesaQueSeVe';
import type { SesionEstado } from '../servicio';

const estadoDe = (id: string, mas: object = {}) => ({ id, yo: 'yo', miembros: [], total_miembros: 1, listos: 0, mi_orden: null, ...mas }) as unknown as SesionEstado;

describe('dos respuestas del mismo cambio de mesa (AC-34.7)', () => {
  // @ac AC-34.7
  it.each([
    [true, false],
    [false, true],
  ])('«no se hizo» sólo si vale para las dos (%s y %s)', (una, otra) => {
    const { result } = renderHook(() => usePorDecir());
    act(() => result.current.decir({ sesion: 'A', noSeHizo: una }));
    act(() => result.current.decir({ sesion: 'A', noSeHizo: otra }));
    expect(result.current.porDecir).toEqual({ desde: 'A', noSeHizo: false });
    // La de otro cambio empieza de cero.
    act(() => result.current.decir({ sesion: 'B', noSeHizo: true }));
    expect(result.current.porDecir).toEqual({ desde: 'B', noSeHizo: true });
  });
});

// @ac AC-34.7
it('tras cambiar de mesa sola, un toque no cuenta hasta los 600 ms', () => {
  vi.useFakeTimers();
  const alTocar = vi.fn();
  document.addEventListener('click', alTocar);
  onTestFinished(() => {
    document.removeEventListener('click', alTocar);
    vi.useRealTimers();
  });
  const tocar = () => fireEvent.click(document.body, { detail: 1 });
  renderHook(() => useSinToquesTrasCambiar('1:0'));
  tocar();
  vi.advanceTimersByTime(590);
  tocar();
  expect(alTocar).not.toHaveBeenCalled();
  vi.advanceTimersByTime(20);
  tocar();
  expect(alTocar).toHaveBeenCalledTimes(1);
});

describe('la misma pantalla con otra sesión de su mesa (AC-34.7)', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  // @ac AC-34.7
  it('un «no» de la de antes no apaga la orden de ahora', async () => {
    const s = crearServicioOrdenSimulado();
    let contestar!: () => void;
    const camino = new Promise<void>((listo) => (contestar = listo));
    const agregar = vi.fn(s.servicio.agregar);
    agregar.mockImplementationOnce(() => camino.then(() => Promise.reject(errorSimulado(409, 'SESION_NO_VIGENTE'))));
    const servicio = { ...s.servicio, agregar };
    const almacen = crearAlmacenOrden();
    const { result, rerender } = renderHook((p: { sesionId: string }) => useOrden({ ...p, estado: estadoDe(p.sesionId), servicio, almacen }), { initialProps: { sesionId: 'A' } });
    let quedo: unknown;
    act(() => void result.current.agregar(PLATILLO_A, 1, null).then((r) => (quedo = r)));
    rerender({ sesionId: 'B' });
    await act(async () => contestar());
    expect(quedo).toBe(false);
    expect(result.current.aviso).toBeNull();
    await act(async () => void (await result.current.agregar(PLATILLO_A, 1, null)));
    expect(agregar).toHaveBeenCalledTimes(2);
    expect(s.orden()?.items).toHaveLength(1);
  });

  // @ac AC-34.7
  it('ni la orden de la de antes se pinta o se guarda como la de ahora', async () => {
    const s = crearServicioOrdenSimulado();
    let contestar!: () => void;
    const camino = new Promise<void>((listo) => (contestar = listo));
    const agregar: ServicioOrden['agregar'] = async (...datos) => {
      const quedo = await s.servicio.agregar(...datos);
      await camino;
      return quedo;
    };
    const servicio = { ...s.servicio, agregar };
    const almacen = crearAlmacenOrden();
    const { result, rerender } = renderHook((p: { sesionId: string }) => useOrden({ ...p, estado: estadoDe(p.sesionId), servicio, almacen }), { initialProps: { sesionId: 'A' } });
    let quedo: unknown;
    act(() => void result.current.agregar(PLATILLO_A, 1, null).then((r) => (quedo = r)));
    rerender({ sesionId: 'B' });
    await act(async () => contestar());
    expect(s.orden()?.items).toHaveLength(1);
    expect(quedo).toBe(false);
    expect(result.current.orden).toBeNull();
    expect(almacen.leer('B')).toBeNull();
  });

  // @ac AC-34.7
  it('lo que esperaba en la cola sale con la mesa de su toque, aunque la pantalla ya enseñe otra', async () => {
    const s = crearServicioOrdenSimulado();
    let contestar!: () => void;
    const camino = new Promise<void>((listo) => (contestar = listo));
    const vistas: (string | undefined)[] = [];
    const agregar: ServicioOrden['agregar'] = async (platillo, cantidad, notas, clave, como) => {
      vistas.push(como?.sesion);
      if (vistas.length === 1) await camino;
      return s.servicio.agregar(platillo, cantidad, notas, clave);
    };
    const base = { ...s.servicio, agregar };
    const de = (sesionId: string) => ({ sesionId, servicio: conLaMesaQueSeVe(base, DE_LA_ORDEN, sesionId, new Map(), () => undefined) });
    const almacen = crearAlmacenOrden();
    const { result, rerender } = renderHook((p: ReturnType<typeof de>) => useOrden({ ...p, estado: estadoDe(p.sesionId), almacen }), { initialProps: de('A') });
    act(() => {
      void result.current.agregar(PLATILLO_A, 1, null);
      void result.current.agregar(PLATILLO_A, 1, null);
    });
    await act(async () => undefined);
    rerender(de('B'));
    await act(async () => contestar());
    await act(async () => void (await vi.advanceTimersByTimeAsync(100)));
    expect(vistas).toEqual(['A', 'A']);
  });

  // @ac AC-34.7
  it('ni la cuenta de ahora dice «no pudimos» por él', async () => {
    const s = crearServicioCuentaSimulado();
    let contestar!: () => void;
    const camino = new Promise<void>((listo) => (contestar = listo));
    const servicio = { ...s.servicio, yaPague: () => camino.then(() => Promise.reject(errorSimulado(409, 'SESION_NO_VIGENTE'))) };
    const { result, rerender } = renderHook((p: { estado: SesionEstado }) => useCuenta({ ...p, servicio, activa: true }), { initialProps: { estado: estadoDe('A') } });
    await act(async () => void (await vi.advanceTimersByTimeAsync(100)));
    act(() => void result.current.yaPague());
    rerender({ estado: estadoDe('B', { yo: 'otra' }) });
    await act(async () => void (await vi.advanceTimersByTimeAsync(100)));
    await act(async () => contestar());
    expect(result.current.aviso).toBeNull();
  });

  // @ac AC-34.7
  it('el pago que se repite solo sale siempre con la mesa del toque', async () => {
    const cuentaDeAna = { miembro_id: 'ana', alias: 'Ana', color_avatar: '#000000', total_centavos: 100, partidas: [] };
    const de = () => vi.fn(async () => ({ ok: false as const, motivo: 'sin_respuesta' as const, reintentarEn: null }));
    const [conA, conB] = [de(), de()];
    const resto = { enLaMesa: true, releer: async () => ({ reintentarEnS: null }), releerCuenta: async () => undefined, vigilar: () => undefined, partidas: [], miCuenta: 'pidiendo' };
    const { result, rerender } = renderHook((p: object) => useTomarCuenta({ ...resto, ...p } as unknown as Parameters<typeof useTomarCuenta>[0]), {
      initialProps: { estado: estadoDe('A', { cuentas_en_la_mesa: [cuentaDeAna] }) as SesionEstado | null, tomar: conA },
    });
    act(() => result.current.elegir('ana'));
    await act(async () => void (await result.current.pagar(100)));
    expect(conA).toHaveBeenCalledTimes(1);
    // Al volver a entrar hay un instante sin estado de la mesa: la repetición sigue, y lo que decora el servicio ya es otra sesión.
    rerender({ estado: null, tomar: conB });
    await act(async () => void (await vi.advanceTimersByTimeAsync(20_000)));
    expect(conA.mock.calls.length).toBeGreaterThan(1);
    expect(conB).not.toHaveBeenCalled();
  });
});
