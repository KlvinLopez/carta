// Qué alérgenos nombra el texto de un platillo (Spec 009, reglas 1 a 5). Lo usan el teléfono del comensal y el panel: no
// escribe nada, no pide nada y contesta siempre lo mismo. **Ante la duda, avisa**: callar puede enfermar a alguien.
import { EXCEPCIONES, NO_VALEN_EN_UN_TEXTO, PALABRAS } from './lista';
import { conPlural, opcionesDe, palabrasDe } from './opciones';

export interface PalabraEscrita {
  /** Como la escribió el restaurante. */
  palabra: string;
  /** El pedazo de texto donde está: entre comas, puntos, «·» o renglones. */
  trozo: string;
}

export interface AlergenoEscrito {
  /** La opción del filtro: `lacteos`. */
  alergeno: string;
  /** Todas las palabras que lo nombran, en el orden del texto. */
  palabras: PalabraEscrita[];
}

export interface LoEscrito {
  nombra: AlergenoEscrito[];
  /** Lo que el texto dice que no lleva. Un alérgeno puede estar en los dos: «sin queso, con crema». */
  niega: AlergenoEscrito[];
}

// ── El texto, palabra por palabra ─────────────────────────────────────────────────────────────────────

interface Palabra {
  /** Sin acentos ni mayúsculas. */
  llana: string;
  inicio: number;
  fin: number;
  /** El número de su trozo. */
  trozo: number;
  /** El número de su frase: la coma no la termina. */
  frase: number;
  /** Lo que hay entre ella y la anterior del mismo trozo; `null` si es la primera. */
  antes: string | null;
}

// Una cifra con su punto o su coma («$1,120.50») no corta el trozo. El guion de corte y los caracteres de ancho cero van
// dentro de la palabra: no se ven, y con ellos «que-so» dejaría de ser queso.
const PIEZAS = /\p{N}+(?:[.,]\p{N}+)*|([,.·\r\n])|([\p{L}\p{M}\u00ad\u200c\u200d]+)/gu;

function separar(texto: string): { palabras: Palabra[]; trozos: string[] } {
  const palabras: Palabra[] = [];
  const trozos: string[] = [];
  let desde = 0;
  let frase = 0;
  for (const pieza of texto.matchAll(PIEZAS)) {
    const [todo, corte, letras] = pieza;
    if (corte) {
      trozos.push(texto.slice(desde, pieza.index).trim());
      desde = pieza.index + 1;
      if (corte !== ',') frase += 1;
    } else if (letras) {
      const anterior = palabras.at(-1);
      palabras.push({
        llana: palabrasDe(todo.normalize('NFKD')).join(''),
        inicio: pieza.index,
        fin: pieza.index + todo.length,
        trozo: trozos.length,
        frase,
        antes: anterior?.trozo === trozos.length ? texto.slice(anterior.fin, pieza.index) : null,
      });
    }
  }
  trozos.push(texto.slice(desde).trim());
  return { palabras, trozos };
}

/** Va pegada a la anterior: sólo hay espacios, o un guion («mahi-mahi»). */
const pegada = (p: Palabra | undefined): boolean => !!p && p.antes !== null && /^(?:\s+|[\p{Pd}_])$/u.test(p.antes);

// ── Las frases de la lista dentro del texto ───────────────────────────────────────────────────────────

interface Frase {
  alergeno: string;
  /** Cada palabra de la frase, en singular y en plural. */
  formas: string[][];
}

/** Las frases, por cada forma de su primera palabra. */
function indexar(listas: Record<string, string>): Map<string, Frase[]> {
  const indice = new Map<string, Frase[]>();
  for (const [alergeno, lista] of Object.entries(listas)) {
    for (const frase of lista.split(', ')) {
      if (NO_VALEN_EN_UN_TEXTO.includes(frase)) continue;
      const formas = palabrasDe(frase).map(conPlural);
      for (const primera of formas[0]!) indice.set(primera, [...(indice.get(primera) ?? []), { alergeno, formas }]);
    }
  }
  return indice;
}

const NOMBRAN = indexar(PALABRAS);
const NO_MARCAN = indexar(EXCEPCIONES);

