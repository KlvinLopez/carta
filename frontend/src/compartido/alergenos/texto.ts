// Qué alérgenos nombra el texto de un platillo (Spec 009, reglas 1 a 5). Lo usan el teléfono del comensal y el panel: no
// escribe nada, no pide nada y contesta siempre lo mismo.
//
// **Ante la duda, avisa**: callar puede enfermar a alguien. Por eso no se busca cuándo un «sin» no niega, que es una lista
// sin fin: se dice cuándo sí niega (`negaciones`), y todo lo demás avisa.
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
  /** Lo que hay entre la palabra anterior y ésta. */
  entre: string;
  /** Es lo primero de su trozo: antes no hay ni una cifra. */
  abre: boolean;
}

// Una cifra con su punto o su coma («$1,120.50») no corta el trozo. El guion de corte y los caracteres de ancho cero van
// dentro de la palabra: no se ven, y con ellos «que-so» dejaría de ser queso.
const PIEZAS = /(\p{N}+(?:[.,]\p{N}+)*)|([,.·\r\n])|[\p{L}\p{M}\u00ad\u200c\u200d]+/gu;

function separar(texto: string): { palabras: Palabra[]; trozos: string[] } {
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
  return { palabras, trozos };
}

/** Sigue a la anterior sin nada en medio: sólo espacios, o un guion («mahi-mahi»). */
const JUNTO = /^(?:\s+|[\p{Pd}_])$/u;
const mismoTrozo = (t: Palabra[], i: number): boolean => t[i] !== undefined && t[i].trozo === t[i - 1]?.trozo;
const pegada = (t: Palabra[], i: number): boolean => mismoTrozo(t, i) && JUNTO.test(t[i]!.entre);
/** Lo mismo, y un renglón no separa: «cóctel de frutos⏎del mar». */
const seguida = (t: Palabra[], i: number): boolean => t[i] !== undefined && JUNTO.test(t[i].entre);

// ── Las frases de la lista dentro del texto ───────────────────────────────────────────────────────────

interface Frase {
  alergeno: string;
  /** Cada palabra de la frase, en singular y en plural. */
  formas: string[][];
}

/** Las frases, por cada forma de su primera palabra. */
type Indice = Map<string, Frase[]>;

function anotar(indice: Indice, alergeno: string, formas: string[][]): void {
  for (const primera of new Set(formas[0])) indice.set(primera, [...(indice.get(primera) ?? []), { alergeno, formas }]);
}

function indexar(listas: Record<string, string>): Indice {
  const indice: Indice = new Map();
  for (const [alergeno, lista] of Object.entries(listas)) {
    for (const frase of lista.split(', ')) {
      if (!NO_VALEN_EN_UN_TEXTO.includes(frase)) anotar(indice, alergeno, palabrasDe(frase).map(conPlural));
    }
  }
  return indice;
}

const NOMBRAN = indexar(PALABRAS);
const NO_MARCAN = indexar(EXCEPCIONES);

/** El nombre que puso el restaurante puede venir en plural («hongos», «raíces») y el texto en singular. */
const conSingular = (palabra: string): string[] =>
  [palabra, ...[palabra.replace(/s$/, ''), palabra.replace(/es$/, ''), palabra.replace(/ces$/, 'z')].filter((p) => p.length > 2)].flatMap(conPlural);

/** Los alérgenos cuya frase empieza en la palabra `i`, y cuántas palabras ocupa la más larga de cada uno. */
function frasesEn(indice: Indice, t: Palabra[], i: number, sigue = pegada): Map<string, number> {
  const halladas = new Map<string, number>();
  for (const { alergeno, formas } of indice.get(t[i]?.llana ?? '') ?? []) {
    const cabe = formas.every((f, k) => k === 0 || (sigue(t, i + k) && f.includes(t[i + k]!.llana)));
    if (cabe) halladas.set(alergeno, Math.max(formas.length, halladas.get(alergeno) ?? 0));
  }
  return halladas;
}

// ── Lo que el texto niega (regla 3) ───────────────────────────────────────────────────────────────────

/** Se puede pedir así, no es así: si el texto trae una de éstas en cualquier parte, no niega nada. */
const OPCION = new RegExp(
  `^(?:${[
    'opcion', 'version', 'disponib', 'pued', 'pod', 'pid', 'pedi', 'solicit', 'peticion', 'pregunt', 'consult', 'avis',
    'prefer', 'prefier', 'prefir', 'gust', 'quier', 'quer(?!eta)', 'quis', 'cambi', 'sustitu', 'elegi', 'elig', 'elij', 'elecc',
    'escog', 'escoj', 'hazl', 'tambien', 'extra', 'adicional', 'costo', 'cuesta',
  ].join('|')})`,
);
const CON_COSTO = /\+\s*[$\d]/;
/** En la misma frase, éstas cambian lo que dice «sin»: «no hay pizza sin queso». */
const DUDA = ['no', 'nunca', 'jamas', 'tampoco', 'si', 'nadie'];
const NINGUNO = /^ningun[oa]?$/;
/** «Con o sin», «con/sin», «uno con y otro sin»: un «con» que no va seguido de lo que lleva. */
const conSuelto = (sigue: Palabra | undefined): boolean => !sigue || !/^\s+(?:\p{N}|$)/u.test(sigue.entre) || /^(?:[yeou]|bien)$/.test(sigue.llana);
/** Justo antes de «sin»: es una de dos, o sólo una parte. */
const UNA_PARTE = /^(?:[ou]|mitad|casi|(?:un|otr|algun)[oa]s?)$/;

