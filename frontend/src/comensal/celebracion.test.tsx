import { screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA } from '../mocks/servicioEntradaSimulado';
import { avanzar, montarMesa } from './orden/utilesPrueba';
import { BARRA } from './mesa/utilesPrueba';

// T-4.11 (ronda de revisión): el confeti es de la pantalla entera, no sólo de `Celebracion`: se prueba con la mesa montada.
const RUTA = `/m/${CODIGO_SEMILLA}/menu`;
const fila = (estado: 'abierta' | 'atendida' | 'servida') => ({ id: '00000000-0000-4000-8000-0000000c0001', secuencia: 1, estado, creada_en: '2026-11-30T20:15:00Z' });
const hayConfeti = () => screen.queryByTestId('confeti') !== null;
/** El confeti vive 1.9 s: mirar sólo al final no lo vería. Se mira cada 100 ms durante `ms`. */
async function nuncaHayConfeti(ms: number) {
  for (let t = 0; t < ms; t += 100) {
    expect(hayConfeti()).toBe(false);
    await avanzar(100);
  }
}

function movimientoReducido(activo: boolean) {
  vi.stubGlobal('matchMedia', (consulta: string) => ({ matches: activo && consulta.includes('prefers-reduced-motion'), media: consulta, addEventListener: () => undefined, removeEventListener: () => undefined }));
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.localStorage.clear();
  movimientoReducido(false);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('el confeti sólo celebra lo que llega después de abrir', () => {
  it('abrir con el pago ya validado (una recarga) no celebra, ni cuando la cuenta termina de leerse', async () => {
    const { cuenta } = await montarMesa(RUTA, {
      esperarMesa: false,
      preparar: ({ cuenta: c }) => {
        c.cerrarPorPersonal('Marisol');
        c.validarPago('Marisol');
      },
    });
    await waitFor(() => expect(cuenta.llamadas.some((l) => l.metodo === 'obtener')).toBe(true));
    expect(hayConfeti()).toBe(false);
    await screen.findByRole('button', { name: /cuenta/i });
    await nuncaHayConfeti(2500);
  });

  it('el pago que se valida con la mesa abierta celebra una vez', async () => {
    // La ronda ya salió y se sirvió antes de cerrar la cuenta (fija: el simulador no inventa una ronda al cambiar de fase).
    const { cuenta, u } = await montarMesa(RUTA, { preparar: ({ entrada: e }) => e.fijarComandas([fila('servida')]) });
    await u.click(await screen.findByRole('button', { name: BARRA }));
    cuenta.cerrarPorPersonal('Marisol');
    await screen.findByRole('button', { name: /cuenta/i });
    await nuncaHayConfeti(500);
    cuenta.validarPago('Marisol');
    await waitFor(() => expect(hayConfeti()).toBe(true));
  });

  it('con la ronda en cocina que pasa a servida celebra', async () => {
    const { entrada } = await montarMesa(RUTA, { preparar: ({ entrada: e }) => e.fijarComandas([fila('atendida')]) });
    await nuncaHayConfeti(1500);
    entrada.fijarComandas([fila('servida')]);
    await waitFor(() => expect(hayConfeti()).toBe(true));
  });

  it('abrir con la ronda ya servida no celebra', async () => {
    await montarMesa(RUTA, { preparar: ({ entrada: e }) => e.fijarComandas([fila('servida')]) });
    await nuncaHayConfeti(2500);
  });

  it('con prefers-reduced-motion: reduce la ronda servida no monta el confeti', async () => {
    movimientoReducido(true);
    const { entrada, u } = await montarMesa(RUTA, { preparar: ({ entrada: e }) => e.fijarComandas([fila('atendida')]) });
    entrada.fijarComandas([fila('servida')]);
    await u.click(screen.getByRole('button', { name: BARRA }));
    await screen.findByText('Servida'); // la ronda sí llegó; sólo falta el confeti
    await nuncaHayConfeti(1000);
  });
});
