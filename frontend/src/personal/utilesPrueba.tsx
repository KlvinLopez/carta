import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect } from 'react';
import { MemoryRouter, Route, Routes, useNavigate, type NavigateFunction } from 'react-router-dom';
import { vi } from 'vitest';

import { crearServicioOpSimulado, SLUG_SIMULADO, PIN_SIMULADO, idMesa, type OpcionesOpSimulado, type OpSimulado } from '../mocks/servicioOpSimulado';
import type { Alerta } from './alerta';
import { AppPersonal } from './Area';
import { anotarEntrada } from './entradaEnEsteTelefono';

export const avanzar = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

export function ocultar(oculto: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => oculto });
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

export function alertaFalsa() {
  return { sonar: vi.fn<() => void>(), soltar: vi.fn<() => void>() } satisfies Alerta;
}

/**
 * El «atrás» del navegador sin pintar nada en la pantalla: `Capturar` va dentro del router de la prueba y `atras` hace
 * `navigate(-1)`, así que se sale de una vista con su hoja todavía abierta, sin tocar ningún botón de la app.
 */
export function historialDelNavegador() {
  let navegar: NavigateFunction | null = null;
  const guardar = (n: NavigateFunction) => {
    navegar = n;
  };
  function Capturar() {
    const n = useNavigate();
    useEffect(() => guardar(n), [n]);
    return null;
  }
  return { Capturar, atras: () => act(() => void navegar!(-1)) };
}

/** `/staff/la-ceiba` con el servidor simulado (línea normal) y la alerta sonora espiada. */
export async function montar(
  opciones: OpcionesOpSimulado & { ruta?: string | string[]; esperarMesas?: boolean; preparar?: (op: OpSimulado) => void; sinEntrada?: boolean } = {},
) {
  // Por omisión, alguien ya entró con su PIN en este teléfono (T-4.69): así se abre el piso sin pasar por los nombres.
  if (!opciones.sinEntrada) anotarEntrada(SLUG_SIMULADO);
  const op = crearServicioOpSimulado({ linea: { modo: 'normal' }, ...opciones });
  opciones.preparar?.(op);
  const alerta = alertaFalsa();
  const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const { Capturar, atras } = historialDelNavegador();
  render(
    <MemoryRouter initialEntries={[opciones.ruta ?? `/staff/${SLUG_SIMULADO}`].flat()}>
      <Capturar />
      <Routes>
        <Route path="/staff/:slug/*" element={<AppPersonal servicio={op.servicio} alerta={alerta} />} />
      </Routes>
    </MemoryRouter>,
  );
  if (opciones.esperarMesas !== false) await screen.findByRole('heading', { name: 'Mesas' });
  return { op, alerta, u, atras };
}

export async function entrarConPin(u: ReturnType<typeof userEvent.setup>, nombre: string, pin = PIN_SIMULADO) {
  await u.click(await screen.findByRole('button', { name: `Entrar como ${nombre}` }));
  for (const d of pin) await u.click(screen.getByRole('button', { name: d }));
  await u.click(screen.getByRole('button', { name: 'Entrar' }));
}

export { screen };

/** `/staff/la-ceiba/mesa/<id>` con la mesa ya sembrada: espera el encabezado del detalle. */
export async function montarMesa(numero: number, preparar: (op: OpSimulado) => void, opciones: OpcionesOpSimulado = {}) {
  const r = await montar({ ...opciones, preparar, ruta: `/staff/${SLUG_SIMULADO}/mesa/${idMesa(numero)}`, esperarMesas: false });
  await screen.findByRole('heading', { name: `Mesa ${numero}` });
  return r;
}
