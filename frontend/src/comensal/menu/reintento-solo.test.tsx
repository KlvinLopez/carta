// T-4.105: el menú (y el detalle de un platillo) que no llegó por algo pasajero se vuelve a pedir solo, sin esperar un
// `online` que quizá no llega. Reloj simulado y peticiones contadas. Con `Math.random` en 0.5 el azar no mueve las
// esperas (8 s exactos); sólo un `Retry-After` se alarga (×1.1).
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA, crearServicioEntradaSimulado, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { crearMenuSemilla, crearServicioMenuSimulado, type OpcionesMenuSimulado } from '../../mocks/servicioMenuComensalSimulado';
import { crearServicioPlatilloSimulado, type OpcionesPlatilloSimulado } from '../../mocks/servicioPlatilloSimulado';
import { PlatilloVista } from '../platillo/Platillo';
import type { PlatilloDetalle } from '../platillo/servicioPlatillo';
import { idDe, vistas } from '../platillo/utilesPrueba';
import { AZAR_DEL_REINTENTO, REINTENTO_COPIA_MAX_MS, REINTENTO_COPIA_MS, SesionMesa } from '../SesionMesa';
import { Menu } from './Menu';
import { useControladorMenu } from './useControladorMenu';
import { PLAZO_MS } from '../entrada/servicio';
import type { ServicioMenu } from './servicioMenu';
import { AZAR_DEL_REINTENTO_SOLO, PROTECCION_MAX_MS, REINTENTO_SOLO_MAX_MS, REINTENTO_SOLO_MS } from './useReintentoSolo';
import { almacenEnMemoria, analiticaFalsa } from './utilesPrueba';

const avanzar = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const asentar = () => avanzar(0);
// Al desmontar con el foco puesto, jsdom programa un cuadro suyo de 16 ms para soltarlo. Se deja
// pasar antes de contar temporizadores: los del reintento son de segundos y seguirían ahí.
const soloLosNuestros = () => avanzar(20);

let enLinea = true;
let oculta = false;
const redDe = (hay: boolean) =>
  act(async () => {
    enLinea = hay;
    window.dispatchEvent(new Event(hay ? 'online' : 'offline'));
  });
const pestana = (tapada: boolean) =>
  act(async () => {
    oculta = tapada;
    document.dispatchEvent(new Event('visibilitychange'));
  });
const vuelveLaRed = () => act(async () => void window.dispatchEvent(new Event('online')));

beforeEach(() => {
  enLinea = true;
  oculta = false;
  window.localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: false });
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => enLinea });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => oculta });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (oculta ? 'hidden' : 'visible') });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, 'onLine');
  Reflect.deleteProperty(document, 'hidden');
  Reflect.deleteProperty(document, 'visibilityState');
});

const sinRed = () => errorSimulado(0, 'SIN_RED');
const servidor = (estado = 503, reintentarEn: number | null = null) => errorSimulado(estado, 'SERVICIO_OCUPADO', 'Ocupado.', reintentarEn);

/** El menú solo, con su controlador de verdad. */
async function montarMenu(opciones: OpcionesMenuSimulado & { primero?: ReturnType<typeof errorSimulado> } = {}) {
  const { primero, ...resto } = opciones;
  const sim = crearServicioMenuSimulado(resto);
  if (primero) sim.fallarUnaVez(primero);
  const cola = analiticaFalsa();
  const almacen = almacenEnMemoria().almacen;
  const elemento = (slug: string) => <Menu slug={slug} mesa={7} servicio={sim.servicio} analitica={cola.analitica} almacen={almacen} />;
  const vista = render(elemento('la-ceiba'));
  await asentar();
  return { sim, cola, vista, otroRestaurante: (slug: string) => act(async () => vista.rerender(elemento(slug))) };
}

const elMenu = () => screen.queryByRole('heading', { name: 'La Ceiba', level: 1 });
const fallo = (nombre: string) => screen.getByRole('heading', { name: nombre });
const esqueleto = () => screen.queryByText('Preparando el menú…');

/** Todo lo que cambie en la página desde ahora (un esqueleto, un aviso repintado) queda anotado. */
function vigilarPantalla() {
  const cambios: MutationRecord[] = [];
  const observador = new MutationObserver((r) => cambios.push(...r));
  observador.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
  return () => {
    cambios.push(...observador.takeRecords());
    observador.disconnect();
    return cambios;
  };
}

