/**
 * «El aviso que leerá tu equipo» en Personal y lo que Ajustes le dice al dueño (T-4.115, AC-49.14 y AC-49.15).
 */
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { crearServicioAjustesSimulado, restauranteSemilla } from '../../mocks/servicioAjustesSimulado';
import { avisoDelEquipoSimulado, crearServicioAvisoEquipoSimulado } from '../../mocks/servicioAvisoEquipoSimulado';
import { crearServicioPersonalSimulado } from '../../mocks/servicioPersonalSimulado';
import { PantallaAjustesConServicio } from '../ajustes/PantallaAjustes';
import type { Restaurante } from '../armazon/RestauranteActivo';
import { validador } from '../gestion/utilesContrato';
import { olvidarLoQueEstaEnDuda } from '../gestion/useGuardadoConDuda';
import { PantallaPersonalConServicio } from './PantallaPersonal';
import { crearServicioAvisoEquipo, type ServicioAvisoEquipo } from './servicioAviso';
import { RESTAURANTE } from './utilesPrueba';

const FALTA_DOMICILIO = 'Falta tu domicilio. Sin él, el aviso de privacidad de tu equipo está incompleto.';
const FALTA_CORREO = 'Falta tu correo. Sin él, el aviso de privacidad de tu equipo está incompleto.';
const TITULO = 'El aviso que leerá tu equipo';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const asentar = () => act(async () => new Promise((r) => setTimeout(r, 0)));

function personal(aviso: ServicioAvisoEquipo, vacio = false) {
  const sim = crearServicioPersonalSimulado(vacio ? { personal: [] } : {});
  render(<PantallaPersonalConServicio servicio={sim.servicio} servicioAviso={aviso} restaurante={RESTAURANTE} />);
  return { u: userEvent.setup() };
}

describe('Personal: el aviso que leerá tu equipo', () => {
  // @ac AC-49.15
  it.each([false, true])('se lee y se enseña antes de agregar a alguien (sin equipo: %s)', async (vacio) => {
    const sim = crearServicioAvisoEquipoSimulado();
    const { u } = personal(sim.servicio, vacio);
    const titulo = await screen.findByRole('heading', { name: TITULO });
    const agregar = screen.getByRole('button', { name: 'Agregar persona' });
    const leer = screen.getByRole('button', { name: 'Leer el aviso' });
    expect(leer).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(/es responsable de tus datos/)).not.toBeInTheDocument();

    await u.click(leer);
    const seccion = titulo.closest('section')!;
    expect(within(seccion).getByRole('button', { name: 'Ocultar el aviso' })).toHaveAttribute('aria-expanded', 'true');
    expect(within(seccion).getByRole('heading', { name: 'En la pantalla del PIN' })).toBeInTheDocument();
    expect(within(seccion).getByRole('heading', { name: 'Al tocar «Aviso de privacidad»' })).toBeInTheDocument();
    expect(within(seccion).getByText(/La Ceiba, con domicilio en Calle Inventada 1, es responsable/)).toBeInTheDocument();
    expect(within(seccion).getByRole('heading', { name: '1. Quién es responsable' })).toBeInTheDocument();
    expect(within(seccion).getByText('Texto en revisión: todavía no vale.')).toBeInTheDocument();
    expect(agregar).toBeInTheDocument();
  });

  // @ac AC-49.5
  it('con los textos sin publicar no aparece nada', async () => {
    const sim = crearServicioAvisoEquipoSimulado({ publicados: false });
    personal(sim.servicio);
    await screen.findByRole('heading', { name: 'Valeria Ruiz' });
    await asentar();
    expect(sim.cuantas()).toBe(1);
    expect(screen.queryByRole('heading', { name: TITULO })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Leer el aviso' })).not.toBeInTheDocument();
  });

  // @ac AC-49.15
  it('si no llega, se vuelve a pedir solo y el resto de Personal sigue igual', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const sim = crearServicioAvisoEquipoSimulado();
    sim.fallarSiguiente(new ErrorApi(0, 'SIN_CONEXION', 'Sin conexión.'));
    personal(sim.servicio);
    await screen.findByRole('heading', { name: 'Valeria Ruiz' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(8_000));
    expect(await screen.findByRole('heading', { name: TITULO })).toBeInTheDocument();
    expect(sim.cuantas()).toBe(2);
  });

  // @ac AC-49.5
  it('un servidor anterior (404) es como sin publicar y no se insiste', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const sim = crearServicioAvisoEquipoSimulado();
    sim.fallarSiguiente(new ErrorApi(404, 'RECURSO_NO_ENCONTRADO', 'No existe.'));
    personal(sim.servicio);
    await screen.findByRole('heading', { name: 'Valeria Ruiz' });
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(sim.cuantas()).toBe(1);
    expect(screen.queryByRole('heading', { name: TITULO })).not.toBeInTheDocument();
  });
});

