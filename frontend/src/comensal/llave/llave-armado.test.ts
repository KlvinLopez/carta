import { describe, expect, it } from 'vitest';

import { almacenamientoEnMemoria } from '../orden/utilesPrueba';
import { crearAlmacenArmado, CADUCIDAD_ARMADO_MS } from '../armado/almacenArmado';
import { ordenParaSubir } from '../armado/servicioArmado';
import type { MiOrden } from '../orden/servicioOrden';
import { CODIGO_SEMILLA } from '../../mocks/servicioEntradaSimulado';
import { SECRETO } from './utilesPrueba';

const orden: MiOrden = { id: 'armado', estado: 'armando', subtotal: 145, items: [{ id: 'a-1', platillo_id: '00000000-0000-4000-8000-000000001001', nombre: 'Guacamole', cantidad: 1, notas: 'Sin cebolla', precio_unitario: 145, subtotal: 145 }] };

function almacen() {
  const memoria = almacenamientoEnMemoria();
  let t = 1_000_000_000_000;
  return { memoria, a: crearAlmacenArmado(() => memoria, () => t), pasan: (ms: number) => (t += ms) };
}

describe('lo armado antes de unirse sólo vive en el teléfono (AC-42.1, AC-42.11)', () => {
  // @ac AC-42.11
  it('guarda el slug, la orden y las horas; nunca el código de la mesa, las cifras ni el secreto de una llave', () => {
    const { memoria, a } = almacen();
    a.marcarVisto('la-ceiba');
    a.guardar('la-ceiba', orden);
    const crudo = [...Array(memoria.length).keys()].map((i) => memoria.getItem(memoria.key(i)!)).join('');
    expect(Object.keys(JSON.parse(crudo))).toEqual(['slug', 'desde', 'guardado_en', 'orden']);
    for (const prohibido of [CODIGO_SEMILLA, SECRETO, '482913']) expect(crudo).not.toContain(prohibido);
  });

  // @ac AC-42.1
  it('sube sólo platillo, cantidad y nota: el precio lo lee el servidor', () => {
    expect(ordenParaSubir(orden)).toEqual([{ platillo_id: '00000000-0000-4000-8000-000000001001', cantidad: 1, notas: 'Sin cebolla' }]);
    expect(ordenParaSubir(null)).toEqual([]);
  });

  // @ac AC-42.24
  it('cuenta los minutos desde la primera vez que vio el menú, redondeados y acotados a [0, 120]', () => {
    const { a, pasan } = almacen();
    expect(a.minutosVistos()).toBe(0);
    a.marcarVisto('la-ceiba');
    pasan(90_000);
    expect(a.minutosVistos()).toBe(2);
    a.marcarVisto('la-ceiba'); // volver a ver el menú no reinicia el reloj
    expect(a.minutosVistos()).toBe(2);
    pasan(4 * 60 * 60_000);
    expect(a.minutosVistos()).toBe(120);
  });

  // @ac AC-42.1
  it('vaciar la orden no olvida desde cuándo mira; otro restaurante empieza de cero; lo vencido o manipulado se descarta', () => {
    const { memoria, a, pasan } = almacen();
    a.marcarVisto('la-ceiba');
    a.guardar('la-ceiba', orden);
    pasan(5 * 60_000);
    a.borrar('la-ceiba');
    expect(a.leer('la-ceiba')).toBeNull();
    expect(a.minutosVistos()).toBe(5);
    a.guardar('la-ceiba', orden);
    a.purgarOtras('otro-lugar');
    expect(a.leerCualquiera()).toBeNull();
    a.marcarVisto('la-ceiba');
    a.guardar('la-ceiba', orden);
    pasan(CADUCIDAD_ARMADO_MS + 1);
    expect(a.leerCualquiera()).toBeNull();
    memoria.setItem('carta:armado:v1', '{"slug":"../../x","desde":1,"guardado_en":1,"orden":null}');
    expect(a.minutosVistos()).toBe(0);
    expect(memoria.getItem('carta:armado:v1')).toBeNull();
  });

  // @ac AC-42.1
  it('con el almacenamiento bloqueado todo sigue funcionando sin él', () => {
    const roto = crearAlmacenArmado(() => {
      throw new Error('bloqueado');
    });
    expect(() => {
      roto.marcarVisto('la-ceiba');
      roto.guardar('la-ceiba', orden);
    }).not.toThrow();
    expect(roto.leerCualquiera()).toBeNull();
    expect(roto.minutosVistos()).toBe(0);
  });
});
