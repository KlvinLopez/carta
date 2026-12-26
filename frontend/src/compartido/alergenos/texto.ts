// Qué alérgenos nombra el texto de un platillo (Spec 009, reglas 1 a 5). Lo usan el teléfono del comensal y el panel: no
// escribe nada, no pide nada y contesta siempre lo mismo.
//
// Aquí está la respuesta; cómo se corta el texto, en `palabras.ts`, y qué niega («sin queso»), en `negacion.ts`.
import { negaciones, seOfrece } from './negacion';
import { conPlural, opcionesDe, palabrasDe } from './opciones';
import { anotar, esUnaDeDos, frasesEn, NO_MARCAN, NOMBRAN, pegada, seguida, separar, type Indice, type Leido, type Palabra } from './palabras';

export interface PalabraEscrita {
  /** Como la escribió el restaurante. */
  palabra: string;
  /** El pedazo de texto donde está: entre comas, puntos, «·», «•» o renglones. */
  trozo: string;
}

export interface AlergenoEscrito {
  /** La opción del filtro: `lacteos`. */
  alergeno: string;
  /** Todas las palabras que lo nombran, en el orden del texto. */
  palabras: PalabraEscrita[];
}

/** Con qué palabras habla el texto de un alérgeno, tal cual: «queso», «sin huevo ni queso», «Leche de coco». */
export interface LoQueDice {
  alergeno: string;
  frase: string;
}

export interface LoEscrito {
  nombra: AlergenoEscrito[];
  /** Lo que el texto dice que no lleva. Un alérgeno puede estar en los dos: «sin queso, con crema». */
  niega: AlergenoEscrito[];
  /**
   * Lo que se le enseña a quien filtra cada alérgeno, uno por alérgeno (regla 10): también lo que se niega y la leche o la
   * harina de otra cosa. Así, si aquí se leyó mal, la persona lee lo que dice la carta. Es del comensal: el panel no lo usa.
   */
  dice: LoQueDice[];
}

/** Con una de éstas en su frase, «leche de coco» ya no quita la leche: «leche de coco, almendra o entera». */
const OTRA_LECHE = [
  'entera', 'deslactosada', 'descremada', 'semidescremada', 'light', 'normal', 'regular', 'evaporada', 'condensada', 'tradicional',
  'clasica', 'cabra',
].flatMap(conPlural);
const OTRA_HARINA = ['normal', 'regular', 'tradicional', 'clasica', 'integral', 'blanca', 'refinada'].flatMap(conPlural);
const deVaca = (t: Palabra[], i: number): boolean => t[i]!.llana === 'vaca' && /^(?:de|[yo])$/.test(t[i - 1]?.llana ?? '');

/** Las frases del texto con una palabra que cumple. */
const frasesCon = (t: Palabra[], cumple: (p: Palabra, i: number) => boolean): Set<number> => new Set(t.filter(cumple).map((p) => p.frase));
const conOtraLeche = (t: Palabra[]): Set<number> => frasesCon(t, (p, i) => OTRA_LECHE.includes(p.llana) || deVaca(t, i));

/** Las excepciones de la lista que empiezan en cada palabra. La leche y la harina, sólo si no puede haber otra. */
function excepcionesDe(leido: Leido): (i: number) => Map<string, number> {
  const { palabras: t, trozos } = leido;
  const conOtra = conOtraLeche(t);
  const hayOpcion = seOfrece(leido);
  return (i) => {
    const { llana, frase, trozo } = t[i]!;
    const esLeche = /^leches?$/.test(llana);
    const puedeHaberOtra = (esLeche || /^harinas?$/.test(llana)) && (hayOpcion || trozos[trozo]!.includes('$'));
    return puedeHaberOtra || (esLeche && conOtra.has(frase)) ? new Map() : frasesEn(NO_MARCAN, t, i);
  };
}

/** «Leche de coco», «harina de arroz»: las excepciones que se enseñan enteras, marquen o no (regla 10). */
const deOtraCosa = (t: Palabra[], i: number): Map<string, number> =>
  /^(?:leche|harina)s?$/.test(t[i]!.llana) ? frasesEn(NO_MARCAN, t, i) : new Map<string, number>();

/** Las otras leches (sin la de tigre, que no es una) y las otras harinas del anexo: «coco», «almendra», «maíz». */
const otrasDelAnexo = (palabra: string): string[] => NO_MARCAN.get(palabra)!.flatMap(({ formas }) => formas.at(-1)!).filter((p) => !/^tigres?$/.test(p));
const LECHE = { suya: /^leches?$/, adjetivos: OTRA_LECHE, otras: otrasDelAnexo('leche') };
const HARINA = { suya: /^harinas?$/, adjetivos: OTRA_HARINA, otras: otrasDelAnexo('harina') };