describe('AC-01.1: el menú que no llegó se vuelve a pedir solo', () => {
  // @ac AC-01.1
  it('falla la primera y no llega `online`: a los 8 s se pide otra vez y el menú aparece, con un solo `menu_view`', async () => {
    const { sim, cola } = await montarMenu({ primero: sinRed() });
    fallo('Sin conexión');
    await avanzar(7_999);
    expect(sim.llamadas).toHaveLength(1);
    await avanzar(1);
    expect(sim.llamadas).toHaveLength(2);
    expect(elMenu()).toBeInTheDocument();
    expect(vistas(cola.registrar, 'menu_view')).toHaveLength(1);
    // Y el refresco de siempre: a los 25 s, no antes.
    await avanzar(24_999);
    expect(sim.llamadas).toHaveLength(2);
    await avanzar(1);
    expect(sim.llamadas).toHaveLength(3);
    expect(vistas(cola.registrar, 'menu_view')).toHaveLength(1);
  });

  // @ac AC-01.1
  it.each([
    ['500', servidor(500)],
    ['503', servidor(503)],
    ['429', errorSimulado(429, 'DEMASIADAS_PETICIONES')],
    ['408', errorSimulado(408, 'TIEMPO_AGOTADO')],
    ['un 200 cortado a medias o de un portal de wifi', errorSimulado(200, 'RESPUESTA_INVALIDA')],
  ])('también con %s', async (_nombre, error) => {
    const { sim } = await montarMenu({ primero: error });
    await avanzar(8_000);
    expect(sim.llamadas).toHaveLength(2);
    expect(elMenu()).toBeInTheDocument();
  });

  // @ac AC-01.1
  it('los fallos seguidos se espacian: 8 s, 16 s, 32 s y de ahí cada 60 s', async () => {
    const { sim } = await montarMenu({ error: sinRed() });
    let llevo = 0;
    for (const [en, lecturas] of [[8_000, 2], [24_000, 3], [56_000, 4], [116_000, 5], [176_000, 6]] as const) {
      await avanzar(en - llevo - 1);
      expect(sim.llamadas).toHaveLength(lecturas - 1);
      await avanzar(1);
      expect(sim.llamadas).toHaveLength(lecturas);
      llevo = en;
    }
  });

  // @ac AC-01.1
  it('respeta el `Retry-After` de un 503, también si llega `online`', async () => {
    const { sim } = await montarMenu({ primero: servidor(503, 30) });
    await avanzar(10_000);
    await vuelveLaRed();
    await pestana(true);
    await pestana(false);
    await avanzar(22_999); // 30 s × 1.1 de azar
    expect(sim.llamadas).toHaveLength(1);
    await avanzar(1);
    expect(sim.llamadas).toHaveLength(2);
    expect(elMenu()).toBeInTheDocument();
  });

  // @ac AC-01.1
  it('un `Retry-After` corto no detiene el espaciado', async () => {
    const { sim } = await montarMenu({ error: servidor(503, 2) });
    await avanzar(8_000);
    expect(sim.llamadas).toHaveLength(2);
    await avanzar(15_999);
    expect(sim.llamadas).toHaveLength(2);
    await avanzar(1);
    expect(sim.llamadas).toHaveLength(3);
  });

  // @ac AC-01.1
  it.each([
    ['404', errorSimulado(404, 'MENU_NO_ENCONTRADO')],
    ['403', errorSimulado(403, 'PROHIBIDO')],
  ])('un %s es definitivo: no se reintenta', async (_nombre, error) => {
    const { sim } = await montarMenu({ error });
    await avanzar(300_000);
    await vuelveLaRed();
    await pestana(true);
    await pestana(false);
    await avanzar(300_000);
    expect(sim.llamadas).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  // @ac AC-01.1
  it('si un reintento recibe una respuesta definitiva, se dice y se deja de pedir', async () => {
    const { sim } = await montarMenu({ error: errorSimulado(404, 'MENU_NO_ENCONTRADO'), primero: sinRed() });
    fallo('Sin conexión');
    await avanzar(8_000);
    fallo('Este menú ya no está disponible');
    await avanzar(300_000);
    expect(sim.llamadas).toHaveLength(2);
  });
});

describe('AC-01.1: el reintento es callado', () => {
  // @ac AC-01.1
  it('no pinta el esqueleto, no cambia el aviso y no mueve el foco, aunque el motivo cambie', async () => {
    const { sim } = await montarMenu({ error: servidor(503), primero: sinRed() });
    const titulo = fallo('Sin conexión');
    expect(titulo).toHaveFocus();
    const boton = screen.getByRole('button', { name: 'Reintentar' });
    act(() => boton.focus());
    const cambios = vigilarPantalla();
    const soltar = sim.retener();
    await avanzar(8_000);
    expect(sim.llamadas).toHaveLength(2); // en camino
    expect(esqueleto()).toBeNull();
    await act(async () => soltar());
    await avanzar(120_000);
    expect(sim.llamadas.length).toBeGreaterThan(3);
    expect(cambios()).toEqual([]);
    expect(fallo('Sin conexión')).toBe(titulo);
    expect(boton).toHaveFocus();
  });

  // @ac AC-01.1
  it('tocar «Reintentar» sigue como antes: esqueleto y, si vuelve a fallar, el aviso otra vez', async () => {
    const { sim } = await montarMenu({ error: sinRed() });
    const soltar = sim.retener();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await asentar();
    expect(esqueleto()).toBeInTheDocument();
    expect(sim.llamadas).toHaveLength(2);
    await act(async () => soltar());
    await asentar();
    expect(fallo('Sin conexión')).toHaveFocus();
    // La espera empieza de nuevo y hay un solo temporizador.
    await avanzar(8_000);
    expect(sim.llamadas).toHaveLength(3);
  });

  // @ac AC-01.1
  it('tocar «Reintentar» con un reintento en camino lo cancela', async () => {
    const { sim } = await montarMenu({ error: sinRed() });
    const soltar = sim.retener();
    await avanzar(8_000);
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await asentar();
    expect(sim.llamadas).toHaveLength(3);
    expect(sim.senales[1]!.aborted).toBe(true);
    expect(sim.senales[2]!.aborted).toBe(false);
    await act(async () => soltar());
  });
});

describe('AC-04.4: cuándo se pide y cuándo no', () => {
  // @ac AC-04.4
  it('oculta no pide; al volver la pestaña, enseguida', async () => {
    const { sim } = await montarMenu({ primero: sinRed() });
    await pestana(true);
    await avanzar(300_000);
    expect(sim.llamadas).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    await pestana(false);
    expect(sim.llamadas).toHaveLength(2);
    expect(elMenu()).toBeInTheDocument();
  });

  // @ac AC-04.4
  it('con el teléfono sin red no sale nada; con `online`, al instante', async () => {
    const { sim } = await montarMenu({ primero: sinRed() });
    await redDe(false);
    await avanzar(120_000);
    await pestana(true);
    await pestana(false);
    expect(sim.llamadas).toHaveLength(1);
    await redDe(true);
    await avanzar(1_000);
    expect(sim.llamadas).toHaveLength(2);
    expect(elMenu()).toBeInTheDocument();
  });

  // @ac AC-04.4
  it.each([
    ['`online`', vuelveLaRed],
    [
      'volver la pestaña',
      async () => {
        await pestana(true);
        await pestana(false);
      },
    ],
  ])('tras varios fallos, con %s no se espera el retroceso', async (_nombre, volver) => {
    const { sim } = await montarMenu({ error: sinRed() });
    await avanzar(8_000 + 16_000 + 2_000); // lo siguiente sería 30 s después
    expect(sim.llamadas).toHaveLength(3);
    await volver();
    expect(sim.llamadas).toHaveLength(4);
    // Y la espera vuelve a empezar, sin dos relojes.
    await avanzar(30_000);
    expect(sim.llamadas).toHaveLength(5);
  });

  // @ac AC-04.4
  it('si fue el servidor, `online` y volver a la pestaña no se saltan el retroceso', async () => {
    const { sim } = await montarMenu({ error: servidor(503) });
    await avanzar(8_000 + 2_000); // falló el primer reintento: lo siguiente, a los 16 s de él
    await vuelveLaRed();
    await pestana(true);
    await pestana(false);
    await avanzar(13_999);
    expect(sim.llamadas).toHaveLength(2);
    await avanzar(1);
    expect(sim.llamadas).toHaveLength(3);
  });

  // @ac AC-04.4
  it('con el retroceso ya cumplido, volver a la pestaña pide al instante también tras un 503', async () => {
    const { sim } = await montarMenu({ primero: servidor(503) });
    await pestana(true);
    await avanzar(60_000);
    await pestana(false);
    expect(sim.llamadas).toHaveLength(2);
    expect(elMenu()).toBeInTheDocument();
  });

  // @ac AC-04.4
  it('una ráfaga de `online` no amontona lecturas, ni hay dos a la vez', async () => {
    const { sim } = await montarMenu({ error: sinRed() });
    await avanzar(2_000);
    const soltar = sim.retener();
    for (let i = 0; i < 20; i += 1) await vuelveLaRed();
    await pestana(false);
    await avanzar(60_000);
    expect(sim.llamadas).toHaveLength(2);
    await act(async () => soltar());
  });

  // @ac AC-04.4
  it('un `online` pegado al último fallo no se pierde: se pide al cumplirse 1 s', async () => {
    const { sim } = await montarMenu({ error: sinRed() });
    await avanzar(8_000);
    expect(sim.llamadas).toHaveLength(2);
    await avanzar(300);
    await vuelveLaRed();
    await vuelveLaRed();
    expect(sim.llamadas).toHaveLength(2);
    await avanzar(700);
    expect(sim.llamadas).toHaveLength(3);
  });

  // @ac AC-04.4
  it('manda lo último que falló: tras un 503 que siguió a la red caída, `online` ya no se salta la espera', async () => {
    const { sim } = await montarMenu({ error: servidor(503), primero: sinRed() });
    await avanzar(8_000 + 2_000);
    expect(sim.llamadas).toHaveLength(2);
    await vuelveLaRed();
    expect(sim.llamadas).toHaveLength(2);
  });

  // @ac AC-04.4
  it('desmontar a media espera no deja temporizador ni oyente; a media lectura, la cancela', async () => {
    const espera = await montarMenu({ error: sinRed() });
    await avanzar(3_000);
    espera.vista.unmount();
    await soloLosNuestros();
    expect(vi.getTimerCount()).toBe(0);
    await vuelveLaRed();
    await avanzar(120_000);
    expect(espera.sim.llamadas).toHaveLength(1);

    const lectura = await montarMenu({ error: sinRed() });
    lectura.sim.retener();
    await avanzar(8_000);
    lectura.vista.unmount();
    expect(lectura.sim.senales[1]!.aborted).toBe(true);
    await soloLosNuestros();
    expect(vi.getTimerCount()).toBe(0);
  });

  // @ac AC-04.4
  it('un 408 con `Retry-After` es de red, pero `online` no se adelanta a la espera que pidió', async () => {
    const { sim } = await montarMenu({ error: errorSimulado(408, 'TIEMPO_AGOTADO', 'Tarde.', 30) });
    await avanzar(29_999);
    await vuelveLaRed();
    expect(sim.llamadas).toHaveLength(1);
    await avanzar(3_001); // 30 s y el azar: la lectura que ya estaba programada
    expect(sim.llamadas).toHaveLength(2);
  });

  // @ac AC-04.4
  it('si la entrada se queda sin restaurante a media espera, no se pide nada más', async () => {
    const sim = crearServicioMenuSimulado({ error: sinRed() });
    const cola = analiticaFalsa();
    const almacen = almacenEnMemoria().almacen;
    const { rerender } = renderHook(({ slug }: { slug: string | null }) => useControladorMenu({ slug, servicio: sim.servicio, analitica: cola.analitica, almacen }), {
      initialProps: { slug: 'la-ceiba' as string | null },
    });
    await asentar();
    await act(async () => rerender({ slug: null }));
    await vuelveLaRed();
    await avanzar(120_000);
    expect(sim.llamadas).toHaveLength(1);
  });

  // @ac AC-04.4
  it('desmontar con un `online` esperando la guarda no deja que salga después', async () => {
    const { sim, vista } = await montarMenu({ error: sinRed() });
    await avanzar(8_000); // el reintento falla: la guarda de 1 s empieza
    await vuelveLaRed();
    await vuelveLaRed();
    expect(sim.llamadas).toHaveLength(2);
    vista.unmount();
    await soloLosNuestros();
    expect(vi.getTimerCount()).toBe(0);
    await avanzar(120_000);
    expect(sim.llamadas).toHaveLength(2);
  });

  // @ac AC-04.4
  it('al cambiar de restaurante a media espera, el de antes ya no se pide', async () => {
    const { sim, otroRestaurante } = await montarMenu({ error: sinRed() });
    await avanzar(3_000);
    await otroRestaurante('otro');
    await avanzar(60_000);
    expect(sim.llamadas[0]).toEqual({ slug: 'la-ceiba' });
    expect(sim.llamadas.slice(1).every((l) => l.slug === 'otro')).toBe(true);
    // La del de antes y las del nuevo: la primera y sus reintentos a los 8, 24 y 56 s.
    expect(sim.llamadas).toHaveLength(5);
  });
});

describe('AC-01.1: quien ya está en la mesa', () => {
  // @ac AC-01.1
  it('con la mesa contestando y sólo el menú perdido, el menú llega solo', async () => {
    const entrada = crearServicioEntradaSimulado();
    const menu = crearServicioMenuSimulado();
    menu.fallarUnaVez(sinRed());
    const cola = analiticaFalsa();
    render(
      <MemoryRouter initialEntries={[`/m/${CODIGO_SEMILLA}/menu`]}>
        <Routes>
          <Route path="/m/:codigo/*" element={<SesionMesa codigo={CODIGO_SEMILLA} servicio={entrada.servicio} servicioMenu={menu.servicio} analitica={cola.analitica} almacenFiltros={almacenEnMemoria().almacen} />} />
        </Routes>
      </MemoryRouter>,
    );
    await asentar();
    fallo('Sin conexión');
    await avanzar(8_000);
    expect(elMenu()).toBeInTheDocument();
    expect(menu.llamadas).toHaveLength(2);
    expect(vistas(cola.registrar, 'menu_view')).toHaveLength(1);
  });
});

const detalleDe = (nombre: string): PlatilloDetalle => {
  for (const c of crearMenuSemilla().categorias) {
    const p = c.platillos.find((x) => x.nombre === nombre);
    if (p) return { ...p, categoria_nombre: c.nombre };
  }
  throw new Error(nombre);
};

async function montarPlatillo(opciones: OpcionesPlatilloSimulado & { primero?: ReturnType<typeof errorSimulado>; enMemoria?: boolean } = {}) {
  const { primero, enMemoria = false, ...resto } = opciones;
  const sim = crearServicioPlatilloSimulado(resto);
  if (primero) sim.fallarUnaVez(primero);
  const cola = analiticaFalsa();
  const elemento = (nombre: string) => <PlatilloVista id={idDe(nombre)} servicio={sim.servicio} enMemoria={enMemoria ? detalleDe(nombre) : null} analitica={cola.analitica} onVolver={() => undefined} />;
  const vista = render(elemento('Mole poblano'));
  await asentar();
  return { sim, cola, vista, otroPlatillo: (nombre: string) => act(async () => vista.rerender(elemento(nombre))) };
}

const elPlatillo = () => screen.queryByRole('heading', { name: 'Mole poblano', level: 1 });

describe('AC-04.4: el menú que llegó por un reintento, antes de que el worker tome la página', () => {
  /** El `navigator.serviceWorker` de una primera visita: sin control hasta que `toma()`. */
  function sinControlTodavia(controller: object | null = null) {
    let avisar: (() => void) | undefined;
    const contenedor = {
      controller,
      addEventListener: (_tipo: string, escucha: () => void) => void (avisar = escucha),
      removeEventListener: () => undefined,
    };
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: contenedor });
    return {
      toma: () =>
        act(async () => {
          contenedor.controller = {};
          avisar?.();
        }),
    };
  }
  afterEach(() => void Reflect.deleteProperty(navigator, 'serviceWorker'));

  // @ac AC-04.4
  it('cuando la toma, se pide una vez más para que quede la copia', async () => {
    const worker = sinControlTodavia();
    const { sim, cola } = await montarMenu({ primero: sinRed() });
    await avanzar(8_000);
    expect(sim.llamadas).toHaveLength(2);
    await worker.toma();
    expect(sim.llamadas).toHaveLength(3);
    expect(vistas(cola.registrar, 'menu_view')).toHaveLength(1);
  });

  // @ac AC-04.4
  it('si la toma con el reintento en camino, también', async () => {
    const worker = sinControlTodavia();
    const { sim } = await montarMenu({ primero: sinRed() });
    const soltar = sim.retener();
    await avanzar(8_000);
    await worker.toma();
    await act(async () => soltar());
    await asentar();
    expect(sim.llamadas).toHaveLength(3);
  });

  // @ac AC-04.4
  it('si el reintento ya salió por el worker, no se repite', async () => {
    sinControlTodavia({});
    const { sim } = await montarMenu({ primero: sinRed() });
    await avanzar(8_000);
    await asentar();
    expect(sim.llamadas).toHaveLength(2);
  });
});

