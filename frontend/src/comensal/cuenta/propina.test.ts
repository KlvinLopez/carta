import { describe, expect, it } from 'vitest';

import { almacenPropinaEnMemoria } from '../orden/utilesPrueba';
import { calcularPropina, crearAlmacenPropina, eleccionInicial, montoACentavos, PROPINA_MAXIMA_CENTAVOS, porcentajeValido } from './propina';

describe('propina por defecto en el teléfono (carta:propina:v1)', () => {
  // @ac AC-37.1
  it('mientras no haya elegido, no hay ninguna propina preseleccionada', () => {
    const almacen = almacenPropinaEnMemoria();
    expect(almacen.leer()).toBeNull();
    expect(eleccionInicial(almacen.leer())).toBeNull();
    expect(calcularPropina(48000, eleccionInicial(almacen.leer()))).toBeNull();
  });

  // @ac AC-37.1
  it('lo que se elige se guarda sólo como un porcentaje en carta:propina:v1, sin nada de la persona', () => {
    const datos = new Map<string, string>();
    const almacen = crearAlmacenPropina(() => ({ getItem: (k: string) => datos.get(k) ?? null, setItem: (k: string, v: string) => void datos.set(k, v), removeItem: (k: string) => void datos.delete(k) }) as unknown as Storage);
    almacen.guardar(12);
    expect([...datos.keys()]).toEqual(['carta:propina:v1']);
    expect(JSON.parse(datos.get('carta:propina:v1')!)).toEqual({ v: 1, porcentaje: 12 });
    expect(almacen.leer()).toBe(12);
    expect(eleccionInicial(12)).toEqual({ tipo: 'porcentaje', porcentaje: 12 });
    // «Sin propina» también es una elección: 0, no «sin elegir».
    almacen.guardar(0);
    expect(eleccionInicial(almacen.leer())).toEqual({ tipo: 'ninguna' });
    almacen.olvidar();
    expect(almacen.leer()).toBeNull();
  });

  it('un valor tocado a mano en el almacenamiento se ignora', () => {
    for (const crudo of ['no es json', '{"v":2,"porcentaje":10}', '{"v":1,"porcentaje":-5}', '{"v":1,"porcentaje":150}', '{"v":1,"porcentaje":"15"}', '{"v":1,"porcentaje":10.5}', 'null']) {
      const almacen = crearAlmacenPropina(() => ({ getItem: () => crudo }) as unknown as Storage);
      expect(almacen.leer()).toBeNull();
    }
    // Sin almacenamiento (modo privado): no revienta.
    const sin = crearAlmacenPropina(() => null);
    sin.guardar(15);
    expect(sin.leer()).toBeNull();
  });
});

describe('cálculo de la propina', () => {
  // @ac AC-37.4
  it('es sobre el consumo, nunca sobre otra propina: $480 al 10 % son $48, no el 10 % de $528', () => {
    expect(calcularPropina(48000, { tipo: 'porcentaje', porcentaje: 10 })).toBe(4800);
    expect(calcularPropina(48000, { tipo: 'porcentaje', porcentaje: 15 })).toBe(7200);
    expect(calcularPropina(48000, { tipo: 'porcentaje', porcentaje: 20 })).toBe(9600);
  });

  // @ac AC-37.4
  it('redondea al centavo y nunca es negativa ni pasa del tope', () => {
    expect(calcularPropina(333, { tipo: 'porcentaje', porcentaje: 15 })).toBe(50); // 49.95
    expect(calcularPropina(48000, { tipo: 'ninguna' })).toBe(0);
    expect(calcularPropina(48000, { tipo: 'monto', centavos: -100 })).toBe(0);
    expect(calcularPropina(48000, { tipo: 'monto', centavos: PROPINA_MAXIMA_CENTAVOS * 2 })).toBe(PROPINA_MAXIMA_CENTAVOS);
    expect(calcularPropina(1_950_000_000, { tipo: 'porcentaje', porcentaje: 100 })).toBe(PROPINA_MAXIMA_CENTAVOS);
  });

  it('un monto a medida entra en pesos con hasta dos decimales y un porcentaje a medida es entero de 0 a 100', () => {
    expect(montoACentavos('100')).toBe(10000);
    expect(montoACentavos('45,5')).toBe(4550);
    expect(montoACentavos(' 12.34 ')).toBe(1234);
    for (const malo of ['', 'abc', '-5', '1.234', '1e3', '12345678', '1,2,3']) expect(montoACentavos(malo)).toBeNull();
    expect(porcentajeValido('15')).toBe(15);
    expect(porcentajeValido('100')).toBe(100);
    for (const malo of ['', '101', '-1', '12.5', 'diez']) expect(porcentajeValido(malo)).toBeNull();
  });
});