/** Los alérgenos cuya frase empieza en la palabra `i`, y cuántas palabras ocupa la más larga de cada uno. */
function frasesEn(indice: Map<string, Frase[]>, t: Palabra[], i: number): Map<string, number> {
  const halladas = new Map<string, number>();
  for (const { alergeno, formas } of indice.get(t[i]?.llana ?? '') ?? []) {
    const cabe = formas.every((f, k) => k === 0 || (pegada(t[i + k]) && f.includes(t[i + k]!.llana)));
    if (cabe) halladas.set(alergeno, Math.max(formas.length, halladas.get(alergeno) ?? 0));
  }
  return halladas;
}

// ── Lo que el texto niega (regla 3) ───────────────────────────────────────────────────────────────────

const ARTICULOS = ['el', 'la', 'los', 'las', 'un', 'una', 'ningun', 'ninguna'];
const MEDIDAS = ['nada', 'trazas', 'tipo'];
/** «Opción sin gluten», «pídelo sin queso», «sin gluten disponible»: se puede pedir así, no es así. */
const OPCION = /^(?:opcion(?:es|al|ales)?|version(?:es)?|disponibles?|puedes?|pid[ea](?:l[oa]s?)?)$/;
/** Une dos cosas: lo que va después ya no es la misma. */
const UNEN = ['con', 'y', 'e', 'o', 'u', 'ni', 'en', 'a', 'al', 'sin', 'sobre', 'para', 'mas', 'pero'];

