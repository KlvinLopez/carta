import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { validador } from '../../admin/gestion/utilesContrato';
import api from '../../mocks/openapi.json';
import { CODIGO_SEMILLA, crearServicioEntradaSimulado, errorSimulado, type OpcionesEntradaSimulado } from '../../mocks/servicioEntradaSimulado';
import { PUERTA_VERSION_MS } from '../../mocks/workerAtrasado';
import type { FaseMesa } from '../canal/fase';
import { crearServicioEntrada, RUTA_EVENTOS_COMENSAL } from './servicio';
import { PantallaEntrada } from './PantallaEntrada';
import { llamadasA } from './utilesPrueba';

const avanzar = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

function ocultar(oculto: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => oculto });
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

async function montar(opciones: OpcionesEntradaSimulado = {}) {
  const sim = crearServicioEntradaSimulado(opciones);
  const vista = render(<PantallaEntrada codigo={CODIGO_SEMILLA} servicio={sim.servicio} />);
  await screen.findByRole('heading', { name: 'Estás en la mesa 7' });
  return { sim, vista };
}

const lecturas = (sim: ReturnType<typeof crearServicioEntradaSimulado>) => llamadasA(sim, 'estado').length;

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => {
  ocultar(false);
  vi.useRealTimers();
});

