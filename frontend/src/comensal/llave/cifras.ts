/** Las seis cifras de una llave (AC-42.4): lo que se enseña como «482 913» y se teclea como se quiera. */
export const CIFRAS_DE_LA_LLAVE = 6;

/** Sólo dígitos, como mucho seis: un pegado con espacios o guiones («482 913», «482-913») queda en «482913». */
export function soloCifras(texto: string): string {
  return texto.replace(/\D/g, '').slice(0, CIFRAS_DE_LA_LLAVE);
}

/** «482 913»: tres y tres, para leerlas de una pantalla a otra. */
export function agrupar(cifras: string): string {
  return cifras.length > 3 ? `${cifras.slice(0, 3)} ${cifras.slice(3)}` : cifras;
}
