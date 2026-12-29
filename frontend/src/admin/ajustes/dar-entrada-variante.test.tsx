/**
 * T-4.25 · la variante de entrada en Ajustes (AC-42.14): segura por omisión, cómoda si el dueño la elige; sólo el
 * propietario la cambia y la palabra es del servidor (a otro operador, el 404 de siempre y no cambia nada).
 */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';

import { crearServicioAjustesSimulado, restauranteSemilla, type OpcionesAjustesSimulado } from '../../mocks/servicioAjustesSimulado';
import type { Restaurante } from '../armazon/RestauranteActivo';
import { olvidarLoQueEstaEnDuda } from '../gestion/useGuardadoConDuda';
import { erroresDePeticion } from '../gestion/utilesContrato';
import { PantallaAjustesConServicio } from './PantallaAjustes';

function montar(opciones: OpcionesAjustesSimulado = {}) {
  const sim = crearServicioAjustesSimulado(opciones);
  const guardados: Restaurante[] = [];
  function Anfitrion() {
    const [r, setR] = useState<Restaurante>(opciones.restaurante ?? restauranteSemilla);
    return (
      <PantallaAjustesConServicio
      avisoEquipo={null}
        servicio={sim.servicio}
        restaurante={r}
        alGuardar={(n) => {
          guardados.push(n);
          setR(n);
        }}
      />
    );
  }
  render(
    <MemoryRouter>
      <Anfitrion />
    </MemoryRouter>,
  );
  return { sim, guardados, u: userEvent.setup() };
}
const guardar = () => screen.getByRole('button', { name: 'Guardar forma de entrar' });

beforeEach(() => olvidarLoQueEstaEnDuda());

describe('la variante de entrada (AC-42.14)', () => {
  // @ac AC-42.14
  it('viene la segura marcada, la cómoda explica sus reglas y guardar queda apagado hasta que algo cambie', () => {
    montar();
    expect(screen.getByRole('radio', { name: /^Segura/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /^Cómoda/ })).not.toBeChecked();
    expect(screen.getByText(/sin comandas atendidas/)).toBeInTheDocument();
    expect(screen.getByText(/sigue pidiendo la llave/)).toBeInTheDocument();
    expect(guardar()).toBeDisabled();
  });

  // @ac AC-42.14
  it('el dueño elige la cómoda: sólo viaja `variante_entrada`, y avisa que aplica a la siguiente persona', async () => {
    const { sim, guardados, u } = montar();
    await u.click(screen.getByRole('radio', { name: /^Cómoda/ }));
    await u.click(guardar());
    expect(await screen.findByText(/Aplica a la siguiente persona que se una/)).toBeInTheDocument();
    expect(sim.veces('cambiar')).toBe(1);
    expect(sim.ultima('cambiar')!.argumentos).toEqual([{ variante_entrada: 'comoda' }]);
    expect(sim.restaurante().variante_entrada).toBe('comoda');
    expect(guardados.at(-1)!.variante_entrada).toBe('comoda');
    expect(screen.getByRole('radio', { name: /^Cómoda/ })).toBeChecked();
    expect(guardar()).toBeDisabled();
  });

  // @ac AC-42.14
  it('puede volver a la segura', async () => {
    const { sim, u } = montar({ restaurante: { ...restauranteSemilla, variante_entrada: 'comoda' } });
    expect(screen.getByRole('radio', { name: /^Cómoda/ })).toBeChecked();
    await u.click(screen.getByRole('radio', { name: /^Segura/ }));
    await u.click(guardar());
    await waitFor(() => expect(sim.restaurante().variante_entrada).toBe('segura'));
  });

  // @ac AC-42.14
  it('a otro operador el servidor le da el 404 de siempre: no cambia nada y la sección desaparece sin reintentar', async () => {
    const { sim, guardados, u } = montar({ rol: 'otro' });
    await u.click(screen.getByRole('radio', { name: /^Cómoda/ }));
    await u.click(guardar());
    await waitFor(() => expect(screen.queryByText('Cómo se entra a una mesa')).not.toBeInTheDocument());
    expect(sim.veces('cambiar')).toBe(1);
    expect(sim.restaurante().variante_entrada).toBe('segura');
    expect(guardados).toHaveLength(0);
    // El resto de Ajustes sigue ahí.
    expect(screen.getByRole('heading', { name: 'Horario' })).toBeInTheDocument();
  });

  // @ac AC-42.14
  it('un fallo de red deja la sección y el borrador para reintentar', async () => {
    const { sim, u } = montar();
    sim.fallarUnaVez('cambiar', new (await import('../../compartido/http')).ErrorApi(503, 'SERVICIO_OCUPADO', 'x'));
    await u.click(screen.getByRole('radio', { name: /^Cómoda/ }));
    await u.click(guardar());
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /^Cómoda/ })).toBeChecked();
    await u.click(guardar());
    await waitFor(() => expect(sim.restaurante().variante_entrada).toBe('comoda'));
  });

  // @ac AC-42.14
  it('el cuerpo cumple RestauranteCambios del contrato', () => {
    expect(erroresDePeticion('RestauranteCambios', { variante_entrada: 'comoda' })).toBeNull();
    expect(erroresDePeticion('RestauranteCambios', { variante_entrada: 'otra' })).not.toBeNull();
  });
});
