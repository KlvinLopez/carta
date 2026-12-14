/**
 * Heredado de T-3.7 (hallado por la maestra al leer `usePiso.leerAhora`): las mesas y las comandas no pueden leerse a la
 * vez. Si un cambio confirma entre las dos lecturas, el teléfono guarda la versión nueva de las mesas con las comandas y
 * las llamadas viejas; el `cambio` de ese mismo evento trae la versión que ya tiene y el canal no vuelve a leer, así que
 * la llamada nueva no sale hasta el siguiente cambio del piso. Con las mesas primero y las comandas después, las
 * comandas nunca son más viejas que la versión guardada.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { avanzar, montar, ocultar, screen } from './utilesPrueba';

describe('la lectura del piso no deja las comandas más viejas que la versión', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('una llamada que llega entre la lectura de las comandas y la de las mesas sale con el cambio de su versión', async () => {
    const { op } = await montar({ rol: 'mesero' });
    await avanzar(50);
    expect(screen.queryByText('Mesa 1 llama')).toBeNull();

    // La siguiente lectura de las mesas espera a que el cambio confirme (en el servidor, el cambio cae entre las dos
    // lecturas de la base); la de las comandas, si sale a la vez, ve el piso de antes.
    const mesasOriginal = op.servicio.mesas;
    let soltarMesas = () => {};
    const compuerta = new Promise<void>((r) => (soltarMesas = r));
    op.servicio.mesas = async (...a) => {
      await compuerta;
      op.servicio.mesas = mesasOriginal;
      return mesasOriginal(...a);
    };

    // Una lectura **sin** versión anunciada (volver a primer plano; lo mismo tras una acción o en el modo degradado):
    // si la dispara un `cambio`, el canal repite la lectura a los 300 ms cuando la respuesta no trae la versión
    // anunciada, y eso tapa la carrera.
    ocultar(true);
    await avanzar(1100);
    ocultar(false);
    await avanzar(20);
    // El cambio confirma: una llamada nueva, sin aviso todavía.
    op.crearLlamada(1, false);
    soltarMesas();
    await avanzar(50);
    // Ahora llega el aviso de ese cambio, con la versión que el teléfono ya guardó al leer las mesas.
    op.linea.avisar(op.etagMesas());
    await avanzar(400);

    expect(await screen.findByText('Mesa 1 llama')).toBeTruthy();
  });
});