/**
 * Si en la frase de esa leche o esa harina algo sugiere además otra que sí puede llevarlo: «o entera», «/ vaca», «o Lala».
 * Ante la duda, sí: la palabra sola avisa igual, y «Dice "leche de coco"» tranquiliza a quien lee (regla 10).
 */
function ofreceOtraDe({ texto, palabras: t }: Leido): (i: number) => boolean {
  // Pegado a la frase, el adjetivo es de esa misma: «harina de maíz blanca», «leche de coco condensada». Sólo uno: «leche de
  // coco entera light» puede ser una lista sin comas.
  const propios = new Set<number>();
  t.forEach((_, i) => {
    for (const largo of deOtraCosa(t, i).values()) if (pegada(t, i + largo)) propios.add(i + largo);
  });
  const sugieren = ({ suya, adjetivos, otras }: typeof LECHE) => {
    /** Lo que sigue a un «o» es otra de las del anexo: «o de almendra», «o leche de coco». */
    const esOtra = (k: number): boolean =>
      otras.includes(t[k]?.llana ?? '') || ((suya.test(t[k]?.llana ?? '') || t[k]?.llana === 'de') && pegada(t, k + 1) && esOtra(k + 1));
    return {
      otra: frasesCon(t, (p, k) => (adjetivos.includes(p.llana) && !propios.has(k)) || (suya === LECHE.suya && /^vacas?$/.test(p.llana))),
      opcion: frasesCon(t, (p, k) => {
        const sigue = texto.slice(p.fin, t[k + 1]?.inicio);
        return (/^[ou]$/.test(p.llana) && !(pegada(t, k + 1) && esOtra(k + 1))) || (sigue.includes('/') && !(sigue.trim() === '/' && esOtra(k + 1)));
      }),
    };
  };
  const [deLeche, deHarina] = [sugieren(LECHE), sugieren(HARINA)];
  return (i) => {
    const { otra, opcion } = LECHE.suya.test(t[i]!.llana) ? deLeche : deHarina;
    // «Leche de tigre o aguachile»: dos platos, no dos leches.
    return otra.has(t[i]!.frase) || (opcion.has(t[i]!.frase) && !/^tigres?$/.test(t[i + 2]!.llana));
  };
}

/** El nombre que puso el restaurante puede venir en plural («hongos», «raíces») y el texto en singular. */
const conSingular = (palabra: string): string[] =>
  [palabra, ...[palabra.replace(/s$/, ''), palabra.replace(/es$/, ''), palabra.replace(/ces$/, 'z')].filter((p) => p.length > 2)].flatMap(conPlural);

// ── La respuesta ──────────────────────────────────────────────────────────────────────────────────────

