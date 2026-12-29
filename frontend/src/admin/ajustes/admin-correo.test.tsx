import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { CORREO_DE_LA_CUENTA, crearServicioAjustesSimulado, restauranteSemilla, type OpcionesAjustesSimulado } from '../../mocks/servicioAjustesSimulado';
import { olvidarLoQueEstaEnDuda } from '../gestion/useGuardadoConDuda';
import { validador } from '../gestion/utilesContrato';
import { CUENTA_SIN_COMPROBAR, desdeCuando, SIN_CORREO, SIN_SABER_Y_SIN_BOTON, TEXTOS_CORREO, YA_NO_CABEN } from './correoTextos';
import { PantallaAjustesConServicio } from './PantallaAjustes';
import type { Correo } from './servicio';

const OTRO = 'caja@elpaso.example';

function Anfitrion({ sim, inicial }: { sim: ReturnType<typeof crearServicioAjustesSimulado>; inicial: typeof restauranteSemilla }) {
  const [r, setR] = useState(inicial);
  return <PantallaAjustesConServicio
      avisoEquipo={null} servicio={sim.servicio} restaurante={r} alGuardar={setR} />;
}

function montar({ email = OTRO as string | null, ...opciones }: OpcionesAjustesSimulado & { email?: string | null } = {}) {
  const restaurante = { ...restauranteSemilla, email };
  const sim = crearServicioAjustesSimulado({ ...opciones, restaurante });
  const u = userEvent.setup();
  render(
    <MemoryRouter>
      <Anfitrion sim={sim} inicial={restaurante} />
    </MemoryRouter>,
  );
  return { sim, u };
}

const datos = () => within(screen.getByRole('form', { name: 'Tu restaurante' }));
const campo = () => screen.getByLabelText('Correo');
const boton = (nombre: string) => datos().queryByRole('button', { name: nombre });
const guardar = () => datos().getByRole('button', { name: 'Guardar cambios' });
/** Lo que se anuncia del correo. */
const dice = () => [...document.querySelectorAll('[aria-live=polite] p')].map((p) => p.textContent);
const volverALaPestana = () => act(async () => void document.dispatchEvent(new Event('visibilitychange')));

