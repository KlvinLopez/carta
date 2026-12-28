// Qué claves de alérgeno caen en cada opción del filtro (T-4.76). El lector del PDF sugiere «nueces» y el filtro ofrece
// «frutos_secos»: comparar claves exactas dejaba el platillo a la vista. Ante la duda, de más: «harina_de_maiz» cae en
// gluten. El grupo es sólo para comparar: la tarjeta y el detalle enseñan lo que declaró el restaurante.
import { PALABRAS } from './lista';

/** Las palabras de una clave, sin acentos ni mayúsculas. */
export function palabrasDe(clave: string): string[] {
  return clave
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Una palabra (ya sin acentos) y su plural: «coco» y «cocos». Tras consonante, los dos («yogurts», «panes»). */
export function conPlural(palabra: string): string[] {
  if (/[aeiou]$/.test(palabra)) return [palabra, `${palabra}s`];
  return [palabra, `${palabra}s`, palabra.endsWith('z') ? `${palabra.slice(0, -1)}ces` : `${palabra}es`];
}

/** Las de la lista que no terminan en «a» y son femeninas: con las demás, «pancita» (el menudo) sería un pan. */
const FEMENINAS = ['leche', 'nuez', 'hojaldre'];

/**
 * Una palabra de la lista, su plural y su diminutivo: «galletitas», «panecito», «lechecita», «coquito». Guarda el género:
 * «caballita» es de la caballa y un «caballito», una medida de tequila. El femenino no sale solo, porque casi siempre es otra
 * cosa («pulpa», «coca», «hueva»): el que vale va en la lista. `formas.test.ts` los tiene todos, escritos a mano.
 */
export function conSusFormas(palabra: string): string[] {
  const enPlural = /[ao]s$/.test(palabra);
  const una = enPlural ? palabra.slice(0, -1) : palabra;
  const tronco = una.replace(/i?[aeo]$/, '');
  const suave = tronco.replace(/c$/, 'qu').replace(/g$/, 'gu').replace(/z$/, 'c');
  const generos = /a$/.test(una) ? ['a'] : FEMENINAS.includes(una) ? ['a', 'o'] : ['o'];
  const diminutivos = [`${suave}it`, `${suave}ecit`, `${tronco}cit`, `${una}cit`].flatMap((d) => generos.map((g) => d + g));
  return [...conPlural(palabra), ...new Set(diminutivos.flatMap((d) => (enPlural ? [`${d}s`] : conPlural(d))))];
}

// Por las palabras pegadas, así «frutos secos», «frutos_secos» y «frutossecos» son lo mismo. De una frase cambia sólo la
// primera palabra: «frutitos secos», «callitos de hacha».
const OPCIONES_DE_LA_LISTA = new Map<string, string[]>();
let MAXIMO_DE_PALABRAS = 1;
for (const [opcion, lista] of Object.entries(PALABRAS)) {
  for (const frase of lista.split(', ').map(palabrasDe)) {
    MAXIMO_DE_PALABRAS = Math.max(MAXIMO_DE_PALABRAS, frase.length);
    for (const junta of conSusFormas(frase[0]!).map((primera) => [primera, ...frase.slice(1)].join(''))) {
      OPCIONES_DE_LA_LISTA.set(junta, [...(OPCIONES_DE_LA_LISTA.get(junta) ?? []), opcion]);
    }
  }
}

// «Huevo y kiwi» nombra dos: cada lado de un conector se decide aparte, y el que no está en la lista no se pierde dentro
// del que sí.
const CONECTOR = /(?:^|[^\p{L}\p{M}\p{N}])(?:y|e|o|u|con)(?=[^\p{L}\p{M}\p{N}]|$)/iu;
const BORDES = /^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu;

function partesDe(clave: string): string[] {
  const partes = clave.split(CONECTOR).map((p) => p.replace(BORDES, '')).filter(Boolean);
  return partes.length > 1 ? partes : [clave];
}

/** Las opciones de la lista que nombran las palabras de una clave, solas o juntas. */
function deLaLista(clave: string): string[] {
  const palabras = palabrasDe(clave);
  return palabras.flatMap((_, i) =>
    Array.from({ length: Math.min(MAXIMO_DE_PALABRAS, palabras.length - i) }, (__, n) =>
      OPCIONES_DE_LA_LISTA.get(palabras.slice(i, i + n + 1).join('')) ?? [],
    ).flat(),
  );
}

/**
 * Las opciones del filtro en las que cae la clave de un alérgeno. Ante la duda se oculta de más: una clave de varias
 * palabras cae en la opción de cualquiera de ellas («crema_de_cacahuate»: lácteos y cacahuate). Lo que no está en la
 * lista es su propia opción, con el texto que escribió el restaurante.
 */
export function opcionesDe(clave: string): string[] {
  const opciones = partesDe(clave).flatMap((parte) => {
    const conocidas = deLaLista(parte);
    return conocidas.length > 0 ? conocidas : [parte];
  });
  return [...new Set(opciones)];
}
