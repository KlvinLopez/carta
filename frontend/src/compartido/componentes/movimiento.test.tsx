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
  it('no anima al pintarse; anima sólo cuando el valor cambia, y el texto sigue siendo el mismo', () => {
    const { rerender } = render(<Rebota valor={1}>1 de 3 listos</Rebota>);
    const texto = screen.getByText('1 de 3 listos');
    expect(texto.className).not.toMatch(/rebota/);
    rerender(<Rebota valor={1}>1 de 3 listos</Rebota>);
    expect(screen.getByText('1 de 3 listos').className).not.toMatch(/rebota/);
    rerender(<Rebota valor={2}>2 de 3 listos</Rebota>);
    expect(screen.getByText('2 de 3 listos').className).toMatch(/rebota/);
  });

  it('conserva el rol para el lector de pantalla', () => {
    render(
      <Rebota como="p" role="status" valor={0}>
        0 de 2 listos
      </Rebota>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('0 de 2 listos');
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
