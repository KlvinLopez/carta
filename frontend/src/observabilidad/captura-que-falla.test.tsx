// T-4.2, ronda 1: si el SDK lanza al capturar, `LimiteError` sigue pintando su pantalla.
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const DSN = 'https://llavepublica@o4500000.ingest.us.sentry.io/4500001';

function Rota(): never {
  throw new Error('se rompió');
}

describe('LimiteError con un SDK que lanza al capturar', () => {
  afterEach(() => {
    vi.doUnmock('./cargado');
    vi.resetModules();
  });

  it.each(['con el SDK ya cargado', 'con el SDK todavía cargando'])('pinta la pantalla de reintento %s', async (caso) => {
    vi.resetModules();
    const capturar = vi.fn(() => {
      throw new Error('el SDK falló');
    });
    vi.doMock('./cargado', () =>
      caso === 'con el SDK ya cargado' ? { arrancar: () => undefined, capturar } : new Promise(() => undefined),
    );
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { iniciarObservabilidad, cargandoElTrozoDeObservabilidad } = await import('./index');
    const { LimiteError } = await import('../compartido/pantalla/LimiteError');
    iniciarObservabilidad(
      { VITE_SENTRY_DSN: DSN },
      { addEventListener: () => undefined, document: { readyState: 'complete' }, location: { hostname: 'carta.cooking' } } as never,
      true,
    );
    if (caso === 'con el SDK ya cargado') await vi.waitFor(() => expect(cargandoElTrozoDeObservabilidad()).toBe(false));

    render(
      <LimiteError>
        <Rota />
      </LimiteError>,
    );
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
    if (caso === 'con el SDK ya cargado') expect(capturar).toHaveBeenCalledTimes(1);
  });
});
