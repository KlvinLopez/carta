import { act, cleanup, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../compartido/http';
import { idMesa, type OpSimulado } from '../mocks/servicioOpSimulado';
import { avanzar, entrarConPin, montar, montarMesa, screen } from './utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
});
afterEach(() => vi.useRealTimers());

/** El botón «Mesa N, fase» de una tarjeta, y la tarjeta entera (con lo que acompaña a la fase). */
const botonDeMesa = (numero: number) => screen.getByRole('button', { name: new RegExp(`^Mesa ${numero},`) });
const tarjeta = (numero: number) => botonDeMesa(numero).closest<HTMLElement>('[data-estado]')!;
const CUATRO = [
  { alias: 'Ana', orden: 'lista' as const },
  { alias: 'Luis', orden: 'armando' as const },
  { alias: 'Sofía', orden: 'no_va_a_pedir' as const },
];

describe('estatus por inactividad, calculado en el teléfono', () => {
  // @ac AC-30.6
  it('verde, amarillo a los 20 min y rojo a los 40, sin ninguna petición al servidor', async () => {
    const { op } = await montar({ preparar: (o) => o.abrirMesa(2, CUATRO) });
    // La última acción fue hace 5 min: verde.
    const de2 = () => within(tarjeta(2));
    expect(de2().getByText('5 min sin acciones')).toHaveAttribute('data-estatus', 'verde');
    const lecturas = op.llamadas.length;
    // El servidor real manda su latido cada 25 s de silencio; aquí se manda a mano para que la línea siga sana.
    const pasar = async (min: number) => {
      for (let i = 0; i < min * 3; i++) {
        op.linea.latir(op.etagMesas());
        await avanzar(20_000);
      }
    };
    await pasar(15);
    expect(de2().getByText(/^2\d min sin acciones/)).toHaveAttribute('data-estatus', 'amarillo');
    await pasar(20);
    expect(de2().getByText(/^4\d min sin acciones/)).toHaveAttribute('data-estatus', 'rojo');
    // El reloj mueve el color; ni una petición nueva (la línea sana no sondea).
    expect(op.llamadas.length).toBe(lecturas);
  });

  it('una mesa libre no tiene estatus', async () => {
    await montar();
    expect(tarjeta(1)).not.toHaveTextContent('sin acciones');
    expect(tarjeta(2)).toHaveTextContent('sin acciones');
  });

  // @ac AC-30.7
  it('con 30 min sin acciones sale el recordatorio y «todo bien» lo reinicia', async () => {
    const { op, u } = await montarMesa(2, (o) => {
      o.abrirMesa(2, CUATRO);
      o.ultimaAccion(2, 31);
    });
    expect(screen.getByText(/¿Todo bien con la mesa\?/)).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Todo bien con la mesa' }));
    await vi.waitFor(() => expect(screen.queryByText(/¿Todo bien con la mesa\?/)).not.toBeInTheDocument());
    expect(op.llamadas.find((l) => l.metodo === 'todoBien')?.argumentos).toEqual([idMesa(2), op.mesas[1]!.sesion_id]);
    expect(screen.getByText('0 min sin acciones')).toHaveAttribute('data-estatus', 'verde');
    // Treinta minutos después vuelve a aparecer si nadie hizo nada.
    await avanzar(31 * 60_000);
    expect(await screen.findByText(/¿Todo bien con la mesa\?/)).toBeInTheDocument();
  });
});

