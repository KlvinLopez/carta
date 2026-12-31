/**
 * «Yo pago la de Ana» donde se juega el dinero (T-4.53): qué total viaja, cuándo puede pagar un toque, qué pasa con una
 * respuesta que no llega y lo que la pantalla dice mientras. El camino normal está en `tomar-cuenta.test.tsx`.
 */
import { pasaElFrenoDelAviso } from '../llave/utilesPrueba';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { MIEMBRO_CUENTA } from '../../mocks/servicioCuentaSimulado';
import { PLATILLO_A } from '../../mocks/servicioOrdenSimulado';
import { abrirMiOrden, avanzar, montarMesa } from '../orden/utilesPrueba';
import { abrirCerrarMiCuenta, botonDeTomar, dejarCuenta, paginaCuenta, elegirLaDe, llamadasDeTomar, type Mesa, pagar, RUTA, SEGUIMOS, sinRed, sinTarjeta, tarjeta } from './utilesPrueba';
import { alMenu, tocar } from '../mesa/utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.useRealTimers();
});

const rechazo = (estado: number, codigo: string, detalles: Record<string, unknown> = {}, reintentarEn: number | null = null) => new ErrorApi(estado, codigo, 'm', detalles, 'req', reintentarEn);
const TRES_CERVEZAS = [{ nombre: 'Cerveza', cantidad: 3, importeCentavos: 19500 }];
const UNA_CERVEZA = [{ nombre: 'Cerveza', cantidad: 1, importeCentavos: 6500 }];
const FLAN = [{ nombre: 'Flan', cantidad: 1, importeCentavos: 6000 }];
const lecturasDeMesa = (m: Mesa) => m.entrada.llamadas.filter((l) => l.metodo === 'estado').length;
const lecturasDeCuenta = (m: Mesa) => m.cuenta.llamadas.filter((l) => l.metodo === 'obtener').length;
const boton = (nombre: string | RegExp) => screen.getByRole('button', { name: nombre });
const sinBoton = (nombre: string | RegExp) => expect(screen.queryByRole('button', { name: nombre })).toBeNull();
const SI_PASO = 'La cuenta de Ana sí pasó a la tuya. Si no la vas a pagar, avísale a tu mesero.';
const SIGUE_COMO_ESTABA = 'Sin conexión. Tu cuenta sigue como estaba; inténtalo de nuevo cuando vuelva la red.';

/** Ana deja su cuenta y se llega hasta la confirmación, lista para pagar. */
async function hastaPagar(opciones?: Parameters<typeof montarMesa>[1]) {
  const m = await montarMesa(RUTA, opciones);
  const ana = dejarCuenta(m);
  await abrirCerrarMiCuenta(m);
  const hoja = await elegirLaDe(m);
  return { m, ana, hoja };
}

describe('el total que se repite es el que se vio', () => {
  /** La petición no sale, y antes de repetirla la cuenta de Ana sube y la mesa nueva ya está pintada. */
  async function perdidaYSubeElTotal() {
    const x = await hastaPagar();
    x.m.cuenta.fallarUnaVez('tomarCuenta', sinRed());
    await pagar(x.m);
    act(() => x.m.cuenta.cambiarLaDejada(x.ana, TRES_CERVEZAS));
    await waitFor(() => expect(x.hoja).toHaveTextContent('$195.00'));
    return x;
  }

  // @ac AC-31.14
  it('la repetición sola manda el total que se vio y no suma nada', async () => {
    const { m, ana } = await perdidaYSubeElTotal();
    await avanzar(5_000);
    expect(llamadasDeTomar(m)).toEqual([
      [ana, 13000],
      [ana, 13000],
    ]);
    expect(m.cuenta.cuenta().consumo_centavos).toBe(48000);
    expect(await screen.findByText('El total cambió: ahora son $195.00. Revísalo y toca otra vez.')).toBeInTheDocument();
  });

  // @ac AC-31.14
  it('«Intentar ahora» manda el total que se vio, no el de ahora', async () => {
    const { m, ana, hoja } = await perdidaYSubeElTotal();
    await tocar(m.u, within(hoja).getByRole('button', { name: 'Intentar ahora' }));
    await within(hoja).findByRole('button', { name: 'Yo pago la de Ana ($195.00)' });
    expect(llamadasDeTomar(m)).toEqual([
      [ana, 13000],
      [ana, 13000],
    ]);
    expect(m.cuenta.cuenta().consumo_centavos).toBe(48000);
  });
});

