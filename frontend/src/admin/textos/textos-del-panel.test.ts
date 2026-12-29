import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../../compartido/http';
import { crearTextosSimulados, SIN_TEXTOS, textosPublicados } from '../../mocks/textosDelPanelSimulados';
import { crearTextosDelPanel, leerRespuesta } from './textosDelPanel';

const CAIDO = new ErrorApi(503, 'SERVICIO_OCUPADO', 'x');
const avanzar = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('lo que llega de GET /admin/textos', () => {
  it('el aviso se queda como lo manda el servidor, que ya quitó el nombre del archivo', () => {
    const respuesta = textosPublicados(4);
    const textos = leerRespuesta(respuesta)!;
    expect(textos.aviso).toEqual(respuesta.aviso!.bloques);
    expect(textos).toMatchObject({ version: 4, enRevision: false });
    expect(leerRespuesta(SIN_TEXTOS)).toBeNull();
  });

  // @ac AC-49.18
  it.each([
    ['nada', null],
    ['otra cosa', []],
    ['sin decir si están publicados', { ...textosPublicados(), publicados: undefined }],
    ['sin versión', { ...textosPublicados(), version_terminos: null }],
    ['con una versión que no es un número entero', { ...textosPublicados(), version_terminos: 1.5 }],
    ['sin aviso', { ...textosPublicados(), aviso: null }],
    ['con un bloque roto', { ...textosPublicados(), aviso: { version: 1, bloques: [{ tipo: 'parrafo' }] } }],
    ['con un aviso vacío', { ...textosPublicados(), aviso: { version: 1, bloques: [] } }],
    ['sin la frase', { ...textosPublicados(), acepto_al_crear: null }],
    ['con la frase vacía', { ...textosPublicados(), acepto_al_crear: [] }],
    ['con la frase rota', { ...textosPublicados(), acepto_al_crear: [{ texto: 3 }] }],
  ])('a medias cuenta como que no ha llegado: %s', (_caso, cuerpo) => {
    expect(() => leerRespuesta(cuerpo)).toThrow(ErrorApi);
  });
});

describe('la fuente de los textos del panel', () => {
  it('los pide sin el token, y una sola vez aunque los pidan varias pantallas', async () => {
    const pedir = vi.fn(async (_url: string | URL, _init?: RequestInit) => new Response(JSON.stringify(textosPublicados())));
    vi.stubGlobal('fetch', pedir);
    const textos = crearTextosDelPanel();
    textos.pedir();
    textos.pedir();
    await avanzar(0);
    textos.pedir();
    await avanzar(4 * 60_000);
    expect(pedir).toHaveBeenCalledTimes(1);
    const [url, init] = pedir.mock.calls[0]!;
    expect(String(url)).toMatch(/\/api\/v1\/admin\/textos$/);
    expect(new Headers(init!.headers).has('Authorization')).toBe(false);
    expect(textos.leer().tipo).toBe('publicados');
    // A los 5 minutos ya pueden ser otros: los vuelve a pedir quien abra otra pantalla.
    await avanzar(60_000);
    textos.pedir();
    await avanzar(0);
    expect(pedir).toHaveBeenCalledTimes(2);
  });

  // @ac AC-49.5
  it('un servidor de antes (404) y los textos sin publicar son lo mismo, y no se insiste', async () => {
    for (const respuesta of [SIN_TEXTOS, new ErrorApi(404, 'RECURSO_NO_ENCONTRADO', 'x')]) {
      const { textos, peticiones } = crearTextosSimulados(respuesta);
      textos.pedir();
      await avanzar(4 * 60_000);
      expect(textos.leer()).toEqual({ tipo: 'sin_publicar' });
      expect(peticiones).toHaveLength(1);
    }
  });

  it('si falla o llega a medias no se sabe, y se vuelve a pedir solo', async () => {
    const sim = crearTextosSimulados(CAIDO);
    sim.textos.pedir();
    await avanzar(0);
    expect(sim.textos.leer().tipo).toBe('no_se_sabe');
    sim.responderCon({ publicados: true });
    await avanzar(10_000);
    expect(sim.peticiones).toHaveLength(2);
    expect(sim.textos.leer().tipo).toBe('no_se_sabe');
    sim.responderCon(textosPublicados());
    await avanzar(20_000);
    expect(sim.textos.leer().tipo).toBe('publicados');
  });

  it('el 404 de un proxy no dice que no estén publicados: se vuelve a pedir', async () => {
    const pedir = vi.fn(async (_url: string | URL, _init?: RequestInit) => new Response('<html>404</html>', { status: 404 }));
    vi.stubGlobal('fetch', pedir);
    const textos = crearTextosDelPanel();
    textos.pedir();
    await avanzar(0);
    expect(textos.leer().tipo).toBe('no_se_sabe');
    pedir.mockImplementation(async () => new Response(JSON.stringify(textosPublicados())));
    await avanzar(10_000);
    expect(textos.leer().tipo).toBe('publicados');
  });

  // @ac AC-49.20
  it('los de ahora se traen por encima de la copia del navegador, y una lectura vieja que venía no los pisa', async () => {
    const sim = crearTextosSimulados();
    sim.textos.pedir();
    const traidos = sim.textos.traerLosDeAhora(new AbortController().signal);
    expect(sim.peticiones.map((p) => p.cache)).toEqual([undefined, 'reload']);
    sim.contestar(textosPublicados(1)); // la vieja, que ya nadie espera
    sim.contestar(textosPublicados(2));
    await expect(traidos).resolves.toMatchObject({ version: 2 });
    await avanzar(0);
    expect(sim.textos.leer()).toMatchObject({ textos: { version: 2 } });
  });
});
