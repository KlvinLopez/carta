/**
 * T-4.144: recargar no le quita su lugar a quien entró con el QR del mesero. Se entra por donde entra la persona
 * (`/m/llave#…` → «Unirme» → `/m/mesa`) con el área real del comensal, el historial del navegador y el **espejo de
 * verdad**; sólo los servidores son simulados. «Recargar» es desmontar y volver a montar sobre el mismo historial y el
 * mismo almacenamiento.
 */
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODIGO_SEMILLA, crearServicioEntradaSimulado, errorSimulado } from '../../mocks/servicioEntradaSimulado';
import { crearMenuSemilla, crearServicioMenuSimulado } from '../../mocks/servicioMenuComensalSimulado';
import { crearServicioOrdenSimulado, PLATILLO_A } from '../../mocks/servicioOrdenSimulado';
import { crearServicioPlatilloSimulado } from '../../mocks/servicioPlatilloSimulado';
import { analiticaFalsa } from '../menu/utilesPrueba';
import type { ServicioMenu } from '../menu/servicioMenu';
import AreaComensal from '../Area';
import { soltarLlaveDelEnlace } from '../llave/enlace';
import type { PantallaLlave } from '../llave/PantallaLlave';
import { CIFRAS, SECRETO } from '../llave/utilesPrueba';
import type { SesionMesa } from '../SesionMesa';
import { diferido } from '../orden/utilesPrueba';
import { marcaDeMesa } from './espejo';
import { BARRA } from '../mesa/utilesPrueba';

const simulados = vi.hoisted(() => ({ mesa: {} as Record<string, unknown>, llave: {} as Record<string, unknown> }));
vi.mock('../SesionMesa', async (original) => {
  const real = await original<{ SesionMesa: typeof SesionMesa }>();
  return { SesionMesa: (props: ComponentProps<typeof SesionMesa>) => <real.SesionMesa {...props} {...simulados.mesa} /> };
});
vi.mock('../llave/PantallaLlave', async (original) => {
  const real = await original<{ PantallaLlave: typeof PantallaLlave }>();
  return { PantallaLlave: (props: ComponentProps<typeof PantallaLlave>) => <real.PantallaLlave {...props} {...simulados.llave} /> };
});

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  soltarLlaveDelEnlace();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  soltarLlaveDelEnlace();
  Reflect.deleteProperty(navigator, 'onLine');
  vi.useRealTimers();
  window.history.replaceState(null, '', '/');
});

/** El servidor de antes de T-4.145: su estado no dice de qué restaurante es la mesa. */
function servidores({ conRestaurante = false } = {}) {
  const entrada = crearServicioEntradaSimulado({ modo: 'llave', linea: { modo: 'normal' }, conRestaurante });
  entrada.darLlave({ cifras: CIFRAS, secreto: SECRETO, cupo: 4 });
  const menu = crearServicioMenuSimulado();
  return { entrada, menu };
}

/** Lo que el área usa en las dos pantallas; `servicioMenu` se cambia para hacer tardar o fallar el menú. */
function conectar({ entrada, menu }: ReturnType<typeof servidores>, servicioMenu: ServicioMenu = menu.servicio) {
  simulados.llave = { servicio: entrada.servicio };
  simulados.mesa = { servicio: entrada.servicio, servicioMenu, servicioOrden: crearServicioOrdenSimulado().servicio, servicioPlatillo: crearServicioPlatilloSimulado().servicio, analitica: analiticaFalsa().analitica };
}

function abrirLaPagina() {
  return render(
    <BrowserRouter>
      <Routes>
        <Route path="/m/:codigo/*" element={<AreaComensal />} />
      </Routes>
    </BrowserRouter>,
  );
}

const enLaMesa = () => screen.findByRole('button', { name: BARRA });
const bienvenida = () => screen.findByRole('heading', { name: 'Estás en la mesa 7' });
/** Logo y nombre del restaurante en la bienvenida. */
const marca = () => document.querySelector('.marca')!;

async function recargar() {
  cleanup();
  return abrirLaPagina();
}

