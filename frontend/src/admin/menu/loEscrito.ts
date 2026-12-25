// Lo que el panel hace con los alérgenos que nombra el texto de un platillo (Spec 009, reglas 5 a 9): qué marca, qué
// pregunta y cuándo se olvida una respuesta. Funciones puras: las usan el editor, la lista de lo publicado y la revisión del
// PDF. Qué nombra un texto lo dice sólo `compartido/alergenos/texto.ts`. **Ante la duda, se vuelve a preguntar.**
import { opcionesDe, palabrasDe } from '../../compartido/alergenos/opciones';
import { alergenosDelTexto, sinMarcar, type AlergenoEscrito } from '../../compartido/alergenos/texto';
import { nombreDeClave } from '../../comensal/menu/filtros';
import type { components } from '../../compartido/api';
import { normalizarClave } from '../alta/claves';
import { TOPES } from '../alta/tipos';
import type { CambiosPlatillo, Platillo } from './tipos';

/** Un «No lo lleva» del dueño: la opción del filtro y el trozo de texto que la nombra. */
export type Respuesta = components['schemas']['NoLoLleva'];

/** El nombre, la descripción y, en el borrador de un PDF, las variantes. */
export type Textos = (string | null | undefined)[];

/** Una marca que puso el panel y todavía no se guarda, con las palabras por las que la puso. */
export interface Puesta {
  alergeno: string;
  palabras: string[];
  /** La marcó al leer el PDF, no por algo que se escribiera después: ésas se dicen con un solo aviso (AC-47.8). */
  deLaCarta?: boolean;
}

export interface Marcas {
  alergenos: string[];
  /** De `alergenos`, las del panel sin guardar. Se van solas; las demás las quita sólo el dueño (regla 6). */
  puestas: Puesta[];
  noLoLleva: Respuesta[];
}

/** Las respuestas que caben en un platillo (`MAX_NO_LO_LLEVA` del servidor). */
export const MAXIMO_DE_RESPUESTAS = 300;

// ── Las respuestas (regla 8) ──────────────────────────────────────────────────────────────────────────

/**
 * Sólo las letras: las cifras, el «$», los signos y los espacios no cuentan. Así «Camarón», «Camarón $65» y lo que el
 * servidor limpia al guardar (espacios raros, caracteres que no se ven) son el mismo trozo.
 */
function claveDelTrozo(trozo: string): string {
  let clave = CLAVES.get(trozo);
  if (clave === undefined) {
    clave = (trozo.normalize('NFKD').replace(/[\p{M}\p{Cf}]/gu, '').toLowerCase().match(/\p{L}+/gu) ?? []).join(' ');
    if (CLAVES.size >= CLAVES_GUARDADAS) CLAVES.clear();
    CLAVES.set(trozo, clave);
  }
  return clave;
}
/** Una vez por trozo: en mil letras sin comas, cada palabra trae el mismo trozo entero. */
const CLAVES = new Map<string, string>();
const CLAVES_GUARDADAS = 5000;

const llave = (r: Respuesta): string => `${r.alergeno} ${claveDelTrozo(r.trozo)}`;

const porLlave = (respuestas: Respuesta[]): Map<string, Respuesta> => new Map(respuestas.map((r) => [llave(r), r]));

const delTexto = (nombra: AlergenoEscrito[]): Respuesta[] =>
  nombra.flatMap(({ alergeno, palabras }) => palabras.map(({ trozo }) => ({ alergeno, trozo })));

export function mismasRespuestas(a: Respuesta[], b: Respuesta[]): boolean {
  const unas = porLlave(a);
  const otras = porLlave(b);
  return unas.size === otras.size && [...unas.keys()].every((k) => otras.has(k));
}

/** Añade «No lo lleva» de esos alérgenos, en todos los trozos que hoy los nombran. */
export function contestar(noLoLleva: Respuesta[], alergenos: string[], textos: Textos): Respuesta[] {
  const nuevas = delTexto(alergenosDelTexto(textos).nombra).filter((r) => alergenos.includes(r.alergeno));
  return nuevas.length === 0 ? noLoLleva : [...porLlave([...nuevas, ...noLoLleva]).values()];
}

/** Sin las respuestas de un trozo que ya no está escrito, o que ya no nombra eso: si vuelve, se pregunta. */
function vigentes(noLoLleva: Respuesta[], textos: Textos): Respuesta[] {
  const escritas = porLlave(delTexto(alergenosDelTexto(textos).nombra));
  return noLoLleva.filter((r) => escritas.has(llave(r)));
}

