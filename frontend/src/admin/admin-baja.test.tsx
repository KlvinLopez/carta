import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  BAR_NORTE,
  bajaDe,
  crearServidorBajaSimulado,
  LA_CEIBA,
  TOKEN_RECIENTE,
  type OpcionesBajaSimulada,
} from '../mocks/servidorBajaSimulado';
import AreaOperador from './Area';
import { ErrorAcceso, type AlCambiarSesion, type ProveedorAcceso } from './acceso/proveedor';
import type { FabricaProveedor } from './acceso/Sesion';
import { CLAVE_ALTA, CLAVE_RESTAURANTE } from './almacen';
import { ENFRIAMIENTO_DE_LA_BAJA_MS } from './ajustes/HojaBaja';
import { cuandoPodra } from './ajustes/textosBaja';
import { PLAZO_MS } from './gestion/plazo';

const USUARIO = { correo: 'ana@ejemplo.mx', nombre: 'Ana' };
const RID = LA_CEIBA.id;

/** El SDK simulado. Entrar otra vez deja un token reciente, como `auth_time` al reautenticar. */
function crearProveedor(opciones: { enlace?: boolean; alSuscribir?: string | null } = {}) {
  let alCambiar: AlCambiarSesion = () => {};
  const emitir = (token: string | null) => alCambiar(token ? USUARIO : null, token);
  const p = {
    entrarConGoogle: vi.fn(async () => {}),
    enviarEnlace: vi.fn(async (_correo: string, _vuelta?: string) => {}),
    esEnlace: vi.fn(async () => opciones.enlace ?? false),
    completarEnlace: vi.fn(async (_url: string, _correo: string) => {}),
    entrarOtraVezConGoogle: vi.fn(async () => TOKEN_RECIENTE),
    completarEnlaceOtraVez: vi.fn(async (_url: string) => TOKEN_RECIENTE),
    renovar: vi.fn(async () => 'token-renovado' as string | null),
    salir: vi.fn(async () => emitir(null)),
    suscribir: vi.fn((cambio: AlCambiarSesion) => {
      alCambiar = cambio;
      const inicial = opciones.alSuscribir === undefined ? 'token-viejo' : opciones.alSuscribir;
      queueMicrotask(() => emitir(inicial));
      return () => {};
    }),
  } satisfies ProveedorAcceso;
  return { proveedor: p, fabrica: (async () => p) as FabricaProveedor, emitir };
}

function Ubicacion() {
  const l = useLocation();
  return <span data-testid="ubicacion">{`${l.pathname}${l.search}`}</span>;
}
const ubicacion = () => screen.getByTestId('ubicacion').textContent;

function montar(
  opciones: OpcionesBajaSimulada & { ruta?: string; enlace?: boolean; alSuscribir?: string | null; reloj?: boolean } = {},
) {
  const servidor = crearServidorBajaSimulado(opciones);
  vi.stubGlobal('fetch', vi.fn(servidor.fetch));
  const prov = crearProveedor(opciones);
  const u = userEvent.setup(opciones.reloj ? { advanceTimers: vi.advanceTimersByTime } : undefined);
  const vista = render(
    <MemoryRouter initialEntries={[opciones.ruta ?? '/admin/ajustes']}>
      <Ubicacion />
      <Routes>
        <Route path="/admin/*" element={<AreaOperador fabrica={prov.fabrica} />} />
      </Routes>
    </MemoryRouter>,
  );
  return { servidor, ...prov, u, ...vista };
}

const botonDeSeccion = () => screen.findByRole('button', { name: 'Dar de baja La Ceiba' }, { timeout: 5000 });
const hoja = () => screen.getByRole('dialog');
const campo = () => within(hoja()).findByLabelText('Para confirmar, escribe el nombre: La Ceiba');
const confirmar = () => within(hoja()).getByRole('button', { name: 'Dar de baja' });
const tituloCerrado = () => screen.findByRole('heading', { name: 'La Ceiba está dada de baja' }, { timeout: 5000 });
const navegacion = () => screen.queryByRole('navigation', { name: 'Secciones del panel' });
const pedidas = (s: ReturnType<typeof crearServidorBajaSimulado>) => s.de('POST', /\/baja$/);

async function abrirHoja(u: ReturnType<typeof userEvent.setup>) {
  await u.click(await botonDeSeccion());
  return hoja();
}
async function escribirYConfirmar(u: ReturnType<typeof userEvent.setup>, nombre = 'La Ceiba') {
  await u.type(await campo(), nombre);
  await u.click(confirmar());
}

