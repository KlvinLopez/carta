import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { funcionLinear, posicion, PUNTOS, RESORTE, tiempoDeAsiento } from '../../scripts/resorte.mjs';

const css = readFileSync('src/compartido/tokens.css', 'utf8');

describe('los resortes de tokens.css salen de scripts/resorte.mjs (T-4.11)', () => {
  it('el resorte es el del brief: masa 1, rigidez 300, amortiguación 20', () => {
    expect(RESORTE).toEqual({ masa: 1, rigidez: 300, amortiguacion: 20 });
  });

  it('--resorte y --resorte-suave son exactamente la función linear() del guion (reproducible)', () => {
    const f = funcionLinear();
    expect(funcionLinear()).toBe(f);
    expect(css).toContain(`--resorte: ${f};`);
    expect(css).toContain(`--resorte-suave: ${f};`);
  });

  it('la curva parte de 0, termina en 1 y rebota un poco por encima (un resorte, no un Bézier)', () => {
    const valores = funcionLinear()
      .replace(/^linear\(|\)$/g, '')
      .split(', ')
      .map(Number);
    expect(valores).toHaveLength(PUNTOS + 1);
    expect(valores[0]).toBe(0);
    expect(valores.at(-1)).toBe(1);
    const maximo = Math.max(...valores);
    expect(maximo).toBeGreaterThan(1.05);
    expect(maximo).toBeLessThan(1.2);
  });

  it('el resorte se asienta en menos de un segundo y su posición es la del oscilador amortiguado', () => {
    expect(tiempoDeAsiento()).toBeLessThan(1);
    expect(posicion(0)).toBeCloseTo(0, 6);
    expect(posicion(2)).toBeCloseTo(1, 3);
  });

  it('coincide con la solución analítica del oscilador, calculada fuera del guion (ζ = 0.5774, ωd = 14.142 rad/s)', () => {
    // x(t) = 1 − e^(−10t)·(cos 14.142t + 0.7071·sin 14.142t); valores de referencia hechos a mano con Python, no con el guion.
    expect(posicion(0.1)).toBeCloseTo(0.6857, 3);
    expect(posicion(0.2)).toBeCloseTo(1.0993, 3);
    // El pico sale en t = π/ωd = 0.2221 s, con 1 + e^(−10π/ωd) = 1.1085.
    expect(posicion(0.2221)).toBeCloseTo(1.1085, 3);
    const valores = funcionLinear().replace(/^linear\(|\)$/g, '').split(', ').map(Number);
    expect(Math.max(...valores)).toBeCloseTo(1.1085, 1);
  });

  it('el Bézier de antes queda como respaldo sólo donde no existe linear()', () => {
    const bloque = /@supports not \(transition-timing-function: linear\(0, 1\)\) \{([\s\S]*?)\n\}/.exec(css);
    expect(bloque).not.toBeNull();
    expect(bloque![1]).toContain('--resorte: cubic-bezier(0.22, 1.4, 0.36, 1);');
    expect(bloque![1]).toContain('--resorte-suave: cubic-bezier(0.22, 1.2, 0.36, 1);');
    // fuera del respaldo no queda ningún Bézier en los tokens
    expect(css.replace(bloque![0], '')).not.toContain('cubic-bezier');
  });
});
