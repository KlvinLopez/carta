/**
 * Una acción de una mesa que ya no se ve (T-4.71): su botón no ocupa el de la mesa que se abrió después y, si falla, se dice
 * con su mesa delante, nunca como si fuera de la que se ve. En la app del personal y en el panel, que cambia de mesa sin
 * volver a montar el detalle.
 */
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { crearCliente, ErrorApi } from '../../compartido/http';
import { ESPERA_TRAS_CAMBIO_MS } from '../../compartido/useSinMoverLoDeAbajo';
import { crearServicioOpSimulado, idMesa, SLUG_SIMULADO, type OpSimulado } from '../../mocks/servicioOpSimulado';
import { crearFetchPedidos } from '../../mocks/servicioPedidosSimulado';
import { ESPERA_TRAS_MOVERSE_MS } from '../../personal/Mesas';
import { alertaFalsa, avanzar, montar as montarApp } from '../../personal/utilesPrueba';
import { VistaPedidos } from './PantallaPedidos';
import { crearServicioPedidos } from './servicio';

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
});
afterEach(() => {
  window.localStorage.clear();
  vi.useRealTimers();
});

const RID = '00000000-0000-4000-8000-0000000000a1';
const NO_SE_SABE = 'No sabemos si se aplicó. Revisa la mesa antes de repetirlo.';
const TODO_BIEN_SIN_SABER = 'No sabemos si quedó «Todo bien». Si la mesa sigue sin movimiento, tócalo otra vez.';
const CAMBIO = 'Esta mesa cambió mientras la veías. Ya la actualizamos.';
const sinSaber = () => new ErrorApi(503, 'SERVICIO_OCUPADO', 'x');
const otraSesion = () => new ErrorApi(409, 'SESION_NO_VIGENTE', 'x');

type Preparar = (op: OpSimulado) => void;
const dosMesas: Preparar = (o) => {
  o.abrirMesa(2, [{ alias: 'Ana', consumo: 48000 }]);
  o.abrirMesa(3, [{ alias: 'Beto', consumo: 12000 }]);
};

async function enLaApp(preparar: Preparar, numero = 2) {
  const { op, u, atras } = await montarApp({
    preparar,
    rol: 'capitan',
    ruta: [`/staff/${SLUG_SIMULADO}`, `/staff/${SLUG_SIMULADO}/mesa/${idMesa(numero)}`],
    esperarMesas: false,
  });
  await screen.findByRole('heading', { name: `Mesa ${numero}` });
  return { op, u, atras };
}

async function enElPanel(preparar: Preparar, numero = 2) {
  const op = crearServicioOpSimulado({ rol: 'capitan', linea: { modo: 'normal' } });
  preparar(op);
  const api = crearCliente({ token: () => 'token-de-guion', fetch: crearFetchPedidos(op, { rid: RID }).buscar });
  const servicio = crearServicioPedidos(api, RID, { crearFuente: (ruta) => op.linea.abrir(ruta) });
  const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  render(
    <MemoryRouter initialEntries={[`/admin/pedidos/mesa/${idMesa(numero)}`]}>
      {/* El `main` lo pone el armazón del panel. */}
      <main>
        <Routes>
          <Route path="/admin/pedidos/*" element={<VistaPedidos servicio={servicio} nombre="La Ceiba" alerta={alertaFalsa()} />} />
        </Routes>
      </main>
    </MemoryRouter>,
  );
  await screen.findByRole('heading', { name: `Mesa ${numero}` });
  return { op, u };
}

const PANTALLAS = [
  ['la app del personal', enLaApp],
  ['el panel del dueño', enElPanel],
] as const;

type Montada = { op: OpSimulado; u: ReturnType<typeof userEvent.setup> };
const seVe = (texto: string) => screen.queryByText(texto) !== null;
const detalle = (numero: number) => within(screen.getByRole('region', { name: `Mesa ${numero}` }));
const boton = (numero: number, nombre: string) => detalle(numero).getByRole('button', { name: nombre });

/** Otra mesa llama y se toca la franja: se pasa a su detalle sin volver a la lista. */
async function aLaQueLlama({ op, u }: Montada, numero: number) {
  op.crearLlamada(numero);
  const franja = await screen.findByRole('button', { name: new RegExp(`^La mesa ${numero} llama`) });
  await avanzar(ESPERA_TRAS_MOVERSE_MS);
  await u.click(franja);
  await screen.findByRole('heading', { name: `Mesa ${numero}` });
  await avanzar(ESPERA_TRAS_MOVERSE_MS); // donde estaba la franja no atiende el toque
}

