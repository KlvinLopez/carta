import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Celebracion, Confeti, Palomita, Rebota, Rotulo, Sacudida } from './index';

function movimientoReducido(activo: boolean) {
  vi.stubGlobal('matchMedia', (consulta: string) => ({
    matches: activo && consulta.includes('prefers-reduced-motion'),
    media: consulta,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Rebota (número que rebota)', () => {
  it('no anima al pintarse; anima sólo cuando el valor cambia', () => {
    const { rerender } = render(<Rebota valor={1}>1 de 3 listos</Rebota>);
    expect(screen.getByText('1 de 3 listos').className).not.toMatch(/rebota/);
    rerender(<Rebota valor={1}>1 de 3 listos</Rebota>);
    expect(screen.getByText('1 de 3 listos').className).not.toMatch(/rebota/);
    rerender(<Rebota valor={2}>2 de 3 listos</Rebota>);
    expect(screen.getByText('2 de 3 listos').className).toMatch(/rebota/);
  });

  it('la región viva es siempre el mismo nodo: sólo cambia su texto (si se recreara, el lector no anunciaría el cambio)', () => {
    const { rerender } = render(
      <Rebota como="p" role="status" valor={0}>
        0 de 2 listos
      </Rebota>,
    );
    const antes = screen.getByRole('status');
    expect(antes).toHaveTextContent('0 de 2 listos');
    rerender(
      <Rebota como="p" role="status" valor={1}>
        1 de 2 listos
      </Rebota>,
    );
    const despues = screen.getByRole('status');
    expect(despues).toBe(antes);
    expect(despues).toHaveTextContent('1 de 2 listos');
    expect(despues.firstElementChild!.className).toMatch(/rebota/);
  });

  it('pasar de «sin datos» (undefined) al primer dato no es un cambio; el siguiente sí', () => {
    const { rerender } = render(<Rebota valor={undefined}>Mi orden</Rebota>);
    rerender(<Rebota valor="Mi orden · 1">Mi orden · 1</Rebota>);
    expect(screen.getByText('Mi orden · 1').className).not.toMatch(/rebota/);
    rerender(<Rebota valor="Mi orden · 2">Mi orden · 2</Rebota>);
    expect(screen.getByText('Mi orden · 2').className).toMatch(/rebota/);
  });
});

describe('Rotulo (cambio de rótulo)', () => {
  it('el rótulo nuevo entra con la clase de entrada; el primero no', () => {
    const { rerender } = render(<Rotulo>Atender</Rotulo>);
    expect(screen.getByText('Atender').className).not.toMatch(/entra/);
    rerender(<Rotulo>Servida</Rotulo>);
    expect(screen.getByText('Servida').className).toMatch(/entra/);
    expect(screen.queryByText('Atender')).toBeNull();
  });
});

describe('Palomita y Sacudida', () => {
  it('la palomita es decorativa (aria-hidden) y se puede pintar ya hecha', () => {
    const { container, rerender } = render(<Palomita />);
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(container.querySelector('path')!.getAttribute('class')).toMatch(/trazo/);
    rerender(<Palomita animada={false} />);
    expect(container.querySelector('path')!.getAttribute('class')).toBeNull();
  });

  it('la sacudida sólo corre con un intento nuevo, y el texto del error no depende de ella', () => {
    const { rerender } = render(
      <Sacudida intentos={0}>
        <p role="alert">PIN incorrecto</p>
      </Sacudida>,
    );
    expect(screen.getByRole('alert').parentElement!.className).not.toMatch(/sacude/);
    rerender(
      <Sacudida intentos={1}>
        <p role="alert">PIN incorrecto</p>
      </Sacudida>,
    );
    expect(screen.getByRole('alert').parentElement!.className).toMatch(/sacude/);
    expect(screen.getByRole('alert')).toHaveTextContent('PIN incorrecto');
  });
});

describe('Sacudida con movimiento reducido', () => {
  it('con prefers-reduced-motion: reduce no recibe la clase aunque haya un intento nuevo', () => {
    movimientoReducido(true);
    render(
      <Sacudida intentos={3}>
        <p role="alert">PIN incorrecto</p>
      </Sacudida>,
    );
    expect(screen.getByRole('alert').parentElement!.className).not.toMatch(/sacude/);
    expect(screen.getByRole('alert')).toHaveTextContent('PIN incorrecto');
  });
});

describe('Confeti y Celebracion', () => {
  it('con prefers-reduced-motion: reduce no se monta ninguna pieza', () => {
    movimientoReducido(true);
    render(<Confeti alTerminar={() => undefined} />);
    expect(screen.queryByTestId('confeti')).toBeNull();
  });

  it('sin esa preferencia monta 30 piezas (≤ 34), decorativas, en un portal, y avisa al terminar', () => {
    movimientoReducido(false);
    const alTerminar = vi.fn();
    render(<Confeti alTerminar={alTerminar} />);
    const confeti = screen.getByTestId('confeti');
    expect(confeti.parentElement).toBe(document.body);
    expect(confeti).toHaveAttribute('aria-hidden', 'true');
    expect(confeti.children).toHaveLength(30);
    act(() => void vi.advanceTimersByTime(2000));
    expect(alTerminar).toHaveBeenCalledTimes(1);
  });

  it('lo que ya estaba al abrir no celebra; una clave nueva celebra una vez', () => {
    movimientoReducido(false);
    const { rerender } = render(<Celebracion lista claves={['ronda:a']} />);
    expect(screen.queryByTestId('confeti')).toBeNull();
    rerender(<Celebracion lista claves={['ronda:a', 'ronda:b']} />);
    expect(screen.getByTestId('confeti')).toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(2000));
    expect(screen.queryByTestId('confeti')).toBeNull();
    rerender(<Celebracion lista claves={['ronda:a', 'ronda:b']} />);
    expect(screen.queryByTestId('confeti')).toBeNull();
  });

  it('mientras la pantalla no tiene datos no siembra ni celebra (la primera lectura es el punto de partida)', () => {
    movimientoReducido(false);
    const { rerender } = render(<Celebracion lista={false} claves={[]} />);
    rerender(<Celebracion lista claves={['ronda:a']} />);
    expect(screen.queryByTestId('confeti')).toBeNull();
  });

  it('con movimiento reducido una clave nueva tampoco monta confeti', () => {
    movimientoReducido(true);
    const { rerender } = render(<Celebracion lista claves={[]} />);
    rerender(<Celebracion lista claves={['pago']} />);
    expect(screen.queryByTestId('confeti')).toBeNull();
  });
});

describe('lo que se recrea al cambiar no recibe el clic', () => {
  // Con ratón, si lo que se apretó se recrea antes de soltar no hay `click` y el botón no responde. Aquí se mira el CSS;
  // que el clic llegue de verdad lo comprueba el paso N de `verificar-personal.mjs`.
  it.each([
    ['Rebota', '.base > span'],
    ['Rotulo', '.rotulo'],
  ])('%s', (componente, selector) => {
    const css = readFileSync(resolve(process.cwd(), `src/compartido/componentes/${componente}.module.css`), 'utf8');
    const regla = css.split('}').find((r) => r.split('{')[0]?.trim().endsWith(selector));
    expect(regla).toMatch(/pointer-events:\s*none/);
  });
});
