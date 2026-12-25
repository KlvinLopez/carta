// T-4.2: Sentry en la PWA sin datos personales y sin costo para la carga del menú.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ErrorApi } from '../compartido/http';
import {
  areaDe,
  entornoDe,
  limpiarEvento,
  rutaSegura,
  textoSeguro,
  type EventoSentry,
} from './limpieza';

const arrancar = vi.fn();
const capturar = vi.fn();
const avisar = vi.fn();
vi.mock('./cargado', () => ({
  arrancar: (...a: unknown[]) => arrancar(...a),
  capturar: (...a: unknown[]) => capturar(...a),
  avisar: (...a: unknown[]) => avisar(...a),
}));

const DSN = 'https://llavepublica@o4500000.ingest.us.sentry.io/4500001';
// Armadas de mitades: ninguna cadena completa con forma de llave entra al repositorio.
const CODIGO = 'Ab3dEf6hIj9lMn' + '0pQr2tUv';
const SECRETO = 'Zx8cVb5nMq1wEr' + '4tYu7iOp0aSd3fGh6jKl9zXc2vB' + 'q1';

function evento(sobre: Partial<EventoSentry> = {}): EventoSentry {
  return {
    exception: { values: [{ type: 'Error', value: 'falló', stacktrace: { frames: [{ function: 'f', vars: { alias: 'Ana' } }] } }] },
    request: {
      url: `https://carta.cooking/m/${CODIGO}/menu?alias=Ana#${SECRETO}`,
      headers: { Referer: `https://carta.cooking/m/${CODIGO}`, 'User-Agent': 'Navegador/1.0' },
      method: 'GET',
    },
    user: { ip_address: '203.0.113.9', id: 'x' },
    breadcrumbs: [{ message: 'click en el botón de Ana' }],
    extra: { alias: 'Ana' },
    server_name: 'dispositivo',
    contexts: { request: { url: 'x' }, os: { name: 'iOS' } },
    ...sobre,
  };
}

describe('rutaSegura', () => {
  it.each([
    [`https://carta.cooking/m/${CODIGO}/menu?x=1#${SECRETO}`, '/m/<codigo>'],
    [`/m/${CODIGO}`, '/m/<codigo>'],
    ['/m/llave#' + SECRETO, '/m/<codigo>'],
    ['//m/algo', '/m/<codigo>'],
    ['/M/Algo', '/m/<codigo>'],
    ['/staff/la-ceiba/mesas?q=1', '/staff/la-ceiba/mesas'],
    ['/admin/restaurantes/4d8ac1f0-0000-4000-8000-000000000001/mesas', '/admin/restaurantes/<id>/mesas'],
    ['', '-'],
    [undefined, '-'],
  ])('%s → %s', (entrada, esperada) => {
    expect(rutaSegura(entrada)).toBe(esperada);
  });
});

