#!/usr/bin/env node
/**
 * La carpeta con el código de Carta que se prueba (`CARTA_PRODUCTO`; por omisión, la de este repositorio) y, corrido como
 * guion, la comprobación de qué es, antes de probar nada (T-4.139). Falla si el build no es de ese código, o si la matriz
 * pidió `rama` (`RAMA`) y esto no es ella: un campo que nadie lee no puede pasar por resultado.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PRODUCTO = resolve(process.env.CARTA_PRODUCTO ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..'));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const git = (...args) => execFileSync('git', ['-C', PRODUCTO, ...args], { encoding: 'utf8' }).trim();
  const [sha, rama, asunto] = [git('rev-parse', 'HEAD'), git('rev-parse', '--abbrev-ref', 'HEAD'), git('log', '-1', '--format=%s')];
  console.log(`Producto: ${sha} ${asunto}`);
  const fallar = (por) => {
    console.error(por);
    process.exit(1);
  };
  const pedida = process.env.RAMA;
  if (pedida && pedida !== sha && pedida !== rama) fallar(`La matriz pidió la rama «${pedida}» y esto es ${sha}.`);
  const marca = join(PRODUCTO, 'frontend', 'dist', 'sha-construido.txt');
  const construido = existsSync(marca) ? readFileSync(marca, 'utf8').trim() : null;
  if (construido !== sha) fallar(`El build es de ${construido ?? 'no se sabe qué'} y el código, de ${sha}.`);
  console.log('El build es de ese mismo commit.');
}
