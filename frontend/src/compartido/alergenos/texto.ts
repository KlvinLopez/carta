// Qué alérgenos nombra el texto de un platillo (Spec 009, reglas 1 a 5). Lo usan el teléfono del comensal y el panel: no
// escribe nada, no pide nada y contesta siempre lo mismo.
//
// Aquí está la respuesta; cómo se corta el texto, en `palabras.ts`, y qué niega («sin queso»), en `negacion.ts`.
import { negaciones, seOfrece } from './negacion';
import { conPlural, opcionesDe, palabrasDe } from './opciones';
import { anotar, esUnaDeDos, frasesEn, NO_MARCAN, NOMBRAN, seguida, separar, type Indice, type Leido } from './palabras';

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

/** Con una de éstas en su frase, «leche de coco» ya no quita la leche: «leche de coco, almendra o entera». */
const OTRA_LECHE = [
  'entera', 'deslactosada', 'descremada', 'semidescremada', 'light', 'normal', 'regular', 'evaporada', 'condensada', 'tradicional',
  'clasica', 'cabra',
].flatMap(conPlural);

/** Las excepciones de la lista que empiezan en cada palabra. La leche y la harina, sólo si no puede haber otra. */
function excepcionesDe(leido: Leido): (i: number) => Map<string, number> {
  const { palabras: t, trozos } = leido;
  const deVaca = (i: number) => t[i]!.llana === 'vaca' && /^(?:de|[yo])$/.test(t[i - 1]?.llana ?? '');
  const conOtraLeche = new Set(t.filter((p, i) => OTRA_LECHE.includes(p.llana) || deVaca(i)).map((p) => p.frase));
  const hayOpcion = seOfrece(leido);
  return (i) => {
    const { llana, frase, trozo } = t[i]!;
    const esLeche = /^leches?$/.test(llana);
    const puedeHaberOtra = (esLeche || /^harinas?$/.test(llana)) && (hayOpcion || trozos[trozo]!.includes('$'));
    return puedeHaberOtra || (esLeche && conOtraLeche.has(frase)) ? new Map() : frasesEn(NO_MARCAN, t, i);
  };
}

/** El nombre que puso el restaurante puede venir en plural («hongos», «raíces») y el texto en singular. */
const conSingular = (palabra: string): string[] =>
  [palabra, ...[palabra.replace(/s$/, ''), palabra.replace(/es$/, ''), palabra.replace(/ces$/, 'z')].filter((p) => p.length > 2)].flatMap(conPlural);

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
    // Un renglón en blanco en medio: lo que termina el nombre no lo recorta lo que empieza la descripción.
    const texto = textos.filter(Boolean).join('\n\n');
    const leido = separar(texto);
    const { palabras: t, trozos } = leido;
    const excepcionesEn = excepcionesDe(leido);
    const { negadas, sinGluten } = negaciones(leido, nombran, excepcionesEn);

    // «Leche de coco» no es leche, pero sí coco: la excepción es de un alérgeno.
    const exceptuadas = new Set<string>([...sinGluten].map((i) => `gluten ${i}`));
    t.forEach((_, i) => {
      for (const [alergeno, largo] of excepcionesEn(i)) {
        if (!esUnaDeDos(leido, i + largo)) for (let k = i; k < i + largo; k++) exceptuadas.add(`${alergeno} ${k}`);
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