/** «Dar entrada» en la 2 se queda en camino y se pasa a la 3. Devuelve cómo dejar que conteste. */
async function darEntradaEnLa2YPasarALa3(m: Montada, falla?: ErrorApi) {
  if (falla) m.op.fallarSiguiente('darEntrada', falla);
  const contesta = m.op.retener('darEntrada');
  await m.u.click(boton(2, 'Dar entrada'));
  await vi.waitFor(() => expect(m.op.cuantas('darEntrada')).toBe(1));
  await aLaQueLlama(m, 3);
  return () => act(async () => contesta());
}

describe.each(PANTALLAS)('una acción de la mesa 2 con la 3 a la vista, en %s', (_nombre, montar) => {
  // @ac AC-13.5
  it.each([
    ['no se sabe si se aplicó', sinSaber(), NO_SE_SABE],
    ['la mesa ya era de otra sesión', otraSesion(), CAMBIO],
  ])('falla (%s): se dice que fue en la 2, y no como si fuera de la 3', async (_que, error, texto) => {
    const m = await montar(dosMesas);
    const contesta = await darEntradaEnLa2YPasarALa3(m, error);
    await contesta();
    expect(await screen.findByText(`Mesa 2: ${texto}`)).toBeInTheDocument();
    expect(seVe(texto)).toBe(false);
    expect(screen.getByRole('heading', { name: 'Mesa 3' })).toBeInTheDocument();
  });

  // @ac AC-13.5
  it('mientras contesta, el mismo botón de la 3 está libre y lo que se toca sale para la 3', async () => {
    const m = await montar(dosMesas);
    const contesta = await darEntradaEnLa2YPasarALa3(m);
    expect(boton(3, 'Dar entrada')).toBeEnabled();
    await m.u.click(boton(3, 'Dar entrada')); // con la de la 2 todavía en camino
    await vi.waitFor(() => expect(m.op.cuantas('darEntrada')).toBe(2));
    await contesta();
    expect(await screen.findByRole('dialog')).toHaveTextContent('Mesa 3: dar entrada');
    expect(m.op.llamadas.filter((l) => l.metodo === 'darEntrada').map((l) => l.argumentos[0])).toEqual([idMesa(2), idMesa(3)]);
  });

  // @ac AC-13.5
  it('de vuelta en la 2 su botón sigue ocupado, y el de la 3 no lo soltó', async () => {
    const m = await montar(dosMesas);
    const contesta = await darEntradaEnLa2YPasarALa3(m);
    await aLaQueLlama(m, 2);
    expect(boton(2, 'Dar entrada')).toBeDisabled();
    await contesta();
    // La llave que se pidió para la 2 se enseña en la 2.
    expect(await screen.findByRole('dialog')).toHaveTextContent('Mesa 2: dar entrada');
  });

  // @ac AC-13.5
  it('al abrir la 2 se dice como suyo, y ya no por encima', async () => {
    const m = await montar(dosMesas);
    const contesta = await darEntradaEnLa2YPasarALa3(m, sinSaber());
    await contesta();
    await screen.findByText(`Mesa 2: ${NO_SE_SABE}`);
    await avanzar(ESPERA_TRAS_CAMBIO_MS); // recién llegado no atiende el toque
    await m.u.click(screen.getByRole('button', { name: 'Ir a la mesa 2' }));
    await screen.findByRole('heading', { name: 'Mesa 2' });
    expect(detalle(2).getByText(NO_SE_SABE)).toHaveAttribute('role', 'alert');
    expect(seVe(`Mesa 2: ${NO_SE_SABE}`)).toBe(false);
  });

  // @ac AC-13.5
  it('se queda aunque se haga algo en la 3, y «Entendido» lo quita', async () => {
    const m = await montar(dosMesas);
    const contesta = await darEntradaEnLa2YPasarALa3(m, sinSaber());
    await contesta();
    await screen.findByText(`Mesa 2: ${NO_SE_SABE}`);
    await avanzar(ESPERA_TRAS_CAMBIO_MS);
    await m.u.click(boton(3, 'Atender'));
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    expect(seVe(`Mesa 2: ${NO_SE_SABE}`)).toBe(true);
    await m.u.click(screen.getByRole('button', { name: 'Entendido: mesa 2' }));
    expect(seVe(`Mesa 2: ${NO_SE_SABE}`)).toBe(false);
  });

  // @ac AC-13.5
  it('al llegar corre lo de abajo: ni un botón de la 3 ni los suyos atienden el toque que ya iba en camino', async () => {
    const m = await montar(dosMesas);
    const contesta = await darEntradaEnLa2YPasarALa3(m, sinSaber());
    // jsdom no acomoda nada: lo de abajo baja 120 px con el mensaje puesto.
    const suAlto = () => (screen.queryByRole('group', { name: 'De otras mesas' }) ? 120 : 0);
    const mide = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 200 + suAlto(), 300, 40));
    try {
      await contesta();
      await m.u.click(boton(3, 'Dar entrada'));
      expect(m.op.cuantas('darEntrada')).toBe(1);
      await m.u.click(screen.getByRole('button', { name: 'Entendido: mesa 2' }));
      expect(seVe(`Mesa 2: ${NO_SE_SABE}`)).toBe(true);
      await avanzar(ESPERA_TRAS_CAMBIO_MS);
      await m.u.click(boton(3, 'Dar entrada'));
      expect(m.op.cuantas('darEntrada')).toBe(2);
    } finally {
      mide.mockRestore();
    }
  });

  // @ac AC-42.18
  it('«Cerrar primero» de la 2 no abre su hoja sobre la 3: se dice', async () => {
    const m = await montar(dosMesas);
    const contesta = await darEntradaEnLa2YPasarALa3(m, new ErrorApi(409, 'CERRAR_PRIMERO', 'Cierra primero la cuenta.', { estado: 'cuenta_cerrada' }));
    await contesta();
    expect(await screen.findByText('Mesa 2: Cierra primero la cuenta.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  // @ac AC-42.18
  it('tampoco si se pasa a la 3 mientras se relee la 2', async () => {
    const m = await montar(dosMesas);
    m.op.crearLlamada(3);
    const franja = await screen.findByRole('button', { name: /^La mesa 3 llama/ });
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    m.op.fallarSiguiente('darEntrada', new ErrorApi(409, 'CERRAR_PRIMERO', 'Cierra primero la cuenta.', { estado: 'cuenta_cerrada' }));
    const lee = m.op.retener('mesa');
    await m.u.click(boton(2, 'Dar entrada'));
    await avanzar(100);
    await m.u.click(franja);
    await act(async () => lee());
    await screen.findByRole('heading', { name: 'Mesa 3' });
    expect(await screen.findByText('Mesa 2: Cierra primero la cuenta.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(seVe(CAMBIO)).toBe(false);
  });

  // @ac AC-29.16
  it('un pago de la 2 que no consta se dice también con la 3 a la vista', async () => {
    const m = await montar((o) => {
      o.abrirMesa(2, [{ alias: 'Ana', cuenta: 'cuenta_cerrada', consumo: 48000 }, { alias: 'Luis', consumo: 100 }]);
      o.abrirMesa(3, [{ alias: 'Beto', consumo: 12000 }]);
    });
    m.op.fallarSiguiente('validarPago', sinSaber());
    const contesta = m.op.retener('validarPago');
    await m.u.click(boton(2, 'Validar el pago de Ana'));
    await avanzar(1000);
    await m.u.click(screen.getByRole('button', { name: 'Sí, cobré $480.00' }));
    await m.u.click(screen.getByRole('button', { name: 'Cerrar: el pago ya se envió' }));
    await aLaQueLlama(m, 3);
    await act(async () => contesta());
    const dicho = await screen.findByRole('group', { name: 'De otras mesas' });
    expect(within(dicho).getByText('Mesa 2: revisa el pago de Ana.')).toBeInTheDocument();
    // En la 2 lo dice su cuenta, y no vuelve a salir por encima.
    await avanzar(ESPERA_TRAS_CAMBIO_MS);
    await m.u.click(within(dicho).getByRole('button', { name: 'Ir a la mesa 2' }));
    expect(await screen.findByText('No sabemos si quedó registrado el pago de Ana: revisa su cuenta antes de repetirlo.')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'De otras mesas' })).not.toBeInTheDocument();
    await aLaQueLlama(m, 3);
    expect(screen.queryByRole('group', { name: 'De otras mesas' })).not.toBeInTheDocument();
  });
});

describe('la lista del panel, al lado de la mesa abierta', () => {
  // @ac AC-13.5
  // @ac AC-39.2
  it.each([
    ['otra, con su mesa delante', 3],
    ['esa misma, en su detalle', 2],
  ])('«Todo bien» de la 2 que falla con %s', async (_cual, abierta) => {
    const { op, u } = await enElPanel((o) => {
      dosMesas(o);
      o.ultimaAccion(2, 85);
    }, abierta);
    op.fallarSiguiente('todoBien', sinSaber());
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    await u.click(await screen.findByRole('button', { name: 'Todo bien en la mesa 2' }));
    const texto = TODO_BIEN_SIN_SABER;
    await screen.findByText(abierta === 2 ? texto : `Mesa 2: ${texto}`);
    expect(detalle(abierta).queryByText(texto) !== null).toBe(abierta === 2);
  });

  // @ac AC-13.5
  it.each([3, 2])('«Todo bien» de la 2 que quedó, con la respuesta perdida y la %s abierta: no se dice en ningún lado', async (abierta) => {
    const { op, u } = await enElPanel((o) => {
      dosMesas(o);
      o.ultimaAccion(2, 85);
    }, abierta);
    op.silenciarAvisos();
    op.perderRespuesta('todoBien', sinSaber());
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    let dicho = false; // ni un momento: un lector de pantalla lo leería
    const mira = new MutationObserver(() => void (dicho ||= screen.queryByText(/No sabemos/) !== null));
    mira.observe(document.body, { childList: true, subtree: true, characterData: true });
    await u.click(await screen.findByRole('button', { name: 'Todo bien en la mesa 2' }));
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Todo bien en la mesa 2' })).toBeNull());
    await avanzar(3000);
    mira.disconnect();
    expect(dicho).toBe(false);
  });
});

describe('de vuelta en la lista de mesas', () => {
  // @ac AC-13.5
  it('lo que falló en la mesa que se acaba de dejar se dice ahí, no se calla', async () => {
    const { op, u, atras } = await enLaApp(dosMesas);
    op.fallarSiguiente('darEntrada', sinSaber());
    const contesta = op.retener('darEntrada');
    await u.click(boton(2, 'Dar entrada'));
    await atras();
    await screen.findByRole('heading', { name: 'Mesas' });
    await act(async () => contesta());
    expect(await screen.findByText(`Mesa 2: ${NO_SE_SABE}`)).toBeInTheDocument();
  });

  // @ac AC-29.16
  it('un pago que no consta sale una sola vez: lo dice la lista', async () => {
    const { op, u, atras } = await enLaApp((o) => o.abrirMesa(2, [{ alias: 'Ana', cuenta: 'cuenta_cerrada', consumo: 48000 }, { alias: 'Luis', consumo: 100 }]));
    op.fallarSiguiente('validarPago', sinSaber());
    const contesta = op.retener('validarPago');
    await u.click(boton(2, 'Validar el pago de Ana'));
    await avanzar(1000);
    await u.click(screen.getByRole('button', { name: 'Sí, cobré $480.00' }));
    await atras();
    await act(async () => contesta());
    expect(await screen.findAllByText('Mesa 2: revisa el pago de Ana.')).toHaveLength(1);
  });

  // @ac AC-13.5
  // @ac AC-30.14
  it('«Todo bien» de la lista que falla con otra mesa ya abierta se dice con su mesa', async () => {
    const { op, u, atras } = await enLaApp((o) => {
      dosMesas(o);
      o.ultimaAccion(2, 85);
    }, 3);
    await atras();
    op.fallarSiguiente('todoBien', sinSaber());
    const contesta = op.retener('todoBien');
    await avanzar(ESPERA_TRAS_MOVERSE_MS);
    await u.click(await screen.findByRole('button', { name: 'Todo bien en la mesa 2' }));
    await u.click(screen.getByRole('button', { name: /^Mesa 3,/ }));
    await screen.findByRole('heading', { name: 'Mesa 3' });
    await act(async () => contesta());
    expect(await screen.findByText(`Mesa 2: ${TODO_BIEN_SIN_SABER}`)).toBeInTheDocument();
  });
});
