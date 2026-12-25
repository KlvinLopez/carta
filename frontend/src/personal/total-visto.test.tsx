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
import { crearServicioOp, type MesaDetalleOp, type Permiso } from './servicio';
import { avanzar, entrarConPin, montar, montarMesa, screen } from './utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
});
afterEach(() => vi.useRealTimers());

type Usuario = ReturnType<typeof userEvent.setup>;

const YA_SE_ENVIO = 'Cerrar: el pago ya se envió';
const NO_SABEMOS = 'No sabemos si se aplicó. Revisa la mesa antes de repetirlo.';
const NO_SE_VALIDO = 'El pago no se validó: la cuenta cambió. Revisa el total nuevo.';
/** Lo que queda a la vista en la mesa cuando la hoja ya no está (T-4.32, punto 9). */
const SIN_REGISTRAR = 'El pago de Beto no quedó registrado: su cuenta cambió. Revísala y vuelve a validarlo.';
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
  it('si la hoja se cerró mientras la petición volaba, no reaparece: la mesa dice que no quedó registrado, y nada más', async () => {
    const { op, u } = await conLaHojaAbierta();
    op.cambiarPropina(2, 'Beto', 7200);
    const soltar = op.retener('validarPago');
    await u.click(screen.getByRole('button', { name: 'Sí, cobré $528.00' }));
    await vi.waitFor(() => expect(op.cuantas('validarPago')).toBe(1));
    await u.click(within(hoja()).getByRole('button', { name: YA_SE_ENVIO }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    soltar();
    expect(await screen.findByText(SIN_REGISTRAR)).toHaveAttribute('role', 'alert');
    expect(screen.queryByText(/ya se envió/)).not.toBeInTheDocument();
    expect(screen.queryByText(NO_SE_VALIDO)).not.toBeInTheDocument(); // un solo aviso, el que se queda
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

describe('el pago manda la sesión que vio la hoja', () => {
  // @ac AC-29.16
  it('y no la vigente, aunque la persona siga en la lectura', async () => {
    const { op, u } = await conLaHojaAbierta();
    const vista = op.mesas[1]!.sesion_id!;
    // Estado artificial: con otra sesión la persona no seguiría ahí y la hoja se cerraría sola. Así la hoja aguanta.
    const lecturas = op.cuantas('mesa');
    op.mesas[1]!.sesion_id = '00000000-0000-4000-8000-0f0000009999';
    op.abrirMesa(3, [{ alias: 'Zoe' }]); // cambia la versión del piso: el aviso hace releer
    op.linea.avisar();
    await vi.waitFor(() => expect(op.cuantas('mesa')).toBeGreaterThan(lecturas));
    await avanzar(500);
    await u.click(screen.getByRole('button', { name: 'Sí, cobré $528.00' }));
    await vi.waitFor(() => expect(op.cuantas('validarPago')).toBe(1));
    expect(op.llamadas.find((l) => l.metodo === 'validarPago')!.argumentos[1]).toBe(vista);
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
    ['500', new ErrorApi(500, 'ERROR_INTERNO', 'x'), NO_SABEMOS],
    ['502 del borde', new ErrorApi(502, 'ERROR_INTERNO', 'x'), NO_SABEMOS],
    ['503', new ErrorApi(503, 'SERVICIO_OCUPADO', 'x'), NO_SABEMOS],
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
    await u.click(await screen.findByRole('button', { name: 'Sí, cerrar' }));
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

/**
 * T-4.32, punto 9: un pago rechazado no se pierde detrás de otra hoja. Se cobra a Beto, se cierra su hoja con el pago en
 * camino y se sigue con Ana: el aviso de Beto se queda hasta que alguien toca su cuenta.
 */
describe('un pago que no quedó registrado no se pierde detrás de otra hoja', () => {
  /** Beto y Ana ya cerraron; Carla sigue pidiendo, para que la mesa no pase a «pagada». */
  const trio = (o: OpSimulado) =>
    o.abrirMesa(2, [
      { alias: 'Beto', cuenta: 'cuenta_cerrada', consumo: 48000, propina: 4800 },
      { alias: 'Ana', cuenta: 'cuenta_cerrada', consumo: 10000 },
      { alias: 'Carla', consumo: 5000 },
    ]);
  const hojaDeAna = () => screen.getByRole('dialog', { name: 'Validar el pago de Ana' });
  const abrirAna = (u: Usuario) => u.click(screen.getByRole('button', { name: 'Validar el pago de Ana' }));

  /** El pago de Beto sale, su hoja se cierra a mano y la respuesta queda retenida. */
  async function cobrarYCerrar(preparar?: (op: OpSimulado) => void) {
    const m = await montarMesa(2, trio, { rol: 'capitan' });
    await m.u.click(screen.getByRole('button', { name: 'Validar el pago de Beto' }));
    await screen.findByRole('button', { name: 'Sí, cobré $528.00' });
    preparar?.(m.op);
    const soltar = m.op.retener('validarPago');
    await m.u.click(screen.getByRole('button', { name: 'Sí, cobré $528.00' }));
    await vi.waitFor(() => expect(m.op.cuantas('validarPago')).toBe(1));
    await m.u.click(within(hoja()).getByRole('button', { name: YA_SE_ENVIO }));
    return { ...m, soltar };
  }
  const cambiaLaPropina = (op: OpSimulado) => op.cambiarPropina(2, 'Beto', 7200);

  // @ac AC-29.16
  it('el rechazo llega con la hoja de Ana abierta: sigue a la vista después de confirmar la de Ana', async () => {
    const { u, soltar } = await cobrarYCerrar(cambiaLaPropina);
    await abrirAna(u);
    soltar();
    expect(await screen.findByText(SIN_REGISTRAR)).toHaveAttribute('role', 'alert');
    await u.click(within(hojaDeAna()).getByRole('button', { name: 'Sí, cobré $100.00' }));
    await vi.waitFor(() => expect(screen.getByLabelText('Comensal Ana')).toHaveTextContent('Pagada'));
    expect(screen.getByText(SIN_REGISTRAR)).toHaveAttribute('role', 'alert');
  });

  // @ac AC-29.16
  it('el rechazo llega antes de abrir la hoja de Ana: sigue a la vista con ella abierta, al cerrarla y al confirmarla', async () => {
    const { u, soltar } = await cobrarYCerrar(cambiaLaPropina);
    soltar();
    expect(await screen.findByText(SIN_REGISTRAR)).toBeInTheDocument();
    await abrirAna(u);
    expect(screen.getByText(SIN_REGISTRAR)).toBeInTheDocument();
    await u.click(within(hojaDeAna()).getByRole('button', { name: 'Ahora no' }));
    expect(screen.getByText(SIN_REGISTRAR)).toBeInTheDocument();
    await abrirAna(u);
    await u.click(within(hojaDeAna()).getByRole('button', { name: 'Sí, cobré $100.00' }));
    await vi.waitFor(() => expect(screen.getByLabelText('Comensal Ana')).toHaveTextContent('Pagada'));
    expect(screen.getByText(SIN_REGISTRAR)).toBeInTheDocument();
  });

  // @ac AC-29.16
  it.each([
    ['volver a validarlo', 'Validar el pago de Beto'],
    ['sus correcciones', 'Correcciones de Beto'],
    ['reabrir su cuenta', 'Reabrir la cuenta de Beto'],
  ])('se quita cuando alguien toca la cuenta de Beto: %s', async (_caso, boton) => {
    const { u, soltar } = await cobrarYCerrar(cambiaLaPropina);
    soltar();
    expect(await screen.findByText(SIN_REGISTRAR)).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: boton }));
    expect(screen.queryByText(SIN_REGISTRAR)).not.toBeInTheDocument();
  });

  // @ac AC-29.16
  it('si otro teléfono lo valida después, el aviso se quita solo', async () => {
    const { op, soltar } = await cobrarYCerrar(cambiaLaPropina);
    soltar();
    expect(await screen.findByText(SIN_REGISTRAR)).toBeInTheDocument();
    await op.servicio.validarPago(op.miembros[idMesa(2)]![0]!.id, op.mesas[1]!.sesion_id!, 55200);
    await vi.waitFor(() => expect(screen.getByLabelText('Comensal Beto')).toHaveTextContent('Pagada'));
    expect(screen.queryByText(SIN_REGISTRAR)).not.toBeInTheDocument();
  });

  // @ac AC-29.16
  it('sin respuesta no dice que no se aplicó: no se sabe, y también se queda', async () => {
    const texto = 'No sabemos si quedó registrado el pago de Beto: revisa su cuenta antes de repetirlo.';
    const { u, soltar } = await cobrarYCerrar((op) => op.fallarSiguiente('validarPago', new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x')));
    await abrirAna(u);
    soltar();
    expect(await screen.findByText(texto)).toHaveAttribute('role', 'alert');
    await u.click(within(hojaDeAna()).getByRole('button', { name: 'Sí, cobré $100.00' }));
    await vi.waitFor(() => expect(screen.getByLabelText('Comensal Ana')).toHaveTextContent('Pagada'));
    expect(screen.getByText(texto)).toBeInTheDocument();
    expect(screen.queryByText(/no se aplicó|no se validó|no quedó registrado/)).not.toBeInTheDocument();
  });

  // @ac AC-29.16
  it('un servidor de otra versión (422): dice que no quedó y que hay que abrir la app otra vez', async () => {
    const { soltar } = await cobrarYCerrar((op) => op.fallarSiguiente('validarPago', new ErrorApi(422, 'DATOS_INVALIDOS', 'x')));
    soltar();
    expect(await screen.findByText('El pago de Beto no quedó registrado. Cierra la app, vuelve a abrirla y valídalo otra vez.')).toHaveAttribute('role', 'alert');
  });

  // @ac AC-29.16
  it('con otro grupo en la mesa el aviso ya no es de nadie', async () => {
    const { op, soltar } = await cobrarYCerrar(cambiaLaPropina);
    soltar();
    expect(await screen.findByText(SIN_REGISTRAR)).toBeInTheDocument();
    op.mesas[1]!.sesion_id = '00000000-0000-4000-8000-0f0000009999';
    op.abrirMesa(3, [{ alias: 'Zoe' }]); // cambia la versión del piso: el aviso hace releer
    op.linea.avisar();
    await vi.waitFor(() => expect(screen.queryByText(SIN_REGISTRAR)).not.toBeInTheDocument());
  });

  const NO_SABEMOS_DE_BETO = 'No sabemos si quedó registrado el pago de Beto: revisa su cuenta antes de repetirlo.';
  const LIBERADA = 'Esta mesa ya se liberó. Confirma con tu equipo si el pago de Beto quedó registrado.';
  const LINEA = 'Mesa 2: revisa el pago de Beto.';
  const AFIRMA_QUE_NO = /no quedó registrado|no se validó|no se aplicó/;
  const idDe = (op: OpSimulado, alias: number) => op.miembros[idMesa(2)]![alias]!.id;
  const volverALaLista = (u: Usuario) => u.click(screen.getByRole('button', { name: '← Mesas' }));
  const liberar = (op: OpSimulado) => op.comoDueno(() => op.servicio.liberar(idMesa(2), op.mesas[1]!.sesion_id!, true));

  /** El servidor aplica el pago y a la app le llega un 200 con el cuerpo cortado, por el cliente de verdad. */
  function con200Cortado(op: OpSimulado) {
    const aplicar = op.servicio.validarPago;
    const cortado = crearServicioOp(() => Promise.resolve(new Response('{"mesa":{"id":"', { status: 200 })));
    op.servicio.validarPago = async (...argumentos) => {
      await aplicar(...argumentos);
      return cortado.validarPago(...argumentos);
    };
  }

  // @ac AC-29.16
  it.each([
    ['cerrada a mano', 'la relectura llega', true, true],
    ['cerrada a mano', 'la relectura falla', true, false],
    ['abierta', 'la relectura llega', false, true],
    ['abierta', 'la relectura falla', false, false],
  ])('un 200 con el cuerpo cortado (hoja %s, %s): nunca dice que el pago no quedó', async (_hoja, _lectura, aMano, seRelee) => {
    const { op, u } = await montarMesa(2, (o) => (trio(o), con200Cortado(o)));
    await u.click(screen.getByRole('button', { name: 'Validar el pago de Beto' }));
    await screen.findByRole('button', { name: 'Sí, cobré $528.00' });
    op.silenciarAvisos(); // sin el aviso del canal, la hoja sigue ahí hasta que llega la respuesta
    if (!seRelee) {
      op.fallarSiguiente('mesa', new ErrorApi(500, 'ERROR_INTERNO', 'x'));
      op.fallarSiguiente('mesas', new ErrorApi(500, 'ERROR_INTERNO', 'x'));
    }
    const soltar = op.retener('validarPago');
    await u.click(screen.getByRole('button', { name: 'Sí, cobré $528.00' }));
    if (aMano) await u.click(within(hoja()).getByRole('button', { name: YA_SE_ENVIO }));
    soltar();
    await vi.waitFor(() => expect(op.cuantas('validarPago')).toBe(1));
    await avanzar(1_000);
    expect(screen.queryByText(AFIRMA_QUE_NO)).not.toBeInTheDocument();
    if (seRelee) {
      expect(beto()).toHaveTextContent('Pagada');
      expect(screen.queryByText(NO_SABEMOS_DE_BETO)).not.toBeInTheDocument(); // ya consta: el aviso de la cuenta se va
    } else {
      expect(screen.getByText(aMano ? NO_SABEMOS_DE_BETO : NO_SABEMOS)).toHaveAttribute('role', 'alert');
    }
  });

  // @ac AC-29.16
  it.each([500, 502, 503])('un %i no dice si se aplicó: el aviso queda como «no sabemos»', async (estado) => {
    const { soltar } = await cobrarYCerrar((op) => op.fallarSiguiente('validarPago', new ErrorApi(estado, 'ERROR_INTERNO', 'x')));
    soltar();
    expect(await screen.findByText(NO_SABEMOS_DE_BETO)).toHaveAttribute('role', 'alert');
    expect(screen.queryByText(AFIRMA_QUE_NO)).not.toBeInTheDocument();
  });

  // @ac AC-29.16
  it('sin respuesta y después lo valida otro teléfono: el aviso se va', async () => {
    const { op, soltar } = await cobrarYCerrar((o) => o.fallarSiguiente('validarPago', new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x')));
    soltar();
    expect(await screen.findByText(NO_SABEMOS_DE_BETO)).toBeInTheDocument();
    await op.servicio.validarPago(idDe(op, 0), op.mesas[1]!.sesion_id!, 52800);
    await vi.waitFor(() => expect(beto()).toHaveTextContent('Pagada'));
    expect(screen.queryByText(NO_SABEMOS_DE_BETO)).not.toBeInTheDocument();
  });

  // @ac AC-29.16
  it.each(['CUENTA_ABIERTA', 'COMENSAL_FUERA_DE_LA_MESA', 'SESION_NO_VIGENTE'])('un 409 %s es que la cuenta cambió', async (codigo) => {
    const { soltar } = await cobrarYCerrar((op) => op.fallarSiguiente('validarPago', new ErrorApi(409, codigo, 'x')));
    soltar();
    expect(await screen.findByText(SIN_REGISTRAR)).toHaveAttribute('role', 'alert');
  });

  // @ac AC-29.16
  it('dos pagos sin registrar a la vez: se ven los dos, y tocar una cuenta deja el otro', async () => {
    const { op, u, soltar } = await cobrarYCerrar((o) => o.fallarSiguiente('validarPago', new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x')));
    soltar();
    expect(await screen.findByText(NO_SABEMOS_DE_BETO)).toBeInTheDocument();
    op.fallarSiguiente('validarPago', new ErrorApi(500, 'ERROR_INTERNO', 'x'));
    const otra = op.retener('validarPago');
    await abrirAna(u);
    await u.click(within(hojaDeAna()).getByRole('button', { name: 'Sí, cobré $100.00' }));
    await u.click(within(hojaDeAna()).getByRole('button', { name: YA_SE_ENVIO }));
    otra();
    const deAna = 'No sabemos si quedó registrado el pago de Ana: revisa su cuenta antes de repetirlo.';
    expect(await screen.findByText(deAna)).toBeInTheDocument();
    expect(screen.getByText(NO_SABEMOS_DE_BETO)).toBeInTheDocument();
    await volverALaLista(u);
    expect(screen.getByRole('button', { name: 'Mesa 2: revisa los pagos de Beto y Ana.' })).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Mesa 2: revisa los pagos de Beto y Ana.' }));
    await u.click(await screen.findByRole('button', { name: 'Validar el pago de Beto' }));
    expect(screen.queryByText(NO_SABEMOS_DE_BETO)).not.toBeInTheDocument();
    expect(screen.getByText(deAna)).toBeInTheDocument();
  });

  // @ac AC-29.16
  it('si después retiran a Beto, dice que ya no está; si reabren su cuenta, el aviso sigue', async () => {
    const { op, soltar } = await cobrarYCerrar(cambiaLaPropina);
    soltar();
    expect(await screen.findByText(SIN_REGISTRAR)).toBeInTheDocument();
    await op.servicio.reabrirCuenta(idDe(op, 0), op.mesas[1]!.sesion_id!);
    await vi.waitFor(() => expect(beto()).not.toHaveTextContent('cuenta cerrada'));
    expect(screen.getByText(SIN_REGISTRAR)).toBeInTheDocument();
    op.miembros[idMesa(2)]![0]!.cuenta.estado = 'retirado';
    op.linea.avisar();
    await op.servicio.todoBien(idMesa(2), op.mesas[1]!.sesion_id!);
    expect(await screen.findByText('El pago no quedó registrado: esa persona ya no está en la mesa.')).toHaveAttribute('role', 'alert');
  });

  // @ac AC-29.16
  it('visto pagado, el aviso se borra: con la mesa ya libre no vuelve', async () => {
    const { op, soltar } = await cobrarYCerrar(cambiaLaPropina);
    soltar();
    expect(await screen.findByText(SIN_REGISTRAR)).toBeInTheDocument();
    await op.servicio.validarPago(idDe(op, 0), op.mesas[1]!.sesion_id!, 55200);
    await vi.waitFor(() => expect(beto()).toHaveTextContent('Pagada'));
    await liberar(op);
    await vi.waitFor(() => expect(screen.queryByLabelText('Comensal Beto')).not.toBeInTheDocument());
    expect(screen.queryByText(/el pago de Beto/i)).not.toBeInTheDocument();
  });

  // @ac AC-29.16
  it('con la mesa liberada sin verlo pagado no afirma nada ni manda a revisar la cuenta, y «Entendido» lo quita', async () => {
    const { op, u, soltar } = await cobrarYCerrar(cambiaLaPropina);
    soltar();
    expect(await screen.findByText(SIN_REGISTRAR)).toBeInTheDocument();
    await liberar(op);
    expect(await screen.findByText(LIBERADA)).toHaveAttribute('role', 'alert');
    expect(screen.queryByText(SIN_REGISTRAR)).not.toBeInTheDocument();
    expect(screen.queryByText(AFIRMA_QUE_NO)).not.toBeInTheDocument();
    await volverALaLista(u);
    await u.click(screen.getByRole('button', { name: 'Mesa 2 ya se liberó: confirma con tu equipo el pago de Beto.' }));
    await u.click(await screen.findByRole('button', { name: 'Entendido: el pago de Beto' }));
    expect(screen.queryByText(LIBERADA)).not.toBeInTheDocument();
    await volverALaLista(u);
    expect(screen.queryByRole('region', { name: 'Pagos por revisar' })).not.toBeInTheDocument();
  });

  // @ac AC-29.16
  it('al entrar otro grupo el de la mesa liberada se va', async () => {
    const { op, soltar } = await cobrarYCerrar(cambiaLaPropina);
    soltar();
    expect(await screen.findByText(SIN_REGISTRAR)).toBeInTheDocument();
    await liberar(op);
    expect(await screen.findByText(LIBERADA)).toBeInTheDocument();
    const otra = '00000000-0000-4000-8000-0f0000009999';
    op.abrirMesa(2, [{ alias: 'Zoe' }], { sesion_id: otra });
    op.linea.avisar();
    expect(await screen.findByLabelText('Comensal Zoe')).toBeInTheDocument();
    expect(screen.queryByText(LIBERADA)).not.toBeInTheDocument();
    op.mesas[1]!.sesion_id = null; // ese grupo también se va: el aviso del primero no revive
    op.miembros[idMesa(2)] = [];
    op.mesas[1]!.estado = 'libre';
    await op.servicio.todoBien(idMesa(2), otra).catch(() => {});
    op.linea.avisar();
    await avanzar(1_000);
    expect(screen.queryByText(LIBERADA)).not.toBeInTheDocument();
  });

  // @ac AC-29.16
  it('estando en la lista, entra otro grupo y se va: el aviso del primero no revive con la mesa libre', async () => {
    const { op, u, soltar } = await cobrarYCerrar(cambiaLaPropina);
    await volverALaLista(u);
    soltar();
    expect(await screen.findByRole('button', { name: LINEA })).toBeInTheDocument();
    await liberar(op);
    const otra = '00000000-0000-4000-8000-0f0000009999';
    op.abrirMesa(2, [{ alias: 'Zoe' }], { sesion_id: otra });
    op.linea.avisar();
    await vi.waitFor(() => expect(screen.queryByRole('region', { name: 'Pagos por revisar' })).not.toBeInTheDocument());
    await op.comoDueno(() => op.servicio.liberar(idMesa(2), otra, true));
    await avanzar(1_000);
    expect(screen.queryByRole('region', { name: 'Pagos por revisar' })).not.toBeInTheDocument();
  });

  // @ac AC-29.16
  it('el rechazo llega con la persona ya en la lista: hay una línea que abre la mesa, y ahí sigue el aviso', async () => {
    const { u, soltar } = await cobrarYCerrar(cambiaLaPropina);
    await volverALaLista(u);
    expect(screen.queryByRole('region', { name: 'Pagos por revisar' })).not.toBeInTheDocument();
    soltar();
    const linea = await screen.findByRole('button', { name: LINEA });
    expect(linea.parentElement).toHaveAttribute('role', 'alert');
    await u.click(linea);
    expect(await screen.findByText(SIN_REGISTRAR)).toBeInTheDocument();
    await volverALaLista(u);
    expect(screen.getByRole('button', { name: LINEA })).toBeInTheDocument();
  });

  // @ac AC-29.16
  it('el aviso es de su mesa: al abrir otra, libre u ocupada, no sale', async () => {
    const { op, u, soltar } = await cobrarYCerrar(cambiaLaPropina);
    op.abrirMesa(3, [{ alias: 'Zoe', consumo: 100 }]);
    op.linea.avisar();
    soltar();
    expect(await screen.findByText(SIN_REGISTRAR)).toBeInTheDocument();
    for (const [numero, estado] of [[1, 'Libre'], [3, 'Zoe']] as const) {
      await volverALaLista(u);
      await u.click(screen.getByRole('button', { name: new RegExp(`^Mesa ${numero},`) }));
      await screen.findByRole('heading', { name: `Mesa ${numero}` });
      expect((await screen.findAllByText(new RegExp(estado))).length).toBeGreaterThan(0);
      expect(screen.queryByText(/el pago de Beto/i)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Entendido: el pago de Beto' })).not.toBeInTheDocument();
    }
  });

  // @ac AC-29.16
  it.each([
    ['rechazado', cambiaLaPropina],
    ['sin respuesta', (op: OpSimulado) => op.fallarSiguiente('validarPago', new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x'))],
  ])('salir de la mesa con «atrás» y la hoja abierta: el pago %s queda en la lista', async (_nombre, preparar) => {
    // Desde la lista, para que haya una pantalla a la cual volver.
    const { op, u, atras } = await montar({ preparar: trio, rol: 'capitan' });
    await u.click(screen.getByRole('button', { name: /^Mesa 2,/ }));
    await u.click(await screen.findByRole('button', { name: 'Validar el pago de Beto' }));
    await screen.findByRole('button', { name: 'Sí, cobré $528.00' });
    preparar(op);
    const soltar = op.retener('validarPago');
    await u.click(screen.getByRole('button', { name: 'Sí, cobré $528.00' }));
    await vi.waitFor(() => expect(op.cuantas('validarPago')).toBe(1));
    expect(hoja()).toBeInTheDocument();
    await atras();
    await screen.findByRole('heading', { name: 'Mesas' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    soltar();
    expect(await screen.findByRole('button', { name: LINEA })).toBeInTheDocument();
  });

  // @ac AC-29.16
  it('se vacía al volver al PIN, y nada de él queda en el navegador', async () => {
    const { u, soltar } = await cobrarYCerrar(cambiaLaPropina);
    soltar();
    expect(await screen.findByText(SIN_REGISTRAR)).toBeInTheDocument();
    // Lo único guardado es la marca de que alguien entró en este teléfono (T-4.69): ni el pago ni la mesa.
    expect(Object.keys({ ...window.localStorage, ...window.sessionStorage })).toEqual(['carta:personal:v1']);
    await volverALaLista(u);
    await u.click(screen.getByRole('button', { name: 'Cambiar de persona' }));
    await entrarConPin(u, 'Valeria Ruiz');
    await screen.findByRole('heading', { name: 'Mesas' });
    expect(screen.queryByRole('button', { name: LINEA })).not.toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: /^Mesa 2,/ }));
    await screen.findByLabelText('Comensal Beto');
    expect(screen.queryByText(SIN_REGISTRAR)).not.toBeInTheDocument();
  });

  // @ac AC-29.16
  it('si ya lo había validado otra persona no es un pago perdido', async () => {
    const { soltar } = await cobrarYCerrar((op) => op.fallarSiguiente('validarPago', new ErrorApi(409, 'PAGO_YA_VALIDADO', 'Ese pago ya se validó.')));
    soltar();
    expect(await screen.findByText('Ese pago ya se validó.')).toBeInTheDocument();
    expect(screen.queryByText(/quedó registrado/)).not.toBeInTheDocument();
  });
});
