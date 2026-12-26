/**
 * Cada comanda y cada llamada suena y se resalta **una vez por pantalla abierta** (T-4.95, AC-13.2), en la app del personal
 * y en el panel del dueño, que usan el mismo `usePiso`. Una lectura que cae en un worker atrasado puede no traer algo que
 * ya se veía: cuando vuelve, no es nuevo. Y cada prueba de que algo no suena comprueba también que otra cosa sí sonó.
 */
import { act, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { crearCliente, ErrorApi, ESTADO_SIN_RED } from '../../compartido/http';
import { crearServidorDeLineas, type OpcionesLineas } from '../../mocks/lineaSimulada';
import { crearServicioOpSimulado, type OpSimulado } from '../../mocks/servicioOpSimulado';
import { crearFetchPedidos } from '../../mocks/servicioPedidosSimulado';
import type { ComandasOp, MesasOp, ServicioPiso } from '../../personal/servicio';
import { usePiso } from '../../personal/usePiso';
import { alertaFalsa, avanzar, entrarConPin, montar as montarApp, ocultar } from '../../personal/utilesPrueba';
import { VistaPedidos } from './PantallaPedidos';
import { crearServicioPedidos } from './servicio';

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  ocultar(false);
});
afterEach(() => {
  window.localStorage.clear();
  vi.useRealTimers();
});

const RID = '00000000-0000-4000-8000-0000000000a1';
type Sembrar = { comandas?: number[]; llamadas?: number[] };
type Preparar = (op: OpSimulado) => void;

function vistaDelPanel(op: OpSimulado, alerta: ReturnType<typeof alertaFalsa>, clave = 'a') {
  const api = crearCliente({ token: () => 'token-de-guion', fetch: crearFetchPedidos(op, { rid: RID }).buscar });
  const servicio = crearServicioPedidos(api, RID, { crearFuente: (ruta) => op.linea.abrir(ruta) });
  return (
    <MemoryRouter initialEntries={['/admin/pedidos']}>
      <Routes>
        <Route path="/admin/pedidos/*" element={<VistaPedidos key={clave} servicio={servicio} nombre="La Ceiba" alerta={alerta} />} />
      </Routes>
    </MemoryRouter>
  );
}

async function montarPanel(sembrar: Sembrar = {}, preparar: Preparar = () => {}, linea: OpcionesLineas = {}) {
  const op = crearServicioOpSimulado({ rol: 'capitan', linea: { modo: 'normal', ...linea }, sembrar });
  preparar(op);
  const alerta = alertaFalsa();
  const u = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  render(vistaDelPanel(op, alerta));
  await screen.findByRole('heading', { name: 'Mesas' });
  return { op, alerta, u };
}

const PANTALLAS = [
  ['la app del personal', (sembrar?: Sembrar, preparar?: Preparar, linea?: OpcionesLineas) => montarApp({ sembrar, preparar, linea })],
  ['el panel del dueño', montarPanel],
] as const;

const seVe = () => screen.queryAllByText(/^Comanda lista/).length;
const tarjeta = (n: number) => screen.getByRole('button', { name: new RegExp(`^Mesa ${n},`) });
const resaltada = (n: number) => tarjeta(n).closest('[data-resaltada="true"]') !== null;

/**
 * Lo que contesta un worker que no se entera de nada desde este momento, o que todavía no sabe de `sin`. `desaparece` lo
 * pone a contestar la lectura de volver la red; `vuelve` deja que conteste el que va al día.
 */
async function atrasado(op: OpSimulado, sin?: string) {
  const { mesas, comandas } = op.servicio;
  const m = await mesas(null);
  const c = await comandas(null);
  if (m.sinCambios || c.sinCambios) throw new Error('sin copia');
  if (sin) {
    c.datos.comandas = c.datos.comandas.filter((x) => x.id !== sin);
    m.etag = c.version = '"m:de-antes"';
    c.etag = '"c:de-antes"';
  }
  const contesta = () => Object.assign(op.servicio, { mesas: () => Promise.resolve(structuredClone(m)), comandas: () => Promise.resolve(structuredClone(c)) });
  const seFue = () => Object.assign(op.servicio, { mesas, comandas });
  return {
    contesta,
    seFue,
    async desaparece() {
      contesta();
      act(() => void window.dispatchEvent(new Event('online')));
      await avanzar(50);
    },
    async vuelve() {
      seFue();
      await avanzar(500); // la repetición, sin latido ni otro aviso
    },
  };
}

