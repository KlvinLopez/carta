import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { idComanda, type OpSimulado } from '../mocks/servicioOpSimulado';
import type { Alerta } from './alerta';
import { avanzar, entrarConPin, montar, montarMesa, screen } from './utilesPrueba';

/**
 * Los casos en que algo nuevo se ve en la app del personal y la app **no pide** el sonido (T-4.135). Se buscaron porque un
 * iPhone de verdad no sonaba y su página de prueba, con el mismo `alerta.ts`, sí. Cada uno termina con el control: la
 * comanda siguiente, con la app abierta, sí lo pide.
 */
beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
});
afterEach(() => vi.useRealTimers());

const mesaCon = (numero: number, fase: string) => screen.findByRole('button', { name: new RegExp(`^Mesa ${numero}, ${fase}`) });

async function laSiguienteSiSuena(op: OpSimulado, alerta: { sonar: ReturnType<typeof vi.fn<Alerta['sonar']>> }) {
  const antes = alerta.sonar.mock.calls.length;
  op.crearComanda(4);
  await avanzar(1000);
  expect(alerta.sonar).toHaveBeenCalledTimes(antes + 1);
}

describe('se ve algo nuevo y la app no pide el sonido', () => {
  // @ac AC-13.2
  it('la página se volvió a cargar en la mesa: la comanda que llegó mientras tanto está ahí y no suena', async () => {
    const { op, alerta } = await montarMesa(3, (o) => void o.crearComanda(3));
    expect(await screen.findByRole('button', { name: 'Atender' })).toBeInTheDocument();
    await avanzar(5000);
    expect(alerta.sonar).not.toHaveBeenCalled();
    await laSiguienteSiSuena(op, alerta);
  });

  // @ac AC-13.2
  it('alguien volvió a escribir su PIN: lo que llegó con los nombres en pantalla se ve y no suena', async () => {
    const { op, alerta, u } = await montar();
    await u.click(screen.getByRole('button', { name: 'Cambiar de persona' }));
    await screen.findByRole('heading', { name: '¿Quién eres?' });
    op.crearComanda(2);
    await entrarConPin(u, 'Luis Ortega');
    await mesaCon(2, 'Comanda lista');
    await avanzar(5000);
    expect(alerta.sonar).not.toHaveBeenCalled();
    await laSiguienteSiSuena(op, alerta);
  });

  // @ac AC-13.2
  it('otra persona, o el dueño en «Pedidos», la atendió antes de que esta pantalla la leyera', async () => {
    const { op, alerta } = await montar();
    op.silenciarAvisos();
    const c = op.crearComanda(3);
    await op.comoDueno(() => op.servicio.atenderComanda(c.id));
    op.silenciarAvisos(false);
    op.entraron(3, 0); // el aviso que por fin llega
    await mesaCon(3, 'En cocina');
    expect(alerta.sonar).not.toHaveBeenCalled();
    await laSiguienteSiSuena(op, alerta);
  });

  // @ac AC-12.2
  // @ac AC-13.2
  it('se sentaron, piden y confirma una de dos personas: la mesa cambia y no hay comanda; suena cuando sale la ronda', async () => {
    const { op, alerta } = await montar();
    op.abrirMesa(1, [{ alias: 'Ana', orden: 'armando' }, { alias: 'Beto', orden: 'armando' }]);
    op.entraron(1, 0);
    await avanzar(1000);
    expect(screen.getByRole('button', { name: /^Mesa 1,/ })).not.toHaveAccessibleName(/Libre/);
    op.abrirMesa(1, [{ alias: 'Ana', orden: 'lista' }, { alias: 'Beto', orden: 'armando' }]);
    op.entraron(1, 0);
    expect((await mesaCon(1, 'Ordenando')).closest('[data-estado]')).toHaveTextContent('Ordenando · 1 de 2 listos');
    expect(alerta.sonar).not.toHaveBeenCalled();
    op.crearComanda(1);
    await mesaCon(1, 'Comanda lista');
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
  });

  // @ac AC-13.2
  it('avisaron que ya pagaron: se ve y no suena', async () => {
    const { op, alerta } = await montar();
    op.abrirMesa(2, [{ alias: 'Ana', cuenta: 'cuenta_cerrada', consumo: 14500, avisoPagado: true }]);
    op.entraron(2, 0);
    await avanzar(1000);
    expect(screen.getByRole('button', { name: /^Mesa 2,/ })).toHaveAccessibleName(/Pagando/);
    expect(alerta.sonar).not.toHaveBeenCalled();
    await laSiguienteSiSuena(op, alerta);
  });
});

describe('y por el camino de P1 sí lo pide', () => {
  // @ac AC-13.2
  it('con la mesa abierta y la hoja de «Dar entrada» encima, varios minutos sin tocar nada', async () => {
    const { op, alerta, u } = await montarMesa(1, () => undefined);
    await u.click(await screen.findByRole('button', { name: 'Dar entrada' }));
    await screen.findByLabelText(/^Cifras de la llave: /);
    await avanzar(5 * 60_000);
    op.entraron(1, 1);
    await avanzar(60_000);
    expect(alerta.sonar).not.toHaveBeenCalled();
    const c = op.crearComanda(1);
    expect(c.id).toBe(idComanda(11));
    await avanzar(1000);
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
  });
});
