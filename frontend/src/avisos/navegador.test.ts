import { afterEach, describe, expect, it, vi } from 'vitest';

import { DESTINO, navegadorDeAvisos, UA } from '../mocks/navegadorDeAvisos';
import { aBytes, aparato, datosDe, direccionDelWorkerDeAvisos, pedirPermiso, suscribirDeNuevo, suscripcionActual, WORKER } from './navegador';

let navegador: ReturnType<typeof navegadorDeAvisos> | null = null;
afterEach(() => {
  navegador?.quitar();
  navegador = null;
});

describe('qué aparato es', () => {
  it.each([
    [UA.iphone, 'iphone'],
    [UA.android, 'android'],
    [UA.tablet, 'otro'],
    [UA.computadora, 'otro'],
  ])('%s', (agente, esperado) => expect(aparato(agente)).toBe(esperado));
});

describe('la política carta-avisos', () => {
  // @ac AC-45.28
  it('sólo admite la dirección del worker de avisos y se crea una vez', () => {
    let reglas: { createScriptURL(t: string): string } | null = null;
    const fabrica = {
      createPolicy: vi.fn((_n: string, r: { createScriptURL(t: string): string }) => {
        reglas = r;
        return r;
      }),
    };

    expect(direccionDelWorkerDeAvisos(fabrica)).toBe(WORKER);
    direccionDelWorkerDeAvisos(fabrica);

    expect(fabrica.createPolicy).toHaveBeenCalledTimes(1);
    expect(fabrica.createPolicy.mock.calls[0]![0]).toBe('carta-avisos');
    for (const otra of ['/sw.js', '/staff/_avisos/sw.js', 'https://otro.test/admin/avisos/sw.js']) {
      expect(() => reglas!.createScriptURL(otra)).toThrow(TypeError);
    }
  });
});

describe('la suscripción', () => {
  it('registra el worker en su alcance, sin caché, y sin esperar a serviceWorker.ready', async () => {
    navegador = navegadorDeAvisos();

    await suscribirDeNuevo('BAAA');

    expect(navegador.hechos).toEqual([`registrar:${WORKER}:{"scope":"/admin/avisos/","updateViaCache":"none"}`, 'suscribir']);
    expect(navegador.registro.pushManager.subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: aBytes('BAAA') });
  });

  // @ac AC-45.29
  it('si ya había una, la da de baja antes: la de antes pudo ser de otra llave', async () => {
    navegador = navegadorDeAvisos({ suscrito: true });

    const nueva = await suscribirDeNuevo('BAAA');

    expect(navegador.hechos.slice(1)).toEqual([`baja:${DESTINO}`, 'suscribir']);
    expect(datosDe(nueva).destino).not.toBe(DESTINO);
  });

  // @ac AC-45.8
  it('no se suscribe hasta que el worker haya arrancado', async () => {
    navegador = navegadorDeAvisos();
    let avisar = () => {};
    const worker = { state: 'installing', addEventListener: (_t: string, f: () => void) => void (avisar = f), removeEventListener: () => {} };
    navegador.serviceWorker.register.mockResolvedValue({ ...navegador.registro, active: null, installing: worker });

    const trabajo = suscribirDeNuevo('BAAA');
    await new Promise((r) => setTimeout(r, 0));
    expect(navegador.registro.pushManager.subscribe).not.toHaveBeenCalled();

    worker.state = 'activated';
    avisar();
    await trabajo;
    expect(navegador.registro.pushManager.subscribe).toHaveBeenCalled();
  });

  it('el registro de la carta, de alcance más ancho, no cuenta como el de avisos', async () => {
    navegador = navegadorDeAvisos({ suscrito: true });
    navegador.registro.scope = 'http://localhost:3000/';

    expect(await suscripcionActual()).toBeNull();
  });

  it('una suscripción sin sus llaves no se manda', () => {
    expect(() => datosDe({ toJSON: () => ({ endpoint: DESTINO }) } as PushSubscription)).toThrow();
  });
});

describe('el permiso', () => {
  it('pregunta sólo si nadie ha contestado', async () => {
    navegador = navegadorDeAvisos({ permiso: 'denied' });
    expect(await pedirPermiso()).toBe(false);
    expect(navegador.pedirPermiso).not.toHaveBeenCalled();
  });
});