beforeEach(() => olvidarLoQueEstaEnDuda());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('el correo comprobado en Ajustes (US-45)', () => {
  // Los textos de la Spec 007 §2, tal cual.
  // @ac AC-45.1
  it.each<[Correo['estado'], string, string | null]>([
    ['de_la_cuenta', 'Comprobado. Es el correo con el que entras.', null],
    ['falta', 'Falta comprobarlo. Por ahí no llega nada.', 'Mandar el correo'],
    ['esperando', 'Te mandamos un correo. Ábrelo y toca "Sí, avísenme aquí". Mientras, por ahí no llega nada.', 'Mandar otra vez'],
    ['comprobado', 'Comprobado.', null],
    ['rechazado', 'Quien recibe en ese correo dijo que no es para él. Escribe otro.', null],
    ['vacio', 'Sin correo no hay respaldo si tu teléfono está apagado.', null],
  ])('con %s dice «%s»', async (estado, texto, accion) => {
    montar({ email: estado === 'vacio' ? null : OTRO, correo: { estado } });
    await waitFor(() => expect(dice()).toEqual([texto]));
    for (const nombre of ['Mandar el correo', 'Mandar otra vez']) {
      if (nombre === accion) expect(boton(nombre)).toBeEnabled();
      else expect(boton(nombre)).toBeNull();
    }
  });

  // Con el correo apagado no se promete un respaldo que no sale (B31).
  // @ac AC-45.11
  it('vacío y con el correo apagado dice que hoy no se manda', async () => {
    montar({ email: null, correo: { estado: 'vacio', puede_mandar: false } });
    await waitFor(() => expect(dice()).toEqual(['Por ahora no mandamos correos: si tu teléfono está apagado, no te llega el aviso.']));
  });

  // @ac AC-45.1
  it('guardar otro correo manda uno y lo dice; volver tras tocar el botón ya dice «Comprobado.»', async () => {
    const { sim, u } = montar({ email: CORREO_DE_LA_CUENTA });
    await waitFor(() => expect(dice()).toEqual([TEXTOS_CORREO.de_la_cuenta]));
    await u.clear(campo());
    await u.type(campo(), OTRO);
    expect(dice()).toEqual([]); // de lo que todavía no se guarda no se dice nada
    await u.click(guardar());
    await waitFor(() => expect(dice()).toContain(TEXTOS_CORREO.esperando));
    expect(sim.veces('mandarCorreo')).toBe(0); // lo mandó el guardado
    sim.cambiarCorreo({ estado: 'comprobado' });
    await volverALaPestana();
    await waitFor(() => expect(dice()).toContain('Comprobado.'));
  });

  it('deshacer lo escrito vuelve a decir cómo está lo guardado, sin otra petición', async () => {
    const { sim, u } = montar({ correo: { estado: 'comprobado' } });
    await waitFor(() => expect(dice()).toEqual(['Comprobado.']));
    await u.type(campo(), 'x');
    expect(dice()).toEqual([]);
    await u.type(campo(), '{Backspace}');
    expect(dice()).toEqual(['Comprobado.']);
    expect(sim.veces('correo')).toBe(1);
  });

  it('«Mandar el correo» manda uno, y el foco pasa a lo que se dice', async () => {
    const { sim, u } = montar({ correo: { estado: 'falta' } });
    await waitFor(() => expect(boton('Mandar el correo')).toBeEnabled());
    let soltar = () => {};
    sim.alContestar('mandarCorreo', () => new Promise<void>((listo) => (soltar = listo)));
    await u.click(boton('Mandar el correo')!);
    await u.click(boton('Mandar el correo') ?? boton('Mandar otra vez')!); // un segundo toque
    expect(sim.veces('mandarCorreo')).toBe(1);
    await act(async () => soltar());
    await waitFor(() => expect(dice()).toEqual([TEXTOS_CORREO.esperando]));
    expect(document.activeElement).toHaveTextContent(TEXTOS_CORREO.esperando);
  });

  it('recién mandado, «Mandar otra vez» espera lo que dice el servidor', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    montar({ correo: { estado: 'esperando', reintentar_en_s: 20 } });
    await waitFor(() => expect(boton('Mandar otra vez')).toBeDisabled());
    await act(async () => void vi.advanceTimersByTime(18_000));
    expect(boton('Mandar otra vez')).toBeDisabled();
    await act(async () => void vi.advanceTimersByTime(2_500));
    expect(boton('Mandar otra vez')).toBeEnabled();
  });

  // @ac AC-45.7
  it('si ya no caben más lo dice, con desde cuándo, y no ofrece el botón', async () => {
    const desde = new Date(Date.now() + 3 * 3_600_000);
    montar({ correo: { estado: 'esperando', puede_desde: desde.toISOString() } });
    await waitFor(() => expect(dice()).toEqual([TEXTOS_CORREO.esperando, YA_NO_CABEN, desdeCuando(desde, new Date())]));
    expect(YA_NO_CABEN).toBe('Hoy ya no podemos mandar otro. Con el correo con el que entras no hace falta.');
    expect(boton('Mandar otra vez')).toBeNull();
  });

  // @ac AC-45.7
  it('un tope que sólo se sabe al pedir también dice desde cuándo, y se olvida al cambiar el correo', async () => {
    const { sim, u } = montar({ correo: { estado: 'falta' } });
    const desde = new Date(Date.now() + 24 * 3_600_000);
    sim.fallarUnaVez('mandarCorreo', new ErrorApi(409, 'YA_NO_CABEN_CORREOS', 'Hoy ya no podemos mandar otro.', { puede_desde: desde.toISOString() }));
    await waitFor(() => expect(boton('Mandar el correo')).toBeEnabled());
    await u.click(boton('Mandar el correo')!);
    await waitFor(() => expect(dice()).toEqual([TEXTOS_CORREO.falta, YA_NO_CABEN, desdeCuando(desde, new Date())]));
    expect(boton('Mandar el correo')).toBeNull();
    expect(datos().queryByRole('alert')).toBeNull();
    await volverALaPestana();
    expect(dice()).toContain(YA_NO_CABEN);
    await u.clear(campo());
    await u.type(campo(), 'nuevo@elpaso.example');
    await u.click(guardar());
    await waitFor(() => expect(dice()).toContain(TEXTOS_CORREO.esperando));
    expect(dice()).not.toContain(YA_NO_CABEN);
  });

  it('dice la hora hacia arriba, para que a esa hora ya se pueda', () => {
    const ahora = new Date(2026, 11, 24, 10, 0, 0);
    expect(desdeCuando(new Date(2026, 11, 24, 18, 40, 1), ahora)).toBe('Puedes pedir otro hoy a las 18:41.');
    expect(desdeCuando(new Date(2026, 11, 25, 1, 5, 0), ahora)).toBe('Puedes pedir otro mañana a la 1:05.');
    expect(desdeCuando(new Date(2026, 11, 24, 23, 59, 30), ahora)).toBe('Puedes pedir otro mañana a las 0:00.');
    expect(desdeCuando(new Date(2026, 11, 26, 9, 0, 0), ahora)).toBe('Puedes pedir otro el sábado a las 9:00.');
  });

  // @ac AC-45.1
  it('sin cómo mandar correos no dice que mandó uno ni ofrece mandarlo', async () => {
    const { u } = montar({ email: CORREO_DE_LA_CUENTA, correo: { puede_mandar: false } });
    await waitFor(() => expect(dice()).toEqual([TEXTOS_CORREO.de_la_cuenta]));
    await u.clear(campo());
    await u.type(campo(), OTRO);
    await u.click(guardar());
    await waitFor(() => expect(dice()).toEqual([TEXTOS_CORREO.falta, SIN_CORREO]));
    expect(boton('Mandar el correo')).toBeNull();
    expect(document.body).not.toHaveTextContent('Te mandamos un correo');
  });

  it('si no se sabe si salió, no dice que no: relee y, a los 20 s, deja mandar otra vez', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { sim, u } = montar({ correo: { estado: 'falta' } });
    await waitFor(() => expect(boton('Mandar el correo')).toBeEnabled());
    sim.alContestar('mandarCorreo', () => {
      sim.cambiarCorreo({ estado: 'sin_saber' });
      throw new ErrorApi(0, 'SIN_RED', 'No pudimos conectar con Carta.');
    });
    await u.click(boton('Mandar el correo')!);
    await waitFor(() => expect(dice()).toEqual([TEXTOS_CORREO.sin_saber]));
    expect(datos().getByRole('alert')).toHaveTextContent('No sabemos si el correo salió.');
    expect(boton('Mandar otra vez')).toBeDisabled();
    await act(async () => void vi.advanceTimersByTime(20_500));
    expect(boton('Mandar otra vez')).toBeEnabled();
  });

  // @ac AC-45.7
  it('sin saber si salió y sin poder mandar otro, no nombra un botón que no está', async () => {
    const desde = new Date(Date.now() + 3 * 3_600_000);
    const { sim } = montar({ correo: { estado: 'sin_saber', puede_desde: desde.toISOString() } });
    await waitFor(() => expect(dice()).toEqual([SIN_SABER_Y_SIN_BOTON, YA_NO_CABEN, desdeCuando(desde, new Date())]));
    sim.cambiarCorreo({ puede_desde: null, puede_mandar: false });
    await volverALaPestana();
    await waitFor(() => expect(dice()).toEqual([SIN_SABER_Y_SIN_BOTON, SIN_CORREO]));
    expect(boton('Mandar otra vez')).toBeNull();
  });

  // @ac AC-45.2
  it('a una cuenta sin correo verificado le dice cómo entrar, con su texto y no con el del servidor', async () => {
    const { sim, u } = montar({ correo: { estado: 'falta' } });
    sim.fallarUnaVez('mandarCorreo', new ErrorApi(409, 'CUENTA_SIN_COMPROBAR', 'x'));
    await waitFor(() => expect(boton('Mandar el correo')).toBeEnabled());
    await u.click(boton('Mandar el correo')!);
    expect(await datos().findByRole('alert')).toHaveTextContent(CUENTA_SIN_COMPROBAR);
    expect(CUENTA_SIN_COMPROBAR).toBe('Para comprobar otro correo, entra con Google o con el enlace que te mandamos por correo.');
    expect(dice()).toEqual([TEXTOS_CORREO.falta]);
  });

  it.each([
    [503, 'CORREO_NO_SALIO', 'No pudimos mandar el correo. Inténtalo en unos minutos.'],
    [409, 'CORREO_NO_ACEPTADO', 'No pudimos mandar nada a ese correo. Revisa que esté bien escrito.'],
  ])('un %i %s lo dice con el texto del servidor y deja el botón', async (estado, codigo, mensaje) => {
    const { sim, u } = montar({ correo: { estado: 'falta' } });
    sim.fallarUnaVez('mandarCorreo', new ErrorApi(estado, codigo, mensaje));
    await waitFor(() => expect(boton('Mandar el correo')).toBeEnabled());
    await u.click(boton('Mandar el correo')!);
    expect(await datos().findByRole('alert')).toHaveTextContent(mensaje);
    expect(boton('Mandar el correo')).toBeEnabled();
  });

  it('una relectura que falla no borra lo que ya se sabe', async () => {
    const { sim, u } = montar({ correo: { estado: 'comprobado' } });
    await waitFor(() => expect(dice()).toEqual(['Comprobado.']));
    sim.fallarUnaVez('correo', new ErrorApi(503, 'SERVICIO_OCUPADO', 'x'));
    await volverALaPestana();
    expect(sim.veces('correo')).toBe(2);
    expect(dice()).toEqual(['Comprobado.']);
    expect(boton('Volver a intentar')).toBeNull();
    await u.type(campo(), 'x');
    expect(dice()).toEqual([]);
  });

  // @ac AC-45.1
  it('tras guardar otro correo, si no se puede releer no sigue diciendo «Comprobado.»', async () => {
    const { sim, u } = montar({ correo: { estado: 'comprobado' } });
    await waitFor(() => expect(dice()).toEqual(['Comprobado.']));
    sim.fallarUnaVez('correo', new ErrorApi(503, 'SERVICIO_OCUPADO', 'x'));
    await u.clear(campo());
    await u.type(campo(), 'nuevo@elpaso.example');
    await u.click(guardar());
    expect(await datos().findByText('No pudimos ver si tu correo está comprobado.')).toBeInTheDocument();
    expect(dice()).not.toContain('Comprobado.');
    await u.click(boton('Volver a intentar')!);
    await waitFor(() => expect(dice()).toEqual([TEXTOS_CORREO.esperando]));
  });

  it('la primera lectura que falla ofrece volver a intentar', async () => {
    const sim = crearServicioAjustesSimulado({ restaurante: { ...restauranteSemilla, email: OTRO }, correo: { estado: 'comprobado' } });
    sim.fallarUnaVez('correo', new ErrorApi(0, 'SIN_RED', 'x'));
    render(
      <MemoryRouter>
        <Anfitrion sim={sim} inicial={{ ...restauranteSemilla, email: OTRO }} />
      </MemoryRouter>,
    );
    await waitFor(() => expect(boton('Volver a intentar')).toBeEnabled());
    await userEvent.click(boton('Volver a intentar')!);
    await waitFor(() => expect(dice()).toEqual(['Comprobado.']));
  });

  it('con una API de antes (404) no enseña nada', async () => {
    const { sim } = montar({ errores: { correo: new ErrorApi(404, 'RECURSO_NO_ENCONTRADO', 'No encontramos lo que buscas.') } });
    await waitFor(() => expect(sim.veces('correo')).toBe(1));
    await act(async () => {});
    expect(dice()).toEqual([]);
    expect(datos().queryByRole('alert')).toBeNull();
  });

  it('una lectura vieja que llega tarde no pisa el resultado de «Mandar»', async () => {
    const { sim, u } = montar({ correo: { estado: 'falta' } });
    await waitFor(() => expect(boton('Mandar el correo')).toBeEnabled());
    let soltar = () => {};
    sim.alContestar('correo', () => new Promise<void>((listo) => (soltar = listo)));
    await volverALaPestana(); // sale con «falta» y se queda en camino
    await u.click(boton('Mandar el correo')!);
    await waitFor(() => expect(dice()).toEqual([TEXTOS_CORREO.esperando]));
    await act(async () => soltar());
    expect(dice()).toEqual([TEXTOS_CORREO.esperando]);
  });

  it('si otra persona cambió el correo, se ve el nuevo y cómo está', async () => {
    const { sim } = montar({ correo: { estado: 'comprobado' } });
    await waitFor(() => expect(dice()).toEqual(['Comprobado.']));
    sim.cambiarPorFuera({ email: 'socio@elpaso.example' });
    sim.cambiarCorreo({ estado: 'esperando' });
    await volverALaPestana();
    await waitFor(() => expect(campo()).toHaveValue('socio@elpaso.example'));
    await waitFor(() => expect(dice()).toEqual([TEXTOS_CORREO.esperando]));
  });

  it('si guarda otro correo mientras se manda el de antes, la respuesta vieja no lo deja sin decir cómo está', async () => {
    const { sim, u } = montar({ correo: { estado: 'falta' } });
    await waitFor(() => expect(boton('Mandar el correo')).toBeEnabled());
    let soltar = () => {};
    sim.alContestar('mandarCorreo', () => new Promise<void>((listo) => (soltar = listo)));
    await u.click(boton('Mandar el correo')!);
    await u.clear(campo());
    await u.type(campo(), 'nuevo@elpaso.example');
    await u.click(guardar());
    await waitFor(() => expect(sim.veces('cambiar')).toBe(1));
    await act(async () => soltar()); // habla del correo de antes
    await waitFor(() => expect(dice()).toContain(TEXTOS_CORREO.esperando));
    expect(campo()).toHaveValue('nuevo@elpaso.example');
  });

  it('si otra persona cambió el correo mientras se mandaba, se ve el nuevo y cómo está', async () => {
    const { sim, u } = montar({ correo: { estado: 'falta' } });
    await waitFor(() => expect(boton('Mandar el correo')).toBeEnabled());
    sim.cambiarPorFuera({ email: 'socio@elpaso.example' }); // «Mandar» ya contesta por el del socio
    await u.click(boton('Mandar el correo')!);
    await waitFor(() => expect(campo()).toHaveValue('socio@elpaso.example'));
    await waitFor(() => expect(dice()).toEqual([TEXTOS_CORREO.esperando]));
  });

  // @ac AC-45.6
  it('a un gerente se lo enseña sin poder cambiarlo ni pedir nada; lo demás sí lo guarda', async () => {
    const { sim, u } = montar({ rol: 'otro', correo: { estado: 'esperando', puede_desde: new Date(Date.now() + 1e7).toISOString() } });
    await waitFor(() => expect(dice()).toEqual([TEXTOS_CORREO.falta]));
    expect(campo()).toHaveAttribute('readonly');
    expect(campo()).toHaveValue(OTRO);
    expect(campo()).toHaveAccessibleDescription('Sólo el dueño puede cambiarlo.');
    expect(boton('Mandar el correo')).toBeNull();
    await u.type(campo(), 'x');
    expect(guardar()).toBeDisabled();
    await u.clear(screen.getByLabelText('Teléfono'));
    await u.click(guardar());
    expect(await screen.findByText('Cambios guardados.')).toBeInTheDocument();
    expect(sim.ultima('cambiar')!.argumentos[0]).toStrictEqual({ telefono: null });
  });

  // @ac AC-45.6
  it('si guarda el correo antes de saberse que no es el dueño, se dice y lo demás no se pierde', async () => {
    const { sim, u } = montar({ rol: 'otro', correo: { estado: 'comprobado' } });
    await waitFor(() => expect(sim.veces('correo')).toBe(1));
    // Dueño hasta hace un momento: el panel todavía lo cree.
    sim.alContestar('correo', () => ({ correo: OTRO, estado: 'comprobado', puede_cambiarlo: true, puede_mandar: true, reintentar_en_s: 0, puede_desde: null }));
    await volverALaPestana();
    await waitFor(() => expect(campo()).not.toHaveAttribute('readonly'));
    await u.clear(campo());
    await u.type(campo(), 'mio@x.example');
    await u.clear(screen.getByLabelText('Teléfono'));
    await u.click(guardar());
    expect(await screen.findByText(/el correo sólo lo cambia el dueño/)).toBeInTheDocument();
    expect(campo()).toHaveValue(OTRO);
    await u.click(guardar());
    expect(await screen.findByText('Cambios guardados.')).toBeInTheDocument();
    expect(sim.ultima('cambiar')!.argumentos[0]).toStrictEqual({ telefono: null });
  });

  it('el simulador hace lo del servidor al guardar y al mandar', async () => {
    const nuevo = (correo: Partial<Correo>, email = OTRO) =>
      crearServicioAjustesSimulado({ restaurante: { ...restauranteSemilla, email }, correo }).servicio;
    const alGuardar = async (servicio: ReturnType<typeof nuevo>, email: string) => {
      await servicio.cambiar('r', { email });
      const { estado, reintentar_en_s } = await servicio.correo('r');
      return [estado, reintentar_en_s];
    };
    expect(await alGuardar(nuevo({ estado: 'comprobado' }), 'nuevo@elpaso.example')).toEqual(['esperando', 20]);
    for (const estado of ['comprobado', 'rechazado'] as const) {
      expect(await alGuardar(nuevo({ estado }), OTRO.toUpperCase())).toEqual([estado, 0]);
    }
    expect(await alGuardar(nuevo({ estado: 'falta' }), OTRO)).toEqual(['esperando', 20]);
    expect(await alGuardar(nuevo({ estado: 'falta', puede_desde: '2026-12-25T10:00:00Z' }), OTRO)).toEqual(['falta', 0]);
    await expect(nuevo({ estado: 'falta', puede_mandar: false }).mandarCorreo('r')).rejects.toMatchObject({ estado: 503, codigo: 'SIN_CORREO' });
    expect((await nuevo({ estado: 'comprobado', puede_mandar: false }).mandarCorreo('r')).estado).toBe('comprobado');
  });

  it('lo que contesta el simulador cumple el contrato', async () => {
    const valida = validador('CorreoRespuesta');
    for (const rol of ['propietario', 'otro'] as const) {
      const sim = crearServicioAjustesSimulado({ rol, correo: { estado: 'rechazado' } });
      expect(valida(await sim.servicio.correo('r'))).toEqual({ valido: true, errores: '[]' });
    }
  });
});
