import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { crearCliente, ErrorApi } from '../../compartido/http';
import { crearServicioCapitanLiberaSimulado, type OpcionesCapitanLiberaSimulado } from '../../mocks/servicioCapitanLiberaSimulado';
import { crearServicioPersonalSimulado, type OpcionesPersonalSimulado } from '../../mocks/servicioPersonalSimulado';
import { esquema, metodosDe, validador } from '../gestion/utilesContrato';
import { crearServicioCapitanLibera, type CapitanLibera, type ServicioCapitanLibera } from './capitanLibera';
import { PantallaPersonalConServicio } from './PantallaPersonal';
import { RESTAURANTE } from './utilesPrueba';

const TITULO = 'El capitán puede liberar mesas con consumo sin cobrar';
const RUTA = '/admin/restaurantes/{rid}/capitan-libera-con-cargos';
const SIN_RED = () => new ErrorApi(0, 'SIN_RED', 'No pudimos conectar con Carta.');
const SIN_CAPITAN = /Hoy no tienes ningún capitán activo/;

const interruptor = () => screen.findByRole('switch', { name: TITULO });
const sinInterruptor = () => expect(screen.queryByRole('switch', { name: TITULO })).not.toBeInTheDocument();

function pintar(servicio: ServicioCapitanLibera, personal: OpcionesPersonalSimulado = {}) {
  const u = userEvent.setup();
  const equipo = crearServicioPersonalSimulado(personal);
  const vista = render(<PantallaPersonalConServicio servicio={equipo.servicio} servicioCapitan={servicio} restaurante={RESTAURANTE} />);
  return { u, equipo, ...vista };
}
function montar(opciones: OpcionesCapitanLiberaSimulado = {}, personal: OpcionesPersonalSimulado = {}) {
  const sim = crearServicioCapitanLiberaSimulado(opciones);
  return { sim, ...pintar(sim.servicio, personal) };
}
/** Un servicio que la prueba contesta a mano, en el orden que quiera. */
function aMano() {
  const pedidas: { metodo: 'leer' | 'guardar'; valor?: boolean; responder: (r: CapitanLibera) => void; fallar: (e: unknown) => void }[] = [];
  const espera = (metodo: 'leer' | 'guardar', valor?: boolean) =>
    new Promise<CapitanLibera>((responder, fallar) => pedidas.push({ metodo, valor, responder, fallar }));
  const servicio: ServicioCapitanLibera = { leer: () => espera('leer'), guardar: (_rid, valor) => espera('guardar', valor) };
  const contestar = (n: number, activo: boolean) => act(async () => pedidas[n]!.responder({ activo }));
  return { servicio, pedidas, contestar };
}
const volverALaPestana = () => act(async () => void document.dispatchEvent(new Event('visibilitychange')));

afterEach(() => vi.restoreAllMocks());

describe('contrato del interruptor (T-4.46)', () => {
  // @ac AC-36.7
  it('la ruta sólo se lee y se guarda, y el cuerpo sólo lleva el valor', async () => {
    expect(metodosDe(RUTA).sort()).toEqual(['get', 'put']);
    expect(Object.keys(esquema('CapitanLiberaConCargosCambio').properties)).toEqual(['activo']);
    const fetchFalso = vi.fn(async (_url: URL | string, _init?: RequestInit) => new Response(JSON.stringify({ activo: true }), { status: 200 }));
    const servicio = crearServicioCapitanLibera(crearCliente({ token: () => 'tok', fetch: fetchFalso as unknown as typeof fetch }));
    await servicio.leer(RESTAURANTE.id);
    await servicio.guardar(RESTAURANTE.id, true);
    const [lectura, escritura] = fetchFalso.mock.calls;
    for (const llamada of [lectura!, escritura!]) {
      expect(new URL(String(llamada[0])).pathname).toBe(`/api/v1${RUTA.replace('{rid}', RESTAURANTE.id)}`);
    }
    expect([lectura![1]!.method, escritura![1]!.method]).toEqual(['GET', 'PUT']);
    const cuerpo: unknown = JSON.parse(String(escritura![1]!.body));
    expect(cuerpo).toEqual({ activo: true });
    expect(validador('CapitanLiberaConCargosCambio')(cuerpo).valido).toBe(true);
  });

  it('el simulador responde lo que dice el contrato', async () => {
    const { servicio } = crearServicioCapitanLiberaSimulado();
    expect(validador('CapitanLiberaConCargos')(await servicio.leer(RESTAURANTE.id)).valido).toBe(true);
    expect(validador('CapitanLiberaConCargos')(await servicio.guardar(RESTAURANTE.id, true)).valido).toBe(true);
  });
});

