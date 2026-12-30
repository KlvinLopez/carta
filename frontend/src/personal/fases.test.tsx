/**
 * T-4.32 · el nombre de cada fase, sus relojes y el conteo (AC-30.10, AC-30.11, AC-30.12; decisiones B1 y C3 de
 * Calvin). La tabla completa de casos está en `estado.test.ts`; aquí se ve lo que lee el personal en la tarjeta y en el
 * detalle, con el reloj del teléfono falso y sin ninguna petición para mover los relojes (AC-30.8).
 */
import { cleanup, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { idMesa, type OpSimulado } from '../mocks/servicioOpSimulado';
import { avanzar, montar, montarMesa, screen } from './utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date('2026-12-22T21:40:00Z'));
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
});
afterEach(() => vi.useRealTimers());

/** El botón «Mesa N, fase» de una tarjeta, y la tarjeta entera (con lo que acompaña a la fase). */
const botonDeMesa = (numero: number) => screen.getByRole('button', { name: new RegExp(`^Mesa ${numero},`) });
const tarjeta = (numero: number) => botonDeMesa(numero).closest<HTMLElement>('[data-estado]')!;
const hace = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const mesa = (op: OpSimulado, numero: number) => op.mesas[numero - 1]!;
const DOS = [{ alias: 'Ana' }, { alias: 'Beto' }];

/** Deja pasar `min` minutos con la línea sana (latidos): nada se vuelve a pedir. Sobran 30 s para el último tic del reloj. */
async function pasar(op: OpSimulado, min: number) {
  for (let i = 0; i < min * 3 + 2; i++) {
    op.linea.latir(op.etagMesas());
    await avanzar(20_000);
  }
}

