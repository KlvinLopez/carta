/**
 * Carta rota a propósito (T-4.100): una copia del build en la que se cambia un texto del JavaScript, para comprobar que un
 * guion se pone en rojo cuando lo que vigila deja de funcionar. Si el texto ya no está en el build, falla: un control que
 * no rompe nada no es un control.
 */
import { cpSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { PRODUCTO, SALIDA } from './entorno.mjs';

/**
 * `cambios`: rutas a las que se les añade «-rota», o pares `[de, a]`; `de` puede ser una expresión con `g`. Con un tercer
 * valor, `[de, a, veces]`, además tiene que estar justo esas veces: una expresión puede atrapar código que no se quería romper.
 */
export function distRoto(cambios) {
  const copia = join(SALIDA, 'dist-roto');
  cpSync(process.env.CARTA_DIST ?? join(PRODUCTO, 'frontend', 'dist'), copia, { recursive: true });
  const pares = cambios.map((c) => (Array.isArray(c) ? c : [c, `${c}-rota`]));
  const vistos = new Map();
  const carpetas = ['assets', 'panel-assets', '.'].map((c) => join(copia, c));
  for (const carpeta of carpetas)
    for (const nombre of readdirSync(carpeta).filter((n) => n.endsWith('.js'))) {
      const archivo = join(carpeta, nombre);
      let texto = readFileSync(archivo, 'utf8');
      for (const [de, a] of pares)
        if (typeof de === 'string' ? texto.includes(de) : texto.search(de) !== -1) {
          vistos.set(de, (vistos.get(de) ?? 0) + (typeof de === 'string' ? texto.split(de).length - 1 : texto.match(de).length));
          texto = texto.replaceAll(de, a);
        }
      writeFileSync(archivo, texto);
    }
  for (const [de, , veces] of pares) {
    if (!vistos.has(de)) throw new Error(`El build ya no trae «${de}»: el control no rompe nada.`);
    if (veces && vistos.get(de) !== veces) throw new Error(`El build trae «${de}» ${vistos.get(de)} veces y no ${veces}: el control rompería otra cosa.`);
  }
  return copia;
}
