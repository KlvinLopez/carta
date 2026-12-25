import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

// A5: el presupuesto vigila el contenido del grafo inicial, no sólo el tamaño. Se prueba el
// script real contra un `dist/` falso (PRESUPUESTO_DIST), sin construir nada.
const SCRIPT = resolve(__dirname, '..', 'scripts', 'presupuesto.mjs');
const creados: string[] = [];
const TROZOS_DE_PANTALLA = ['PantallaMenu-1.js', 'PantallaMesas-1.js', 'PantallaPersonal-1.js', 'PantallaAjustes-1.js'];

function dist(js: string, trozosExtra: string[] = TROZOS_DE_PANTALLA): string {
  const raiz = mkdtempSync(join(tmpdir(), 'presupuesto-'));
  creados.push(raiz);
  mkdirSync(join(raiz, 'assets'));
  mkdirSync(join(raiz, 'panel-assets'));
  writeFileSync(
    join(raiz, 'index.html'),
    '<!doctype html><html><head><script type="module" src="/assets/index-a.js"></script></head><body></body></html>',
  );
  writeFileSync(join(raiz, 'assets', 'index-a.js'), js);
  escribirPanel(raiz);
  writeFileSync(join(raiz, 'avisos.html'), AVISOS_HTML);
  writeFileSync(join(raiz, 'panel-assets', 'avisos-a.js'), '//');
  writeFileSync(join(raiz, 'panel-assets', 'panel-a.js'), 'const api = "/api/v1/admin";');
  for (const n of ['Area-comensal-1.js', 'Area-personal-1.js']) writeFileSync(join(raiz, 'assets', n), '//');
  for (const n of ['AreaConSesion-1.js', ...trozosExtra]) writeFileSync(join(raiz, 'panel-assets', n), '//');
  return raiz;
}

const SDK_DE_GOOGLE = 'fetch("https://identitytoolkit.googleapis.com/v1");';
const PANEL_HTML = '<!doctype html><html><head><script type="module" src="/panel-assets/panel-a.js"></script></head><body></body></html>';
const AVISOS_HTML = '<!doctype html><html><head><link rel="manifest" href="/admin/avisos/app.webmanifest"><script type="module" src="/panel-assets/avisos-a.js"></script></head><body></body></html>';
function escribirPanel(raiz: string, cabeza = '') {
  writeFileSync(join(raiz, 'panel.html'), PANEL_HTML.replace('<head>', `<head>${cabeza}`));
}

function correr(carpeta: string) {
  const r = spawnSync(process.execPath, [SCRIPT], {
    env: { ...process.env, PRESUPUESTO_DIST: carpeta },
    encoding: 'utf8',
  });
  return { codigo: r.status, salida: `${r.stdout}${r.stderr}` };
}

afterEach(() => {
  for (const carpeta of creados.splice(0)) rmSync(carpeta, { recursive: true, force: true });
});

describe('presupuesto.mjs: el SDK de Firebase no entra a la carga inicial', () => {
  it('un grafo inicial limpio pasa', () => {
    const { codigo, salida } = correr(dist('console.log("hola");'));
    expect(salida).toContain('Presupuesto en verde');
    expect(codigo).toBe(0);
  });

  it.each([
    ['identitytoolkit', 'fetch("https://identitytoolkit.googleapis.com/v1/accounts:signInWithIdp");'],
    ['firebaseapp', 'const authDomain = "mi-proyecto.firebaseapp.com";'],
  ])('falla si el bundle inicial lleva la marca «%s» (import estático, de efecto lateral, etc.)', (_marca, js) => {
    const { codigo, salida } = correr(dist(js));
    expect(codigo).toBe(1);
    expect(salida).toContain('El SDK de Firebase está en la carga inicial');
    expect(salida).toContain('/assets/index-a.js');
  });
});

describe('presupuesto.mjs: el SDK de Sentry no entra a la carga inicial (T-4.2)', () => {
  it('falla si el bundle inicial lleva el SDK de Sentry', () => {
    const { codigo, salida } = correr(dist('const sdk = "sentry.javascript.browser";'));
    expect(codigo).toBe(1);
    expect(salida).toContain('El SDK de Sentry está en la carga inicial');
  });

  it('falla si el grafo de la precarga (un import estático de la entrada) lo arrastra', () => {
    const raiz = dist('import "./sdk-1.js";');
    writeFileSync(join(raiz, 'assets', 'sdk-1.js'), 'export const n = "sentry.javascript.browser";');
    const { codigo, salida } = correr(raiz);
    expect(codigo).toBe(1);
    expect(salida).toMatch(/SDK de Sentry/);
  });

  it('un trozo suelto con el SDK (el que carga por import()) no entra en la cuenta', () => {
    const raiz = dist('console.log("hola");');
    writeFileSync(join(raiz, 'assets', 'cargado-1.js'), 'export const n = "sentry.javascript.browser";');
    const { codigo, salida } = correr(raiz);
    expect(salida).toContain('Presupuesto en verde');
    expect(codigo).toBe(0);
  });
});

