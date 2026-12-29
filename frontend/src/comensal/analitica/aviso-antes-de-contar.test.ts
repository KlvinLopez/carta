import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { crearTextosSimulados, SIN_TEXTOS, TEXTOS_PUBLICADOS } from '../../mocks/textosSimulados';
import { crearServicioEntrada } from '../entrada/servicio';
import { almacenamientoEnMemoria } from '../orden/utilesPrueba';
import { crearColaAnalitica, type EventoAnalitica, type OpcionesEnvio } from './cola';
import { crearAlmacenConteo } from './preferencia';

const MOLE = '00000000-0000-4000-8000-000000001001';

/** Un teléfono: su cola de verdad con los textos de verdad, y el servidor de los textos a mano. */
async function telefono(opciones: Parameters<typeof crearTextosSimulados>[0] = {}) {
  const s = crearTextosSimulados(opciones);
  const enviar = vi.fn(async (_e: EventoAnalitica[], _o: OpcionesEnvio) => undefined);
  const documento = new EventTarget() as EventTarget & { visibilityState: DocumentVisibilityState };
  documento.visibilityState = 'visible';
  const memoria = almacenamientoEnMemoria();
  const cola = crearColaAnalitica({
    enviar,
    enLaMesa: false,
    aviso: s.textos,
    conteo: crearAlmacenConteo(() => memoria),
    documento: documento as unknown as Document,
    ventana: new EventTarget() as unknown as Window,
  });
  cola.situar('la-ceiba', false);
  s.textos.pedir(() => Promise.reject(new Error('la prueba pone la suya')));
  await avanzar(0);
  return {
    ...s,
    cola,
    enviar,
    salieron: () => enviar.mock.calls.flatMap(([lote]) => lote.map((e) => e.tipo)),
    /** Qué aviso dijo haber visto cada lote. */
    vistos: () => enviar.mock.calls.map(([, o]) => o.conteo),
    unirse: () => cola.situar('la-ceiba', true),
    async contesta(r: Parameters<typeof s.contestar>[0]) {
      s.contestar(r);
      await avanzar(0);
    },
    ocultar() {
      documento.visibilityState = 'hidden';
      documento.dispatchEvent(new Event('visibilitychange'));
      documento.visibilityState = 'visible';
    },
  };
}
const avanzar = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('publicados, el teléfono no manda nada antes de que lo vea (AC-49.11)', () => {
  type Telefono = Awaited<ReturnType<typeof telefono>>;
  // @ac AC-49.11
  it.each([
    ['llegan después de unirse', async (t: Telefono) => (t.cola.registrar('menu_view'), t.unirse(), t.contesta(TEXTOS_PUBLICADOS))],
    [
      'llegan tras un 429, ya en la mesa',
      async (t: Telefono) => {
        await t.contesta(new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'm', {}, 'r', 20));
        t.unirse();
        await avanzar(30_000);
        await t.contesta(TEXTOS_PUBLICADOS);
      },
    ],
    ['llegan antes, pero se unió sin que estuvieran en pantalla', async (t: Telefono) => (await t.contesta(TEXTOS_PUBLICADOS), t.cola.registrar('menu_view'), t.unirse())],
  ])('%s: desde que se sabe no sale nada, y al verlo se tira lo de antes', async (_nombre, hastaSaberse) => {
    const t = await telefono();
    await hastaSaberse(t);
    // Lo que haya salido antes de saberse iba sin decir qué aviso vio: el servidor no lo guarda.
    expect(t.vistos().every((v) => v === undefined)).toBe(true);
    t.enviar.mockClear();
    t.cola.registrar('search');
    t.cola.registrar('dish_view', MOLE);
    await avanzar(20_000);
    t.ocultar();
    t.cola.vaciar();
    expect(t.enviar).not.toHaveBeenCalled();
    expect([t.cola.minutos(6), t.cola.conteo()]).toEqual([undefined, undefined]);
    t.textos.ensenado();
    // El mole que abrió hace 20 s vuelve a contar: aquella vez no se contó.
    t.cola.registrar('dish_view', MOLE);
    t.cola.registrar('filter');
    await avanzar(5_000);
    expect(t.salieron()).toEqual(['dish_view', 'filter']);
    expect(t.vistos()).toEqual(['aviso/3']);
  });

  // @ac AC-49.8
  it('si lo vio junto al botón de unirse, salen sus minutos, su llegada y, ya en la mesa, lo que miró: lo aceptó al tocarlo', async () => {
    const t = await telefono();
    t.cola.registrar('menu_view');
    await t.contesta(TEXTOS_PUBLICADOS);
    expect(t.cola.minutos(6)).toBeUndefined();
    t.textos.ensenado();
    expect([t.cola.minutos(6), t.cola.conteo()]).toEqual([6, 'aviso/3']);
    await avanzar(60_000);
    expect(t.enviar).not.toHaveBeenCalled(); // todavía no es comensal
    t.unirse();
    await avanzar(5_000);
    expect([t.salieron(), t.vistos()]).toEqual([['menu_view'], ['aviso/3']]);
  });

  // @ac AC-49.11
  it('lo que sale al ocultarse la página también dice qué aviso vio', async () => {
    const t = await telefono({ respuesta: TEXTOS_PUBLICADOS, visto: 3 });
    t.unirse();
    t.cola.registrar('menu_view');
    t.ocultar();
    expect(t.enviar.mock.calls.map(([, o]) => [o.keepalive, o.conteo])).toEqual([[true, 'aviso/3']]);
  });

  // @ac AC-49.11
  it('a quien ya vio esta versión no se le tira nada; con una versión nueva se empieza otra vez', async () => {
    for (const [visto, esperado] of [[3, ['menu_view']], [2, []]] as const) {
      const t = await telefono({ visto });
      t.cola.registrar('menu_view');
      await t.contesta(TEXTOS_PUBLICADOS);
      t.unirse();
      await avanzar(5_000);
      expect(t.salieron()).toEqual(esperado);
      expect(t.cola.conteo()).toBe(visto === 3 ? 'aviso/3' : undefined);
    }
  });

  // @ac AC-49.11
  it('la cola de la pestaña pregunta por los textos de la pestaña', async () => {
    vi.resetModules();
    const { analiticaDelComensal } = await import('./cola');
    const { textosDelComensal } = await import('../textos/textosDelComensal');
    textosDelComensal.pedir(async () => TEXTOS_PUBLICADOS);
    await avanzar(0);
    expect([analiticaDelComensal().minutos(6), analiticaDelComensal().conteo()]).toEqual([undefined, undefined]);
    textosDelComensal.ensenado();
    expect([analiticaDelComensal().minutos(6), analiticaDelComensal().conteo()]).toEqual([6, 'aviso/3']);
    analiticaDelComensal().detener();
    textosDelComensal.detener();
    window.localStorage.clear();
  });
});

