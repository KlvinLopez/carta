import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { validador } from '../../admin/gestion/utilesContrato';
import { ErrorApi } from '../../compartido/http';
import { BLOQUES_ROTOS } from '../../compartido/textos/bloquesDePrueba';
import { crearTextosSimulados, SIN_TEXTOS, TEXTOS_PUBLICADOS } from '../../mocks/textosSimulados';
import { crearPedirTextos } from './servicioTextos';
import { CLAVE_AVISO, crearAlmacenAviso, type PedirTextos } from './textosDelComensal';

const sinRed = () => new ErrorApi(0, 'SIN_RED', 'm', {}, 'req', null);
const servidor = (estado: number, reintentarEn: number | null = null) => new ErrorApi(estado, 'X', 'm', {}, 'req', reintentarEn);
const nuncaLaReal: PedirTextos = () => Promise.reject(new Error('la prueba pone la suya'));

const avanzar = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** Arranca y deja contestada la primera petición. */
async function conPrimera(r: Parameters<ReturnType<typeof crearTextosSimulados>['contestar']>[0], visto: number | null = null) {
  const s = crearTextosSimulados({ visto });
  s.textos.pedir(nuncaLaReal);
  await avanzar(0);
  s.contestar(r);
  await avanzar(0);
  abiertos.push(s.textos);
  return s;
}

