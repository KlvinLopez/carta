import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { archivosDeLaPrecarga, calcularArmazon, listarDist } from '../../scripts/armazon.mjs';
import { manejarPreloadError, type Ventana } from '../recarga';
import { direccionDelWorker, liberarServiceWorker, registrarServiceWorker, WORKER_DEL_PERSONAL } from './registro';
import { CABECERA_COPIA, PREFIJOS_SPA, RUTAS_SPA, RUTA_MENU, esFalloDeServidor, esGuardable, esPeticionDeMenu } from './rutas';

const ORIGEN = 'https://carta.test';

describe('rutas de la SPA que el worker responde con index.html', () => {
  // La verdad es la tabla del servidor (`app/core/sitios.py`, ADR-023 §2): las filas de páginas de la carta, que son
  // las que contestan `index.html`. `/admin` es del panel y no entra.
  it('son las páginas de la carta de app/core/sitios.py (una sola verdad: app/)', () => {
    const py = readFileSync(resolve(process.cwd(), '../app/core/sitios.py'), 'utf8');
    const paginas = [...py.matchAll(/^PAGINAS_\w+ = Fila\("\/([a-z]+)", (SOLO_CARTA|SOLO_PANEL), prefijo=True\)$/gm)];
    const de = (sitio: string) => paginas.filter((m) => m[2] === sitio).map((m) => m[1]);
    expect(de('SOLO_PANEL')).toEqual(['admin']);
    expect([...PREFIJOS_SPA]).toEqual(de('SOLO_CARTA'));
  });

  it.each(['/', '/?x=1', '/m', '/m/', '/m/Jx3k9QwLmN2pR7sT4vY8zA', '/m/abc/menu', '/m/abc/platillo/1?x=2', '/staff', '/staff/cola'])('sí: %s', (ruta) => {
    expect(RUTAS_SPA.test(ruta)).toBe(true);
  });

  // El panel vive en otra dirección (ADR-023): sin red, el worker de la carta no responde `/admin` con su armazón.
  it.each(['/admin', '/admin/menu', '/admin/acceso?x=1'])('no (es del panel): %s', (ruta) => {
    expect(RUTAS_SPA.test(ruta)).toBe(false);
  });

  it.each([
    '/api/v1/p/menu/la-ceiba',
    '/api/v1/p/sesion',
    '/health',
    '/ready',
    '/docs',
    '/redoc',
    '/openapi.json',
    '/almacen/qr.pdf',
    '/wp-admin',
    '/administrador',
    '/mesa',
    '/m2',
    '/assets/index-abc.js',
    '/manifest.webmanifest',
    '/sw.js',
    '/otra',
    '/index',
    '/index.html',
  ])('no (pasa a la red): %s', (ruta) => {
    expect(RUTAS_SPA.test(ruta)).toBe(false);
  });
});

// Una copia guardada en el teléfono enseñaría un aviso de privacidad que ya cambió (ADR-027 §1).
describe('las páginas de los textos legales van siempre a la red', () => {
  const py = readFileSync(resolve(process.cwd(), '../app/core/sitios.py'), 'utf8');
  const lista = /^PAGINAS_LEGALES = tuple\([\s\S]*?for ruta in \(([^)]*)\)/m.exec(py)?.[1] ?? '';
  const paginas = [...lista.matchAll(/"(\/[a-z-]+)"/g)].map((m) => m[1]);

  // @ac AC-49.2
  it('el worker de la carta no responde ninguna, ni sus versiones ni su hoja de estilo', () => {
    expect(paginas).toEqual(['/privacidad', '/terminos', '/acerca', '/derechos-de-autor']);
    for (const pagina of paginas) {
      for (const resto of ['', '/', '/1', '/personal', '/personal/2', '/restaurantes/1', '/estilo-0123456789abcdef.css', '?x=1', '#privacidad-4']) {
        const url = new URL(pagina + resto, ORIGEN);
        expect(RUTAS_SPA.test(url.pathname + url.search), pagina + resto).toBe(false);
        expect(esPeticionDeMenu({ method: 'GET' }, url, ORIGEN)).toBe(false);
      }
    }
  });
});

