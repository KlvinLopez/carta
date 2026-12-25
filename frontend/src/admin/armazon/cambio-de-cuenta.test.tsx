import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BAR_NORTE, crearServidorBajaSimulado, LA_CEIBA } from '../../mocks/servidorBajaSimulado';
import AreaOperador from '../Area';
import type { AlCambiarSesion, ProveedorAcceso } from '../acceso/proveedor';
import type { FabricaProveedor } from '../acceso/Sesion';

const ANA = { correo: 'ana@ejemplo.mx', nombre: 'Ana' };
const BETO = { correo: 'beto@ejemplo.mx', nombre: 'Beto' };

/** El SDK simulado: `entra` es lo que hace Firebase cuando otra pestaña entra con otra cuenta (sin pasar por «sin sesión»). */
function crearProveedor() {
  let alCambiar: AlCambiarSesion = () => {};
  const proveedor = {
    entrarConGoogle: vi.fn(async () => {}),
    enviarEnlace: vi.fn(async () => {}),
    esEnlace: vi.fn(async () => false),
    completarEnlace: vi.fn(async () => {}),
    entrarOtraVezConGoogle: vi.fn(async () => 'token-ana'),
    completarEnlaceOtraVez: vi.fn(async () => 'token-ana'),
    renovar: vi.fn(async () => null as string | null),
    salir: vi.fn(async () => {}),
    suscribir: vi.fn((cambio: AlCambiarSesion) => {
      alCambiar = cambio;
      queueMicrotask(() => alCambiar(ANA, 'token-ana'));
      return () => {};
    }),
  } satisfies ProveedorAcceso;
  return { fabrica: (async () => proveedor) as FabricaProveedor, entra: (usuario: typeof ANA, token: string) => alCambiar(usuario, token) };
}

/** Ana tiene La Ceiba y Beto el Bar Norte. */
function montar(ruta = '/admin/ajustes') {
  const servidor = crearServidorBajaSimulado({});
  const pedir = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const ruta = new URL(String(url), 'http://panel.localhost').pathname;
    if (ruta === '/api/v1/admin/restaurantes') {
      const deBeto = new Headers(init?.headers).get('Authorization') === 'Bearer token-beto';
      return new Response(JSON.stringify([deBeto ? BAR_NORTE : LA_CEIBA]), { headers: { 'Content-Type': 'application/json' } });
    }
    return servidor.fetch(url, init);
  });
  vi.stubGlobal('fetch', pedir);
  const prov = crearProveedor();
  render(
    <MemoryRouter initialEntries={[ruta]}>
      <Routes>
        <Route path="/admin/*" element={<AreaOperador fabrica={prov.fabrica} />} />
      </Routes>
    </MemoryRouter>,
  );
  return { pedir, ...prov };
}

const listas = (pedir: ReturnType<typeof montar>['pedir']) => pedir.mock.calls.filter(([u]) => String(u).endsWith('/admin/restaurantes')).length;

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe('T-4.69: en la misma pestaña entra otra cuenta', () => {
  it('no quedan los restaurantes de la anterior: se piden los de la nueva', async () => {
    const { entra, pedir } = montar();
    await screen.findByRole('button', { name: `Dar de baja ${LA_CEIBA.nombre}` }, { timeout: 5000 });
    act(() => entra(BETO, 'token-beto'));
    expect((await screen.findAllByText(BAR_NORTE.nombre, {}, { timeout: 3000 })).length).toBeGreaterThan(0);
    expect(document.body).not.toHaveTextContent(LA_CEIBA.nombre);
    expect(listas(pedir)).toBe(2);
  });

  it('el asistente de alta empieza de cero: ni en pantalla ni guardado queda lo de la anterior', async () => {
    window.sessionStorage.setItem('carta.alta.progreso', JSON.stringify({ paso: 'listo', restaurante: LA_CEIBA, importacionId: null, menuCreado: true, mesas: [], equipo: [] }));
    const { entra } = montar('/admin/alta');
    await screen.findByRole('heading', { name: `¡${LA_CEIBA.nombre} está listo!` }, { timeout: 4000 });
    act(() => entra(BETO, 'token-beto'));
    await waitFor(() => expect(document.body).not.toHaveTextContent(LA_CEIBA.nombre), { timeout: 4000 });
    expect(window.sessionStorage.getItem('carta.alta.progreso') ?? '').not.toContain(LA_CEIBA.id);
  });

  it('renovar el token de la misma cuenta no vuelve a pedir nada', async () => {
    const { entra, pedir } = montar();
    await screen.findByRole('button', { name: `Dar de baja ${LA_CEIBA.nombre}` }, { timeout: 5000 });
    act(() => entra(ANA, 'token-ana-nuevo'));
    await act(async () => {});
    await waitFor(() => expect(listas(pedir)).toBe(1));
  });
});
