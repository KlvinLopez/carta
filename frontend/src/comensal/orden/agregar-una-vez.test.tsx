/** Un toque en «Agregar a mi orden» agrega un platillo, no dos (T-4.140). El reenvío del navegador, en `verificar-pwa.mjs`. */
import { act, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { CODIGO_SEMILLA, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { crearServicioOrdenSimulado, PLATILLO_A, PLATILLO_B } from '../../mocks/servicioOrdenSimulado';
import type { SesionEstado } from '../entrada/servicio';
import { crearAlmacenOrden } from './almacenOrden';
import { crearServicioOrden, type MiOrden } from './servicioOrden';
import { useOrden } from './useOrden';
import { montarMesa } from './utilesPrueba';

const estadoCon = (mi_orden: MiOrden | null) => ({ id: 'S', yo: 'y', miembros: [], total_miembros: 1, listos: 0, mi_orden }) as unknown as SesionEstado;

/** El teléfono contra el servidor simulado, sin canal: sólo se entera de lo que la prueba le enseñe con `lee`. */
async function telefono() {
  const s = crearServicioOrdenSimulado();
  const almacen = crearAlmacenOrden();
  const { result, rerender } = renderHook((p: { estado: SesionEstado | null; sesionId: string }) => useOrden({ ...p, servicio: s.servicio, almacen }), {
    initialProps: { estado: estadoCon(null), sesionId: 'S' },
  });
  const agregar = (platillo = PLATILLO_A, cantidad = 1, notas: string | null = null) => act(() => result.current.agregar(platillo, cantidad, notas));
  return {
    s,
    result,
    agregar,
    /** Una lectura del estado de la mesa. */
    lee: (orden: MiOrden | null, sesionId = 'S') => act(async () => rerender({ estado: estadoCon(orden), sesionId })),
    claves: () => s.llamadas.filter((l) => l.metodo === 'agregar').map((l) => l.argumentos[3]),
    piezas: () => (s.orden()?.items ?? []).map((i) => i.cantidad),
  };
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe('sin saber si quedó, volver a tocar es el mismo intento', () => {
  // @ac AC-10.1
  it('quedó y la respuesta se perdió: el segundo toque no agrega otro, y la pantalla enseña uno', async () => {
    const t = await telefono();
    t.s.perderRespuesta('agregar');
    expect(await t.agregar()).toBe(false);
    expect(t.piezas()).toEqual([1]);
    expect(await t.agregar()).toBe(true);
    expect(t.piezas()).toEqual([1]);
    expect(t.result.current.cantidad).toBe(1);
    expect(t.claves()[1]).toBe(t.claves()[0]);
  });

  // @ac AC-10.1
  it.each([
    ['sin red', 0, 'SIN_RED'],
    ['408', 408, 'TIEMPO_AGOTADO'],
    ['429', 429, 'DEMASIADAS_PETICIONES'],
    ['500', 500, 'ERROR_INTERNO'],
    ['503', 503, 'SERVICIO_OCUPADO'],
    ['un 201 cuyo cuerpo no llegó entero', 201, 'RESPUESTA_INVALIDA'],
    ['401, que llega antes de mirar la clave', 401, 'TOKEN_INVALIDO'],
  ])('%s: repite la clave, también la tercera vez', async (_caso, estado, codigo) => {
    const t = await telefono();
    t.s.fallarUnaVez('agregar', errorSimulado(estado, codigo, 'x'));
    t.s.fallarUnaVez('agregar', errorSimulado(estado, codigo, 'x'));
    for (let i = 0; i < 3; i++) await t.agregar();
    expect(new Set(t.claves()).size).toBe(1);
    expect(t.piezas()).toEqual([1]);
  });

  // @ac AC-10.1
  it.each([
    ['403', 403, 'ORDEN_BLOQUEADA'],
    ['404', 404, 'RECURSO_NO_ENCONTRADO'],
    ['409', 409, 'PLATILLO_NO_DISPONIBLE'],
    ['422', 422, 'PAYLOAD_INVALIDO'],
  ])('un %s dice que no: el siguiente toque es otro intento', async (_caso, estado, codigo) => {
    const t = await telefono();
    t.s.fallarUnaVez('agregar', errorSimulado(estado, codigo, 'x'));
    await t.agregar();
    await t.agregar();
    expect(new Set(t.claves()).size).toBe(2);
  });

  // @ac AC-10.1
  it('una lectura que no lo trae, y lo que se pida entre tanto, no acaban con la duda', async () => {
    const t = await telefono();
    await t.agregar(PLATILLO_A); // uno igual, de antes, no es la prueba de que éste quedara
    t.s.fallarUnaVez('agregar', errorSimulado(0, 'SIN_RED', 'x'));
    await t.agregar(PLATILLO_A);
    await t.lee(t.s.orden());
    // Otro platillo, otra cantidad y otra nota son otros intentos.
    await t.agregar(PLATILLO_B);
    await t.agregar(PLATILLO_A, 2);
    await t.agregar(PLATILLO_A, 1, 'Sin sal');
    await t.agregar(PLATILLO_A);
    const claves = t.claves();
    expect(new Set(claves.slice(0, 5)).size).toBe(5);
    expect(claves[5]).toBe(claves[1]);
  });
});

describe('dos iguales a propósito son dos', () => {
  // @ac AC-10.1
  it('uno tras otro, y también si el primero sigue en camino', async () => {
    const t = await telefono();
    await t.agregar();
    const soltar = t.s.retener('agregar');
    let toques!: Promise<boolean>[];
    await act(async () => void (toques = [t.result.current.agregar(PLATILLO_A), t.result.current.agregar(PLATILLO_A)]));
    soltar();
    await act(() => Promise.all(toques));
    expect(t.piezas()).toEqual([1, 1, 1]);
    expect(new Set(t.claves()).size).toBe(3);
  });

  // @ac AC-10.1
  it('dos toques después de uno en duda: el primero lo repite y el segundo es otro', async () => {
    const t = await telefono();
    t.s.perderRespuesta('agregar');
    await t.agregar();
    await act(() => Promise.all([t.result.current.agregar(PLATILLO_A), t.result.current.agregar(PLATILLO_A)]));
    expect(t.piezas()).toEqual([1, 1]);
  });

  // @ac AC-10.1
  it('dos en duda del mismo platillo: cada toque repite uno', async () => {
    const t = await telefono();
    t.s.perderRespuesta('agregar');
    await t.agregar();
    t.s.fallarUnaVez('agregar', errorSimulado(0, 'SIN_RED', 'x')); // la repetición tampoco llega
    await act(() => Promise.all([t.result.current.agregar(PLATILLO_A), t.result.current.agregar(PLATILLO_A)]));
    expect(t.piezas()).toEqual([1, 1]);
    // La respuesta del segundo ya enseñó los dos: no queda nada en duda.
    await t.agregar();
    expect(t.piezas()).toEqual([1, 1, 1]);
  });

  // Guacamole, se pierde, se vuelve y se toca otra vez, y también se pierde. La orden enseña uno y la persona quiere dos.
  // @ac AC-10.1
  it.each([
    ['el primero', 'perder', 'fallar'],
    ['el segundo', 'fallar', 'perder'],
  ])('dos en duda y sólo quedó %s: en cuanto la orden enseña uno, tocar es pedir otro', async (_cual, primero, segundo) => {
    const t = await telefono();
    const queFalle = (como: string) => (como === 'perder' ? t.s.perderRespuesta('agregar') : t.s.fallarUnaVez('agregar', errorSimulado(0, 'SIN_RED', 'x')));
    const soltar = t.s.retener('agregar');
    let toques!: Promise<boolean>[];
    await act(async () => void (toques = [t.result.current.agregar(PLATILLO_A), t.result.current.agregar(PLATILLO_A)]));
    queFalle(primero);
    soltar();
    await act(() => toques[0]!.then(() => queFalle(segundo)));
    await act(() => toques[1]!);
    expect(t.piezas()).toEqual([1]);
    await t.lee(t.s.orden());
    expect(await t.agregar()).toBe(true);
    expect(t.piezas()).toEqual([1, 1]);
    expect(t.result.current.cantidad).toBe(2);
    expect(new Set(t.claves()).size).toBe(3);
  });

  // @ac AC-10.1
  it.each([
    ['la mesa', (t: Awaited<ReturnType<typeof telefono>>) => t.lee(t.s.orden())],
    ['la respuesta de otro platillo', (t: Awaited<ReturnType<typeof telefono>>) => t.agregar(PLATILLO_B)],
    [
      'la respuesta de otro platillo, con algo que falla detrás',
      async (t: Awaited<ReturnType<typeof telefono>>) => {
        t.s.fallarUnaVez('deshacer', errorSimulado(503, 'SERVICIO_OCUPADO', 'x'));
        await act(() => Promise.all([t.result.current.agregar(PLATILLO_B), t.result.current.deshacer()]));
      },
    ],
  ])('si %s ya lo enseñó en la orden, tocar otra vez es pedir otro', async (_quien, enterarse) => {
    const t = await telefono();
    t.s.perderRespuesta('agregar');
    await t.agregar();
    await enterarse(t);
    await t.agregar();
    expect(t.s.orden()!.items.filter((i) => i.platillo_id === PLATILLO_A)).toHaveLength(2);
  });

  // @ac AC-10.1
  it('si la ronda salió sin que se supiera, el de la siguiente es otro', async () => {
    const t = await telefono();
    await t.agregar(PLATILLO_B);
    await t.lee(t.s.orden());
    t.s.perderRespuesta('agregar');
    await t.agregar(PLATILLO_A);
    t.s.cerrarRonda();
    await t.lee(null);
    expect(await t.agregar(PLATILLO_A)).toBe(true);
    expect(t.piezas()).toEqual([1]);
    expect(new Set(t.claves()).size).toBe(3);
  });

  it('otra sesión no hereda lo que quedó en duda en la anterior', async () => {
    const t = await telefono();
    t.s.fallarUnaVez('agregar', errorSimulado(0, 'SIN_RED', 'x'));
    await t.agregar();
    await t.lee(null, 'OTRA');
    await t.agregar();
    expect(new Set(t.claves()).size).toBe(2);
  });
});

describe('en la pantalla', () => {
  beforeEach(() => void vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => void vi.useRealTimers());

  // @ac AC-10.1
  it('un toque sin respuesta y otro dejan un guacamole en la orden', async () => {
    const { u, orden } = await montarMesa(`/m/${CODIGO_SEMILLA}/platillo/${PLATILLO_A}`, { esperarMesa: false, orden: { alCambiar: () => undefined } });
    orden.perderRespuesta('agregar');
    const boton = await screen.findByRole('button', { name: /^Agregar a mi orden/ });
    await u.click(boton);
    expect(await screen.findByRole('alert')).toHaveTextContent('Sin conexión');
    await u.click(boton);
    await screen.findByText('Agregado a tu orden');
    expect(orden.orden()!.items).toMatchObject([{ platillo_id: PLATILLO_A, cantidad: 1 }]);
  });
});

describe('la petición', () => {
  // @ac AC-10.1
  it('lleva la clave en `Idempotency-Key`, y nada de ella en el cuerpo', async () => {
    const pedidas: [string, RequestInit][] = [];
    const real = crearServicioOrden((url, init) => {
      pedidas.push([String(url), init!]);
      return Promise.resolve(new Response('{}', { status: 409 }));
    });
    await expect(real.agregar(PLATILLO_A, 2, null, 'mi-clave')).rejects.toBeInstanceOf(ErrorApi);
    const [[url, init]] = pedidas as [[string, RequestInit]];
    expect([url, init.method]).toEqual(['/api/v1/p/orden/items', 'POST']);
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBe('mi-clave');
    expect(JSON.parse(String(init.body))).toEqual({ platillo_id: PLATILLO_A, cantidad: 2 });
  });
});