describe('limpiarEvento', () => {
  it('deja sólo tipo, mensaje, traza, método y ruta', () => {
    const limpio = limpiarEvento(evento())!;
    expect(limpio.request).toEqual({ url: '/m/<codigo>', method: 'GET' });
    for (const campo of ['user', 'breadcrumbs', 'extra', 'server_name']) expect(limpio).not.toHaveProperty(campo);
    expect(limpio.contexts).not.toHaveProperty('request');
    expect(limpio.exception!.values![0]!.stacktrace!.frames![0]).not.toHaveProperty('vars');
    const texto = JSON.stringify(limpio);
    for (const secreto of [CODIGO, SECRETO, 'Ana', '203.0.113.9', 'Referer', 'User-Agent']) expect(texto).not.toContain(secreto);
  });

  it('tacha el código de mesa y el secreto de la llave del mensaje', () => {
    const limpio = limpiarEvento(evento({ exception: { values: [{ type: 'Error', value: `mesa ${CODIGO} y llave ${SECRETO}` }] } }))!;
    expect(limpio.exception!.values![0]!.value).toBe('mesa <tachado> y llave <tachado>');
  });

  it('corta los mensajes largos', () => {
    const limpio = limpiarEvento(evento({ exception: { values: [{ value: 'a '.repeat(2000) }] } }))!;
    expect(limpio.exception!.values![0]!.value!.length).toBeLessThanOrEqual(500);
  });

  it('sólo es un evento si trae una excepción', () => {
    expect(limpiarEvento({ message: 'algo' })).toBeNull();
    expect(limpiarEvento({ exception: { values: [] } })).toBeNull();
  });

  it('etiqueta el área y, si el error vino de la API, su request_id', () => {
    const api = new ErrorApi(500, 'ERROR_INTERNO', 'x', {}, 'abc123-DEF');
    const limpio = limpiarEvento(evento(), { originalException: api })!;
    expect(limpio.tags).toEqual({ area: 'comensal', request_id: 'abc123-DEF' });
  });

  it('no etiqueta un request_id con forma rara', () => {
    const api = new ErrorApi(500, 'ERROR_INTERNO', 'x', {}, 'con espacio\n');
    expect(limpiarEvento(evento(), { originalException: api })!.tags).toEqual({ area: 'comensal' });
  });

  it('los marcos de la traza pierden la dirección de la página (el código de mesa y el secreto de la llave)', () => {
    const marcos = [
      { filename: `https://carta.cooking/m/${CODIGO}/menu`, abs_path: `https://carta.cooking/m/${CODIGO}/menu`, function: 'f', vars: { a: 1 } },
      { filename: `https://carta.cooking/m/llave#${SECRETO}`, abs_path: `/m/llave#${SECRETO}` },
      { filename: 'https://carta.cooking/assets/Area-personal-zusfF9Mo.js', abs_path: 'https://carta.cooking/assets/Area-personal-zusfF9Mo.js' },
      // 22 caracteres, el largo de un código de mesa: en los dos directorios del paquete se quedan.
      { filename: 'https://panel.carta.cooking/panel-assets/PantallaMesas-Ab12Cd34.js', abs_path: 'https://panel.carta.cooking/panel-assets/PantallaMesas-Ab12Cd34.js' },
      { filename: '<anonymous>' },
    ];
    const limpio = limpiarEvento(evento({ exception: { values: [{ type: 'Error', value: 'x', stacktrace: { frames: marcos } }] } }))!;
    const salida = limpio.exception!.values![0]!.stacktrace!.frames!;
    expect(salida.map((m) => m.filename)).toEqual(['/m/<codigo>', '/m/<codigo>', '/assets/Area-personal-zusfF9Mo.js', '/panel-assets/PantallaMesas-Ab12Cd34.js', '<anonymous>']);
    expect(salida.map((m) => m.abs_path).slice(0, 4)).toEqual(['/m/<codigo>', '/m/<codigo>', '/assets/Area-personal-zusfF9Mo.js', '/panel-assets/PantallaMesas-Ab12Cd34.js']);
    expect(JSON.stringify(limpio)).not.toContain(CODIGO);
    expect(JSON.stringify(limpio)).not.toContain(SECRETO);
    expect(salida[0]).not.toHaveProperty('vars');
  });

  it('sin URL en el evento usa la página actual, sin su consulta', () => {
    const limpio = limpiarEvento(evento({ request: undefined }), undefined, '/admin/menu')!;
    expect(limpio.request).toEqual({ url: '/admin/menu' });
    expect(limpio.tags).toEqual({ area: 'panel' });
  });
});

it('textoSeguro acepta sólo texto', () => {
  expect(textoSeguro(undefined)).toBeUndefined();
  expect(textoSeguro(42)).toBeUndefined();
});

it.each([
  ['/m/<codigo>', 'comensal'],
  ['/staff/x', 'personal'],
  ['/admin/menu', 'panel'],
  ['/', 'otra'],
] as const)('areaDe(%s) = %s', (ruta, area) => {
  expect(areaDe(ruta)).toBe(area);
});

it.each([
  ['localhost', 'desarrollo'],
  ['127.0.0.1', 'desarrollo'],
  ['staging.carta.cooking', 'staging'],
  ['carta.cooking', 'produccion'],
  ['panel.localhost', 'desarrollo'],
  ['panel-staging.carta.cooking', 'staging'],
  ['panel.carta.cooking', 'produccion'],
] as const)('entornoDe(%s) = %s', (host, entorno) => {
  expect(entornoDe(host)).toBe(entorno);
});

