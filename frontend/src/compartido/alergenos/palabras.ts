// El texto de un platillo, palabra por palabra, y las frases de la lista que hay en él (Spec 009, reglas 1 y 2).
import { EXCEPCIONES, NO_VALEN_EN_UN_TEXTO, PALABRAS } from './lista';
import { conPlural, conSusFormas, palabrasDe } from './opciones';

export interface Palabra {
  /** Sin acentos ni mayúsculas. */
  llana: string;
  inicio: number;
  fin: number;
  /** El número de su trozo. */
  trozo: number;
  /** El número de su frase: la coma no la termina. */
  frase: number;
  /** Lo que hay entre la palabra anterior y ésta. */
  entre: string;
  /** Es lo primero de su trozo: antes no hay ni una cifra. */
  abre: boolean;
}

/** Un texto ya separado. */
export interface Leido {
  texto: string;
  palabras: Palabra[];
  trozos: string[];
}

// Una cifra con su punto o su coma («$1,120.50») no corta el trozo. El guion de corte y los caracteres de ancho cero van
// dentro de la palabra: no se ven, y con ellos «que-so» dejaría de ser queso.
const PIEZAS = /(\p{N}+(?:[.,]\p{N}+)*)|([,.·•\r\n])|[\p{L}\p{M}\u00ad\u200c\u200d]+/gu;

export function separar(texto: string): Leido {
  const palabras: Palabra[] = [];
  const trozos: string[] = [];
  let desde = 0;
  let frase = 0;
  let fin = 0;
  let abre = true;
  for (const pieza of texto.matchAll(PIEZAS)) {
    const [todo, cifra, corte] = pieza;
    if (corte) {
      trozos.push(texto.slice(desde, pieza.index).trim());
      desde = pieza.index + 1;
      if (corte !== ',') frase += 1;
    } else if (!cifra) {
      const llana = /^[a-z]+$/i.test(todo) ? todo.toLowerCase() : palabrasDe(todo.normalize('NFKD')).join('');
      palabras.push({ llana, inicio: pieza.index, fin: pieza.index + todo.length, trozo: trozos.length, frase, entre: texto.slice(fin, pieza.index), abre });
      fin = pieza.index + todo.length;
    }
    abre = !!corte;
  }
  trozos.push(texto.slice(desde).trim());
  return { texto, palabras, trozos };
}

/** Sigue a la anterior sin nada en medio: sólo espacios, o un guion («mahi-mahi»). */
const JUNTO = /^(?:\s+|[\p{Pd}_])$/u;
export const mismoTrozo = (t: Palabra[], i: number): boolean => t[i] !== undefined && t[i].trozo === t[i - 1]?.trozo;
export const pegada = (t: Palabra[], i: number): boolean => mismoTrozo(t, i) && JUNTO.test(t[i]!.entre);
/** Lo mismo, y un renglón no separa: «cóctel de frutos⏎del mar». */
export const seguida = (t: Palabra[], i: number): boolean => t[i] !== undefined && JUNTO.test(t[i].entre);

/** Lo que termina antes de `fin` va seguido de «o», «u» o «/»: «leche de almendra o entera». */
export const esUnaDeDos = ({ texto, palabras: t }: Leido, fin: number): boolean =>
  /^[ou]$/.test(t[fin]?.llana ?? '') || /^\s*\//.test(texto.slice(t[fin - 1]!.fin, t[fin]?.inicio));

// ── Las frases de la lista dentro del texto ───────────────────────────────────────────────────────────

interface Frase {
  alergeno: string;
  /** Cada palabra de la frase, con las formas que valen. */
  formas: string[][];
}

/** Las frases, por cada forma de su primera palabra. */
export type Indice = Map<string, Frase[]>;

export function anotar(indice: Indice, alergeno: string, formas: string[][]): void {
  for (const primera of new Set(formas[0])) indice.set(primera, [...(indice.get(primera) ?? []), { alergeno, formas }]);
}

/** `formas`: las de la primera palabra de cada frase; las demás, en singular y en plural. */
function indexar(listas: Record<string, string>, formas: (palabra: string) => string[]): Indice {
  const indice: Indice = new Map();
  for (const [alergeno, lista] of Object.entries(listas)) {
    for (const frase of lista.split(', ')) {
      if (!NO_VALEN_EN_UN_TEXTO.includes(frase)) anotar(indice, alergeno, palabrasDe(frase).map((p, i) => (i === 0 ? formas(p) : conPlural(p))));
    }
  }
  return indice;
}

export const NOMBRAN = indexar(PALABRAS, conSusFormas);
/** Tal cual: «lechita de coco» avisa de Lácteos, ante la duda. */
export const NO_MARCAN = indexar(EXCEPCIONES, conPlural);

/** Los alérgenos cuya frase empieza en la palabra `i`, y cuántas palabras ocupa la más larga de cada uno. */
export function frasesEn(indice: Indice, t: Palabra[], i: number, sigue = pegada): Map<string, number> {
  const halladas = new Map<string, number>();
  for (const { alergeno, formas } of indice.get(t[i]?.llana ?? '') ?? []) {
    const cabe = formas.every((f, k) => k === 0 || (sigue(t, i + k) && f.includes(t[i + k]!.llana)));
    if (cabe) halladas.set(alergeno, Math.max(formas.length, halladas.get(alergeno) ?? 0));
  }
  return halladas;
}
