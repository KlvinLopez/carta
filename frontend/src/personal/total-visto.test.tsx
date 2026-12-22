/**
 * T-4.31 · la hoja de validar el pago con el total que se vio (AC-29.16, registro B5): si la cuenta cambió y el teléfono
 * todavía no lo sabía, el servidor responde 409 `TOTAL_CAMBIADO`, la hoja **se queda abierta**, relee la mesa y pide tocar
 * de nuevo con el total nuevo. Lo mismo en el panel del dueño: `admin/pedidos/admin-pedidos.test.tsx`.
 */
import { act, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi, ESTADO_SIN_RED } from '../compartido/http';
import { idMesa, type OpSimulado } from '../mocks/servicioOpSimulado';
import { avanzar, montarMesa, screen } from './utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
});
afterEach(() => vi.useRealTimers());

const NO_SE_VALIDO = 'El pago no se validó: la cuenta cambió. Revisa el total nuevo.';
/** Beto debe $480 y declaró $48 de propina; Ana sigue sin cerrar, para que la mesa no pase a «pagada». */
const sembrar = (o: OpSimulado) =>
  o.abrirMesa(2, [
    { alias: 'Beto', cuenta: 'cuenta_cerrada', consumo: 48000, propina: 4800 },
    { alias: 'Ana', consumo: 10000 },
  ]);
const validaciones = (op: OpSimulado) => op.llamadas.filter((l) => l.metodo === 'validarPago').map((l) => l.argumentos[2]);
const hoja = () => screen.getByRole('dialog', { name: 'Validar el pago de Beto' });
const beto = () => screen.getByLabelText('Comensal Beto');

async function conLaHojaAbierta() {
  const m = await montarMesa(2, sembrar);
  await m.u.click(screen.getByRole('button', { name: 'Validar el pago de Beto' }));
  await screen.findByRole('button', { name: 'Sí, cobré $528.00' });
  return m;
}