describe('presupuesto.mjs: la pantalla Menú es su propio trozo (T-1.12)', () => {
  it('sin dist/panel-assets/PantallaMenu-*.js falla (alguien quitó el React.lazy)', () => {
    const { codigo, salida } = correr(dist('console.log("hola");', []));
    expect(codigo).toBe(1);
    expect(salida).toContain('falta dist/panel-assets/PantallaMenu-*.js');
  });

  it('si index.html lo carga de inicio falla', () => {
    const carpeta = dist('console.log("hola");');
    writeFileSync(join(carpeta, 'assets', 'PantallaMenu-1.js'), '//');
    writeFileSync(
      join(carpeta, 'index.html'),
      '<!doctype html><html><head><script type="module" src="/assets/index-a.js"></script><link rel="modulepreload" href="/assets/PantallaMenu-1.js"></head><body></body></html>',
    );
    const { codigo, salida } = correr(carpeta);
    expect(codigo).toBe(1);
    expect(salida).toContain('index.html carga de inicio PantallaMenu-1.js');
  });
});

describe('presupuesto.mjs: Mesas, Personal y Ajustes son sus propios trozos (T-1.13)', () => {
  it.each(['PantallaMesas', 'PantallaPersonal', 'PantallaAjustes'])('sin dist/panel-assets/%s-*.js falla', (nombre) => {
    const trozos = TROZOS_DE_PANTALLA.filter((n) => !n.startsWith(nombre));
    const { codigo, salida } = correr(dist('console.log("hola");', trozos));
    expect(codigo).toBe(1);
    expect(salida).toContain(`falta dist/panel-assets/${nombre}-*.js`);
  });

  it.each(['PantallaMesas', 'PantallaPersonal', 'PantallaAjustes'])('si index.html carga %s de inicio falla', (nombre) => {
    const carpeta = dist('console.log("hola");');
    writeFileSync(join(carpeta, 'assets', `${nombre}-1.js`), '//');
    writeFileSync(
      join(carpeta, 'index.html'),
      `<!doctype html><html><head><script type="module" src="/assets/index-a.js"></script><link rel="modulepreload" href="/assets/${nombre}-1.js"></head><body></body></html>`,
    );
    const { codigo, salida } = correr(carpeta);
    expect(codigo).toBe(1);
    expect(salida).toContain(`index.html carga de inicio ${nombre}-1.js`);
  });
});

