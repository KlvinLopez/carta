import { describe, expect, it, vi } from 'vitest';

import type { AlmacenDeAvisos, AvisoGuardado, CualAviso } from '../almacen';
import { ACUSE, ACUSE_DEL_PERSONAL, destinoDelToque, instalarWorker, leerAviso, type Ambito, type Ventana } from './worker';

const ORIGEN = 'https://panel.carta.test';
const ALCANCE = `${ORIGEN}/admin/avisos/`;
const RID = '0b9f3c1e-6a2d-4f7b-9d31-7c5a8e2b4f10';

function declarativo(cambios: Record<string, unknown> = {}, datos: Record<string, unknown> = {}) {
  return {
    web_push: 8030,
    notification: {
      title: '2 comandas sin atender · La Ceiba',
      body: 'La más antigua: mesa 7, desde las 21:04.',
      tag: 'etiqueta-comandas',
      navigate: `${ORIGEN}/admin/pedidos`,
      data: { tipo: 'comandas', restaurante_id: RID, acuse: 'firmado', ...datos },
      ...cambios,
    },
  };
}

function montar(ventanas: Ventana[] = [], cambios: Partial<AlmacenDeAvisos> = {}, alcance = ALCANCE) {
  const manejadores = new Map<string, (evento: never) => void>();
  const orden: string[] = [];
  const guardados = new Map<CualAviso, AvisoGuardado>();
  const almacen: AlmacenDeAvisos = {
    guardar: async (cual, aviso) => void guardados.set(cual, aviso),
    leer: async (cual) => guardados.get(cual) ?? null,
    borrar: async () => guardados.clear(),
    ...cambios,
  };
  const ambito = {
    registration: { scope: alcance, showNotification: vi.fn(async (_t: string, _o: Record<string, unknown>) => void orden.push('enseñar')) },
    clients: { matchAll: vi.fn(async () => ventanas), openWindow: vi.fn(async (_d: string) => null) },
    addEventListener: (tipo: string, manejador: (evento: never) => void) => void manejadores.set(tipo, manejador),
    skipWaiting: vi.fn(async () => undefined),
    fetch: vi.fn(async (_d: string, _o: RequestInit) => void orden.push('acuse')),
  };
  instalarWorker(ambito as unknown as Ambito, almacen, () => 1_000);

  async function disparar(tipo: string, evento: Record<string, unknown>) {
    let trabajo: Promise<unknown> = Promise.resolve();
    manejadores.get(tipo)?.({ ...evento, waitUntil: (p: Promise<unknown>) => void (trabajo = p) } as never);
    await trabajo;
  }
  const llega = (carga: unknown) => disparar('push', { data: { json: () => carga } });
  const toca = (data: unknown) => disparar('notificationclick', { notification: { data, close: vi.fn() } });
  return { ambito, manejadores, orden, guardados, llega, toca, disparar };
}

const ventana = (ruta: string): Ventana => ({ url: `${ORIGEN}${ruta}`, focus: vi.fn(async () => null), postMessage: vi.fn() });

