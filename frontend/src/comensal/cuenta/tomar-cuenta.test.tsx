/**
 * «Yo pago la de Ana» en el teléfono (T-4.53, AC-31.13 a AC-31.16). Aquí el servidor es simulado; el recorrido con dos
 * teléfonos contra el servidor de verdad está en el paso G de `frontend/scripts/verificar-personal.mjs`.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { CODIGO_SEMILLA } from '../../mocks/servicioEntradaSimulado';
import { MIEMBRO_CUENTA } from '../../mocks/servicioCuentaSimulado';
import { abrirMiOrden, avanzar, montarMesa } from '../orden/utilesPrueba';
import { crearServicioCuenta } from './servicioCuenta';

const RUTA = `/m/${CODIGO_SEMILLA}/menu`;

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => true });
});

type Mesa = Awaited<ReturnType<typeof montarMesa>>;

const CERVEZAS = [{ nombre: 'Cerveza', cantidad: 2, importeCentavos: 13000 }];

/** El personal dejó la cuenta de alguien en la mesa: se sienta, se le pone nombre y queda «flotante» con lo que pidió. */
function dejarCuenta(m: Mesa, alias = 'Ana', platillos = CERVEZAS): string {
  let id = '';
  act(() => {
    const quien = m.entrada.sentarOtro();
    id = quien.id;
    m.entrada.fijarMiembro(id, { alias });
    m.cuenta.dejarEnLaMesa({ miembroId: id, alias, color: quien.color_avatar, platillos });
  });
  return id;
}
const tarjeta = (dentro: HTMLElement = document.body) => within(dentro).findByRole('region', { name: 'Cuentas que quedaron en la mesa' });
const sinTarjeta = () => screen.queryByRole('region', { name: 'Cuentas que quedaron en la mesa' });
const dialogo = (nombre: string | RegExp) => screen.findByRole('dialog', { name: nombre });
const llamadasDeTomar = (m: Mesa) => m.cuenta.llamadas.filter((l) => l.metodo === 'tomarCuenta').map((l) => l.argumentos);
const botonDeTomar = (nombre = 'Ana') => screen.getByRole('button', { name: new RegExp(`^Yo pago la de ${nombre}`) });

/** «Mi orden» → «Cerrar mi cuenta». */
async function abrirCerrarMiCuenta(m: Mesa) {
  const orden = await abrirMiOrden(m.u);
  await m.u.click(within(orden).getByRole('button', { name: 'Cerrar mi cuenta' }));
  return dialogo(/^(Cerrar mi cuenta|Mi cuenta)$/);
}
/** De la tarjeta a la confirmación, y ya pasado el enfriamiento de lo recién abierto. */
async function elegirLaDe(m: Mesa, nombre = 'Ana') {
  await m.u.click(await screen.findByRole('button', { name: `Yo pago la de ${nombre}` }));
  const hoja = await dialogo('Pagar otra cuenta');
  within(hoja).getByRole('heading', { name: `¿Pagas tú la cuenta de ${nombre}?` });
  await avanzar(700);
  return hoja;
}
/** El toque que paga, en la confirmación. */
const pagar = async (m: Mesa, nombre = 'Ana') => m.u.click(botonDeTomar(nombre));

