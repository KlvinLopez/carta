// T-4.2, ronda 1: lo que `arrancar` le pide al SDK, probado con `@sentry/browser` simulado (no con un `toContain`
// sobre el texto del código).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { init, captureException } = vi.hoisted(() => ({ init: vi.fn(), captureException: vi.fn() }));

vi.mock('@sentry/browser', () => {
  const integracion = (nombre: string) => () => ({ name: nombre });
  return {
    init: (...a: unknown[]) => init(...a),
    captureException: (...a: unknown[]) => captureException(...a),
    dedupeIntegration: integracion('Dedupe'),
    eventFiltersIntegration: integracion('EventFilters'),
    functionToStringIntegration: integracion('FunctionToString'),
    globalHandlersIntegration: integracion('GlobalHandlers'),
    linkedErrorsIntegration: integracion('LinkedErrors'),
  };
});

import { arrancar, avisar, capturar, IGNORAR_ERRORES, IGNORAR_URLS, MAX_EVENTOS_POR_CARGA } from './cargado';

const DSN = 'https://llavepublica@o4500000.ingest.us.sentry.io/4500001';

function opciones() {
  return init.mock.calls.at(-1)![0] as Record<string, any>;
}

function eventoSucio() {
  return {
    exception: { values: [{ type: 'Error', value: 'falló' }] },
    request: { url: 'https://carta.cooking/m/Ab3dEf6hIj9lMn0pQr2tUv/menu?alias=Ana#secreto', headers: { 'User-Agent': 'N/1' } },
    user: { ip_address: '{{auto}}' },
    breadcrumbs: [{ message: 'click' }],
  };
}

describe('arrancar', () => {
  beforeEach(() => init.mockReset());

  it('pide un SDK mínimo: sin integraciones por defecto, sin migas, sin trazas, sin datos del usuario', () => {
    arrancar(DSN, 'staging.carta.cooking');
    const o = opciones();
    expect(o.dsn).toBe(DSN);
    expect(o.environment).toBe('staging');
    expect(o.defaultIntegrations).toBe(false);
    expect(o.maxBreadcrumbs).toBe(0);
    expect(o.tracesSampleRate).toBe(0);
    expect(o.sendClientReports).toBe(false);
    expect(o.dataCollection).toEqual({
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      stackFrameVariables: false,
    });
    expect(o.integrations.map((i: { name: string }) => i.name).sort()).toEqual([
      'Dedupe',
      'EventFilters',
      'FunctionToString',
      'GlobalHandlers',
      'LinkedErrors',
    ]);
  });

  it('el beforeSend limpia el evento antes de que salga', () => {
    arrancar(DSN, 'carta.cooking');
    const limpio = opciones().beforeSend(eventoSucio(), {});
    expect(limpio.request).toEqual({ url: '/m/<codigo>' });
    expect(limpio).not.toHaveProperty('user');
    expect(limpio).not.toHaveProperty('breadcrumbs');
    expect(JSON.stringify(limpio)).not.toMatch(/Ab3dEf6hIj9lMn0pQr2tUv|Ana|secreto/);
  });

  it('un evento sin excepción no sale', () => {
    arrancar(DSN, 'carta.cooking');
    expect(opciones().beforeSend({ message: 'algo' }, {})).toBeNull();
  });

  it(`manda como mucho ${MAX_EVENTOS_POR_CARGA} eventos por carga de página`, () => {
    arrancar(DSN, 'carta.cooking');
    const { beforeSend } = opciones();
    const salidas = Array.from({ length: MAX_EVENTOS_POR_CARGA + 3 }, () => beforeSend(eventoSucio(), {}));
    expect(salidas.filter((e) => e !== null)).toHaveLength(MAX_EVENTOS_POR_CARGA);
    // Una carga nueva (otro `arrancar`) empieza de cero.
    arrancar(DSN, 'carta.cooking');
    expect(opciones().beforeSend(eventoSucio(), {})).not.toBeNull();
  });

  it('los filtros dejan fuera los fallos de red y las extensiones', () => {
    arrancar(DSN, 'carta.cooking');
    expect(opciones().ignoreErrors).toBe(IGNORAR_ERRORES);
    expect(opciones().denyUrls).toBe(IGNORAR_URLS);
    const ignora = (mensaje: string) => IGNORAR_ERRORES.some((p) => (typeof p === 'string' ? mensaje.includes(p) : p.test(mensaje)));
    for (const m of ['Failed to fetch', 'Load failed', 'Script error.', 'NetworkError when attempting to fetch resource.']) {
      expect(ignora(m)).toBe(true);
    }
    expect(ignora('Cannot read properties of undefined')).toBe(false);
    const niega = (url: string) => IGNORAR_URLS.some((p) => (typeof p === 'string' ? url.includes(p) : p.test(url)));
    expect(niega('chrome-extension://abc/contenido.js')).toBe(true);
    expect(niega('moz-extension://abc/contenido.js')).toBe(true);
    expect(niega('https://carta.cooking/assets/index-a.js')).toBe(false);
  });
});

it('capturar manda la excepción al SDK', () => {
  const falla = new Error('x');
  capturar(falla);
  expect(captureException).toHaveBeenCalledWith(falla);
});

// @ac AC-43.17
it('un aviso de la política sale como excepción, entra en el mismo tope y llega con la regla y el archivo', () => {
  captureException.mockReset();
  arrancar(DSN, 'carta.cooking');
  avisar({ regla: 'require-trusted-types-for', detuvo: true, archivo: '/assets/index-a.js', linea: 3 });
  const error = captureException.mock.calls[0]![0] as Error;
  expect(error).toBeInstanceOf(Error);
  const evento = { ...eventoSucio(), exception: { values: [{ type: error.name, value: error.message }] } };
  expect(opciones().beforeSend(evento, { originalException: error })).toEqual({
    exception: {
      values: [
        {
          type: 'PoliticaDeSeguridad',
          value: 'require-trusted-types-for: lo detuvo',
          stacktrace: { frames: [{ filename: '/assets/index-a.js', lineno: 3 }] },
        },
      ],
    },
  });
  const salidas = Array.from({ length: MAX_EVENTOS_POR_CARGA }, () => opciones().beforeSend(eventoSucio(), {}));
  expect(salidas.filter((e) => e !== null)).toHaveLength(MAX_EVENTOS_POR_CARGA - 1);
});
