// T-4.2, ronda 1: un trozo de Sentry que no carga no puede recargar la página del comensal ni dar de baja el
// service worker (la guardia de `recarga.ts` actúa por `vite:preloadError`, que Vite despacha también por él).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const DSN = 'https://llavepublica@o4500000.ingest.us.sentry.io/4500001';

function ventanaFalsa() {
  const recargar = vi.fn();
  const liberar = vi.fn().mockResolvedValue(undefined);
  const almacen = new Map<string, string>();
  return {
    recargar,
    liberar,
    almacen,
    v: {
      location: { href: 'https://carta.cooking/m/x/menu', reload: recargar },
      sessionStorage: { getItem: (k: string) => almacen.get(k) ?? null, setItem: (k: string, v: string) => void almacen.set(k, v) },
      liberarServiceWorker: liberar,
      navigator: { onLine: true },
    },
  };
}

function ventanaDeLaPagina() {
  return {
    addEventListener: () => undefined,
    document: { readyState: 'complete' },
    location: { hostname: 'carta.cooking' },
  } as never;
}

describe('vite:preloadError mientras se pide el trozo de observabilidad', () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => {
    vi.doUnmock('./cargado');
    vi.resetModules();
  });

  it('con el trozo viejo (rechaza el import) no recarga, no libera el worker y la app sigue', async () => {
    vi.doMock('./cargado', () => {
      throw new Error('Failed to fetch dynamically imported module');
    });
    const { iniciarObservabilidad, cargandoElTrozoDeObservabilidad } = await import('./index');
    const { manejarPreloadError } = await import('../recarga');
    const { recargar, liberar, almacen, v } = ventanaFalsa();

    expect(() => iniciarObservabilidad({ VITE_SENTRY_DSN: DSN }, ventanaDeLaPagina(), true)).not.toThrow();
    expect(cargandoElTrozoDeObservabilidad()).toBe(true);
    // Vite despacha el evento mientras el `import()` todavía va a fallar.
    const evento = new Event('vite:preloadError', { cancelable: true });
    expect(manejarPreloadError(evento, v)).toBe(false);
    expect(evento.defaultPrevented).toBe(false);
    await vi.waitFor(() => expect(cargandoElTrozoDeObservabilidad()).toBe(false));
    expect(recargar).not.toHaveBeenCalled();
    expect(liberar).not.toHaveBeenCalled();
    expect(almacen.size).toBe(0); // ni siquiera gastó la «una sola recarga» de esa URL
  });

  it('un trozo que tarda no deja la guardia apagada: al terminar, un trozo de la app que falla sí recarga', async () => {
    vi.doMock('./cargado', () => ({ arrancar: () => undefined, capturar: () => undefined }));
    const { iniciarObservabilidad, cargandoElTrozoDeObservabilidad } = await import('./index');
    const { manejarPreloadError } = await import('../recarga');
    const { recargar, liberar, v } = ventanaFalsa();
    iniciarObservabilidad({ VITE_SENTRY_DSN: DSN }, ventanaDeLaPagina(), true);
    await vi.waitFor(() => expect(cargandoElTrozoDeObservabilidad()).toBe(false));
    const evento = new Event('vite:preloadError', { cancelable: true });
    expect(manejarPreloadError(evento, v)).toBe(true);
    await vi.waitFor(() => expect(recargar).toHaveBeenCalledTimes(1));
    expect(liberar).toHaveBeenCalledTimes(1);
  });

  function eventoConMensaje(mensaje: string | null): Event {
    const evento = new Event('vite:preloadError', { cancelable: true });
    if (mensaje !== null) Object.assign(evento, { payload: new Error(mensaje) });
    return evento;
  }

  it('por la URL del payload: el trozo de Sentry no recarga y otro trozo, con la bandera puesta, sí', async () => {
    vi.doMock('./cargado', () => new Promise(() => undefined)); // el SDK sigue cargando: la bandera está arriba
    const { iniciarObservabilidad, cargandoElTrozoDeObservabilidad } = await import('./index');
    const { manejarPreloadError } = await import('../recarga');
    iniciarObservabilidad({ VITE_SENTRY_DSN: DSN }, ventanaDeLaPagina(), true);
    expect(cargandoElTrozoDeObservabilidad()).toBe(true);

    const sentry = ventanaFalsa();
    expect(manejarPreloadError(eventoConMensaje('Failed to fetch dynamically imported module: https://carta.cooking/assets/cargado-D9zmZrvh.js'), sentry.v)).toBe(false);
    expect(sentry.recargar).not.toHaveBeenCalled();

    const staff = ventanaFalsa();
    expect(manejarPreloadError(eventoConMensaje('Failed to fetch dynamically imported module: https://carta.cooking/assets/Area-personal-zusfF9Mo.js'), staff.v)).toBe(true);
    await vi.waitFor(() => expect(staff.recargar).toHaveBeenCalledTimes(1));
  });

  it('el trozo de Sentry del panel, nombrado por su ruta sola, tampoco recarga', async () => {
    // Sin la bandera puesta: sólo la ruta del mensaje dice qué trozo es.
    const { manejarPreloadError } = await import('../recarga');
    const sentry = ventanaFalsa();
    expect(manejarPreloadError(eventoConMensaje('Unable to preload CSS for /panel-assets/cargado-D9zmZrvh.js'), sentry.v)).toBe(false);
    expect(sentry.recargar).not.toHaveBeenCalled();
  });

  it('sin URL en el payload (Safari) y con la bandera puesta no recarga; sin la bandera sí', async () => {
    vi.doMock('./cargado', () => new Promise(() => undefined));
    const { iniciarObservabilidad } = await import('./index');
    const { manejarPreloadError } = await import('../recarga');
    iniciarObservabilidad({ VITE_SENTRY_DSN: DSN }, ventanaDeLaPagina(), true);
    const con = ventanaFalsa();
    expect(manejarPreloadError(eventoConMensaje('Importing a module script failed.'), con.v)).toBe(false);
    expect(manejarPreloadError(eventoConMensaje(null), con.v)).toBe(false);
    expect(con.recargar).not.toHaveBeenCalled();

    vi.resetModules();
    const { manejarPreloadError: guardiaLimpia } = await import('../recarga');
    const sin = ventanaFalsa();
    expect(guardiaLimpia(eventoConMensaje('Importing a module script failed.'), sin.v)).toBe(true);
  });

  it('sin DSN la guardia actúa como siempre', async () => {
    const { iniciarObservabilidad, cargandoElTrozoDeObservabilidad } = await import('./index');
    const { manejarPreloadError } = await import('../recarga');
    const { recargar, v } = ventanaFalsa();
    iniciarObservabilidad({}, ventanaDeLaPagina(), true);
    expect(cargandoElTrozoDeObservabilidad()).toBe(false);
    expect(manejarPreloadError(new Event('vite:preloadError', { cancelable: true }), v)).toBe(true);
    await vi.waitFor(() => expect(recargar).toHaveBeenCalled());
  });
});