describe('AC-01.1: el detalle de un platillo, con la misma regla', () => {
  // @ac AC-01.1
  it('sin nada que enseñar, el aviso se queda quieto y el platillo llega solo', async () => {
    const { sim, cola } = await montarPlatillo({ primero: sinRed() });
    const titulo = fallo('Sin conexión');
    expect(titulo).toHaveFocus();
    const soltar = sim.retener();
    const cambios = vigilarPantalla();
    await avanzar(8_000);
    expect(sim.llamadas).toHaveLength(2);
    expect(cambios()).toEqual([]);
    await act(async () => soltar());
    await asentar();
    expect(elPlatillo()).toBeInTheDocument();
    expect(vistas(cola.registrar, 'dish_view')).toHaveLength(1);
  });

  // @ac AC-01.1
  it.each([
    ['sin conexión', sinRed(), /Sin conexión\. Te mostramos/],
    ['un 503', servidor(503), /No pudimos actualizar el platillo/],
  ])('con lo del menú a la vista y %s, el aviso no parpadea y el detalle se completa solo', async (_nombre, error, texto) => {
    const { sim, cola } = await montarPlatillo({ enMemoria: true, error, ajustes: {} });
    const aviso = screen.getByText(texto);
    const cambios = vigilarPantalla();
    await avanzar(8_000 + 16_000);
    expect(sim.llamadas).toHaveLength(3);
    expect(cambios()).toEqual([]);
    expect(screen.getByText(texto)).toBe(aviso);
    expect(vistas(cola.registrar, 'dish_view')).toHaveLength(1);
  });

  // @ac AC-01.1
  it('al responder, el aviso se va y la vista se cuenta una sola vez', async () => {
    const { sim, cola } = await montarPlatillo({ enMemoria: true, primero: sinRed() });
    await avanzar(8_000);
    expect(sim.llamadas).toHaveLength(2);
    expect(screen.queryByText(/Sin conexión/)).toBeNull();
    await avanzar(300_000);
    expect(sim.llamadas).toHaveLength(2);
    expect(vistas(cola.registrar, 'dish_view')).toHaveLength(1);
  });

  // @ac AC-01.1
  it.each([
    ['sin nada que enseñar', false],
    ['con lo del menú a la vista', true],
  ])('tocar «Reintentar» %s con un reintento en camino deja una sola lectura viva', async (_nombre, enMemoria) => {
    const { sim } = await montarPlatillo({ enMemoria, error: sinRed() });
    sim.retener();
    await avanzar(8_000);
    expect(sim.llamadas).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await asentar();
    expect(sim.llamadas).toHaveLength(3);
    expect(sim.senales.map((senal) => senal.aborted)).toEqual([true, true, false]); // la primera ya había contestado; viva, sólo la última
  });

  // @ac AC-01.1
  it('un reintento que recibe 404 dice que ya no está y deja de pedir', async () => {
    const { sim } = await montarPlatillo({ error: errorSimulado(404, 'PLATILLO_NO_ENCONTRADO'), primero: sinRed() });
    await avanzar(8_000);
    fallo('Este platillo ya no está en el menú');
    await avanzar(300_000);
    expect(sim.llamadas).toHaveLength(2);
  });

  // @ac AC-04.4
  it('oculta no pide, respeta `Retry-After` y al desmontar no queda nada', async () => {
    const { sim, vista } = await montarPlatillo({ error: servidor(503, 30) });
    await pestana(true);
    await avanzar(300_000);
    expect(sim.llamadas).toHaveLength(1);
    await pestana(false);
    expect(sim.llamadas).toHaveLength(2);
    await vuelveLaRed();
    await avanzar(32_999);
    expect(sim.llamadas).toHaveLength(2);
    vista.unmount();
    await soloLosNuestros();
    expect(vi.getTimerCount()).toBe(0);
  });

  // @ac AC-04.4
  it('al pasar a otro platillo a media espera, el de antes ya no se pide', async () => {
    const { sim, otroPlatillo } = await montarPlatillo({ primero: sinRed() });
    await avanzar(3_000);
    await otroPlatillo('Tacos de pastor');
    await avanzar(60_000);
    expect(sim.llamadas.map((l) => l.id)).toEqual([idDe('Mole poblano'), idDe('Tacos de pastor')]);
  });
});

