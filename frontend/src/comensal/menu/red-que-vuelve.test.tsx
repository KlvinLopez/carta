// T-4.123: con mala red, el menú se vuelve a pedir a tiempo. El aviso `online` que llega mientras la petición va en camino
// se recuerda; recién vuelta la red, un fallo por la red no espera el retroceso entero; y no se cancela nada en camino.
// Reloj simulado y peticiones contadas. Con `Math.random` en 0.5 el azar no mueve las esperas.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { crearMenuSemilla } from '../../mocks/servicioMenuComensalSimulado';
import { PlatilloVista } from '../platillo/Platillo';
import type { PlatilloDetalle, ServicioPlatillo } from '../platillo/servicioPlatillo';
import { idDe } from '../platillo/utilesPrueba';
import { Menu } from './Menu';
import type { ServicioMenu } from './servicioMenu';
import { almacenEnMemoria, analiticaFalsa } from './utilesPrueba';

const avanzar = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const asentar = () => avanzar(0);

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
  vi.useFakeTimers({ shouldAdvanceTime: false, now: 1_800_000_000_000 });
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

interface Peticion<T> {
  /** Segundos que van desde que empezó la prueba. */
  en: number;
  id: string;
  senal: AbortSignal | undefined;
  contestar: (dato: T) => void;
  fallar: (error: unknown) => void;
  cerrada: boolean;
}

/** Cada petición se queda abierta hasta que la prueba la contesta o la falla. */
function servicioAMano<T>() {
  const inicio = Date.now();
  const peticiones: Peticion<T>[] = [];
  const pedir = (id: string, senal?: AbortSignal) =>
    new Promise<T>((contestar, fallar) => {
      const p: Peticion<T> = {
        en: (Date.now() - inicio) / 1000,
        id,
        senal,
        cerrada: false,
        contestar: (dato) => {
          p.cerrada = true;
          contestar(dato);
        },
        fallar: (error) => {
          p.cerrada = true;
          fallar(error);
        },
      };
      peticiones.push(p);
    });
  /** Falla (por defecto, sin red) la última petición abierta. */
  const fallarLaUltima = (error: unknown = sinRed()) =>
    act(async () => {
      const abierta = peticiones.filter((p) => !p.cerrada).at(-1);
      if (!abierta) throw new Error(`no hay ninguna petición abierta (van ${peticiones.length})`);
      abierta.fallar(error);
    });
  return { peticiones, pedir, fallarLaUltima, horas: () => peticiones.map((p) => p.en) };
}

const elMenu = () => screen.queryByRole('heading', { name: 'La Ceiba', level: 1 });

async function montarMenu() {
  const sim = servicioAMano<ReturnType<typeof crearMenuSemilla>>();
  const servicio: ServicioMenu = { menu: (slug, senal) => sim.pedir(slug, senal) };
  const cola = analiticaFalsa();
  const vista = render(<Menu slug="la-ceiba" mesa={7} servicio={servicio} analitica={cola.analitica} almacen={almacenEnMemoria().almacen} />);
  await asentar();
  return { ...sim, vista, contestar: () => act(async () => sim.peticiones.at(-1)!.contestar(crearMenuSemilla())) };
}

async function montarPlatillo() {
  const sim = servicioAMano<PlatilloDetalle>();
  const servicio: ServicioPlatillo = { platillo: (id, senal) => sim.pedir(id, senal) };
  const cola = analiticaFalsa();
  const elemento = (nombre: string) => <PlatilloVista id={idDe(nombre)} servicio={servicio} enMemoria={null} analitica={cola.analitica} onVolver={() => undefined} />;
  const vista = render(elemento('Mole poblano'));
  await asentar();
  return { ...sim, vista, otroPlatillo: (nombre: string) => act(async () => vista.rerender(elemento(nombre))) };
}