/** Lo que el texto nombra y nadie marcó ni contestó: uno por alérgeno, sólo con sus palabras sin contestar. */
export function sinResolver(textos: Textos, alergenos: string[], noLoLleva: Respuesta[]): AlergenoEscrito[] {
  const contestadas = porLlave(noLoLleva);
  return sinMarcar(alergenosDelTexto(textos).nombra, alergenos)
    .map(({ alergeno, palabras }) => ({
      alergeno,
      palabras: palabras.filter(({ trozo }) => !contestadas.has(llave({ alergeno, trozo }))),
    }))
    .filter(({ palabras }) => palabras.length > 0);
}

/** Lo que falta marcar y ya no cabe (`null` si cabe todo): sin marcarlo no se publica. */
export function sinLugar({ alergenos, noLoLleva }: Pick<Marcas, 'alergenos' | 'noLoLleva'>, textos: Textos): string | null {
  if (alergenos.length < TOPES.sugeridos) return null;
  const [falta] = sinResolver(textos, alergenos, noLoLleva);
  return falta
    ? `Ya hay ${TOPES.sugeridos} alérgenos y falta marcar ${nombreDeClave(falta.alergeno)}: quita uno que no lleve.`
    : null;
}

/** Las palabras una vez cada una, como se escribieron. */
export function sinRepetir(palabras: AlergenoEscrito['palabras']): string[] {
  return [...new Map(palabras.map(({ palabra }) => [claveDelTrozo(palabra), palabra])).values()];
}

// ── Marcar y quitar (reglas 6 y 7) ────────────────────────────────────────────────────────────────────