function negaciones(t: Palabra[]): { negadas: Set<number>; sinGluten: Set<number> } {
  const negadas = new Set<number>();
  const sinGluten = new Set<number>();
  const es = (i: number, ...llanas: string[]): boolean => llanas.includes(t[i]?.llana ?? '');
  const juntas = (i: number, j: number): boolean => !!t[i] && t[i].trozo === t[j]?.trozo;
  const deGluten = (i: number): boolean => frasesEn(NOMBRAN, t, i).has('gluten');

  /** «Con o sin huevo», «normal / sin gluten», «opción sin gluten»: no dice que no lo lleve. */
  function esOpcion(i: number): boolean {
    if (t[i]!.antes?.includes('/')) return true;
    if (juntas(i - 1, i) && (es(i - 1, 'o', 'u', 'con') || (es(i - 1, 'y', 'e') && juntas(i - 2, i) && es(i - 2, 'con')))) return true;
    return t.some((p) => p.trozo === t[i]!.trozo && OPCION.test(p.llana));
  }

  /** Lo que dice «sin gluten» justo después: «pan», «pan artesanal», «pan de masa madre», «galletas de avena». */
  function loQueNoLlevaGluten(sin: number): void {
    if (!/^[\s(\p{Pd}]*$/u.test(t[sin]!.antes ?? '/')) return;
    let i = sin - 1;
    while (juntas(i, sin) && !es(i, ...UNEN) && !deGluten(i)) i--;
    if (!juntas(i, sin) || es(i, ...UNEN)) return;
    const apellido = t.slice(i + 1, sin);
    // Un apellido suelto, o «de» y hasta tres palabras. Otro alimento de la lista a secas («pan queso») es otra cosa.
    if (!/^(?:\S+)?(?: ?del?(?: \S+){1,3})?$/.test(apellido.map((p) => p.llana).join(' '))) return;
    if (apellido.some((p) => !pegada(p)) || (apellido.length > 0 && !es(i + 1, 'de', 'del') && frasesEn(NOMBRAN, t, i + 1).size > 0)) return;
    sinGluten.add(i);
    for (; es(i - 1, 'de') && pegada(t[i]) && pegada(t[i - 1]) && deGluten(i - 2); i -= 2) sinGluten.add(i - 2);
  }

  /** Niega el alimento que empieza en `i`; `sin` es la palabra que abrió la negación. */
  function negar(i: number, sin: number): void {
    const trozo = t[i]?.trozo;
    const sigue = (k: number): boolean => t[k] !== undefined && t[k].trozo === trozo;
    // Con algo delante, «de …» puede ser de eso: «tacos sin gluten de camarón» sí llevan camarón.
    const abre = !pegada(t[sin]);
    for (;;) {
      while (sigue(i) && (es(i, ...ARTICULOS) || (es(i, ...MEDIDAS) && es(i + 1, 'de')))) i += es(i, ...MEDIDAS) ? 2 : 1;
      if (!sigue(i)) return;
      if (es(i, 'gluten')) loQueNoLlevaGluten(sin);
      const fin = i + Math.max(1, ...frasesEn(NOMBRAN, t, i).values());
      for (; i < fin; i++) negadas.add(i);
      // El queso con su apellido es un solo alimento: «queso panela», «queso crema». Y la crema chantilly.
      while (pegada(t[i]) && (es(i - 1, 'queso', 'quesos') ? frasesEn(NOMBRAN, t, i).has('lacteos') : es(i - 1, 'crema') && es(i, 'chantilly'))) negadas.add(i++);
      if (!abre || !pegada(t[i]) || !es(i, 'de', 'del')) return;
      i++;
    }
  }

  // La palabra que abrió la negación que sigue viva: a ella se suman los «ni» de la misma frase.
  let sin = -1;
  t.forEach((palabra, i) => {
    if (es(i, 'con') || palabra.frase !== t[sin]?.frase) sin = -1;
    const libreDe = es(i, 'libre', 'libres') && pegada(t[i + 1]) && es(i + 1, 'de');
    if (es(i, 'sin') || libreDe) {
      sin = esOpcion(i) ? -1 : i;
      const alimento = libreDe ? i + 2 : i + 1;
      if (sin === i && juntas(alimento, i)) negar(alimento, sin);
    } else if (es(i, 'ni') && sin >= 0 && juntas(i + 1, i)) {
      negar(i + 1, sin);
    }
  });
  return { negadas, sinGluten };
}

// ── La respuesta ──────────────────────────────────────────────────────────────────────────────────────

/** Los alérgenos que nombra (y los que niega) el texto de un platillo: su nombre, su descripción y lo demás que diga. */
export function alergenosDelTexto(textos: (string | null | undefined)[]): LoEscrito {
  const texto = textos.filter(Boolean).join('\n');
  const { palabras: t, trozos } = separar(texto);
  const { negadas, sinGluten } = negaciones(t);

  // «Leche de coco» no es leche, pero sí coco: la excepción es de un alérgeno.
  const exceptuadas = new Set<string>([...sinGluten].map((i) => `gluten ${i}`));
  t.forEach((_, i) => {
    for (const [alergeno, largo] of frasesEn(NO_MARCAN, t, i)) {
      for (let k = i; k < i + largo; k++) exceptuadas.add(`${alergeno} ${k}`);
    }
  });

  const nombra = new Map<string, PalabraEscrita[]>();
  const niega = new Map<string, PalabraEscrita[]>();
  t.forEach((palabra, i) => {
    for (const [alergeno, largo] of frasesEn(NOMBRAN, t, i)) {
      if (exceptuadas.has(`${alergeno} ${i}`)) continue;
      const lista = negadas.has(i) ? niega : nombra;
      const escrita = { palabra: texto.slice(palabra.inicio, t[i + largo - 1]!.fin), trozo: trozos[palabra.trozo]! };
      lista.set(alergeno, [...(lista.get(alergeno) ?? []), escrita]);
    }
  });
  const enLista = (m: Map<string, PalabraEscrita[]>) => [...m].map(([alergeno, palabras]) => ({ alergeno, palabras }));
  return { nombra: enLista(nombra), niega: enLista(niega) };
}

/**
 * De lo que el texto nombra, lo que nadie marcó: uno por alérgeno, aunque lo nombren varias palabras. Está marcado si
 * algún alérgeno del platillo cae en esa opción del filtro (T-4.76): con `queso_fresco`, «crema» ya no se pregunta.
 */
export function sinMarcar(nombra: AlergenoEscrito[], marcados: string[]): AlergenoEscrito[] {
  const opciones = new Set(marcados.flatMap(opcionesDe));
  return nombra.filter(({ alergeno }) => !opciones.has(alergeno));
}
