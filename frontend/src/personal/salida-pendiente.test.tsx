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
import { FALTA_AVISAR_QUE_SALISTE, hayPendiente, PLAZO_DEL_INTENTO_MS, TOLERANCIA_DEL_RELOJ_MS, VIDA_DE_UNA_SESION_MS } from './salidaPendiente';
import { alertaFalsa, ocultar } from './utilesPrueba';

const CLAVE = 'carta:salida:v1';
const sinRed = () => new ErrorApi(0, 'SIN_RED', 'sin red');

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  ocultar(false);
  localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** `entrado`: alguien ya entró con su PIN en este teléfono (T-4.69). Al recargar se deja lo que haya dejado «Salir». */
function montar(op: OpSimulado, { entrado = true } = {}) {
  if (entrado) anotarEntrada(SLUG_SIMULADO);
  const u = userEvent.setup(vi.isFakeTimers() ? { advanceTimers: vi.advanceTimersByTime } : {});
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
    // Con el 403 la app enseña el aviso del aparato (aquí ya está autorizado y vuelve sola a los nombres); con el 401, nada cambia.
    await screen.findByRole('heading', { name: '¿Quién eres?' });
    expect(op.llamadas.some((l) => l.metodo === 'pedirCodigoAparato')).toBe(estado === 403);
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
    ['más lejos que una sesión (un reloj movido)', VIDA_DE_UNA_SESION_MS + TOLERANCIA_DEL_RELOJ_MS + 60_000],
  ])('lo %s se olvida sin mandar nada', async (_nombre, ms) => {
    localStorage.setItem(CLAVE, String(Date.now() + ms));
    const op = nuevo();
    montar(op);
    await screen.findByRole('heading', { name: 'Mesas' });
    expect(salidas(op)).toBe(0);
    expect(localStorage.getItem(CLAVE)).toBeNull();
  });

  it('a un reloj corregido hacia atrás se le perdonan 5 minutos, ni uno más', () => {
    const ahora = 1_800_000_000_000;
    localStorage.setItem(CLAVE, String(ahora + 12 * 3600_000 + 5 * 60_000));
    expect(hayPendiente(ahora)).toBe(true);
    localStorage.setItem(CLAVE, String(ahora + 12 * 3600_000 + 5 * 60_000 + 1));
    expect(hayPendiente(ahora)).toBe(false);
  });

  // @ac AC-45.32
  it('con uno en camino no sale otro, aunque vuelva la red dos veces', async () => {
    const op = nuevo();
    await salirSin(op, sinRed());
    const soltar = op.retener('salir');
    await volverLaRed();
    await volverLaRed();
    expect(salidas(op)).toBe(2);
    await act(async () => soltar());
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

  it('un reloj que se corrigió unos minutos hacia atrás no lo olvida', async () => {
    localStorage.setItem(CLAVE, String(Date.now() + VIDA_DE_UNA_SESION_MS + TOLERANCIA_DEL_RELOJ_MS - 1000));
    const op = nuevo();
    montar(op, { entrado: false });
    await screen.findByRole('heading', { name: '¿Quién eres?' });
    await waitFor(() => expect(salidas(op)).toBe(1));
  });
});

/** «Salir» que se queda esperando: se suelta bien o mal cuando la prueba quiera, y respeta el plazo como el de verdad. */
function salirLento(op: OpSimulado) {
  const orden: string[] = [];
  let bien = () => {};
  let mal: (e: unknown) => void = () => {};
  const { salir, entrar } = op.servicio;
  const espia = vi.spyOn(op.servicio, 'salir').mockImplementation(async (signal) => {
    orden.push('salir');
    await new Promise<void>((resolver, rechazar) => {
      bien = resolver;
      mal = rechazar;
      signal?.addEventListener('abort', () => rechazar(new DOMException('plazo', 'AbortError')));
    });
    await salir();
  });
  vi.spyOn(op.servicio, 'entrar').mockImplementation((...de) => {
    orden.push('entrar');
    return entrar(...de);
  });
  return { orden, espia, bien: () => act(async () => bien()), mal: () => act(async () => mal(sinRed())) };
}

async function tocarSalir(op: OpSimulado) {
  const u = montar(op);
  await screen.findByRole('heading', { name: 'Mesas' });
  await u.click(screen.getByRole('button', { name: 'Salir' }));
  return u;
}

const pasar = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

