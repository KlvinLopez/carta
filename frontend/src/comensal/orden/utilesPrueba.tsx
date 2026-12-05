import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { vi } from 'vitest';

import { CODIGO_SEMILLA, crearServicioEntradaSimulado, type OpcionesEntradaSimulado } from '../../mocks/servicioEntradaSimulado';
import { crearServicioMenuSimulado } from '../../mocks/servicioMenuComensalSimulado';
import { crearServicioPlatilloSimulado } from '../../mocks/servicioPlatilloSimulado';
import { crearServicioOrdenSimulado, type OpcionesOrdenSimulado } from '../../mocks/servicioOrdenSimulado';
import { almacenEnMemoria, analiticaFalsa } from '../menu/utilesPrueba';
import { SesionMesa } from '../SesionMesa';
import { crearAlmacenOrden } from './almacenOrden';

export const avanzar = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

/** La mesa completa: entrada y canal simulados (línea normal), menú, detalle, orden y almacén en `localStorage`. */
export async function montarMesa(
  ruta = `/m/${CODIGO_SEMILLA}`,
  opciones: { entrada?: OpcionesEntradaSimulado; orden?: OpcionesOrdenSimulado; esperarMesa?: boolean; sims?: { entrada: ReturnType<typeof crearServicioEntradaSimulado>; orden: ReturnType<typeof crearServicioOrdenSimulado> } } = {},
) {
  const entrada = opciones.sims?.entrada ?? crearServicioEntradaSimulado({ linea: { modo: 'normal' }, ...opciones.entrada });
  const orden = opciones.sims?.orden ?? crearServicioOrdenSimulado({ alCambiar: (o) => entrada.fijarMiOrden(o), ...opciones.orden });
  const menu = crearServicioMenuSimulado();
  const platillo = crearServicioPlatilloSimulado();
  const cola = analiticaFalsa();
  const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const vista = render(
    <MemoryRouter initialEntries={[ruta]}>
      <Routes>
        <Route
          path="/m/:codigo/*"
          element={
            <SesionMesa
              codigo={CODIGO_SEMILLA}
              servicio={entrada.servicio}
              servicioMenu={menu.servicio}
              servicioPlatillo={platillo.servicio}
              servicioOrden={orden.servicio}
              almacenOrden={crearAlmacenOrden()}
              analitica={cola.analitica}
              almacenFiltros={almacenEnMemoria().almacen}
            />
          }
        />
      </Routes>
    </MemoryRouter>,
  );
  if (opciones.esperarMesa !== false) await screen.findByRole('button', { name: /^Mi orden/ });
  return { entrada, orden, menu, platillo, u, vista };
}

export async function abrirMiOrden(u: ReturnType<typeof userEvent.setup>) {
  await u.click(await screen.findByRole('button', { name: /^Mi orden/ }));
  return screen.findByRole('dialog');
}

export { screen, waitFor };

/** Una promesa que se resuelve o rechaza a mano. */
export function diferido<T>() {
  let resolver!: (v: T) => void;
  let rechazar!: (e: unknown) => void;
  const promesa = new Promise<T>((res, rej) => {
    resolver = res;
    rechazar = rej;
  });
  return { promesa, resolver, rechazar };
}
