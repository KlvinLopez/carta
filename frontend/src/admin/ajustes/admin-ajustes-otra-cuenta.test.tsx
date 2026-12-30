/**
 * T-4.63 · Lo que quedó sin confirmar en Ajustes es de quien lo escribió: se olvida al salir y cuando entra otra cuenta,
 * y se queda si la sesión vence y vuelve a entrar la misma persona.
 */
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { crearServicioAjustesSimulado, restauranteSemilla, type AjustesSimulado } from '../../mocks/servicioAjustesSimulado';
import type { AlCambiarSesion, ProveedorAcceso } from '../acceso/proveedor';
import { SesionProvider, useSesion, type FabricaProveedor } from '../acceso/Sesion';
import { guardarIntento, leerIntento } from '../gestion/intentos';
import { olvidarLoQueEstaEnDuda, sinSaber } from '../gestion/useGuardadoConDuda';
import { PantallaAjustesConServicio } from './PantallaAjustes';

afterEach(() => olvidarLoQueEstaEnDuda());

const DUENA = { correo: 'ana@ejemplo.mx', nombre: 'Ana' };
const OTRA = { correo: 'beto@ejemplo.mx', nombre: 'Beto' };

function montar(sim: AjustesSimulado) {
  let cambio: AlCambiarSesion = () => {};
  const proveedor = {
    suscribir: (alCambiar: AlCambiarSesion) => {
      cambio = alCambiar;
      return () => {};
    },
    salir: async () => cambio(null, null),
  } as unknown as ProveedorAcceso;
  const fabrica: FabricaProveedor = async () => proveedor;
  function Panel() {
    const { estado, salir } = useSesion();
    const [restaurante, setRestaurante] = useState(restauranteSemilla);
    if (estado.tipo !== 'con-sesion') return <p>Sin sesión</p>;
    return (
      <>
        <PantallaAjustesConServicio
      avisoEquipo={null} key={estado.usuario.correo} servicio={sim.servicio} restaurante={restaurante} alGuardar={setRestaurante} />
        <button type="button" onClick={() => void salir()}>
          Salir
        </button>
      </>
    );
  }
  render(
    <MemoryRouter>
      <SesionProvider fabrica={fabrica}>
        <Panel />
      </SesionProvider>
    </MemoryRouter>,
  );
  return {
    u: userEvent.setup(),
    /** Entra una persona; con `null`, la sesión vence sin que nadie toque «Salir». */
    async entrar(quien: typeof DUENA | null) {
      await waitFor(() => expect(cambio.length).toBeGreaterThan(0));
      await act(async () => cambio(quien, quien ? 'token' : null));
    },
  };
}

const datos = () => within(screen.getByRole('form', { name: 'Tu restaurante' }));
const telefono = () => datos().getByLabelText('Teléfono');
const guardar = () => datos().getByRole('button', { name: 'Guardar cambios' });
const sinRed = () => {
  throw new ErrorApi(0, 'SIN_RED', 'No pudimos conectar con Carta.');
};

/** La dueña cambia el teléfono y se queda sin saber si se guardó. */
async function dejarEnDuda() {
  const sim = crearServicioAjustesSimulado();
  const vista = montar(sim);
  await screen.findByText('Sin sesión');
  await vista.entrar(DUENA);
  sim.fallarUnaVez('cambiar', new ErrorApi(0, 'SIN_RED', 'No pudimos conectar con Carta.'));
  sim.alContestar('leer', sinRed);
  await vista.u.clear(telefono());
  await vista.u.type(telefono(), '55 1111 2222');
  await vista.u.click(guardar());
  await datos().findByText(sinSaber('Guardar cambios'));
  return { sim, ...vista };
}

/** Lo guardado en el panel, sin nada de la sesión de antes. */
function sinNadaDeAntes() {
  expect(telefono()).toHaveValue(restauranteSemilla.telefono);
  expect(datos().queryByRole('alert')).not.toBeInTheDocument();
  expect(guardar()).toBeDisabled();
}

describe('lo que está en duda y la cuenta', () => {
  it.each([
    ['sale y entra otra cuenta', true, OTRA],
    ['sale y vuelve la misma persona', true, DUENA],
    ['vence la sesión y entra otra cuenta', false, OTRA],
  ] as const)('%s: no hereda nada', async (_caso, tocaSalir, despues) => {
    const { u, entrar } = await dejarEnDuda();
    if (tocaSalir) await u.click(screen.getByRole('button', { name: 'Salir' }));
    else await entrar(null);
    await screen.findByText('Sin sesión');
    await entrar(despues);
    sinNadaDeAntes();
  });

  it('vence la sesión y vuelve a entrar la misma persona: su duda sigue', async () => {
    const { entrar } = await dejarEnDuda();
    await entrar(null);
    await entrar(DUENA);
    await waitFor(() => expect(guardar()).not.toHaveAttribute('aria-busy'));
    expect(telefono()).toHaveValue('55 1111 2222');
    expect(guardar()).toBeEnabled();
  });

  it('una respuesta en camino de quien salió no le dice «guardado» a quien entra', async () => {
    const sim = crearServicioAjustesSimulado();
    const { u, entrar } = montar(sim);
    await screen.findByText('Sin sesión');
    await entrar(DUENA);
    let contestar!: () => void;
    sim.alContestar('cambiar', () => new Promise<void>((listo) => (contestar = listo)));
    await u.clear(telefono());
    await u.type(telefono(), '55 1111 2222');
    await u.click(guardar());
    await u.click(screen.getByRole('button', { name: 'Salir' }));
    await entrar(OTRA);
    await act(async () => contestar());
    expect(datos().queryByText('Cambios guardados.')).not.toBeInTheDocument();
  });
});

describe('lo que se pidió crear y no se sabe si quedó, y la cuenta (T-4.134)', () => {
  const PEDIDO = { clave: 'k-1', desde: Date.now(), datos: { nombre: 'La Ceiba' } };

  it.each([
    ['sale y vuelve la misma persona', true, DUENA, null],
    ['vence la sesión y entra otra cuenta', false, OTRA, null],
    ['vence la sesión y vuelve la misma persona', false, DUENA, PEDIDO],
  ] as const)('%s', async (_caso, tocaSalir, despues, queda) => {
    const { u, entrar } = montar(crearServicioAjustesSimulado());
    await screen.findByText('Sin sesión');
    await entrar(DUENA);
    guardarIntento('restaurante', PEDIDO);
    if (tocaSalir) await u.click(screen.getByRole('button', { name: 'Salir' }));
    else await entrar(null);
    await screen.findByText('Sin sesión');
    await entrar(despues);
    expect(leerIntento('restaurante')).toEqual(queda);
  });

  it.each([
    ['entra otra cuenta', OTRA, null],
    ['vuelve la misma persona', DUENA, PEDIDO],
  ] as const)('vence la sesión, se cierra la pestaña y %s', async (_caso, despues, queda) => {
    const primera = montar(crearServicioAjustesSimulado());
    await screen.findByText('Sin sesión');
    await primera.entrar(DUENA);
    guardarIntento('restaurante', PEDIDO);
    await primera.entrar(null);
    cleanup();
    const { entrar } = montar(crearServicioAjustesSimulado());
    await screen.findByText('Sin sesión');
    await entrar(despues);
    expect(leerIntento('restaurante')).toEqual(queda);
    expect(window.localStorage.getItem('carta.panel.intento.restaurante') !== null).toBe(queda !== null);
  });
});