describe('presupuesto.mjs: el trozo del comensal no arrastra panel, Firebase ni datos simulados (T-2.7)', () => {
  /** Un dist falso cuyo `index-a.js` importa el trozo del comensal con la tabla de dependencias que escribe Vite. */
  function distConComensal(comensal: string, dependencias: string[] = [], extra: Record<string, string> = {}): string {
    const raiz = dist('console.log("hola");');
    const tabla = ['assets/Area-comensal-1.js', ...dependencias.map((d) => `assets/${d}`)];
    const indices = tabla.map((_, i) => i).join(',');
    writeFileSync(
      join(raiz, 'assets', 'index-a.js'),
      `const m=(i)=>{m.f||(m.f=[${tabla.map((t) => JSON.stringify(t)).join(',')}]);return i.map(j=>m.f[j])};a=()=>import("./Area-comensal-1.js"),__vite__mapDeps([${indices}]));`,
    );
    writeFileSync(join(raiz, 'assets', 'Area-comensal-1.js'), comensal);
    for (const [nombre, contenido] of Object.entries(extra)) writeFileSync(join(raiz, 'assets', nombre), contenido);
    return raiz;
  }

  it('un comensal limpio pasa y se imprime el peso de la precarga', () => {
    const { codigo, salida } = correr(distConComensal('export default 1;'));
    expect(codigo).toBe(0);
    expect(salida).toContain('Precarga del service worker');
  });

  it.each([
    ['el SDK de Firebase', 'fetch("https://identitytoolkit.googleapis.com/v1");', 'SDK de Firebase'],
    ['un dominio de Firebase', 'const a = "x.firebaseapp.com";', 'SDK de Firebase'],
    ['el código de mesa de los datos simulados', 'const c = "Jx3k9QwLmN2pR7sT4vY8zA";', 'datos simulados'],
    ['la huella de los errores simulados', 'const r = "req-simulado";', 'datos simulados'],
  ])('falla si el trozo del comensal lleva %s', (_que, js, etiqueta) => {
    const { codigo, salida } = correr(distConComensal(js));
    expect(codigo).toBe(1);
    expect(salida).toContain('El grafo del comensal arrastra lo que no es suyo');
    expect(salida).toContain(etiqueta);
  });

  it.each(['PantallaMenu-1.js', 'Area-admin-1.js', 'Area-personal-1.js', 'index.esm-1.js'])('falla si el comensal depende de %s', (panel) => {
    const { codigo, salida } = correr(distConComensal('export default 1;', [panel], { [panel]: '//' }));
    expect(codigo).toBe(1);
    expect(salida).toContain('trozo de otra área');
  });

  it('pasa sin trozo propio del comensal: va en la entrada (T-2.5, AC-01.1)', () => {
    const raiz = dist('console.log("hola");');
    rmSync(join(raiz, 'assets', 'Area-comensal-1.js'));
    const { codigo, salida } = correr(raiz);
    expect(salida).toContain('Presupuesto en verde');
    expect(codigo).toBe(0);
  });

  it('el SDK de Firebase o el panel dentro de la entrada (donde ahora vive el comensal) siguen fallando', () => {
    const raiz = dist('const a = "x.firebaseapp.com";');
    rmSync(join(raiz, 'assets', 'Area-comensal-1.js'));
    const { codigo, salida } = correr(raiz);
    expect(codigo).toBe(1);
    expect(salida).toContain('El SDK de Firebase está en la carga inicial');
  });

  it('falla si falta el trozo propio del personal aunque haya otros trozos Area-* (B2)', () => {
    const raiz = dist('console.log("hola");');
    rmSync(join(raiz, 'assets', 'Area-personal-1.js'));
    const { codigo, salida } = correr(raiz);
    expect(codigo).toBe(1);
    expect(salida).toContain('falta dist/assets/Area-personal-*.js');
  });
});

