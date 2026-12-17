import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { vi } from 'vitest';

import { CODIGO_SEMILLA, crearServicioEntradaSimulado, type OpcionesEntradaSimulado } from '../../mocks/servicioEntradaSimulado';
import { crearServicioMenuSimulado } from '../../mocks/servicioMenuComensalSimulado';
import { crearServicioPlatilloSimulado } from '../../mocks/servicioPlatilloSimulado';
import { crearServicioCuentaSimulado, type OpcionesCuentaSimulado } from '../../mocks/servicioCuentaSimulado';
import { crearServicioOrdenSimulado, type OpcionesOrdenSimulado } from '../../mocks/servicioOrdenSimulado';
import { crearAlmacenPropina, type AlmacenPropina } from '../cuenta/propina';
import { almacenEnMemoria, analiticaFalsa } from '../menu/utilesPrueba';
import { SesionMesa } from '../SesionMesa';
import { crearAlmacenOrden } from './almacenOrden';

export const avanzar = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

/** La mesa completa: entrada y canal simulados (línea normal), menú, detalle, orden y almacén en `localStorage`. */
/** Un almacén de propina por defecto en memoria (el de `localStorage` sirve igual; éste no se pisa entre pruebas). */
export function almacenPropinaEnMemoria(inicial: number | null = null): AlmacenPropina {
  const datos = new Map<string, string>();
  if (inicial !== null) datos.set('carta:propina:v1', JSON.stringify({ v: 1, porcentaje: inicial }));
  const almacen = {
    getItem: (k: string) => datos.get(k) ?? null,
    setItem: (k: string, v: string) => void datos.set(k, v),
    removeItem: (k: string) => void datos.delete(k),
  } as unknown as Storage;
  return crearAlmacenPropina(() => almacen);
}

export async function montarMesa(
  ruta = `/m/${CODIGO_SEMILLA}`,
  opciones: {
    entrada?: OpcionesEntradaSimulado;
    orden?: OpcionesOrdenSimulado;
    cuenta?: OpcionesCuentaSimulado;
    /** Porcentaje de propina por defecto guardado en el teléfono; `null` = nunca eligió. */
    propinaPorDefecto?: number | null;
    esperarMesa?: boolean;
    /** Deja la mesa como estaba «antes» de abrir la app (una recarga con el pago ya validado, una ronda ya servida…). */
    preparar?: (s: { entrada: ReturnType<typeof crearServicioEntradaSimulado>; orden: ReturnType<typeof crearServicioOrdenSimulado>; cuenta: ReturnType<typeof crearServicioCuentaSimulado> }) => void;
    /** «Seguir en la mesa N» de «ya estás en otra mesa»: sin esto sería una carga completa de la página. */
    irAMesa?: (codigo: string) => void;
    sims?: { entrada: ReturnType<typeof crearServicioEntradaSimulado>; orden: ReturnType<typeof crearServicioOrdenSimulado> };
  } = {},
) {
  const entrada = opciones.sims?.entrada ?? crearServicioEntradaSimulado({ linea: { modo: 'normal' }, ...opciones.entrada });
  const orden = opciones.sims?.orden ?? crearServicioOrdenSimulado({ alCambiar: (o) => entrada.fijarMiOrden(o), ...opciones.orden });
  // La cuenta cambia el estado del comensal en la mesa (como el servidor: cambia el ETag de su estado y avisa).
  const cuenta = crearServicioCuentaSimulado({
    alCambiar: (c) => entrada.fijarFase(c.estado === 'pagada' ? 'pagada' : c.estado === 'cuenta_cerrada' ? 'cuenta_cerrada' : 'armando'),
    ...opciones.cuenta,
  });
  opciones.preparar?.({ entrada, orden, cuenta });
  const almacenPropina = almacenPropinaEnMemoria(opciones.propinaPorDefecto ?? null);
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
              servicioCuenta={cuenta.servicio}
              almacenPropina={almacenPropina}
              almacenOrden={crearAlmacenOrden()}
              analitica={cola.analitica}
              almacenFiltros={almacenEnMemoria().almacen}
              irAMesa={opciones.irAMesa}
            />
          }
        />
      </Routes>
    </MemoryRouter>,
  );
  if (opciones.esperarMesa !== false) await screen.findByRole('button', { name: /^Mi orden/ });
  return { entrada, orden, cuenta, almacenPropina, menu, platillo, u, vista };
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
