import { describe, expect, it, vi } from 'vitest';

import { validador } from '../admin/gestion/utilesContrato';
import { crearServicioOpSimulado, idMesa, PIN_SIMULADO, SLUG_SIMULADO } from '../mocks/servicioOpSimulado';
import { crearServicioOp, esMesasOp } from './servicio';

const json = (cuerpo: unknown, estado = 200, cabeceras: Record<string, string> = {}) =>
  new Response(JSON.stringify(cuerpo), { status: estado, headers: { 'Content-Type': 'application/json', ...cabeceras } });

describe('el mock del personal cumple el contrato (Ajv contra mocks/openapi.json)', () => {
  it('cada respuesta valida contra su esquema', async () => {
    const op = crearServicioOpSimulado({ rol: 'capitan' });
    op.crearComanda(3);
    op.crearLlamada(2);
    const ok = (nombre: string, valor: unknown) => {
      const r = validador(nombre)(valor);
      expect(r.valido, `${nombre}: ${r.errores}`).toBe(true);
    };
    ok('PersonalDelRestaurante', await op.servicio.personal(SLUG_SIMULADO));
    ok('SesionPersonal', await op.servicio.entrar(SLUG_SIMULADO, (await op.servicio.personal(SLUG_SIMULADO)).personas[0]!.id, PIN_SIMULADO));
    const mesas = await op.servicio.mesas(null);
    expect(mesas.sinCambios).toBe(false);
    if (!mesas.sinCambios) {
      ok('MesasOp', mesas.datos);
      expect(esMesasOp(mesas.datos)).toBe(true);
    }
    const comandas = await op.servicio.comandas(null);
    if (!comandas.sinCambios) {
      ok('ComandasOp', comandas.datos);
      ok('ComandaOp', await op.servicio.atenderComanda(comandas.datos.comandas[0]!.id));
      ok('LlamadaOp', await op.servicio.atenderLlamada(comandas.datos.llamadas[0]!.id));
    }
    ok('MesaDetalleOp', await op.servicio.mesa(idMesa(3)));
    ok('PlatilloOp', (await op.servicio.platillos(''))[0]);
    ok('ResumenTurno', await op.servicio.resumen());
  });

  it('los mensajes de la línea del personal cumplen MensajeLinea', async () => {
    const op = crearServicioOpSimulado();
    const f = op.servicio.abrirLinea();
    await new Promise((r) => setTimeout(r, 5));
    op.linea.avisar();
    const comprobar = validador('MensajeLinea');
    expect(op.linea.enviados().length).toBeGreaterThan(1);
    for (const m of op.linea.enviados()) expect(comprobar(m).valido).toBe(true);
    f.close();
  });
});

