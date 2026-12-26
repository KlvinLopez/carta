#!/usr/bin/env node
/**
 * Lo último antes de publicar una corrida (T-4.100): quita de sus archivos de texto lo que tiene forma de llave. El registro
 * de Appium copia cada dirección que se abre, con el código de la mesa y el secreto del QR del mesero. Son de la semilla y
 * mueren con la máquina, pero en un repositorio público no se publica ninguna.
 *
 * Uso: `node pruebas/telefonos/limpiar.mjs <carpeta>`. Dice cuántas quitó, nunca cuáles.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DE_TEXTO = /\.(txt|log|json|xml|html)$/;
const LLAVES = [
  [/(\/m\/llave#)[\w-]{16,}/g, '$1<secreto>'],
  [/(\/m\/)[\w-]{16,}/g, '$1<código>'],
  [/(\/staff\/[\w-]+\/?#)[\w-]{16,}/g, '$1<secreto>'],
  [/APA91b[\w-]+/g, '<destino>'],
  [/((?:fcm\.googleapis\.com|web\.push\.apple\.com)\/)[\w/:.-]{20,}/g, '$1<destino>'],
  [/eyJ[\w-]{10,}\.[\w-]{10,}(?:\.[\w-]+)?/g, '<token>'],
  [/(oobCode=)[\w-]+/g, '$1<código>'],
];
let quitadas = 0;
for (const archivo of readdirSync(process.argv[2], { recursive: true, withFileTypes: true })) {
  if (!archivo.isFile() || !DE_TEXTO.test(archivo.name)) continue;
  const ruta = join(archivo.parentPath, archivo.name);
  const antes = readFileSync(ruta, 'utf8');
  const despues = LLAVES.reduce((t, [forma, pon]) => t.replace(forma, (...x) => ((quitadas += 1), pon.replace('$1', typeof x[1] === 'string' ? x[1] : ''))), antes);
  if (despues !== antes) writeFileSync(ruta, despues);
}
console.log(`Se quitaron ${quitadas} valores con forma de llave de lo que se publica.`);
