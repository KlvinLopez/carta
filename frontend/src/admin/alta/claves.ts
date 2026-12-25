import { TOPES } from './tipos';

/** Clave corta de un alérgeno o etiqueta: minúsculas, sin acentos, guiones bajos (≤ 40). */
export function normalizarClave(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, TOPES.claveLargo);
}
