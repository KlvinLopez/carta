import { act, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { useAltoDeLaBarra } from './useAltoDeLaBarra';

afterEach(() => vi.unstubAllGlobals());

function Panel() {
  const ref = useAltoDeLaBarra();
  return (
    <>
      <nav aria-label="Secciones del panel" />
      <div ref={ref} data-testid="columnas" />
    </>
  );
}

// @ac AC-13.7
it('el pie fijo se corre lo que mide la barra de abajo del panel, y nada cuando va de lado', () => {
  let caja = { width: 390, height: 72 };
  let medir = () => {};
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(alCambiar: () => void) {
        medir = alCambiar;
      }
      observe() {}
      disconnect() {}
    },
  );
  const original = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function () {
    return (this.tagName === 'NAV' ? caja : { width: 0, height: 0 }) as DOMRect;
  };
  try {
    render(<Panel />);
    const pie = () => screen.getByTestId('columnas').style.getPropertyValue('--pie-fijo');
    expect(pie()).toBe('72px');
    caja = { width: 390, height: 110 }; // con la letra grande, dos renglones
    act(() => medir());
    expect(pie()).toBe('110px');
    caja = { width: 220, height: 900 }; // en una computadora
    act(() => medir());
    expect(pie()).toBe('0px');
  } finally {
    HTMLElement.prototype.getBoundingClientRect = original;
  }
});