const iguales = (a: string[], b: string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Al salir de un campo o al guardar: olvida las respuestas de lo que ya no está escrito, quita las marcas del panel que ya
 * ninguna palabra pide y pone las que faltan. Devuelve **el mismo objeto** si no cambia nada.
 */
export function revisar(m: Marcas, textos: Textos): Marcas {
  const noLoLleva = vigentes(m.noLoLleva, textos);
  const pedidas = new Map(sinResolver(textos, [], noLoLleva).map((x) => [x.alergeno, sinRepetir(x.palabras)]));
  const siguen = m.puestas.filter((p) => pedidas.has(p.alergeno)).map((p) => ({ ...p, palabras: pedidas.get(p.alergeno)! }));
  const seVan = m.puestas.map((p) => p.alergeno).filter((a) => !pedidas.has(a));
  const quedan = m.alergenos.filter((a) => !seVan.includes(a));
  const nuevas = sinResolver(textos, quedan, noLoLleva)
    .slice(0, Math.max(0, TOPES.sugeridos - quedan.length))
    .map((x) => ({ alergeno: x.alergeno, palabras: sinRepetir(x.palabras) }));
  const puestas = [...siguen, ...nuevas];
  const nadaCambia =
    noLoLleva.length === m.noLoLleva.length &&
    puestas.length === m.puestas.length &&
    puestas.every((p, i) => p.alergeno === m.puestas[i]!.alergeno && iguales(p.palabras, m.puestas[i]!.palabras));
  return nadaCambia ? m : { alergenos: [...quedan, ...nuevas.map((p) => p.alergeno)], puestas, noLoLleva };
}

/**
 * El dueño cambió los alérgenos a mano. Quitar uno que el texto nombra vale como «No lo lleva», salvo que otro de los que
 * deja caiga en la misma opción del filtro: ahí sigue marcado. Contesta sólo por lo que **dice** la marca: quitar «crema de
 * cacahuate» no dice nada de los lácteos. `escritas` son las que tecleó, también las que ya estaban: son suyas.
 */
export function cambiarAlergenos(m: Marcas, alergenos: string[], textos: Textos, escritas: string[] = []): Marcas {
  const marcadas = new Set(alergenos.flatMap(opcionesDe));
  const negadas = m.alergenos
    .filter((a) => !alergenos.includes(a))
    .flatMap(loQueDice)
    .filter((opcion) => !marcadas.has(opcion));
  return {
    alergenos,
    puestas: m.puestas.filter((p) => alergenos.includes(p.alergeno) && !escritas.includes(p.alergeno)),
    noLoLleva: contestar(m.noLoLleva, negadas, textos),
  };
}

/** Lo que se guarda: sin respuestas de lo que quedó marcado. Las que no caben se vuelven a preguntar. */
export function respuestasPorGuardar(m: Pick<Marcas, 'alergenos' | 'noLoLleva'>): Respuesta[] {
  const marcadas = new Set(m.alergenos.flatMap(opcionesDe));
  return m.noLoLleva.filter((r) => !marcadas.has(r.alergeno)).slice(0, MAXIMO_DE_RESPUESTAS);
}

// ── Lo que se contradice (regla 9) ────────────────────────────────────────────────────────────────────

const CHOCAN: { etiqueta: RegExp; con: string[] }[] = [
  { etiqueta: /^(?:sin|libre_de)_gluten$/, con: ['gluten'] },
  { etiqueta: /^vegan[oa]s?$/, con: ['huevo', 'lacteos', 'pescado', 'mariscos'] },
  { etiqueta: /^vegetarian[oa]s?$/, con: ['pescado', 'mariscos'] },
];
const chocaCon = (etiqueta: string): string[] =>
  CHOCAN.filter((x) => x.etiqueta.test(normalizarClave(etiqueta))).flatMap((x) => x.con);

export interface Contradiccion {
  alergeno: string;
  /** Las etiquetas del platillo que dicen lo contrario. */
  etiquetas: string[];
}

/**
 * Los alérgenos que de verdad dice una marca. Para comparar con una etiqueta, `opcionesDe` se pasa: «leche_de_coco» o
 * «crema_de_cacahuate» no le quitan lo vegano a un platillo. Una de varias palabras se lee como un texto.
 */
function loQueDice(marca: string): string[] {
  if (palabrasDe(marca).length <= 1) return opcionesDe(marca);
  return alergenosDelTexto([marca.replace(/_/g, ' ')]).nombra.map((x) => x.alergeno);
}

/** Una por alérgeno. */
export function contradicciones(alergenos: string[], etiquetas: string[]): Contradiccion[] {
  if (!etiquetas.some((e) => chocaCon(e).length > 0)) return [];
  const marcados = [...new Set(alergenos.flatMap(loQueDice))];
  return marcados
    .map((alergeno) => ({ alergeno, etiquetas: etiquetas.filter((e) => chocaCon(e).includes(alergeno)) }))
    .filter((x) => x.etiquetas.length > 0);
}

/** «Lleva huevo»: se van las etiquetas que decían lo contrario. */
export const quedaElAlergeno = (etiquetas: string[], x: Contradiccion): string[] =>
  etiquetas.filter((e) => !x.etiquetas.includes(e));

/** Lo dijo el dueño: la marca ya es suya y no se va aunque cambie el texto. */
export const esDelDueno = (m: Marcas, alergeno: string): Marcas => ({
  ...m,
  puestas: m.puestas.filter((p) => p.alergeno !== alergeno),
});

/**
 * «Es vegano»: se va la marca, como con «No lo lleva». De una que dice dos cosas («huevo_y_kiwi») se queda la otra.
 */
export function quedaLaEtiqueta(m: Marcas, alergeno: string, textos: Textos): Marcas {
  const alergenos = m.alergenos.flatMap((marca) =>
    loQueDice(marca).includes(alergeno) ? opcionesDe(marca).filter((o) => o !== alergeno).map(normalizarClave) : [marca],
  );
  return {
    alergenos: [...new Set(alergenos)],
    puestas: m.puestas.filter((p) => p.alergeno !== alergeno),
    noLoLleva: contestar(m.noLoLleva, [alergeno], textos),
  };
}

// ── Lo ya publicado (AC-47.9) ─────────────────────────────────────────────────────────────────────────

type Publicado = Pick<Platillo, 'nombre' | 'descripcion' | 'alergenos' | 'etiquetas' | 'no_lo_lleva'>;

const textosDe = (p: Publicado): Textos => [p.nombre, p.descripcion];

/** Una pregunta por alérgeno y platillo. */
export interface Pregunta {
  alergeno: string;
  /** Las palabras que lo nombran sin contestar; ninguna si ya está marcado y lo que pasa es que se contradice. */
  palabras: string[];
  marcado: boolean;
  /** Las etiquetas que dicen lo contrario: hay que escoger. */
  choque: Contradiccion | null;
  /** Lo que se le enseñó al dueño: si al contestar ya no es esto, su respuesta no vale. */
  huella: string;
}

export function preguntasDe(p: Publicado): Pregunta[] {
  // Un servidor que no manda las respuestas tampoco las guarda (la versión anterior, tras una marcha atrás).
  if (!p.no_lo_lleva) return [];
  const pregunta = (alergeno: string, escritas: AlergenoEscrito['palabras'], choque: Contradiccion | null): Pregunta => ({
    alergeno,
    palabras: sinRepetir(escritas),
    marcado: escritas.length === 0,
    choque,
    huella: JSON.stringify([alergeno, escritas.map((x) => claveDelTrozo(x.trozo)).sort(), choque?.etiquetas ?? []]),
  });
  return [
    ...sinResolver(textosDe(p), p.alergenos, p.no_lo_lleva).map(({ alergeno, palabras }) =>
      pregunta(alergeno, palabras, contradicciones([alergeno], p.etiquetas)[0] ?? null),
    ),
    ...contradicciones(p.alergenos, p.etiquetas).map((x) => pregunta(x.alergeno, [], x)),
  ];
}

/** Lo que cambia en el platillo con la respuesta del dueño, y nada más. */
export function cambiosPorRespuesta(p: Publicado, x: Pregunta, lleva: boolean): CambiosPlatillo {
  const textos = textosDe(p);
  const antes: Marcas = { alergenos: p.alergenos, puestas: [], noLoLleva: vigentes(p.no_lo_lleva ?? [], textos) };
  const m = !lleva
    ? quedaLaEtiqueta(antes, x.alergeno, textos)
    : x.marcado
      ? antes
      : { ...antes, alergenos: [...p.alergenos, x.alergeno] };
  const respuestas = respuestasPorGuardar(m);
  return {
    ...(iguales(m.alergenos, p.alergenos) ? {} : { alergenos: m.alergenos }),
    ...(lleva && x.choque ? { etiquetas: quedaElAlergeno(p.etiquetas, x.choque) } : {}),
    ...(mismasRespuestas(respuestas, p.no_lo_lleva ?? []) ? {} : { no_lo_lleva: respuestas }),
  };
}

// ── Guardar lo que se editó, sobre lo que haya hoy ───────────────────────────────────────────────────

/** Un platillo como queda en el editor al guardar. */
export type Completo = Pick<Platillo, 'nombre' | 'alergenos' | 'etiquetas'> & {
  descripcion: string | null;
  precio: number;
  categoria_id: string | null;
  no_lo_lleva: Respuesta[];
};

/** Sólo viajan los campos que cambiaron: un PATCH nunca pisa lo que otro editó mientras tanto. */
export function loQueCambio(completo: Completo, abierto: Platillo): CambiosPlatillo {
  const { nombre, descripcion, precio, categoria_id, alergenos, etiquetas, no_lo_lleva } = completo;
  return {
    ...(nombre !== abierto.nombre ? { nombre } : {}),
    ...(descripcion !== (abierto.descripcion ?? null) ? { descripcion } : {}),
    ...(precio !== Number(abierto.precio) ? { precio } : {}),
    ...(categoria_id !== (abierto.categoria_id ?? null) ? { categoria_id } : {}),
    ...(!iguales(alergenos, abierto.alergenos) ? { alergenos } : {}),
    ...(!iguales(etiquetas, abierto.etiquetas) ? { etiquetas } : {}),
    // Un servidor que no las manda tampoco las acepta (la versión anterior, tras una marcha atrás).
    ...(abierto.no_lo_lleva && !mismasRespuestas(no_lo_lleva, abierto.no_lo_lleva) ? { no_lo_lleva } : {}),
  };
}

/** Lo que depende de lo que otra pantalla haya escrito. El precio, la categoría y el agotado no: no esperan a nada. */
export const seMezcla = (cambios: CambiosPlatillo): boolean =>
  [cambios.nombre, cambios.descripcion, cambios.alergenos, cambios.etiquetas, cambios.no_lo_lleva].some((x) => x !== undefined);

/** `hoy` con lo que esta pantalla puso y sin lo que quitó, comparado con lo que tenía al abrirse. */
const conMisCambios = (hoy: string[], abierto: string[], mio: string[]): string[] => [
  ...hoy.filter((x) => mio.includes(x) || !abierto.includes(x)),
  ...mio.filter((x) => !hoy.includes(x) && !abierto.includes(x)),
];

const igualQueAlAbrir = (hoy: Publicado, abierto: Publicado): boolean =>
  hoy.nombre === abierto.nombre &&
  (hoy.descripcion ?? null) === (abierto.descripcion ?? null) &&
  iguales(hoy.alergenos, abierto.alergenos) &&
  iguales(hoy.etiquetas, abierto.etiquetas) &&
  mismasRespuestas(hoy.no_lo_lleva ?? [], abierto.no_lo_lleva ?? []);

/**
 * Las listas viajan enteras: mandar la de una pantalla abierta desde la mañana borraría el alérgeno que alguien marcó
 * después desde otra. Se manda la de hoy con los cambios de ésta.
 *
 * `null` si al juntarlas quedaría publicado algo que esta pantalla no enseñó: un alérgeno que el texto nombra sin marca ni
 * respuesta (un «No lo lleva» vale por el texto que se vio), o que se contradice con una etiqueta.
 */
export function sobreLoDeHoy(cambios: CambiosPlatillo, abierto: Publicado, deHoy: Publicado): CambiosPlatillo | null {
  // Tras una marcha atrás el servidor ya no las manda: valen las que se vieron.
  const hoy = { ...deHoy, no_lo_lleva: deHoy.no_lo_lleva ?? abierto.no_lo_lleva };
  if (igualQueAlAbrir(hoy, abierto)) return cambios;
  const respuestas = (lista: Respuesta[] | null | undefined) => porLlave(lista ?? []);
  const todas = new Map([...respuestas(hoy.no_lo_lleva), ...respuestas(cambios.no_lo_lleva)]);
  const claves = (lista: Respuesta[] | null | undefined) => [...respuestas(lista).keys()];
  const juntos: CambiosPlatillo = {
    ...cambios,
    ...(cambios.alergenos ? { alergenos: conMisCambios(hoy.alergenos, abierto.alergenos, cambios.alergenos) } : {}),
    ...(cambios.etiquetas ? { etiquetas: conMisCambios(hoy.etiquetas, abierto.etiquetas, cambios.etiquetas) } : {}),
    ...(cambios.no_lo_lleva
      ? {
          no_lo_lleva: conMisCambios(claves(hoy.no_lo_lleva), claves(abierto.no_lo_lleva), claves(cambios.no_lo_lleva)).map(
            (k) => todas.get(k)!,
          ),
        }
      : {}),
  };
  const textos = [juntos.nombre ?? hoy.nombre, juntos.descripcion === undefined ? hoy.descripcion : juntos.descripcion];
  const alergenos = juntos.alergenos ?? hoy.alergenos;
  const sinVer =
    sinResolver(textos, alergenos, juntos.no_lo_lleva ?? hoy.no_lo_lleva ?? []).length > 0 ||
    contradicciones(alergenos, juntos.etiquetas ?? hoy.etiquetas).length > 0;
  return sinVer ? null : juntos;
}

// ── Cómo se dice ──────────────────────────────────────────────────────────────────────────────────────

const enLista = new Intl.ListFormat('es', { type: 'conjunction' });

/** `"queso", "panela" y "crema"` */
const entreComillas = (palabras: string[]): string => enLista.format(palabras.map((p) => `"${p}"`));

const enMinuscula = (texto: string): string => texto.charAt(0).toLocaleLowerCase('es') + texto.slice(1);

/** `Marcamos Huevo porque escribiste "mayonesa"` */
export const porQue = (p: Puesta): string =>
  `Marcamos ${nombreDeClave(p.alergeno)} porque ${p.deLaCarta ? 'dice' : 'escribiste'} ${entreComillas(p.palabras)}`;

const tieneLaEtiqueta = (x: Contradiccion): string =>
  `tiene ${x.etiquetas.length > 1 ? 'las etiquetas' : 'la etiqueta'} ${enLista.format(x.etiquetas.map((e) => `«${nombreDeClave(e)}»`))}`;

/** `Está marcado Huevo, pero tiene la etiqueta «Vegano».`; si lo acaba de marcar el panel, por qué lo marcó. */
export const porQueChoca = (x: Contradiccion, puesta?: Puesta): string =>
  `${puesta ? porQue(puesta) : `Está marcado ${nombreDeClave(x.alergeno)}`}, pero ${tieneLaEtiqueta(x)}.`;

/** Lo que se le enseña al dueño de lo ya publicado: `Dice "queso" y "crema" y no tiene marcado Lácteos.` */
export function loQuePasa(x: Pregunta, escogiendo: boolean): string {
  if (x.marcado && x.choque) return porQueChoca(x.choque);
  const dice = `Dice ${entreComillas(x.palabras)}`;
  return escogiendo && x.choque ? `${dice}, pero ${tieneLaEtiqueta(x.choque)}.` : `${dice} y no tiene marcado ${nombreDeClave(x.alergeno)}.`;
}

/** «Lleva huevo» */
export const siLoLleva = (x: Contradiccion): string => `Lleva ${enMinuscula(nombreDeClave(x.alergeno))}`;

/** «Es vegano», «Es vegano y vegetariano», «No lleva gluten». */
export function noLoLleva(x: Contradiccion): string {
  if (x.alergeno === 'gluten') return 'No lleva gluten';
  return `Es ${enLista.format(x.etiquetas.map((e) => enMinuscula(nombreDeClave(e))))}`;
}
