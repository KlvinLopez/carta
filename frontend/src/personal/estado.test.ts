import { describe, expect, it } from 'vitest';

import type { ComandaOp, MesaOp } from './servicio';
import { crearServicioOpSimulado } from '../mocks/servicioOpSimulado';
import { comandaEnCurso, estadoVisual, faseDe, minutosDesde, rotulosDeFase, textoMinutos } from './estado';

describe('estado visual de la mesa', () => {
  const base = { ...crearServicioOpSimulado().mesas[1]!, listos: 0 };
  const con = (parche: Partial<typeof base>) => ({ ...base, ...parche });
  const comanda = (estado: 'abierta' | 'atendida' | 'servida') => ({ id: 'c', secuencia: 1, estado, creada_en: '2026-12-06T10:00:00Z' });

  // @ac AC-28.1
  it('libre, armando, lista (comanda abierta), atendida, cuenta cerrada y pagada', () => {
    expect(estadoVisual(con({ estado: 'libre' }))).toBe('libre');
    expect(estadoVisual(con({ ultima_comanda: null }))).toBe('abierta');
    expect(estadoVisual(con({ platillos_sin_confirmar: true }))).toBe('armando');
    expect(estadoVisual(con({ listos: 1 }))).toBe('armando');
    expect(estadoVisual(con({ ultima_comanda: comanda('abierta') }))).toBe('lista');
    expect(estadoVisual(con({ ultima_comanda: comanda('atendida') }))).toBe('en_cocina');
    expect(estadoVisual(con({ ultima_comanda: comanda('servida'), ultima_servida_en: '2026-12-06T10:10:00Z' }))).toBe('atendida');
    expect(estadoVisual(con({ ultima_comanda: comanda('servida'), ultima_servida_en: '2026-12-06T10:10:00Z', platillos_sin_confirmar: true }))).toBe('armando');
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
    const m = { ...mesa, ultima_comanda: ultima(r2), ultima_servida_en: r2.creada_en };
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

/** Los centavos no importan: lo que se prueba es qué dice la mesa (estado, comandas y cuentas → nombre y reloj). */
describe('el nombre de la fase y su reloj, caso por caso (AC-30.10, AC-30.11, AC-30.12)', () => {
  const AHORA = Date.parse('2026-12-22T22:35:00Z');
  const hace = (min: number) => new Date(AHORA - min * 60_000).toISOString();
  const base = {
    ...crearServicioOpSimulado().mesas[1]!,
    estado: 'abierta' as MesaOp['estado'],
    sesion_id: 'sesion-1',
    comensales: 4,
    listos: 0,
    platillos_sin_confirmar: false,
    ultima_comanda: null as MesaOp['ultima_comanda'],
  };
  const c = (secuencia: number, estado: ComandaOp['estado'], creada: number): ComandaOp =>
    ({ id: `c${secuencia}`, mesa_id: base.id, sesion_id: 'sesion-1', secuencia, estado, creada_en: hace(creada) }) as ComandaOp;
  type Caso = [caso: string, mesa: Partial<MesaOp>, comandas: ComandaOp[], chip: string, aparte: string | null];
  const N = '\u00a0'; // el dato no se parte en dos renglones, ni un renglón empieza con «·»
  const CASOS: Caso[] = [
    ['sin gente', { estado: 'libre', sesion_id: null, comensales: 0 }, [], 'Libre', null],
    ['nadie pide todavía', {}, [], 'Ocupada', null],
    ['alguien con platillos sin confirmar', { platillos_sin_confirmar: true }, [], `Ordenando${N}· 0${N}de${N}4${N}listos`, null],
    ['alguien ya listo en una ronda que no ha salido', { listos: 3 }, [], `Ordenando${N}· 3${N}de${N}4${N}listos`, null],
    ['la ronda salió y nadie la atiende', {}, [c(1, 'abierta', 4)], `Comanda lista${N}· 4${N}min`, null],
    ['la cocina la tiene', {}, [c(1, 'atendida', 12)], `En cocina${N}· 12${N}min`, null],
    ['una sin atender y otra en la cocina', {}, [c(1, 'atendida', 30), c(2, 'abierta', 2)], `Comanda lista${N}· 2${N}min`, null],
    ['en cocina aunque otra ya se sirvió', { ultima_servida_en: hace(20) }, [c(2, 'atendida', 7)], `En cocina${N}· 7${N}min`, null],
    ['todo servido', { ultima_servida_en: hace(25) }, [], 'Atendida', `Sobremesa${N}· 25${N}min`],
    ['la segunda ronda se canceló', { ultima_servida_en: hace(25), ultima_comanda: { id: 'c2', secuencia: 2, estado: 'cancelada', creada_en: hace(3) } }, [], 'Atendida', `Sobremesa${N}· 25${N}min`],
    ['piden algo más tras la sobremesa', { ultima_servida_en: hace(25), platillos_sin_confirmar: true }, [], `Ordenando${N}· 0${N}de${N}4${N}listos`, null],
    ['todas las cuentas cerradas', { estado: 'cuenta_cerrada', cuenta_cerrada_en: hace(6), ultima_servida_en: hace(30) }, [], `Pagando${N}· 6${N}min`, null],
    ['todas cerradas y una comanda sin atender', { estado: 'cuenta_cerrada', cuenta_cerrada_en: hace(6) }, [c(1, 'abierta', 8)], `Comanda lista${N}· 8${N}min`, null],
    ['todas cerradas y una comanda en la cocina', { estado: 'cuenta_cerrada', cuenta_cerrada_en: hace(6) }, [c(1, 'atendida', 9)], `En cocina${N}· 9${N}min`, null],
    ['se reabrió tras cerrarlas todas', { estado: 'abierta', cuenta_cerrada_en: null, ultima_servida_en: hace(40) }, [], 'Atendida', `Sobremesa${N}· 40${N}min`],
    ['todas cerradas con alguien que ya estaba listo', { estado: 'cuenta_cerrada', cuenta_cerrada_en: hace(6), listos: 1 }, [], `Pagando${N}· 6${N}min`, null],
    ['pagada con platillos que nadie confirmó', { estado: 'pagada', pagada_en: hace(3), platillos_sin_confirmar: true }, [], `Por limpiar${N}· 3${N}min`, null],
    ['todos los pagos validados', { estado: 'pagada', pagada_en: hace(3), cuenta_cerrada_en: hace(20) }, [], `Por limpiar${N}· 3${N}min`, null],
    ['pagada con algo aún en la cocina', { estado: 'pagada', pagada_en: hace(3) }, [c(1, 'atendida', 15)], `En cocina${N}· 15${N}min`, null],
    [
      'servidor de antes, sin la hora: la última comanda servida es «Atendida», sin reloj',
      { ultima_servida_en: undefined, ultima_comanda: { id: 'c1', secuencia: 1, estado: 'servida', creada_en: hace(30) } },
      [],
      'Atendida',
      null,
    ],
    ['servidor de antes, sin la hora y sin comandas', { ultima_servida_en: undefined }, [], 'Ocupada', null],
    [
      'servidor de antes, sin la hora y con la última cancelada',
      { ultima_servida_en: undefined, ultima_comanda: { id: 'c2', secuencia: 2, estado: 'cancelada', creada_en: hace(3) } },
      [],
      'Ocupada',
      null,
    ],
    ['el servidor de ahora dice que no se ha servido nada', { ultima_servida_en: null, ultima_comanda: { id: 'c1', secuencia: 1, estado: 'servida', creada_en: hace(30) } }, [], 'Ocupada', null],
    ['pasó más de una hora', { estado: 'pagada', pagada_en: hace(125) }, [], `Por limpiar${N}· 125${N}min`, null],
    // Sin hora, con una hora que no se entiende o en el futuro: nunca «NaN» ni un número negativo.
    ['pagando sin hora', { estado: 'cuenta_cerrada' }, [], 'Pagando', null],
    ['por limpiar con una hora ilegible', { estado: 'pagada', pagada_en: 'ayer' }, [], 'Por limpiar', null],
    ['pagando con una hora en el futuro', { estado: 'cuenta_cerrada', cuenta_cerrada_en: hace(-9) }, [], `Pagando${N}· 0${N}min`, null],
    ['en cocina con una hora en el futuro', {}, [c(1, 'atendida', -5)], `En cocina${N}· 0${N}min`, null],
  ];

  // @ac AC-30.10
  // @ac AC-30.11
  // @ac AC-30.12
  it.each(CASOS)('%s', (_caso, parche, comandas, chip, aparte) => {
    const mesa = { ...base, ...parche };
    const rotulos = rotulosDeFase(faseDe(mesa, comandas, AHORA), mesa);
    expect(rotulos).toEqual({ chip, aparte });
  });

  // @ac AC-30.12
  it('el conteo sólo sale en «Ordenando»: en las demás fases no hay «listos» en el rótulo', () => {
    for (const [, parche, comandas] of CASOS) {
      const mesa = { ...base, listos: 3, ...parche };
      const fase = faseDe(mesa, comandas, AHORA);
      expect(rotulosDeFase(fase, mesa).chip.includes('listos')).toBe(fase.estado === 'armando');
    }
  });

  // @ac AC-30.11
  it('un rótulo sin conteo (el encabezado del detalle) dice la fase y su reloj', () => {
    const mesa = { ...base, listos: 3 };
    expect(rotulosDeFase(faseDe(mesa, [], AHORA)).chip).toBe('Ordenando');
    expect(rotulosDeFase(faseDe({ ...base, estado: 'pagada', pagada_en: hace(3) }, [], AHORA)).chip).toBe(`Por limpiar${N}· 3${N}min`);
  });
});
