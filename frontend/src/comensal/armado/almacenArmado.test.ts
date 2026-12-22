// T-4.36: la huella de la mesa escaneada en lo que se arma antes de unirse.
import { describe, expect, it } from 'vitest';

import { marcaDeMesa } from '../entrada/espejo';
import type { MiOrden } from '../orden/servicioOrden';
import { almacenamientoEnMemoria } from '../orden/utilesPrueba';
import { CADUCIDAD_ARMADO_MS, crearAlmacenArmado } from './almacenArmado';

const CLAVE = 'carta:armado:v1';
const MARCA = marcaDeMesa('Jx3k9QwLmN2pR7sT4vY8zA');
const OTRA = marcaDeMesa('OtraMesaQueNoEsEstaXX');
const orden: MiOrden = { id: 'armado', estado: 'armando', subtotal: 145, items: [{ id: 'a-1', platillo_id: '00000000-0000-4000-8000-000000001001', nombre: 'Guacamole', cantidad: 1, notas: null, precio_unitario: 145, subtotal: 145 }] };

function almacen() {
  const memoria = almacenamientoEnMemoria();
  let t = 1_000_000_000_000;
  const crudo = () => JSON.parse(memoria.getItem(CLAVE) ?? 'null') as Record<string, unknown> | null;
  return { memoria, crudo, a: crearAlmacenArmado(() => memoria, () => t), pasan: (ms: number) => (t += ms) };
}

