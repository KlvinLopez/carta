/** Un build de este árbol en una carpeta aparte (T-4.42): el `dist/` del repositorio es el de los otros guiones. */
import { spawn } from 'node:child_process';
import { cpSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { RAIZ } from './comun.mjs';
import { PROVEEDOR_FALSO } from './frente.mjs';

/** `ajustar(frontend)` cambia la copia antes de construirla: así se arman los controles. Devuelve la carpeta `dist`. */
export async function construir(carpeta, nombre, { ajustar = () => {}, entorno = {} } = {}) {
  const origen = join(RAIZ, 'frontend');
  const destino = join(carpeta, nombre);
  cpSync(origen, destino, { recursive: true, filter: (de) => !['node_modules', 'dist'].includes(relative(origen, de)) });
  ajustar(destino);
  symlinkSync(join(origen, 'node_modules'), join(destino, 'node_modules'), 'dir');
  const salida = [];
  await new Promise((listo, fallar) => {
    const vite = spawn(process.execPath, [join(destino, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], {
      cwd: destino,
      env: { ...process.env, ...PROVEEDOR_FALSO, VITE_SENTRY_DSN: '', VITE_SW_APAGADO: '', ...entorno },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    vite.stdout.on('data', (trozo) => salida.push(trozo));
    vite.stderr.on('data', (trozo) => salida.push(trozo));
    vite.on('error', fallar);
    vite.on('close', (codigo) => {
      if (codigo === 0) listo();
      else fallar(new Error(`El build «${nombre}» salió con ${codigo}:\n${Buffer.concat(salida).toString('utf8').split('\n').slice(-12).join('\n')}`));
    });
  });
  return join(destino, 'dist');
}

/** Cambia un texto que tiene que estar, una sola vez: si el código cambió, el control lo dice en vez de no probar nada. */
export function sustituir(archivo, antes, despues) {
  const texto = readFileSync(archivo, 'utf8');
  if (texto.split(antes).length !== 2) throw new Error(`${archivo} ya no dice una sola vez «${antes}»: el control no puede armarse.`);
  writeFileSync(archivo, texto.replace(antes, () => despues));
}
