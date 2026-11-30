import { describe, expect, it } from 'vitest';

import { validador } from '../../admin/gestion/utilesContrato';
import { ESTADOS_POR_FASE } from '../../mocks/estadosPorFase';
import { faseDeMesa, intervaloPorFase } from './fase';

describe('fase de la mesa para el modo degradado', () => {
  it('los estados simulados de cada fase cumplen el contrato SesionEstado (Ajv contra mocks/openapi.json)', () => {
    const comprobar = validador('SesionEstado');
    for (const { estado } of ESTADOS_POR_FASE) {
      const r = comprobar(estado);
      expect(r.valido, r.errores).toBe(true);
    }
  });

  it.each(ESTADOS_POR_FASE.map((e) => [e.nombre, e.fase, e.estado] as const))('%s → %s', (_n, fase, estado) => {
    expect(faseDeMesa(estado)).toBe(fase);
  });

  // @ac AC-40.5
  it('3 s armando y con la cuenta cerrada, 12 s esperando la comanda, 45 s servida, nada con su cuenta pagada', () => {
    const por = Object.fromEntries(ESTADOS_POR_FASE.map((e) => [e.nombre, intervaloPorFase(e.estado)]));
    expect(por['armando']).toBe(3000);
    expect(por['listo, esperando a los demás']).toBe(3000);
    expect(por['su cuenta cerrada']).toBe(3000);
    expect(por['comanda abierta']).toBe(12_000);
    expect(por['comanda atendida']).toBe(12_000);
    expect(por['servida']).toBe(45_000);
    expect(por['servida y armando otra ronda']).toBe(3000);
    expect(por['su cuenta pagada']).toBeNull();
    expect(intervaloPorFase(null)).toBe(3000);
  });

  // @ac AC-40.5
  it('armar otra ronda va antes que esperar la comanda: 3 s aunque la anterior siga abierta o atendida', () => {
    const por = Object.fromEntries(ESTADOS_POR_FASE.map((e) => [e.nombre, intervaloPorFase(e.estado)]));
    expect(por['comanda atendida y armando otra ronda']).toBe(3000);
    expect(por['comanda abierta y otro miembro armando otra ronda']).toBe(3000);
  });
});
