import { describe, expect, it } from 'vitest';

import { CADUCIDAD_ORDEN_MS, crearAlmacenOrden } from './almacenOrden';
import type { MiOrden } from './servicioOrden';

const orden = (id = 'o1'): MiOrden => ({
  id,
  estado: 'armando',
  subtotal: 145,
  items: [{ id: 'i1', platillo_id: 'p1', nombre: 'Guacamole', cantidad: 1, notas: null, precio_unitario: 145, subtotal: 145 }],
});

function montar(inicio = 1_000_000) {
  const mem = new Map<string, string>();
  const almacen: Storage = {
    get length() {
      return mem.size;
    },
    clear: () => mem.clear(),
    getItem: (k) => mem.get(k) ?? null,
    key: (i) => [...mem.keys()][i] ?? null,
    removeItem: (k) => void mem.delete(k),
    setItem: (k, v) => void mem.set(k, v),
  };
  // `Object.keys(storage)` es lo que usa el almacén: se imita con las claves como propiedades.
  const proxy = new Proxy(almacen, {
    ownKeys: () => [...mem.keys()],
    getOwnPropertyDescriptor: (_t, k) => (mem.has(String(k)) ? { enumerable: true, configurable: true, value: mem.get(String(k)) } : undefined),
  });
  let ahora = inicio;
  return { mem, almacen: crearAlmacenOrden(() => proxy, () => ahora), avanzar: (ms: number) => (ahora += ms) };
}

describe('almacén de la orden', () => {
  // @ac AC-10.3
  it('lo guardado de una sesión sólo se lee con el id de esa sesión', () => {
    const { almacen } = montar();
    almacen.guardar('A', orden());
    expect(almacen.leer('B')).toBeNull();
    expect(almacen.leer('A')).toEqual(orden());
  });

  // @ac AC-10.3
  it('una orden guardada hace 13 h no se carga y se borra', () => {
    const { almacen, mem, avanzar } = montar();
    almacen.guardar('A', orden());
    avanzar(CADUCIDAD_ORDEN_MS - 1000);
    expect(almacen.leer('A')).not.toBeNull();
    avanzar(13 * 3600_000);
    expect(almacen.leer('A')).toBeNull();
    expect(mem.size).toBe(0);
  });

  // @ac AC-10.3
  it('un valor con ítems inválidos o de otra forma se descarta y se borra', () => {
    for (const malo of [
      { id: 'x', estado: 'armando', subtotal: 1, items: [null, { id: 1 }] },
      { id: 'x', estado: 'armando', subtotal: 1, items: [{ id: 'i', platillo_id: 'p', nombre: 'a', cantidad: 0, precio_unitario: 1, subtotal: 1 }] },
      { id: 'x', estado: 'armando', subtotal: Number.NaN, items: [] },
      { id: 'x', estado: 'confirmada', subtotal: 1, items: [] },
    ]) {
      const { almacen, mem } = montar();
      mem.set('carta:orden:v1:A', JSON.stringify({ guardado_en: 1_000_000, orden: malo }));
      expect(almacen.leer('A')).toBeNull();
      expect(mem.size).toBe(0);
    }
    const { almacen, mem } = montar();
    mem.set('carta:orden:v1:A', 'no es json');
    expect(almacen.leer('A')).toBeNull();
    expect(mem.size).toBe(0);
  });

  it('un almacén que lanza no tumba nada', () => {
    const almacen = crearAlmacenOrden(() => {
      throw new Error('bloqueado');
    });
    expect(almacen.leer('A')).toBeNull();
    expect(() => almacen.guardar('A', orden())).not.toThrow();
  });
});
