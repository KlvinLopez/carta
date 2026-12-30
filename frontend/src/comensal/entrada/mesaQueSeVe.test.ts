/** AC-34.7: qué sale de verdad por la red en cada escritura, con los clientes de siempre sobre un `fetch` que sólo mira. */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { crearServicioCuenta } from '../cuenta/servicioCuenta';
import { crearServicioOrden } from '../orden/servicioOrden';
import { conLaMesaQueSeVe, DE_LA_CUENTA, DE_LA_ENTRADA, DE_LA_ORDEN, loQueNoSalio, type EnDuda, type EnEspera, type MesaCambiada } from './mesaQueSeVe';
import { PLAZO_DE_REPETIR_MS } from './repetirCambio';
import { crearServicioEntrada } from './servicio';

afterEach(() => vi.useRealTimers());

const SESION = '00000000-0000-4000-8000-000000000300';
const contesta = (estado: number, codigo: string) => new Response(JSON.stringify({ error: { codigo, mensaje: 'x', detalles: null }, request_id: 'r' }), { status: estado, headers: { 'Content-Type': 'application/json' } });

/** Los argumentos de cada método, sin el último: el de la mesa lo pone el decorador. */
const ARGUMENTOS: Record<string, unknown[]> = {
  agregar: ['p1', 1, null, 'clave'],
  cambiar: ['i1', { cantidad: 2 }],
  quitar: ['i1'],
  confirmar: ['clave'],
  noVoyAPedir: ['clave'],
  llamarMesero: ['clave'],
  cerrar: [100, null],
  cambiarPropina: [100],
  tomarCuenta: ['m1', 100],
  noLoConozco: ['m1'],
  cambiarAlias: ['Regina'],
};

function conRed(responde: () => Response | Error = () => contesta(422, 'PAYLOAD_INVALIDO')) {
  const pedidas: { metodo: string; ruta: string; cabeceras: Headers }[] = [];
  const buscar = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    pedidas.push({ metodo: init?.method ?? 'GET', ruta: String(url).replace('/api/v1/p', ''), cabeceras: new Headers(init?.headers) });
    const r = responde();
    if (r instanceof Error) throw r;
    return r;
  }) as unknown as typeof fetch;
  const cambios: MesaCambiada[] = [];
  const enDuda: EnDuda = new Map();
  const de = (sesion: string | null) => ({
    orden: conLaMesaQueSeVe(crearServicioOrden(buscar), DE_LA_ORDEN, sesion, enDuda, (c) => cambios.push(c)),
    cuenta: conLaMesaQueSeVe(crearServicioCuenta(buscar), DE_LA_CUENTA, sesion, enDuda, (c) => cambios.push(c)),
    entrada: conLaMesaQueSeVe(crearServicioEntrada(buscar), DE_LA_ENTRADA, sesion, enDuda, (c) => cambios.push(c)),
  });
  return { pedidas, cambios, enDuda, de };
}
const TABLAS = { orden: DE_LA_ORDEN, cuenta: DE_LA_CUENTA, entrada: DE_LA_ENTRADA };
const deLaTabla = (escribe: boolean) => (['orden', 'cuenta', 'entrada'] as const).flatMap((s) => Object.entries(TABLAS[s]).filter(([, e]) => (e !== null) === escribe).map(([metodo]) => [s, metodo] as const));
const llamar = (servicio: object, metodo: string, ...a: unknown[]) => (servicio as Record<string, (...x: unknown[]) => Promise<unknown>>)[metodo]!(...a);

describe('la cabecera `X-Carta-Sesion` (AC-34.7)', () => {
  // @ac AC-34.7
  it('va en las quince escrituras de la mesa, cada una por su ruta', async () => {
    const { pedidas, de } = conRed();
    for (const [s, metodo] of deLaTabla(true)) await llamar(de(SESION)[s], metodo, ...(s === 'entrada' && metodo === 'agregar' ? [] : (ARGUMENTOS[metodo] ?? []))).catch(() => undefined);
    expect(pedidas.map((p) => p.cabeceras.get('X-Carta-Sesion'))).toEqual(Array(15).fill(SESION));
    expect(new Set(pedidas.map((p) => `${p.metodo} ${p.ruta}`)).size).toBe(15);
    expect(pedidas.every((p) => p.metodo !== 'GET')).toBe(true);
  });

  // @ac AC-34.7
  it('sin mesa a la vista no va, y lo que no escribe en ella tampoco la lleva', async () => {
    const { pedidas, de } = conRed();
    await de(null).orden.confirmar('clave').catch(() => undefined);
    const con = de(SESION);
    await con.entrada.ver('codigo').catch(() => undefined);
    await con.entrada.estado(null).catch(() => undefined);
    await con.cuenta.obtener(null).catch(() => undefined);
    await con.entrada.unirse({ codigo: 'c', cifras: '123456', minutosMenu: 0, orden: [] }, 'clave').catch(() => undefined);
    expect(pedidas).toHaveLength(5);
    expect(pedidas.filter((p) => p.cabeceras.has('X-Carta-Sesion'))).toEqual([]);
  });
});