describe('el worker de avisos', () => {
  // @ac AC-45.28
  it('sólo atiende el aviso y el toque: nada de `fetch`, para que ninguna página salga de él', () => {
    expect([...montar().manejadores.keys()].sort()).toEqual(['install', 'notificationclick', 'push']);
  });

  // @ac AC-45.19
  it('enseña el aviso con la etiqueta del servidor, vuelve a sonar y confirma después de enseñarlo', async () => {
    const m = montar();
    await m.llega(declarativo());
    expect(m.ambito.registration.showNotification).toHaveBeenCalledWith(
      '2 comandas sin atender · La Ceiba',
      expect.objectContaining({ body: 'La más antigua: mesa 7, desde las 21:04.', tag: 'etiqueta-comandas', renotify: true }),
    );
    expect(m.orden).toEqual(['enseñar', 'acuse']);
    const [direccion, opciones] = m.ambito.fetch.mock.calls[0]!;
    expect(direccion).toBe(ACUSE);
    expect(opciones).toMatchObject({ method: 'POST', credentials: 'omit', body: JSON.stringify({ acuse: 'firmado' }) });
  });

  // @ac AC-45.19
  it('una de prueba lleva su etiqueta y no quita la de verdad', async () => {
    const m = montar();
    await m.llega(declarativo());
    await m.llega(declarativo({ title: 'Prueba · 47 · La Ceiba', tag: 'etiqueta-prueba' }, { tipo: 'prueba' }));
    const etiquetas = m.ambito.registration.showNotification.mock.calls.map(([, o]) => o['tag']);
    expect(etiquetas).toEqual(['etiqueta-comandas', 'etiqueta-prueba']);
  });

  // @ac AC-45.20
  it('guarda sólo las comandas que la página de avisos va a enseñar: ni la prueba ni lo de un Android', async () => {
    const m = montar();
    await m.llega(declarativo());
    expect(m.guardados.size).toBe(0);
    const enIphone = { navigate: `${ORIGEN}/admin/avisos/` };
    await m.llega(declarativo(enIphone));
    await m.llega(declarativo({ ...enIphone, title: 'Prueba · 47 · La Ceiba' }, { tipo: 'prueba' }));
    expect(m.guardados.get('ultimo')?.titulo).toBe('2 comandas sin atender · La Ceiba');
    await m.toca({ tipo: 'comandas', restauranteId: RID, abre: `${ORIGEN}/admin/pedidos`, titulo: 't', cuerpo: 'c', llego: 5 });
    expect(m.guardados.has('tocado')).toBe(false);
  });

  // @ac AC-45.19
  it('si no se pudo enseñar, no confirma que la enseñó', async () => {
    const m = montar();
    m.ambito.registration.showNotification.mockRejectedValueOnce(new TypeError('sin permiso'));
    await expect(m.llega(declarativo())).rejects.toThrow('sin permiso');
    expect(m.ambito.fetch).not.toHaveBeenCalled();
  });

  // @ac AC-45.19
  it('suena y se enseña también con el panel abierto', async () => {
    const m = montar([ventana('/admin/pedidos')]);
    await m.llega(declarativo());
    expect(m.ambito.registration.showNotification).toHaveBeenCalledTimes(1);
    const opciones = m.ambito.registration.showNotification.mock.calls[0]![1];
    expect(opciones['silent']).not.toBe(true);
  });

  it('el acuse y la ventana no se quedan esperando a un almacén que no contesta', async () => {
    vi.useFakeTimers();
    try {
      const m = montar([], { guardar: () => new Promise<void>(() => undefined) });
      const enIphone = { navigate: `${ORIGEN}/admin/avisos/` };
      const llega = m.llega(declarativo(enIphone));
      await vi.advanceTimersByTimeAsync(0);
      expect(m.ambito.fetch).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2_000);
      await llega;

      const toca = m.toca({ tipo: 'comandas', restauranteId: RID, abre: enIphone.navigate, titulo: 't', cuerpo: 'c', llego: 5 });
      await vi.advanceTimersByTimeAsync(2_000);
      await toca;
      expect(m.ambito.clients.openWindow).toHaveBeenCalledWith('/admin/avisos/');
    } finally {
      vi.useRealTimers();
    }
  });

  // @ac AC-45.20
  it.each(['/admin/correo', '/admin/alta'])('una ventana en %s no puede atender el toque: se abre otra', async (ruta) => {
    const quieta = ventana(ruta);
    const m = montar([quieta]);
    await m.toca({ tipo: 'comandas', restauranteId: RID, abre: `${ORIGEN}/admin/pedidos`, titulo: 't', cuerpo: 'c', llego: 5 });
    expect(quieta.postMessage).not.toHaveBeenCalled();
    expect(m.ambito.clients.openWindow).toHaveBeenCalledWith(`/admin/pedidos?aviso=${RID}`);
  });

  it('prefiere la ventana con el panel a la del acceso', async () => {
    const acceso = ventana('/admin/acceso');
    const panel = ventana('/admin/menu');
    const m = montar([acceso, panel]);
    await m.toca({ tipo: 'comandas', restauranteId: RID, abre: `${ORIGEN}/admin/pedidos`, titulo: 't', cuerpo: 'c', llego: 5 });
    expect(panel.postMessage).toHaveBeenCalled();
    expect(acceso.postMessage).not.toHaveBeenCalled();
  });

  it('también lee la forma de Safari: el aviso ya armado y sin datos', async () => {
    const m = montar();
    const { notification } = declarativo();
    await m.disparar('push', { data: null, notification });
    expect(m.ambito.registration.showNotification).toHaveBeenCalledWith(notification.title, expect.objectContaining({ tag: 'etiqueta-comandas' }));
    expect(m.ambito.fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['sin datos', { data: null }],
    ['que no son JSON', { data: { json: () => JSON.parse('<html>') } }],
    ['sin título', { data: { json: () => ({ notification: { body: 'x' } }) } }],
    ['un número', { data: { json: () => 7 } }],
  ])('con un aviso %s enseña uno genérico, y no confirma nada', async (_que, evento) => {
    const m = montar();
    await m.disparar('push', evento);
    expect(m.ambito.registration.showNotification).toHaveBeenCalledWith('Carta', expect.objectContaining({ tag: 'carta-aviso' }));
    expect(m.ambito.fetch).not.toHaveBeenCalled();
  });

  it('sin red el acuse se pierde y el aviso se queda enseñado', async () => {
    const m = montar();
    m.ambito.fetch.mockRejectedValueOnce(new TypeError('sin red'));
    await expect(m.llega(declarativo())).resolves.toBeUndefined();
    expect(m.ambito.registration.showNotification).toHaveBeenCalledTimes(1);
  });

  it('un identificador que no lo es no se usa en ninguna dirección', () => {
    expect(leerAviso({ data: { json: () => declarativo({}, { restaurante_id: '../../x?y' }) } }).restauranteId).toBeNull();
  });

  // @ac AC-45.20
  it('tocar en Android abre Pedidos de ese restaurante', async () => {
    const m = montar();
    await m.toca({ tipo: 'comandas', restauranteId: RID, abre: `${ORIGEN}/admin/pedidos`, titulo: 't', cuerpo: 'c', llego: 5 });
    expect(m.ambito.clients.openWindow).toHaveBeenCalledWith(`/admin/pedidos?aviso=${RID}`);
  });

  // @ac AC-45.20
  it('con el panel abierto se lo pide a esa ventana, sin abrir otra', async () => {
    const panel = ventana('/admin/menu');
    const avisos = ventana('/admin/avisos/');
    const m = montar([avisos, panel]);
    await m.toca({ tipo: 'comandas', restauranteId: RID, abre: `${ORIGEN}/admin/pedidos`, titulo: 't', cuerpo: 'c', llego: 5 });
    expect(panel.postMessage).toHaveBeenCalledWith({ tipo: 'carta-abrir', pantalla: 'pedidos', restauranteId: RID });
    expect(panel.focus).toHaveBeenCalled();
    expect(avisos.postMessage).not.toHaveBeenCalled();
    expect(m.ambito.clients.openWindow).not.toHaveBeenCalled();
  });

  // @ac AC-45.20
  it('tocar en iPhone abre la página de avisos, con el aviso tocado guardado', async () => {
    const m = montar([ventana('/admin/menu')]);
    await m.toca({ tipo: 'comandas', restauranteId: RID, abre: `${ORIGEN}/admin/avisos/`, titulo: '1 comanda sin atender · La Ceiba', cuerpo: 'Mesa 7, desde las 21:04.', llego: 5 });
    expect(m.ambito.clients.openWindow).toHaveBeenCalledWith('/admin/avisos/');
    expect(m.guardados.get('tocado')).toEqual({ titulo: '1 comanda sin atender · La Ceiba', cuerpo: 'Mesa 7, desde las 21:04.', restauranteId: RID, llego: 5, tocadoEn: 1_000 });
  });

  it('la dirección de otro origen no se abre: del aviso sólo se mira la ruta', () => {
    expect(destinoDelToque(ALCANCE, 'https://otro.test/admin/pedidos')).toEqual({ a: 'panel', pantalla: 'pedidos' });
    expect(destinoDelToque(ALCANCE, 'https://otro.test/fuera')).toEqual({ a: 'panel', pantalla: null });
    expect(destinoDelToque(ALCANCE, null)).toEqual({ a: 'pagina', ruta: '/admin/avisos/' });
  });
});