describe('estados y etiquetas por comensal', () => {
  // @ac AC-28.1
  it('Ordenando, Comanda lista, En cocina y Pagando; una comanda pendiente manda sobre la cuenta cerrada', async () => {
    const { op } = await montar({
      preparar: (o) => {
        o.abrirMesa(2, [{ alias: 'Ana', orden: 'lista' }, { alias: 'Luis', orden: 'armando', consumo: 14500 }, { alias: 'Sofía', orden: 'no_va_a_pedir' }]);
        o.abrirMesa(3, [{ alias: 'Ana', cuenta: 'cuenta_cerrada', consumo: 14500 }]);
      },
    });
    expect(tarjeta(2)).toHaveAttribute('data-estado', 'armando');
    expect(tarjeta(2)).toHaveTextContent('2 de 3 listos');
    expect(tarjeta(3)).toHaveAttribute('data-estado', 'cuenta_cerrada');
    op.crearComanda(3, undefined, 0);
    expect((await screen.findByRole('button', { name: /^Mesa 3, Comanda lista(\s·\s\d+\smin)?$/ })).closest('[data-estado]')).toHaveAttribute('data-estado', 'lista');
    await op.servicio.atenderComanda(op.comandas[0]!.id);
    expect(await screen.findByRole('button', { name: /^Mesa 3, En cocina(\s·\s\d+\smin)?$/ })).toBeInTheDocument();
    await op.servicio.servirComanda(op.comandas[0]!.id);
    expect(await screen.findByRole('button', { name: /^Mesa 3, Pagando(\s·\s\d+\smin)?$/ })).toBeInTheDocument();
  });

  // @ac AC-31.9
  it('cada comensal con su estado y los alias repetidos como «Ana ●1» y «Ana ●2»', async () => {
    await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Ana', orden: 'lista', numeroAlias: 1 }, { alias: 'Ana', orden: 'armando', numeroAlias: 2 }, { alias: 'Sofía', orden: 'no_va_a_pedir' }]));
    expect(screen.getByLabelText('Comensal Ana ●1')).toHaveTextContent('Ana ●1 · lista');
    expect(screen.getByLabelText('Comensal Ana ●2')).toHaveTextContent('Ana ●2 · armando');
    expect(screen.getByLabelText('Comensal Sofía')).toHaveTextContent('Sofía · no va a pedir');
  });
});