describe('AC-42.1: el aviso de que volvió la red se recuerda (T-4.123)', () => {
  // @ac AC-42.1
  it('en la primera carga: `online` llega 35 ms antes de que falle lo que iba en camino, y se vuelve a pedir ya', async () => {
    const m = await montarMenu();
    await avanzar(1_500);
    await vuelveLaRed();
    await avanzar(35);
    await m.fallarLaUltima();
    await asentar();
    expect(m.horas()).toEqual([0, 1.535]);
    await m.contestar();
    expect(elMenu()).toBeInTheDocument();
  });

  // @ac AC-42.1
  it('en un reintento solo: lo mismo', async () => {
    const m = await montarMenu();
    await m.fallarLaUltima();
    await avanzar(8_000);
    expect(m.horas()).toEqual([0, 8]);
    await avanzar(1_500);
    await vuelveLaRed();
    await avanzar(35);
    await m.fallarLaUltima();
    await asentar();
    expect(m.horas()).toEqual([0, 8, 9.535]);
  });

  // @ac AC-42.1
  it('en el detalle de un platillo, también en la primera carga', async () => {
    const p = await montarPlatillo();
    await avanzar(1_500);
    await vuelveLaRed();
    await p.fallarLaUltima();
    await asentar();
    expect(p.horas()).toEqual([0, 1.5]);
  });

  // @ac AC-42.1
  it('no se cancela nada en camino: con `online` a media espera, la que iba contesta y es la única', async () => {
    const m = await montarMenu();
    await m.fallarLaUltima();
    await avanzar(8_000);
    await redDe(false);
    await redDe(true);
    await redDe(false);
    await redDe(true);
    await avanzar(5_000);
    expect(m.peticiones).toHaveLength(2);
    expect(m.peticiones[1]!.senal!.aborted).toBe(false);
    await m.contestar();
    expect(elMenu()).toBeInTheDocument();
  });

  // @ac AC-42.1
  it('el aviso se olvida al salir una petición nueva: un `online` de antes no la adelanta', async () => {
    const m = await montarMenu();
    await avanzar(500);
    await vuelveLaRed();
    await avanzar(500);
    await m.contestar();
    // Otra carga (otro menú), que sale después de aquel aviso y falla sola.
    m.vista.unmount();
    const otra = await montarMenu();
    await avanzar(1_000);
    await otra.fallarLaUltima();
    await avanzar(7_999);
    expect(otra.peticiones).toHaveLength(1);
    await avanzar(1);
    expect(otra.peticiones).toHaveLength(2);
  });

  // @ac AC-42.1
  it('tocar «Reintentar» después de un aviso tampoco lo hereda', async () => {
    const m = await montarMenu();
    await m.fallarLaUltima();
    await avanzar(1_500);
    await vuelveLaRed(); // pide ya
    await m.fallarLaUltima();
    await avanzar(10_000); // pasa la escalera de 1 s y 2 s…
    for (const p of m.peticiones.filter((x) => !x.cerrada)) await act(async () => p.fallar(sinRed()));
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await asentar();
    const van = m.peticiones.length;
    await m.fallarLaUltima();
    await avanzar(7_999);
    expect(m.peticiones).toHaveLength(van);
    await avanzar(1);
    expect(m.peticiones).toHaveLength(van + 1);
  });
});