describe('AC-04.4: con un intento trabado', () => {
  // @ac AC-04.4
  it.each([
    [
      '`online`',
      async () => {
        await redDe(false);
        await redDe(true);
      },
    ],
    [
      'volver la pestaña',
      async () => {
        await pestana(true);
        await pestana(false);
      },
    ],
  ])('el menú: con %s se pide ya, el trabado se cancela y queda uno vivo', async (_nombre, volver) => {
    const { sim } = await montarMenu({ primero: sinRed() });
    const soltar = sim.retener();
    await avanzar(10_000);
    expect(sim.llamadas).toHaveLength(2);
    await volver();
    await asentar();
    expect(sim.llamadas).toHaveLength(3);
    expect(sim.senales.slice(1).map((s) => s.aborted)).toEqual([true, false]);
    await act(async () => soltar());
    await asentar();
    expect(elMenu()).toBeInTheDocument();
  });

  // @ac AC-04.4
  it.each([
    [
      '`online`',
      async () => {
        await redDe(false);
        await redDe(true);
      },
    ],
    [
      'volver la pestaña',
      async () => {
        await pestana(true);
        await pestana(false);
      },
    ],
  ])('el platillo: con %s se pide ya, el trabado se cancela y queda uno vivo', async (_nombre, volver) => {
    const { sim } = await montarPlatillo({ primero: sinRed() });
    const soltar = sim.retener();
    await avanzar(10_000);
    expect(sim.llamadas).toHaveLength(2);
    await volver();
    await asentar();
    expect(sim.llamadas).toHaveLength(3);
    expect(sim.senales.slice(1).map((s) => s.aborted)).toEqual([true, false]);
    await act(async () => soltar());
    await asentar();
    expect(elPlatillo()).toBeInTheDocument();
  });

  // @ac AC-04.4
  it('una ráfaga de `online` sobre un intento trabado pide una vez, no una por evento', async () => {
    const { sim } = await montarMenu({ primero: sinRed() });
    const soltar = sim.retener();
    await avanzar(10_000);
    await redDe(false); // el corte es de antes del intento que sale ahora: no lo vuelve sospechoso
    for (let i = 0; i < 20; i += 1) await redDe(true);
    await avanzar(5_000);
    expect(sim.llamadas).toHaveLength(3);
    expect(sim.senales.slice(1).map((s) => s.aborted)).toEqual([true, false]);
    await act(async () => soltar());
  });

  // @ac AC-04.4
  it('si la red se corta y vuelve recién mandado el intento, se pide otro al cumplirse 1 s', async () => {
    const { sim } = await montarMenu({ primero: sinRed() });
    const soltar = sim.retener();
    await avanzar(8_200);
    await redDe(false);
    await avanzar(300);
    await redDe(true);
    expect(sim.llamadas).toHaveLength(2);
    await avanzar(500);
    expect(sim.llamadas).toHaveLength(3);
    expect(sim.senales.slice(1).map((s) => s.aborted)).toEqual([true, false]);
    await act(async () => soltar());
  });

  // @ac AC-04.4
  it('si fue el servidor, `online` no toca el intento trabado', async () => {
    const { sim } = await montarMenu({ primero: servidor(503) });
    const soltar = sim.retener();
    await avanzar(10_000);
    await redDe(false);
    await redDe(true);
    await avanzar(5_000);
    expect(sim.llamadas).toHaveLength(2);
    expect(sim.senales[1]!.aborted).toBe(false);
    await act(async () => soltar());
  });

  // @ac AC-04.4
  it('el platillo: un 503 con `Retry-After` que llega con la página oculta se respeta al volver', async () => {
    const sim = crearServicioPlatilloSimulado({ error: servidor(503, 120) });
    const soltar = sim.retener();
    render(<PlatilloVista id={idDe('Mole poblano')} servicio={sim.servicio} enMemoria={null} analitica={analiticaFalsa().analitica} onVolver={() => undefined} />);
    await asentar();
    await pestana(true);
    await act(async () => soltar());
    await avanzar(2_000);
    await pestana(false);
    await asentar();
    expect(sim.llamadas).toHaveLength(1);
    await avanzar(132_000); // 120 s y el azar
    expect(sim.llamadas).toHaveLength(2);
  });
});

