/**
 * Las pantallas de verdad, montadas por el área del panel: Personal y Ajustes piden el aviso del equipo y lo pintan
 * (T-4.115, AC-49.14 y AC-49.15). Las demás pruebas les dan el servicio a mano y no verían que se les quitara.
 */
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { restauranteSemilla } from '../../mocks/servicioAjustesSimulado';
import { avisoDelEquipoSimulado } from '../../mocks/servicioAvisoEquipoSimulado';
import type { ProveedorAcceso } from '../acceso/proveedor';
import { CLAVE_ALTA } from '../almacen';
import AreaOperador from '../Area';
import { RESTAURANTE } from './utilesPrueba';

const sesion = {
  suscribir: (cambio) => {
    cambio({ correo: 'lupe@ejemplo.mx', nombre: 'Lupe' }, 'tok');
    return () => {};
  },
  renovar: async () => 'tok',
  salir: async () => {},
  esEnlace: async () => false,
  entrarConGoogle: async () => {},
  enviarEnlace: async () => {},
  completarEnlace: async () => {},
  entrarOtraVezConGoogle: async () => 't',
  completarEnlaceOtraVez: async () => 't',
} satisfies ProveedorAcceso;

function abrir(ruta: string): string[] {
  const pedidas: string[] = [];
  vi.stubGlobal('fetch', async (url: URL) => {
    pedidas.push(url.pathname);
    const cuerpo = url.pathname.endsWith('/aviso-del-equipo')
      ? avisoDelEquipoSimulado({ falta: ['domicilio'] })
      : url.pathname.endsWith('/admin/restaurantes')
        ? [{ ...restauranteSemilla, id: RESTAURANTE.id, direccion: null }]
        : url.pathname.endsWith('/aparatos')
          ? { aparatos: [] }
          : [];
    return new Response(JSON.stringify(cuerpo), { status: 200 });
  });
  render(
    <MemoryRouter initialEntries={[ruta]}>
      <Routes>
        <Route path="/admin/*" element={<AreaOperador fabrica={async () => sesion} />} />
      </Routes>
    </MemoryRouter>,
  );
  return pedidas;
}

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
});

const RUTA_DEL_AVISO = `/api/v1/admin/restaurantes/${RESTAURANTE.id}/aviso-del-equipo`;

describe('las pantallas de verdad del panel', () => {
  // @ac AC-49.15
  it('`/admin/personal` pide el aviso de su restaurante y lo ofrece', async () => {
    const pedidas = abrir('/admin/personal');
    expect(await screen.findByRole('heading', { name: 'El aviso que leerá tu equipo' }, { timeout: 5000 })).toBeInTheDocument();
    expect(pedidas).toContain(RUTA_DEL_AVISO);
  });

  // @ac AC-49.15
  it('al crear un restaurante, «Tu equipo» lo ofrece con los datos de ése', async () => {
    window.sessionStorage.setItem(CLAVE_ALTA, JSON.stringify({ paso: 'personal', restaurante: RESTAURANTE, mesas: [], equipo: [] }));
    const pedidas = abrir('/admin/alta');
    expect(await screen.findByRole('heading', { name: 'El aviso que leerá tu equipo' }, { timeout: 5000 })).toBeInTheDocument();
    expect(pedidas).toContain(RUTA_DEL_AVISO);
  });

  // @ac AC-49.14
  it('`/admin/ajustes` pide el aviso y dice lo que le falta al del equipo', async () => {
    const pedidas = abrir('/admin/ajustes');
    expect(await screen.findByText(/Falta tu domicilio\. Sin él, el aviso de privacidad de tu equipo/, {}, { timeout: 5000 })).toBeInTheDocument();
    expect(pedidas).toContain(RUTA_DEL_AVISO);
  });
});
