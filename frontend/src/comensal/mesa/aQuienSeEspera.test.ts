import { describe, expect, it } from 'vitest';

import type { SesionEstado } from '../entrada/servicio';
import { aQuienSeEspera, hayQueContar } from './aQuienSeEspera';

type Miembro = SesionEstado['miembros'][number];
const algo = [{ platillo_id: 'p1', nombre: 'Flan', cantidad: 1, notas: null }];
const de = (alias: string, estado: Miembro['estado'] = 'armando', items: Miembro['items'] = null) =>
  ({ id: alias, alias, color_avatar: '#000000', rol: 'miembro', estado, items }) as Miembro;
/** La mesa con estos miembros; la persona del teléfono es «yo». */
const mesa = (miembros: Miembro[], rondas = 0): SesionEstado =>
  ({ yo: 'yo', miembros, comandas: Array.from({ length: rondas }, (_, i) => ({ id: `c${i}` })), total_miembros: miembros.length, listos: 0 }) as unknown as SesionEstado;
const yo = (estado: Miembro['estado'] = 'armando', items: Miembro['items'] = null) => ({ ...de('yo', estado, items), alias: 'Ana' });
/** Los nombres numerados llevan un espacio duro antes del círculo. */
const plano = (s: string | null) => s?.replaceAll('\u00a0', ' ') ?? null;

describe('a quién se espera', () => {
  // @ac AC-50.9
  it('en la primera orden, quien no ha confirmado; «tú» va al final aunque sea la primera de la mesa', () => {
    const e = mesa([yo(), de('Beto', 'listo'), de('Carla')]);
    expect(aQuienSeEspera(e)).toEqual({ ids: ['Carla', 'yo'], frase: 'Faltan Carla y tú', otros: 'Carla' });
  });

  // @ac AC-50.9
  it('en singular: una sola persona, o sólo tú; y nadie cuando ya confirmaron todos', () => {
    expect(aQuienSeEspera(mesa([yo('listo'), de('Carla')]))).toEqual({ ids: ['Carla'], frase: 'Falta Carla', otros: 'Carla' });
    expect(aQuienSeEspera(mesa([yo(), de('Carla', 'listo')]))).toEqual({ ids: ['yo'], frase: 'Faltas tú', otros: null });
    expect(aQuienSeEspera(mesa([yo('listo'), de('Carla', 'listo')]))).toEqual({ ids: [], frase: null, otros: null });
  });

  // @ac AC-50.11
  it('desde la segunda orden sólo detiene quien agregó algo y no ha confirmado (AC-29.2)', () => {
    const e = mesa([yo(), de('Beto', 'armando', []), de('Carla', 'armando', algo), de('Dani')], 1);
    expect(aQuienSeEspera(e)).toEqual({ ids: ['Carla'], frase: 'Falta Carla', otros: 'Carla' });
  });

  // @ac AC-50.9
  it('quien no está pidiendo no detiene: cuenta cerrada, pagada, en la mesa o un estado que no se conoce', () => {
    const e = mesa([yo('listo'), de('B', 'cuenta_cerrada'), de('C', 'pagada'), de('D', 'flotante', algo), de('E', 'retirado' as Miembro['estado'])]);
    expect(aQuienSeEspera(e).ids).toEqual([]);
  });

  // @ac AC-50.11
  it('dos personas con el mismo nombre se numeran como en el resto de la mesa', () => {
    const e = mesa([yo('listo'), { ...de('b1'), alias: 'Beto' }, { ...de('b2'), alias: 'Beto' }]);
    const r = aQuienSeEspera(e);
    expect(plano(r.frase)).toBe('Faltan Beto ●1 y Beto ●2');
    expect(plano(r.otros)).toBe('Beto ●1 y Beto ●2');
  });

  // @ac AC-50.9
  it('tres se nombran; con más ya no caben y se dice cuántos', () => {
    const tres = mesa([yo(), de('Beto'), de('Carla')]);
    expect(aQuienSeEspera(tres).frase).toBe('Faltan Beto, Carla y tú');
    const cinco = mesa([yo(), de('Beto'), de('Carla'), de('Dani'), de('Eli')]);
    expect(aQuienSeEspera(cinco)).toEqual({ ids: ['Beto', 'Carla', 'Dani', 'Eli', 'yo'], frase: 'Faltan 4 y tú', otros: '4 personas' });
    expect(aQuienSeEspera(mesa([yo('listo'), de('Beto'), de('Carla'), de('Dani'), de('Eli')])).frase).toBe('Faltan 4');
  });

  // @ac AC-11.6
  it('salida la ronda ya no hay qué contar hasta que alguien agrega algo', () => {
    expect(hayQueContar(mesa([yo(), de('Beto')]))).toBe(true);
    expect(hayQueContar(mesa([yo('armando', []), de('Beto')], 1))).toBe(false);
    expect(hayQueContar(mesa([yo(), de('Beto', 'armando', algo)], 1))).toBe(true);
  });
});
