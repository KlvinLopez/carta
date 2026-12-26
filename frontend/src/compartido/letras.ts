/** Largo en puntos de código (como `max_length` de Pydantic), no en unidades UTF-16 como `maxLength` del DOM. */
export const largoEnPuntos = (texto: string): number => [...texto].length;

/** Cuántas letras pasan de `tope`, contando como el servidor: sin las orillas y por puntos de código. 0 si cabe. */
export const letrasQueSobran = (texto: string, tope: number): number => Math.max(0, largoEnPuntos(texto.trim()) - tope);

export const fraseDeSobran = (tope: number, sobran: number): string => `Máximo ${tope} letras: ${sobran === 1 ? 'sobra 1' : `sobran ${sobran}`}.`;
