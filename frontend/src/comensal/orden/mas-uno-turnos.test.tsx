/** T-4.149: qué renglón tocan el «+» y el «−» del menú, qué número se ve mientras y qué se dice si no salen. */
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { crearServicioOrdenSimulado, PLATILLO_A, PLATILLO_B } from '../../mocks/servicioOrdenSimulado';
import type { SesionEstado } from '../entrada/servicio';
import { cuantosLlevo } from '../menu/cuantosLlevo';
import { crearAlmacenOrden } from './almacenOrden';
import type { MiOrden } from './servicioOrden';
import { useOrden } from './useOrden';

const estadoCon = (mi_orden: MiOrden | null) => ({ id: 'S', yo: 'y', miembros: [], total_miembros: 1, listos: 0, mi_orden }) as unknown as SesionEstado;
const PRECIO = 145;

function telefono() {
  const s = crearServicioOrdenSimulado();
  const almacen = crearAlmacenOrden();
  let lecturas = 0;
  const releer = async () => {
    lecturas += 1;
    return { estado: estadoCon(s.orden()), reintentarEnS: null };
  };
  const { result, rerender } = renderHook((p: { estado: SesionEstado | null }) => useOrden({ ...p, sesionId: 'S', servicio: s.servicio, almacen, releer }), {
    initialProps: { estado: estadoCon(null) as SesionEstado | null },
  });
  const toca = (toques: string, platillo = PLATILLO_A) => {
    const salidas: Promise<boolean>[] = [];
    act(() => {
      for (const t of toques) salidas.push(t === '+' ? result.current.agregarUno(platillo, PRECIO) : result.current.quitarUno(platillo, PRECIO));
    });
    return () => act(async () => void (await Promise.all(salidas)));
  };
  /** Deja correr la cola hasta donde la detenga lo retenido. */
  const corre = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
  return {
    s,
    result,
    toca,
    corre,
    uno: (t: '+' | '-', platillo = PLATILLO_A) => toca(t, platillo)(),
    lee: (orden: MiOrden | null) => act(async () => rerender({ estado: estadoCon(orden) })),
    agrega: (cantidad: number, notas: string | null = null, platillo = PLATILLO_A) => act(async () => void (await result.current.agregar(platillo, cantidad, notas))),
    numero: (platillo = PLATILLO_A) => cuantosLlevo(result.current).get(platillo) ?? 0,
    renglones: () => (s.orden()?.items ?? []).map((i) => ({ cantidad: i.cantidad, notas: i.notas ?? null })),
    metodos: () => s.llamadas.map((l) => l.metodo),
    lecturas: () => lecturas,
  };
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe('qué renglón tocan', () => {
  // @ac AC-50.1
  it('el renglón con nota agregado DESPUÉS del que no la lleva: «−» y «+» siguen yendo al de sin nota', async () => {
    const t = telefono();
    await t.agrega(2);
    await t.agrega(1, 'Sin sal');
    await t.uno('+');
    expect(t.renglones()).toEqual([{ cantidad: 3, notas: null }, { cantidad: 1, notas: 'Sin sal' }]);
    await t.uno('-');
    expect(t.renglones()).toEqual([{ cantidad: 2, notas: null }, { cantidad: 1, notas: 'Sin sal' }]);
  });

  // @ac AC-50.1
  it('con dos renglones sin nota, «−» baja del último', async () => {
    const t = telefono();
    await t.agrega(2);
    await t.agrega(1);
    await t.uno('-');
    expect(t.renglones()).toEqual([{ cantidad: 2, notas: null }]);
  });

  it('con dos renglones sin nota, «+» sube el último', async () => {
    const t = telefono();
    await t.agrega(1);
    await t.agrega(1);
    await t.uno('+');
    expect(t.renglones().map((r) => r.cantidad)).toEqual([1, 2]);
  });

  // @ac AC-50.1
  it('una nota borrada en el campo y sin guardar todavía es una nota: «+» no le sube la cantidad', async () => {
    const t = telefono();
    await t.agrega(1, 'Sin sal');
    act(() => t.result.current.escribirNota(t.s.orden()!.items[0]!.id, ''));
    await t.uno('+');
    expect(t.renglones()).toEqual([{ cantidad: 1, notas: 'Sin sal' }, { cantidad: 1, notas: null }]);
  });

  // @ac AC-50.1
  it('si al llegar su turno el renglón ya lleva nota (puesta en otra pestaña), el segundo «−» lo dice y no lo quita', async () => {
    const t = telefono();
    await t.agrega(2);
    const o = t.s.orden()!;
    t.s.fijar({ ...o, items: [{ ...o.items[0]!, notas: 'Sin sal' }] }); // este teléfono aún no se entera
    await t.toca('--')();
    expect(t.renglones()).toEqual([{ cantidad: 1, notas: 'Sin sal' }]);
    expect(t.metodos()).toEqual(['agregar', 'cambiar']);
    expect(t.result.current.avisoDeLaOrden).toEqual({ tipo: 'con_nota' });
  });
});

describe('el número mientras va en camino', () => {
  // @ac AC-50.1
  it('subir: el número ya dice dos mientras el servidor no contesta', async () => {
    const t = telefono();
    await t.uno('+');
    const soltar = t.s.retener('cambiar');
    const termina = t.toca('+');
    await t.corre();
    expect(t.numero()).toBe(2);
    await act(async () => soltar());
    await termina();
    expect(t.numero()).toBe(2);
  });

  // @ac AC-50.1
  it('quitar: el número ya dice cero mientras el servidor no contesta', async () => {
    const t = telefono();
    await t.uno('+');
    const soltar = t.s.retener('quitar');
    const termina = t.toca('-');
    await t.corre();
    expect(t.numero()).toBe(0);
    await act(async () => soltar());
    await termina();
    expect(t.numero()).toBe(0);
  });

  // @ac AC-50.5
  it('falla lo que iba detrás de un «+» que sí quedó: el «+» se cuenta una vez, no dos', async () => {
    const t = telefono();
    const soltar = t.s.retener('agregar');
    const termina = t.toca('+');
    let otra!: Promise<boolean>;
    act(() => void (otra = t.result.current.cambiar('no-existe', { cantidad: 2 })));
    await act(async () => soltar());
    await termina();
    await act(async () => void (await otra));
    expect(t.numero()).toBe(1);
    expect(t.result.current.adelanto.piezas).toBe(0);
  });

  // @ac AC-50.5
  it('el último toque se anula con otra escritura en medio: esa escritura se pinta', async () => {
    const t = telefono();
    const soltar = t.s.retener('agregar');
    t.s.fallarUnaVez('agregar', errorSimulado(429, 'DEMASIADAS_PETICIONES', 'x'));
    const primero = t.toca('+');
    let otra!: Promise<boolean>;
    act(() => void (otra = t.result.current.agregar(PLATILLO_B, 1, null)));
    const ultimo = t.toca('+'); // partía del primero: no sale
    await act(async () => soltar());
    await primero();
    await ultimo();
    await act(async () => void (await otra));
    expect(t.result.current.orden?.items.map((i) => i.platillo_id)).toEqual([PLATILLO_B]);
  });

  // @ac AC-50.1
  it('un «−» ya contestado y sin pintar no se descuenta dos veces: el siguiente «−» sale', async () => {
    const t = telefono();
    await t.agrega(2);
    const soltar = t.s.retener('agregar');
    const primero = t.toca('-');
    let otra!: Promise<boolean>;
    act(() => void (otra = t.result.current.agregar(PLATILLO_B, 1, null)));
    await t.corre();
    const segundo = t.toca('-');
    await act(async () => soltar());
    await primero();
    await segundo();
    await act(async () => void (await otra));
    expect(t.numero()).toBe(0);
    expect(t.metodos()).toEqual(['agregar', 'cambiar', 'agregar', 'quitar']);
  });
});

describe('el número no se mueve cuando no debe', () => {
  // @ac AC-50.1
  it('«−» sobre un platillo que sólo tiene nota no baja el número, tampoco mientras espera turno', async () => {
    const t = telefono();
    await t.agrega(1, 'Sin sal');
    const soltar = t.s.retener('agregar');
    const otro = t.toca('+', PLATILLO_B); // ocupa la cola
    const menos = t.toca('-');
    expect(t.numero()).toBe(1);
    expect(t.result.current.avisoDeLaOrden).toEqual({ tipo: 'con_nota' });
    await act(async () => soltar());
    await otro();
    await menos();
  });

  // @ac AC-50.5
  it('falla otra escritura detrás de un «+» que sí quedó (sin volver a leer la mesa): se cuenta una vez', async () => {
    const t = telefono();
    const soltar = t.s.retener('agregar');
    const termina = t.toca('+');
    t.s.fallarUnaVez('cambiar', errorSimulado(429, 'DEMASIADAS_PETICIONES', 'x'));
    let otra!: Promise<boolean>;
    act(() => void (otra = t.result.current.cambiar('otro', { cantidad: 2 })));
    await act(async () => soltar());
    await termina();
    await act(async () => void (await otra));
    expect(t.numero()).toBe(1);
    expect(t.result.current.adelanto.piezas).toBe(0);
  });
});

describe('lo que se dice cuando un toque no sale', () => {
  // @ac AC-50.5
  it.each([
    ['sin red', 0, 'SIN_RED'],
    ['con un 502', 502, 'ERROR_INTERNO'],
  ])('%s, y la lectura repetida dice que no quedó: el número regresa y se dice que no se pudo', async (_caso, estado, codigo) => {
    const t = telefono();
    await t.uno('+');
    t.s.fallarUnaVez('cambiar', errorSimulado(estado, codigo, 'x'));
    await t.uno('+');
    expect(t.result.current.aviso?.tipo).not.toBe('generico'); // todavía no se sabe
    await waitFor(() => expect(t.lecturas()).toBe(2)); // la primera y la repetida a los 300 ms
    await waitFor(() => expect(t.result.current.aviso?.tipo).toBe('generico'));
    expect(t.numero()).toBe(1);
  });

  // @ac AC-50.5
  it('si después de decir que no se pudo el canal enseña que sí quedó, el aviso se quita solo', async () => {
    const t = telefono();
    await t.uno('+');
    t.s.fallarUnaVez('cambiar', errorSimulado(0, 'SIN_RED', 'x'));
    await t.uno('+');
    await waitFor(() => expect(t.result.current.aviso?.tipo).toBe('generico'));
    const o = t.s.orden()!;
    await t.lee({ ...o, items: [{ ...o.items[0]!, cantidad: 2 }] });
    expect(t.numero()).toBe(2);
    expect(t.result.current.aviso).toBeNull();
  });

  // @ac AC-50.5
  it('no se sabía y la lectura lo trae: el aviso se quita y el número se corrige', async () => {
    const t = telefono();
    t.s.perderRespuesta('agregar', errorSimulado(502, 'ERROR_INTERNO', 'x'));
    await t.uno('+');
    await waitFor(() => expect(t.numero()).toBe(1));
    expect(t.result.current.aviso).toBeNull();
  });

  // @ac AC-50.5
  it('con la cuenta cerrada por el personal, el «+» cuenta como platillo que no se pidió', async () => {
    const t = telefono();
    await t.uno('+');
    t.s.cerrarCuenta();
    await t.uno('+');
    expect(t.result.current.perdidos).toBe(1);
  });

  // @ac AC-50.5
  it.each([
    ['ya no está (404)', errorSimulado(404, 'RECURSO_NO_ENCONTRADO', 'x')],
    ['se agotó', errorSimulado(409, 'PLATILLO_NO_DISPONIBLE', 'x')],
  ])('si el «no» es de un platillo que %s, lo tocado de otro sí sale', async (_caso, error) => {
    const t = telefono();
    const soltar = t.s.retener('agregar');
    t.s.fallarUnaVez('agregar', error);
    const a = t.toca('+');
    const b = t.toca('+', PLATILLO_B);
    await act(async () => soltar());
    await a();
    await b();
    expect(t.numero(PLATILLO_B)).toBe(1);
    expect(t.numero()).toBe(0);
  });

  // @ac AC-50.5
  it.each([
    ['sin red', errorSimulado(0, 'SIN_RED', 'x')],
    ['con 429', errorSimulado(429, 'DEMASIADAS_PETICIONES', 'x')],
  ])('%s, lo tocado de otro platillo tampoco sale', async (_caso, error) => {
    const t = telefono();
    const soltar = t.s.retener('agregar');
    t.s.fallarUnaVez('agregar', error);
    const a = t.toca('+');
    const b = t.toca('+', PLATILLO_B);
    await act(async () => soltar());
    await a();
    await b();
    expect(t.metodos()).toEqual(['agregar']);
    expect(t.numero(PLATILLO_B)).toBe(0);
  });

  // @ac AC-50.5
  it('«+» sobre un renglón que se quitó en otra pestaña: dice que ya no está en la orden, no que se agotó', async () => {
    const t = telefono();
    await t.uno('+');
    t.s.fijar({ ...t.s.orden()!, items: [], subtotal: 0 });
    await t.uno('+');
    await waitFor(() => expect(t.result.current.aviso?.tipo).toBe('ya_no_esta'));
    expect(t.numero()).toBe(0);
  });

  // @ac AC-50.5
  it('«−» sobre lo que ya se quitó en otra pestaña vuelve a leer la mesa', async () => {
    const t = telefono();
    await t.uno('+');
    t.s.fijar({ ...t.s.orden()!, items: [], subtotal: 0 });
    await t.uno('-');
    await waitFor(() => expect(t.lecturas()).toBe(1));
    expect(t.numero()).toBe(0);
  });

  it('una llamada al mesero que no sale no se dice en la barra del menú', async () => {
    const t = telefono();
    t.s.fallarUnaVez('llamarMesero', errorSimulado(0, 'SIN_RED', 'x'));
    await act(async () => void (await t.result.current.llamarMesero()));
    expect(t.result.current.aviso).not.toBeNull();
    expect(t.result.current.avisoDeLaOrden).toBeNull();
  });
});

describe('cuantosLlevo', () => {
  const orden = (estado: string) => ({ id: 'o', estado, subtotal: 145, items: [{ id: 'i', platillo_id: PLATILLO_A, cantidad: 1 }] }) as unknown as MiOrden;
  const sin = { porPlatillo: new Map<string, number>(), piezas: 0, centavos: 0 };

  // @ac AC-50.1
  it('nunca da un número negativo, y lo de una orden que ya salió no se cuenta', () => {
    expect(cuantosLlevo({ orden: null, adelanto: { porPlatillo: new Map([[PLATILLO_A, -1]]), piezas: -1, centavos: 0 } }).get(PLATILLO_A)).toBe(0);
    expect(cuantosLlevo({ orden: orden('enviada'), adelanto: sin }).get(PLATILLO_A)).toBeUndefined();
  });
});

describe('lo que iba en camino no pasa a otra sesión ni sobrevive a la mesa cerrada', () => {
  // @ac AC-50.5
  it.each([
    ['otra sesión', { sesionId: 'T', mesaCerrada: false }],
    ['la mesa cerrada', { sesionId: 'S', mesaCerrada: true }],
  ])('con %s, el número adelantado se suelta', async (_caso, despues) => {
    const s = crearServicioOrdenSimulado();
    const almacen = crearAlmacenOrden();
    const { result, rerender } = renderHook((p: { sesionId: string; mesaCerrada: boolean }) => useOrden({ ...p, estado: null, servicio: s.servicio, almacen }), {
      initialProps: { sesionId: 'S', mesaCerrada: false },
    });
    const soltar = s.retener('agregar');
    let toque!: Promise<boolean>;
    act(() => void (toque = result.current.agregarUno(PLATILLO_A, PRECIO)));
    await act(async () => rerender(despues));
    await act(async () => {
      soltar();
      await toque;
    });
    expect(result.current.adelanto.piezas).toBe(0);
  });
});