describe('AC-42.1: recién vuelta la red, un fallo por la red no espera el retroceso entero (T-4.123)', () => {
  // @ac AC-42.1
  it('tras `online`: otra a 1 s, otra a 2 s más, y después el retroceso de siempre desde el principio', async () => {
    const m = await montarMenu();
    await m.fallarLaUltima();
    await avanzar(3_000);
    await vuelveLaRed();
    expect(m.horas()).toEqual([0, 3]);
    await m.fallarLaUltima();
    await avanzar(999);
    expect(m.peticiones).toHaveLength(2);
    await avanzar(1);
    expect(m.horas()).toEqual([0, 3, 4]);
    await m.fallarLaUltima();
    await avanzar(1_999);
    expect(m.peticiones).toHaveLength(3);
    await avanzar(1);
    expect(m.horas()).toEqual([0, 3, 4, 6]);
    await m.fallarLaUltima();
    await avanzar(8_000);
    expect(m.horas()).toEqual([0, 3, 4, 6, 14]);
    await m.fallarLaUltima();
    await avanzar(16_000);
    expect(m.horas()).toEqual([0, 3, 4, 6, 14, 30]);
  });

  // @ac AC-42.1
  it('el reintento que salió al oír `online` falla al instante (la red aún a medio montar): no se pierde el menú', async () => {
    const m = await montarMenu();
    await avanzar(1_500);
    await vuelveLaRed();
    await avanzar(35);
    await m.fallarLaUltima(); // sale otra ya
    await avanzar(10);
    await m.fallarLaUltima(); // y falla a los 10 ms
    await avanzar(1_000);
    expect(m.horas()).toEqual([0, 1.535, 2.545]);
    await m.contestar();
    expect(elMenu()).toBeInTheDocument();
  });

  // @ac AC-42.1
  it('lo que iba en camino falló antes de 1 s de salir: la siguiente respeta la guarda de 1 s', async () => {
    const m = await montarMenu();
    await m.fallarLaUltima();
    await avanzar(8_000);
    await avanzar(10);
    await vuelveLaRed();
    await avanzar(10);
    await m.fallarLaUltima();
    await asentar();
    expect(m.peticiones).toHaveLength(2);
    await avanzar(980);
    expect(m.horas()).toEqual([0, 8, 9]);
  });

  // @ac AC-42.1
  it('sin `online` de por medio no hay escalera: 8 s y luego 16 s, como antes', async () => {
    const m = await montarMenu();
    await m.fallarLaUltima();
    await avanzar(8_000);
    await m.fallarLaUltima();
    await avanzar(15_999);
    expect(m.peticiones).toHaveLength(2);
    await avanzar(1);
    expect(m.horas()).toEqual([0, 8, 24]);
  });

  // @ac AC-42.1
  it('volver a la pestaña pide ya, pero no abre la escalera', async () => {
    const m = await montarMenu();
    await m.fallarLaUltima();
    await avanzar(3_000);
    await pestana(true);
    await pestana(false);
    expect(m.horas()).toEqual([0, 3]);
    await m.fallarLaUltima();
    await avanzar(15_999);
    expect(m.peticiones).toHaveLength(2);
  });
});