/** `cubiertas`: las palabras del texto que nombran algo, todas las de cada frase de la lista. */
function leerCon(nombran: Indice): (textos: (string | null | undefined)[]) => { escrito: LoEscrito; leido: Leido; cubiertas: Set<number> } {
  return (textos) => {
    // Un renglón en blanco en medio: lo que termina el nombre no lo recorta lo que empieza la descripción.
    const texto = textos.filter(Boolean).join('\n\n');
    const leido = separar(texto);
    const { palabras: t, trozos } = leido;
    const excepcionesEn = excepcionesDe(leido);
    const ofreceOtra = ofreceOtraDe(leido);
    const { negadas, sinGluten } = negaciones(leido, nombran, excepcionesEn);

    // «Leche de coco» no es leche, pero sí coco: la excepción es de un alérgeno.
    const exceptuadas = new Set<string>([...sinGluten].map((i) => `gluten ${i}`));
    t.forEach((_, i) => {
      for (const [alergeno, largo] of excepcionesEn(i)) {
        if (!esUnaDeDos(leido, i + largo)) for (let k = i; k < i + largo; k++) exceptuadas.add(`${alergeno} ${k}`);
      }
    });

    const cubiertas = new Set<number>();
    const nombra = new Map<string, PalabraEscrita[]>();
    const niega = new Map<string, PalabraEscrita[]>();
    // De cada uno, y en este orden de preferencia (regla 10): la primera palabra que lo nombra sin empezar una de esas frases,
    // la «leche» o la «harina» de una frase que ofrece además otra, y la primera frase entera.
    const solas = new Map<string, string>();
    const conOtra = new Map<string, string>();
    const frases = new Map<string, string>();
    const apuntar = (m: Map<string, string>, alergeno: string, frase: string) => void (m.has(alergeno) || m.set(alergeno, frase));
    t.forEach((palabra, i) => {
      const comoSeEscribio = (desde: number, largo: number) => texto.slice(t[desde]!.inicio, t[i + largo - 1]!.fin).replace(/\s+/g, ' ');
      const deOtra = deOtraCosa(t, i);
      for (const [alergeno, largo] of deOtra) {
        if (!negadas.has(i) && ofreceOtra(i)) apuntar(conOtra, alergeno, comoSeEscribio(i, 1));
        else apuntar(frases, alergeno, comoSeEscribio(negadas.get(i) ?? i, largo));
      }
      for (const [alergeno, largo] of frasesEn(nombran, t, i, seguida)) {
        if (exceptuadas.has(`${alergeno} ${i}`)) continue;
        const escrita = { palabra: comoSeEscribio(i, largo), trozo: trozos[palabra.trozo]! };
        const lista = negadas.has(i) ? niega : nombra;
        if (lista === nombra) for (let k = i; k < i + largo; k++) cubiertas.add(k);
        lista.set(alergeno, [...(lista.get(alergeno) ?? []), escrita]);
        if (deOtra.has(alergeno)) continue;
        if (negadas.has(i)) apuntar(frases, alergeno, comoSeEscribio(negadas.get(i)!, largo));
        else apuntar(solas, alergeno, escrita.palabra);
      }
    });
    const enLista = (m: Map<string, PalabraEscrita[]>) => [...m].map(([alergeno, palabras]) => ({ alergeno, palabras }));
    const dice = [...new Map([...frases, ...conOtra, ...solas])].map(([alergeno, frase]) => ({ alergeno, frase }));
    return { escrito: { nombra: enLista(nombra), niega: enLista(niega), dice }, leido, cubiertas };
  };
}

/**
 * Quien lee los textos de una carta. `propias` son los alérgenos que el restaurante marcó y no están en la lista
 * («Kiwi»): su palabra es su propio nombre, con las mismas reglas.
 */
export function lectorDe(propias: string[]): (textos: (string | null | undefined)[]) => LoEscrito {
  const nombran: Indice = new Map(NOMBRAN);
  // Las cifras no son palabras: «amarillo 5» se busca como «amarillo».
  for (const nombre of propias) anotar(nombran, nombre, palabrasDe(nombre).filter((p) => !/^\d+$/.test(p)).map(conSingular));
  const leer = leerCon(nombran);
  return (textos) => leer(textos).escrito;
}

/** Los alérgenos que nombra (y los que niega) el texto de un platillo: su nombre, su descripción y lo demás que diga. */
export const alergenosDelTexto = lectorDe([]);

/** Dice algo más que las palabras: una cifra, un «$», un emoji. Los signos («*», comillas) no dicen nada. */
const DICE_MAS = /[^\s\p{P}\p{Cf}]/u;

/**
 * Los alérgenos que nombra una cosa de «¿Qué lleva?», y si es **exactamente la palabra**: lo que se encontró la cubre entera.
 * «Quesito» y «queso panela», sí; «crema de kiwi» y «queso vegano», no (regla 7).
 */
export function leerCosa(cosa: string): { nombra: string[]; esLaPalabra: boolean } {
  const { escrito, leido, cubiertas } = leerCon(NOMBRAN)([cosa]);
  const { palabras } = leido;
  const entreMedias = palabras.map((p) => p.entre).join('') + cosa.slice(palabras.at(-1)?.fin ?? 0);
  return {
    nombra: escrito.nombra.map((x) => x.alergeno),
    esLaPalabra: palabras.length > 0 && cubiertas.size === palabras.length && !DICE_MAS.test(entreMedias),
  };
}

/**
 * De lo que el texto nombra, lo que nadie marcó: uno por alérgeno, aunque lo nombren varias palabras. Está marcado si
 * algún alérgeno del platillo cae en esa opción del filtro (T-4.76): con `queso_fresco`, «crema» ya no se pregunta.
 */
export function sinMarcar<T extends { alergeno: string }>(nombra: T[], marcados: string[]): T[] {
  const llano = (opcion: string) => palabrasDe(opcion).join(' ');
  const opciones = new Set(marcados.flatMap(opcionesDe).map(llano));
  return nombra.filter(({ alergeno }) => !opciones.has(llano(alergeno)));
}