describe('iniciarObservabilidad', () => {
  beforeEach(async () => {
    vi.resetModules();
    arrancar.mockReset();
    capturar.mockReset();
    avisar.mockReset();
    (await import('./index')).reiniciarObservabilidad();
  });
  afterEach(() => vi.restoreAllMocks());

  function ventana(estado: 'complete' | 'loading') {
    const oyentes: Array<() => void> = [];
    const violaciones: Array<(evento: Partial<SecurityPolicyViolationEvent>) => void> = [];
    return {
      oyentes,
      /** Lo que despacha el navegador; sin escucha no pasa nada. */
      violar: (evento: Partial<SecurityPolicyViolationEvent>) => {
        const entero = { effectiveDirective: 'require-trusted-types-for', disposition: 'enforce', sourceFile: '', lineNumber: 0, isTrusted: true, ...evento };
        for (const f of violaciones) f(entero as SecurityPolicyViolationEvent);
      },
      v: {
        addEventListener: (nombre: string, f: () => void) => void (nombre === 'load' ? oyentes : violaciones).push(f),
        document: { readyState: estado },
        location: { hostname: 'staging.carta.cooking', origin: 'https://staging.carta.cooking' },
      } as never,
    };
  }

  // @ac AC-43.17
  it('guarda los avisos de la política que llegan antes que el SDK, uno por regla, y los manda al cargarlo', async () => {
    const { iniciarObservabilidad } = await import('./index');
    const { v, oyentes, violar } = ventana('loading');
    iniciarObservabilidad({ VITE_SENTRY_DSN: DSN }, v, true);
    const sourceFile = 'https://staging.carta.cooking/assets/index-Ab12.js';
    violar({ sourceFile, lineNumber: 7 });
    violar({ sourceFile, lineNumber: 99 }); // la misma regla
    violar({ effectiveDirective: 'connect-src', disposition: 'report' });
    expect(avisar).not.toHaveBeenCalled();
    oyentes[0]!();
    await vi.waitFor(() => expect(avisar).toHaveBeenCalledTimes(2));
    expect(avisar.mock.calls).toEqual([
      [{ regla: 'require-trusted-types-for', detuvo: true, archivo: '/assets/index-Ab12.js', linea: 7 }],
      [{ regla: 'connect-src', detuvo: false, archivo: 'otro', linea: 0 }],
    ]);
  });

  it('con el SDK cargado sale al momento, y la misma regla no se repite', async () => {
    const { iniciarObservabilidad } = await import('./index');
    const { v, violar } = ventana('complete');
    iniciarObservabilidad({ VITE_SENTRY_DSN: DSN }, v, true);
    await vi.waitFor(() => expect(arrancar).toHaveBeenCalled());
    violar({});
    violar({});
    expect(avisar).toHaveBeenCalledTimes(1);
    violar({ effectiveDirective: 'script-src-elem' });
    expect(avisar).toHaveBeenCalledTimes(2);
  });

  // Los avisos y los errores comparten los cinco eventos de una carga: sin tope propio, los primeros se los comerían.
  it('una página que no para de violar la política manda dos avisos como mucho', async () => {
    const { iniciarObservabilidad } = await import('./index');
    const { v, oyentes, violar } = ventana('loading');
    iniciarObservabilidad({ VITE_SENTRY_DSN: DSN }, v, true);
    for (const letra of 'abcdefghijklmnop') violar({ effectiveDirective: `regla-${letra}` });
    oyentes[0]!();
    await vi.waitFor(() => expect(avisar).toHaveBeenCalled());
    violar({ effectiveDirective: 'otra-mas' });
    expect(avisar).toHaveBeenCalledTimes(2);
  });

  it('un evento que no despachó el navegador no es un aviso, ni gasta el tope', async () => {
    const { iniciarObservabilidad } = await import('./index');
    const { v, violar } = ventana('complete');
    iniciarObservabilidad({ VITE_SENTRY_DSN: DSN }, v, true);
    await vi.waitFor(() => expect(arrancar).toHaveBeenCalled());
    for (const letra of 'abc') violar({ effectiveDirective: `regla-${letra}`, isTrusted: false });
    expect(avisar).not.toHaveBeenCalled();
    violar({});
    expect(avisar).toHaveBeenCalledTimes(1);
  });

  // Si contara, taparía el aviso bueno de la misma regla.
  it('lo de una extensión del navegador no cuenta', async () => {
    const { iniciarObservabilidad } = await import('./index');
    const { v, violar } = ventana('complete');
    iniciarObservabilidad({ VITE_SENTRY_DSN: DSN }, v, true);
    await vi.waitFor(() => expect(arrancar).toHaveBeenCalled());
    for (const sourceFile of ['chrome-extension', 'chrome-extension://abc/x.js', 'moz-extension://a', 'safari-web-extension', 'webkit-masked-url://hidden/']) violar({ sourceFile });
    expect(avisar).not.toHaveBeenCalled();
    violar({});
    expect(avisar).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['sin DSN', {}, true],
    ['fuera de producción', { VITE_SENTRY_DSN: DSN }, false],
  ] as const)('%s ni siquiera escucha', async (_, entorno, produccion) => {
    const { iniciarObservabilidad } = await import('./index');
    const escuchar = vi.fn();
    iniciarObservabilidad(entorno, { addEventListener: escuchar, document: { readyState: 'loading' }, location: { hostname: 'x', origin: 'https://x' } } as never, produccion);
    expect(escuchar).not.toHaveBeenCalled();
  });

  it('un aviso que falla al mandarse no rompe nada', async () => {
    avisar.mockImplementation(() => {
      throw new Error('x');
    });
    const { iniciarObservabilidad } = await import('./index');
    const { v, violar } = ventana('complete');
    iniciarObservabilidad({ VITE_SENTRY_DSN: DSN }, v, true);
    await vi.waitFor(() => expect(arrancar).toHaveBeenCalled());
    expect(() => violar({})).not.toThrow();
  });

  it('sin DSN no carga el SDK', async () => {
    const { iniciarObservabilidad } = await import('./index');
    const { v } = ventana('complete');
    iniciarObservabilidad({}, v, true);
    await Promise.resolve();
    expect(arrancar).not.toHaveBeenCalled();
  });

  it.each(['', 'no es una url', 'http://llave@o1.ingest.sentry.io/2', 'https://o1.ingest.sentry.io/2'])('con la DSN %j no carga el SDK', async (dsn) => {
    const { iniciarObservabilidad } = await import('./index');
    iniciarObservabilidad({ VITE_SENTRY_DSN: dsn }, ventana('complete').v, true);
    await Promise.resolve();
    expect(arrancar).not.toHaveBeenCalled();
  });

  it('fuera de producción no carga el SDK aunque haya DSN', async () => {
    const { iniciarObservabilidad } = await import('./index');
    iniciarObservabilidad({ VITE_SENTRY_DSN: DSN }, ventana('complete').v, false);
    await Promise.resolve();
    expect(arrancar).not.toHaveBeenCalled();
  });

  it('con DSN espera a que la página termine de cargar', async () => {
    const { iniciarObservabilidad } = await import('./index');
    const { v, oyentes } = ventana('loading');
    iniciarObservabilidad({ VITE_SENTRY_DSN: DSN }, v, true);
    await Promise.resolve();
    expect(arrancar).not.toHaveBeenCalled();
    oyentes[0]!();
    await vi.waitFor(() => expect(arrancar).toHaveBeenCalledWith(DSN, 'staging.carta.cooking'));
  });

  it('arranca una sola vez y manda lo que React atrapó mientras cargaba el SDK', async () => {
    const { iniciarObservabilidad, capturarError } = await import('./index');
    const { v, oyentes } = ventana('loading');
    const antes = new Error('antes de pedir el SDK');
    capturarError(antes); // Sentry apagado o sin solicitar: se descarta
    iniciarObservabilidad({ VITE_SENTRY_DSN: DSN }, v, true);
    iniciarObservabilidad({ VITE_SENTRY_DSN: DSN }, v, true);
    expect(oyentes).toHaveLength(1);
    const pendiente = new Error('mientras carga');
    capturarError(pendiente);
    oyentes[0]!();
    await vi.waitFor(() => expect(arrancar).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(capturar).toHaveBeenCalledWith(pendiente));
    expect(capturar).not.toHaveBeenCalledWith(antes);
    const despues = new Error('ya cargado');
    capturarError(despues);
    expect(capturar).toHaveBeenCalledWith(despues);
  });

  it('un fallo al cargar el trozo no rompe la página', async () => {
    vi.doMock('./cargado', () => {
      throw new Error('trozo viejo');
    });
    vi.resetModules();
    const { iniciarObservabilidad } = await import('./index');
    expect(() => iniciarObservabilidad({ VITE_SENTRY_DSN: DSN }, ventana('complete').v, true)).not.toThrow();
    await Promise.resolve();
    vi.doUnmock('./cargado');
  });
});

describe('el SDK sólo entra por import()', () => {
  const leer = (nombre: string) => readFileSync(fileURLToPath(new URL(nombre, import.meta.url)), 'utf8');
  it('ni index.ts, ni politica.ts, ni limpieza.ts importan @sentry', () => {
    for (const archivo of ['./index.ts', './politica.ts', './limpieza.ts']) expect(leer(archivo)).not.toMatch(/from\s+['"]@sentry/);
    expect(leer('./index.ts')).toMatch(/import\('\.\/cargado'\)/);
  });
});
