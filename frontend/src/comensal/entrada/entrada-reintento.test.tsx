// T-4.106: la pantalla de quien escanea dice «lo intentamos de nuevo en cuanto vuelva»; aquí se comprueba que lo hace solo, con
// un `online` que quizá no llega nunca. Reloj simulado y peticiones contadas. Con `Math.random` en 0.5 el azar no mueve las
// esperas (8 s exactos); sólo un `Retry-After` se alarga (×1.1). Lo que sale solo es `ver` y, para quien ya es comensal,
// reanudar: nunca `unirse`, que es lo único que lleva llave, cifras o `cambiarme`.
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { StrictMode, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA, crearServicioEntradaSimulado, errorSimulado, type OpcionesEntradaSimulado } from '../../mocks/servicioEntradaSimulado';
import { crearServicioOrdenSimulado } from '../../mocks/servicioOrdenSimulado';
import { almacenArmadoDePrueba } from '../llave/utilesPrueba';
import { montarMesa } from '../orden/utilesPrueba';
import { marcaDeMesa } from './espejo';
import { PantallaEntrada } from './PantallaEntrada';
import { useEntrada } from './useEntrada';

type Sim = ReturnType<typeof crearServicioEntradaSimulado>;

/** De segundo en segundo, cada uno en su `act`: en uno largo React no repinta entre temporizadores y una espera que volviera a empezar no se vería. */
const avanzar = async (ms: number) => {
  let resto = ms;
  do {
    const paso = Math.min(resto, 1_000);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(paso);
    });
    resto -= paso;
  } while (resto > 0);
};
const asentar = () => avanzar(0);
/** jsdom programa un cuadro suyo de 16 ms al soltar el foco: se deja pasar antes de contar temporizadores. */
const soloLosNuestros = () => avanzar(20);

let enLinea = true;
let oculta = false;
const redDe = (hay: boolean) =>
  act(async () => {
    enLinea = hay;
    window.dispatchEvent(new Event(hay ? 'online' : 'offline'));
  });
const vuelveLaRed = () => act(async () => void window.dispatchEvent(new Event('online')));
const pestana = (tapada: boolean) =>
  act(async () => {
    oculta = tapada;
    document.dispatchEvent(new Event('visibilitychange'));
  });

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

const de = (sim: Sim, metodo: 'ver' | 'entrar' | 'unirse' | 'estado') => sim.llamadas.filter((l) => l.metodo === metodo);
const veces = (sim: Sim, metodo: 'ver' | 'entrar' | 'unirse' | 'estado') => de(sim, metodo).length;
/** Nada de lo que sale solo sienta a alguien: ni `unirse` (llave, cifras, `cambiarme`) ni más de lo que lleva el código. */
function nuncaSeUne(sim: Sim) {
  expect(veces(sim, 'unirse')).toBe(0);
  for (const l of de(sim, 'entrar')) expect(l.argumentos).toEqual([CODIGO_SEMILLA]);
}

const titulo = (nombre: string | RegExp) => screen.getByRole('heading', { name: nombre });
const sinTitulo = (nombre: string | RegExp) => expect(screen.queryByRole('heading', { name: nombre })).not.toBeInTheDocument();
const bienvenida = () => titulo('Estás en la mesa 7');
const esqueleto = () => screen.queryByText('Buscando tu mesa…');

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

/** La pantalla de quien escanea, como en `/m/<codigo>`. `fallos` es lo que se le niega una vez a `ver`, en orden. */
async function montar(opciones: OpcionesEntradaSimulado & { primero?: ReturnType<typeof errorSimulado>; envolver?: (e: ReactElement) => ReactElement; codigo?: string } = {}) {
  const { primero, envolver = (e) => e, codigo = CODIGO_SEMILLA, ...resto } = opciones;
  const sim = crearServicioEntradaSimulado(resto);
  if (primero) sim.fallarUnaVez('ver', primero);
  const elemento = (c: string) => envolver(<PantallaEntrada codigo={c} servicio={sim.servicio} />);
  const vista = render(elemento(codigo));
  await asentar();
  return { sim, vista, otraMesa: (c: string) => act(async () => vista.rerender(elemento(c))) };
}

