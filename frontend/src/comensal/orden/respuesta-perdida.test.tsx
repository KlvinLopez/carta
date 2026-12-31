/**
 * Una respuesta que se pierde no puede dejar en pantalla otra cantidad que la del servidor (T-4.149). El caso: dos cambios que se
 * anulan (−1 y +1), el segundo queda en el servidor y su respuesta no llega. La mesa vuelve a dar lo mismo que la última vez, así
 * que ninguna lectura del canal lo corrige: hay que volver a leer «mi orden» y pintarla aunque sea igual.
 */
import { act, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { crearServicioOrdenSimulado, PLATILLO_A } from '../../mocks/servicioOrdenSimulado';
import type { Relectura, SesionEstado } from '../entrada/servicio';
import { BARRA, MI_MESA, MI_CUENTA, paginaAbierta } from '../mesa/utilesPrueba';
import { crearAlmacenOrden } from './almacenOrden';
import type { MiOrden } from './servicioOrden';
import { textoDeAviso } from './textos';
import { useOrden } from './useOrden';
import { abrirCantidadYNota, avanzar, montarMesa } from './utilesPrueba';

const G = 'Guacamole de la casa';
const DOS: MiOrden = {
  id: '00000000-0000-4000-8000-0000000d0001',
  estado: 'armando',
  subtotal: 290,
  items: [{ id: '00000000-0000-4000-8000-0000000e0001', platillo_id: PLATILLO_A, nombre: G, precio_unitario: 145, cantidad: 2, notas: null, subtotal: 290 }],
};
const estadoCon = (mi_orden: MiOrden | null) => ({ id: 'S', yo: 'y', miembros: [], total_miembros: 1, listos: 0, mi_orden }) as unknown as SesionEstado;
const SIN_RED = () => errorSimulado(0, 'SIN_RED', 'Sin conexión.');

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

/** El teléfono con dos guacamoles ya leídos; `releer` contesta lo del servidor salvo lo que la prueba le meta en `fallos`. */
function telefono(inicial: MiOrden | null = DOS) {
  const s = crearServicioOrdenSimulado();
  if (inicial) s.fijar(inicial);
  const fallos: Relectura[] = [];
  const releer = vi.fn(async (): Promise<Relectura> => fallos.shift() ?? { estado: estadoCon(s.orden()), reintentarEnS: null });
  const almacen = crearAlmacenOrden();
  const montado = renderHook((p: { estado: SesionEstado }) => useOrden({ ...p, sesionId: 'S', servicio: s.servicio, almacen, releer }), { initialProps: { estado: estadoCon(s.orden()) } });
  const { result, rerender } = montado;
  const cambiar = (cantidad: number) => act(async () => void (await result.current.cambiar(DOS.items[0]!.id, { cantidad })));
  /** Primero uno que sale y después el contrario, que queda en el servidor sin respuesta. */
  const idaYVuelta = async (ida: number, error = SIN_RED()) => {
    await cambiar(ida);
    s.perderRespuesta('cambiar', error);
    await cambiar(2);
    // Lo que hace el canal: su lectura da lo mismo que la última que se aplicó.
    await act(async () => rerender({ estado: estadoCon(s.orden()) }));
  };
  const cantidad = () => result.current.orden?.items[0]?.cantidad;
  const confirmar = () => result.current.confirmar();
  const preparar = () => result.current.prepararConfirmacion(['cerrar']);
  const aviso = () => result.current.aviso;
  const agregarUno = () => result.current.agregarUno(PLATILLO_A, 145);
  const escribir = (texto: string) => act(() => result.current.escribirNota(DOS.items[0]!.id, texto));
  const nota = (notas: string) => act(async () => void (await result.current.cambiar(DOS.items[0]!.id, { notas })));
  return { agregarUno, escribir, nota, s, releer, fallos, cambiar, idaYVuelta, cantidad, confirmar, preparar, aviso, desmontar: montado.unmount };
}

describe('tras una respuesta perdida, lo que se ve es lo del servidor', () => {
  // @ac AC-50.1
  it.each([
    ['menos y más', 1],
    ['más y menos', 3],
  ])('%s, aunque la mesa dé lo mismo que la última vez', async (_nombre, ida) => {
    const t = telefono();
    await t.idaYVuelta(ida);
    await avanzar(1000);
    expect(t.cantidad()).toBe(2);
  });

  // @ac AC-50.1
  it('también si lo que falló fue un 500, que tampoco dice si quedó', async () => {
    const t = telefono();
    await t.idaYVuelta(1, errorSimulado(500, 'ERROR_INTERNO', 'Algo falló.'));
    await avanzar(1000);
    expect(t.cantidad()).toBe(2);
  });

  // @ac AC-50.1
  it('si la relectura tampoco contesta, se repite hasta que conteste', async () => {
    const t = telefono();
    t.fallos.push({ estado: null, reintentarEnS: null }, { estado: null, reintentarEnS: null });
    await t.idaYVuelta(1);
    expect(t.cantidad()).toBe(1);
    await avanzar(60_000);
    expect(t.cantidad()).toBe(2);
    // Contestó: ya no sale ninguna más.
    const ya = t.releer.mock.calls.length;
    await avanzar(120_000);
    expect(t.releer.mock.calls.length).toBe(ya);
  });

  // @ac AC-50.1
  it('espera lo que pida el servidor y no pregunta después de cerrar la pantalla', async () => {
    const t = telefono();
    t.fallos.push({ estado: null, reintentarEnS: 90 });
    await t.idaYVuelta(1);
    await avanzar(80_000);
    expect(t.releer).toHaveBeenCalledTimes(1);
    t.desmontar();
    await avanzar(120_000);
    expect(t.releer).toHaveBeenCalledTimes(1);
  });

  // @ac AC-50.1
  it('un «no» del servidor no pide nada de más', async () => {
    const t = telefono();
    t.s.fallarUnaVez('cambiar', errorSimulado(429, 'DEMASIADAS_PETICIONES', 'Espera un momento.'));
    await t.cambiar(1);
    await avanzar(60_000);
    expect(t.releer).not.toHaveBeenCalled();
  });
});

describe('con la duda todavía sin leer, «Confirmar» primero lee la mesa', () => {
  const NO_AL_DIA = { tipo: 'no_al_dia' };
  /** Un cambio cuya respuesta se pierde, con la relectura que le sigue sin contestar: se ve 2 y el servidor tiene `queda`. */
  async function conDuda(quedo: boolean, sinRespuesta = 1) {
    const t = telefono();
    for (let i = 0; i < sinRespuesta; i++) t.fallos.push({ estado: null, reintentarEnS: null });
    if (quedo) t.s.perderRespuesta('cambiar');
    else t.s.fallarUnaVez('cambiar', SIN_RED());
    await t.cambiar(3);
    expect(t.cantidad()).toBe(2);
    const confirmar = () => act(async () => void (await Promise.all([t.confirmar(), vi.advanceTimersByTimeAsync(400)])));
    return { ...t, tocarConfirmar: confirmar, confirmadas: () => t.s.llamadas.filter((l) => l.metodo === 'confirmar').length };
  }

  // @ac AC-50.5
  it('si la mesa trae lo que se veía, confirma sin otro toque', async () => {
    const t = await conDuda(false);
    await t.tocarConfirmar();
    expect(t.confirmadas()).toBe(1);
    expect(t.releer.mock.calls.length).toBeGreaterThan(1);
  });

  // @ac AC-50.5
  it('si trae otra cosa, la pinta, no confirma y lo dice; el siguiente toque sí, pero no uno pegado', async () => {
    const t = await conDuda(true);
    await t.tocarConfirmar();
    expect(t.confirmadas()).toBe(0);
    expect(t.cantidad()).toBe(3);
    expect(t.aviso()).toEqual(NO_AL_DIA);
    expect(textoDeAviso(t.aviso()!)).toBe('Tu orden no estaba al día. Revísala antes de confirmar.');
    await t.tocarConfirmar(); // a 400 ms del cambio
    expect(t.confirmadas()).toBe(0);
    await avanzar(600);
    await t.tocarConfirmar();
    expect(t.confirmadas()).toBe(1);
  });

  // @ac AC-50.5
  it('si la mesa no contesta, no confirma y se queda el aviso que había', async () => {
    const t = await conDuda(true, 50);
    await t.tocarConfirmar();
    expect(t.confirmadas()).toBe(0);
    expect(t.cantidad()).toBe(2);
    expect(t.aviso()?.tipo).toBe('sin_conexion');
  });

  // @ac AC-50.5
  it('«Confirmarlos y cerrar» tampoco sigue', async () => {
    const t = await conDuda(true);
    let lista: boolean | undefined;
    await act(async () => {
      const [r] = await Promise.all([t.preparar(), vi.advanceTimersByTimeAsync(400)]);
      lista = r.lista;
    });
    expect(lista).toBe(false);
    expect(t.aviso()).toEqual(NO_AL_DIA);
  });

  // @ac AC-50.5
  it('sin duda pendiente confirma sin leer nada', async () => {
    const t = telefono();
    await act(async () => void (await t.confirmar()));
    expect(t.releer).not.toHaveBeenCalled();
    expect(t.s.llamadas.filter((l) => l.metodo === 'confirmar')).toHaveLength(1);
  });

  // @ac AC-50.5
  it('la duda de un «Confirmar» no pide leer antes de repetirlo', async () => {
    const t = telefono();
    t.s.perderRespuesta('confirmar');
    await act(async () => void (await t.confirmar()));
    await act(async () => void (await t.confirmar()));
    const metodos = t.s.llamadas.filter((l) => l.metodo === 'confirmar');
    expect(metodos).toHaveLength(2);
    expect(metodos[1]!.argumentos[0]).toBe(metodos[0]!.argumentos[0]);
  });
});

describe('cuando algo aclara la duda y cambia lo que se veía', () => {
  /** Un cambio en duda cuya relectura se queda esperando: se ve 2 y el servidor tiene `quedo ? 3 : 2`. */
  async function esperandoLaLectura(quedo: boolean) {
    const t = telefono();
    let soltar!: () => void;
    t.fallos.push(new Promise<Relectura>((listo) => (soltar = () => listo({ estado: estadoCon(t.s.orden()), reintentarEnS: null }))) as never);
    if (quedo) t.s.perderRespuesta('cambiar');
    else t.s.fallarUnaVez('cambiar', SIN_RED());
    await t.cambiar(3);
    const tocar = async () => {
      await act(async () => void (await t.confirmar()));
      return t.s.llamadas.filter((l) => l.metodo === 'confirmar').length;
    };
    return { ...t, tocar, llega: () => act(async () => soltar()) };
  }

  // @ac AC-50.5
  it('la lectura de fondo cambia la cantidad: un toque a los 300 ms no confirma y uno a los 700 sí', async () => {
    const t = await esperandoLaLectura(true);
    await t.llega();
    expect(t.cantidad()).toBe(3);
    await avanzar(300);
    expect(await t.tocar()).toBe(0);
    await avanzar(400);
    expect(await t.tocar()).toBe(1);
  });

  // @ac AC-50.5
  it('la lectura de fondo trae lo mismo: se confirma sin esperar', async () => {
    const t = await esperandoLaLectura(false);
    await t.llega();
    await avanzar(300);
    expect(await t.tocar()).toBe(1);
  });

  // @ac AC-50.5
  it('la respuesta de otra acción (la nota al salir del campo) cambia la cantidad: tampoco un toque pegado', async () => {
    const t = await esperandoLaLectura(true);
    await t.nota('sin sal');
    expect(t.cantidad()).toBe(3);
    expect(await t.tocar()).toBe(0);
    await avanzar(700);
    expect(await t.tocar()).toBe(1);
  });

  // @ac AC-50.5
  it('la escritura contesta 503 con su espera: no se lee antes', async () => {
    const t = telefono();
    t.s.fallarUnaVez('cambiar', errorSimulado(503, 'SERVICIO_OCUPADO', 'x', 30));
    await t.cambiar(3);
    await avanzar(29_000);
    expect(t.releer).not.toHaveBeenCalled();
    await avanzar(8_000);
    expect(t.releer).toHaveBeenCalled();
  });
});

describe('lo que se dice cuando la lectura ya es de fiar', () => {
  // @ac AC-50.5
  it('el primer «+» de la ronda, sin orden de antes, que no llegó: se dice que no se hizo', async () => {
    const t = telefono(null);
    t.fallos.push({ estado: null, reintentarEnS: null });
    t.s.fallarUnaVez('agregar', SIN_RED());
    await act(async () => void (await t.agregarUno()));
    await avanzar(60_000);
    expect(textoDeAviso(t.aviso()!)).toBe('No pudimos completar la acción. Inténtalo de nuevo.');
  });

  /** «+» que no llegó, con la relectura de fondo sin contestar; después el servidor se recupera. */
  async function sinLlegar() {
    const t = telefono();
    t.fallos.push({ estado: null, reintentarEnS: null });
    t.s.fallarUnaVez('cambiar', errorSimulado(503, 'SERVICIO_OCUPADO', 'x'));
    await t.cambiar(3);
    await avanzar(500);
    return t;
  }
  const alIrAConfirmar = async (t: ReturnType<typeof telefono>, hacer: () => Promise<unknown>) => {
    await act(async () => void (await Promise.all([hacer(), vi.advanceTimersByTimeAsync(500)])));
    await avanzar(120_000);
    return t.aviso() && textoDeAviso(t.aviso()!);
  };

  // @ac AC-50.5
  it('si quien lee es «Confirmarlos y cerrar», el «No sabemos…» no se queda pegado', async () => {
    const t = await sinLlegar();
    expect(await alIrAConfirmar(t, t.preparar)).toBe('No pudimos completar la acción. Inténtalo de nuevo.');
  });

  // @ac AC-50.5
  it('tampoco si «Confirmar» se detiene en una nota que no cabe', async () => {
    const t = await sinLlegar();
    t.escribir('x'.repeat(200));
    expect(await alIrAConfirmar(t, t.preparar)).toBe('No pudimos completar la acción. Inténtalo de nuevo.');
  });

  // @ac AC-50.5
  it.each([
    ['ya no hay orden viva', null],
    ['la orden ya es otra', { ...DOS, id: '00000000-0000-4000-8000-0000000d0002', items: [{ ...DOS.items[0]!, id: '00000000-0000-4000-8000-0000000e0002' }] }],
  ])('si al leer %s (salió la ronda), no se sabe qué fue del cambio y no se dice que no se hizo', async (_caso, ahora: MiOrden | null) => {
    const t = telefono();
    let soltar!: (r: Relectura) => void;
    t.fallos.push(new Promise<Relectura>((r) => (soltar = r)) as never, { estado: estadoCon(ahora), reintentarEnS: null });
    t.s.perderRespuesta('cambiar', errorSimulado(500, 'ERROR_INTERNO', 'x'));
    await t.cambiar(3);
    expect(t.aviso()).not.toBeNull();
    await act(async () => soltar({ estado: estadoCon(ahora), reintentarEnS: null }));
    await avanzar(1000);
    expect(t.releer).toHaveBeenCalledTimes(2);
    expect(t.aviso()).toBeNull();
  });

  // @ac AC-50.5
  it('la relectura de una duda que quedó atrás no juzga la de ahora', async () => {
    const t = telefono();
    let soltar!: (r: Relectura) => void;
    const primera = new Promise<Relectura>((r) => (soltar = r));
    t.fallos.push(primera as never);
    t.s.perderRespuesta('cambiar', errorSimulado(500, 'ERROR_INTERNO', 'x'));
    await t.cambiar(3);
    await avanzar(8000); // la primera relectura ya salió y sigue en camino
    // Otra duda: la suya tampoco contesta todavía.
    t.fallos.push({ estado: null, reintentarEnS: null });
    t.s.fallarUnaVez('cambiar', SIN_RED());
    await t.cambiar(4);
    await act(async () => soltar({ estado: estadoCon(DOS), reintentarEnS: null }));
    await avanzar(500);
    expect(textoDeAviso(t.aviso()!)).not.toBe('No pudimos completar la acción. Inténtalo de nuevo.');
    // Y la duda sigue abierta: «Confirmar» lee antes.
    const antes = t.releer.mock.calls.length;
    await act(async () => void (await Promise.all([t.confirmar(), vi.advanceTimersByTimeAsync(500)])));
    expect(t.releer.mock.calls.length).toBeGreaterThan(antes);
  });
});

describe('en «Mi mesa», con la línea de avisos', () => {
  /** Lo que dice el renglón, sin abrir «Cantidad y nota». */
  const cantidad = () => screen.getByRole('button', { name: new RegExp(`× ${G}: ver el platillo$`) }).getAttribute('aria-label');

  // @ac AC-50.1
  it.each([
    ['Quitar uno de', 'Agregar uno de'],
    ['Agregar uno de', 'Quitar uno de'],
  ])('«%s» y enseguida «%s», sin la respuesta del segundo: se lee la cantidad que hay', async (ida, vuelta) => {
    const m = await montarMesa(undefined, { preparar: ({ orden }) => orden.fijar(DOS) });
    await m.u.click(screen.getByRole('button', { name: BARRA }));
    await abrirCantidadYNota(m.u, await paginaAbierta(MI_MESA));
    // Las lecturas van lentas: ninguna cae entre los dos toques.
    const soltar = m.entrada.retener('estado');
    await m.u.click(screen.getByRole('button', { name: `${ida} ${G}` }));
    await avanzar(600);
    m.orden.perderRespuesta('cambiar');
    await m.u.click(screen.getByRole('button', { name: `${vuelta} ${G}` }));
    await avanzar(600);
    await act(async () => soltar());
    await avanzar(5000);
    expect(m.orden.orden()?.items[0]?.cantidad).toBe(2);
    expect(cantidad()).toMatch(/^2 × /);
  });

  // @ac AC-50.5
  it('«Confirmarlos y cerrar» con otra cantidad en la mesa lleva a «Mi mesa», sin confirmar ni cerrar', async () => {
    const m = await montarMesa(undefined, { preparar: ({ orden }) => orden.fijar(DOS), cuenta: { pendientesSinConfirmar: 1 } });
    await m.u.click(screen.getByRole('button', { name: BARRA }));
    await abrirCantidadYNota(m.u, await paginaAbierta(MI_MESA));
    const soltar = m.entrada.retener('estado');
    m.orden.perderRespuesta('cambiar');
    await m.u.click(screen.getByRole('button', { name: `Agregar uno de ${G}` }));
    await avanzar(600);
    await m.u.click(screen.getByRole('button', { name: 'Cerrar mi cuenta' }));
    await paginaAbierta(MI_CUENTA);
    await avanzar(1000);
    await m.u.click(screen.getByRole('button', { name: 'Cerrar mi cuenta' }));
    await m.u.click(await screen.findByRole('button', { name: 'Confirmarlos y cerrar mi cuenta' }));
    await act(async () => soltar());
    await avanzar(1000);
    await paginaAbierta(MI_MESA);
    expect(cantidad()).toMatch(/^3 × /);
    expect(screen.getByText('Tu orden no estaba al día. Revísala antes de confirmar.')).toBeTruthy();
    expect(m.orden.llamadas.filter((l) => l.metodo === 'confirmar')).toHaveLength(0);
    expect(m.orden.orden()?.estado).toBe('armando');
  });

  /** «Mi cuenta» abierta con un platillo sin confirmar, tras un cambio en duda cuya lectura espera (`quedo ? 3 : 2`). */
  async function enMiCuenta(quedo: boolean) {
    const m = await montarMesa(undefined, { preparar: ({ orden }) => orden.fijar(DOS), cuenta: { pendientesSinConfirmar: 1 } });
    await m.u.click(screen.getByRole('button', { name: BARRA }));
    await abrirCantidadYNota(m.u, await paginaAbierta(MI_MESA));
    const soltar = m.entrada.retener('estado');
    if (quedo) m.orden.perderRespuesta('cambiar');
    else m.orden.fallarUnaVez('cambiar', SIN_RED());
    await m.u.click(screen.getByRole('button', { name: `Agregar uno de ${G}` }));
    await avanzar(600);
    await m.u.click(screen.getByRole('button', { name: 'Cerrar mi cuenta' }));
    await paginaAbierta(MI_CUENTA);
    await avanzar(1000);
    // La lectura de fondo llega con «Mi cuenta» a la vista, que no enseña los platillos.
    await act(async () => soltar());
    await avanzar(2000);
    await m.u.click(screen.getByRole('button', { name: 'Cerrar mi cuenta' }));
    await m.u.click(await screen.findByRole('button', { name: 'Confirmarlos y cerrar mi cuenta' }));
    await avanzar(1000);
    return m;
  }
  const cerradas = (m: Awaited<ReturnType<typeof enMiCuenta>>) => m.cuenta.llamadas.filter((l) => l.metodo === 'cerrar').map((l) => l.argumentos[1]);

  // @ac AC-50.5
  it('si la lectura cambió la cantidad con «Mi cuenta» abierta, «Confirmarlos» lleva a «Mi mesa» sin leer ni cerrar', async () => {
    const m = await enMiCuenta(true);
    await paginaAbierta(MI_MESA);
    expect(cantidad()).toMatch(/^3 × /);
    expect(screen.getByText('Tu orden no estaba al día. Revísala antes de confirmar.')).toBeTruthy();
    expect(cerradas(m)).not.toContain('confirmar');
  });

  // @ac AC-50.5
  it('si la lectura trae lo que se veía, «Confirmarlos» cierra sin más', async () => {
    const m = await enMiCuenta(false);
    expect(cerradas(m)).toContain('confirmar');
  });

  // @ac AC-50.5
  it('llegar a «Mi cuenta» recargando no manda a revisar nada', async () => {
    const m = await montarMesa(`/m/${CODIGO_SEMILLA}/cuenta`, { preparar: ({ orden }) => orden.fijar(DOS), cuenta: { pendientesSinConfirmar: 1 }, esperarMesa: false });
    await paginaAbierta(MI_CUENTA);
    await avanzar(2000);
    await m.u.click(screen.getByRole('button', { name: 'Cerrar mi cuenta' }));
    await m.u.click(await screen.findByRole('button', { name: 'Confirmarlos y cerrar mi cuenta' }));
    await avanzar(1000);
    expect(m.cuenta.llamadas.filter((l) => l.metodo === 'cerrar').map((l) => l.argumentos[1])).toContain('confirmar');
    expect(screen.queryByText('Tu orden no estaba al día. Revísala antes de confirmar.')).toBeNull();
  });
});