describe('mandar la ronda', () => {
  // @ac AC-12.6
  it('manda la ronda con la sesión que se ve y la comanda aparece sin esperar al canal', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, CUATRO));
    await u.click(screen.getByRole('button', { name: 'Mandar la ronda' }));
    expect(await screen.findByLabelText('Comanda 1')).toBeInTheDocument();
    expect(op.llamadas.find((l) => l.metodo === 'mandarRonda')?.argumentos).toEqual([idMesa(2), op.mesas[1]!.sesion_id]);
    expect(screen.queryByRole('button', { name: 'Mandar la ronda' })).not.toBeInTheDocument();
  });

  // @ac AC-12.6
  it('un segundo toque (409 SIN_ORDENES_CONFIRMADAS) no asusta: recarga y dice que ya estaba hecho', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, CUATRO));
    op.fallarSiguiente('mandarRonda', new ErrorApi(409, 'SIN_ORDENES_CONFIRMADAS', 'Nadie ha confirmado.'));
    await u.click(screen.getByRole('button', { name: 'Mandar la ronda' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Ya estaba hecho');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('cerrar cuentas, validar pago y mesa limpia', () => {
  // @ac AC-29.4
  // @ac AC-29.9
  // @ac AC-37.6
  // @ac AC-37.7
  it('cerrar todas → validar cada pago con consumo, propina y total → mesa limpia', async () => {
    const { op, u } = await montarMesa(2, (o) =>
      o.abrirMesa(2, [
        { alias: 'Ana', consumo: 48000, propina: 7200 },
        { alias: 'Beto', consumo: 48000, propina: null },
      ]),
      { rol: 'capitan' },
    );
    const sesion = op.mesas[1]!.sesion_id;
    await u.click(screen.getByRole('button', { name: 'Cerrar todas las cuentas' }));
    await u.click(await screen.findByRole('button', { name: 'Sí, cerrar' }));
    await screen.findByText('Pagando · 0 min');
    expect(op.llamadas.find((l) => l.metodo === 'cerrarCuentasMesa')?.argumentos).toEqual([idMesa(2), sesion]);
    // AC-37.6: consumo, propina declarada (cero si no hay) y total a cobrar; nunca menos que el consumo.
    expect(screen.getByLabelText('Comensal Ana')).toHaveTextContent('consumo $480.00 · propina $72.00 · cobrar $552.00');
    expect(screen.getByLabelText('Comensal Beto')).toHaveTextContent('consumo $480.00 · propina $0.00 · cobrar $480.00');
    // Validar pide confirmar con el total a cobrar.
    await u.click(screen.getByRole('button', { name: 'Validar el pago de Ana' }));
    expect(await screen.findByText(/cobrar \$552\.00/, { selector: '[id]' })).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Sí, cobré $552.00' }));
    await vi.waitFor(() => expect(screen.getByLabelText('Comensal Ana')).toHaveTextContent('Pagada · Luis Ortega'));
    expect(screen.getByText(/^Pagando · \d+ min$/)).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Validar el pago de Beto' }));
    await u.click(await screen.findByRole('button', { name: 'Sí, cobré $480.00' }));
    await screen.findByText(/^Por limpiar · \d+ min$/);
    await u.click(screen.getByRole('button', { name: 'Mesa limpia' }));
    await u.click(await screen.findByRole('button', { name: 'Sí, está limpia' }));
    expect(await screen.findByText('Libre')).toBeInTheDocument();
    expect(op.mesas[1]!.sesion_id).toBeNull();
    expect(op.llamadas.filter((l) => l.metodo === 'validarPago').every((l) => l.argumentos[1] === sesion)).toBe(true);
  });

  // @ac AC-29.7
  it('«ya pagué» es un aviso: la cuenta sigue por validar', async () => {
    await montar({ preparar: (o) => o.abrirMesa(2, [{ alias: 'Ana', cuenta: 'cuenta_cerrada', consumo: 48000, avisoPagado: true }]) });
    expect(tarjeta(2)).toHaveTextContent('Avisó que pagó');
    expect(tarjeta(2)).toHaveAttribute('data-estado', 'cuenta_cerrada');
  });

  // @ac AC-29.11
  it('reabrir la cuenta y reabrir la mesa existen con permiso, y con la mesa pagada ya no', async () => {
    const { u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Ana', cuenta: 'cuenta_cerrada', consumo: 48000 }]), { rol: 'capitan' });
    await u.click(screen.getByRole('button', { name: 'Reabrir la cuenta de Ana' }));
    await vi.waitFor(() => expect(screen.getByLabelText('Comensal Ana')).not.toHaveTextContent('cuenta cerrada'));
    expect(screen.getByRole('button', { name: 'Cerrar la cuenta de Ana' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reabrir la mesa' })).not.toBeInTheDocument();
  });

  it('un mesero reabre, pero no libera con cargos ni cierra la entrada', async () => {
    await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Ana', cuenta: 'cuenta_cerrada', consumo: 48000 }]));
    expect(screen.getByRole('button', { name: 'Reabrir la cuenta de Ana' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Liberar con cargos' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cerrar la entrada' })).not.toBeInTheDocument();
  });

  // @ac AC-29.10
  it('mesa limpia con algo pendiente muestra el mensaje del servidor tal cual', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Ana', cuenta: 'pagada', consumo: 100 }]));
    op.fallarSiguiente('mesaLimpia', new ErrorApi(409, 'MESA_CON_PENDIENTES', 'Falta servir la ronda 2.'));
    await u.click(screen.getByRole('button', { name: 'Mesa limpia' }));
    await u.click(await screen.findByRole('button', { name: 'Sí, está limpia' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Falta servir la ronda 2.');
  });

  // @ac AC-29.12
  it('liberar sin consumo por pagar lo hace cualquier mesero', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Ana', orden: 'armando' }]));
    await u.click(screen.getByRole('button', { name: 'Liberar la mesa' }));
    await u.click(await screen.findByRole('button', { name: 'Liberar' }));
    expect(await screen.findByText('Libre')).toBeInTheDocument();
    expect(op.llamadas.find((l) => l.metodo === 'liberar')?.argumentos[2]).toBe(false);
  });

  // @ac AC-29.12
  it.each(['mesero', 'capitan'] as const)('con consumo por pagar un %s no tiene con qué liberar la mesa', async (rol) => {
    await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Ana', consumo: 48000 }]), { rol });
    expect(screen.queryByRole('button', { name: /^Liberar/ })).not.toBeInTheDocument();
  });
});

describe('la hoja de liberar fija su sesión y su consumo', () => {
  // @ac AC-29.12
  it('si la mesa pasa a una sesión nueva con la hoja abierta, la hoja se cierra y no se libera la nueva', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Ana', orden: 'armando' }]));
    await u.click(screen.getByRole('button', { name: 'Liberar la mesa' }));
    await screen.findByRole('dialog');
    // Otro mesero libera la sesión y alguien abre otra; el aviso hace que el teléfono vuelva a leer.
    op.abrirMesa(2, [{ alias: 'Ana', orden: 'armando' }], { sesion_id: '00000000-0000-4000-8000-0f00000000ff' });
    op.linea.avisar();
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByText(/Esta mesa cambió mientras la veías/)).toBeInTheDocument();
    expect(op.cuantas('liberar')).toBe(0);
  });

  // @ac AC-29.12
  it('si aparece consumo por pagar con la hoja abierta, a quien no puede no se le ofrece liberar', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Ana', orden: 'armando' }]), { rol: 'capitan' });
    await u.click(screen.getByRole('button', { name: 'Liberar la mesa' }));
    await screen.findByRole('dialog');
    // La misma sesión, ahora con consumo que nadie validó.
    op.abrirMesa(2, [{ alias: 'Ana', orden: 'lista', consumo: 14500 }]);
    op.linea.avisar();
    expect(await screen.findByText('Hay consumo por pagar: sólo puede liberarla con cargos el dueño o, si lo permite, un capitán.')).toBeInTheDocument();
    const despues = screen.getByRole('dialog', { name: 'Liberar la mesa' });
    expect(within(despues).queryByRole('button', { name: /Liberar|Ver cómo quedó/ })).not.toBeInTheDocument();
    await u.click(within(despues).getByRole('button', { name: 'Entendido' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(op.cuantas('liberar')).toBe(0);
  });
});

describe('la sesión que se ve y los 409', () => {
  // @ac AC-29.11
  it('SESION_NO_VIGENTE recarga la mesa y avisa sin alarma', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Ana', consumo: 100 }]));
    op.fallarSiguiente('cerrarCuenta', new ErrorApi(409, 'SESION_NO_VIGENTE', 'Esa mesa ya cambió.'));
    const antes = op.cuantas('mesa');
    await u.click(screen.getByRole('button', { name: 'Cerrar la cuenta de Ana' }));
    expect(await screen.findByRole('status')).toHaveTextContent('cambió mientras la veías');
    await vi.waitFor(() => expect(op.cuantas('mesa')).toBeGreaterThan(antes));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('la entrada cerrada', () => {
  // @ac AC-39.3
  it('el capitán cierra y abre la entrada; el mesero no ve la opción', async () => {
    const { u, op } = await montarMesa(2, (o) => o.abrirMesa(2, CUATRO), { rol: 'capitan' });
    await u.click(screen.getByRole('button', { name: 'Cerrar la entrada' }));
    expect(await screen.findByRole('button', { name: 'Abrir la entrada' })).toBeInTheDocument();
    // Con la entrada cerrada sólo la llave del personal mete a alguien (Spec 004, lectura 8): nadie «pide permiso».
    expect(screen.getByText('La entrada está cerrada: sólo entra quien reciba la llave del personal.')).toBeInTheDocument();
    expect(op.llamadas.find((l) => l.metodo === 'cambiarEntrada')?.argumentos).toEqual([idMesa(2), op.mesas[1]!.sesion_id, true]);
  });
});

describe('cambiar de persona en una tablet compartida', () => {
  // @ac AC-39.4
  it('el siguiente pago que valida queda a nombre de quien entró', async () => {
    const { u } = await montar({ preparar: (o) => o.abrirMesa(2, [{ alias: 'Ana', cuenta: 'cuenta_cerrada', consumo: 48000 }, { alias: 'Beto', cuenta: 'cuenta_cerrada', consumo: 20000 }]) });
    await u.click(screen.getByRole('button', { name: 'Cambiar de persona' }));
    await entrarConPin(u, 'Valeria Ruiz');
    await screen.findByRole('heading', { name: 'Mesas' });
    await u.click(botonDeMesa(2));
    await screen.findByRole('heading', { name: 'Mesa 2' });
    await u.click(screen.getByRole('button', { name: 'Validar el pago de Ana' }));
    await u.click(await screen.findByRole('button', { name: 'Sí, cobré $480.00' }));
    await vi.waitFor(() => expect(screen.getByLabelText('Comensal Ana')).toHaveTextContent('Pagada · Valeria Ruiz'));
  });
});

describe('el semáforo con la hora del servidor', () => {
  const MIN = 60_000;
  // @ac AC-30.6
  it('con el teléfono 45 min adelantado o atrasado, 10 min sin acciones siguen siendo verde con «10 min»', async () => {
    for (const desfase of [45 * MIN, -45 * MIN]) {
      const { op, u } = await montar({ ahora: () => Date.now() - desfase, preparar: (o) => (o.abrirMesa(2, CUATRO), o.ultimaAccion(2, 10)) });
      expect(within(tarjeta(2)).getByText('10 min sin acciones')).toHaveAttribute('data-estatus', 'verde');
      expect(op.cuantas('mesas')).toBeGreaterThan(0);
      void u;
      cleanup();
    }
  });

  // @ac AC-30.6
  it('sin cabecera Date se queda como hoy: el reloj del teléfono manda', async () => {
    await montar({ ahora: () => Date.now() - 45 * MIN, fechaServidor: false, preparar: (o) => (o.abrirMesa(2, CUATRO), o.ultimaAccion(2, 10)) });
    expect(within(tarjeta(2)).getByText(/^55 min sin acciones/)).toHaveAttribute('data-estatus', 'rojo');
  });
});

describe('la importe a cobrar con la hoja de validar abierta', () => {
  const sembrar = (o: OpSimulado) =>
    o.abrirMesa(2, [
      { alias: 'Ana', cuenta: 'cuenta_cerrada', consumo: 10000, propina: 1000 },
      { alias: 'Beto', cuenta: 'cuenta_cerrada', consumo: 5000 },
    ]);

  // @ac AC-37.8
  it('si el comensal cambia su propina con la hoja abierta, la etiqueta y la descripción dicen el total nuevo y no confirma al primer toque', async () => {
    const { op, u } = await montarMesa(2, sembrar);
    await u.click(screen.getByRole('button', { name: 'Validar el pago de Ana' }));
    expect(await screen.findByRole('button', { name: 'Sí, cobré $110.00' })).toBeInTheDocument();
    op.cambiarPropina(2, 'Ana', 5000);
    op.linea.avisar();
    expect(await screen.findByText('La cuenta cambió mientras confirmabas: ahora son $150.00.')).toHaveAttribute('role', 'status');
    expect(screen.getByText(/cobrar \$150\.00/, { selector: '[id]' })).toBeInTheDocument();
    // El toque que venía en camino no valida: sólo muestra el total nuevo.
    await u.click(screen.getByRole('button', { name: 'Ver el total nuevo ($150.00)' }));
    expect(op.cuantas('validarPago')).toBe(0);
    const cobrar = await screen.findByRole('button', { name: 'Sí, cobré $150.00' });
    await vi.waitFor(() => expect(cobrar).not.toHaveAttribute('aria-disabled')); // recién cambió: todavía no responde
    await u.click(cobrar);
    await vi.waitFor(() => expect(op.cuantas('validarPago')).toBe(1));
  });

  // @ac AC-37.8
  it('un total que se vio y se cerró no cuenta como visto al volver a abrir: el cambio con la hoja abierta sí avisa', async () => {
    const { op, u } = await montarMesa(2, sembrar);
    await u.click(screen.getByRole('button', { name: 'Validar el pago de Ana' }));
    await screen.findByRole('button', { name: 'Sí, cobré $110.00' });
    op.cambiarPropina(2, 'Ana', 5000);
    op.linea.avisar();
    await u.click(await screen.findByRole('button', { name: 'Ver el total nuevo ($150.00)' }));
    await screen.findByRole('button', { name: 'Sí, cobré $150.00' });
    // Se cancela: ese 150 ya no vale como «visto».
    await u.keyboard('{Escape}');
    op.cambiarPropina(2, 'Ana', 1000);
    op.linea.avisar();
    await vi.waitFor(() => expect(screen.getByLabelText('Comensal Ana')).toHaveTextContent('cobrar $110.00'));
    await u.click(screen.getByRole('button', { name: 'Validar el pago de Ana' }));
    await screen.findByRole('button', { name: 'Sí, cobré $110.00' });
    op.cambiarPropina(2, 'Ana', 5000);
    op.linea.avisar();
    expect(await screen.findByText('La cuenta cambió mientras confirmabas: ahora son $150.00.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sí, cobré $150.00' })).not.toBeInTheDocument();
    expect(op.cuantas('validarPago')).toBe(0);
  });

  // @ac AC-37.7
  it('si otra persona valida ese pago con la hoja abierta, la hoja se cierra y avisa que la mesa cambió', async () => {
    const { op, u } = await montarMesa(2, sembrar);
    await u.click(screen.getByRole('button', { name: 'Validar el pago de Ana' }));
    await screen.findByRole('button', { name: 'Sí, cobré $110.00' });
    const ana = op.miembros[idMesa(2)]![0]!;
    await op.servicio.validarPago(ana.id, op.mesas[1]!.sesion_id!, 11000);
    op.linea.avisar();
    expect(await screen.findByText(/Esta mesa cambió mientras la veías/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Sí, cobré/ })).not.toBeInTheDocument();
  });

  // @ac AC-37.6
  it('«cobrar» es el del servidor, aunque no sea consumo + propina', async () => {
    const { op, u } = await montarMesa(2, (o) => {
      sembrar(o);
      o.miembros[idMesa(2)]![0]!.cuenta.total_a_cobrar_centavos = 12345;
    });
    void op;
    expect(screen.getByLabelText('Comensal Ana')).toHaveTextContent('consumo $100.00 · propina $10.00 · cobrar $123.45');
    await u.click(screen.getByRole('button', { name: 'Validar el pago de Ana' }));
    expect(await screen.findByRole('button', { name: 'Sí, cobré $123.45' })).toBeInTheDocument();
  });
});

describe('respuestas lentas, doble toque y acciones a la vez', () => {
  // @ac AC-29.4
  it('la respuesta lenta de una acción no pisa lo que el canal trajo después', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, CUATRO), { rol: 'capitan' });
    const soltar = op.retener('cambiarEntrada');
    await u.click(screen.getByRole('button', { name: 'Cerrar la entrada' }));
    await vi.waitFor(() => expect(op.cuantas('cambiarEntrada')).toBe(1));
    op.crearComanda(2);
    expect(await screen.findByLabelText('Comanda 1')).toBeInTheDocument();
    soltar();
    await avanzar(300);
    // La respuesta vieja (sin la comanda) no la borra del detalle.
    expect(screen.getByLabelText('Comanda 1')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Abrir la entrada' })).toBeInTheDocument();
  });

  // @ac AC-29.4
  it('se pinta la mesa que responde la acción sin esperar al canal, y una lectura vieja no la pisa', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, CUATRO), { rol: 'capitan' });
    const soltar = op.retener('mesa');
    op.crearComanda(2);
    await vi.waitFor(() => expect(op.cuantas('mesa')).toBeGreaterThan(1));
    await u.click(screen.getByRole('button', { name: 'Cerrar la entrada' }));
    // La recarga sigue retenida y la respuesta de la acción ya se ve.
    expect(await screen.findByRole('button', { name: 'Abrir la entrada' })).toBeInTheDocument();
    soltar();
    await avanzar(300);
    expect(screen.getByRole('button', { name: 'Abrir la entrada' })).toBeInTheDocument();
  });

  // @ac AC-29.4
  it('la lectura que volaba, más nueva que la respuesta de la acción, no se pierde: se vuelve a leer', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, CUATRO), { rol: 'capitan' });
    const soltarLectura = op.retener('mesa');
    const soltar = op.retener('cambiarEntrada');
    await u.click(screen.getByRole('button', { name: 'Cerrar la entrada' }));
    await vi.waitFor(() => expect(op.cuantas('cambiarEntrada')).toBe(1));
    const antes = op.cuantas('mesa');
    op.crearComanda(2);
    await vi.waitFor(() => expect(op.cuantas('mesa')).toBeGreaterThan(antes));
    soltar();
    expect(await screen.findByRole('button', { name: 'Abrir la entrada' })).toBeInTheDocument();
    soltarLectura();
    await avanzar(5000);
    expect(screen.getByLabelText('Comanda 1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Abrir la entrada' })).toBeInTheDocument();
  });

  // @ac AC-29.4
  it('sin avisos de la línea, una lectura retenida de antes de la acción no pisa su respuesta', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, CUATRO), { rol: 'capitan' });
    const soltarLectura = op.retener('mesa');
    const antes = op.cuantas('mesa');
    op.crearComanda(2);
    await vi.waitFor(() => expect(op.cuantas('mesa')).toBeGreaterThan(antes));
    op.silenciarAvisos();
    await u.click(screen.getByRole('button', { name: 'Cerrar la entrada' }));
    expect(await screen.findByRole('button', { name: 'Abrir la entrada' })).toBeInTheDocument();
    soltarLectura();
    await avanzar(500);
    expect(screen.getByRole('button', { name: 'Abrir la entrada' })).toBeInTheDocument();
    expect(screen.getByLabelText('Comanda 1')).toBeInTheDocument();
  });

  // @ac AC-12.6
  it('dos toques en «Mandar la ronda» mandan una sola petición', async () => {
    const { op } = await montarMesa(2, (o) => o.abrirMesa(2, CUATRO));
    // Las relecturas del detalle quedan retenidas: la pantalla no cambia mientras la respuesta vuela.
    const soltarLectura = op.retener('mesa');
    const soltar = op.retener('mandarRonda');
    const boton = screen.getByRole('button', { name: 'Mandar la ronda' });
    // Tres toques dentro de un solo `act`: React no repinta entre ellos, así que el botón aún no está deshabilitado y sólo
    // la guarda de la ref (`enVuelo`) evita las peticiones de más.
    act(() => {
      boton.click();
      boton.click();
      boton.click();
    });
    await vi.waitFor(() => expect(op.cuantas('mandarRonda')).toBe(1));
    expect(boton).toBeDisabled();
    soltar();
    soltarLectura();
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Mandar la ronda' })).not.toBeInTheDocument());
    expect(op.cuantas('mandarRonda')).toBe(1);
    expect(op.comandas).toHaveLength(1);
  });

  // @ac AC-30.7
  it('dos acciones distintas en vuelo conservan cada una su indicador hasta que termina la suya', async () => {
    const { op, u } = await montarMesa(
      2,
      (o) => {
        o.abrirMesa(2, CUATRO);
        o.ultimaAccion(2, 31);
      },
      { rol: 'capitan' },
    );
    const soltarLectura = op.retener('mesa');
    const soltarTodoBien = op.retener('todoBien');
    const soltarEntrada = op.retener('cambiarEntrada');
    await u.click(screen.getByRole('button', { name: 'Todo bien con la mesa' }));
    await u.click(screen.getByRole('button', { name: 'Cerrar la entrada' }));
    expect(screen.getByRole('button', { name: 'Todo bien con la mesa' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cerrar la entrada' })).toBeDisabled();
    soltarTodoBien();
    // La primera terminó (su respuesta se pinta: el recordatorio se va); la segunda sigue marcada como en vuelo.
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Todo bien con la mesa' })).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Cerrar la entrada' })).toBeDisabled();
    soltarEntrada();
    soltarLectura();
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Abrir la entrada' })).toBeEnabled());
  });

  it('una lectura que falla deja una línea discreta en el detalle y se va con la siguiente buena', async () => {
    const { op } = await montarMesa(2, (o) => o.abrirMesa(2, CUATRO));
    op.fallarSiguiente('mesa', new ErrorApi(500, 'ERROR_INTERNO', 'x'));
    op.crearComanda(2);
    expect(await screen.findByText('No pudimos actualizar esta mesa. Seguimos intentando.')).toBeInTheDocument();
    op.crearComanda(2, [{ nombre: 'Flan de cajeta', cantidad: 1 }]);
    await vi.waitFor(() => expect(screen.queryByText('No pudimos actualizar esta mesa. Seguimos intentando.')).not.toBeInTheDocument());
  });
});