describe('AC-01.1: la entrada que no llegó se vuelve a pedir sola', () => {
  // @ac AC-01.1
  it('falla la red un momento y no llega `online`: a los 8 s se ve la mesa otra vez y entra, sin tocar nada', async () => {
    const { sim } = await montar({ primero: sinRed() });
    titulo('Sin conexión');
    await avanzar(7_999);
    expect(veces(sim, 'ver')).toBe(1);
    await avanzar(1);
    expect(veces(sim, 'ver')).toBe(2);
    bienvenida();
    expect(veces(sim, 'entrar')).toBe(1);
    nuncaSeUne(sim);
  });

  // @ac AC-01.1
  it.each([
    ['sin conexión', sinRed(), 'Sin conexión'],
    ['un 408', errorSimulado(408, 'TIEMPO_AGOTADO'), 'Sin conexión'],
    ['un 429', errorSimulado(429, 'DEMASIADAS_PETICIONES'), 'Vamos un poco rápido'],
    ['un 500', servidor(500), 'Algo salió mal'],
    ['un 502', errorSimulado(502, 'ERROR_DESCONOCIDO'), 'Algo salió mal'],
    ['un 503', servidor(503), 'Algo salió mal'],
    ['un 200 cortado a medias o de un portal de wifi', errorSimulado(200, 'RESPUESTA_INVALIDA'), 'Algo salió mal'],
  ])('también con %s, al ver la mesa o al reanudar', async (_nombre, error, pantalla) => {
    const porVer = await montar({ primero: error });
    titulo(pantalla);
    await avanzar(8_000);
    bienvenida();
    expect(veces(porVer.sim, 'ver')).toBe(2);
    nuncaSeUne(porVer.sim);
    porVer.vista.unmount();

    const sim = crearServicioEntradaSimulado();
    sim.fallarUnaVez('entrar', error);
    render(<PantallaEntrada codigo={CODIGO_SEMILLA} servicio={sim.servicio} />);
    await asentar();
    titulo(pantalla);
    await avanzar(8_000);
    bienvenida();
    expect(veces(sim, 'ver')).toBe(2);
    expect(veces(sim, 'entrar')).toBe(2);
    nuncaSeUne(sim);
  });

  // @ac AC-01.1
  // @ac AC-42.1
  it('quien todavía no es comensal sólo ve la mesa: ni reanuda ni se une', async () => {
    const { sim } = await montar({ primero: sinRed(), modo: 'llave' });
    await avanzar(8_000);
    sinTitulo('Sin conexión');
    expect(veces(sim, 'ver')).toBe(2);
    expect(veces(sim, 'entrar')).toBe(0);
    nuncaSeUne(sim);
  });

  // @ac AC-01.1
  it('en la variante cómoda tampoco: con la mesa abierta a unirse sin llave, lo que sale solo no sienta a nadie', async () => {
    const { sim } = await montar({ primero: sinRed(), modo: 'llave', variante: 'comoda' });
    sim.abrirVentanaComoda(true);
    await avanzar(8_000);
    expect(veces(sim, 'ver')).toBe(2);
    expect(veces(sim, 'entrar')).toBe(0);
    nuncaSeUne(sim);
  });

  // @ac AC-01.1
  it.each([
    ['mesa que no existe', errorSimulado(404, 'MESA_NO_ENCONTRADA'), 'No encontramos esta mesa'],
    ['otro 404', errorSimulado(404, 'RUTA_NO_ENCONTRADA'), 'Este menú ya no está disponible'],
    ['mesa cerrada', errorSimulado(410, 'SESION_CERRADA'), 'La mesa se cerró'],
    ['ya no está en la mesa', errorSimulado(403, 'FUERA_DE_LA_MESA'), 'Ya no estás en la mesa'],
    ['mesa llena', errorSimulado(409, 'SESION_LLENA'), 'Esta mesa ya está completa'],
    ['mesa cerrando su cuenta', errorSimulado(409, 'MESA_CERRANDO_CUENTA'), 'Esta mesa está cerrando su cuenta'],
    ['ya está en otra mesa', errorSimulado(409, 'YA_EN_OTRA_MESA'), /Ya estás en otra mesa/],
    ['pide llave', errorSimulado(409, 'LLAVE_NECESARIA'), 'Pide tu entrada a la mesa'],
    ['un 403 de otro origen', errorSimulado(403, 'ORIGEN_NO_PERMITIDO'), 'Algo salió mal'],
    ['un 422', errorSimulado(422, 'PAYLOAD_INVALIDO'), 'Algo salió mal'],
  ])('%s es definitivo: su pantalla y no se vuelve a preguntar', async (_nombre, error, pantalla) => {
    const { sim } = await montar({ errores: { ver: error } });
    titulo(pantalla);
    await avanzar(300_000);
    await vuelveLaRed();
    await pestana(true);
    await pestana(false);
    await avanzar(300_000);
    expect(veces(sim, 'ver')).toBe(1);
    nuncaSeUne(sim);
  });

  // @ac AC-01.1
  it.each([
    ['mesa que no existe', errorSimulado(404, 'MESA_NO_ENCONTRADA'), 'No encontramos esta mesa'],
    ['mesa cerrada', errorSimulado(410, 'SESION_CERRADA'), 'La mesa se cerró'],
    ['ya está en otra mesa', errorSimulado(409, 'YA_EN_OTRA_MESA'), /Ya estás en otra mesa/],
  ])('si un reintento recibe «%s», se enseña y se deja de preguntar', async (_nombre, error, pantalla) => {
    const { sim } = await montar({ errores: { ver: error }, primero: sinRed() });
    titulo('Sin conexión');
    await avanzar(8_000);
    titulo(pantalla);
    sinTitulo('Sin conexión');
    await avanzar(300_000);
    await vuelveLaRed();
    expect(veces(sim, 'ver')).toBe(2);
    nuncaSeUne(sim);
  });

  // @ac AC-01.1
  it('los fallos seguidos se espacian (8, 16, 32 y 60 s) y en 5 minutos salen 8 lecturas, ni una más', async () => {
    // Como lo manda el servidor: con `Retry-After: 2`, que no puede volverse «cada 2 s» ni empezar la espera de cero.
    const { sim } = await montar({ errores: { ver: servidor(503, 2) } });
    let llevo = 0;
    for (const [en, lecturas] of [[8_000, 2], [24_000, 3], [56_000, 4], [116_000, 5], [176_000, 6], [236_000, 7], [296_000, 8]] as const) {
      await avanzar(en - llevo - 1);
      expect(veces(sim, 'ver')).toBe(lecturas - 1);
      await avanzar(1);
      expect(veces(sim, 'ver')).toBe(lecturas);
      llevo = en;
    }
    await avanzar(300_000 - llevo);
    expect(veces(sim, 'ver')).toBe(8);
    nuncaSeUne(sim);
  });

  // @ac AC-01.1
  it('no se adelanta al `Retry-After`, ni con `online` ni volviendo a la pestaña', async () => {
    const { sim } = await montar({ primero: errorSimulado(429, 'DEMASIADAS_PETICIONES', 'Espera.', 30) });
    await avanzar(10_000);
    await vuelveLaRed();
    await pestana(true);
    await pestana(false);
    await avanzar(22_999); // 30 s × 1.1 de azar
    expect(veces(sim, 'ver')).toBe(1);
    await avanzar(1);
    expect(veces(sim, 'ver')).toBe(2);
    bienvenida();
  });

  // @ac AC-01.1
  it('si lo que falló fue la red, `online` y volver a la pestaña no esperan el retroceso; si fue el servidor, sí', async () => {
    for (const volver of [vuelveLaRed, async () => (await pestana(true), pestana(false))]) {
      const red = await montar({ errores: { ver: sinRed() } });
      await avanzar(8_000 + 16_000 + 2_000); // lo siguiente sería 30 s después
      expect(veces(red.sim, 'ver')).toBe(3);
      await volver();
      expect(veces(red.sim, 'ver')).toBe(4);
      red.vista.unmount();
    }
    const serv = await montar({ errores: { ver: servidor(503) } });
    await avanzar(8_000 + 2_000); // falló el primer reintento: lo siguiente, 16 s después de él
    await vuelveLaRed();
    await pestana(true);
    await pestana(false);
    await avanzar(13_999);
    expect(veces(serv.sim, 'ver')).toBe(2);
    await avanzar(1);
    expect(veces(serv.sim, 'ver')).toBe(3);
  });
});

