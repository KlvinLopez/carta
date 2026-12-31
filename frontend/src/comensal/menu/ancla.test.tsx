import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { BarraCuenta } from '../cuenta/BarraCuenta';
import { BarraUnirme } from '../llave/BarraUnirme';
import { BarraOrden } from '../orden/BarraOrden';
import type { ControladorOrden } from '../orden/useOrden';

/** jsdom no mide ni ancla: aquí se vigila lo escrito; que la página no salte lo mide el paso «m» de `scripts/verificar-pwa.mjs`. */
const RAIZ = join('src');
function archivosCss(carpeta: string): string[] {
  return readdirSync(carpeta).flatMap((n) => {
    const ruta = join(carpeta, n);
    return statSync(ruta).isDirectory() ? archivosCss(ruta) : ruta.endsWith('.css') ? [ruta] : [];
  });
}
const reglas = (css: string) => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1]!.trim(), cuerpo: m[2]! }));

const BARRAS = [
  ['mirando el menú', () => <BarraUnirme numeroMesa={1} cantidad={0} subtotal={0} aviso={null} onVerOrden={() => {}} onUnirme={() => {}} />],
  ['en la mesa', () => <BarraOrden controlador={{ cantidad: 0, orden: null, adelanto: { piezas: 0, centavos: 0 } } as unknown as ControladorOrden} estado={null} aviso={null} onAbrir={() => {}} />],
  ['con la cuenta cerrada', () => <BarraCuenta cuenta={null} aviso={null} onAbrir={() => {}} />],
] as const;

describe('el menú no salta si alguien desliza mientras carga', () => {
  // @ac AC-04.3
  it.each(BARRAS)('%s, lo que la barra deja en la página es el espaciador', (_, barra) => {
    const { container } = render(barra());
    const [primero] = container.children;
    expect(primero!.getAttribute('aria-hidden')).toBe('true');
    expect(primero!.className).toMatch(/espaciador/);
  });

  // @ac AC-04.3
  it('sólo salen del ancla el espaciador del comensal y las pantallas del panel que compensan solas', () => {
    const conAncla = archivosCss(RAIZ).flatMap((ruta) =>
      reglas(readFileSync(ruta, 'utf8'))
        .filter((r) => /overflow-anchor/.test(r.cuerpo))
        .map((r) => ({ donde: `${relative(RAIZ, ruta).split(sep).join('/')} ${r.selector}`, ancla: /overflow-anchor:\s*([\w-]+)/.exec(r.cuerpo)?.[1] })),
    );
    expect(conAncla.sort((a, b) => a.donde.localeCompare(b.donde))).toEqual([
      // El panel (T-4.84): estas dos compensan solas lo que entra encima de «Continuar» y de «Guardar» (`useBotonesFijos`).
      // Con el ancla del navegador se contaría dos veces y el botón se movería debajo del dedo.
      { donde: 'admin/alta/Alta.module.css .revision', ancla: 'none' },
      { donde: 'admin/menu/Menu.module.css .formulario', ancla: 'none' },
      // Y al crear un restaurante, la frase de los términos entra encima de «Acepto y sigo» (T-4.117).
      { donde: 'admin/textos/Textos.module.css .alCrear', ancla: 'none' },
      // El comensal (T-4.121): con el menú puesto, la página se sigue anclando.
      { donde: 'comensal/menu/Barra.module.css .espaciador', ancla: 'none' },
    ]);
  });
});