function ajustes(aviso: ReturnType<typeof crearServicioAvisoEquipoSimulado>, inicial: Partial<Restaurante> = {}) {
  olvidarLoQueEstaEnDuda();
  const restaurante = { ...restauranteSemilla, ...inicial };
  const sim = crearServicioAjustesSimulado({ restaurante });
  function Anfitrion() {
    const [r, setR] = useState<Restaurante>(restaurante);
    return <PantallaAjustesConServicio servicio={sim.servicio} avisoEquipo={aviso.servicio} restaurante={r} alGuardar={setR} />;
  }
  render(
    <MemoryRouter>
      <Anfitrion />
    </MemoryRouter>,
  );
  return { u: userEvent.setup() };
}

describe('Ajustes: quién lee el domicilio y el correo', () => {
  // @ac AC-49.14
  it('dice que el equipo los lee y, si faltan, que el aviso está incompleto', async () => {
    const sim = crearServicioAvisoEquipoSimulado();
    ajustes(sim, { direccion: null, email: null });
    expect(await screen.findByText(FALTA_DOMICILIO)).toBeInTheDocument();
    expect(screen.getByText(FALTA_CORREO)).toBeInTheDocument();
    expect(screen.getByLabelText('Domicilio')).toHaveAccessibleDescription(/Tu equipo lo lee en su aviso de privacidad/);
    expect(screen.getByLabelText('Correo')).toHaveAccessibleDescription(/Tu equipo lo lee en su aviso de privacidad/);
    expect(screen.getByLabelText('Teléfono')).not.toHaveAccessibleDescription(/equipo/);
  });

  // @ac AC-49.14
  it('al guardar el domicilio deja de decir que falta', async () => {
    const sim = crearServicioAvisoEquipoSimulado({ falta: ['domicilio'] });
    const { u } = ajustes(sim, { direccion: null, email: 'caja@laceiba.example' });
    expect(await screen.findByText(FALTA_DOMICILIO)).toBeInTheDocument();
    expect(screen.queryByText(FALTA_CORREO)).not.toBeInTheDocument();
    await u.type(screen.getByLabelText('Domicilio'), 'Calle Nueva 3');
    // Lo escrito y sin guardar no cuenta: el equipo todavía no lo lee.
    expect(screen.getByText(FALTA_DOMICILIO)).toBeInTheDocument();
    sim.faltan([]);
    await u.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await screen.findByText('Cambios guardados.');
    await asentar();
    expect(screen.queryByText(FALTA_DOMICILIO)).not.toBeInTheDocument();
    expect(sim.cuantas()).toBe(2);
  });

  // @ac AC-49.5
  it('con los textos sin publicar Ajustes se ve como antes', async () => {
    const sim = crearServicioAvisoEquipoSimulado({ publicados: false });
    ajustes(sim, { direccion: null, email: null });
    await asentar();
    expect(sim.cuantas()).toBe(1);
    expect(screen.queryByText(/equipo está incompleto/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Tu equipo lo lee/)).not.toBeInTheDocument();
  });
});

describe('el cliente del panel', () => {
  // @ac AC-49.15
  it('pide el aviso armado por su ruta y lo simulado cumple el contrato', async () => {
    for (const aviso of [avisoDelEquipoSimulado(), avisoDelEquipoSimulado({ publicados: false })]) {
      const r = validador('AvisoDelEquipo')(aviso);
      expect(r.valido, r.errores).toBe(true);
    }
    const obtener = vi.fn(async () => avisoDelEquipoSimulado());
    await crearServicioAvisoEquipo({ obtener } as never).leer('r1');
    expect(obtener).toHaveBeenCalledWith('/admin/restaurantes/r1/aviso-del-equipo', { signal: undefined });
  });

  // @ac AC-49.15
  it('una respuesta que no se entiende es un fallo, no un aviso', async () => {
    const obtener = vi.fn(async () => ({ publicados: true }));
    await expect(crearServicioAvisoEquipo({ obtener } as never).leer('r1')).rejects.toBeInstanceOf(ErrorApi);
  });
});
