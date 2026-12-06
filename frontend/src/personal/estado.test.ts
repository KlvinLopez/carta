import { describe, expect, it } from 'vitest';

import { crearServicioOpSimulado } from '../mocks/servicioOpSimulado';
import { comandaEnCurso, estadoVisual, minutosDesde, textoMinutos } from './estado';

describe('estado visual de la mesa', () => {
  const base = crearServicioOpSimulado().mesas[1]!;
  const con = (parche: Partial<typeof base>) => ({ ...base, ...parche });
  const comanda = (estado: 'abierta' | 'atendida' | 'servida') => ({ id: 'c', secuencia: 1, estado, creada_en: '2026-12-06T10:00:00Z' });

  // @ac AC-28.1
  it('libre, armando, lista (comanda abierta), atendida, cuenta cerrada y pagada', () => {
    expect(estadoVisual(con({ estado: 'libre' }))).toBe('libre');
    expect(estadoVisual(con({ ultima_comanda: null }))).toBe('armando');
    expect(estadoVisual(con({ ultima_comanda: comanda('abierta') }))).toBe('lista');
    expect(estadoVisual(con({ ultima_comanda: comanda('atendida') }))).toBe('atendida');
    expect(estadoVisual(con({ ultima_comanda: comanda('servida') }))).toBe('armando');
    expect(estadoVisual(con({ estado: 'cuenta_cerrada' }))).toBe('cuenta_cerrada');
    expect(estadoVisual(con({ estado: 'pagada' }))).toBe('pagada');
  });

  it('el tiempo corre sólo con la comanda sin servir', () => {
    expect(comandaEnCurso(con({ ultima_comanda: comanda('abierta') }))).not.toBeNull();
    expect(comandaEnCurso(con({ ultima_comanda: comanda('servida') }))).toBeNull();
    expect(comandaEnCurso(con({ ultima_comanda: null }))).toBeNull();
  });
});

describe('minutos desde la comanda, calculados en el teléfono', () => {
  const t0 = Date.parse('2026-12-06T10:00:00Z');
  it('enteros, sin negativos y con texto en español', () => {
    expect(minutosDesde('2026-12-06T09:56:30Z', t0)).toBe(3);
    expect(minutosDesde('2026-12-06T10:05:00Z', t0)).toBe(0);
    expect(minutosDesde(null, t0)).toBeNull();
    expect(minutosDesde('no es una fecha', t0)).toBeNull();
    expect(textoMinutos(0)).toBe('Hace menos de 1 min');
    expect(textoMinutos(4)).toBe('Hace 4 min');
    expect(textoMinutos(75)).toBe('Hace 1 h 15 min');
    expect(textoMinutos(null)).toBe('');
  });
});
