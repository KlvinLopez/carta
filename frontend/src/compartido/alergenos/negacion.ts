// Lo que el texto de un platillo niega (Spec 009, regla 3).
//
// **Ante la duda, avisa**: callar puede enfermar a alguien. Por eso no se busca cuándo un «sin» no niega, que es una lista
// sin fin: se dice cuándo sí niega, y todo lo demás avisa.
import { conPlural, conSusFormas } from './opciones';
import { esUnaDeDos, frasesEn, mismoTrozo, pegada, type Indice, type Leido, type Palabra } from './palabras';

// ── En todo el texto ──────────────────────────────────────────────────────────────────────────────────

/** Se puede pedir así, no es así. «Te lo preparamos», y no «elote preparado». */
const OPCION = new RegExp(
  `^(?:${[
    'opcion', 'version', 'disponib', 'pued', 'pod', 'pid', 'pedi', 'solicit', 'peticion', 'pregunt', 'consult', 'avis',
    'prefer', 'prefier', 'prefir', 'gust', 'quier', 'quer(?!eta)', 'quis', 'cambi', 'sustitu', 'elegi', 'elig', 'elij', 'elecc',
    'escog', 'escoj', 'hazl', 'tambien', 'extra', 'adicional', 'costo', 'cuesta', 'hay', 'tenemos', 'contamos', 'manejamos',
    'ofrec', 'hacemos', 'prepar(?!ad[oa]s?$)', 'encarg', 'anticipa', 'alternativ', 'variante', 'modalidad', 'presentaci', 'selecc',
    'personaliz', 'orden[ae]', 'dese(?!c)', 'arma',
  ].join('|')})`,
);
const CON_COSTO = /\+\s*[$\d]/;

/** Con una de estas palabras en cualquier parte, el texto no niega nada, y «leche de coco» puede ser una de varias. */
export const seOfrece = ({ texto, palabras }: Leido): boolean => CON_COSTO.test(texto) || palabras.some((p) => OPCION.test(p.llana));

/** «No apta para celíacos», «posibles trazas», «contaminación cruzada»: desmiente cualquier «sin». «Sin trazas», no. */
const advierte = (t: Palabra[]): boolean =>
  t.some(({ llana, frase }, i) => {
    if (/^apt[oa]s?$/.test(llana)) return t.slice(Math.max(0, i - 2), i).some((p) => p.llana === 'no' && p.frase === frase);
    // «No garantizamos que esté sin trazas» también advierte.
    const lasNiega = /^(?:sin|ni)$/.test(t[i - 1]?.llana ?? '') && !t.some((p) => p.llana === 'no' && p.frase === frase);
    if (/^trazas?$/.test(llana)) return !lasNiega && t[i + 1]?.llana !== 'de';
    return llana.startsWith('contaminaci') && !lasNiega;
  });

// ── En su frase ───────────────────────────────────────────────────────────────────────────────────────

/** Éstas cambian lo que dice «sin»: «no hay pizza sin queso», «los lunes sin queso». */
const DUDA = [
  'no', 'nunca', 'jamas', 'tampoco', 'si', 'nadie', 'poco', 'poca', 'para', 'hoy', 'semana', 'manana', 'mananas', 'desayuno',
  'desayunos', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado', 'sabados', 'domingo', 'domingos',
];
/** «Apto para celíacos», «ideal para compartir»: este «para» no dice a quién se le hace sin queso. */
const APTO = /^(?:apt[oa]s?|ideal(?:es)?)$/;
const NINGUNO = /^ningun[oa]?$/;
/** «Con o sin», «con/sin», «uno con y otro sin»: un «con» que no va seguido de lo que lleva. */
const conSuelto = (sigue: Palabra | undefined): boolean => !sigue || !/^\s+(?:\p{N}|$)/u.test(sigue.entre) || /^(?:[yeou]|bien)$/.test(sigue.llana);
/** «Pan sin gluten, blanco o integral», «masa: tradicional, delgada, sin gluten»: es uno de varios. */
const PAN_O_MASA = ['pan', 'panecillo', 'masa'].flatMap(conSusFormas);
const OTRO_PAN = [
  'blanco', 'blanca', 'integral', 'normal', 'regular', 'tradicional', 'clasico', 'clasica', 'delgado', 'delgada', 'grueso', 'gruesa',
].flatMap(conPlural);

// ── Alrededor de «sin» ────────────────────────────────────────────────────────────────────────────────

/** Justo antes de «sin»: es una de dos, o sólo una parte. */
const UNA_PARTE =
  /^(?:[ou]|mitad|medi[oa]|resto|casi|(?:un|otr|algun)[oa]s?|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce)$/;
/** «Veganas: sin crema ni queso»: las demás sí llevan. */
const VARIANTE = /^(?:vegan[oa]s?|vegetarian[oa]s?|keto|light|nin[oa]s?)$/;