describe('presupuesto.mjs: nada del panel en la carta y el panel sin lo de la carta (T-4.40, ADR-023)', () => {
  it('dos páginas limpias pasan e imprime las dos cuentas', () => {
    const { codigo, salida } = correr(dist('console.log("hola");'));
    expect(salida).toContain('Bundle inicial de la carta');
    expect(salida).toContain('Bundle inicial del panel');
    expect(codigo).toBe(0);
  });

  it('sin panel.html falla: el build no sacó el panel', () => {
    const raiz = dist('console.log("hola");');
    rmSync(join(raiz, 'panel.html'));
    const { codigo, salida } = correr(raiz);
    expect(codigo).toBe(2);
    expect(salida).toContain('panel.html');
  });

  it.each([
    ['un import() de un trozo con las rutas del panel', 'a=()=>import("./otro-1.js")', 'const u = "/api/v1/admin/restaurantes";'],
    ['un trozo del panel por su nombre', 'a=()=>import("./PantallaMenu-1.js")', '//'],
    ['la tabla de precarga de Vite', 'const m=["assets/otro-1.js"]', 'const u = "x.firebaseapp.com";'],
    ['una ruta del panel relativa al prefijo de la API', 'a=()=>import("./otro-1.js")', 'const u = (r) => `/admin/restaurantes/${r}`;'],
  ])('falla si la carta alcanza el panel por %s', (_como, entrada, trozo) => {
    const raiz = dist(entrada);
    writeFileSync(join(raiz, 'assets', 'otro-1.js'), trozo);
    writeFileSync(join(raiz, 'assets', 'PantallaMenu-1.js'), '//');
    const { codigo, salida } = correr(raiz);
    expect(codigo).toBe(1);
    expect(salida).toContain('La carta alcanza código del panel');
  });

  it('falla si el panel declara un manifiesto', () => {
    const raiz = dist('console.log("hola");');
    escribirPanel(raiz, '<link rel="manifest" href="/manifest.webmanifest">');
    const { codigo, salida } = correr(raiz);
    expect(codigo).toBe(1);
    expect(salida).toContain('manifiesto');
  });

  it.each([
    ['Firebase', 'fetch("https://identitytoolkit.googleapis.com/v1");', 'SDK de Firebase está en la carga inicial del panel'],
    ['Sentry', 'const sdk = "sentry.javascript.browser";', 'SDK de Sentry está en la carga inicial del panel'],
  ])('falla si la entrada del panel lleva el SDK de %s', (_sdk, js, mensaje) => {
    const raiz = dist('console.log("hola");');
    writeFileSync(join(raiz, 'panel-assets', 'panel-a.js'), js);
    const { codigo, salida } = correr(raiz);
    expect(codigo).toBe(1);
    expect(salida).toContain(mensaje);
  });

  it.each<[string, (raiz: string) => void]>([
    ['el trozo mismo', (raiz) => writeFileSync(join(raiz, 'panel-assets', 'AreaConSesion-1.js'), SDK_DE_GOOGLE)],
    ['un trozo que importa', (raiz) => {
      writeFileSync(join(raiz, 'panel-assets', 'AreaConSesion-1.js'), 'import{a}from"./comun-1.js";');
      writeFileSync(join(raiz, 'panel-assets', 'comun-1.js'), SDK_DE_GOOGLE);
    }],
  ])('lo que baja con la sesión cuenta como carga inicial del panel: falla si lleva el SDK %s', (_donde, sembrar) => {
    const raiz = dist('console.log("hola");');
    sembrar(raiz);
    const { codigo, salida } = correr(raiz);
    expect(codigo).toBe(1);
    expect(salida).toContain('SDK de Firebase está en la carga inicial del panel');
  });

  it('el peso y los estilos de lo que baja con la sesión entran en la cuenta del panel', () => {
    const raiz = dist('console.log("hola");');
    const entrada = '__vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["panel-assets/AreaConSesion-1.js","panel-assets/sesion-1.css"])))=>i.map(i=>d[i]);a=()=>b(()=>import(`./AreaConSesion-1.js`).then(e=>e.t),__vite__mapDeps([0,1]))';
    writeFileSync(join(raiz, 'panel-assets', 'panel-a.js'), entrada);
    writeFileSync(join(raiz, 'panel-assets', 'sesion-1.css'), 'a{}');
    const bien = correr(raiz);
    expect(bien.codigo, bien.salida).toBe(0);
    expect(bien.salida).toContain('/panel-assets/sesion-1.css');
    writeFileSync(join(raiz, 'panel-assets', 'AreaConSesion-1.js'), `const s = "${randomBytes(400_000).toString('base64')}";`);
    expect(correr(raiz).codigo).toBe(1);
  });

  it('falla si el panel con sesión no es su propio trozo', () => {
    const raiz = dist('console.log("hola");');
    rmSync(join(raiz, 'panel-assets', 'AreaConSesion-1.js'));
    const { codigo, salida } = correr(raiz);
    expect(codigo).toBe(1);
    expect(salida).toContain('AreaConSesion');
  });

  it('el authDomain de la configuración en la entrada del panel no es el SDK', () => {
    const raiz = dist('console.log("hola");');
    writeFileSync(join(raiz, 'panel-assets', 'panel-a.js'), 'const authDomain = "x.firebaseapp.com";');
    const { codigo, salida } = correr(raiz);
    expect(salida).toContain('Presupuesto en verde');
    expect(codigo).toBe(0);
  });

  it('falla si una pantalla del panel entra de inicio en el panel', () => {
    const raiz = dist('console.log("hola");');
    escribirPanel(raiz, '<link rel="modulepreload" href="/panel-assets/PantallaMesas-1.js">');
    const { codigo, salida } = correr(raiz);
    expect(codigo).toBe(1);
    expect(salida).toContain('panel.html carga de inicio PantallaMesas-1.js');
  });

  it.each<[string, (raiz: string) => void, string]>([
    ['la página del panel lo carga de inicio', (raiz: string) => escribirPanel(raiz, '<link rel="modulepreload" href="/assets/comun-1.js">'), 'panel.html'],
    ['un trozo lo importa con su ruta', (raiz: string) => writeFileSync(join(raiz, 'panel-assets', 'panel-a.js'), 'const m=["assets/comun-1.js"]'), 'panel-assets/panel-a.js'],
    ['un estilo lo pide', (raiz: string) => writeFileSync(join(raiz, 'panel-assets', 'panel-a.css'), '@import url(/assets/comun-1.css);'), 'panel-assets/panel-a.css'],
    ...(
      [
        ['un nombre armado al correr', 'const u = "/assets/" + nombre;'],
        ['un módulo .mjs', 'import("/assets/comun-1.mjs");'],
        ['un .wasm', 'fetch("/assets/comun-1.wasm");'],
        ['una imagen', 'const u = "/assets/logo-1.svg";'],
        ['una comparación de /assets/ sola, que no es la de limpieza.ts', 'const x = t.startsWith(`/assets/`) || otro;'],
      ] as const
    ).map(([como, js]): [string, (raiz: string) => void, string] => [como, (raiz) => writeFileSync(join(raiz, 'panel-assets', 'panel-a.js'), js), 'panel-assets/panel-a.js']),
  ])('falla si el panel pide algo de /assets/: %s', (_como, sembrar, quien) => {
    const raiz = dist('console.log("hola");');
    writeFileSync(join(raiz, 'assets', 'comun-1.js'), '//');
    writeFileSync(join(raiz, 'assets', 'comun-1.css'), '');
    sembrar(raiz);
    const { codigo, salida } = correr(raiz);
    expect(codigo).toBe(1);
    expect(salida).toContain(`El panel pide archivos de /assets/ (${quien})`);
  });

  it('la comparación de rutas de limpieza.ts, tal como sale del build, no cuenta como pedir de /assets/', () => {
    const raiz = dist('console.log("hola");');
    writeFileSync(join(raiz, 'panel-assets', 'panel-a.js'), 'const r=t.startsWith(`/assets/`)||t.startsWith(`/panel-assets/`)?t:x;');
    expect(correr(raiz).salida).not.toContain('El panel pide archivos de /assets/');
  });

  it('falla si la precarga del worker lleva un archivo del panel', () => {
    const raiz = dist('console.log("hola");');
    writeFileSync(join(raiz, 'panel-assets', 'comun-1.js'), '//');
    writeFileSync(join(raiz, 'assets', 'Area-comensal-1.js'), 'import "../panel-assets/comun-1.js";');
    const { codigo, salida } = correr(raiz);
    expect(codigo).toBe(1);
    expect(salida).toContain('La precarga del service worker lleva archivos del panel: panel-assets/comun-1.js');
    expect(salida).not.toContain('sin nada del panel');
  });

  // Aleatorio en base64: no se comprime, así que 320 KB de texto son unos 240 KB más de lo que cabe.
  const PESADO = () => `const x="${randomBytes(300 * 1024).toString('base64')}";`;

  it('falla si la carga inicial de la carta pasa de 250 KB', () => {
    const { codigo, salida } = correr(dist(PESADO()));
    expect(codigo).toBe(1);
    expect(salida).toContain('Presupuesto excedido en la carta');
  });

  it('falla si la carga inicial del panel pasa de 250 KB', () => {
    const raiz = dist('console.log("hola");');
    writeFileSync(join(raiz, 'panel-assets', 'panel-a.js'), PESADO());
    const { codigo, salida } = correr(raiz);
    expect(codigo).toBe(1);
    expect(salida).toContain('Presupuesto excedido en el panel');
  });
});

