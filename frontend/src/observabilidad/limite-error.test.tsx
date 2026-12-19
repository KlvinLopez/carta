// T-4.2: lo que React atrapa en el límite de error llega a Sentry (ningún manejador global lo vería).
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { LimiteError } from '../compartido/pantalla/LimiteError';

const capturarError = vi.fn();
vi.mock('./index', () => ({ capturarError: (...a: unknown[]) => capturarError(...a), iniciarObservabilidad: () => undefined }));

function Rota(): never {
  throw new Error('se rompió');
}

describe('LimiteError', () => {
  it('manda el error a Sentry y muestra la pantalla de reintento', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(
      <LimiteError>
        <Rota />
      </LimiteError>,
    );
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(capturarError).toHaveBeenCalledTimes(1);
    expect((capturarError.mock.calls[0]![0] as Error).message).toBe('se rompió');
  });
});