describe('«Salir» con la red lenta (AC-45.32)', () => {
  // @ac AC-45.32
  it('vuelve a la entrada en el mismo toque, ya apuntado y sin decir que falta mientras va en camino', async () => {
    const op = nuevo();
    salirLento(op);
    await tocarSalir(op);
    expect(screen.queryByRole('button', { name: 'Salir' })).not.toBeInTheDocument();
    expect(localStorage.getItem(CLAVE)).not.toBeNull();
    await screen.findByRole('heading', { name: '¿Quién eres?' });
    expect(nota()).not.toBeInTheDocument();
  });

  // @ac AC-45.32
  it.each(['bien', 'mal'] as const)('otra persona entra mientras el primero va en camino y acaba %s: «Entrar» espera y ya no se repite', async (fin) => {
    const op = nuevo();
    const lento = salirLento(op);
    const u = await tocarSalir(op);
    await screen.findByRole('heading', { name: '¿Quién eres?' });
    await teclearElPin(u);
    await volverLaRed();
    expect(lento.orden).toEqual(['salir']);
    await lento[fin]();
    await screen.findByRole('heading', { name: 'Mesas' });
    expect(lento.orden).toEqual(['salir', 'entrar']);
    expect(localStorage.getItem(CLAVE)).toBeNull();
    await volverLaRed();
    await volverLaPestana();
    expect(lento.espia).toHaveBeenCalledTimes(1);
    // La respuesta tardía no lo devuelve al PIN ni cierra la sesión nueva.
    expect(screen.getByRole('heading', { name: 'Mesas' })).toBeInTheDocument();
  });

  // @ac AC-45.32
  it('cerrar la app con el «Salir» en camino lo deja apuntado', async () => {
    const op = nuevo();
    salirLento(op);
    await tocarSalir(op);
    cleanup();
    expect(localStorage.getItem(CLAVE)).not.toBeNull();
  });

  // @ac AC-45.32
  it('sin respuesta en 8 s se deja de esperar: lo dice, y «Entrar» sigue', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const op = nuevo();
    const lento = salirLento(op);
    const u = await tocarSalir(op);
    await screen.findByRole('heading', { name: '¿Quién eres?' });
    await teclearElPin(u);
    await pasar(PLAZO_DEL_INTENTO_MS - 1000);
    expect(lento.orden).toEqual(['salir']);
    await pasar(1000);
    await screen.findByRole('heading', { name: 'Mesas' });
    expect(lento.orden).toEqual(['salir', 'entrar']);
  });

  it('el plazo es de 8 s', () => {
    expect(PLAZO_DEL_INTENTO_MS).toBe(8000);
  });

  // @ac AC-45.32
  it.each([408, 429])('un %i no es una respuesta: queda pendiente', async (estado) => {
    const op = nuevo();
    await salirSin(op, new ErrorApi(estado, 'ESPERA', 'x'));
    expect(nota()).toBeInTheDocument();
    expect(localStorage.getItem(CLAVE)).not.toBeNull();
  });
});

const ocupado = () => new ErrorApi(503, 'SERVICIO_OCUPADO', 'ocupado');

describe('«Salir» pendiente con la pantalla a la vista (AC-45.32)', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));

  /** No pasa nada hasta `ms`, y justo entonces sale el siguiente. */
  async function seRepiteA(op: OpSimulado, ms: number, veces: number) {
    await pasar(ms - 1000);
    expect(salidas(op)).toBe(veces - 1);
    await pasar(1000);
    expect(salidas(op)).toBe(veces);
  }

  // @ac AC-45.32
  it('se repite solo a los 30 s, doblando, con 5 min de tope', async () => {
    const op = nuevo();
    await salirSin(op, ocupado());
    for (let i = 0; i < 6; i++) op.fallarSiguiente('salir', ocupado());
    let veces = 1;
    for (const s of [30, 60, 120, 240, 300, 300]) await seRepiteA(op, s * 1000, ++veces);
    await seRepiteA(op, 300_000, ++veces);
    expect(nota()).not.toBeInTheDocument();
    await pasar(20 * 60_000);
    expect(salidas(op)).toBe(veces);
  });

  // @ac AC-45.32
  it('con la página oculta no hay repeticiones por tiempo', async () => {
    const op = nuevo();
    await salirSin(op, ocupado());
    ocultar(true);
    await pasar(20 * 60_000);
    expect(salidas(op)).toBe(1);
    ocultar(false);
    await act(async () => {});
    expect(salidas(op)).toBe(2);
  });

  it('si le toca mientras alguien teclea su PIN, se lo salta y lo intenta después', async () => {
    const op = nuevo();
    const u = await salirSin(op, ocupado());
    let rechazar: (e: unknown) => void = () => {};
    vi.spyOn(op.servicio, 'entrar').mockImplementation(() => new Promise((_bien, mal) => (rechazar = mal)));
    await teclearElPin(u);
    await pasar(31_000);
    expect(salidas(op)).toBe(1);
    await act(async () => rechazar(new ErrorApi(401, 'PIN_INCORRECTO', 'x')));
    await pasar(30_000);
    expect(salidas(op)).toBe(2);
  });

  // @ac AC-45.32
  it('sin almacenamiento se manda igual, una vez, y no promete repetirlo', async () => {
    const op = nuevo();
    const u = montar(op);
    await screen.findByRole('heading', { name: 'Mesas' });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('lleno', 'QuotaExceededError');
    });
    op.fallarSiguiente('salir', ocupado());
    await u.click(screen.getByRole('button', { name: 'Salir' }));
    await screen.findByRole('heading', { name: '¿Quién eres?' });
    expect(salidas(op)).toBe(1);
    expect(nota()).not.toBeInTheDocument();
    await pasar(20 * 60_000);
    await volverLaRed();
    expect(salidas(op)).toBe(1);
  });
});
