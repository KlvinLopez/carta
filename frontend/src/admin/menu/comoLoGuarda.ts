// Cómo guarda el servidor lo que se escribe (`app/schemas/comun.py`). El panel manda y compara con esto: sin ello, un carácter que
// no se ve hace que lo suyo parezca de otra persona. Los mismos casos van en vitest y en pytest (`textosDePrueba.json`).

/** El formato invisible, menos lo que da forma a un emoji o a una bandera (`CF_QUE_SE_CONSERVAN`). */
const INVISIBLE = /(?![\u200c\u200d\u{e0020}-\u{e007f}])\p{Cf}/gu;
/** En las orillas tampoco queda lo que sólo da forma entre dos letras. */
const ORILLAS = /^[\s\u0085\u200c\u200d]+|[\s\u0085\u200c\u200d]+$/gu;

/** La descripción y «¿Qué lleva?». */
export const textoGuardado = (texto: string): string => texto.replace(INVISIBLE, '').replace(ORILLAS, '');

/** Un nombre: además, todo tramo de espacios es uno normal (los de control los rechaza el servidor). */
export const nombreGuardado = (nombre: string): string => textoGuardado(nombre).replace(/\s+/gu, ' ');