describe('AC-01.1: si el reloj del teléfono se va hacia atrás', () => {
  const unaHoraAtras = () => vi.setSystemTime(Date.now() - 3_600_000);

  // @ac AC-01.1
  it('`online` sigue pidiendo al momento', async () => {
    const { sim } = await montarMenu({ error: sinRed() });
    await avanzar(9_000);
    unaHoraAtras();
    await redDe(false);
    await redDe(true);
    await avanzar(1_000);
    expect(sim.llamadas).toHaveLength(3);
  });

  // @ac AC-01.1
  it('lo que pidió un 408 no se alarga una hora', async () => {
    // 200 s pedidos: con el azar, la lectura programada sale a los 220. Entre los 209 y los 220 sólo `online` la puede adelantar.
    const { sim } = await montarMenu({ error: errorSimulado(408, 'TIEMPO_AGOTADO', 'Tarde.', 200) });
    await avanzar(9_000);
    unaHoraAtras();
    await vuelveLaRed(); // todavía dentro de lo pedido: se recorta a 200 s desde ahora
    expect(sim.llamadas).toHaveLength(1);
    await avanzar(200_001);
    await vuelveLaRed();
    expect(sim.llamadas).toHaveLength(2);
  });
});

/**
 * El menú que no llegó a la primera y después contesta a los `tarda` s. Con `mata`, un corte hace fallar lo que esté en
 * camino; sin él, la petición sobrevive al corte.
 */
