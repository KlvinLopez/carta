/**
 * T-4.60 · lo que los avisos ponen en el panel entero: el cartel de «ya no recibe», el toque de un aviso, «Salir» y el
 * aviso fijo de Pedidos. Se monta el panel de verdad con un proveedor y un `fetch` simulados.
 */
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { huellaDeCuenta, leerMarca, ponerMarca, PLAZO_PARA_QUITAR_MS } from '../avisos/esteTelefono';
import { PARA_ABRIR_EL_TOQUE_MS } from './avisos/EsteTelefono';
import { ESPERA_TRAS_CAMBIO_MS } from '../compartido/useSinMoverLoDeAbajo';
import { DESTINO, navegadorDeAvisos, UA, type Opciones } from '../mocks/navegadorDeAvisos';
import { restauranteSemilla } from '../mocks/servicioAjustesSimulado';
import { telefono } from '../mocks/servicioAvisosSimulado';
import type { AlCambiarSesion, ProveedorAcceso } from './acceso/proveedor';
import type { Correo } from './ajustes/servicio';
import AreaConSesion from './AreaConSesion';
import { crearServicioOpSimulado } from '../mocks/servicioOpSimulado';
import { NADIE_VA_A_RECIBIR, SOLO_EL_PERSONAL } from './pedidos/NadieVaARecibir';

const CUENTA = 'lupe@ejemplo.test';
const CEIBA = { ...restauranteSemilla, id: '6f1f5b0a-1111-4222-8333-944455556666', nombre: 'La Ceiba', slug: 'la-ceiba', email: CUENTA };
const CANTINA = { ...restauranteSemilla, id: '7f1f5b0a-1111-4222-8333-944455557777', nombre: 'La Cantina', slug: 'la-cantina' };
const CORREO: Correo = { correo: CUENTA, estado: 'de_la_cuenta', puede_cambiarlo: true, puede_mandar: true, reintentar_en_s: 0, puede_desde: null };

interface Montaje extends Opciones {
  ruta?: string;
  cuenta?: string;
  correo?: Partial<Correo>;
  telefonos?: ReturnType<typeof telefono>[];
  llave?: string | null;
  mio?: boolean;
  avisosCaidos?: boolean;
  /** Lo que `mesas-vivo` dice de los aparatos del personal (`personal_recibe`). */
  personal?: boolean;
  /** Arranca en la pantalla de acceso; `entrar` manda la sesión después. */
  sinSesion?: boolean;
}

let navegador: ReturnType<typeof navegadorDeAvisos>;
let peticiones: { metodo: string; ruta: string; autorizacion: string | null }[];

async function mesasDelPiso() {
  const r = await crearServicioOpSimulado({ rol: 'capitan' }).servicio.mesas(null);
  if (r.sinCambios) throw new Error('El simulado no dio mesas.');
  return r.datos;
}

/** Lo que se puede cambiar a media prueba. */
let red: { avisosCaidos: boolean; salirMudo: boolean; espera: Promise<void> | null; personal: boolean | undefined };

function proveedor(cuenta: string, sinSesion = false) {
  let alCambiar: AlCambiarSesion = () => {};
  const p = {
    entrarConGoogle: vi.fn(async () => {}),
    enviarEnlace: vi.fn(async () => {}),
    esEnlace: vi.fn(async () => false),
    completarEnlace: vi.fn(async () => {}),
    entrarOtraVezConGoogle: vi.fn(async () => 'token'),
    completarEnlaceOtraVez: vi.fn(async () => 'token'),
    renovar: vi.fn(async () => 'token' as string | null),
    salir: vi.fn(async () => alCambiar(null, null)),
    suscribir: vi.fn((cambio: AlCambiarSesion) => {
      alCambiar = cambio;
      queueMicrotask(() => (sinSesion ? cambio(null, null) : cambio({ correo: cuenta, nombre: 'Lupe' }, 'token')));
      return () => {};
    }),
  } satisfies ProveedorAcceso;
  return Object.assign(p, { entrar: (correo = cuenta) => alCambiar({ correo, nombre: 'Lupe' }, 'token') });
}