describe('AC-31.13: la cuenta que quedó se le dice a toda la mesa', () => {
  // @ac AC-31.13
  it('en «Mi orden» se ve de quién es, cuánto suma, sus platillos y las dos salidas', async () => {
    const m = await montarMesa(RUTA);
    dejarCuenta(m);
    const orden = await abrirMiOrden(m.u);
    const t = await tarjeta(orden);
    expect(within(t).getByRole('heading', { name: 'La cuenta de Ana quedó en la mesa: $130.00' })).toBeInTheDocument();
    expect(within(within(t).getByRole('list', { name: 'Platillos de Ana' })).getByRole('listitem')).toHaveTextContent('2 × Cerveza$130.00');
    expect(t).toHaveTextContent('Alguien tiene que pagarla para que cierren las demás.');
    expect(within(t).getByRole('button', { name: 'Yo pago la de Ana' })).toBeInTheDocument();
    // Las dos salidas, y «Llamar al mesero» una sola vez en la hoja.
    expect(within(orden).getAllByRole('button', { name: 'Llamar al mesero' })).toHaveLength(1);
    expect(within(t).getByRole('button', { name: 'Llamar al mesero' })).toBeInTheDocument();
  });

  // @ac AC-31.13
  it('al tocar «Cerrar mi cuenta» sale la hoja con las dos salidas y no ofrece cerrar', async () => {
    const m = await montarMesa(RUTA);
    dejarCuenta(m);
    const hoja = await abrirCerrarMiCuenta(m);
    const t = await tarjeta(hoja);
    expect(within(t).getByRole('button', { name: 'Yo pago la de Ana' })).toBeInTheDocument();
    expect(within(hoja).getAllByRole('button', { name: 'Llamar al mesero' })).toHaveLength(1);
    expect(within(hoja).queryByRole('button', { name: 'Cerrar mi cuenta' })).toBeNull();
    expect(within(hoja).getByRole('button', { name: 'Seguir pidiendo' })).toBeInTheDocument();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });

  // @ac AC-31.13
  it('si el teléfono aún no sabía, el 409 lo dice y la tarjeta llega sin que se sume nada', async () => {
    const m = await montarMesa(RUTA);
    const hoja = await abrirCerrarMiCuenta(m);
    const soltar = m.entrada.retener('estado'); // el aviso de la mesa todavía no llega
    dejarCuenta(m);
    await m.u.click(within(hoja).getByRole('button', { name: 'Cerrar mi cuenta' }));
    expect(await within(hoja).findByText('Antes de cerrar la tuya, alguien tiene que pagar la cuenta que quedó en la mesa.')).toBeInTheDocument();
    soltar();
    await tarjeta(hoja);
    expect(llamadasDeTomar(m)).toHaveLength(0);
    expect(m.cuenta.cuenta().consumo_centavos).toBe(48000);
  });

  // @ac AC-31.13
  it('si nadie la va a pagar, «Llamar al mesero» desde ahí enseña su enfriamiento de 3 minutos', async () => {
    const m = await montarMesa(RUTA);
    dejarCuenta(m);
    const hoja = await abrirCerrarMiCuenta(m);
    const t = await tarjeta(hoja);
    await m.u.click(within(t).getByRole('button', { name: 'Llamar al mesero' }));
    const boton = await within(t).findByRole('button', { name: /Mesero avisado/ });
    expect(boton).toBeDisabled();
    expect(boton).toHaveTextContent('otra llamada en 3:00');
  });

  // @ac AC-31.13
  it('quien ya cerró la suya la ve y puede tomarla; quien ya pagó la ve sin un botón que iba a fallar', async () => {
    const m = await montarMesa(RUTA);
    act(() => m.cuenta.cerrarPorPersonal('Marisol'));
    await dialogo('Mi cuenta');
    dejarCuenta(m);
    const t = await tarjeta();
    expect(within(t).getByRole('button', { name: 'Yo pago la de Ana' })).toBeInTheDocument();
    act(() => m.cuenta.validarPago('Marisol'));
    await waitFor(() => expect(within(t).queryByRole('button', { name: /^Yo pago la de/ })).toBeNull());
    expect(t).toHaveTextContent('Tu pago ya se validó: la puede pagar otra persona de la mesa o la resuelve el mesero.');
    expect(within(t).getByRole('button', { name: 'Llamar al mesero' })).toBeInTheDocument();
  });

  // @ac AC-31.13
  it('si la cuenta aparece con «Cerrar mi cuenta» enfocado, el foco pasa a la tarjeta', async () => {
    const m = await montarMesa(RUTA);
    const hoja = await abrirCerrarMiCuenta(m);
    const cerrar = await within(hoja).findByRole('button', { name: 'Cerrar mi cuenta' });
    act(() => cerrar.focus());
    dejarCuenta(m);
    const t = await tarjeta(hoja);
    await waitFor(() => expect(document.activeElement).toBe(within(t).getByRole('heading', { name: /^La cuenta de Ana quedó/ })));
  });

  // @ac AC-31.13
  it('dos con el mismo nombre se distinguen por número, como en la app del mesero, y «tú» también', async () => {
    const m = await montarMesa(RUTA);
    act(() => m.entrada.fijarMiembro(MIEMBRO_CUENTA, { alias: 'Ana' }));
    dejarCuenta(m, 'Ana', CERVEZAS);
    dejarCuenta(m, 'ana', [{ nombre: 'Flan', cantidad: 1, importeCentavos: 6000 }]);
    const t = await tarjeta(await abrirMiOrden(m.u));
    expect(within(t).getByRole('heading', { name: 'La cuenta de Ana ●2 quedó en la mesa: $130.00' })).toBeInTheDocument();
    expect(within(t).getByRole('heading', { name: 'La cuenta de ana ●3 quedó en la mesa: $60.00' })).toBeInTheDocument();
    expect(t).toHaveTextContent('Tú eres Ana ●1.');
    expect(within(t).getByRole('button', { name: 'Yo pago la de Ana ●2' })).toBeInTheDocument();
    expect(within(t).getByRole('button', { name: 'Yo pago la de ana ●3' })).toBeInTheDocument();
  });
});