describe('el nombre y el reloj de cada fase en la tarjeta', () => {
  // @ac AC-30.10
  // @ac AC-30.11
  it('Libre, Ocupada, Pagando y Por limpiar, con los minutos desde que empezó cada una', async () => {
    await montar({
      preparar: (o) => {
        o.abrirMesa(2, DOS);
        o.abrirMesa(3, [{ alias: 'Ana', cuenta: 'cuenta_cerrada', consumo: 14500 }]);
        o.abrirMesa(4, [{ alias: 'Ana', cuenta: 'pagada', consumo: 14500 }, { alias: 'Beto', cuenta: 'pagada' }]);
        mesa(o, 3).cuenta_cerrada_en = hace(6);
        mesa(o, 4).pagada_en = hace(3);
      },
    });
    expect(botonDeMesa(1)).toHaveAccessibleName(/^Mesa 1, Libre(\s·\s\d+\smin)?$/);
    expect(botonDeMesa(2)).toHaveAccessibleName(/^Mesa 2, Ocupada(\s·\s\d+\smin)?$/);
    expect(tarjeta(2)).toHaveTextContent('2 personas');
    expect(botonDeMesa(3)).toHaveAccessibleName(/^Mesa 3, Pagando(\s·\s\d+\smin)?$/);
    expect(tarjeta(3)).toHaveTextContent('Pagando · 6 min');
    expect(tarjeta(3)).toHaveTextContent('1 persona');
    expect(botonDeMesa(4)).toHaveAccessibleName(/^Mesa 4, Por limpiar(\s·\s\d+\smin)?$/);
    expect(tarjeta(4)).toHaveTextContent('Por limpiar · 3 min');
    expect(tarjeta(4)).toHaveTextContent('2 personas');
    expect(screen.queryByText(/listos/)).toBeNull();
    for (const viejo of [/Abierta/, /Armando/, /Cuenta cerrada/, /Pagada/]) expect(screen.queryByText(viejo)).toBeNull();
  });

  // @ac AC-30.11
  // @ac AC-30.8
  it('servida a las 21:40, a las 22:05 «Sobremesa · 25 min»; el postre servido a las 22:30 empieza de cero', async () => {
    const { op } = await montar({ preparar: (o) => o.abrirMesa(2, DOS) });
    const comanda = op.crearComanda(2);
    await op.servicio.atenderComanda(comanda.id);
    await op.servicio.servirComanda(comanda.id);
    await vi.waitFor(() => expect(botonDeMesa(2)).toHaveAccessibleName(/^Mesa 2, Atendida(\s·\s\d+\smin)?$/));
    expect(tarjeta(2)).toHaveTextContent('Sobremesa · 0 min');

    const pedidas = op.llamadas.length;
    await pasar(op, 25);
    expect(tarjeta(2)).toHaveTextContent('Sobremesa · 25 min');
    expect(op.llamadas.length).toBe(pedidas); // el reloj corre en el teléfono

    await pasar(op, 24);
    const postre = op.crearComanda(2, [{ nombre: 'Flan de cajeta', cantidad: 1 }]);
    await op.servicio.atenderComanda(postre.id);
    await vi.waitFor(() => expect(botonDeMesa(2)).toHaveAccessibleName(/^Mesa 2, En cocina(\s·\s\d+\smin)?$/));
    expect(tarjeta(2)).not.toHaveTextContent('Sobremesa');
    await op.servicio.servirComanda(postre.id);
    await vi.waitFor(() => expect(botonDeMesa(2)).toHaveAccessibleName(/^Mesa 2, Atendida(\s·\s\d+\smin)?$/));
    await pasar(op, 5);
    expect(tarjeta(2)).toHaveTextContent('Sobremesa · 5 min');
  });

  // @ac AC-30.11
  it('«Comanda lista» y «En cocina» cuentan desde que salió la ronda', async () => {
    const { op } = await montar({ preparar: (o) => o.abrirMesa(2, DOS) });
    const comanda = op.crearComanda(2);
    await pasar(op, 4);
    expect(tarjeta(2)).toHaveTextContent('Comanda lista · 4 min');
    await op.servicio.atenderComanda(comanda.id);
    await pasar(op, 8);
    expect(tarjeta(2)).toHaveTextContent('En cocina · 12 min');
    expect(tarjeta(2)).not.toHaveTextContent('Hace');
  });

  // @ac AC-30.12
  it('«3 de 4 listos» sólo mientras ordenan; con la ronda en cocina ya no hay conteo', async () => {
    const cuatro = [
      { alias: 'Ana', orden: 'lista' as const },
      { alias: 'Beto', orden: 'lista' as const },
      { alias: 'Sofía', orden: 'no_va_a_pedir' as const },
      { alias: 'Luis', orden: 'armando' as const },
    ];
    const { op } = await montar({ preparar: (o) => o.abrirMesa(2, cuatro) });
    expect(tarjeta(2)).toHaveTextContent('Ordenando · 3 de 4 listos');
    // @ac AC-50.34: ocupada dice cuántas personas hay también mientras ordenan.
    expect(tarjeta(2)).toHaveTextContent('4 personas');
    const comanda = op.crearComanda(2);
    await vi.waitFor(() => expect(botonDeMesa(2)).toHaveAccessibleName(/^Mesa 2, Comanda lista(\s·\s\d+\smin)?$/));
    expect(tarjeta(2)).not.toHaveTextContent('listos');
    expect(tarjeta(2)).toHaveTextContent('4 personas');
    // Servida: quienes estaban listos ya van en la ronda, así que no vuelve «Ordenando» (Luis confirmó para que saliera).
    op.miembros[idMesa(2)]![3]!.orden = 'enviada';
    await op.servicio.atenderComanda(comanda.id);
    await op.servicio.servirComanda(comanda.id);
    await vi.waitFor(() => expect(botonDeMesa(2)).toHaveAccessibleName(/^Mesa 2, Atendida(\s·\s\d+\smin)?$/));
    expect(tarjeta(2)).not.toHaveTextContent('listos');
  });
});

