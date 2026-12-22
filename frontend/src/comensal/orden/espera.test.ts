import { render, renderHook } from '@testing-library/react';
import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

import contrato from '../../mocks/openapi.json';
import { enMinutos, formatoEspera, useCuentaAtras } from './espera';
import { Reloj } from './Reloj';
import { ESPERA_LLAMADA_MS } from './useOrden';

describe('la cuenta atrás de la llamada (AC-12.3)', () => {
  // La única fuente de los 3 minutos es el servidor (`llamadas.ENFRIAMIENTO`): publica el `Retry-After` máximo en el
  // contrato y este número sale de ahí. `sincronizar` (y su job en la CI) impiden que el JSON quede atrás.
  // @ac AC-12.3
  it('el teléfono cuenta lo mismo que publica el contrato', () => {
    const maximo = contrato.paths['/api/v1/p/llamar-mesero'].post.responses['429'].headers['Retry-After'].schema.maximum;
    expect(ESPERA_LLAMADA_MS).toBe(maximo * 1000);
  });

  // @ac AC-12.3
  it('el segundo empezado todavía cuenta: nunca ofrece llamar antes de la hora', () => {
    vi.useFakeTimers();
    try {
      const ahora = Date.now();
      expect([400, 1000, 179_500, 0, -5000].map((ms) => renderHook(() => useCuentaAtras(ahora + ms)).result.current)).toEqual([1, 1, 180, 0, 0]);
    } finally {
      vi.useRealTimers();
    }
  });

  // @ac AC-12.3
  it('se ve en minutos y segundos', () => {
    expect([180, 155, 60, 59, 5].map(formatoEspera)).toEqual(['3:00', '2:35', '1:00', '0:59', '0:05']);
  });

  // @ac AC-12.3
  it('al lector de pantalla se le dice por minutos', () => {
    expect([180, 121, 120, 61].map(enMinutos)).toEqual(['3 minutos', '3 minutos', '2 minutos', '2 minutos']);
    expect([60, 1].map(enMinutos)).toEqual(['1 minuto', '1 minuto']);
  });

  // El ancho se mide en Chromium (jsdom no dibuja); aquí se cuida que cada cifra siga en su propia caja.
  // @ac AC-12.3
  it('cada cifra va en su caja, para que el texto no salte al cambiar', () => {
    const { container } = render(createElement(Reloj, { segundos: 155 }));
    const piezas = [...container.firstElementChild!.children];
    expect(container.textContent).toBe('2:35');
    expect(piezas.map((p) => [p.textContent, p.className !== ''])).toEqual([['2', true], [':', false], ['3', true], ['5', true]]);
  });
});
