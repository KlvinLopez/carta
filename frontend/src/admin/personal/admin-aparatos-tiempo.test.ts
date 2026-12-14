import { describe, expect, it } from 'vitest';

import { fechaDe, haceCuanto, SIN_FECHA, venceDe } from './tiempoAparatos';

const AHORA = Date.parse('2026-12-13T12:00:00Z');
const hace = (ms: number) => new Date(AHORA - ms).toISOString();
const S = 1000;
const MIN = 60 * S;
const H = 60 * MIN;

describe('tiempo de los aparatos', () => {
  it('haceCuanto en los bordes', () => {
    expect(haceCuanto(hace(59 * S), AHORA)).toBe('hace un momento');
    expect(haceCuanto(hace(60 * S), AHORA)).toBe('hace 1 min');
    expect(haceCuanto(hace(59 * MIN + 59 * S), AHORA)).toBe('hace 59 min');
    expect(haceCuanto(hace(H), AHORA)).toBe('hace 1 h');
    expect(haceCuanto(hace(24 * H - S), AHORA)).toBe('hace 23 h');
    expect(haceCuanto(hace(24 * H), AHORA)).toBe('hace 1 día');
    expect(haceCuanto(hace(48 * H), AHORA)).toBe('hace 2 días');
    expect(haceCuanto(new Date(AHORA + 5 * MIN).toISOString(), AHORA)).toBe('hace un momento');
  });

  it('fechaDe y venceDe pintan el día y la hora tal cual, en la zona dada (sin sumar nada)', () => {
    expect(fechaDe('2026-12-01T15:00:00Z', 'America/Mexico_City')).toBe('1 de diciembre');
    expect(venceDe('2026-12-16T11:57:00Z', 'America/Mexico_City')).toBe('miércoles, 16 de diciembre, 5:57 a.m.');
    expect(venceDe('2026-12-16T11:57:00Z', 'UTC')).toBe('miércoles, 16 de diciembre, 11:57 a.m.');
  });

  it('una fecha inválida se pinta «—» y no lanza', () => {
    expect(fechaDe('x')).toBe(SIN_FECHA);
    expect(venceDe('')).toBe(SIN_FECHA);
    expect(haceCuanto('basura', AHORA)).toBe(SIN_FECHA);
  });
});