describe('AC-42.1: la escalera no se salta lo que pide el servidor (T-4.123)', () => {
  // @ac AC-42.1
  it.each([
    ['503 con `Retry-After`', errorSimulado(503, 'SERVICIO_OCUPADO', 'x', 30)],
    ['429 con `Retry-After`', errorSimulado(429, 'DEMASIADAS_PETICIONES', 'x', 30)],
    ['408 con `Retry-After`', errorSimulado(408, 'TIEMPO_AGOTADO', 'x', 30)],
  ])('un %s que llega con un `online` de por medio espera sus 30 s', async (_nombre, error) => {
    const m = await montarMenu();
    await avanzar(1_500);
    await vuelveLaRed();
    await m.fallarLaUltima(error);
    await vuelveLaRed();
    await avanzar(29_999);
    expect(m.peticiones).toHaveLength(1);
    await avanzar(3_001);
    expect(m.peticiones).toHaveLength(2);
  });

  // @ac AC-42.1
  it('un 503 sin `Retry-After` tras un `online` sigue su retroceso, sin 1 s ni 2 s', async () => {
    const m = await montarMenu();
    await avanzar(1_500);
    await vuelveLaRed();
    await m.fallarLaUltima(errorSimulado(503, 'SERVICIO_OCUPADO'));
    await avanzar(7_999);
    expect(m.peticiones).toHaveLength(1);
    await avanzar(1);
    expect(m.peticiones).toHaveLength(2);
  });

  // @ac AC-42.1
  it.each([
    ['503', errorSimulado(503, 'SERVICIO_OCUPADO', 'x', 30)],
    // El 408 cuenta como fallo por la red: es el que probaría si la escalera pasa por encima de la espera.
    ['408', errorSimulado(408, 'TIEMPO_AGOTADO', 'x', 30)],
  ])('si a media escalera contesta un %s con `Retry-After`, la escalera se acaba, aunque vuelva la red', async (_nombre, error) => {
    const m = await montarMenu();
    await m.fallarLaUltima();
    await avanzar(3_000);
    await vuelveLaRed();
    await m.fallarLaUltima();
    await avanzar(1_000);
    await vuelveLaRed(); // con la petición en camino
    await m.fallarLaUltima(error);
    await avanzar(5_000);
    await vuelveLaRed();
    await avanzar(24_999);
    expect(m.peticiones).toHaveLength(3);
    await avanzar(3_001);
    expect(m.peticiones).toHaveLength(4);
  });

  // @ac AC-42.1
  it('un 503 sin `Retry-After` a media escalera la cierra: ni lo de 1 s ni lo de 2 s', async () => {
    const m = await montarMenu();
    await m.fallarLaUltima();
    await avanzar(3_000);
    await vuelveLaRed();
    await m.fallarLaUltima();
    await avanzar(1_000);
    await m.fallarLaUltima(errorSimulado(503, 'SERVICIO_OCUPADO'));
    await avanzar(3_000);
    expect(m.horas()).toEqual([0, 3, 4]);
  });

  // @ac AC-42.1
  it('tras ese 503, un fallo por la red sigue el retroceso y no lo que quedaba de la escalera', async () => {
    const m = await montarMenu();
    await m.fallarLaUltima();
    await avanzar(3_000);
    await vuelveLaRed();
    await m.fallarLaUltima();
    await avanzar(1_000);
    await m.fallarLaUltima(errorSimulado(503, 'SERVICIO_OCUPADO'));
    await avanzar(16_000);
    expect(m.horas()).toEqual([0, 3, 4, 20]);
    await m.fallarLaUltima();
    await avanzar(31_999);
    expect(m.peticiones).toHaveLength(4);
    await avanzar(1);
    expect(m.horas()).toEqual([0, 3, 4, 20, 52]);
  });

  // @ac AC-42.1
  it('tras un 503, un `online` con la petición en camino que cae por la red abre la escalera: ya, a 1 s y a 2 s', async () => {
    const m = await montarMenu();
    await m.fallarLaUltima(errorSimulado(503, 'SERVICIO_OCUPADO'));
    await avanzar(8_000);
    await avanzar(1_500);
    await vuelveLaRed(); // con la petición en camino
    await m.fallarLaUltima();
    await asentar();
    await m.fallarLaUltima();
    await avanzar(1_000);
    await m.fallarLaUltima();
    await avanzar(2_000);
    expect(m.horas()).toEqual([0, 8, 9.5, 10.5, 12.5]);
  });

  // @ac AC-42.1
  it('un `online` durante la espera de un 503 no deja una escalera guardada', async () => {
    const m = await montarMenu();
    await m.fallarLaUltima(errorSimulado(503, 'SERVICIO_OCUPADO'));
    await avanzar(8_000);
    await m.fallarLaUltima(errorSimulado(503, 'SERVICIO_OCUPADO')); // el segundo: la espera es de 16 s
    await avanzar(3_000);
    await vuelveLaRed(); // no adelanta nada: un `online` no dice que el servidor se recuperó
    await avanzar(13_000);
    expect(m.horas()).toEqual([0, 8, 24]);
    await m.fallarLaUltima(); // ahora sí por la red, sin ningún aviso de por medio
    await avanzar(31_999);
    expect(m.peticiones).toHaveLength(3);
    await avanzar(1);
    expect(m.horas()).toEqual([0, 8, 24, 56]);
  });

  // @ac AC-42.1
  it('una respuesta definitiva a media escalera la termina', async () => {
    const m = await montarMenu();
    await m.fallarLaUltima();
    await avanzar(3_000);
    await vuelveLaRed();
    await m.fallarLaUltima(errorSimulado(404, 'MENU_NO_ENCONTRADO'));
    await avanzar(300_000);
    expect(m.peticiones).toHaveLength(2);
  });
});