describe('presupuesto.mjs: «Carta Avisos», sin sesión (T-4.60, ADR-025 §2)', () => {
  // @ac AC-45.28
  it('mide la tercera página', () => {
    const { codigo, salida } = correr(dist('console.log("hola");'));
    expect(salida).toContain('Bundle inicial de «Carta Avisos»');
    expect(codigo).toBe(0);
  });

  it('sin avisos.html falla: el build no la sacó', () => {
    const raiz = dist('console.log("hola");');
    rmSync(join(raiz, 'avisos.html'));
    const { codigo, salida } = correr(raiz);
    expect(codigo).toBe(2);
    expect(salida).toContain('avisos.html');
  });

  it.each([
    ['Firebase', SDK_DE_GOOGLE],
    ['Sentry', 'const sdk = "sentry.javascript.browser";'],
  ])('falla si lleva el SDK de %s', (_sdk, js) => {
    const raiz = dist('console.log("hola");');
    writeFileSync(join(raiz, 'panel-assets', 'avisos-a.js'), js);
    const { codigo, salida } = correr(raiz);
    expect(codigo).toBe(1);
    expect(salida).toContain('La página de avisos lleva el SDK');
  });

  it('falla si la carga inicial pasa de 250 KB', () => {
    const raiz = dist('console.log("hola");');
    writeFileSync(join(raiz, 'panel-assets', 'avisos-a.js'), `const x="${randomBytes(300 * 1024).toString('base64')}";`);
    const { codigo, salida } = correr(raiz);
    expect(codigo).toBe(1);
    expect(salida).toContain('Presupuesto excedido en la página de avisos');
  });

  it('falla si pide algo de /assets/', () => {
    const raiz = dist('console.log("hola");');
    writeFileSync(join(raiz, 'panel-assets', 'avisos-a.js'), 'import("/assets/comun-1.js")');
    const { codigo, salida } = correr(raiz);
    expect(codigo).toBe(1);
    expect(salida).toContain('El panel pide archivos de /assets/');
  });
});
