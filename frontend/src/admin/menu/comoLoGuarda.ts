// Cómo guarda el servidor lo que se escribe (`app/schemas/comun.py`). El panel manda y compara con esto: sin ello, un carácter que
// no se ve hace que lo suyo parezca de otra persona. Los mismos casos van en vitest y en pytest (`textosDePrueba.json`).

/** El formato invisible, menos lo que da forma a un emoji o a una bandera (`CF_QUE_SE_CONSERVAN`). */
const INVISIBLE = /(?![\u200c\u200d\u{e0020}-\u{e007f}])\p{Cf}/gu;
/** El espacio de control, como el tabulador que llega pegado de una tabla, y los demás de control; el salto de línea se queda. */
const ESPACIO_DE_CONTROL = /[\t\v\f\r\u001c-\u001f\u0085]/gu;
const DE_CONTROL = /(?!\n)\p{Cc}/gu;
/** En las orillas tampoco queda lo que sólo da forma entre dos letras. */
const ORILLAS = /^[\s\u200c\u200d]+|[\s\u200c\u200d]+$/gu;

/** La descripción y «¿Qué lleva?»: lo mismo que `limpiar_texto(…, saltos=True)`. Al editar, el servidor rechaza los de control. */
export const textoGuardado = (texto: string): string =>
  texto.replace(/\r\n/g, '\n').replace(ESPACIO_DE_CONTROL, ' ').replace(DE_CONTROL, '').replace(INVISIBLE, '').replace(ORILLAS, '');

/** Un nombre: además, todo tramo de espacios es uno normal. */
export const nombreGuardado = (nombre: string): string => textoGuardado(nombre).replace(/\s+/gu, ' ');
