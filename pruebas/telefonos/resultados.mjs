#!/usr/bin/env node
/**
 * Lo que comprobó un guion, leído de su `.json` (T-4.100). A mano, dice si un control sirvió:
 * `node pruebas/telefonos/resultados.mjs <carpeta de la salida> '<lo que tenía que caer>'`. Un guion puede salir en rojo por
 * muchas razones (la red, un toque perdido); el control sólo cuenta si cayó la comprobación de lo que se rompió.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Lo que dejó un guion: el único `.json` con `resultados` de su carpeta. */
export function resultadosDe(dir) {
  if (!existsSync(dir)) return null;
  for (const archivo of readdirSync(dir).filter((a) => a.endsWith('.json'))) {
    const datos = JSON.parse(readFileSync(join(dir, archivo), 'utf8'));
    if (Array.isArray(datos.resultados)) return datos;
  }
  return null;
}

/** La nota guarda cada ronda, no una comprobación con nombre: se cuenta cuántas llegaron. */
export function comprobaciones(datos) {
  if (!datos) return [];
  if (!datos.resultados.some((r) => 'cierra' in r)) return [...datos.resultados, ...(datos.sinProbar ?? []).map((nombre) => ({ nombre, bien: null, detalle: 'no hubo con qué oírlo' }))];
  return [
    ['cerrando antes el teclado (control), la nota llega', (r) => r.cierra],
    ['sin cerrar el teclado, la nota llega', (r) => !r.cierra],
  ].map(([nombre, cuales]) => {
    const suyas = datos.resultados.filter(cuales);
    const llegan = suyas.filter((r) => r.llego).length;
    return { nombre, bien: suyas.length > 0 && llegan === suyas.length, detalle: `${llegan} de ${suyas.length}` };
  });
}

/** Las comprobaciones en rojo que hablan de lo que se rompió. */
export const cayoLoRoto = (lista, cae) => lista.filter((c) => c.bien === false && c.nombre.includes(cae));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [carpeta, cae] = process.argv.slice(2);
  if (!cae) throw new Error('Falta decir qué tenía que caer.');
  const cayeron = cayoLoRoto(comprobaciones(resultadosDe(carpeta)), cae);
  if (!cayeron.length) {
    console.log(`El guion salió en rojo, pero no por lo que se rompió: «${cae}» no cayó. El control no cuenta.`);
    process.exit(1);
  }
  console.log(`Con Carta rota cae lo que debe: ${cayeron.map((c) => `${c.nombre} (${String(c.detalle || 'no').replaceAll('\n', ' ').slice(0, 120)})`).join('; ')}`);
}