describe('AC-01.1: el reintento es callado', () => {
  // @ac AC-01.1
  it('ni esqueleto, ni foco movido, ni el aviso otra vez, aunque el motivo cambie', async () => {
    const { sim } = await montar({ errores: { ver: servidor(503) }, primero: sinRed() });
    const h = titulo('Sin conexión');
    expect(h).toHaveFocus();
    const boton = screen.getByRole('button', { name: 'Reintentar' });
    act(() => boton.focus());
    const cambios = vigilarPantalla();
    const soltar = sim.retener('ver');
    await avanzar(8_000);
    expect(veces(sim, 'ver')).toBe(2);
    expect(esqueleto()).toBeNull();
    await act(async () => soltar());
    await avanzar(120_000);
    expect(veces(sim, 'ver')).toBeGreaterThan(3);
    expect(cambios()).toEqual([]);
    expect(titulo('Sin conexión')).toBe(h);
    expect(boton).toHaveFocus();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  // @ac AC-01.1
  it('el botón conserva su cuenta atrás: un 429 repetido no la empieza de nuevo', async () => {
    const { sim } = await montar({ errores: { ver: errorSimulado(429, 'DEMASIADAS_PETICIONES', 'Espera.', 3) } });
    screen.getByRole('button', { name: 'Reintentar (3 s)' });
    await avanzar(3_000);
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeEnabled();
    await avanzar(5_000);
    expect(veces(sim, 'ver')).toBe(2);
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeEnabled();
  });

  // @ac AC-01.1
  it('«Reintentar» sigue enseñando la carga y, con un intento en camino, no lanza otro', async () => {
    const { sim } = await montar({ errores: { ver: sinRed() } });
    const soltar = sim.retener('ver');
    await avanzar(8_000);
    expect(veces(sim, 'ver')).toBe(2);
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await asentar();
    expect(esqueleto()).toBeInTheDocument();
    expect(veces(sim, 'ver')).toBe(2);
    await act(async () => soltar());
    await asentar();
    expect(titulo('Sin conexión')).toHaveFocus();
    // Y la espera empieza de nuevo, con un solo temporizador.
    await avanzar(8_000);
    expect(veces(sim, 'ver')).toBe(3);
  });
});

describe('AC-01.1: cuándo no sale nada', () => {
  // @ac AC-01.1
  it('oculta no pide; al volver a la pestaña, enseguida', async () => {
    const { sim } = await montar({ primero: sinRed() });
    await pestana(true);
    await avanzar(300_000);
    expect(veces(sim, 'ver')).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    await pestana(false);
    expect(veces(sim, 'ver')).toBe(2);
    bienvenida();
  });

  // @ac AC-01.1
  it('sin red no sale nada; con `online`, al instante', async () => {
    const { sim } = await montar({ primero: sinRed() });
    await redDe(false);
    await avanzar(120_000);
    await pestana(true);
    await pestana(false);
    expect(veces(sim, 'ver')).toBe(1);
    await redDe(true);
    await avanzar(1_000);
    expect(veces(sim, 'ver')).toBe(2);
    bienvenida();
  });

  // @ac AC-01.1
  it('desmontada no queda temporizador ni oyente, y lo que estaba en camino ya no escribe nada', async () => {
    const espera = await montar({ errores: { ver: sinRed() } });
    await avanzar(3_000);
    espera.vista.unmount();
    await soloLosNuestros();
    expect(vi.getTimerCount()).toBe(0);
    await vuelveLaRed();
    await avanzar(120_000);
    expect(veces(espera.sim, 'ver')).toBe(1);

    const lectura = await montar({ primero: sinRed() });
    const soltar = lectura.sim.retener('ver');
    await avanzar(8_000);
    expect(veces(lectura.sim, 'ver')).toBe(2);
    lectura.vista.unmount();
    await soloLosNuestros();
    await act(async () => soltar());
    await asentar();
    expect(window.localStorage.getItem('carta:invitado:v1')).toBeNull();
    expect(veces(lectura.sim, 'ver')).toBe(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('AC-01.1: lo que llega tarde no pisa lo de ahora', () => {
  // @ac AC-01.1
  it('con la pestaña oculta: la respuesta no pinta nada; al volver se pregunta otra vez', async () => {
    const { sim } = await montar({ primero: sinRed() });
    const soltar = sim.retener('ver');
    await avanzar(8_000);
    await pestana(true);
    const cambios = vigilarPantalla();
    await act(async () => soltar());
    await asentar();
    expect(cambios()).toEqual([]);
    titulo('Sin conexión');
    await pestana(false);
    bienvenida();
    nuncaSeUne(sim);
  });

  // @ac AC-01.1
  it('tras cambiar de mesa: la del intento de antes no vuelve', async () => {
    const m = await montar({ primero: sinRed() });
    const soltar = m.sim.retener('ver');
    await avanzar(8_000);
    expect(veces(m.sim, 'ver')).toBe(2);
    await m.otraMesa('OtraMesaQueNoEsEstaXX');
    await act(async () => soltar());
    await asentar();
    titulo('No encontramos esta mesa');
    sinTitulo('Estás en la mesa 7');
    expect(window.localStorage.getItem('carta:invitado:v1')).toBeNull();
    expect(veces(m.sim, 'entrar')).toBe(0);
    nuncaSeUne(m.sim);
  });

  // @ac AC-01.1
  it.each([
    ['contesta bien', 'bien'],
    ['falla', 'mal'],
  ])('tras cambiar de mesa, si la de antes %s después que la de ahora, manda la de ahora', async (_nombre, como) => {
    const sim = crearServicioEntradaSimulado();
    const DE_ANTES = 'LaMesaDeAntesXXXXXXXXX';
    let soltar!: () => void;
    // Sorda a la señal: la respuesta ya venía de camino.
    const servicio: Sim['servicio'] = {
      ...sim.servicio,
      ver: async (codigo, signal) => {
        if (codigo !== DE_ANTES) return sim.servicio.ver(codigo, signal);
        await new Promise<void>((r) => (soltar = r));
        if (como === 'mal') throw errorSimulado(410, 'SESION_CERRADA');
        return { mesa_numero: 3, restaurante: { nombre: 'Otro', slug: 'otro' }, abierto: true, variante: 'segura', soy_comensal: false };
      },
    };
    const { result, rerender } = renderHook((codigo: string) => useEntrada(codigo, servicio), { initialProps: DE_ANTES });
    await asentar();
    rerender(CODIGO_SEMILLA);
    await asentar();
    expect(result.current.vista.fase).toBe('lista');
    await act(async () => soltar());
    await asentar();
    expect(result.current.vista.fase).toBe('lista');
  });

  // @ac AC-01.1
  it('tras tocar «Reintentar»: la carga es la suya y la respuesta del intento de antes entra una sola vez', async () => {
    const { sim } = await montar({ primero: sinRed() });
    const soltar = sim.retener('ver');
    await avanzar(8_000);
    expect(veces(sim, 'ver')).toBe(2);
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await asentar();
    await act(async () => soltar());
    await asentar();
    bienvenida();
    expect(veces(sim, 'ver')).toBe(2);
    expect(veces(sim, 'entrar')).toBe(1);
    expect(sim.miembros()).toHaveLength(1);
  });

  // @ac AC-42.1
  it('tras llegar sola a «sólo mirando» y unirse, no sale nada más ni se vuelve atrás', async () => {
    const sim = crearServicioEntradaSimulado({ modo: 'llave' });
    sim.darLlave({ cifras: '123456', secreto: 'secreto-de-prueba-de-la-llave', cupo: 2 });
    sim.fallarUnaVez('ver', sinRed());
    const { result } = renderHook(() => useEntrada(CODIGO_SEMILLA, sim.servicio));
    await asentar();
    await avanzar(8_000);
    expect(result.current.vista.fase).toBe('viendo');
    await act(async () => void (await result.current.unirse({ cifras: '123456' }, { orden: [], minutosMenu: 0 })));
    expect(result.current.vista.fase).toBe('lista');
    await avanzar(120_000);
    await vuelveLaRed();
    expect(result.current.vista.fase).toBe('lista');
    expect(veces(sim, 'ver')).toBe(2);
    expect(veces(sim, 'entrar')).toBe(0);
    expect(veces(sim, 'unirse')).toBe(1); // la que hizo la persona
  });
});

describe('AC-01.1: un solo reintento', () => {
  // @ac AC-01.1
  it('StrictMode no lo duplica', async () => {
    const { sim } = await montar({ errores: { ver: sinRed() }, envolver: (e) => <StrictMode>{e}</StrictMode> });
    expect(veces(sim, 'ver')).toBe(1);
    await avanzar(8_000);
    expect(veces(sim, 'ver')).toBe(2);
    await avanzar(16_000);
    expect(veces(sim, 'ver')).toBe(3);
  });

  // @ac AC-01.1
  it('dos pantallas de la misma mesa comparten el intento en camino', async () => {
    const sim = crearServicioEntradaSimulado();
    sim.fallarUnaVez('ver', sinRed());
    render(
      <>
        <PantallaEntrada codigo={CODIGO_SEMILLA} servicio={sim.servicio} />
        <PantallaEntrada codigo={CODIGO_SEMILLA} servicio={sim.servicio} />
      </>,
    );
    await asentar();
    expect(veces(sim, 'ver')).toBe(1);
    const soltar = sim.retener('ver');
    await avanzar(8_000);
    expect(veces(sim, 'ver')).toBe(2);
    await act(async () => soltar());
    await asentar();
    expect(screen.getAllByRole('heading', { name: 'Estás en la mesa 7' })).toHaveLength(2);
    expect(veces(sim, 'ver')).toBe(2);
    expect(veces(sim, 'entrar')).toBe(1);
  });
});

/** La app de la mesa. Con `conCopia`, el teléfono ya escaneó esa mesa: sin respuesta, se ve la copia del menú. */
async function montarApp({ conCopia = false, preparar, ...entrada }: OpcionesEntradaSimulado & { conCopia?: boolean; preparar?: (s: Sim) => void } = {}) {
  const { almacen } = almacenArmadoDePrueba();
  if (conCopia) almacen.marcarVisto('la-ceiba', marcaDeMesa(CODIGO_SEMILLA));
  const m = await montarMesa(`/m/${CODIGO_SEMILLA}`, { esperarMesa: false, almacenArmado: almacen, entrada: { modo: 'llave', ...entrada }, preparar: ({ entrada: s }) => preparar?.(s) });
  await asentar();
  return { sim: m.entrada, vista: m.vista };
}
const copiaALaVista = () => screen.getByRole('heading', { name: 'La Ceiba', level: 1 });

describe('AC-42.1: con copia y sin copia, el mismo reintento', () => {
  // @ac AC-42.1
  it.each([
    ['503', servidor(503, 2)],
    ['sin red', sinRed()],
    ['429 con `Retry-After`', errorSimulado(429, 'DEMASIADAS_PETICIONES', 'Espera.', 30)],
  ])('en 5 minutos con %s salen las mismas peticiones, ni una de más', async (_nombre, error) => {
    const sin = await montarApp({ errores: { ver: error } });
    await avanzar(300_000);
    const cuantas = veces(sin.sim, 'ver');
    expect(cuantas).toBeGreaterThan(3);
    sin.vista.unmount();

    const con = await montarApp({ errores: { ver: error }, conCopia: true });
    copiaALaVista();
    await avanzar(300_000);
    expect(veces(con.sim, 'ver')).toBe(cuantas);
    nuncaSeUne(con.sim);
  });

  // @ac AC-42.1
  it('con la copia a la vista, también lo genérico que no es pasajero se sigue preguntando (su aviso dice «Seguimos intentando»)', async () => {
    const otroOrigen = errorSimulado(403, 'ORIGEN_NO_PERMITIDO');
    const { sim } = await montarApp({ errores: { ver: otroOrigen }, conCopia: true });
    copiaALaVista();
    await avanzar(8_000);
    expect(veces(sim, 'ver')).toBe(2);
    await avanzar(16_000);
    expect(veces(sim, 'ver')).toBe(3);
    nuncaSeUne(sim);
  });

  // @ac AC-42.1
  it('con la copia, si tras lo genérico falla la red, se sigue preguntando hasta que la mesa conteste', async () => {
    const { sim } = await montarApp({
      conCopia: true,
      preparar: (s) => {
        s.fallarUnaVez('ver', errorSimulado(403, 'ORIGEN_NO_PERMITIDO'));
        s.fallarUnaVez('ver', sinRed());
      },
    });
    copiaALaVista();
    await avanzar(8_000);
    screen.getByText(/Perdimos la conexión un momento/);
    await avanzar(16_000);
    expect(veces(sim, 'ver')).toBe(3);
    expect(screen.queryByText(/Perdimos la conexión/)).not.toBeInTheDocument();
  });

  // @ac AC-42.1
  it('olvidada la copia (la mesa se cerró), lo genérico al abrirla de nuevo ya no se repite solo', async () => {
    const { sim } = await montarApp({
      conCopia: true,
      preparar: (s) => {
        s.fallarUnaVez('ver', sinRed());
        s.fallarUnaVez('ver', errorSimulado(410, 'SESION_CERRADA'));
        s.fallarUnaVez('ver', errorSimulado(403, 'ORIGEN_NO_PERMITIDO'));
      },
    });
    await avanzar(8_000);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir la mesa de nuevo' }));
    await asentar();
    titulo('Algo salió mal');
    await avanzar(300_000);
    expect(veces(sim, 'ver')).toBe(3);
  });

  // @ac AC-42.1
  it('el aviso de la copia dice lo último que falló: la red y después nuestro servidor', async () => {
    const { sim } = await montarApp({ errores: { ver: servidor(503) }, conCopia: true, preparar: (s) => s.fallarUnaVez('ver', sinRed()) });
    screen.getByText(/Perdimos la conexión un momento/);
    await avanzar(8_000);
    expect(veces(sim, 'ver')).toBe(2);
    screen.getByText(/Estamos teniendo un problema de nuestro lado/);
    expect(screen.queryByText(/Perdimos la conexión/)).not.toBeInTheDocument();
  });

  // @ac AC-42.1
  it('una respuesta que llega con la pestaña oculta no quita la copia: se pregunta otra vez al volver', async () => {
    const { sim } = await montarApp({ errores: { ver: errorSimulado(410, 'SESION_CERRADA') }, conCopia: true, preparar: (s) => s.fallarUnaVez('ver', sinRed()) });
    const soltar = sim.retener('ver');
    await avanzar(8_000);
    expect(veces(sim, 'ver')).toBe(2);
    await pestana(true);
    await act(async () => soltar());
    await asentar();
    copiaALaVista();
    await pestana(false);
    titulo('La mesa se cerró');
    expect(veces(sim, 'ver')).toBe(3);
  });

  // @ac AC-42.1
  it('y lo definitivo que llega a media copia la quita y se deja de preguntar', async () => {
    const { sim } = await montarApp({ errores: { ver: errorSimulado(410, 'SESION_CERRADA') }, conCopia: true, preparar: (s) => s.fallarUnaVez('ver', sinRed()) });
    copiaALaVista();
    await avanzar(8_000);
    titulo('La mesa se cerró');
    await avanzar(300_000);
    expect(veces(sim, 'ver')).toBe(2);
  });
});

describe('AC-01.1: `/m/mesa`, que vuelve con el pase', () => {
  /** Un teléfono que ya es comensal y abre `/m/mesa` sin una entrada recién hecha: la mesa se lee con el pase. */
  async function conPase(errores: OpcionesEntradaSimulado['errores'], primero?: ReturnType<typeof errorSimulado>) {
    const sim = crearServicioEntradaSimulado({ errores, linea: { modo: 'normal' } });
    await sim.servicio.entrar(CODIGO_SEMILLA);
    sim.llamadas.length = 0;
    if (primero) sim.fallarUnaVez('estado', primero);
    await montarMesa('/m/mesa', { esperarMesa: false, pase: { restaurante: { nombre: 'La Ceiba', slug: 'la-ceiba' } }, sims: { entrada: sim, orden: crearServicioOrdenSimulado() } });
    await asentar();
    return { sim };
  }

  // @ac AC-01.1
  it('un fallo pasajero se vuelve a pedir solo y entra', async () => {
    const { sim } = await conPase(undefined, sinRed());
    titulo('Sin conexión');
    await avanzar(8_000);
    sinTitulo('Sin conexión');
    bienvenida();
    expect(veces(sim, 'entrar')).toBe(0);
    expect(veces(sim, 'ver')).toBe(0);
    nuncaSeUne(sim);
  });

  // @ac AC-01.1
  it('un pase vencido es definitivo: «Tu lugar en la mesa venció» y no se insiste', async () => {
    const { sim } = await conPase({ estado: errorSimulado(401, 'TOKEN_EXPIRADO') });
    titulo('Tu lugar en la mesa venció');
    await avanzar(300_000);
    expect(veces(sim, 'estado')).toBe(1);
  });

  // @ac AC-01.1
  it('un pase que se pierde con la mesa ya a la vista tampoco se repite solo', async () => {
    const { sim } = await conPase(undefined);
    sim.expirarToken();
    await act(async () => void sim.lineas.cortar('rechazar'));
    await avanzar(1_000);
    titulo('Tu lugar en la mesa venció');
    const antes = [veces(sim, 'estado'), veces(sim, 'entrar')];
    await avanzar(300_000);
    await vuelveLaRed();
    await asentar();
    expect([veces(sim, 'estado'), veces(sim, 'entrar')]).toEqual(antes);
  });
});

describe('AC-01.1: la reentrada tras un 401 que acaba en un fallo pasajero', () => {
  // @ac AC-01.1
  it('se vuelve a pedir sola y, si el 401 sigue, no hace bucle: avisa de las cookies y no entra más', async () => {
    const sim = crearServicioEntradaSimulado({ errores: { estado: errorSimulado(401, 'TOKEN_INVALIDO') } });
    render(<PantallaEntrada codigo={CODIGO_SEMILLA} servicio={sim.servicio} />);
    await asentar();
    bienvenida();
    sim.fallarUnaVez('ver', sinRed()); // la reentrada no llega
    await avanzar(3_100);
    titulo('Sin conexión');
    expect(veces(sim, 'ver')).toBe(2);
    await avanzar(8_000); // el reintento la trae; su primera lectura da otra vez 401
    await avanzar(5_000);
    titulo('No pudimos guardar tu lugar');
    const entradas = veces(sim, 'entrar');
    await avanzar(300_000);
    await vuelveLaRed();
    expect(veces(sim, 'entrar')).toBe(entradas);
    expect(veces(sim, 'ver')).toBe(3);
    nuncaSeUne(sim);
  });

  // @ac AC-01.1
  it('y con `online` 35 ms antes del fallo de la reentrada, se pide ya (T-4.123)', async () => {
    const sim = crearServicioEntradaSimulado({ errores: { estado: errorSimulado(401, 'TOKEN_INVALIDO') } });
    let n = 0;
    let fallar!: (error: unknown) => void;
    const servicio: Sim['servicio'] = {
      ...sim.servicio,
      ver: async (codigo, signal) => {
        if ((n += 1) === 2) await new Promise<void>((_bien, mal) => (fallar = mal));
        return sim.servicio.ver(codigo, signal);
      },
    };
    render(<PantallaEntrada codigo={CODIGO_SEMILLA} servicio={servicio} />);
    await asentar();
    await avanzar(3_100); // el estado da 401: la reentrada queda en camino
    expect(n).toBe(2);
    await redDe(false);
    await redDe(true);
    await avanzar(35);
    await act(async () => fallar(sinRed()));
    await asentar();
    expect(n).toBe(3);
    nuncaSeUne(sim);
  });
});

/**
 * La mesa de siempre con **un** `ver` que se cuelga (el `cual`-ésimo): como `fetch`, sólo lo suelta su señal, hasta que se
 * le contesta (`soltar`) o falla (`fallar`). `sordo`: la respuesta ya venía de camino y llega aunque la señal se cancele.
 */
function trabada({ cual = 2, sordo = false, primero = sinRed() } = {}) {
  const sim = crearServicioEntradaSimulado();
  sim.fallarUnaVez('ver', primero);
  const senales: AbortSignal[] = [];
  let soltar!: () => void;
  let fallar!: (error: unknown) => void;
  const servicio: Sim['servicio'] = {
    ...sim.servicio,
    ver: async (codigo, signal) => {
      senales.push(signal!);
      if (senales.length !== cual) return sim.servicio.ver(codigo, signal);
      await new Promise<void>((bien, mal) => {
        soltar = bien;
        fallar = mal;
        if (!sordo) signal!.addEventListener('abort', () => mal(new DOMException('cancelado', 'AbortError')));
      });
      return sim.servicio.ver(codigo);
    },
  };
  return { sim, servicio, senales, canceladas: () => senales.map((s) => s.aborted), soltar: () => act(async () => soltar()), fallar: () => act(async () => fallar(sinRed())) };
}

/** Falla la primera, el reintento de los 8 s se cuelga y pasan 2 s más. */
async function conElReintentoTrabado(opciones: Parameters<typeof trabada>[0] = {}, pantallas = 1) {
  const t = trabada(opciones);
  const vista = render(
    <>
      {Array.from({ length: pantallas }, (_, i) => (
        <PantallaEntrada key={i} codigo={CODIGO_SEMILLA} servicio={t.servicio} />
      ))}
    </>,
  );
  await asentar();
  await avanzar(10_000);
  expect(t.senales).toHaveLength(2);
  return { ...t, vista };
}

const seCortaYVuelve = async () => {
  await redDe(false);
  await redDe(true);
};
const seTapaYVuelve = async () => {
  await pestana(true);
  await pestana(false);
};

describe('AC-01.1: con un intento en camino', () => {
  // @ac AC-01.1
  it('que vuelva la red no lo cancela ni pide otro: su respuesta entra', async () => {
    const t = await conElReintentoTrabado();
    for (let i = 0; i < 20; i += 1) await seCortaYVuelve();
    await avanzar(5_000);
    expect(t.canceladas()).toEqual([false, false]);
    await t.soltar();
    await asentar();
    bienvenida();
    expect(veces(t.sim, 'entrar')).toBe(1);
    nuncaSeUne(t.sim);
  });

  // @ac AC-01.1
  it('y si después falla por la red, se pide ya', async () => {
    const t = await conElReintentoTrabado();
    await seCortaYVuelve();
    await t.fallar();
    await asentar();
    expect(t.senales).toHaveLength(3);
    bienvenida();
    nuncaSeUne(t.sim);
  });

  // @ac AC-01.1
  it('al ocultar la página se cancela, y al volver sale otro: nunca dos vivos', async () => {
    const t = await conElReintentoTrabado();
    await seTapaYVuelve();
    await asentar();
    expect(t.canceladas()).toEqual([false, true, false]);
    bienvenida();
    expect(veces(t.sim, 'entrar')).toBe(1);
    nuncaSeUne(t.sim);
    await avanzar(300_000);
    expect(t.senales).toHaveLength(3);
  });

  // @ac AC-01.1
  it('la respuesta que ya venía y llega con la pestaña oculta no reanuda nada', async () => {
    const t = await conElReintentoTrabado({ sordo: true });
    await pestana(true);
    await t.soltar();
    await asentar();
    expect(t.sim.llamadas.filter((l) => l.metodo === 'ver')).toHaveLength(2); // contestó, y `soy_comensal` es cierto
    expect(veces(t.sim, 'entrar')).toBe(0);
    await pestana(false);
    bienvenida();
    expect(veces(t.sim, 'entrar')).toBe(1);
  });

  // @ac AC-01.1
  it('«Reintentar» se engancha al que va en camino y nadie se lo cancela', async () => {
    const t = await conElReintentoTrabado({ sordo: true });
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await asentar();
    expect(t.canceladas()).toEqual([false, false]);
    await t.soltar();
    await asentar();
    bienvenida();
    expect(veces(t.sim, 'entrar')).toBe(1);
  });

  // @ac AC-01.1
  it.each([
    ['vuelve la red', seCortaYVuelve, [false, false]],
    ['vuelve a la pestaña', seTapaYVuelve, [false, true, false]],
  ])('dos pantallas de la misma mesa, y %s: nunca hay dos intentos vivos', async (_nombre, volver, canceladas) => {
    const t = await conElReintentoTrabado({}, 2);
    await volver();
    await asentar();
    expect(t.canceladas()).toEqual(canceladas);
    if (t.senales.length === 2) await t.soltar();
    await asentar();
    expect(screen.getAllByRole('heading', { name: 'Estás en la mesa 7' })).toHaveLength(2);
    expect(veces(t.sim, 'entrar')).toBe(1);
  });

  // @ac AC-01.1
  it('si se va una de las dos pantallas, la otra no pierde el suyo', async () => {
    const t = trabada();
    const una = render(<PantallaEntrada codigo={CODIGO_SEMILLA} servicio={t.servicio} />);
    render(<PantallaEntrada codigo={CODIGO_SEMILLA} servicio={t.servicio} />);
    await asentar();
    await avanzar(10_000);
    una.unmount();
    await asentar();
    expect(t.canceladas()).toEqual([false, false]);
    await t.soltar();
    await asentar();
    bienvenida();
  });
});

/**
 * Quien escanea (`modo: 'llave'`, sólo ve el menú) o quien ya estaba (reanuda). Las peticiones `metodo` de `cuales` se
 * quedan en camino hasta que la prueba las hace fallar.
 */
async function conUnaEnCamino(metodo: 'ver' | 'entrar', { cuales = [1], comensal = metodo === 'entrar' } = {}) {
  const sim = crearServicioEntradaSimulado(comensal ? {} : { modo: 'llave' });
  let n = 0;
  let fallar!: (error: unknown) => void;
  const original = sim.servicio[metodo];
  const servicio: Sim['servicio'] = {
    ...sim.servicio,
    [metodo]: async (codigo: string, signal?: AbortSignal) => {
      n += 1;
      if (cuales.includes(n)) await new Promise<void>((_bien, mal) => (fallar = mal));
      return original(codigo, signal);
    },
  };
  render(<PantallaEntrada codigo={CODIGO_SEMILLA} servicio={servicio} />);
  await asentar();
  return { sim, pedidas: () => n, fallar: (error = sinRed()) => act(async () => fallar(error)) };
}
/** Quien sólo mira no tiene pantalla aquí (la app pinta el menú): se fue la de «Sin conexión». */
const enLaMesa = (comensal: boolean) => (comensal ? bienvenida() : sinTitulo('Sin conexión'));

describe('AC-01.1: la red vuelve justo antes de que falle lo que iba en camino (T-4.123)', () => {
  // @ac AC-01.1
  it.each([
    ['la primera entrada de quien escanea (`ver`)', 'ver' as const, false],
    ['la primera entrada de quien ya estaba (`ver`)', 'ver' as const, true],
    ['la reanudación (`entrar`)', 'entrar' as const, true],
  ])('%s: con `online` 35 ms antes del fallo, se pide ya y sin sentar a nadie', async (_nombre, metodo, comensal) => {
    const t = await conUnaEnCamino(metodo, { comensal });
    await redDe(false);
    await redDe(true);
    await avanzar(35);
    await t.fallar();
    await asentar();
    expect(t.pedidas()).toBe(2); // ya, sin esperar los 8 s
    enLaMesa(comensal);
    expect(veces(t.sim, 'unirse')).toBe(0);
    if (!comensal) expect(veces(t.sim, 'entrar')).toBe(0);
  });

  // @ac AC-01.1
  it('también la reanudación de un reintento solo: al cumplirse 1 s desde que salió', async () => {
    const t = await conUnaEnCamino('entrar', { cuales: [1, 2] });
    await t.fallar(); // la primera: la red
    await avanzar(8_000);
    expect(t.pedidas()).toBe(2);
    await redDe(false);
    await redDe(true);
    await avanzar(35);
    await t.fallar();
    await avanzar(1_000);
    expect(t.pedidas()).toBe(3);
    bienvenida();
    nuncaSeUne(t.sim);
  });

  // @ac AC-01.1
  it('un 503 con `online` en camino respeta la espera', async () => {
    const t = await conUnaEnCamino('ver');
    await redDe(false);
    await redDe(true);
    await t.fallar(servidor(503));
    await avanzar(7_999);
    expect(t.pedidas()).toBe(1);
    await avanzar(1);
    expect(t.pedidas()).toBe(2);
    nuncaSeUne(t.sim);
  });

  // @ac AC-01.1
  it('un `online` en la primera espera tras un 503 tampoco la adelanta', async () => {
    const { sim } = await montar({ primero: servidor(503) });
    await avanzar(3_000);
    await seCortaYVuelve();
    await avanzar(4_999);
    expect(veces(sim, 'ver')).toBe(1);
    await avanzar(1);
    expect(veces(sim, 'ver')).toBe(2);
    nuncaSeUne(sim);
  });

  // @ac AC-01.1
  it('tras un 503, si la espera se cumple sin red, se pide en cuanto vuelve', async () => {
    const { sim } = await montar({ primero: servidor(503) });
    await avanzar(1_000);
    await redDe(false);
    await avanzar(10_000);
    expect(veces(sim, 'ver')).toBe(1);
    await redDe(true);
    expect(veces(sim, 'ver')).toBe(2);
  });
});

/** La entrada que no llegó y después contesta a los `tarda` s. Con `mata`, un corte hace fallar lo que esté en camino. */
async function conRedQueParpadea(tarda: number, { mata = false } = {}) {
  const sim = crearServicioEntradaSimulado({ modo: 'llave' });
  const cuenta = { pedidas: 0, vivas: 0, maxVivas: 0, canceladas: 0, llego: null as number | null };
  const inicio = Date.now();
  const servicio: Sim['servicio'] = {
    ...sim.servicio,
    async ver(codigo, signal) {
      if ((cuenta.pedidas += 1) === 1) throw sinRed();
      cuenta.maxVivas = Math.max(cuenta.maxVivas, (cuenta.vivas += 1));
      try {
        await new Promise<void>((bien, mal) => {
          const t = setTimeout(bien, tarda * 1000);
          const soltar = (error: unknown) => {
            clearTimeout(t);
            mal(error);
          };
          signal!.addEventListener('abort', () => {
            cuenta.canceladas += 1;
            soltar(new DOMException('cancelado', 'AbortError'));
          });
          if (mata) window.addEventListener('offline', () => soltar(sinRed()), { once: true });
        });
      } finally {
        cuenta.vivas -= 1;
      }
      cuenta.llego ??= (Date.now() - inicio) / 1000;
      return sim.servicio.ver(codigo);
    },
  };
  render(<PantallaEntrada codigo={CODIGO_SEMILLA} servicio={servicio} />);
  await asentar();
  return {
    sim,
    cuenta,
    /** Un corte de 0.3 s cada `cada` s, hasta que llegue o pase un minuto. */
    async parpadea(cada: number) {
      for (let k = 1; cuenta.llego === null && k * cada <= 60; k += 1) {
        await avanzar(k * cada * 1000 - (Date.now() - inicio));
        if (cuenta.llego !== null) break;
        await redDe(false);
        await avanzar(300);
        await redDe(true);
      }
    },
  };
}

describe('AC-01.1: con la red yendo y viniendo, la mesa aparece igual, callada y sin cancelar nada', () => {
  // Corte cada tantos segundos, lo que tarda la respuesta, para cuándo tiene que estar (s) y con cuántas peticiones.
  // @ac AC-01.1
  it.each([
    [1, 2, 4, 2, false],
    [1, 6, 8, 2, false],
    [2, 4, 7, 2, false],
    [3, 6, 10, 2, false],
    [5, 2, 8, 2, false],
    [5, 2, 8, 2, true],
    [8, 6, 15, 3, true],
  ])('un corte cada %i s y una respuesta de %i s: antes de %i s con %i peticiones como mucho (el corte la mata: %s)', async (cada, tarda, antesDe, comoMucho, mata) => {
    const t = await conRedQueParpadea(tarda, { mata });
    const cambios = vigilarPantalla();
    await t.parpadea(cada);
    const cargas = cambios()
      .flatMap((r) => [...r.addedNodes])
      .filter((n) => n.textContent?.includes('Buscando tu mesa…'));
    expect(cargas).toHaveLength(0);
    expect(t.cuenta.llego).not.toBeNull();
    expect(t.cuenta.llego!).toBeLessThanOrEqual(antesDe);
    expect(t.cuenta.pedidas).toBeLessThanOrEqual(comoMucho);
    expect(t.cuenta.canceladas).toBe(0);
    expect(t.cuenta.maxVivas).toBe(1);
    enLaMesa(false);
    expect(veces(t.sim, 'unirse')).toBe(0);
    expect(veces(t.sim, 'entrar')).toBe(0);
  });
});
