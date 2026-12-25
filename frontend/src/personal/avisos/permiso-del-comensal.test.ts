// A un comensal nunca se le pide el permiso de notificaciones, aunque use la misma dirección y el mismo teléfono que el
// personal (AC-45.35). Se recorre `comensal/`, la entrada de la carta (`main.tsx`, `App.tsx`) y todo lo que importan,
// directa o indirectamente. La única puerta que no se cruza es el `import()` con que `App.tsx` trae el área del personal
// al entrar en `/staff`.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const RAIZ = resolve(__dirname, '../..');
/** Por donde se llega al permiso o a una suscripción. */
const PROHIBIDOS = new Set(['Notification', 'requestPermission', 'pushManager', 'PushManager', 'showNotification', 'pedirPermiso']);

function fuentes(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const ruta = join(dir, n);
    if (statSync(ruta).isDirectory()) return fuentes(ruta);
    return /\.(ts|tsx)$/.test(n) && !/\.(test|d)\./.test(n) && !/^utilesPrueba\./.test(n) ? [ruta] : [];
  });
}

function resolverModulo(desde: string, modulo: string): string | null {
  if (!modulo.startsWith('.')) return null;
  const base = resolve(dirname(desde), modulo);
  return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx'), base].find((r) => /\.tsx?$/.test(r) && existsSync(r)) ?? null;
}

/** Lo que un archivo nombra: sus identificadores prohibidos y los módulos que importa (también con `import()`). */
function mirar(ruta: string, codigo: string): { usos: string[]; modulos: string[]; perezosos: string[] } {
  const arbol = ts.createSourceFile(ruta, codigo, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const usos: string[] = [];
  const modulos: string[] = [];
  const perezosos: string[] = [];
  const visitar = (nodo: ts.Node): void => {
    if ((ts.isIdentifier(nodo) || ts.isStringLiteralLike(nodo)) && PROHIBIDOS.has(nodo.text)) usos.push(nodo.text);
    if ((ts.isImportDeclaration(nodo) || ts.isExportDeclaration(nodo)) && nodo.moduleSpecifier && ts.isStringLiteral(nodo.moduleSpecifier)) {
      modulos.push(nodo.moduleSpecifier.text);
    }
    if (ts.isCallExpression(nodo) && nodo.expression.kind === ts.SyntaxKind.ImportKeyword && nodo.arguments[0] && ts.isStringLiteralLike(nodo.arguments[0])) {
      perezosos.push(nodo.arguments[0].text);
    }
    ts.forEachChild(nodo, visitar);
  };
  visitar(arbol);
  return { usos, modulos, perezosos };
}

const esLaPuertaDelPersonal = (desde: string, modulo: string) => desde === join(RAIZ, 'App.tsx') && modulo === './personal/Area';

function alcanzados(raices: string[]): Map<string, string[]> {
  const vistos = new Map<string, string[]>();
  const porMirar = [...raices];
  while (porMirar.length > 0) {
    const ruta = porMirar.pop()!;
    if (vistos.has(ruta)) continue;
    const { usos, modulos, perezosos } = mirar(ruta, readFileSync(ruta, 'utf8'));
    vistos.set(ruta, usos);
    for (const modulo of [...modulos, ...perezosos.filter((m) => !esLaPuertaDelPersonal(ruta, m))]) {
      const otro = resolverModulo(ruta, modulo);
      if (otro) porMirar.push(otro);
    }
  }
  return vistos;
}

describe('a un comensal nunca se le pide el permiso', () => {
  // @ac AC-45.35
  it('nada en `comensal/` ni en la entrada de la carta, ni en lo que importan, toca las notificaciones', () => {
    const vistos = alcanzados([...fuentes(join(RAIZ, 'comensal')), join(RAIZ, 'main.tsx'), join(RAIZ, 'App.tsx')]);
    const culpables = [...vistos].filter(([, usos]) => usos.length > 0).map(([ruta, usos]) => `${relative(RAIZ, ruta)}: ${usos.join(', ')}`);
    expect(culpables).toEqual([]);
    // Que la lista no salga vacía por no haber mirado nada.
    expect(vistos.size).toBeGreaterThan(40);
    const nombres = [...vistos.keys()].map((r) => relative(RAIZ, r));
    expect(nombres).toContain('compartido/eventos/canal.ts');
    expect(nombres).toContain('pwa/registro.ts');
    expect(nombres).not.toContain('personal/Area.tsx');
  });

  it('y la mirada ve lo que tiene que ver', () => {
    expect(mirar('x.ts', 'void Notification.requestPermission(); registro.pushManager;').usos.sort()).toEqual(['Notification', 'pushManager', 'requestPermission']);
    const delPersonal = alcanzados([join(RAIZ, 'personal/avisos/useAvisosDelAparato.ts')]);
    expect([...delPersonal.values()].flat()).toContain('pedirPermiso');
  });
});