async function menuConRedQueParpadea(tarda: number | ((peticion: number) => number), { mata = false, falla = 0 } = {}) {
  const semilla = crearServicioMenuSimulado();
  const cuenta = { pedidas: 0, llego: null as number | null };
  const inicio = Date.now();
  const servicio: ServicioMenu = {
    async menu(slug, signal) {
      const numero = (cuenta.pedidas += 1);
      if (numero === 1) throw sinRed();
      await new Promise<void>((bien, mal) => {
        const t = setTimeout(bien, (typeof tarda === 'number' ? tarda : tarda(cuenta.pedidas)) * 1000);
        const soltar = (error: unknown) => {
          clearTimeout(t);
          mal(error);
        };
        signal!.addEventListener('abort', () => soltar(new DOMException('cancelado', 'AbortError')));
        if (mata) window.addEventListener('offline', () => soltar(sinRed()), { once: true });
      });
      if (numero === falla) throw sinRed();
      cuenta.llego ??= (Date.now() - inicio) / 1000;
      return semilla.servicio.menu(slug);
    },
  };
  render(<Menu slug="la-ceiba" mesa={7} servicio={servicio} analitica={analiticaFalsa().analitica} almacen={almacenEnMemoria().almacen} />);
  await asentar();
  return {
    cuenta,
    /** Un corte de 0.3 s cada `cada` s, hasta que llegue o pasen 3 minutos. */
    async parpadea(cada: number) {
      for (let k = 1; cuenta.llego === null && k * cada <= 180; k += 1) {
        await avanzar(k * cada * 1000 - (Date.now() - inicio));
        if (cuenta.llego !== null) break;
        await redDe(false);
        await avanzar(300);
        await redDe(true);
      }
    },
  };
}