function Ubicacion() {
  const l = useLocation();
  return <span data-testid="ubicacion">{`${l.pathname}${l.search}`}</span>;
}
const ubicacion = () => screen.getByTestId('ubicacion').textContent;

function montar({ ruta = '/admin/ajustes', cuenta = CUENTA, correo, telefonos = [], llave = 'BAAA', mio = true, avisosCaidos = false, sinSesion = false, personal, ...opciones }: Montaje = {}) {
  navegador = navegadorDeAvisos(opciones);
  peticiones = [];
  red = { avisosCaidos, salirMudo: false, espera: null, personal };
  const json = (cuerpo: unknown, estado = 200) => new Response(JSON.stringify(cuerpo), { status: estado, headers: { 'Content-Type': 'application/json' } });
  const fallo = (estado: number, codigo: string) => json({ error: { codigo, mensaje: codigo, detalles: {}, request_id: 'r' } }, estado);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL, o?: RequestInit) => {
      const metodo = o?.method ?? 'GET';
      const camino = new URL(String(url), 'http://x').pathname.replace('/api/v1', '');
      peticiones.push({ metodo, ruta: camino, autorizacion: new Headers(o?.headers).get('authorization') });
      if (camino.startsWith('/admin/avisos')) {
        const caidos = red.avisosCaidos;
        if (red.espera) await red.espera;
        if (camino === '/admin/avisos/salir' && red.salirMudo) return new Promise<Response>(() => undefined);
        if (caidos) return fallo(503, 'SERVICIO_OCUPADO');
        if (camino === '/admin/avisos') return json({ llave_publica: llave, maximo: 5, telefonos });
        if (camino === '/admin/avisos/este') return json({ conectado: mio, telefono_id: mio ? telefono().id : null });
        if (camino === '/admin/avisos/sigo') return json({ conectado: !mio });
        return new Response(null, { status: 204 });
      }
      // De las mesas en vivo estas pruebas sólo miran si el personal recibe; sin decirlo, Pedidos se queda reintentando.
      if (personal !== undefined && camino.endsWith('/mesas-vivo')) return json({ ...(await mesasDelPiso()), personal_recibe: red.personal });
      if (personal !== undefined && camino.endsWith('/comandas')) return json({ comandas: [], llamadas: [] });
      if (camino.endsWith('/mesas-vivo') || camino.endsWith('/comandas') || camino.endsWith('/linea')) return fallo(503, 'SERVICIO_OCUPADO');
      if (camino === '/admin/restaurantes') return json([CEIBA, CANTINA]);
      if (camino === '/admin/bajas') return json({ bajas: [] });
      if (camino.endsWith('/correo')) return json({ ...CORREO, ...correo });
      const uno = [CEIBA, CANTINA].find((r) => camino === `/admin/restaurantes/${r.id}`);
      if (uno) return json(uno);
      return fallo(404, 'RECURSO_NO_ENCONTRADO');
    }),
  );
  const p = proveedor(cuenta, sinSesion);
  const u = userEvent.setup();
  const fabrica = async () => p;
  render(
    <MemoryRouter initialEntries={[ruta]}>
      <Ubicacion />
      <Routes>
        <Route path="/admin/*" element={<AreaConSesion fabrica={fabrica} />} />
      </Routes>
    </MemoryRouter>,
  );
  return { u, proveedor: p };
}

const marcar = async (cuenta = CUENTA) => ponerMarca({ cuenta: await huellaDeCuenta(cuenta), activado: true });
const restauranteMirado = () => document.querySelector('[aria-haspopup="dialog"]')?.textContent?.replace('▾', '');
const panelListo = () => screen.findByRole('button', { name: /La Ceiba/ }, { timeout: 4000 });

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  navegador?.quitar();
  vi.restoreAllMocks();
});

