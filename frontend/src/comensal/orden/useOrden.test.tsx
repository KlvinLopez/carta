import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import type { SesionEstado } from '../entrada/servicio';
import { crearAlmacenOrden } from './almacenOrden';
import type { CambiosItem, ItemDeOrden, MiOrden, ServicioOrden } from './servicioOrden';
import { diferido } from './utilesPrueba';
import { useOrden } from './useOrden';

const P = '00000000-0000-4000-8000-000000001001';
const item = (cantidad: number, id = 'i1'): ItemDeOrden => ({ id, platillo_id: P, nombre: 'Guacamole', cantidad, notas: null, precio_unitario: 145, subtotal: 145 * cantidad });
const orden = (cantidad: number, estado: MiOrden['estado'] = 'armando'): MiOrden => ({ id: 'o1', estado, items: [item(cantidad)], subtotal: 145 * cantidad });
const error = (estado: number, codigo: string) => new ErrorApi(estado, codigo, 'x');
const SIN_RED = error(0, 'SIN_RED');

/** Un servicio cuyas respuestas controla la prueba: cada llamada espera su turno en `pendientes`. */
function servicioManual() {
  const llamadas: { metodo: string; argumentos: unknown[]; d: ReturnType<typeof diferido<MiOrden>> }[] = [];
  const crear = (metodo: string) => (...argumentos: unknown[]) => {
    const d = diferido<MiOrden>();
    llamadas.push({ metodo, argumentos, d });
    return d.promesa;
  };
  const servicio: ServicioOrden = {
    agregar: crear('agregar') as ServicioOrden['agregar'],
    cambiar: crear('cambiar') as (id: string, c: CambiosItem) => Promise<MiOrden>,
    quitar: crear('quitar') as ServicioOrden['quitar'],
    confirmar: crear('confirmar') as ServicioOrden['confirmar'],
    deshacer: crear('deshacer') as ServicioOrden['deshacer'],
    noVoyAPedir: crear('noVoyAPedir') as ServicioOrden['noVoyAPedir'],
    llamarMesero: () => Promise.reject(SIN_RED),
  };
  return { servicio, llamadas, de: (metodo: string) => llamadas.filter((l) => l.metodo === metodo) };
}

const montar = (servicio: ServicioOrden, estado: SesionEstado | null = null, sesionId = 'S') => {
  const almacen = crearAlmacenOrden(); // uno solo: un almacén nuevo por render reinicia el efecto de la sesión
  return renderHook((props: { estado: SesionEstado | null; sesionId: string }) => useOrden({ sesionId: props.sesionId, estado: props.estado, servicio, almacen }), {
    initialProps: { estado, sesionId },
  });
};

const liberar = () => act(async () => void (await Promise.resolve()));
const asentar = async () => {
  await liberar();
  await liberar();
};
const estadoCon = (mi_orden: MiOrden | null | undefined) => ({ id: 'S', yo: 'y', miembros: [], total_miembros: 1, listos: 0, mi_orden }) as unknown as SesionEstado;

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe('acciones en cola', () => {
  // @ac AC-10.2
  it('dos «+» seguidos salen uno tras otro y la pantalla queda en lo que dijo la última respuesta', async () => {
    const m = servicioManual();
    const { result } = montar(m.servicio, estadoCon(orden(1)));
    await asentar();
    let a!: Promise<boolean>, b!: Promise<boolean>;
    await act(async () => {
      a = result.current.cambiar('i1', { cantidad: 2 });
      b = result.current.cambiar('i1', { cantidad: 3 });
    });
    // Optimista: ya se ve 3; el servidor sólo ha recibido la primera.
    expect(result.current.orden!.items[0]!.cantidad).toBe(3);
    expect(m.de('cambiar')).toHaveLength(1);
    await act(async () => {
      m.de('cambiar')[0]!.d.resolver(orden(2));
      await a;
    });
    expect(m.de('cambiar')).toHaveLength(2);
    // La respuesta de la primera no pisa lo que ya se pidió después.
    expect(result.current.orden!.items[0]!.cantidad).toBe(3);
    await act(async () => {
      m.de('cambiar')[1]!.d.resolver(orden(3));
      await b;
    });
    expect(result.current.orden!.items[0]!.cantidad).toBe(3);
  });

  // @ac AC-10.2
  it('si dos acciones seguidas fallan, la pantalla vuelve a lo último que confirmó el servidor', async () => {
    const m = servicioManual();
    const { result } = montar(m.servicio, estadoCon(orden(1)));
    await asentar();
    let a!: Promise<boolean>, b!: Promise<boolean>;
    await act(async () => {
      a = result.current.cambiar('i1', { cantidad: 2 });
      b = result.current.cambiar('i1', { cantidad: 3 });
    });
    await act(async () => {
      m.de('cambiar')[0]!.d.rechazar(error(503, 'X'));
      await a;
    });
    await act(async () => {
      m.de('cambiar')[1]!.d.rechazar(error(503, 'X'));
      await b;
    });
    expect(result.current.orden!.items[0]!.cantidad).toBe(1);
    expect(result.current.ocupado).toBe(false);
  });
});