describe('AC-04.4: con la red yendo y viniendo, el menú llega igual', () => {
  // Cada caso: el corte cada tantos segundos, lo que tarda la respuesta, para cuándo tiene que estar (s) y con cuántas
  // peticiones como mucho. Cancelando en cada aviso, los cuatro primeros no llegaban nunca.
  // @ac AC-04.4
  it.each([
    [1, 2, 6, 4],
    [1, 6, 16, 6],
    [2, 4, 13, 5],
    [3, 6, 23, 6],
    [5, 6, 32, 6],
    [5, 2, 8, 2],
    [20, 6, 14, 2],
    [1, 14, 32, 7],
  ])('un corte cada %i s y una respuesta de %i s: llega antes de %i s con %i peticiones como mucho', async (cada, tarda, antesDe, comoMucho) => {
    const t = await menuConRedQueParpadea(tarda);
    await t.parpadea(cada);
    expect(t.cuenta.llego).not.toBeNull();
    expect(t.cuenta.llego!).toBeLessThanOrEqual(antesDe);
    expect(t.cuenta.pedidas).toBeLessThanOrEqual(comoMucho);
    expect(elMenu()).toBeInTheDocument();
  });

  // @ac AC-04.4
  it.each([
    [5, 2, 8],
    [20, 6, 14],
    [8, 6, 15],
  ])('si el corte mata el intento (cada %i s, respuesta de %i s), llega antes de %i s', async (cada, tarda, antesDe) => {
    const t = await menuConRedQueParpadea(tarda, { mata: true });
    await t.parpadea(cada);
    expect(t.cuenta.llego).not.toBeNull();
    expect(t.cuenta.llego!).toBeLessThanOrEqual(antesDe);
  });

  // @ac AC-04.4
  it('el aviso que llega mientras el intento está protegido se atiende al cumplirse', async () => {
    const { sim } = await montarMenu({ primero: sinRed() });
    const soltar = sim.retener();
    await avanzar(10_000);
    await vuelveLaRed(); // cancela el viejo: el nuevo, 1 s protegido
    await avanzar(2_000);
    await vuelveLaRed(); // cancela ése: el siguiente, 2 s
    await avanzar(1_000);
    await vuelveLaRed();
    expect(sim.llamadas).toHaveLength(4);
    await avanzar(1_000);
    expect(sim.llamadas).toHaveLength(5);
    expect(sim.senales.at(-2)!.aborted).toBe(true);
    await act(async () => soltar());
  });

  // @ac AC-04.4
  it('cuando un intento termina, la protección vuelve a 1 s', async () => {
    const { sim } = await montarMenu({ primero: sinRed() });
    let soltar = sim.retener();
    await avanzar(10_000);
    for (let i = 0; i < 3; i += 1) {
      await vuelveLaRed();
      await avanzar(2_000);
    }
    expect(sim.llamadas).toHaveLength(5);
    sim.fallarUnaVez(sinRed());
    await act(async () => soltar()); // el que seguía vivo falla
    await asentar();
    soltar = sim.retener();
    await vuelveLaRed();
    expect(sim.llamadas).toHaveLength(6);
    await avanzar(1_500);
    await vuelveLaRed();
    expect(sim.llamadas).toHaveLength(7);
    await act(async () => soltar());
  });

  /** Tres intentos cancelados seguidos: el que queda vivo está protegido 4 s. */
  async function conProteccionDeCuatro() {
    const { sim } = await montarMenu({ primero: sinRed() });
    const retenidas = { soltar: sim.retener() };
    await avanzar(10_000);
    for (let i = 0; i < 3; i += 1) {
      await vuelveLaRed();
      await avanzar(2_000);
    }
    expect(sim.llamadas).toHaveLength(5);
    return { sim, retenidas };
  }

  // @ac AC-04.4
  it('si el protegido falla con un aviso esperando, se pide ya y no al acabar su protección', async () => {
    const { sim, retenidas } = await conProteccionDeCuatro(); // mandado hace 2 s
    await redDe(false);
    await redDe(true);
    expect(sim.llamadas).toHaveLength(5);
    sim.fallarUnaVez(sinRed());
    await act(async () => retenidas.soltar());
    await asentar();
    await avanzar(100);
    expect(sim.llamadas).toHaveLength(6);
  });

  // @ac AC-04.4
  it('ocultar la pestaña olvida la protección acumulada', async () => {
    const { sim, retenidas } = await conProteccionDeCuatro();
    await pestana(true);
    await pestana(false);
    expect(sim.llamadas).toHaveLength(6);
    await avanzar(1_500);
    await vuelveLaRed();
    expect(sim.llamadas).toHaveLength(7);
    await act(async () => retenidas.soltar());
  });

  // @ac AC-04.4
  it('pedir cuando no había nada en camino no protege de más al siguiente', async () => {
    const { sim } = await montarMenu({ primero: sinRed() });
    await redDe(false);
    await avanzar(9_000); // le tocaba a los 8 s y no salió nada
    const soltar = sim.retener();
    await redDe(true);
    expect(sim.llamadas).toHaveLength(2);
    for (let i = 0; i < 2; i += 1) {
      await avanzar(1_500);
      await vuelveLaRed();
    }
    expect(sim.llamadas).toHaveLength(4);
    await act(async () => soltar());
  });

  /** A los 17.3 s sale un intento protegido 8 s y a los 19 llega un aviso, que se queda esperando a los 25.3. */
  async function conUnAvisoEsperando(tardaLaSeptima: number, { falla = 0 } = {}) {
    const t = await menuConRedQueParpadea((n) => (n === 7 ? tardaLaSeptima : 60), { falla });
    await avanzar(10_000);
    for (const espera of [1_200, 2_100, 4_000]) {
      await vuelveLaRed();
      await avanzar(espera);
    }
    await vuelveLaRed();
    await avanzar(1_700);
    expect(t.cuenta.pedidas).toBe(6);
    await vuelveLaRed();
    await avanzar(1_300);
    return t;
  }

  // @ac AC-04.4
  it('el aviso que esperaba no cancela al intento que salió al volver a la pestaña', async () => {
    const t = await conUnAvisoEsperando(6);
    await pestana(true);
    await avanzar(1_000);
    await pestana(false);
    expect(t.cuenta.pedidas).toBe(7);
    await avanzar(30_000);
    expect(t.cuenta.pedidas).toBe(7);
    expect(t.cuenta.llego).toBe(27.3);
    expect(elMenu()).toBeInTheDocument();
  });

  // @ac AC-04.4
  it('tampoco al que sale solo al volver la página (`pagehide` y `pageshow`)', async () => {
    const t = await conUnAvisoEsperando(10);
    await act(async () => void window.dispatchEvent(new Event('pagehide')));
    await avanzar(1_000);
    await act(async () => void window.dispatchEvent(new Event('pageshow')));
    expect(t.cuenta.pedidas).toBe(7);
    await avanzar(30_000);
    expect(t.cuenta.pedidas).toBe(7);
    expect(t.cuenta.llego).toBe(31.3);
  });

  // @ac AC-04.4
  it('llevado el aviso, si ese intento falla se espera lo de siempre', async () => {
    const t = await conUnAvisoEsperando(2, { falla: 7 });
    await act(async () => void window.dispatchEvent(new Event('pagehide')));
    await avanzar(1_000);
    await act(async () => void window.dispatchEvent(new Event('pageshow')));
    expect(t.cuenta.pedidas).toBe(7);
    await avanzar(7_000); // falla a los 2 s; el siguiente sale pasados al menos 6.4 s
    expect(t.cuenta.pedidas).toBe(7);
  });

  // @ac AC-04.4
  it('una respuesta que llega bien después de cancelada no se entrega', async () => {
    const semilla = crearServicioMenuSimulado();
    const contestar: (() => void)[] = [];
    let pedidas = 0;
    const servicio: ServicioMenu = {
      async menu(slug) {
        pedidas += 1;
        if (pedidas === 1) throw sinRed();
        await new Promise<void>((bien) => contestar.push(bien)); // sorda a la señal
        return semilla.servicio.menu(slug);
      },
    };
    render(<Menu slug="la-ceiba" mesa={7} servicio={servicio} analitica={analiticaFalsa().analitica} almacen={almacenEnMemoria().almacen} />);
    await asentar();
    await avanzar(10_000);
    await vuelveLaRed();
    expect(contestar).toHaveLength(2);
    await act(async () => contestar[0]!());
    await asentar();
    expect(elMenu()).not.toBeInTheDocument();
    await act(async () => contestar[1]!());
    await asentar();
    expect(elMenu()).toBeInTheDocument();
  });

  // @ac AC-04.4
  it('el tope de la protección no es menor que el plazo de la petición', () => {
    expect(PROTECCION_MAX_MS).toBeGreaterThanOrEqual(PLAZO_MS);
  });
});

describe('las esperas del reintento', () => {
  // T-4.36 y T-4.105 usan las mismas: están repetidas porque moverlas pedía editar `SesionMesa.tsx`.
  // @ac AC-01.1
  it('son las de la copia del menú: 8 s, hasta 60 s, ±20 %', () => {
    expect([REINTENTO_SOLO_MS, REINTENTO_SOLO_MAX_MS, AZAR_DEL_REINTENTO_SOLO]).toEqual([8_000, 60_000, 0.2]);
    expect([REINTENTO_COPIA_MS, REINTENTO_COPIA_MAX_MS, AZAR_DEL_REINTENTO]).toEqual([REINTENTO_SOLO_MS, REINTENTO_SOLO_MAX_MS, AZAR_DEL_REINTENTO_SOLO]);
  });
});
