import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { crearCliente, ErrorApi } from '../../compartido/http';
import { crearServicioCapitanLiberaSimulado, type OpcionesCapitanLiberaSimulado } from '../../mocks/servicioCapitanLiberaSimulado';
import { crearServicioPersonalSimulado, type OpcionesPersonalSimulado } from '../../mocks/servicioPersonalSimulado';
import type { ProveedorAcceso } from '../acceso/proveedor';
import AreaOperador from '../Area';
import { PLAZO_MS } from '../gestion/plazo';
import { esquema, metodosDe, validador } from '../gestion/utilesContrato';
import { crearServicioCapitanLibera, type CapitanLibera, type ServicioCapitanLibera } from './capitanLibera';
import { PantallaPersonalConServicio } from './PantallaPersonal';
import { RESTAURANTE } from './utilesPrueba';

const TITULO = 'El capitán puede liberar mesas con consumo sin cobrar';
const RUTA = '/admin/restaurantes/{rid}/capitan-libera-con-cargos';
const SIN_RED = () => new ErrorApi(0, 'SIN_RED', 'No pudimos conectar con Carta.');
const NO_ENCONTRADO = () => new ErrorApi(404, 'RECURSO_NO_ENCONTRADO', 'No encontramos lo que buscas.');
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
  const pedidas: {
    metodo: 'leer' | 'guardar';
    valor?: boolean;
    signal?: AbortSignal;
    responder: (r: CapitanLibera) => void;
    fallar: (e: unknown) => void;
  }[] = [];
  const espera = (metodo: 'leer' | 'guardar', signal?: AbortSignal, valor?: boolean) =>
    new Promise<CapitanLibera>((responder, fallar) => pedidas.push({ metodo, valor, signal, responder, fallar }));
  const servicio: ServicioCapitanLibera = {
    leer: (_rid, signal) => espera('leer', signal),
    guardar: (_rid, valor, signal) => espera('guardar', signal, valor),
  };
  const contestar = (n: number, activo: boolean) => act(async () => pedidas[n]!.responder({ activo }));
  const sinActivo = (n: number) => act(async () => pedidas[n]!.responder({} as CapitanLibera));
  const fallar = (n: number, error: unknown = SIN_RED()) => act(async () => pedidas[n]!.fallar(error));
  return { servicio, pedidas, contestar, sinActivo, fallar };
}
/** La pantalla con el valor de partida ya leído y el interruptor recién tocado: el guardado es la petición 1. */
async function tocado(antes: boolean) {
  const mano = aMano();
  pintar(mano.servicio);
  await act(async () => {});
  await mano.contestar(0, antes);
  fireEvent.click(screen.getByRole('switch', { name: TITULO }));
  expect(mano.pedidas[1]).toMatchObject({ metodo: 'guardar', valor: !antes });
  return mano;
}
const volverALaPestana = () => act(async () => void document.dispatchEvent(new Event('visibilitychange')));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('contrato del interruptor (T-4.46)', () => {
  // @ac AC-36.7
  it('la ruta sólo se lee y se guarda, y el cuerpo sólo lleva el valor', async () => {
    expect(metodosDe(RUTA).sort()).toEqual(['get', 'put']);
    expect(Object.keys(esquema('CapitanLiberaConCargosCambio').properties)).toEqual(['activo']);
    const fetchFalso = vi.fn(async (_url: URL | string, _init?: RequestInit) => new Response(JSON.stringify({ activo: true }), { status: 200 }));
    const servicio = crearServicioCapitanLibera(crearCliente({ token: () => 'tok', fetch: fetchFalso as unknown as typeof fetch }));
    const corte = new AbortController().signal;
    await servicio.leer(RESTAURANTE.id, corte);
    await servicio.guardar(RESTAURANTE.id, true, corte);
    const [lectura, escritura] = fetchFalso.mock.calls;
    for (const llamada of [lectura!, escritura!]) {
      expect(llamada[1]!.signal).toBe(corte); // el plazo del panel corta de verdad la petición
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
    expect(screen.getByText('Encendido, un capitán puede dejar libre una mesa que todavía debe. Un mesero no puede.')).toBeInTheDocument();
    // Y dónde se ve después (AC-29.18, T-4.54).
    expect(screen.getByText('Arriba de tu Menú ves las que se liberaron sin cobrar en los últimos 30 días, y quién lo hizo.')).toBeInTheDocument();
    expect(screen.queryByText(/registrad/)).not.toBeInTheDocument();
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
  it('está en la pantalla de verdad: `/admin/personal` lo pide y lo enseña', async () => {
    const sesion = {
      suscribir: (cambio) => {
        cambio({ correo: 'lupe@ejemplo.mx', nombre: 'Lupe' }, 'tok');
        return () => {};
      },
      renovar: async () => 'tok',
      salir: async () => {},
      esEnlace: async () => false,
      entrarConGoogle: async () => {},
      enviarEnlace: async () => {},
      completarEnlace: async () => {},
      entrarOtraVezConGoogle: async () => 't',
      completarEnlaceOtraVez: async () => 't',
    } satisfies ProveedorAcceso;
    const pedidas: string[] = [];
    vi.stubGlobal('fetch', async (url: URL, init: RequestInit = {}) => {
      const metodo = init.method ?? 'GET';
      pedidas.push(`${metodo} ${url.pathname}`);
      const deAqui = url.pathname === `/api/v1${RUTA.replace('{rid}', RESTAURANTE.id)}`;
      const cuerpo = deAqui
        ? { activo: metodo === 'PUT' ? (JSON.parse(String(init.body)) as { activo: boolean }).activo : false }
        : url.pathname.endsWith('/admin/restaurantes')
          ? [RESTAURANTE]
          : url.pathname.endsWith('/aparatos')
            ? { aparatos: [] }
            : [];
      return new Response(JSON.stringify(cuerpo), { status: 200 });
    });
    render(
      <MemoryRouter initialEntries={['/admin/personal']}>
        <Routes>
          <Route path="/admin/*" element={<AreaOperador fabrica={async () => sesion} />} />
        </Routes>
      </MemoryRouter>,
    );
    const control = await screen.findByRole('switch', { name: TITULO }, { timeout: 5000 });
    expect(control).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(control);
    await waitFor(async () => expect(await interruptor()).toHaveAttribute('aria-checked', 'true'));
    expect(pedidas.filter((p) => p.endsWith('/capitan-libera-con-cargos')).map((p) => p.split(' ')[0])).toEqual(['GET', 'PUT']);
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
    ['un 500 después de guardar', () => new ErrorApi(500, 'ERROR_INTERNO', 'Algo salió mal.')],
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
  it('el rechazo sigue a la vista aunque se vuelva a leer el mismo valor, y se va cuando cambia', async () => {
    const { sim, u } = montar();
    sim.fallarUnaVez('guardar', new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'Demasiados cambios seguidos.'));
    await u.click(await interruptor());
    expect(await screen.findByRole('alert')).toHaveTextContent('No se guardó el cambio.');
    await volverALaPestana();
    await waitFor(() => expect(sim.veces('leer')).toBe(2));
    expect(screen.getByRole('alert')).toHaveTextContent('No se guardó el cambio.');
    sim.cambiarPorFuera(true);
    await volverALaPestana();
    await waitFor(async () => expect(await interruptor()).toHaveAttribute('aria-checked', 'true'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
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

  it('cerrar la pantalla corta la lectura que iba en camino', async () => {
    const { servicio, pedidas } = aMano();
    const { unmount } = pintar(servicio);
    await waitFor(() => expect(pedidas).toHaveLength(1));
    expect(pedidas[0]!.signal?.aborted).toBe(false);
    unmount();
    expect(pedidas[0]!.signal?.aborted).toBe(true);
  });
});

describe('un 404 al guardar no borra la sección en silencio', () => {
  // @ac AC-36.8
  it('si la lectura responde, enseña lo que hay y dice que no se guardó', async () => {
    const { sim, u } = montar();
    await interruptor();
    sim.fallarUnaVez('guardar', NO_ENCONTRADO());
    await u.click(await interruptor());
    expect(await screen.findByRole('alert')).toHaveTextContent(/^No se guardó el cambio\.$/);
    expect(await interruptor()).toHaveAttribute('aria-checked', 'false');
    expect(await interruptor()).toBeEnabled();
    expect(sim.veces('leer')).toBe(2);
  });

  // @ac AC-36.8
  it('si ya no es el dueño, deja dicho que no se guardó, también al volver a la pestaña', async () => {
    const { sim, u } = montar();
    await interruptor();
    sim.dejarDeSerDueno();
    await u.click(await interruptor());
    const dicho = 'No se guardó el cambio. Este permiso ya no está disponible para tu cuenta.';
    expect(await screen.findByRole('alert')).toHaveTextContent(dicho);
    sinInterruptor();
    expect(sim.guardado()).toBe(false);
    await volverALaPestana();
    await waitFor(() => expect(sim.veces('leer')).toBe(3));
    expect(screen.getByRole('alert')).toHaveTextContent(dicho);
  });

  // @ac AC-36.8
  it('si la lectura no contesta, dice que no se guardó y lo aclara la siguiente', async () => {
    const { sim, u } = montar({ activo: true });
    await interruptor();
    sim.fallarUnaVez('guardar', NO_ENCONTRADO());
    sim.fallarUnaVez('leer', SIN_RED());
    await u.click(await interruptor());
    expect(await screen.findByRole('alert')).toHaveTextContent('No se guardó el cambio. No pudimos comprobar cómo está ahora.');
    sinInterruptor();
    await u.click(screen.getByRole('button', { name: 'Comprobar' }));
    expect(await interruptor()).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent(/^No se guardó el cambio\.$/);
  });

  // @ac AC-36.8
  it('sin nada por guardar, un 404 al volver sí la esconde', async () => {
    const { sim } = montar();
    await interruptor();
    sim.dejarDeSerDueno();
    await volverALaPestana();
    await waitFor(sinInterruptor);
    expect(screen.queryByText('Permiso del capitán')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('una petición que nunca contesta', () => {
  beforeEach(() => void vi.useFakeTimers());
  const pasan = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const aviso = () => screen.getByRole('alert');
  const elInterruptor = () => screen.getByRole('switch', { name: TITULO });

  // @ac AC-36.8
  it('el guardado se corta a los 15 s, lo dice y comprueba qué quedó', async () => {
    const { pedidas, contestar } = await tocado(false);
    expect(PLAZO_MS).toBe(15_000);
    await pasan(PLAZO_MS - 1);
    expect(elInterruptor()).toHaveAttribute('aria-busy', 'true');
    expect(pedidas).toHaveLength(2);
    await pasan(1);
    expect(pedidas[1]!.signal?.aborted).toBe(true);
    expect(aviso()).toHaveTextContent('no sabemos si el cambio quedó');
    expect(pedidas[2]).toMatchObject({ metodo: 'leer' });
    await contestar(1, true); // la respuesta que ya no se esperaba no pinta nada
    expect(aviso()).toHaveTextContent('no sabemos si el cambio quedó');
    await contestar(2, false);
    expect(aviso()).toHaveTextContent('No pudimos confirmar el cambio. Por ahora está apagado');
    expect(elInterruptor()).toHaveAttribute('aria-checked', 'false');
    expect(elInterruptor()).toBeEnabled();
  });

  // @ac AC-36.8
  it('si la comprobación tampoco contesta, no se queda bloqueado: deja «Comprobar»', async () => {
    const { pedidas, contestar } = await tocado(false);
    await pasan(PLAZO_MS);
    expect(screen.getByRole('button', { name: 'Comprobar' })).toBeDisabled();
    await pasan(PLAZO_MS);
    expect(aviso()).toHaveTextContent('no sabemos si el cambio quedó');
    expect(screen.getByRole('button', { name: 'Comprobar' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Comprobar' }));
    expect(pedidas).toHaveLength(4);
    await contestar(3, true);
    expect(elInterruptor()).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // @ac AC-36.8
  it('la primera lectura tampoco espera para siempre', async () => {
    const { servicio } = aMano();
    pintar(servicio);
    await act(async () => {}); // la sección se monta cuando ya está la lista del equipo
    await pasan(PLAZO_MS - 1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await pasan(1);
    expect(aviso()).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Comprobar' })).toBeEnabled();
  });

  // @ac AC-36.8
  it('contestada a tiempo, el plazo ya no cuenta', async () => {
    const { pedidas, contestar } = await tocado(false);
    await contestar(1, true);
    expect(vi.getTimerCount()).toBe(0);
    await pasan(PLAZO_MS * 2);
    expect(elInterruptor()).toHaveAttribute('aria-checked', 'true');
    expect(pedidas).toHaveLength(2);
  });
});

describe('«no sabemos si el cambio quedó» se queda hasta que una lectura contesta', () => {
  /** Se perdió la respuesta del guardado, la pestaña volvió mientras tanto y ninguna lectura contestó. */
  async function sinSaber(antes: boolean) {
    const mano = await tocado(antes);
    await volverALaPestana();
    await mano.fallar(1);
    await mano.fallar(2); // la que comprueba
    expect(mano.pedidas).toHaveLength(4); // la que pidió la pestaña
    await mano.fallar(3);
    expect(screen.getByRole('alert')).toHaveTextContent('no sabemos si el cambio quedó');
    sinInterruptor();
    return mano;
  }

  // @ac AC-36.8
  it('si trae el valor de antes, lo dice como siempre', async () => {
    const { pedidas, contestar, fallar } = await sinSaber(true);
    await act(async () => void window.dispatchEvent(new Event('focus')));
    await fallar(4);
    expect(screen.getByRole('alert')).toHaveTextContent('no sabemos si el cambio quedó');
    await act(async () => void window.dispatchEvent(new Event('online')));
    expect(pedidas).toHaveLength(6);
    await contestar(5, true);
    expect(screen.getByRole('alert')).toHaveTextContent('No pudimos confirmar el cambio. Por ahora está encendido');
    expect(await interruptor()).toHaveAttribute('aria-checked', 'true');
  });

  // @ac AC-36.8
  it('si trae lo que se quería guardar, ya no hay nada que decir', async () => {
    const { contestar } = await sinSaber(true);
    await volverALaPestana();
    await contestar(4, false);
    expect(await interruptor()).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    // Y no revive: si más tarde otra pestaña lo cambia, eso ya no es de aquel guardado.
    await volverALaPestana();
    await contestar(5, true);
    expect(await interruptor()).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // @ac AC-36.8
  it('si contesta que ya no es el dueño, no se esconde sin decirlo', async () => {
    const { fallar } = await sinSaber(false);
    await volverALaPestana();
    await fallar(4, NO_ENCONTRADO());
    expect(screen.getByRole('alert')).toHaveTextContent('no sabemos si el cambio quedó. Este permiso ya no está disponible para tu cuenta.');
  });
});

describe('una respuesta sin `activo` no se da por buena', () => {
  // @ac AC-36.8
  it('al leer: no inventa un valor y deja comprobarlo', async () => {
    const { servicio, contestar, sinActivo } = aMano();
    pintar(servicio);
    await act(async () => {});
    await sinActivo(0);
    expect(screen.getByRole('alert')).toHaveTextContent('No pudimos cargar este permiso.');
    sinInterruptor();
    fireEvent.click(screen.getByRole('button', { name: 'Comprobar' }));
    await contestar(1, true);
    expect(await interruptor()).toHaveAttribute('aria-checked', 'true');
  });

  // @ac AC-36.8
  it('al guardar: comprueba qué quedó antes de enseñarlo', async () => {
    const { pedidas, contestar, sinActivo } = await tocado(false);
    await sinActivo(1);
    expect(pedidas[2]).toMatchObject({ metodo: 'leer' });
    expect(await interruptor()).toHaveAttribute('aria-checked', 'false');
    await contestar(2, true);
    expect(await interruptor()).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