/** Otra pestaña del mismo teléfono: la misma cookie y el mismo almacenamiento, sin el estado del historial. */
async function otraPestana() {
  cleanup();
  window.history.replaceState(null, '', '/m/mesa');
  return abrirLaPagina();
}

async function entrarConElQrDelMesero(s: ReturnType<typeof servidores>, servicioMenu?: ServicioMenu) {
  conectar(s, servicioMenu);
  const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  window.history.replaceState(null, '', `/m/llave#${SECRETO}`);
  abrirLaPagina();
  await u.click(await screen.findByRole('button', { name: 'Unirme a la mesa' }));
  await bienvenida();
  return u;
}

async function verElMenu(u: ReturnType<typeof userEvent.setup>) {
  await u.click(screen.getByRole('button', { name: 'Ver el menú' }));
  await screen.findByRole('heading', { name: 'La Ceiba', level: 1 });
}

const pantallaSinNada = () => screen.queryByRole('heading', { name: 'Sin conexión' });
const lugarVencido = () => screen.queryByRole('heading', { name: 'Tu lugar en la mesa venció' });

describe('recargar tras entrar con el QR del mesero (AC-01.4)', () => {
  // @ac AC-01.4
  it('en el menú, recargar deja a la persona en su mesa', async () => {
    const s = servidores();
    const u = await entrarConElQrDelMesero(s);
    await verElMenu(u);
    expect(window.location.pathname).toBe('/m/mesa/menu');
    await recargar();
    await enLaMesa();
    expect(screen.getByRole('heading', { name: 'La Ceiba', level: 1 })).toBeInTheDocument();
    expect(screen.getByText('Mesa 7')).toBeInTheDocument();
    expect(lugarVencido()).toBeNull();
    // Es su lugar de antes, no uno nuevo.
    expect(s.entrada.llamadas.filter((l) => l.metodo === 'unirse')).toHaveLength(1);
  });

  // @ac AC-01.4
  it('abrir la mesa en otra pestaña también: la bienvenida, con el nombre y el logo del restaurante', async () => {
    const s = servidores();
    await verElMenu(await entrarConElQrDelMesero(s));
    const conLogo = crearMenuSemilla();
    conLogo.restaurante.logo_url = 'https://fotos.carta.example/la-ceiba/logo.png';
    conectar(s, crearServicioMenuSimulado({ menu: conLogo }).servicio);
    await otraPestana();
    await bienvenida();
    await enLaMesa();
    await vi.waitFor(() => expect(marca()).toHaveTextContent('La Ceiba'));
    expect(marca().querySelector('img')).toHaveAttribute('src', conLogo.restaurante.logo_url);
    expect(lugarVencido()).toBeNull();
  });

  // Antes de T-4.145 esta pestaña pintaba la carta que traía en el historial y reescribía el espejo con ella; por eso la buena
  // acababa en «venció». El historial ya no basta: se pregunta, y el espejo se queda como estaba.
  // @ac AC-01.4
  it('una pestaña vieja de otro restaurante enseña la mesa de ahora y no reescribe el espejo', async () => {
    const s = servidores();
    await verElMenu(await entrarConElQrDelMesero(s));
    const guardado = window.localStorage.getItem('carta:invitado:v1');
    const vieja = {
      sesion: {
        id: '00000000-0000-4000-8000-00000000beef',
        estado: 'activa',
        mesa: { numero: 3, capacidad: 4 },
        restaurante: { id: '', nombre: 'Otra casa', slug: 'otra-casa', logo_url: null, tema: 'vino' },
      },
      miembro: { id: '00000000-0000-4000-8000-00000000cafe', alias: 'Antes', color_avatar: '#4F1728', rol: 'comensal' },
    };
    const pedidas = vi.fn(s.menu.servicio.menu);
    conectar(s, { menu: pedidas });
    cleanup();
    window.history.replaceState({ usr: { entrada: vieja }, key: 'vieja', idx: 0 }, '', '/m/mesa');
    abrirLaPagina();
    await bienvenida();
    await vi.waitFor(() => expect(marca()).toHaveTextContent('La Ceiba'));
    expect(pedidas.mock.calls.map(([slug]) => slug)).not.toContain('otra-casa');
    expect(window.localStorage.getItem('carta:invitado:v1')).toBe(guardado);
  });

  // @ac AC-01.4
  it('si el espejo es de otra sesión, no sale su carta bajo esta mesa', async () => {
    const s = servidores();
    await verElMenu(await entrarConElQrDelMesero(s));
    window.localStorage.setItem('carta:invitado:v1', JSON.stringify({ miembro: '00000000-0000-4000-8000-00000000cafe', sesion: '00000000-0000-4000-8000-00000000beef', slug: 'otra-casa' }));
    const pedidas = vi.fn(s.menu.servicio.menu);
    conectar(s, { menu: pedidas });
    cleanup();
    window.history.replaceState(null, '', '/m/mesa/menu');
    abrirLaPagina();
    await screen.findByRole('heading', { name: 'Tu lugar en la mesa venció' });
    expect(pedidas).not.toHaveBeenCalled();
  });

  // @ac AC-01.4
  it('la pestaña que llegó por «Seguir en la mesa N» de otro restaurante, recargada, enseña el de la mesa de ahora', async () => {
    const s = servidores();
    await verElMenu(await entrarConElQrDelMesero(s));
    const pedidas = vi.fn(s.menu.servicio.menu);
    conectar(s, { menu: pedidas });
    cleanup();
    window.history.replaceState({ usr: { restaurante: { nombre: 'Otra casa', slug: 'otra-casa' } }, key: 'vieja', idx: 0 }, '', '/m/mesa');
    abrirLaPagina();
    await bienvenida();
    await vi.waitFor(() => expect(marca()).toHaveTextContent('La Ceiba'));
    expect(screen.queryByText('Otra casa')).toBeNull();
    expect(pedidas.mock.calls.map(([slug]) => slug)).not.toContain('otra-casa');
    expect(window.localStorage.getItem('carta:invitado:v1')).toContain('"slug":"la-ceiba"');
  });

  // @ac AC-01.4
  it('sin espejo de esta sesión, el nombre que trae «Seguir en la mesa N» no espera al menú', async () => {
    const s = servidores();
    await verElMenu(await entrarConElQrDelMesero(s));
    window.localStorage.removeItem('carta:invitado:v1');
    conectar(s, { menu: () => new Promise(() => undefined) });
    cleanup();
    window.history.replaceState({ usr: { restaurante: { nombre: 'La Ceiba', slug: 'la-ceiba' } }, key: 'seguir', idx: 0 }, '', '/m/mesa');
    abrirLaPagina();
    await bienvenida();
    expect(marca()).toHaveTextContent('La Ceiba');
  });

  // @ac AC-01.4
  it('mientras el menú no llega no hay nombre ni inicial de relleno, y su lugar ya está apartado', async () => {
    const s = servidores();
    await verElMenu(await entrarConElQrDelMesero(s));
    const puerta = diferido<void>();
    conectar(s, { menu: (slug, signal) => puerta.promesa.then(() => s.menu.servicio.menu(slug, signal)) });
    await otraPestana();
    await bienvenida();
    expect(marca()).toHaveTextContent(/^$/);
    // Un hueco del tamaño del logo, sin verse: al llegar el nombre no empuja los botones.
    expect(marca().querySelector('.logo')).toHaveStyle({ visibility: 'hidden' });
    await act(async () => puerta.resolver());
    await vi.waitFor(() => expect(marca()).toHaveTextContent('La Ceiba'));
    expect(marca().querySelector('.logo')).not.toHaveStyle({ visibility: 'hidden' });
  });

  // @ac AC-01.4
  it('si el menú no llega, la bienvenida se queda sin nombre y sin un error nuevo', async () => {
    const s = servidores();
    await verElMenu(await entrarConElQrDelMesero(s));
    const menu = vi.fn(() => Promise.reject(errorSimulado(500, 'ERROR_INTERNO')));
    conectar(s, { menu });
    await otraPestana();
    await bienvenida();
    await enLaMesa();
    await vi.waitFor(() => expect(menu).toHaveBeenCalled());
    await act(async () => undefined);
    expect(marca()).toHaveTextContent(/^$/);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Ver el menú' })).toBeInTheDocument();
  });

  // @ac AC-01.4
  it('recién entrada, el nombre no espera al menú', async () => {
    const s = servidores();
    await entrarConElQrDelMesero(s, { menu: () => new Promise(() => undefined) });
    expect(marca()).toHaveTextContent('La Ceiba');
  });

  // @ac AC-01.4
  it('lo que sí terminó se sigue diciendo: liberada la mesa, «La mesa se cerró», no «venció»', async () => {
    const s = servidores();
    await verElMenu(await entrarConElQrDelMesero(s));
    s.entrada.cerrar();
    await recargar();
    await screen.findByRole('heading', { name: 'La mesa se cerró' });
    expect(lugarVencido()).toBeNull();
  });

  // @ac AC-01.4
  it('y con el pase que ya no sirve, sí dice que venció', async () => {
    const s = servidores();
    await verElMenu(await entrarConElQrDelMesero(s));
    s.entrada.expirarToken();
    await recargar();
    await screen.findByRole('heading', { name: 'Tu lugar en la mesa venció' });
  });
});

