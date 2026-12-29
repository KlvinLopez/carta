import { nombreGuardado, textoGuardado } from '../menu/comoLoGuarda';

/** `$1,250` o `$12.50`, como lo escribe el servidor. */
const precioPublicado = (precio: number): string =>
  '$' + precio.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(precio) ? 0 : 2, maximumFractionDigits: 2 });

/**
 * La descripción con la que se publica un platillo de la revisión: al confirmar, las variantes van en ella, con su precio
 * (`descripcion_con_variantes` en `app/services/importaciones.py`; los mismos casos en `variantesDePrueba.json`). El servidor la
 * corta a 1000 letras; aquí va entera, porque lo que no cabe también lo dice la carta. Un precio sin escribir va como 0: el que
 * sea no cambia lo que se lee.
 */
export function descripcionPublicada(descripcion: string, variantes: { nombre: string; precio: number | null }[]): string {
  const linea = variantes.map((v) => `${nombreGuardado(v.nombre)} ${precioPublicado(v.precio ?? 0)}`).join(' · ');
  return [textoGuardado(descripcion), linea].filter(Boolean).join('\n');
}
