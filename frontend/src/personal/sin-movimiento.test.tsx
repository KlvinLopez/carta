import { act, cleanup, renderHook, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi, ESTADO_SIN_RED } from '../compartido/http';
import { idMesa, type OpSimulado, type SemillaMiembro } from '../mocks/servicioOpSimulado';
import type { MesasOp } from './servicio';
import { useSonidoSinMovimiento } from './sinMovimiento';
import { usePiso, type Piso } from './usePiso';
import { alertaFalsa, avanzar, montar, montarMesa, ocultar, screen } from './utilesPrueba';

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
});
afterEach(() => vi.useRealTimers());

const TRES: SemillaMiembro[] = [
  { alias: 'Ana', orden: 'enviada', consumo: 48000 },
  { alias: 'Luis', orden: 'enviada', consumo: 16000 },
  { alias: 'Sofía', orden: 'no_va_a_pedir' },
];

/** El reloj corre de 30 en 30 s, como la pantalla, con el latido del servidor para que la línea siga sana. */
async function pasar(op: OpSimulado, minutos: number) {
  for (let i = 0; i < minutos * 2; i++) {
    op.linea.latir(op.etagMesas());
    await avanzar(30_000);
  }
}

/** Sólo quedan con gente las mesas de la prueba: las 3 y 4 sembradas también cruzarían las zonas cortas. */
function soloCon(op: OpSimulado, ...numeros: number[]) {
  for (const m of op.mesas) if (!numeros.includes(m.numero)) Object.assign(m, { estado: 'libre', sesion_id: null, abierta_en: null, ultima_accion_en: null, comensales: 0 });
}

const mesaCon = (op: OpSimulado, numero: number, haceMin: number, semillas = TRES) => {
  op.abrirMesa(numero, semillas);
  op.ultimaAccion(numero, haceMin);
};

/** Zonas cortas y las cuatro con sonido: los minutos los manda el piso, no la app. */
const ZONAS_CORTAS = { amarillo_min: 2, rojo_min: 4, revisar_min: 6, cerrar_primero_min: 8, sonidos: { amarillo: true, rojo: true, revisar: true, cerrar_primero: true } };

const sinMoverse = () => screen.queryByRole('region', { name: 'Sin movimiento' });