describe('AC-42.1: los temporizadores contra todo lo que empieza de nuevo (T-4.123)', () => {
  // @ac AC-42.1
  it('tres `online` seguidos con una lectura en camino: nunca dos a la vez, y a lo más una más al fallar', async () => {
    const m = await montarMenu();
    await avanzar(1_500);
    await vuelveLaRed();
    await vuelveLaRed();
    await vuelveLaRed();
    expect(m.peticiones).toHaveLength(1);
    await m.fallarLaUltima();
    await asentar();
    await vuelveLaRed();
    await vuelveLaRed();
    await vuelveLaRed();
    expect(m.peticiones.filter((p) => !p.cerrada)).toHaveLength(1);
    expect(m.peticiones).toHaveLength(2);
  });

  // @ac AC-42.1
  it('una red que parpadea sin parar, con fallos al instante: como mucho una petición por segundo', async () => {
    const m = await montarMenu();
    for (let i = 0; i < 300; i += 1) {
      await avanzar(100);
      await vuelveLaRed();
      for (const p of m.peticiones.filter((x) => !x.cerrada)) await act(async () => p.fallar(sinRed()));
    }
    const horas = m.horas();
    expect(horas.length).toBeLessThanOrEqual(31);
    for (let i = 2; i < horas.length; i += 1) expect(horas[i]! - horas[i - 1]!).toBeGreaterThanOrEqual(0.999);
    // Y cuando el parpadeo acaba, la escalera es finita: 1 s, 2 s y el retroceso de siempre.
    const van = m.peticiones.length;
    for (let i = 0; i < 20; i += 1) {
      await avanzar(1_000);
      for (const p of m.peticiones.filter((x) => !x.cerrada)) await act(async () => p.fallar(sinRed()));
    }
    expect(m.peticiones.length - van).toBeLessThanOrEqual(4);
  });

  // @ac AC-42.1
  it('`online` a media escalera la vuelve a empezar y pide ya', async () => {
    const m = await montarMenu();
    await m.fallarLaUltima();
    await avanzar(3_000);
    await vuelveLaRed();
    await m.fallarLaUltima();
    await avanzar(1_000);
    await m.fallarLaUltima();
    await avanzar(1_000); // a media espera de 2 s
    await vuelveLaRed();
    expect(m.horas()).toEqual([0, 3, 4, 5]);
    await m.fallarLaUltima();
    await avanzar(1_000);
    expect(m.horas()).toEqual([0, 3, 4, 5, 6]);
  });

  // @ac AC-42.1
  it('oculta a media escalera no pide nada; al volver, pide', async () => {
    const m = await montarMenu();
    await m.fallarLaUltima();
    await avanzar(3_000);
    await vuelveLaRed();
    await m.fallarLaUltima();
    await pestana(true);
    await avanzar(300_000);
    expect(m.peticiones).toHaveLength(2);
    await pestana(false);
    await avanzar(1_000);
    expect(m.peticiones).toHaveLength(3);
  });

  // @ac AC-42.1
  it('desmontar a media escalera no deja temporizador ni pide más', async () => {
    const m = await montarMenu();
    await m.fallarLaUltima();
    await avanzar(3_000);
    await vuelveLaRed();
    await m.fallarLaUltima();
    m.vista.unmount();
    await avanzar(20);
    expect(vi.getTimerCount()).toBe(0);
    await vuelveLaRed();
    await avanzar(120_000);
    expect(m.peticiones).toHaveLength(2);
  });

  // @ac AC-42.1
  it('cambiar de platillo a media escalera: el de antes ya no se pide, y el nuevo no la hereda', async () => {
    const p = await montarPlatillo();
    await p.fallarLaUltima();
    await avanzar(3_000);
    await vuelveLaRed();
    await p.fallarLaUltima();
    await p.otroPlatillo('Tacos de pastor');
    await avanzar(5_000);
    expect(p.peticiones.map((x) => x.id)).toEqual([idDe('Mole poblano'), idDe('Mole poblano'), idDe('Tacos de pastor')]);
    await p.fallarLaUltima();
    await avanzar(7_999);
    expect(p.peticiones).toHaveLength(3);
    await avanzar(1);
    expect(p.peticiones).toHaveLength(4);
  });

  // @ac AC-42.1
  it('con el reloj una hora atrás, `online` sigue pidiendo a lo más 1 s después', async () => {
    const m = await montarMenu();
    await m.fallarLaUltima();
    await avanzar(8_000);
    await m.fallarLaUltima(); // lectura del reintento: la guarda mide desde aquí
    vi.setSystemTime(Date.now() - 3_600_000);
    await vuelveLaRed();
    await avanzar(1_000);
    expect(m.peticiones).toHaveLength(3);
  });
});

