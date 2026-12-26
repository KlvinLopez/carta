/**
 * El producto que se prueba y su servidor (T-4.100). `CARTA_PRODUCTO` es la carpeta con el código de Carta: por omisión,
 * la de este repositorio; el workflow la cambia para probar otra rama con el mismo guion. De ahí salen también las
 * herramientas de `frontend/scripts/comun.mjs`, que saben cómo se entra a una mesa en **esa** versión.
 */
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { abrirFrente } from './frente.mjs';

const AQUI = dirname(fileURLToPath(import.meta.url));
export const PRODUCTO = resolve(process.env.CARTA_PRODUCTO ?? join(AQUI, '..', '..'));
export const SALIDA = resolve(process.env.CARTA_SALIDA ?? join(PRODUCTO, 'pruebas', 'telefonos', 'salida'));
mkdirSync(SALIDA, { recursive: true });

if (!existsSync(join(PRODUCTO, 'frontend', 'scripts', 'comun.mjs'))) throw new Error(`En ${PRODUCTO} no hay una copia de Carta.`);
export const comun = await import(pathToFileURL(join(PRODUCTO, 'frontend', 'scripts', 'comun.mjs')));
export const { decir, limpio, esperar, esperarA, secreto } = comun;

/** Un servidor con base nueva y la semilla, detrás del frente HTTPS con los dos nombres. */
export async function levantar({ entorno = {}, dist } = {}) {
  const frente = await abrirFrente();
  const servidor = await comun.prepararServidor({
    ...(dist ? { dist } : {}),
    entorno: {
      DOMINIO: frente.dominio,
      DOMINIO_PANEL: frente.dominioPanel,
      // `servidor_de_guiones.py` vigila a su padre por `/proc`, que en macOS no existe: ahí se apagaría al nacer.
      ...(process.platform === 'linux' ? {} : { CARTA_GUION_PADRE: '' }),
      ...entorno,
    },
  });
  frente.estado.destino = servidor.puerto;
  return {
    frente,
    servidor,
    apagar: async () => {
      frente.cerrar();
      await servidor.detener();
    },
  };
}
