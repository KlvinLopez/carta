import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import type { SesionEstado } from '../entrada/servicio';
import { crearAlmacenOrden } from './almacenOrden';
import type { CambiosItem, ItemDeOrden, MiOrden, ServicioOrden } from './servicioOrden';
import { crearEscrituras } from './escrituras';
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

describe('una lectura de antes que la pantalla aplica ya con la escritura en vuelo (T-4.69)', () => {
  // @ac AC-11.4
  it.each([
    ['si la escritura sale bien, no la pisa', true, 2],
    ['si la escritura falla, es lo último que se sabe y se aplica', false, 3],
  ])('%s', async (_n, sale, piezas) => {
    const m = servicioManual();
    const almacen = crearAlmacenOrden();
    const escrituras = crearEscrituras();
    const { result, rerender } = renderHook((p: { estado: SesionEstado }) => useOrden({ sesionId: 'S', estado: p.estado, servicio: m.servicio, almacen, escrituras }), {
      initialProps: { estado: estadoCon(orden(1)) },
    });
    await asentar();
    let accion!: Promise<boolean>;
    await act(async () => {
      accion = result.current.agregar(P, 1, null);
    });
    rerender({ estado: estadoCon(orden(3)) });
    await asentar();
    await act(async () => {
      const d = m.de('agregar')[0]!.d;
      if (sale) d.resolver(orden(2));
      else d.rechazar(SIN_RED);
      await accion;
    });
    expect(result.current.orden?.items[0]?.cantidad).toBe(piezas);
  });
});

describe('«inténtalo de nuevo» cuando la orden sí quedó (T-4.69)', () => {
  type Controlador = ReturnType<typeof montar>['result']['current'];
  const nada: MiOrden = { id: 'o1', estado: 'armando', items: [], subtotal: 0 };
  const listo: MiOrden = { ...nada, estado: 'confirmada' };
  const conNota = (nota: string): MiOrden => ({ ...orden(1), items: [{ ...item(1), notas: nota }] });
  /** Cada acción: cómo está antes, qué se toca, qué enseña el servidor si quedó y qué si no. */
  const casos: [string, string, MiOrden, (c: Controlador) => Promise<unknown>, MiOrden | null, MiOrden][] = [
    ['confirmar', 'confirmar', orden(1), (c) => c.confirmar(), orden(1, 'confirmada'), orden(1)],
    ['confirmar, con la ronda ya enviada', 'confirmar', orden(1), (c) => c.confirmar(), null, orden(1)],
    ['deshacer', 'deshacer', orden(1, 'confirmada'), (c) => c.deshacer(), orden(1), orden(1, 'confirmada')],
    ['«No voy a pedir»', 'noVoyAPedir', nada, (c) => c.noVoyAPedir(), listo, nada],
    ['agregar', 'agregar', orden(1), (c) => c.agregar(P, 1, null), orden(2), orden(1)],
    ['cambiar la cantidad', 'cambiar', orden(1), (c) => c.cambiar('i1', { cantidad: 2 }), orden(2), orden(1)],
    ['cambiar la nota', 'cambiar', orden(1), (c) => c.cambiar('i1', { notas: 'sin chile' }), conNota('sin chile'), orden(1)],
    ['quitar', 'quitar', orden(1), (c) => c.quitar('i1'), nada, orden(1)],
    ['quitar, sin orden viva', 'quitar', orden(1), (c) => c.quitar('i1'), null, orden(1)],
  ];

  async function fallar(metodo: string, antes: MiOrden, tocar: (c: Controlador) => Promise<unknown>, fallo = SIN_RED) {
    const m = servicioManual();
    const u = montar(m.servicio, estadoCon(antes));
    await asentar();
    let accion!: Promise<unknown>;
    await act(async () => {
      accion = tocar(u.result.current);
    });
    await act(async () => {
      m.de(metodo)[0]!.d.rechazar(fallo);
      await accion;
    });
    return u;
  }

  // @ac AC-11.4
  it.each(casos)('%s sin respuesta: el aviso se quita en cuanto el servidor enseña que sí quedó', async (_n, metodo, antes, tocar, quedo, noQuedo) => {
    const { result, rerender } = await fallar(metodo, antes, tocar);
    // Confirmar y «No voy a pedir» dicen que no se sabe (T-4.142).
    const dice = metodo === 'confirmar' || metodo === 'noVoyAPedir' ? 'sin_saber' : 'sin_conexion';
    expect(result.current.aviso?.tipo).toBe(dice);
    // Una lectura sin el cambio no lo quita: sigue siendo verdad.
    rerender({ estado: estadoCon({ ...noQuedo }), sesionId: 'S' });
    await asentar();
    expect(result.current.aviso?.tipo).toBe(dice);
    rerender({ estado: estadoCon(quedo), sesionId: 'S' });
    await asentar();
    expect(result.current.aviso).toBeNull();
  });

  // @ac AC-11.4
  it('también el genérico (un 500 que sí guardó) y cuando el aviso del canal llegó antes que el fallo', async () => {
    const m = servicioManual();
    const { result, rerender } = montar(m.servicio, estadoCon(orden(1)));
    await asentar();
    let accion!: Promise<boolean>;
    await act(async () => {
      accion = result.current.confirmar();
    });
    rerender({ estado: estadoCon(orden(1, 'confirmada')), sesionId: 'S' });
    await asentar();
    await act(async () => {
      m.de('confirmar')[0]!.d.rechazar(error(500, 'ERROR_INTERNO'));
      await accion;
    });
    expect(result.current.aviso).toBeNull();
    expect(result.current.orden?.estado).toBe('confirmada');
  });

  // @ac AC-11.4
  it.each([
    ['dos platillos distintos', '00000000-0000-4000-8000-000000001002'],
    ['dos veces el mismo platillo', P],
  ])('con dos «Agregar» en cola (%s) ninguna lectura borra el aviso: no se sabe cuál de las dos enseña', async (_n, segundo) => {
    const m = servicioManual();
    const { result, rerender } = montar(m.servicio, estadoCon(orden(1)));
    await asentar();
    let acciones!: Promise<boolean>[];
    await act(async () => {
      acciones = [result.current.agregar(P, 1, null), result.current.agregar(segundo, 1, null)];
    });
    await act(async () => {
      m.de('agregar')[0]!.d.rechazar(SIN_RED);
      await acciones[0];
    });
    await asentar();
    await act(async () => {
      m.de('agregar')[1]!.d.rechazar(SIN_RED);
      await acciones[1];
    });
    // Sólo entró una: la lectura trae una pieza más, del platillo que pidió la segunda.
    const conUnaMas: MiOrden = segundo === P ? orden(2) : { ...orden(1), items: [item(1), { ...item(1, 'i2'), platillo_id: segundo, nombre: 'Pozole' }], subtotal: 290 };
    rerender({ estado: estadoCon(conUnaMas), sesionId: 'S' });
    await asentar();
    expect(result.current.aviso?.tipo).toBe('sin_conexion');
  });

  // @ac AC-11.4
  it('con un «Agregar» que no llegó, una lectura que sólo cambia otra cosa deja el aviso: cuentan las piezas que ya había', async () => {
    const { result, rerender } = await fallar('agregar', orden(1), (c) => c.agregar(P, 1, null));
    rerender({ estado: estadoCon(conNota('sin chile')), sesionId: 'S' });
    await asentar();
    expect(result.current.orden?.items[0]?.notas).toBe('sin chile');
    expect(result.current.aviso?.tipo).toBe('sin_conexion');
  });

  // @ac AC-11.4
  it('un rechazo con su razón no se quita por lo que enseñe el canal', async () => {
    const { result, rerender } = await fallar('confirmar', orden(1), (c) => c.confirmar(), error(429, 'DEMASIADAS_PETICIONES'));
    expect(result.current.aviso?.tipo).toBe('limite');
    rerender({ estado: estadoCon(orden(1, 'confirmada')), sesionId: 'S' });
    await asentar();
    expect(result.current.aviso?.tipo).toBe('limite');
  });
});

