import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../compartido/http';
import { SLUG_SIMULADO } from '../mocks/servicioOpSimulado';
import { anotarEntrada, hayEntradaVigente, VIGENCIA_ENTRADA_MS } from './entradaEnEsteTelefono';
import { avanzar, entrarConPin, montar, screen } from './utilesPrueba';

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => vi.useRealTimers());

/** Lo que sólo contesta a una persona con su PIN: sin ella, pedirlo es un 401 seguro. */
const pedidoDelPiso = (op: Awaited<ReturnType<typeof montar>>['op']) => ({
  mesas: op.cuantas('mesas'),
  comandas: op.cuantas('comandas'),
  lineas: op.linea.fuentes.length,
});
const NADA = { mesas: 0, comandas: 0, lineas: 0 };
const sinNadie = { sinEntrada: true, esperarMesas: false } as const;
const nombres = () => screen.findByRole('heading', { name: '¿Quién eres?' });
const piso = () => screen.findByRole('heading', { name: 'Mesas' });

/** Otra carga de la página en el mismo teléfono: lo guardado se queda, la app empieza de nuevo. */
async function recargar(opciones: Parameters<typeof montar>[0] = {}) {
  cleanup();
  return montar({ ...opciones, ...sinNadie });
}

describe('T-4.69: sin persona no se pide el piso', () => {
  // @ac AC-41.2
  it('un aparato autorizado sin nadie dentro va a los nombres sin pedir mesas ni abrir la línea, y al entrar las lee sin recargar', async () => {
    const { op, u } = await montar({ ...sinNadie, autenticado: false });
    await nombres();
    await avanzar(30_000);
    expect(pedidoDelPiso(op)).toEqual(NADA);

    await entrarConPin(u, 'Valeria Ruiz');
    await piso();
    await vi.waitFor(() => expect(op.cuantas('comandas')).toBeGreaterThan(0));
    expect(op.cuantas('mesas')).toBeGreaterThan(0);
    expect(op.linea.abiertas()).toHaveLength(1);
  });

  // @ac AC-41.1
  it('un aparato sin autorizar enseña su aviso sin haber pedido mesas ni abierto la línea', async () => {
    const { op } = await montar({ ...sinNadie, aparato: 'sin_autorizar' });
    expect(await screen.findByRole('heading', { name: 'Este aparato no está autorizado' })).toBeInTheDocument();
    expect(pedidoDelPiso(op)).toEqual(NADA);
  });

  // @ac AC-26.1
  it('quien ya entró vuelve al piso al recargar, sin PIN', async () => {
    const primera = await montar({ ...sinNadie, autenticado: false });
    await entrarConPin(primera.u, 'Valeria Ruiz');
    await piso();

    const { op } = await recargar();
    await piso();
    expect(op.cuantas('personal')).toBe(0);
  });

  // @ac AC-26.1
  it.each<[string, (m: Awaited<ReturnType<typeof montar>>) => Promise<void>]>([
    ['«Salir»', async ({ u }) => u.click(screen.getByRole('button', { name: 'Salir' }))],
    ['«Cambiar de persona»', async ({ u }) => u.click(screen.getByRole('button', { name: 'Cambiar de persona' }))],
    [
      'un 401',
      async ({ op }) => {
        await avanzar(10);
        op.fallarSiguiente('mesas', new ErrorApi(401, 'SESION_REVOCADA', 'x'));
        op.linea.avisar('W/"nuevo"');
      },
    ],
  ])('después de %s, recargar empieza en los nombres y sin pedir el piso', async (_nombre, irse) => {
    const primera = await montar({ ...sinNadie, autenticado: false });
    await entrarConPin(primera.u, 'Valeria Ruiz');
    await piso();
    await irse(primera);
    await nombres();

    const { op } = await recargar({ autenticado: false });
    await nombres();
    expect(pedidoDelPiso(op)).toEqual(NADA);
  });

  // @ac AC-41.5
  it('si el aparato deja de estar autorizado, autorizarlo otra vez no reaprovecha la entrada de antes', async () => {
    const primera = await montar({ ...sinNadie, autenticado: false });
    await entrarConPin(primera.u, 'Valeria Ruiz');
    await piso();
    primera.op.linea.terminar('aparato_no_autorizado');
    expect(await screen.findByRole('heading', { name: 'Este aparato no está autorizado' })).toBeInTheDocument();
    expect(hayEntradaVigente(SLUG_SIMULADO)).toBe(false);
  });

  // @ac AC-41.1
  it('abrir la dirección de otro restaurante no le quita la entrada a la de éste', async () => {
    anotarEntrada(SLUG_SIMULADO);
    await montar({ ...sinNadie, ruta: '/staff/otro-restaurante', aparato: 'sin_autorizar' });
    expect(await screen.findByRole('heading', { name: 'Este aparato no está autorizado' })).toBeInTheDocument();
    expect(hayEntradaVigente(SLUG_SIMULADO)).toBe(true);
  });

  // @ac AC-26.1
  it('pasadas las 12 h de la cookie no se intenta el piso', async () => {
    anotarEntrada(SLUG_SIMULADO, Date.now() - VIGENCIA_ENTRADA_MS - 1);
    const { op } = await montar({ ...sinNadie, autenticado: false });
    await nombres();
    expect(pedidoDelPiso(op)).toEqual(NADA);
  });

  // @ac AC-41.9
  it('la entrada de otro restaurante no abre el piso de éste', async () => {
    anotarEntrada('otro-restaurante');
    const { op } = await montar({ ...sinNadie, autenticado: false });
    await nombres();
    expect(pedidoDelPiso(op)).toEqual(NADA);
  });
});

describe('la marca de «alguien entró aquí»', () => {
  it('dura lo que la cookie: la constante es la de app/core/seguridad.py', () => {
    const fuente = readFileSync(resolve(process.cwd(), '../app/core/seguridad.py'), 'utf8');
    const horas = /^VIGENCIA_PERSONAL = timedelta\(hours=(\d+)\)$/m.exec(fuente)?.[1];
    expect(VIGENCIA_ENTRADA_MS).toBe(Number(horas) * 3_600_000);
  });

  it('no vale con el reloj movido hacia atrás ni con un dato que no es suyo, y sólo guarda restaurante y hora', () => {
    anotarEntrada(SLUG_SIMULADO, 5_000_000);
    expect(hayEntradaVigente(SLUG_SIMULADO, 5_000_000)).toBe(true);
    expect(hayEntradaVigente(SLUG_SIMULADO, 4_999_999)).toBe(false);
    expect(Object.values({ ...window.localStorage })).toEqual([JSON.stringify({ slug: SLUG_SIMULADO, desde: 5_000_000 })]);

    for (const basura of ['', 'null', '7', '{"slug":"la-ceiba"}', '{"slug":"la-ceiba","desde":"5"}', '{']) {
      window.localStorage.setItem(Object.keys({ ...window.localStorage })[0]!, basura);
      expect(hayEntradaVigente(SLUG_SIMULADO, 5_000_000)).toBe(false);
    }
  });

  it('con el almacenamiento bloqueado no truena: se pide el PIN', () => {
    const falla = () => {
      throw new DOMException('bloqueado', 'SecurityError');
    };
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(falla);
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(falla);
    expect(() => anotarEntrada(SLUG_SIMULADO)).not.toThrow();
    expect(hayEntradaVigente(SLUG_SIMULADO)).toBe(false);
    get.mockRestore();
    set.mockRestore();
  });
});
