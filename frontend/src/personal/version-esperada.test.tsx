/**
 * El aviso llegó a un worker y las lecturas caen en el otro, que todavía no lo procesó (T-4.87). Antes, la pantalla se
 * quedaba con lo viejo hasta el latido (25 s) y, si caían en él sólo las comandas, hasta el siguiente cambio del piso.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../compartido/http';
import type { OpSimulado } from '../mocks/servicioOpSimulado';
import { atrasarLecturas } from '../mocks/workerAtrasado';
import { avanzar, montar, screen } from './utilesPrueba';

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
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
  it('con un servidor de antes, que no dice de qué versión son, no se lee de más', async () => {
    const { op } = await montar({ comandasSinVersion: true });
    await avanzar(1000);
    const n = lecturas(op);
    op.crearComanda(2);
    await avanzar(1000);
    expect(lista()).toBe(1);
    op.linea.latir(op.etagMesas());
    await avanzar(50);
    expect(lecturas(op)).toBe(n + 1);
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
  it('una acción que sale bien no lee de más: su propio aviso dice que ya se tiene', async () => {
    const { op, u } = await montar({ sembrar: { llamadas: [2] } });
    await avanzar(1000);
    const n = lecturas(op);
    await u.click(screen.getByRole('button', { name: 'Atender la llamada de la mesa 2' }));
    await avanzar(2000);
    expect(lecturas(op) - n).toBe(1);
  });
});