/**
 * La red que parpadea: `arriba` ms con red y `abajo` ms sin ella, sin fin. Una respuesta tarda `demora` ms. Lo que iba en
 * camino al cortarse: `sobrevive` (llega igual), `muere` (falla al cortarse) o `muere_tarde` (falla 35 ms **después** de
 * `online`, la carrera medida en Android). Sin red, lo que sale falla al instante.
 */
type Modelo = 'sobrevive' | 'muere' | 'muere_tarde';
async function parpadeo(modelo: Modelo, arriba: number, abajo: number, demora: number, empiezaCortandoEn: number) {
  const abiertas = new Set<{ fallar: () => void; muerta: boolean }>();
  const salidas: number[] = [];
  const inicio = Date.now();
  let llego: number | null = null;
  const servicio: ServicioMenu = {
    menu: (_slug, senal) =>
      new Promise((ok, no) => {
        salidas.push(Date.now() - inicio);
        if (!enLinea) {
          setTimeout(() => no(sinRed()), 0);
          return;
        }
        const una = { muerta: false, fallar: () => undefined as void };
        const reloj = setTimeout(() => {
          if (una.muerta) return;
          abiertas.delete(una);
          llego ??= Date.now() - inicio;
          ok(crearMenuSemilla());
        }, demora);
        una.fallar = () => {
          clearTimeout(reloj);
          abiertas.delete(una);
          no(sinRed());
        };
        abiertas.add(una);
        senal?.addEventListener('abort', () => clearTimeout(reloj));
      }),
  };
  const cola = analiticaFalsa();
  render(<Menu slug="la-ceiba" mesa={7} servicio={servicio} analitica={cola.analitica} almacen={almacenEnMemoria().almacen} />);
  await asentar();
  const hasta = async (ms: number) => {
    await avanzar(ms - (Date.now() - inicio));
    return Boolean(elMenu());
  };
  let t = empiezaCortandoEn;
  for (let ciclo = 0; ciclo < 40; ciclo += 1) {
    if (await hasta(t)) break;
    const cortadas = [...abiertas];
    if (modelo === 'muere') for (const una of cortadas) await act(async () => una.fallar());
    if (modelo === 'muere_tarde') for (const una of cortadas) una.muerta = true;
    await redDe(false);
    if (await hasta(t + abajo)) break;
    await redDe(true);
    if (modelo === 'muere_tarde') {
      await avanzar(35);
      for (const una of cortadas) await act(async () => una.fallar());
    }
    t += abajo + arriba;
  }
  // La hora de la respuesta que se pintó; `null` si al final no hay menú en pantalla.
  return { llego: elMenu() ? llego : null, salidas };
}

describe('AC-42.1: con una red que parpadea el menú llega, y en un plazo (T-4.123)', () => {
  // Cota: hasta el primer corte, un ciclo entero y la demora de una respuesta, con 1.5 s de holgura. Los casos `sobrevive`
  // salen verdes también sin el gancho: son la guarda de que no se rompa lo que ya llegaba, porque llega a la demora
  // mientras nada lo cancele. Las combinaciones con `demora` mayor que `arriba` sólo se miden con `sobrevive`: en los otros
  // dos modelos ninguna petición cabe entera entre dos cortes, con o sin este cambio.
  const casos: [Modelo, number, number, number][] = [];
  for (const [arriba, abajo] of [[4_000, 500], [6_000, 1_000], [10_000, 2_000], [20_000, 300]] as const) {
    for (const demora of [200, 1_500, 3_000]) {
      for (const modelo of ['sobrevive', 'muere', 'muere_tarde'] as const) casos.push([modelo, arriba, abajo, demora]);
    }
    casos.push(['sobrevive', arriba, abajo, arriba + 2_000]);
  }

  // @ac AC-42.1
  it.each(casos)('%s · %i ms con red, %i ms sin ella, respuesta de %i ms', async (modelo, arriba, abajo, demora) => {
    const corte = Math.min(demora - 50, 1_000);
    const { llego } = await parpadeo(modelo, arriba, abajo, demora, corte);
    const cota = modelo === 'sobrevive' ? demora : corte + abajo + demora + 1_500;
    expect(llego).not.toBeNull();
    expect(llego!).toBeLessThanOrEqual(cota);
  });
});
