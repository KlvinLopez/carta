import { screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA, errorSimulado } from '../mocks/servicioEntradaSimulado';
import { PLATILLO_A } from '../mocks/servicioOrdenSimulado';
import { abrirMiOrden, avanzar, montarMesa } from './orden/utilesPrueba';

const RUTA = `/m/${CODIGO_SEMILLA}/menu`;
const llamadas = (m: Awaited<ReturnType<typeof montarMesa>>, metodo: string) => m.entrada.llamadas.filter((l) => l.metodo === metodo);

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

async function abrirAjustes(m: Awaited<ReturnType<typeof montarMesa>>) {
  const hoja = await abrirMiOrden(m.u);
  await m.u.click(within(hoja).getByRole('button', { name: 'Mis ajustes' }));
  const ajustes = await screen.findByRole('dialog', { name: 'Mis ajustes' });
  await m.u.click(within(ajustes).getByRole('button', { name: 'Salir de la mesa' }));
  await m.u.click(within(ajustes).getByRole('button', { name: 'Sí, salir de la mesa' }));
}

describe('propuestas de la lente', () => {
  // @ac AC-29.6
  it('«Confirmarlos y cerrar mi cuenta» manda la decisión `confirmar`', async () => {
    const m = await montarMesa(RUTA, { cuenta: { pendientesSinConfirmar: 1 } });
    const hoja = await abrirMiOrden(m.u);
    await m.u.click(within(hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    const cuenta = await screen.findByRole('dialog', { name: 'Cerrar mi cuenta' });
    await m.u.click(within(cuenta).getByRole('button', { name: 'Cerrar mi cuenta' }));
    await m.u.click(await within(cuenta).findByRole('button', { name: 'Confirmarlos y cerrar mi cuenta' }));
    await screen.findByRole('heading', { name: 'Cerraste tu cuenta.' });
    expect(m.cuenta.llamadas.filter((l) => l.metodo === 'cerrar').map((l) => l.argumentos[1])).toEqual([null, 'confirmar']);
  });

  // @ac AC-37.10
  it('una partida cancelada por el personal se ve «no se cobra» y no suma como consumo', async () => {
    const m = await montarMesa(RUTA);
    m.cuenta.cerrarPorPersonal('Marisol', 0);
    const base = m.cuenta.cuenta();
    const cancelada = { ...base.partidas[0]!, estado: 'cancelado_personal' as const };
    vi.spyOn(m.cuenta.servicio, 'obtener').mockResolvedValue({ sinCambios: false, etag: '"x"', cuenta: { ...base, partidas: [cancelada, base.partidas[1]!] } });
    await m.u.click(await screen.findByRole('button', { name: /^Mi cuenta/ }));
    const hoja = await screen.findByRole('dialog', { name: 'Mi cuenta' });
    expect(await within(hoja).findByText(/cancelado por el personal/)).toBeInTheDocument();
    expect(within(hoja).getByText('no se cobra')).toBeInTheDocument();
    // La línea cancelada no entra en la suma: sólo queda la otra partida vigente.
    const vigentes = within(within(hoja).getByRole('list', { name: 'Lo que consumiste' })).getAllByRole('listitem').filter((li) => !/cancelado/.test(li.textContent ?? ''));
    expect(vigentes).toHaveLength(1);
    expect(vigentes[0]).toHaveTextContent('$190.00');
  });

  // @ac AC-34.4
  it('salir: un 403 FUERA_DE_LA_MESA lleva a «Ya no estás en la mesa»', async () => {
    const m = await montarMesa(RUTA);
    m.entrada.fallarUnaVez('salir', errorSimulado(403, 'FUERA_DE_LA_MESA', 'Ya no estás en la mesa.'));
    await abrirAjustes(m);
    expect(await screen.findByRole('heading', { name: 'Ya no estás en la mesa' })).toBeInTheDocument();
  });

  // @ac AC-34.4
  it('salir: un 410 lleva a «La mesa se cerró»', async () => {
    const m = await montarMesa(RUTA);
    m.entrada.fallarUnaVez('salir', errorSimulado(410, 'SESION_CERRADA', 'La mesa se cerró.'));
    await abrirAjustes(m);
    expect(await screen.findByRole('heading', { name: 'La mesa se cerró' })).toBeInTheDocument();
  });

  // @ac AC-34.4
  it('salir bien suelta el recuerdo local de la mesa (espejo carta:invitado:v1)', async () => {
    const m = await montarMesa(RUTA);
    expect(window.localStorage.getItem('carta:invitado:v1')).not.toBeNull();
    await abrirAjustes(m);
    await screen.findByRole('heading', { name: 'Saliste de la mesa' });
    expect(window.localStorage.getItem('carta:invitado:v1')).toBeNull();
  });

  // @ac AC-28.2
  it('retirado por el canal: la copia local de la orden (con notas) y el espejo se borran', async () => {
    const m = await montarMesa(`/m/${CODIGO_SEMILLA}/platillo/${PLATILLO_A}`, { esperarMesa: false });
    await m.u.click(await screen.findByRole('button', { name: /^Agregar a mi orden/ }));
    await screen.findByText('Agregado a tu orden');
    expect(Object.keys(window.localStorage).some((k) => k.startsWith('carta:orden:v1'))).toBe(true);
    m.entrada.retirar();
    await screen.findByRole('heading', { name: 'Ya no estás en la mesa' });
    expect(Object.keys(window.localStorage).filter((k) => k.startsWith('carta:orden:v1'))).toEqual([]);
    expect(window.localStorage.getItem('carta:invitado:v1')).toBeNull();
  });
});

describe('propuestas de la lente: la espera de la solicitud', () => {
  async function esperar() {
    const m = await montarMesa(`/m/${CODIGO_SEMILLA}`, { esperarMesa: false, entrada: { solicitud: 'entrada_cerrada' } });
    await screen.findByRole('heading', { name: 'Pide entrar a esta mesa' });
    await avanzar(10);
    await m.u.type(screen.getByLabelText('Tu nombre'), 'Luis');
    await m.u.click(screen.getByRole('button', { name: 'Avisar a mi mesero' }));
    await screen.findByRole('heading', { name: 'Esperando a tu mesero' });
    return m;
  }

  // @ac AC-33.2
  it('las preguntas siguientes llevan el ETag de la anterior (If-None-Match)', async () => {
    const m = await esperar();
    await avanzar(5000);
    await avanzar(5000);
    const etags = llamadas(m, 'solicitud').map((l) => l.argumentos[0]);
    expect(etags[0]).toBeNull();
    expect(etags.slice(1).every((e) => e === '"sol-pendiente"')).toBe(true);
    expect(etags.length).toBeGreaterThanOrEqual(3);
  });

  // @ac AC-33.2
  it('al irse de la pantalla (desmontar) no se sigue preguntando por la solicitud', async () => {
    const m = await esperar();
    const antes = llamadas(m, 'solicitud').length;
    m.vista.unmount();
    await avanzar(60_000);
    expect(llamadas(m, 'solicitud')).toHaveLength(antes);
  });
});
