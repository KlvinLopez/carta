/**
 * Una respuesta que se pierde no puede dejar en pantalla otra cantidad que la del servidor (T-4.149). El caso: dos cambios que se
 * anulan (−1 y +1), el segundo queda en el servidor y su respuesta no llega. La mesa vuelve a dar lo mismo que la última vez, así
 * que ninguna lectura del canal lo corrige: hay que volver a leer «mi orden» y pintarla aunque sea igual.
 */
import { act, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { crearServicioOrdenSimulado, PLATILLO_A } from '../../mocks/servicioOrdenSimulado';
import type { Relectura, SesionEstado } from '../entrada/servicio';
import { BARRA, MI_MESA, paginaAbierta } from '../mesa/utilesPrueba';
import { crearAlmacenOrden } from './almacenOrden';
import type { MiOrden } from './servicioOrden';
import { useOrden } from './useOrden';
import { avanzar, montarMesa } from './utilesPrueba';

const G = 'Guacamole de la casa';
const DOS: MiOrden = {
  id: '00000000-0000-4000-8000-0000000d0001',
  estado: 'armando',
  subtotal: 290,
  items: [{ id: '00000000-0000-4000-8000-0000000e0001', platillo_id: PLATILLO_A, nombre: G, precio_unitario: 145, cantidad: 2, notas: null, subtotal: 290 }],
};
const estadoCon = (mi_orden: MiOrden | null) => ({ id: 'S', yo: 'y', miembros: [], total_miembros: 1, listos: 0, mi_orden }) as unknown as SesionEstado;
const SIN_RED = () => errorSimulado(0, 'SIN_RED', 'Sin conexión.');

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

/** El teléfono con dos guacamoles ya leídos; `releer` contesta lo del servidor salvo lo que la prueba le meta en `fallos`. */
function telefono() {
  const s = crearServicioOrdenSimulado();
  s.fijar(DOS);
  const fallos: Relectura[] = [];
  const releer = vi.fn(async (): Promise<Relectura> => fallos.shift() ?? { estado: estadoCon(s.orden()), reintentarEnS: null });
  const almacen = crearAlmacenOrden();
  const montado = renderHook((p: { estado: SesionEstado }) => useOrden({ ...p, sesionId: 'S', servicio: s.servicio, almacen, releer }), { initialProps: { estado: estadoCon(s.orden()) } });
  const { result, rerender } = montado;
  const cambiar = (cantidad: number) => act(async () => void (await result.current.cambiar(DOS.items[0]!.id, { cantidad })));
  /** Primero uno que sale y después el contrario, que queda en el servidor sin respuesta. */
  const idaYVuelta = async (ida: number, error = SIN_RED()) => {
    await cambiar(ida);
    s.perderRespuesta('cambiar', error);
    await cambiar(2);
    // Lo que hace el canal: su lectura da lo mismo que la última que se aplicó.
    await act(async () => rerender({ estado: estadoCon(s.orden()) }));
  };
  const cantidad = () => result.current.orden?.items[0]?.cantidad;
  return { s, releer, fallos, cambiar, idaYVuelta, cantidad, desmontar: montado.unmount };
}

describe('tras una respuesta perdida, lo que se ve es lo del servidor', () => {
  // @ac AC-50.1
  it.each([
    ['menos y más', 1],
    ['más y menos', 3],
  ])('%s, aunque la mesa dé lo mismo que la última vez', async (_nombre, ida) => {
    const t = telefono();
    await t.idaYVuelta(ida);
    await avanzar(1000);
    expect(t.cantidad()).toBe(2);
  });

  // @ac AC-50.1
  it('también si lo que falló fue un 500, que tampoco dice si quedó', async () => {
    const t = telefono();
    await t.idaYVuelta(1, errorSimulado(500, 'ERROR_INTERNO', 'Algo falló.'));
    await avanzar(1000);
    expect(t.cantidad()).toBe(2);
  });

  // @ac AC-50.1
  it('si la relectura tampoco contesta, se repite hasta que conteste', async () => {
    const t = telefono();
    t.fallos.push({ estado: null, reintentarEnS: null }, { estado: null, reintentarEnS: null });
    await t.idaYVuelta(1);
    expect(t.cantidad()).toBe(1);
    await avanzar(60_000);
    expect(t.cantidad()).toBe(2);
    // Contestó: ya no sale ninguna más.
    const ya = t.releer.mock.calls.length;
    await avanzar(120_000);
    expect(t.releer.mock.calls.length).toBe(ya);
  });

  // @ac AC-50.1
  it('espera lo que pida el servidor y no pregunta después de cerrar la pantalla', async () => {
    const t = telefono();
    t.fallos.push({ estado: null, reintentarEnS: 90 });
    await t.idaYVuelta(1);
    await avanzar(80_000);
    expect(t.releer).toHaveBeenCalledTimes(1);
    t.desmontar();
    await avanzar(120_000);
    expect(t.releer).toHaveBeenCalledTimes(1);
  });

  // @ac AC-50.1
  it('un «no» del servidor no pide nada de más', async () => {
    const t = telefono();
    t.s.fallarUnaVez('cambiar', errorSimulado(429, 'DEMASIADAS_PETICIONES', 'Espera un momento.'));
    await t.cambiar(1);
    await avanzar(60_000);
    expect(t.releer).not.toHaveBeenCalled();
  });
});

describe('en «Mi mesa», con la línea de avisos', () => {
  // @ac AC-50.1
  it.each([
    ['Quitar uno de', 'Agregar uno de'],
    ['Agregar uno de', 'Quitar uno de'],
  ])('«%s» y enseguida «%s», sin la respuesta del segundo: se lee la cantidad que hay', async (ida, vuelta) => {
    const m = await montarMesa(undefined, { preparar: ({ orden }) => orden.fijar(DOS) });
    await m.u.click(screen.getByRole('button', { name: BARRA }));
    await paginaAbierta(MI_MESA);
    const cantidad = () => screen.getByRole('group', { name: `Cantidad de ${G}` }).textContent;
    // Las lecturas van lentas: ninguna cae entre los dos toques.
    const soltar = m.entrada.retener('estado');
    await m.u.click(screen.getByRole('button', { name: `${ida} ${G}` }));
    await avanzar(600);
    m.orden.perderRespuesta('cambiar');
    await m.u.click(screen.getByRole('button', { name: `${vuelta} ${G}` }));
    await avanzar(600);
    await act(async () => soltar());
    await avanzar(5000);
    expect(m.orden.orden()?.items[0]?.cantidad).toBe(2);
    expect(cantidad()).toContain('2');
  });
});