describe('los relojes van con la hora del servidor (AC-30.11)', () => {
  // @ac AC-30.11
  it('con el teléfono 45 min atrasado o adelantado, la tarjeta y el detalle dicen «Por limpiar · 3 min»', async () => {
    for (const desfase of [45 * 60_000, -45 * 60_000]) {
      const { u } = await montar({
        ahora: () => Date.now() - desfase,
        preparar: (o) => {
          o.abrirMesa(2, [{ alias: 'Ana', cuenta: 'pagada', consumo: 14500 }]);
          mesa(o, 2).pagada_en = new Date(Date.now() - desfase - 3 * 60_000).toISOString(); // con el reloj del servidor, no el del teléfono
        },
      });
      expect(tarjeta(2)).toHaveTextContent('Por limpiar · 3 min');
      await u.click(botonDeMesa(2));
      await screen.findByRole('heading', { name: 'Mesa 2' });
      expect(within(screen.getByRole('heading', { name: 'Mesa 2' }).parentElement!).getByText('Por limpiar · 3 min')).toBeInTheDocument();
      cleanup();
    }
  });
});

describe('el detalle dice lo mismo que la tarjeta', () => {
  const cabecera = () => screen.getByRole('heading', { name: 'Mesa 2' }).parentElement!;

  // @ac AC-30.12
  it('ordenando: la fase arriba y el conteo en el encabezado de los comensales', async () => {
    await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Ana', orden: 'lista' }, { alias: 'Beto' }]));
    expect(within(cabecera()).getByText('Ordenando')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Comensales · 1 de 2 listos' })).toBeInTheDocument();
  });

  // @ac AC-30.11
  // @ac AC-30.12
  it('«Atendida» con su sobremesa y el número de comensales', async () => {
    await montarMesa(2, (o) => {
      o.abrirMesa(2, DOS);
      mesa(o, 2).ultima_servida_en = hace(25);
    });
    expect(within(cabecera()).getByText('Atendida')).toBeInTheDocument();
    expect(within(cabecera()).getByText('Sobremesa · 25 min')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Comensales · 2' })).toBeInTheDocument();
    expect(screen.queryByText(/listos/)).toBeNull();
  });

  // @ac AC-30.11
  it('«Por limpiar · 3 min» y, al reabrir una cuenta cerrada, la sobremesa de antes', async () => {
    const { op, u } = await montarMesa(
      2,
      (o) => {
        o.abrirMesa(2, [{ alias: 'Ana', cuenta: 'cuenta_cerrada', consumo: 14500 }]);
        mesa(o, 2).cuenta_cerrada_en = hace(6);
        mesa(o, 2).ultima_servida_en = hace(30);
      },
      { rol: 'capitan' },
    );
    expect(within(cabecera()).getByText('Pagando · 6 min')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Reabrir la cuenta de Ana' }));
    await vi.waitFor(() => expect(within(cabecera()).getByText('Atendida')).toBeInTheDocument());
    expect(within(cabecera()).getByText('Sobremesa · 30 min')).toBeInTheDocument();
    expect(op.mesas[1]!.cuenta_cerrada_en).toBeNull();
  });

  // @ac AC-30.11
  it('cancelar la segunda ronda deja la mesa «Atendida» con la sobremesa de la primera', async () => {
    const { u } = await montarMesa(2, (o) => {
      o.abrirMesa(2, DOS);
      mesa(o, 2).ultima_servida_en = hace(18);
      o.crearComanda(2, [{ nombre: 'Flan de cajeta', cantidad: 1 }]);
    });
    expect(within(cabecera()).getByText('Comanda lista · 0 min')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Cancelar Flan de cajeta de Ana' }));
    await u.click(await screen.findByRole('button', { name: 'Cancelar el platillo' }));
    await vi.waitFor(() => expect(within(cabecera()).getByText('Atendida')).toBeInTheDocument());
    expect(within(cabecera()).getByText('Sobremesa · 18 min')).toBeInTheDocument();
  });
});