describe('si se sabe que no se hizo (AC-34.7)', () => {
  const NO_VIGENTE = () => contesta(409, 'SESION_NO_VIGENTE');
  /** Un intento que acaba en `primero` y, después, el mismo con el pase ya de otra mesa. */
  async function despuesDe(primero: () => Response | Error, otro = false) {
    let responde = primero;
    const { cambios, de } = conRed(() => responde());
    const { orden } = de(SESION);
    await orden.cambiar('i1', { cantidad: 2 }).catch(() => undefined);
    responde = NO_VIGENTE;
    await expect(orden.cambiar(otro ? 'i2' : 'i1', { cantidad: 2 })).rejects.toBeInstanceOf(ErrorApi);
    return cambios;
  }

  // @ac AC-34.7
  it.each<[string, () => Response | Error, boolean]>([
    ['sin red', () => new TypeError('Failed to fetch'), false],
    ['con un 500', () => contesta(500, 'ERROR_INTERNO'), false],
    ['con un 503', () => contesta(503, 'SERVICIO_OCUPADO'), false],
    ['con una respuesta a medias', () => new Response('{', { status: 200 }), false],
    ['con un «no» que no es de Carta', () => new Response('<h1>Forbidden</h1>', { status: 403, headers: { 'Content-Type': 'text/html' } }), false],
    ['con un 408 que no es de Carta', () => new Response('<h1>Request Timeout</h1>', { status: 408, headers: { 'Content-Type': 'text/html' } }), false],
    ['con un «no»', () => contesta(409, 'ORDEN_BLOQUEADA'), true],
    ['con el límite', () => contesta(429, 'DEMASIADAS_PETICIONES'), true],
    ['sin pase', () => contesta(401, 'TOKEN_EXPIRADO'), true],
  ])('repetido después de quedarse %s', async (_, primero, noSeHizo) => {
    expect(await despuesDe(primero)).toEqual([{ sesion: SESION, noSeHizo }]);
  });

  // @ac AC-34.7
  it('la duda de un platillo no es la de otro', async () => {
    expect(await despuesDe(() => new TypeError('Failed to fetch'), true)).toEqual([{ sesion: SESION, noSeHizo: true }]);
  });

  /** «Llamar al mesero» sin respuesta y, `ms` después, otro toque con el pase ya de otra mesa. */
  async function llamarOtraVez(ms: number, clave: string) {
    let responde: () => Response | Error = () => new TypeError('Failed to fetch');
    const { cambios, de } = conRed(() => responde());
    const { orden } = de(SESION);
    await orden.llamarMesero('clave-1').catch(() => undefined);
    vi.setSystemTime(Date.now() + ms);
    responde = NO_VIGENTE;
    await orden.llamarMesero(clave).catch(() => undefined);
    return cambios.map((c) => c.noSeHizo);
  }

  // @ac AC-34.7
  it.each<[EnEspera, EnEspera]>([
    [['agregar', 'p1', 1, null, 'c1'], ['agregar', 'p1', 1, null, 'c2']],
    [['cambiar', 'i1'], ['cambiar', 'i2']],
    [['quitar', 'i1'], ['quitar', 'i2']],
    [['confirmar', 'c1'], ['confirmar', 'c2']],
    [['noVoyAPedir', 'c1'], ['noVoyAPedir', 'c2']],
    [['confirmar', 'c1'], ['noVoyAPedir', 'c1']], // la huella lleva el método
    [['deshacer'], ['cerrar']],
    [['cerrar'], ['deshacer']],
  ])('lo que esperaba turno y no salió, %j: sólo se duda si es lo mismo que se quedó sin respuesta', async (espera, otra) => {
    const { enDuda, de } = conRed(() => new TypeError('Failed to fetch'));
    expect(loQueNoSalio(SESION, enDuda, espera)).toEqual({ sesion: SESION, noSeHizo: true });
    const [metodo, ...argumentos] = espera;
    await llamar(de(SESION)[metodo === 'cerrar' ? 'cuenta' : 'orden'], metodo, ...argumentos).catch(() => undefined);
    expect(loQueNoSalio(SESION, enDuda, espera).noSeHizo).toBe(false);
    expect(loQueNoSalio(SESION, enDuda, otra).noSeHizo).toBe(true);
    expect(loQueNoSalio('otra-sesion', enDuda, espera).noSeHizo).toBe(true);
  });

  // @ac AC-34.7
  it('una respuesta quita la duda, también si es que sí: lo que no se hace después no se hizo', async () => {
    let responde: () => Response | Error = () => new TypeError('Failed to fetch');
    const { cambios, enDuda, de } = conRed(() => responde());
    const confirmar = () => de(SESION).orden.confirmar('clave-1').catch(() => undefined);
    await confirmar();
    expect(enDuda.size).toBe(1);
    responde = () => new Response(JSON.stringify({ id: 'o', estado: 'confirmada', items: [], subtotal: 0 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    await confirmar();
    responde = () => contesta(409, 'SESION_NO_VIGENTE');
    await confirmar();
    expect(cambios).toEqual([{ sesion: SESION, noSeHizo: true }]);
  });

  // @ac AC-34.7
  it('con clave, la duda es de ese intento: dura lo que dure la clave, y otra clave ya es otro toque', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    expect(await llamarOtraVez(600_000, 'clave-1')).toEqual([false]);
    expect(await llamarOtraVez(1_000, 'clave-2')).toEqual([true]);
  });

  // @ac AC-34.7
  it.each([
    [PLAZO_DE_REPETIR_MS - 1, false],
    [PLAZO_DE_REPETIR_MS, true],
    [-PLAZO_DE_REPETIR_MS, true], // el reloj del teléfono se movió hacia atrás
  ])('sin clave, dura lo que una repetición: a los %i ms «no se hizo» es %s', async (ms, noSeHizo) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    let responde: () => Response | Error = () => new TypeError('Failed to fetch');
    const { cambios, de } = conRed(() => responde());
    const { orden } = de(SESION);
    await orden.cambiar('i1', { cantidad: 2 }).catch(() => undefined);
    vi.setSystemTime(Date.now() + ms);
    responde = NO_VIGENTE;
    await orden.cambiar('i1', { cantidad: 2 }).catch(() => undefined);
    expect(cambios).toEqual([{ sesion: SESION, noSeHizo }]);
  });
});
