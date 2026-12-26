/**
 * Carta rota a propósito (T-4.100): una copia del build en la que se cambia un texto del JavaScript, para comprobar que un
 * guion se pone en rojo cuando lo que vigila deja de funcionar. Si el texto ya no está en el build, falla: un control que
 * no rompe nada no es un control.
 */
import { cpSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { PRODUCTO, SALIDA } from './entorno.mjs';

/** `cambios`: rutas a las que se les añade «-rota», o pares `[de, a]`; `de` puede ser una expresión con `g`. */
export function distRoto(cambios) {
  const copia = join(SALIDA, 'dist-roto');
  cpSync(process.env.CARTA_DIST ?? join(PRODUCTO, 'frontend', 'dist'), copia, { recursive: true });
  const pares = cambios.map((c) => (Array.isArray(c) ? c : [c, `${c}-rota`]));
  const vistos = new Set();
  const carpetas = ['assets', 'panel-assets', '.'].map((c) => join(copia, c));
  for (const carpeta of carpetas)
    for (const nombre of readdirSync(carpeta).filter((n) => n.endsWith('.js'))) {
      const archivo = join(carpeta, nombre);
      let texto = readFileSync(archivo, 'utf8');
      for (const [de, a] of pares)
        if (typeof de === 'string' ? texto.includes(de) : texto.search(de) !== -1) {
          vistos.add(de);
          texto = texto.replaceAll(de, a);
        }
      writeFileSync(archivo, texto);
    }
  for (const [de] of pares) if (!vistos.has(de)) throw new Error(`El build ya no trae «${de}»: el control no rompe nada.`);
  return copia;
}
