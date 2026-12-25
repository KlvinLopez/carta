// T-4.81: la lista del código es la del anexo de la Spec 009, palabra por palabra. Si alguien de cocina cambia una, se
// cambia en los dos sitios.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { EXCEPCIONES, NO_VALEN_EN_UN_TEXTO, PALABRAS } from './lista';

const NOMBRE: Record<string, string> = {
  lacteos: 'Lácteos',
  huevo: 'Huevo',
  gluten: 'Gluten',
  cacahuate: 'Cacahuate',
  frutos_secos: 'Nueces y frutos secos',
  soya: 'Soya',
  ajonjoli: 'Ajonjolí',
  pescado: 'Pescado',
  mariscos: 'Mariscos',
  mostaza: 'Mostaza',
  apio: 'Apio',
  coco: 'Coco',
  lupino: 'Lupino',
  sulfitos: 'Sulfitos',
};

/** Las filas de una tabla del anexo: la primera columna y las palabras de la segunda. */
function tablaDelAnexo(encabezado: string): [string, string[]][] {
  // vitest corre con `frontend/` como directorio de trabajo (npm --prefix frontend).
  const spec = readFileSync(resolve(process.cwd(), '../docs/specs/009-ingredientes-del-platillo/spec.md'), 'utf8');
  const lineas = spec.slice(spec.indexOf('## Anexo — La lista de palabras')).split(/\r?\n/);
  const inicio = lineas.indexOf(encabezado);
  if (inicio < 0) throw new Error(`El anexo ya no tiene la tabla «${encabezado}»`);
  const filas = lineas.slice(inicio + 2);
  return filas.slice(0, filas.findIndex((l) => !l.startsWith('|'))).map((fila) => {
    const [, nombre, palabras] = fila.split('|').map((x) => x.trim());
    return [nombre!, palabras!.split(', ')];
  });
}

const enElCodigo = (listas: Record<string, string>): [string, string[]][] =>
  Object.entries(listas).map(([opcion, palabras]) => [NOMBRE[opcion] ?? opcion, palabras.split(', ')]);
const porNombre = (filas: [string, string[]][]) => Object.fromEntries(filas);

describe('T-4.81 · la lista es la del anexo', () => {
  const anexo = tablaDelAnexo('| Alérgeno | Palabras |');
  const sueltas = anexo.flatMap(([, palabras]) => palabras);

  // @ac AC-47.3
  it('las palabras de cada alérgeno, las mismas y en el mismo orden', () => {
    expect(porNombre(enElCodigo(PALABRAS))).toEqual(porNombre(anexo.map(([n, p]) => [n, p.map((x) => x.replaceAll('**', ''))])));
  });

  // @ac AC-47.3
  it('las que no valen en un texto son las que el anexo pone en negritas', () => {
    const negritas = sueltas.filter((p) => p.startsWith('**')).map((p) => p.replaceAll('**', ''));
    expect([...NO_VALEN_EN_UN_TEXTO].sort()).toEqual(negritas.sort());
  });

  // @ac AC-47.3
  it('las excepciones', () => {
    expect(porNombre(enElCodigo(EXCEPCIONES))).toEqual(porNombre(tablaDelAnexo('| No marca | Cuando dice |')));
  });

  it('son las que el anexo dice que son: 213 palabras, 210 en un texto y 24 excepciones', () => {
    const distintas = new Set(Object.values(PALABRAS).flatMap((p) => p.split(', ')));
    expect(distintas.size).toBe(213);
    expect([...distintas].filter((p) => !NO_VALEN_EN_UN_TEXTO.includes(p))).toHaveLength(210);
    expect(Object.values(EXCEPCIONES).flatMap((p) => p.split(', '))).toHaveLength(24);
  });
});
