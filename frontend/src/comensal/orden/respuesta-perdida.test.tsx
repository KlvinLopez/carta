/**
 * Una respuesta que se pierde no puede dejar en pantalla otra cantidad que la del servidor (T-4.160). El caso: dos cambios que se
 * anulan (−1 y +1), el segundo queda en el servidor y su respuesta no llega. La mesa vuelve a dar lo mismo que la última vez, así
 * que ninguna lectura del canal lo corrige: hay que volver a leer «mi orden» y pintarla aunque sea igual.
 */
import { act, renderHook, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ErrorApi } from '../../compartido/http';
import { errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { crearServicioOrdenSimulado, PLATILLO_A } from '../../mocks/servicioOrdenSimulado';
import type { SesionEstado } from '../entrada/servicio';
import type { Relectura } from '../entrada/useEntrada';
import { crearAlmacenOrden } from './almacenOrden';
import type { MiOrden, ServicioOrden } from './servicioOrden';
import { textoDeAviso } from './textos';
import { useOrden } from './useOrden';
import { abrirMiOrden, avanzar, montarMesa } from './utilesPrueba';

const G = 'Guacamole de la casa';
const ITEM = '00000000-0000-4000-8000-0000000e0001';
const DOS: MiOrden = {
  id: '00000000-0000-4000-8000-0000000d0001',
  estado: 'armando',
  subtotal: 290,
  items: [{ id: ITEM, platillo_id: PLATILLO_A, nombre: G, precio_unitario: 145, cantidad: 2, notas: null, subtotal: 290 }],
};
const estadoCon = (mi_orden: MiOrden | null) => ({ id: 'S', yo: 'y', miembros: [], total_miembros: 1, listos: 0, mi_orden }) as unknown as SesionEstado;
const SIN_RED = () => errorSimulado(0, 'SIN_RED', 'Sin conexión.');
const NADA: Relectura = { estado: null, reintentarEnS: null };

/** La siguiente llamada a `metodo` queda hecha en el servidor, pero su respuesta no llega. */
function perderRespuesta(servicio: ServicioOrden, metodo: 'cambiar' | 'confirmar' | 'deshacer' | 'noVoyAPedir', error: ErrorApi = SIN_RED()) {
  const real = servicio[metodo] as (...a: unknown[]) => Promise<MiOrden>;
  Object.assign(servicio, {
    [metodo]: async (...a: unknown[]) => {
      Object.assign(servicio, { [metodo]: real });
      await real(...a);
      throw error;
    },
  });
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  // Sin `shouldAdvanceTime`: con la máquina ocupada, el tiempo de verdad se comería los 300 y los 600 ms que aquí se miden.
  vi.useFakeTimers();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** El teléfono con dos guacamoles ya leídos; `releer` contesta lo del servidor salvo lo que la prueba le meta en `lecturas`. */
function telefono() {
  const s = crearServicioOrdenSimulado();
  s.fijar(DOS);
  const lecturas: Relectura[] = [];
  const releer = vi.fn(async (): Promise<Relectura> => lecturas.shift() ?? { estado: estadoCon(s.orden()), reintentarEnS: null });
  const almacen = crearAlmacenOrden();
  const montado = renderHook((p: { estado: SesionEstado | null; sesionId: string | null }) => useOrden({ ...p, servicio: s.servicio, almacen, releer }), {
    initialProps: { estado: estadoCon(s.orden()), sesionId: 'S' } as { estado: SesionEstado | null; sesionId: string | null },
  });
  const { result, rerender } = montado;
  /** Un toque, como en el navegador: lo optimista se pinta antes de que llegue la respuesta. */
  const tocar = async (hacer: () => Promise<unknown>) => {
    let salida!: Promise<unknown>;
    act(() => void (salida = hacer()));
    await act(async () => void (await salida));
  };
  const cambiar = (cantidad: number) => tocar(() => result.current.cambiar(ITEM, { cantidad }));
  /** Primero uno que sale y después el contrario, que queda en el servidor sin respuesta. */
  const idaYVuelta = async (ida: number, error = SIN_RED()) => {
    await cambiar(ida);
    perderRespuesta(s.servicio, 'cambiar', error);
    await cambiar(2);
    // Lo que hace el canal: su lectura da lo mismo que la última que se aplicó.
    await act(async () => rerender({ estado: estadoCon(s.orden()), sesionId: 'S' }));
  };
  const cantidad = () => result.current.orden?.items[0]?.cantidad;
  /** «Confirmar», con el tiempo que toman las dos lecturas de la mesa. */
  const tocarConfirmar = () => act(async () => void (await Promise.all([result.current.confirmar(), vi.advanceTimersByTimeAsync(400)])));
  const confirmadas = () => s.clavesConfirmar().length;
  return { s, releer, lecturas, tocar, cambiar, idaYVuelta, cantidad, tocarConfirmar, confirmadas, result, rerender, desmontar: montado.unmount };
}

describe('tras una respuesta perdida, lo que se ve es lo del servidor', () => {
  // @ac AC-10.3
  it.each([
    ['menos y más', 1],
    ['más y menos', 3],
  ])('%s, aunque la mesa dé lo mismo que la última vez', async (_nombre, ida) => {
    const t = telefono();
    await t.idaYVuelta(ida);
    await avanzar(1000);
    expect(t.cantidad()).toBe(2);
  });

  // @ac AC-10.3
  it.each([
    ['un 500', () => errorSimulado(500, 'ERROR_INTERNO', 'Algo falló.')],
    ['un 200 que no se pudo leer', () => errorSimulado(200, 'RESPUESTA_INVALIDA', 'Algo falló.')],
    ['un 408', () => errorSimulado(408, 'TIEMPO_AGOTADO', 'Tardó demasiado.')],
  ])('también con %s, que tampoco dice si quedó', async (_nombre, error) => {
    const t = telefono();
    await t.idaYVuelta(1, error());
    await avanzar(1000);
    expect(t.cantidad()).toBe(2);
  });

  // @ac AC-10.3
  it('la primera lectura puede salir de una copia de antes: se lee otra vez a los 300 ms', async () => {
    const t = telefono();
    t.lecturas.push({ estado: estadoCon({ ...DOS, items: [{ ...DOS.items[0]!, cantidad: 1 }] }), reintentarEnS: null });
    await t.idaYVuelta(1);
    expect(t.cantidad()).toBe(1);
    await avanzar(400);
    expect(t.cantidad()).toBe(2);
    expect(t.releer).toHaveBeenCalledTimes(2);
  });

  // @ac AC-10.3
  it('si la relectura tampoco contesta, se repite hasta que conteste', async () => {
    const t = telefono();
    t.lecturas.push(NADA, NADA);
    await t.idaYVuelta(1);
    expect(t.cantidad()).toBe(1);
    await avanzar(60_000);
    expect(t.cantidad()).toBe(2);
    // Contestó: ya no sale ninguna más.
    const ya = t.releer.mock.calls.length;
    await avanzar(120_000);
    expect(t.releer).toHaveBeenCalledTimes(ya);
  });

  // @ac AC-10.3
  it('espera lo que pida el servidor', async () => {
    const t = telefono();
    t.lecturas.push({ estado: null, reintentarEnS: 90 });
    await t.idaYVuelta(1);
    await avanzar(85_000);
    expect(t.releer).toHaveBeenCalledTimes(1);
    await avanzar(30_000);
    expect(t.cantidad()).toBe(2);
  });

  // @ac AC-10.3
  it('también si lo pide el 503 de la propia escritura: no sale nada antes', async () => {
    const t = telefono();
    await t.idaYVuelta(1, errorSimulado(503, 'SERVICIO_OCUPADO', 'Hay mucha gente.', 30));
    await avanzar(29_000);
    expect(t.releer).not.toHaveBeenCalled();
    await avanzar(10_000);
    expect(t.cantidad()).toBe(2);
  });

  // @ac AC-10.3
  it.each([
    ['sin mesa a la vista', { sesionId: null, estado: null }],
    ['ya en otra mesa', { sesionId: 'T', estado: { ...estadoCon(null), id: 'T' } }],
  ])('%s cuando se pierde la respuesta, no hay a quién preguntar', async (_nombre, ahora) => {
    const t = telefono();
    const soltar = t.s.retener('cambiar');
    perderRespuesta(t.s.servicio, 'cambiar');
    act(() => void t.result.current.cambiar(ITEM, { cantidad: 3 }));
    act(() => t.rerender(ahora));
    await act(async () => soltar());
    await avanzar(60_000);
    expect(t.releer).not.toHaveBeenCalled();
  });

  // @ac AC-10.3
  it.each([
    ['cerrar la pantalla', (t: ReturnType<typeof telefono>) => t.desmontar()],
    ['pasar a otra mesa', (t: ReturnType<typeof telefono>) => t.rerender({ sesionId: 'T', estado: { ...estadoCon(null), id: 'T' } })],
  ])('no pregunta después de %s, tampoco la segunda lectura', async (_nombre, irse) => {
    const t = telefono();
    await t.idaYVuelta(1); // la primera ya contestó; la segunda sale a los 300 ms
    expect(t.releer).toHaveBeenCalledTimes(1);
    act(() => irse(t));
    await avanzar(120_000);
    expect(t.releer).toHaveBeenCalledTimes(1);

    const u = telefono();
    u.lecturas.push(NADA);
    await u.idaYVuelta(1); // no contestó: la siguiente está programada
    act(() => irse(u));
    await avanzar(120_000);
    expect(u.releer).toHaveBeenCalledTimes(1);
  });

  // @ac AC-10.3
  it('con la página oculta no sale nada, y al volver a verse se lee', async () => {
    const t = telefono();
    const visibilidad = vi.spyOn(document, 'visibilityState', 'get');
    await t.cambiar(1);
    visibilidad.mockReturnValue('hidden');
    perderRespuesta(t.s.servicio, 'cambiar');
    await t.cambiar(2);
    await avanzar(120_000);
    expect(t.releer).not.toHaveBeenCalled();
    visibilidad.mockReturnValue('visible');
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await avanzar(1000);
    expect(t.cantidad()).toBe(2);
  });

  // @ac AC-10.3
  it.each([
    ['429', errorSimulado(429, 'DEMASIADAS_PETICIONES', 'Espera un momento.')],
    ['403', errorSimulado(403, 'ORDEN_BLOQUEADA', 'Ya no se puede.')],
    ['409', errorSimulado(409, 'TOPE_DE_PIEZAS', 'Son muchas.')],
  ])('un «no» del servidor (%s) no pide nada de más, ni entonces ni al confirmar', async (_nombre, error) => {
    const t = telefono();
    t.s.fallarUnaVez('cambiar', error);
    await t.cambiar(1);
    await avanzar(60_000);
    await t.tocarConfirmar();
    expect(t.releer).not.toHaveBeenCalled();
    expect(t.confirmadas()).toBe(1);
  });
});

describe('con la duda todavía sin leer, «Confirmar» primero lee la mesa', () => {
  /** Un cambio a 3 cuya respuesta se pierde, y la relectura que le sigue no contesta: se ve 2 y no se sabe qué quedó. */
  async function conDuda(quedo: boolean, sinRespuesta = 1) {
    const t = telefono();
    for (let i = 0; i < sinRespuesta; i++) t.lecturas.push(NADA);
    if (quedo) perderRespuesta(t.s.servicio, 'cambiar');
    else t.s.fallarUnaVez('cambiar', SIN_RED());
    await t.cambiar(3);
    expect(t.cantidad()).toBe(2);
    return t;
  }

  // @ac AC-11.1
  it('si trae lo que se veía, confirma con ese mismo toque y ya no vuelve a leer', async () => {
    const t = await conDuda(false);
    await t.tocarConfirmar();
    expect(t.confirmadas()).toBe(1);
    expect(t.releer).toHaveBeenCalledTimes(3); // la que falló y las dos de «Confirmar»
    await avanzar(60_000);
    expect(t.releer).toHaveBeenCalledTimes(3);
  });

  // @ac AC-11.1
  it('si trae otra cosa, la pinta, no confirma y lo dice; el siguiente toque sí, pero no uno pegado', async () => {
    const t = await conDuda(true);
    await t.tocarConfirmar();
    expect(t.confirmadas()).toBe(0);
    expect(t.cantidad()).toBe(3);
    expect(textoDeAviso(t.result.current.aviso!)).toBe('Tu orden no estaba al día. Revísala antes de confirmar.');
    await act(async () => void (await t.result.current.confirmar())); // pegado al cambio
    expect(t.confirmadas()).toBe(0);
    await avanzar(600);
    await act(async () => void (await t.result.current.confirmar()));
    expect(t.confirmadas()).toBe(1);
  });

  // @ac AC-10.4
  it('si lo que cambió fue el precio, dice cuál y tampoco confirma', async () => {
    const t = await conDuda(false);
    t.s.fijar({ ...DOS, subtotal: 300, items: [{ ...DOS.items[0]!, precio_unitario: 150, subtotal: 300 }] });
    await t.tocarConfirmar();
    expect(t.confirmadas()).toBe(0);
    expect(textoDeAviso(t.result.current.aviso!)).toBe(`${G} cambió de $145.00 a $150.00. Revisa tu orden antes de confirmar.`);
  });

  // @ac AC-11.1
  it('si otra acción que iba en camino resolvió la duda con otra cosa, tampoco confirma', async () => {
    const t = await conDuda(true); // se ve 2, hay 3
    const soltar = t.s.retener('cambiar');
    let confirmado!: Promise<boolean>;
    act(() => {
      void t.result.current.cambiar(ITEM, { notas: 'Sin sal' });
      confirmado = t.result.current.confirmar();
    });
    await act(async () => {
      soltar();
      await confirmado;
    });
    expect(t.confirmadas()).toBe(0);
    expect(t.cantidad()).toBe(3);
    expect(t.result.current.aviso?.tipo).toBe('no_al_dia');
    await act(async () => void (await t.result.current.confirmar())); // pegado al cambio
    expect(t.confirmadas()).toBe(0);
  });

  // @ac AC-11.1
  it('si no contesta, no confirma, se queda el aviso que había y el botón vuelve', async () => {
    const t = await conDuda(true, 50);
    await t.tocarConfirmar();
    expect(t.confirmadas()).toBe(0);
    expect(t.cantidad()).toBe(2);
    expect(t.result.current.aviso?.tipo).toBe('sin_conexion');
    expect(t.result.current.enCierre).toBe(false);
  });

  // @ac AC-11.1
  it('si no contesta y no había aviso, dice que no se pudo', async () => {
    const t = await conDuda(false, 3);
    act(() => t.result.current.descartarAviso());
    await t.tocarConfirmar();
    expect(t.confirmadas()).toBe(0);
    expect(textoDeAviso(t.result.current.aviso!)).toBe('No pudimos completar la acción. Inténtalo de nuevo.');
  });

  // @ac AC-11.1
  it('si la lectura de fondo cambia la cantidad, un toque a los 300 ms no confirma y uno a los 700 ms sí', async () => {
    const t = telefono();
    perderRespuesta(t.s.servicio, 'cambiar');
    await t.cambiar(3);
    expect(t.cantidad()).toBe(3); // se veía 2 hasta esta lectura
    await avanzar(300);
    await act(async () => void (await t.result.current.confirmar()));
    expect(t.confirmadas()).toBe(0);
    await avanzar(400);
    await act(async () => void (await t.result.current.confirmar()));
    expect(t.confirmadas()).toBe(1);
  });

  // @ac AC-11.1
  it.each([
    ['la respuesta de la nota, que se guarda al salir del campo para tocar «Confirmar»', async (t: ReturnType<typeof telefono>) => t.tocar(() => t.result.current.cambiar(ITEM, { notas: 'Sin sal' }))],
    [
      'la de dos cambios seguidos, que sólo se pinta con la última',
      async (t: ReturnType<typeof telefono>) => {
        const soltar = t.s.retener('cambiar');
        act(() => {
          void t.result.current.cambiar(ITEM, { notas: 'Sin' });
          void t.result.current.cambiar(ITEM, { notas: 'Sin sal' });
        });
        await act(async () => soltar());
      },
    ],
    [
      'el canal',
      async (t: ReturnType<typeof telefono>) => act(async () => t.rerender({ estado: estadoCon(t.s.orden()), sesionId: 'S' })),
    ],
  ])('también si con la duda abierta la cambia %s', async (_nombre, aclarar) => {
    const t = await conDuda(true); // se ve 2, hay 3
    await aclarar(t);
    expect(t.cantidad()).toBe(3);
    await t.tocarConfirmar(); // el dedo ya iba hacia el botón
    expect(t.confirmadas()).toBe(0);
    await avanzar(600);
    await t.tocarConfirmar();
    expect(t.confirmadas()).toBe(1);
  });

  // @ac AC-11.1
  it('la respuesta de una acción normal, sin duda, no hace esperar', async () => {
    const t = telefono();
    t.s.fijar({ ...DOS, items: [{ ...DOS.items[0]!, cantidad: 4 }] }); // en otra pestaña
    await t.tocar(() => t.result.current.cambiar(ITEM, { notas: 'Sin sal' }));
    expect(t.cantidad()).toBe(4);
    await act(async () => void (await t.result.current.confirmar()));
    expect(t.confirmadas()).toBe(1);
  });

  // @ac AC-11.1
  it('si la lectura de fondo trae la misma cantidad, confirmar no espera', async () => {
    const t = telefono();
    t.s.fallarUnaVez('cambiar', SIN_RED());
    await t.cambiar(3);
    await avanzar(310); // las dos lecturas
    const leidas = t.releer.mock.calls.length;
    await act(async () => void (await t.result.current.confirmar()));
    expect(t.confirmadas()).toBe(1);
    expect(t.releer).toHaveBeenCalledTimes(leidas);
  });

  // @ac AC-10.6
  it.each([true, false])('una nota de la que no se sabía si quedó (quedó: %s) es lo que se veía: confirma con ese toque y con ella', async (quedo) => {
    const t = telefono();
    t.lecturas.push(NADA);
    if (quedo) perderRespuesta(t.s.servicio, 'cambiar');
    else t.s.fallarUnaVez('cambiar', SIN_RED());
    act(() => t.result.current.escribirNota(ITEM, 'Sin sal'));
    await act(async () => void (await t.result.current.cambiar(ITEM, { notas: 'Sin sal' })));
    await t.tocarConfirmar();
    expect(t.confirmadas()).toBe(1);
    expect(t.s.orden()?.items[0]?.notas).toBe('Sin sal');
  });

  // @ac AC-11.1
  it('«Confirmarlos y cerrar» tampoco sigue, ni con un toque pegado', async () => {
    const t = await conDuda(true);
    const preparar = async () => {
      let lista: boolean | undefined;
      await act(async () => {
        const [r] = await Promise.all([t.result.current.prepararConfirmacion(), vi.advanceTimersByTimeAsync(400)]);
        lista = r.lista;
      });
      return lista;
    };
    expect(await preparar()).toBe(false);
    expect(t.result.current.aviso).toEqual({ tipo: 'no_al_dia' });
    expect(await preparar()).toBe(false);
    await avanzar(600);
    expect(await preparar()).toBe(true);
  });

  // @ac AC-11.1
  it('sin duda pendiente confirma sin leer nada', async () => {
    const t = telefono();
    await act(async () => void (await t.result.current.confirmar()));
    expect(t.releer).not.toHaveBeenCalled();
    expect(t.confirmadas()).toBe(1);
  });

  // @ac AC-11.1
  it('una respuesta que sí llega trae la orden entera: la duda de antes se acaba', async () => {
    const t = await conDuda(true);
    await t.cambiar(4);
    await act(async () => void (await t.result.current.confirmar()));
    expect(t.confirmadas()).toBe(1);
    await avanzar(60_000);
    expect(t.releer).toHaveBeenCalledTimes(1);
  });

  // @ac AC-11.1
  it('quitar algo que ya no estaba (404) no dice nada de lo que se dudaba: se sigue leyendo antes de confirmar', async () => {
    const t = telefono();
    const OTRO = { ...DOS.items[0]!, id: '00000000-0000-4000-8000-0000000e0002' };
    t.s.fijar({ ...DOS, items: [DOS.items[0]!, OTRO] });
    await act(async () => t.rerender({ estado: estadoCon(t.s.orden()), sesionId: 'S' }));
    t.lecturas.push(NADA, NADA);
    perderRespuesta(t.s.servicio, 'cambiar');
    await t.cambiar(3);
    t.s.fijar({ ...DOS, items: t.s.orden()!.items.slice(0, 1) }); // el otro se quitó en otra pestaña
    await t.tocar(() => t.result.current.quitar(OTRO.id));
    expect(t.cantidad()).toBe(2);
    await t.tocarConfirmar();
    expect(t.confirmadas()).toBe(0);
    expect(t.cantidad()).toBe(3);
  });

  // @ac AC-11.1
  it('si la mesa dice que mi orden ya no se está armando, ni confirma ni manda a revisarla', async () => {
    const t = await conDuda(true);
    t.s.fijar(null);
    await t.tocarConfirmar();
    expect(t.confirmadas()).toBe(0);
    expect(t.result.current.orden).toBeNull();
    expect(t.result.current.aviso?.tipo).not.toBe('no_al_dia');
  });

  // @ac AC-11.1
  it('la duda de un «Confirmar» no hace leer antes de repetirlo: repite su clave', async () => {
    const t = telefono();
    t.lecturas.push(NADA);
    perderRespuesta(t.s.servicio, 'confirmar');
    await act(async () => void (await t.result.current.confirmar()));
    await act(async () => void (await t.result.current.confirmar()));
    const claves = t.s.clavesConfirmar();
    expect(claves).toHaveLength(2);
    expect(claves[1]).toBe(claves[0]);
    expect(t.releer).toHaveBeenCalledTimes(1); // la que sigue a la respuesta perdida
  });
});

describe('«Deshacer» cuya respuesta se pierde', () => {
  // La clave de un «Confirmar» sin respuesta se guarda para repetirlo. Tras deshacerlo, el servidor contestaría lo guardado: la
  // pantalla diría «confirmada» con la orden todavía armándose, y la ronda no saldría.
  // @ac AC-11.3
  it.each([
    ['Confirmar', 'confirmar', DOS],
    ['No voy a pedir', 'noVoyAPedir', null],
  ] as const)('el siguiente «%s» es otro intento: lleva otra clave', async (_nombre, metodo, orden) => {
    const t = telefono();
    t.s.fijar(orden);
    await act(async () => t.rerender({ estado: estadoCon(orden), sesionId: 'S' }));
    const claves = () => t.s.llamadas.filter((l) => l.metodo === metodo).map((l) => l.argumentos[0]);
    perderRespuesta(t.s.servicio, metodo);
    await t.tocar(() => t.result.current[metodo]());
    await avanzar(1000);
    expect(t.result.current.orden?.estado).toBe('confirmada'); // sí quedó, y se ve
    perderRespuesta(t.s.servicio, 'deshacer');
    await t.tocar(() => t.result.current.deshacer());
    await avanzar(1000);
    expect(t.result.current.orden?.estado).toBe('armando'); // también quedó
    await t.tocar(() => t.result.current[metodo]());
    expect(claves()).toHaveLength(2);
    expect(claves()[1]).not.toBe(claves()[0]);
    expect(t.s.orden()?.estado).toBe('confirmada');
  });
});

describe('en «Mi orden», con la línea de avisos', () => {
  beforeEach(() => void vi.useFakeTimers({ shouldAdvanceTime: true }));

  // @ac AC-10.3
  it.each([
    ['Quitar uno de', 'Agregar uno de'],
    ['Agregar uno de', 'Quitar uno de'],
  ])('«%s» y enseguida «%s», sin la respuesta del segundo: se lee la cantidad que hay', async (ida, vuelta) => {
    const m = await montarMesa(undefined, { preparar: ({ orden }) => orden.fijar(DOS) });
    const hoja = await abrirMiOrden(m.u);
    const cantidad = () => within(hoja).getByRole('group', { name: `Cantidad de ${G}` }).textContent;
    // Las lecturas van lentas: ninguna cae entre los dos toques.
    const soltar = m.entrada.retener('estado');
    await m.u.click(screen.getByRole('button', { name: `${ida} ${G}` }));
    await avanzar(600);
    perderRespuesta(m.orden.servicio, 'cambiar');
    await m.u.click(screen.getByRole('button', { name: `${vuelta} ${G}` }));
    await avanzar(600);
    await act(async () => soltar());
    await avanzar(5000);
    expect(m.orden.orden()?.items[0]?.cantidad).toBe(2);
    expect(cantidad()).toContain('2');
  });

  /** De «Mi orden» a la hoja de la cuenta, hasta que ofrece «Confirmarlos y cerrar mi cuenta». */
  async function hastaConfirmarlos(m: Awaited<ReturnType<typeof montarMesa>>) {
    await m.u.click(within(screen.getByRole('dialog', { name: 'Mi orden' })).getByRole('button', { name: 'Cerrar mi cuenta' }));
    const hoja = await screen.findByRole('dialog', { name: 'Cerrar mi cuenta' });
    await m.u.click(await within(hoja).findByRole('button', { name: 'Cerrar mi cuenta' }));
    return within(hoja).findByRole('button', { name: 'Confirmarlos y cerrar mi cuenta' });
  }
  const conPendientes = () => montarMesa(undefined, { preparar: ({ orden }) => orden.fijar(DOS), cuenta: { pendientesSinConfirmar: 1 } });
  const cierres = (m: Awaited<ReturnType<typeof montarMesa>>) => m.cuenta.llamadas.filter((l) => l.metodo === 'cerrar').length;

  // @ac AC-11.1
  it.each([
    ['se sabe al tocar «Confirmarlos y cerrar»', 'al tocar', '3'],
    ['lo pinta la lectura de fondo, con la hoja de la cuenta encima', 'de fondo', '3'],
    ['es un «+» que el servidor rechazó con esa hoja ya abierta', 'rechazado', '2'],
  ])('si lo que cambió %s, no confirma ni cierra: lleva a «Mi orden», donde se ve', async (_nombre, como, hay) => {
    const m = await conPendientes();
    await abrirMiOrden(m.u);
    const soltarLecturas = m.entrada.retener('estado');
    if (como === 'rechazado') m.orden.fallarUnaVez('cambiar', errorSimulado(429, 'DEMASIADAS_PETICIONES', 'Espera un momento.'));
    else perderRespuesta(m.orden.servicio, 'cambiar'); // se ve 2, hay 3
    const soltarCambio = como === 'rechazado' ? m.orden.retener('cambiar') : () => undefined;
    await m.u.click(screen.getByRole('button', { name: `Agregar uno de ${G}` }));
    await avanzar(600);
    const boton = await hastaConfirmarlos(m);
    const antes = cierres(m);
    if (como === 'al tocar') await m.u.click(boton);
    await act(async () => {
      soltarCambio();
      soltarLecturas();
    });
    await avanzar(5000);
    if (como !== 'al tocar') await m.u.click(boton);
    await avanzar(1000);
    const orden = screen.getByRole('dialog', { name: 'Mi orden' });
    expect(screen.queryByRole('dialog', { name: 'Cerrar mi cuenta' })).toBeNull();
    expect(within(orden).getByText('Tu orden no estaba al día. Revísala antes de confirmar.')).toHaveAttribute('role', 'alert');
    expect(within(orden).getByRole('group', { name: `Cantidad de ${G}` })).toHaveTextContent(hay);
    expect(cierres(m)).toBe(antes);
    expect(m.orden.clavesConfirmar()).toHaveLength(0);
    // Ya revisada, sí.
    await m.u.click(await hastaConfirmarlos(m));
    await avanzar(1000);
    expect(cierres(m)).toBe(antes + 2);
  });

  // @ac AC-11.1
  it('si con la hoja de la cuenta abierta la orden acaba como se veía, «Confirmarlos y cerrar» sigue con ese toque', async () => {
    const m = await conPendientes();
    await abrirMiOrden(m.u);
    perderRespuesta(m.orden.servicio, 'cambiar'); // se tapó viendo el 3, y 3 es lo que hay
    const soltarCambio = m.orden.retener('cambiar');
    await m.u.click(screen.getByRole('button', { name: `Agregar uno de ${G}` }));
    const boton = await hastaConfirmarlos(m);
    const antes = cierres(m);
    await act(async () => soltarCambio());
    await avanzar(5000);
    await m.u.click(boton);
    await avanzar(1000);
    expect(cierres(m)).toBe(antes + 1);
  });
});
