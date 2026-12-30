// Ninguna fuente de las dos páginas usa una función que convierte texto en página o en código (AC-43.16, T-4.42). React
// pinta como texto todo lo que se le da; esto vigila que nadie se salga de ahí. En el navegador, además, la política de
// Trusted Types lo detiene (AC-43.15): esta prueba lo dice antes, y nombra el archivo y la línea.
//
// Mira el árbol sintáctico, no el texto: un comentario que nombre `innerHTML` no cuenta, y `nodo['innerHTML']` sí. Ve las
// formas directas, no todas: no sigue una variable (`nodo[clave] = texto`, otro nombre para `Function`,
// `createElement(etiqueta)`, `href={direccion}`). Para eso quedan, en el navegador, Trusted Types y `script-src`.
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
/** Las dos excepciones, por su archivo. */
const PERMITIDO: Record<string, readonly string[]> = {
  // La política `carta`, que sólo acepta `/sw.js`, y el registro del worker con lo que ella aprueba.
  'pwa/registro.ts': ['createPolicy', 'register'],
  // La política `carta-avisos`, que sólo acepta `/admin/avisos/sw.js` (lo prueba `avisos/navegador.test.ts`).
  'avisos/navegador.ts': ['createPolicy', 'register'],
  // El worker de avisos del personal, con lo que aprueba la política `carta` (lo prueba `personal/avisos/avisos.test.tsx`).
  'personal/avisos/navegador.ts': ['register'],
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
  const sinParentesis = (e: ts.Expression): ts.Expression =>
    ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) ? sinParentesis(e.expression) : e;
  /** Un texto a la vista: literal, plantilla, suma o la rama de una condición. Una suma nunca es una función. */
  const esTexto = (e: ts.Expression): boolean => {
    const x = sinParentesis(e);
    return (
      ts.isStringLiteralLike(x) ||
      ts.isTemplateExpression(x) ||
      (ts.isBinaryExpression(x) &&
        (x.operatorToken.kind === ts.SyntaxKind.PlusToken ||
          ([ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(x.operatorToken.kind) &&
            (esTexto(x.left) || esTexto(x.right))))) ||
      (ts.isConditionalExpression(x) && (esTexto(x.whenTrue) || esTexto(x.whenFalse)))
    );
  };
  const esLiteral = (e: ts.Expression | undefined): boolean => e !== undefined && ts.isStringLiteralLike(sinParentesis(e));
  const visitar = (nodo: ts.Node): void => {
    if ((ts.isIdentifier(nodo) || ts.isStringLiteralLike(nodo)) && NOMBRES.has(nodo.text)) anotar(nodo.text, nodo);
    if (ts.isIdentifier(nodo) && nodo.text === 'createPolicy') anotar('createPolicy', nodo);
    if (ts.isCallExpression(nodo) || ts.isNewExpression(nodo)) {
      const que = nombreDe(nodo.expression);
      const [primero, segundo] = nodo.arguments ?? [];
      if (FUNCIONES.has(que)) anotar(que, nodo);
      if (ESCRITURAS.has(que) && /\bdocument\b/.test(nodo.expression.getText(arbol))) anotar(`document.${que}`, nodo);
      if (RELOJES.has(que) && primero && esTexto(primero)) anotar(que, nodo);
      // Un módulo o un worker es código: su dirección va escrita, nunca en una variable.
      if (nodo.expression.kind === ts.SyntaxKind.ImportKeyword && !esLiteral(primero)) anotar('import()', nodo);
      if (que === 'register' && !esLiteral(primero)) anotar(que, nodo);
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
      const permitidos = PERMITIDO[ruta] ?? [];
      encontrados.push(...usos(readFileSync(archivo, 'utf8'), archivo).filter((u) => !permitidos.includes(u.replace(/:\d+$/, ''))).map((u) => `${ruta} → ${u}`));
    }
    expect(encontrados).toEqual([]);
    // Que la lista no salga vacía por no haber mirado nada.
    expect(mirados).toBeGreaterThan(150);
    const delRegistro = usos(readFileSync(join(RAIZ, 'pwa/registro.ts'), 'utf8')).map((u) => u.replace(/:\d+$/, ''));
    expect([...new Set(delRegistro)].sort()).toEqual([...PERMITIDO['pwa/registro.ts']!].sort());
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
    ["setTimeout('correr(' + texto + ')', 10);", 'setTimeout'],
    ['window.setTimeout((inicio + fin) as never, 10);', 'setTimeout'],
    ["setTimeout(listo ? correr : 'correr()', 10);", 'setTimeout'],
    ["setInterval(correr ?? 'correr()', 10);", 'setInterval'],
    ['await import(direccion);', 'import()'],
    ['import(`./${nombre}.js`);', 'import()'],
    ["import('https://' + sitio);", 'import()'],
    ['navigator.serviceWorker.register(direccion);', 'register'],
    ['contenedor.serviceWorker?.register(direccionDe(x), opciones);', 'register'],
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
    'setTimeout(correr, 10 + espera);',
    'setInterval(crearLatido(texto), 10);',
    "import('./cargado');",
    "navigator.serviceWorker.register('/sw.js');",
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
