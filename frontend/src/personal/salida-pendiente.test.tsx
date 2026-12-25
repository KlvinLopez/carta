/**
 * «Salir» sin red (T-4.71, AC-45.32): Carta no supo que la persona se fue y le seguiría avisando hasta 12 h. Se repite
 * solo hasta que conteste, y se olvida en cuanto alguien entra.
 */
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../compartido/http';
import { crearServicioOpSimulado, PIN_SIMULADO, SLUG_SIMULADO, type OpSimulado } from '../mocks/servicioOpSimulado';
import { anotarEntrada } from './entradaEnEsteTelefono';
import { AppPersonal } from './Area';
import { FALTA_AVISAR_QUE_SALISTE, VIDA_DE_UNA_SESION_MS } from './salidaPendiente';
import { alertaFalsa, ocultar } from './utilesPrueba';

const CLAVE = 'carta:salida:v1';
const sinRed = () => new ErrorApi(0, 'SIN_RED', 'sin red');

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  ocultar(false);
  localStorage.clear();
});

/** `entrado`: alguien ya entró con su PIN en este teléfono (T-4.69). Al recargar se deja lo que haya dejado «Salir». */
function montar(op: OpSimulado, { entrado = true } = {}) {
  if (entrado) anotarEntrada(SLUG_SIMULADO);
  const u = userEvent.setup();
  render(
    <MemoryRouter initialEntries={[`/staff/${SLUG_SIMULADO}`]}>
      <Routes>
        <Route path="/staff/:slug/*" element={<AppPersonal servicio={op.servicio} alerta={alertaFalsa()} />} />
      </Routes>
    </MemoryRouter>,
  );
  return u;
}

const nuevo = () => crearServicioOpSimulado({ linea: { modo: 'normal' } });
const salidas = (op: OpSimulado) => op.llamadas.filter((l) => l.metodo === 'salir').length;
const nota = () => screen.queryByText(FALTA_AVISAR_QUE_SALISTE);
const volverLaRed = () => act(async () => void window.dispatchEvent(new Event('online')));
const volverLaPestana = async () => {
  ocultar(true);
  ocultar(false);
  await act(async () => {});
};

async function salirSin(op: OpSimulado, fallo: ErrorApi) {
  const u = montar(op);
  await screen.findByRole('heading', { name: 'Mesas' });
  op.fallarSiguiente('salir', fallo);
  await u.click(screen.getByRole('button', { name: 'Salir' }));
  await screen.findByRole('heading', { name: '¿Quién eres?' });
  return u;
}

async function teclearElPin(u: ReturnType<typeof userEvent.setup>) {
  await u.click(screen.getAllByRole('button', { name: /^Entrar como/ })[0]!);
  for (const d of PIN_SIMULADO) await u.click(screen.getByRole('button', { name: d }));
  await u.click(screen.getByRole('button', { name: 'Entrar' }));
}