describe('el worker en la app del personal (`/staff/_avisos/`)', () => {
  const CARTA = 'https://carta.test';
  const SUYO = `${CARTA}/staff/_avisos/`;
  const MESA = `/staff/la-ceiba/mesa/${RID}`;
  const comandas = { tipo: 'comandas', abre: `${CARTA}${MESA}`, titulo: '1 comanda sin atender', cuerpo: 'Mesa 7.', llego: 5 };
  const enCarta = (ruta: string): Ventana => ({ url: `${CARTA}${ruta}`, focus: vi.fn(async () => null), postMessage: vi.fn() });
  const delPersonal = (ventanas: Ventana[] = []) => montar(ventanas, {}, SUYO);

  // @ac AC-45.34
  it('tocar abre la mesa de la comanda', async () => {
    const m = delPersonal([enCarta('/m/abc'), enCarta('/staff/otro')]);
    await m.toca(comandas);
    expect(m.ambito.clients.openWindow.mock.calls).toEqual([[MESA]]);
  });

  // @ac AC-45.34
  it.each(['/staff/la-ceiba', `/staff/la-ceiba/mesa/${RID.replace('0', '1')}`])('con la app abierta en %s le pide que vaya a la mesa, sin abrir otra', async (ruta) => {
    const abierta = enCarta(ruta);
    const m = delPersonal([enCarta('/staff/la-ceiba-centro'), abierta]);
    await m.toca(comandas);
    expect(abierta.postMessage).toHaveBeenCalledWith({ tipo: 'carta-abrir-mesa', ruta: MESA });
    expect(abierta.focus).toHaveBeenCalled();
    expect(m.ambito.clients.openWindow).not.toHaveBeenCalled();
  });

  it('la de prueba lleva a la entrada del restaurante', async () => {
    const m = delPersonal();
    await m.toca({ tipo: 'prueba', abre: `${CARTA}/staff/la-ceiba`, titulo: 't' });
    expect(m.ambito.clients.openWindow.mock.calls).toEqual([['/staff/la-ceiba']]);
  });

  it.each([null, `${CARTA}/m/abc`, `${CARTA}/staff/la-ceiba/otra`, `${CARTA}/staff/_avisos/`, 'https://otro.test/fuera'])(
    'con %s no abre nada: sólo trae al frente la app del personal que esté abierta',
    async (abre) => {
      expect(destinoDelToque(SUYO, abre)).toEqual({ a: 'personal', ruta: null });
      const abierta = enCarta('/staff/la-ceiba');
      const m = delPersonal([enCarta('/m/abc'), abierta]);
      await m.toca({ ...comandas, abre });
      expect(abierta.focus).toHaveBeenCalled();
      expect(abierta.postMessage).not.toHaveBeenCalled();
      expect(m.ambito.clients.openWindow).not.toHaveBeenCalled();
    },
  );

  it('confirma por la ruta del personal: la del dueño no existe en la carta', async () => {
    const m = delPersonal();
    await m.llega(declarativo({ navigate: `${CARTA}${MESA}` }));
    expect(m.ambito.fetch.mock.calls[0]![0]).toBe(ACUSE_DEL_PERSONAL);
    expect(ACUSE_DEL_PERSONAL).toBe('/api/v1/op/avisos/acuse');
  });
});

describe('el acuse y lo guardado no se esperan', () => {
  const iphone = (title: string) => declarativo({ navigate: ALCANCE, title });

  // @ac AC-45.19
  it('con el acuse colgado, el último aviso queda guardado', async () => {
    const m = montar();
    m.ambito.fetch.mockImplementation(() => new Promise<never>(() => undefined));
    void m.llega(iphone('A'));
    await vi.waitFor(() => expect(m.guardados.get('ultimo')?.titulo).toBe('A'));
  });

  it('un acuse lento del primero no deja su aviso encima del segundo', async () => {
    const m = montar();
    let soltar = () => {};
    m.ambito.fetch.mockImplementationOnce(() => new Promise<undefined>((r) => (soltar = () => r(undefined))) as never);
    const primero = m.llega(iphone('A'));
    await vi.waitFor(() => expect(m.ambito.fetch).toHaveBeenCalled());
    await m.llega(iphone('B'));
    soltar();
    await primero;
    expect(m.guardados.get('ultimo')?.titulo).toBe('B');
  });
});
