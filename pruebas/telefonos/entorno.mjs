/**
 * El producto que se prueba y su servidor (T-4.100). `CARTA_PRODUCTO` es la carpeta con el código de Carta: por omisión,
 * la de este repositorio; el workflow la cambia para probar otra rama con el mismo guion. De ahí salen también las
 * herramientas de `frontend/scripts/`, que saben cómo se entra a una mesa en **esa** versión.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { abrirFrente, HOST_PANEL } from './frente.mjs';

// Una conexión nueva por petición. Node las guarda para la siguiente y uvicorn las cierra a los 5 s sin uso: una petición que
// salía justo entonces se caía con «socket hang up», y con ella el guion.
http.globalAgent = new http.Agent({ keepAlive: false });

const AQUI = dirname(fileURLToPath(import.meta.url));
export const PRODUCTO = resolve(process.env.CARTA_PRODUCTO ?? join(AQUI, '..', '..'));
export const SALIDA = resolve(process.env.CARTA_SALIDA ?? join(AQUI, 'salida'));
mkdirSync(SALIDA, { recursive: true });

const guion = (nombre) => import(pathToFileURL(join(PRODUCTO, 'frontend', 'scripts', nombre)));
if (!existsSync(join(PRODUCTO, 'frontend', 'scripts', 'comun.mjs'))) throw new Error(`En ${PRODUCTO} no hay una copia de Carta.`);
export const comun = await guion('comun.mjs');
export const acceso = await guion('frente.mjs');
export const { notasDeLaCampana } = await guion('campana.mjs');
export const { decir, limpio, esperar, esperarA, secreto } = comun;

/**
 * Un servidor con base nueva y la semilla, detrás del frente HTTPS con los dos nombres.
 *
 * - `duena`: con el proveedor de acceso simulado, para que la dueña entre a su panel **en el teléfono** con un enlace.
 * - `avisos`: con el mensajero de verdad y una llave que nace y muere en esta corrida (`servidor_con_avisos.py`).
 */
export async function levantar({ entorno = {}, dist = process.env.CARTA_DIST, duena = false, avisos = false } = {}) {
  const token = duena ? acceso.tokenDeDuena() : secreto(randomBytes(32).toString('hex'), 'token');
  const frente = await abrirFrente({ google: duena ? acceso.proveedor({ token, uid: 'duena', dominios: [HOST_PANEL] }) : null });
  const suyo = {
    DOMINIO: frente.dominio,
    DOMINIO_PANEL: frente.dominioPanel,
    SECRET_KEY: secreto(randomBytes(32).toString('base64url'), 'llave'),
    ...(duena ? acceso.POLITICA_DE_ACCESO : {}),
    // `servidor_de_guiones.py` vigila a su padre por `/proc`, que en macOS no existe: ahí se apagaría al nacer.
    ...(process.platform === 'linux' ? {} : { CARTA_GUION_PADRE: '' }),
    ...entorno,
  };
  const servidor = await comun.prepararServidor({ ...(dist ? { dist } : {}), token, entorno: suyo });
  const otra = avisos ? await conAvisos(servidor, token, suyo) : null;
  frente.estado.destino = otra?.puerto ?? servidor.puerto;
  const puerto = frente.estado.destino;
  return {
    frente,
    servidor: { ...servidor, puerto },
    /** Lo que hace la dueña desde otra computadora: su API, con su token. */
    duena: async (metodo, ruta, cuerpo) => {
      const r = await comun.pedir(`${servidor.origenPanel}/api/v1/admin${ruta}`, {
        metodo,
        puerto,
        cabeceras: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        cuerpo: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
      });
      return { estado: r.estado, datos: r.datos };
    },
    apagar: async () => {
      // Qué pidió el teléfono, a qué hora y qué se le contestó, sin el código de la mesa ni ningún id.
      const linea = (p) => `${new Date(p.t).toISOString()} ${p.host} ${p.metodo} ${p.ruta.replace(/[0-9a-f-]{36}/g, '<id>').replace(/[\w-]{22,}/g, '<código>')} → ${p.estado ?? 'sin respuesta'}${p.ms === null || p.ms === undefined ? '' : ` en ${p.ms} ms`}`;
      writeFileSync(join(SALIDA, 'peticiones.txt'), `${frente.peticiones.map(linea).join('\n')}\n`);
      frente.cerrar();
      await otra?.detener();
      await servidor.detener();
    },
  };
}

/** Otra API sobre la misma base, con el mensajero de verdad. */
async function conAvisos(servidor, token, suyo) {
  const { reservarPuerto, lanzarEn } = await guion('puerto.mjs');
  const base = new URL(comun.urlDeLaBase());
  base.pathname = `/${servidor.sql('select current_database()')}`;
  const reserva = await reservarPuerto();
  const env = {
    ...comun.entornoDelServidor(base, dirname(servidor.dist), token, reserva.puerto),
    ...suyo,
    AVISOS_LLAVE: secreto(randomBytes(32).toString('base64'), 'llave-de-avisos'),
  };
  const registro = join(SALIDA, 'uvicorn-avisos.log');
  const salida = openSync(registro, 'w');
  const args = ['run', 'uvicorn', 'servidor_con_avisos:app', '--app-dir', AQUI, '--host', '127.0.0.1', '--port', String(reserva.puerto), '--workers', '2', '--timeout-graceful-shutdown', '3'];
  const proceso = await lanzarEn(reserva, () => spawn('uv', args, { cwd: PRODUCTO, env, detached: true, stdio: ['ignore', salida, salida] }));
  closeSync(salida);
  const matar = (senal) => {
    try {
      process.kill(-proceso.pid, senal);
    } catch {
      // ya no hay grupo
    }
  };
  const alSalir = () => matar('SIGKILL');
  process.on('exit', alSalir);
  const listo = await esperarA(async () => proceso.exitCode === null && (await comun.pedir(`http://localhost:${reserva.puerto}/ready`)).estado === 200, { plazo: 90_000, paso: 300 });
  const detener = async () => {
    matar('SIGTERM');
    await esperarA(() => proceso.exitCode !== null || proceso.signalCode !== null, { plazo: 8000 });
    matar('SIGKILL');
    process.off('exit', alSalir);
    writeFileSync(registro, limpio(readFileSync(registro, 'utf8')));
  };
  if (!listo) {
    await detener();
    throw new Error(`La API con avisos no arrancó:\n${readFileSync(registro, 'utf8').trim().split('\n').slice(-20).join('\n')}`);
  }
  return { puerto: reserva.puerto, detener };
}
