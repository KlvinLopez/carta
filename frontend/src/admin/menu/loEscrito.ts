// Lo que el panel hace con los alérgenos que nombra el texto de un platillo (Spec 009, reglas 5 a 9): qué marca, qué
// pregunta y cuándo se olvida una respuesta. Funciones puras: las usan el editor, la lista de lo publicado y la revisión del
// PDF. Qué nombra un texto lo dice sólo `compartido/alergenos/texto.ts`. **Ante la duda, se vuelve a preguntar.**
import { opcionesDe, palabrasDe } from '../../compartido/alergenos/opciones';
import { alergenosDelTexto, sinMarcar, type AlergenoEscrito } from '../../compartido/alergenos/texto';
import { nombreDeClave } from '../../comensal/menu/filtros';
import type { components } from '../../compartido/api';
import { normalizarClave } from '../alta/claves';
import { TOPES } from '../alta/tipos';
import { nombreGuardado, textoGuardado } from './comoLoGuarda';
import { conLoVisto } from './marchaAtras';
import { cosasDe, sinLasCosas, type Cosa } from './renglon';
import type { CambiosPlatillo, Platillo } from './tipos';

/** Un «No lo lleva» del dueño: la opción del filtro y el trozo de texto que la nombra. */
export type Respuesta = components['schemas']['NoLoLleva'];

/** El nombre, la descripción y, en el borrador de un PDF, las variantes. «¿Qué lleva?» va en `Marcas`. */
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
  /**
   * Lo escrito en «¿Qué lleva?». Va con las marcas y no con los textos porque cambia con ellas: «No lo lleva» saca de aquí lo que
   * es exactamente esa palabra (regla 7), y en la descripción no toca nada.
   */
  queLleva?: string;
}

/** Todo lo que se lee de un platillo (regla 2). */
export const loEscrito = (textos: Textos, { queLleva }: Pick<Marcas, 'queLleva'>): Textos =>
  [...textos, queLleva].map((texto) => texto && textoGuardado(texto));

/** Con el renglón como se va a guardar; el mismo objeto si ya lo está. */
function conRenglonGuardado(m: Marcas): Marcas {
  const queLleva = m.queLleva && textoGuardado(m.queLleva);
  return queLleva === m.queLleva ? m : { ...m, queLleva };
}

/** Las respuestas que caben en un platillo (`MAX_NO_LO_LLEVA` del servidor). */
export const MAXIMO_DE_RESPUESTAS = 300;

// ── Las respuestas (regla 8) ──────────────────────────────────────────────────────────────────────────

/**
 * Sólo las letras: las cifras, el «$», los signos y los espacios no cuentan. Así «Camarón», «Camarón $65» y lo que el
 * servidor limpia al guardar (espacios raros, caracteres que no se ven) son el mismo trozo.
 */