describe('lo único de la API que el worker puede guardar', () => {
  const url = (ruta: string, origen = ORIGEN) => new URL(ruta, origen);
  it('GET /api/v1/p/menu/{slug} del propio origen', () => {
    expect(esPeticionDeMenu({ method: 'GET' }, url('/api/v1/p/menu/la-ceiba'), ORIGEN)).toBe(true);
  });
  it.each([
    ['POST', '/api/v1/p/menu/la-ceiba', ORIGEN],
    ['GET', '/api/v1/p/sesion', ORIGEN],
    ['GET', '/api/v1/p/sesion/entrar', ORIGEN],
    ['GET', '/api/v1/p/platillos/9b2f6c1e-0000-4000-8000-000000000001', ORIGEN],
    ['GET', '/api/v1/op/comandas', ORIGEN],
    ['GET', '/api/v1/admin/menu', ORIGEN],
    ['GET', '/api/v1/p/menu/la-ceiba/otro', ORIGEN],
    ['GET', '/api/v1/p/menu/', ORIGEN],
    ['GET', '/api/v1/p/menu/la-ceiba', 'https://otro.test'],
  ])('no: %s %s (origen %s)', (metodo, ruta, origen) => {
    expect(esPeticionDeMenu({ method: metodo }, url(ruta, origen), ORIGEN)).toBe(false);
    expect(RUTA_MENU.test('/api/v1/p/sesion')).toBe(false);
  });

  const respuesta = (init: { status?: number; type?: ResponseType; cc?: string; ct?: string }) => ({
    status: init.status ?? 200,
    type: init.type ?? 'basic',
    headers: new Headers({ ...(init.cc ? { 'Cache-Control': init.cc } : {}), ...(init.ct === '' ? {} : { 'Content-Type': init.ct ?? 'application/json' }) }),
  });
  it('sólo se guarda un 200 sin no-store ni private, y nunca una respuesta opaca', () => {
    expect(esGuardable(respuesta({ cc: 'public, max-age=30, s-maxage=30' }))).toBe(true);
    expect(esGuardable(respuesta({}))).toBe(true);
    expect(esGuardable(respuesta({ ct: 'application/json; charset=utf-8' }))).toBe(true);
    // Una página de mantenimiento del borde con 200 dejaría la copia inservible.
    expect(esGuardable(respuesta({ ct: 'text/html; charset=utf-8' }))).toBe(false);
    expect(esGuardable(respuesta({ ct: '' }))).toBe(false);
    expect(esGuardable(respuesta({ cc: 'no-store' }))).toBe(false);
    expect(esGuardable(respuesta({ cc: 'public, NO-STORE' }))).toBe(false);
    expect(esGuardable(respuesta({ cc: 'private, no-cache' }))).toBe(false);
    expect(esGuardable(respuesta({ status: 404 }))).toBe(false);
    expect(esGuardable(respuesta({ status: 304 }))).toBe(false);
    expect(esGuardable(respuesta({ status: 0, type: 'opaque' }))).toBe(false);
    expect(esGuardable(respuesta({ type: 'opaque' }))).toBe(false);
  });
});

