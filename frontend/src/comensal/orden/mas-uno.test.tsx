/** El «+» y el «−» del menú (T-4.149): un solo renglón por platillo, cada toque decide en su turno y el número no brinca. */
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { crearServicioOrdenSimulado, PLATILLO_A, PLATILLO_B } from '../../mocks/servicioOrdenSimulado';
import { crearServicioArmado } from '../armado/servicioArmado';
import type { SesionEstado } from '../entrada/servicio';
import { cuantosLlevo } from '../menu/cuantosLlevo';
import type { MenuPublico } from '../menu/servicioMenu';
import { crearAlmacenOrden } from './almacenOrden';
import type { MiOrden, ServicioOrden } from './servicioOrden';
import { useOrden } from './useOrden';

const estadoCon = (mi_orden: MiOrden | null) => ({ id: 'S', yo: 'y', miembros: [], total_miembros: 1, listos: 0, mi_orden }) as unknown as SesionEstado;

const PRECIO = 145;

/** El teléfono contra el servidor simulado, sin canal: sólo se entera de lo que la prueba le enseñe con `lee`. */
function telefono(servicio?: ServicioOrden) {
  const s = crearServicioOrdenSimulado();
  const almacen = crearAlmacenOrden();
  /** Con `falla`, la relectura que sigue a una respuesta perdida no contesta: se ve lo último confirmado. */
  const lectura = { falla: false };
  /** El número que la tarjeta del primer platillo enseñó en cada pintado. */
  const vistos: number[] = [];
  const { result, rerender } = renderHook(
    (p: { estado: SesionEstado | null }) => {
      const c = useOrden({
        ...p,
        sesionId: 'S',
        servicio: servicio ?? s.servicio,
        almacen,
        releer: async () => ({ estado: lectura.falla ? null : estadoCon(s.orden()), reintentarEnS: null }),
      });
      vistos.push(cuantosLlevo(c).get(PLATILLO_A) ?? 0);
      return c;
    },
    { initialProps: { estado: estadoCon(null) as SesionEstado | null } },
  );
  /** Toques seguidos, sin esperar la respuesta de ninguno. */
  const toca = (toques: string, platillo = PLATILLO_A) => {
    const salidas: Promise<boolean>[] = [];
    act(() => {
      for (const t of toques) salidas.push(t === '+' ? result.current.agregarUno(platillo, PRECIO) : result.current.quitarUno(platillo, PRECIO));
    });
    return () => act(async () => void (await Promise.all(salidas)));
  };
  return {
    s,
    lectura,
    result,
    vistos,
    toca,
    /** Un toque y su respuesta. */
    uno: (t: '+' | '-', platillo = PLATILLO_A) => toca(t, platillo)(),
    /** Una lectura del estado de la mesa. */
    lee: (orden: MiOrden | null) => act(async () => rerender({ estado: estadoCon(orden) })),
    numero: (platillo = PLATILLO_A) => cuantosLlevo(result.current).get(platillo) ?? 0,
    renglones: () => (s.orden()?.items ?? []).map((i) => ({ cantidad: i.cantidad, notas: i.notas ?? null })),
    metodos: () => s.llamadas.map((l) => l.metodo),
    claves: () => s.llamadas.filter((l) => l.metodo === 'agregar').map((l) => l.argumentos[3]),
  };
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe('un solo renglón por platillo', () => {
  // @ac AC-50.1
  it('diez toques seguidos con la respuesta retenida: el número va en diez, no baja y queda un renglón de diez', async () => {
    const t = telefono();
    const soltar = t.s.retener('agregar');
    const soltarCambios = t.s.retener('cambiar');
    const termina = t.toca('++++++++++');
    expect(t.numero()).toBe(10);
    expect(t.result.current.adelanto.piezas).toBe(10);
    expect(t.result.current.adelanto.centavos).toBe(10 * PRECIO * 100);
    // «Mi mesa» no enseña renglones que todavía no existen.
    expect(t.result.current.orden).toBeNull();
    const desde = t.vistos.length;
    await act(async () => {
      soltar();
      soltarCambios();
    });
    await termina();
    expect(t.vistos.slice(desde).filter((n) => n !== 10)).toEqual([]);
    expect(t.renglones()).toEqual([{ cantidad: 10, notas: null }]);
    expect(t.metodos()).toEqual(['agregar', ...Array(9).fill('cambiar')]);
    expect(t.result.current.adelanto.piezas).toBe(0);
    expect(t.result.current.cantidad).toBe(10);
  });

  // @ac AC-50.1
  it('«+», «+», «−» antes de la primera respuesta: queda uno', async () => {
    const t = telefono();
    const soltar = t.s.retener('agregar');
    const termina = t.toca('++-');
    expect(t.numero()).toBe(1);
    await act(async () => soltar());
    await termina();
    expect(t.renglones()).toEqual([{ cantidad: 1, notas: null }]);
    expect(t.metodos()).toEqual(['agregar', 'cambiar', 'cambiar']);
    expect(t.numero()).toBe(1);
  });

  // @ac AC-50.1
  it('«+», «−» antes de la respuesta: el renglón recién creado se quita', async () => {
    const t = telefono();
    const soltar = t.s.retener('agregar');
    const termina = t.toca('+-');
    expect(t.numero()).toBe(0);
    await act(async () => soltar());
    await termina();
    expect(t.renglones()).toEqual([]);
    expect(t.metodos()).toEqual(['agregar', 'quitar']);
    expect(t.numero()).toBe(0);
  });

  // @ac AC-50.1
  it('dos platillos a la vez no se pisan', async () => {
    const t = telefono();
    const a = t.toca('+');
    const b = t.toca('++', PLATILLO_B);
    expect([t.numero(), t.numero(PLATILLO_B)]).toEqual([1, 2]);
    await a();
    await b();
    expect(t.renglones().map((r) => r.cantidad)).toEqual([1, 2]);
  });

  // @ac AC-50.1
  it('con un renglón con nota, «+» abre uno sin nota y «−» baja de ése; la nota no se pierde', async () => {
    const t = telefono();
    await act(async () => void (await t.result.current.agregar(PLATILLO_A, 1, 'Sin sal')));
    await t.uno('+');
    await t.uno('+');
    expect(t.renglones()).toEqual([
      { cantidad: 1, notas: 'Sin sal' },
      { cantidad: 2, notas: null },
    ]);
    expect(t.numero()).toBe(3);
    await t.uno('-');
    await t.uno('-');
    expect(t.renglones()).toEqual([{ cantidad: 1, notas: 'Sin sal' }]);
    const antes = t.metodos().length;
    await t.uno('-');
    expect(t.metodos()).toHaveLength(antes);
    expect(t.numero()).toBe(1);
    // Lo dice la barra del menú; dentro de «Mi mesa», donde la nota está a la vista, no.
    expect(t.result.current.avisoDeLaOrden).toEqual({ tipo: 'con_nota' });
    expect(t.result.current.aviso).toBeNull();
  });

  // @ac AC-50.1
  it('una nota escrita y sin guardar también es una nota: «+» no le sube la cantidad', async () => {
    const t = telefono();
    await t.uno('+');
    act(() => t.result.current.escribirNota(t.s.orden()!.items[0]!.id, 'Sin cebolla'));
    await t.uno('+');
    expect(t.renglones()).toEqual([
      { cantidad: 1, notas: null },
      { cantidad: 1, notas: null },
    ]);
    expect(t.numero()).toBe(2);
  });

  // @ac AC-50.3
  it('mientras la orden se confirma, «+» y «−» no hacen nada', async () => {
    const t = telefono();
    await t.uno('+');
    let soltar!: () => void;
    act(() => void (soltar = t.result.current.congelar()));
    await t.uno('+');
    await t.uno('-');
    expect(t.metodos()).toEqual(['agregar']);
    expect(t.numero()).toBe(1);
    act(() => soltar());
  });

  // @ac AC-50.4
  it('sin mesa: se arma en el teléfono en un solo renglón', async () => {
    const menu = { categorias: [{ platillos: [{ id: PLATILLO_A, nombre: 'Guacamole', precio: '145.00', disponible: true }] }] } as unknown as MenuPublico;
    const t = telefono(crearServicioArmado({ slug: 'S', menu: () => menu, almacen: crearAlmacenOrden() }));
    await t.toca('+++-')();
    expect(t.numero()).toBe(2);
    expect(t.result.current.orden?.items.map((i) => i.cantidad)).toEqual([2]);
  });
});

describe('un aviso de «+» o «−» no se queda cuando ya no es verdad', () => {
  // @ac AC-50.5
  it('sin que conteste la relectura, una lectura del canal que lo trae quita el aviso', async () => {
    const t = telefono();
    await t.uno('+');
    t.lectura.falla = true;
    t.s.perderRespuesta('cambiar', errorSimulado(502, 'ERROR_INTERNO', 'x'));
    await t.uno('+');
    expect(t.result.current.aviso?.tipo).toBe('sin_saber_numero');
    await t.lee(t.s.orden());
    expect(t.numero()).toBe(2);
    expect(t.result.current.aviso).toBeNull();
  });

  // @ac AC-50.5
  it('una lectura del canal que no lo trae no lo quita: puede ser de antes', async () => {
    const t = telefono();
    await t.uno('+');
    t.lectura.falla = true;
    t.s.fallarUnaVez('cambiar', errorSimulado(502, 'ERROR_INTERNO', 'x'));
    await t.uno('+');
    await t.lee({ ...t.s.orden()!, subtotal: 145.001 });
    expect(t.numero()).toBe(1);
    expect(t.result.current.aviso?.tipo).toBe('sin_saber_numero');
  });

  // @ac AC-50.5
  it('el toque en duda iba detrás de otro: si después de «no se pudo» aparece, el aviso se quita', async () => {
    const t = telefono();
    await t.uno('+');
    const soltar = t.s.retener('cambiar');
    const primero = t.toca('+');
    t.s.fallarUnaVez('agregar', errorSimulado(0, 'SIN_RED', 'x'));
    let segundo!: ReturnType<typeof primero>;
    act(() => void (segundo = t.toca('+', PLATILLO_B)()));
    await act(async () => soltar());
    await primero();
    await act(async () => void (await segundo));
    await waitFor(() => expect(t.result.current.aviso?.tipo).toBe('generico'));
    const o = t.s.orden()!;
    await t.lee({ ...o, items: [...o.items, { ...o.items[0]!, id: 'tarde', platillo_id: PLATILLO_B, cantidad: 1 }] });
    expect(t.result.current.aviso).toBeNull();
  });

  // @ac AC-50.5
  it('dos toques y sólo quedó el primero: se dice que no se pudo', async () => {
    const t = telefono();
    await t.uno('+');
    const soltar = t.s.retener('cambiar');
    t.s.perderRespuesta('cambiar');
    const termina = t.toca('++');
    await act(async () => soltar());
    await termina();
    await waitFor(() => expect(t.result.current.aviso?.tipo).toBe('generico'));
    expect(t.numero()).toBe(2);
  });

  // @ac AC-50.5
  it('«ya no se puede cambiar» se queda mientras está confirmada y se quita cuando se puede pedir otra vez', async () => {
    const t = telefono();
    await t.uno('+');
    const confirmada: MiOrden = { ...t.s.orden()!, estado: 'confirmada' };
    t.s.fijar(confirmada);
    await t.uno('+');
    expect(t.result.current.aviso?.tipo).toBe('bloqueada');
    await t.lee(confirmada);
    expect(t.result.current.aviso?.tipo).toBe('bloqueada');
    t.s.fijar(null); // salió la ronda
    await t.lee(null);
    expect(t.result.current.aviso).toBeNull();
  });
});

describe('con toques en camino no se confirma', () => {
  // @ac AC-50.5
  it('«Confirmar» y «No voy a pedir» no hacen nada y lo dicen apagados; al contestar, sí', async () => {
    const t = telefono();
    await t.uno('+'); // con la orden vacía, «Confirmar» no saldría de todos modos
    const soltar = t.s.retener('cambiar');
    const termina = t.toca('+');
    expect(t.result.current.enCierre).toBe(true);
    let pedidos!: Promise<boolean[]>;
    await act(async () => void (pedidos = Promise.all([t.result.current.confirmar(), t.result.current.noVoyAPedir()])));
    await act(async () => soltar());
    await termina();
    // Ni ahora ni cuando el toque contesta: no se quedaron esperando para salir después.
    await act(async () => expect(await pedidos).toEqual([false, false]));
    expect(t.metodos()).toEqual(['agregar', 'cambiar']);
    expect(t.result.current.enCierre).toBe(false);
    await act(async () => void (await t.result.current.confirmar()));
    expect(t.metodos()).toEqual(['agregar', 'cambiar', 'confirmar']);
  });
});

describe('cuando un toque no sale', () => {
  // @ac AC-50.5
  it('se corta al crear: el número vuelve, no dice que no se agregó, y el siguiente toque no crea otro', async () => {
    const t = telefono();
    t.lectura.falla = true;
    t.s.perderRespuesta('agregar');
    await t.uno('+');
    expect(t.numero()).toBe(0);
    expect(t.result.current.aviso?.tipo).toBe('sin_conexion');
    await t.uno('+');
    expect(t.renglones()).toEqual([{ cantidad: 1, notas: null }]);
    expect(t.claves()[1]).toBe(t.claves()[0]);
    expect(t.numero()).toBe(1);
  });

  // @ac AC-50.5
  it('se corta al crear con toques detrás: esos ya no salen y queda un platillo, no dos', async () => {
    const t = telefono();
    t.lectura.falla = true;
    const soltar = t.s.retener('agregar');
    t.s.perderRespuesta('agregar');
    const termina = t.toca('+++');
    await act(async () => soltar());
    await termina();
    expect(t.metodos()).toEqual(['agregar']);
    expect(t.renglones()).toEqual([{ cantidad: 1, notas: null }]);
    expect(t.numero()).toBe(0);
    await t.lee(t.s.orden());
    expect(t.numero()).toBe(1);
  });

  // @ac AC-50.5
  it('se corta al subir la cantidad: vuelve al número de antes y la lectura lo corrige y quita el aviso', async () => {
    const t = telefono();
    await t.uno('+');
    t.lectura.falla = true;
    t.s.perderRespuesta('cambiar');
    await t.uno('+');
    expect(t.numero()).toBe(1);
    expect(t.result.current.aviso?.tipo).toBe('sin_conexion');
    await t.lee(t.s.orden());
    expect(t.numero()).toBe(2);
    expect(t.result.current.aviso).toBeNull();
  });

  // @ac AC-50.5
  it('una respuesta que no dice si quedó no afirma que no se agregó, y la orden se vuelve a leer', async () => {
    const t = telefono();
    t.s.perderRespuesta('agregar', errorSimulado(502, 'ERROR_INTERNO', 'x'));
    await t.uno('+');
    expect(t.result.current.aviso?.tipo).not.toBe('generico');
    expect(t.numero()).toBe(1); // la trajo la relectura
  });

  // @ac AC-50.5
  it('429 a media ráfaga: el número vuelve a lo guardado y los de detrás no salen', async () => {
    const t = telefono();
    await t.uno('+');
    await t.uno('+');
    t.s.fallarUnaVez('cambiar', errorSimulado(429, 'DEMASIADAS_PETICIONES', 'x'));
    await t.toca('++++')();
    expect(t.numero()).toBe(2);
    expect(t.result.current.aviso?.tipo).toBe('limite');
    expect(t.metodos()).toEqual(['agregar', 'cambiar', 'cambiar']);
  });

  // @ac AC-50.5
  it('el tope de 40 piezas se dice y no detiene lo que va de otro platillo', async () => {
    const t = telefono();
    await t.uno('+');
    t.s.fallarUnaVez('cambiar', errorSimulado(409, 'TOPE_DE_PIEZAS', 'x'));
    const a = t.toca('++');
    const b = t.toca('++', PLATILLO_B);
    await a();
    await b();
    expect(t.result.current.aviso?.tipo).toBe('tope_de_piezas');
    expect([t.numero(), t.numero(PLATILLO_B)]).toEqual([1, 2]);
    expect(t.metodos()).toEqual(['agregar', 'cambiar', 'agregar', 'cambiar']);
  });

  // @ac AC-50.5
  it('se agota entre dos toques: se dice, el número se queda en lo guardado y el segundo no insiste', async () => {
    const t = telefono();
    await t.uno('+');
    t.s.darDeBaja(PLATILLO_A);
    await t.toca('++')();
    expect(t.numero()).toBe(1);
    // Cuál de los dos 404 fue lo dice la mesa, leída dos veces (T-4.142).
    await waitFor(() => expect(t.result.current.aviso?.tipo).toBe('no_disponible'));
    expect(t.metodos()).toEqual(['agregar', 'cambiar']);
  });

  // @ac AC-50.5
  it('la orden se confirmó en otra pestaña: el «+» lo dice y el número no cambia', async () => {
    const t = telefono();
    await t.uno('+');
    t.s.fijar({ ...t.s.orden()!, estado: 'confirmada' });
    await t.uno('+');
    expect(t.numero()).toBe(1);
    expect(t.result.current.aviso?.tipo).toBe('bloqueada');
  });
});
