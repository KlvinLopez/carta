import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { aparatoDe, crearServicioAparatosSimulado, enlaceDe, type OpcionesAparatosSimulado } from '../../mocks/servicioAparatosSimulado';
import { validador } from '../gestion/utilesContrato';
import { crearServicioAparatos } from './aparatos';
import { SeccionAparatos } from './SeccionAparatos';

const conPuntero = (tipo: 'coarse' | 'fine') => vi.stubGlobal('matchMedia', (consulta: string) => ({ matches: consulta === `(pointer: ${tipo})` }));

async function montar(opciones: OpcionesAparatosSimulado = {}) {
  const sim = crearServicioAparatosSimulado(opciones);
  const abrir = vi.fn<(enlace: string) => void>();
  const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const vista = render(<SeccionAparatos servicio={sim.servicio} rid="r1" abrir={abrir} />);
  await screen.findByRole('heading', { name: /^Aparatos autorizados/ });
  return { sim, abrir, u, ...vista };
}
const boton = () => screen.queryByRole('button', { name: 'Usar este teléfono' });
const volverConAtras = (persisted: boolean) =>
  act(() => {
    const ev = new Event('pageshow');
    Object.defineProperty(ev, 'persisted', { value: persisted });
    window.dispatchEvent(ev);
  });

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  conPuntero('coarse');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('«Usar este teléfono» en Aparatos autorizados (AC-41.15)', () => {
  // @ac AC-41.15
  it('abre en esta misma pestaña el enlace tal como lo da el servidor, sin enseñarlo ni ofrecer copiarlo', async () => {
    const { sim, abrir, u } = await montar();
    await u.click(boton()!);
    await waitFor(() => expect(abrir).toHaveBeenCalledTimes(1));
    expect(abrir).toHaveBeenCalledWith(enlaceDe(1));
    expect(sim.veces('usarEsteTelefono')).toBe(1);
    const secreto = enlaceDe(1).split('#pase=')[1]!;
    expect(document.documentElement.outerHTML).not.toContain(secreto);
    expect(JSON.stringify([{ ...window.localStorage }, { ...window.sessionStorage }])).not.toContain(secreto);
    expect(screen.queryByRole('button', { name: /copiar/i })).toBeNull();
  });

  // @ac AC-41.15
  it('en una computadora no se pinta, y en un teléfono dice que el ícono del iPhone va aparte', async () => {
    conPuntero('fine');
    const { unmount } = await montar();
    expect(boton()).toBeNull();
    expect(document.body.textContent).not.toMatch(/iPhone/);
    unmount();
    conPuntero('coarse');
    await montar();
    expect(boton()).toBeEnabled();
    expect(screen.getByText(/el ícono de Carta en la pantalla de inicio se autoriza aparte, con un código/)).toBeInTheDocument();
  });

  // @ac AC-41.16
  it('sigue ocupado mientras sale: otro toque vencería el enlace que ya se está abriendo', async () => {
    const { sim, abrir, u } = await montar();
    await u.dblClick(boton()!);
    await waitFor(() => expect(abrir).toHaveBeenCalledTimes(1));
    await u.click(boton()!);
    expect(sim.veces('usarEsteTelefono')).toBe(1);
  });

  it('al volver con «atrás» sirve otra vez y la lista se lee de nuevo', async () => {
    const { sim, abrir, u } = await montar();
    await u.click(boton()!);
    await waitFor(() => expect(abrir).toHaveBeenCalledTimes(1));
    const lecturas = sim.veces('listar');
    volverConAtras(false);
    expect(sim.veces('listar')).toBe(lecturas);
    volverConAtras(true);
    await waitFor(() => expect(sim.veces('listar')).toBe(lecturas + 1));
    await u.click(boton()!);
    await waitFor(() => expect(abrir).toHaveBeenCalledTimes(2));
    expect(abrir).toHaveBeenLastCalledWith(enlaceDe(2));
  });

  it('si la página no llegó a salir, el botón vuelve a servir', async () => {
    const { sim, abrir, u } = await montar();
    await u.click(boton()!);
    await waitFor(() => expect(abrir).toHaveBeenCalledTimes(1));
    await act(() => vi.advanceTimersByTimeAsync(8000));
    await u.click(boton()!);
    await waitFor(() => expect(sim.veces('usarEsteTelefono')).toBe(2));
  });

  it('un fallo se dice y no abre nada; con veinte aparatos no se puede tocar', async () => {
    const { sim, abrir, u, unmount } = await montar();
    sim.fallarUnaVez('usarEsteTelefono', new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'Demasiadas peticiones.', {}, null, 30));
    await u.click(boton()!);
    expect(await screen.findByRole('alert')).toHaveTextContent('Demasiadas peticiones. Podrás volver a intentarlo en 30 segundos.');
    expect(abrir).not.toHaveBeenCalled();
    await u.click(boton()!);
    await waitFor(() => expect(abrir).toHaveBeenCalledTimes(1));
    unmount();
    await montar({ aparatos: [aparatoDe(1), aparatoDe(2)], maximo: 2 });
    expect(boton()).toBeDisabled();
  });

  it('quien ya se fue de la pantalla no sale del panel cuando llega la respuesta', async () => {
    const { sim, abrir, u, unmount } = await montar();
    let llega!: () => void;
    const original = sim.servicio.usarEsteTelefono;
    sim.servicio.usarEsteTelefono = async (...a) => {
      await new Promise<void>((r) => (llega = r));
      return original(...a);
    };
    await u.click(boton()!);
    unmount();
    await act(async () => llega());
    expect(abrir).not.toHaveBeenCalled();
  });

  it('el servicio pide la ruta del contrato, sin cuerpo, y lo simulado la cumple', async () => {
    const solicitar = vi.fn(async () => ({}));
    await crearServicioAparatos({ solicitar } as never).usarEsteTelefono('r 1');
    expect(solicitar).toHaveBeenCalledWith('POST', '/admin/restaurantes/r%201/aparatos/pase', { signal: undefined });
    const sim = crearServicioAparatosSimulado();
    expect(validador('PaseAparatoRespuesta')(await sim.servicio.usarEsteTelefono('r1')).valido).toBe(true);
  });
});
