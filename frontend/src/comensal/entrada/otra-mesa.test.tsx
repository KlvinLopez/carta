import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { avanzar, montarMesa } from '../orden/utilesPrueba';
import type { DetallesRechazo } from './errores';
import { PantallaOtraMesa } from './PantallaOtraMesa';

/** AC-34.1 (T-4.16): «ya estás en la mesa 7» con «Seguir», «Cambiarme a esta mesa» o «Llamar a mi mesero». */
const RUTA_OCHO = '/m/codigo-de-la-mesa-ocho-aaaa';
const LA_CEIBA = { nombre: 'La Ceiba', slug: 'la-ceiba' };

const otraMesa = (extra: Record<string, unknown> = {}) =>
  new ErrorApi(409, 'YA_EN_OTRA_MESA', 'Ya estás en la mesa 7 de La Ceiba.', { mesa_numero: 7, restaurante: { nombre: 'La Ceiba', slug: 'la-ceiba' }, puede_cambiarse: true, ...extra }, 'req', null);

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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const clavesDe = (orden: { llamadas: { metodo: string; argumentos: unknown[] }[] }) => orden.llamadas.filter((l) => l.metodo === 'llamarMesero').map((l) => l.argumentos[0]);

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
  it('«Seguir en la mesa 7» vuelve con el pase, sin depender del historial ni de ningún código (A5)', async () => {
    vi.spyOn(window.history, 'length', 'get').mockReturnValue(1);
    const { u, irAMesa } = await desdeOtraMesa(otraMesa());
    await u.click(screen.getByRole('button', { name: 'Seguir en la mesa 7' }));
    expect(irAMesa).toHaveBeenCalledWith(LA_CEIBA);
  });

  // @ac AC-34.1
  it('aunque un servidor viejo mande el código de la otra mesa, no se usa para navegar ni se guarda', async () => {
    vi.spyOn(window.history, 'length', 'get').mockReturnValue(1);
    const viejo = 'codigo-de-la-mesa-siete-bbbbbb';
    const { u, irAMesa } = await desdeOtraMesa(otraMesa({ codigo_mesa: viejo }));
    await u.click(screen.getByRole('button', { name: 'Seguir en la mesa 7' }));
    expect(irAMesa).toHaveBeenCalledWith(LA_CEIBA);
    expect(JSON.stringify(irAMesa.mock.calls)).not.toContain(viejo);
    expect(JSON.stringify({ ...window.localStorage }) + JSON.stringify({ ...window.sessionStorage })).not.toContain(viejo);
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
  // @ac AC-12.3
  it('el enfriamiento de la llamada (429 LLAMADA_RECIENTE) se dice sin tratarlo como fallo, con la cuenta atrás en minutos y segundos', async () => {
    const { u, orden } = await desdeOtraMesa(otraMesa({ puede_cambiarse: false }));
    orden.fallarUnaVez('llamarMesero', errorSimulado(429, 'LLAMADA_RECIENTE', 'Ya llamaste.', 155));
    await u.click(screen.getByRole('button', { name: 'Llamar a mi mesero' }));
    const aviso = await screen.findByRole('alert');
    expect(aviso).toHaveTextContent('Ya avisamos a tu mesero hace un momento; podrás volver a llamar en 2:35');
    const cifra = () => aviso.querySelector('[aria-hidden="true"]')!.textContent;
    const paraElLector = () => aviso.textContent!.replace(cifra()!, '');
    const anunciado = 'Ya avisamos a tu mesero hace un momento; podrás volver a llamar en 3 minutos.';
    expect(paraElLector()).toBe(anunciado);
    await avanzar(36_000);
    expect(cifra()).toMatch(/^1:5[89]$/);
    expect(paraElLector()).toBe(anunciado); // lo que se anuncia no cambia cada segundo
    // Con la pestaña oculta no corre ningún temporizador: al volver sale la cifra que toca.
    vi.setSystemTime(Date.now() + 60_000);
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    expect(cifra()).toMatch(/^0:5[89]$/);
    await avanzar(60_000);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/va para allá/)).toBeNull(); // el aviso vencido no se convierte en uno nuevo
    expect(screen.getByRole('button', { name: 'Volver a llamar' })).toBeEnabled();
  });

  // @ac AC-12.3
  it('si el 429 de la llamada no dice cuánto falta, se avisa sin cifra', async () => {
    const { u, orden } = await desdeOtraMesa(otraMesa({ puede_cambiarse: false }));
    orden.fallarUnaVez('llamarMesero', new ErrorApi(429, 'LLAMADA_RECIENTE', 'Ya llamaste.'));
    await u.click(screen.getByRole('button', { name: 'Llamar a mi mesero' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Ya avisamos a tu mesero hace un momento.');
  });

  // @ac AC-12.3
  it('el límite general (DEMASIADAS_PETICIONES) es otro mensaje, sin cuenta atrás', async () => {
    const { u, orden } = await desdeOtraMesa(otraMesa({ puede_cambiarse: false }));
    orden.fallarUnaVez('llamarMesero', errorSimulado(429, 'DEMASIADAS_PETICIONES', 'Vamos rápido.', 30));
    await u.click(screen.getByRole('button', { name: 'Llamar a mi mesero' }));
    const aviso = await screen.findByRole('alert');
    expect(aviso).toHaveTextContent('No pudimos avisar');
    expect(aviso.textContent).not.toMatch(/Ya avisamos|\d:\d\d/);
  });

  // @ac AC-12.3
  it.each([
    ['a los 150 s es el mismo intento, con la misma clave', 150_000, true],
    ['10 minutos después es otra llamada, con clave nueva', 600_000, false],
    ['con el reloj atrasado es otra llamada, con clave nueva', -60_000, false],
  ])('«Llamar a mi mesero» sin respuesta y otro toque: %s', async (_caso, despues, mismaClave) => {
    const { u, orden } = await desdeOtraMesa(otraMesa({ puede_cambiarse: false }));
    orden.fallarUnaVez('llamarMesero', errorSimulado(0, 'SIN_RED', 'Sin red.'));
    await u.click(screen.getByRole('button', { name: 'Llamar a mi mesero' }));
    await screen.findByRole('alert');
    vi.setSystemTime(Date.now() + despues);
    await u.click(screen.getByRole('button', { name: 'Llamar a mi mesero' }));
    await screen.findByText(/va para allá/);
    const [primera, segunda] = clavesDe(orden);
    expect(segunda === primera).toBe(mismaClave);
  });

  // @ac AC-12.3
  it('si «Volver a llamar» recibe el 429, se quita «va para allá» y no vuelve al vencer la cuenta', async () => {
    const { u, orden } = await desdeOtraMesa(otraMesa({ puede_cambiarse: false }));
    await u.click(screen.getByRole('button', { name: 'Llamar a mi mesero' }));
    await screen.findByText(/va para allá/);
    orden.fallarUnaVez('llamarMesero', errorSimulado(429, 'LLAMADA_RECIENTE', 'Ya llamaste.', 90));
    await u.click(screen.getByRole('button', { name: 'Volver a llamar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('podrás volver a llamar en 1:30');
    expect(screen.queryByText(/va para allá/)).toBeNull();
    await avanzar(95_000);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/va para allá/)).toBeNull();
  });

  // @ac AC-12.3
  it('con la cuenta a la vista, una llamada que sale bien deja sólo «va para allá»', async () => {
    const { u, orden } = await desdeOtraMesa(otraMesa({ puede_cambiarse: false }));
    orden.fallarUnaVez('llamarMesero', errorSimulado(429, 'LLAMADA_RECIENTE', 'Ya llamaste.', 90));
    await u.click(screen.getByRole('button', { name: 'Llamar a mi mesero' }));
    await screen.findByRole('alert');
    await u.click(screen.getByRole('button', { name: 'Volver a llamar' }));
    expect(await screen.findByText(/va para allá/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // @ac AC-12.3
  it('si el reloj del teléfono se atrasa una hora, el aviso con la cuenta imposible se quita', async () => {
    const { u, orden } = await desdeOtraMesa(otraMesa({ puede_cambiarse: false }));
    orden.fallarUnaVez('llamarMesero', errorSimulado(429, 'LLAMADA_RECIENTE', 'Ya llamaste.', 90));
    await u.click(screen.getByRole('button', { name: 'Llamar a mi mesero' }));
    await screen.findByRole('alert');
    vi.setSystemTime(Date.now() - 3_600_000);
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  // @ac AC-34.1
  it('el texto de «Cambiarme» dice, antes del toque, que lo no enviado a la cocina se pierde', async () => {
    await desdeOtraMesa(otraMesa());
    expect(screen.getByText(/Lo que no hayas enviado a la cocina en la mesa 7 se pierde/)).toBeInTheDocument();
  });

  // @ac AC-34.1
  it('aunque el dueño regenere el QR de la mesa y no haya historial, «Seguir» siempre está (A5)', async () => {
    vi.spyOn(window.history, 'length', 'get').mockReturnValue(1);
    await desdeOtraMesa(otraMesa());
    expect(screen.getByRole('button', { name: 'Seguir en la mesa 7' })).toBeEnabled();
    expect(screen.queryByText(/Escanea el QR de tu mesa para volver/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Cambiarme a esta mesa' })).toBeInTheDocument();
  });

  // @ac AC-34.1
  it('si el servidor dice que no puede cambiarse ni llamar (puede_cambiarse y puede_llamar falsos), queda sólo «Seguir en la mesa 7»', async () => {
    await desdeOtraMesa(otraMesa({ puede_cambiarse: false, puede_llamar: false }));
    expect(screen.getByRole('button', { name: 'Seguir en la mesa 7' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cambiarme a esta mesa' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Llamar a mi mesero|Volver a llamar/ })).toBeNull();
  });

  // @ac AC-34.1
  it('mientras «salir» está en vuelo «Seguir» no lleva a la mesa 7, y dos toques en «Cambiarme» salen una sola vez', async () => {
    const { u, entrada, irAMesa } = await desdeOtraMesa(otraMesa());
    const soltar = entrada.retener('salir');
    const cambiarse = screen.getByRole('button', { name: 'Cambiarme a esta mesa' });
    // Dentro de un solo `act` React no pinta entre los dos toques: el segundo llega con «cambiando» todavía en falso.
    act(() => {
      cambiarse.click();
      cambiarse.click();
    });
    await u.click(screen.getByRole('button', { name: 'Seguir en la mesa 7' }));
    expect(irAMesa).not.toHaveBeenCalled();
    soltar();
    expect(await screen.findByRole('button', { name: /^Mi orden/ })).toBeInTheDocument();
    expect(entrada.llamadas.filter((l) => l.metodo === 'salir')).toHaveLength(1);
  });

  // @ac AC-34.1
  it('si «salir» da 410 la mesa 7 ya no es suya: igual entra a la 8', async () => {
    const { u, entrada } = await desdeOtraMesa(otraMesa());
    entrada.fallarUnaVez('salir', errorSimulado(410, 'SESION_CERRADA', 'La mesa se cerró.'));
    await u.click(screen.getByRole('button', { name: 'Cambiarme a esta mesa' }));
    expect(await screen.findByRole('button', { name: /^Mi orden/ })).toBeInTheDocument();
    expect(entrada.llamadas.filter((l) => l.metodo === 'entrar')).toHaveLength(2);
  });

  // @ac AC-34.1
  it('si «salir» falla sin red no entra: queda el aviso de conexión y los botones siguen', async () => {
    const { u, entrada } = await desdeOtraMesa(otraMesa());
    entrada.fallarUnaVez('salir', errorSimulado(0, 'SIN_RED', 'Sin red.'));
    await u.click(screen.getByRole('button', { name: 'Cambiarme a esta mesa' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Sin conexión/);
    expect(entrada.llamadas.filter((l) => l.metodo === 'entrar')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Cambiarme a esta mesa' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Seguir en la mesa 7' })).toBeEnabled();
  });

  // @ac AC-34.1
  it('«Llamar a mi mesero» con 410 (o 401, 403) vuelve a correr la entrada de la mesa nueva', async () => {
    const { u, entrada, orden } = await desdeOtraMesa(otraMesa({ puede_cambiarse: false }));
    orden.fallarUnaVez('llamarMesero', errorSimulado(410, 'SESION_CERRADA', 'La mesa se cerró.'));
    await u.click(screen.getByRole('button', { name: 'Llamar a mi mesero' }));
    expect(await screen.findByRole('button', { name: /^Mi orden/ })).toBeInTheDocument();
    expect(entrada.llamadas.filter((l) => l.metodo === 'entrar')).toHaveLength(2);
  });

  // @ac AC-34.1
  it('la clave de «Llamar» es un UUID por intento: se conserva tras sin red, 5xx y 408, y cambia tras un aviso o un 4xx definitivo', async () => {
    const { u, orden } = await desdeOtraMesa(otraMesa({ puede_cambiarse: false }));
    const llamar = () => u.click(screen.getByRole('button', { name: /Llamar a mi mesero|Volver a llamar/ }));
    orden.fallarUnaVez('llamarMesero', errorSimulado(0, 'SIN_RED', 'Sin red.'));
    await llamar();
    await screen.findByRole('alert');
    orden.fallarUnaVez('llamarMesero', errorSimulado(503, 'NO_DISPONIBLE', 'Intenta luego.'));
    await llamar();
    await waitFor(() => expect(clavesDe(orden)).toHaveLength(2));
    orden.fallarUnaVez('llamarMesero', errorSimulado(408, 'TIEMPO', 'Tardó.'));
    await llamar();
    await waitFor(() => expect(clavesDe(orden)).toHaveLength(3));
    await llamar(); // éste sí avisa
    await screen.findByText(/Avisamos al personal de la mesa 7/);
    expect(clavesDe(orden)).toHaveLength(4);
    const [k1, k2, k3, k4] = clavesDe(orden) as string[];
    expect(k1).toMatch(UUID);
    expect(new Set([k1, k2, k3]).size).toBe(1); // mismo intento hasta que algo responde
    // Tras el aviso correcto el siguiente intento lleva otra clave.
    orden.fallarUnaVez('llamarMesero', errorSimulado(422, 'PAYLOAD_INVALIDO', 'Dato inválido.'));
    await llamar();
    await waitFor(() => expect(clavesDe(orden)).toHaveLength(5));
    const k5 = clavesDe(orden)[4] as string;
    expect(k5).toMatch(UUID);
    expect(k5).not.toBe(k4);
    // Tras un 4xx definitivo, otra más.
    await llamar();
    await waitFor(() => expect(clavesDe(orden)).toHaveLength(6));
    expect(clavesDe(orden)[5]).not.toBe(k5);
  });

  // @ac AC-34.1
  it('si «entrar» en la 8 vuelve a dar YA_EN_OTRA_MESA con otros detalles, «Seguir» queda habilitado y vuelve a esa mesa', async () => {
    const { u, entrada, irAMesa } = await desdeOtraMesa(otraMesa());
    entrada.fallarUnaVez('entrar', otraMesa({ mesa_numero: 9, puede_cambiarse: false, puede_llamar: false }));
    await u.click(screen.getByRole('button', { name: 'Cambiarme a esta mesa' }));
    await screen.findByRole('heading', { name: 'Ya estás en la mesa 9 de La Ceiba' });
    const seguir = screen.getByRole('button', { name: 'Seguir en la mesa 9' });
    expect(seguir).toBeEnabled();
    await u.click(seguir);
    expect(irAMesa).toHaveBeenCalledWith(LA_CEIBA);
  });

  // @ac AC-34.1
  it('si la pantalla se reutiliza con otros detalles tras un cambio «ok», sus guardas quedan sueltas (nivel componente)', async () => {
    const irAMesa = vi.fn();
    const detalles = (extra: Partial<DetallesRechazo>): DetallesRechazo => ({
      restauranteNombre: 'La Ceiba', restauranteSlug: 'la-ceiba', mesaNumero: 7,
      puedeCambiarse: true, puedeLlamar: true, ...extra,
    });
    const onCambiarse = vi.fn(async () => ({ ok: true as const }));
    const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { rerender } = render(<PantallaOtraMesa restaurante="La Ceiba" detalles={detalles({})} onCambiarse={onCambiarse} onSeguir={irAMesa} />);
    await u.click(screen.getByRole('button', { name: 'Cambiarme a esta mesa' }));
    // La entrada en la 8 dio otro rechazo y React reutiliza el mismo componente con otros detalles.
    rerender(<PantallaOtraMesa restaurante="La Ceiba" detalles={detalles({ mesaNumero: 9, puedeCambiarse: false, puedeLlamar: false })} onCambiarse={onCambiarse} onSeguir={irAMesa} />);
    const seguir = screen.getByRole('button', { name: 'Seguir en la mesa 9' });
    expect(seguir).toBeEnabled();
    await u.click(seguir);
    expect(irAMesa).toHaveBeenCalledTimes(1);
  });
});
