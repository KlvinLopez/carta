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

const tarjeta = (numero: number) => screen.getByRole('button', { name: new RegExp(`^Mesa ${numero},`) });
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
  it('Armando, Comanda lista, En cocina y Atendida; una comanda pendiente manda sobre la cuenta cerrada', async () => {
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
    expect(await screen.findByRole('button', { name: 'Mesa 3, Comanda lista' })).toHaveAttribute('data-estado', 'lista');
    await op.servicio.atenderComanda(op.comandas[0]!.id);
    expect(await screen.findByRole('button', { name: 'Mesa 3, En cocina' })).toBeInTheDocument();
    await op.servicio.servirComanda(op.comandas[0]!.id);
    expect(await screen.findByRole('button', { name: 'Mesa 3, Cuenta cerrada' })).toBeInTheDocument();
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
    await u.click(await screen.findByRole('button', { name: 'Cerrar todas' }));
    await screen.findByText('Cuenta cerrada');
    expect(op.llamadas.find((l) => l.metodo === 'cerrarCuentasMesa')?.argumentos).toEqual([idMesa(2), sesion]);
    // AC-37.6: consumo, propina declarada (cero si no hay) y total a cobrar; nunca menos que el consumo.
    expect(screen.getByLabelText('Comensal Ana')).toHaveTextContent('consumo $480.00 · propina $72.00 · cobrar $552.00');
    expect(screen.getByLabelText('Comensal Beto')).toHaveTextContent('consumo $480.00 · propina $0.00 · cobrar $480.00');
    // Validar pide confirmar con el total a cobrar.
    await u.click(screen.getByRole('button', { name: 'Validar el pago de Ana' }));
    expect(await screen.findByText(/cobrar \$552\.00/, { selector: '[id]' })).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Sí, cobré $552.00' }));
    await vi.waitFor(() => expect(screen.getByLabelText('Comensal Ana')).toHaveTextContent('Pagada · Luis Ortega'));
    expect(screen.getByText('Cuenta cerrada')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Validar el pago de Beto' }));
    await u.click(await screen.findByRole('button', { name: 'Sí, cobré $480.00' }));
    await screen.findByText('Pagada', { selector: 'span' });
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
    await vi.waitFor(() => expect(screen.getByLabelText('Comensal Ana')).toHaveTextContent('Ana · armando'));
    expect(screen.queryByRole('button', { name: 'Reabrir la mesa' })).not.toBeInTheDocument();
  });

  it('un mesero sin el permiso no ve reabrir ni liberar con cargos', async () => {
    await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Ana', cuenta: 'cuenta_cerrada', consumo: 48000 }]));
    expect(screen.queryByRole('button', { name: /Reabrir/ })).not.toBeInTheDocument();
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
  it('liberar: sin cargos cualquiera; con cargos sólo con permiso y queda dicho en la confirmación', async () => {
    const { u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Ana', consumo: 48000 }]), { rol: 'capitan' });
    await u.click(screen.getByRole('button', { name: 'Liberar con cargos' }));
    expect(await screen.findByText(/liberada sin pago verificado/)).toBeInTheDocument();
    await u.click(screen.getAllByRole('button', { name: 'Liberar con cargos' }).at(-1)!);
    expect(await screen.findByText('Libre')).toBeInTheDocument();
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

describe('solicitudes de entrada y entrada cerrada', () => {
  // @ac AC-33.8
  it('la lista dice «2 solicitudes» por mesa y el detalle quién las pidió', async () => {
    const { u, op } = await montar({
      preparar: (o) => {
        o.abrirMesa(2, CUATRO);
        o.abrirMesa(3, [{ alias: 'Ana' }]);
        o.crearSolicitud(2, 'Mateo', 'entrada_cerrada', false);
        o.crearSolicitud(2, 'Dani', 'rojo', false);
        o.crearSolicitud(3, 'Eva', 'entrada_cerrada', false);
      },
    });
    expect(tarjeta(2)).toHaveTextContent('2 solicitudes');
    expect(tarjeta(3)).toHaveTextContent('1 solicitud');
    await u.click(tarjeta(2));
    await screen.findByRole('heading', { name: 'Mesa 2' });
    expect(screen.getByRole('heading', { name: '2 solicitudes' })).toBeInTheDocument();
    expect(screen.getByText('Mateo')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Aprobar a Mateo' }));
    await vi.waitFor(() => expect(screen.getByLabelText('Comensal Mateo')).toBeInTheDocument());
    await u.click(screen.getByRole('button', { name: 'Rechazar a Dani' }));
    await vi.waitFor(() => expect(screen.queryByRole('heading', { name: /solicitud/ })).not.toBeInTheDocument());
    expect(op.solicitudes.map((x) => x.alias)).toEqual(['Eva']);
    // Aprobar y rechazar no llevan sesión: la solicitud ya dice de cuál es.
    expect(op.llamadas.find((l) => l.metodo === 'aprobar')?.argumentos).toHaveLength(1);
  });

  // @ac AC-33.8
  it('aprobar lo ya resuelto (dos teléfonos) no es un error', async () => {
    const { op, u } = await montarMesa(2, (o) => {
      o.abrirMesa(2, CUATRO);
      o.crearSolicitud(2, 'Mateo', 'entrada_cerrada', false);
    });
    op.fallarSiguiente('aprobar', new ErrorApi(409, 'SOLICITUD_RESUELTA', 'Esta solicitud ya se resolvió.'));
    await u.click(screen.getByRole('button', { name: 'Aprobar a Mateo' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Ya estaba hecho');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  // @ac AC-39.3
  it('el capitán cierra y abre la entrada; el mesero no ve la opción', async () => {
    const { u, op } = await montarMesa(2, (o) => o.abrirMesa(2, CUATRO), { rol: 'capitan' });
    await u.click(screen.getByRole('button', { name: 'Cerrar la entrada' }));
    expect(await screen.findByRole('button', { name: 'Abrir la entrada' })).toBeInTheDocument();
    expect(screen.getByText(/La entrada está cerrada/)).toBeInTheDocument();
    expect(op.llamadas.find((l) => l.metodo === 'cambiarEntrada')?.argumentos).toEqual([idMesa(2), op.mesas[1]!.sesion_id, true]);
  });
});

describe('aviso de la mesa por limpiar', () => {
  // @ac AC-29.13
  it('sale una sola vez, arriba, como llamada, con alerta sonora, y «mesa limpia» lo quita', async () => {
    const { op, alerta, u } = await montar({
      preparar: (o) => {
        o.abrirMesa(2, [{ alias: 'Ana', cuenta: 'pagada', consumo: 48000 }]);
        o.ultimaAccion(2, 3);
      },
    });
    op.avisarMesaPorLimpiar(2);
    const texto = 'Mesa 2: alguien quiere sentarse. Márcala limpia';
    expect(await screen.findByText(texto)).toBeInTheDocument();
    expect(screen.getAllByText(texto)).toHaveLength(1);
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Llamadas')).toContainElement(screen.getByText(texto));
    await u.click(screen.getByRole('button', { name: 'Ir a la mesa 2 para marcarla limpia' }));
    await screen.findByRole('heading', { name: 'Mesa 2' });
    // En el detalle también una sola vez, con el acceso directo a «mesa limpia».
    expect(screen.getAllByText(texto)).toHaveLength(1);
    await u.click(screen.getAllByRole('button', { name: 'Mesa limpia' })[0]!);
    await u.click(await screen.findByRole('button', { name: 'Sí, está limpia' }));
    await vi.waitFor(() => expect(screen.queryByText(texto)).not.toBeInTheDocument());
    expect(op.mesas[1]!.aviso_por_limpiar).toBeNull();
  });
});

describe('cambiar de persona en una tablet compartida', () => {
  // @ac AC-39.4
  it('el siguiente pago que valida queda a nombre de quien entró', async () => {
    const { u } = await montar({ preparar: (o) => o.abrirMesa(2, [{ alias: 'Ana', cuenta: 'cuenta_cerrada', consumo: 48000 }, { alias: 'Beto', cuenta: 'cuenta_cerrada', consumo: 20000 }]) });
    await u.click(screen.getByRole('button', { name: 'Cambiar de persona' }));
    await entrarConPin(u, 'Valeria Ruiz');
    await screen.findByRole('heading', { name: 'Mesas' });
    await u.click(tarjeta(2));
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
    await u.click(await screen.findByRole('button', { name: 'Sí, cobré $150.00' }));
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
    await op.servicio.validarPago(ana.id, op.mesas[1]!.sesion_id!);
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

  // @ac AC-33.8
  it('dos toques en «Rechazar» mandan una sola petición', async () => {
    const { op } = await montarMesa(2, (o) => {
      o.abrirMesa(2, CUATRO);
      o.crearSolicitud(2, 'Mateo', 'entrada_cerrada', false);
    });
    // Las relecturas del detalle quedan retenidas: la pantalla no cambia mientras la respuesta vuela.
    const soltarLectura = op.retener('mesa');
    const soltar = op.retener('rechazar');
    const boton = screen.getByRole('button', { name: 'Rechazar a Mateo' });
    // Tres toques dentro de un solo `act`: React no repinta entre ellos, así que el botón aún no está deshabilitado y sólo
    // la guarda de la ref (`enVuelo`) evita las peticiones de más.
    act(() => {
      boton.click();
      boton.click();
      boton.click();
    });
    await vi.waitFor(() => expect(op.cuantas('rechazar')).toBe(1));
    expect(boton).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Aprobar a Mateo' })).toBeDisabled();
    soltar();
    soltarLectura();
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Rechazar a Mateo' })).not.toBeInTheDocument());
    expect(op.cuantas('rechazar')).toBe(1);
  });

  // @ac AC-30.7
  it('dos acciones distintas en vuelo conservan cada una su indicador hasta que termina la suya', async () => {
    const { op, u } = await montarMesa(
      2,
      (o) => {
        o.abrirMesa(2, CUATRO);
        o.crearSolicitud(2, 'Mateo', 'entrada_cerrada', false);
      },
      { rol: 'capitan' },
    );
    const soltarLectura = op.retener('mesa');
    const soltarAprobar = op.retener('aprobar');
    const soltarEntrada = op.retener('cambiarEntrada');
    await u.click(screen.getByRole('button', { name: 'Aprobar a Mateo' }));
    await u.click(screen.getByRole('button', { name: 'Cerrar la entrada' }));
    expect(screen.getByRole('button', { name: 'Aprobar a Mateo' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cerrar la entrada' })).toBeDisabled();
    soltarAprobar();
    // La primera terminó (su respuesta se pinta: Mateo ya es comensal); la segunda sigue marcada como en vuelo.
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Aprobar a Mateo' })).not.toBeInTheDocument());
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
  it('con 31 min la tarjeta de la lista pregunta «¿todo bien?»', async () => {
    await montar({ preparar: (o) => (o.abrirMesa(2, CUATRO), o.ultimaAccion(2, 31)) });
    expect(tarjeta(2)).toHaveTextContent('31 min sin acciones · ¿todo bien?');
  });

  // @ac AC-28.1
  it('el encabezado de los comensales del detalle dice «N de M listos»', async () => {
    await montarMesa(2, (o) => o.abrirMesa(2, CUATRO));
    expect(screen.getByRole('heading', { name: 'Comensales · 2 de 3 listos' })).toBeInTheDocument();
  });

  // @ac AC-29.13
  it('con el aviso de la mesa por limpiar y la mesa aún sin pagar no se ofrece «Mesa limpia»', async () => {
    await montarMesa(2, (o) => {
      o.abrirMesa(2, [{ alias: 'Ana', consumo: 14500 }]);
      o.avisarMesaPorLimpiar(2, false);
    });
    expect(await screen.findByText('Mesa 2: alguien quiere sentarse. Márcala limpia')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mesa limpia' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Atender' })).toBeInTheDocument();
  });

  // @ac AC-33.8
  it('sin resolver_solicitud no hay «Aprobar» ni «Rechazar»', async () => {
    await montarMesa(
      2,
      (o) => {
        o.abrirMesa(2, CUATRO);
        o.crearSolicitud(2, 'Mateo', 'entrada_cerrada', false);
      },
      { permisos: ['marcar_agotado'] },
    );
    expect(screen.getByText('Mateo')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Aprobar/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Rechazar/ })).not.toBeInTheDocument();
  });
});
