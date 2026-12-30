import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { escucharIntento, guardarIntento, intentosDe, leerIntento, negarIntento, olvidarIntento, olvidarIntentos, VIGENCIA_INTENTO_MS } from './intentos';

const intento = (clave = 'k1') => ({ clave, desde: Date.now(), datos: { nombre: 'La Ceiba' } });

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('los intentos de crear que recuerda el panel', () => {
  it('caducan antes que la clave en el servidor, y uno con hora de mañana no vale', () => {
    expect(VIGENCIA_INTENTO_MS).toBeLessThan(24 * 60 * 60 * 1000); // `idempotencia.VIGENCIA`
    vi.useFakeTimers();
    const uno = intento();
    guardarIntento('restaurante', uno);
    vi.advanceTimersByTime(VIGENCIA_INTENTO_MS - 1);
    expect(leerIntento('restaurante')).toEqual(uno);
    vi.advanceTimersByTime(1);
    expect(leerIntento('restaurante')).toBeNull();
    expect(window.localStorage).toHaveLength(0); // lo vencido no se queda en el navegador
    guardarIntento('restaurante', { ...uno, desde: Date.now() + 1_000 });
    expect(leerIntento('restaurante')).toBeNull();
  });

  it('olvidar uno no olvida el que empezó otra pestaña; olvidarlos todos deja lo demás', () => {
    guardarIntento('restaurante', intento('k2'));
    olvidarIntento('restaurante', 'k1');
    expect(leerIntento('restaurante')?.clave).toBe('k2');
    olvidarIntento('restaurante', 'k2');
    expect(leerIntento('restaurante')).toBeNull();
    guardarIntento('restaurante', intento());
    guardarIntento('mesas/r1', intento());
    window.localStorage.setItem('carta.admin.restaurante', 'r1');
    olvidarIntentos();
    expect(Object.keys(window.localStorage)).toEqual(['carta.admin.restaurante']);
  });

  it('sin almacenamiento vale mientras dure la página; algo roto es como nada', () => {
    window.localStorage.setItem('carta.panel.intento.restaurante', '{roto');
    expect(leerIntento('restaurante')).toBeNull();
    window.localStorage.clear();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('lleno', 'QuotaExceededError');
    });
    guardarIntento('restaurante', intento());
    expect(leerIntento('restaurante')?.clave).toBe('k1');
    olvidarIntentos();
    expect(leerIntento('restaurante')).toBeNull();
  });

  it('el de otra cuenta no se lee: se borra al entrar, y también si lo escribe después una pestaña que se quedó atrás', () => {
    intentosDe('ana@ejemplo.mx');
    guardarIntento('restaurante', intento());
    expect(JSON.stringify({ ...window.localStorage })).not.toContain('ana');
    intentosDe(' Ana@Ejemplo.mx ');
    expect(leerIntento('restaurante')?.clave).toBe('k1'); // la misma persona
    const deAna = { ...window.localStorage };
    intentosDe('beto@ejemplo.mx');
    expect(window.localStorage).toHaveLength(0);
    for (const [clave, valor] of Object.entries(deAna)) window.localStorage.setItem(clave, valor as string);
    expect(leerIntento('restaurante')).toBeNull();
    expect(window.localStorage).toHaveLength(0);
  });

  it('cómo terminó lo oye quien lo tenga en duda, de ésta o de otra pestaña; olvidarlo o lo de otra cuenta no dice nada', () => {
    const oido: unknown[] = [];
    const dejar = escucharIntento('restaurante', (como, i) => oido.push([como, i.clave, i.ids]));
    const clave = 'carta.panel.intento.restaurante';
    const deOtra = (newValue: string | null) => window.dispatchEvent(new StorageEvent('storage', { key: clave, newValue }));
    guardarIntento('restaurante', intento());
    expect(oido).toEqual([]);
    guardarIntento('restaurante', { ...intento(), quedo: 1, ids: ['r1'] });
    const crudo = window.localStorage.getItem(clave)!;
    deOtra(crudo);
    deOtra(null);
    deOtra('{roto');
    deOtra(JSON.stringify({ ...JSON.parse(crudo), de: 'otra' }));
    guardarIntento('mesas/r1', { ...intento(), quedo: 1 });
    expect(oido).toEqual([
      ['quedo', 'k1', ['r1']],
      ['quedo', 'k1', ['r1']],
    ]);
    negarIntento('restaurante', 'otra-clave');
    negarIntento('restaurante', 'k1');
    expect(oido.slice(2)).toEqual([['no', 'k1', ['r1']]]);
    expect(leerIntento('restaurante')).toBeNull();
    dejar();
    guardarIntento('restaurante', { ...intento(), quedo: 1 });
    expect(oido).toHaveLength(3);
  });
});
