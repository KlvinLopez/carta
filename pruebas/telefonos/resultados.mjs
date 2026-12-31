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

/** La nota guarda cada ronda y cada vaivén, no una comprobación con nombre: se cuenta cuántas llegaron. */
export function comprobaciones(datos) {
  if (!datos) return [];
  if (!datos.vaivenes?.length && !datos.resultados.some((r) => 'cierra' in r)) return [...datos.resultados, ...(datos.sinProbar ?? []).map((c) => ({ ...c, bien: null }))];
  const notas = [
    ['cerrando antes el teclado (control), la nota llega', (r) => r.cierra],
    ['sin cerrar el teclado, la nota llega', (r) => !r.cierra],
  ].map(([nombre, cuales]) => [nombre, datos.resultados.filter(cuales)]);
  // Sólo cuando hizo falta otro: un toque que la persona habría perdido no se queda detrás de un verde.
  const toque = datos.toques?.length > 1 ? [{ nombre: 'al unirse con el QR, cuenta el primer toque', bien: false, detalle: `${datos.toques.length} toques` }] : [];
  const pedidos = datos.alPedirOtraVez?.length ?? 0;
  const sinEfecto = datos.sinEfecto?.length ?? datos.alPedirOtraVez?.filter((t) => t.length > 1).length ?? 0;
  // Con pocos sólo se dice si falló; en la corrida larga, que es para contarlos, siempre.
  if (sinEfecto || pedidos > 20) toque.push({ nombre: 'al tocar «Ver cómo va mi orden», cuenta el primer toque', bien: !sinEfecto, detalle: `${pedidos - sinEfecto} de ${pedidos}` });
  const vaivenes = [
    ['con la red lenta, escrita, borrada y vuelta a escribir antes de confirmar: llega la del campo', (v) => !v.confirmaPrimero],
    ['con la red lenta, corregida después de tocar «Confirmar»: llega la del campo', (v) => v.confirmaPrimero],
  ].map(([nombre, cuales]) => [nombre, (datos.vaivenes ?? []).filter((v) => v.sirve && cuales(v))]);
  // T-4.124: al salir la ronda, lo primero de la hoja queda a la vista.
  const conHoja = datos.resultados.filter((r) => r.hoja);
  const fuera = conHoja.filter((r) => !r.hoja.loNuevoALaVista).length;
  if (conHoja.length) toque.push({ nombre: 'al salir la ronda, el aviso y «Ver cómo va mi orden» quedan a la vista', bien: !fuera, detalle: `${conHoja.length - fuera} de ${conHoja.length}` });
  return [...toque, ...[...notas, ...vaivenes]
    .filter(([, suyas]) => suyas.length)
    .map(([nombre, suyas]) => {
      const llegan = suyas.filter((r) => r.llego).length;
      return { nombre, bien: llegan === suyas.length, detalle: `${llegan} de ${suyas.length}` };
    })];
}

/**
 * Una comprobación cuya condición previa no se dio (ningún toque en su tramo, la página no creció, no apareció nada que
 * tocar) no dice nada de Carta: ni bien ni mal. El guion sale en rojo igual, porque no comprobó lo suyo, pero un control así
 * no cuenta: nada cayó.
 */
export const medida = (nombre, hayDato, bien, detalle = '') => (hayDato ? { nombre, bien: Boolean(bien), detalle } : { nombre, bien: null, sinDato: true, detalle });
export const signo = (c) => (c.sinDato ? '? no se midió,' : c.bien ? '✓' : '✗');

/** Las comprobaciones en rojo que hablan de lo que se rompió. */
export const cayoLoRoto = (lista, cae) => lista.filter((c) => c.bien === false && c.nombre.includes(cae));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [carpeta, cae] = process.argv.slice(2);
  if (!cae) throw new Error('Falta decir qué tenía que caer.');
  const cayeron = cayoLoRoto(comprobaciones(resultadosDe(carpeta)), cae);
  if (!cayeron.length) {
    const sinMedir = comprobaciones(resultadosDe(carpeta)).find((c) => c.sinDato && c.nombre.includes(cae));
    if (sinMedir) console.log(`No se midió «${sinMedir.nombre}» (${sinMedir.detalle || 'sin detalle'}): sin su condición previa, el control no cuenta.`);
    else console.log(`El guion salió en rojo, pero no por lo que se rompió: «${cae}» no cayó. El control no cuenta.`);
    process.exit(1);
  }
  console.log(`Con Carta rota cae lo que debe: ${cayeron.map((c) => `${c.nombre} (${String(c.detalle || 'no').replaceAll('\n', ' ').slice(0, 120)})`).join('; ')}`);
}
