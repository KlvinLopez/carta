import { describe, expect, it, vi } from 'vitest';

import type { ServicioOp } from './servicio';

import { ErrorApi } from '../compartido/http';
import { validador } from '../admin/gestion/utilesContrato';
import { BLOQUES_ROTOS } from '../compartido/textos/bloquesDePrueba';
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
    for (const p of await op.servicio.platillos('')) ok('PlatilloOp', p);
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

describe('el aviso de privacidad del personal (T-4.115)', () => {
  // @ac AC-49.13
  it('el corto y el completo del mock cumplen el contrato, y el completo se pide por su ruta', async () => {
    const op = crearServicioOpSimulado({ avisoDelEquipo: true });
    const lista = await op.servicio.personal(SLUG_SIMULADO);
    const completo = await op.servicio.avisoPersonal(SLUG_SIMULADO);
    for (const [nombre, valor] of [['PersonalDelRestaurante', lista], ['AvisoPersonal', completo]] as const) {
      const r = validador(nombre)(valor);
      expect(r.valido, `${nombre}: ${r.errores}`).toBe(true);
    }
    const buscar = vi.fn(async () => json(completo));
    await crearServicioOp(buscar as unknown as typeof fetch).avisoPersonal('la-ceiba');
    const [url, init] = buscar.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v1/op/personal/la-ceiba/aviso');
    expect(init.method).toBe('GET');
  });

  // @ac AC-49.13
  it.each([
    { version: 1 },
    { version: 1, en_revision: false, bloques: 'no' },
    'texto',
    7,
    ...BLOQUES_ROTOS.map(([, bloques]) => ({ version: 1, en_revision: false, bloques })),
  ])(
    'un aviso que no se entiende (%o) se quita y la lista de nombres sale igual',
    async (aviso) => {
      const personas = [{ id: '1', nombre: 'Marisol' }];
      const buscar = vi.fn(async () => json({ restaurante_nombre: 'La Ceiba', personas, aviso }));
      const lista = await crearServicioOp(buscar as unknown as typeof fetch).personal('la-ceiba');
      expect(lista).toEqual({ restaurante_nombre: 'La Ceiba', personas });
    },
  );

  // @ac AC-49.13
  it('un completo con un bloque roto es un fallo de lectura, no algo que se pinta', async () => {
    const buscar = vi.fn(async () => json({ version: 1, en_revision: false, bloques: [{ tipo: 'parrafo' }] }));
    await expect(crearServicioOp(buscar as unknown as typeof fetch).avisoPersonal('la-ceiba')).rejects.toBeInstanceOf(ErrorApi);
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

  // @ac AC-40.2
  it('dice la versión que espera en X-Carta-Version y devuelve de cuál son las comandas, con 200 y con 304', async () => {
    const respuestas = [
      json(await mesas(), 200, { ETag: '"m2"' }),
      json({ comandas: [], llamadas: [] }, 200, { ETag: '"c2"', 'X-Carta-Version': '"m2"' }),
      new Response(null, { status: 304, headers: { 'X-Carta-Version': '"m3"' } }),
      new Response(null, { status: 304 }),
    ];
    const buscar = vi.fn(async () => respuestas.shift()!);
    const servicio = crearServicioOp(buscar as unknown as typeof fetch);
    await servicio.mesas('"m1"', undefined, '"m2"');
    expect(await servicio.comandas(null, undefined, '"m2"')).toMatchObject({ sinCambios: false, version: '"m2"' });
    expect(await servicio.comandas('"c2"', undefined, null)).toMatchObject({ sinCambios: true, version: '"m3"' });
    expect((await servicio.comandas('"c2"')).version).toBeUndefined(); // un servidor de antes; ni la de la respuesta anterior
    const mandadas = (buscar.mock.calls as unknown as [string, RequestInit][]).map(([, i]) => (i.headers as Record<string, string>)['X-Carta-Version']);
    expect(mandadas).toEqual(['"m2"', '"m2"', undefined, undefined]);
    // Nunca en `If-None-Match`: con la anunciada, un 304 dejaría en pantalla lo de antes.
    expect((buscar.mock.calls[0] as unknown as [string, RequestInit])[1].headers).toMatchObject({ 'If-None-Match': '"m1"' });
  });

  // @ac AC-40.2
  // @ac AC-13.4
  it('la hora y la versión son las de su propia respuesta, aunque otra petición conteste mientras baja el cuerpo', async () => {
    const simulado = crearServicioOpSimulado();
    const comanda = simulado.crearComanda(2);
    let soltar = () => {};
    const lento = new Promise<void>((r) => (soltar = r));
    const buscar = async (url: string) => {
      if (url.endsWith('/atender')) return json(comanda, 200, { Date: 'Fri, 25 Dec 2026 12:00:09 GMT' });
      const r = json({ comandas: [comanda], llamadas: [] }, 200, { ETag: '"c2"', 'X-Carta-Version': '"m2"', Date: 'Fri, 25 Dec 2026 12:00:00 GMT' });
      const cuerpo = r.json.bind(r);
      r.json = async () => (await lento, cuerpo());
      return r;
    };
    const servicio = crearServicioOp(buscar as unknown as typeof fetch);
    const leyendo = servicio.comandas(null, undefined, '"m2"');
    await servicio.atenderComanda(comanda.id);
    soltar();
    expect(await leyendo).toMatchObject({ sinCambios: false, version: '"m2"', fecha: Date.parse('Fri, 25 Dec 2026 12:00:00 GMT') });
  });

  it('un 304 es «sin cambios» y un 401 es un error del dominio', async () => {
    const servicio = (r: Response) => crearServicioOp((async () => r) as unknown as typeof fetch);
    expect(await servicio(new Response(null, { status: 304 })).mesas('"m1"')).toEqual({ sinCambios: true, fecha: null });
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

  // @ac AC-47.19
  it('los alérgenos y qué lleva pueden no venir (servidor de antes); con otra forma la respuesta no se cree', async () => {
    const base = { id: 'p', nombre: 'Mole', disponible: true };
    const con = (extra: object) => crearServicioOp((async () => json([{ ...base, ...extra }])) as unknown as typeof fetch).platillos('');
    for (const bien of [{}, { alergenos: null, que_lleva: null }, { alergenos: [], que_lleva: 'chile' }, { alergenos: ['gluten'] }]) await expect(con(bien)).resolves.toHaveLength(1);
    for (const mal of [{ alergenos: 'gluten' }, { alergenos: [1] }, { alergenos: { gluten: true } }, { que_lleva: ['chile'] }]) await expect(con(mal)).rejects.toBeInstanceOf(ErrorApi);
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

describe('la hora del servidor (cabecera Date) para el semáforo', () => {
  // @ac AC-30.6
  it('GET /op/mesas devuelve la hora del servidor, con 200 y con 304; sin cabecera o ilegible, null', async () => {
    const fecha = 'Sun, 13 Dec 2026 22:00:00 GMT';
    const con200 = crearServicioOp((async () => json(await crearServicioOpSimulado().servicio.mesas(null).then((r) => (r.sinCambios ? null : r.datos)), 200, { Date: fecha })) as unknown as typeof fetch);
    expect(await con200.mesas(null)).toMatchObject({ fecha: Date.parse(fecha) });
    const con304 = crearServicioOp((async () => new Response(null, { status: 304, headers: { Date: fecha } })) as unknown as typeof fetch);
    expect(await con304.mesas('"m"')).toEqual({ sinCambios: true, fecha: Date.parse(fecha) });
    const rota = crearServicioOp((async () => new Response(null, { status: 304, headers: { Date: 'no es una fecha' } })) as unknown as typeof fetch);
    expect(await rota.mesas('"m"')).toEqual({ sinCambios: true, fecha: null });
    const sin = crearServicioOp((async () => new Response(null, { status: 304 })) as unknown as typeof fetch);
    expect(await sin.mesas('"m"')).toEqual({ sinCambios: true, fecha: null });
  });
});

describe('las 14 acciones sobre la mesa: método, URL y cuerpo exactos', () => {
  const S = '00000000-0000-4000-8000-0000000f0002';
  const M = idMesa(2);
  const X = '00000000-0000-4000-8000-000000110001';
  const casos: [string, (s: ServicioOp) => Promise<unknown>, string, unknown][] = [
    ['cerrarCuentasMesa', (s) => s.cerrarCuentasMesa(M, S), `/mesas/${M}/cuentas/cerrar`, { sesion_id: S }],
    ['mesaLimpia', (s) => s.mesaLimpia(M, S), `/mesas/${M}/limpia`, { sesion_id: S }],
    ['reabrirMesa', (s) => s.reabrirMesa(M, S), `/mesas/${M}/reabrir`, { sesion_id: S }],
    ['liberar sin cargos', (s) => s.liberar(M, S, false), `/mesas/${M}/liberar`, { sesion_id: S, con_cargos: false }],
    ['liberar con cargos', (s) => s.liberar(M, S, true), `/mesas/${M}/liberar`, { sesion_id: S, con_cargos: true }],
    ['todoBien', (s) => s.todoBien(M, S), `/mesas/${M}/todo-bien`, { sesion_id: S }],
    ['mandarRonda', (s) => s.mandarRonda(M, S), `/mesas/${M}/mandar-ronda`, { sesion_id: S }],
    ['cerrar la entrada', (s) => s.cambiarEntrada(M, S, true), `/mesas/${M}/entrada`, { sesion_id: S, cerrada: true }],
    ['abrir la entrada', (s) => s.cambiarEntrada(M, S, false), `/mesas/${M}/entrada`, { sesion_id: S, cerrada: false }],
    ['cerrarCuenta', (s) => s.cerrarCuenta(X, S), `/miembros/${X}/cuenta/cerrar`, { sesion_id: S }],
    ['reabrirCuenta', (s) => s.reabrirCuenta(X, S), `/miembros/${X}/cuenta/reabrir`, { sesion_id: S }],
    ['validarPago', (s) => s.validarPago(X, S, 52800), `/miembros/${X}/pago/validar`, { sesion_id: S, total_visto_centavos: 52800 }],
    ['quitar', (s) => s.quitar(X, S), `/miembros/${X}/quitar`, { sesion_id: S }],
    ['perdioSuLugar', (s) => s.perdioSuLugar(X, S), `/miembros/${X}/flotante`, { sesion_id: S }],
    ['pasarCuenta', (s) => s.pasarCuenta(X, S, M), `/miembros/${X}/pasar-cuenta`, { sesion_id: S, destino_miembro_id: M }],
    ['cancelarItem', (s) => s.cancelarItem(X, S), `/items/${X}/cancelar`, { sesion_id: S }],
  ];
  it.each(casos)('%s', async (_nombre, llamar, ruta, cuerpo) => {
    const op = crearServicioOpSimulado();
    const detalle = await op.servicio.mesa(M);
    const buscar = vi.fn(async () => json(detalle));
    await llamar(crearServicioOp(buscar as unknown as typeof fetch));
    expect(buscar).toHaveBeenCalledTimes(1);
    const [url, init] = buscar.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`/api/v1/op${ruta}`);
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('same-origin');
    expect(init.body === undefined ? undefined : JSON.parse(String(init.body))).toEqual(cuerpo);
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  // T-4.26 (Spec 004, A14): aprobar y rechazar solicitudes de entrada salieron con sus rutas; nada las sustituye.
  it('el cliente tiene exactamente estos métodos: ninguno sobre solicitudes', () => {
    const metodos = Object.keys(crearServicioOp((async () => json({})) as unknown as typeof fetch)).sort();
    expect(metodos).toEqual(
      [
        'personal', 'avisoPersonal', 'entrar', 'salir', 'mesas', 'comandas', 'mesa', 'atenderComanda', 'servirComanda', 'atenderLlamada', 'platillos',
        'marcarDisponible', 'resumen', 'pedirCodigoAparato', 'consultarCodigoAparato', 'mirarPase', 'canjearPase', 'abrirLinea', 'darEntrada',
        // Las 14 acciones de arriba.
        'cerrarCuentasMesa', 'mesaLimpia', 'reabrirMesa', 'liberar', 'todoBien', 'mandarRonda', 'cambiarEntrada',
        'cerrarCuenta', 'reabrirCuenta', 'validarPago', 'quitar', 'perdioSuLugar', 'pasarCuenta', 'cancelarItem',
      ].sort(),
    );
    expect(metodos.filter((m) => /solicitud|aprobar|rechazar/i.test(m))).toEqual([]);
  });
});

describe('cada respuesta de las acciones del mock cumple MesaDetalleOp', () => {
  it('las 14 acciones, en un orden que el ciclo admite', async () => {
    const op = crearServicioOpSimulado({ rol: 'capitan' });
    const ids = op.abrirMesa(2, [
      { alias: 'Ana', orden: 'lista', consumo: 14500 },
      { alias: 'Beto', consumo: 14500 },
      { alias: 'Carla', consumo: 14500 },
      { alias: 'Dani' },
      { alias: 'Eva', consumo: 14500 },
    ]);
    op.crearComanda(2);
    op.miembros[idMesa(2)]![0]!.orden = 'lista'; // Ana confirma la segunda ronda, que `mandarRonda` saca más abajo
    const sesion = op.mesas[1]!.sesion_id!;
    const s = op.servicio;
    const ok = (nombre: string, valor: unknown) => {
      const r = validador('MesaDetalleOp')(valor);
      expect(r.valido, `${nombre}: ${r.errores}`).toBe(true);
    };
    ok('todoBien', await s.todoBien(idMesa(2), sesion));
    ok('cambiarEntrada', await s.cambiarEntrada(idMesa(2), sesion, true));
    ok('cancelarItem', await s.cancelarItem(op.comandas[0]!.por_comensal[0]!.items[0]!.item_id, sesion));
    ok('mandarRonda', await s.mandarRonda(idMesa(2), sesion));
    ok('quitar', await s.quitar(ids[3]!.id, sesion));
    ok('pasarCuenta', await s.pasarCuenta(ids[2]!.id, sesion, ids[1]!.id));
    ok('perdioSuLugar', await s.perdioSuLugar(ids[4]!.id, sesion));
    ok('cerrarCuenta', await s.cerrarCuenta(ids[0]!.id, sesion));
    ok('reabrirCuenta', await s.reabrirCuenta(ids[0]!.id, sesion));
    ok('liberar', await op.comoDueno(() => s.liberar(idMesa(2), sesion, true)));
    // Una mesa nueva para el resto.
    op.abrirMesa(3, [{ alias: 'Ana', consumo: 14500 }, { alias: 'Beto', consumo: 14500 }]);
    const s3 = op.mesas[2]!.sesion_id!;
    ok('cerrarCuentasMesa', await s.cerrarCuentasMesa(idMesa(3), s3));
    ok('reabrirMesa', await s.reabrirMesa(idMesa(3), s3));
    ok('cerrarCuentasMesa', await s.cerrarCuentasMesa(idMesa(3), s3));
    for (const m of op.miembros[idMesa(3)]!) ok('validarPago', await s.validarPago(m.id, s3, m.cuenta.total_a_cobrar_centavos));
    ok('mesaLimpia', await s.mesaLimpia(idMesa(3), s3));
  });
});