describe('mientras no se sepa, y sin publicar, sale todo como siempre (AC-49.5)', () => {
  // @ac AC-49.5
  it.each([
    ['`publicados: false`', SIN_TEXTOS],
    ['el 404 de un servidor anterior', new ErrorApi(404, 'RECURSO_NO_ENCONTRADO', 'm', {}, 'r', null)],
    ['un 503 que pide esperar', new ErrorApi(503, 'SERVICIO_OCUPADO', 'm', {}, 'r', 30)],
    ['nadie contesta', null],
  ])('%s: ni un segundo más tarde, y sin decir que vio nada: decide el servidor', async (_nombre, r) => {
    const t = await telefono();
    if (r) await t.contesta(r);
    t.cola.registrar('menu_view');
    expect([t.cola.minutos(6), t.cola.conteo()]).toEqual([6, undefined]);
    t.unirse();
    expect(t.salieron()).toEqual(['menu_view']);
    t.cola.registrar('dish_view', MOLE);
    await avanzar(5_000);
    t.cola.registrar('search');
    t.ocultar();
    expect(t.salieron()).toEqual(['menu_view', 'dish_view', 'search']);
    expect(t.vistos()).toEqual([undefined, undefined, undefined]);
  });
});

describe('«Mis ajustes» manda sobre el aviso', () => {
  // @ac AC-48.8
  it('verlo no enciende lo que apagó en «Mis ajustes»', async () => {
    const t = await telefono({ respuesta: TEXTOS_PUBLICADOS });
    t.cola.contar(false);
    t.textos.ensenado();
    t.unirse();
    t.cola.registrar('menu_view');
    await avanzar(60_000);
    expect(t.enviar).not.toHaveBeenCalled();
    expect(t.cola.minutos(6)).toBeUndefined();
  });
});

describe('la cabecera con que el servidor cuenta su llegada (AC-49.11)', () => {
  const entrada = { sesion: { id: 's', mesa: { numero: 7 }, restaurante: { nombre: 'La Ceiba', slug: 'la-ceiba' } }, miembro: { id: 'm', alias: 'Comensal 1' } };
  const cabeceras = async (conteo: string | undefined, hacer: (s: ReturnType<typeof crearServicioEntrada>) => Promise<unknown>) => {
    const buscar = vi.fn(async () => new Response(JSON.stringify(entrada), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    await hacer(crearServicioEntrada(buscar as unknown as typeof fetch, () => undefined, () => conteo));
    const [, init] = buscar.mock.calls[0] as unknown as [string, RequestInit];
    return { cabeceras: init.headers as Record<string, string>, cuerpo: String(init.body) };
  };
  const unirse = (s: ReturnType<typeof crearServicioEntrada>) => s.unirse({ codigo: 'c', cifras: '482913', minutosMenu: 0, orden: [] }, 'clave-1');

  // @ac AC-49.11
  it('unirse la lleva sólo si se le enseñó, nunca en el cuerpo; volver a la mesa no la lleva', async () => {
    const con = await cabeceras('aviso/3', unirse);
    expect(con.cabeceras['X-Carta-Conteo']).toBe('aviso/3');
    expect(con.cabeceras['Idempotency-Key']).toBe('clave-1');
    expect(con.cuerpo).not.toContain('aviso');
    expect((await cabeceras(undefined, unirse)).cabeceras).not.toHaveProperty('X-Carta-Conteo');
    expect((await cabeceras('aviso/3', (s) => s.entrar('c'))).cabeceras).not.toHaveProperty('X-Carta-Conteo');
  });
});
