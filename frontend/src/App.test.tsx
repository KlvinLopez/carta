import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { App } from './App';
import { CODIGO_SEMILLA, crearServicioEntradaSimulado } from './mocks/servicioEntradaSimulado';

afterEach(() => vi.unstubAllGlobals());

const irA = (ruta: string) => window.history.replaceState({}, '', ruta);

describe('App', () => {
  it('/ muestra el inicio sin pasar por el estado de carga', () => {
    irA('/');
    render(<App />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Carta' })).toBeInTheDocument();
  });

  it('/staff/:slug carga su área por separado: primero su estado de carga, luego la pantalla', async () => {
    // Sin cookie: las lecturas del piso dan 401 y la entrada pide los nombres del personal (T-3.6).
    const json = (cuerpo: unknown, estado = 200) =>
      new Response(JSON.stringify(cuerpo), { status: estado, headers: { 'Content-Type': 'application/json' } });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.includes('/op/personal/')
          ? json({ restaurante_nombre: 'La Cocina', personas: [{ id: '00000000-0000-4000-8000-0d0000000001', nombre: 'Luis Ortega' }] })
          : json({ error: { codigo: 'NO_AUTENTICADO', mensaje: 'x', detalles: {}, request_id: 'r' } }, 401),
      ),
    );
    irA('/staff/la-cocina');
    const { container } = render(<App />);
    // Si el área entrara con un import estático no habría estado de carga: esta es la guarda. Es el Arranque (el mismo
    // que pinta index.html), y se anuncia a lectores de pantalla.
    expect(container.querySelector('.arranque')).toHaveTextContent('Carta');
    expect(screen.getByRole('status')).toHaveTextContent('Un momento…');
    expect(await screen.findByText('Personal · La Cocina')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '¿Quién eres?' })).toBeInTheDocument();
  });

  // El panel vive en su propia dirección (ADR-023): el servidor redirige `carta.cooking/admin` allí. Si no lo hiciera
  // (o el worker sirviera la copia sin red), la carta no tiene panel que enseñar.
  it.each(['/admin', '/admin/menu', '/admin/acceso?x=1'])('%s no existe en la carta', (ruta) => {
    irA(ruta);
    render(<App />);
    expect(screen.getByRole('heading', { name: 'No encontramos esta página' })).toBeInTheDocument();
    expect(screen.queryByText('Panel del operador')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ir al inicio' })).toHaveAttribute('href', '/');
  });

  it('/m/:codigo no espera a un trozo de código: entra a la mesa con la API (T-2.4)', async () => {
    const sim = crearServicioEntradaSimulado();
    // Escanear **ve** la mesa (Spec 004): primero `mesa/ver`, y sólo si ya es comensal, `sesion/entrar`.
    const fetchFalso = vi.fn(
      async (url: string) =>
        new Response(JSON.stringify(url.endsWith('/mesa/ver') ? await sim.servicio.ver(CODIGO_SEMILLA) : await sim.servicio.entrar(CODIGO_SEMILLA)), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetchFalso);
    irA(`/m/${CODIGO_SEMILLA}`);
    render(<App />);
    // El comensal va en la entrada (T-2.5): sin estado de carga de área, directo a la entrada a la mesa.
    expect(screen.getByRole('status')).toHaveTextContent('Buscando tu mesa…');
    expect(await screen.findByRole('heading', { name: 'Estás en la mesa 7' })).toBeInTheDocument();
    expect((fetchFalso.mock.calls[0] as unknown as [string])[0]).toBe('/api/v1/p/mesa/ver');
    expect((fetchFalso.mock.calls[1] as unknown as [string])[0]).toBe('/api/v1/p/sesion/entrar');
  });

  it('una ruta desconocida muestra el 404 en el lenguaje de la marca con un enlace-botón', () => {
    irA('/esto-no-existe');
    render(<App />);
    expect(screen.getByRole('heading', { name: 'No encontramos esta página' })).toBeInTheDocument();
    const enlace = screen.getByRole('link', { name: 'Ir al inicio' });
    expect(enlace).toHaveAttribute('href', '/');
    expect(enlace).toHaveClass('boton', 'fantasma');
  });

  it.each(['/m/ABC123', '/m/%ZZ', '/m/%E0%A4%A', `/m/${'A'.repeat(101)}`, '/m/abc%00defghijklmnopqrstuvw'])(
    'un código que no puede ser de una mesa (%s) da la pantalla de mesa inválida sin llamar a la API',
    async (ruta) => {
      const fetchFalso = vi.fn();
      vi.stubGlobal('fetch', fetchFalso);
      irA(ruta);
      render(<App />);
      expect(await screen.findByRole('heading', { name: 'No encontramos esta mesa' })).toBeInTheDocument();
      expect(fetchFalso).not.toHaveBeenCalled();
    },
  );
});
