import { screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA } from '../../mocks/servicioEntradaSimulado';
import { crearServicioEntradaSimulado } from '../../mocks/servicioEntradaSimulado';
import { montarMesa } from '../orden/utilesPrueba';
import { CIFRAS, SECRETO } from './utilesPrueba';
import { pasaElFrenoDelAviso } from './utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

const LA_CEIBA = { nombre: 'La Ceiba', slug: 'la-ceiba' };

/** Un comensal que ya está en la mesa 7 (tiene el pase) y abre `/m/mesa`. */
async function conPase() {
  const entrada = crearServicioEntradaSimulado({ modo: 'llave', linea: { modo: 'normal' } });
  entrada.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 4 });
  await entrada.servicio.unirse({ codigo: CODIGO_SEMILLA, cifras: CIFRAS, minutosMenu: 0, orden: [] }, 'k');
  return entrada;
}

describe('«Seguir en la mesa N» vuelve con el pase, sin código (A5, AC-34.1)', () => {
  // @ac AC-34.1
  it('/m/mesa lee la mesa con la cookie: sin `ver`, sin `entrar` y sin ningún código', async () => {
    const sim = await conPase();
    await montarMesa('/m/mesa', { sims: { entrada: sim, orden: undefined as never }, pase: { restaurante: LA_CEIBA }, esperarMesa: false });
    expect(await screen.findByRole('heading', { name: 'Estás en la mesa 7' })).toBeInTheDocument();
    const metodos = sim.llamadas.map((l) => l.metodo);
    expect(metodos).not.toContain('ver');
    expect(metodos).not.toContain('entrar');
    expect(metodos).toContain('estado');
  });

  // @ac AC-34.1
  it('con la entrada recién hecha (/m/llave) no pregunta nada: ya sabe quién es y en qué mesa', async () => {
    const sim = await conPase();
    const entrada = await sim.servicio.entrar(CODIGO_SEMILLA);
    const antes = sim.llamadas.length;
    await montarMesa('/m/mesa', { sims: { entrada: sim, orden: undefined as never }, pase: { entrada }, esperarMesa: false });
    expect(await screen.findByRole('heading', { name: 'Estás en la mesa 7' })).toBeInTheDocument();
    expect(sim.llamadas.slice(antes).map((l) => l.metodo)).not.toContain('entrar');
  });

  // @ac AC-34.1
  it('sin pase que sirva dice que su lugar venció y que escanee el QR de su mesa', async () => {
    const sim = await conPase();
    sim.expirarToken();
    await montarMesa('/m/mesa', { sims: { entrada: sim, orden: undefined as never }, pase: { restaurante: LA_CEIBA }, esperarMesa: false });
    expect(await screen.findByRole('heading', { name: 'Tu lugar en la mesa venció' })).toBeInTheDocument();
    expect(screen.getByText(/Escanea el QR de tu mesa/)).toBeInTheDocument();
  });
});

describe('lo que `/m/llave` dejó sin subir (AC-42.6)', () => {
  // @ac AC-42.6
  it('se dice una vez, con el nombre de cada platillo, y se cierra', async () => {
    const sim = await conPase();
    const entrada = await sim.servicio.entrar(CODIGO_SEMILLA);
    const { u } = await montarMesa('/m/mesa', { sims: { entrada: sim, orden: undefined as never }, pase: { entrada }, noSubieron: ['Guacamole de la casa', 'Tostadas de atún'], esperarMesa: false });
    expect(await screen.findByText(/No pudimos subir a tu orden: Guacamole de la casa, Tostadas de atún/)).toBeInTheDocument();
    await pasaElFrenoDelAviso();
    await u.click(screen.getByRole('button', { name: 'Entendido' }));
    expect(screen.queryByText(/No pudimos subir a tu orden/)).toBeNull();
  });
});
