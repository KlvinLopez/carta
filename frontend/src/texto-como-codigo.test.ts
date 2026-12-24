// Ninguna fuente de las dos páginas usa una función que convierte texto en página o en código (AC-43.16, T-4.42). React
// pinta como texto todo lo que se le da; esto vigila que nadie se salga de ahí. En el navegador, además, la política de
// Trusted Types lo detiene (AC-43.15): esta prueba lo dice antes, y nombra el archivo y la línea.
//
// Mira el árbol sintáctico, no el texto: un comentario que nombre `innerHTML` no cuenta, y `nodo['innerHTML']` sí.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const RAIZ = __dirname;

// Nombres que en el navegador sólo significan eso, los use quien los use.
const NOMBRES = new Set([
  'innerHTML',
  'outerHTML',
  'insertAdjacentHTML',
  'dangerouslySetInnerHTML',
  'setHTMLUnsafe',
  'parseHTMLUnsafe',
  'setHTML',
  'parseFromString',
  'createContextualFragment',
  'srcdoc',
  'srcDoc',
  'execScript',
  'importScripts',
]);
const FUNCIONES = new Set(['eval', 'Function', 'Worker', 'SharedWorker']);
const ESCRITURAS = new Set(['write', 'writeln']);
const RELOJES = new Set(['setTimeout', 'setInterval']);
// Elementos que ejecutan o cargan un documento.
const ETIQUETAS = new Set(['script', 'iframe', 'object', 'embed', 'base']);
/** La única excepción, por su archivo. */
const PERMITIDO: Record<string, string> = {
  // La política `carta`, que sólo acepta `/sw.js`.
  'pwa/registro.ts': 'createPolicy',
};

function fuentes(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const ruta = join(dir, n);
    if (statSync(ruta).isDirectory()) return n === 'mocks' ? [] : fuentes(ruta);
    return /\.(ts|tsx)$/.test(n) && !/\.(test|d)\./.test(n) && !/^utilesPrueba\./.test(n) ? [ruta] : [];
  });
}

