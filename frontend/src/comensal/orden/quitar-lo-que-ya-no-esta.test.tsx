/**
 * Quitar un platillo que ya no está en la orden (T-4.140): Chromium manda otra vez, solo, un `DELETE` cuya conexión se cae sin
 * contestar, y también pasa con dos pestañas. El 404 no es un fallo: ya no está, que es lo que la persona quería.
 */
import { act, renderHook, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { crearServicioOrdenSimulado, PLATILLO_A, PLATILLO_B } from '../../mocks/servicioOrdenSimulado';
import type { SesionEstado } from '../entrada/servicio';
import type { Relectura } from '../entrada/useEntrada';
import { crearAlmacenOrden } from './almacenOrden';
import { crearEscrituras } from './escrituras';
import { recalcular, useOrden } from './useOrden';
import { montarMesa } from './utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

/** Mi orden, con dos platillos, y un servidor que ya no tiene el primero sin que este teléfono se haya enterado. */
async function telefono() {
  const s = crearServicioOrdenSimulado();
  await s.servicio.agregar(PLATILLO_A, 1, null, 'a');
  const orden = await s.servicio.agregar(PLATILLO_B, 2, 'Sin sal', 'b');
  const estado = { id: 'S', yo: 'y', miembros: [], total_miembros: 1, listos: 0, mi_orden: orden } as unknown as SesionEstado;
  const almacen = crearAlmacenOrden();
  const escrituras = crearEscrituras();
  /** Con cuántas escrituras en curso salió cada lectura. */
  const lecturas: boolean[] = [];
  const releer = vi.fn(async (): Promise<Relectura> => {
    lecturas.push(escrituras.enCurso());
    return { estado: null, reintentarEnS: null };
  });
  const { result, rerender } = renderHook((p: { mesaCerrada?: boolean }) => useOrden({ sesionId: 'S', estado, servicio: s.servicio, almacen, escrituras, releer, ...p }), { initialProps: {} });
  s.fijar(recalcular(orden, orden.items.slice(1)));
  return { s, result, rerender, releer, lecturas, almacen, ids: orden.items.map((i) => i.id) };
}
const nombres = (t: Awaited<ReturnType<typeof telefono>>) => t.result.current.orden?.items.map((i) => i.nombre);

describe('un 404 al quitar', () => {
  // @ac AC-10.2
  it('sale bien, sin aviso, con el subtotal de lo que queda, y pide la mesa cuando la escritura ya terminó', async () => {
    const t = await telefono();
    expect(await act(() => t.result.current.quitar(t.ids[0]!))).toBe(true);
    expect(t.result.current.aviso).toBeNull();
    expect(nombres(t)).toEqual(['Tostadas de atún']);
    expect(t.result.current.orden!.subtotal).toBe(370);
    expect(t.lecturas).toEqual([false]);
    // Lo guardado para una recarga tampoco lo trae.
    expect(t.almacen.leer('S')!.items).toHaveLength(1);
  });

  // @ac AC-10.2
  it('con otra acción detrás, el quitado no vuelve ni un momento y la otra sale', async () => {
    const t = await telefono();
    const vistos: (string[] | undefined)[] = [];
    const soltar = t.s.retener('cambiar');
    const acciones: Promise<boolean>[] = [];
    act(() => void acciones.push(t.result.current.quitar(t.ids[0]!)));
    act(() => void acciones.push(t.result.current.cambiar(t.ids[1]!, { cantidad: 3 })));
    await act(() => acciones[0]!);
    vistos.push(nombres(t));
    soltar();
    expect(await act(() => acciones[1]!)).toBe(true);
    vistos.push(nombres(t));
    expect(vistos).toEqual([['Tostadas de atún'], ['Tostadas de atún']]);
    expect(t.result.current.orden!.subtotal).toBe(555);
    expect(t.result.current.aviso).toBeNull();
  });

  // @ac AC-10.2
  it('si mientras tanto la mesa se cerró, no pide nada ni vuelve a enseñar la orden', async () => {
    const t = await telefono();
    const soltar = t.s.retener('quitar');
    let quitado!: Promise<boolean>;
    await act(async () => void (quitado = t.result.current.quitar(t.ids[0]!)));
    expect(t.s.llamadas.at(-1)?.metodo).toBe('quitar'); // ya va en camino
    t.rerender({ mesaCerrada: true });
    soltar();
    await act(() => quitado);
    expect(t.releer).not.toHaveBeenCalled();
    expect(t.result.current.orden).toBeNull();
    expect(t.result.current.aviso).toBeNull();
  });

  // @ac AC-10.6
  it('no detiene «Confirmar mi orden»', async () => {
    const t = await telefono();
    let lista!: boolean;
    await act(async () => {
      void t.result.current.quitar(t.ids[0]!);
      lista = (await t.result.current.prepararConfirmacion()).lista;
    });
    expect(lista).toBe(true);
  });

  // @ac AC-10.2
  it.each([
    ['503', 503, 'SERVICIO_OCUPADO', 'generico', true],
    ['sin red', 0, 'SIN_RED', 'sin_conexion', true],
    ['403', 403, 'ORDEN_BLOQUEADA', 'bloqueada', false],
  ])('otro fallo (%s): vuelve el platillo y se dice; la mesa se lee sólo si no se sabe si quedó', async (_caso, estado, codigo, aviso, lee) => {
    const t = await telefono();
    t.s.fallarUnaVez('quitar', errorSimulado(estado, codigo, 'x'));
    expect(await act(() => t.result.current.quitar(t.ids[0]!))).toBe(false);
    expect(t.result.current.aviso?.tipo).toBe(aviso);
    expect(nombres(t)).toHaveLength(2);
    expect(t.releer.mock.calls.length > 0).toBe(lee);
  });
});

describe('en la pantalla, con dos pestañas', () => {
  beforeEach(() => void vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => void vi.useRealTimers());

  // @ac AC-10.2
  it('quitar lo que ya se quitó en la otra no dice nada, y enseña lo que la otra dejó', async () => {
    // La línea no dice nada (a los 40 s se daría por caída): lo de la otra pestaña sólo se sabe leyendo la mesa.
    const { u, orden, entrada } = await montarMesa(`/m/${CODIGO_SEMILLA}/platillo/${PLATILLO_A}`, { esperarMesa: false, entrada: { linea: { modo: 'muda' } }, orden: { alCambiar: () => undefined } });
    await u.click(await screen.findByRole('button', { name: /^Agregar a mi orden/ }));
    await screen.findByText('Agregado a tu orden');
    const guacamole = orden.orden()!;
    await orden.servicio.agregar(PLATILLO_B, 1, null);
    await orden.servicio.quitar(guacamole.items[0]!.id);
    entrada.fijarMiOrden(orden.orden());

    await u.click(screen.getByRole('button', { name: 'Ver mi orden' }));
    const hoja = screen.getByRole('dialog');
    await u.click(within(hoja).getByRole('button', { name: 'Quitar' }));
    expect(await within(hoja).findByText('Tostadas de atún')).toBeInTheDocument();
    expect(within(hoja).queryByText('Guacamole de la casa')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/ya no está disponible/)).toBeNull();
  });
});
