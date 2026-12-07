import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import type { SesionEstado } from '../entrada/servicio';
import { crearAlmacenOrden } from './almacenOrden';
import type { CambiosItem, ItemDeOrden, MiOrden, ServicioOrden } from './servicioOrden';
import { diferido } from './utilesPrueba';
import { useOrden } from './useOrden';

const P = '00000000-0000-4000-8000-000000001001';
const item = (cantidad: number): ItemDeOrden => ({ id: 'i1', platillo_id: P, nombre: 'Guacamole', cantidad, notas: 'sin cebolla', precio_unitario: 145, subtotal: 145 * cantidad });
const orden = (cantidad: number): MiOrden => ({ id: 'o1', estado: 'armando', items: [item(cantidad)], subtotal: 145 * cantidad });
const estadoCon = (mi_orden: MiOrden) => ({ id: 'S', yo: 'y', miembros: [], total_miembros: 1, listos: 0, mi_orden }) as unknown as SesionEstado;
const copias = () => Object.keys(window.localStorage).filter((k) => k.startsWith('carta:orden:v1'));

beforeEach(() => window.localStorage.clear());

function montar() {
  const llamadas: { d: ReturnType<typeof diferido<MiOrden>> }[] = [];
  const cambiar = (..._a: unknown[]) => {
    const d = diferido<MiOrden>();
    llamadas.push({ d });
    return d.promesa;
  };
  const nada = () => Promise.reject(new ErrorApi(0, 'SIN_RED', 'x'));
  const servicio = { agregar: nada, cambiar: cambiar as (id: string, c: CambiosItem) => Promise<MiOrden>, quitar: nada, confirmar: nada, deshacer: nada, noVoyAPedir: nada, llamarMesero: nada } as unknown as ServicioOrden;
  const cuenta = { fuera: 0, cerrada: 0 };
  const almacen = crearAlmacenOrden();
  const hook = renderHook(() =>
    useOrden({ sesionId: 'S', estado: estadoCon(orden(1)), servicio, almacen, alSalirDeLaMesa: () => void cuenta.fuera++, alCerrarse: () => void cuenta.cerrada++ }),
  );
  return { llamadas, cuenta, ...hook };
}

it('tras un 403 FUERA_DE_LA_MESA la cola no manda más y no revive la orden', async () => {
  const { llamadas, cuenta, result } = montar();
  await act(async () => void (await Promise.resolve()));
  let a!: Promise<boolean>, b!: Promise<boolean>;
  await act(async () => {
    a = result.current.cambiar('i1', { cantidad: 2 });
    b = result.current.cambiar('i1', { cantidad: 3 });
  });
  await act(async () => {
    llamadas[0]!.d.rechazar(new ErrorApi(403, 'FUERA_DE_LA_MESA', 'x'));
    await a;
  });
  const tras403 = llamadas.length;
  if (llamadas[1]) {
    await act(async () => {
      llamadas[1]!.d.resolver(orden(3));
      await b;
    });
  }
  expect(tras403).toBe(1);
  expect(result.current.orden).toBeNull();
  expect(copias()).toHaveLength(0);
  expect(cuenta.fuera).toBe(1);
});

it('403 y después 410 en la acción encolada: un solo callback, el del primero', async () => {
  const { llamadas, cuenta, result } = montar();
  await act(async () => void (await Promise.resolve()));
  let a!: Promise<boolean>, b!: Promise<boolean>;
  await act(async () => {
    a = result.current.cambiar('i1', { cantidad: 2 });
    b = result.current.cambiar('i1', { cantidad: 3 });
  });
  await act(async () => {
    llamadas[0]!.d.rechazar(new ErrorApi(403, 'FUERA_DE_LA_MESA', 'x'));
    await a;
  });
  if (llamadas[1]) {
    await act(async () => {
      llamadas[1]!.d.rechazar(new ErrorApi(410, 'SESION_CERRADA', 'x'));
      await b;
    });
  }
  expect(await b).toBe(false);
  expect(cuenta).toEqual({ fuera: 1, cerrada: 0 });
  expect(copias()).toHaveLength(0);
});

it('un aviso del canal que llega después del 403 tampoco revive la orden', async () => {
  const { llamadas, result, rerender } = montar();
  await act(async () => void (await Promise.resolve()));
  let a!: Promise<boolean>;
  await act(async () => {
    a = result.current.cambiar('i1', { cantidad: 2 });
  });
  await act(async () => {
    llamadas[0]!.d.rechazar(new ErrorApi(403, 'FUERA_DE_LA_MESA', 'x'));
    await a;
  });
  rerender();
  expect(result.current.orden).toBeNull();
  expect(copias()).toHaveLength(0);
});