describe('el sonido de una mesa sin movimiento', () => {
  // @ac AC-30.13
  it('de fábrica el amarillo y el rojo sólo cambian de color; a los 80 min suena una vez, y una sola', async () => {
    const { op, alerta } = await montar({
      preparar: (o) => {
        soloCon(o, 2);
        mesaCon(o, 2, 18);
      },
    });
    await pasar(op, 24); // 42 min: ya pasó el amarillo y el rojo
    expect(alerta.sonar).not.toHaveBeenCalled();
    expect(sinMoverse()).not.toBeInTheDocument();
    await pasar(op, 39); // 81 min
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
    expect(within(sinMoverse()!).getByText(/^Mesa 2: 8\d min sin moverse$/)).toBeInTheDocument();
    await pasar(op, 45); // 126 min: cerrar primero va sin sonido
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
  });

  // @ac AC-30.13
  it('cada zona encendida suena una vez, con los minutos que trae el piso', async () => {
    const { op, alerta } = await montar({
      preparar: (o) => {
        soloCon(o, 2);
        mesaCon(o, 2, 0);
        o.cambiarSinMovimiento(ZONAS_CORTAS);
      },
    });
    const veces: number[] = [];
    for (let i = 0; i < 5; i++) {
      await pasar(op, 2);
      veces.push(alerta.sonar.mock.calls.length);
    }
    expect(veces).toEqual([1, 2, 3, 4, 4]);
  });

  // @ac AC-30.13
  it('el verde y una zona apagada no suenan', async () => {
    const { op, alerta } = await montar({
      preparar: (o) => {
        soloCon(o, 2);
        mesaCon(o, 2, 0);
        o.cambiarSinMovimiento({ ...ZONAS_CORTAS, sonidos: { amarillo: false, rojo: true, revisar: false, cerrar_primero: false } });
      },
    });
    await pasar(op, 3);
    expect(alerta.sonar).not.toHaveBeenCalled();
    await pasar(op, 9);
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
  });

  // @ac AC-30.13
  it('varias mesas y zonas a la vez suenan una sola vez', async () => {
    const { op, alerta } = await montar({
      preparar: (o) => {
        mesaCon(o, 2, 79);
        mesaCon(o, 3, 79);
        mesaCon(o, 4, 119);
        o.cambiarSinMovimiento({ sonidos: { cerrar_primero: true } });
      },
    });
    await pasar(op, 2);
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
  });

  // @ac AC-30.13
  it('al abrir la app, lo que ya había pasado se ve y no suena', async () => {
    const { op, alerta } = await montar({
      preparar: (o) => {
        mesaCon(o, 2, 95);
        o.cambiarSinMovimiento({ sonidos: { amarillo: true, rojo: true, revisar: true, cerrar_primero: true } });
      },
    });
    await pasar(op, 3);
    expect(alerta.sonar).not.toHaveBeenCalled();
    expect(within(sinMoverse()!).getByText(/^Mesa 2: 9\d min sin moverse$/)).toBeInTheDocument();
  });

  // @ac AC-30.13
  it('«Todo bien» reinicia la cuenta: el aviso se quita y la zona vuelve a sonar', async () => {
    const { op, u, alerta } = await montar({
      preparar: (o) => {
        soloCon(o, 2);
        mesaCon(o, 2, 0);
        o.cambiarSinMovimiento({ revisar_min: 6, cerrar_primero_min: 60 });
      },
    });
    await pasar(op, 7);
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
    await u.click(screen.getByRole('button', { name: 'Todo bien en la mesa 2' }));
    await vi.waitFor(() => expect(sinMoverse()).not.toBeInTheDocument());
    await pasar(op, 5);
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
    await pasar(op, 2);
    expect(alerta.sonar).toHaveBeenCalledTimes(2);
  });

  // @ac AC-30.13
  it('una acción antes de llegar (la de otro aparato) mueve el momento en que suena', async () => {
    const { op, alerta } = await montar({
      preparar: (o) => {
        soloCon(o, 2);
        mesaCon(o, 2, 0);
        o.cambiarSinMovimiento({ revisar_min: 6 });
      },
    });
    await pasar(op, 4);
    await act(() => op.servicio.todoBien(idMesa(2), op.mesas[1]!.sesion_id!));
    await pasar(op, 4); // 8 min desde el principio, 4 desde la acción
    expect(alerta.sonar).not.toHaveBeenCalled();
    await pasar(op, 3);
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
  });

  // @ac AC-30.13
  it('lo que pasó con la app en segundo plano no suena al volver; lo siguiente sí', async () => {
    const { op, alerta } = await montar({
      preparar: (o) => {
        soloCon(o, 2);
        mesaCon(o, 2, 0);
        o.cambiarSinMovimiento({ revisar_min: 6, cerrar_primero_min: 20, sonidos: { revisar: true, cerrar_primero: true } });
      },
    });
    await pasar(op, 1);
    ocultar(true);
    await avanzar(10 * 60_000);
    expect(alerta.sonar).not.toHaveBeenCalled();
    ocultar(false);
    await pasar(op, 2);
    expect(alerta.sonar).not.toHaveBeenCalled();
    expect(sinMoverse()).toBeInTheDocument();
    await pasar(op, 9);
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
  });

  // @ac AC-30.13
  it('lo que pasó sin conexión no suena al recuperarla', async () => {
    let sinRed = false;
    const { op, alerta } = await montar({
      preparar: (o) => {
        soloCon(o, 2);
        mesaCon(o, 2, 0);
        o.cambiarSinMovimiento({ revisar_min: 6 });
        const real = o.servicio.mesas;
        o.servicio.mesas = (etag, signal) => (sinRed ? Promise.reject(new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x')) : real(etag, signal));
      },
    });
    await pasar(op, 1);
    sinRed = true;
    await act(async () => op.cambiarSinMovimiento({})); // un aviso: la lectura falla
    await screen.findByText(/Sin conexión/);
    await avanzar(30_000);
    for (let i = 0; i < 14; i++) await avanzar(30_000);
    expect(screen.getByText(/Sin conexión/)).toBeInTheDocument();
    sinRed = false;
    await avanzar(70_000);
    await vi.waitFor(() => expect(screen.queryByText(/Sin conexión/)).not.toBeInTheDocument());
    await pasar(op, 3);
    expect(alerta.sonar).not.toHaveBeenCalled();
    expect(sinMoverse()).toBeInTheDocument();
  });

  // @ac AC-30.13
  it.each([
    ['atrasado', 10],
    ['adelantado', -10],
  ])('con el reloj del teléfono %s manda la hora del servidor', async (_nombre, servidorAdelanta) => {
    const { op, alerta } = await montar({
      ahora: () => Date.now() + servidorAdelanta * 60_000,
      preparar: (o) => mesaCon(o, 2, 78),
    });
    await pasar(op, 1);
    expect(alerta.sonar).not.toHaveBeenCalled();
    expect(sinMoverse()).not.toBeInTheDocument();
    await pasar(op, 2);
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
    expect(within(sinMoverse()!).getByText(/^Mesa 2: 8[01] min sin moverse$/)).toBeInTheDocument();
  });

  // @ac AC-30.13
  // @ac AC-30.8
  it('con el servidor de antes (sin revisar ni sonidos) la pantalla queda como hoy y no inventa un sonido', async () => {
    const { op, alerta } = await montarMesa(2, (o) => mesaCon(o, 2, 119), { servidorDeAntes: true });
    await pasar(op, 3);
    expect(alerta.sonar).not.toHaveBeenCalled();
    expect(screen.queryByText(/sin moverse/)).not.toBeInTheDocument();
    expect(screen.getByText(/¿Todo bien con la mesa\?/)).toBeInTheDocument();
    // Ni escribe ni pide nada por el reloj.
    expect(op.llamadas.map((l) => l.metodo).filter((m) => m !== 'mesas' && m !== 'comandas' && m !== 'mesa')).toEqual([]);
  });

  // @ac AC-30.13
  it('una comanda o una llamada nueva siguen sonando como siempre, y el piso anota cuándo', async () => {
    const { op } = await montar();
    cleanup();
    const alerta = alertaFalsa();
    const { result } = renderHook(() => usePiso({ servicio: op.servicio, alerta, alNoAutorizado: () => {}, alFin: () => {} }));
    await vi.waitFor(() => expect(result.current.comandas).not.toBeNull());
    expect(result.current.ultimoSonido()).toBe(0);
    await act(async () => void op.crearLlamada(2));
    await vi.waitFor(() => expect(alerta.sonar).toHaveBeenCalledTimes(1));
    expect(Date.now() - result.current.ultimoSonido()).toBeLessThan(1000);
  });

  // @ac AC-30.13
  it.each([
    ['acaba de sonar una comanda', 0, 0],
    ['la comanda sonó hace un rato', 5000, 1],
  ])('si %s, la zona no toca encima', async (_nombre, haceMs, veces) => {
    const alerta = alertaFalsa();
    const inicio = Date.now();
    const mesas = {
      ajustes: { amarillo_min: 20, rojo_min: 40, recordatorio_min: 30, revisar_min: 80, sonidos: { amarillo: false, rojo: false, revisar: true, cerrar_primero: false } },
      mesas: [{ id: idMesa(2), estado: 'abierta', sesion_id: 's', abierta_en: null, ultima_accion_en: new Date(inicio - 80 * 60_000 + 20_000).toISOString() }],
    } as unknown as MesasOp;
    const piso = { mesas, aviso: null, desfaseMs: 0, ultimoSonido: () => Date.now() - haceMs } as unknown as Piso;
    const { rerender } = renderHook(({ ahora }) => useSonidoSinMovimiento(piso, alerta, ahora), { initialProps: { ahora: inicio } });
    await avanzar(30_000);
    rerender({ ahora: inicio + 30_000 });
    expect(alerta.sonar).toHaveBeenCalledTimes(veces);
  });
});

describe('el aviso a la vista (AC-30.14)', () => {
  // @ac AC-30.14
  it('en la lista va después de las llamadas, con «Todo bien», y al tocarlo abre la mesa', async () => {
    const { u } = await montar({
      preparar: (o) => {
        mesaCon(o, 2, 81);
        mesaCon(o, 3, 130);
        o.crearLlamada(4, false);
      },
    });
    const aviso = sinMoverse()!;
    // La que más lleva va arriba: una que llega después aparece abajo y no empuja los botones de las demás.
    expect(within(aviso).getAllByText(/sin moverse/).map((e) => e.textContent)).toEqual(['Mesa 3: 130 min sin moverse', 'Mesa 2: 81 min sin moverse']);
    expect(screen.getByRole('region', { name: 'Llamadas' }).compareDocumentPosition(aviso) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(aviso).queryByRole('button', { name: /Liberar/ })).not.toBeInTheDocument();
    await u.click(within(aviso).getByText('Mesa 2: 81 min sin moverse'));
    expect(await screen.findByRole('heading', { name: 'Mesa 2' })).toBeInTheDocument();
  });

  // @ac AC-30.14
  it('«Todo bien» de la lista manda la sesión que se ve y no abre la mesa', async () => {
    const { op, u } = await montar({ preparar: (o) => mesaCon(o, 2, 81) });
    const sesion = op.mesas[1]!.sesion_id;
    await u.click(screen.getByRole('button', { name: 'Todo bien en la mesa 2' }));
    await vi.waitFor(() => expect(sinMoverse()).not.toBeInTheDocument());
    expect(op.llamadas.find((l) => l.metodo === 'todoBien')?.argumentos).toEqual([idMesa(2), sesion]);
    expect(screen.getByRole('heading', { name: 'Mesas' })).toBeInTheDocument();
  });

  // @ac AC-30.14
  it('si «Todo bien» no sale, se dice', async () => {
    const { op, u } = await montar({ preparar: (o) => mesaCon(o, 2, 81) });
    op.fallarSiguiente('todoBien', new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x'));
    await u.click(screen.getByRole('button', { name: 'Todo bien en la mesa 2' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Sin conexión');
    expect(sinMoverse()).toBeInTheDocument();
  });

  // @ac AC-30.14
  // @ac AC-30.7
  it('en la mesa dice lo que falta por cobrar, ocupa el lugar del recordatorio y «Todo bien» lo quita', async () => {
    const { op, u } = await montarMesa(2, (o) => mesaCon(o, 2, 80));
    const aviso = () => screen.getByRole('region', { name: 'Sin movimiento' });
    expect(within(aviso()).getByText('Mesa 2: 80 min sin moverse')).toBeInTheDocument();
    expect(within(aviso()).getByText('Falta cobrar $640.00.')).toBeInTheDocument();
    expect(screen.queryByText(/¿Todo bien con la mesa\?/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Todo bien con la mesa' })).not.toBeInTheDocument();
    await u.click(within(aviso()).getByRole('button', { name: 'Todo bien' }));
    await vi.waitFor(() => expect(sinMoverse()).not.toBeInTheDocument());
    expect(op.llamadas.find((l) => l.metodo === 'todoBien')?.argumentos).toEqual([idMesa(2), op.mesas[1]!.sesion_id]);
  });

  type Fase = 'abierta' | 'cuenta_cerrada' | 'pagada' | 'en_la_mesa';
  const semillas = (fase: Fase, consumo: boolean): SemillaMiembro[] => {
    const dani = { alias: 'Dani', consumo: consumo ? 14500 : 0 };
    const beto = { alias: 'Beto' };
    if (fase === 'en_la_mesa') return [{ ...dani, cuenta: 'flotante' }, beto];
    return [{ ...dani, cuenta: fase === 'abierta' ? 'pidiendo' : fase }, { ...beto, cuenta: fase === 'abierta' ? 'pidiendo' : fase }];
  };

  // @ac AC-30.14
  // @ac AC-31.8
  it.each([
    ['abierta', true, ['Todo bien', 'Cerrar la cuenta']],
    ['abierta', false, ['Todo bien']],
    ['cuenta_cerrada', true, ['Todo bien', 'Validar el pago']],
    ['cuenta_cerrada', false, ['Todo bien']],
    ['pagada', true, ['Todo bien', 'Mesa limpia']],
    ['pagada', false, ['Todo bien']],
    ['en_la_mesa', true, ['Todo bien', 'Ir a la cuenta de Dani']],
    // Una cuenta en $0 no queda en la mesa (AC-31.13): sale sola.
    ['en_la_mesa', false, ['Todo bien']],
  ] as const)('mesa %s, con consumo %s: el aviso ofrece %j y nunca «Liberar»', async (fase, consumo, botones) => {
    await montarMesa(2, (o) => mesaCon(o, 2, 85, semillas(fase, consumo)), { rol: 'capitan' });
    const aviso = screen.getByRole('region', { name: 'Sin movimiento' });
    expect(within(aviso).getAllByRole('button').map((b) => b.textContent)).toEqual(botones);
  });

  // @ac AC-30.14
  // @ac AC-31.8
  it('con una cuenta que quedó en la mesa lo dice y lleva a ella', async () => {
    const { u } = await montarMesa(2, (o) => mesaCon(o, 2, 85, semillas('en_la_mesa', true)), { rol: 'capitan' });
    expect(within(screen.getByRole('region', { name: 'Sin movimiento' })).getByText('La cuenta de Dani quedó en la mesa.')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Ir a la cuenta de Dani' }));
    await vi.waitFor(() => expect(screen.getByRole('region', { name: 'Comensal Dani' })).toHaveFocus());
  });

  // @ac AC-30.14
  it('con la cuenta cerrada lleva a validar el pago, y con la mesa pagada a marcarla limpia', async () => {
    const { u } = await montarMesa(2, (o) => mesaCon(o, 2, 85, semillas('cuenta_cerrada', true)));
    await u.click(within(screen.getByRole('region', { name: 'Sin movimiento' })).getByRole('button', { name: 'Validar el pago' }));
    expect(await screen.findByRole('dialog', { name: 'Validar el pago de Dani' })).toHaveTextContent('$145.00');
    cleanup();
    const segunda = await montarMesa(2, (o) => mesaCon(o, 2, 85, semillas('pagada', true)));
    await segunda.u.click(within(screen.getByRole('region', { name: 'Sin movimiento' })).getByRole('button', { name: 'Mesa limpia' }));
    expect(await screen.findByRole('dialog', { name: 'Mesa 2 limpia' })).toBeInTheDocument();
  });

  // @ac AC-30.14
  // @ac AC-31.10
  it('sin el permiso no ofrece cerrar, validar ni marcar limpia', async () => {
    for (const fase of ['abierta', 'cuenta_cerrada', 'pagada'] as const) {
      await montarMesa(2, (o) => mesaCon(o, 2, 85, semillas(fase, true)), { permisos: [] });
      const botones = within(screen.getByRole('region', { name: 'Sin movimiento' })).getAllByRole('button');
      expect(botones.map((b) => b.textContent)).toEqual(['Todo bien']);
      cleanup();
    }
  });
});

describe('«Cerrar la cuenta» pregunta antes (AC-30.16)', () => {
  const abrirHoja = async (preparar: (o: OpSimulado) => void = (o) => mesaCon(o, 2, 85)) => {
    const r = await montarMesa(2, preparar, { rol: 'capitan' });
    await r.u.click(screen.getByRole('button', { name: 'Cerrar la cuenta' }));
    const hoja = await screen.findByRole('dialog', { name: '¿Seguro? La mesa 2 ya no podrá pedir más' });
    return { ...r, hoja };
  };

  // @ac AC-30.16
  it('no cierra nada hasta confirmar, y «Ahora no» deja todo igual', async () => {
    const { op, u, hoja } = await abrirHoja();
    expect(hoja).toHaveTextContent('Se cierra la cuenta de cada comensal.');
    expect(hoja).not.toHaveTextContent('se descartan');
    await u.click(within(hoja).getByRole('button', { name: 'Ahora no' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(op.cuantas('cerrarCuentasMesa')).toBe(0);
    expect(screen.getByRole('button', { name: 'Cerrar la cuenta' })).toBeInTheDocument();
  });

  // @ac AC-30.16
  it('al confirmar cierra con la sesión que se vio', async () => {
    const { op, u, hoja } = await abrirHoja();
    const sesion = op.mesas[1]!.sesion_id;
    await u.click(within(hoja).getByRole('button', { name: 'Sí, cerrar' }));
    await vi.waitFor(() => expect(op.cuantas('cerrarCuentasMesa')).toBe(1));
    expect(op.llamadas.find((l) => l.metodo === 'cerrarCuentasMesa')?.argumentos).toEqual([idMesa(2), sesion]);
    await vi.waitFor(() => expect(screen.getByRole('region', { name: 'Comensal Ana' })).toHaveTextContent('cuenta cerrada'));
  });

  // @ac AC-30.16
  it('dice que se descarta lo que alguien no ha confirmado', async () => {
    const { hoja } = await abrirHoja((o) => mesaCon(o, 2, 85, [{ alias: 'Ana', consumo: 14500 }]));
    expect(hoja).toHaveTextContent('Hay platillos sin confirmar: se descartan.');
  });

  // @ac AC-30.16
  it('si la mesa cambió de grupo con la hoja abierta, la hoja se cierra y no cierra la del grupo nuevo', async () => {
    const { op, hoja } = await abrirHoja();
    op.mesas[1]!.sesion_id = '00000000-0000-4000-8000-0f9999999999';
    await act(async () => op.cambiarSinMovimiento({})); // un aviso: la pantalla relee
    await vi.waitFor(() => expect(hoja).not.toBeInTheDocument());
    expect(screen.getByText('Esta mesa cambió mientras la veías. Ya la actualizamos.')).toBeInTheDocument();
    expect(op.cuantas('cerrarCuentasMesa')).toBe(0);
  });

  // @ac AC-30.16
  it('sin aviso del cambio de grupo, manda la sesión que se vio y el servidor la niega', async () => {
    const { op, u, hoja } = await abrirHoja();
    const vista = op.mesas[1]!.sesion_id;
    op.silenciarAvisos();
    op.mesas[1]!.sesion_id = '00000000-0000-4000-8000-0f9999999999';
    await u.click(within(hoja).getByRole('button', { name: 'Sí, cerrar' }));
    await vi.waitFor(() => expect(op.cuantas('cerrarCuentasMesa')).toBe(1));
    expect(op.llamadas.find((l) => l.metodo === 'cerrarCuentasMesa')?.argumentos).toEqual([idMesa(2), vista]);
    expect(op.miembros[idMesa(2)]!.map((m) => m.cuenta.estado)).toEqual(['pidiendo', 'pidiendo', 'pidiendo']);
  });

  // @ac AC-30.16
  // @ac AC-31.8
  it('desde «Cerrar todas las cuentas» es la misma hoja; con una cuenta en la mesa no ofrece confirmar', async () => {
    const { op, u } = await montarMesa(2, (o) => o.abrirMesa(2, [{ alias: 'Dani', consumo: 14500, cuenta: 'flotante' }, { alias: 'Ana' }]), { rol: 'capitan' });
    await u.click(screen.getByRole('button', { name: 'Cerrar todas las cuentas' }));
    const hoja = await screen.findByRole('dialog', { name: 'La mesa 2 no se puede cerrar todavía' });
    expect(hoja).toHaveTextContent('La cuenta de Dani quedó en la mesa: primero hay que liberarla con cargos o pasarla.');
    expect(within(hoja).queryByRole('button', { name: 'Sí, cerrar' })).not.toBeInTheDocument();
    await u.click(within(hoja).getByRole('button', { name: 'Ir a la cuenta de Dani' }));
    await vi.waitFor(() => expect(screen.getByRole('region', { name: 'Comensal Dani' })).toHaveFocus());
    expect(op.cuantas('cerrarCuentasMesa')).toBe(0);
  });
});
