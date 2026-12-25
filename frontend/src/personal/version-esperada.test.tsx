/**
 * El aviso llegó a un worker y las lecturas caen en el otro, que todavía no lo procesó (T-4.87). Antes, la pantalla se
 * quedaba con lo viejo hasta el latido (25 s) y, si caían en él sólo las comandas, hasta el siguiente cambio del piso.
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../compartido/http';
import { crearServidorDeLineas } from '../mocks/lineaSimulada';
import type { OpSimulado } from '../mocks/servicioOpSimulado';
import { atrasarLecturas } from '../mocks/workerAtrasado';
import type { ComandasOp, MesasOp, ServicioPiso } from './servicio';
import { usePiso } from './usePiso';
import { avanzar, montar, ocultar, screen } from './utilesPrueba';

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  ocultar(false);
  vi.useRealTimers();
});

const lista = () => screen.queryAllByText(/^Comanda lista/).length;
const lecturas = (op: OpSimulado) => op.cuantas('mesas');

describe('el piso con el otro worker atrasado', () => {
  // @ac AC-40.2
  // @ac AC-13.4
  it.each([
    ['las dos lecturas', ['mesas', 'comandas']],
    ['sólo las mesas', ['mesas']],
    ['sólo las comandas', ['comandas']],
  ] as const)('si caen en él %s, la comanda se ve y suena en menos de medio segundo', async (_nombre, rutas) => {
    const { op, alerta } = await montar();
    const worker = await atrasarLecturas(op, [...rutas]);
    await avanzar(1000);
    op.crearComanda(2);
    await avanzar(50);
    expect(lista()).toBe(1);
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
    expect(worker.forzadas).toBe(1);
    // Y ya está: ni la repetición ni el latido vuelven a leer.
    worker.pedidas.length = 0;
    await avanzar(1000);
    op.linea.latir(op.etagMesas());
    await avanzar(50);
    expect(worker.pedidas).toEqual([]);
  });

  // @ac AC-40.2
  // @ac AC-13.4
  it('si su copia es de hace un instante la contesta igual, y la repetición ya trae la comanda', async () => {
    const { op, alerta } = await montar();
    await avanzar(1000);
    const worker = await atrasarLecturas(op, ['comandas']);
    op.crearComanda(2);
    await avanzar(50);
    expect([lista(), worker.forzadas]).toEqual([0, 0]); // las mesas ya son las nuevas y las comandas no
    await avanzar(500);
    expect([lista(), worker.forzadas]).toEqual([1, 1]);
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
  });

  // @ac AC-40.2
  it('las comandas esperan la versión que trajeron las mesas, no la que anunció la línea', async () => {
    const { op } = await montar();
    const worker = await atrasarLecturas(op, ['comandas']);
    await avanzar(1000);
    const anunciada = op.crearComanda(2, undefined, 0, false) && op.etagMesas();
    op.crearComanda(3, undefined, 0, false); // otro cambio antes de que el teléfono lea
    worker.pedidas.length = 0;
    op.linea.avisar(anunciada);
    await avanzar(50);
    expect(worker.pedidas).toEqual([{ ruta: 'comandas', esperada: op.etagMesas() }]);
    expect(lista()).toBe(2);
  });

  // @ac AC-40.2
  // @ac AC-13.4
  it('unas comandas más nuevas que las mesas se ven y suenan a la primera, y una sola vez', async () => {
    const { op, alerta } = await montar();
    await avanzar(1000);
    const worker = await atrasarLecturas(op, ['mesas']); // su copia es de hace un instante: la contesta igual
    op.crearComanda(2);
    await avanzar(50);
    expect([lista(), worker.forzadas, worker.pedidas.length]).toEqual([1, 0, 1]);
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
    await avanzar(500); // no era el mismo piso: la repetición trae las mesas
    expect([worker.forzadas, worker.pedidas.length]).toEqual([1, 2]);
    await avanzar(2000);
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
  });

  // @ac AC-40.2
  // @ac AC-13.4
  it('en una sala que cambia entre lectura y lectura pinta lo que llega, repite una vez y lo deja al latido', async () => {
    const { op, alerta } = await montar();
    const { comandas } = op.servicio;
    await avanzar(1000);
    const n = lecturas(op);
    let mesa = 2;
    op.servicio.comandas = (...a) => {
      op.crearComanda((mesa += 1), undefined, 0, false); // otra mesa manda la suya justo entre las dos lecturas
      return comandas(...a);
    };
    op.crearComanda(2);
    await avanzar(50);
    expect([lista(), lecturas(op)]).toEqual([2, n + 1]);
    await avanzar(10_000);
    expect([lista(), lecturas(op)]).toEqual([3, n + 2]); // la repetición tampoco cuadró, y no hay otra
    expect(alerta.sonar).toHaveBeenCalledTimes(2);
    op.servicio.comandas = comandas;
    op.linea.latir(op.etagMesas());
    await avanzar(50);
    expect([lista(), lecturas(op)]).toEqual([3, n + 3]);
    op.linea.latir(op.etagMesas());
    await avanzar(1000);
    expect(lecturas(op)).toBe(n + 3); // ésa sí cuadró
  });

  // @ac AC-40.2
  it('si las comandas siguen sin cuadrar, el latido vuelve a leer aunque las mesas ya sean las suyas', async () => {
    const { op } = await montar();
    await avanzar(1000);
    const { comandas } = op.servicio;
    const antes = await comandas(null);
    op.servicio.comandas = () => Promise.resolve(antes); // un worker que se quedó atrás del todo
    op.crearComanda(2);
    await avanzar(1000);
    expect(lista()).toBe(0);
    op.servicio.comandas = comandas;
    op.linea.latir(op.etagMesas());
    await avanzar(50);
    expect(lista()).toBe(1);
  });

  // @ac AC-40.2
  it('el borde debilita el ETag de las mesas y no la versión de las comandas: siguen siendo la misma', async () => {
    const { op } = await montar();
    const { mesas } = op.servicio;
    op.servicio.mesas = async (etag, signal, esperada) => {
      const r = await mesas(etag?.replace(/^W\//, '') ?? null, signal, esperada);
      return r.sinCambios ? r : { ...r, etag: `W/${r.etag}` };
    };
    await avanzar(1000);
    const n = lecturas(op);
    op.crearComanda(2);
    await avanzar(1000);
    op.linea.latir(op.etagMesas());
    await avanzar(50);
    expect([lista(), lecturas(op)]).toEqual([1, n + 1]);
  });

  // @ac AC-40.2
  it('con un servidor de antes, que no dice de qué versión son, repite una vez por aviso y lee una vez por latido', async () => {
    const { op } = await montar({ comandasSinVersion: true });
    await avanzar(1000);
    const n = lecturas(op);
    op.crearComanda(2);
    await avanzar(5000);
    expect([lista(), lecturas(op)]).toEqual([1, n + 2]);
    for (const latidos of [1, 2]) {
      op.linea.latir(op.etagMesas());
      await avanzar(5000);
      expect(lecturas(op)).toBe(n + 2 + latidos);
    }
  });

  // @ac AC-40.2
  // @ac AC-13.4
  it('unas comandas viejas que no dicen de qué versión son no se dan por buenas: se ven a la repetición', async () => {
    const { op, alerta } = await montar({ comandasSinVersion: true });
    await avanzar(1000);
    await atrasarLecturas(op, ['comandas']); // hace un instante: contesta su copia
    op.crearComanda(2);
    await avanzar(50);
    expect(lista()).toBe(0);
    await avanzar(500);
    expect(lista()).toBe(1);
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
  });
});

describe('lo que la pantalla relee tras una acción', () => {
  /** Una acción que falla: la pantalla relee el piso por su cuenta, sin que lo pida la línea. */
  async function tocarUnaYaAtendida(op: OpSimulado, u: Awaited<ReturnType<typeof montar>>['u']) {
    op.fallarSiguiente('atenderLlamada', new ErrorApi(409, 'LLAMADA_YA_ATENDIDA', 'x'));
    await u.click(screen.getByRole('button', { name: 'Atender la llamada de la mesa 2' }));
    await avanzar(50);
  }

  // @ac AC-40.2
  it('no pinta algo más viejo que lo que ya se ve, aunque lo conteste el worker atrasado', async () => {
    const { op, u } = await montar({ sembrar: { llamadas: [2] } });
    const { mesas, comandas } = op.servicio;
    const worker = await atrasarLecturas(op, ['mesas', 'comandas']);
    const atrasado = { mesas: op.servicio.mesas, comandas: op.servicio.comandas };
    Object.assign(op.servicio, { mesas, comandas });
    await avanzar(1000);
    op.crearComanda(3); // lo lee el worker al día
    await avanzar(50);
    expect(lista()).toBe(1);
    Object.assign(op.servicio, atrasado); // y lo que sigue, el otro
    await tocarUnaYaAtendida(op, u);
    expect(worker.pedidas).toEqual([
      { ruta: 'mesas', esperada: op.etagMesas() },
      { ruta: 'comandas', esperada: op.etagMesas() },
    ]);
    expect(lista()).toBe(1);
  });

  // @ac AC-40.2
  it('un aviso que llega con esa lectura en vuelo hace la suya: no gasta la repetición en una que no lo esperaba', async () => {
    const { op, u } = await montar({ sembrar: { llamadas: [2] } });
    await avanzar(1000);
    const { mesas } = op.servicio;
    const esperadas: (string | null | undefined)[] = [];
    let soltar = () => {};
    const compuerta = new Promise<void>((r) => (soltar = r));
    const vieja = await mesas(null);
    op.servicio.mesas = async (etag, signal, esperada) => {
      esperadas.push(esperada);
      if (esperadas.length > 1) return mesas(etag, signal, esperada);
      await compuerta;
      return vieja;
    };
    const antes = op.etagMesas();
    await tocarUnaYaAtendida(op, u);
    op.crearComanda(3);
    await avanzar(20);
    soltar();
    await avanzar(50);
    expect(esperadas).toEqual([antes, op.etagMesas()]);
    expect(lista()).toBe(1);
  });

  // @ac AC-40.2
  it.each([
    ['las dos', ['mesas', 'comandas']],
    ['las comandas', ['comandas']],
  ] as const)('si aun así %s las contestó una copia de hace un instante, se repite sola', async (_nombre, rutas) => {
    const { op, u } = await montar({ sembrar: { llamadas: [2] } });
    await avanzar(1000);
    const { mesas, comandas } = op.servicio;
    const antes = { mesas: await mesas(null), comandas: await comandas(null) };
    op.crearComanda(3);
    await avanzar(50);
    expect(lista()).toBe(1);
    for (const ruta of rutas) op.servicio[ruta] = () => Promise.resolve(antes[ruta]) as never;
    await tocarUnaYaAtendida(op, u);
    expect(lista()).toBe(0);
    Object.assign(op.servicio, { mesas, comandas });
    await avanzar(500); // sin latido ni otro aviso
    expect(lista()).toBe(1);
  });

  // @ac AC-40.2
  it('si después pinta algo más viejo la lectura de un aviso anterior, lo último que anunció la línea se vuelve a pedir', async () => {
    const { op, u } = await montar({ sembrar: { llamadas: [2] } });
    await avanzar(1000);
    const { mesas, comandas } = op.servicio;
    op.crearComanda(3, undefined, 0, false);
    const anunciada = op.etagMesas();
    const atrasado = await atrasarLecturas(op, ['mesas', 'comandas']); // va por la primera de las dos
    const delOtro = { mesas: op.servicio.mesas, comandas: op.servicio.comandas };
    Object.assign(op.servicio, { mesas, comandas });
    op.crearComanda(4, undefined, 0, false);
    await tocarUnaYaAtendida(op, u); // la pantalla relee por su cuenta y ya ve las dos
    expect(lista()).toBe(2);
    let soltar = () => {};
    const compuerta = new Promise<void>((r) => (soltar = r));
    Object.assign(op.servicio, delOtro, { mesas: async (...a: Parameters<typeof mesas>) => (await compuerta, delOtro.mesas(...a)) });
    op.linea.avisar(anunciada); // el aviso de la primera llega ahora
    await avanzar(20);
    op.linea.avisar(); // y el de la segunda, con esa lectura en vuelo: ya se tiene
    soltar();
    await avanzar(50);
    expect(lista()).toBe(1);
    await avanzar(500); // sin latido ni otro aviso
    expect(lista()).toBe(2);
    expect(atrasado.pedidas.at(-1)?.esperada).toBe(op.etagMesas());
  });

  // @ac AC-40.2
  it('una acción que sale bien no lee de más: su propio aviso dice que ya se tiene', async () => {
    const { op, u } = await montar({ sembrar: { llamadas: [2] } });
    await avanzar(1000);
    const n = lecturas(op);
    await u.click(screen.getByRole('button', { name: 'Atender la llamada de la mesa 2' }));
    await avanzar(2000);
    expect(lecturas(op) - n).toBe(1);
  });
});