describe('la huella de la mesa escaneada (T-4.36)', () => {
  it('se guarda al ver el menú, sobrevive a la orden y sólo responde por esa mesa', () => {
    const { a } = almacen();
    a.marcarVisto('la-ceiba', MARCA);
    a.guardar('la-ceiba', orden);
    a.borrar('la-ceiba');
    a.marcarVisto('la-ceiba'); // sin huella (no la sabe) no borra la que había
    expect(a.slugVisto(MARCA)).toBe('la-ceiba');
    expect(a.slugVisto(OTRA)).toBeNull();
    a.marcarVisto('la-ceiba', OTRA); // la última escaneada
    expect(a.slugVisto(MARCA)).toBeNull();
    a.marcarVisto('otro-lugar');
    expect(a.slugVisto(OTRA)).toBeNull();
  });

  // @ac AC-42.24
  it('unirse limpia lo armado y el reloj, y deja la huella; la siguiente visita cuenta desde cero', () => {
    const { a, crudo, pasan } = almacen();
    a.marcarVisto('la-ceiba', MARCA);
    a.guardar('la-ceiba', orden);
    pasan(10 * 60_000);
    a.limpiar();
    expect(crudo()).toMatchObject({ slug: 'la-ceiba', desde: null, orden: null, mesa: MARCA });
    expect(a.leerCualquiera()).toBeNull();
    expect(a.minutosVistos()).toBe(0);
    expect(a.slugVisto(MARCA)).toBe('la-ceiba');
    pasan(30 * 60_000);
    a.marcarVisto('la-ceiba', MARCA);
    pasan(2 * 60_000);
    expect(a.minutosVistos()).toBe(2);
  });

  it('olvidar la mesa conserva la orden y el reloj y no alarga su caducidad', () => {
    const { a, crudo, pasan } = almacen();
    a.marcarVisto('la-ceiba', MARCA);
    a.guardar('la-ceiba', orden);
    pasan(3 * 60_000);
    a.olvidarMesa(OTRA); // no es la guardada
    expect(a.slugVisto(MARCA)).toBe('la-ceiba');
    const antes = crudo()!.guardado_en;
    a.olvidarMesa(MARCA);
    expect(a.slugVisto(MARCA)).toBeNull();
    expect(crudo()!.guardado_en).toBe(antes);
    expect(a.leerCualquiera()?.items).toHaveLength(1);
    expect(a.minutosVistos()).toBe(3);
  });

  it('si sólo quedaba la huella, olvidarla no deja nada guardado', () => {
    const { a, memoria } = almacen();
    a.marcarVisto('la-ceiba', MARCA);
    a.limpiar();
    a.olvidarMesa(MARCA);
    expect(memoria.getItem(CLAVE)).toBeNull();
  });

  it('la huella caduca con el resto del registro', () => {
    const { a, pasan } = almacen();
    a.marcarVisto('la-ceiba', MARCA);
    pasan(CADUCIDAD_ARMADO_MS + 1);
    expect(a.slugVisto(MARCA)).toBeNull();
  });

  it('un registro de antes (sin huella) o con una huella manipulada sigue valiendo para lo demás', () => {
    for (const mesa of [undefined, '<script>', 7, 'ABCDEF', 'a'.repeat(40)]) {
      const { a, memoria } = almacen();
      memoria.setItem(CLAVE, JSON.stringify({ slug: 'la-ceiba', desde: 1_000_000_000_000 - 4 * 60_000, guardado_en: 1_000_000_000_000, orden, mesa }));
      expect(a.minutosVistos()).toBe(4);
      expect(a.leerCualquiera()?.items).toHaveLength(1);
      expect(a.slugVisto(String(mesa))).toBeNull();
      a.limpiar();
      expect(memoria.getItem(CLAVE)).toBeNull();
    }
  });

  it('guardar la orden de otro restaurante no arrastra la huella del anterior', () => {
    const { a } = almacen();
    a.marcarVisto('la-ceiba', MARCA);
    a.guardar('otro-lugar', orden);
    expect(a.slugVisto(MARCA)).toBeNull();
  });

  it('volver a escanear no alarga una orden guardada: sus 12 h cuentan desde el último cambio', () => {
    const { a, crudo, pasan } = almacen();
    a.marcarVisto('la-ceiba', MARCA);
    a.guardar('la-ceiba', orden);
    const cambiada = crudo()!.guardado_en;
    pasan(CADUCIDAD_ARMADO_MS - 60_000);
    a.marcarVisto('la-ceiba', OTRA); // otra persona, el mismo teléfono
    expect(crudo()!.guardado_en).toBe(cambiada);
    expect(a.slugVisto(OTRA)).toBe('la-ceiba');
    pasan(120_000);
    expect(a.leerCualquiera()).toBeNull();
    expect(a.slugVisto(OTRA)).toBeNull();
  });

  it('sin orden, volver a escanear sí renueva la huella; y tocar la orden renueva sus 12 h', () => {
    const { a, pasan } = almacen();
    a.marcarVisto('la-ceiba', MARCA);
    pasan(CADUCIDAD_ARMADO_MS - 60_000);
    a.marcarVisto('la-ceiba', MARCA);
    pasan(120_000);
    expect(a.slugVisto(MARCA)).toBe('la-ceiba');
    a.guardar('la-ceiba', orden);
    pasan(CADUCIDAD_ARMADO_MS - 60_000);
    a.guardar('la-ceiba', orden);
    pasan(120_000);
    expect(a.leerCualquiera()?.items).toHaveLength(1);
  });

  it('unirse renueva las 12 h de la huella', () => {
    const { a, pasan } = almacen();
    a.marcarVisto('la-ceiba', MARCA);
    a.guardar('la-ceiba', orden);
    pasan(CADUCIDAD_ARMADO_MS - 60_000);
    a.limpiar();
    pasan(120_000);
    expect(a.slugVisto(MARCA)).toBe('la-ceiba');
  });

  it('un registro fechado más de un minuto en el futuro se descarta (reloj movido)', () => {
    const { a, memoria } = almacen();
    const base = { slug: 'la-ceiba', desde: null, orden, mesa: MARCA };
    memoria.setItem(CLAVE, JSON.stringify({ ...base, guardado_en: 1_000_000_000_000 + 59_000 }));
    expect(a.slugVisto(MARCA)).toBe('la-ceiba');
    memoria.setItem(CLAVE, JSON.stringify({ ...base, guardado_en: 1_000_000_000_000 + 61_000 }));
    expect(a.slugVisto(MARCA)).toBeNull();
    expect(memoria.getItem(CLAVE)).toBeNull();
  });
});
