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
import { ErrorAcceso, GOOGLE_TARDA, type AlCambiarSesion, type ProveedorAcceso } from './acceso/proveedor';
import { SesionProvider, useSesion, type ContextoSesion, type FabricaProveedor } from './acceso/Sesion';
import { CLAVE_ALTA, CLAVE_RESTAURANTE } from './almacen';
import { ENFRIAMIENTO_DE_LA_BAJA_MS } from './ajustes/HojaBaja';
import { cuandoPodra } from './ajustes/textosBaja';
import { PLAZO_MS } from './gestion/plazo';

const USUARIO = { correo: 'ana@ejemplo.mx', nombre: 'Ana' };
const RID = LA_CEIBA.id;
/** La misma en la hoja, en la pantalla de después y en el correo (`tests/unit/test_frase_de_la_baja.py`). */
const QUE_PASA_CON_TUS_DATOS =
  'Tus datos quedan guardados, sin usarse. El PDF de tu carta se borra solo, a los 90 días como mucho; de lo demás te avisaremos antes de borrarlo.';

/** El SDK simulado. Entrar otra vez deja un token reciente, como `auth_time` al reautenticar. */
function crearProveedor(opciones: { enlace?: boolean; alSuscribir?: string | null; prepararGoogle?: () => Promise<boolean> } = {}) {
  let alCambiar: AlCambiarSesion = () => {};
  const emitir = (token: string | null, usuario = USUARIO) => alCambiar(token ? usuario : null, token);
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
    ...(opciones.prepararGoogle && { prepararGoogle: opciones.prepararGoogle }),
  } satisfies ProveedorAcceso;
  return { proveedor: p, fabrica: (async () => p) as FabricaProveedor, emitir };
}

function Ubicacion() {
  const l = useLocation();
  return <span data-testid="ubicacion">{`${l.pathname}${l.search}`}</span>;
}
const ubicacion = () => screen.getByTestId('ubicacion').textContent;