describe('al volver la red o la app', () => {
  const vueltas = [
    ['la red', () => window.dispatchEvent(new Event('online'))],
    ['la app', () => (ocultar(true), ocultar(false))],
  ] as const;

  // @ac AC-40.2
  // @ac AC-40.6
  it.each(vueltas)('cuando vuelve %s, la comanda que ya se veía no desaparece aunque conteste el worker atrasado', async (_que, volver) => {
    const { op, alerta } = await montar();
    const { mesas, comandas } = op.servicio;
    await atrasarLecturas(op, ['mesas', 'comandas']);
    const atrasado = { mesas: op.servicio.mesas, comandas: op.servicio.comandas };
    Object.assign(op.servicio, { mesas, comandas });
    await avanzar(1000);
    op.crearComanda(3); // la leyó del worker al día
    await avanzar(50);
    expect(lista()).toBe(1);
    Object.assign(op.servicio, atrasado);
    volver();
    for (let i = 0; i < 20; i++) {
      await avanzar(100);
      expect(lista()).toBe(1);
    }
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
  });

  // @ac AC-40.2
  // @ac AC-40.6
  it('si la copia que contesta es de hace un instante, lo que faltó vuelve con la repetición y no con el latido', async () => {
    const { op } = await montar();
    await avanzar(1000);
    const { mesas, comandas } = op.servicio;
    const antes = { mesas: await mesas(null), comandas: await comandas(null) };
    op.crearComanda(3);
    await avanzar(50);
    expect(lista()).toBe(1);
    Object.assign(op.servicio, { mesas: () => Promise.resolve(antes.mesas), comandas: () => Promise.resolve(antes.comandas) });
    act(() => void window.dispatchEvent(new Event('online')));
    await avanzar(50);
    expect(lista()).toBe(0);
    Object.assign(op.servicio, { mesas, comandas });
    await avanzar(500); // sin latido ni otro aviso
    expect(lista()).toBe(1);
  });

  // @ac AC-40.6
  it('si la pantalla ya estaba releyendo por su cuenta, la vuelta de la red comparte esa lectura', async () => {
    const { op, u } = await montar({ sembrar: { llamadas: [2] } });
    await avanzar(1000);
    const { mesas } = op.servicio;
    let soltar = () => {};
    const compuerta = new Promise<void>((r) => (soltar = r));
    const n = lecturas(op);
    op.servicio.mesas = async (...a) => (await compuerta, mesas(...a));
    op.fallarSiguiente('atenderLlamada', new ErrorApi(409, 'LLAMADA_YA_ATENDIDA', 'x'));
    await u.click(screen.getByRole('button', { name: 'Atender la llamada de la mesa 2' }));
    await avanzar(50);
    op.crearComanda(3, undefined, 0, false); // trae algo más nuevo que lo que se veía al pedirla
    act(() => void window.dispatchEvent(new Event('online')));
    soltar();
    await avanzar(50);
    expect([lista(), lecturas(op)]).toEqual([1, n + 1]);
  });

  // @ac AC-40.6
  it('si se oculta con una lectura de la pantalla en vuelo y un aviso esperando su turno, no sale ninguna más', async () => {
    const { op, u } = await montar({ sembrar: { llamadas: [2] } });
    await avanzar(1000);
    const { mesas } = op.servicio;
    let soltar = () => {};
    const compuerta = new Promise<void>((r) => (soltar = r));
    let pedidas = 0;
    op.servicio.mesas = async (...a) => {
      pedidas += 1;
      const r = await mesas(...a);
      if (pedidas === 1) await compuerta;
      return r;
    };
    op.fallarSiguiente('atenderLlamada', new ErrorApi(409, 'LLAMADA_YA_ATENDIDA', 'x'));
    await u.click(screen.getByRole('button', { name: 'Atender la llamada de la mesa 2' }));
    await avanzar(50);
    op.crearComanda(3);
    await avanzar(50);
    ocultar(true);
    soltar();
    await avanzar(5000);
    expect(pedidas).toBe(1);
  });

  // @ac AC-40.5
  it('si a la lectura de la pantalla le contestan que espere, el aviso que la esperaba no pide otra antes de tiempo', async () => {
    const { op, u } = await montar({ sembrar: { llamadas: [2] } });
    await avanzar(1000);
    const { mesas } = op.servicio;
    let soltar = () => {};
    const compuerta = new Promise<void>((r) => (soltar = r));
    let pedidas = 0;
    op.servicio.mesas = async (...a) => {
      pedidas += 1;
      if (pedidas > 1) return mesas(...a);
      await compuerta;
      throw new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'x', {}, null, 20);
    };
    op.fallarSiguiente('atenderLlamada', new ErrorApi(409, 'LLAMADA_YA_ATENDIDA', 'x'));
    await u.click(screen.getByRole('button', { name: 'Atender la llamada de la mesa 2' }));
    await avanzar(50);
    op.crearComanda(3);
    await avanzar(50);
    soltar();
    await avanzar(19_000);
    expect([pedidas, lista()]).toEqual([1, 0]);
    await avanzar(2000);
    expect(lista()).toBe(1); // y lo que esperaba no se pierde
  });
});

