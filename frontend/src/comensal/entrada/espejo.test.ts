import { beforeEach, describe, expect, it, vi } from 'vitest';

import { avisoUnico, type AvisoSondeo } from './AvisoConexion';
import { espejoLocal, marcaDeMesa } from './espejo';

const CLAVE = 'carta:invitado:v1';
const poner = (v: unknown) => window.localStorage.setItem(CLAVE, JSON.stringify(v));
const base = { miembro: 'm-1', sesion: 's-1' };

beforeEach(() => window.localStorage.clear());

describe('espejo local (T-2.7: slug y huella de la mesa)', () => {
  it('lee el slug y la huella cuando tienen forma válida', () => {
    poner({ ...base, slug: 'la-ceiba', mesa: marcaDeMesa('x'.repeat(22)) });
    expect(espejoLocal.leer()).toEqual({ ...base, slug: 'la-ceiba', mesa: marcaDeMesa('x'.repeat(22)) });
  });

  // Cada campo se juzga solo (T-4.144): lo raro se descarta sin llevarse al otro, y nada raro sale de aquí.
  it.each([
    ['slug con mayúsculas', { slug: 'La-Ceiba', mesa: 'abc' }, { mesa: 'abc' }],
    ['slug con una barra', { slug: 'la/ceiba', mesa: 'abc' }, { mesa: 'abc' }],
    ['slug demasiado largo', { slug: 'a'.repeat(81), mesa: 'abc' }, { mesa: 'abc' }],
    ['slug que no es texto', { slug: 7, mesa: 'abc' }, { mesa: 'abc' }],
    ['huella con forma inválida', { slug: 'la-ceiba', mesa: 'ZZ-no-hex' }, { slug: 'la-ceiba' }],
    ['huella demasiado larga', { slug: 'la-ceiba', mesa: 'a'.repeat(15) }, { slug: 'la-ceiba' }],
    ['huella que no es texto', { slug: 'la-ceiba', mesa: 12 }, { slug: 'la-ceiba' }],
    ['sin huella', { slug: 'la-ceiba' }, { slug: 'la-ceiba' }],
    ['sin slug', { mesa: 'abc' }, { mesa: 'abc' }],
  ])('%s: queda {miembro, sesion} y sólo lo que tiene forma', (_n, extra, queda) => {
    poner({ ...base, ...extra });
    expect(espejoLocal.leer()).toStrictEqual({ ...base, ...queda });
  });

  // Más vale no saber que saber mal: con la mesa de antes ahí, cada recarga enseñaría aquella carta (T-4.145).
  // @ac AC-01.4
  it('si el teléfono no deja escribir, se quita lo de antes en vez de dejarlo', () => {
    poner({ ...base, slug: 'otra-casa' });
    const escribir = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('lleno', 'QuotaExceededError');
    });
    espejoLocal.guardar({ miembro: 'm-2', sesion: 's-2', slug: 'la-ceiba' });
    escribir.mockRestore();
    expect(espejoLocal.leer()).toBeNull();
  });

  it('la huella no es el código de la mesa ni lo contiene', () => {
    const codigo = 'Jx3k9QwLmN2pR7sT4vY8zA';
    const marca = marcaDeMesa(codigo);
    expect(marca).not.toContain(codigo);
    expect(marca).toMatch(/^[0-9a-f]{1,14}$/);
    expect(marcaDeMesa(codigo)).toBe(marca); // estable
    expect(marcaDeMesa(codigo + 'x')).not.toBe(marca);
  });
});

describe('avisoUnico: un solo aviso, el más específico', () => {
  const combinaciones: [boolean, boolean, 'red' | 'servidor' | null, AvisoSondeo][] = [];
  for (const deCopia of [false, true]) {
    for (const sinRed of [false, true]) {
      for (const sondeo of [null, 'red'] as const) {
        combinaciones.push([deCopia, sinRed, sondeo, deCopia ? 'copia' : sinRed ? 'sin_conexion' : sondeo]);
      }
    }
  }
  it.each(combinaciones)('copia %s, sin red %s, sondeo %s → %s', (deCopia, sinRed, sondeo, esperado) => {
    expect(avisoUnico({ deCopia, sinRed, sondeo })).toBe(esperado);
  });
  it('el aviso del servidor pierde ante la falta de red y ante la copia', () => {
    expect(avisoUnico({ deCopia: false, sinRed: false, sondeo: 'servidor' })).toBe('servidor');
    expect(avisoUnico({ deCopia: false, sinRed: true, sondeo: 'servidor' })).toBe('sin_conexion');
    expect(avisoUnico({ deCopia: true, sinRed: true, sondeo: 'servidor' })).toBe('copia');
  });
});
