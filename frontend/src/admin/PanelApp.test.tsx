// La aplicación del panel (ADR-023 §4): la que monta `panel.tsx`, con el mismo prefijo `/admin/…` de siempre.
// jsdom no carga Firebase: sin `VITE_FIREBASE_*` la pantalla de acceso sale «sin configurar», y basta para ver rutas.
import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { PanelApp } from './PanelApp';

const irA = (ruta: string) => window.history.replaceState({}, '', ruta);
afterEach(() => irA('/'));

const acceso = () => screen.findByRole('heading', { name: 'Tu restaurante, listo en minutos' });

describe('PanelApp', () => {
  // @ac AC-43.8
  it.each(['/admin', '/admin/acceso', '/admin/menu', '/admin/pedidos/mesa/x'])('%s llega al panel: sin sesión, al acceso', async (ruta) => {
    irA(ruta);
    render(<PanelApp />);
    expect(await acceso()).toBeInTheDocument();
    expect(window.location.pathname).toBe('/admin/acceso');
  });

  it('la raíz lleva a /admin, como la redirección del servidor', async () => {
    irA('/');
    render(<PanelApp />);
    expect(await acceso()).toBeInTheDocument();
  });

  it('un carácter de control codificado no deja la pantalla en blanco', async () => {
    irA('/admin/menu%0A');
    render(<PanelApp />);
    expect(await acceso()).toBeInTheDocument();
  });

  it.each(['/m/abc', '/staff/la-ceiba', '/otra'])('%s no existe en el panel: lo dice y ofrece volver', async (ruta) => {
    irA(ruta);
    render(<PanelApp />);
    expect(screen.getByRole('heading', { name: 'No encontramos esta página' })).toBeInTheDocument();
    const volver = screen.getByRole('link', { name: 'Ir a mi panel' });
    expect(volver).toHaveAttribute('href', '/admin');
    volver.click();
    await waitFor(() => expect(window.location.pathname).toBe('/admin/acceso'));
  });
});