describe.each(PANTALLAS)('%s', (_nombre, montar) => {
  // @ac AC-13.2
  it('una comanda que falta en una lectura y vuelve en la siguiente no suena ni se resalta otra vez', async () => {
    const { op, alerta } = await montar();
    await avanzar(1000);
    const worker = await atrasado(op);
    op.crearComanda(2);
    await avanzar(50);
    expect([seVe(), alerta.sonar.mock.calls.length, resaltada(2)]).toEqual([1, 1, true]);
    await avanzar(11_000);
    expect(resaltada(2)).toBe(false);
    await worker.desaparece();
    expect(seVe()).toBe(0); // el control: sí dejó de verse
    await worker.vuelve();
    expect([seVe(), alerta.sonar.mock.calls.length, resaltada(2)]).toEqual([1, 1, false]);
    op.crearComanda(3); // y no es que se haya quedado muda
    await avanzar(50);
    expect([seVe(), alerta.sonar.mock.calls.length, resaltada(3), resaltada(2)]).toEqual([2, 2, true, false]);
  });

  // @ac AC-13.2
  it('una llamada que falta en una lectura y vuelve en la siguiente, tampoco', async () => {
    const { op, alerta } = await montar();
    await avanzar(1000);
    const worker = await atrasado(op);
    op.crearLlamada(2);
    await avanzar(50);
    expect(screen.getByText('Mesa 2 llama').closest('[data-resaltada="true"]')).not.toBeNull();
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
    await avanzar(11_000);
    await worker.desaparece();
    expect(screen.queryByText('Mesa 2 llama')).not.toBeInTheDocument();
    await worker.vuelve();
    expect(screen.getByText('Mesa 2 llama').closest('[data-resaltada="true"]')).toBeNull();
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
    op.crearLlamada(3);
    await avanzar(50);
    expect(alerta.sonar).toHaveBeenCalledTimes(2);
  });

  // @ac AC-13.2
  it('ni la que ya se atendió y un worker atrasado enseña otra vez como nueva', async () => {
    const { op, alerta } = await montar();
    const { id } = op.crearComanda(2);
    await avanzar(1000);
    const worker = await atrasado(op);
    await op.servicio.atenderComanda(id);
    op.linea.avisar();
    await avanzar(50);
    expect([seVe(), alerta.sonar.mock.calls.length]).toEqual([0, 1]);
    await worker.desaparece();
    expect(seVe()).toBe(1); // el control: volvió a decir que estaba sin atender
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
    await worker.vuelve();
    op.crearComanda(3);
    await avanzar(50);
    expect(alerta.sonar).toHaveBeenCalledTimes(2);
  });

  // @ac AC-13.2
  it('ni la que ya estaba atendida al entrar', async () => {
    const { op, alerta } = await montar({ comandas: [2] }, (o) => void (o.comandas[0]!.estado = 'atendida'));
    await avanzar(1000);
    expect(seVe()).toBe(0);
    op.comandas[0]!.estado = 'abierta'; // lo que diría un worker que no se enteró de que la atendieron
    const worker = await atrasado(op);
    op.comandas[0]!.estado = 'atendida';
    await worker.desaparece();
    expect([seVe(), alerta.sonar.mock.calls.length]).toEqual([1, 0]);
    await worker.vuelve();
    op.crearComanda(2);
    await avanzar(50);
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
  });

  // @ac AC-13.2
  it('la que llega cuando otra persona ya la atendió no suena, como hoy', async () => {
    const { op, alerta } = await montar();
    await avanzar(1000);
    op.crearComanda(2, undefined, 0, false, { estado: 'atendida' });
    op.crearComanda(3); // y el aviso de ésta trae las dos
    await avanzar(50);
    expect([alerta.sonar.mock.calls.length, resaltada(2), resaltada(3)]).toEqual([1, false, true]);
    op.crearComanda(4, undefined, 0, false, { estado: 'atendida' });
    op.linea.avisar();
    await avanzar(50);
    expect([alerta.sonar.mock.calls.length, resaltada(4)]).toEqual([1, false]);
  });

  // @ac AC-13.2
  it('otra comanda de la misma mesa y otra llamada de la misma mesa sí suenan', async () => {
    const { op, alerta } = await montar();
    op.crearComanda(2);
    await avanzar(11_000);
    expect([alerta.sonar.mock.calls.length, resaltada(2)]).toEqual([1, false]);
    op.crearComanda(2);
    await avanzar(50);
    expect([alerta.sonar.mock.calls.length, resaltada(2)]).toEqual([2, true]);
    const primera = op.crearLlamada(2);
    await avanzar(50);
    expect(alerta.sonar).toHaveBeenCalledTimes(3);
    await op.servicio.atenderLlamada(primera.id);
    await avanzar(1000);
    op.crearLlamada(2);
    await avanzar(50);
    expect(alerta.sonar).toHaveBeenCalledTimes(4);
  });

  // @ac AC-13.2
  it('la que llegó mientras no había red suena al volver, una vez', async () => {
    const { op, alerta } = await montar();
    await avanzar(1000);
    const { mesas } = op.servicio;
    op.servicio.mesas = () => Promise.reject(new ErrorApi(ESTADO_SIN_RED, 'SIN_RED', 'x'));
    op.crearComanda(2);
    await avanzar(10_000);
    expect([seVe(), alerta.sonar.mock.calls.length]).toEqual([0, 0]);
    op.servicio.mesas = mesas;
    act(() => void window.dispatchEvent(new Event('online')));
    await avanzar(50);
    expect([seVe(), alerta.sonar.mock.calls.length, resaltada(2)]).toEqual([1, 1, true]);
    await avanzar(60_000);
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
  });

  // @ac AC-13.2
  // @ac AC-40.5
  it('las que llegan con el servidor caído suenan en 25 s o menos desde que se compone, una vez', async () => {
    const { op, alerta } = await montar(undefined, undefined, { latidoConVersion: true });
    await avanzar(1000);
    const { mesas } = op.servicio;
    op.servicio.mesas = () => Promise.reject(new ErrorApi(503, 'SERVICIO_OCUPADO', 'x'));
    for (let i = 0; i < 6; i++) {
      op.crearComanda(2);
      await avanzar(4000);
    }
    expect([seVe(), alerta.sonar.mock.calls.length]).toEqual([0, 0]);
    op.servicio.mesas = mesas;
    await avanzar(25_000);
    expect([seVe(), alerta.sonar.mock.calls.length]).toEqual([1, 1]); // las seis son de la misma mesa
    await avanzar(60_000);
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
  });

  // @ac AC-13.2
  it('con treinta comandas sin atender, la siguiente suena en cuanto la avisa la línea', async () => {
    const { op, alerta } = await montar({ comandas: Array.from({ length: 30 }, (_, i) => 2 + (i % 3)) });
    await avanzar(1000);
    expect([seVe(), alerta.sonar.mock.calls.length]).toEqual([3, 0]);
    op.crearComanda(2);
    await avanzar(50);
    expect([alerta.sonar.mock.calls.length, resaltada(2), resaltada(3)]).toEqual([1, true, false]);
  });

  // @ac AC-13.2
  it('lo que ya estaba al abrir la pantalla no suena, tampoco si desaparece y vuelve', async () => {
    const { op, alerta } = await montar({ comandas: [3], llamadas: [2] });
    await avanzar(1000);
    expect([seVe(), alerta.sonar.mock.calls.length, resaltada(3)]).toEqual([1, 0, false]);
    const worker = await atrasado(op, op.comandas[0]!.id);
    await worker.desaparece();
    expect(seVe()).toBe(0);
    await worker.vuelve();
    expect([seVe(), alerta.sonar.mock.calls.length, resaltada(3)]).toEqual([1, 0, false]);
    op.crearComanda(4);
    await avanzar(50);
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
  });

  // @ac AC-13.2
  // @ac AC-30.13
  it('una mesa sin movimiento sigue sonando a su hora, y aparte de las comandas', async () => {
    const { op, alerta } = await montar(undefined, (o) => {
      o.abrirMesa(2, [{ alias: 'Ana', consumo: 48000 }]);
      o.ultimaAccion(2, 79);
    });
    const pasarUnMinuto = async () => {
      for (let i = 0; i < 2; i++) {
        op.linea.latir(op.etagMesas());
        await avanzar(30_000);
      }
    };
    op.crearComanda(3);
    await avanzar(50);
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
    await pasarUnMinuto();
    await pasarUnMinuto();
    expect(alerta.sonar).toHaveBeenCalledTimes(2);
    await pasarUnMinuto();
    expect(alerta.sonar).toHaveBeenCalledTimes(2);
  });
});

