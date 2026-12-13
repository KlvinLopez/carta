import { describe, expect, it } from 'vitest';

import type { ComandaOp } from './servicio';
import { crearServicioOpSimulado } from '../mocks/servicioOpSimulado';
import { comandaEnCurso, estadoVisual, minutosDesde, textoMinutos } from './estado';

describe('estado visual de la mesa', () => {
  const base = crearServicioOpSimulado().mesas[1]!;
  const con = (parche: Partial<typeof base>) => ({ ...base, ...parche });
  const comanda = (estado: 'abierta' | 'atendida' | 'servida') => ({ id: 'c', secuencia: 1, estado, creada_en: '2026-12-06T10:00:00Z' });

  // @ac AC-28.1
  it('libre, armando, lista (comanda abierta), atendida, cuenta cerrada y pagada', () => {
    expect(estadoVisual(con({ estado: 'libre' }))).toBe('libre');
    expect(estadoVisual(con({ ultima_comanda: null }))).toBe('abierta');
    expect(estadoVisual(con({ platillos_sin_confirmar: true }))).toBe('armando');
    expect(estadoVisual(con({ ultima_comanda: comanda('abierta') }))).toBe('lista');
    expect(estadoVisual(con({ ultima_comanda: comanda('atendida') }))).toBe('en_cocina');
    expect(estadoVisual(con({ ultima_comanda: comanda('servida') }))).toBe('atendida');
    expect(estadoVisual(con({ ultima_comanda: comanda('servida'), platillos_sin_confirmar: true }))).toBe('armando');
    // Una comanda pendiente manda sobre la cuenta cerrada y la pagada (decisión del 7 de diciembre).
    expect(estadoVisual(con({ estado: 'cuenta_cerrada', ultima_comanda: comanda('abierta') }))).toBe('lista');
    expect(estadoVisual(con({ estado: 'pagada', ultima_comanda: comanda('atendida') }))).toBe('en_cocina');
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

describe('estado de la mesa con las comandas pendientes de su sesión viva', () => {
  const op = crearServicioOpSimulado();
  const mesa = { ...op.mesas[2]!, estado: 'abierta' as const, sesion_id: 'sesion-1' };
  const comanda = (secuencia: number, estado: ComandaOp['estado'], creada_en: string, sesion_id = 'sesion-1'): ComandaOp =>
    ({ id: `c${secuencia}-${sesion_id}`, mesa_id: mesa.id, sesion_id, secuencia, estado, creada_en }) as ComandaOp;
  const ultima = (c: ComandaOp) => ({ id: c.id, secuencia: c.secuencia, estado: c.estado, creada_en: c.creada_en });

  // @ac AC-28.1
  it('una ronda abierta no se esconde detrás de una posterior ya servida; el tiempo es el de la abierta', () => {
    const r1 = comanda(1, 'abierta', '2026-12-06T10:00:00Z');
    const r2 = comanda(2, 'servida', '2026-12-06T10:20:00Z');
    const m = { ...mesa, ultima_comanda: ultima(r2) };
    // Sin las comandas (aún no llegaron) se usa la última, como antes.
    expect(estadoVisual(m)).toBe('atendida');
    expect(estadoVisual(m, [r1, r2])).toBe('lista');
    expect(comandaEnCurso(m, [r1, r2])?.creada_en).toBe(r1.creada_en);
  });

  // @ac AC-28.1
  it('abierta y atendida a la vez es «Comanda lista»; sólo atendidas, «Atendida»', () => {
    const r1 = comanda(1, 'abierta', '2026-12-06T10:00:00Z');
    const r2 = comanda(2, 'atendida', '2026-12-06T10:20:00Z');
    const m = { ...mesa, ultima_comanda: ultima(r2) };
    expect(estadoVisual(m, [r1, r2])).toBe('lista');
    expect(estadoVisual(m, [r2])).toBe('en_cocina');
    expect(comandaEnCurso(m, [r2])?.creada_en).toBe(r2.creada_en);
    // Entre dos abiertas manda la más reciente.
    const r3 = comanda(3, 'abierta', '2026-12-06T10:30:00Z');
    expect(comandaEnCurso(m, [r1, r3])?.creada_en).toBe(r3.creada_en);
  });

  // @ac AC-28.1
  it('una comanda pendiente de otra sesión de la misma mesa no cambia el estado', () => {
    const ajena = comanda(1, 'abierta', '2026-12-06T10:00:00Z', 'sesion-vieja');
    const m = { ...mesa, ultima_comanda: ultima(ajena) };
    expect(estadoVisual(m, [ajena])).toBe('abierta');
    expect(comandaEnCurso(m, [ajena])).toBeNull();
    expect(estadoVisual({ ...m, sesion_id: null, estado: 'libre' }, [ajena])).toBe('libre');
  });
});
