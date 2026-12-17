import { screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { montarMesa } from '../orden/utilesPrueba';

/** AC-34.1 (T-4.16): «ya estás en la mesa 7» con «Seguir», «Cambiarme a esta mesa» o «Llamar a mi mesero». */
const RUTA_OCHO = '/m/codigo-de-la-mesa-ocho-aaaa';
const CODIGO_SIETE = 'codigo-de-la-mesa-siete-bbbbbb';

const otraMesa = (extra: Record<string, unknown> = {}) =>
  new ErrorApi(409, 'YA_EN_OTRA_MESA', 'Ya estás en la mesa 7 de La Ceiba.', { mesa_numero: 7, restaurante: { nombre: 'La Ceiba', slug: 'la-ceiba' }, puede_cambiarse: true, codigo_mesa: CODIGO_SIETE, ...extra }, 'req', null);

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => vi.useRealTimers());

async function desdeOtraMesa(error: ErrorApi, irAMesa = vi.fn()) {
  // El primer `entrar` (a la mesa 8) da el 409; los siguientes entran con normalidad.
  const m = await montarMesa(RUTA_OCHO, {
    esperarMesa: false,
    irAMesa,
    entrada: { salirEsDeOtraMesa: true },
    preparar: ({ entrada }) => entrada.fallarUnaVez('entrar', error),
  });
  await screen.findByRole('heading', { name: 'Ya estás en la mesa 7 de La Ceiba' });
  return { ...m, irAMesa };
}

describe('ya estás en otra mesa (AC-34.1, T-4.16)', () => {
  // @ac AC-34.1
  it('con puede_cambiarse: «Seguir en la mesa 7» y «Cambiarme a esta mesa», sin «Llamar a mi mesero»', async () => {
    await desdeOtraMesa(otraMesa());
    expect(screen.getByRole('button', { name: 'Seguir en la mesa 7' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cambiarme a esta mesa' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Llamar a mi mesero' })).toBeNull();
  });

  // @ac AC-34.1
  it('sin puede_cambiarse: «Seguir en la mesa 7» y «Llamar a mi mesero», sin «Cambiarme»', async () => {
    await desdeOtraMesa(otraMesa({ puede_cambiarse: false }));
    expect(screen.getByRole('button', { name: 'Seguir en la mesa 7' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Llamar a mi mesero' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cambiarme a esta mesa' })).toBeNull();
  });

  // @ac AC-34.1
  it('un servidor que no dice puede_cambiarse se trata como «no»: llama al mesero', async () => {
    await desdeOtraMesa(otraMesa({ puede_cambiarse: undefined }));
    expect(screen.getByRole('button', { name: 'Llamar a mi mesero' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cambiarme a esta mesa' })).toBeNull();
  });

  // @ac AC-34.1
  it('«Seguir en la mesa 7» va a la mesa 7 con su código, sin depender del historial, y no lo guarda en el teléfono', async () => {
    vi.spyOn(window.history, 'length', 'get').mockReturnValue(1);
    const { u, irAMesa } = await desdeOtraMesa(otraMesa());
    await u.click(screen.getByRole('button', { name: 'Seguir en la mesa 7' }));
    expect(irAMesa).toHaveBeenCalledWith(CODIGO_SIETE);
    const guardado = JSON.stringify({ ...window.localStorage }) + JSON.stringify({ ...window.sessionStorage });
    expect(guardado).not.toContain(CODIGO_SIETE);
  });

  // @ac AC-34.1
  it('un código con forma rara no se usa para navegar', async () => {
    vi.spyOn(window.history, 'length', 'get').mockReturnValue(1);
    await desdeOtraMesa(otraMesa({ codigo_mesa: '../../admin' }));
    expect(screen.queryByRole('button', { name: /^Seguir en/ })).toBeNull();
  });

  // @ac AC-34.1
  it('«Cambiarme a esta mesa» sale de la 7 y entra a la 8', async () => {
    const { u, entrada } = await desdeOtraMesa(otraMesa());
    await u.click(screen.getByRole('button', { name: 'Cambiarme a esta mesa' }));
    expect(await screen.findByRole('button', { name: /^Mi orden/ })).toBeInTheDocument(); // ya está sentado en la 8
    const metodos = entrada.llamadas.map((l) => l.metodo);
    expect(metodos.indexOf('salir')).toBeGreaterThan(metodos.indexOf('entrar'));
    expect(metodos.filter((x) => x === 'entrar')).toHaveLength(2);
    expect(metodos.lastIndexOf('entrar')).toBeGreaterThan(metodos.indexOf('salir'));
    expect(screen.queryByRole('heading', { name: 'Ya estás en la mesa 7 de La Ceiba' })).toBeNull();
  });

  // @ac AC-34.1
  it('si «salir» responde CARGOS_SIN_PAGAR entre medias, pinta la variante con deuda y no entra a la 8', async () => {
    const { u, entrada } = await desdeOtraMesa(otraMesa(), vi.fn());
    entrada.conCargosPorPagar('Tienes platillos por servir; habla con La Ceiba.');
    await u.click(screen.getByRole('button', { name: 'Cambiarme a esta mesa' }));
    expect(await screen.findByRole('button', { name: 'Llamar a mi mesero' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cambiarme a esta mesa' })).toBeNull();
    expect(entrada.llamadas.filter((l) => l.metodo === 'entrar')).toHaveLength(1);
  });

  // @ac AC-34.1
  it('si «entrar» en la 8 falla, se muestra el error de la 8 con su pantalla de siempre', async () => {
    const { u, entrada } = await desdeOtraMesa(otraMesa());
    entrada.fallarUnaVez('entrar', errorSimulado(409, 'SESION_LLENA', 'La mesa está llena.'));
    await u.click(screen.getByRole('button', { name: 'Cambiarme a esta mesa' }));
    expect(await screen.findByRole('heading', { name: 'Esta mesa ya está completa' })).toBeInTheDocument();
  });

  // @ac AC-34.1
  it('«Llamar a mi mesero» avisa con una clave por intento y reutiliza la clave tras un fallo de red', async () => {
    const { u, orden } = await desdeOtraMesa(otraMesa({ puede_cambiarse: false }));
    orden.fallarUnaVez('llamarMesero', errorSimulado(0, 'SIN_RED', 'Sin red.'));
    await u.click(screen.getByRole('button', { name: 'Llamar a mi mesero' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/No pudimos avisar/);
    await u.click(screen.getByRole('button', { name: 'Llamar a mi mesero' }));
    expect(await screen.findByText(/Avisamos al personal de la mesa 7/)).toBeInTheDocument();
    const llamadas = orden.llamadas.filter((l) => l.metodo === 'llamarMesero');
    expect(llamadas).toHaveLength(2);
    expect(llamadas[0]!.argumentos[0]).toBe(llamadas[1]!.argumentos[0]);
  });

  // @ac AC-34.1
  it('el enfriamiento de la llamada (429 LLAMADA_RECIENTE) se dice sin tratarlo como fallo', async () => {
    const { u, orden } = await desdeOtraMesa(otraMesa({ puede_cambiarse: false }));
    orden.fallarUnaVez('llamarMesero', errorSimulado(429, 'LLAMADA_RECIENTE', 'Ya llamaste.', 42));
    await u.click(screen.getByRole('button', { name: 'Llamar a mi mesero' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Ya avisamos a tu mesero hace un momento; podrás volver a llamar en 42 s/);
  });
});