describe('las pausas antes de pagar', () => {
  /** A la confirmación sin esperar nada después del toque que la abre. */
  async function reciénAbierta() {
    const m = await montarMesa(RUTA);
    dejarCuenta(m);
    await abrirCerrarMiCuenta(m);
    await m.u.click(await screen.findByRole('button', { name: 'Yo pago la de Ana' }));
    return m;
  }

  // @ac AC-31.14
  it('un toque pegado al que abrió la confirmación no paga', async () => {
    const m = await reciénAbierta();
    await pagar(m);
    expect(llamadasDeTomar(m)).toHaveLength(0);
    await avanzar(700);
    await pagar(m);
    expect(llamadasDeTomar(m)).toHaveLength(1);
  });

  // @ac AC-31.14
  it('tampoco a los 500 ms', async () => {
    const m = await reciénAbierta();
    await avanzar(500);
    await pagar(m);
    expect(llamadasDeTomar(m)).toHaveLength(0);
  });

  // @ac AC-31.14
  it('sin el detalle del total nuevo no se paga ni se ven los platillos viejos, y al llegar se vuelve a contar', async () => {
    const { m, ana, hoja } = await hastaPagar();
    const soltar = m.entrada.retener('estado');
    act(() => m.cuenta.cambiarLaDejada(ana, TRES_CERVEZAS));
    await pagar(m);
    await within(hoja).findByRole('button', { name: 'Actualizando el detalle…' });
    await avanzar(700);
    await m.u.click(within(hoja).getByRole('button', { name: 'Actualizando el detalle…' }));
    expect(llamadasDeTomar(m)).toHaveLength(1);
    expect(within(hoja).queryByRole('list', { name: 'Platillos de Ana' })).toBeNull();
    soltar();
    await within(hoja).findByRole('button', { name: 'Yo pago la de Ana ($195.00)' });
    await pagar(m); // venía en camino: todavía no
    expect(llamadasDeTomar(m)).toHaveLength(1);
    await avanzar(700);
    await pagar(m);
    await screen.findByText(/^Listo: la cuenta de Ana/);
    expect(llamadasDeTomar(m)).toEqual([
      [ana, 13000],
      [ana, 19500],
    ]);
  });

  // @ac AC-31.14
  it('si la mesa ya pintaba el total nuevo cuando llegó el 409, el botón no se queda congelado', async () => {
    const { m, ana, hoja } = await hastaPagar();
    const soltar = m.cuenta.retener('tomarCuenta'); // el servidor todavía no la mira
    await pagar(m);
    act(() => m.cuenta.cambiarLaDejada(ana, UNA_CERVEZA));
    await waitFor(() => expect(hoja).toHaveTextContent('$65.00'));
    const soltarLectura = m.entrada.retener('estado'); // lo que se vuelva a pedir no llega: hay que arreglarse con lo pintado
    await act(async () => soltar());
    expect(await within(hoja).findByText('El total cambió: ahora son $65.00. Revísalo y toca otra vez.')).toBeInTheDocument();
    await avanzar(700);
    await pagar(m);
    await screen.findByText(/^Listo: la cuenta de Ana/);
    soltarLectura();
  });

  // @ac AC-31.14
  it('si la lectura del detalle falla, se vuelve a pedir hasta que llega', async () => {
    const { m, ana, hoja } = await hastaPagar();
    // Un rechazo sin que cambie nada en la mesa: el canal no avisa, así que sólo esta pantalla puede volver a leer.
    m.cuenta.fallarUnaVez('tomarCuenta', rechazo(409, 'TOTAL_CAMBIADO', { miembro_id: ana, total_centavos: 19500 }));
    m.entrada.fallarUnaVez('estado', sinRed());
    const antes = lecturasDeMesa(m);
    await pagar(m);
    await within(hoja).findByRole('button', { name: 'Actualizando el detalle…' });
    for (let i = 0; i < 10; i += 1) await avanzar(1_000);
    expect(lecturasDeMesa(m)).toBe(antes + 2); // la que falló y una más; con el detalle en la mano ya no insiste
    expect(within(hoja).getByRole('button', { name: 'Yo pago la de Ana ($130.00)' })).toBeInTheDocument();
  });
});

describe('la respuesta que no llega', () => {
  // @ac AC-31.14
  it('«Ya no quiero pagarla» para la repetición, lo dice sin prometer nada y relee', async () => {
    const { m, ana, hoja } = await hastaPagar();
    m.cuenta.fallarUnaVez('tomarCuenta', sinRed());
    await pagar(m);
    await within(hoja).findByText(SEGUIMOS);
    await avanzar(100);
    const [mesa, cuenta] = [lecturasDeMesa(m), lecturasDeCuenta(m)];
    await tocar(m.u, within(hoja).getByRole('button', { name: 'Ya no quiero pagarla' }));
    expect(await screen.findByText('Dejamos de intentarlo. Si ya había pasado a tu cuenta, la verás ahí.')).toBeInTheDocument();
    expect(lecturasDeMesa(m)).toBeGreaterThan(mesa);
    expect(lecturasDeCuenta(m)).toBeGreaterThan(cuenta);
    await avanzar(120_000);
    expect(llamadasDeTomar(m)).toEqual([[ana, 13000]]);
    expect(screen.queryByText(SEGUIMOS)).toBeNull();
    expect(boton('Yo pago la de Ana')).toBeInTheDocument(); // no pasó: se puede volver a elegir
  });

  // @ac AC-31.14
  it('si tras dejarlo mi cuenta ya la trae, dice que se hizo', async () => {
    const { m, hoja } = await hastaPagar();
    const soltar = m.cuenta.retener('obtener'); // lo que diga mi cuenta llega después
    m.cuenta.perderRespuesta('tomarCuenta');
    await pagar(m);
    await tocar(m.u, await within(hoja).findByRole('button', { name: 'Ya no quiero pagarla' }));
    await screen.findByText(/^Dejamos de intentarlo/);
    await act(async () => soltar());
    await screen.findByText(SI_PASO);
    expect(screen.queryByText(/^Dejamos de intentarlo/)).toBeNull();
    expect(screen.queryByText(/^Listo/)).toBeNull(); // ya había dicho que no: no es un «Listo»
  });

  // @ac AC-31.14
  it.each([
    ['un 408', rechazo(408, 'TIEMPO_AGOTADO')],
    ['un 408 que no es de Carta', rechazo(408, 'ERROR_INTERNO')],
    ['un 200 ilegible', rechazo(200, 'RESPUESTA_INVALIDA')],
  ])('%s es duda, no un rechazo', async (_caso, error) => {
    const { m, hoja } = await hastaPagar();
    m.cuenta.fallarUnaVez('tomarCuenta', error);
    await pagar(m);
    expect(await within(hoja).findByText(SEGUIMOS)).toBeInTheDocument();
  });

  // @ac AC-31.14
  it('un 429 en la repetición se espera lo que pide, sin dejar de estar en duda', async () => {
    const { m, hoja } = await hastaPagar();
    m.cuenta.fallarUnaVez('tomarCuenta', sinRed());
    m.cuenta.fallarUnaVez('tomarCuenta', rechazo(429, 'DEMASIADAS_PETICIONES', {}, 60));
    await pagar(m);
    await avanzar(5_000);
    expect(llamadasDeTomar(m)).toHaveLength(2);
    await avanzar(50_000);
    expect(llamadasDeTomar(m)).toHaveLength(2);
    expect(within(hoja).getByText(SEGUIMOS)).toBeInTheDocument();
    await avanzar(25_000);
    expect(llamadasDeTomar(m)).toHaveLength(3);
  });

  // @ac AC-31.14
  it('un 4xx que no es de Carta en la repetición no contesta por el intento de antes', async () => {
    const { m, hoja } = await hastaPagar();
    m.cuenta.fallarUnaVez('tomarCuenta', sinRed());
    m.cuenta.fallarUnaVez('tomarCuenta', rechazo(403, 'ERROR_INTERNO'));
    await pagar(m);
    await avanzar(5_000);
    expect(llamadasDeTomar(m)).toHaveLength(2);
    expect(within(hoja).getByText(SEGUIMOS)).toBeInTheDocument();
    await avanzar(10_000);
    await screen.findByText(/^Listo: la cuenta de Ana/);
  });

  // @ac AC-31.14
  it('con la cuenta ya fuera de la mesa lo sigue diciendo, hasta que el servidor contesta', async () => {
    const { m, ana } = await hastaPagar();
    m.cuenta.fallarUnaVez('tomarCuenta', sinRed());
    await pagar(m);
    act(() => m.cuenta.quitarDeLaMesa(ana));
    await avanzar(500);
    expect(screen.getByText(SEGUIMOS)).toBeInTheDocument();
    await avanzar(5_000);
    expect(await screen.findByText('La cuenta de Ana ya no está en la mesa.')).toBeInTheDocument();
  });

  // @ac AC-31.14
  it('si la mesa se cierra con el pago en camino, no se repite', async () => {
    const { m } = await hastaPagar();
    const soltar = m.cuenta.retener('tomarCuenta');
    m.cuenta.fallarUnaVez('tomarCuenta', sinRed());
    await pagar(m);
    act(() => m.entrada.cerrar());
    await screen.findByRole('heading', { name: /mesa se cerró/i });
    await act(async () => soltar());
    await avanzar(60_000);
    expect(llamadasDeTomar(m)).toHaveLength(1);
  });

  // @ac AC-31.14
  it('si la mesa se cierra mientras se repite, deja de repetir', async () => {
    const { m } = await hastaPagar();
    m.cuenta.fallarUnaVez('tomarCuenta', sinRed());
    await pagar(m);
    act(() => m.entrada.cerrar());
    await screen.findByRole('heading', { name: /mesa se cerró/i });
    await avanzar(60_000);
    expect(llamadasDeTomar(m)).toHaveLength(1);
  });

  // @ac AC-31.14
  it('una repetición que choca con otra acción de la cuenta sigue en duda, y el botón se ve ocupado', async () => {
    const m = await montarMesa(RUTA);
    act(() => m.cuenta.cerrarPorPersonal('Marisol'));
    await paginaCuenta('Mi cuenta');
    dejarCuenta(m);
    const hoja = await elegirLaDe(m);
    m.cuenta.fallarUnaVez('tomarCuenta', sinRed());
    await pagar(m);
    await tocar(m.u, await within(hoja).findByRole('button', { name: 'Volver' }));
    const soltar = m.cuenta.retenerRespuesta('yaPague');
    await tocar(m.u, within(hoja).getByRole('button', { name: 'Ya pagué' }));
    await avanzar(5_000);
    expect(llamadasDeTomar(m)).toHaveLength(1);
    const t = await tarjeta();
    expect(within(t).getByText(SEGUIMOS)).toBeInTheDocument();
    expect(within(t).getByRole('button', { name: 'Intentar ahora' })).toHaveAttribute('aria-disabled', 'true');
    await act(async () => soltar());
    await avanzar(10_000);
    await screen.findByText(/^Listo: la cuenta de Ana/);
  });

  // @ac AC-31.14
  it('con el pago en duda no sale otro aviso que se lea como «no se hizo»', async () => {
    const { m, hoja } = await hastaPagar();
    m.cuenta.fallarUnaVez('tomarCuenta', sinRed());
    for (let i = 0; i < 3; i += 1) m.cuenta.fallarUnaVez('obtener', rechazo(502, 'ERROR_INTERNO'));
    await pagar(m);
    await within(hoja).findByText(SEGUIMOS);
    await avanzar(500);
    expect(lecturasDeCuenta(m)).toBeGreaterThan(1);
    expect(hoja.textContent).not.toMatch(/no pudimos completar|sigue como estaba|no se hizo/i);
  });
});