describe('«Confirmar» con la orden que se fue mientras preparaba', () => {
  // En la mesa, `useEntrada` tira las lecturas que salen durante una escritura (T-4.69); sin eso, `null` llega aquí.
  // @ac AC-10.6
  it('la ronda salió y ya no hay orden: no confirma ni se cae', async () => {
    const m = servicioManual();
    const { result, rerender } = montar(m.servicio, estadoCon(orden(1)));
    await asentar();
    await act(async () => result.current.escribirNota('i1', 'sin sal'));
    let confirmar!: Promise<boolean>;
    await act(async () => void (confirmar = result.current.confirmar()));
    expect(m.de('cambiar')).toHaveLength(1);
    await act(async () => rerender({ estado: estadoCon(null), sesionId: 'S' }));
    await act(async () => m.de('cambiar')[0]!.d.resolver({ ...orden(1), items: [{ ...item(1), notas: 'sin sal' }] }));
    await expect(confirmar).resolves.toBe(false);
    expect(m.de('confirmar')).toHaveLength(0);
    expect(result.current.orden).toBeNull();
  });
});

describe('un 404 al cambiar un platillo, leído cuando esta mesa ya no es la de antes (T-4.142)', () => {
  /** El cambio dio 404 y la mesa todavía no contesta. */
  async function esperandoALaMesa() {
    const m = servicioManual();
    const almacen = crearAlmacenOrden();
    const lectura = diferido<void>();
    const h = renderHook((p: { estado: SesionEstado; sesionId: string; mesaCerrada: boolean }) => useOrden({ ...p, servicio: m.servicio, almacen, releer: () => lectura.promesa }), {
      initialProps: { estado: estadoCon(orden(1)), sesionId: 'S', mesaCerrada: false },
    });
    await asentar();
    await act(async () => void h.result.current.cambiar('i1', { cantidad: 2 }));
    await act(async () => m.de('cambiar')[0]!.d.rechazar(error(404, 'ITEM_NO_ENCONTRADO')));
    await asentar();
    return { ...h, contesta: () => act(async () => lectura.resolver()) };
  }
  const SIN_EL = { ...orden(1), items: [] };

  // @ac AC-10.2
  it('en la misma mesa lo dice (control)', async () => {
    const h = await esperandoALaMesa();
    h.rerender({ estado: estadoCon(SIN_EL), sesionId: 'S', mesaCerrada: false });
    await h.contesta();
    expect(h.result.current.aviso).toMatchObject({ tipo: 'ya_no_esta', nombre: 'Guacamole' });
  });

  // @ac AC-10.2
  it.each([
    ['en otra mesa', { sesionId: 'OTRA', mesaCerrada: false }],
    ['con la mesa ya cerrada', { sesionId: 'S', mesaCerrada: true }],
  ])('%s: no dice nada', async (_caso, ahora) => {
    const h = await esperandoALaMesa();
    h.rerender({ estado: estadoCon(SIN_EL), ...ahora });
    await h.contesta();
    await asentar();
    expect(h.result.current.aviso).toBeNull();
  });
});