describe('AC-31.14: confirmar después de ver los platillos y el total', () => {
  // @ac AC-31.14
  it('la petición lleva el total que se vio, contra la ruta de la cuenta que quedó', async () => {
    const pedidas: { url: string; metodo?: string; cuerpo?: string }[] = [];
    const buscar = (async (url: RequestInfo | URL, init?: RequestInit) => {
      pedidas.push({ url: String(url), metodo: init?.method, cuerpo: String(init?.body) });
      return new Response(JSON.stringify({ miembro_id: MIEMBRO_CUENTA, estado: 'pidiendo', partidas: [], consumo_centavos: 0, total_a_cobrar_centavos: 0 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    await crearServicioCuenta(buscar).tomarCuenta('00000000-0000-4000-8000-000000000002', 13000);
    expect(pedidas).toEqual([{ url: '/api/v1/p/miembros/00000000-0000-4000-8000-000000000002/tomar-cuenta', metodo: 'POST', cuerpo: '{"total_visto_centavos":13000}' }]);
  });

  // @ac AC-31.14
  it('enseña los platillos y el total, paga y ofrece cerrar ya la suya con lo de Ana dentro', async () => {
    const m = await montarMesa(RUTA);
    const ana = dejarCuenta(m);
    await abrirCerrarMiCuenta(m);
    const hoja = await elegirLaDe(m);
    expect(within(within(hoja).getByRole('list', { name: 'Platillos de Ana' })).getByRole('listitem')).toHaveTextContent('2 × Cerveza$130.00');
    expect(within(hoja).getByTestId('total-en-la-mesa')).toHaveTextContent('$130.00');
    expect(within(hoja).getByRole('button', { name: 'Yo pago la de Ana ($130.00)' })).toBeInTheDocument();
    expect(llamadasDeTomar(m)).toHaveLength(0);
    await pagar(m);
    const aviso = await screen.findByText('Listo: la cuenta de Ana ya está en la tuya. Ya puedes cerrar la tuya.');
    expect(llamadasDeTomar(m)).toEqual([[ana, 13000]]);
    await waitFor(() => expect(document.activeElement).toBe(aviso));
    const cerrar = await dialogo('Cerrar mi cuenta');
    await waitFor(() => expect(within(cerrar).getByTestId('consumo')).toHaveTextContent('$610.00'));
    expect(sinTarjeta()).toBeNull();
    expect(within(cerrar).getByRole('button', { name: 'Cerrar mi cuenta' })).toBeInTheDocument();
  });

  // @ac AC-31.14
  it('desde «Mi orden» también se confirma, en la hoja de la cuenta y nunca con dos hojas', async () => {
    const m = await montarMesa(RUTA);
    dejarCuenta(m);
    await abrirMiOrden(m.u);
    await elegirLaDe(m);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    await m.u.click(screen.getByRole('button', { name: 'Volver' }));
    expect(await dialogo('Cerrar mi cuenta')).toBeInTheDocument();
    expect(llamadasDeTomar(m)).toHaveLength(0);
  });

  // @ac AC-31.14
  it('TOTAL_CAMBIADO: el total nuevo, otro toque, y un toque pegado al cambio no paga', async () => {
    const m = await montarMesa(RUTA);
    const ana = dejarCuenta(m);
    await abrirCerrarMiCuenta(m);
    const hoja = await elegirLaDe(m);
    const soltar = m.entrada.retener('estado'); // el total cambia y el aviso aún no llega
    act(() => m.cuenta.cambiarLaDejada(ana, [{ nombre: 'Cerveza', cantidad: 3, importeCentavos: 19500 }]));
    await pagar(m);
    expect(await within(hoja).findByText('El total cambió: ahora son $195.00. Revísalo y toca otra vez.')).toBeInTheDocument();
    const nuevo = within(hoja).getByRole('button', { name: /Yo pago la de Ana|Actualizando/ });
    expect(nuevo).toHaveAttribute('aria-disabled', 'true'); // sin los platillos nuevos no se paga
    await m.u.click(nuevo);
    expect(llamadasDeTomar(m)).toEqual([[ana, 13000]]);
    soltar();
    await waitFor(() => expect(within(hoja).getByRole('listitem')).toHaveTextContent('3 × Cerveza$195.00'));
    await pagar(m); // pegado al cambio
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
  it('si el total cambia con la confirmación a la vista, el toque que venía en camino no paga el importe nuevo', async () => {
    const m = await montarMesa(RUTA);
    const ana = dejarCuenta(m);
    await abrirCerrarMiCuenta(m);
    const hoja = await elegirLaDe(m);
    act(() => m.cuenta.cambiarLaDejada(ana, [{ nombre: 'Cerveza', cantidad: 1, importeCentavos: 6500 }]));
    await within(hoja).findByRole('button', { name: 'Yo pago la de Ana ($65.00)' });
    await pagar(m);
    await pagar(m); // un doble toque no la paga: el segundo vuelve a contar
    expect(llamadasDeTomar(m)).toHaveLength(0);
    expect(within(hoja).getByText('El total cambió: ahora son $65.00. Revísalo y toca otra vez.')).toBeInTheDocument();
    await avanzar(700);
    await pagar(m);
    await screen.findByText(/^Listo: la cuenta de Ana/);
    expect(llamadasDeTomar(m)).toEqual([[ana, 6500]]);
  });

  // @ac AC-31.14
  it('sin respuesta nunca dice que no se hizo: repite solo el mismo pago y lo confirma', async () => {
    const m = await montarMesa(RUTA);
    const ana = dejarCuenta(m);
    await abrirCerrarMiCuenta(m);
    const hoja = await elegirLaDe(m);
    m.cuenta.perderRespuesta('tomarCuenta');
    await pagar(m);
    expect(await within(hoja).findByText('No nos llegó la respuesta. Todavía no sabemos si la cuenta de Ana ya pasó a la tuya: lo estamos comprobando.')).toBeInTheDocument();
    expect(hoja.textContent).not.toMatch(/sigue como estaba|no se hizo|no pudimos completar/i);
    expect(within(hoja).queryByRole('button', { name: /^Yo pago la de Ana/ })).toBeNull();
    expect(llamadasDeTomar(m)).toEqual([[ana, 13000]]);
    await avanzar(5_000);
    await screen.findByText(/^Listo: la cuenta de Ana ya está en la tuya/);
    expect(llamadasDeTomar(m)).toEqual([
      [ana, 13000],
      [ana, 13000],
    ]);
    expect(m.cuenta.cuenta().consumo_centavos).toBe(61000); // no se sumó dos veces
  });

  // @ac AC-31.14
  it('en duda no se ofrece tomar otra, y «Comprobar ahora» no espera', async () => {
    const m = await montarMesa(RUTA);
    const ana = dejarCuenta(m);
    dejarCuenta(m, 'Carla', [{ nombre: 'Flan', cantidad: 1, importeCentavos: 6000 }]);
    await abrirCerrarMiCuenta(m);
    const hoja = await elegirLaDe(m);
    m.cuenta.perderRespuesta('tomarCuenta');
    await pagar(m);
    await m.u.click(await within(hoja).findByRole('button', { name: 'Volver' }));
    const t = await tarjeta();
    expect(within(t).queryByRole('button', { name: 'Yo pago la de Carla' })).toBeNull();
    expect(t).toHaveTextContent('Comprobando si la cuenta de Ana ya pasó a la tuya…');
    await m.u.click(within(t).getByRole('button', { name: 'Comprobar ahora' }));
    await screen.findByText(/^Listo: la cuenta de Ana ya está en la tuya/);
    expect(llamadasDeTomar(m)).toEqual([
      [ana, 13000],
      [ana, 13000],
    ]);
  });

  // @ac AC-31.14
  it('si a los 3 minutos sigue sin saberse, deja de repetir y pregunta; intentarlo otra vez es seguro', async () => {
    const m = await montarMesa(RUTA);
    const ana = dejarCuenta(m);
    await abrirCerrarMiCuenta(m);
    const hoja = await elegirLaDe(m);
    for (let i = 0; i < 60; i += 1) m.cuenta.fallarUnaVez('tomarCuenta', new ErrorApi(503, 'SERVICIO_OCUPADO', 'Ocupado.'));
    await pagar(m);
    for (let i = 0; i < 40; i += 1) await avanzar(5_000);
    const pregunta = await within(hoja).findByText('No pudimos comprobar si la cuenta de Ana pasó a la tuya. Puedes intentarlo otra vez: no se suma dos veces.');
    expect(pregunta).toBeInTheDocument();
    const veces = llamadasDeTomar(m).length;
    await avanzar(120_000);
    expect(llamadasDeTomar(m)).toHaveLength(veces);
    for (let i = 0; i < 60; i += 1) m.cuenta.fallarUnaVez('tomarCuenta', new ErrorApi(503, 'SERVICIO_OCUPADO', 'Ocupado.'));
    await m.u.click(within(hoja).getByRole('button', { name: 'Intentar otra vez' }));
    expect(llamadasDeTomar(m)).toHaveLength(veces + 1);
    expect(llamadasDeTomar(m).every(([id, total]) => id === ana && total === 13000)).toBe(true);
  });

  // @ac AC-31.14
  it('con el pago ya validado (409) lo dice y no suma nada', async () => {
    const m = await montarMesa(RUTA);
    dejarCuenta(m);
    await abrirCerrarMiCuenta(m);
    await elegirLaDe(m);
    m.cuenta.fallarUnaVez('tomarCuenta', new ErrorApi(409, 'PAGO_YA_VALIDADO', 'Tu pago ya se validó.'));
    await pagar(m);
    expect(await screen.findByText('Tu pago ya se validó: esa cuenta la puede pagar otra persona de la mesa o la resuelve el mesero.')).toBeInTheDocument();
    expect(m.cuenta.cuenta().consumo_centavos).toBe(48000);
  });
});

describe('AC-31.15: la toma sólo la primera persona', () => {
  // @ac AC-31.15
  it('si otra persona la tomó antes, dice quién la paga, sin error y sin sumar nada', async () => {
    const m = await montarMesa(RUTA);
    const ana = dejarCuenta(m);
    const beto = m.entrada.sentarOtro();
    act(() => m.entrada.fijarMiembro(beto.id, { alias: 'Beto' }));
    await abrirCerrarMiCuenta(m);
    const hoja = await elegirLaDe(m);
    const soltar = m.entrada.retener('estado'); // el aviso de que Beto la tomó todavía no llega
    act(() => m.cuenta.otroLaToma(ana, { miembro_id: beto.id, alias: 'Beto' }));
    await pagar(m);
    const aviso = await within(hoja).findByText('Beto ya paga la de Ana.');
    expect(aviso).not.toHaveAttribute('role', 'alert');
    await waitFor(() => expect(document.activeElement).toBe(aviso));
    expect(within(hoja).queryByRole('alert')).toBeNull();
    soltar();
    await waitFor(() => expect(sinTarjeta()).toBeNull());
    expect(within(hoja).getByTestId('consumo')).toHaveTextContent('$480.00');
    expect(screen.getByText('Beto ya paga la de Ana.')).toBeInTheDocument();
    expect(screen.queryByText('La cuenta de Ana ya no está en la mesa.')).toBeNull();
  });

  // @ac AC-31.15
  it('con el mismo nombre dice cuál la paga y cuál es la que se fue', async () => {
    const m = await montarMesa(RUTA);
    const ana = dejarCuenta(m);
    const otra = m.entrada.sentarOtro();
    act(() => m.entrada.fijarMiembro(otra.id, { alias: 'Ana' }));
    await abrirCerrarMiCuenta(m);
    await m.u.click(await screen.findByRole('button', { name: 'Yo pago la de Ana ●1' }));
    const hoja = await dialogo('Pagar otra cuenta');
    within(hoja).getByRole('heading', { name: '¿Pagas tú la cuenta de Ana ●1?' });
    await avanzar(700);
    const soltar = m.entrada.retener('estado');
    act(() => m.cuenta.otroLaToma(ana, { miembro_id: otra.id, alias: 'Ana' }));
    await m.u.click(within(hoja).getByRole('button', { name: 'Yo pago la de Ana ●1 ($130.00)' }));
    expect(await within(hoja).findByText('Ana ●2 ya paga la de Ana ●1.')).toBeInTheDocument();
    soltar();
  });

  // @ac AC-31.15
  it('si desaparece mientras la mira (la pasaron o se canceló), vuelve a la cuenta, lo dice y el foco va ahí', async () => {
    const m = await montarMesa(RUTA);
    const ana = dejarCuenta(m);
    await abrirCerrarMiCuenta(m);
    await elegirLaDe(m);
    act(() => m.cuenta.quitarDeLaMesa(ana));
    const aviso = await screen.findByText('La cuenta de Ana ya no está en la mesa.');
    expect(await dialogo('Cerrar mi cuenta')).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(aviso));
    expect(llamadasDeTomar(m)).toHaveLength(0);
  });

  // @ac AC-31.15
  it('un 404 al pagar relee la mesa y no enseña un error', async () => {
    const m = await montarMesa(RUTA);
    const ana = dejarCuenta(m);
    await abrirCerrarMiCuenta(m);
    const hoja = await elegirLaDe(m);
    const soltar = m.entrada.retener('estado');
    act(() => m.cuenta.quitarDeLaMesa(ana));
    const antes = m.entrada.llamadas.filter((l) => l.metodo === 'estado').length;
    await pagar(m);
    expect(await within(hoja).findByText('La cuenta de Ana ya no está en la mesa.')).toBeInTheDocument();
    expect(within(hoja).queryByRole('alert')).toBeNull();
    expect(m.entrada.llamadas.filter((l) => l.metodo === 'estado').length).toBeGreaterThan(antes);
    soltar();
    await waitFor(() => expect(sinTarjeta()).toBeNull());
  });
});

describe('una respuesta que llega cuando ya se está en otra cosa', () => {
  // @ac AC-31.14
  it('tras «Volver» con el pago en camino no se ofrece otro, y al llegar lo dice sin cerrar lo demás', async () => {
    const m = await montarMesa(RUTA);
    const ana = dejarCuenta(m);
    dejarCuenta(m, 'Carla', [{ nombre: 'Flan', cantidad: 1, importeCentavos: 6000 }]);
    await abrirCerrarMiCuenta(m);
    const hoja = await elegirLaDe(m);
    const soltar = m.cuenta.retenerRespuesta('tomarCuenta');
    await pagar(m);
    await m.u.click(within(hoja).getByRole('button', { name: 'Volver' }));
    const deCarla = await screen.findByRole('button', { name: 'Yo pago la de Carla' });
    await m.u.click(deCarla);
    expect(screen.queryByRole('heading', { name: '¿Pagas tú la cuenta de Carla?' })).toBeNull();
    await act(async () => soltar());
    await screen.findByText('Listo: la cuenta de Ana ya está en la tuya. Queda otra cuenta en la mesa.');
    expect(llamadasDeTomar(m)).toEqual([[ana, 13000]]);
  });

  // @ac AC-31.14
  it('sin la red, no dice en ningún lado que la cuenta sigue como estaba, y al volver la red lo confirma', async () => {
    const m = await montarMesa(RUTA);
    dejarCuenta(m);
    await abrirCerrarMiCuenta(m);
    const hoja = await elegirLaDe(m);
    m.cuenta.perderRespuesta('tomarCuenta');
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => false });
    for (let i = 0; i < 3; i += 1) m.cuenta.fallarUnaVez('obtener', new ErrorApi(0, 'SIN_RED', 'Sin red.'));
    await pagar(m);
    await within(hoja).findByText(/^No nos llegó la respuesta/);
    await m.u.click(within(hoja).getByRole('button', { name: 'Volver' }));
    await avanzar(1_000);
    expect(screen.getByRole('dialog').textContent).not.toMatch(/sigue como estaba|no se hizo|no pudimos completar/i);
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => true });
    await act(async () => void window.dispatchEvent(new Event('online')));
    await avanzar(5_000);
    await screen.findByText(/^Listo: la cuenta de Ana ya está en la tuya/);
  });

  // @ac AC-31.14
  it('con la hoja cerrada se sigue comprobando y lo dice al volver a abrirla', async () => {
    const m = await montarMesa(RUTA);
    const ana = dejarCuenta(m);
    await abrirCerrarMiCuenta(m);
    await elegirLaDe(m);
    m.cuenta.perderRespuesta('tomarCuenta');
    await pagar(m);
    await m.u.click(screen.getByRole('button', { name: 'Cerrar la hoja de mi cuenta' }));
    await avanzar(5_000);
    expect(llamadasDeTomar(m)).toEqual([
      [ana, 13000],
      [ana, 13000],
    ]);
    const orden = await abrirMiOrden(m.u);
    expect(within(orden).getByText(/^Listo: la cuenta de Ana ya está en la tuya/)).toBeInTheDocument();
  });

  // @ac AC-31.14
  it('después de cerrar la mía ya no se me ofrece cerrarla', async () => {
    const m = await montarMesa(RUTA);
    dejarCuenta(m);
    await abrirCerrarMiCuenta(m);
    await elegirLaDe(m);
    await pagar(m);
    await screen.findByText(/Ya puedes cerrar la tuya\.$/);
    const hoja = await dialogo('Cerrar mi cuenta');
    await m.u.click(await within(hoja).findByRole('button', { name: 'Cerrar mi cuenta' }));
    await dialogo('Mi cuenta');
    expect(screen.queryByText(/^Listo: la cuenta de Ana/)).toBeNull();
  });

  // @ac AC-31.14
  it('el foco entra a la confirmación y «Volver» lo devuelve a la tarjeta', async () => {
    const m = await montarMesa(RUTA);
    dejarCuenta(m);
    await abrirCerrarMiCuenta(m);
    const hoja = await elegirLaDe(m);
    await waitFor(() => expect(document.activeElement).toBe(within(hoja).getByRole('heading', { name: '¿Pagas tú la cuenta de Ana?' })));
    await m.u.click(within(hoja).getByRole('button', { name: 'Volver' }));
    const t = await tarjeta();
    await waitFor(() => expect(document.activeElement).toBe(within(t).getByRole('heading', { name: /^La cuenta de Ana quedó/ })));
  });
});

describe('AC-31.16: con la cuenta ya cerrada', () => {
  // @ac AC-31.16
  it('sigue cerrada con el total nuevo, conserva su propina y la puede cambiar', async () => {
    const m = await montarMesa(RUTA);
    await act(async () => void (await m.cuenta.servicio.cerrar(2000, null)));
    dejarCuenta(m);
    await m.u.click(await screen.findByRole('button', { name: /^Mi cuenta · / }));
    await elegirLaDe(m);
    await pagar(m);
    await screen.findByText('Listo: la cuenta de Ana ya está en la tuya, que sigue cerrada.');
    const hoja = await dialogo('Mi cuenta');
    await waitFor(() => expect(within(hoja).getByTestId('total')).toHaveTextContent('$630.00'));
    expect(within(hoja).getByTestId('consumo')).toHaveTextContent('$610.00');
    expect(within(hoja).getByTestId('propina')).toHaveTextContent('$20.00');
    expect(within(hoja).getByRole('region', { name: 'Cambiar propina' })).toBeInTheDocument();
    expect(sinTarjeta()).toBeNull();
  });

  // @ac AC-31.16
  it('la que cerró el personal no se vuelve a abrir sola ni cuenta como reapertura al tomar la de Ana', async () => {
    const m = await montarMesa(RUTA);
    act(() => m.cuenta.cerrarPorPersonal('Marisol', 4800));
    await dialogo('Mi cuenta');
    dejarCuenta(m);
    await elegirLaDe(m);
    await pagar(m);
    await screen.findByText(/sigue cerrada\.$/);
    expect(screen.getByRole('heading', { name: 'Marisol cerró tu cuenta.' })).toBeInTheDocument();
    await m.u.click(screen.getByRole('button', { name: 'Cerrar la hoja de mi cuenta' }));
    await avanzar(5_000);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: /^Mi cuenta · \$658\.00$/ })).toBeInTheDocument();
  });

  // @ac AC-31.16
  it('si el personal cierra la mía mientras confirmo, la confirmación sigue a la vista, lo dice y no se abre dos veces', async () => {
    const m = await montarMesa(RUTA);
    const ana = dejarCuenta(m);
    await abrirCerrarMiCuenta(m);
    const hoja = await elegirLaDe(m);
    act(() => m.cuenta.cerrarPorPersonal('Marisol'));
    expect(await within(hoja).findByText('Marisol cerró tu cuenta. Si pagas la de Ana, la tuya sigue cerrada con el total nuevo.')).toBeInTheDocument();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(within(hoja).getByRole('button', { name: 'Yo pago la de Ana ($130.00)' })).toBeInTheDocument();
    await pagar(m);
    await screen.findByText('Listo: la cuenta de Ana ya está en la tuya, que sigue cerrada.');
    expect(llamadasDeTomar(m)).toEqual([[ana, 13000]]);
    await m.u.click(screen.getByRole('button', { name: 'Cerrar la hoja de mi cuenta' }));
    await avanzar(2_000);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