/** Cada uso prohibido, como `nombre:línea`. */
function usos(codigo: string, nombre = 'x.tsx'): string[] {
  const arbol = ts.createSourceFile(nombre, codigo, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const salida: string[] = [];
  const anotar = (que: string, nodo: ts.Node) =>
    void salida.push(`${que}:${arbol.getLineAndCharacterOfPosition(nodo.getStart(arbol)).line + 1}`);
  /** El último nombre de lo que se llama: `eval`, `window.eval`, `globalThis['eval']`. */
  const nombreDe = (e: ts.Expression): string =>
    ts.isIdentifier(e)
      ? e.text
      : ts.isPropertyAccessExpression(e)
        ? e.name.text
        : ts.isElementAccessExpression(e) && ts.isStringLiteralLike(e.argumentExpression)
          ? e.argumentExpression.text
          : ts.isParenthesizedExpression(e)
            ? nombreDe(e.expression)
            : '';
  const visitar = (nodo: ts.Node): void => {
    if ((ts.isIdentifier(nodo) || ts.isStringLiteralLike(nodo)) && NOMBRES.has(nodo.text)) anotar(nodo.text, nodo);
    if (ts.isIdentifier(nodo) && nodo.text === 'createPolicy') anotar('createPolicy', nodo);
    if (ts.isCallExpression(nodo) || ts.isNewExpression(nodo)) {
      const que = nombreDe(nodo.expression);
      const [primero, segundo] = nodo.arguments ?? [];
      if (FUNCIONES.has(que)) anotar(que, nodo);
      if (ESCRITURAS.has(que) && /\bdocument\b/.test(nodo.expression.getText(arbol))) anotar(`document.${que}`, nodo);
      if (RELOJES.has(que) && primero && (ts.isStringLiteralLike(primero) || ts.isTemplateExpression(primero))) anotar(que, nodo);
      if (/^createElement(?:NS)?$/.test(que)) {
        const etiqueta = que === 'createElement' ? primero : segundo;
        if (etiqueta && ts.isStringLiteralLike(etiqueta) && ETIQUETAS.has(etiqueta.text.toLowerCase())) anotar(`<${etiqueta.text}>`, nodo);
      }
      if (/^setAttribute(?:NS)?$/.test(que)) {
        const atributo = que === 'setAttribute' ? primero : segundo;
        if (!atributo || !ts.isStringLiteralLike(atributo) || /^on|^srcdoc$/i.test(atributo.text)) anotar('setAttribute', nodo);
      }
    }
    if ((ts.isJsxOpeningElement(nodo) || ts.isJsxSelfClosingElement(nodo)) && ts.isIdentifier(nodo.tagName) && ETIQUETAS.has(nodo.tagName.text)) {
      anotar(`<${nodo.tagName.text}>`, nodo);
    }
    ts.forEachChild(nodo, visitar);
  };
  visitar(arbol);
  return salida;
}

describe('ninguna fuente convierte texto en página ni en código', () => {
  // @ac AC-43.16
  it('en todo frontend/src, salvo la política del worker', () => {
    const encontrados: string[] = [];
    let mirados = 0;
    for (const archivo of fuentes(RAIZ)) {
      const ruta = relative(RAIZ, archivo).replaceAll('\\', '/');
      mirados += 1;
      const permitido = PERMITIDO[ruta];
      encontrados.push(...usos(readFileSync(archivo, 'utf8'), archivo).filter((u) => !(permitido && u.startsWith(`${permitido}:`))).map((u) => `${ruta} → ${u}`));
    }
    expect(encontrados).toEqual([]);
    // Que la lista no salga vacía por no haber mirado nada.
    expect(mirados).toBeGreaterThan(150);
    expect(usos(readFileSync(join(RAIZ, 'pwa/registro.ts'), 'utf8')).some((u) => u.startsWith('createPolicy:'))).toBe(true);
  });

  it.each([
    ['nodo.innerHTML = texto;', 'innerHTML'],
    ["nodo['innerHTML'] = texto;", 'innerHTML'],
    ['nodo.outerHTML += texto;', 'outerHTML'],
    ["nodo.insertAdjacentHTML('beforeend', texto);", 'insertAdjacentHTML'],
    ['const x = <p dangerouslySetInnerHTML={{ __html: texto }} />;', 'dangerouslySetInnerHTML'],
    ['const p = { dangerouslySetInnerHTML: { __html: texto } };', 'dangerouslySetInnerHTML'],
    ['const x = <iframe srcDoc={texto} />;', 'srcDoc'],
    ["new DOMParser().parseFromString(texto, 'text/html');", 'parseFromString'],
    ['rango.createContextualFragment(texto);', 'createContextualFragment'],
    ['nodo.setHTMLUnsafe(texto);', 'setHTMLUnsafe'],
    ['document.write(texto);', 'document.write'],
    ['window.document.writeln(texto);', 'document.writeln'],
    ['eval(texto);', 'eval'],
    ['window.eval(texto);', 'eval'],
    ['new Function(texto)();', 'Function'],
    ["setTimeout('correr()', 10);", 'setTimeout'],
    ['setInterval(`correr(${texto})`, 10);', 'setInterval'],
    ["document.createElement('script');", '<script>'],
    ["document.createElementNS(svg, 'script');", '<script>'],
    ['const x = <script src={texto} />;', '<script>'],
    ['const x = <iframe src={texto}></iframe>;', '<iframe>'],
    ["nodo.setAttribute('onclick', texto);", 'setAttribute'],
    ['nodo.setAttribute(nombre, texto);', 'setAttribute'],
    ["trustedTypes.createPolicy('otra', reglas);", 'createPolicy'],
    ["new Worker('/x.js');", 'Worker'],
  ])('lo ve: %s', (codigo, que) => {
    expect(usos(codigo).map((u) => u.replace(/:\d+$/, ''))).toContain(que);
  });

  it.each([
    '// nodo.innerHTML = texto',
    '/* eval(texto) */ const x = 1;',
    'const x = <p>{texto}</p>;',
    'nodo.textContent = texto;',
    'setTimeout(() => correr(texto), 10);',
    "document.createElement('canvas');",
    'flujo.write(texto);',
    "nodo.setAttribute('aria-hidden', 'true');",
  ])('no señala lo que no lo es: %s', (codigo) => {
    expect(usos(codigo)).toEqual([]);
  });

  it('los dos documentos no traen código en línea', () => {
    for (const pagina of ['index.html', 'panel.html']) {
      const html = readFileSync(join(RAIZ, '..', pagina), 'utf8');
      const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
      expect(scripts).toHaveLength(1);
      expect(scripts[0]![1]).toMatch(/type="module" src="\/src\/(main|panel)\.tsx"/);
      expect(scripts[0]![2]).toBe('');
      expect(html).not.toMatch(/\son[a-z]+\s*=|javascript:|<iframe|<base/i);
    }
  });
});
