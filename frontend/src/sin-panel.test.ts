// @vitest-environment node
// La carta no trae nada del panel (ADR-023). Se prueba con builds de verdad y pequeños: lo que importa es el grafo de
// módulos que arma Vite, que un bundle escrito a mano no reproduce.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { build } from 'vite';
import { afterEach, describe, expect, it } from 'vitest';

import { sinPanelEnLaCarta } from '../scripts/sin-panel.mjs';

const creados: string[] = [];
afterEach(() => {
  for (const carpeta of creados.splice(0)) rmSync(carpeta, { recursive: true, force: true });
});

/** Un proyecto mínimo con `src/main.js` como entrada de la carta; devuelve el build. */
function construir(archivos: Record<string, string>) {
  const raiz = mkdtempSync(join(tmpdir(), 'sin-panel-'));
  creados.push(raiz);
  for (const [ruta, contenido] of Object.entries(archivos)) {
    mkdirSync(dirname(join(raiz, ruta)), { recursive: true });
    writeFileSync(join(raiz, ruta), contenido);
  }
  return build({
    root: raiz,
    configFile: false,
    logLevel: 'silent',
    plugins: [sinPanelEnLaCarta()],
    build: { write: false, rollupOptions: { input: join(raiz, 'src/main.js') } },
  });
}

const PANTALLA = 'export default function pantalla() { return "una pantalla del panel, sin ninguna ruta de API"; }';
const FALLA = /La carta trae código del panel/;

describe('sinPanelEnLaCarta', () => {
  it('una carta sin nada del panel pasa, también con nombres parecidos', async () => {
    await expect(
      construir({
        'src/main.js': 'import a from "./comensal/administrar.js"; document.title = a();',
        'src/comensal/administrar.js': PANTALLA,
      }),
    ).resolves.toBeTruthy();
  });

  it.each([
    ['un import estático', { 'src/main.js': 'import p from "./admin/pantalla.js"; document.title = p();' }],
    ['un import() directo', { 'src/main.js': 'window.abrir = () => import("./admin/pantalla.js");' }],
    [
      'dos saltos: la entrada carga el área del personal y ésa una pantalla',
      {
        'src/main.js': 'window.abrir = () => import("./personal/Area.js");',
        'src/personal/Area.js': 'import p from "../admin/pantalla.js"; export default () => p();',
      },
    ],
    [
      'un componente sin URL propia que se reexporta por el camino',
      {
        'src/main.js': 'import { p } from "./compartido/indice.js"; document.title = p();',
        'src/compartido/indice.js': 'export { default as p } from "../admin/pantalla.js";',
      },
    ],
  ])('falla el build con %s', async (_como, archivos) => {
    await expect(construir({ ...archivos, 'src/admin/pantalla.js': PANTALLA })).rejects.toThrow(FALLA);
  });

  it('falla también con una constante que Vite incrusta y no queda como módulo en ningún trozo', async () => {
    await expect(
      construir({
        'src/main.js': 'import { CLAVE } from "./admin/almacen.js"; document.title = CLAVE;',
        'src/admin/almacen.js': 'export const CLAVE = "carta.admin.restaurante";',
      }),
    ).rejects.toThrow(FALLA);
  });

  it.each(['firebase', '@firebase/auth'])('falla el build si entra el SDK (%s)', async (paquete) => {
    await expect(
      construir({
        'src/main.js': `import sdk from "${paquete}"; document.title = sdk;`,
        [`node_modules/${paquete}/package.json`]: JSON.stringify({ name: paquete, type: 'module', main: 'index.js' }),
        [`node_modules/${paquete}/index.js`]: 'export default "sdk";',
      }),
    ).rejects.toThrow(FALLA);
  });

  it('nombra el módulo que se coló, para saber qué quitar', async () => {
    await expect(
      construir({ 'src/main.js': 'import p from "./admin/pantalla.js"; document.title = p();', 'src/admin/pantalla.js': PANTALLA }),
    ).rejects.toThrow(/admin\/pantalla\.js \(lo importa src\/main\.js\)/);
  });

  it('sólo mira el pase de la carta: el del panel lleva justo esos módulos', () => {
    const solo = sinPanelEnLaCarta().applyToEnvironment as (entorno: { name: string }) => boolean;
    expect(solo({ name: 'client' })).toBe(true);
    expect(solo({ name: 'panel' })).toBe(false);
  });
});
