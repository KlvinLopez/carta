// T-4.118 · La vista previa de un enlace en un chat (AC-49.30, Spec 011).
//
// Se lee lo que un chat baja: los dos documentos **ya construidos**, con la configuración de verdad. Los valores van
// escritos aquí a mano y la lista es cerrada: un nombre de restaurante, una mesa, un `og:url` o una etiqueta de más la
// ponen en rojo.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const FRONTEND = resolve(__dirname, '..');
const IMAGEN = 'compartir.png';
/** La dirección que piden los chats: absoluta y la de producción, también en staging y en el panel. */
const URL_DE_LA_IMAGEN = 'https://carta.cooking/compartir.png';

const COMUNES = {
  'og:type': 'website',
  'og:site_name': 'Carta',
  'og:locale': 'es_MX',
  'og:image': URL_DE_LA_IMAGEN,
  'og:image:width': '1200',
  'og:image:height': '630',
  'twitter:card': 'summary_large_image',
};

const LINEA_DE_LA_CARTA = 'Menú visual por QR: arma tu orden con tu mesa y el mesero la recibe en su teléfono.';
const LINEA_DEL_PANEL = 'El panel de tu restaurante: menú, mesas, personal y pedidos.';

const DOCUMENTOS = [
  ['index.html', 'Carta', LINEA_DE_LA_CARTA],
  ['panel.html', 'Carta · Panel', LINEA_DEL_PANEL],
] as const;

let carpeta: string;
let dist: string;

beforeAll(() => {
  carpeta = mkdtempSync(join(tmpdir(), 'vista-previa-'));
  // La carpeta de trabajo es la temporal: `scripts/armazon.mjs` busca `dist/` ahí al armar la precarga.
  dist = join(carpeta, 'dist');
  const vite = join(FRONTEND, 'node_modules', 'vite', 'bin', 'vite.js');
  const r = spawnSync(
    process.execPath,
    [vite, 'build', FRONTEND, '--config', join(FRONTEND, 'vite.config.ts'), '--outDir', dist, '--emptyOutDir'],
    { cwd: carpeta, env: { ...process.env, NODE_ENV: 'production', VITE_SW_APAGADO: '' }, encoding: 'utf8' },
  );
  if (r.status !== 0) throw new Error(`El build falló:\n${r.stdout}\n${r.stderr}`);
}, 120_000);

afterAll(() => rmSync(carpeta, { recursive: true, force: true }));

/** El título y todo lo que un chat lee de un documento: las `meta` con `property` y las de nombre que describen. */
function vistaPrevia(documento: string) {
  const html = readFileSync(join(dist, documento), 'utf8');
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const metas = [...doc.querySelectorAll('meta')]
    .map((m) => [m.getAttribute('property') ?? m.getAttribute('name') ?? '', m.getAttribute('content') ?? ''] as const)
    .filter(([clave]) => clave === 'description' || /^(?:og|twitter):/.test(clave));
  return { doc, metas, enElCuerpo: doc.body.querySelectorAll('meta[property]').length };
}

describe('la vista previa de un enlace en un chat', () => {
  // @ac AC-49.30
  it.each(DOCUMENTOS)('%s dice sólo «%s», su línea y la imagen de Carta', (documento, titulo, linea) => {
    const { doc, metas, enElCuerpo } = vistaPrevia(documento);
    expect(doc.title).toBe(titulo);
    // Sin repetidas y sin ninguna de más: `og:url` repetiría el código de la mesa.
    expect(metas.map(([clave]) => clave).sort()).toEqual(
      ['description', 'og:title', 'og:description', ...Object.keys(COMUNES)].sort(),
    );
    expect(Object.fromEntries(metas)).toEqual({
      description: linea,
      'og:title': titulo,
      'og:description': linea,
      ...COMUNES,
    });
    expect(enElCuerpo).toBe(0);
  });

  // @ac AC-49.30
  it('la imagen queda en la raíz del build, mide 1200 × 630 y pesa poco', () => {
    const bytes = readFileSync(join(dist, IMAGEN));
    expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([1200, 630]);
    // WhatsApp documenta menos de 600 KB; el margen es por quien pida menos.
    expect(statSync(join(dist, IMAGEN)).size).toBeLessThan(300 * 1024);
  });

  // @ac AC-49.30
  it('la imagen no entra en la precarga del service worker: ningún teléfono la baja para usar Carta', () => {
    const worker = readFileSync(join(dist, 'sw.js'), 'utf8');
    // El control: la lista de precarga sí se lee aquí.
    expect(worker).toContain('"url":"icono-192.png"');
    expect(worker).not.toContain('compartir');
  });
});
