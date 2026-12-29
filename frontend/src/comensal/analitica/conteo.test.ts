import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { crearServicioEntrada } from '../entrada/servicio';
import { almacenamientoEnMemoria } from '../orden/utilesPrueba';
import { crearColaAnalitica, type EventoAnalitica, type OpcionesEnvio } from './cola';
import { CLAVE_CONTEO, crearAlmacenConteo } from './preferencia';

const INICIO = Date.parse('2026-12-26T18:00:00.000Z');

/** Un almacén del teléfono en memoria y un reloj que las pruebas mueven. */
function telefono() {
  const memoria = almacenamientoEnMemoria();
  let ahora = INICIO;
  return { memoria, ahora: () => new Date(ahora), pasan: (ms: number) => (ahora += ms) };
}

/** Una pestaña de Carta en ese teléfono: su cola, su página y lo que manda. */
function pestana(t: ReturnType<typeof telefono>, { enLaMesa = true, memoria = t.memoria as Pick<Storage, 'getItem' | 'setItem'> } = {}) {
  const enviar = vi.fn(async (_e: EventoAnalitica[], _o: OpcionesEnvio) => undefined);
  const documento = new EventTarget() as EventTarget & { visibilityState: DocumentVisibilityState };
  documento.visibilityState = 'visible';
  const ventana = new EventTarget();
  const cola = crearColaAnalitica({
    enviar,
    enLaMesa,
    ahora: t.ahora,
    conteo: crearAlmacenConteo(() => memoria),
    documento: documento as unknown as Document,
    ventana: ventana as unknown as Window,
  });
  const tipos = () => enviar.mock.calls.flatMap(([lote]) => lote.map((e) => e.tipo));
  const ocultar = () => {
    documento.visibilityState = 'hidden';
    documento.dispatchEvent(new Event('visibilitychange'));
    ventana.dispatchEvent(new Event('pagehide'));
  };
  return { cola, enviar, tipos, ocultar };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('«Contar cómo uso el menú»: lo decide la cola', () => {
  it('viene encendido de fábrica y no guarda nada en el teléfono hasta que alguien lo toca', () => {
    const t = telefono();
    const { cola } = pestana(t);
    expect(cola.seCuenta()).toBe(true);
    cola.registrar('menu_view');
    expect(t.memoria.getItem(CLAVE_CONTEO)).toBeNull();
  });

  // @ac AC-48.8
  it('al apagarlo se tira lo pendiente y nada vuelve a salir: ni con el reloj, ni al ocultarse la página', async () => {
    const t = telefono();
    const { cola, enviar, ocultar } = pestana(t);
    cola.registrar('menu_view');
    cola.registrar('dish_view', '00000000-0000-4000-8000-000000001001');
    cola.contar(false);
    cola.registrar('search');
    cola.registrar('filter');
    await vi.advanceTimersByTimeAsync(60_000);
    ocultar();
    cola.vaciar();
    expect(enviar).not.toHaveBeenCalled();
    expect(cola.seCuenta()).toBe(false);
  });

  // @ac AC-48.8
  it('se recuerda en la visita siguiente, en el restaurante que sea', async () => {
    const t = telefono();
    pestana(t).cola.contar(false);
    const manana = pestana(t);
    manana.cola.situar('otro-restaurante', true);
    manana.cola.registrar('menu_view');
    await vi.advanceTimersByTimeAsync(60_000);
    manana.ocultar();
    expect(manana.cola.seCuenta()).toBe(false);
    expect(manana.enviar).not.toHaveBeenCalled();
  });

  // @ac AC-48.8
  it('al volver a encenderlo cuenta desde ese momento, nunca lo de antes', async () => {
    const t = telefono();
    const { cola, tipos } = pestana(t, { enLaMesa: false });
    const platillo = '00000000-0000-4000-8000-000000001001';
    cola.registrar('menu_view');
    cola.contar(false);
    cola.registrar('search');
    cola.contar(true);
    cola.registrar('dish_view', platillo);
    cola.situar('la-ceiba', true);
    expect(tipos()).toEqual(['dish_view']);
  });

  it('lo visto justo antes de apagar no detiene la cuenta del mismo platillo al volver a encender', async () => {
    const t = telefono();
    const { cola, tipos } = pestana(t);
    const platillo = '00000000-0000-4000-8000-000000001001';
    cola.registrar('dish_view', platillo);
    cola.contar(false);
    cola.contar(true);
    cola.registrar('dish_view', platillo); // dentro del mismo minuto: el primero nunca salió
    await vi.advanceTimersByTimeAsync(5000);
    expect(tipos()).toEqual(['dish_view']);
  });

  // @ac AC-48.8
  it('apagado en una pestaña, la otra tira lo que tenía y deja de contar', async () => {
    const t = telefono();
    const una = pestana(t);
    const otra = pestana(t);
    una.cola.registrar('menu_view');
    otra.cola.contar(false);
    una.cola.registrar('search');
    await vi.advanceTimersByTimeAsync(60_000);
    una.ocultar();
    expect(una.enviar).not.toHaveBeenCalled();
  });

  // @ac AC-48.8
  it('apagado y vuelto a encender en otra pestaña antes del envío, lo de antes tampoco sale', async () => {
    const t = telefono();
    const una = pestana(t);
    const otra = pestana(t);
    una.cola.registrar('menu_view');
    otra.cola.contar(false);
    otra.cola.contar(true);
    await vi.advanceTimersByTimeAsync(60_000);
    una.ocultar();
    expect(una.enviar).not.toHaveBeenCalled();
    una.cola.registrar('filter');
    una.cola.vaciar();
    expect(una.tipos()).toEqual(['filter']);
  });

  // @ac AC-48.8
  it('si el teléfono no deja guardar, el «no» vale mientras la página siga viva', async () => {
    const t = telefono();
    const sinEscribir = {
      getItem: () => null,
      setItem: () => {
        throw new DOMException('lleno', 'QuotaExceededError');
      },
    };
    const { cola, enviar, ocultar } = pestana(t, { memoria: sinEscribir });
    cola.registrar('menu_view');
    cola.contar(false);
    cola.registrar('search');
    ocultar();
    expect(cola.seCuenta()).toBe(false);
    expect(enviar).not.toHaveBeenCalled();
    cola.contar(true);
    expect(cola.seCuenta()).toBe(true);
  });

  it('un teléfono que no deja ni leer cuenta como de fábrica, y el «no» vale en la pestaña', () => {
    const t = telefono();
    const cerrado = () => {
      throw new DOMException('bloqueado', 'SecurityError');
    };
    const { cola } = pestana(t, { memoria: { getItem: cerrado, setItem: cerrado } });
    expect(cola.seCuenta()).toBe(true);
    cola.contar(false);
    expect(cola.seCuenta()).toBe(false);
  });

  it.each(['no es json', '{"v":1}', '{"v":2,"contar":true,"apagados":0,"desde":null}', 'null', '{"v":1,"contar":"si","apagados":0,"desde":null}'])(
    'lo guardado que no se entiende (%s) no se cuenta',
    (crudo) => {
      const t = telefono();
      t.memoria.setItem(CLAVE_CONTEO, crudo);
      const { cola, enviar } = pestana(t);
      cola.registrar('menu_view');
      cola.vaciar();
      expect(cola.seCuenta()).toBe(false);
      expect(enviar).not.toHaveBeenCalled();
    },
  );
});

describe('los minutos que miró el menú antes de unirse (AC-42.24)', () => {
  // @ac AC-48.9
  it('apagado no salen; vuelto a encender, sólo los de desde entonces', () => {
    const t = telefono();
    const { cola } = pestana(t, { enLaMesa: false });
    expect(cola.minutos(7)).toBe(7);
    cola.contar(false);
    expect(cola.minutos(7)).toBeUndefined();
    t.pasan(5 * 60_000);
    cola.contar(true);
    expect(cola.minutos(12)).toBe(0);
    t.pasan(3 * 60_000);
    expect(cola.minutos(15)).toBe(3);
    expect(cola.minutos(1)).toBe(1);
    // Encenderlo cuando ya estaba encendido no vuelve a empezar la cuenta.
    cola.contar(true);
    expect(cola.minutos(15)).toBe(3);
  });

  async function cuerpoAlUnirse(minutos: (vistos: number) => number | undefined) {
    const buscar = vi.fn<typeof fetch>(async () => new Response('{}', { status: 409 }));
    await crearServicioEntrada(buscar, minutos)
      .unirse({ codigo: 'codigo', cifras: '482913', minutosMenu: 6, orden: [] }, 'clave-1')
      .catch(() => undefined);
    return JSON.parse(String(buscar.mock.calls[0]![1]!.body)) as Record<string, unknown>;
  }

  // @ac AC-48.9
  it('unirse no manda `minutos_menu` cuando no se cuenta, y sí cuando se cuenta', async () => {
    const t = telefono();
    const { cola } = pestana(t, { enLaMesa: false });
    expect(await cuerpoAlUnirse(cola.minutos)).toMatchObject({ minutos_menu: 6 });
    cola.contar(false);
    const cuerpo = await cuerpoAlUnirse(cola.minutos);
    expect(cuerpo).toEqual({ codigo_mesa: 'codigo', cifras: '482913', orden: [] });
  });

  // @ac AC-48.9
  it('sin que nadie le pase nada, el servicio de verdad le pregunta a la cola de la pestaña', async () => {
    window.localStorage.setItem(CLAVE_CONTEO, JSON.stringify({ v: 1, contar: false, apagados: 1, desde: null }));
    const buscar = vi.fn<typeof fetch>(async () => new Response('{}', { status: 409 }));
    await crearServicioEntrada(buscar)
      .unirse({ llave: 'secreto', minutosMenu: 6, orden: [] }, 'clave-1')
      .catch(() => undefined);
    expect(JSON.parse(String(buscar.mock.calls[0]![1]!.body))).toEqual({ llave: 'secreto', orden: [] });
    window.localStorage.removeItem(CLAVE_CONTEO);
  });
});