export function claveDelTrozo(trozo: string): string {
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

/**
 * Las cosas de «¿Qué lleva?» que no pueden seguir ahí: son exactamente la palabra y se contestó que no lleva nada de lo que
 * nombran. «Crema de kiwi» se queda: es lo que el dueño escribió, y quien es alérgico al kiwi lo lee.
 */
function dijoQueNo({ alergenos, noLoLleva }: Pick<Marcas, 'alergenos' | 'noLoLleva'>): (cosa: Cosa) => boolean {
  const marcadas = new Set(alergenos.flatMap(opcionesDe));
  const contestadas = porLlave(noLoLleva);
  return ({ esLaPalabra, nombra, trozo }) =>
    esLaPalabra && nombra.every((alergeno) => !marcadas.has(alergeno) && contestadas.has(llave({ alergeno, trozo })));
}

/**
 * Las respuestas que todavía valen. Se olvidan las de un trozo que ya no está escrito, o que ya no nombra eso: si vuelve, se
 * pregunta. Y las de algo que está en «¿Qué lleva?» y que decir que no lo lleva sacó de ahí: se escribió después.
 */
function vigentes(m: Pick<Marcas, 'alergenos' | 'noLoLleva' | 'queLleva'>, textos: Textos): Respuesta[] {
  const escritas = porLlave(delTexto(alergenosDelTexto(loEscrito(textos, m)).nombra));
  const otraVez = porLlave(
    sinLasCosas(m.queLleva ?? '', dijoQueNo(m)).seFueron.flatMap(({ nombra, trozo }) => nombra.map((alergeno) => ({ alergeno, trozo }))),
  );
  return m.noLoLleva.filter((r) => escritas.has(llave(r)) && !otraVez.has(llave(r)));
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

/** Lo mismo de un platillo entero, con «¿Qué lleva?». */
const faltaResolver = (m: Pick<Marcas, 'alergenos' | 'noLoLleva' | 'queLleva'>, textos: Textos): AlergenoEscrito[] =>
  sinResolver(loEscrito(textos, m), m.alergenos, vigentes(m, textos));

/** Lo que falta marcar y ya no cabe (`null` si cabe todo): sin marcarlo no se publica. */
export function sinLugar(m: Pick<Marcas, 'alergenos' | 'noLoLleva' | 'queLleva'>, textos: Textos): string | null {
  if (m.alergenos.length < TOPES.sugeridos) return null;
  const [falta] = faltaResolver(m, textos);
  return falta
    ? `Ya hay ${TOPES.sugeridos} alérgenos y falta marcar ${nombreDeClave(falta.alergeno)}: quita uno que no lleve.`
    : null;
}

/** Las palabras una vez cada una, como se escribieron. */
export function sinRepetir(palabras: AlergenoEscrito['palabras']): string[] {
  return [...new Map(palabras.map(({ palabra }) => [claveDelTrozo(palabra), palabra])).values()];
}

/** Las palabras de esos textos que nombran ese alérgeno, contestadas o no. */
export const queLoNombran = (textos: Textos, alergeno: string): string[] =>
  sinRepetir(alergenosDelTexto(textos).nombra.find((x) => x.alergeno === alergeno)?.palabras ?? []);

// ── Marcar y quitar (reglas 6 y 7) ────────────────────────────────────────────────────────────────────

const iguales = (a: string[], b: string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Al salir de un campo o al guardar: olvida las respuestas de lo que ya no está escrito, quita las marcas del panel que ya
 * ninguna palabra pide y pone las que faltan. Devuelve **el mismo objeto** si no cambia nada.
 */
export function revisar(marcas: Marcas, textos: Textos): Marcas {
  const m = conRenglonGuardado(marcas);
  // Sólo las marcas del dueño dicen que algo ya está resuelto: una del panel puede irse en esta misma vuelta.
  const delDueno = m.alergenos.filter((a) => !m.puestas.some((p) => p.alergeno === a));
  const noLoLleva = vigentes({ ...m, alergenos: delDueno }, textos);
  const escrito = loEscrito(textos, m);
  const pedidas = new Map(sinResolver(escrito, [], noLoLleva).map((x) => [x.alergeno, sinRepetir(x.palabras)]));
  const siguen = m.puestas.filter((p) => pedidas.has(p.alergeno)).map((p) => ({ ...p, palabras: pedidas.get(p.alergeno)! }));
  const seVan = m.puestas.map((p) => p.alergeno).filter((a) => !pedidas.has(a));
  const quedan = m.alergenos.filter((a) => !seVan.includes(a));
  const nuevas = sinResolver(escrito, quedan, noLoLleva)
    .slice(0, Math.max(0, TOPES.sugeridos - quedan.length))
    .map((x) => ({ alergeno: x.alergeno, palabras: sinRepetir(x.palabras) }));
  const puestas = [...siguen, ...nuevas];
  const nadaCambia =
    noLoLleva.length === m.noLoLleva.length &&
    puestas.length === m.puestas.length &&
    puestas.every((p, i) => p.alergeno === m.puestas[i]!.alergeno && iguales(p.palabras, m.puestas[i]!.palabras));
  return nadaCambia ? m : { ...m, alergenos: [...quedan, ...nuevas.map((p) => p.alergeno)], puestas, noLoLleva };
}

/**
 * Las respuestas, también con el trozo que tiene ahora lo que se queda en el renglón: al irse «queso» de «crema de kiwi y queso», el
 * de la crema es otro. No, si en ese trozo o en los demás textos quedó algo sin contestar: se callaría.
 */
function conSuTrozoDeHoy(noLoLleva: Respuesta[], quedan: Cosa[], queda: string, textos: Textos): Respuesta[] {
  const hoy = cosasDe(queda);
  // Lo que queda puede leerse de otra forma: «2 y pan. crema de kiwi» → «2. crema de kiwi», y el 2 ya es un número de lista. Con los
  // lugares corridos, una respuesta caería en la cosa de al lado y nadie preguntaría por ella.
  if (hoy.length !== quedan.length || hoy.some((x, i) => x.texto !== quedan[i]!.texto)) return noLoLleva;
  const contestadas = porLlave(noLoLleva);
  const estaContestada = (r: Respuesta) => contestadas.has(llave(r));
  const delRenglon = hoy.flatMap(({ trozo }, i) =>
    quedan[i]!.nombra.map((alergeno) => ({ r: { alergeno, trozo }, vale: estaContestada({ alergeno, trozo: quedan[i]!.trozo }) })),
  );
  const sinContestar = new Set(
    [...delRenglon.filter((x) => !x.vale).map((x) => x.r), ...delTexto(alergenosDelTexto(textos).nombra).filter((r) => !estaContestada(r))].map(llave),
  );
  const deHoy = delRenglon.map((x) => x.r).filter((r) => !sinContestar.has(llave(r)));
  return [...porLlave([...noLoLleva, ...deHoy]).values()];
}

/**
 * `m` ya sin esas marcas, con su «No lo lleva» y, en «¿Qué lleva?», sin lo que es exactamente esa palabra, salvo que nombre algo que
 * sí lleva (regla 7). Lo demás se queda como se escribió, con su respuesta guardada. La de lo que se fue del renglón se va con él
 * (regla 8): si después se escribe en la descripción, se pregunta.
 */
function negar(marcas: Marcas, negadas: string[], textos: Textos): Marcas {
  if (negadas.length === 0) return marcas;
  const m = conRenglonGuardado(marcas);
  const contestado = { ...m, noLoLleva: contestar(m.noLoLleva, negadas, loEscrito(textos, m)) };
  const seDijoQueNo = dijoQueNo(contestado);
  // Lo que sólo se quedaba por lo que traía entre paréntesis se va con ello, aunque se contestara antes.
  const { queda, quedan } = sinLasCosas(m.queLleva ?? '', (cosa, seVacio) => (seVacio || cosa.nombra.some((a) => negadas.includes(a))) && seDijoQueNo(cosa));
  const sinEllas = { ...contestado, ...(m.queLleva ? { queLleva: queda } : {}), noLoLleva: conSuTrozoDeHoy(contestado.noLoLleva, quedan, queda, textos) };
  return { ...sinEllas, noLoLleva: vigentes(sinEllas, textos) };
}

/**
 * Lo que contesta un toque en el aviso de `alergeno`, **sólo por las palabras que el aviso enseñaba**. Con el cursor todavía en el campo
 * (en un iPhone tocar un botón no lo saca de ahí) puede haber otras: ese toque las enseña y no contesta. `leido` es todo lo
 * escrito cuando se pintó el aviso: de una marca del dueño, las palabras salen de ahí.
 */
export function siDiceLoMismo(m: Marcas, alergeno: string, textos: Textos, leido: Textos, responder: (m: Marcas) => Marcas): Marcas {
  const deHoy = revisar(m, textos);
  const delPanel = (x: Marcas): string[] => x.puestas.find((p) => p.alergeno === alergeno)?.palabras ?? [];
  const sonLasMismas =
    iguales(delPanel(deHoy), delPanel(m)) && iguales(queLoNombran(leido, alergeno), queLoNombran(loEscrito(textos, m), alergeno));
  return sonLasMismas ? responder(deHoy) : deHoy;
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
  const puestas = m.puestas.filter((p) => alergenos.includes(p.alergeno) && !escritas.includes(p.alergeno));
  return negar({ ...m, alergenos, puestas }, negadas, textos);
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
  const puestas = m.puestas.filter((p) => p.alergeno !== alergeno);
  return negar({ ...m, alergenos: [...new Set(alergenos)], puestas }, [alergeno], textos);
}

// ── Lo ya publicado (AC-47.9) ─────────────────────────────────────────────────────────────────────────

type Publicado = Pick<Platillo, 'nombre' | 'descripcion' | 'que_lleva' | 'alergenos' | 'etiquetas' | 'no_lo_lleva'>;

const textosDe = (p: Publicado): Textos => [p.nombre, p.descripcion];
const marcasDe = (p: Publicado): Marcas => ({
  alergenos: p.alergenos,
  puestas: [],
  noLoLleva: p.no_lo_lleva ?? [],
  queLleva: p.que_lleva ?? '',
});

/** Una pregunta por alérgeno y platillo. */
export interface Pregunta {
  alergeno: string;
  /** Las palabras que lo nombran: sin contestar o, si ya está marcado y lo que pasa es que se contradice, todas. */
  palabras: string[];
  marcado: boolean;
  /** Las etiquetas que dicen lo contrario: hay que escoger. */
  choque: Contradiccion | null;
  /** Lo que se le enseñó al dueño: si al contestar ya no es esto, su respuesta no vale. */
  huella: string;
}

const pregunta = (alergeno: string, escritas: AlergenoEscrito['palabras'], choque: Contradiccion | null, marcado = false): Pregunta => ({
  alergeno,
  palabras: sinRepetir(escritas),
  marcado,
  choque,
  huella: JSON.stringify([alergeno, marcado, escritas.map((x) => claveDelTrozo(x.trozo)).sort(), choque?.etiquetas ?? []]),
});

export function preguntasDe(p: Publicado): Pregunta[] {
  // Un servidor que no manda las respuestas tampoco las guarda (la versión anterior, tras una marcha atrás).
  if (!p.no_lo_lleva) return [];
  const seContradice = contradicciones(p.alergenos, p.etiquetas);
  const nombra = seContradice.length > 0 ? alergenosDelTexto(loEscrito(textosDe(p), marcasDe(p))).nombra : [];
  return [
    ...faltaResolver(marcasDe(p), textosDe(p)).map(({ alergeno, palabras }) =>
      pregunta(alergeno, palabras, contradicciones([alergeno], p.etiquetas)[0] ?? null),
    ),
    ...seContradice.map((x) => pregunta(x.alergeno, nombra.find((y) => y.alergeno === x.alergeno)?.palabras ?? [], x, true)),
  ];
}

/** «Sí lo lleva» ya quedó: está marcado y ninguna etiqueta dice lo contrario. */
export const constaQueSi = (p: Publicado, alergeno: string): boolean =>
  loTieneMarcado(p, alergeno) && contradicciones([alergeno], p.etiquetas).length === 0;

/**
 * Con las de los «sí lo lleva» que no quedaron (`sies`), aunque el platillo de hoy ya no las haga: otra respuesta quitó la marca o la
 * palabra (T-4.125). Sin eso, el último «Lleva huevo» se perdería sin que nadie lo dijera.
 */
export function preguntasConSies(p: Publicado, sies: string[], deHoy = preguntasDe(p)): Pregunta[] {
  const faltan = sies.filter((alergeno) => !constaQueSi(p, alergeno) && deHoy.every((x) => x.alergeno !== alergeno));
  if (faltan.length === 0) return deHoy;
  const { nombra } = alergenosDelTexto(loEscrito(textosDe(p), marcasDe(p)));
  return [
    ...deHoy,
    ...faltan.map((alergeno) =>
      pregunta(
        alergeno,
        nombra.find((x) => x.alergeno === alergeno)?.palabras ?? [],
        contradicciones([alergeno], p.etiquetas)[0] ?? null,
        loTieneMarcado(p, alergeno),
      ),
    ),
  ];
}

/** Lo que cambia en el platillo con la respuesta del dueño, y nada más. */
export function cambiosPorRespuesta(p: Publicado, x: Pregunta, lleva: boolean): CambiosPlatillo {
  const textos = textosDe(p);
  const antes = marcasDe(p);
  const m = !lleva
    ? quedaLaEtiqueta(antes, x.alergeno, textos)
    : x.marcado
      ? antes
      : { ...antes, alergenos: [...p.alergenos, x.alergeno] };
  const respuestas = respuestasPorGuardar({ ...m, noLoLleva: vigentes(m, textos) });
  const etiquetas = lleva && x.choque ? quedaElAlergeno(p.etiquetas, x.choque) : p.etiquetas;
  return {
    ...(m.queLleva === antes.queLleva ? {} : { que_lleva: m.queLleva || null }),
    ...(iguales(m.alergenos, p.alergenos) ? {} : { alergenos: m.alergenos }),
    ...(iguales(etiquetas, p.etiquetas) ? {} : { etiquetas }),
    ...(mismasRespuestas(respuestas, p.no_lo_lleva ?? []) ? {} : { no_lo_lleva: respuestas }),
  };
}

const loNombra = (p: Publicado, alergeno: string): boolean =>
  alergenosDelTexto(loEscrito(textosDe(p), marcasDe(p))).nombra.some((x) => x.alergeno === alergeno);
export const loTieneMarcado = (p: Publicado, alergeno: string): boolean => p.alergenos.flatMap(opcionesDe).includes(alergeno);

/**
 * «Marcar» sobre un platillo que ya no es el que se enseñó: si su texto todavía nombra ese alérgeno, vale. Es lo que se pidió y el lado
 * seguro. También si lo cambió otra respuesta de esta misma pantalla (`fueDeAqui`), que pudo quitar la palabra. No, si además hay una
 * etiqueta que dice lo contrario y no se enseñó: antes hay que escoger (AC-47.11).
 */
export function sobreElDeHoy(p: Publicado, x: Pregunta, fueDeAqui = false): Pregunta | undefined {
  const sinEnsenar = contradicciones([x.alergeno], p.etiquetas).flatMap((y) => y.etiquetas).filter((e) => !x.choque?.etiquetas.includes(e));
  return (fueDeAqui || loNombra(p, x.alergeno)) && sinEnsenar.length === 0 ? { ...x, marcado: loTieneMarcado(p, x.alergeno) } : undefined;
}

/** Lo que un platillo dice de un alérgeno: sus marcas, se llamen como se llamen, sus «No lo lleva» y las palabras que lo nombran. */
const loQueDiceDe = (p: Publicado, alergeno: string): string =>
  JSON.stringify([
    p.alergenos.filter((x) => opcionesDe(x).includes(alergeno)),
    (p.no_lo_lleva ?? []).filter((x) => x.alergeno === alergeno).map(llave).sort(),
    queLoNombran(loEscrito(textosDe(p), marcasDe(p)), alergeno),
  ]);

/** Si la hoja contestó por ese alérgeno: entre cómo se abrió y cómo se guardó cambió algo suyo. */
export const contestoPor = (alergeno: string, abierto: Publicado, completo: Publicado): boolean =>
  loQueDiceDe(abierto, alergeno) !== loQueDiceDe(completo, alergeno);

/** Ya está contestado que no, como se pidió: por una respuesta que se perdió, o desde otra pantalla. */
export const yaDiceQueNo = (p: Publicado, x: Pregunta): boolean =>
  (x.marcado || loNombra(p, x.alergeno)) && !loTieneMarcado(p, x.alergeno) && !preguntasDe(p).some((y) => y.alergeno === x.alergeno);

// ── Guardar lo que se editó, sobre lo que haya hoy ───────────────────────────────────────────────────

/** Un platillo como queda en el editor al guardar. */
export type Completo = Pick<Platillo, 'nombre' | 'alergenos' | 'etiquetas'> & {
  descripcion: string | null;
  que_lleva: string | null;
  precio: number;
  categoria_id: string | null;
  no_lo_lleva: Respuesta[];
};

/** Los campos que se guardan enteros. */
export const CAMPOS = ['nombre', 'descripcion', 'que_lleva', 'precio', 'categoria_id'] as const;
export type CampoEntero = (typeof CAMPOS)[number];

/** Si el servidor guardaría lo mismo en ese campo. Vacío, nulo y ausente son «no lo dijo». */
export function quedaIgual(campo: CampoEntero, uno: Platillo[CampoEntero], otro: Platillo[CampoEntero]): boolean {
  const guardado = (x: Platillo[CampoEntero]) => {
    if (campo === 'precio') return Number(x);
    const texto = String(x ?? '');
    return campo === 'nombre' ? nombreGuardado(texto) : textoGuardado(texto);
  };
  return guardado(uno) === guardado(otro);
}

/** Sólo viajan los campos que cambiaron: un PATCH nunca pisa lo que otro editó mientras tanto. */
export function loQueCambio(completo: Completo, abierto: Platillo): CambiosPlatillo {
  const { alergenos, etiquetas, no_lo_lleva } = completo;
  return {
    ...Object.fromEntries(CAMPOS.filter((x) => !quedaIgual(x, completo[x], abierto[x])).map((x) => [x, completo[x]])),
    ...(!iguales(alergenos, abierto.alergenos) ? { alergenos } : {}),
    ...(!iguales(etiquetas, abierto.etiquetas) ? { etiquetas } : {}),
    // Un servidor que no las manda tampoco las acepta (la versión anterior, tras una marcha atrás).
    ...(abierto.no_lo_lleva && !mismasRespuestas(no_lo_lleva, abierto.no_lo_lleva) ? { no_lo_lleva } : {}),
  };
}

/** Lo que depende de lo que otra pantalla haya escrito. El precio, la categoría y el agotado no: no esperan a nada. */
export const seMezcla = (cambios: CambiosPlatillo): boolean =>
  [cambios.nombre, cambios.descripcion, cambios.que_lleva, cambios.alergenos, cambios.etiquetas, cambios.no_lo_lleva].some(
    (x) => x !== undefined,
  );

export const LISTAS = ['alergenos', 'etiquetas', 'no_lo_lleva'] as const;
type EnListas = Pick<CambiosPlatillo, (typeof LISTAS)[number]>;

export type Lista = (typeof LISTAS)[number];

/** Cosas de una lista (`alergenos huevo`) o el nombre de un campo entero. */
export type Cosas = ReadonlySet<string>;

/** Las cosas de una lista, como van en `Cosas`. Una respuesta es su alérgeno y su trozo. */
export const cosasDeLista = (p: EnListas, lista: Lista): string[] =>
  (lista === 'no_lo_lleva' ? (p.no_lo_lleva ?? []).map(llave) : (p[lista] ?? [])).map((x) => `${lista} ${x}`);

/** Lo que está en las listas de `uno` y no en las de `otro`. */
export function loQueTieneDeMas(uno: EnListas, otro: EnListas): string[] {
  return LISTAS.flatMap((lista) => {
    const tiene = cosasDeLista(otro, lista);
    return cosasDeLista(uno, lista).filter((x) => !tiene.includes(x));
  });
}

/** `hoy` con lo que esta pantalla puso y sin lo que quitó. Lo que no es suyo se queda como esté hoy. */
function conMisCambios(hoy: string[], abierto: string[], completo: string[], mio: Cosas): string[] {
  const esMio = (x: string) => mio.has(x) || completo.includes(x) !== abierto.includes(x);
  return [...hoy.filter((x) => completo.includes(x) || !esMio(x)), ...completo.filter((x) => !hoy.includes(x) && esMio(x))];
}

/** Lo que escribe el dueño con sus palabras. */
export const ESCRITOS = ['nombre', 'descripcion', 'que_lleva'] as const;

const igualQueAlAbrir = (hoy: Publicado, abierto: Publicado): boolean =>
  ESCRITOS.every((campo) => quedaIgual(campo, hoy[campo], abierto[campo])) &&
  iguales(hoy.alergenos, abierto.alergenos) &&
  iguales(hoy.etiquetas, abierto.etiquetas) &&
  mismasRespuestas(hoy.no_lo_lleva ?? [], abierto.no_lo_lleva ?? []);

/**
 * Las listas viajan enteras: mandar la de una pantalla abierta desde la mañana borraría el alérgeno que alguien marcó
 * después desde otra. Se manda la de hoy con los cambios de ésta.
 *
 * `null` si al juntarlas quedaría publicado algo que esta pantalla no enseñó: un alérgeno que el texto nombra sin marca ni
 * respuesta (un «No lo lleva» vale por el texto que se vio), o que se contradice con una etiqueta. También si las dos pantallas
 * cambiaron el mismo texto: el cacahuate que la otra añadió se perdería sin que nadie lo viera.
 *
 * `mio`: lo que es de esta pantalla aunque no se vea al comparar con `abierto`. Lo decide `loQueSeManda.ts`.
 */
export function sobreLoDeHoy(
  cambios: CambiosPlatillo,
  abierto: Publicado,
  deHoy: Publicado,
  mio: Cosas = new Set(),
): CambiosPlatillo | null {
  const hoy = conLoVisto(deHoy, abierto);
  if (igualQueAlAbrir(hoy, abierto)) return cambios;
  const sePisa = (campo: (typeof ESCRITOS)[number]) =>
    cambios[campo] !== undefined &&
    !mio.has(campo) &&
    !quedaIgual(campo, hoy[campo], abierto[campo]) &&
    !quedaIgual(campo, hoy[campo], cambios[campo]);
  if (ESCRITOS.some(sePisa)) return null;
  const juntas = (lista: Lista) =>
    conMisCambios(cosasDeLista(hoy, lista), cosasDeLista(abierto, lista), cosasDeLista(cambios, lista), mio).map((x) =>
      x.slice(lista.length + 1),
    );
  const alergenos = cambios.alergenos ? juntas('alergenos') : hoy.alergenos;
  const respuestas = new Map([...porLlave(hoy.no_lo_lleva ?? []), ...porLlave(cambios.no_lo_lleva ?? [])]);
  const juntos: CambiosPlatillo = {
    ...cambios,
    ...(cambios.alergenos ? { alergenos } : {}),
    ...(cambios.etiquetas ? { etiquetas: juntas('etiquetas') } : {}),
    // Sin las de lo que quedó marcado: aquí se contestó «No lo lleva» y otra persona lo marcó.
    ...(cambios.no_lo_lleva
      ? { no_lo_lleva: respuestasPorGuardar({ alergenos, noLoLleva: juntas('no_lo_lleva').map((k) => respuestas.get(k)!) }) }
      : {}),
  };
  const queda = { ...hoy, ...juntos };
  const marcas = { alergenos, noLoLleva: queda.no_lo_lleva ?? [], queLleva: queda.que_lleva ?? '' };
  const sinVer =
    faltaResolver(marcas, [queda.nombre, queda.descripcion]).length > 0 ||
    contradicciones(alergenos, queda.etiquetas ?? []).length > 0;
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

/**
 * `Está marcado Huevo, pero tiene la etiqueta «Vegano».`; si lo acaba de marcar el panel, por qué lo marcó. Si es del dueño y el
 * texto lo nombra, con qué palabras: quedarse con la etiqueta contesta por ellas.
 */
export function porQueChoca(x: Contradiccion, puesta?: Puesta, palabras: string[] = []): string {
  const marcado = `Está marcado ${nombreDeClave(x.alergeno)}${palabras.length > 0 ? ` y dice ${entreComillas(palabras)}` : ''}`;
  return `${puesta ? porQue(puesta) : marcado}, pero ${tieneLaEtiqueta(x)}.`;
}

/** Lo que se le enseña al dueño de lo ya publicado: `Dice "queso" y "crema" y no tiene marcado Lácteos.` */
export function loQuePasa(x: Pregunta, escogiendo: boolean): string {
  if (x.marcado && x.choque) return porQueChoca(x.choque, undefined, x.palabras);
  if (x.palabras.length === 0) {
    const falta = `o tiene marcado ${nombreDeClave(x.alergeno)}`;
    return x.choque ? `T${tieneLaEtiqueta(x.choque).slice(1)} y n${falta}.` : `N${falta}.`;
  }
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
