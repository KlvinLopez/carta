/**
 * El teléfono del restaurante (T-4.110, AC-48.11): cómo lo guarda el servidor y cuándo se puede marcar. La misma regla
 * que `app/schemas/restaurante.py`; las atan los casos de `tests/fixtures/telefonos.json`.
 */

const INVISIBLE = /\p{Cf}/gu;
/** Los invisibles que el servidor conserva (ZWNJ, ZWJ y las etiquetas de bandera). */
const SE_CONSERVA = /[\u200c\u200d\u{e0020}-\u{e007f}]/u;
const ORILLAS = /^[\s\u200c\u200d]+|[\s\u200c\u200d]+$/g;

/** Como deja el servidor un texto (`app/schemas/comun.py`): sin formato invisible ni espacios en las orillas. */
export const sinInvisibles = (texto: string): string =>
  texto.replace(INVISIBLE, (c) => (SE_CONSERVA.test(c) ? c : '')).replace(ORILLAS, '');

/** Cifras, con un «+» al principio y los separadores de siempre. Sin letras ni extensión, que `tel:` no sabe marcar. */
const COMO_SE_ESCRIBE = /^\(?\+?[0-9 \u00a0\u2009\u202f().\-\u2010\u2011\u2013]+$/;
const CIFRAS_MINIMAS = 7; // [supuesto] menos no es un número al que se llame
const CIFRAS_MAXIMAS = 15; // UIT-T E.164

/** Lo que va en `tel:`: las cifras y, si se escribió, el «+». `null` si ese texto no se puede marcar. */
export function numeroParaMarcar(texto: string): string | null {
  const escrito = sinInvisibles(texto);
  if (!COMO_SE_ESCRIBE.test(escrito)) return null;
  const cifras = escrito.replace(/[^0-9]/g, '');
  if (cifras.length < CIFRAS_MINIMAS || cifras.length > CIFRAS_MAXIMAS) return null;
  return (/^\(?\+/.test(escrito) ? '+' : '') + cifras;
}