describe('Idempotency-Key de confirmar', () => {
  const claves = (m: ReturnType<typeof servicioManual>) => m.de('confirmar').map((l) => l.argumentos[0]);

  // @ac AC-11.1
  it('confirmar falla por red, se agrega otro platillo y se confirma otra vez: claves distintas', async () => {
    const m = servicioManual();
    const { result } = montar(m.servicio, estadoCon(orden(1)));
    await asentar();
    let c!: Promise<boolean>;
    await act(async () => {
      c = result.current.confirmar();
    });
    await act(async () => {
      m.de('confirmar')[0]!.d.rechazar(SIN_RED);
      await c;
    });
    let ag!: Promise<boolean>;
    await act(async () => {
      ag = result.current.agregar(P, 1);
    });
    await act(async () => {
      m.de('agregar')[0]!.d.resolver(orden(2));
      await ag;
    });
    await act(async () => {
      c = result.current.confirmar();
    });
    await act(async () => {
      m.de('confirmar')[1]!.d.resolver(orden(2, 'confirmada'));
      await c;
    });
    expect(claves(m)[0]).not.toBe(claves(m)[1]);
  });

  // @ac AC-11.1
  it('un 409 CUENTA_CERRADA es definitivo: el siguiente intento lleva clave nueva', async () => {
    const m = servicioManual();
    const { result } = montar(m.servicio, estadoCon(orden(1)));
    await asentar();
    let c!: Promise<boolean>;
    await act(async () => {
      c = result.current.confirmar();
    });
    await act(async () => {
      m.de('confirmar')[0]!.d.rechazar(error(409, 'CUENTA_CERRADA'));
      await c;
    });
    await act(async () => {
      c = result.current.confirmar();
    });
    await act(async () => {
      m.de('confirmar')[1]!.d.rechazar(error(403, 'ORDEN_BLOQUEADA'));
      await c;
    });
    expect(claves(m)[0]).not.toBe(claves(m)[1]);
  });

  // @ac AC-11.1
  it('red, 408, 429 y 5xx conservan la clave; deshacer la anula; el doble toque comparte clave', async () => {
    for (const fallo of [SIN_RED, error(408, 'X'), error(429, 'DEMASIADAS_PETICIONES'), error(503, 'X')]) {
      const m = servicioManual();
      const { result, unmount } = montar(m.servicio, estadoCon(orden(1)));
      await asentar();
      let c!: Promise<boolean>;
      await act(async () => {
      c = result.current.confirmar();
    });
      await act(async () => {
        m.de('confirmar')[0]!.d.rechazar(fallo);
        await c;
      });
      await act(async () => {
      c = result.current.confirmar();
    });
      await act(async () => {
        m.de('confirmar')[1]!.d.resolver(orden(1, 'confirmada'));
        await c;
      });
      expect(claves(m)[0]).toBe(claves(m)[1]);
      unmount();
    }
    // Doble toque: dos llamadas seguidas, una sola clave.
    const m = servicioManual();
    const { result } = montar(m.servicio, estadoCon(orden(1)));
    await asentar();
    let a!: Promise<boolean>, b!: Promise<boolean>;
    await act(async () => {
      a = result.current.confirmar();
      b = result.current.confirmar();
    });
    await act(async () => {
      m.de('confirmar')[0]!.d.rechazar(SIN_RED);
      await a;
    });
    await act(async () => {
      m.de('confirmar')[1]!.d.resolver(orden(1, 'confirmada'));
      await b;
    });
    expect(claves(m)[0]).toBe(claves(m)[1]);
  });

  // @ac AC-11.3
  it('deshacer anula la clave: confirmar de nuevo lleva otra', async () => {
    const m = servicioManual();
    const { result } = montar(m.servicio, estadoCon(orden(1)));
    await asentar();
    let c!: Promise<boolean>;
    await act(async () => {
      c = result.current.confirmar();
    });
    await act(async () => {
      m.de('confirmar')[0]!.d.rechazar(SIN_RED);
      await c;
    });
    let d!: Promise<boolean>;
    await act(async () => {
      d = result.current.deshacer();
    });
    await act(async () => {
      m.de('deshacer')[0]!.d.resolver(orden(1));
      await d;
    });
    await act(async () => {
      c = result.current.confirmar();
    });
    await act(async () => {
      m.de('confirmar')[1]!.d.resolver(orden(1, 'confirmada'));
      await c;
    });
    expect(claves(m)[0]).not.toBe(claves(m)[1]);
  });

  // @ac AC-11.1
  it('cambiar de sesión reinicia la clave', async () => {
    const m = servicioManual();
    const { result, rerender } = montar(m.servicio, estadoCon(orden(1)));
    await asentar();
    let c!: Promise<boolean>;
    await act(async () => {
      c = result.current.confirmar();
    });
    await act(async () => {
      m.de('confirmar')[0]!.d.rechazar(SIN_RED);
      await c;
    });
    rerender({ estado: estadoCon({ ...orden(1), id: 'o2' }), sesionId: 'OTRA' });
    await asentar();
    await act(async () => {
      c = result.current.confirmar();
    });
    await act(async () => {
      m.de('confirmar')[1]!.d.resolver(orden(1, 'confirmada'));
      await c;
    });
    expect(claves(m)[0]).not.toBe(claves(m)[1]);
  });
});