describe('cliente de /api/v1/op', () => {
  const mesas = async () => {
    const r = await crearServicioOpSimulado().servicio.mesas(null);
    return r.sinCambios ? null : r.datos;
  };

  it('pide GET /op/mesas con la cookie del propio origen, sin Authorization, y manda sólo su ETag', async () => {
    const buscar = vi.fn(async () => json(await mesas(), 200, { ETag: '"m1"' }));
    const servicio = crearServicioOp(buscar as unknown as typeof fetch);
    const r = await servicio.mesas('"previo"');
    expect(r.sinCambios).toBe(false);
    const [url, init] = buscar.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v1/op/mesas');
    expect(init.credentials).toBe('same-origin');
    const cabeceras = init.headers as Record<string, string>;
    expect(cabeceras.Authorization).toBeUndefined();
    expect(cabeceras['If-None-Match']).toBe('"previo"');
    // Sin ETag propio no se manda cabecera alguna.
    await servicio.mesas(null);
    expect(((buscar.mock.calls[1] as unknown as [string, RequestInit])[1].headers as Record<string, string>)['If-None-Match']).toBeUndefined();
  });

  it('un 304 es «sin cambios» y un 401 es un error del dominio', async () => {
    const servicio = (r: Response) => crearServicioOp((async () => r) as unknown as typeof fetch);
    expect(await servicio(new Response(null, { status: 304 })).mesas('"m1"')).toEqual({ sinCambios: true });
    const error = { error: { codigo: 'NO_AUTENTICADO', mensaje: 'x', detalles: {}, request_id: 'r' } };
    await expect(servicio(json(error, 401)).mesas(null)).rejects.toMatchObject({ estado: 401, codigo: 'NO_AUTENTICADO' });
    await expect(servicio(new Response('<html>borde</html>', { status: 200 })).mesas(null)).rejects.toMatchObject({ codigo: 'RESPUESTA_INVALIDA' });
    await expect(servicio(json({ mesas: 3 })).mesas(null)).rejects.toMatchObject({ codigo: 'RESPUESTA_INVALIDA' });
  });

  it('el PIN viaja sólo en el cuerpo de POST /op/entrar; ni en la URL ni en cabeceras', async () => {
    const sesion = (await crearServicioOpSimulado().servicio.entrar(SLUG_SIMULADO, '00000000-0000-4000-8000-0d0000000001', PIN_SIMULADO));
    const buscar = vi.fn(async () => json(sesion));
    await crearServicioOp(buscar as unknown as typeof fetch).entrar('la-ceiba', 'p1', '123456');
    const [url, init] = buscar.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v1/op/entrar');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ slug: 'la-ceiba', personal_id: 'p1', pin: '123456' });
    expect(JSON.stringify(init.headers)).not.toContain('123456');
  });

  it('los ids se codifican y las acciones usan las rutas del contrato', async () => {
    const buscar = vi.fn(async () => new Response(null, { status: 204 }));
    const servicio = crearServicioOp(buscar as unknown as typeof fetch);
    await servicio.mesa('../x?y=1').catch(() => undefined);
    await servicio.atenderComanda('a/b').catch(() => undefined);
    await servicio.platillos('poz ole').catch(() => undefined);
    const urls = buscar.mock.calls.map((c) => (c as unknown as [string])[0]);
    expect(urls).toEqual(['/api/v1/op/mesas/..%2Fx%3Fy%3D1', '/api/v1/op/comandas/a%2Fb/atender', '/api/v1/op/platillos?q=poz%20ole']);
  });

  it('salir acepta el 204 sin cuerpo y propaga los demás errores', async () => {
    await expect(crearServicioOp((async () => new Response(null, { status: 204 })) as unknown as typeof fetch).salir()).resolves.toBeUndefined();
    const mal = json({ error: { codigo: 'ERROR_INTERNO', mensaje: 'x', detalles: {}, request_id: 'r' } }, 500);
    await expect(crearServicioOp((async () => mal) as unknown as typeof fetch).salir()).rejects.toMatchObject({ estado: 500 });
  });
});

describe('la versión de /op/mesas del mock sigue a la del servidor real (T-3.4)', () => {
  it('cambia con cada comanda y llamada pendiente, y no con un agotado', async () => {
    const op = crearServicioOpSimulado();
    const v0 = op.etagMesas();
    const a = op.crearComanda(3);
    const b = op.crearComanda(3);
    const v1 = op.etagMesas();
    expect(v1).not.toBe(v0);
    await op.servicio.atenderComanda(a.id);
    const v2 = op.etagMesas();
    expect(v2).not.toBe(v1);
    await op.servicio.servirComanda(a.id);
    const v3 = op.etagMesas();
    expect(v3).not.toBe(v2);
    const l = op.crearLlamada(2);
    const v4 = op.etagMesas();
    expect(v4).not.toBe(v3);
    await op.servicio.atenderLlamada(l.id);
    expect(op.etagMesas()).not.toBe(v4);
    const v5 = op.etagMesas();
    await op.servicio.marcarDisponible(op.platillos[0]!.id, false);
    expect(op.etagMesas()).toBe(v5);
    // La comanda `b` sigue pendiente: sigue contando.
    await op.servicio.atenderComanda(b.id);
    expect(op.etagMesas()).not.toBe(v5);
  });
});