describe('el cartel de «ya no recibe»', () => {
  const CARTEL = 'Este teléfono ya no recibe avisos.';

  // @ac AC-45.24
  it('lo dice al abrir el panel y ofrece activar sin activarlo', async () => {
    await marcar();
    montar({ ruta: '/admin/mesas', suscrito: true, permiso: 'granted', mio: false });

    expect(await screen.findByText(CARTEL)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Activar' })).toHaveAttribute('href', '/admin/ajustes#avisos');
    expect(navegador.pedirPermiso).not.toHaveBeenCalled();
    expect(navegador.serviceWorker.register).not.toHaveBeenCalled();
  });

  // @ac AC-45.24
  it('con el servidor caído no cambia nada', async () => {
    await marcar();
    montar({ ruta: '/admin/mesas', suscrito: true, permiso: 'granted', avisosCaidos: true });

    await waitFor(() => expect(peticiones.some((p) => p.ruta === '/admin/avisos/este')).toBe(true));
    await act(async () => undefined);
    expect(screen.queryByText(CARTEL)).not.toBeInTheDocument();
    expect(leerMarca()).not.toBeNull();
  });

  it('«Dejar así» lo quita y no vuelve', async () => {
    await marcar();
    const { u } = montar({ ruta: '/admin/mesas', suscrito: false, permiso: 'granted' });

    await u.click(await screen.findByRole('button', { name: 'Dejar así' }));

    await waitFor(() => expect(screen.queryByText(CARTEL)).not.toBeInTheDocument());
    expect(leerMarca()).toBeNull();
  });
});

describe('«Salir» y otra cuenta', () => {
  // @ac AC-45.21
  it('«Salir» quita primero este teléfono, con la sesión todavía puesta', async () => {
    await marcar();
    const { u, proveedor: p } = montar({ suscrito: true, permiso: 'granted' });

    await u.click(await screen.findByRole('button', { name: 'Salir' }, { timeout: 5000 }));

    await waitFor(() => expect(p.salir).toHaveBeenCalled());
    const salida = peticiones.find((x) => x.ruta === '/admin/avisos/salir');
    expect(salida?.autorizacion).toBe('Bearer token');
    expect(navegador.hechos).toContain(`baja:${DESTINO}`);
    expect(leerMarca()).toBeNull();
  });

  // @ac AC-45.21
  it('si entra otra cuenta, el teléfono deja de recibir', async () => {
    await marcar('ernesto@ejemplo.test');
    montar({ ruta: '/admin/mesas', suscrito: true, permiso: 'granted', mio: false });

    await waitFor(() => expect(peticiones.some((x) => x.ruta === '/admin/avisos/salir')).toBe(true));
    await waitFor(() => expect(navegador.hechos).toContain(`baja:${DESTINO}`));
  });
});

describe('tocar un aviso', () => {
  // @ac AC-45.20
  it('con la ventana abierta en el otro restaurante, pasa a Pedidos del del aviso', async () => {
    montar({ ruta: '/admin/mesas' });
    await panelListo();
    expect(restauranteMirado()).toBe('La Ceiba');

    act(() => navegador.mensaje({ tipo: 'carta-abrir', pantalla: 'pedidos', restauranteId: CANTINA.id }));

    await waitFor(() => expect(ubicacion()).toBe('/admin/pedidos'));
    expect(restauranteMirado()).toBe('La Cantina');
  });

  // @ac AC-45.20
  it('un restaurante que no es de la persona no cambia nada', async () => {
    montar({ ruta: '/admin/mesas' });
    await panelListo();

    act(() => navegador.mensaje({ tipo: 'carta-abrir', pantalla: 'pedidos', restauranteId: '8f1f5b0a-1111-4222-8333-944455558888' }));
    await act(async () => undefined);

    expect(ubicacion()).toBe('/admin/mesas');
    expect(restauranteMirado()).toBe('La Ceiba');
  });

  // @ac AC-45.20
  it('la ventana que abre el worker elige el restaurante y limpia la dirección', async () => {
    montar({ ruta: `/admin/pedidos?aviso=${CANTINA.id}` });

    await waitFor(() => expect(ubicacion()).toBe('/admin/pedidos'), { timeout: 5000 });
    expect(restauranteMirado()).toBe('La Cantina');
  });

  it.each(['8f1f5b0a-1111-4222-8333-944455558888', 'javascript:alert(1)'])('con «%s» en la dirección, la pantalla de siempre', async (aviso) => {
    montar({ ruta: `/admin/pedidos?aviso=${encodeURIComponent(aviso)}` });

    await waitFor(() => expect(ubicacion()).toBe('/admin/menu'), { timeout: 5000 });
  });
});

describe('el aviso fijo de Pedidos', () => {
  const sinCorreo: Partial<Correo> = { estado: 'vacio', correo: null };

  async function pedidos(opciones: Montaje) {
    montar({ ruta: '/admin/pedidos', agente: UA.computadora, ...opciones });
    await screen.findByRole('heading', { name: 'Pedidos' }, { timeout: 5000 });
    await waitFor(() => expect(peticiones.some((x) => x.ruta.endsWith('/correo'))).toBe(true));
    await act(async () => undefined);
  }

  // @ac AC-45.18
  it('sin teléfono ni correo comprobado lo dice bajo el título, con el botón a Ajustes', async () => {
    await pedidos({ correo: sinCorreo, personal: false });
    expect(await screen.findByText(NADIE_VA_A_RECIBIR)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ir a Ajustes' })).toHaveAttribute('href', '/admin/ajustes#avisos');
  });

  it.each<[string, Montaje]>([
    ['con el correo sin comprobar', { correo: { estado: 'falta' } }],
    ['con el correo apagado, aunque esté comprobado', { correo: { puede_mandar: false } }],
    ['con un teléfono que todavía no confirma', { correo: sinCorreo, telefonos: [telefono({ estado: 'espera_confirmacion' })] }],
    ['sin llave, aunque haya teléfono', { correo: sinCorreo, llave: null, telefonos: [telefono()] }],
  ])('lo dice %s', async (_c, opciones) => {
    await pedidos({ ...opciones, personal: false });
    expect(await screen.findByText(NADIE_VA_A_RECIBIR)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ir a Ajustes' })).toHaveAttribute('href', '/admin/ajustes#avisos');
  });

  // @ac AC-45.18
  it('si el personal sí recibe, dice que sólo le suena a él, con el botón a Ajustes', async () => {
    await pedidos({ correo: sinCorreo, personal: true });
    expect(await screen.findByText(SOLO_EL_PERSONAL)).toBeInTheDocument();
    expect(screen.queryByText(NADIE_VA_A_RECIBIR)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ir a Ajustes' })).toHaveAttribute('href', '/admin/ajustes#avisos');
  });

  it('mientras no se sepa si el personal recibe, no dice ninguna de las dos', async () => {
    await pedidos({ correo: sinCorreo });
    expect(screen.queryByText(NADIE_VA_A_RECIBIR)).not.toBeInTheDocument();
    expect(screen.queryByText(SOLO_EL_PERSONAL)).not.toBeInTheDocument();
  });

  // @ac AC-14.2
  it('al cambiar de texto con las mesas a la vista, el toque que iba a una no cae en otra', async () => {
    const { u } = montar({ ruta: '/admin/pedidos', agente: UA.computadora, correo: sinCorreo, personal: false });
    const mesa = await screen.findByRole('button', { name: /^Mesa 1,/ }, { timeout: 5000 });
    await screen.findByText(NADIE_VA_A_RECIBIR);
    // jsdom no acomoda nada: el texto largo ocupa un renglón más y lo de abajo baja lo que mide.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const baja = !this.matches('[class*="aviso"], header') && screen.queryByText(SOLO_EL_PERSONAL) ? 24 : 0;
      return new DOMRect(0, 200 + baja, 300, 100);
    });
    red.personal = true;
    volver();
    await screen.findByText(SOLO_EL_PERSONAL);
    await u.click(mesa);
    expect(ubicacion()).toBe('/admin/pedidos');
    await act(() => new Promise((seguir) => setTimeout(seguir, ESPERA_TRAS_CAMBIO_MS + 20)));
    await u.click(mesa);
    expect(ubicacion()).toMatch(/^\/admin\/pedidos\/mesa\//);
  });

  // @ac AC-49.19
  it('al llegar no le cuesta un toque a quien va a atender', async () => {
    const { u } = montar({ ruta: '/admin/pedidos', agente: UA.computadora, correo: sinCorreo, personal: true });
    let llegar = () => {};
    red.espera = new Promise((bien) => (llegar = bien));
    const mesa = await screen.findByRole('button', { name: /^Mesa 1,/ }, { timeout: 5000 });
    await act(async () => llegar());
    await screen.findByText(SOLO_EL_PERSONAL);
    await u.click(mesa);
    expect(ubicacion()).toMatch(/^\/admin\/pedidos\/mesa\//);
  });

  it.each<[string, Montaje]>([
    ['con el correo comprobado', {}],
    ['con un teléfono conectado', { correo: sinCorreo, telefonos: [telefono()] }],
    ['a quien no es el dueño', { correo: { ...sinCorreo, puede_cambiarlo: false } }],
    ['si no se pudo preguntar', { correo: sinCorreo, avisosCaidos: true }],
  ])('no lo dice %s', async (_c, opciones) => {
    await pedidos({ ...opciones, personal: false });
    // Las mesas ya llegaron: lo que no sale es porque no toca, no porque falte saber del personal.
    await screen.findByText('Elige una mesa para ver sus comandas, sus cuentas y lo que puedes hacer.', {}, { timeout: 5000 });
    expect(screen.queryByText(NADIE_VA_A_RECIBIR)).not.toBeInTheDocument();
  });
});

const volver = () => act(() => void document.dispatchEvent(new Event('visibilitychange')));
/** La baja del navegador que no sale. */
const sinBajaDelNavegador = () => Object.assign(navegador.estado.suscripcion!, { unsubscribe: vi.fn(async () => Promise.reject(new Error('no'))) });

describe('si no se puede quitar, se dice', () => {
  const AL_SALIR = /no pudimos quitar los avisos de este teléfono/;

  // @ac AC-45.21
  it('al salir lo dice en la pantalla de acceso, y «Reintentar» da de baja el navegador sin sesión', async () => {
    await marcar();
    const { u, proveedor: p } = montar({ suscrito: true, permiso: 'granted' });
    await panelListo();
    const baja = navegador.estado.suscripcion!.endpoint;
    const suscripcion = navegador.estado.suscripcion!;
    const original = (suscripcion as unknown as { unsubscribe: () => Promise<boolean> }).unsubscribe;
    sinBajaDelNavegador();
    red.avisosCaidos = true;

    await u.click(await screen.findByRole('button', { name: 'Salir' }, { timeout: 5000 }));

    expect(await screen.findByText(AL_SALIR)).toBeInTheDocument();
    expect(p.salir).toHaveBeenCalled();
    expect(leerMarca()).toMatchObject({ porQuitar: true });

    Object.assign(suscripcion, { unsubscribe: original });
    await u.click(screen.getByRole('button', { name: 'Reintentar' }));

    await waitFor(() => expect(screen.queryByText(AL_SALIR)).not.toBeInTheDocument());
    expect(navegador.hechos).toContain(`baja:${baja}`);
    expect(leerMarca()).toBeNull();
  });

  // @ac AC-45.21
  it('a la otra cuenta se lo dice en su panel, con «Reintentar»', async () => {
    await marcar('ernesto@ejemplo.test');
    montar({ ruta: '/admin/mesas', suscrito: true, permiso: 'granted', avisosCaidos: true, mio: false });
    const suscripcion = navegador.estado.suscripcion!;
    const original = (suscripcion as unknown as { unsubscribe: () => Promise<boolean> }).unsubscribe;
    sinBajaDelNavegador();

    expect(await screen.findByText(/seguir recibiendo los avisos de otra cuenta/, undefined, { timeout: 5000 })).toBeInTheDocument();

    Object.assign(suscripcion, { unsubscribe: original });
    await userEvent.setup().click(within(screen.getByRole('region', { name: 'Avisos de este teléfono' })).getByRole('button', { name: 'Reintentar' }));

    await waitFor(() => expect(screen.queryByText(/de otra cuenta/)).not.toBeInTheDocument());
    expect(navegador.hechos).toContain(`baja:${DESTINO}`);
  });

  // @ac AC-45.21
  it('con el servidor mudo «Salir» cierra igual, sin esperarlo', async () => {
    await marcar();
    const { u, proveedor: p } = montar({ suscrito: true, permiso: 'granted' });
    await panelListo();
    red.salirMudo = true;

    await u.click(await screen.findByRole('button', { name: 'Salir' }, { timeout: 5000 }));

    await waitFor(() => expect(p.salir).toHaveBeenCalled(), { timeout: 1500 });
  });

  // @ac AC-45.21
  it('con el navegador mudo «Salir» cierra igual: la baja del servidor basta', async () => {
    await marcar();
    const { u, proveedor: p } = montar({ suscrito: true, permiso: 'granted' });
    await panelListo();
    Object.assign(navegador.estado.suscripcion!, { unsubscribe: vi.fn(() => new Promise<boolean>(() => undefined)) });

    await u.click(await screen.findByRole('button', { name: 'Salir' }, { timeout: 5000 }));

    await waitFor(() => expect(p.salir).toHaveBeenCalled(), { timeout: 1500 });
  });

  // @ac AC-45.21
  it('con el token vencido y Google mudo, «Salir» cierra igual al acabarse el plazo', async () => {
    await marcar();
    const { u, proveedor: p } = montar({ suscrito: true, permiso: 'granted' });
    await panelListo();
    p.renovar.mockImplementation(() => new Promise<never>(() => undefined));
    const antes = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string | URL, o?: RequestInit) =>
      String(url).endsWith('/avisos/salir')
        ? new Response(JSON.stringify({ error: { codigo: 'SIN_CREDENCIAL', mensaje: 'x', detalles: {}, request_id: 'r' } }), { status: 401, headers: { 'Content-Type': 'application/json' } })
        : antes(url, o),
    );
    Object.assign(navegador.estado.suscripcion!, { unsubscribe: vi.fn(() => new Promise<boolean>(() => undefined)) });

    await u.click(await screen.findByRole('button', { name: 'Salir' }, { timeout: 5000 }));

    await waitFor(() => expect(p.salir).toHaveBeenCalled(), { timeout: PLAZO_PARA_QUITAR_MS + 1500 });
  }, 15_000);

  it('mientras sale, el botón se ve ocupado', async () => {
    await marcar();
    const { u } = montar({ suscrito: true, permiso: 'granted' });
    await panelListo();
    red.salirMudo = true;
    Object.assign(navegador.estado.suscripcion!, { unsubscribe: vi.fn(() => new Promise<boolean>(() => undefined)) });

    const salir = await screen.findByRole('button', { name: 'Salir' }, { timeout: 5000 });
    await u.click(salir);

    expect(salir).toHaveAttribute('aria-busy', 'true');
  });
});

describe('cada revisión cuenta en su orden', () => {
  const CARTEL = 'Este teléfono ya no recibe avisos.';

  // @ac AC-45.24
  it('con «ya no recibe» en pantalla, un 503 no lo borra', async () => {
    await marcar();
    montar({ ruta: '/admin/mesas', suscrito: true, permiso: 'granted', mio: false });
    await screen.findByText(CARTEL);
    const antes = peticiones.length;
    red.avisosCaidos = true;

    await volver();

    await waitFor(() => expect(peticiones.length).toBeGreaterThan(antes));
    await act(async () => undefined);
    expect(screen.getByText(CARTEL)).toBeInTheDocument();
  });

  // @ac AC-45.24
  it('una respuesta vieja que llega tarde no pisa a la nueva', async () => {
    await marcar();
    montar({ ruta: '/admin/mesas', suscrito: true, permiso: 'granted', mio: false });
    await screen.findByText(CARTEL);
    let soltar = () => {};
    red.espera = new Promise((r) => (soltar = r));
    red.avisosCaidos = false;
    await volver(); // la vieja: se queda esperando
    await waitFor(() => expect(peticiones.filter((x) => x.ruta === '/admin/avisos/este')).toHaveLength(2));
    red.espera = null;
    navegador.estado.suscripcion = null;
    localStorage.removeItem('carta.avisos.cuenta');
    await volver(); // la nueva: sin suscripción ni marca, no hay nada que decir
    await waitFor(() => expect(screen.queryByText(CARTEL)).not.toBeInTheDocument());

    await act(async () => soltar());

    expect(screen.queryByText(CARTEL)).not.toBeInTheDocument();
  });

  // @ac AC-45.11
  it('quien permite las notificaciones en los ajustes y vuelve ya puede activar', async () => {
    montar({ permiso: 'denied' });
    await screen.findByText(/Este teléfono no te va a avisar/, undefined, { timeout: 5000 });

    navegador.estado.permiso = 'granted';
    await volver();

    expect(await screen.findByRole('button', { name: 'Activar en este teléfono' })).toBeInTheDocument();
  });
});

describe('el toque no se pierde', () => {
  const tocar = () => act(() => navegador.mensaje({ tipo: 'carta-abrir', pantalla: 'pedidos', restauranteId: CANTINA.id }));

  // @ac AC-45.20
  it('con la ventana en el acceso, se abre al entrar', async () => {
    const { proveedor: p } = montar({ ruta: '/admin/acceso', sinSesion: true });
    await screen.findByRole('button', { name: 'Entrar con Google' }, { timeout: 5000 });

    tocar();
    act(() => p.entrar());

    await waitFor(() => expect(ubicacion()).toBe('/admin/pedidos'), { timeout: 5000 });
    expect(restauranteMirado()).toBe('La Cantina');
  });

  // @ac AC-45.20
  it('pasado su plazo ya no se abre', async () => {
    const { proveedor: p } = montar({ ruta: '/admin/acceso', sinSesion: true });
    await screen.findByRole('button', { name: 'Entrar con Google' }, { timeout: 5000 });
    tocar();
    const ahora = Date.now();
    expect(PARA_ABRIR_EL_TOQUE_MS).toBe(300_000);
    vi.spyOn(Date, 'now').mockReturnValue(ahora + PARA_ABRIR_EL_TOQUE_MS);

    act(() => p.entrar());

    await panelListo();
    await act(async () => undefined);
    expect(ubicacion()).toBe('/admin/menu');
    expect(restauranteMirado()).toBe('La Ceiba');
  });

  // @ac AC-45.20
  it('no sobrevive a que entre otra cuenta', async () => {
    const { proveedor: p } = montar({ ruta: '/admin/acceso', sinSesion: true });
    await screen.findByRole('button', { name: 'Entrar con Google' }, { timeout: 5000 });
    // Hubo sesión de Lupe, se cerró, y en el acceso llega un toque.
    act(() => p.entrar());
    await panelListo();
    await act(async () => void (await p.salir()));
    await screen.findByRole('button', { name: 'Entrar con Google' }, { timeout: 5000 });
    tocar();

    act(() => p.entrar('ernesto@ejemplo.test'));

    await panelListo();
    await act(async () => undefined);
    expect(ubicacion()).not.toBe('/admin/pedidos');
  });
});

describe('lo que quedó por quitar se deja de decir cuando ya no toca', () => {
  const AL_SALIR = /no pudimos quitar los avisos de este teléfono/;

  // @ac AC-45.21
  it('tras recargar, el acceso lo sigue diciendo', async () => {
    ponerMarca({ cuenta: await huellaDeCuenta(CUENTA), activado: true, porQuitar: true });
    montar({ ruta: '/admin/acceso', sinSesion: true, suscrito: true, permiso: 'granted' });
    expect(await screen.findByText(AL_SALIR, undefined, { timeout: 5000 })).toBeInTheDocument();
  });

  // @ac AC-45.21
  it.each([CUENTA, 'ernesto@ejemplo.test'])('si después entra %s y su sesión se cierra sin «Salir», no lo dice', async (quien) => {
    await marcar();
    const { u, proveedor: p } = montar({ suscrito: true, permiso: 'granted' });
    await panelListo();
    const suscripcion = navegador.estado.suscripcion!;
    const original = (suscripcion as unknown as { unsubscribe: () => Promise<boolean> }).unsubscribe;
    sinBajaDelNavegador();
    red.avisosCaidos = true;
    await u.click(await screen.findByRole('button', { name: 'Salir' }, { timeout: 5000 }));
    await screen.findByText(AL_SALIR);

    Object.assign(suscripcion, { unsubscribe: original });
    red.avisosCaidos = false;
    act(() => p.entrar(quien));
    await panelListo();
    await waitFor(() => expect(leerMarca()?.porQuitar).toBeUndefined());
    await act(async () => p.suscribir.mock.calls[0]![0](null, null)); // caducó, o se cerró en otra pestaña

    await screen.findByRole('button', { name: 'Entrar con Google' }, { timeout: 5000 });
    expect(screen.queryByText(AL_SALIR)).not.toBeInTheDocument();
  }, 15_000);
});