const ARTICULO = /^(?:el|la|los|las|un|una|ningun|ninguna)$/;
const MEDIDA = /^(?:nada|trazas|tipo)$/;
/** «Sin olvidar el chile ni el queso» no niega nada. «Azúcar» no es un verbo. */
const VERBO = /^(?!azucar$).*[aei]r(?:nos|se|l[aeo]s?)?$/;
/** Lo que se niega con «libre de» aunque no abra su trozo: «barra libre de mariscos» no quita nada. */
const LIBRE_DE = /^(?:gluten|lacteos?)$/;
/** Una parte no es el alimento: un omelette sin yema lleva claras, y la leche sin lactosa es leche. */
const SOLO_UNA_PARTE = ['yema', 'clara', 'albumina', 'ovoalbumina', 'lactosa', 'lactosuero', 'caseina', 'caseinato'].flatMap(conSusFormas);

/** Lo único que puede ir pegado detrás de lo negado. Otra cosa lo recorta: «sin leche condensada», «sin queso encima». */
const TRAS_LO_NEGADO = /^(?:[yeou]|ni|con|sin|pero)$/;
/** También lo recorta una cifra, la llamada de una nota («sin queso*») o un precio tras un signo («sin gluten: 109»). */
const CIFRA_O_PRECIO = /^(?:\s*[\p{N}*]|\s*(?:[:…\p{Pd}]|\.\.)[^\p{L}\p{N}]*\p{N}|[^\p{L}\p{N}]*\$)/u;
/** «Sin leche (condensada)», «sin queso “Philadelphia”»: se abre algo justo antes de la palabra que sigue. */
const SE_ABRE = /^(?:\s*[([“«‘]|\s+["'])$/;
const UN_RENGLON = /^[^\S\r\n]*\r?\n[^\S\r\n]*$/;

/** Lo que niega un «sin» con sus «ni». Si algo recorta a uno, no se niega ninguno. */
interface Cadena {
  /** La palabra que la abrió. */
  abre: number;
  negadas: number[];
  sinGluten: number[];
  /** Un «ni» todavía niega. */
  viva: boolean;
  recortada: boolean;
}

export interface Negaciones {
  /** Las palabras negadas, y dónde empieza lo que niega a cada una: su «sin» o su «libre de». */
  negadas: Map<number, number>;
  /** Lo que dice «sin gluten» justo después: «pan», «pan de masa madre». */
  sinGluten: Set<number>;
}

export function negaciones(leido: Leido, nombran: Indice, excepcionesEn: (i: number) => Map<string, number>): Negaciones {
  const { texto, palabras: t, trozos } = leido;
  const cadenas: Cadena[] = [];
  const hayNegacion = t.some((p) => p.llana === 'sin' || p.llana.startsWith('libre'));
  if (!hayNegacion || seOfrece(leido) || advierte(t)) return { negadas: new Map(), sinGluten: new Set() };

  const frasesCon = (cumple: (p: Palabra, i: number) => boolean) => new Set(t.filter(cumple).map((p) => p.frase));
  const dudosas = frasesCon(
    (p, i) =>
      p.entre.includes('¿') ||
      texto.slice(p.fin, t[i + 1]?.inicio).includes('?') ||
      (DUDA.includes(p.llana) && !(p.llana === 'para' && APTO.test(t[i - 1]?.llana ?? ''))) ||
      // «Ninguna pizza sale sin queso», y no «sin ningún queso».
      (NINGUNO.test(p.llana) && !/^(?:sin|ni)$/.test(t[i - 1]?.llana ?? '')) ||
      (p.llana === 'con' && conSuelto(t[i + 1])),
  );
  const conPan = frasesCon((p) => PAN_O_MASA.includes(p.llana));
  const variosPanes = frasesCon((p) => conPan.has(p.frase) && OTRO_PAN.includes(p.llana));
  const esAlimento = (i: number): boolean => frasesEn(nombran, t, i).size > 0;

  /** «Pan sin gluten», «pan de masa madre sin gluten»: lo que va pegado, o con «de…» en medio y sin otro alimento ahí. */
  function loQueNoLlevaGluten(sin: number): number[] {
    if (!mismoTrozo(t, sin) || !/^\s*\(?\s*$/.test(t[sin]!.entre)) return [];
    let i = sin - 1;
    while (!frasesEn(nombran, t, i).has('gluten')) {
      const ultima = i;
      if (t[i]?.llana === 'madre' && t[i - 1]?.llana === 'masa') i--;
      i--;
      if (ARTICULO.test(t[i]?.llana ?? '')) i--;
      if (!/^del?$/.test(t[i]?.llana ?? '')) return [];
      for (let k = i; k <= ultima; k++) if (!pegada(t, k) || esAlimento(k)) return [];
      i--;
    }
    return [i];
  }

  /** Lo que va detrás de lo negado, que termina antes de `fin`, dice que es sólo un tipo, un momento o una variante. */
  function loRecorta(fin: number, abre: number): boolean {
    const detras = texto.slice(t[fin - 1]!.fin);
    if (CIFRA_O_PRECIO.test(detras)) return true;
    // «Sin gluten: en harina de arroz»
    if (t[abre]!.abre && /^\s*:/.test(detras)) return true;
    const sigue = t[fin];
    if (!sigue || TRAS_LO_NEGADO.test(sigue.llana)) return false;
    if (pegada(t, fin)) return true;
    // Tras un signo o un renglón, un alimento avisa por sí mismo: «sin gluten (harina de almendra)».
    const sigueEnElRenglon = UN_RENGLON.test(sigue.entre) && /^\p{Ll}/u.test(texto.slice(sigue.inicio));
    return (SE_ABRE.test(sigue.entre) || sigueEnElRenglon) && !esAlimento(fin);
  }

  /** Dónde termina algo que no está en la lista, con su «de…»: «salsa de la casa». */
  function finDe(i: number): number {
    if (!pegada(t, i + 1) || !/^del?$/.test(t[i + 1]!.llana)) return i + 1;
    const de = pegada(t, i + 2) && ARTICULO.test(t[i + 2]!.llana) ? i + 2 : i + 1;
    return pegada(t, de + 1) ? finDe(de + 1) : de + 1;
  }

  /** Suma a la cadena lo que empieza en `i`. Contesta hasta dónde llega, o -1 si no era una negación. */
  function negar(i: number, cadena: Cadena): number {
    const { abre } = cadena;
    while (pegada(t, i)) {
      if (ARTICULO.test(t[i]!.llana)) i += 1;
      else if (MEDIDA.test(t[i]!.llana) && pegada(t, i + 1) && t[i + 1]!.llana === 'de') i += 2;
      else break;
    }
    if (!pegada(t, i)) return i;
    if (t[abre]!.llana !== 'sin' && !t[abre]!.abre && !LIBRE_DE.test(t[i]!.llana)) return -1;
    // «Crema de cacahuate» se niega entera: también cuentan las excepciones.
    const fin = i + Math.max(0, ...frasesEn(nombran, t, i).values(), ...excepcionesEn(i).values());
    if (fin === i) {
      if (VERBO.test(t[i]!.llana)) return -1;
      // «Sin queso ni tocino encima» recorta el queso; «sin azúcar añadida ni queso», no.
      // Dos listas: con una sola, la «harina» de «sin azúcar añadida ni harina» se exceptúa como el pan de «sin gluten» y nadie lo lee.
      if (loRecorta(finDe(i), abre)) [cadena.negadas, cadena.sinGluten] = [[], []];
      return i;
    }
    const esGluten = t[i]!.llana === 'gluten';
    if (loRecorta(fin, abre) || (esGluten && variosPanes.has(t[i]!.frase))) cadena.recortada = true;
    else if (cadena.viva && !SOLO_UNA_PARTE.includes(t[i]!.llana)) {
      if (esGluten && !esUnaDeDos(leido, fin)) cadena.sinGluten = loQueNoLlevaGluten(abre);
      for (let k = i; k < fin; k++) cadena.negadas.push(k);
    }
    return fin;
  }

  /** «Pizza mitad sin queso», «normal / sin gluten», «normal $89 · sin gluten $109»: hay otra que sí lo lleva. */
  function esUnaParte({ entre, trozo }: Palabra, i: number): boolean {
    if (/\/\s*\(?\s*$/.test(entre) || /\p{N}[^\S\r\n]*$/u.test(entre) || trozos[trozo]!.includes('$')) return true;
    const antes = t[i - 1]?.llana ?? '';
    return (mismoTrozo(t, i) && UNA_PARTE.test(antes)) || (/^[^\S\r\n]*[:\p{Pd}]\s*$/u.test(entre) && VARIANTE.test(antes));
  }

  // La cadena sigue con los «ni» de su frase, hasta un «con». Otro alimento deja de negar, pero puede venir de la misma
  // lista: «sin huevo, leche ni nuez en la mezcla» recorta también el huevo.
  let cadena: Cadena | null = null;
  let hasta = 0;
  t.forEach((p, i) => {
    if (cadena && (p.frase !== t[cadena.abre]!.frase || p.llana === 'con')) cadena = null;
    if (cadena && i >= hasta && esAlimento(i)) cadena.viva = false;
    const libreDe = /^libres?$/.test(p.llana) && pegada(t, i + 1) && t[i + 1]!.llana === 'de';
    if (p.llana === 'sin' || libreDe) {
      cadena = { abre: i, negadas: [], sinGluten: [], viva: true, recortada: false };
      cadenas.push(cadena);
      hasta = dudosas.has(p.frase) || esUnaParte(p, i) ? -1 : negar(i + (libreDe ? 2 : 1), cadena);
    } else if (p.llana === 'ni' && cadena) {
      hasta = negar(i + 1, cadena);
    } else return;
    if (hasta < 0) cadena = null;
  });
  const enteras = cadenas.filter((c) => !c.recortada);
  return { negadas: new Map(enteras.flatMap((c) => c.negadas.map((i) => [i, c.abre] as const))), sinGluten: new Set(enteras.flatMap((c) => c.sinGluten)) };
}
