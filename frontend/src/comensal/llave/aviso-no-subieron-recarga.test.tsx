/**
 * Lo que no subió a la orden viaja con la navegación hasta `/m/mesa`, y el historial lo conserva: al cerrar el aviso hay que
 * quitarlo de ahí, o una recarga lo vuelve a decir y la persona pide dos veces lo que ya volvió a agregar. Aquí corre el área
 * real del comensal sobre el historial del navegador; sólo los servicios de `SesionMesa` son simulados.
 */
import { pasaElFrenoDelAviso } from './utilesPrueba';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { crearServicioEntradaSimulado } from '../../mocks/servicioEntradaSimulado';
import { crearServicioMenuSimulado } from '../../mocks/servicioMenuComensalSimulado';
import { crearServicioOrdenSimulado } from '../../mocks/servicioOrdenSimulado';
import AreaComensal from '../Area';
import type { SesionMesa } from '../SesionMesa';
import { CIFRAS, SECRETO } from './utilesPrueba';
import { BARRA } from '../mesa/utilesPrueba';

const simulados = vi.hoisted(() => ({ props: {} as Record<string, unknown> }));
vi.mock('../SesionMesa', async (original) => {
  const real = await original<{ SesionMesa: typeof SesionMesa }>();
  return { SesionMesa: (props: ComponentProps<typeof SesionMesa>) => <real.SesionMesa {...props} {...simulados.props} /> };
});

const AVISO = /No pudimos subir a tu orden: Guacamole de la casa|No subimos Tostadas de atún a tu orden/;

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.useRealTimers();
  window.history.replaceState(null, '', '/');
});

function pintar() {
  return render(
    <BrowserRouter>
      <Routes>
        <Route path="/m/:codigo/*" element={<AreaComensal />} />
      </Routes>
    </BrowserRouter>,
  );
}

async function llegarDeLaLlave(estado: { noSubieron?: string[]; notaLarga?: string[] }) {
  const entrada = crearServicioEntradaSimulado({ modo: 'llave' });
  entrada.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 4 });
  const pase = await entrada.servicio.unirse({ llave: SECRETO, minutosMenu: 0, orden: [] }, 'clave-1');
  simulados.props = { servicio: entrada.servicio, servicioMenu: crearServicioMenuSimulado().servicio, servicioOrden: crearServicioOrdenSimulado().servicio };
  // Al llegar de verdad, la mesa ya quedó guardada en el teléfono: sin eso, el historial solo no vale (T-4.145).
  window.localStorage.setItem('carta:invitado:v1', JSON.stringify({ miembro: pase.miembro.id, sesion: pase.sesion.id, slug: pase.sesion.restaurante.slug }));
  // La forma en que el enrutador guarda el estado de una entrada del historial.
  window.history.replaceState({ usr: { entrada: pase, ...estado }, key: 'llegada', idx: 0 }, '', '/m/mesa');
  pintar();
  await screen.findByRole('button', { name: BARRA });
}

const recargar = async () => {
  cleanup();
  pintar();
  await screen.findByRole('button', { name: BARRA });
};
const estadoDelHistorial = () => (window.history.state as { usr: Record<string, unknown> }).usr;

describe('el aviso de lo que no subió, tras recargar `/m/mesa` (AC-10.1)', () => {
  // @ac AC-10.1
  it.each<[string, { noSubieron?: string[]; notaLarga?: string[] }]>([
    ['por su nota', { notaLarga: ['Tostadas de atún'] }],
    ['porque ya no se puede pedir', { noSubieron: ['Guacamole de la casa'] }],
  ])('%s: sin tocar «Entendido» vuelve a salir; cerrado, ya no', async (_caso, estado) => {
    const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await llegarDeLaLlave(estado);
    expect(screen.getByText(AVISO)).toBeInTheDocument();
    await recargar();
    expect(screen.getByText(AVISO)).toBeInTheDocument();
    await pasaElFrenoDelAviso();
    await u.click(screen.getByRole('button', { name: 'Entendido' }));
    expect(screen.queryByText(AVISO)).toBeNull();
    await recargar();
    expect(screen.queryByText(AVISO)).toBeNull();
    // Lo demás de la navegación se queda como estaba.
    expect(Object.keys(estadoDelHistorial())).toEqual(['entrada']);
    expect(window.location.pathname).toBe('/m/mesa');
  });

  // @ac AC-10.1
  it('cerrar el aviso no deja otra entrada: «atrás» lleva a la pantalla anterior, no a la misma con el aviso', async () => {
    const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    window.history.replaceState(null, '', '/antes');
    window.history.pushState(null, '', '/m/mesa');
    await llegarDeLaLlave({ notaLarga: ['Tostadas de atún'] });
    await pasaElFrenoDelAviso();
    await u.click(screen.getByRole('button', { name: 'Entendido' }));
    window.history.back();
    await waitFor(() => expect(window.location.pathname).toBe('/antes'));
  });
});