describe('una lectura que falla después no contradice lo que ya se dijo', () => {
  const COMO_ESTABA = /Tu cuenta sigue como estaba/;

  // @ac AC-31.14
  it('tomada la de Ana, leer mi cuenta sin red no dice que sigue como estaba; lo que yo intente después sí avisa', async () => {
    const { m, hoja } = await hastaPagar();
    for (let i = 0; i < 6; i += 1) m.cuenta.fallarUnaVez('obtener', sinRed());
    await pagar(m);
    await screen.findByText(/^Listo: la cuenta de Ana/);
    act(() => m.entrada.fijarFase('armando')); // otro aviso de la mesa: se vuelve a leer mi cuenta, y falla
    await avanzar(500);
    expect(hoja.textContent).not.toMatch(COMO_ESTABA);
    m.cuenta.fallarUnaVez('cerrar', sinRed());
    await tocar(m.u, within(hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    expect(await within(hoja).findByText(COMO_ESTABA)).toBeInTheDocument();
  });

  // @ac AC-31.14
  it('tampoco tras «Ya no quiero pagarla»', async () => {
    const { m, hoja } = await hastaPagar();
    m.cuenta.fallarUnaVez('tomarCuenta', sinRed());
    for (let i = 0; i < 6; i += 1) m.cuenta.fallarUnaVez('obtener', sinRed());
    await pagar(m);
    await tocar(m.u, await within(hoja).findByRole('button', { name: 'Ya no quiero pagarla' }));
    await screen.findByText(/^Dejamos de intentarlo/);
    await avanzar(500);
    expect(hoja.textContent).not.toMatch(COMO_ESTABA);
  });
});

describe('lo que cambia solo en «Mi cuenta» no deja un botón distinto bajo el dedo', () => {
  const cierres = (m: Mesa) => m.cuenta.llamadas.filter((l) => l.metodo === 'cerrar').length;
  /** Un toque al instante y, pasada la espera, otro igual: sólo cuenta el segundo. */
  async function soloDespues(que: HTMLElement, cuantos: () => number) {
    fireEvent.click(que, { detail: 1 });
    await avanzar(50);
    expect(cuantos()).toBe(0);
    await avanzar(600);
    fireEvent.click(que, { detail: 1 });
    await avanzar(50);
    expect(cuantos()).toBe(1);
  }

  // @ac AC-31.14
  it('al aparecer la cuenta de alguien, y al irse porque otro la pagó: «Cerrar mi cuenta» sube a su lugar', async () => {
    const m = await montarMesa(RUTA);
    const pagina = await abrirCerrarMiCuenta(m);
    const cerrar = await within(pagina).findByRole('button', { name: 'Cerrar mi cuenta' });
    const ana = dejarCuenta(m);
    const yoPago = await within(pagina).findByRole('button', { name: 'Yo pago la de Ana' });
    await soloDespues(yoPago, () => (screen.queryByRole('main', { name: 'Pagar otra cuenta' }) ? 1 : 0));
    await tocar(m.u, boton('Volver'));
    await avanzar(700);
    act(() => m.cuenta.quitarDeLaMesa(ana));
    await waitFor(() => expect(sinTarjeta()).toBeNull());
    expect(cerrar).toBeInTheDocument();
    await soloDespues(cerrar, () => cierres(m));
  });

  // @ac AC-31.14
  it('al pagar la de Ana, el segundo toque de un doble toque no cierra la mía', async () => {
    const { m } = await hastaPagar();
    await pagar(m);
    await screen.findByText(/^Listo: la cuenta de Ana ya está en la tuya/);
    await soloDespues(boton('Cerrar mi cuenta'), () => cierres(m));
  });

  // @ac AC-31.14
  it('ni el de «Volver»', async () => {
    const { m } = await hastaPagar();
    fireEvent.click(boton('Volver'), { detail: 1 });
    const yoPago = await screen.findByRole('button', { name: 'Yo pago la de Ana' });
    await soloDespues(yoPago, () => (screen.queryByRole('main', { name: 'Pagar otra cuenta' }) ? 1 : 0));
    expect(llamadasDeTomar(m)).toHaveLength(0);
  });
});

describe('tocar pagar mientras la cuenta hace otra cosa', () => {
  // @ac AC-31.14
  it('el botón se ve ocupado y no manda nada', async () => {
    const m = await montarMesa(RUTA);
    act(() => m.cuenta.cerrarPorPersonal('Marisol'));
    const hoja = await paginaCuenta('Mi cuenta');
    const soltar = m.cuenta.retenerRespuesta('yaPague');
    await tocar(m.u, within(hoja).getByRole('button', { name: 'Ya pagué' }));
    dejarCuenta(m);
    await elegirLaDe(m);
    expect(botonDeTomar()).toHaveAttribute('aria-disabled', 'true');
    await pagar(m);
    expect(llamadasDeTomar(m)).toHaveLength(0);
    await act(async () => soltar());
    await waitFor(() => expect(botonDeTomar()).not.toHaveAttribute('aria-disabled'));
  });

  // @ac AC-31.14
  it('si mi pago se valida con la confirmación abierta, se va el botón y lo dice', async () => {
    const m = await montarMesa(RUTA);
    act(() => m.cuenta.cerrarPorPersonal('Marisol'));
    await paginaCuenta('Mi cuenta');
    dejarCuenta(m);
    const hoja = await elegirLaDe(m);
    act(() => m.cuenta.validarPago('Marisol'));
    expect(await within(hoja).findByText('Tu pago ya se validó: la puede pagar otra persona de la mesa o la resuelve el mesero.')).toBeInTheDocument();
    sinBoton(/^Yo pago la de/);
    expect(hoja.textContent).not.toMatch(/la tuya sigue cerrada|la puedes cambiar después|se suma completa/i);
    expect(hoja.contains(document.activeElement)).toBe(true);
    expect(llamadasDeTomar(m)).toHaveLength(0);
  });
});

describe('lo que se ve alrededor', () => {
  // @ac AC-31.13
  it('lo escrito en «Otra» sin aplicar sigue ahí cuando la cuenta de la mesa aparece y se va', async () => {
    const m = await montarMesa(RUTA);
    const hoja = await abrirCerrarMiCuenta(m);
    await tocar(m.u, await within(hoja).findByRole('button', { name: 'Otra' }));
    await m.u.type(within(hoja).getByLabelText('Monto de propina (MXN)'), '35');
    const ana = dejarCuenta(m);
    await tarjeta(hoja);
    sinBoton('Cerrar mi cuenta');
    act(() => m.cuenta.quitarDeLaMesa(ana));
    await within(hoja).findByRole('button', { name: 'Cerrar mi cuenta' });
    expect(within(hoja).getByLabelText('Monto de propina (MXN)')).toHaveValue('35');
  });

  // @ac AC-31.13
  it('la propina elegida sigue elegida al volver', async () => {
    const m = await montarMesa(RUTA);
    const hoja = await abrirCerrarMiCuenta(m);
    await tocar(m.u, await within(hoja).findByRole('button', { name: '15 %' }));
    const ana = dejarCuenta(m);
    await tarjeta(hoja);
    act(() => m.cuenta.quitarDeLaMesa(ana));
    await within(hoja).findByRole('button', { name: 'Cerrar mi cuenta' });
    expect(within(hoja).getByRole('button', { name: '15 %' })).toHaveAttribute('aria-pressed', 'true');
  });

  // @ac AC-31.14
  it('si aparece otra con el mismo nombre, la confirmación y el intento leen el nombre vigente', async () => {
    const { m, hoja } = await hastaPagar();
    act(() => m.entrada.fijarMiembro(m.entrada.sentarOtro().id, { alias: 'Ana' }));
    await within(hoja).findByRole('heading', { name: '¿Pagas tú la cuenta de Ana\u00a0●1?' });
    await avanzar(700);
    m.cuenta.fallarUnaVez('tomarCuenta', sinRed());
    await m.u.click(within(hoja).getByRole('button', { name: 'Yo pago la de Ana\u00a0●1 ($130.00)' }));
    expect(await within(hoja).findByText('No nos llegó la respuesta. Seguimos intentando que la cuenta de Ana ●1 pase a la tuya.')).toBeInTheDocument();
  });

  // @ac AC-31.13
  it('con dos cuentas habla en plural', async () => {
    const m = await montarMesa(RUTA);
    dejarCuenta(m);
    dejarCuenta(m, 'Carla', FLAN);
    const t = await tarjeta(await abrirMiOrden(m.u));
    expect(t).toHaveTextContent('Alguien tiene que pagarlas para que cierren las demás cuentas. Si nadie las va a pagar, llama al mesero.');
    act(() => m.cuenta.cerrarPorPersonal('Marisol'));
    await paginaCuenta('Mi cuenta');
    act(() => m.cuenta.validarPago('Marisol'));
    await waitFor(() => expect(screen.getByRole('region', { name: 'Cuentas que quedaron en la mesa' })).toHaveTextContent('Tu pago ya se validó: las puede pagar otra persona de la mesa o las resuelve el mesero.'));
  });

  // @ac AC-31.13
  it('con mi cuenta cerrada, «Llamar al mesero» sale una sola vez, y sale en la confirmación', async () => {
    const m = await montarMesa(RUTA);
    act(() => m.cuenta.cerrarPorPersonal('Marisol'));
    const hoja = await paginaCuenta('Mi cuenta');
    dejarCuenta(m);
    await tarjeta(hoja);
    expect(within(hoja).getAllByRole('button', { name: 'Llamar al mesero' })).toHaveLength(1);
    await elegirLaDe(m);
    expect(within(hoja).getAllByRole('button', { name: 'Llamar al mesero' })).toHaveLength(1);
  });

  // @ac AC-31.14
  it('la confirmación dice también que lo no confirmado no se pidió', async () => {
    const m = await montarMesa(RUTA);
    await m.orden.servicio.agregar(PLATILLO_A, 1, null);
    await screen.findByRole('button', { name: /^1 platillo ·/ });
    act(() => m.cuenta.cerrarPorPersonal('Marisol'));
    await paginaCuenta('Mi cuenta');
    dejarCuenta(m);
    const hoja = await elegirLaDe(m);
    const aLaVista = within(hoja)
      .getAllByText('Lo que no habías confirmado no se pidió.')
      .filter((e) => !e.closest('[hidden]'));
    expect(aLaVista).toHaveLength(1);
  });

  // @ac AC-31.14
  it.each([
    ['429', rechazo(429, 'DEMASIADAS_PETICIONES', {}, 5), 'Vamos un poco rápido. Espera unos segundos e inténtalo de nuevo.'],
    ['rango', rechazo(422, 'TOTAL_FUERA_DE_RANGO'), 'Con esa cuenta, tu total pasaría del máximo permitido. Llama a tu mesero.'],
    ['rechazo sin más', rechazo(422, 'PAYLOAD_INVALIDO'), 'No pudimos completar la acción. Inténtalo de nuevo.'],
  ])('%s: lo dice con sus palabras', async (_caso, error, texto) => {
    const { m } = await hastaPagar();
    m.cuenta.fallarUnaVez('tomarCuenta', error);
    await pagar(m);
    expect(await screen.findByText(texto)).toBeInTheDocument();
    expect(screen.queryByText(SEGUIMOS)).toBeNull();
  });

  // @ac AC-31.14
  it('«Volver» se lleva el «vamos un poco rápido»', async () => {
    const { m, hoja } = await hastaPagar();
    m.cuenta.fallarUnaVez('tomarCuenta', rechazo(429, 'DEMASIADAS_PETICIONES', {}, 5));
    await pagar(m);
    await screen.findByText(/^Vamos un poco rápido/);
    await tocar(m.u, within(hoja).getByRole('button', { name: 'Volver' }));
    await tarjeta();
    expect(screen.queryByText(/^Vamos un poco rápido/)).toBeNull();
  });

  // @ac AC-31.14
  it('cerrar la hoja de la cuenta suelta la confirmación', async () => {
    const { m } = await hastaPagar();
    await alMenu(m.u);
    const orden = await abrirMiOrden(m.u);
    await tocar(m.u, within(orden).getByRole('button', { name: 'Cerrar mi cuenta' }));
    const hoja = await paginaCuenta('Cerrar mi cuenta');
    await tarjeta(hoja);
    expect(screen.queryByRole('heading', { name: '¿Pagas tú la cuenta de Ana?' })).toBeNull();
  });

  // @ac AC-31.14
  it('el resultado se olvida al cerrar la hoja de la cuenta', async () => {
    const { m } = await hastaPagar();
    await pagar(m);
    await screen.findByText(/^Listo: la cuenta de Ana/);
    await alMenu(m.u);
    await abrirMiOrden(m.u);
    expect(screen.queryByText(/^Listo: la cuenta de Ana/)).toBeNull();
  });

  // @ac AC-31.14
  it('y al cerrar «Mi orden»', async () => {
    const { m } = await hastaPagar();
    await alMenu(m.u);
    const orden = await abrirMiOrden(m.u);
    await m.u.click(within(orden).getByRole('button', { name: 'Yo pago la de Ana' }));
    await avanzar(700);
    m.cuenta.fallarUnaVez('tomarCuenta', sinRed());
    await pagar(m);
    await alMenu(m.u);
    await avanzar(10_000);
    const otra = await abrirMiOrden(m.u);
    await within(otra).findByText(/^Listo: la cuenta de Ana/);
    await alMenu(m.u);
    await abrirMiOrden(m.u);
    expect(screen.queryByText(/^Listo: la cuenta de Ana/)).toBeNull();
  });
});

describe('lo que ya se resolvió no se vuelve a ofrecer, y la mesa se relee', () => {
  // @ac AC-31.15
  it('tomada la de Ana, no se ofrece otra vez aunque la mesa llegue atrasada', async () => {
    const { m } = await hastaPagar();
    const soltar = m.entrada.retener('estado');
    await pagar(m);
    await screen.findByText(/^Listo: la cuenta de Ana/);
    expect(sinTarjeta()).toBeNull();
    sinBoton(/^Yo pago la de/);
    soltar();
  });

  // @ac AC-31.15
  it('al tomarla se relee la mesa', async () => {
    const { m, ana } = await hastaPagar();
    const soltar = m.entrada.retener('estado');
    // Ya era mía en el servidor (otra pestaña): contesta 200 sin avisar nada, así que la única lectura nueva es la nuestra.
    act(() => m.cuenta.otroLaToma(ana, { miembro_id: MIEMBRO_CUENTA, alias: 'Yo' }));
    await avanzar(500);
    const antes = lecturasDeMesa(m);
    await pagar(m);
    await screen.findByText(/^Listo: la cuenta de Ana/);
    expect(lecturasDeMesa(m)).toBe(antes + 1);
    soltar();
  });

  // @ac AC-31.14
  it('tras TOTAL_CAMBIADO se relee la mesa', async () => {
    const { m, ana } = await hastaPagar();
    const antes = lecturasDeMesa(m);
    m.cuenta.fallarUnaVez('tomarCuenta', rechazo(409, 'TOTAL_CAMBIADO', { miembro_id: ana, total_centavos: 19500 }));
    await pagar(m);
    await avanzar(500);
    expect(llamadasDeTomar(m)).toHaveLength(1);
    expect(lecturasDeMesa(m)).toBe(antes + 1);
  });

  // @ac AC-31.13
  it('tras CUENTA_EN_LA_MESA al cerrar la mía se relee la mesa', async () => {
    const m = await montarMesa(RUTA);
    const hoja = await abrirCerrarMiCuenta(m);
    await avanzar(100);
    const antes = lecturasDeMesa(m);
    m.cuenta.fallarUnaVez('cerrar', rechazo(409, 'CUENTA_EN_LA_MESA'));
    await tocar(m.u, await within(hoja).findByRole('button', { name: 'Cerrar mi cuenta' }));
    await within(hoja).findByText(/^Antes de cerrar la tuya/);
    expect(lecturasDeMesa(m)).toBe(antes + 1);
  });
});

describe('el servidor simulado contesta como el de verdad', () => {
  // @ac AC-31.16
  it('si con lo de Ana el total no cabe, 422 y no se mueve nada', async () => {
    const m = await montarMesa(RUTA);
    const ana = dejarCuenta(m, 'Ana', [{ nombre: 'Barril', cantidad: 1, importeCentavos: 2_000_000_000 }]);
    await expect(m.cuenta.servicio.tomarCuenta(ana, 2_000_000_000)).rejects.toMatchObject({ estado: 422, codigo: 'TOTAL_FUERA_DE_RANGO' });
    expect(m.cuenta.enLaMesa()).toHaveLength(1);
    expect(m.cuenta.cuenta().consumo_centavos).toBe(48000);
  });

  // @ac AC-31.13
  it('una cuenta en $0 no queda en la mesa', async () => {
    const m = await montarMesa(RUTA);
    const ana = dejarCuenta(m);
    act(() => m.cuenta.cambiarLaDejada(ana, [{ nombre: 'Agua de cortesía', cantidad: 1, importeCentavos: 0 }]));
    expect(m.cuenta.enLaMesa()).toHaveLength(0);
    dejarCuenta(m, 'Carla', [{ nombre: 'Agua de cortesía', cantidad: 1, importeCentavos: 0 }]);
    expect(m.cuenta.enLaMesa()).toHaveLength(0);
  });
});

describe('lo que se dejó de pagar y sí pasó', () => {
  /** El pago no sale, la persona lo deja, y la petición de antes llega al servidor cuando se llama a `llega`. */
  async function dejada() {
    const x = await hastaPagar();
    x.m.cuenta.fallarUnaVez('tomarCuenta', sinRed());
    await pagar(x.m);
    await tocar(x.m.u, await within(x.hoja).findByRole('button', { name: 'Ya no quiero pagarla' }));
    await screen.findByText(/^Dejamos de intentarlo/);
    const llega = () => act(async () => void (await x.m.cuenta.servicio.tomarCuenta(x.ana, 13000)));
    return { ...x, llega };
  }
  const noEsta = () => screen.queryByText('La cuenta de Ana ya no está en la mesa.');
  /** Este teléfono queda en otra sesión: vuelve a entrar y hay que darle tiempo. */
  async function aOtraMesa(m: Mesa) {
    act(() => m.entrada.moverASesion());
    for (let i = 0; i < 20; i += 1) await avanzar(1_000);
    expect(m.entrada.llamadas.filter((l) => l.metodo === 'entrar')).toHaveLength(2);
  }

  // @ac AC-31.14
  it('si la vuelve a elegir y llega la de antes, no lee «ya no está» sino que sí pasó', async () => {
    const { m, hoja, llega } = await dejada();
    await elegirLaDe(m);
    await llega();
    expect(await within(hoja).findByText(SI_PASO)).toBeInTheDocument();
    expect(noEsta()).toBeNull();
    sinBoton(/^Yo pago la de Ana/);
  });

  // @ac AC-31.14
  it('tampoco si mi cuenta llega antes que la mesa', async () => {
    const { m, hoja, llega } = await dejada();
    await elegirLaDe(m);
    const soltar = m.entrada.retener('estado');
    await llega();
    act(() => m.entrada.fijarFase('armando'));
    await avanzar(500);
    await act(async () => soltar());
    await avanzar(500);
    expect(await within(hoja).findByText(SI_PASO)).toBeInTheDocument();
    expect(noEsta()).toBeNull();
  });

  // @ac AC-31.14
  it('con la de Beto confirmándose, se ve ahí, el botón vuelve a esperar y el «Listo» de Beto no lo borra', async () => {
    const { m, hoja, llega } = await dejada();
    dejarCuenta(m, 'Beto', FLAN);
    await elegirLaDe(m, 'Beto');
    await llega();
    const aviso = await within(hoja).findByText(SI_PASO);
    expect(hoja.contains(aviso) && aviso.closest('[hidden]') === null).toBe(true);
    expect(aviso.closest('[role="status"]')).toHaveFocus();
    const antes = llamadasDeTomar(m).length;
    await pagar(m, 'Beto'); // pegado al aviso, que movió el botón: no paga
    expect(llamadasDeTomar(m)).toHaveLength(antes);
    await avanzar(700);
    await pagar(m, 'Beto');
    const listo = await screen.findByText(/^Listo: la cuenta de Beto/);
    await waitFor(() => expect(listo).toHaveFocus());
    expect(screen.getByText(SI_PASO)).toBeInTheDocument();
    await tocar(m.u, within(hoja).getByRole('button', { name: 'Entendido' }));
    expect(screen.queryByText(SI_PASO)).toBeNull();
    expect(hoja).toHaveFocus();
    expect(screen.getByText(/^Listo: la cuenta de Beto/)).toBeInTheDocument();
  });

  // @ac AC-31.14
  it('sin ninguna hoja se ve sobre el menú, se sigue viendo en «Mi orden», y se dice una sola vez', async () => {
    const { m, llega } = await dejada();
    await alMenu(m.u);
    await llega();
    expect(await screen.findByText(SI_PASO)).toBeInTheDocument();
    const orden = await abrirMiOrden(m.u);
    expect(within(orden).getByText(SI_PASO)).toBeInTheDocument();
    expect(screen.getAllByText(SI_PASO)).toHaveLength(1);
    await alMenu(m.u);
    await pasaElFrenoDelAviso();
    await tocar(m.u, await screen.findByRole('button', { name: 'Entendido' })); // cerrar la hoja no lo borra: sólo «Entendido»
    act(() => m.entrada.fijarFase('armando'));
    await avanzar(1_000);
    expect(screen.queryByText(SI_PASO)).toBeNull();
  });

  // @ac AC-31.14
  it('que pase la dejada no detiene el pago de Beto que sigue sin respuesta', async () => {
    const { m, llega } = await dejada();
    const beto = dejarCuenta(m, 'Beto', FLAN);
    await elegirLaDe(m, 'Beto');
    m.cuenta.fallarUnaVez('tomarCuenta', sinRed());
    await pagar(m, 'Beto');
    await screen.findByText(/Seguimos intentando que la cuenta de Beto/);
    await llega();
    await screen.findByText(SI_PASO);
    expect(screen.getByText(/Seguimos intentando que la cuenta de Beto/)).toBeInTheDocument();
    await avanzar(30_000);
    expect(await screen.findByText(/^Listo: la cuenta de Beto/)).toBeInTheDocument();
    expect(llamadasDeTomar(m).filter(([id]) => id === beto).length).toBeGreaterThan(1);
  });

  // @ac AC-31.14
  it('dejada desde la tarjeta de «Mi orden», mi cuenta se relee', async () => {
    const { m, hoja } = await hastaPagar();
    for (let i = 0; i < 10; i += 1) m.cuenta.fallarUnaVez('tomarCuenta', sinRed());
    await pagar(m);
    await within(hoja).findByText(SEGUIMOS);
    await alMenu(m.u);
    const orden = await abrirMiOrden(m.u);
    await avanzar(500);
    const antes = lecturasDeCuenta(m);
    await tocar(m.u, within(orden).getByRole('button', { name: 'Ya no quiero pagarla' }));
    await waitFor(() => expect(lecturasDeCuenta(m)).toBeGreaterThan(antes));
  });

  // @ac AC-31.14
  it('en otra mesa no se enseña lo de la anterior', async () => {
    const { m, llega } = await dejada();
    await llega();
    await screen.findByText(SI_PASO);
    await aOtraMesa(m);
    expect(screen.queryByText(SI_PASO)).toBeNull();
  });

  // @ac AC-31.14
  it('lo dejado en la mesa anterior no se sigue vigilando en la otra', async () => {
    const { m } = await dejada();
    await alMenu(m.u);
    await aOtraMesa(m);
    const antes = lecturasDeCuenta(m);
    act(() => m.entrada.fijarFase('armando'));
    await avanzar(1_000);
    expect(lecturasDeCuenta(m)).toBe(antes);
  });

  // @ac AC-31.14
  it('el «Listo» de Beto sigue a la vista cuando la de Ana pasa después', async () => {
    const { m, llega } = await dejada();
    dejarCuenta(m, 'Beto', FLAN);
    await elegirLaDe(m, 'Beto');
    await pagar(m, 'Beto');
    await screen.findByText(/^Listo: la cuenta de Beto/);
    await llega();
    await screen.findByText(SI_PASO);
    expect(screen.getByText(/^Listo: la cuenta de Beto/)).toBeInTheDocument();
  });

  // @ac AC-31.14
  it('dos dejadas que pasan se dicen las dos, y «Entendido» quita ambas', async () => {
    const { m, hoja, llega } = await dejada();
    const beto = dejarCuenta(m, 'Beto', FLAN);
    await elegirLaDe(m, 'Beto');
    m.cuenta.fallarUnaVez('tomarCuenta', sinRed());
    await pagar(m, 'Beto');
    await tocar(m.u, await within(hoja).findByRole('button', { name: 'Ya no quiero pagarla' }));
    await llega();
    await screen.findByText(SI_PASO);
    await act(async () => void (await m.cuenta.servicio.tomarCuenta(beto, 6000)));
    expect(await screen.findByText(SI_PASO.replace('Ana', 'Beto'))).toBeInTheDocument();
    expect(screen.getByText(SI_PASO)).toBeInTheDocument();
    await tocar(m.u, within(hoja).getByRole('button', { name: 'Entendido' }));
    expect(screen.queryByText(/sí pasó a la tuya/)).toBeNull();
  });

  // @ac AC-31.14
  it('si la vuelve a pagar y mi cuenta llega antes que la respuesta, sólo lee «Listo»', async () => {
    const { m } = await dejada();
    await elegirLaDe(m);
    const soltar = m.cuenta.retenerRespuesta('tomarCuenta');
    await pagar(m);
    act(() => m.entrada.fijarFase('armando'));
    await avanzar(1_000);
    expect(screen.queryByText(SI_PASO)).toBeNull();
    await act(async () => soltar());
    expect(await screen.findByText(/^Listo: la cuenta de Ana/)).toBeInTheDocument();
    expect(screen.queryByText(SI_PASO)).toBeNull();
  });

  // @ac AC-31.14
  it('ya dicho y con «Entendido», la mesa no vuelve a pedir mi cuenta y un fallo de lectura se dice', async () => {
    const { m, hoja, llega } = await dejada();
    await llega();
    await tocar(m.u, await within(hoja).findByRole('button', { name: 'Entendido' }));
    await alMenu(m.u);
    await avanzar(1_000);
    const antes = lecturasDeCuenta(m);
    act(() => m.entrada.fijarFase('armando'));
    await avanzar(1_000);
    expect(lecturasDeCuenta(m)).toBe(antes);
    m.cuenta.fallarUnaVez('obtener', sinRed());
    const otra = await abrirCerrarMiCuenta(m);
    expect(await within(otra).findByText(SIGUE_COMO_ESTABA)).toBeInTheDocument();
  });

  // @ac AC-31.14
  it('con el aviso a la vista, una lectura fallida no añade «tu cuenta sigue como estaba»', async () => {
    const { m, llega } = await dejada();
    await llega();
    await screen.findByText(SI_PASO);
    const antes = lecturasDeCuenta(m);
    m.cuenta.fallarUnaVez('obtener', sinRed());
    act(() => m.entrada.fijarFase('armando'));
    await waitFor(() => expect(lecturasDeCuenta(m)).toBeGreaterThan(antes));
    await avanzar(200);
    expect(screen.queryByText(SIGUE_COMO_ESTABA)).toBeNull();
  });

  // @ac AC-31.14
  it('si leer mi cuenta falla, se vuelve a pedir hasta que se ve que pasó', async () => {
    const { m, llega } = await dejada();
    for (let i = 0; i < 3; i += 1) m.cuenta.fallarUnaVez('obtener', sinRed());
    await llega();
    for (let i = 0; i < 60; i += 1) await avanzar(1_000);
    expect(screen.getByText(SI_PASO)).toBeInTheDocument();
  });
});

describe('con un pago sin saber, lo que la persona intenta siempre contesta', () => {
  /** Mi cuenta la cerró el personal, y el pago de la de Ana se queda sin respuesta. */
  async function enDudaConLaMiaCerrada() {
    const m = await montarMesa(RUTA);
    act(() => m.cuenta.cerrarPorPersonal('Marisol'));
    const hoja = await paginaCuenta('Mi cuenta');
    dejarCuenta(m);
    await elegirLaDe(m);
    for (let i = 0; i < 80; i += 1) m.cuenta.fallarUnaVez('tomarCuenta', sinRed());
    await pagar(m);
    await within(hoja).findByText(SEGUIMOS);
    await tocar(m.u, within(hoja).getByRole('button', { name: 'Volver' }));
    return { m, hoja };
  }
  const EN_DUDA = 'Sin conexión. Revisa tu red e inténtalo otra vez.';

  // @ac AC-31.14
  it.each([
    ['429', rechazo(429, 'DEMASIADAS_PETICIONES'), 'Vamos un poco rápido. Espera unos segundos e inténtalo de nuevo.'],
    ['sin red', sinRed(), EN_DUDA],
    ['500', rechazo(500, 'ERROR_INTERNO'), 'No pudimos completar la acción. Inténtalo de nuevo.'],
  ])('«Ya pagué» con %s lo dice, también ya sin reintentos, y sin «sigue como estaba»', async (_caso, error, texto) => {
    const { m, hoja } = await enDudaConLaMiaCerrada();
    for (let i = 0; i < 200; i += 1) await avanzar(1_000); // pasa a «ya no lo intentamos solos»
    await within(hoja).findByText(/ya no lo intentamos solos/);
    m.cuenta.fallarUnaVez('yaPague', error);
    await tocar(m.u, within(hoja).getByRole('button', { name: 'Ya pagué' }));
    expect(await within(hoja).findByText(texto)).toBeInTheDocument();
    expect(hoja.textContent).not.toMatch(/sigue como estaba/);
  });

  // @ac AC-31.14
  it('lo que se repite solo no borra esa respuesta', async () => {
    const { m, hoja } = await enDudaConLaMiaCerrada();
    m.cuenta.fallarUnaVez('yaPague', sinRed());
    await tocar(m.u, within(hoja).getByRole('button', { name: 'Ya pagué' }));
    await within(hoja).findByText(EN_DUDA);
    const antes = llamadasDeTomar(m).length;
    await avanzar(25_000);
    expect(llamadasDeTomar(m).length).toBeGreaterThan(antes);
    expect(within(hoja).getByText(EN_DUDA)).toBeInTheDocument();
  });

  // @ac AC-31.14
  it('el aviso de la credencial sale aunque venga de una lectura', async () => {
    const { m, hoja } = await enDudaConLaMiaCerrada();
    for (let i = 0; i < 6; i += 1) m.cuenta.fallarUnaVez('obtener', rechazo(401, 'NO_AUTENTICADO'));
    act(() => m.entrada.fijarFase('armando'));
    expect(await within(hoja).findByText('Tu lugar en la mesa venció. Vuelve a escanear el código de la mesa.')).toBeInTheDocument();
  });

  // @ac AC-31.14
  it('un 4xx que no es de Carta en el primer intento dice que no se pudo y no se repite', async () => {
    const { m, hoja } = await hastaPagar();
    m.cuenta.fallarUnaVez('tomarCuenta', rechazo(403, 'ERROR_INTERNO'));
    await pagar(m);
    expect(await within(hoja).findByText('No pudimos completar la acción. Inténtalo de nuevo.')).toBeInTheDocument();
    await avanzar(30_000);
    expect(llamadasDeTomar(m)).toHaveLength(1);
    expect(screen.queryByText(SEGUIMOS)).toBeNull();
  });
});

describe('mientras el pago que ya se vio hecho sigue en camino', () => {
  // @ac AC-31.14
  it('«Cerrar mi cuenta» se ve ocupado y responde al llegar', async () => {
    const { m, hoja } = await hastaPagar();
    m.cuenta.fallarUnaVez('tomarCuenta', sinRed());
    await pagar(m);
    await within(hoja).findByText(SEGUIMOS);
    const soltar = m.cuenta.retenerRespuesta('tomarCuenta'); // la repetición se aplica y su respuesta tarda
    await avanzar(5_000);
    await screen.findByText(/^Listo: la cuenta de Ana/);
    const cerrar = within(hoja).getByRole('button', { name: 'Cerrar mi cuenta' });
    expect(cerrar).toHaveAttribute('aria-disabled', 'true');
    await act(async () => soltar());
    await waitFor(() => expect(cerrar).not.toHaveAttribute('aria-disabled'));
  });

  // @ac AC-31.14
  it('con mi cuenta cerrada, «Ya pagué» también', async () => {
    const m = await montarMesa(RUTA);
    act(() => m.cuenta.cerrarPorPersonal('Marisol'));
    const hoja = await paginaCuenta('Mi cuenta');
    dejarCuenta(m);
    await elegirLaDe(m);
    m.cuenta.fallarUnaVez('tomarCuenta', sinRed());
    await pagar(m);
    await within(hoja).findByText(SEGUIMOS);
    await tocar(m.u, within(hoja).getByRole('button', { name: 'Volver' }));
    const soltar = m.cuenta.retenerRespuesta('tomarCuenta');
    await avanzar(5_000);
    await screen.findByText(/^Listo: la cuenta de Ana/);
    const pague = within(hoja).getByRole('button', { name: 'Ya pagué' });
    expect(pague).toHaveAttribute('aria-disabled', 'true');
    await act(async () => soltar());
    await waitFor(() => expect(pague).not.toHaveAttribute('aria-disabled'));
  });

  // @ac AC-31.13
  it('lo que se contestó de la cuenta de la mesa no reaparece junto al «Listo»', async () => {
    const m = await montarMesa(RUTA);
    await abrirCerrarMiCuenta(m);
    const hoja = await paginaCuenta('Cerrar mi cuenta');
    const ANTES = 'Antes de cerrar la tuya, alguien tiene que pagar la cuenta que quedó en la mesa.';
    m.cuenta.fallarUnaVez('cerrar', rechazo(409, 'CUENTA_EN_LA_MESA'));
    await tocar(m.u, within(hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    await within(hoja).findByText(ANTES);
    dejarCuenta(m);
    await tarjeta(hoja);
    await elegirLaDe(m);
    await pagar(m);
    await screen.findByText(/^Listo: la cuenta de Ana/);
    expect(screen.queryByText(ANTES)).toBeNull();
  });
});