describe.each(PANTALLAS)('%s: el aviso de fallo', (_nombre, montar) => {
  // @ac AC-40.5
  it('tras una acción que no salió, si la relectura falla el aviso se va solo en segundos', async () => {
    const { op, u } = await montar({ llamadas: [2] });
    await avanzar(1000);
    op.fallarSiguiente('atenderLlamada', new ErrorApi(409, 'LLAMADA_YA_ATENDIDA', 'x'));
    op.fallarSiguiente('mesas', new ErrorApi(503, 'SERVICIO_OCUPADO', 'x'));
    await u.click(screen.getByRole('button', { name: 'Atender la llamada de la mesa 2' }));
    await avanzar(50);
    expect(screen.getByText('El servidor no responde. Reintentando…')).toBeInTheDocument();
    await avanzar(3500);
    expect(screen.queryByText('El servidor no responde. Reintentando…')).not.toBeInTheDocument();
  });
});

describe('cuándo se olvida lo que ya sonó', () => {
  // @ac AC-13.2
  it('al cambiar de persona: la que la anterior ya tenía al entrar suena, si le llega a la siguiente con su pantalla abierta', async () => {
    const { op, alerta, u } = await montarApp({ sembrar: { comandas: [2] } });
    await avanzar(1000);
    expect([seVe(), alerta.sonar.mock.calls.length]).toEqual([1, 0]);
    const worker = await atrasado(op, op.comandas[0]!.id);
    worker.contesta();
    await u.click(screen.getByRole('button', { name: 'Cambiar de persona' }));
    await entrarConPin(u, 'Valeria Ruiz');
    await screen.findByRole('heading', { name: 'Mesas' });
    await avanzar(50);
    expect([seVe(), alerta.sonar.mock.calls.length]).toEqual([0, 0]);
    await worker.vuelve();
    expect([seVe(), alerta.sonar.mock.calls.length, resaltada(2)]).toEqual([1, 1, true]);
  });

  // @ac AC-13.2
  it('al cambiar de persona: lo que ya está cuando entra la siguiente no suena, como hoy', async () => {
    const { op, alerta, u } = await montarApp();
    op.crearComanda(2);
    await avanzar(1000);
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
    await u.click(screen.getByRole('button', { name: 'Cambiar de persona' }));
    await entrarConPin(u, 'Valeria Ruiz');
    await screen.findByRole('heading', { name: 'Mesas' });
    await avanzar(1000);
    expect([seVe(), alerta.sonar.mock.calls.length]).toEqual([1, 1]);
    op.crearComanda(3);
    await avanzar(50);
    expect(alerta.sonar).toHaveBeenCalledTimes(2);
  });

  // @ac AC-13.2
  it('al cambiar de restaurante: el panel empieza de cero con el siguiente', async () => {
    const alerta = alertaFalsa();
    const uno = crearServicioOpSimulado({ linea: { modo: 'normal' } });
    const otro = crearServicioOpSimulado({ linea: { modo: 'normal' }, sembrar: { llamadas: [3] } });
    const vista = render(vistaDelPanel(uno, alerta, 'uno'));
    await screen.findByRole('heading', { name: 'Mesas' });
    const { id } = uno.crearComanda(2);
    await avanzar(50);
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
    vista.rerender(vistaDelPanel(otro, alerta, 'otro'));
    await screen.findByText('Mesa 3 llama');
    await avanzar(1000);
    expect(alerta.sonar).toHaveBeenCalledTimes(1);
    const suya = otro.crearComanda(2);
    await avanzar(50);
    // En el simulado las dos llevan el mismo id: si quedara algo del anterior, ésta se callaría.
    expect([suya.id, seVe(), alerta.sonar.mock.calls.length]).toEqual([id, 1, 2]);
  });
});