describe('textos de la lista y el detalle', () => {
  // @ac AC-30.7
  it('con 31 min la tarjeta sólo dice los minutos sin acciones: la pregunta vive en el detalle (C9)', async () => {
    await montar({ preparar: (o) => (o.abrirMesa(2, CUATRO), o.ultimaAccion(2, 31)) });
    expect(tarjeta(2)).toHaveTextContent('31 min sin acciones');
    expect(tarjeta(2)).not.toHaveTextContent('¿todo bien?');
  });

  // @ac AC-28.1
  it('el encabezado de los comensales del detalle dice «N de M listos»', async () => {
    await montarMesa(2, (o) => o.abrirMesa(2, CUATRO));
    expect(screen.getByRole('heading', { name: 'Comensales · 2 de 3 listos' })).toBeInTheDocument();
  });
});

describe('nada que llegue de fuera de la mesa le llega al personal (Spec 004, A14)', () => {
  // @ac AC-42.12
  it('con la entrada cerrada y la mesa en rojo no hay solicitudes ni «Aprobar», aunque el permiso siga llegando y un servidor viejo las mande', async () => {
    const { op, u } = await montar({
      rol: 'capitan',
      preparar: (o) => {
        o.abrirMesa(2, CUATRO, { entrada_cerrada: true });
        o.ultimaAccion(2, 60);
        // Un servidor de antes de T-4.26 todavía mandaría solicitudes: el teléfono ya no las lee.
        const mesas = o.servicio.mesas;
        o.servicio.mesas = async (...a) => {
          const r = await mesas(...a);
          return r.sinCambios ? r : { ...r, datos: { ...r.datos, mesas: r.datos.mesas.map((m) => ({ ...m, solicitudes_pendientes: 2 })) } };
        };
        const mesa = o.servicio.mesa;
        o.servicio.mesa = async (...a) => ({
          ...(await mesa(...a)),
          solicitudes: [{ id: 'q1', mesa_id: idMesa(2), mesa_numero: 2, alias: 'Mateo', motivo: 'entrada_cerrada', creada_en: new Date().toISOString(), vence_en: new Date().toISOString() }],
        }) as never;
      },
    });
    const leida = await op.servicio.mesas(null);
    expect(leida.sinCambios ? [] : leida.datos.yo.permisos).toContain('resolver_solicitud');
    expect(tarjeta(2)).not.toHaveTextContent(/solicitud/);
    await u.click(botonDeMesa(2));
    await screen.findByRole('heading', { name: 'Mesa 2' });
    expect(screen.getByText('La entrada está cerrada: sólo entra quien reciba la llave del personal.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Solicitudes de entrada')).not.toBeInTheDocument();
    expect(screen.queryByText(/solicitud|quiere entrar|Mateo|alguien quiere sentarse/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^(Aprobar|Rechazar)/ })).not.toBeInTheDocument();
    // El servicio ya no tiene a quién mandar una aprobación.
    expect(op.servicio).not.toHaveProperty('aprobar');
    expect(op.servicio).not.toHaveProperty('rechazar');
  });
});
