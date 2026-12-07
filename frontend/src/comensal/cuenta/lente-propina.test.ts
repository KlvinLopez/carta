import { describe, expect, it } from 'vitest';

import { calcularPropina, errorDeMonto, montoACentavos, PROPINA_MAXIMA_CENTAVOS } from './propina';

describe('propuestas de la lente: cálculo de la propina', () => {
  // @ac AC-37.4
  it('el porcentaje redondea al centavo más cercano, no hacia arriba: $1.01 al 10 % son $0.10', () => {
    expect(calcularPropina(101, { tipo: 'porcentaje', porcentaje: 10 })).toBe(10); // 10.1 → 10 (ceil daría 11)
    expect(calcularPropina(105, { tipo: 'porcentaje', porcentaje: 10 })).toBe(11); // 10.5 → 11
  });

  // @ac AC-37.3
  it('un monto en pesos con decimales no pierde un centavo por el punto flotante', () => {
    expect(montoACentavos('1.15')).toBe(115); // 1.15 * 100 = 114.99999999999999
    expect(montoACentavos('0.29')).toBe(29); // 28.999999999999996
    expect(montoACentavos('4.35')).toBe(435);
  });

  // @ac AC-37.3
  it('un monto a medida que pasa del tope del servidor se rechaza en el teléfono', () => {
    expect(montoACentavos('1000000')).toBe(PROPINA_MAXIMA_CENTAVOS);
    expect(montoACentavos('1000000.01')).toBeNull();
    expect(montoACentavos('2000000')).toBeNull();
  });

  // @ac AC-37.3
  it('si el monto pasa del máximo se dice «máximo», no «formato»', () => {
    expect(errorDeMonto('1000000.01')).toBe('maximo');
    expect(errorDeMonto('2000000')).toBe('maximo');
    expect(errorDeMonto('abc')).toBe('formato');
    expect(errorDeMonto('1.234')).toBe('formato');
  });
});
