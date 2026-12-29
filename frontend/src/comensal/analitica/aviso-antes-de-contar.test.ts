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

describe('nada se cuenta antes de que se le enseñe el aviso (AC-49.11)', () => {
  // @ac AC-49.11
  it('si los textos nunca llegan no sale nada: ni al unirse, ni con el reloj, ni al ocultarse; tampoco sus minutos ni su llegada', async () => {
    const t = await telefono();
    t.cola.registrar('menu_view');
    expect([t.cola.minutos(6), t.cola.conteo()]).toEqual([undefined, undefined]);
    t.unirse();
    t.cola.registrar('dish_view', MOLE);
    await avanzar(10 * 60_000);
    t.ocultar();
    t.cola.vaciar();
    expect(t.enviar).not.toHaveBeenCalled();
  });

  // @ac AC-49.11
  it.each([
    ['llegan después de unirse', async (t: Awaited<ReturnType<typeof telefono>>) => (t.cola.registrar('menu_view'), t.unirse(), t.contesta(TEXTOS_PUBLICADOS))],
    ['llegan después de unirse y pedir', async (t: Awaited<ReturnType<typeof telefono>>) => (t.unirse(), t.cola.registrar('search'), t.cola.registrar('dish_view', MOLE), t.contesta(TEXTOS_PUBLICADOS))],
    [
      'llegan tras un 429, ya en la mesa',
      async (t: Awaited<ReturnType<typeof telefono>>) => {
        t.cola.registrar('menu_view');
        await t.contesta(new ErrorApi(429, 'DEMASIADAS_PETICIONES', 'm', {}, 'r', 20));
        t.unirse();
        t.cola.registrar('dish_view', MOLE);
        await avanzar(30_000);
        await t.contesta(TEXTOS_PUBLICADOS);
      },
    ],
    ['llegan antes, pero se unió sin que estuvieran en pantalla', async (t: Awaited<ReturnType<typeof telefono>>) => (await t.contesta(TEXTOS_PUBLICADOS), t.cola.registrar('menu_view'), t.unirse())],
  ])('%s: mientras no lo vea no sale nada, y al verlo se tira lo de antes', async (_nombre, hastaLaMesa) => {
    const t = await telefono();
    await hastaLaMesa(t);
    await avanzar(5 * 60_000);
    t.ocultar();
    expect(t.enviar).not.toHaveBeenCalled();
    expect(t.cola.conteo()).toBeUndefined();
    t.textos.ensenado();
    await avanzar(60_000);
    expect(t.enviar).not.toHaveBeenCalled(); // lo de antes no sale después
    // Desde ahora sí; el mole que abrió antes vuelve a contar, porque aquella vez no se contó.
    t.cola.registrar('dish_view', MOLE);
    t.cola.registrar('filter');
    await avanzar(5_000);
    expect(t.salieron()).toEqual(['dish_view', 'filter']);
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
    expect(t.salieron()).toEqual(['menu_view']);
  });

  // @ac AC-49.11
  it('a quien ya vio esta versión no se le tira nada; con una versión nueva se empieza otra vez', async () => {
    for (const [visto, esperado] of [[3, ['menu_view']], [2, []]] as const) {
      const t = await telefono({ visto });
      t.cola.registrar('menu_view');
      t.unirse();
      await t.contesta(TEXTOS_PUBLICADOS);
      await avanzar(5_000);
      expect(t.salieron()).toEqual(esperado);
      expect(t.cola.conteo()).toBe(visto === 3 ? 'aviso/3' : undefined);
    }
  });

  // @ac AC-49.5
  it.each([
    ['publicados: false', SIN_TEXTOS],
    ['un 404', new ErrorApi(404, 'NO_ENCONTRADO', 'm', {}, 'r', null)],
  ])('sin publicar (%s) sale todo como hoy, también lo que esperaba, y su llegada no lleva nada', async (_nombre, r) => {
    const t = await telefono();
    t.cola.registrar('menu_view');
    t.unirse();
    await avanzar(20_000);
    expect(t.enviar).not.toHaveBeenCalled(); // mientras no se sepa, se guarda
    await t.contesta(r);
    await avanzar(5_000);
    expect(t.salieron()).toEqual(['menu_view']);
    expect([t.cola.minutos(6), t.cola.conteo()]).toEqual([6, undefined]);
  });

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