describe('mi_orden del canal', () => {
  // @ac AC-10.3
  it('`mi_orden` ausente no toca la orden guardada; `null` sí la borra', async () => {
    const almacen = crearAlmacenOrden();
    almacen.guardar('S', orden(2));
    const m = servicioManual();
    const { result, rerender } = renderHook((p: { estado: SesionEstado | null }) => useOrden({ sesionId: 'S', estado: p.estado, servicio: m.servicio, almacen }), {
      initialProps: { estado: null as SesionEstado | null },
    });
    expect(result.current.orden?.items[0]?.cantidad).toBe(2);
    rerender({ estado: estadoCon(undefined) });
    await asentar();
    expect(result.current.orden?.items[0]?.cantidad).toBe(2);
    expect(almacen.leer('S')).not.toBeNull();
    rerender({ estado: estadoCon(null) });
    await asentar();
    expect(result.current.orden).toBeNull();
    expect(almacen.leer('S')).toBeNull();
  });
});

describe('el canal con una acción en vuelo', () => {
  // @ac AC-11.4
  it('un aviso que llega mientras confirmar está en vuelo se aplica al terminar: sin orden y sin «Deshacer»', async () => {
    const m = servicioManual();
    const { result, rerender } = montar(m.servicio, estadoCon(orden(1)));
    await asentar();
    let c!: Promise<boolean>;
    await act(async () => {
      c = result.current.confirmar();
    });
    // Beto confirma el último: sale la comanda y el canal dice que ya no hay orden, con la respuesta de Ana aún en camino.
    rerender({ estado: estadoCon(null), sesionId: 'S' });
    await asentar();
    expect(result.current.orden?.items).toHaveLength(1);
    await act(async () => {
      m.de('confirmar')[0]!.d.resolver(orden(1, 'confirmada'));
      await c;
    });
    expect(result.current.orden).toBeNull();
  });
});