describe('el interruptor del dueño en Personal', () => {
  // @ac AC-36.8
  it('nace apagado, dice qué pasa al encenderlo, y tocarlo lo guarda', async () => {
    const { sim, u } = montar();
    expect(await interruptor()).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByText(/un capitán puede dejar libre una mesa que todavía debe/)).toHaveTextContent('queda registrado a su nombre');
    expect(screen.queryByText(SIN_CAPITAN)).not.toBeInTheDocument();
    await u.click(await interruptor());
    await waitFor(async () => expect(await interruptor()).toHaveAttribute('aria-checked', 'true'));
    expect(sim.guardado()).toBe(true);
    await u.click(await interruptor());
    await waitFor(async () => expect(await interruptor()).toHaveAttribute('aria-checked', 'false'));
    expect(sim.llamadas.filter((l) => l.metodo === 'guardar').map((l) => l.argumentos)).toEqual([[true], [false]]);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // @ac AC-36.8
  it('a un gerente no le aparece nada: ni el título ni un error', async () => {
    const { sim } = montar({ propietario: false });
    await screen.findByRole('region', { name: 'Capitanes' });
    await waitFor(() => expect(sim.veces('leer')).toBe(1));
    sinInterruptor();
    expect(screen.queryByText('Permiso del capitán')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // @ac AC-36.8
  it.each([
    ['sin ningún capitán', { personal: [] }],
    ['con el único capitán dado de baja', 'baja' as const],
  ])('%s se enseña igual, y se dice', async (_caso, caso) => {
    const { u, equipo } = montar({}, caso === 'baja' ? {} : (caso as OpcionesPersonalSimulado));
    expect(await interruptor()).toBeInTheDocument();
    if (caso === 'baja') {
      expect(screen.queryByText(SIN_CAPITAN)).not.toBeInTheDocument();
      const capitanes = (await equipo.servicio.listar(RESTAURANTE.id)).filter((p) => p.activo && p.rol === 'capitan');
      expect(capitanes.length).toBeGreaterThan(0);
      for (const p of capitanes) {
        await u.click(screen.getByRole('button', { name: `Dar de baja a ${p.nombre}` }));
        await u.click(screen.getAllByRole('button', { name: /^(Sí, )?dar de baja$/i }).at(-1)!);
      }
    }
    expect(await screen.findByText(SIN_CAPITAN)).toBeInTheDocument();
    await u.click(await interruptor());
    await waitFor(async () => expect(await interruptor()).toHaveAttribute('aria-checked', 'true'));
  });
});

describe('la pantalla dice lo que el servidor confirmó', () => {
  // @ac AC-36.8
  it('mientras guarda enseña el valor de antes y no acepta otro toque; al confirmar, el nuevo', async () => {
    const { servicio, pedidas, contestar } = aMano();
    pintar(servicio);
    await waitFor(() => expect(pedidas).toHaveLength(1));
    sinInterruptor(); // todavía no se sabe
    await contestar(0, false);
    fireEvent.click(await interruptor());
    expect(await interruptor()).toHaveAttribute('aria-checked', 'false');
    expect(await interruptor()).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(await interruptor());
    expect(pedidas.filter((p) => p.metodo === 'guardar')).toHaveLength(1);
    await contestar(1, true);
    expect(await interruptor()).toHaveAttribute('aria-checked', 'true');
    expect(await interruptor()).not.toHaveAttribute('aria-busy');
  });

  // @ac AC-36.8
  it('una lectura que salió antes del guardado y vuelve después no pisa lo guardado', async () => {
    const { servicio, pedidas, contestar } = aMano();
    pintar(servicio);
    await waitFor(() => expect(pedidas).toHaveLength(1));
    await contestar(0, false);
    await volverALaPestana(); // lectura 1, lenta
    fireEvent.click(await interruptor()); // guardado 2
    await contestar(2, true);
    await contestar(1, false);
    expect(await interruptor()).toHaveAttribute('aria-checked', 'true');
  });

  // @ac AC-36.8
  it('si la pestaña vuelve mientras guarda, lee al terminar y gana lo último que hay en el servidor', async () => {
    const { servicio, pedidas, contestar } = aMano();
    pintar(servicio);
    await waitFor(() => expect(pedidas).toHaveLength(1));
    await contestar(0, false);
    fireEvent.click(await interruptor());
    await volverALaPestana();
    expect(pedidas).toHaveLength(2); // la lectura espera a que termine el guardado
    await contestar(1, true);
    expect(pedidas.at(-1)!.metodo).toBe('leer');
    await contestar(2, false); // otra pestaña lo apagó después
    expect(await interruptor()).toHaveAttribute('aria-checked', 'false');
  });

  // @ac AC-36.8
  it('si el servidor dice que no, vuelve a su valor y lo dice', async () => {
    const { sim, u } = montar();
    sim.fallarUnaVez('guardar', new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'Demasiados cambios seguidos.', {}, null, 20));
    await u.click(await interruptor());
    expect(await screen.findByRole('alert')).toHaveTextContent('No se guardó el cambio. Demasiados cambios seguidos. Podrás volver a intentarlo en 20 segundos.');
    expect(await interruptor()).toHaveAttribute('aria-checked', 'false');
    expect(await interruptor()).toBeEnabled();
    await u.click(await interruptor());
    await waitFor(async () => expect(await interruptor()).toHaveAttribute('aria-checked', 'true'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // @ac AC-36.8
  it.each([
    ['la red', SIN_RED],
    ['un 502 del borde', () => new ErrorApi(502, 'ERROR_INTERNO', 'Algo salió mal.')],
    ['una respuesta ilegible', () => new ErrorApi(200, 'ERROR_INTERNO', 'Algo salió mal.')],
  ])('si se pierde la respuesta por %s pero sí quedó guardado, lo comprueba y enseña lo guardado', async (_caso, error) => {
    const { sim, u } = montar();
    await interruptor();
    sim.fallarUnaVez('guardar', error(), { aplicado: true });
    await u.click(await interruptor());
    await waitFor(async () => expect(await interruptor()).toHaveAttribute('aria-checked', 'true'));
    expect(sim.veces('leer')).toBe(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // @ac AC-36.8
  it('si se pierde y no quedó, enseña lo que hay sin afirmar que no se guardó', async () => {
    const { sim, u } = montar({ activo: true });
    await interruptor();
    sim.fallarUnaVez('guardar', SIN_RED());
    await u.click(await interruptor());
    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos confirmar el cambio. Por ahora está encendido');
    expect(screen.queryByText(/no se guardó/i)).not.toBeInTheDocument();
    expect(await interruptor()).toHaveAttribute('aria-checked', 'true');
    // El guardado que se creía perdido llegó tarde: al volver a la pestaña se ve, y el aviso ya no aplica.
    sim.cambiarPorFuera(false);
    await volverALaPestana();
    await waitFor(async () => expect(await interruptor()).toHaveAttribute('aria-checked', 'false'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // @ac AC-36.8
  it('sin red ni para comprobarlo no enseña ningún valor, y lo resuelve solo al volver la red', async () => {
    const { sim, u } = montar();
    await interruptor();
    sim.fallarUnaVez('guardar', SIN_RED(), { aplicado: true });
    sim.fallarUnaVez('leer', SIN_RED());
    await u.click(await interruptor());
    expect(await screen.findByRole('alert')).toHaveTextContent('no sabemos si el cambio quedó');
    sinInterruptor();
    expect(screen.getByRole('button', { name: 'Comprobar' })).toBeEnabled();
    await act(async () => void window.dispatchEvent(new Event('online')));
    expect(await interruptor()).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // @ac AC-36.8
  it.each([
    ['a la pestaña', () => document.dispatchEvent(new Event('visibilitychange'))],
    ['a la ventana', () => window.dispatchEvent(new Event('focus'))],
  ])('otra pestaña lo cambió: al volver %s se lee otra vez, sin sondeo', async (_caso, volver) => {
    const { sim } = montar();
    expect(await interruptor()).toHaveAttribute('aria-checked', 'false');
    sim.cambiarPorFuera(true);
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    await act(async () => void volver());
    expect(sim.veces('leer')).toBe(1); // oculta no lee
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    await act(async () => void volver());
    await waitFor(async () => expect(await interruptor()).toHaveAttribute('aria-checked', 'true'));
    expect(sim.veces('leer')).toBe(2);
  });

  // @ac AC-36.8
  it('si al cargar falla lo dice y «Comprobar» lo recupera', async () => {
    const sim = crearServicioCapitanLiberaSimulado({ activo: true });
    sim.fallarUnaVez('leer', SIN_RED());
    const { u } = pintar(sim.servicio);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    sinInterruptor();
    await u.click(screen.getByRole('button', { name: 'Comprobar' }));
    expect(await interruptor()).toHaveAttribute('aria-checked', 'true');
  });

  // @ac AC-36.8
  it('quien deja de ser el dueño con la pantalla abierta deja de verlo', async () => {
    const { sim, u } = montar();
    await interruptor();
    sim.dejarDeSerDueno();
    await u.click(await interruptor());
    await waitFor(sinInterruptor);
    expect(sim.guardado()).toBe(false);
  });

  it('un guardado que termina con la pantalla ya cerrada no pinta nada', async () => {
    const consola = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { servicio, pedidas, contestar } = aMano();
    const { unmount } = pintar(servicio);
    await waitFor(() => expect(pedidas).toHaveLength(1));
    await contestar(0, false);
    fireEvent.click(await interruptor());
    unmount();
    await act(async () => pedidas[1]!.fallar(SIN_RED()));
    expect(pedidas).toHaveLength(2); // ni siquiera sale a comprobarlo
    expect(consola).not.toHaveBeenCalled();
  });
});