describe('el pago se valida sobre el total que se vio', () => {
  // @ac AC-29.16
  it('Beto sube la propina y Marisol toca «Sí, cobré $528»: sigue por pagar, la hoja no se cierra y pide tocar con $552', async () => {
    const { op, u } = await conLaHojaAbierta();
    op.cambiarPropina(2, 'Beto', 7200); // el servidor lo sabe; el teléfono de Marisol todavía no
    await u.click(screen.getByRole('button', { name: 'Sí, cobré $528.00' }));

    const otra = await within(hoja()).findByRole('button', { name: 'Ver el total nuevo ($552.00)' });
    expect(within(hoja()).getByRole('alert')).toHaveTextContent(NO_SE_VALIDO);
    expect(within(hoja()).getByText('Ahora son $552.00.')).toHaveAttribute('role', 'status');
    expect(within(hoja()).getByText(/propina \$72\.00 · cobrar \$552\.00/)).toBeInTheDocument();
    expect(beto()).toHaveTextContent('Beto · cuenta cerrada');
    expect(validaciones(op)).toEqual([52800]);

    // El toque que ya venía sólo enseña el total nuevo: hay que tocar otra vez para cobrarlo.
    await vi.waitFor(() => expect(otra).not.toHaveAttribute('aria-disabled'));
    await u.click(otra);
    expect(validaciones(op)).toEqual([52800]);
    expect(within(hoja()).queryByRole('alert')).not.toBeInTheDocument();
    await u.click(await screen.findByRole('button', { name: 'Sí, cobré $552.00' }));
    await vi.waitFor(() => expect(beto()).toHaveTextContent('Pagada'));
    expect(validaciones(op)).toEqual([52800, 55200]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText(NO_SE_VALIDO)).not.toBeInTheDocument();
  });

  // @ac AC-29.16
  it('la hoja está a la vista en todo momento, y mientras relee no deja tocar con el total viejo', async () => {
    const { op, u } = await conLaHojaAbierta();
    const laMisma = hoja();
    op.silenciarAvisos();
    op.cambiarPropina(2, 'Beto', 7200);
    const soltarPago = op.retener('validarPago');
    const soltarMesa = op.retener('mesa');
    const boton = screen.getByRole('button', { name: 'Sí, cobré $528.00' });
    await u.click(boton);
    await vi.waitFor(() => expect(op.cuantas('validarPago')).toBe(1));
    expect(hoja()).toBe(laMisma);
    expect(boton).toHaveAttribute('aria-busy', 'true');
    expect(boton).not.toBeDisabled(); // ocupado con `aria-disabled`: `disabled` le quitaría el foco al teclado y al lector

    const lecturas = op.cuantas('mesa');
    soltarPago();
    expect(await within(laMisma).findByRole('alert')).toHaveTextContent(NO_SE_VALIDO);
    await vi.waitFor(() => expect(op.cuantas('mesa')).toBeGreaterThan(lecturas)); // relee por su cuenta, sin aviso
    // Todavía con $528 en pantalla: el botón espera la relectura.
    expect(within(laMisma).getByRole('button', { name: 'Sí, cobré $528.00' })).toHaveAttribute('aria-busy', 'true');
    await u.click(within(laMisma).getByRole('button', { name: 'Sí, cobré $528.00' }));
    expect(op.cuantas('validarPago')).toBe(1);

    soltarMesa();
    expect(await within(laMisma).findByRole('button', { name: 'Ver el total nuevo ($552.00)' })).toBeInTheDocument();
    expect(hoja()).toBe(laMisma);
  });

  // @ac AC-29.16
  it('si la relectura falla, la hoja sigue diciendo que no se validó y otro toque no cobra de más', async () => {
    const { op, u } = await conLaHojaAbierta();
    op.silenciarAvisos();
    op.cambiarPropina(2, 'Beto', 7200);
    op.fallarSiguiente('mesa', new ErrorApi(500, 'ERROR_INTERNO', 'x'));
    op.fallarSiguiente('mesas', new ErrorApi(500, 'ERROR_INTERNO', 'x'));
    await u.click(screen.getByRole('button', { name: 'Sí, cobré $528.00' }));
    expect(await within(hoja()).findByRole('alert')).toHaveTextContent(NO_SE_VALIDO);
    const boton = within(hoja()).getByRole('button', { name: 'Sí, cobré $528.00' });
    await vi.waitFor(() => expect(boton).not.toHaveAttribute('aria-busy'));
    await u.click(boton); // vuelve a preguntar con lo que ve, y esta vez sí relee
    expect(await within(hoja()).findByRole('button', { name: 'Ver el total nuevo ($552.00)' })).toBeInTheDocument();
    expect(validaciones(op)).toEqual([52800, 52800]);
    expect(beto()).toHaveTextContent('Beto · cuenta cerrada');
  });

  // @ac AC-29.16
  it('si la hoja se cerró mientras la petición volaba, no reaparece: la mesa dice que no se validó', async () => {
    const { op, u } = await conLaHojaAbierta();
    op.cambiarPropina(2, 'Beto', 7200);
    const soltar = op.retener('validarPago');
    await u.click(screen.getByRole('button', { name: 'Sí, cobré $528.00' }));
    await vi.waitFor(() => expect(op.cuantas('validarPago')).toBe(1));
    await u.click(within(hoja()).getByRole('button', { name: 'Ahora no' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    soltar();
    expect(await screen.findByText(NO_SE_VALIDO)).toHaveAttribute('role', 'alert');
    await vi.waitFor(() => expect(beto()).toHaveTextContent('cobrar $552.00'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  // @ac AC-29.16
  it('si al releer la cuenta ya está abierta otra vez, la hoja se cierra y avisa que la mesa cambió', async () => {
    const { op, u } = await conLaHojaAbierta();
    op.cambiarPropina(2, 'Beto', 7200);
    const soltar = op.retener('validarPago');
    await u.click(screen.getByRole('button', { name: 'Sí, cobré $528.00' }));
    await vi.waitFor(() => expect(op.cuantas('validarPago')).toBe(1));
    op.silenciarAvisos();
    await op.servicio.reabrirCuenta(op.miembros[idMesa(2)]![0]!.id, op.mesas[1]!.sesion_id!);
    soltar();
    expect(await screen.findByText(/Esta mesa cambió mientras la veías/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(beto()).not.toHaveTextContent('cuenta cerrada');
  });
});

describe('la hoja mientras el pago se valida', () => {
  // @ac AC-29.8
  it('espera la respuesta abierta, un doble toque manda una sola petición y al validarse se cierra sin avisos', async () => {
    const { op, u } = await conLaHojaAbierta();
    const soltar = op.retener('validarPago');
    const boton = screen.getByRole('button', { name: 'Sí, cobré $528.00' });
    act(() => {
      boton.click();
      boton.click();
    });
    await vi.waitFor(() => expect(op.cuantas('validarPago')).toBe(1));
    expect(hoja()).toBeInTheDocument();
    soltar();
    await vi.waitFor(() => expect(beto()).toHaveTextContent('Pagada'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(op.cuantas('validarPago')).toBe(1);
    await avanzar(500);
    expect(screen.queryByText(/Esta mesa cambió/)).not.toBeInTheDocument();
    void u;
  });

  // @ac AC-29.8
  it('si el aviso del pago llega antes que la respuesta, no dice que la mesa cambió: lo hizo esta persona', async () => {
    const { op, u } = await conLaHojaAbierta();
    const soltar = op.retener('validarPago');
    await u.click(screen.getByRole('button', { name: 'Sí, cobré $528.00' }));
    // El canal ya trajo la cuenta pagada mientras la respuesta sigue en camino.
    await vi.waitFor(() => expect(beto()).toHaveTextContent('Pagada'));
    expect(screen.queryByText(/Esta mesa cambió/)).not.toBeInTheDocument();
    soltar();
    await avanzar(500);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText(/Esta mesa cambió/)).not.toBeInTheDocument();
  });

  it.each([
    ['ya lo validó otra persona', new ErrorApi(409, 'PAGO_YA_VALIDADO', 'El pago de esta cuenta ya se validó.'), 'El pago de esta cuenta ya se validó.'],
    ['la cuenta se reabrió', new ErrorApi(409, 'CUENTA_ABIERTA', 'Primero cierra la cuenta.'), 'Primero cierra la cuenta.'],
    ['sin red', new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x'), /^Sin conexión/],
  ])('con cualquier otro fallo (%s) la hoja se cierra y la mesa dice por qué, como antes', async (_caso, error, texto) => {
    const { op, u } = await conLaHojaAbierta();
    op.fallarSiguiente('validarPago', error);
    await u.click(screen.getByRole('button', { name: 'Sí, cobré $528.00' }));
    expect(await screen.findByText(texto)).toHaveAttribute('role', 'alert');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