/** La red del teléfono se fue: la mesa no contesta (la copia del menú la sigue sirviendo el service worker). */
function sinRed({ entrada }: ReturnType<typeof servidores>, error = errorSimulado(0, 'SIN_CONEXION')) {
  const deAntes = entrada.servicio.estado;
  entrada.servicio.estado = () => Promise.reject(error);
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
  return () => {
    entrada.servicio.estado = deAntes;
    Reflect.deleteProperty(navigator, 'onLine');
  };
}

async function abrir(ruta: string, estado: unknown = null) {
  cleanup();
  window.history.replaceState(estado, '', ruta);
  return abrirLaPagina();
}

const laCarta = () => screen.findByRole('heading', { name: 'La Ceiba', level: 1 });
const pantallaSinConexion = () => screen.findByRole('heading', { name: 'Sin conexión' });
const avisos = () => screen.queryAllByRole('status', { hidden: true }).map((e) => e.textContent);
const avanzar = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

// T-4.156: quien entró con el QR del mesero no tiene código de mesa; sin red la prueba de qué restaurante es, es su espejo.
describe('sin red, quien entró con el QR del mesero ve su carta (AC-42.1, AC-42.15)', () => {
  // @ac AC-42.1 AC-42.15 AC-01.4
  it.each(['/m/mesa', '/m/mesa/menu', `/m/mesa/platillo/${PLATILLO_A}`])('%s enseña la copia con su aviso, sin mesa y sin poder agregar', async (ruta) => {
    const s = servidores();
    const u = await entrarConElQrDelMesero(s);
    await verElMenu(u);
    sinRed(s);
    const pedidas = vi.fn(s.menu.servicio.menu);
    conectar(s, { menu: pedidas });
    await abrir(ruta);
    const agregar = ruta.includes('platillo') ? await screen.findByRole('button', { name: /^Agregar · / }) : null;
    if (!agregar) await laCarta();
    expect(avisos()).toContainEqual(expect.stringMatching(/^Sin conexión\./));
    expect(pantallaSinNada()).toBeNull();
    expect(pedidas.mock.calls.map(([slug]) => slug)).toEqual(['la-ceiba']);
    expect(screen.queryByRole('button', { name: BARRA })).toBeNull();
    if (agregar) {
      await u.click(agregar);
      expect(await screen.findByRole('alert')).toHaveTextContent('Sin conexión. Podrás agregarlo cuando vuelva la red.');
    }
  });

  // @ac AC-42.1 AC-01.4
  it('vuelve a preguntar sola, y al contestar está otra vez en su mesa', async () => {
    const s = servidores();
    await verElMenu(await entrarConElQrDelMesero(s));
    const vuelve = sinRed(s);
    await abrir('/m/mesa/menu');
    await laCarta();
    // Sin ningún `online` (un corte breve no lo dispara): se vuelve a preguntar con su propio reloj.
    vuelve();
    await avanzar(70_000);
    await enLaMesa();
  });

  // @ac AC-42.1 AC-42.15 AC-01.4
  it('y abrir en medio un QR que no existe no le quita la carta', async () => {
    const s = servidores();
    await verElMenu(await entrarConElQrDelMesero(s));
    const noExiste = () => Promise.reject(errorSimulado(404, 'MESA_NO_ENCONTRADA'));
    const { ver, entrar } = s.entrada.servicio;
    Object.assign(s.entrada.servicio, { ver: noExiste, entrar: noExiste });
    await abrir('/m/AAAAAAAAAAAAAAAAAAAAAA');
    await screen.findByRole('heading', { name: 'No encontramos esta mesa' });
    Object.assign(s.entrada.servicio, { ver, entrar });
    sinRed(s);
    await abrir('/m/mesa');
    await laCarta();
    expect(avisos()).toContainEqual(expect.stringMatching(/^Sin conexión\./));
  });

  // @ac AC-42.1 AC-01.4
  it('quien entró por la mesa impresa conserva la carta de su código después de abrir /m/mesa', async () => {
    const s = servidores();
    conectar(s);
    const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    window.history.replaceState(null, '', `/m/${CODIGO_SEMILLA}/menu`);
    abrirLaPagina();
    await u.click(await screen.findByRole('button', { name: 'Unirme a la mesa 7' }));
    await u.type(screen.getByLabelText('Las seis cifras de la entrada'), CIFRAS);
    await u.click(screen.getByRole('button', { name: 'Entrar a la mesa' }));
    await enLaMesa();
    await abrir('/m/mesa/menu');
    await enLaMesa();
    // Otro QR a la vista sin unirse deja su huella en lo armado: la de la mesa propia sólo la guarda el espejo.
    window.localStorage.removeItem('carta:armado:v1');
    sinRed(s);
    // En la ruta de un código lo que se pregunta es `ver` y `entrar`: sin red, tampoco contestan.
    const sinContestar = () => Promise.reject(errorSimulado(0, 'SIN_CONEXION'));
    Object.assign(s.entrada.servicio, { ver: sinContestar, entrar: sinContestar });
    await abrir(`/m/${CODIGO_SEMILLA}/menu`);
    await laCarta();
    expect(avisos()).toContainEqual(expect.stringMatching(/^Sin conexión\./));
  });

  // @ac AC-42.1 AC-01.4
  it('y la huella de la mesa de antes no pasa a otra sesión', async () => {
    // El servidor dice de qué restaurante es: la mesa se enseña aunque lo guardado sea de antes.
    const s = servidores({ conRestaurante: true });
    await verElMenu(await entrarConElQrDelMesero(s));
    const guardado = JSON.parse(window.localStorage.getItem('carta:invitado:v1')!) as Record<string, string>;
    window.localStorage.setItem('carta:invitado:v1', JSON.stringify({ ...guardado, sesion: '00000000-0000-4000-8000-00000000beef', mesa: marcaDeMesa(CODIGO_SEMILLA) }));
    conectar(s, s.menu.servicio);
    await abrir('/m/mesa');
    await bienvenida();
    await enLaMesa();
    const despues = JSON.parse(window.localStorage.getItem('carta:invitado:v1')!) as Record<string, string>;
    expect(despues.sesion).toBe(guardado.sesion);
    expect(despues.mesa).toBeUndefined();
  });

  // @ac AC-42.1
  it('sin espejo, «Sin conexión»: ni el historial dice de qué restaurante es', async () => {
    const s = servidores();
    await verElMenu(await entrarConElQrDelMesero(s));
    window.localStorage.removeItem('carta:invitado:v1');
    sinRed(s);
    const pedidas = vi.fn(s.menu.servicio.menu);
    conectar(s, { menu: pedidas });
    await abrir('/m/mesa', { usr: { restaurante: { nombre: 'La Ceiba', slug: 'la-ceiba' } }, key: 'seguir', idx: 0 });
    await pantallaSinConexion();
    expect(pedidas).not.toHaveBeenCalled();
  });
});