describe('lo que se manda en `If-None-Match`', () => {
  // @ac AC-40.2
  it('es la versión que se ve al salir la petición, no la de cuando llegó el aviso: si el piso vuelve a como estaba, se repinta', async () => {
    let vigente = 'A';
    const mandadas: (string | null)[] = [];
    let puerta: Promise<void> = Promise.resolve();
    const lineas = crearServidorDeLineas(() => `"${vigente}"`);
    const servicio = {
      async mesas(etag) {
        mandadas.push(etag);
        await puerta;
        const v = vigente;
        return etag === `"${v}"` ? { sinCambios: true, fecha: null } : { sinCambios: false, datos: { yo: { permisos: [] }, mesas: [], v } as unknown as MesasOp, etag: `"${v}"`, fecha: null };
      },
      async comandas() {
        return { sinCambios: false, datos: { llamadas: [], comandas: [] } as unknown as ComandasOp, etag: `"${vigente}"`, fecha: null, version: `"${vigente}"` };
      },
      abrirLinea: () => lineas.abrir('/api/v1/op/eventos'),
    } as Partial<ServicioPiso> as ServicioPiso;
    const h = renderHook(() => usePiso({ servicio, alerta: { sonar: () => {}, soltar: () => {} }, alNoAutorizado: () => {}, alFin: () => {} }));
    const seVe = () => (h.result.current.mesas as unknown as { v: string } | null)?.v;
    await avanzar(50);
    expect(seVe()).toBe('A');

    let abrir!: () => void;
    const cerrar = () => (puerta = new Promise((r) => (abrir = r)));
    cerrar();
    vigente = 'B';
    act(() => void h.result.current.recargar()); // tras una acción propia
    act(() => lineas.avisar('"C"')); // otro cambio: su lectura espera turno
    const abrirLaPrimera = abrir;
    cerrar();
    await act(async () => abrirLaPrimera());
    expect(seVe()).toBe('B');
    vigente = 'A'; // se deshizo antes de que contesten a la segunda
    act(() => lineas.avisar('"A"'));
    await act(async () => abrir());
    await avanzar(1000);
    expect(seVe()).toBe('A');
    expect(mandadas.slice(1, 3)).toEqual(['"A"', '"B"']);
  });
});
