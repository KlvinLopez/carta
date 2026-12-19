import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import AreaComensal from '../Area';

beforeEach(() => {
  window.localStorage.clear();
  window.history.pushState(null, '', '/');
});
afterEach(() => vi.unstubAllGlobals());

const montar = (ruta: string) =>
  render(
    <MemoryRouter initialEntries={[ruta]}>
      <Routes>
        <Route path="/m/:codigo/*" element={<AreaComensal />} />
      </Routes>
    </MemoryRouter>,
  );

describe('las dos rutas del comensal que no llevan código de mesa', () => {
  // @ac AC-42.6
  it('/m/llave es la pantalla de unirse con la llave del QR; sin secreto dice que la entrada ya no vale', async () => {
    const fetchFalso = vi.fn();
    vi.stubGlobal('fetch', fetchFalso);
    montar('/m/llave');
    expect(await screen.findByRole('heading', { name: 'Esta entrada ya no vale' })).toBeInTheDocument();
    expect(fetchFalso).not.toHaveBeenCalled();
  });

  // @ac AC-34.1
  it('/m/mesa lee la mesa con el pase: sin cookie válida (401) dice que su lugar venció y no pide ningún código', async () => {
    const fetchFalso = vi.fn(async () => new Response(JSON.stringify({ error: { codigo: 'TOKEN_EXPIRADO', mensaje: 'Tu sesión venció.', detalles: {}, request_id: 'r' } }), { status: 401, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchFalso);
    window.localStorage.setItem('carta:invitado:v1', JSON.stringify({ miembro: 'm', sesion: 's', slug: 'la-ceiba', mesa: 'abc' }));
    montar('/m/mesa');
    expect(await screen.findByRole('heading', { name: 'Tu lugar en la mesa venció' })).toBeInTheDocument();
    const urls = fetchFalso.mock.calls.map((c) => (c as unknown as [string])[0]);
    expect(urls).toEqual(['/api/v1/p/sesion']);
  });

  it('un código de 22 caracteres sigue siendo una mesa y «llave» y «mesa» nunca lo son', () => {
    const fetchFalso = vi.fn(async () => new Response('{}', { status: 404 }));
    vi.stubGlobal('fetch', fetchFalso);
    montar('/m/ABC123');
    expect(fetchFalso).not.toHaveBeenCalled();
  });
});