describe('sw.ts: la configuración del worker', () => {
  // Sin comentarios: el texto que explica «no hay skipWaiting» no cuenta como código.
  const sw = readFileSync(resolve(process.cwd(), 'src/sw.ts'), 'utf8').replace(/\/\/.*$/gm, '');
  it('no se salta la espera (una versión nueva no rompe una mesa a media orden) pero toma la página en la primera instalación', () => {
    expect(sw).not.toMatch(/skipWaiting/);
    // `clients.claim()` en `activate` sólo actúa en la primera instalación: sin él la primera visita no deja copia del menú.
    expect(sw).toMatch(/clientsClaim\(\)/);
  });
  it('la navegación es red primero con plazo y sin guardar; la precarga sólo es respaldo y no contesta `/` ni `/index`', () => {
    expect(sw).toContain('NAVEGACION_PLAZO_MS');
    expect(sw).toContain('fetch(opciones.request');
    expect(sw).toMatch(/respuesta\.status < 500/);
    expect(sw).not.toMatch(/cache\.put|\.put\(/); // la navegación nunca se guarda
    expect(sw).toMatch(/cleanURLs: false/);
    expect(sw).toMatch(/directoryIndex: ''/);
    // La navegación se registra antes que la precarga: ésta no contesta antes.
    expect(sw.indexOf('new NavigationRoute')).toBeLessThan(sw.indexOf('addRoute('));
  });
  it('sólo hay un registerRoute de la API, el del menú; el respaldo de navegación usa la lista de permitidos', () => {
    expect(sw).toContain('allowlist: [RUTAS_SPA]');
    expect(sw).not.toContain('denylist');
    expect(sw.match(/\/api\//g) ?? []).toHaveLength(0);
    expect(sw.match(/esPeticionDeMenu/g)).toHaveLength(2); // import + uso
  });
  it('sin scripts en línea: la cabecera de copia es una constante compartida con el cliente', () => {
    expect(CABECERA_COPIA).toBe('X-Carta-Copia');
  });
});

describe('registro del service worker', () => {
  it('en desarrollo y en pruebas no registra nada', () => {
    const register = vi.fn().mockResolvedValue(undefined);
    registrarServiceWorker({ serviceWorker: { register } }, { addEventListener: vi.fn(), document: { readyState: 'complete' } }, false);
    expect(register).not.toHaveBeenCalled();
  });
  it('en producción lo registra en /sw.js, con alcance / y sin caché HTTP para sw.js, tras la carga', () => {
    const register = vi.fn().mockResolvedValue(undefined);
    let alCargar: () => void = () => undefined;
    registrarServiceWorker(
      { serviceWorker: { register } },
      { addEventListener: ((_: string, f: () => void) => (alCargar = f)) as unknown as Window['addEventListener'], document: { readyState: 'loading' } },
      true,
    );
    expect(register).not.toHaveBeenCalled();
    alCargar();
    expect(register).toHaveBeenCalledWith('/sw.js', { scope: '/', updateViaCache: 'none' });
  });
  // @ac AC-43.15
  it('con Trusted Types registra lo que aprueba la política «carta», que sólo acepta /sw.js', () => {
    const creadas: string[] = [];
    let aprobar: (texto: string) => string = () => '';
    // Como el navegador: la regla corre dentro y lo que sale es un objeto, no un texto.
    const fabrica = {
      createPolicy: (nombre: string, reglas: { createScriptURL(texto: string): string }) => {
        creadas.push(nombre);
        aprobar = (texto) => reglas.createScriptURL(texto);
        return { createScriptURL: (texto: string) => ({ aprobado: reglas.createScriptURL(texto) }) };
      },
    };
    const register = vi.fn().mockResolvedValue(undefined);
    registrarServiceWorker({ serviceWorker: { register } }, { addEventListener: vi.fn(), document: { readyState: 'complete' } }, true, fabrica);
    expect(creadas).toEqual(['carta']);
    expect(register).toHaveBeenCalledWith({ aprobado: '/sw.js' }, { scope: '/', updateViaCache: 'none' });
    for (const otra of ['', '/sw.js?x', '/sw.js ', 'sw.js', '//evil.test/sw.js', 'https://carta.test/sw.js', '/SW.js']) {
      expect(() => aprobar(otra)).toThrow(TypeError);
      expect(() => direccionDelWorker(fabrica, otra)).toThrow(TypeError);
    }
  });
  // @ac AC-43.15
  it('la misma política admite el worker de avisos del personal, y se crea una sola vez por página', () => {
    const createPolicy = vi.fn((_nombre: string, reglas: { createScriptURL(texto: string): string }) => ({
      createScriptURL: (texto: string) => ({ aprobado: reglas.createScriptURL(texto) }),
    }));
    const fabrica = { createPolicy };
    registrarServiceWorker({ serviceWorker: { register: vi.fn().mockResolvedValue(undefined) } }, { addEventListener: vi.fn(), document: { readyState: 'complete' } }, true, fabrica);
    expect(direccionDelWorker(fabrica, WORKER_DEL_PERSONAL)).toEqual({ aprobado: '/staff/_avisos/sw.js' });
    expect(createPolicy).toHaveBeenCalledTimes(1);
    for (const otra of ['/staff/_avisos/', '/staff/avisos/sw.js', '/admin/avisos/sw.js']) expect(() => direccionDelWorker(fabrica, otra)).toThrow(TypeError);
  });
  // @ac AC-43.15
  it('usa la fábrica de políticas del navegador si no se le da otra, como en la carta', () => {
    const createPolicy = vi.fn((_nombre: string, reglas: { createScriptURL(texto: string): string }) => ({
      createScriptURL: (texto: string) => ({ aprobado: reglas.createScriptURL(texto) }),
    }));
    vi.stubGlobal('trustedTypes', { createPolicy });
    try {
      const register = vi.fn().mockResolvedValue(undefined);
      registrarServiceWorker({ serviceWorker: { register } }, { addEventListener: vi.fn(), document: { readyState: 'complete' } }, true);
      expect(createPolicy).toHaveBeenCalledWith('carta', expect.anything());
      expect(register).toHaveBeenCalledWith({ aprobado: '/sw.js' }, expect.anything());
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('si el navegador no deja crear la política, la app sigue sin worker', () => {
    const register = vi.fn();
    const fabrica = {
      createPolicy: () => {
        throw new TypeError('Policy "carta" disallowed.');
      },
    };
    const pagina = { addEventListener: vi.fn(), document: { readyState: 'complete' as const } };
    expect(() => registrarServiceWorker({ serviceWorker: { register } }, pagina, true, fabrica)).not.toThrow();
    expect(register).not.toHaveBeenCalled();
  });
  it('sin soporte del navegador o con un registro que falla, no lanza', async () => {
    registrarServiceWorker({}, { addEventListener: vi.fn(), document: { readyState: 'complete' } }, true);
    const register = vi.fn().mockRejectedValue(new Error('x'));
    registrarServiceWorker({ serviceWorker: { register } }, { addEventListener: vi.fn(), document: { readyState: 'complete' } }, true);
    await Promise.resolve();
    expect(register).toHaveBeenCalled();
  });
  it('un registro que falla no deja un rechazo sin capturar', async () => {
    const sinCapturar = vi.fn();
    process.on('unhandledRejection', sinCapturar);
    try {
      const register = vi.fn().mockRejectedValue(new Error('x'));
      registrarServiceWorker({ serviceWorker: { register } }, { addEventListener: vi.fn(), document: { readyState: 'complete' } }, true);
      await new Promise((r) => setTimeout(r, 20));
      expect(register).toHaveBeenCalled();
      expect(sinCapturar).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', sinCapturar);
    }
  });
  // @ac AC-43.14
  it('liberar: da de baja los workers y vacía todas las cachés', async () => {
    const unregister = vi.fn().mockResolvedValue(true);
    const borrar = vi.fn().mockResolvedValue(true);
    await liberarServiceWorker({ serviceWorker: { getRegistrations: async () => [{ unregister } as unknown as ServiceWorkerRegistration] } }, { keys: async () => ['a', 'b'], delete: borrar });
    expect(unregister).toHaveBeenCalledTimes(1);
    expect(borrar.mock.calls).toEqual([['a'], ['b']]);
  });
  // @ac AC-45.21
  it('liberar deja el worker de avisos, con su suscripción, y quita los demás', async () => {
    const registro = (ruta: string) => ({ scope: `https://panel.carta.test${ruta}`, unregister: vi.fn(async () => true) });
    const [carta, viejo, deAvisos, delPersonal, parecido] = [registro('/'), registro('/admin/'), registro('/admin/avisos/'), registro('/staff/_avisos/'), registro('/x/admin/avisos/')];
    const getRegistrations = async () => [carta, viejo, deAvisos, delPersonal, parecido] as unknown as ServiceWorkerRegistration[];
    await liberarServiceWorker({ serviceWorker: { getRegistrations } }, undefined);
    expect([carta, viejo, deAvisos, delPersonal, parecido].map((r) => r.unregister.mock.calls.length)).toEqual([1, 1, 0, 0, 1]);
  });
  it('liberar nunca lanza', async () => {
    await expect(liberarServiceWorker({ serviceWorker: { getRegistrations: async () => Promise.reject(new Error('x')) } }, undefined)).resolves.toBeUndefined();
  });
});

describe('un trozo que ya no existe tras un despliegue (vite:preloadError)', () => {
  const ventana = (liberar: () => Promise<void>): { v: Ventana; reload: ReturnType<typeof vi.fn> } => {
    const reload = vi.fn();
    const v: Ventana = { location: { href: 'https://carta.test/admin', reload }, sessionStorage: { getItem: () => null, setItem: () => undefined }, liberarServiceWorker: liberar };
    return { v, reload };
  };
  it('primero se libera el worker (si no, la pestaña vieja recibiría el mismo index.html) y luego se recarga', async () => {
    const orden: string[] = [];
    const { v, reload } = ventana(async () => void orden.push('liberar'));
    reload.mockImplementation(() => orden.push('recargar'));
    expect(manejarPreloadError(new Event('vite:preloadError', { cancelable: true }), v)).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(orden).toEqual(['liberar', 'recargar']);
  });
  it('la recarga espera a que termine liberar (una promesa diferida)', async () => {
    let terminar: () => void = () => undefined;
    const { v, reload } = ventana(() => new Promise<void>((r) => (terminar = r)));
    manejarPreloadError(new Event('vite:preloadError', { cancelable: true }), v);
    await new Promise((r) => setTimeout(r, 0));
    expect(reload).not.toHaveBeenCalled();
    terminar();
    await new Promise((r) => setTimeout(r, 0));
    expect(reload).toHaveBeenCalledTimes(1);
  });
  it('sin red no libera ni recarga y deja pasar el error (LimiteError con «Reintentar»); con red, una vez', async () => {
    const liberar = vi.fn().mockResolvedValue(undefined);
    const sinRed = ventana(liberar);
    sinRed.v.navigator = { onLine: false };
    const evento = new Event('vite:preloadError', { cancelable: true });
    expect(manejarPreloadError(evento, sinRed.v)).toBe(false);
    expect(evento.defaultPrevented).toBe(false);
    expect(liberar).not.toHaveBeenCalled();
    expect(sinRed.reload).not.toHaveBeenCalled();
    // No gastó la única recarga: con red todavía puede.
    const conRed = ventana(liberar);
    conRed.v.navigator = { onLine: true };
    expect(manejarPreloadError(new Event('vite:preloadError', { cancelable: true }), conRed.v)).toBe(true);
  });
  it('si liberar falla, igual recarga', async () => {
    const { v, reload } = ventana(() => Promise.reject(new Error('x')));
    manejarPreloadError(new Event('vite:preloadError', { cancelable: true }), v);
    await Promise.resolve();
    await Promise.resolve();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('qué precarga el worker (scripts/armazon.mjs)', () => {
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  function dist() {
    const raiz = mkdtempSync(join(tmpdir(), 'armazon-'));
    dirs.push(raiz);
    mkdirSync(join(raiz, 'assets'));
    const f = (nombre: string, contenido = '') => writeFileSync(join(raiz, nombre), contenido);
    f('index.html', '<link rel="stylesheet" href="/assets/index-A.css"><script type="module" src="/assets/index-A.js"></script>');
    f(
      'assets/index-A.js',
      'import{x}from"./vendor-A.js";' +
        'const m=(i,n,t)=>{m.f||(m.f=["assets/Area-comensal-A.js","assets/Comun-A.js","assets/Comun-A.css","assets/Area-comensal-A.css","assets/Area-admin-A.js","assets/index.esm-A.js"]);return i.map(j=>m.f[j])};' +
        'a=()=>import("./Area-comensal-A.js"),__vite__mapDeps([0,1,2,3]));b=()=>import("./Area-admin-A.js"),__vite__mapDeps([4,1,2,5]));',
    );
    f('assets/vendor-A.js', 'export const x=1');
    f('assets/Area-comensal-A.js', 'import{c}from"./Comun-A.js";export default c');
    f('assets/Comun-A.js', 'export const c=1');
    f('assets/Comun-A.css');
    f('assets/Area-comensal-A.css');
    f('assets/index-A.css');
    f('assets/Area-admin-A.js', 'import("./index.esm-A.js")');
    f('assets/index.esm-A.js', 'identitytoolkit');
    return raiz;
  }
  const TODOS = ['index.html', 'assets/index-A.js', 'assets/index-A.css', 'assets/vendor-A.js', 'assets/Area-comensal-A.js', 'assets/Area-comensal-A.css', 'assets/Comun-A.js', 'assets/Comun-A.css', 'assets/Area-admin-A.js', 'assets/index.esm-A.js'];

  it('lleva la entrada, el trozo del comensal y sus dependencias (JS y CSS)', () => {
    const { js, css } = calcularArmazon(dist(), TODOS);
    expect([...js].sort()).toEqual(['assets/Area-comensal-A.js', 'assets/Comun-A.js', 'assets/index-A.js', 'assets/vendor-A.js']);
    expect([...css].sort()).toEqual(['assets/Area-comensal-A.css', 'assets/Comun-A.css', 'assets/index-A.css']);
  });
  it('no lleva el panel del operador ni el SDK de Firebase', () => {
    const { js } = calcularArmazon(dist(), TODOS);
    expect([...js].some((a) => /Area-admin|index\.esm/.test(a))).toBe(false);
  });
});

describe('el servidor en falla cuenta como red caída para el menú', () => {
  it.each([
    [200, false],
    [304, false],
    [404, false],
    [429, true],
    [500, true],
    [502, true],
    [503, true],
    [499, false],
  ])('%i → %s', (estado, esperado) => {
    expect(esFalloDeServidor(estado)).toBe(esperado);
  });
});

describe('la precarga son exactamente estos archivos (scripts/armazon.mjs)', () => {
  it('index.html, la entrada, el comensal y sus dependencias, dos fuentes latin, manifest e íconos chicos; nada más', () => {
    const raiz = mkdtempSync(join(tmpdir(), 'precarga-'));
    try {
      mkdirSync(join(raiz, 'assets'));
      mkdirSync(join(raiz, 'fonts'));
      const f = (n: string, c = '') => writeFileSync(join(raiz, n), c);
      f('index.html', '<link rel="stylesheet" href="/assets/index-A.css">');
      f('assets/index-A.js', 'const m=(i)=>{m.f||(m.f=["assets/Area-comensal-A.js"]);return i.map(j=>m.f[j])};a=()=>import("./Area-comensal-A.js"),__vite__mapDeps([0]));');
      f('assets/index-A.css');
      f('assets/Area-comensal-A.js');
      f('assets/Area-admin-A.js');
      for (const n of ['DMSans-variable-latin', 'DMSerifDisplay-Regular-latin', 'DMSans-variable-latin-ext', 'DMSerifDisplay-Italic-latin', 'DMSerifDisplay-Regular-latin-ext']) f(`fonts/${n}.woff2`);
      for (const n of ['icono.svg', 'icono-maskable.svg', 'icono-180.png', 'icono-192.png', 'icono-512.png', 'icono-maskable-512.png', 'manifest.webmanifest', 'sw.js', 'otro.txt']) f(n);
      expect(archivosDeLaPrecarga(raiz, listarDist(raiz)).sort()).toEqual(
        [
          'assets/Area-comensal-A.js',
          'assets/index-A.css',
          'assets/index-A.js',
          'fonts/DMSans-variable-latin.woff2',
          'fonts/DMSerifDisplay-Regular-latin.woff2',
          'icono-180.png',
          'icono-192.png',
          'icono-maskable.svg',
          'icono.svg',
          'index.html',
          'manifest.webmanifest',
        ].sort(),
      );
    } finally {
      rmSync(raiz, { recursive: true, force: true });
    }
  });
});