function montar(
  opciones: OpcionesBajaSimulada & { ruta?: string; enlace?: boolean; alSuscribir?: string | null; reloj?: boolean; prepararGoogle?: () => Promise<boolean> } = {},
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
const tituloCerrado = () => screen.findByRole('heading', { name: 'La Ceiba está de baja' }, { timeout: 5000 });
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
    expect(within(hoja()).getByText(QUE_PASA_CON_TUS_DATOS)).toBeInTheDocument();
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
      'Volviste a abrir hace poco. Podrás dar la baja mañana a las 19:00.',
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
    expect(aviso).toHaveTextContent('Volviste a abrir hace poco. Todavía no puedes dar la baja; inténtalo más tarde.');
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
    const ahora = Date.now();
    const reloj = vi.spyOn(Date, 'now').mockReturnValue(ahora);
    await u.click(within(hoja()).getByRole('button', { name: 'Entrar con Google' }));
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Dar de baja La Ceiba' })).toBeInTheDocument());
    expect(document.activeElement).toBe(hoja());
    expect(within(hoja()).getByRole('status')).toHaveTextContent('Listo, ya entraste otra vez. Todavía no se ha dado de baja nada.');
    expect(proveedor.entrarOtraVezConGoogle).toHaveBeenCalledOnce();
    expect(pedidas(servidor)).toHaveLength(1); // nada se reenvió solo
    expect(await campo()).toHaveValue('La Ceiba');
    // Un toque pegado al regreso no da la baja; el siguiente, de una persona que ya lo vio, sí.
    reloj.mockReturnValue(ahora + ENFRIAMIENTO_DE_LA_BAJA_MS - 1);
    await u.click(confirmar());
    expect(pedidas(servidor)).toHaveLength(1);
    reloj.mockReturnValue(ahora + ENFRIAMIENTO_DE_LA_BAJA_MS);
    await u.click(confirmar());
    expect(await tituloCerrado()).toBeInTheDocument();
    expect(pedidas(servidor).map((p) => p.token)).toStrictEqual(['token-viejo', TOKEN_RECIENTE]);
  });

  it('mientras Google se prepara su botón espera: tocarlo antes haría que el navegador bloqueara la ventana (T-4.42)', async () => {
    let terminar = () => {};
    const { u, proveedor } = montar({ prepararGoogle: () => new Promise<boolean>((listo) => (terminar = () => listo(false))) });
    await abrirHoja(u);
    await escribirYConfirmar(u);
    const google = await screen.findByRole('button', { name: 'Entrar con Google' });
    await u.click(google);
    expect(proveedor.entrarOtraVezConGoogle).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Enviarme un enlace al correo' })).toBeEnabled();
    expect(screen.queryByText(GOOGLE_TARDA)).toBeNull();
    // Aunque Google falle o no conteste: el botón se suelta y se dice la otra forma.
    await act(async () => terminar());
    expect(screen.getByText(GOOGLE_TARDA)).toBeInTheDocument();
    await u.click(google);
    expect(proveedor.entrarOtraVezConGoogle).toHaveBeenCalledOnce();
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
    await waitFor(() => expect(ubicacion()).toBe('/admin/acceso'));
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
      'No recibimos respuesta. Por ahora La Ceiba sigue funcionando. Si tocas «Dar de baja» otra vez, no pasa dos veces.',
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
  it('al abrir el panel dice que está de baja y cómo volver, no «Crear mi restaurante»', async () => {
    montar(cerrada);
    await tituloCerrado();
    expect(screen.getByText(QUE_PASA_CON_TUS_DATOS)).toBeInTheDocument();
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
    expect(screen.queryByRole('heading', { name: 'La Ceiba está de baja' })).not.toBeInTheDocument();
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
      'No recibimos respuesta. Por ahora La Ceiba sigue de baja. Puedes tocar «Volver a abrir» otra vez.',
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

describe('ningún texto de la baja ofrece pedir el borrado ni promete otro cuándo que el del PDF (AC-44.6)', () => {
  const vigilar = () => {
    const texto = (document.body.textContent ?? '').split(QUE_PASA_CON_TUS_DATOS).join('');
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

// ---------------------------------------------------------------------------------------------------------------------
// Ronda de revisión de T-4.48
// ---------------------------------------------------------------------------------------------------------------------

type Servidor = ReturnType<typeof crearServidorBajaSimulado>;
const dosDeBaja = { restaurantes: [], bajas: [bajaDe(LA_CEIBA, 1), bajaDe(BAR_NORTE, 2)] };
const vuelveALaPestana = () => act(async () => void document.dispatchEvent(new Event('visibilitychange')));
const vuelveLaRed = () => act(async () => void window.dispatchEvent(new Event('online')));
const lecturasDeBajas = (s: Servidor) => s.de('GET', /^\/admin\/bajas$/).length;
const ajustes = () => screen.findByRole('heading', { name: 'Ajustes' }, { timeout: 5000 });
const botonDeAbajo = () => within(hoja()).getByText(/^(Cerrar|No, dejarlo abierto)$/).closest('button')!;
const pasa = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

/** Pide la baja y la red se corta: ni llegó la respuesta ni, al releer, consta. */
async function perderLaBaja(opciones: Parameters<typeof montar>[0] = {}) {
  const m = montar({ alSuscribir: TOKEN_RECIENTE, ...opciones });
  await abrirHoja(m.u);
  m.servidor.fallar('baja', 'sin-red');
  await escribirYConfirmar(m.u);
  await within(hoja()).findByRole('alert');
  return m;
}

/** Cambia de restaurante con el selector de la cabecera. */
async function cambiarA(u: ReturnType<typeof userEvent.setup>, desde: string, a: string) {
  await u.click(screen.getByRole('button', { name: new RegExp(`^${desde}`) }));
  await u.click(within(hoja()).getByRole('button', { name: new RegExp(`^${a}`) }));
}

describe('la baja sale sólo al tocar «Dar de baja»', () => {
  // @ac AC-44.4
  it('Enter (o «Ir» del teclado) no la manda', async () => {
    const { u, servidor } = montar({ alSuscribir: TOKEN_RECIENTE });
    await abrirHoja(u);
    await u.type(await campo(), 'La Ceiba{Enter}');
    expect(pedidas(servidor)).toHaveLength(0);
    expect(servidor.vivos()).toStrictEqual(['La Ceiba']);
    expect(confirmar()).toHaveAttribute('type', 'button');
  });
});

describe('con la respuesta perdida el panel sigue atento', () => {
  it('el botón de abajo dice «Cerrar», y al cerrar la hoja se relee: la baja que llegó tarde se ve', async () => {
    const { u, servidor } = await perderLaBaja();
    expect(botonDeAbajo()).toHaveTextContent('Cerrar');
    servidor.darDeBaja(RID); // el servidor confirmó después de que este teléfono releyó
    await u.click(botonDeAbajo());
    expect(await tituloCerrado()).toBeInTheDocument();
  });

  it.each([
    ['vuelve la red', vuelveLaRed],
    ['se vuelve a la pestaña', vuelveALaPestana],
  ])('cuando %s, relee', async (_caso, disparar) => {
    const { servidor } = await perderLaBaja();
    servidor.darDeBaja(RID);
    await disparar();
    expect(await tituloCerrado()).toBeInTheDocument();
  });

  it('si tampoco se pudo leer, igual se queda atento', async () => {
    const { u, servidor } = montar({ alSuscribir: TOKEN_RECIENTE });
    await abrirHoja(u);
    servidor.fallar('baja', 'sin-red');
    servidor.fallar('bajas', 'sin-red');
    await escribirYConfirmar(u);
    await within(hoja()).findByRole('alert');
    expect(botonDeAbajo()).toHaveTextContent('Cerrar');
    servidor.darDeBaja(RID);
    await vuelveLaRed();
    expect(await tituloCerrado()).toBeInTheDocument();
  });

  it('con un rechazo claro del servidor el botón sigue diciendo «No, dejarlo abierto» y no se pregunta nada', async () => {
    const { u, servidor } = montar({ alSuscribir: TOKEN_RECIENTE });
    await abrirHoja(u);
    await escribirYConfirmar(u, 'otra cosa');
    await within(hoja()).findByRole('alert');
    expect(botonDeAbajo()).toHaveTextContent('No, dejarlo abierto');
    const leidas = lecturasDeBajas(servidor);
    await vuelveLaRed();
    await vuelveALaPestana();
    expect(lecturasDeBajas(servidor)).toBe(leidas);
  });

  it('deja de preguntar cuando una lectura posterior a 30 s de la petición contesta que no la hay', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { servidor } = await perderLaBaja({ reloj: true });
    await pasa(10_000);
    let leidas = lecturasDeBajas(servidor);
    await vuelveLaRed();
    expect(lecturasDeBajas(servidor)).toBe(leidas + 1);
    expect(botonDeAbajo()).toHaveTextContent('Cerrar');
    await pasa(30_000);
    servidor.fallar('bajas', 'sin-red'); // sin respuesta no se sabe: sigue atento
    await vuelveLaRed();
    expect(botonDeAbajo()).toHaveTextContent('Cerrar');
    await vuelveLaRed();
    await waitFor(() => expect(botonDeAbajo()).toHaveTextContent('No, dejarlo abierto'));
    leidas = lecturasDeBajas(servidor);
    await vuelveLaRed();
    expect(lecturasDeBajas(servidor)).toBe(leidas);
  });

  it('los 30 s cuentan desde la última petición', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { u, servidor } = await perderLaBaja({ reloj: true });
    await pasa(20_000);
    servidor.fallar('baja', 'sin-red');
    await u.click(confirmar());
    await waitFor(() => expect(pedidas(servidor)).toHaveLength(2));
    await pasa(20_000); // 40 s desde la primera, 20 desde la última
    await vuelveLaRed();
    expect(botonDeAbajo()).toHaveTextContent('Cerrar');
  });

  it('con el enlace pedido sigue preguntando después de los 30 s: la baja puede salir de la otra pestaña', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { u, servidor } = montar({ reloj: true });
    await abrirHoja(u);
    await escribirYConfirmar(u);
    await u.click(await screen.findByRole('button', { name: 'Enviarme un enlace al correo' }));
    await u.click(await within(hoja()).findByRole('button', { name: 'Entendido' }));
    await abrirHoja(u); // cambia de idea y entra con Google
    await escribirYConfirmar(u);
    await u.click(await screen.findByRole('button', { name: 'Entrar con Google' }));
    await screen.findByRole('dialog', { name: 'Dar de baja La Ceiba' });
    await pasa(ENFRIAMIENTO_DE_LA_BAJA_MS);
    servidor.fallar('baja', 'sin-red');
    await u.click(confirmar());
    await within(hoja()).findByRole('alert');
    await pasa(31_000);
    await vuelveLaRed();
    await waitFor(() => expect(botonDeAbajo()).toHaveTextContent('No, dejarlo abierto')); // esa petición ya no llegó
    servidor.darDeBaja(RID); // en la pestaña del enlace
    await vuelveALaPestana();
    expect(await tituloCerrado()).toBeInTheDocument();
  });

  it('sin mirar la pestaña no pregunta', async () => {
    const { servidor } = await perderLaBaja();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const leidas = lecturasDeBajas(servidor);
    await vuelveALaPestana();
    expect(lecturasDeBajas(servidor)).toBe(leidas);
  });

  it('una baja de antes de otro restaurante no mueve el panel', async () => {
    const { servidor } = await perderLaBaja({ bajas: [bajaDe(BAR_NORTE, 2)] });
    const leidas = lecturasDeBajas(servidor);
    await vuelveLaRed();
    expect(lecturasDeBajas(servidor)).toBe(leidas + 1);
    expect(screen.getByRole('dialog', { name: 'Dar de baja La Ceiba' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Bar Norte está de baja' })).not.toBeInTheDocument();
  });

  it('no saca a nadie del restaurante que está mirando: la lista se pone al día y la pantalla se queda', async () => {
    const { u, servidor } = await perderLaBaja({ restaurantes: [LA_CEIBA, BAR_NORTE] });
    await u.click(botonDeAbajo());
    await cambiarA(u, 'La Ceiba', 'Bar Norte');
    await u.type(screen.getByLabelText('Teléfono'), '555');
    const escrito = screen.getByLabelText<HTMLInputElement>('Teléfono').value;
    servidor.darDeBaja(RID);
    await vuelveLaRed();
    await u.click(screen.getByRole('button', { name: /^Bar Norte/ }));
    expect(await within(hoja()).findByRole('button', { name: /La Ceiba.*de baja/ })).toBeInTheDocument();
    expect(screen.getByLabelText('Teléfono')).toHaveValue(escrito);
    expect(screen.queryByRole('heading', { name: 'La Ceiba está de baja' })).not.toBeInTheDocument();
  });
});

describe('las bajas no detienen el panel de quien tiene restaurantes', () => {
  it.each([
    ['sin red', 'sin-red'],
    ['con un 500', { estado: 500, codigo: 'ERROR_INTERNO' }],
    ['con un 429', { estado: 429, codigo: 'DEMASIADAS_PETICIONES' }],
    ['sin contestar', 'colgada'],
  ] as const)('/admin/bajas %s: el panel se pinta igual', async (_caso, fallo) => {
    const { servidor } = montar();
    servidor.fallar('bajas', fallo);
    expect(await ajustes()).toBeInTheDocument();
    expect(screen.queryByText('Preparando tu panel…')).not.toBeInTheDocument();
    expect(navegacion()).toBeInTheDocument();
  });

  it('las bajas se suman al llegar, sin volver a montar la pantalla', async () => {
    const { u, servidor } = montar({ restaurantes: [BAR_NORTE], bajas: [bajaDe(LA_CEIBA)] });
    const soltar = servidor.retener('bajas');
    await ajustes();
    await u.type(screen.getByLabelText('Teléfono'), '555');
    const campoDeTelefono = screen.getByLabelText<HTMLInputElement>('Teléfono');
    await act(async () => soltar());
    await u.click(await screen.findByRole('button', { name: /^Bar Norte/ }));
    expect(within(hoja()).getByRole('button', { name: /La Ceiba.*de baja/ })).toBeInTheDocument();
    expect(screen.getByLabelText('Teléfono')).toBe(campoDeTelefono);
  });

  it('la baja que se da mientras la primera lectura viene en camino no se pierde al llegar', async () => {
    const { u, servidor } = montar({ alSuscribir: TOKEN_RECIENTE });
    const soltar = servidor.retener('bajas');
    await abrirHoja(u);
    await escribirYConfirmar(u);
    await tituloCerrado();
    await act(async () => soltar());
    await act(async () => {});
    expect(await tituloCerrado()).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Volver a abrir' })).toBeInTheDocument();
  });

  it('si no se pueden leer y el elegido no está abierto, no salta a otro restaurante: error y «Reintentar»', async () => {
    window.localStorage.setItem(CLAVE_RESTAURANTE, RID);
    const { u, servidor } = montar({ restaurantes: [BAR_NORTE], bajas: [bajaDe(LA_CEIBA)] });
    servidor.fallar('bajas', 'sin-red');
    expect(await screen.findByText('No pudimos cargar tu panel', undefined, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Ajustes' })).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await tituloCerrado()).toBeInTheDocument();
  });

  it('«Volver a abrir» no espera a las bajas para volver al panel, ni lo repinta al vencer su plazo', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { u, servidor } = montar({ restaurantes: [], bajas: [bajaDe(LA_CEIBA)], reloj: true });
    await tituloCerrado();
    servidor.fallar('bajas', 'colgada');
    await u.click(screen.getByRole('button', { name: 'Volver a abrir' }));
    await ajustes();
    const campoDeTelefono = screen.getByLabelText('Teléfono');
    await pasa(PLAZO_MS * 2);
    expect(screen.getByLabelText('Teléfono')).toBe(campoDeTelefono);
  });
});

describe('la pantalla del dado de baja no se queda atrás', () => {
  const cerrada = { restaurantes: [], bajas: [bajaDe(LA_CEIBA)] };

  it.each([
    ['vuelve la red', vuelveLaRed],
    ['se vuelve a la pestaña', vuelveALaPestana],
  ])('lo reabrieron en otro lado: cuando %s, entra', async (_caso, disparar) => {
    const { servidor } = montar(cerrada);
    await tituloCerrado();
    servidor.reabrir(cerrada.bajas[0]!.id);
    await disparar();
    expect(await ajustes()).toBeInTheDocument();
    expect(screen.getByText('La Ceiba ya está funcionando')).toBeInTheDocument();
  });

  it('si «Descargar mi carta» contesta 404 es que ya no está de baja: relee', async () => {
    const { u, servidor } = montar(cerrada);
    await tituloCerrado();
    servidor.reabrir(cerrada.bajas[0]!.id);
    await u.click(screen.getByRole('button', { name: 'Descargar mi carta' }));
    expect(await ajustes()).toBeInTheDocument();
    expect(descargas).toStrictEqual([]);
  });

  // @ac AC-44.10
  it('lo reabrieron en otro teléfono y aquí se toca «Volver a abrir»: entra, sin error', async () => {
    const { u, servidor } = montar(cerrada);
    await tituloCerrado();
    servidor.reabrir(cerrada.bajas[0]!.id);
    await u.click(screen.getByRole('button', { name: 'Volver a abrir' }));
    expect(await ajustes()).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // @ac AC-44.2
  it('a un gerente de un restaurante dado de baja no se le enseña ni se le ofrece volver a abrir', async () => {
    montar({ dueno: false, restaurantes: [], bajas: [bajaDe(LA_CEIBA)] });
    expect(await screen.findByText('Todavía no tienes un restaurante', undefined, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Volver a abrir' })).not.toBeInTheDocument();
  });

  // @ac AC-44.10
  it('al volver a abrir lo anuncia y el foco va al título de la pantalla que queda', async () => {
    const { u } = montar(cerrada);
    await tituloCerrado();
    await u.click(screen.getByRole('button', { name: 'Volver a abrir' }));
    const titulo = await ajustes();
    await waitFor(() => expect(document.activeElement).toBe(titulo));
    await waitFor(() => expect(screen.getByText('La Ceiba ya está funcionando').closest('[role="status"]')).not.toBeNull());
    await u.click(screen.getByRole('link', { name: 'Mesas' }));
    await waitFor(() => expect(screen.queryByText('La Ceiba ya está funcionando')).not.toBeInTheDocument());
  });

  // Personal es la única sección que ninguna otra prueba de aquí abre: su trozo todavía no ha llegado al volver a abrir.
  it('si la pantalla que queda tarda en llegar, el foco va a su título cuando llega', async () => {
    const { u } = montar({ ...cerrada, ruta: '/admin/personal' });
    await tituloCerrado();
    await u.click(screen.getByRole('button', { name: 'Volver a abrir' }));
    const titulo = await screen.findByRole('heading', { name: 'Personal' }, { timeout: 5000 });
    await waitFor(() => expect(document.activeElement).toBe(titulo));
  });

  it.each([
    ['abierto', { restaurantes: [BAR_NORTE], bajas: [bajaDe(LA_CEIBA)] }],
    ['dado de baja', { restaurantes: [], bajas: [bajaDe(LA_CEIBA, 1), bajaDe(BAR_NORTE, 2)] }],
  ])('el anuncio se olvida al mirar otro restaurante (%s): al regresar ya no sale', async (_caso, opciones) => {
    window.localStorage.setItem(CLAVE_RESTAURANTE, RID);
    const { u } = montar(opciones);
    await tituloCerrado();
    await u.click(screen.getByRole('button', { name: 'Volver a abrir' }));
    await screen.findByText('La Ceiba ya está funcionando', undefined, { timeout: 5000 });
    await cambiarA(u, 'La Ceiba', 'Bar Norte');
    await cambiarA(u, 'Bar Norte', 'La Ceiba');
    await ajustes();
    expect(screen.queryByText('La Ceiba ya está funcionando')).not.toBeInTheDocument();
  });

  it('reabrir bien y que falle la relectura lleva a «No pudimos cargar tu panel»', async () => {
    const { u, servidor } = montar(cerrada);
    await tituloCerrado();
    servidor.fallar('restaurantes', 'sin-red', 'sin-red');
    await u.click(screen.getByRole('button', { name: 'Volver a abrir' }));
    expect(await screen.findByText('No pudimos cargar tu panel', undefined, { timeout: 5000 })).toBeInTheDocument();
  });

  it('un 404 al reabrir cambia la pantalla: lo que se veía ya no era verdad', async () => {
    const { u, servidor } = montar(cerrada);
    await tituloCerrado();
    servidor.reabrir(cerrada.bajas[0]!.id);
    servidor.fallar('reabrir', { estado: 404, codigo: 'RECURSO_NO_ENCONTRADO' });
    await u.click(screen.getByRole('button', { name: 'Volver a abrir' }));
    expect(await ajustes()).toBeInTheDocument();
  });

  it('reabrir sin respuesta se corta a los 15 s', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { u, servidor } = montar({ ...cerrada, reloj: true });
    await tituloCerrado();
    servidor.fallar('reabrir', 'colgada');
    await u.click(screen.getByRole('button', { name: 'Volver a abrir' }));
    await pasa(PLAZO_MS);
    expect(await screen.findByRole('alert')).toHaveTextContent('No recibimos respuesta');
  });

  it('con dos de baja, la respuesta perdida al reabrir una entra a sus Ajustes', async () => {
    window.localStorage.setItem(CLAVE_RESTAURANTE, RID);
    const { u, servidor } = montar(dosDeBaja);
    await tituloCerrado();
    servidor.fallar('reabrir', 'perdida');
    await u.click(screen.getByRole('button', { name: 'Volver a abrir' }));
    expect(await ajustes()).toBeInTheDocument();
    expect(servidor.vivos()).toStrictEqual(['La Ceiba']);
  });

  it('con dos de baja y ninguna elegida, si reabrieron las dos en otro lado entra a la que se miraba', async () => {
    const { servidor } = montar(dosDeBaja);
    await tituloCerrado();
    servidor.reabrir(dosDeBaja.bajas[1]!.id); // Bar Norte queda primero en la lista
    servidor.reabrir(dosDeBaja.bajas[0]!.id);
    await vuelveLaRed();
    expect(await screen.findByText('La Ceiba ya está funcionando', undefined, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^La Ceiba/ })).toBeInTheDocument();
  });

  it('con dos de baja, el fallo de una no se arrastra a la otra', async () => {
    window.localStorage.setItem(CLAVE_RESTAURANTE, RID);
    const { u, servidor } = montar(dosDeBaja);
    await tituloCerrado();
    servidor.fallar('reabrir', 'sin-red');
    await u.click(screen.getByRole('button', { name: 'Volver a abrir' }));
    await screen.findByRole('alert');
    await cambiarA(u, 'La Ceiba', 'Bar Norte');
    expect(await screen.findByRole('heading', { name: 'Bar Norte está de baja' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('con dos restaurantes', () => {
  // @ac AC-44.9
  it('al dar de baja uno, sin nada recordado, se queda mirando ése y el otro sigue', async () => {
    const { u, servidor } = montar({ restaurantes: [LA_CEIBA, BAR_NORTE], alSuscribir: TOKEN_RECIENTE });
    await abrirHoja(u);
    await escribirYConfirmar(u);
    expect(await tituloCerrado()).toBeInTheDocument();
    expect(pedidas(servidor)[0]!.ruta).toBe(`/admin/restaurantes/${RID}/baja`);
    expect(servidor.vivos()).toStrictEqual(['Bar Norte']);
  });

  it('la baja de antes de otro no prueba la de éste tras un «sin respuesta»', async () => {
    await perderLaBaja({ bajas: [bajaDe(BAR_NORTE, 2)] });
    expect(within(hoja()).getByRole('alert')).toHaveTextContent('Por ahora La Ceiba sigue funcionando');
    expect(screen.queryByRole('heading', { name: 'Bar Norte está de baja' })).not.toBeInTheDocument();
  });

  it('«?baja=» de uno ya dado de baja, con otro abierto, enseña el dado de baja; reabrirlo no hace saltar la hoja', async () => {
    const { u } = montar({ restaurantes: [BAR_NORTE], bajas: [bajaDe(LA_CEIBA)], ruta: `/admin/ajustes?baja=${RID}` });
    await tituloCerrado();
    await waitFor(() => expect(ubicacion()).toBe('/admin/ajustes'));
    await u.click(screen.getByRole('button', { name: 'Volver a abrir' }));
    await ajustes();
    await act(async () => {});
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('«?baja=» se aplica una sola vez: después se puede mirar otro y guardar ahí', async () => {
    const { u, servidor } = montar({ dueno: false, restaurantes: [LA_CEIBA, BAR_NORTE], ruta: `/admin/ajustes?baja=${RID}` });
    await ajustes();
    await u.click(await screen.findByRole('button', { name: /^La Ceiba/ }));
    await u.click(within(hoja()).getByRole('button', { name: /^Bar Norte/ }));
    await u.type(screen.getByLabelText('Teléfono'), '555');
    await u.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(servidor.de('PATCH', /./)).toHaveLength(1));
    await act(async () => {});
    expect(screen.getByRole('button', { name: /^Bar Norte/ })).toBeInTheDocument();
  });
});

describe('ningún texto de la baja supone el género del nombre', () => {
  const GENERO = /dada|abierta| la apagas|darla/i;
  const sinGenero = (...elementos: Element[]) => {
    for (const el of elementos) expect(el.textContent).not.toMatch(GENERO);
  };

  // @ac AC-44.9
  it('con «Bar Norte»: la sección, la hoja, sus mensajes y la pantalla', async () => {
    const { u, servidor } = montar({ restaurantes: [BAR_NORTE], alSuscribir: TOKEN_RECIENTE });
    const boton = await screen.findByRole('button', { name: 'Dar de baja Bar Norte' }, { timeout: 5000 });
    sinGenero(boton.closest('section')!);
    await u.click(boton);
    const escrito = await within(hoja()).findByLabelText('Para confirmar, escribe el nombre: Bar Norte');
    await u.type(escrito, 'Bar Norte');
    sinGenero(hoja());
    const tocar = () => u.click(confirmar());
    servidor.fallar('baja', { estado: 409, codigo: 'REABIERTO_HACE_POCO' });
    await tocar();
    await within(hoja()).findByRole('alert');
    sinGenero(hoja());
    servidor.fallar('baja', 'sin-red');
    await tocar();
    await within(hoja()).findByText(/sigue funcionando/);
    sinGenero(hoja());
    await tocar();
    expect(await screen.findByRole('heading', { name: 'Bar Norte está de baja' })).toBeInTheDocument();
    sinGenero(document.body);
    servidor.fallar('reabrir', 'sin-red');
    await u.click(screen.getByRole('button', { name: 'Volver a abrir' }));
    await screen.findByRole('alert');
    sinGenero(document.body);
  });
});

describe('ningún estado ofrece el borrado ni promete otro plazo que el del PDF (AC-44.6)', () => {
  const PROHIBIDO = /borr|elimin|supri|escr[ií]b(e|enos)|av[ií]sanos|cont[aá]ct|en (un|una) (d[ií]a|semana|mes|año)/i;
  /** Las dos frases legítimas se quitan antes de buscar. */
  const sinPromesas = (el: Element) => {
    const texto = (el.textContent ?? '').split(QUE_PASA_CON_TUS_DATOS).join('').split('escribe el nombre').join('');
    expect(texto).not.toMatch(PROHIBIDO);
    expect(texto).not.toMatch(/[\w.+-]+@(?!ejemplo)[\w-]+\.\w+/);
  };

  type Montado = ReturnType<typeof montar>;
  const conFalloDeBaja =
    (...fallos: Parameters<Servidor['fallar']>[1][]) =>
    async ({ u, servidor }: Montado) => {
      servidor.fallar('baja', ...fallos);
      await escribirYConfirmar(u);
      await within(hoja()).findByRole('alert');
    };
  const conGoogleQueFalla =
    (codigo: ConstructorParameters<typeof ErrorAcceso>[0]) =>
    async ({ u, proveedor }: Montado) => {
      proveedor.entrarOtraVezConGoogle.mockRejectedValueOnce(new ErrorAcceso(codigo, 'x'));
      await escribirYConfirmar(u);
      await u.click(await screen.findByRole('button', { name: 'Entrar con Google' }));
      await within(hoja()).findByRole('alert');
    };

  // @ac AC-44.6
  it.each<[string, string, (m: Montado) => Promise<void>]>([
    ['sin respuesta', TOKEN_RECIENTE, conFalloDeBaja('sin-red')],
    [
      'sin saber si quedó',
      TOKEN_RECIENTE,
      async (m) => {
        m.servidor.fallar('bajas', 'sin-red');
        await conFalloDeBaja({ estado: 502, codigo: 'ERROR_INTERNO' })(m);
      },
    ],
    ['reabierto hace poco', TOKEN_RECIENTE, conFalloDeBaja({ estado: 409, codigo: 'REABIERTO_HACE_POCO' })],
    ['otro nombre', TOKEN_RECIENTE, async ({ u }) => {
      await escribirYConfirmar(u, 'otro');
      await within(hoja()).findByRole('alert');
    }],
    ['servicio ocupado', TOKEN_RECIENTE, conFalloDeBaja({ estado: 503, codigo: 'SERVICIO_OCUPADO', mensaje: 'Hay otra operación en curso en tu restaurante. Inténtalo de nuevo en un momento.' })],
    ['otra cuenta', 'token-viejo', conGoogleQueFalla('otra-cuenta')],
    ['ventana cerrada', 'token-viejo', conGoogleQueFalla('cancelado')],
    ['ventana bloqueada', 'token-viejo', conGoogleQueFalla('ventana-bloqueada')],
    ['Google sin red', 'token-viejo', conGoogleQueFalla('sin-red')],
    ['cuenta deshabilitada', 'token-viejo', conGoogleQueFalla('cuenta-deshabilitada')],
    ['otro fallo de Google', 'token-viejo', conGoogleQueFalla('otro')],
    [
      'el enlace no salió',
      'token-viejo',
      async ({ u, proveedor }) => {
        proveedor.enviarEnlace.mockRejectedValueOnce(new ErrorAcceso('demasiados-intentos', 'x'));
        await escribirYConfirmar(u);
        await u.click(await screen.findByRole('button', { name: 'Enviarme un enlace al correo' }));
        await within(hoja()).findByRole('alert');
      },
    ],
    [
      'la descarga falló',
      TOKEN_RECIENTE,
      async ({ u, servidor }) => {
        servidor.fallar('carta', { estado: 500, codigo: 'ERROR_INTERNO' });
        await u.click(within(hoja()).getByRole('button', { name: 'Descargar mi carta' }));
        await within(hoja()).findByRole('alert');
      },
    ],
  ])('en la hoja: %s', async (_caso, token, llegar) => {
    const m = montar({ alSuscribir: token });
    await abrirHoja(m.u);
    await campo();
    await llegar(m);
    sinPromesas(hoja());
  });

  // @ac AC-44.6
  it.each(['otra-cuenta', 'enlace-invalido', 'sin-red', 'otro'] as const)('al volver del enlace y fallar (%s)', async (codigo) => {
    const m = montar({ enlace: true, ruta: `/admin/acceso?baja=${RID}&oobCode=a&mode=signIn` });
    m.proveedor.completarEnlaceOtraVez.mockRejectedValueOnce(new ErrorAcceso(codigo, 'x'));
    await screen.findByRole('alert', undefined, { timeout: 5000 });
    sinPromesas(document.body);
  });

  // @ac AC-44.6 AC-44.9
  it.each<[string, (u: ReturnType<typeof userEvent.setup>, s: Servidor) => Promise<void>]>([
    ['sin respuesta al reabrir', async (u, s) => {
      s.fallar('reabrir', 'sin-red');
      await u.click(screen.getByRole('button', { name: 'Volver a abrir' }));
    }],
    ['sin saber si abrió', async (u, s) => {
      s.fallar('reabrir', 'sin-red');
      s.fallar('bajas', 'sin-red');
      await u.click(screen.getByRole('button', { name: 'Volver a abrir' }));
    }],
    ['reabrir rechazado', async (u, s) => {
      s.fallar('reabrir', { estado: 503, codigo: 'SERVICIO_OCUPADO', mensaje: 'Hay otra operación en curso.' });
      await u.click(screen.getByRole('button', { name: 'Volver a abrir' }));
    }],
    ['la descarga falló', async (u, s) => {
      s.fallar('carta', { estado: 500, codigo: 'ERROR_INTERNO' });
      await u.click(screen.getByRole('button', { name: 'Descargar mi carta' }));
    }],
  ])('en la pantalla del dado de baja: %s', async (_caso, llegar) => {
    const { u, servidor } = montar({ restaurantes: [], bajas: [bajaDe(LA_CEIBA)] });
    await tituloCerrado();
    await llegar(u, servidor);
    await screen.findByRole('alert');
    sinPromesas(document.body);
  });
});

describe('lo que se dice tras un fallo, y lo que no', () => {
  const yaEntro = () => screen.queryByText(/ya entraste otra vez/);

  it('tras cerrar la ventana de Google se puede volver a intentar', async () => {
    const { u, proveedor } = montar();
    proveedor.entrarOtraVezConGoogle.mockRejectedValueOnce(new ErrorAcceso('cancelado', 'x'));
    await abrirHoja(u);
    await escribirYConfirmar(u);
    await u.click(await screen.findByRole('button', { name: 'Entrar con Google' }));
    await within(hoja()).findByRole('alert');
    await u.click(within(hoja()).getByRole('button', { name: 'Entrar con Google' }));
    await waitFor(() => expect(yaEntro()).toBeInTheDocument());
  });

  it('«ya entraste» desaparece al mandar: nunca junto a «No sabemos si…»', async () => {
    const { u, servidor } = montar();
    await abrirHoja(u);
    await escribirYConfirmar(u);
    const reloj = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    await u.click(await screen.findByRole('button', { name: 'Entrar con Google' }));
    await waitFor(() => expect(yaEntro()).toBeInTheDocument());
    reloj.mockRestore();
    await act(() => new Promise((r) => setTimeout(r, ENFRIAMIENTO_DE_LA_BAJA_MS + 100)));
    servidor.fallar('baja', 'sin-red');
    servidor.fallar('bajas', 'sin-red');
    await u.click(confirmar());
    expect(await within(hoja()).findByText(/No sabemos si/)).toBeInTheDocument();
    expect(yaEntro()).not.toBeInTheDocument();
  });

  it('«ya entraste» no va junto al aviso de mesas', async () => {
    montar({ enlace: true, mesasAbiertas: { [RID]: [2] }, ruta: `/admin/acceso?baja=${RID}&oobCode=a&mode=signIn` });
    expect(await screen.findByText('Primero cierra la mesa 2', undefined, { timeout: 5000 })).toBeInTheDocument();
    expect(yaEntro()).not.toBeInTheDocument();
  });

  // @ac AC-44.5
  it.each(['cuenta_cerrada', 'pagada'] as const)('una mesa con la cuenta en «%s» también cuenta', async (estado) => {
    const { u } = montar({ mesasAbiertas: { [RID]: [{ numero: 4, estado }] } });
    await abrirHoja(u);
    expect(await within(hoja()).findByRole('alert')).toHaveTextContent('Primero cierra la mesa 4');
  });

  it('un 408 no prueba que no se hizo: se relee antes de decir nada', async () => {
    const { u, servidor } = montar({ alSuscribir: TOKEN_RECIENTE });
    await abrirHoja(u);
    servidor.fallar('baja', { estado: 408, codigo: 'TIEMPO_AGOTADO', mensaje: 'La petición tardó demasiado.' });
    await escribirYConfirmar(u);
    expect(await within(hoja()).findByRole('alert')).toHaveTextContent('No recibimos respuesta');
  });

  it('si la lectura de las mesas no contesta, a los 15 s aparece el campo', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { u, servidor } = montar({ reloj: true });
    await botonDeSeccion();
    servidor.fallar('mesas', 'colgada');
    await abrirHoja(u);
    await pasa(PLAZO_MS);
    expect(await campo()).toBeInTheDocument();
  });

  it('el asistente a medias de otro restaurante sobrevive a la baja', async () => {
    const progreso = { paso: 'mesas', restaurante: BAR_NORTE, mesas: [], equipo: [], menuCreado: true, importacionId: null };
    window.sessionStorage.setItem(CLAVE_ALTA, JSON.stringify(progreso));
    const { u } = montar({ alSuscribir: TOKEN_RECIENTE });
    await abrirHoja(u);
    await escribirYConfirmar(u);
    await tituloCerrado();
    expect(window.sessionStorage.getItem(CLAVE_ALTA)).not.toBeNull();
  });

  it('la sección no se enseña antes de saber que es el dueño', async () => {
    const { servidor } = montar();
    servidor.retener('correo');
    await ajustes();
    await act(async () => {});
    expect(screen.queryByRole('heading', { name: 'Dar de baja el restaurante' })).not.toBeInTheDocument();
  });

  it('a un gerente no se le enseña aunque no se pueda leer el correo', async () => {
    const { servidor } = montar({ dueno: false });
    servidor.fallar('correo', 'sin-red');
    await ajustes();
    await waitFor(() => expect(servidor.de('GET', /\/correo$/).length).toBeGreaterThan(0));
    await act(async () => {});
    expect(screen.queryByRole('heading', { name: 'Dar de baja el restaurante' })).not.toBeInTheDocument();
  });

  it('que se relea el correo no cierra la hoja abierta', async () => {
    const { u, servidor } = montar();
    await abrirHoja(u);
    await u.type(await campo(), 'La Cei');
    servidor.correo('otra@ejemplo.mx');
    await vuelveALaPestana();
    await waitFor(() => expect(servidor.de('GET', new RegExp(`^/admin/restaurantes/${RID}$`))).toHaveLength(1));
    await act(async () => {});
    expect(screen.getByRole('dialog', { name: 'Dar de baja La Ceiba' })).toBeInTheDocument();
    expect(await campo()).toHaveValue('La Cei');
  });

  it('«?baja=» que no es un identificador se ignora', async () => {
    const { proveedor } = montar({ enlace: true, ruta: '/admin/acceso?baja=..%2F..%2Fotro&oobCode=a&mode=signIn' });
    await screen.findByRole('navigation', { name: 'Secciones del panel' }, { timeout: 5000 });
    expect(proveedor.completarEnlaceOtraVez).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('entrar otra vez con la sesión que cambia a la mitad', () => {
  let sesion: ContextoSesion;
  function Sonda() {
    sesion = useSesion();
    return null;
  }

  async function montarSesion() {
    const servidor = crearServidorBajaSimulado();
    vi.stubGlobal('fetch', vi.fn(servidor.fetch));
    const prov = crearProveedor();
    render(
      <SesionProvider fabrica={prov.fabrica}>
        <Sonda />
      </SesionProvider>,
    );
    await waitFor(() => expect(sesion.estado.tipo).toBe('con-sesion'));
    let soltar = (_token: string) => {};
    const retenido = () => new Promise<string>((ok) => (soltar = ok));
    prov.proveedor.entrarOtraVezConGoogle.mockImplementation(retenido);
    prov.proveedor.completarEnlaceOtraVez.mockImplementation(retenido);
    return { ...prov, servidor, soltar: (token: string) => soltar(token) };
  }
  /** El de la primera petición: sin token el cliente renueva y reintenta con otro. */
  const tokenQueViaja = async (servidor: Servidor) => {
    const antes = servidor.peticiones.length;
    await sesion.api.obtener('/admin/restaurantes').catch(() => {});
    return servidor.peticiones[antes]!.token;
  };

  it.each([
    ['Google', () => sesion.entrarOtraVezConGoogle()],
    ['el enlace', () => sesion.completarEnlaceOtraVez('u')],
  ])('con %s: si la sesión se cerró en otra pestaña, el token que llega no se guarda', async (_caso, entrar) => {
    const m = await montarSesion();
    const pendiente = entrar();
    pendiente.catch(() => {});
    await act(async () => m.emitir(null));
    m.soltar('token-de-quien-salio');
    await expect(pendiente).rejects.toBeInstanceOf(ErrorAcceso);
    expect(await tokenQueViaja(m.servidor)).toBeNull();
  });

  it.each([
    ['tras salir la de antes', [null, 'token-de-luis']],
    ['sin que se viera salir a la de antes', ['token-de-luis']],
  ])('si a la mitad entró otra persona (%s), se queda con el suyo', async (_caso, tokens) => {
    const m = await montarSesion();
    const pendiente = sesion.entrarOtraVezConGoogle();
    pendiente.catch(() => {});
    for (const token of tokens) await act(async () => m.emitir(token, { correo: 'luis@ejemplo.mx', nombre: 'Luis' }));
    m.soltar('token-de-quien-salio');
    await expect(pendiente).rejects.toBeInstanceOf(ErrorAcceso);
    expect(await tokenQueViaja(m.servidor)).toBe('token-de-luis');
  });

  it('si se tocó «Salir» a la mitad, tampoco', async () => {
    const m = await montarSesion();
    m.proveedor.salir.mockImplementation(async () => {});
    const pendiente = sesion.entrarOtraVezConGoogle();
    pendiente.catch(() => {});
    await act(() => sesion.salir());
    m.soltar('token-de-quien-salio');
    await expect(pendiente).rejects.toBeInstanceOf(ErrorAcceso);
    expect(await tokenQueViaja(m.servidor)).toBeNull();
  });

  it('con la misma sesión sí se guarda, también si el SDK la renueva mientras tanto', async () => {
    const m = await montarSesion();
    const pendiente = sesion.entrarOtraVezConGoogle();
    await act(async () => m.emitir('token-renovado'));
    m.soltar(TOKEN_RECIENTE);
    await pendiente;
    expect(await tokenQueViaja(m.servidor)).toBe(TOKEN_RECIENTE);
  });
});
