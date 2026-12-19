import { screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { CODIGO_SEMILLA } from '../../mocks/servicioEntradaSimulado';
import { abrirMiOrden, avanzar, montarMesa } from '../orden/utilesPrueba';

/** Los rechazos de `entrar` que siguen vigentes (AC-34.x, AC-29.5) y «Salir de la mesa» (AC-34.4). */
const RUTA = `/m/${CODIGO_SEMILLA}`;
const PROHIBIDO = /segur|protec|bloque|prohib|no permitid|ilegal|fraude|trampa/i;

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

describe('rechazos al entrar', () => {
  async function rechazadaCon(error: ErrorApi, irAMesa?: () => void) {
    return montarMesa(RUTA, { esperarMesa: false, irAMesa, entrada: { errores: { entrar: error } } });
  }
  const detalles = { restaurante: { nombre: 'La Ceiba', slug: 'la-ceiba' } };

  const otraMesa = (numero = 7, restaurante = 'La Ceiba', slug = 'la-ceiba') => new ErrorApi(409, 'YA_EN_OTRA_MESA', `Ya estás en la mesa ${numero} de ${restaurante}.`, { mesa_numero: numero, restaurante: { nombre: restaurante, slug } }, 'req', null);

  // @ac AC-34.1
  it('escanear otra mesa estando en una: «Ya estás en la mesa 7 de La Ceiba» y cómo volver (con el pase, sin código, A5)', async () => {
    const irAMesa = vi.fn();
    const m = await rechazadaCon(otraMesa(), irAMesa);
    expect(await screen.findByRole('heading', { name: 'Ya estás en la mesa 7 de La Ceiba' })).toBeInTheDocument();
    // «Seguir en la mesa 7» vuelve con el pase (`/m/mesa`), con el restaurante para pintar su menú: ya no regresa por el historial.
    await m.u.click(screen.getByRole('button', { name: 'Seguir en la mesa 7' }));
    expect(irAMesa).toHaveBeenCalledWith({ nombre: 'La Ceiba', slug: 'la-ceiba' });
  });

  // @ac AC-34.2
  // Con la cuenta cerrada sin pagar el servidor sigue contestando el mismo 409: el teléfono no decide nada distinto, así que
  // esta prueba sólo ve que otro restaurante y otro número se pintan igual. La cobertura real de AC-34.2 es la del backend
  // (`test_con_la_cuenta_cerrada_sin_pagar_sigue_el_aviso`).
  it('otra mesa de otro restaurante se pinta con sus propios datos', async () => {
    await rechazadaCon(otraMesa(12, 'Otra Casa', 'otra-casa'));
    expect(await screen.findByRole('heading', { name: 'Ya estás en la mesa 12 de Otra Casa' })).toBeInTheDocument();
  });

  // @ac AC-34.5
  it('no se presenta como control de seguridad: ningún texto habla de seguridad, protección o bloqueo', async () => {
    await rechazadaCon(otraMesa());
    await screen.findByRole('heading', { name: 'Ya estás en la mesa 7 de La Ceiba' });
    expect(document.body.textContent ?? '').not.toMatch(PROHIBIDO);
  });

  // @ac AC-34.5
  it('tampoco la nota de «Salir de la mesa» en los ajustes habla de seguridad', async () => {
    const m = await montarMesa(`${RUTA}/menu`);
    const hoja = await abrirMiOrden(m.u);
    await m.u.click(within(hoja).getByRole('button', { name: 'Mis ajustes' }));
    const ajustes = await screen.findByRole('dialog', { name: 'Mis ajustes' });
    expect(within(ajustes).getByText(/Sueltas tu lugar/)).toBeInTheDocument();
    expect(ajustes.textContent ?? '').not.toMatch(PROHIBIDO);
  });

  // @ac AC-34.3
  it('cuando el pago queda validado (o la mesa se libera) y se vuelve a escanear, entra normal', async () => {
    const m = await montarMesa(RUTA, { esperarMesa: false, entrada: { errores: {} } });
    m.vista.unmount();
    const bloqueada = await montarMesa(RUTA, { esperarMesa: false, entrada: { errores: { entrar: otraMesa() } } });
    await screen.findByRole('heading', { name: 'Ya estás en la mesa 7 de La Ceiba' });
    bloqueada.vista.unmount();
    // El servidor ya lo suelta: el mismo teléfono escanea otra vez y entra.
    await montarMesa(RUTA, { sims: { entrada: m.entrada, orden: m.orden } });
    expect(await screen.findByRole('heading', { name: 'Estás en la mesa 7' })).toBeInTheDocument();
  });

  // @ac AC-29.5
  it('«Esta mesa está cerrando su cuenta»: manda a hablar con el mesero y deja ver el menú', async () => {
    await rechazadaCon(new ErrorApi(409, 'MESA_CERRANDO_CUENTA', 'Esta mesa está cerrando su cuenta; habla con tu mesero.', detalles, 'req', null));
    expect(await screen.findByRole('heading', { name: 'Esta mesa está cerrando su cuenta' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ver el menú' })).toBeInTheDocument();
  });
});

describe('salir de la mesa', () => {
  async function conAjustes() {
    const m = await montarMesa(`${RUTA}/menu`);
    const hoja = await abrirMiOrden(m.u);
    await m.u.click(within(hoja).getByRole('button', { name: 'Mis ajustes' }));
    const ajustes = await screen.findByRole('dialog', { name: 'Mis ajustes' });
    return { ...m, ajustes };
  }

  // @ac AC-34.4
  it('sin cargos pendientes, «Salir de la mesa» suelta el lugar y lo dice', async () => {
    const { u, ajustes, entrada } = await conAjustes();
    await u.click(within(ajustes).getByRole('button', { name: 'Salir de la mesa' }));
    await u.click(within(ajustes).getByRole('button', { name: 'Sí, salir de la mesa' }));
    expect(await screen.findByRole('heading', { name: 'Saliste de la mesa' })).toBeInTheDocument();
    expect(entrada.llamadas.filter((l) => l.metodo === 'salir')).toHaveLength(1);
    // La línea ya no escucha: nadie sigue preguntando por una mesa que ya no es suya.
    const lecturas = entrada.llamadas.filter((l) => l.metodo === 'estado').length;
    await avanzar(10 * 60_000);
    expect(entrada.llamadas.filter((l) => l.metodo === 'estado')).toHaveLength(lecturas);
  });

  // @ac AC-34.4
  it('con consumo por pagar el servidor dice no: se ve su mensaje con el nombre del restaurante y sigue en la mesa', async () => {
    const { u, ajustes, entrada } = await conAjustes();
    entrada.conCargosPorPagar('Tienes consumo por pagar; habla con La Ceiba.');
    await u.click(within(ajustes).getByRole('button', { name: 'Salir de la mesa' }));
    await u.click(within(ajustes).getByRole('button', { name: 'Sí, salir de la mesa' }));
    expect(await within(ajustes).findByRole('alert')).toHaveTextContent('habla con La Ceiba');
    expect(screen.queryByRole('heading', { name: 'Saliste de la mesa' })).toBeNull();
  });

  // @ac AC-34.4
  it('con platillos por servir el mensaje es el del servidor («platillos por servir»)', async () => {
    const { u, ajustes, entrada } = await conAjustes();
    entrada.conCargosPorPagar('Tienes platillos por servir; habla con La Ceiba.');
    await u.click(within(ajustes).getByRole('button', { name: 'Salir de la mesa' }));
    await u.click(within(ajustes).getByRole('button', { name: 'Sí, salir de la mesa' }));
    expect(await within(ajustes).findByRole('alert')).toHaveTextContent('platillos por servir; habla con La Ceiba');
  });

  it('«Cancelar» tras pedir confirmar no manda nada', async () => {
    const { u, ajustes, entrada } = await conAjustes();
    await u.click(within(ajustes).getByRole('button', { name: 'Salir de la mesa' }));
    await u.click(within(ajustes).getByRole('button', { name: 'Cancelar' }));
    expect(entrada.llamadas.filter((l) => l.metodo === 'salir')).toHaveLength(0);
  });
});
