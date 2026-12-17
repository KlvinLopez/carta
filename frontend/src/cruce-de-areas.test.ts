// La política de permisos (cámara sólo en `/admin`, AC-41.14, T-4.17) se fija por **documento**: el navegador la toma
// de la carga y no la cambia al moverse dentro de la SPA. Un `Link`, `NavLink`, `Navigate` o `navigate()` que cruce de
// un área a otra (`/admin` ↔ `/m` ↔ `/staff`) dejaría la cámara abierta fuera del panel o cerrada dentro. Un cruce
// entre áreas tiene que recargar el documento: `<a href>` o `reloadDocument` (02 §12).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

type Area = 'admin' | 'comensal' | 'personal';

const RAIZ = __dirname;

function fuentes(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const ruta = join(dir, n);
    if (statSync(ruta).isDirectory()) return n === 'mocks' ? [] : fuentes(ruta);
    return /\.(ts|tsx)$/.test(n) && !/\.test\./.test(n) && !/^utilesPrueba\./.test(n) ? [ruta] : [];
  });
}

/** El área de un archivo por su carpeta; `null` para lo común (`compartido/`, `App.tsx`…), que sirve a todas. */
function areaDelArchivo(archivo: string): Area | null {
  const primera = relative(RAIZ, archivo).split(sep)[0];
  return primera === 'admin' || primera === 'comensal' || primera === 'personal' ? primera : null;
}

/** El área a la que apunta un destino literal, o `null` si no es de ningún área (`/`, relativo, dinámico). */
function areaDelDestino(destino: string): Area | null {
  if (/^\/admin(?:[/?#]|$)/.test(destino)) return 'admin';
  if (/^\/m(?:[/?#]|$)/.test(destino)) return 'comensal';
  if (/^\/staff(?:[/?#]|$)/.test(destino)) return 'personal';
  return null;
}

interface Navegacion {
  destino: string;
  recarga: boolean;
  fragmento: string;
}

/** Los destinos literales de la navegación del enrutador (y de `destino=` de `NoEncontrada`, que es un `Link`). */
function navegaciones(codigo: string): Navegacion[] {
  const salida: Navegacion[] = [];
  const literal = String.raw`\{?\s*[\x60'"]([^\x60'"]*)`;
  for (const m of codigo.matchAll(new RegExp(String.raw`<(?:Link|NavLink|Navigate)\b([^>]*?)\bto=` + literal + String.raw`([^>]*)>`, 'g'))) {
    const fragmento = m[0];
    salida.push({ destino: m[2]!, recarga: /\breloadDocument\b/.test(fragmento), fragmento });
  }
  for (const m of codigo.matchAll(new RegExp(String.raw`\bnavigate\(\s*[\x60'"]([^\x60'"]*)`, 'g'))) {
    salida.push({ destino: m[1]!, recarga: false, fragmento: m[0] });
  }
  for (const m of codigo.matchAll(new RegExp(String.raw`\bdestino=` + literal, 'g'))) {
    salida.push({ destino: m[1]!, recarga: false, fragmento: m[0] });
  }
  return salida;
}

describe('ningún paso del enrutador cruza de un área a otra (AC-41.14)', () => {
  // @ac AC-41.14
  it('un Link, NavLink, Navigate o navigate() sólo apunta a su propia área; lo común no apunta a ninguna', () => {
    const cruces: string[] = [];
    let vistas = 0;
    for (const archivo of fuentes(RAIZ)) {
      const origen = areaDelArchivo(archivo);
      for (const n of navegaciones(readFileSync(archivo, 'utf8'))) {
        vistas += 1;
        const destino = areaDelDestino(n.destino);
        if (destino === null || n.recarga) continue;
        // Lo común se pinta en cualquier área: no puede llevar a una por el enrutador.
        if (origen !== destino) cruces.push(`${relative(RAIZ, archivo)}: ${n.fragmento.trim()}`);
      }
    }
    // Si el extractor dejara de ver los `Link` del panel, la prueba pasaría vacía.
    expect(vistas).toBeGreaterThan(5);
    expect(cruces).toEqual([]);
  });

  // @ac AC-41.14
  it('el extractor ve los cruces y acepta reloadDocument', () => {
    const codigo = [
      '<Link to="/admin/menu" className={x}>',
      '<NavLink key={r} to={`/staff/${slug}`} className={e}>',
      '<Navigate to={`/m/${codigo}`} replace />',
      'navigate(`/admin/pedidos`)',
      '<NoEncontrada destino="/staff/x" />',
      '<Link reloadDocument to="/m/abc">',
    ].join('\n');
    const encontradas = navegaciones(codigo).map((n) => [areaDelDestino(n.destino), n.recarga]);
    expect(encontradas).toEqual([
      ['admin', false],
      ['personal', false],
      ['comensal', false],
      ['comensal', true],
      ['admin', false],
      ['personal', false],
    ]);
    expect(areaDelDestino('/administrador')).toBeNull();
    expect(areaDelDestino('/menu')).toBeNull();
    expect(areaDelDestino('/api/v1/admin/x')).toBeNull();
    expect(areaDelArchivo(join(RAIZ, 'admin', 'Area.tsx'))).toBe('admin');
    expect(areaDelArchivo(join(RAIZ, 'compartido', 'pantalla', 'NoEncontrada.tsx'))).toBeNull();
  });
});
