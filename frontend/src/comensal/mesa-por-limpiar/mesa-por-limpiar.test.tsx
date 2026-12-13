import { act, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { avanzar, montarMesa } from '../orden/utilesPrueba';

const RUTA = `/m/${CODIGO_SEMILLA}`;

let visible: 'visible' | 'hidden' = 'visible';
beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visible });
});
afterEach(() => {
  visible = 'visible';
  vi.useRealTimers();
});
function verse(v: 'visible' | 'hidden') {
  visible = v;
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}
type Mesa = Awaited<ReturnType<typeof montarMesa>>;
const entradas = (m: Mesa) => m.entrada.llamadas.filter((l) => l.metodo === 'entrar').length;

async function esperar(modo: 'esperando' | 'vencida' = 'esperando') {
  const m = await montarMesa(RUTA, { esperarMesa: false, entrada: { mesaPorLimpiar: modo } });
  return m;
}

describe('espera de la mesa por limpiar (T-3.26)', () => {
  // @ac AC-29.13
  it('pinta «Ya le avisamos a tu mesero» con foco en el título y role=status, sin sesión ni solicitud', async () => {
    const m = await esperar();
    const titulo = await screen.findByRole('heading', { name: 'Ya le avisamos a tu mesero' });
    await waitFor(() => expect(titulo).toHaveFocus());
    expect(screen.getByRole('status')).toHaveTextContent('La mesa 7 de La Ceiba todavía se está preparando. En cuanto esté lista, entras solo');
    expect(screen.getByRole('button', { name: 'Ver el menú' })).toBeInTheDocument();
    expect(m.entrada.llamadas.filter((l) => l.metodo === 'pedirEntrada' || l.metodo === 'solicitud')).toHaveLength(0);
    expect(m.entrada.miembros()).toHaveLength(0);
  });

  // @ac AC-29.14
  it('pregunta cada 5 s con el mismo entrar y entra solo cuando la mesa queda limpia', async () => {
    const m = await esperar();
    await screen.findByRole('heading', { name: 'Ya le avisamos a tu mesero' });
    await avanzar(5000);
    const antes = entradas(m);
    await avanzar(5000);
    expect(entradas(m)).toBeGreaterThan(antes);
    expect(screen.getByRole('heading', { name: 'Ya le avisamos a tu mesero' })).toBeInTheDocument();
    m.entrada.marcarLimpia();
    await avanzar(5000);
    expect(await screen.findByRole('heading', { name: 'Estás en la mesa 7' })).toBeInTheDocument();
    expect(m.entrada.miembros()).toHaveLength(1);
    const n = entradas(m);
    await avanzar(60_000);
    expect(entradas(m)).toBe(n);
  });

  // @ac AC-29.14
  it('con la pestaña oculta no sale ninguna petición; al volver a verse pregunta y entra si ya está limpia', async () => {
    const m = await esperar();
    await screen.findByRole('heading', { name: 'Ya le avisamos a tu mesero' });
    await avanzar(5000);
    verse('hidden');
    const antes = entradas(m);
    m.entrada.marcarLimpia();
    await avanzar(10 * 60_000);
    expect(entradas(m)).toBe(antes);
    expect(screen.getByRole('heading', { name: 'Ya le avisamos a tu mesero' })).toBeInTheDocument();
    verse('visible');
    await avanzar(10);
    expect(await screen.findByRole('heading', { name: 'Estás en la mesa 7' })).toBeInTheDocument();
    expect(entradas(m)).toBeGreaterThan(antes);
  });

  // @ac AC-29.15
  it('a los 10 min (ESPERA_VENCIDA) dice «habla con tu mesero» y deja de preguntar', async () => {
    const m = await esperar();
    await screen.findByRole('heading', { name: 'Ya le avisamos a tu mesero' });
    m.entrada.ponerMesaPorLimpiar('vencida');
    await avanzar(5000);
    expect(await screen.findByRole('heading', { name: 'Tu mesa todavía no está lista' })).toBeInTheDocument();
    expect(screen.getByText(/Habla con tu mesero de La Ceiba/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ver el menú' })).toBeInTheDocument();
    const n = entradas(m);
    await avanzar(10 * 60_000);
    expect(entradas(m)).toBe(n);
  });

  it('un 429 o un corte de red no son un error de la pantalla: avisa y sigue intentando', async () => {
    const m = await esperar();
    await screen.findByRole('heading', { name: 'Ya le avisamos a tu mesero' });
    await avanzar(5000);
    m.entrada.fallarUnaVez('entrar', errorSimulado(429, 'DEMASIADAS_PETICIONES', 'Muchas.', 7));
    await avanzar(5000);
    expect(await screen.findByText('No pudimos revisar la mesa. Seguimos intentando.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Ya le avisamos a tu mesero' })).toBeInTheDocument();
    await avanzar(30_000);
    await waitFor(() => expect(screen.queryByText(/Seguimos intentando/)).toBeNull());
    m.entrada.marcarLimpia();
    await avanzar(10_000);
    expect(await screen.findByRole('heading', { name: 'Estás en la mesa 7' })).toBeInTheDocument();
  });

  it('si el restaurante cierra durante la espera, es la pantalla de «estamos cerrados»', async () => {
    const m = await esperar();
    await screen.findByRole('heading', { name: 'Ya le avisamos a tu mesero' });
    m.entrada.fallarUnaVez('entrar', errorSimulado(403, 'RESTAURANTE_CERRADO', 'Cerrado.'));
    await avanzar(5000);
    expect(await screen.findByRole('heading', { name: 'Ahora estamos cerrados' })).toBeInTheDocument();
    const n = entradas(m);
    await avanzar(60_000);
    expect(entradas(m)).toBe(n);
  });

  it('limpia pero con la entrada cerrada: sigue el camino normal y pide el nombre', async () => {
    const m = await esperar();
    await screen.findByRole('heading', { name: 'Ya le avisamos a tu mesero' });
    m.entrada.marcarLimpia();
    m.entrada.exigirSolicitud('entrada_cerrada');
    await avanzar(5000);
    expect(await screen.findByRole('heading', { name: 'Pide entrar a esta mesa' })).toBeInTheDocument();
  });

  it('un código ya vencido al escanear pinta «habla con tu mesero» sin preguntar', async () => {
    const m = await esperar('vencida');
    expect(await screen.findByRole('heading', { name: 'Tu mesa todavía no está lista' })).toBeInTheDocument();
    const n = entradas(m);
    await avanzar(60_000);
    expect(entradas(m)).toBe(n);
  });
});
