import { beforeEach, describe, expect, it } from 'vitest';

import { CADUCIDAD_CIERRE_MS, crearAlmacenCierre } from './almacenCierre';

const PREFIJO = 'carta:cierre:v1:';
const marca = { en: '2026-12-07T21:00:00Z', visto: true, sinPedir: false };

beforeEach(() => window.localStorage.clear());

function montar(hora = 1_000_000) {
  const s = window.localStorage;
  const reloj = { hora };
  return { s, reloj, almacen: crearAlmacenCierre(() => s, () => reloj.hora) };
}
const claves = (s: Storage) => Array.from({ length: s.length }, (_, i) => s.key(i)!).sort();

describe('la marca de un cierre en el teléfono', () => {
  // @ac AC-29.19
  it('a las 24 h ya no se lee, y leerla la quita', () => {
    const { s, reloj, almacen } = montar();
    almacen.guardar('s1', marca);
    reloj.hora += CADUCIDAD_CIERRE_MS;
    expect(almacen.leer('s1')).toEqual(marca);
    reloj.hora += 1;
    expect(almacen.leer('s1')).toBeNull();
    expect(claves(s)).toEqual([]);
  });

  // @ac AC-29.19
  it.each(['no es json', 'null', '7', '{"en":3,"guardado_en":1000000}', '{"en":"x"}', '{"en":"x","guardado_en":"ayer"}'])('lo mal formado (%s) no se lee y se quita', (crudo) => {
    const { s, almacen } = montar();
    s.setItem(`${PREFIJO}s1`, crudo);
    expect(almacen.leer('s1')).toBeNull();
    expect(claves(s)).toEqual([]);
  });

  // @ac AC-29.19
  it('al entrar en una sesión se quitan las de las demás y las viejas, y nada que no sea suyo', () => {
    const { s, reloj, almacen } = montar();
    almacen.guardar('s1', marca);
    s.setItem(`${PREFIJO}vieja`, JSON.stringify({ ...marca, guardado_en: 0 }));
    s.setItem('carta:orden:v1:s1', '{}');
    almacen.purgarOtras('s2');
    expect(claves(s)).toEqual(['carta:orden:v1:s1']);
    almacen.guardar('s2', marca);
    reloj.hora += CADUCIDAD_CIERRE_MS + 1;
    almacen.purgarOtras('s2');
    expect(claves(s)).toEqual(['carta:orden:v1:s1']);
  });

  // @ac AC-29.19
  it('la de la sesión en curso se queda', () => {
    const { s, almacen } = montar();
    almacen.guardar('s2', marca);
    almacen.purgarOtras('s2');
    expect(claves(s)).toEqual([`${PREFIJO}s2`]);
  });

  // @ac AC-29.19
  it('un almacén que lanza no tumba nada', () => {
    const almacen = crearAlmacenCierre(() => {
      throw new Error('bloqueado');
    });
    expect(almacen.leer('s1')).toBeNull();
    expect(() => almacen.guardar('s1', marca)).not.toThrow();
    expect(() => almacen.borrar('s1')).not.toThrow();
    expect(() => almacen.purgarOtras('s1')).not.toThrow();
  });
});