describe('la mesa por el canal de avisos', () => {
  // @ac AC-02.3
  it('quien se sienta aparece en ≤ 3 s por el aviso, sin sondeo mientras la línea vive', async () => {
    const { sim } = await montar({ linea: { modo: 'normal' } });
    await waitFor(() => expect(screen.getByText('Comensal 1')).toBeInTheDocument());
    const n = lecturas(sim);
    await avanzar(50_000);
    expect(lecturas(sim)).toBe(n);
    sim.sentarOtro();
    await avanzar(10);
    await waitFor(() => expect(screen.getByText('2 personas en la mesa')).toBeInTheDocument());
    expect(lecturas(sim)).toBe(n + 1);
    expect(llamadasA(sim, 'estado').at(-1)!.argumentos[0]).toMatch(/^"/); // con If-None-Match
  });

  // @ac AC-40.2
  it('si la lectura no trae la versión anunciada (cayó en otro worker), repite una vez y no más', async () => {
    const { sim } = await montar({ linea: { modo: 'normal' } });
    const { estado } = sim.servicio;
    const esperadas: (string | null | undefined)[] = [];
    sim.servicio.estado = (etag, signal, esperada) => {
      esperadas.push(esperada);
      return estado(etag, signal, esperada);
    };
    await waitFor(() => expect(screen.getByText('Comensal 1')).toBeInTheDocument());
    const n = lecturas(sim);
    sim.lineas.avisar('"version-de-otro-worker"'); // la lectura contesta con la versión que el worker conoce
    await avanzar(10);
    await waitFor(() => expect(lecturas(sim)).toBe(n + 1));
    await avanzar(500); // 300 ms y hasta 150 más, al azar
    expect(lecturas(sim)).toBe(n + 2);
    await avanzar(10_000);
    expect(lecturas(sim)).toBe(n + 2);
    // Y las dos dijeron qué versión esperan (T-4.87): la del worker atrasado sale de la base.
    expect(esperadas.slice(-2)).toEqual(['"version-de-otro-worker"', '"version-de-otro-worker"']);
  });

  // @ac AC-02.3
  // @ac AC-40.2
  it.each([
    ['hace rato', 1000, 50],
    ['hace un instante', 0, 500],
  ])('quien se sienta se ve aunque conteste el otro worker, atrasado, con una copia que leyó %s', async (_nombre, edadMs, enMs) => {
    const { sim } = await montar({ linea: { modo: 'normal' } });
    await waitFor(() => expect(screen.getByText('Comensal 1')).toBeInTheDocument());
    const { estado } = sim.servicio;
    const leer = async () => ({ empezo: Date.now(), r: await estado(null, new AbortController().signal) });
    let copia = await leer();
    // Lo que hace el servidor (`sesion.Vuelo`): su copia, salvo que le digan otra versión y ya no sea de ahora mismo.
    sim.servicio.estado = async (_etag, _signal, esperada) => {
      const esEsa = !copia.r.sinCambios && copia.r.etag === esperada;
      if (esperada && !esEsa && Date.now() - copia.empezo >= PUERTA_VERSION_MS) copia = await leer();
      return copia.r;
    };
    await avanzar(edadMs);
    sim.sentarOtro();
    await avanzar(enMs);
    expect(screen.getByText('2 personas en la mesa')).toBeInTheDocument();
  });

  // @ac AC-40.5
  it('con la ruta de eventos en 403 la mesa funciona: modo degradado de 3 s y sin tormenta en 5 min', async () => {
    const { sim } = await montar({ linea: { modo: 'prohibida' } });
    await avanzar(10_000);
    sim.sentarOtro();
    await avanzar(3100);
    await waitFor(() => expect(screen.getByText('2 personas en la mesa')).toBeInTheDocument());
    expect(screen.queryByRole('alert')).toBeNull();
    await avanzar(5 * 60_000);
    expect(sim.lineas.fuentes.length).toBeLessThanOrEqual(3 + 6);
    expect(lecturas(sim)).toBeLessThanOrEqual(5 * 20 + 3 + 6);
  });

  // @ac AC-40.5
  it('con la ruta de eventos en 404 (una versión sin la ruta) la mesa funciona igual y vuelve a la línea al aparecer', async () => {
    const { sim } = await montar();
    await avanzar(10_000);
    sim.sentarOtro();
    await avanzar(3100);
    await waitFor(() => expect(screen.getByText('2 personas en la mesa')).toBeInTheDocument());
    sim.lineas.cambiarModo('normal'); // se despliega la versión con la ruta
    await avanzar(60_000);
    const n = lecturas(sim);
    await avanzar(30_000);
    expect(lecturas(sim)).toBe(n); // ya va por la línea
    expect(sim.lineas.abiertas()).toHaveLength(1);
  });

  // @ac AC-40.4
  it('la mesa se cierra: fin, la lectura da 410 y se ve «La mesa se cerró» sin volver a abrir la línea', async () => {
    const { sim } = await montar({ linea: { modo: 'normal' } });
    await waitFor(() => expect(screen.getByText('Comensal 1')).toBeInTheDocument());
    sim.cerrar();
    expect(await screen.findByRole('heading', { name: 'La mesa se cerró' })).toBeInTheDocument();
    const n = lecturas(sim);
    const lineas = sim.lineas.fuentes.length;
    await avanzar(5 * 60_000);
    expect(lecturas(sim)).toBe(n);
    expect(sim.lineas.fuentes).toHaveLength(lineas);
  });

  // @ac AC-40.7
  it('una lectura fallida con la línea viva se reintenta y el aviso de fallo se quita solo', async () => {
    const { sim } = await montar({ linea: { modo: 'normal', latidoConVersion: true } });
    await waitFor(() => expect(sim.lineas.abiertas()).toHaveLength(1));
    sim.fallarUnaVez('estado', errorSimulado(503, 'SERVICIO_NO_DISPONIBLE'));
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(await screen.findByRole('status')).toBeInTheDocument();
    sim.lineas.latir();
    await avanzar(3100);
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
  });

  // @ac AC-40.4
  it('retirado al abrir la línea: un solo fin, «Ya no estás en la mesa», sin reentrada ni otra línea', async () => {
    const { sim } = await montar({ linea: { modo: 'fin_al_abrir', motivoAlAbrir: 'retirado' } });
    expect(await screen.findByRole('heading', { name: 'Ya no estás en la mesa' })).toBeInTheDocument();
    await avanzar(5 * 60_000);
    expect(llamadasA(sim, 'entrar')).toHaveLength(1);
    expect(sim.lineas.fuentes).toHaveLength(1);
    expect(lecturas(sim)).toBe(0);
  });

  // @ac AC-40.4
  it('una línea cerrada con el token vencido: la lectura da 401 y hay una sola reentrada, con su línea nueva', async () => {
    const { sim } = await montar({ linea: { modo: 'normal' } });
    await waitFor(() => expect(screen.getByText('Comensal 1')).toBeInTheDocument());
    sim.expirarToken();
    sim.lineas.cortar('rechazar');
    await avanzar(100);
    await waitFor(() => expect(llamadasA(sim, 'entrar')).toHaveLength(2));
    await avanzar(1000);
    expect(sim.lineas.abiertas()).toHaveLength(1);
    expect(llamadasA(sim, 'entrar')).toHaveLength(2);
  });

  // @ac AC-40.6
  it('con la página oculta no hay línea ni lecturas; al volver, una lectura inmediata', async () => {
    const { sim } = await montar({ linea: { modo: 'normal' } });
    await waitFor(() => expect(sim.lineas.abiertas()).toHaveLength(1));
    ocultar(true);
    expect(sim.lineas.abiertas()).toHaveLength(0);
    const n = lecturas(sim);
    sim.sentarOtro();
    await avanzar(10 * 60_000);
    expect(lecturas(sim)).toBe(n);
    ocultar(false);
    expect(lecturas(sim)).toBe(n + 1);
    await waitFor(() => expect(screen.getByText('2 personas en la mesa')).toBeInTheDocument());
    await waitFor(() => expect(sim.lineas.abiertas()).toHaveLength(1));
  });

  it('desmontar cierra la línea y no deja lecturas', async () => {
    const { sim, vista } = await montar({ linea: { modo: 'normal' } });
    await waitFor(() => expect(sim.lineas.abiertas()).toHaveLength(1));
    vista.unmount();
    expect(sim.lineas.abiertas()).toHaveLength(0);
    const n = lecturas(sim);
    await avanzar(5 * 60_000);
    expect(lecturas(sim)).toBe(n);
  });
});

describe('ronda de revisión: la fase real de la pantalla en el modo degradado', () => {
  /** Con la línea en 403 (degradada) y la mesa en `fase`, cuántas lecturas hay en `ms`. */
  async function lecturasEnFase(fase: FaseMesa | 'otra_ronda_con_comanda_atendida', ms: number) {
    const { sim } = await montar({ linea: { modo: 'prohibida' } });
    await avanzar(10_000);
    sim.fijarFase(fase);
    await avanzar(3100); // la siguiente lectura de 3 s trae la fase nueva
    await avanzar(50_000); // y ya programa con su intervalo
    const n = lecturas(sim);
    const lineas = sim.lineas.fuentes.length;
    await avanzar(ms);
    return { sim, lecturas: lecturas(sim) - n, lineas: sim.lineas.fuentes.length - lineas };
  }

  // @ac AC-40.5
  it('esperando la comanda pregunta cada 12 s (≈ 5 en 60 s, no 20)', async () => {
    const r = await lecturasEnFase('esperando_comanda', 60_000);
    expect(r.lecturas).toBeGreaterThanOrEqual(4);
    expect(r.lecturas).toBeLessThanOrEqual(6);
  });

  // @ac AC-40.5
  it('armando otra ronda con la comanda anterior atendida pregunta cada 3 s, no cada 12 s', async () => {
    const r = await lecturasEnFase('otra_ronda_con_comanda_atendida', 60_000);
    expect(r.lecturas).toBeGreaterThanOrEqual(18);
  });

  // @ac AC-40.5
  it('con la ronda servida pregunta cada 45 s', async () => {
    const r = await lecturasEnFase('servida', 90_000);
    expect(r.lecturas).toBe(2);
  });

  // @ac AC-40.5
  it('con su cuenta pagada: 5 min sin lecturas ni líneas y, al ocultar y volver, una lectura (F3-3)', async () => {
    const r = await lecturasEnFase('pagada', 5 * 60_000);
    expect(r.lecturas).toBe(0);
    expect(r.lineas).toBe(0);
    const n = lecturas(r.sim);
    ocultar(true);
    ocultar(false);
    expect(lecturas(r.sim)).toBe(n + 1);
  });

  it('el estado del simulador en cada fase cumple el contrato SesionEstado (Ajv)', async () => {
    const comprobar = validador('SesionEstado');
    const sim = crearServicioEntradaSimulado();
    await sim.servicio.entrar(CODIGO_SEMILLA);
    for (const fase of ['armando', 'esperando_comanda', 'otra_ronda_con_comanda_atendida', 'servida', 'cuenta_cerrada', 'pagada'] as const) {
      sim.fijarFase(fase);
      const r = await sim.servicio.estado(null);
      expect(r.sinCambios).toBe(false);
      const v = comprobar(!r.sinCambios && r.estado);
      expect(v.valido, v.errores).toBe(true);
    }
  });

  // @ac AC-40.4
  it('fin «reemplazada» no pinta «La mesa se cerró»: lee una vez y sigue por sondeo', async () => {
    const { sim } = await montar({ linea: { modo: 'normal' } });
    await waitFor(() => expect(sim.lineas.abiertas()).toHaveLength(1));
    const n = lecturas(sim);
    sim.lineas.terminar('reemplazada');
    await avanzar(10);
    expect(lecturas(sim)).toBe(n + 1);
    await avanzar(6100);
    expect(lecturas(sim)).toBeGreaterThanOrEqual(n + 3);
    expect(screen.queryByRole('heading', { name: 'La mesa se cerró' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Estás en la mesa 7' })).toBeInTheDocument();
  });

  it('si la lectura trae otra sesión (la mesa se reabrió), vuelve a entrar con el código (C3)', async () => {
    const { sim } = await montar({ linea: { modo: 'normal' } });
    await waitFor(() => expect(sim.lineas.abiertas()).toHaveLength(1));
    sim.moverASesion();
    await avanzar(10);
    await waitFor(() => expect(llamadasA(sim, 'entrar')).toHaveLength(2));
  });

  it('abrirLinea real: EventSource del propio origen a la ruta del contrato, sin withCredentials (C3)', () => {
    const abiertas: { url: string; init: unknown }[] = [];
    vi.stubGlobal(
      'EventSource',
      class {
        readyState = 0;
        constructor(url: string, init?: unknown) {
          abiertas.push({ url, init });
        }
        addEventListener() {}
        close() {}
      },
    );
    try {
      crearServicioEntrada(async () => new Response()).abrirLinea();
    } finally {
      vi.unstubAllGlobals();
    }
    expect(abiertas).toEqual([{ url: '/api/v1/p/sesion/eventos', init: undefined }]);
    const ruta = (api as unknown as { paths: Record<string, { get?: { responses: Record<string, { content?: Record<string, unknown> }> } }> }).paths[RUTA_EVENTOS_COMENSAL];
    expect(ruta?.get?.responses['200']?.content).toHaveProperty('text/event-stream');
  });
});
