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

it('maestra: el canal dice «fuera» con un cambio en vuelo; su 200 no revive la orden ni la copia, y lo encolado no sale', async () => {
  const llamadas: { d: ReturnType<typeof diferido<MiOrden>> }[] = [];
  const cambiar = (..._a: unknown[]) => {
    const d = diferido<MiOrden>();
    llamadas.push({ d });
    return d.promesa;
  };
  const nada = () => Promise.reject(new ErrorApi(0, 'SIN_RED', 'x'));
  const servicio = { agregar: nada, cambiar: cambiar as (id: string, c: CambiosItem) => Promise<MiOrden>, quitar: nada, confirmar: nada, deshacer: nada, noVoyAPedir: nada, llamarMesero: nada } as unknown as ServicioOrden;
  const almacen = crearAlmacenOrden();
  const vista = renderHook((p: { mesaCerrada: boolean }) => useOrden({ sesionId: 'S', estado: estadoCon(orden(1)), servicio, almacen, mesaCerrada: p.mesaCerrada }), { initialProps: { mesaCerrada: false } });
  await act(async () => void (await Promise.resolve()));
  let a!: Promise<boolean>, b!: Promise<boolean>;
  await act(async () => {
    a = vista.result.current.cambiar('i1', { cantidad: 2 });
    b = vista.result.current.cambiar('i1', { cantidad: 3 });
  });
  await act(async () => vista.rerender({ mesaCerrada: true }));
  await act(async () => {
    llamadas[0]!.d.resolver(orden(2));
    await a;
  });
  const tras = llamadas.length;
  if (llamadas[1]) {
    await act(async () => {
      llamadas[1]!.d.resolver(orden(3));
      await b;
    });
  }
  expect(tras).toBe(1);
  expect(vista.result.current.orden).toBeNull();
  expect(copias()).toHaveLength(0);
});

it('maestra: llamar al mesero en vuelo que da 410 después del 403 de la orden no llama un segundo callback', async () => {
  const llamada = diferido<void>();
  const llamadas: { d: ReturnType<typeof diferido<MiOrden>> }[] = [];
  const cambiar = (..._a: unknown[]) => {
    const d = diferido<MiOrden>();
    llamadas.push({ d });
    return d.promesa;
  };
  const nada = () => Promise.reject(new ErrorApi(0, 'SIN_RED', 'x'));
  const servicio = { agregar: nada, cambiar: cambiar as (id: string, c: CambiosItem) => Promise<MiOrden>, quitar: nada, confirmar: nada, deshacer: nada, noVoyAPedir: nada, llamarMesero: () => llamada.promesa } as unknown as ServicioOrden;
  const avisos: string[] = [];
  const almacen = crearAlmacenOrden();
  const { result } = renderHook(() => useOrden({ sesionId: 'S', estado: estadoCon(orden(1)), servicio, almacen, alSalirDeLaMesa: () => void avisos.push('fuera'), alCerrarse: () => void avisos.push('cerrada') }));
  await act(async () => void (await Promise.resolve()));
  let a!: Promise<boolean>, l!: Promise<boolean>;
  await act(async () => {
    l = result.current.llamarMesero();
    a = result.current.cambiar('i1', { cantidad: 2 });
  });
  await act(async () => {
    llamadas[0]!.d.rechazar(new ErrorApi(403, 'FUERA_DE_LA_MESA', 'x'));
    await a;
  });
  await act(async () => {
    llamada.rechazar(new ErrorApi(410, 'SESION_CERRADA', 'x'));
    await l;
  });
  expect(avisos).toEqual(['fuera']);
});

it('llamar al mesero con la orden ya terminada no sale al servidor', async () => {
  let salidas = 0;
  const nada = () => Promise.reject(new ErrorApi(0, 'SIN_RED', 'x'));
  const servicio = { agregar: nada, cambiar: nada, quitar: nada, confirmar: nada, deshacer: nada, noVoyAPedir: nada, llamarMesero: () => { salidas += 1; return Promise.resolve({ id: 'l', creada_en: 'x' }); } } as unknown as ServicioOrden;
  const almacen = crearAlmacenOrden();
  const vista = renderHook((p: { mesaCerrada: boolean }) => useOrden({ sesionId: 'S', estado: estadoCon(orden(1)), servicio, almacen, mesaCerrada: p.mesaCerrada }), { initialProps: { mesaCerrada: false } });
  await act(async () => vista.rerender({ mesaCerrada: true }));
  await act(async () => void (await vista.result.current.llamarMesero()));
  expect(salidas).toBe(0);
});

it('el canal dice «fuera» con una sola acción en vuelo: su 200 no pinta la orden ni escribe la copia', async () => {
  const llamadas: { d: ReturnType<typeof diferido<MiOrden>> }[] = [];
  const cambiar = (..._a: unknown[]) => {
    const d = diferido<MiOrden>();
    llamadas.push({ d });
    return d.promesa;
  };
  const nada = () => Promise.reject(new ErrorApi(0, 'SIN_RED', 'x'));
  const servicio = { agregar: nada, cambiar: cambiar as (id: string, c: CambiosItem) => Promise<MiOrden>, quitar: nada, confirmar: nada, deshacer: nada, noVoyAPedir: nada, llamarMesero: nada } as unknown as ServicioOrden;
  const almacen = crearAlmacenOrden();
  const vista = renderHook((p: { mesaCerrada: boolean }) => useOrden({ sesionId: 'S', estado: estadoCon(orden(1)), servicio, almacen, mesaCerrada: p.mesaCerrada }), { initialProps: { mesaCerrada: false } });
  await act(async () => void (await Promise.resolve()));
  let a!: Promise<boolean>;
  await act(async () => {
    a = vista.result.current.cambiar('i1', { cantidad: 2 });
  });
  await act(async () => vista.rerender({ mesaCerrada: true }));
  await act(async () => {
    llamadas[0]!.d.resolver(orden(2));
    expect(await a).toBe(false);
  });
  expect(vista.result.current.orden).toBeNull();
  expect(copias()).toHaveLength(0);
});