describe('el tope de lo que se recuerda', () => {
  /** `usePiso` contra un piso que sólo tiene las comandas que diga la prueba. */
  async function conElHook() {
    let version = 1;
    let abiertas: number[] = [];
    const etag = () => `"v${version}"`;
    const lineas = crearServidorDeLineas(etag);
    const servicio = {
      mesas: () => Promise.resolve({ sinCambios: false, datos: { yo: { permisos: [] }, mesas: [] } as unknown as MesasOp, etag: etag(), fecha: null }),
      comandas: () =>
        Promise.resolve({ sinCambios: false, datos: { llamadas: [], comandas: abiertas.map((n) => ({ id: `c${n}`, mesa_id: 'm', estado: 'abierta' })) } as unknown as ComandasOp, etag: etag(), fecha: null, version: etag() }),
      abrirLinea: () => lineas.abrir('/api/v1/op/eventos'),
    } as Partial<ServicioPiso> as ServicioPiso;
    const alerta = alertaFalsa();
    const h = renderHook(() => usePiso({ servicio, alerta, alNoAutorizado: () => {}, alFin: () => {} }));
    await avanzar(50);
    /** Las que hay ahora: el aviso sale y la pantalla lee. Devuelve cuántas veces ha sonado. */
    const hay = async (...numeros: number[]) => {
      abiertas = numeros;
      version += 1;
      act(() => lineas.avisar());
      await avanzar(50);
      expect(h.result.current.comandas?.comandas).toHaveLength(numeros.length);
      return alerta.sonar.mock.calls.length;
    };
    return { hay };
  }
  const serie = (desde: number, cuantas: number) => Array.from({ length: cuantas }, (_, i) => desde + i);

  // @ac AC-13.2
  it('pasado el tope se olvida la que hace más que no se ve, y sólo ésa', async () => {
    const { hay } = await conElHook();
    expect(await hay(1)).toBe(1);
    expect(await hay(2)).toBe(2);
    expect(await hay(1)).toBe(2); // la 1 se vuelve a ver: la que lleva más sin verse es la 2
    // La cifra va escrita: con la constante, la prueba pasaría con cualquier tope.
    expect(await hay(...serie(100, 498))).toBe(3);
    expect(await hay(1, 2)).toBe(3); // las 500 caben
    expect(await hay(1)).toBe(3);
    expect(await hay(...serie(10_000, 499))).toBe(4);
    expect(await hay(1)).toBe(4);
    expect(await hay(2)).toBe(5); // de la 2 ya no se acuerda
  });

  // @ac AC-13.2
  it('lo que está en pantalla no se olvida nunca, aunque sea más que el tope', async () => {
    const { hay } = await conElHook();
    const muchas = serie(1, 550);
    expect(await hay(...muchas)).toBe(1);
    expect(await hay(...muchas)).toBe(1);
    expect(await hay(...muchas, 9_999)).toBe(2);
  });
});
