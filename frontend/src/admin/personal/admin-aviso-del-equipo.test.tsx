/**
 * «El aviso que leerá tu equipo» en Personal y lo que Ajustes le dice al dueño (T-4.115, AC-49.14 y AC-49.15).
 */
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { crearServicioAjustesSimulado, restauranteSemilla, type OpcionesAjustesSimulado } from '../../mocks/servicioAjustesSimulado';
import { crearServicioAparatosSimulado } from '../../mocks/servicioAparatosSimulado';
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
    expect(screen.queryByText(/que inventan las pruebas/)).not.toBeInTheDocument();

    await u.click(leer);
    const seccion = titulo.closest('section')!;
    expect(within(seccion).getByRole('button', { name: 'Ocultar el aviso' })).toHaveAttribute('aria-expanded', 'true');
    expect(within(seccion).getByRole('heading', { name: 'En la pantalla del PIN' })).toBeInTheDocument();
    expect(within(seccion).getByRole('heading', { name: 'Al tocar «Aviso de privacidad»' })).toBeInTheDocument();
    expect(within(seccion).getByText(/párrafo corto que inventan las pruebas/)).toBeInTheDocument();
    expect(within(seccion).getByRole('heading', { name: '1. Primera sección inventada' })).toBeInTheDocument();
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

  // @ac AC-49.15
  it('publicados y sin texto se dice sin tocar nada', async () => {
    const sim = crearServicioAvisoEquipoSimulado();
    personal({ leer: async () => ({ ...avisoDelEquipoSimulado(), corto: null, completo: null }) });
    expect(await screen.findByText('No pudimos armar el aviso de tu equipo.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Leer el aviso' })).not.toBeInTheDocument();
    expect(sim.cuantas()).toBe(0);
  });

  // @ac AC-49.15
  it('va después de todo lo que ya se podía tocar: al llegar no lo mueve', async () => {
    const sim = crearServicioAvisoEquipoSimulado();
    const equipo = crearServicioPersonalSimulado();
    const aparatos = crearServicioAparatosSimulado();
    render(
      <PantallaPersonalConServicio
        servicio={equipo.servicio}
        servicioAparatos={aparatos.servicio}
        servicioAviso={sim.servicio}
        restaurante={RESTAURANTE}
      />,
    );
    const titulo = await screen.findByRole('heading', { name: TITULO });
    await screen.findByRole('heading', { name: /^Aparatos autorizados/ });
    const seccion = titulo.closest('section')!;
    const fuera = screen.getAllByRole('button').filter((boton) => !seccion.contains(boton));
    expect(fuera.length).toBeGreaterThan(3);
    for (const boton of fuera) expect(boton.compareDocumentPosition(seccion) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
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

function ajustes(aviso: ReturnType<typeof crearServicioAvisoEquipoSimulado>, inicial: Partial<Restaurante> = {}, rol?: 'otro', errores?: OpcionesAjustesSimulado['errores']) {
  olvidarLoQueEstaEnDuda();
  const restaurante = { ...restauranteSemilla, ...inicial };
  const sim = crearServicioAjustesSimulado({ restaurante, rol, errores });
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
  it('a quien no puede cambiar el correo no se le pide que lo escriba', async () => {
    const sim = crearServicioAvisoEquipoSimulado();
    ajustes(sim, { direccion: null, email: null }, 'otro');
    expect(
      await screen.findByText('Falta el correo del restaurante: lo escribe el dueño. Sin él, el aviso de privacidad de tu equipo está incompleto.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(FALTA_CORREO)).not.toBeInTheDocument();
    expect(screen.getByText(FALTA_DOMICILIO)).toBeInTheDocument();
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
  it('con los textos sin publicar Ajustes se ve como antes, y guardar no vuelve a preguntar', async () => {
    const sim = crearServicioAvisoEquipoSimulado({ publicados: false });
    const { u } = ajustes(sim, { direccion: null, email: null });
    await asentar();
    expect(sim.cuantas()).toBe(1);
    expect(screen.queryByText(/equipo está incompleto/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Tu equipo lo lee/)).not.toBeInTheDocument();
    for (const domicilio of ['Calle Nueva 3', ' y 4']) {
      await u.type(screen.getByLabelText('Domicilio'), domicilio);
      await u.click(screen.getByRole('button', { name: 'Guardar cambios' }));
      await screen.findByText('Cambios guardados.');
      await asentar();
    }
    expect(sim.cuantas()).toBe(1);
  });

  // @ac AC-49.5
  it('con un servidor anterior (404) guardar tampoco vuelve a preguntar', async () => {
    const sim = crearServicioAvisoEquipoSimulado();
    sim.fallarSiguiente(new ErrorApi(404, 'RECURSO_NO_ENCONTRADO', 'No existe.'));
    const { u } = ajustes(sim, { direccion: null });
    await asentar();
    await u.type(screen.getByLabelText('Domicilio'), 'Calle Nueva 3');
    await u.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await screen.findByText('Cambios guardados.');
    await asentar();
    expect(sim.cuantas()).toBe(1);
  });

  // @ac AC-49.14
  it('el 422 del nombre se pinta en su campo', async () => {
    const sim = crearServicioAvisoEquipoSimulado();
    const mensaje = 'Escribe el nombre de tu restaurante: con sólo comas se queda vacío.';
    const { u } = ajustes(sim, {}, undefined, { cambiar: new ErrorApi(422, 'PAYLOAD_INVALIDO', 'Revisa los datos.', { errores: [{ campo: 'body.nombre', mensaje, tipo: 'nombre_sin_letras' }] }) });
    await u.clear(screen.getByLabelText('Nombre'));
    await u.type(screen.getByLabelText('Nombre'), ',');
    await u.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(await screen.findByText(mensaje)).toBeInTheDocument();
    expect(screen.getByLabelText('Nombre')).toHaveAccessibleDescription(mensaje);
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

  // @ac AC-49.15
  it.each(['corto', 'completo'])('un bloque roto en el %s es un fallo, no algo que se pinta', async (cual) => {
    const obtener = vi.fn(async () => ({ ...avisoDelEquipoSimulado(), [cual]: [{ tipo: 'parrafo' }] }));
    await expect(crearServicioAvisoEquipo({ obtener } as never).leer('r1')).rejects.toBeInstanceOf(ErrorApi);
  });
});
