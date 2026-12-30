import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import type { Relectura, SesionEstado } from '../entrada/servicio';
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
    const lectura = diferido<Relectura>();
    const h = renderHook((p: { estado: SesionEstado; sesionId: string; mesaCerrada: boolean }) => useOrden({ ...p, servicio: m.servicio, almacen, releer: () => lectura.promesa }), {
      initialProps: { estado: estadoCon(orden(1)), sesionId: 'S', mesaCerrada: false },
    });
    await asentar();
    await act(async () => void h.result.current.cambiar('i1', { cantidad: 2 }));
    await act(async () => m.de('cambiar')[0]!.d.rechazar(error(404, 'ITEM_NO_ENCONTRADO')));
    await asentar();
    return { ...h, contesta: () => act(async () => lectura.resolver({ estado: estadoCon(SIN_EL), reintentarEnS: null })) };
  }
  const SIN_EL = { ...orden(1), items: [] };

  // @ac AC-10.2
  it('en la misma mesa lo dice (control)', async () => {
    const h = await esperandoALaMesa();
    h.rerender({ estado: estadoCon(SIN_EL), sesionId: 'S', mesaCerrada: false });
    await h.contesta();
    expect(h.result.current.aviso).toMatchObject({ tipo: 'ya_no_esta', renglones: [{ id: 'i1', nombre: 'Guacamole' }] });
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

describe('lo que dice la mesa leída después de la acción (T-4.142)', () => {
  const GUACAMOLE = item(1);
  const FLAN: ItemDeOrden = { ...item(1, 'i2'), nombre: 'Flan' };
  const con = (items: ItemDeOrden[], cambios: Partial<MiOrden> = {}): MiOrden => ({ id: 'o1', estado: 'armando', items, subtotal: 145 * items.length, ...cambios });

  /** `mesa.ahora` es lo que contesta la siguiente lectura (`null`, no se pudo leer); lo que se ve lo cambia `enseña`. */
  async function enLaMesa(mia: MiOrden | null) {
    const m = servicioManual();
    const almacen = crearAlmacenOrden();
    const mesa = { ahora: estadoCon(mia) as SesionEstado | null, tarda: Promise.resolve() };
    const releer = async (): Promise<Relectura> => {
      await mesa.tarda;
      return { estado: mesa.ahora, reintentarEnS: null };
    };
    const h = renderHook((p: { estado: SesionEstado }) => useOrden({ ...p, sesionId: 'S', servicio: m.servicio, almacen, releer }), { initialProps: { estado: estadoCon(mia) } });
    await asentar();
    const responder = async (metodo: string, como: MiOrden | ErrorApi) => {
      const { d } = m.de(metodo).at(-1)!;
      await act(async () => (como instanceof ErrorApi ? d.rechazar(como) : d.resolver(como)));
      await act(async () => void (await new Promise((r) => setTimeout(r, 350)))); // la segunda lectura, si hace falta
    };
    const ensena = (nueva: MiOrden | null) => act(async () => h.rerender({ estado: estadoCon(nueva) }));
    const tocar = async (que: (c: typeof h.result.current) => Promise<boolean>) => {
      let quedo!: Promise<boolean>;
      await act(async () => void (quedo = que(h.result.current)));
      return { quedo }; // envuelta: devuelta sola, el `await` de quien toca esperaría la respuesta
    };
    return { m, h, mesa, responder, ensena, tocar, aviso: () => h.result.current.aviso, nombres: () => h.result.current.orden?.items.map((i) => i.nombre) };
  }
  type Escena = Awaited<ReturnType<typeof enLaMesa>>;
  const escribir = (e: Escena, ...ids: string[]) => act(async () => ids.forEach((id) => e.h.result.current.escribirNota(id, 'sin nuez')));

  // @ac AC-11.1
  it.each([
    ['sigue confirmada', 'confirmada', true],
    ['se deshizo', 'armando', false],
  ] as const)('confirmar otra vez con la clave en duda: si %s, contesta %s → %s', async (_que, estado, quedo) => {
    const e = await enLaMesa(con([GUACAMOLE]));
    await e.tocar((c) => c.confirmar());
    await e.responder('confirmar', SIN_RED);
    e.mesa.ahora = estadoCon(con([GUACAMOLE], { estado }));
    const segundo = await e.tocar((c) => c.confirmar());
    await e.responder('confirmar', con([GUACAMOLE], { estado: 'confirmada' }));
    await expect(segundo.quedo).resolves.toBe(quedo);
    expect(e.h.result.current.orden!.estado).toBe(estado);
  });

  // @ac AC-11.5
  it('un «Confirmar» que no pasó no le deja su intento a «No voy a pedir»', async () => {
    const e = await enLaMesa(con([GUACAMOLE]));
    await e.tocar((c) => c.confirmar());
    await e.responder('confirmar', error(429, 'DEMASIADAS_PETICIONES'));
    await e.ensena(con([])); // en otra pestaña se quitó todo
    await e.tocar((c) => c.noVoyAPedir());
    await e.responder('noVoyAPedir', SIN_RED);
    e.mesa.ahora = estadoCon(con([])); // y ahí mismo se deshizo
    await e.tocar((c) => c.noVoyAPedir());
    await e.responder('noVoyAPedir', con([], { estado: 'confirmada' }));
    expect(e.m.de('noVoyAPedir')[0]!.argumentos[0]).not.toBe(e.m.de('confirmar')[0]!.argumentos[0]);
    expect(e.aviso()).toMatchObject({ tipo: 'deshecha', que: 'no_voy' });
  });

  // @ac AC-11.5
  // @ac AC-29.4
  it('«No voy a pedir» y el personal cerró mi cuenta: no se deshizo, y no pide tocarlo otra vez', async () => {
    const e = await enLaMesa(null);
    await e.tocar((c) => c.noVoyAPedir());
    await e.responder('noVoyAPedir', SIN_RED);
    e.mesa.ahora = { ...estadoCon(null), miembros: [{ id: 'y', estado: 'cuenta_cerrada' }] } as unknown as SesionEstado;
    await e.tocar((c) => c.noVoyAPedir());
    await e.responder('noVoyAPedir', con([], { estado: 'confirmada' }));
    expect(e.aviso()).toBeNull();
  });

  // @ac AC-10.2
  it('se pinta lo leído aunque la mesa diga lo mismo que la última vez: lo que se veía era de una respuesta', async () => {
    const e = await enLaMesa(con([GUACAMOLE]));
    await e.tocar((c) => c.agregar(P));
    await e.responder('agregar', con([GUACAMOLE, FLAN]));
    expect(e.nombres()).toEqual(['Guacamole', 'Flan']); // la mesa todavía no lo enseña, y en otra pestaña ya se quitó
    await e.tocar((c) => c.cambiar('i2', { cantidad: 2 }));
    await e.responder('cambiar', error(404, 'ITEM_NO_ENCONTRADO'));
    expect(e.aviso()).toMatchObject({ tipo: 'ya_no_esta', renglones: [{ id: 'i2', nombre: 'Flan' }], conNota: false });
    expect(e.nombres()).toEqual(['Guacamole']);
  });

  // @ac AC-10.6
  it('se fueron dos con su nota y se tocó uno: se dicen los dos', async () => {
    const e = await enLaMesa(con([GUACAMOLE, FLAN]));
    await escribir(e, 'i1', 'i2');
    e.mesa.ahora = estadoCon(con([]));
    await e.tocar((c) => c.cambiar('i1', { cantidad: 2 }));
    await e.responder('cambiar', error(404, 'ITEM_NO_ENCONTRADO'));
    expect(e.aviso()).toEqual({ tipo: 'ya_no_esta', renglones: [{ id: 'i1', nombre: 'Guacamole' }, { id: 'i2', nombre: 'Flan' }], conNota: true });
  });

  // @ac AC-10.6
  it.each([
    ['«+»', 'cambiar', (c) => c.cambiar('i2', { cantidad: 2 }), [{ ...FLAN, cantidad: 2 }]],
    ['«Quitar»', 'quitar', (c) => c.quitar('i2'), []],
  ] as [string, string, (c: ReturnType<typeof useOrden>) => Promise<boolean>, ItemDeOrden[]][])(
    'con otro toque en la cola (%s), la nota del que se fue también se dice',
    async (_boton, metodo, toque, quedan) => {
      const e = await enLaMesa(con([GUACAMOLE, FLAN]));
      e.mesa.ahora = estadoCon(con(quedan)); // en otra pestaña se quitó el guacamole, y aquí todavía no se sabe
      await escribir(e, 'i1');
      await e.tocar((c) => c.cambiar('i1', { notas: 'sin nuez' })); // al salir del campo
      await e.tocar(toque);
      await e.responder('cambiar', error(404, 'ITEM_NO_ENCONTRADO'));
      await e.responder(metodo, con(quedan));
      expect(e.aviso()).toEqual({ tipo: 'ya_no_esta', renglones: [{ id: 'i1', nombre: 'Guacamole' }], conNota: true });
    },
  );

  // @ac AC-10.6
  it('la nota que no se pudo guardar y el platillo que se fue: lo dice la respuesta de otro toque', async () => {
    const e = await enLaMesa(con([GUACAMOLE, FLAN]));
    await escribir(e, 'i1');
    await e.tocar((c) => c.cambiar('i1', { notas: 'sin nuez' }));
    await e.responder('cambiar', SIN_RED);
    await e.tocar((c) => c.cambiar('i2', { cantidad: 2 }));
    await e.responder('cambiar', con([{ ...FLAN, cantidad: 2 }]));
    expect(e.aviso()).toEqual({ tipo: 'ya_no_esta', renglones: [{ id: 'i1', nombre: 'Guacamole' }], conNota: true });
  });

  // @ac AC-10.2
  it('se tocaron dos que ya no estaban, uno detrás de otro: se dicen los dos', async () => {
    const e = await enLaMesa(con([GUACAMOLE, FLAN]));
    e.mesa.ahora = estadoCon(con([]));
    await e.tocar((c) => c.cambiar('i1', { cantidad: 2 }));
    await e.tocar((c) => c.cambiar('i2', { cantidad: 2 }));
    e.m.de('cambiar')[0]!.d.rechazar(error(404, 'ITEM_NO_ENCONTRADO'));
    await asentar();
    await e.responder('cambiar', error(404, 'ITEM_NO_ENCONTRADO'));
    expect(e.aviso()).toEqual({ tipo: 'ya_no_esta', renglones: [{ id: 'i1', nombre: 'Guacamole' }, { id: 'i2', nombre: 'Flan' }], conNota: false });
  });

  // @ac AC-11.1
  it.each([
    ['confirmar', (c) => c.confirmar(), con([GUACAMOLE])],
    ['noVoyAPedir', (c) => c.noVoyAPedir(), null],
  ] as [string, (c: ReturnType<typeof useOrden>) => Promise<boolean>, MiOrden | null][])(
    '%s sin red, y el otro toque lo contesta el servidor pero la mesa no se lee: sigue la duda, ya sin «Sin conexión»',
    async (metodo, toque, mia) => {
      const e = await enLaMesa(mia);
      await e.tocar(toque);
      await e.responder(metodo, SIN_RED);
      expect(e.aviso()).toMatchObject({ tipo: 'sin_saber', sinRed: true });
      e.mesa.ahora = null;
      const segundo = await e.tocar(toque);
      await e.responder(metodo, con(mia?.items ?? [], { estado: 'confirmada' }));
      await expect(segundo.quedo).resolves.toBe(false);
      expect(e.aviso()).toMatchObject({ tipo: 'sin_saber', sinRed: false });
      expect(e.m.de(metodo)[1]!.argumentos[0]).toBe(e.m.de(metodo)[0]!.argumentos[0]);
    },
  );

  // @ac AC-11.1
  it('si mientras se lee la mesa la orden cambió, la duda ya no vuelve aunque no se haya podido leer', async () => {
    const e = await enLaMesa(con([GUACAMOLE]));
    await e.tocar((c) => c.confirmar());
    await e.responder('confirmar', SIN_RED);
    let soltar!: () => void;
    e.mesa.tarda = new Promise((r) => (soltar = r));
    e.mesa.ahora = null;
    await e.tocar((c) => c.confirmar());
    await e.responder('confirmar', con([GUACAMOLE], { estado: 'confirmada' }));
    await e.tocar((c) => c.agregar(P));
    await e.responder('agregar', con([GUACAMOLE, FLAN]));
    expect(e.aviso()).toBeNull();
    await act(async () => soltar());
    await asentar();
    expect(e.aviso()).toBeNull();
  });

  // @ac AC-10.6
  it('ni que se tocara el otro, que no tenía nota', async () => {
    const e = await enLaMesa(con([GUACAMOLE, FLAN]));
    await escribir(e, 'i1');
    e.mesa.ahora = estadoCon(con([]));
    await e.tocar((c) => c.cambiar('i2', { cantidad: 2 }));
    await e.responder('cambiar', error(404, 'ITEM_NO_ENCONTRADO'));
    expect(e.aviso()).toEqual({ tipo: 'ya_no_esta', renglones: [{ id: 'i1', nombre: 'Guacamole' }, { id: 'i2', nombre: 'Flan' }], conNota: true });
  });

  // @ac AC-11.5
  it('en otra mesa no queda la duda de la anterior', async () => {
    const m = servicioManual();
    const { result, rerender } = montar(m.servicio, estadoCon(null));
    await asentar();
    await act(async () => void result.current.noVoyAPedir());
    await act(async () => m.de('noVoyAPedir')[0]!.d.rechazar(SIN_RED));
    expect(result.current.aviso).toMatchObject({ tipo: 'sin_saber', que: 'no_voy' });
    await act(async () => rerender({ estado: { ...estadoCon(null), id: 'S2' }, sesionId: 'S2' }));
    expect(result.current.aviso).toBeNull();
    await act(async () => void result.current.noVoyAPedir());
    expect(m.de('noVoyAPedir')[1]!.argumentos[0]).not.toBe(m.de('noVoyAPedir')[0]!.argumentos[0]);
  });

  // @ac AC-10.6
  it('si la mesa ya enseñó que se fue con su nota, que la lectura falle no lo borra', async () => {
    const e = await enLaMesa(con([GUACAMOLE, FLAN]));
    await escribir(e, 'i1');
    e.mesa.ahora = null;
    await e.tocar((c) => c.cambiar('i1', { cantidad: 2 }));
    await e.ensena(con([FLAN])); // el canal, con la acción en vuelo
    await e.responder('cambiar', error(404, 'ITEM_NO_ENCONTRADO'));
    expect(e.aviso()).toMatchObject({ tipo: 'ya_no_esta', renglones: [{ id: 'i1', nombre: 'Guacamole' }], conNota: true });
  });

  // @ac AC-10.6
  it.each([
    ['quitarlo no se pudo', async (e: Escena) => {
      await escribir(e, 'i1');
      await e.tocar((c) => c.quitar('i1'));
      await e.responder('quitar', error(429, 'DEMASIADAS_PETICIONES'));
    }],
    ['quitarlo se quedó sin respuesta y se siguió escribiendo', async (e: Escena) => {
      await e.tocar((c) => c.quitar('i1'));
      await e.responder('quitar', SIN_RED);
      await escribir(e, 'i1');
    }],
  ])('%s: si después se va, su nota sí se dice', async (_caso, antes) => {
    const e = await enLaMesa(con([GUACAMOLE, FLAN]));
    await antes(e);
    await e.ensena(con([FLAN]));
    expect(e.aviso()).toMatchObject({ tipo: 'ya_no_esta', renglones: [{ id: 'i1', nombre: 'Guacamole' }], conNota: true });
  });

  // @ac AC-10.6
  it.each([
    ['la ronda salió y en otra pestaña ya se arma otra orden', con([], { id: 'o2' })],
    ['se quitó y se confirmó en otra pestaña', con([FLAN], { estado: 'confirmada' })],
  ])('%s: la nota que faltó la dice su aviso, y no que el platillo ya no está', async (_caso, nueva) => {
    const e = await enLaMesa(con([GUACAMOLE, FLAN]));
    await escribir(e, 'i1');
    await e.ensena(nueva);
    expect(e.h.result.current.notasPerdidas).toEqual(['Guacamole']);
    expect(e.aviso()).toBeNull();
  });
});
