import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA, crearServicioEntradaSimulado, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { crearServicioOrdenSimulado, PLATILLO_A } from '../../mocks/servicioOrdenSimulado';
import { avanzar, diferido, montarMesa, abrirCantidadYNota } from './utilesPrueba';
import { verMiOrden } from '../mesa/utilesPrueba';

/**
 * Una lectura de la mesa que salió antes de que terminara la última escritura no se pinta: se pide otra (T-4.69).
 * El servidor simulado retiene la respuesta ya armada, como una lectura que se quedó en la red.
 */
beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

/** `salio`: la lectura retenida sale durante el primer «Agregar» (lo normal) o ya terminado, por otra cosa de la mesa. */
async function conUnaLecturaRetenida(salio: 'durante' | 'despues' = 'durante') {
  const entrada = crearServicioEntradaSimulado({ linea: { modo: 'normal' } });
  const orden = crearServicioOrdenSimulado({ alCambiar: (o) => entrada.fijarMiOrden(o) });
  const real = entrada.servicio.estado;
  // La primera lectura que ya trae un platillo se arma en ese momento y llega cuando la prueba la suelta; las que salgan
  // después se quedan en la red hasta que la prueba las deje pasar.
  const vieja = diferido<void>();
  const siguientes = diferido<void>();
  const lecturas = { retenidas: 0, despues: 0, retener: salio === 'durante' };
  entrada.servicio.estado = async (etag, signal) => {
    if (lecturas.retenidas) {
      lecturas.despues += 1;
      await siguientes.promesa;
      return real(etag, signal);
    }
    const r = await real(etag, signal);
    if (lecturas.retener && !r.sinCambios && r.estado.mi_orden?.items.length) {
      lecturas.retenidas = 1;
      await vieja.promesa;
    }
    return r;
  };
  const m = await montarMesa(`/m/${CODIGO_SEMILLA}/platillo/${PLATILLO_A}`, { sims: { entrada, orden }, esperarMesa: false });
  await m.u.click(await screen.findByRole('button', { name: /^Agregar · / }));
  await screen.findByText('Agregado a tu orden');
  if (salio === 'despues') {
    await avanzar(1000);
    lecturas.retener = true;
    entrada.fijarCuentasEnLaMesa([]); // otra cosa cambia en la mesa
  }
  await waitFor(() => expect(lecturas.retenidas).toBe(1));
  const hoja = await verMiOrden(m.u);
  expect(await within(hoja).findByTestId('subtotal')).toHaveTextContent('$145.00');
  await abrirCantidadYNota(m.u, hoja);
  const soltarEscritura = orden.retener('cambiar');
  await m.u.click(within(hoja).getByRole('button', { name: 'Agregar uno de Guacamole de la casa' }));
  const pintado = () => within(hoja).getByTestId('subtotal').textContent;
  return { orden, soltarEscritura, vieja, siguientes, lecturas, pintado };
}

describe('una lectura que salió antes de que terminara la última escritura', () => {
  // @ac AC-11.4
  it('llega con la escritura en vuelo: no se pinta al terminar, y no se vuelve a pedir mientras tanto', async () => {
    const m = await conUnaLecturaRetenida();
    m.vieja.resolver();
    await avanzar(2000);
    expect(m.lecturas.despues).toBe(0); // espera a la escritura: nada de pedir en bucle
    m.soltarEscritura();
    await waitFor(() => expect(m.orden.orden()!.subtotal).toBe(290));
    await avanzar(1000);
    expect(m.pintado()).toBe('$290.00');
    expect(m.lecturas.despues).toBeGreaterThan(0); // se pidió otra
  });

  // @ac AC-11.4
  it('llega con la escritura en vuelo y la escritura falla: no se da por buena, se pide otra', async () => {
    const m = await conUnaLecturaRetenida('despues');
    m.orden.fallarUnaVez('cambiar', errorSimulado(503, 'SERVICIO_OCUPADO')); // sin escribir: el servidor no avisa de nada
    m.vieja.resolver();
    await avanzar(100);
    m.soltarEscritura();
    await avanzar(1000);
    expect(m.pintado()).toBe('$145.00');
    expect(m.lecturas.despues).toBeGreaterThan(0);
  });

  // @ac AC-11.4
  it('llega con la escritura ya contestada: tampoco se pinta', async () => {
    const m = await conUnaLecturaRetenida();
    m.soltarEscritura();
    await waitFor(() => expect(m.orden.orden()!.subtotal).toBe(290));
    await avanzar(100);
    m.vieja.resolver();
    await avanzar(1000);
    expect(m.pintado()).toBe('$290.00');
    expect(m.lecturas.despues).toBeGreaterThan(0);
  });
});
