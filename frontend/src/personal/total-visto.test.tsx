/**
 * T-4.31 · la hoja de validar el pago con el total que se vio (AC-29.16, registro B5): si la cuenta cambió y el teléfono
 * todavía no lo sabía, el servidor responde 409 `TOTAL_CAMBIADO`, la hoja **se queda abierta**, relee la mesa y pide tocar
 * de nuevo con el total nuevo. Lo mismo en el panel del dueño: `admin/pedidos/admin-pedidos.test.tsx`.
 */
import { act, cleanup, within } from '@testing-library/react';
import type userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi, ESTADO_SIN_RED } from '../compartido/http';
import { idMesa, type OpSimulado } from '../mocks/servicioOpSimulado';
import { ESPERA_TOTAL_NUEVO_MS } from './HojaValidarPago';
import type { MesaDetalleOp, Permiso } from './servicio';
import { avanzar, montar, montarMesa, screen } from './utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
});
afterEach(() => vi.useRealTimers());

type Usuario = ReturnType<typeof userEvent.setup>;

const YA_SE_ENVIO = 'Cerrar: el pago ya se envió';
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
    const cobrar = await screen.findByRole('button', { name: 'Sí, cobré $552.00' });
    await vi.waitFor(() => expect(cobrar).not.toHaveAttribute('aria-disabled')); // recién cambió: todavía no responde
    await u.click(cobrar);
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
    const soltar = op.retener('validarPago');
    await u.click(boton); // vuelve a preguntar con lo que ve, y esta vez sí relee
    await vi.waitFor(() => expect(op.cuantas('validarPago')).toBe(2));
    // Es otro intento: hay un pago en camino y el rechazo anterior ya no dice nada de él.
    expect(within(hoja()).getByRole('button', { name: YA_SE_ENVIO })).toBeInTheDocument();
    expect(within(hoja()).queryByRole('alert')).not.toBeInTheDocument();
    soltar();
    expect(await within(hoja()).findByRole('button', { name: 'Ver el total nuevo ($552.00)' })).toBeInTheDocument();
    expect(validaciones(op)).toEqual([52800, 52800]);
    expect(beto()).toHaveTextContent('Beto · cuenta cerrada');
  });

  // @ac AC-29.16
  it('si la hoja se cerró mientras la petición volaba, no reaparece: la mesa dice que no se validó, y nada más', async () => {
    const { op, u } = await conLaHojaAbierta();
    op.cambiarPropina(2, 'Beto', 7200);
    const soltar = op.retener('validarPago');
    await u.click(screen.getByRole('button', { name: 'Sí, cobré $528.00' }));
    await vi.waitFor(() => expect(op.cuantas('validarPago')).toBe(1));
    await u.click(within(hoja()).getByRole('button', { name: YA_SE_ENVIO }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    soltar();
    expect(await screen.findByText(NO_SE_VALIDO)).toHaveAttribute('role', 'alert');
    expect(screen.queryByText(/ya se envió/)).not.toBeInTheDocument();
    await vi.waitFor(() => expect(beto()).toHaveTextContent('cobrar $552.00'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  // @ac AC-29.16
  it('si al releer la cuenta ya está abierta otra vez, la hoja se cierra y la mesa dice que el pago no quedó registrado', async () => {
    const { op, u } = await conLaHojaAbierta();
    op.cambiarPropina(2, 'Beto', 7200);
    const soltar = op.retener('validarPago');
    await u.click(screen.getByRole('button', { name: 'Sí, cobré $528.00' }));
    await vi.waitFor(() => expect(op.cuantas('validarPago')).toBe(1));
    op.silenciarAvisos();
    await op.servicio.reabrirCuenta(op.miembros[idMesa(2)]![0]!.id, op.mesas[1]!.sesion_id!);
    soltar();
    expect(await screen.findByText('El pago de Beto no quedó registrado: su cuenta cambió. Revísala y vuelve a validarlo.')).toHaveAttribute('role', 'alert');
    expect(screen.queryByText(/Esta mesa cambió/)).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(beto()).not.toHaveTextContent('cuenta cerrada');
  });

  // @ac AC-29.16
  it('si al releer esa persona ya no está en la mesa, también dice que el pago no quedó registrado', async () => {
    const { op, u } = await conLaHojaAbierta();
    op.cambiarPropina(2, 'Beto', 7200);
    const soltar = op.retener('validarPago');
    await u.click(screen.getByRole('button', { name: 'Sí, cobré $528.00' }));
    await vi.waitFor(() => expect(op.cuantas('validarPago')).toBe(1));
    op.silenciarAvisos();
    op.miembros[idMesa(2)]![0]!.cuenta.estado = 'retirado';
    soltar();
    expect(await screen.findByText('El pago no quedó registrado: esa persona ya no está en la mesa.')).toHaveAttribute('role', 'alert');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  // @ac AC-29.16
  it('si al releer resulta que otra persona ya lo validó, no dice que el pago falta', async () => {
    const { op, u } = await conLaHojaAbierta();
    op.cambiarPropina(2, 'Beto', 7200);
    const soltar = op.retener('validarPago');
    await u.click(screen.getByRole('button', { name: 'Sí, cobré $528.00' }));
    await vi.waitFor(() => expect(op.cuantas('validarPago')).toBe(1));
    op.silenciarAvisos();
    const suCuenta = op.miembros[idMesa(2)]![0]!.cuenta; // el capitán lo validó desde su teléfono
    suCuenta.estado = 'pagada';
    suCuenta.pago_validado = { en: new Date().toISOString(), por: { tipo: 'personal', nombre: 'Luis Ortega' } };
    soltar();
    expect(await screen.findByText(/Esta mesa cambió mientras la veías/)).toBeInTheDocument();
    expect(beto()).toHaveTextContent('Pagada · Luis Ortega');
    expect(screen.queryByText(/no quedó registrado/)).not.toBeInTheDocument();
  });

  // @ac AC-29.16
  it('el botón espera a la última lectura aplicada: si el piso relanza la relectura, no se suelta con el total viejo', async () => {
    const { op, u } = await conLaHojaAbierta();
    op.silenciarAvisos();
    op.cambiarPropina(2, 'Beto', 7200);
    // Cada lectura de la mesa se suelta por separado: la propia (0) y la que dispara el piso al recargar (1).
    const leer = op.servicio.mesa;
    const sueltas: (() => void)[] = [];
    op.servicio.mesa = async (...a: Parameters<typeof leer>): Promise<MesaDetalleOp> => {
      await new Promise<void>((r) => sueltas.push(r));
      return leer(...a);
    };
    const pisos = op.cuantas('mesas');
    await u.click(screen.getByRole('button', { name: 'Sí, cobré $528.00' }));
    await vi.waitFor(() => expect(sueltas).toHaveLength(2));
    expect(op.cuantas('mesas')).toBeGreaterThan(pisos); // también el piso: la lista y los permisos
    sueltas[0]!();
    await avanzar(100);
    const boton = within(hoja()).getByRole('button', { name: 'Sí, cobré $528.00' });
    expect(boton).toHaveAttribute('aria-busy', 'true');
    await u.click(boton);
    expect(validaciones(op)).toEqual([52800]);
    sueltas[1]!();
    const nuevo = await within(hoja()).findByRole('button', { name: 'Ver el total nuevo ($552.00)' });
    await vi.waitFor(() => expect(nuevo).not.toHaveAttribute('aria-busy'));
    expect(validaciones(op)).toEqual([52800]);
  });
});

describe('ningún toque pegado al que enseñó el total nuevo lo confirma', () => {
  /** La hoja con «Ver el total nuevo ($552.00)» listo para tocar, por los dos caminos. */
  const caminos: [string, (m: Awaited<ReturnType<typeof conLaHojaAbierta>>) => Promise<void>, number[]][] = [
    [
      'con 409',
      async ({ op, u }) => {
        op.cambiarPropina(2, 'Beto', 7200);
        await u.click(screen.getByRole('button', { name: 'Sí, cobré $528.00' }));
      },
      [52800],
    ],
    [
      'sin 409: la línea trajo el cambio con la hoja abierta',
      async ({ op }) => {
        op.cambiarPropina(2, 'Beto', 7200);
        op.linea.avisar();
      },
      [],
    ],
  ];

  // @ac AC-29.16
  it.each(caminos)('%s, un doble toque sólo enseña el total nuevo; un toque después de la espera sí lo valida', async (_camino, cambiar, previas) => {
    const m = await conLaHojaAbierta();
    const { op, u } = m;
    await cambiar(m);
    const ver = await within(hoja()).findByRole('button', { name: 'Ver el total nuevo ($552.00)' });
    await vi.waitFor(() => expect(ver).not.toHaveAttribute('aria-disabled'));
    await u.dblClick(ver);

    const cobrar = within(hoja()).getByRole('button', { name: 'Sí, cobré $552.00' });
    expect(cobrar).toHaveAttribute('aria-disabled', 'true');
    expect(cobrar).toHaveFocus(); // `disabled` le quitaría el foco al teclado y al lector
    await avanzar(ESPERA_TOTAL_NUEVO_MS / 2);
    await u.click(cobrar);
    expect(validaciones(op)).toEqual(previas);
    expect(beto()).toHaveTextContent('Beto · cuenta cerrada');

    await avanzar(ESPERA_TOTAL_NUEVO_MS);
    expect(cobrar).not.toHaveAttribute('aria-disabled');
    await u.click(cobrar);
    await vi.waitFor(() => expect(beto()).toHaveTextContent('Pagada'));
    expect(validaciones(op)).toEqual([...previas, 55200]);
  });

  // @ac AC-29.16
  it('varios toques seguidos no cobran aunque pase la espera: cada uno viene pegado al anterior', async () => {
    const { op, u } = await conLaHojaAbierta();
    op.cambiarPropina(2, 'Beto', 7200);
    op.linea.avisar();
    const boton = await within(hoja()).findByRole('button', { name: 'Ver el total nuevo ($552.00)' });
    for (let i = 0; i < 5; i++) {
      await u.click(boton);
      await avanzar(ESPERA_TOTAL_NUEVO_MS / 2);
    }
    expect(validaciones(op)).toEqual([]);
    await avanzar(ESPERA_TOTAL_NUEVO_MS);
    await u.click(boton);
    await vi.waitFor(() => expect(validaciones(op)).toEqual([55200]));
  });

  // @ac AC-29.16
  it('si el total vuelve al que se había visto, el toque que iba a «Ver el total nuevo» tampoco cobra', async () => {
    const { op, u } = await conLaHojaAbierta();
    op.cambiarPropina(2, 'Beto', 7200);
    op.linea.avisar();
    const boton = await within(hoja()).findByRole('button', { name: 'Ver el total nuevo ($552.00)' });
    op.cambiarPropina(2, 'Beto', 4800);
    op.linea.avisar();
    await vi.waitFor(() => expect(boton).toHaveTextContent('Sí, cobré $528.00'));
    await u.click(boton);
    expect(validaciones(op)).toEqual([]);
  });

  it('al abrir la hoja, sin ningún cambio, el botón responde desde el primer toque', async () => {
    const { op, u } = await conLaHojaAbierta();
    const boton = screen.getByRole('button', { name: 'Sí, cobré $528.00' });
    expect(boton).not.toHaveAttribute('aria-disabled');
    await u.click(boton);
    await vi.waitFor(() => expect(validaciones(op)).toEqual([52800]));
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
  it.each([
    ['el botón', (u: Usuario) => u.click(within(hoja()).getByRole('button', { name: YA_SE_ENVIO }))],
    ['la ×', (u: Usuario) => u.click(within(hoja()).getByRole('button', { name: 'Cerrar' }))],
    ['el fondo', (u: Usuario) => u.click(screen.getByTestId('fondo-hoja'))],
  ])('con el pago en camino, cerrar con %s no parece cancelarlo: dice que ya se envió y, al llegar, que quedó validado', async (_con, cerrar) => {
    const { op, u } = await conLaHojaAbierta();
    expect(within(hoja()).getByRole('button', { name: 'Ahora no' })).toBeInTheDocument();
    op.silenciarAvisos();
    const soltar = op.retener('validarPago');
    await u.click(screen.getByRole('button', { name: 'Sí, cobré $528.00' }));
    await vi.waitFor(() => expect(op.cuantas('validarPago')).toBe(1));
    expect(within(hoja()).queryByRole('button', { name: 'Ahora no' })).not.toBeInTheDocument();
    await cerrar(u);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('El pago ya se envió. Aquí te decimos si quedó validado.')).toHaveAttribute('role', 'status');
    soltar();
    expect(await screen.findByText('Pago validado: Beto.')).toHaveAttribute('role', 'status');
    expect(beto()).toHaveTextContent('Pagada');
    expect(screen.queryByText(/ya se envió/)).not.toBeInTheDocument();
  });

  // @ac AC-29.16
  it('ya rechazado y mientras relee, cerrar vuelve a ser «Ahora no»: no hay ningún pago en camino', async () => {
    const { op, u } = await conLaHojaAbierta();
    op.cambiarPropina(2, 'Beto', 7200);
    const soltar = op.retener('mesa');
    await u.click(screen.getByRole('button', { name: 'Sí, cobré $528.00' }));
    await within(hoja()).findByRole('alert');
    await u.click(within(hoja()).getByRole('button', { name: 'Ahora no' }));
    expect(screen.queryByText(/ya se envió/)).not.toBeInTheDocument();
    soltar();
  });

  // @ac AC-29.8
  it('la respuesta de Beto no toca la hoja de Ana, ni al validarse ni al rechazarse', async () => {
    for (const cambia of [false, true]) {
      const { op, u } = await montarMesa(2, (o) =>
        o.abrirMesa(2, [
          { alias: 'Beto', cuenta: 'cuenta_cerrada', consumo: 48000, propina: 4800 },
          { alias: 'Ana', cuenta: 'cuenta_cerrada', consumo: 10000 },
        ]),
      );
      await u.click(screen.getByRole('button', { name: 'Validar el pago de Beto' }));
      op.silenciarAvisos(); // si no, la línea trae la cuenta pagada y quita la hoja antes que la respuesta
      if (cambia) op.cambiarPropina(2, 'Beto', 7200);
      const soltar = op.retener('validarPago');
      await u.click(await screen.findByRole('button', { name: 'Sí, cobré $528.00' }));
      await vi.waitFor(() => expect(op.cuantas('validarPago')).toBe(1));
      await u.click(within(hoja()).getByRole('button', { name: YA_SE_ENVIO }));
      await u.click(screen.getByRole('button', { name: 'Validar el pago de Ana' }));
      const deAna = await screen.findByRole('dialog', { name: 'Validar el pago de Ana' });
      soltar();
      await vi.waitFor(() => expect(beto()).toHaveTextContent(cambia ? 'cobrar $552.00' : 'Pagada'));
      await avanzar(200);
      expect(screen.getByRole('dialog')).toBe(deAna);
      expect(within(deAna).queryByRole('alert')).not.toBeInTheDocument();
      expect(within(deAna).getByRole('button', { name: 'Sí, cobré $100.00' })).not.toHaveAttribute('aria-disabled');
      cleanup();
    }
  });

  // @ac AC-29.8
  it('otra acción de la mesa en camino no ocupa la hoja de Beto: su pago se valida igual', async () => {
    const { op, u } = await montarMesa(2, sembrar);
    op.retener('cerrarCuenta'); // la de Ana, que nunca llega
    await u.click(screen.getByRole('button', { name: 'Cerrar la cuenta de Ana' }));
    await vi.waitFor(() => expect(op.cuantas('cerrarCuenta')).toBe(1));
    await u.click(screen.getByRole('button', { name: 'Validar el pago de Beto' }));
    const boton = await screen.findByRole('button', { name: 'Sí, cobré $528.00' });
    expect(boton).not.toHaveAttribute('aria-busy');
    await u.click(boton);
    await vi.waitFor(() => expect(beto()).toHaveTextContent('Pagada'));
  });

  // @ac AC-29.8
  it('si el aviso del pago llega antes que la respuesta, no dice que la mesa cambió: lo hizo esta persona', async () => {
    const { op, u } = await conLaHojaAbierta();
    const soltar = op.retener('validarPago');
    await u.click(screen.getByRole('button', { name: 'Sí, cobré $528.00' }));
    // El canal ya trajo la cuenta pagada mientras la respuesta sigue en camino.
    await vi.waitFor(() => expect(beto()).toHaveTextContent('Pagada'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); // ya no hay nada que confirmar: se quita sin esperar
    expect(screen.queryByText(/Esta mesa cambió/)).not.toBeInTheDocument();
    soltar();
    await avanzar(500);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText(/Esta mesa cambió/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Pago validado/)).not.toBeInTheDocument(); // sólo si la cerró a mano
  });

  it.each([
    ['ya lo validó otra persona', new ErrorApi(409, 'PAGO_YA_VALIDADO', 'El pago de esta cuenta ya se validó.'), 'El pago de esta cuenta ya se validó.'],
    ['la cuenta se reabrió', new ErrorApi(409, 'CUENTA_ABIERTA', 'Primero cierra la cuenta.'), 'Primero cierra la cuenta.'],
    ['sin red', new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x'), 'Sin conexión: no sabemos si se aplicó. Revisa la mesa antes de repetirlo.'],
    ['410', new ErrorApi(410, 'SESION_CERRADA', 'x'), /^No pudimos hacerlo/],
    ['500', new ErrorApi(500, 'ERROR_INTERNO', 'x'), /^No pudimos hacerlo/],
    ['422 de un servidor anterior', new ErrorApi(422, 'PAYLOAD_INVALIDO', 'x'), 'El pago no se validó. Cierra la app, vuelve a abrirla y valídalo otra vez.'],
  ])('con cualquier otro fallo (%s) la hoja se cierra y la mesa dice por qué, como antes', async (_caso, error, texto) => {
    const { op, u } = await conLaHojaAbierta();
    op.fallarSiguiente('validarPago', error);
    await u.click(screen.getByRole('button', { name: 'Sí, cobré $528.00' }));
    expect(await screen.findByText(texto)).toHaveAttribute('role', 'alert');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('con un 404 la hoja se cierra y la mesa se relee: «Esta mesa cambió»', async () => {
    const { op, u } = await conLaHojaAbierta();
    op.fallarSiguiente('validarPago', new ErrorApi(404, 'COMENSAL_NO_ENCONTRADO', 'x'));
    await u.click(screen.getByRole('button', { name: 'Sí, cobré $528.00' }));
    expect(await screen.findByText(/Esta mesa cambió mientras la veías/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('con un 404 porque el dueño le quitó el permiso, dice «Ya no puedes hacer esto.»', async () => {
    const { op, u } = await conLaHojaAbierta();
    const sinValidar: Permiso[] = ['marcar_agotado', 'cerrar_cuenta_comensal', 'quitar_comensal', 'pasar_cuenta'];
    op.cambiarPermisos(sinValidar);
    op.fallarSiguiente('validarPago', new ErrorApi(404, 'NO_ENCONTRADO', 'x'));
    await u.click(screen.getByRole('button', { name: 'Sí, cobré $528.00' }));
    expect(await screen.findByText('Ya no puedes hacer esto.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('las demás hojas se cierran al tocar', () => {
  // @ac AC-29.4
  it('«Cerrar todas» cierra su hoja sin esperar la respuesta', async () => {
    const { op, u } = await montarMesa(2, sembrar, { rol: 'capitan' });
    op.silenciarAvisos(); // si no, la línea trae la mesa cerrada y quita la hoja por su cuenta
    const soltar = op.retener('cerrarCuentasMesa');
    await u.click(screen.getByRole('button', { name: 'Cerrar todas las cuentas' }));
    await u.click(await screen.findByRole('button', { name: 'Cerrar todas' }));
    await vi.waitFor(() => expect(op.cuantas('cerrarCuentasMesa')).toBe(1));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    soltar();
    await vi.waitFor(() => expect(screen.getByLabelText('Comensal Ana')).toHaveTextContent('cuenta cerrada'));
  });
});

describe('el servidor simulado, como el de verdad', () => {
  // @ac AC-29.16
  it('sin el total visto valida como antes: es lo que manda una pestaña con el JS de la versión anterior', async () => {
    const { op } = await montarMesa(2, sembrar);
    const { id } = op.miembros[idMesa(2)]![0]!;
    const sinTotal = op.servicio.validarPago as (miembroId: string, sesionId: string) => Promise<MesaDetalleOp>;
    const mesa = await sinTotal(id, op.mesas[1]!.sesion_id!);
    expect(mesa.miembros[0]!.cuenta.estado).toBe('pagada');
  });
});

describe('abrir la mesa sin red', () => {
  it('dice que lo intente al volver la red, sin mandar a revisar si algo se aplicó: sólo era una lectura', async () => {
    const { op } = await montar({ preparar: sembrar });
    op.fallarSiguiente('mesa', new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x'));
    act(() => screen.getByRole('button', { name: /^Mesa 2,/ }).click());
    expect(await screen.findByText('Sin conexión. Inténtalo de nuevo al volver la red.')).toHaveAttribute('role', 'alert');
  });
});
