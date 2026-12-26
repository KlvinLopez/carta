import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BAR_NORTE, crearServidorBajaSimulado, LA_CEIBA } from '../../mocks/servidorBajaSimulado';
import AreaOperador from '../Area';
import type { AlCambiarSesion, ProveedorAcceso } from '../acceso/proveedor';
import type { FabricaProveedor } from '../acceso/Sesion';
import { CLAVE_ALTA, CLAVE_RESTAURANTE } from '../almacen';
import type { Restaurante } from './tipos';

/**
 * T-4.99 (US-25): quien ya tiene un restaurante y da de alta otro sigue con el nuevo, no con el de antes. El panel
 * entero: el asistente vive fuera de `RestauranteProvider`, así que sólo el almacenamiento los une.
 */
const NUEVO: Restaurante = { ...LA_CEIBA, id: '00000000-0000-4000-8000-0000000000d4', nombre: 'Taquería El Paso', slug: 'taqueria-el-paso' };

const json = (cuerpo: unknown, estado = 200) =>
  new Response(JSON.stringify(cuerpo), { status: estado, headers: { 'Content-Type': 'application/json' } });

type FalloDelAlta = 'sin-red' | 'invalido';

/** La Ceiba y, al darlo de alta, el nuevo al final de la lista: sin elegirlo, el panel enseña el primero. */
function montar({ ruta = '/admin/alta', yaCreado = false, alta = null as FalloDelAlta | null } = {}) {
  const servidor = crearServidorBajaSimulado({});
  const lista = [LA_CEIBA, ...(yaCreado ? [NUEVO] : [])];
  let creaciones = 0;
  const pedir = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const ruta = new URL(String(url), 'http://panel.localhost').pathname;
    if (ruta === '/api/v1/admin/restaurantes' && init?.method === 'POST') {
      creaciones += 1;
      if (alta === 'sin-red') throw new TypeError('Failed to fetch');
      if (alta === 'invalido') {
        return json({ error: { codigo: 'PAYLOAD_INVALIDO', mensaje: 'Revisa lo que escribiste.', detalles: {}, request_id: null } }, 422);
      }
      lista.push(NUEVO);
      return json(NUEVO, 201);
    }
    if (ruta === '/api/v1/admin/restaurantes') return json(lista);
    return servidor.fetch(url, init);
  });
  vi.stubGlobal('fetch', pedir);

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
      queueMicrotask(() => alCambiar({ correo: 'ana@ejemplo.mx', nombre: 'Ana' }, 'token-ana'));
      return () => {};
    }),
  } satisfies ProveedorAcceso;

  const u = userEvent.setup();
  render(
    <MemoryRouter initialEntries={[ruta]}>
      <Routes>
        <Route path="/admin/*" element={<AreaOperador fabrica={(async () => proveedor) as FabricaProveedor} />} />
      </Routes>
    </MemoryRouter>,
  );
  return { u, creaciones: () => creaciones };
}

type U = ReturnType<typeof userEvent.setup>;
const LARGO = { timeout: 8000 };

async function paso1(u: U) {
  await u.type(await screen.findByLabelText('Nombre del restaurante', {}, LARGO), NUEVO.nombre);
  await u.click(screen.getByRole('button', { name: 'Continuar' }));
}

/** «Atrás» del navegador abre la hoja de salida del asistente. */
async function salirDelAsistente(u: U) {
  fireEvent.popState(window);
  const hoja = await screen.findByRole('dialog', { name: '¿Salir del asistente?' });
  await u.click(within(hoja).getByRole('button', { name: 'Salir' }));
}

/** El panel mira el nuevo y el selector tiene los dos. */
async function panelConElNuevo(u: U) {
  const selector = await screen.findByRole('button', { name: new RegExp(`${NUEVO.nombre}|${LA_CEIBA.nombre}`) }, LARGO);
  expect(selector).toHaveTextContent(NUEVO.nombre);
  await u.click(selector);
  const hoja = screen.getByRole('dialog', { name: 'Tus restaurantes' });
  expect(within(hoja).getByRole('button', { name: new RegExp(`^${NUEVO.nombre}.*activo`) })).toHaveAttribute('aria-current', 'true');
  expect(within(hoja).getByRole('button', { name: new RegExp(`^${LA_CEIBA.nombre}`) })).not.toHaveAttribute('aria-current');
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.localStorage.setItem(CLAVE_RESTAURANTE, LA_CEIBA.id);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// El asistente y cada sección del panel son trozos aparte: la primera vez tardan más que lo de siempre.
describe('T-4.99: el restaurante recién dado de alta es el que se ve', { timeout: 20_000 }, () => {
  it('al terminar el asistente con «Ir a mi panel»', async () => {
    const { u } = montar();
    await paso1(u);
    await u.click(await screen.findByRole('button', { name: 'Prefiero capturarla a mano' }));
    await u.click(await screen.findByRole('button', { name: 'Omitir por ahora' }));
    await screen.findByRole('heading', { name: 'Tu equipo' });
    await u.click(screen.getByRole('button', { name: 'Omitir por ahora' }));
    await u.click(await screen.findByRole('link', { name: 'Ir a mi panel' }));
    await panelConElNuevo(u);
  });

  it('al salir del asistente tras el primer paso', async () => {
    const { u } = montar();
    await paso1(u);
    await screen.findByRole('heading', { name: 'Sube tu carta' });
    // Ya quedó anotado: también vale para quien cierra la pestaña aquí mismo.
    expect(window.localStorage.getItem(CLAVE_RESTAURANTE)).toBe(NUEVO.id);
    await salirDelAsistente(u);
    await panelConElNuevo(u);
  });

  it('al reanudar un alta a medias, aunque entretanto se haya elegido otro', async () => {
    window.sessionStorage.setItem(
      CLAVE_ALTA,
      JSON.stringify({ paso: 'mesas', restaurante: NUEVO, importacionId: null, menuCreado: false, mesas: [], equipo: [] }),
    );
    const { u, creaciones } = montar({ yaCreado: true });
    await screen.findByRole('button', { name: 'Omitir por ahora' }, LARGO);
    await salirDelAsistente(u);
    await panelConElNuevo(u);
    expect(creaciones()).toBe(0);
  });

  it.each([
    ['el alta vuelve con 422', 'invalido' as const],
    ['el alta se queda sin respuesta', 'sin-red' as const],
  ])('control: si %s, el elegido no cambia', async (_caso, alta) => {
    const { u, creaciones } = montar({ alta });
    await paso1(u);
    await screen.findByRole('alert');
    expect(creaciones()).toBe(1);
    expect(window.localStorage.getItem(CLAVE_RESTAURANTE)).toBe(LA_CEIBA.id);
  });

  it('control: abrir el asistente sin crear nada no cambia el elegido', async () => {
    // Uno que no es el primero de ninguna lista: olvidarlo también se notaría.
    window.localStorage.setItem(CLAVE_RESTAURANTE, BAR_NORTE.id);
    montar();
    await screen.findByLabelText('Nombre del restaurante', {}, LARGO);
    await waitFor(() => expect(window.localStorage.getItem(CLAVE_RESTAURANTE)).toBe(BAR_NORTE.id));
  });

  it('con el almacenamiento bloqueado el alta sigue su camino', async () => {
    for (const metodo of ['getItem', 'setItem', 'removeItem'] as const) {
      vi.spyOn(Storage.prototype, metodo).mockImplementation(() => {
        throw new DOMException('bloqueado', 'SecurityError');
      });
    }
    const { u } = montar();
    await paso1(u);
    await screen.findByRole('heading', { name: 'Sube tu carta' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
