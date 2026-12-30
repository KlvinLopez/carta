import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { validador } from '../../admin/gestion/utilesContrato';
import {
  crearColaAnalitica,
  enviarLoteReal,
  analiticaDelComensal,
  idDeLote,
  type EventoAnalitica,
  type OpcionesEnvio,
} from './cola';

const validarLote = validador('EventosLote');

const falso = () => vi.fn(async (_e: EventoAnalitica[], _o: OpcionesEnvio) => undefined);

const FORMA_UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function montar(enviar: ReturnType<typeof falso> = falso()) {
  const doc = new EventTarget() as EventTarget & { visibilityState: DocumentVisibilityState };
  doc.visibilityState = 'visible';
  const ventana = new EventTarget();
  const cola = crearColaAnalitica({
    enviar,
    ahora: () => new Date('2026-11-11T18:00:00.000Z'),
    documento: doc as unknown as Document,
    ventana: ventana as unknown as Window,
  });
  return { cola, enviar, doc, ventana };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('cola de analítica del comensal', () => {
  it('junta los eventos y los manda en un lote a los pocos segundos, no uno por uno', async () => {
    const { cola, enviar } = montar();
    cola.registrar('menu_view');
    cola.registrar('search');
    cola.registrar('filter');
    expect(enviar).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(4999);
    expect(enviar).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(enviar).toHaveBeenCalledTimes(1);
    const [lote, opciones] = enviar.mock.calls[0]!;
    expect(lote.map((e) => e.tipo)).toEqual(['menu_view', 'search', 'filter']);
    expect(opciones).toEqual({ keepalive: false, loteId: expect.stringMatching(FORMA_UUID_V4) });
  });

  it('cada evento es sólo {tipo, ocurrido_en} y el lote cumple el contrato EventosLote', async () => {
    const { cola, enviar } = montar();
    cola.registrar('menu_view');
    // Aunque alguien pase un id con otro tipo, sólo dish_view lo lleva.
    cola.registrar('search', '00000000-0000-4000-8000-000000001001');
    cola.registrar('dish_view', '00000000-0000-4000-8000-000000001002');
    await vi.advanceTimersByTimeAsync(5000);
    const lote = enviar.mock.calls[0]![0];
    expect(lote.map((e) => Object.keys(e).sort())).toEqual([
      ['ocurrido_en', 'tipo'],
      ['ocurrido_en', 'tipo'],
      ['ocurrido_en', 'platillo_id', 'tipo'],
    ]);
    expect(lote[0]!.ocurrido_en).toBe('2026-11-11T18:00:00.000Z');
    const r = validarLote({ lote_id: enviar.mock.calls[0]![1].loteId, eventos: lote });
    expect(r.valido, r.errores).toBe(true);
  });

  // @ac AC-24.1
  it('cada lote lleva su lote_id, nuevo en cada lote: un lote repetido por la red cuenta una vez', async () => {
    let n = 0;
    const enviar = falso();
    const cola = crearColaAnalitica({
      enviar,
      ahora: () => new Date('2026-11-11T18:00:00.000Z'),
      nuevoLoteId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
      documento: new EventTarget() as unknown as Document,
      ventana: new EventTarget() as unknown as Window,
    });
    for (let i = 0; i < 60; i += 1) cola.registrar('search');
    await vi.advanceTimersByTimeAsync(5000);
    cola.registrar('filter');
    cola.vaciar();
    expect(enviar.mock.calls.map(([lote, { loteId }]) => [lote.length, loteId])).toEqual([
      [50, '00000000-0000-4000-8000-000000000001'],
      [10, '00000000-0000-4000-8000-000000000002'],
      [1, '00000000-0000-4000-8000-000000000003'],
    ]);
  });

  // @ac AC-24.1
  it('el lote_id es un UUID v4 al azar, con randomUUID o, sin él, con getRandomValues', () => {
    const conRandomUuid = idDeLote();
    expect(conRandomUuid).toMatch(FORMA_UUID_V4);
    expect(idDeLote()).not.toBe(conRandomUuid);
    const soloBytes = { getRandomValues: (a: Uint8Array) => crypto.getRandomValues(a) };
    const armados = new Set(Array.from({ length: 20 }, () => idDeLote(soloBytes)));
    expect(armados.size).toBe(20);
    for (const id of armados) expect(id).toMatch(FORMA_UUID_V4);
    const ceros = { getRandomValues: (a: Uint8Array) => a };
    expect(idDeLote(ceros)).toBe('00000000-0000-4000-8000-000000000000');
    const unos = { getRandomValues: (a: Uint8Array) => a.fill(0xff) };
    expect(idDeLote(unos)).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
  });

  // @ac AC-24.1
  it('sin inyectar nuevoLoteId, dos lotes de la misma cola llevan lote_id distintos', async () => {
    // Con uno fijo, el servidor descartaría como repetidos todos los lotes de la pestaña.
    const { cola, enviar } = montar();
    cola.registrar('menu_view');
    await vi.advanceTimersByTimeAsync(5000);
    cola.registrar('search');
    cola.vaciar();
    const ids = enviar.mock.calls.map(([, { loteId }]) => loteId);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) expect(id).toMatch(FORMA_UUID_V4);
  });

  it('manda de 50 en 50 y no guarda más de 100 en el teléfono', async () => {
    const { cola, enviar } = montar();
    for (let i = 0; i < 130; i += 1) cola.registrar('search');
    await vi.advanceTimersByTimeAsync(5000);
    expect(enviar.mock.calls.map((c) => c[0].length)).toEqual([50, 50]);
  });

  it('al ocultarse la página manda ya, con keepalive; al volver a verse no manda nada', async () => {
    const { cola, enviar, doc } = montar();
    cola.registrar('menu_view');
    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(enviar).not.toHaveBeenCalled();
    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(enviar).toHaveBeenCalledTimes(1);
    expect(enviar.mock.calls[0]![1]).toMatchObject({ keepalive: true });
    // Ya vaciada: el temporizador no vuelve a mandar lo mismo.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(enviar).toHaveBeenCalledTimes(1);
  });

  it('pagehide también vacía la cola con keepalive', () => {
    const { cola, enviar, ventana } = montar();
    cola.registrar('filter');
    ventana.dispatchEvent(new Event('pagehide'));
    expect(enviar).toHaveBeenCalledWith(expect.any(Array), { keepalive: true, loteId: expect.stringMatching(FORMA_UUID_V4) });
  });

  it('una cola vacía no manda nada', async () => {
    const { enviar, doc } = montar();
    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(enviar).not.toHaveBeenCalled();
  });

  it('un fallo (asíncrono o síncrono) se descarta en silencio y no se reintenta', async () => {
    const huerfanos: unknown[] = [];
    const oyente = (motivo: unknown) => huerfanos.push(motivo);
    process.on('unhandledRejection', oyente);
    try {
      const enviar = vi.fn().mockRejectedValueOnce(new Error('429')).mockImplementationOnce(() => {
        throw new Error('boom');
      });
      const { cola } = montar(enviar);
      cola.registrar('menu_view');
      await vi.advanceTimersByTimeAsync(5000);
      cola.registrar('search');
      await vi.advanceTimersByTimeAsync(5000);
      expect(enviar).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(25_000);
      expect(enviar).toHaveBeenCalledTimes(2); // nada de reintentos
      // Node avisa de un rechazo sin atender en el turno real siguiente: se le da.
      vi.useRealTimers();
      await new Promise((r) => setTimeout(r, 20));
      expect(huerfanos).toEqual([]);
    } finally {
      process.off('unhandledRejection', oyente);
    }
  });

  it('sigue siendo periódica aunque se registre sin parar (no reinicia la espera en cada evento)', async () => {
    const { cola, enviar } = montar();
    for (let t = 0; t <= 12_000; t += 2000) {
      cola.registrar('search');
      await vi.advanceTimersByTimeAsync(2000);
    }
    expect(enviar.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('con 100 pendientes se descarta el más viejo', async () => {
    let n = 0;
    const enviar = falso();
    const cola = crearColaAnalitica({
      enviar,
      ahora: () => new Date(Date.UTC(2026, 10, 11, 18, 0, n++)),
      documento: new EventTarget() as unknown as Document,
      ventana: new EventTarget() as unknown as Window,
    });
    for (let i = 0; i < 101; i += 1) cola.registrar('search');
    await vi.advanceTimersByTimeAsync(5000);
    const todos = enviar.mock.calls.flatMap((c) => c[0]);
    expect(todos).toHaveLength(100);
    expect(todos[0]!.ocurrido_en).toBe('2026-11-11T18:00:01.000Z'); // el 0 se descartó
  });

  it('detener limpia el temporizador y deja de escuchar la página', async () => {
    const { cola, enviar, doc } = montar();
    cola.registrar('menu_view');
    cola.detener();
    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(enviar).not.toHaveBeenCalled();
    // La cola quedó vacía: ni vaciar a mano manda lo anterior.
    cola.vaciar();
    expect(enviar).not.toHaveBeenCalled();
  });
});

describe('envío real a POST /api/v1/p/eventos', () => {
  // @ac AC-24.1
  it('con la cookie del propio origen, JSON y keepalive; la respuesta (202, 401, 429) no importa', async () => {
    for (const estado of [202, 401, 429, 500]) {
      const buscar = vi.fn(async () => new Response(null, { status: estado }));
      vi.stubGlobal('fetch', buscar);
      await enviarLoteReal([{ tipo: 'menu_view', ocurrido_en: '2026-11-11T18:00:00.000Z' }], {
        keepalive: true,
        loteId: '00000000-0000-4000-8000-000000000007',
      });
      const [url, init] = buscar.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe('/api/v1/p/eventos');
      expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin', keepalive: true });
      expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
      expect(init.headers).not.toHaveProperty('X-Carta-Conteo');
      const cuerpo: unknown = JSON.parse(init.body as string);
      expect(cuerpo).toEqual({
        lote_id: '00000000-0000-4000-8000-000000000007',
        eventos: [{ tipo: 'menu_view', ocurrido_en: '2026-11-11T18:00:00.000Z' }],
      });
      const r = validarLote(cuerpo);
      expect(r.valido, r.errores).toBe(true);
    }
  });

  // @ac AC-49.11
  it('dice en una cabecera qué aviso vio, nunca en el cuerpo: un servidor anterior la ignora', async () => {
    const buscar = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', buscar);
    await enviarLoteReal([{ tipo: 'menu_view', ocurrido_en: '2026-11-11T18:00:00.000Z' }], { keepalive: true, loteId: '00000000-0000-4000-8000-000000000007', conteo: 'aviso/3' });
    const [, init] = buscar.mock.calls[0] as unknown as [string, RequestInit];
    expect(init).toMatchObject({ keepalive: true, headers: { 'Content-Type': 'application/json', 'X-Carta-Conteo': 'aviso/3' } });
    expect(init.body).not.toContain('aviso');
  });

  // @ac AC-34.7
  it('y en otra, en qué mesa se vio', async () => {
    const buscar = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', buscar);
    await enviarLoteReal([{ tipo: 'menu_view', ocurrido_en: '2026-11-11T18:00:00.000Z' }], { keepalive: true, loteId: '00000000-0000-4000-8000-000000000007', sesion: 'sesion-3' });
    const [, init] = buscar.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.headers).toEqual({ 'Content-Type': 'application/json', 'X-Carta-Sesion': 'sesion-3' });
    expect(init.body).not.toContain('sesion-3');
  });

  it('sin red la cola no lanza: el rechazo lo traga el envío de la cola', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    const { cola } = montar(enviarLoteReal as unknown as ReturnType<typeof falso>);
    cola.registrar('menu_view');
    await expect(vi.advanceTimersByTimeAsync(5000)).resolves.not.toThrow();
  });

  it('la cola de la pestaña es una sola y no existe hasta que se usa', () => {
    expect(analiticaDelComensal()).toBe(analiticaDelComensal());
  });
});