let descargas: string[];
beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  descargas = [];
  // jsdom no descarga: se anota con qué nombre se habría guardado.
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    if (this.download) descargas.push(this.download);
    else this.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
  URL.createObjectURL = vi.fn(() => 'blob:carta');
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('la sección de la baja en Ajustes', () => {
  // @ac AC-44.6
  it('va al final, después de «Salir», y la hoja dice qué se apaga y que nada se borra todavía', async () => {
    const { u } = montar({ alSuscribir: 'token-viejo' });
    const boton = await botonDeSeccion();
    const salir = screen.getByRole('button', { name: 'Salir' });
    expect(salir.compareDocumentPosition(boton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await u.click(boton);
    expect(screen.getByRole('dialog', { name: 'Dar de baja La Ceiba' })).toBeInTheDocument();
    expect(within(hoja()).getByText('Se apaga hoy: tu menú, tus QR, tu personal y los pedidos.')).toBeInTheDocument();
    expect(within(hoja()).getByText('Tus datos quedan guardados, sin usarse. Te avisaremos antes de borrarlos.')).toBeInTheDocument();
    expect(within(hoja()).getByText('Archivo CSV que abre en Excel. Sin fotos ni ventas.')).toBeInTheDocument();
  });

  it('a un gerente no se le enseña (AC-44.2)', async () => {
    const { servidor } = montar({ dueno: false });
    await screen.findByRole('heading', { name: 'Ajustes' }, { timeout: 5000 });
    await screen.findByText('Sólo el dueño puede cambiarlo.');
    expect(servidor.de('GET', /\/correo$/).length).toBeGreaterThan(0);
    expect(screen.queryByRole('heading', { name: 'Dar de baja el restaurante' })).not.toBeInTheDocument();
  });

  // @ac AC-44.4
  it('«Dar de baja» se enciende con el campo lleno y manda lo escrito tal cual: quién vale lo decide el servidor', async () => {
    const { u, servidor } = montar({ alSuscribir: TOKEN_RECIENTE });
    await abrirHoja(u);
    await campo();
    expect(confirmar()).toBeDisabled();
    await u.type(await campo(), '   ');
    expect(confirmar()).toBeDisabled();
    await u.clear(await campo());
    await u.type(await campo(), 'La Ceibita');
    await u.click(confirmar());
    expect(await within(hoja()).findByRole('alert')).toHaveTextContent('El nombre que escribiste no es el de este restaurante');
    expect(pedidas(servidor)[0]!.cuerpo).toStrictEqual({ nombre: 'La Ceibita' });
    expect(servidor.vivos()).toStrictEqual(['La Ceiba']);
    await u.clear(await campo());
    await u.type(await campo(), 'la ceiba');
    await u.click(confirmar());
    expect(await tituloCerrado()).toBeInTheDocument();
    expect(pedidas(servidor)[1]!.cuerpo).toStrictEqual({ nombre: 'la ceiba' });
  });

  // @ac AC-44.5
  it('con una mesa abierta lo dice desde el principio, con un enlace a Pedidos y sin campo', async () => {
    const { u, servidor } = montar({ mesasAbiertas: { [RID]: [3] } });
    await abrirHoja(u);
    const aviso = await within(hoja()).findByRole('alert');
    expect(aviso).toHaveTextContent('Primero cierra la mesa 3');
    expect(aviso).toHaveTextContent('Libérala en Pedidos y regresa aquí. No se ha dado de baja nada.');
    expect(within(hoja()).queryByRole('textbox')).not.toBeInTheDocument();
    expect(within(hoja()).getByRole('link', { name: 'Ir a Pedidos' })).toHaveAttribute('href', '/admin/pedidos');
    expect(pedidas(servidor)).toHaveLength(0);
  });

  // @ac AC-44.5
  it('con varias las nombra todas', async () => {
    const { u } = montar({ mesasAbiertas: { [RID]: [5, 1, 3] } });
    await abrirHoja(u);
    expect(await within(hoja()).findByRole('alert')).toHaveTextContent('Primero cierra las mesas 1, 3 y 5');
    expect(within(hoja()).getByRole('alert')).toHaveTextContent('Libéralas en Pedidos');
  });

  // @ac AC-44.5
  it('una mesa que se abre con la hoja abierta la detiene el servidor', async () => {
    const { u, servidor } = montar({ alSuscribir: TOKEN_RECIENTE });
    await abrirHoja(u);
    await campo();
    servidor.mesas(RID, [2]);
    await escribirYConfirmar(u);
    expect(await within(hoja()).findByText('Primero cierra la mesa 2')).toBeInTheDocument();
    expect(servidor.vivos()).toStrictEqual(['La Ceiba']);
    expect(document.activeElement).toBe(hoja());
  });

  it('si no puede leer las mesas enseña el campo y deja que decida el servidor', async () => {
    const { u, servidor } = montar({ mesasAbiertas: { [RID]: [3] }, alSuscribir: TOKEN_RECIENTE });
    await botonDeSeccion();
    servidor.fallar('mesas', 'sin-red'); // ya pasó la consulta del armazón: ésta es la de la hoja
    await abrirHoja(u);
    await escribirYConfirmar(u);
    expect(await within(hoja()).findByText('Primero cierra la mesa 3')).toBeInTheDocument();
  });

  it('«No, dejarlo abierto» cierra la hoja sin pedir nada', async () => {
    const { u, servidor } = montar({ alSuscribir: TOKEN_RECIENTE });
    await abrirHoja(u);
    await u.type(await campo(), 'La Ceiba');
    await u.click(within(hoja()).getByRole('button', { name: 'No, dejarlo abierto' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(pedidas(servidor)).toHaveLength(0);
  });

  it('mientras se manda no se puede cerrar ni mandar otra vez', async () => {
    const { u, servidor } = montar({ alSuscribir: TOKEN_RECIENTE });
    await abrirHoja(u);
    const soltar = servidor.retener('baja');
    await escribirYConfirmar(u);
    await u.click(confirmar());
    expect(within(hoja()).getByRole('button', { name: 'No, dejarlo abierto' })).toBeDisabled();
    await u.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await act(async () => soltar());
    expect(await tituloCerrado()).toBeInTheDocument();
    expect(pedidas(servidor)).toHaveLength(1);
  });

  // @ac AC-44.11
  it('reabierto hace poco: dice cuándo se puede, en la hora del restaurante', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-12-24T18:00:00Z'));
    const { u, servidor } = montar({ alSuscribir: TOKEN_RECIENTE, reloj: true });
    await abrirHoja(u);
    servidor.fallar('baja', {
      estado: 409,
      codigo: 'REABIERTO_HACE_POCO',
      mensaje: 'Este restaurante se volvió a abrir hace menos de 24 horas.',
      detalles: { puede_desde: '2026-12-26T01:00:00+00:00' },
    });
    await escribirYConfirmar(u);
    expect(await within(hoja()).findByRole('alert')).toHaveTextContent(
      'La volviste a abrir hace poco. Podrás darla de baja mañana a las 19:00.',
    );
  });

  // @ac AC-44.11
  it('cuándo se puede: hoy, mañana, la una, y sin hora si no vino o no se entiende', () => {
    const ahora = new Date('2026-12-24T18:00:00Z'); // 12:00 en la Ciudad de México
    const zona = 'America/Mexico_City';
    expect(cuandoPodra('2026-12-24T23:30:00Z', zona, ahora)).toBe('hoy a las 17:30');
    expect(cuandoPodra('2026-12-25T07:00:00Z', zona, ahora)).toBe('mañana a la 1:00');
    expect(cuandoPodra('2026-12-25T23:59:59.500Z', zona, ahora)).toBe('mañana a las 18:00');
    expect(cuandoPodra('2026-12-28T12:00:00Z', zona, ahora)).toBeNull();
    expect(cuandoPodra(undefined, zona, ahora)).toBeNull();
    expect(cuandoPodra('ayer', zona, ahora)).toBeNull();
    expect(cuandoPodra('2026-12-25T07:00:00Z', 'No/Existe', ahora)).toBeNull();
  });

  // @ac AC-44.11
  it('sin la hora en el error no inventa ninguna', async () => {
    const { u, servidor } = montar({ alSuscribir: TOKEN_RECIENTE });
    await abrirHoja(u);
    servidor.fallar('baja', { estado: 409, codigo: 'REABIERTO_HACE_POCO' });
    await escribirYConfirmar(u);
    const aviso = await within(hoja()).findByRole('alert');
    expect(aviso).toHaveTextContent('La volviste a abrir hace poco. Todavía no puedes darla de baja; inténtalo más tarde.');
    expect(aviso.textContent).not.toMatch(/\d/);
  });

  // @ac AC-44.23
  it('«Descargar mi carta» guarda el archivo con el nombre del servidor y manda el token en la cabecera', async () => {
    const { u, servidor } = montar();
    await abrirHoja(u);
    await u.click(within(hoja()).getByRole('button', { name: 'Descargar mi carta' }));
    await waitFor(() => expect(descargas).toStrictEqual(['carta-la-ceiba.csv']));
    const [pedida] = servidor.de('GET', /carta\.csv$/);
    expect(pedida!.ruta).toBe(`/admin/restaurantes/${RID}/carta.csv`);
    expect(pedida!.token).toBe('token-viejo');
    expect(pedida!.consulta).toBe('');
  });

  it('si la descarga falla lo dice, con lo que hay que esperar', async () => {
    const { u, servidor } = montar();
    await abrirHoja(u);
    servidor.fallar('carta', { estado: 429, codigo: 'DEMASIADAS_PETICIONES', mensaje: 'Vas muy rápido.', espera: 60 });
    await u.click(within(hoja()).getByRole('button', { name: 'Descargar mi carta' }));
    expect(await within(hoja()).findByRole('alert')).toHaveTextContent('Vas muy rápido. Podrás volver a intentarlo en un minuto.');
    expect(descargas).toStrictEqual([]);
  });
});

describe('entrar otra vez (AC-44.3)', () => {
  // @ac AC-44.3
  it('pide entrar otra vez sin sacar a nadie; con Google vuelve a la hoja y sólo se manda si la persona toca', async () => {
    const { u, servidor, proveedor } = montar();
    await abrirHoja(u);
    await escribirYConfirmar(u);
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Entra otra vez' })).toBeInTheDocument());
    expect(document.activeElement).toBe(hoja());
    expect(within(hoja()).getByText(/Sigues en tu panel y todavía no ha cambiado nada/)).toBeInTheDocument();
    expect(proveedor.salir).not.toHaveBeenCalled();
    expect(navegacion()).toBeInTheDocument();
    await u.click(within(hoja()).getByRole('button', { name: 'Entrar con Google' }));
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Dar de baja La Ceiba' })).toBeInTheDocument());
    expect(document.activeElement).toBe(hoja());
    expect(within(hoja()).getByRole('status')).toHaveTextContent('Listo, ya entraste otra vez. Todavía no se ha dado de baja nada.');
    expect(proveedor.entrarOtraVezConGoogle).toHaveBeenCalledOnce();
    expect(pedidas(servidor)).toHaveLength(1); // nada se reenvió solo
    expect(await campo()).toHaveValue('La Ceiba');
    // Un toque pegado al regreso no da la baja; el siguiente, de una persona que ya lo vio, sí.
    await u.click(confirmar());
    expect(pedidas(servidor)).toHaveLength(1);
    await act(() => new Promise((r) => setTimeout(r, ENFRIAMIENTO_DE_LA_BAJA_MS + 50)));
    await u.click(confirmar());
    expect(await tituloCerrado()).toBeInTheDocument();
    expect(pedidas(servidor).map((p) => p.token)).toStrictEqual(['token-viejo', TOKEN_RECIENTE]);
  });

  // @ac AC-44.3
  it.each([
    ['otra-cuenta', 'Esa no es la cuenta de este panel. Entra con ana@ejemplo.mx o pide el enlace a ese correo.'],
    ['cancelado', 'Cerraste la ventana de Google antes de entrar. No cambió nada.'],
    ['ventana-bloqueada', 'Tu navegador no dejó abrir la ventana de Google. Pide el enlace al correo.'],
    ['sin-red', 'No pudimos conectar. Revisa tu conexión e inténtalo de nuevo.'],
  ] as const)('si entrar otra vez falla (%s) sigue en su panel, con su sesión, y no se pide nada', async (codigo, texto) => {
    const { u, servidor, proveedor } = montar();
    proveedor.entrarOtraVezConGoogle.mockRejectedValueOnce(new ErrorAcceso(codigo, 'x'));
    await abrirHoja(u);
    await escribirYConfirmar(u);
    await u.click(await screen.findByRole('button', { name: 'Entrar con Google' }));
    expect(await within(hoja()).findByRole('alert')).toHaveTextContent(texto);
    expect(screen.getByRole('dialog', { name: 'Entra otra vez' })).toBeInTheDocument();
    expect(proveedor.salir).not.toHaveBeenCalled();
    expect(pedidas(servidor)).toHaveLength(1);
    expect(servidor.vivos()).toStrictEqual(['La Ceiba']);
    await u.click(within(hoja()).getByRole('button', { name: 'Ahora no' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Ajustes' })).toBeInTheDocument();
  });

  // @ac AC-44.3
  it('con el enlace por correo manda la vuelta a la baja y no guarda el nombre escrito', async () => {
    const { u, proveedor } = montar();
    await abrirHoja(u);
    await escribirYConfirmar(u, 'la ceiba');
    await u.click(await screen.findByRole('button', { name: 'Enviarme un enlace al correo' }));
    expect(proveedor.enviarEnlace).toHaveBeenCalledWith('ana@ejemplo.mx', `/admin/acceso?baja=${RID}`);
    expect(await within(hoja()).findByRole('status')).toHaveTextContent(
      'Te mandamos un enlace a ana@ejemplo.mx. Ábrelo en este navegador: ahí sigues con la baja. Todavía no ha cambiado nada.',
    );
    expect(document.activeElement).toBe(hoja());
    const guardado = [window.localStorage, window.sessionStorage].flatMap((a) => Object.keys(a).map((k) => `${k}=${a.getItem(k)}`));
    expect(guardado.join()).not.toMatch(/ceiba=|la ceiba/i);
  });

  it('si el enlace no se manda, lo dice y deja volver a intentarlo', async () => {
    const { u, proveedor } = montar();
    proveedor.enviarEnlace.mockRejectedValueOnce(new ErrorAcceso('demasiados-intentos', 'Demasiados intentos. Espera unos minutos.'));
    await abrirHoja(u);
    await escribirYConfirmar(u);
    await u.click(await screen.findByRole('button', { name: 'Enviarme un enlace al correo' }));
    expect(await within(hoja()).findByRole('alert')).toHaveTextContent('Demasiados intentos');
    await u.click(within(hoja()).getByRole('button', { name: 'Enviarme un enlace al correo' }));
    expect(await within(hoja()).findByRole('status')).toHaveTextContent('Te mandamos un enlace');
  });

  // @ac AC-44.3
  it('el enlace vuelve en otra pestaña: entra otra vez, abre la hoja vacía y no manda nada', async () => {
    const { u, servidor, proveedor } = montar({
      enlace: true,
      ruta: `/admin/acceso?baja=${RID}&apiKey=k&oobCode=abc&mode=signIn`,
    });
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Dar de baja La Ceiba' })).toBeInTheDocument(), { timeout: 5000 });
    expect(proveedor.completarEnlaceOtraVez).toHaveBeenCalledOnce();
    expect(proveedor.completarEnlaceOtraVez.mock.calls[0]![0]).toContain('oobCode=abc');
    expect(proveedor.completarEnlace).not.toHaveBeenCalled();
    await waitFor(() => expect(ubicacion()).toBe('/admin/ajustes')); // el router aplica la URL en una transición
    expect(await campo()).toHaveValue('');
    expect(within(hoja()).getByRole('status')).toHaveTextContent('Listo, ya entraste otra vez');
    expect(pedidas(servidor)).toHaveLength(0);
    await escribirYConfirmar(u);
    expect(await tituloCerrado()).toBeInTheDocument();
    expect(pedidas(servidor).map((p) => p.token)).toStrictEqual([TOKEN_RECIENTE]);
  });

  // @ac AC-44.3
  it('un enlace que ya no sirve lo dice y deja volver a la baja sin haber cambiado nada', async () => {
    const { u, servidor, proveedor } = montar({ enlace: true, ruta: `/admin/acceso?baja=${RID}&oobCode=usado&mode=signIn` });
    proveedor.completarEnlaceOtraVez.mockRejectedValueOnce(new ErrorAcceso('enlace-invalido', 'x'));
    expect(await screen.findByRole('alert', undefined, { timeout: 5000 })).toHaveTextContent('Este enlace ya no sirve');
    expect(proveedor.salir).not.toHaveBeenCalled();
    expect(servidor.de('POST', /./)).toHaveLength(0);
    await u.click(screen.getByRole('button', { name: 'Volver a la baja' }));
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Dar de baja La Ceiba' })).toBeInTheDocument(), { timeout: 5000 });
    expect(within(hoja()).queryByRole('status')).not.toBeInTheDocument();
  });

  // @ac AC-44.3
  it('en un navegador sin sesión entra como siempre y aterriza en la hoja', async () => {
    const prov = montar({ enlace: true, alSuscribir: null, ruta: `/admin/acceso?baja=${RID}&oobCode=abc&mode=signIn` });
    prov.proveedor.completarEnlace.mockImplementation(async () => prov.emitir(TOKEN_RECIENTE));
    // La pantalla de acceso también tiene un «Tu correo» antes de reconocer el enlace: se espera al botón.
    const terminar = await screen.findByRole('button', { name: 'Terminar de entrar' }, { timeout: 5000 });
    await prov.u.type(screen.getByLabelText('Tu correo'), 'ana@ejemplo.mx');
    await prov.u.click(terminar);
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Dar de baja La Ceiba' })).toBeInTheDocument(), { timeout: 5000 });
    expect(prov.proveedor.completarEnlaceOtraVez).not.toHaveBeenCalled();
    expect(prov.servidor.de('POST', /./)).toHaveLength(0);
  });

  it('con dos restaurantes, la vuelta del enlace abre el que se quería dar de baja', async () => {
    window.localStorage.setItem(CLAVE_RESTAURANTE, BAR_NORTE.id);
    montar({ enlace: true, restaurantes: [BAR_NORTE, LA_CEIBA], ruta: `/admin/acceso?baja=${RID}&oobCode=a&mode=signIn` });
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Dar de baja La Ceiba' })).toBeInTheDocument(), { timeout: 5000 });
  });

  it('volver a la primera pestaña, ya dada de baja en la otra, no deja el panel viejo', async () => {
    const { u, servidor } = montar();
    await abrirHoja(u);
    await escribirYConfirmar(u);
    await u.click(await screen.findByRole('button', { name: 'Enviarme un enlace al correo' }));
    await within(hoja()).findByRole('status');
    servidor.darDeBaja(RID);
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(await tituloCerrado()).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('sin respuesta no se dice «no se pudo»', () => {
  const textoDeLaPantalla = () => document.body.textContent ?? '';

  it('si la baja se hizo y la respuesta se perdió, relee y la enseña hecha', async () => {
    const { u, servidor } = montar({ alSuscribir: TOKEN_RECIENTE });
    await abrirHoja(u);
    servidor.fallar('baja', 'perdida');
    await escribirYConfirmar(u);
    expect(await tituloCerrado()).toBeInTheDocument();
    expect(pedidas(servidor)).toHaveLength(1);
  });

  it('si no llegó, dice lo que consta y que repetir no la da de baja dos veces', async () => {
    const { u, servidor } = montar({ alSuscribir: TOKEN_RECIENTE });
    await abrirHoja(u);
    servidor.fallar('baja', 'sin-red');
    await escribirYConfirmar(u);
    expect(await within(hoja()).findByRole('alert')).toHaveTextContent(
      'No recibimos respuesta. Por ahora La Ceiba sigue abierta. Si tocas «Dar de baja» otra vez, no pasa dos veces.',
    );
    expect(textoDeLaPantalla()).not.toMatch(/no (se )?pud/i);
    await u.click(confirmar());
    expect(await tituloCerrado()).toBeInTheDocument();
  });

  it('si tampoco se puede leer, dice que no lo sabe', async () => {
    const { u, servidor } = montar({ alSuscribir: TOKEN_RECIENTE });
    await abrirHoja(u);
    servidor.fallar('baja', { estado: 502, codigo: 'ERROR_INTERNO' });
    servidor.fallar('bajas', 'sin-red');
    await escribirYConfirmar(u);
    expect(await within(hoja()).findByRole('alert')).toHaveTextContent(
      'No sabemos si La Ceiba se dio de baja. Revisa tu conexión y toca «Dar de baja» otra vez: no pasa dos veces.',
    );
  });

  it('una petición que no contesta se corta y se relee', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { u, servidor } = montar({ alSuscribir: TOKEN_RECIENTE, reloj: true });
    await abrirHoja(u);
    servidor.fallar('baja', 'colgada');
    await escribirYConfirmar(u);
    const leidas = servidor.de('GET', /^\/admin\/bajas$/).length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PLAZO_MS);
    });
    expect(await within(hoja()).findByRole('alert')).toHaveTextContent('No recibimos respuesta');
    expect(servidor.de('GET', /^\/admin\/bajas$/).length).toBe(leidas + 1);
  });

  it('un rechazo del servidor se enseña con sus palabras', async () => {
    const { u, servidor } = montar({ alSuscribir: TOKEN_RECIENTE });
    await abrirHoja(u);
    servidor.fallar('baja', { estado: 503, codigo: 'SERVICIO_OCUPADO', mensaje: 'Hay otra operación en curso en tu restaurante.' });
    await escribirYConfirmar(u);
    expect(await within(hoja()).findByRole('alert')).toHaveTextContent('Hay otra operación en curso en tu restaurante.');
  });
});

describe('el restaurante dado de baja (AC-44.9)', () => {
  const cerrada = { restaurantes: [], bajas: [bajaDe(LA_CEIBA)] };

  // @ac AC-44.9
  it('al darlo de baja se ve en su lugar, con el foco en el título y sin navegación', async () => {
    window.sessionStorage.setItem(
      CLAVE_ALTA,
      JSON.stringify({ paso: 'mesas', restaurante: LA_CEIBA, mesas: [], equipo: [], menuCreado: true, importacionId: null }),
    );
    const { u } = montar({ alSuscribir: TOKEN_RECIENTE });
    await abrirHoja(u);
    await escribirYConfirmar(u);
    const titulo = await tituloCerrado();
    await waitFor(() => expect(document.activeElement).toBe(titulo));
    expect(navegacion()).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Ajustes' })).not.toBeInTheDocument();
    expect(document.getElementById('app')?.hasAttribute('inert') ?? false).toBe(false);
    expect(window.sessionStorage.getItem(CLAVE_ALTA)).toBeNull();
  });

  // @ac AC-44.9
  it('al abrir el panel dice que está dada de baja y cómo volver, no «Crear mi restaurante»', async () => {
    montar(cerrada);
    await tituloCerrado();
    expect(screen.getByText('Tus datos quedan guardados, sin usarse. Te avisaremos antes de borrarlos.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Volver a abrir' })).toBeInTheDocument();
    expect(screen.getByText('Vuelven los mismos QR, tu carta y los PIN de tu personal.')).toBeInTheDocument();
    expect(screen.getByText('Quizá tengas que autorizar otra vez los teléfonos de tu personal.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Salir' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Crear otro restaurante' })).toHaveAttribute('href', '/admin/alta');
    expect(screen.queryByText('Crear mi restaurante')).not.toBeInTheDocument();
    expect(screen.queryByText('Todavía no tienes un restaurante')).not.toBeInTheDocument();
    expect(navegacion()).not.toBeInTheDocument();
  });

  // @ac AC-44.23
  it('dado de baja se sigue descargando la carta', async () => {
    const { u, servidor } = montar(cerrada);
    await tituloCerrado();
    await u.click(screen.getByRole('button', { name: 'Descargar mi carta' }));
    await waitFor(() => expect(descargas).toStrictEqual(['carta-la-ceiba.csv']));
    expect(servidor.de('GET', /carta\.csv$/)[0]!.ruta).toBe(`/admin/bajas/${cerrada.bajas[0]!.id}/carta.csv`);
  });

  // @ac AC-44.10
  it('«Volver a abrir» regresa al panel con el restaurante de siempre, sin entrar otra vez', async () => {
    const { u, servidor } = montar(cerrada);
    await tituloCerrado();
    const soltar = servidor.retener('reabrir');
    await u.click(screen.getByRole('button', { name: 'Volver a abrir' }));
    await u.click(screen.getByRole('button', { name: 'Volver a abrir' }));
    await act(async () => soltar());
    expect(await screen.findByRole('heading', { name: 'Ajustes' }, { timeout: 5000 })).toBeInTheDocument();
    expect(navegacion()).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'La Ceiba está dada de baja' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(servidor.de('POST', /reabrir$/)).toHaveLength(1);
    expect(servidor.de('POST', /reabrir$/)[0]!.token).toBe('token-viejo');
  });

  it('si reabrió y la respuesta se perdió, relee y entra', async () => {
    const { u, servidor } = montar(cerrada);
    await tituloCerrado();
    servidor.fallar('reabrir', 'perdida');
    await u.click(screen.getByRole('button', { name: 'Volver a abrir' }));
    expect(await screen.findByRole('heading', { name: 'Ajustes' }, { timeout: 5000 })).toBeInTheDocument();
  });

  it('si no llegó, dice que sigue dada de baja; sin poder leer, que no lo sabe', async () => {
    const { u, servidor } = montar(cerrada);
    await tituloCerrado();
    servidor.fallar('reabrir', 'sin-red');
    await u.click(screen.getByRole('button', { name: 'Volver a abrir' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No recibimos respuesta. Por ahora La Ceiba sigue dada de baja. Puedes tocar «Volver a abrir» otra vez.',
    );
    servidor.fallar('reabrir', 'sin-red');
    servidor.fallar('bajas', 'sin-red');
    await u.click(screen.getByRole('button', { name: 'Volver a abrir' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No sabemos si La Ceiba se abrió. Revisa tu conexión y toca «Volver a abrir» otra vez.',
    );
  });

  it('a quien lo apagó Carta (sin baja viva) no se le ofrece volver a abrir', async () => {
    montar({ restaurantes: [], bajas: [] });
    expect(await screen.findByText('Todavía no tienes un restaurante', undefined, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Volver a abrir' })).not.toBeInTheDocument();
  });

  it('si no se pueden leer las bajas no afirma que no hay restaurante', async () => {
    const servidor = crearServidorBajaSimulado(cerrada);
    servidor.fallar('bajas', 'sin-red');
    vi.stubGlobal('fetch', vi.fn(servidor.fetch));
    const prov = crearProveedor();
    const u = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/admin/menu']}>
        <Routes>
          <Route path="/admin/*" element={<AreaOperador fabrica={prov.fabrica} />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText('No pudimos cargar tu panel', undefined, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByText('Todavía no tienes un restaurante')).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await tituloCerrado()).toBeInTheDocument();
  });

  it('con una API de antes (404 en las bajas) el panel sigue como estaba', async () => {
    const servidor = crearServidorBajaSimulado({ restaurantes: [] });
    servidor.fallar('bajas', { estado: 404, codigo: 'RECURSO_NO_ENCONTRADO' });
    vi.stubGlobal('fetch', vi.fn(servidor.fetch));
    const prov = crearProveedor();
    render(
      <MemoryRouter initialEntries={['/admin/menu']}>
        <Routes>
          <Route path="/admin/*" element={<AreaOperador fabrica={prov.fabrica} />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText('Todavía no tienes un restaurante', undefined, { timeout: 5000 })).toBeInTheDocument();
  });

  it('con varios, el selector sigue, los demás funcionan y la dada de baja se distingue', async () => {
    window.localStorage.setItem(CLAVE_RESTAURANTE, RID);
    const { u } = montar({ restaurantes: [BAR_NORTE], bajas: [bajaDe(LA_CEIBA)] });
    await tituloCerrado();
    expect(navegacion()).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: /La Ceiba/ }));
    await u.click(within(hoja()).getByRole('button', { name: /^Bar Norte/ }));
    expect(await screen.findByRole('heading', { name: 'Ajustes' }, { timeout: 5000 })).toBeInTheDocument();
    expect(navegacion()).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: /^Bar Norte/ }));
    expect(within(hoja()).getByRole('button', { name: /La Ceiba.*de baja/ })).toBeInTheDocument();
  });

  it.each([
    ['del dado de baja se olvida', LA_CEIBA, false],
    ['de otro restaurante se conserva', BAR_NORTE, true],
  ])('«Crear otro restaurante»: el asistente a medias %s', async (_caso, deQuien, queda) => {
    window.localStorage.setItem(CLAVE_RESTAURANTE, RID);
    const progreso = { paso: 'mesas', restaurante: deQuien, mesas: [], equipo: [], menuCreado: true, importacionId: null };
    window.sessionStorage.setItem(CLAVE_ALTA, JSON.stringify(progreso));
    const { u } = montar(cerrada);
    await tituloCerrado();
    await u.click(screen.getByRole('link', { name: 'Crear otro restaurante' }));
    await waitFor(() => expect(ubicacion()).toBe('/admin/alta'));
    expect(window.localStorage.getItem(CLAVE_RESTAURANTE)).toBeNull();
    expect(window.sessionStorage.getItem(CLAVE_ALTA) !== null).toBe(queda);
  });
});

describe('ningún texto de la baja ofrece pedir el borrado ni promete cuándo (AC-44.6)', () => {
  const vigilar = () => {
    const texto = document.body.textContent ?? '';
    expect(texto).not.toMatch(/[\w.+-]+@(?!ejemplo)[\w-]+\.\w+/); // ningún correo a dónde escribir
    expect(texto).not.toMatch(/escr[ií]benos|solicit|pedir (que|el) borr|borrado|se borr[óo]/i);
    expect(texto).not.toMatch(/\b\d+ (días|semanas|meses|años)\b|\d{1,2} de (enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)/i);
  };

  // @ac AC-44.6
  it('en la hoja, en todos sus pasos', async () => {
    const { u, servidor } = montar({ mesasAbiertas: { [RID]: [3] } });
    await abrirHoja(u);
    await within(hoja()).findByRole('alert');
    vigilar();
    await u.click(within(hoja()).getByRole('button', { name: 'No, dejarlo abierto' }));
    servidor.mesas(RID, []);
    await abrirHoja(u);
    await campo();
    vigilar();
    await escribirYConfirmar(u);
    await screen.findByRole('button', { name: 'Entrar con Google' });
    vigilar();
    await u.click(screen.getByRole('button', { name: 'Enviarme un enlace al correo' }));
    await within(hoja()).findByRole('status');
    vigilar();
  });

  // @ac AC-44.6 AC-44.9
  it('en la pantalla del restaurante dado de baja', async () => {
    montar({ restaurantes: [], bajas: [bajaDe(LA_CEIBA)] });
    await tituloCerrado();
    vigilar();
    expect(document.body.textContent).not.toContain('@');
  });
});
