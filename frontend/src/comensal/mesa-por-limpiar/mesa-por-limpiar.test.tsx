import { act, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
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

  // @ac AC-29.14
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

  // @ac AC-29.15
  it('un código ya vencido al escanear pinta «habla con tu mesero» sin preguntar', async () => {
    const m = await esperar('vencida');
    expect(await screen.findByRole('heading', { name: 'Tu mesa todavía no está lista' })).toBeInTheDocument();
    const n = entradas(m);
    await avanzar(60_000);
    expect(entradas(m)).toBe(n);
  });

  // @ac AC-29.14
  it.each([
    ['sin red', errorSimulado(0, 'SIN_RED', 'Sin conexión.'), 'Sin conexión. Seguimos intentando.'],
    ['un 5xx', errorSimulado(503, 'ERROR_INTERNO', 'Falló.'), 'No pudimos revisar la mesa. Seguimos intentando.'],
  ])('%s durante la espera: avisa, sigue en la espera y entra al quedar limpia', async (_n, error, aviso) => {
    const m = await esperar();
    await screen.findByRole('heading', { name: 'Ya le avisamos a tu mesero' });
    m.entrada.fallarUnaVez('entrar', error);
    await avanzar(5000);
    expect(await screen.findByText(aviso)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Ya le avisamos a tu mesero' })).toBeInTheDocument();
    m.entrada.marcarLimpia();
    await avanzar(30_000);
    expect(await screen.findByRole('heading', { name: 'Estás en la mesa 7' })).toBeInTheDocument();
  });

  it('«Ver el menú» abre el menú del restaurante sin estar en la mesa', async () => {
    const m = await esperar();
    await screen.findByRole('heading', { name: 'Ya le avisamos a tu mesero' });
    await m.u.click(screen.getByRole('button', { name: 'Ver el menú' }));
    expect((await screen.findAllByText('Guacamole de la casa')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /^Mi orden/ })).toBeNull();
  });

  // @ac AC-29.14
  it.each([
    ['mesa llena', errorSimulado(409, 'SESION_LLENA', 'Llena.'), 'Esta mesa ya está completa'],
    ['mesa que no existe', errorSimulado(404, 'MESA_NO_ENCONTRADA', 'No.'), 'No encontramos esta mesa'],
    ['sesión cerrada', errorSimulado(410, 'SESION_CERRADA', 'Cerrada.'), 'La mesa se cerró'],
  ])('rechazo definitivo durante la espera (%s): su pantalla y deja de preguntar', async (_n, error, titulo) => {
    const m = await esperar();
    await screen.findByRole('heading', { name: 'Ya le avisamos a tu mesero' });
    m.entrada.fallarUnaVez('entrar', error);
    await avanzar(5000);
    expect(await screen.findByRole('heading', { name: titulo })).toBeInTheDocument();
    const n = entradas(m);
    await avanzar(60_000);
    expect(entradas(m)).toBe(n);
  });

  // La cota de lo que manda el servidor: fuera de [2, 60] s cuenta como ausente (5 s).
  it.each([0.001, 1e9, Number.POSITIVE_INFINITY, -3, 61])('preguntar_cada_s = %s se ignora y pregunta cada 5 s', async (valor) => {
    const m = await montarMesa(RUTA, { esperarMesa: false, entrada: { mesaPorLimpiar: 'esperando', preguntarCadaS: valor } });
    await screen.findByRole('heading', { name: 'Ya le avisamos a tu mesero' });
    const base = entradas(m);
    await avanzar(6000);
    expect(entradas(m) - base).toBeLessThanOrEqual(1);
  });

  it('respeta un intervalo válido: con 8 s, nada a los 7.9 s y una pregunta a los 8 s', async () => {
    const m = await montarMesa(RUTA, { esperarMesa: false, entrada: { mesaPorLimpiar: 'esperando', preguntarCadaS: 8 } });
    await screen.findByRole('heading', { name: 'Ya le avisamos a tu mesero' });
    const base = entradas(m);
    await avanzar(7900);
    expect(entradas(m)).toBe(base);
    await avanzar(200);
    expect(entradas(m)).toBe(base + 1);
  });

  it('tras el 409 inicial no hay una segunda pregunta antes de `cada`', async () => {
    const m = await esperar();
    await screen.findByRole('heading', { name: 'Ya le avisamos a tu mesero' });
    await avanzar(4000);
    expect(entradas(m)).toBe(1);
    await avanzar(1500);
    expect(entradas(m)).toBe(2);
  });

  // @ac AC-29.13
  it('un 409 MESA_POR_LIMPIAR al reentrar tras un 401 lleva a la espera y sigue preguntando', async () => {
    const m = await montarMesa(RUTA);
    const detalles = { mesa_numero: 7, restaurante: { nombre: 'La Ceiba', slug: 'la-ceiba' }, espera_vence_en: '2026-12-13T23:40:00Z', preguntar_cada_s: 5 };
    m.entrada.fallarUnaVez('estado', errorSimulado(401, 'TOKEN_EXPIRADO', 'Venció.'));
    m.entrada.fallarUnaVez('entrar', new ErrorApi(409, 'MESA_POR_LIMPIAR', 'Ya le avisamos.', detalles, 'r', null));
    const antes = entradas(m);
    m.entrada.fijarFase('armando');
    expect(await screen.findByRole('heading', { name: 'Ya le avisamos a tu mesero' })).toBeInTheDocument();
    await avanzar(5500);
    expect(entradas(m)).toBeGreaterThan(antes + 1);
  });

  // @ac AC-29.13
  it('quien escribía su nombre cuando la mesa pasó a pagada pasa a la espera y sigue preguntando', async () => {
    const m = await montarMesa(RUTA, { esperarMesa: false, entrada: { solicitud: 'entrada_cerrada' } });
    await screen.findByRole('heading', { name: 'Pide entrar a esta mesa' });
    await avanzar(10);
    await m.u.type(screen.getByLabelText('Tu nombre'), 'Luis');
    const detalles = { mesa_numero: 7, restaurante: { nombre: 'La Ceiba', slug: 'la-ceiba' }, espera_vence_en: '2026-12-13T23:40:00Z', preguntar_cada_s: 5 };
    m.entrada.fallarUnaVez('pedirEntrada', new ErrorApi(409, 'MESA_POR_LIMPIAR', 'Ya le avisamos.', detalles, 'r', null));
    await m.u.click(screen.getByRole('button', { name: 'Avisar a mi mesero' }));
    expect(await screen.findByRole('heading', { name: 'Ya le avisamos a tu mesero' })).toBeInTheDocument();
    const antes = entradas(m);
    await avanzar(5500);
    expect(entradas(m)).toBeGreaterThan(antes);
  });
});