let abiertos: { detener(): void }[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, 'random').mockReturnValue(0.5); // sin azar: la espera es la del medio
});
afterEach(() => {
  abiertos.forEach((t) => t.detener());
  abiertos = [];
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('los textos legales llegan al teléfono (AC-49.5, AC-49.11)', () => {
  it('el simulado cumple el contrato', () => {
    const validar = validador('TextosComensal');
    for (const r of [TEXTOS_PUBLICADOS, SIN_TEXTOS]) expect(validar(r)).toEqual({ valido: true, errores: '[]' });
  });

  it('nadie pide nada hasta que una pantalla lo dice, y pedirlos dos veces es una petición', async () => {
    const s = crearTextosSimulados();
    abiertos.push(s.textos);
    await avanzar(120_000);
    expect(s.peticiones()).toBe(0);
    s.textos.pedir(nuncaLaReal);
    s.textos.pedir(nuncaLaReal);
    await avanzar(0);
    expect(s.peticiones()).toBe(1);
    expect(s.textos.leer()).toEqual({ publicados: null, aviso: { estado: 'no_se_sabe' } });
  });

  // @ac AC-49.5
  it.each([
    ['publicados: false', SIN_TEXTOS],
    ['el 404 de Carta: un servidor de antes no conoce la ruta', new ErrorApi(404, 'RECURSO_NO_ENCONTRADO', 'm', {}, 'req', null)],
  ])('%s es que no, y no se vuelve a preguntar', async (_nombre, r) => {
    const s = await conPrimera(r);
    expect(s.textos.leer()).toEqual({ publicados: null, aviso: { estado: 'no_hace_falta' } });
    window.dispatchEvent(new Event('online'));
    await avanzar(10 * 60_000);
    s.textos.pedir(nuncaLaReal);
    await avanzar(0);
    expect(s.peticiones()).toBe(1);
    s.textos.ensenado();
    expect(s.guardado()).toBeNull(); // sin publicar no se anota nada en el teléfono
  });

  // @ac AC-49.11
  it('publicados y sin verlos: se pinta el aviso sin el título del archivo, y no se vuelve a preguntar', async () => {
    const s = await conPrimera(TEXTOS_PUBLICADOS);
    const { publicados, aviso } = s.textos.leer();
    expect(aviso).toEqual({ estado: 'por_ensenar' });
    expect(publicados).toMatchObject({ enRevision: false, version: 3, alUnirse: TEXTOS_PUBLICADOS.al_unirse, bajoLaNota: TEXTOS_PUBLICADOS.bajo_la_nota });
    expect(publicados!.aviso).toEqual(TEXTOS_PUBLICADOS.aviso!.bloques.slice(1));
    await avanzar(10 * 60_000);
    expect(s.peticiones()).toBe(1);
  });

  // @ac AC-49.11
  it.each([
    ['sin red', sinRed()],
    ['un 503', servidor(503)],
    ['un 404 que no es de Carta (el de un proxy, sin su envoltura)', servidor(404)],
    ['algo que no es un error de la API', new TypeError('x')],
  ])('%s no dice nada: se sigue sin saber y se repite solo, cada vez más despacio', async (_nombre, error) => {
    const s = await conPrimera(error);
    expect(s.textos.leer().aviso).toEqual({ estado: 'no_se_sabe' });
    await avanzar(7_900);
    expect(s.peticiones()).toBe(1);
    await avanzar(200);
    expect(s.peticiones()).toBe(2);
    s.contestar(error);
    await avanzar(15_900);
    expect(s.peticiones()).toBe(2);
    await avanzar(200);
    expect(s.peticiones()).toBe(3);
    s.contestar(TEXTOS_PUBLICADOS);
    await avanzar(0);
    expect(s.textos.leer().aviso).toEqual({ estado: 'por_ensenar' });
  });

  // @ac AC-49.11
  it('tras un 429 con `Retry-After` no se adelanta: ni con el reloj ni porque vuelva la red', async () => {
    const s = await conPrimera(servidor(429, 40));
    window.dispatchEvent(new Event('online'));
    await avanzar(39_900);
    expect(s.peticiones()).toBe(1);
    await avanzar(10_000);
    expect(s.peticiones()).toBe(2);
  });

  // @ac AC-49.11
  it('si lo que faltaba era la red, en cuanto vuelve se piden; también si volvió con la petición en camino', async () => {
    const s = await conPrimera(sinRed());
    window.dispatchEvent(new Event('online'));
    await avanzar(0);
    expect(s.peticiones()).toBe(2);
    window.dispatchEvent(new Event('online'));
    s.contestar(sinRed());
    await avanzar(0);
    expect(s.peticiones()).toBe(3);
  });

  it('con la página oculta no se piden', async () => {
    const s = await conPrimera(sinRed());
    const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    await avanzar(5 * 60_000);
    expect(s.peticiones()).toBe(1);
    visible.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await avanzar(1_000);
    expect(s.peticiones()).toBe(2);
  });

  it('contestado, o detenido, no queda temporizador ni oyente', async () => {
    await conPrimera(TEXTOS_PUBLICADOS);
    expect(vi.getTimerCount()).toBe(0);
    const s = await conPrimera(sinRed());
    s.textos.detener();
    window.dispatchEvent(new Event('online'));
    await avanzar(120_000);
    expect(s.peticiones()).toBe(1);
  });
});

describe('que ya se le enseñó se recuerda en el teléfono (AC-49.11)', () => {
  // @ac AC-49.11
  it('se guarda la versión y nada más; quien vuelve con esa versión ya la vio, con otra no', async () => {
    const s = await conPrimera(TEXTOS_PUBLICADOS);
    s.textos.ensenado();
    expect(s.textos.leer().aviso).toEqual({ estado: 'ensenado', version: 3 });
    expect(s.guardado()).toBe('3');
    expect((await conPrimera(TEXTOS_PUBLICADOS, 3)).textos.leer().aviso).toEqual({ estado: 'ensenado', version: 3 });
    expect((await conPrimera(TEXTOS_PUBLICADOS, 2)).textos.leer().aviso).toEqual({ estado: 'por_ensenar' });
  });

  it('sin poder escribir en el teléfono vale para esta página; lo que no es una versión no cuenta', async () => {
    const roto = crearAlmacenAviso(() => {
      throw new Error('modo privado');
    });
    expect(roto.leer()).toBeNull();
    expect(() => roto.guardar(3)).not.toThrow();
    for (const crudo of ['', '0', 'x', '-1', '1.5', '{"v":1}']) {
      expect(crearAlmacenAviso(() => ({ getItem: (c) => (c === CLAVE_AVISO ? crudo : null), setItem: () => undefined })).leer()).toBeNull();
    }
  });
});

describe('`GET /p/textos`', () => {
  const respuesta = (cuerpo: unknown) => new Response(typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const pedirCon = (cuerpo: unknown) => {
    const buscar = vi.fn(async () => respuesta(cuerpo));
    return { buscar, r: crearPedirTextos(buscar as unknown as typeof fetch)(new AbortController().signal) };
  };

  it('es pública: ni credencial propia ni cabecera de más', async () => {
    const { buscar, r } = pedirCon(TEXTOS_PUBLICADOS);
    expect(await r).toEqual(TEXTOS_PUBLICADOS);
    const [url, init] = buscar.mock.calls[0] as unknown as [string, RequestInit];
    expect([url, init.method, init.body]).toEqual(['/api/v1/p/textos', 'GET', undefined]);
    expect(Object.keys(init.headers as object)).toEqual(['Accept']);
  });

  // @ac AC-49.11
  it('un 404 se distingue por su envoltura: el de Carta trae su código, el de un proxy no', async () => {
    const codigoDe = async (cuerpo: string) => {
      const buscar = vi.fn(async () => new Response(cuerpo, { status: 404 }));
      return crearPedirTextos(buscar as unknown as typeof fetch)(new AbortController().signal).catch((e: ErrorApi) => e.codigo);
    };
    expect(await codigoDe('{"error":{"codigo":"RECURSO_NO_ENCONTRADO","mensaje":"m","detalles":{},"request_id":"r"}}')).toBe('RECURSO_NO_ENCONTRADO');
    for (const ajeno of ['<html>404 Not Found</html>', '{"error":"not found"}', '']) expect(await codigoDe(ajeno)).not.toBe('RECURSO_NO_ENCONTRADO');
  });

  // @ac AC-49.11
  it.each([
    ['la página del wifi del local', '<html>Acepta para navegar</html>'],
    ['un objeto cualquiera', {}],
    ['publicados sin aviso', { ...TEXTOS_PUBLICADOS, aviso: null }],
    ['un aviso con sólo su título', { ...TEXTOS_PUBLICADOS, aviso: { version: 3, bloques: TEXTOS_PUBLICADOS.aviso!.bloques.slice(0, 1) } }],
    ['publicados sin los renglones', { ...TEXTOS_PUBLICADOS, al_unirse: [] }],
    ['publicados sin la frase de la nota', { ...TEXTOS_PUBLICADOS, bajo_la_nota: null }],
  ])('un 200 con %s no se toma por respuesta', async (_nombre, cuerpo) => {
    await expect(pedirCon(cuerpo).r).rejects.toThrow();
  });

  // @ac AC-49.11
  it.each(BLOQUES_ROTOS)('un aviso roto (%s) no llega a pintarse: tumbaría la hoja para unirse', async (_nombre, rotos) => {
    const bloques = Array.isArray(rotos) ? [...TEXTOS_PUBLICADOS.aviso!.bloques, ...rotos] : rotos;
    await expect(pedirCon({ ...TEXTOS_PUBLICADOS, aviso: { version: 3, bloques } }).r).rejects.toThrow();
  });

  // @ac AC-49.11
  it.each(['al_unirse', 'bajo_la_nota'])('un tramo roto en `%s` tampoco', async (campo) => {
    const [bueno] = TEXTOS_PUBLICADOS.al_unirse!;
    for (const roto of [null, {}, { ...bueno, texto: {} }, { ...bueno, enlace: 4 }]) {
      await expect(pedirCon({ ...TEXTOS_PUBLICADOS, [campo]: [bueno, roto] }).r).rejects.toThrow();
    }
  });
});
