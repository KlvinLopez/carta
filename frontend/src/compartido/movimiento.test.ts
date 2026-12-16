import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

// Reglas 15, 19 y 21 de /diseno-visual §Movimiento, vigiladas sobre todos los .css de src/ (T-4.11).
function archivosCss(carpeta: string): string[] {
  return readdirSync(carpeta).flatMap((n) => {
    const ruta = join(carpeta, n);
    return statSync(ruta).isDirectory() ? archivosCss(ruta) : ruta.endsWith('.css') ? [ruta] : [];
  });
}
const todos = archivosCss('src').map((ruta) => ({ ruta, css: readFileSync(ruta, 'utf8') }));

/** Cuerpo de cada @keyframes (con llaves anidadas). */
function keyframes(css: string): { nombre: string; cuerpo: string }[] {
  const salida: { nombre: string; cuerpo: string }[] = [];
  for (const m of css.matchAll(/@keyframes\s+([\w-]+)\s*\{/g)) {
    let nivel = 1;
    let i = m.index! + m[0].length;
    const inicio = i;
    while (i < css.length && nivel > 0) {
      if (css[i] === '{') nivel += 1;
      else if (css[i] === '}') nivel -= 1;
      i += 1;
    }
    salida.push({ nombre: m[1]!, cuerpo: css.slice(inicio, i - 1) });
  }
  return salida;
}

// Desplazamiento de fondo del esqueleto (`brillo`, existente desde T-2.4): pinta, no mueve el layout.
const PERMITIDOS = new Set(['brillo']);
const PROHIBIDAS = /\b(width|height|top|left|right|bottom|margin[\w-]*|padding[\w-]*|inset|flex[\w-]*|gap|font-size)\s*:/;

describe('regla 19: los @keyframes sólo mueven transform y opacity', () => {
  it('ningún @keyframes anima propiedades de layout', () => {
    const culpables = todos.flatMap(({ ruta, css }) =>
      keyframes(css)
        .filter((k) => !PERMITIDOS.has(k.nombre) && PROHIBIDAS.test(k.cuerpo))
        .map((k) => `${ruta}: ${k.nombre}`),
    );
    expect(culpables).toEqual([]);
  });

  it('ninguna transition nombra propiedades de layout', () => {
    const culpables = todos.flatMap(({ ruta, css }) =>
      [...css.matchAll(/transition(?:-property)?\s*:([^;]+);/g)]
        .filter((m) => /\b(width|height|top|left|right|bottom|margin|padding)\b/.test(m[1]!))
        .map((m) => `${ruta}: ${m[0]}`),
    );
    expect(culpables).toEqual([]);
  });
});

describe('regla 15: nada pasa de 300 ms salvo la hoja y la celebración', () => {
  it('toda duración de animation/transition es ≤ 300 ms (la hoja usa var(--duracion-hoja); el confeti 1.7 s; los bucles de espera, su ciclo)', () => {
    const EXCEPCIONES = [/duracion-hoja/, /Confeti\.module\.css/, /\binfinite\b/, /arranque-ayuda/, /agregado-sale/];
    const culpables: string[] = [];
    for (const { ruta, css } of todos) {
      for (const m of css.matchAll(/(?:animation|transition)\s*:([^;]+);/g)) {
        const texto = m[1]!;
        if (EXCEPCIONES.some((e) => e.test(texto) || e.test(ruta))) continue;
        for (const d of texto.matchAll(/(?<![\w.-])(\d*\.?\d+)(ms|s)\b/g)) {
          const ms = Number(d[1]) * (d[2] === 's' ? 1000 : 1);
          // el retardo (segundo tiempo) no cuenta como duración; basta con que la primera sea ≤ 300
          if (ms > 300) culpables.push(`${ruta}: ${m[0]}`);
          break;
        }
      }
    }
    expect(culpables).toEqual([]);
  });
});

describe('regla 22: ningún bucle infinito en un control que se toca', () => {
  it('los bucles de espera viven en elementos que no se tocan (esqueleto, anillo, cocina, onda, girar)', () => {
    const PERMITIDOS_BUCLE = /\.(bloque|anillo|preparando|alerta|espera|esqueleto)\b|::after|::before/;
    const culpables: string[] = [];
    for (const { ruta, css } of todos) {
      for (const m of css.matchAll(/([^{}]+)\{([^{}]*\binfinite\b[^{}]*)\}/g)) {
        const selector = m[1]!.trim().split('\n').pop()!;
        if (!PERMITIDOS_BUCLE.test(selector)) culpables.push(`${ruta}: ${selector}`);
      }
    }
    expect(culpables).toEqual([]);
  });
});

describe('regla 21: con movimiento reducido todo queda en 1 ms', () => {
  it('base.css lo fija para todo elemento', () => {
    const base = readFileSync('src/compartido/base.css', 'utf8');
    expect(base).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*animation-duration: 1ms !important/);
    expect(base).toMatch(/transition-duration: 1ms !important/);
  });
});