const ARTICULO = /^(?:el|la|los|las|un|una|ningun|ninguna)$/;
const MEDIDA = /^(?:nada|trazas|tipo)$/;
/** «Sin olvidar el chile ni el queso» no niega nada. «Azúcar» no es un verbo. */
const VERBO = /^(?!azucar$).*[aei]r(?:nos|se|l[aeo]s?)?$/;
/** Lo que se niega con «libre de» aunque no abra su trozo: «barra libre de mariscos» no quita nada. */
const LIBRE_DE = /^(?:gluten|lacteos?|lactosa)$/;
/** El queso con su apellido es un solo alimento. «Sin queso mantequilla» son dos. */
const APELLIDOS: Record<string, string[]> = {
  queso: palabrasDe(
    'panela requesón mozzarella mozarella mozzarela mozarela parmesano manchego cotija asadero cheddar gouda ricotta mascarpone feta brie ' +
      'provolone burrata roquefort gorgonzola crema',
  ),
  crema: ['chantilly'],
};

interface Negaciones {
  /** Las palabras negadas. */
  negadas: Set<number>;
  /** Lo que dice «sin gluten» justo después: «pan», «pan de masa madre». */
  sinGluten: Set<number>;
}

function negaciones(texto: string, trozos: string[], t: Palabra[], nombran: Indice): Negaciones {
  const negadas = new Set<number>();
  const sinGluten = new Set<number>();
  const nada = { negadas, sinGluten };
  if (!t.some((p) => p.llana === 'sin' || p.llana.startsWith('libre'))) return nada;
  if (CON_COSTO.test(texto) || t.some((p) => OPCION.test(p.llana))) return nada;
  const haceDudar = (p: Palabra, i: number): boolean =>
    p.entre.includes('¿') ||
    texto.slice(p.fin, t[i + 1]?.inicio).includes('?') ||
    DUDA.includes(p.llana) ||
    // «Ninguna pizza sale sin queso», y no «sin ningún queso».
    (NINGUNO.test(p.llana) && !/^(?:sin|ni)$/.test(t[i - 1]?.llana ?? '')) ||
    (p.llana === 'con' && conSuelto(t[i + 1]));
  const dudosas = new Set(t.filter(haceDudar).map((p) => p.frase));

  /** «Pan sin gluten», «pan de masa madre sin gluten»: lo que va pegado, o con «de…» en medio y sin otro alimento ahí. */
  function loQueNoLlevaGluten(sin: number): void {
    if (!mismoTrozo(t, sin) || !/^\s*\(?\s*$/.test(t[sin]!.entre)) return;
    let i = sin - 1;
    while (!frasesEn(nombran, t, i).has('gluten')) {
      const ultima = i;
      if (t[i]?.llana === 'madre' && t[i - 1]?.llana === 'masa') i--;
      i--;
      if (ARTICULO.test(t[i]?.llana ?? '')) i--;
      if (!/^del?$/.test(t[i]?.llana ?? '')) return;
      for (let k = i; k <= ultima; k++) if (!pegada(t, k) || frasesEn(nombran, t, k).size > 0) return;
      i--;
    }
    sinGluten.add(i);
  }

  /** Niega el alimento de la lista que empieza en `i`. `abre` es la palabra que abrió la negación. */
  function negar(i: number, abre: number): boolean {
    while (pegada(t, i)) {
      if (ARTICULO.test(t[i]!.llana)) i += 1;
      else if (MEDIDA.test(t[i]!.llana) && pegada(t, i + 1) && t[i + 1]!.llana === 'de') i += 2;
      else break;
    }
    if (!pegada(t, i)) return true;
    if (t[abre]!.llana !== 'sin' && !t[abre]!.abre && !LIBRE_DE.test(t[i]!.llana)) return false;
    // «Crema de cacahuate» se niega entera: también cuentan las excepciones.
    const fin = i + Math.max(0, ...frasesEn(nombran, t, i).values(), ...frasesEn(NO_MARCAN, t, i).values());
    if (fin === i) return !VERBO.test(t[i]!.llana);
    if (t[i]!.llana === 'gluten' && !esUnaDeDos(texto, t, fin)) loQueNoLlevaGluten(abre);
    for (let k = i; k < fin; k++) negadas.add(k);
    if (pegada(t, fin) && APELLIDOS[t[fin - 1]!.llana.replace(/s$/, '')]?.includes(t[fin]!.llana)) negadas.add(fin);
    return true;
  }

  /** «Pizza mitad sin queso», «normal / sin gluten», «normal $89 · sin gluten $109»: hay otra que sí lo lleva. */
  const esUnaParte = (p: Palabra, i: number): boolean =>
    /\/\s*\(?\s*$/.test(p.entre) || trozos[p.trozo]!.includes('$') || (mismoTrozo(t, i) && UNA_PARTE.test(t[i - 1]!.llana));

  // La palabra que abrió la negación viva: a ella se suman los «ni» de su frase, hasta un «con» o algo que ya avisa.
  let abre = -1;
  t.forEach((p, i) => {
    if (p.frase !== t[abre]?.frase || p.llana === 'con' || (!negadas.has(i) && frasesEn(nombran, t, i).size > 0)) abre = -1;
    const libreDe = /^libres?$/.test(p.llana) && pegada(t, i + 1) && t[i + 1]!.llana === 'de';
    if (p.llana === 'sin' || libreDe) {
      abre = !dudosas.has(p.frase) && !esUnaParte(p, i) && negar(i + (libreDe ? 2 : 1), i) ? i : -1;
    } else if (p.llana === 'ni' && abre >= 0) {
      negar(i + 1, abre);
    }
  });
  return nada;
}

/** Lo que termina antes de `fin` va seguido de «o», «u» o «/»: «leche de almendra o entera». */
const esUnaDeDos = (texto: string, t: Palabra[], fin: number): boolean =>
  /^[ou]$/.test(t[fin]?.llana ?? '') || /^\s*\//.test(texto.slice(t[fin - 1]!.fin, t[fin]?.inicio));

// ── La respuesta ──────────────────────────────────────────────────────────────────────────────────────

/**
 * Quien lee los textos de una carta. `propias` son los alérgenos que el restaurante marcó y no están en la lista
 * («Kiwi»): su palabra es su propio nombre, con las mismas reglas.
 */
export function lectorDe(propias: string[]): (textos: (string | null | undefined)[]) => LoEscrito {
  const nombran: Indice = new Map(NOMBRAN);
  // Las cifras no son palabras: «amarillo 5» se busca como «amarillo».
  for (const nombre of propias) anotar(nombran, nombre, palabrasDe(nombre).filter((p) => !/^\d+$/.test(p)).map(conSingular));

  return (textos) => {
    const texto = textos.filter(Boolean).join('\n');
    const { palabras: t, trozos } = separar(texto);
    const { negadas, sinGluten } = negaciones(texto, trozos, t, nombran);

    // «Leche de coco» no es leche, pero sí coco: la excepción es de un alérgeno.
    const exceptuadas = new Set<string>([...sinGluten].map((i) => `gluten ${i}`));
    t.forEach((_, i) => {
      for (const [alergeno, largo] of frasesEn(NO_MARCAN, t, i)) {
        if (!esUnaDeDos(texto, t, i + largo)) for (let k = i; k < i + largo; k++) exceptuadas.add(`${alergeno} ${k}`);
      }
    });

    const nombra = new Map<string, PalabraEscrita[]>();
    const niega = new Map<string, PalabraEscrita[]>();
    t.forEach((palabra, i) => {
      for (const [alergeno, largo] of frasesEn(nombran, t, i, seguida)) {
        if (exceptuadas.has(`${alergeno} ${i}`)) continue;
        const lista = negadas.has(i) ? niega : nombra;
        const escrita = texto.slice(palabra.inicio, t[i + largo - 1]!.fin).replace(/\s+/g, ' ');
        lista.set(alergeno, [...(lista.get(alergeno) ?? []), { palabra: escrita, trozo: trozos[palabra.trozo]! }]);
      }
    });
    const enLista = (m: Map<string, PalabraEscrita[]>) => [...m].map(([alergeno, palabras]) => ({ alergeno, palabras }));
    return { nombra: enLista(nombra), niega: enLista(niega) };
  };
}

/** Los alérgenos que nombra (y los que niega) el texto de un platillo: su nombre, su descripción y lo demás que diga. */
export const alergenosDelTexto = lectorDe([]);

/**
 * De lo que el texto nombra, lo que nadie marcó: uno por alérgeno, aunque lo nombren varias palabras. Está marcado si
 * algún alérgeno del platillo cae en esa opción del filtro (T-4.76): con `queso_fresco`, «crema» ya no se pregunta.
 */
export function sinMarcar(nombra: AlergenoEscrito[], marcados: string[]): AlergenoEscrito[] {
  const llano = (opcion: string) => palabrasDe(opcion).join(' ');
  const opciones = new Set(marcados.flatMap(opcionesDe).map(llano));
  return nombra.filter(({ alergeno }) => !opciones.has(llano(alergeno)));
}
