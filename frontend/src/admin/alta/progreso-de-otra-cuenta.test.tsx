import { render } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { crearServidorBajaSimulado, LA_CEIBA } from '../../mocks/servidorBajaSimulado';
import AreaOperador from '../Area';
import type { AlCambiarSesion, ProveedorAcceso } from '../acceso/proveedor';
import type { FabricaProveedor } from '../acceso/Sesion';
import { CLAVE_ALTA } from '../almacen';

const ANA = { correo: 'ana@ejemplo.mx', nombre: 'Ana' };
const BETO = { correo: 'beto@ejemplo.mx', nombre: 'Beto' };
/** El reloj con el que el `Scheduler` de React decide cuándo ceder. */
const RELOJ_DEL_SCHEDULER = performance;

/** El panel en `/admin/alta` con Ana dentro; `entra` es lo que hace Firebase cuando otra pestaña entra con otra cuenta. */
function montar() {
  const servidor = crearServidorBajaSimulado({});
  vi.stubGlobal('fetch', servidor.fetch);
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
  render(
    <MemoryRouter initialEntries={['/admin/alta']}>
      <Routes>
        <Route path="/admin/*" element={<AreaOperador fabrica={(async () => proveedor) as FabricaProveedor} />} />
      </Routes>
    </MemoryRouter>,
  );
  return { entra: (usuario: typeof ANA, token: string) => alCambiar(usuario, token) };
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('T-4.127: el asistente de alta no vuelve a guardar lo de la cuenta anterior', () => {
  it('entrar otra cuenta justo al pintarse el asistente no le deja el avance de la anterior', async () => {
    window.sessionStorage.setItem(
      CLAVE_ALTA,
      JSON.stringify({ paso: 'listo', restaurante: LA_CEIBA, importacionId: null, menuCreado: true, mesas: [], equipo: [] }),
    );
    const { entra } = montar();
    // Beto entra en cuanto se pinta lo de Ana, antes de que React corra los efectos que dejó pendientes: un
    // `MutationObserver` avisa en ese hueco. Sin `act`, que los correría al instante y escondería el fallo, y con el
    // reloj del `Scheduler` adelantado para que ceda tras cada tarea: si no, a veces corre los efectos en la misma
    // tarea que pintó y el hueco sólo aparece con la máquina cargada.
    let reloj = RELOJ_DEL_SCHEDULER.now();
    vi.spyOn(RELOJ_DEL_SCHEDULER, 'now').mockImplementation(() => (reloj += 10));
    const entorno = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const antes = entorno.IS_REACT_ACT_ENVIRONMENT;
    entorno.IS_REACT_ACT_ENVIRONMENT = false;
    let entrado = false;
    const observador = new MutationObserver(() => {
      if (entrado || !document.body.textContent?.includes(LA_CEIBA.nombre)) return;
      entrado = true;
      entra(BETO, 'token-beto');
    });
    observador.observe(document.body, { childList: true, subtree: true, characterData: true });
    try {
      await vi.waitFor(() => expect(entrado).toBe(true), { timeout: 4000 });
      await vi.waitFor(() => expect(document.body).toHaveTextContent('Paso 1 de 7'), { timeout: 4000 });
    } finally {
      observador.disconnect();
      entorno.IS_REACT_ACT_ENVIRONMENT = antes;
    }
    expect(document.body).not.toHaveTextContent(LA_CEIBA.nombre);
    expect(window.sessionStorage.getItem(CLAVE_ALTA) ?? '').not.toContain(LA_CEIBA.id);
  });
});