describe('«Salir» sin red (AC-45.32)', () => {
  // @ac AC-45.32
  it('la entrada lo dice en los dos momentos y, al volver la red, se manda solo', async () => {
    const op = nuevo();
    const u = await salirSin(op, sinRed());
    expect(nota()).toBeInTheDocument();
    await u.click(screen.getAllByRole('button', { name: /^Entrar como/ })[0]!);
    expect(nota()).toBeInTheDocument();
    expect(salidas(op)).toBe(1);

    await volverLaRed();
    expect(salidas(op)).toBe(2);
    await waitFor(() => expect(nota()).not.toBeInTheDocument());
    expect(localStorage.getItem(CLAVE)).toBeNull();
    await volverLaRed();
    expect(salidas(op)).toBe(2);
  });

  // @ac AC-45.32
  it('al volver la pestaña se repite, y un 5xx lo deja pendiente', async () => {
    const op = nuevo();
    await salirSin(op, sinRed());
    op.fallarSiguiente('salir', new ErrorApi(503, 'SERVICIO_OCUPADO', 'ocupado'));
    await volverLaPestana();
    expect(salidas(op)).toBe(2);
    expect(nota()).toBeInTheDocument();
    await volverLaPestana();
    expect(salidas(op)).toBe(3);
    await waitFor(() => expect(nota()).not.toBeInTheDocument());
  });

  // @ac AC-45.32
  it.each([
    [401, 'SESION_REVOCADA'],
    [403, 'APARATO_NO_AUTORIZADO'],
  ])('un %i ya es una respuesta: no se repite más', async (estado, codigo) => {
    const op = nuevo();
    await salirSin(op, sinRed());
    op.fallarSiguiente('salir', new ErrorApi(estado, codigo, 'x'));
    await volverLaRed();
    await waitFor(() => expect(nota()).not.toBeInTheDocument());
    await volverLaRed();
    expect(salidas(op)).toBe(2);
    // Sigue en la entrada: la respuesta a un «Salir» repetido no cambia de pantalla.
    expect(screen.getByRole('heading', { name: '¿Quién eres?' })).toBeInTheDocument();
  });

  it('una negativa a la primera no queda pendiente', async () => {
    const op = nuevo();
    await salirSin(op, new ErrorApi(401, 'NO_AUTENTICADO', 'x'));
    expect(nota()).not.toBeInTheDocument();
    expect(localStorage.getItem(CLAVE)).toBeNull();
  });

  // @ac AC-45.32
  it('al cargar con uno pendiente empieza en la entrada, aunque la cookie siga viva, y lo manda', async () => {
    await salirSin(nuevo(), sinRed());
    cleanup();
    const op = nuevo();
    montar(op, { entrado: false });
    await screen.findByRole('heading', { name: '¿Quién eres?' });
    await waitFor(() => expect(salidas(op)).toBe(1));
    expect(op.llamadas.some((l) => l.metodo === 'mesas')).toBe(false);
    await waitFor(() => expect(localStorage.getItem(CLAVE)).toBeNull());
  });

  it.each([
    ['caducado', -1],
    ['más lejos que una sesión (un reloj movido)', VIDA_DE_UNA_SESION_MS + 60_000],
  ])('lo %s se olvida sin mandar nada', async (_nombre, ms) => {
    localStorage.setItem(CLAVE, String(Date.now() + ms));
    const op = nuevo();
    montar(op);
    await screen.findByRole('heading', { name: 'Mesas' });
    expect(salidas(op)).toBe(0);
    expect(localStorage.getItem(CLAVE)).toBeNull();
  });

  it('lo apuntado caduca con la sesión, a las 12 h', async () => {
    const antes = Date.now();
    await salirSin(nuevo(), sinRed());
    const vence = Number(localStorage.getItem(CLAVE));
    expect(vence).toBeGreaterThanOrEqual(antes + VIDA_DE_UNA_SESION_MS);
    expect(vence).toBeLessThanOrEqual(Date.now() + VIDA_DE_UNA_SESION_MS);
  });

  // @ac AC-45.32
  it('si entra alguien, también la misma persona, se olvida: nada cierra su sesión nueva', async () => {
    const op = nuevo();
    const u = await salirSin(op, sinRed());
    await teclearElPin(u);
    await screen.findByRole('heading', { name: 'Mesas' });
    expect(localStorage.getItem(CLAVE)).toBeNull();
    await volverLaRed();
    await volverLaPestana();
    expect(salidas(op)).toBe(1);
  });

  it('un PIN equivocado no lo olvida', async () => {
    const op = nuevo();
    const u = await salirSin(op, sinRed());
    op.fallarSiguiente('entrar', new ErrorApi(401, 'PIN_INCORRECTO', 'x'));
    await teclearElPin(u);
    await screen.findByRole('alert');
    expect(localStorage.getItem(CLAVE)).not.toBeNull();
    await volverLaRed();
    expect(salidas(op)).toBe(2);
  });

  // @ac AC-45.32
  it('con el «Salir» guardado ya en camino, «Entrar» espera a que termine', async () => {
    const op = nuevo();
    const u = await salirSin(op, sinRed());
    const orden: string[] = [];
    let soltar = () => {};
    const { salir, entrar } = op.servicio;
    vi.spyOn(op.servicio, 'salir').mockImplementation(async () => {
      orden.push('salir');
      await new Promise<void>((resolver) => (soltar = resolver));
      await salir();
      orden.push('salió');
    });
    vi.spyOn(op.servicio, 'entrar').mockImplementation((...de) => {
      orden.push('entrar');
      return entrar(...de);
    });
    await volverLaRed();
    await teclearElPin(u);
    expect(orden).toEqual(['salir']);
    await act(async () => soltar());
    await screen.findByRole('heading', { name: 'Mesas' });
    expect(orden).toEqual(['salir', 'salió', 'entrar']);
  });

  it('mientras se entra no sale otro «Salir»', async () => {
    const op = nuevo();
    const u = await salirSin(op, sinRed());
    let soltar = () => {};
    const { entrar } = op.servicio;
    vi.spyOn(op.servicio, 'entrar').mockImplementation(async (...de) => {
      await new Promise<void>((resolver) => (soltar = resolver));
      return entrar(...de);
    });
    await teclearElPin(u);
    await volverLaRed();
    expect(salidas(op)).toBe(1);
    await act(async () => soltar());
    await screen.findByRole('heading', { name: 'Mesas' });
  });
});
