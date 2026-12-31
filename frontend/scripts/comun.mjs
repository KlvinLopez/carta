/**
 * Lo común a los guiones de navegador de Carta (T-4.34). Aquí, y sólo aquí:
 *   - **el navegador**: el motor se elige con la variable `MOTOR` (`chromium`, por omisión, o `webkit`; T-4.51, D14),
 *     y lo que un motor no puede decir se salta con su motivo (`saltar`, `soloChromium`);
 *   - **el servidor**: base nueva, migraciones, semilla, copia del build y uvicorn con dos workers (`prepararServidor`);
 *   - **entrar a una mesa como una persona**: el dueño autoriza el aparato, el personal entra con su PIN y da la
 *     entrada por la API, y el comensal escribe las cifras (`PersonalDeGuion`, `unirseEnPantalla`, `ComensalHttp`);
 *   - **lo secreto**: códigos de mesa, cifras, secretos de llave, cookies y tokens nunca se imprimen (`limpio`);
 *   - **las dos direcciones** (ADR-023): la carta es `origen` (`localhost`) y el panel `origenPanel` (`panel.localhost`).
 *     El navegador resuelve solo `*.localhost`; Node no, así que sus peticiones van a 127.0.0.1 con el `Host` escrito
 *     (`pedir`).
 *
 * El día que cambie cómo se entra a una mesa, se arregla este archivo y no cada guion.
 *
 * **Requisitos del servidor propio** (se comprueban antes de crear nada; sólo Linux o WSL): `playwright` localizable
 * desde Node, `psql`, `frontend/dist` construido y `DATABASE_URL_SYNC` con un PostgreSQL de **esta máquina** (de ahí
 * sale la base nueva de cada corrida: se crea `carta_guion_…` y **nunca** se borra ninguna). Además, `uv`.
 */
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { closeSync, cpSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import http, { createServer, request } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { abrirFrenteLocal } from './frente.mjs';
import { faltaDePasos, lineaDePasos } from './pasos.mjs';
import { lanzarEn, reservarPuerto } from './puerto.mjs';

// Una conexión nueva por petición, también las del frente. Node las guarda para la siguiente y uvicorn cierra a los 5 s la que
// no se usa: la que salía justo entonces se caía con ECONNRESET y ponía el guion en rojo (medido: 56 de 250, y 0 de 250 así).
http.globalAgent = new http.Agent({ keepAlive: false });

const require = createRequire(import.meta.url);
const CARPETA = dirname(fileURLToPath(import.meta.url));
export const RAIZ = resolve(CARPETA, '..', '..');
export const SLUG = 'la-ceiba';
/** La semilla: PIN de desarrollo de todo el personal (`scripts/seed.py`). Sólo existe en bases de desarrollo. */
export const PIN_DESARROLLO = '1234';

// ── Lo que no se imprime ─────────────────────────────────────────────────────────────────────────────────────────

const secretos = new Map();

/** Anota un valor para que `limpio` lo tache de todo lo que se imprima, tal cual y codificado para una URL. */
export function secreto(valor, etiqueta = 'secreto') {
  const texto = String(valor ?? '');
  if (texto.length >= 4) for (const forma of [texto, encodeURIComponent(texto)]) secretos.set(forma, etiqueta);
  return valor;
}

/** Tacha lo anotado con `secreto` y, por si algo no se anotó, todo lo que tiene forma de credencial. */
export function limpio(texto) {
  let t = String(texto);
  for (const [valor, etiqueta] of [...secretos].sort((a, b) => b[0].length - a[0].length)) t = t.split(valor).join(`<${etiqueta}>`);
  return t
    .replace(/(\/m\/llave#)[A-Za-z0-9_%-]+/g, '$1<secreto>')
    .replace(/\/m\/[A-Za-z0-9_-]{16,}/g, '/m/<codigo>')
    .replace(/(carta_[a-z_]+=)[^;\s"']+/g, '$1<cookie>')
    .replace(/(postgres(?:ql)?(?:\+\w+)?:\/\/[^:/\s]+:)[^@\s]+@/g, '$1<clave>@')
    .replace(/(Bearer )[A-Za-z0-9._-]{16,}/g, '$1<token>');
}

export const decir = (...partes) => console.log(limpio(partes.join(' ')));

/** Un error sin atrapar de Playwright o de la red lleva la URL (con el código de la mesa): se tacha antes de salir. */
const morir = (error) => {
  console.error(limpio(`✗ Error sin atrapar: ${error instanceof Error ? error.message : error}`));
  process.exit(1);
};
process.on('uncaughtException', morir);
process.on('unhandledRejection', morir);
// `DEBUG=pw:api` haría que Playwright escribiera las direcciones por su cuenta, sin pasar por `limpio`.
delete process.env.DEBUG;

// ── El navegador ─────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * El motor de todos los guiones, de una lista cerrada: otro valor detiene el guion, **nunca** cae a Chromium en silencio.
 * Los que abren una sesión CDP (red y procesador limitados, instalabilidad) sólo sirven en Chromium.
 */
export const MOTOR = process.env.MOTOR ?? 'chromium';
if (MOTOR !== 'chromium' && MOTOR !== 'webkit') {
  console.error(`✗ MOTOR=${JSON.stringify(MOTOR)} no es un motor: vale \`chromium\` (por omisión) o \`webkit\`.`);
  process.exit(2);
}
export const WEBKIT = MOTOR === 'webkit';
/** Lo que un verde en WebKit **no** dice. Sale una vez en cada guion que abre WebKit. */
export const AVISO_WEBKIT =
  'Motor: WebKit de Playwright, con tamaño de iPhone y HTTPS local. No es iOS ni Safari: el teclado sobre un campo, la barra que se encoge, el sonido y el ícono de inicio sólo los dice un iPhone. La tablet del personal y los contextos que simulan respuestas van sin service worker en todos sus pasos.';
/** En WebKit cada pantalla es un iPhone; la medida que pida el guion manda sobre la del aparato. */
const APARATO_WEBKIT = 'iPhone 13';

const playwright = () => require('playwright');
export const dispositivo = (nombre) => playwright().devices[nombre];

function comoIphone(opciones) {
  const { userAgent, viewport, deviceScaleFactor, isMobile, hasTouch } = dispositivo(APARATO_WEBKIT);
  // `ignoreHTTPSErrors` sólo aquí: el certificado del frente local es desechable.
  return { userAgent, viewport, deviceScaleFactor, isMobile, hasTouch, ignoreHTTPSErrors: true, ...opciones };
}

let avisado = false;

export async function abrirNavegador(opciones) {
  const navegador = await playwright()[MOTOR].launch(opciones);
  if (!WEBKIT) return navegador;
  if (!avisado) decir(AVISO_WEBKIT);
  avisado = true;
  const crear = navegador.newContext.bind(navegador);
  navegador.newContext = (suyas = {}) => crear(comoIphone(suyas));
  return navegador;
}
export const abrirPerfil = (carpeta, opciones = {}) => playwright()[MOTOR].launchPersistentContext(carpeta, WEBKIT ? comoIphone(opciones) : opciones);

// ── Lo que un motor no puede decir ───────────────────────────────────────────────────────────────────────────────

let saltados = 0;

/** Un paso que este motor no puede correr: sale con su motivo y se cuenta. Sin motivo, el guion se pone en rojo. */
export function saltar(paso, motivo) {
  if (!String(motivo ?? '').trim()) throw new Error(`Paso saltado sin motivo: «${paso}».`);
  saltados += 1;
  decir(`⊘ saltado en ${MOTOR} — ${paso}: ${motivo}`);
}

/**
 * La línea con que cierra cada guion, en los dos motores: lo corrido más lo saltado tiene que ser lo que el guion
 * declara. Si no, sale en rojo aunque ninguna comprobación haya fallado (un `return` temprano no comprueba nada).
 * Devuelve `false` en ese caso. `verificar-todo.mjs` la exige de todos.
 */
export function resumirMotor(corridos, esperados) {
  const resumen = { corridos, saltados, esperados, motor: MOTOR };
  decir(lineaDePasos(resumen));
  const falta = faltaDePasos(resumen);
  if (falta) {
    decir(`✗ Pasos: ${falta}.`);
    process.exitCode = 1;
  }
  return !falta;
}

/** Los guiones enteros que sólo sirven en Chromium, y por qué. `verificar-todo.mjs` los salta diciéndolo. */
export const SOLO_CHROMIUM = {
  'verificar-camara':
    'lee la política del documento con `document.featurePolicy`, que WebKit no tiene; mira el 304 por el protocolo de depuración de Chromium (CDP) y usa su cámara de mentira.',
  'verificar-google':
    'usa el mismo frente que `verificar-panel`, con sus opciones de Chromium, y el bloqueo de ventanas del Chromium entero, que Playwright no enciende en WebKit.',
  'verificar-panel':
    'pone dos nombres del mismo sitio con `--host-resolver-rules` y acepta su certificado por la huella, que son opciones de Chromium, y usa su cámara de mentira.',
};

/** Al arrancar uno de esos guiones en otro motor: dice por qué y no corre (código 2, no es éxito). */
export function soloChromium(nombre) {
  if (MOTOR === 'chromium') return;
  console.error(`✗ ${nombre} sólo corre en Chromium: ${SOLO_CHROMIUM[nombre]}`);
  process.exit(2);
}

// ── Esperas ──────────────────────────────────────────────────────────────────────────────────────────────────────

export const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * `abrir` lleva al piso del personal (cargar la app o entrar con el PIN) y se espera a que deje de moverse: la tarjeta de los
 * avisos llega después que las mesas, y recién corridas no atienden un toque durante 600 ms (T-4.71). Sin esto, el primer
 * toque del guion se pierde cuando cae justo ahí.
 */
export async function hastaQueSeAsiente(pagina, abrir) {
  await Promise.all([pagina.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/op/avisos/este'), abrir()]);
  await esperar(700);
}

/** `true` en cuanto la condición se cumple; `false` si vence el plazo. Una condición que lanza (la página navega) reintenta. */
export async function esperarA(condicion, { plazo = 15_000, paso = 100 } = {}) {
  const limite = Date.now() + plazo;
  for (;;) {
    try {
      if (await condicion()) return true;
    } catch {
      // la página puede estar navegando
    }
    if (Date.now() > limite) return false;
    await esperar(paso);
  }
}

// ── La base ──────────────────────────────────────────────────────────────────────────────────────────────────────

const esLocal = (nombre) => nombre === 'localhost' || nombre === '127.0.0.1';

/** Con éstas libpq conecta a otro sitio del que dice la URL: no las hereda ningún hijo. */
const DE_LIBPQ = ['PGHOSTADDR', 'PGHOST', 'PGSERVICE', 'PGSERVICEFILE'];

function entornoHeredado() {
  const env = { ...process.env };
  for (const clave of DE_LIBPQ) delete env[clave];
  return env;
}

/** La URL de `DATABASE_URL_SYNC`, sólo si es de esta máquina. */
export function urlDeLaBase() {
  const texto = process.env.DATABASE_URL_SYNC;
  if (!texto) throw new Error('Falta DATABASE_URL_SYNC (un PostgreSQL de esta máquina; en la nube lo deja el hook de sesión).');
  let url;
  try {
    url = new URL(texto);
  } catch {
    throw new Error('DATABASE_URL_SYNC no es una URL.');
  }
  // Los guiones siembran, abren mesas y escriben en la base: nunca contra staging ni producción (T-4.1). Una consulta
  // (`?host=…`, `?hostaddr=…`) manda sobre el nombre de la URL, así que no se admite ninguna.
  if (!esLocal(url.hostname)) throw new Error('DATABASE_URL_SYNC no apunta a esta máquina: los guiones sólo corren en local.');
  if (url.search || url.hash) throw new Error('DATABASE_URL_SYNC no admite parámetros tras «?»: podrían apuntar a otra máquina.');
  return url;
}

/** Ninguna orden externa se queda esperando para siempre (una base bloqueada, un `uv` sin red). [supuestos] */
const PLAZO_PSQL_MS = 60_000;
const PLAZO_PASO_MS = 5 * 60_000;

/** Los datos de conexión van por separado y la contraseña por `PGPASSWORD`: nada de eso sale en la lista de procesos. */
export function psqlEn(url, sql) {
  const env = entornoHeredado();
  if (url.password) env.PGPASSWORD = decodeURIComponent(url.password);
  const usuario = url.username ? ['-U', decodeURIComponent(url.username)] : [];
  const args = ['-h', url.hostname, '-p', url.port || '5432', ...usuario, '-d', decodeURIComponent(url.pathname.slice(1)), '-Atq', '-v', 'ON_ERROR_STOP=1', '-c', sql];
  try {
    return execFileSync('psql', args, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: PLAZO_PSQL_MS, killSignal: 'SIGKILL' }).trim();
  } catch {
    // Nada del error de `execFileSync` se imprime (T-4.1).
    throw new Error(`psql falló o pasó de ${PLAZO_PSQL_MS / 1000} s (revisa DATABASE_URL_SYNC y que PostgreSQL esté arriba).`);
  }
}

/** Lo que no debe llegar de fuera ni por el entorno ni por un `.env` de la raíz: fotos, correos, Sentry, la API de Claude… */
const EN_BLANCO = [
  'R2_ENDPOINT', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET_PUBLICO', 'R2_BUCKET_PRIVADO', 'R2_URL_PUBLICA',
  'RESEND_API_KEY', 'ALERTAS_CORREO_DE', 'ALERTAS_CORREO_PARA', 'SENTRY_DSN', 'SENTRY_DSN_PWA', 'VITE_SENTRY_DSN',
  'CLOUDFLARE_ZONE_ID', 'CLOUDFLARE_API_TOKEN', 'ANTHROPIC_API_KEY', 'METRICAS_TOKEN', 'SECRETO_DEL_BORDE', 'SECRETO_DEL_BORDE_NUEVO',
  // Los textos legales apagados (ADR-027): quien los quiera encendidos los pone en su `entorno`.
  'LEGAL_PUBLICAR', 'LEGAL_NOMBRE', 'LEGAL_DOMICILIO', 'LEGAL_LUGAR',
];

/** Los textos legales encendidos, con datos de quien opera Carta inventados y evidentes: va en `entorno`. */
export const TEXTOS_ENCENDIDOS = {
  LEGAL_PUBLICAR: 'si',
  LEGAL_NOMBRE: 'Persona de Prueba Zzyzx',
  LEGAL_DOMICILIO: 'Calle de Ejemplo 404, Colonia Inventada',
  LEGAL_LUGAR: 'Ciudad Ficticia, Estado Imaginario',
};

/**
 * El entorno de la app de los guiones. Lo de fuera va **vacío, no borrado**: `Settings` lee `.env` de la raíz para toda
 * variable que no esté en el entorno, y una variable vacía manda sobre el archivo. `puerto` es el de uvicorn: va en
 * `DOMINIO_PANEL` para que la redirección de la carta al panel no salga hacia el puerto 80.
 */
export function entornoDelServidor(base, carpeta, token, puerto) {
  const env = {
    ...entornoHeredado(),
    ENTORNO: 'desarrollo',
    DOMINIO: 'localhost',
    DOMINIO_PANEL: `panel.localhost:${puerto}`,
    // En local nada va delante de la API: el acceso con Firebase no abre ningún origen en la política.
    FIREBASE_CSP_CONNECT_SRC: '',
    FIREBASE_CSP_SCRIPT_SRC: '',
    FIREBASE_CSP_FRAME_SRC: '',
    DATABASE_URL_SYNC: base.href,
    DATABASE_URL: base.href.replace(/^postgres(?:ql)?(?:\+\w+)?:/, 'postgresql+asyncpg:'),
    SECRET_KEY: randomBytes(32).toString('base64url'),
    ALMACEN_LOCAL_RUTA: join(carpeta, 'datos'),
    FRONTEND_DIST: join(carpeta, 'dist'),
    CARTA_GUION_TOKEN: token,
    CARTA_GUION_PADRE: String(process.pid),
    // Varios guiones corren a la vez contra un PostgreSQL de 100 conexiones y cada servidor son dos workers: con el pool
    // de la aplicación (10 + 10 por worker) no caben. Quien necesite más lo pide en `entorno` y dice por qué (T-4.92).
    DB_POOL_SIZE: '1',
    DB_MAX_OVERFLOW: '4',
    PYTHONPATH: [RAIZ, CARPETA].join(delimiter),
  };
  for (const clave of [...EN_BLANCO, ...Object.keys(env).filter((k) => k.startsWith('CLOUDFLARE_'))]) env[clave] = '';
  return env;
}

/** Antes de crear nada: qué falta, con su nombre. */
function comprobarRequisitos(dist) {
  if (process.platform === 'win32') throw new Error('Los guiones con servidor propio sólo corren en Linux o WSL.');
  const faltan = [];
  try {
    require.resolve('playwright');
  } catch {
    faltan.push('playwright (Node no lo localiza: instálalo global o apunta NODE_PATH a él)');
  }
  try {
    execFileSync('psql', ['--version'], { stdio: 'ignore', timeout: PLAZO_PSQL_MS });
  } catch {
    faltan.push('psql (el cliente de PostgreSQL)');
  }
  if (!process.env.DATABASE_URL_SYNC) faltan.push('DATABASE_URL_SYNC (un PostgreSQL de esta máquina; en la nube lo deja el hook de sesión)');
  if (!existsSync(join(dist, 'index.html'))) faltan.push('el build, frontend/dist (`npm --prefix frontend run build`)');
  if (faltan.length > 0) throw new Error(`Falta para correr este guion: ${faltan.join('; ')}.`);
}

// ── El servidor ──────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Una petición a un nombre que Node no resuelve (`panel.localhost`, `carta.test`): conecta a 127.0.0.1 y escribe el
 * `Host`, que es por lo que la API sabe a qué dirección le hablan. `puerto` sustituye al de la URL cuando delante hay
 * un frente con HTTPS y se quiere hablar con uvicorn.
 */
export function pedir(url, { metodo = 'GET', cabeceras = {}, cuerpo, puerto } = {}) {
  const destino = new URL(url);
  return new Promise((listo, falla) => {
    const salida = request(
      { host: '127.0.0.1', port: puerto ?? destino.port, method: metodo, path: destino.pathname + destino.search, headers: { ...cabeceras, host: destino.host } },
      (respuesta) => {
        const trozos = [];
        respuesta.on('data', (trozo) => trozos.push(trozo));
        respuesta.on('error', falla);
        respuesta.on('end', () => {
          const texto = Buffer.concat(trozos).toString('utf8');
          let datos = null;
          try {
            datos = JSON.parse(texto);
          } catch {
            // no es JSON
          }
          listo({ estado: respuesta.statusCode, cabeceras: respuesta.headers, texto, datos });
        });
      },
    );
    salida.setTimeout(30_000, () => salida.destroy(new Error('La API no contestó en 30 s.')));
    salida.on('error', falla);
    salida.end(cuerpo);
  });
}

/** Corre un paso de la preparación. Su salida no se enseña (la semilla imprime códigos y PIN); su error, tachado. */
function paso(nombre, args, env) {
  try {
    execFileSync('uv', ['run', ...args], { cwd: RAIZ, env, encoding: 'utf8', stdio: ['ignore', 'ignore', 'pipe'], timeout: PLAZO_PASO_MS });
  } catch (error) {
    const cola = String(error.stderr ?? '').trim().split('\n').slice(-12).join('\n');
    const porque = error.code === 'ETIMEDOUT' ? `pasó de ${PLAZO_PASO_MS / 60_000} min` : limpio(cola);
    throw new Error(`Falló la preparación (${nombre}):\n${porque}`);
  }
}

/** El Python del proyecto, para correr otra versión del código sin que `uv` le arme un entorno nuevo. */
export const pythonDelProyecto = () =>
  execFileSync('uv', ['run', 'python', '-c', 'import sys; print(sys.executable)'], { cwd: RAIZ, env: entornoHeredado(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: PLAZO_PASO_MS }).trim();

/**
 * Un uvicorn con **dos** workers y el entorno dado, hasta que `/ready` contesta 200. `arbol` corre otra versión del
 * código (con el Python del proyecto); sin él, la de este árbol. Si el guion muere, se apaga solo.
 */
export async function arrancarApi({ env, reserva, registro, arbol, workers = 2 }) {
  const { puerto } = reserva;
  const salida = openSync(registro, 'a');
  const deUvicorn = ['servidor_de_guiones:app', '--app-dir', CARPETA, '--host', '127.0.0.1', '--port', String(puerto), '--workers', String(workers), '--timeout-graceful-shutdown', '3'];
  const [programa, args] = arbol ? [pythonDelProyecto(), ['-m', 'uvicorn', ...deUvicorn]] : ['uv', ['run', 'uvicorn', ...deUvicorn]];
  const opciones = { cwd: arbol ?? RAIZ, env: arbol ? { ...env, PYTHONPATH: [arbol, CARPETA].join(delimiter) } : env, detached: true, stdio: ['ignore', salida, salida] };
  const proceso = await lanzarEn(reserva, () => spawn(programa, args, opciones));
  closeSync(salida);

  const matar = (senal) => {
    if (proceso.pid === undefined) return;
    try {
      process.kill(-proceso.pid, senal); // el grupo entero: uv, uvicorn y sus dos workers
    } catch {
      // ya no hay grupo
    }
  };
  const alSalir = () => matar('SIGKILL');
  process.on('exit', alSalir);
  const muerto = () => proceso.exitCode !== null || proceso.signalCode !== null;

  async function detener() {
    matar('SIGTERM');
    await esperarA(muerto, { plazo: 8000 });
    matar('SIGKILL');
    process.off('exit', alSalir);
  }

  // Sólo se pregunta cuando **este** uvicorn dice que abrió el puerto: si no pudo, ahí puede contestar otro programa.
  const listo = await esperarA(
    async () => {
      if (muerto()) return true;
      if (!readFileSync(registro, 'utf8').includes('Uvicorn running on')) return false;
      return (await pedir(`http://localhost:${puerto}/ready`)).estado === 200;
    },
    { plazo: 90_000, paso: 250 },
  );
  if (!listo || muerto()) {
    const cola = readFileSync(registro, 'utf8').trim().split('\n').slice(-20).join('\n');
    await detener();
    const ocupado = cola.includes('Address already in use') ? ` el puerto ${puerto} ya estaba tomado cuando uvicorn quiso abrirlo. Vuelve a correr.` : '';
    throw new Error(`El servidor no arrancó:${ocupado}\n${limpio(cola)}`);
  }
  return { puerto, detener };
}

/**
 * Un servidor propio para esta corrida: base nueva (`carta_guion_…`), `alembic upgrade head`, la semilla «La Ceiba»,
 * una **copia** del build (`frontend/dist` si no se da otro: un guion que reescribe `sw.js` no toca el del repositorio)
 * y uvicorn con **dos** workers en un puerto libre (`puerto.mjs`). Se apaga con `detener()` o, si el guion muere, al salir del proceso.
 * En WebKit, delante va un HTTPS (`frente`): `origen` y `origenPanel` son los suyos y `puerto` sigue siendo el de uvicorn.
 * `entorno` añade o sustituye variables de la app, `token` es el del dueño de mentira y `workers` baja los dos de fábrica.
 */
export async function prepararServidor({ dist = join(RAIZ, 'frontend', 'dist'), entorno = {}, token: tokenDado, workers } = {}) {
  comprobarRequisitos(dist);
  const origenBase = urlDeLaBase();
  const nombre = `carta_guion_${Date.now()}_${process.pid}`;
  psqlEn(origenBase, `create database ${nombre} template template0`);
  const base = new URL(origenBase);
  base.pathname = `/${nombre}`;

  const carpeta = mkdtempSync(join(tmpdir(), 'carta-guion-'));
  const borrar = () => rmSync(carpeta, { recursive: true, force: true });
  const apis = [];
  // Desde que existe la carpeta: una interrupción la borra también (cada API se mata en su propio `exit`). Si el guion
  // muere sin poder atenderla (`kill -9`), `servidor_de_guiones.py` apaga su grupo (`CARTA_GUION_PADRE`).
  const interrumpido = () => process.exit(130);
  process.on('exit', borrar);
  process.on('SIGINT', interrumpido);
  process.on('SIGTERM', interrumpido);

  let frente = null;
  async function detener() {
    frente?.cerrar();
    await Promise.all(apis.map((api) => api.detener()));
    process.off('exit', borrar);
    process.off('SIGINT', interrumpido);
    process.off('SIGTERM', interrumpido);
    borrar();
  }

  try {
    const copia = join(carpeta, 'dist');
    cpSync(dist, copia, { recursive: true });
    const token = secreto(tokenDado ?? randomBytes(32).toString('hex'), 'token');
    // Retenido hasta que uvicorn va a tomarlo: en medio corren `alembic` y la semilla (`puerto.mjs`).
    const reserva = await reservarPuerto();
    const { puerto } = reserva;
    // En WebKit lo que ve el navegador es el frente con HTTPS, y la API lo tiene que saber: con su puerto en `DOMINIO`
    // salen bien el origen permitido, los enlaces y la redirección al panel. Node sigue hablando con uvicorn (`puerto`).
    frente = WEBKIT ? await abrirFrenteLocal() : null;
    const delFrente = frente ? { DOMINIO: `localhost:${frente.puerto}`, DOMINIO_PANEL: `panel.localhost:${frente.puerto}` } : {};
    const env = { ...entornoDelServidor(base, carpeta, token, puerto), ...delFrente, ...entorno };
    if (frente) frente.estado.destino = puerto;

    paso('alembic upgrade head', ['alembic', 'upgrade', 'head'], env);
    paso('scripts/seed.py', ['python', 'scripts/seed.py'], env);
    apis.push(await arrancarApi({ env, reserva, registro: join(carpeta, 'uvicorn.log'), workers }));

    // Con `DOMINIO` propio (un frente delante) lleva ya su puerto; sin él, el de uvicorn.
    const esquema = frente ? 'https' : 'http';
    const conPuerto = (dominio) => `${esquema}://${dominio.includes(':') ? dominio : `${dominio}:${puerto}`}`;
    const origen = conPuerto(env.DOMINIO);
    const origenPanel = conPuerto(env.DOMINIO_PANEL);
    const sql = (consulta) => psqlEn(base, consulta);
    /** La API del dueño (`/api/v1/admin`, sólo en la dirección del panel): la única puerta que abre un token propio. */
    const admin = async (metodo, ruta, cuerpo) => {
      const r = await pedir(`${origenPanel}/api/v1/admin${ruta}`, {
        metodo,
        puerto,
        cabeceras: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        cuerpo: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
      });
      return { estado: r.estado, datos: r.datos };
    };
    /** Las mesas de la semilla en orden. El código de cada una queda anotado como secreto. */
    const mesas = () =>
      sql(`select m.numero || '|' || m.codigo_publico from mesa m join restaurante r on r.id = m.restaurante_id where r.slug = '${SLUG}' and m.activa order by m.numero`)
        .split('\n')
        .filter(Boolean)
        .map((fila) => {
          const [numero, codigo] = fila.split('|');
          return { numero: Number(numero), codigo: secreto(codigo, 'codigo') };
        });
    /** Lo que el dueño hace en su panel con el código que enseña un aparato: aprobarlo y ponerle nombre. */
    const aprobarAparato = async (codigo, nombreAparato) => {
      secreto(codigo, 'codigo-de-aparato');
      const rid = sql(`select id from restaurante where slug = '${SLUG}'`);
      const r = await admin('POST', `/restaurantes/${rid}/aparatos`, { codigo, nombre: nombreAparato });
      if (r.estado !== 200 && r.estado !== 201) throw new Error(`El dueño no pudo aprobar el aparato (HTTP ${r.estado}).`);
      return { ...r.datos, baja: () => admin('POST', `/restaurantes/${rid}/aparatos/${r.datos.id}/baja`) };
    };
    /** Otra API sobre la misma base: otra versión del código (`arbol`) con su build (`suDist`), en su propio puerto. */
    const arrancarOtra = async ({ arbol, dist: suDist, nombre: etiqueta, entorno: suEntorno = {}, workers }) => {
      const api = await arrancarApi({ env: { ...env, FRONTEND_DIST: suDist, ...suEntorno }, reserva: await reservarPuerto(), registro: join(carpeta, `uvicorn-${etiqueta}.log`), arbol, workers });
      apis.push(api);
      return api;
    };

    // El token sólo lo conoce este proceso y este servidor: `verificar-baja.mjs` se lo entrega al panel de guion.
    return { origen, origenPanel, puerto, frente, token, dist: copia, sql, admin, mesas, aprobarAparato, arrancarOtra, detener };
  } catch (error) {
    await detener();
    throw error;
  }
}

// ── El otro worker ───────────────────────────────────────────────────────────────────────────────────────────────

/** Lo que el worker atrasado tarda en procesar cada aviso: más que la lectura y su repetición (T-4.87). */
export const ATRASO_DEL_AVISO_MS = 700;

/** «El otro worker», que todavía no se enteró: otra API sobre la misma base, de **un** worker, que procesa cada aviso tarde. */
export const arrancarAtrasada = (servidor, { ms = ATRASO_DEL_AVISO_MS, ...otra } = {}) =>
  servidor.arrancarOtra({ dist: servidor.dist, nombre: 'atrasada', workers: 1, entorno: { CARTA_GUION_AVISO_ATRASADO_MS: String(ms) }, ...otra });

/**
 * Desde aquí, las lecturas (`GET`) de `rutas` que haga la página las contesta `otra`, con sus cabeceras y su cookie; la
 * línea sigue en la de siempre. Con dos workers a quién le toca cada petición es azar: así cae donde hace falta. Devuelve
 * con qué quitarlo. En WebKit lo hace el frente, porque `route.fulfill` no deja contestar un 304: ahí vale para toda
 * página abierta, no sólo para ésta. `cuantas()` dice cuántas de las que esperan una versión (`X-Carta-Version`) le han
 * tocado, y `tras(promesa)` retiene las siguientes hasta que se cumpla (`sinEnterarse`).
 */
export async function desviarLecturas(servidor, pagina, otra, rutas) {
  let cuantas = 0;
  let antes = Promise.resolve();
  const contarla = (cabeceras) => {
    if (cabeceras['x-carta-version'] === undefined) return Promise.resolve();
    cuantas += 1;
    return antes;
  };
  const conCuenta = (quitar) => Object.assign(quitar, { cuantas: () => cuantas, tras: (promesa) => void (antes = promesa) });
  if (WEBKIT) {
    const { estado } = servidor.frente;
    estado.interceptar = (peticion, _salida, seguir) => {
      if (peticion.method !== 'GET' || !rutas.includes(peticion.url)) return false;
      void contarla(peticion.headers).then(() => seguir(otra.puerto));
      return true;
    };
    return conCuenta(async () => void (estado.interceptar = null));
  }
  const esDeEsas = (url) => rutas.includes(url.pathname);
  const contestar = async (ruta) => {
    if (ruta.request().method() !== 'GET') return ruta.fallback();
    const { pathname } = new URL(ruta.request().url());
    await contarla(ruta.request().headers());
    try {
      // `route.continue` a otro puerto perdería la cookie; `route.fetch` la conserva.
      await ruta.fulfill({ response: await ruta.fetch({ url: `http://localhost:${otra.puerto}${pathname}` }) });
    } catch {
      // La página se cerró, o abortó la lectura, mientras la otra contestaba.
    }
  };
  await pagina.route(esDeEsas, contestar);
  return conCuenta(() => pagina.unroute(esDeEsas, contestar));
}

/**
 * La versión de lo que `otra` tiene en su memoria: una lectura con las cookies de la página que no dice qué espera. Si no
 * tenía nada la lee de la base, así que también sirve para que la tenga. `null` si no contesta 200.
 */
export async function enSuMemoria(pagina, otra, ruta) {
  const cookies = await pagina.context().cookies();
  const r = await pedir(`http://localhost:${otra.puerto}${ruta}`, { cabeceras: { Cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; ') } });
  return r.estado === 200 ? r.cabeceras.etag : null;
}

/** A qué plazo se mira si `otra` sigue sin enterarse: uno que va al día ya se enteró, y al atrasado le faltan 600 ms. */
const CONTROL_DEL_ATRASO_MS = 100;

/**
 * Hace la escritura y comprueba que `otra` **sigue contestando lo de antes**: si ya se enteró, el paso saldría bien sin
 * probar nada. Mientras lo mira, `dejar` retiene las lecturas que esperan una versión, que la pondrían al día. Devuelve
 * si `otra` iba atrasada y cuándo terminó la escritura.
 */
export async function sinEnterarse({ pagina, otra, ruta, dejar, escribir }) {
  const antes = await enSuMemoria(pagina, otra, ruta);
  let soltar;
  dejar?.tras(new Promise((r) => (soltar = r)));
  try {
    await escribir();
    const en = Date.now();
    await esperar(CONTROL_DEL_ATRASO_MS);
    return { atrasada: antes !== null && (await enSuMemoria(pagina, otra, ruta)) === antes, en };
  } finally {
    soltar?.();
  }
}

// ── La línea que se queda callada ────────────────────────────────────────────────────────────────────────────────

/**
 * Entre el navegador y la API, para callar una línea de avisos (`ruta`) sin que nadie la cierre: el router que se quedó
 * sin internet con la tableta en el wifi (T-4.89). Todo lo demás pasa igual. En Chromium es otro puerto de `localhost`
 * (`origen`); en WebKit, el frente que ya está delante.
 *
 * `lineas` son las que se han abierto por aquí, en orden. De cada una: `latidos`, los que ya le llegaron al navegador;
 * `callar()`, desde cuándo no le llega nada; `tragado`, los bytes que la API mandó y se perdieron; y `cerrada`, si la soltó
 * el navegador. `dejar()` lo quita.
 *
 * `repartir(peticion)`, si se da, dice a qué puerto va cada petición que quiera mover (a la API atrasada, T-4.95), o
 * `'cortar'` si se pierde en el camino; con `undefined` va a la de siempre.
 */
export async function abrirIntermediario(servidor, ruta, repartir = () => undefined) {
  const lineas = [];
  const pasar = (peticion, salida, puerto = repartir(peticion)) => {
    if (puerto === 'cortar') return void salida.destroy();
    const linea = peticion.url.split('?')[0] === ruta ? { latidos: 0, dijo: [], callada: false, tragado: 0, cerrada: false, callar: () => void (linea.callada = true) } : null;
    if (linea) lineas.push(linea);
    const headers = WEBKIT ? { ...peticion.headers, 'x-forwarded-proto': 'https' } : peticion.headers;
    // Sin reutilizar conexiones: uvicorn cierra a los 5 s la que está quieta, y la petición que sale en ese instante falla.
    const adentro = request({ host: '127.0.0.1', port: puerto ?? servidor.puerto, method: peticion.method, path: peticion.url, headers, agent: false }, (respuesta) => {
      salida.writeHead(respuesta.statusCode, respuesta.headers);
      salida.flushHeaders();
      respuesta.on('data', (trozo) => {
        if (linea?.callada) return void (linea.tragado += trozo.length);
        if (linea && String(trozo).includes('latido')) linea.latidos += 1;
        for (const [, evento, datos] of linea ? String(trozo).matchAll(/event: (\w+)\r?\ndata: (.*)/g) : []) linea.dijo.push({ t: Date.now(), evento, version: /"etag":\s*"((?:\\.|[^"\\])*)"/.exec(datos)?.[1].replaceAll('\\', '') ?? null });
        salida.write(trozo);
      });
      // Si la API se va, a quien está detrás de una línea callada tampoco le llega eso.
      respuesta.on('close', () => linea?.callada || (respuesta.complete ? salida.end() : salida.destroy()));
    });
    adentro.on('error', () => linea?.callada || salida.destroy());
    salida.on('close', () => {
      if (linea) linea.cerrada = true;
      adentro.destroy();
    });
    peticion.pipe(adentro);
  };
  if (WEBKIT) {
    const { estado } = servidor.frente;
    estado.interceptar = (peticion, salida) => {
      const puerto = repartir(peticion);
      if (puerto === undefined && peticion.url.split('?')[0] !== ruta) return false;
      pasar(peticion, salida, puerto ?? servidor.puerto);
      return true;
    };
    return { origen: servidor.origen, lineas, dejar: () => void (estado.interceptar = null) };
  }
  const delante = createServer((peticion, salida) => pasar(peticion, salida));
  await new Promise((listo) => delante.listen(0, '127.0.0.1', listo));
  const dejar = () => {
    delante.closeAllConnections();
    delante.close();
  };
  return { origen: `http://localhost:${delante.address().port}`, lineas, dejar };
}

/**
 * La pantalla de control: la misma app sin el plazo del silencio (`PLAZO_SILENCIO_MS` de `canal.ts`). Si a ella también le
 * llega el cambio, la línea no estaba callada y el paso no probó nada. `window.__plazosQuitados` dice que había qué quitar.
 */
export const sinPlazoDeSilencio = (contexto) =>
  contexto.addInitScript(() => {
    const poner = window.setTimeout.bind(window);
    window.__plazosQuitados = 0;
    window.setTimeout = (fn, ms, ...resto) => {
      if (ms !== 40_000) return poner(fn, ms, ...resto);
      window.__plazosQuitados += 1;
      return 0;
    };
  });

/** Espera a que a cada una le llegue un latido y las calla: antes del primero, el respaldo de 60 s taparía el fallo. */
export async function callarTrasUnLatido(lineas) {
  const latieron = await esperarA(() => lineas.every((l) => l.latidos > 0), { plazo: 40_000, paso: 50 });
  for (const linea of lineas) linea.callar();
  return latieron;
}

// ── Entrar como una persona ──────────────────────────────────────────────────────────────────────────────────────

/** Peticiones HTTP con sus cookies, como un teléfono sin pantalla. */
export class ClienteHttp {
  constructor(base, puerto) {
    this.base = base;
    this.puerto = puerto;
    this.cookies = new Map();
  }
  async pedir(metodo, ruta, cuerpo, cabeceras = {}) {
    const r = await pedir(`${this.base}${ruta}`, {
      metodo,
      puerto: this.puerto,
      cabeceras: { 'Content-Type': 'application/json', Cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '), ...cabeceras },
      cuerpo: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
    for (const linea of r.cabeceras['set-cookie'] ?? []) {
      const [par] = linea.split(';');
      const corte = par.indexOf('=');
      this.cookies.set(par.slice(0, corte), secreto(par.slice(corte + 1), 'cookie'));
    }
    return { estado: r.estado, datos: r.datos };
  }
}

const exigir = (que, r, ...estados) => {
  if (!estados.includes(r.estado)) throw new Error(`${que}: HTTP ${r.estado} ${r.datos?.error?.codigo ?? ''}`.trim());
  return r.datos;
};

/** Un teléfono del personal ya autorizado y con la persona dentro. Todo por la API real (ADR-019, Spec 004). */
export class PersonalDeGuion {
  static async entrar(servidor, { persona = 'Marisol', aparato = 'Teléfono del guion' } = {}) {
    const http = new ClienteHttp(`${servidor.origen}/api/v1/op`, servidor.puerto);
    const { codigo } = exigir('pedir el código del aparato', await http.pedir('POST', '/aparatos/codigo', { slug: SLUG }), 200, 201);
    await servidor.aprobarAparato(codigo, aparato);
    const espera = exigir('recoger la autorización', await http.pedir('GET', '/aparatos/codigo'), 200);
    if (espera.estado !== 'autorizado') throw new Error(`El aparato quedó ${espera.estado}, no autorizado.`);
    const { personas } = exigir('la lista de nombres', await http.pedir('GET', `/personal/${SLUG}`), 200);
    const quien = personas.find((p) => p.nombre === persona);
    if (!quien) throw new Error(`No está ${persona} en la semilla.`);
    exigir('entrar con el PIN', await http.pedir('POST', '/entrar', { slug: SLUG, personal_id: quien.id, pin: PIN_DESARROLLO }), 200);
    return new PersonalDeGuion(http);
  }

  constructor(http) {
    this.http = http;
  }

  async mesa(numero) {
    const piso = exigir('leer las mesas', await this.http.pedir('GET', '/mesas'), 200);
    const mesa = piso.mesas.find((m) => m.numero === numero);
    if (!mesa) throw new Error(`No hay mesa ${numero}.`);
    return mesa;
  }

  /** «Liberar» una mesa sin cargos: cierra su sesión. */
  async liberar(numero) {
    const mesa = await this.mesa(numero);
    exigir(`liberar la mesa ${numero}`, await this.http.pedir('POST', `/mesas/${mesa.id}/liberar`, { sesion_id: mesa.sesion_id }), 200);
  }

  /** «Dar entrada» en una mesa: las seis cifras y la dirección del QR de la llave (`/m/llave#…`). */
  async darEntrada(numero) {
    const mesa = await this.mesa(numero);
    const llave = exigir(`dar entrada en la mesa ${numero}`, await this.http.pedir('POST', `/mesas/${mesa.id}/dar-entrada`, { sesion_id: mesa.sesion_id }), 201);
    const clave = secreto(new URL(llave.enlace).hash.slice(1), 'secreto');
    return { cifras: secreto(llave.cifras, 'cifras'), clave, rutaLlave: `/m/llave#${clave}` };
  }
}

/** Un comensal sin pantalla que se une con las cifras que le enseña el personal, en la mesa cuyo QR escaneó. */
export class ComensalHttp {
  static async sentar(servidor, personal, mesa) {
    const comensal = new ComensalHttp(new ClienteHttp(`${servidor.origen}/api/v1/p`, servidor.puerto));
    const { cifras } = await personal.darEntrada(mesa.numero);
    exigir(`unirse a la mesa ${mesa.numero}`, await comensal.http.pedir('POST', '/sesion/entrar', { codigo_mesa: mesa.codigo, cifras }), 200, 201);
    return comensal;
  }

  constructor(http) {
    this.http = http;
  }

  agregar(platilloId, cantidad = 1) {
    return this.http.pedir('POST', '/orden/items', { platillo_id: platilloId, cantidad }).then((r) => exigir('agregar un platillo', r, 200, 201));
  }
  confirmar() {
    return this.http.pedir('POST', '/orden/confirmar', undefined, { 'Idempotency-Key': randomUUID() }).then((r) => exigir('confirmar la orden', r, 200, 201));
  }
}

/** En la pantalla de quien escaneó: «Unirme a la mesa N», las seis cifras y «Entrar a la mesa». */
export async function unirseEnPantalla(pagina, cifras) {
  await pagina.getByRole('button', { name: /^Unirme a la mesa \d+$/ }).click({ timeout: 20_000 });
  const hoja = pagina.getByRole('dialog');
  await hoja.getByLabel('Las seis cifras de la entrada').fill(cifras);
  await hoja.getByRole('button', { name: 'Entrar a la mesa' }).click();
  await hoja.waitFor({ state: 'hidden', timeout: 20_000 });
}

/**
 * De la carta de la mesa a «Estás en la mesa N», sin recargar. Ningún botón lleva ahí desde T-4.147 (se llega con el «atrás» del
 * teléfono): se cambia la dirección como la cambiaría el navegador.
 */
export async function irALaMesa(pagina) {
  await campana(pagina).waitFor({ timeout: 20_000 });
  await pagina.evaluate(() => {
    window.history.pushState(null, '', window.location.pathname.replace(/\/menu$/, ''));
    window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
  });
  await pagina.getByRole('heading', { name: /^Estás en la mesa \d+$/ }).waitFor({ timeout: 20_000 });
}

// ── «Mi mesa» y «Mi cuenta» son páginas (T-4.147) ────────────────────────────────────────────────────────────────

/** La campana del encabezado: sólo la ve quien ya está en la mesa, en el menú y en las páginas. */
export const campana = (raiz) => raiz.getByRole('button', { name: /^Pedir algo al mesero/ });
export const MI_MESA = /^(Mi mesa|Mi orden)$/;
/**
 * El botón de la barra de abajo del menú que lleva a «Mi mesa» o, sin mesa, a lo armado. Dice lo que toca (AC-50.7), así
 * que su nombre cambia: «Mi mesa · 3 personas», «2 platillos · $490.00 · revisar», «Orden confirmada · Falta Carla»…
 * Es el único sitio de los guiones que lo sabe.
 */
export const BARRA = /^(Mi mesa|Orden confirmada|Sin pedir en esta orden|\d+ platillos?)( ·|$)/;
export const MI_CUENTA = /^(Cerrar mi cuenta|Mi cuenta|Pagar otra cuenta)$/;
/** Una página recién abierta, o que se movió sola, no atiende toques 600 ms (`mesa/esperas.ts`): se espera como una persona. */
export const ESPERA_DE_LA_PAGINA_MS = 700;

/** La página que se llama así, a la vista y ya atendiendo toques. */
export async function paginaAbierta(pagina, nombre, { plazo = 20_000 } = {}) {
  const abierta = pagina.getByRole('main', { name: nombre });
  await abierta.waitFor({ timeout: plazo });
  await pagina.waitForTimeout(ESPERA_DE_LA_PAGINA_MS);
  return abierta;
}
/** De la barra del menú a «Mi mesa» (sin mesa, «Mi orden»). */
export async function abrirMiMesa(pagina) {
  await pagina.getByRole('button', { name: BARRA }).first().click();
  return paginaAbierta(pagina, MI_MESA);
}
/**
 * El «Cerrar mi cuenta» que toca estando en «Mi mesa» (B67): el último de la página (sin nada mío enviado o, con la comida
 * entregada, el de su pie: T-4.152) y, si ahí no hay ninguno, el de la campana, que se abre. `null` si todavía no está en ninguno de los dos: la
 * cuenta se lee sola y el botón pasa de un sitio a otro.
 */
export async function botonDeCerrar(pagina) {
  const hoja = pagina.getByRole('dialog', { name: '¿Qué necesitas?' });
  if ((await hoja.count()) === 0) {
    const enLaPagina = pagina.getByRole('main', { name: MI_MESA }).getByRole('button', { name: 'Cerrar mi cuenta', exact: true });
    if ((await enLaPagina.count()) > 0) return enLaPagina.last();
    await campana(pagina).last().click();
    // Una página que acaba de moverse no atiende el toque: se vuelve a intentar.
    if (!(await hoja.waitFor({ timeout: 2_000 }).then(() => true, () => false))) return null;
  }
  const enLaHoja = hoja.getByRole('button', { name: 'Cerrar mi cuenta', exact: true });
  if (await esperarA(async () => (await enLaHoja.count()) > 0, { plazo: 3_000 })) return enLaHoja;
  await pagina.keyboard.press('Escape');
  await hoja.waitFor({ state: 'detached' });
  return null;
}
/** De «Mi mesa» a «Cerrar mi cuenta» o, ya cerrada, de la barra del menú a «Mi cuenta». */
export async function abrirMiCuenta(pagina) {
  if ((await pagina.getByRole('main', { name: MI_MESA }).count()) === 0) {
    await pagina.getByRole('button', { name: /^Mi cuenta/ }).click();
  } else {
    const abierta = pagina.getByRole('main', { name: MI_CUENTA });
    const abrio = await esperarA(
      async () => {
        if ((await abierta.count()) > 0) return true;
        const boton = await botonDeCerrar(pagina);
        await boton?.click({ timeout: 2_000 });
        return (await abierta.count()) > 0;
      },
      { plazo: 20_000, paso: ESPERA_DE_LA_PAGINA_MS },
    );
    if (!abrio) throw new Error('«Cerrar mi cuenta» no abrió «Mi cuenta», ni desde «Mi mesa» ni desde la campana.');
  }
  return paginaAbierta(pagina, MI_CUENTA);
}
/** La flecha, hasta el menú: de la cuenta se pasa por «Mi mesa» si se llegó desde ahí. */
export async function volverAlMenu(pagina) {
  const abiertas = pagina.locator('main[data-pagina]');
  while ((await abiertas.count()) > 0) {
    const nombre = await abiertas.first().getAttribute('aria-labelledby');
    await abiertas.first().getByRole('button', { name: /^Volver a/ }).click();
    await pagina.locator(`main[aria-labelledby="${nombre}"]`).waitFor({ state: 'detached' });
    await pagina.waitForTimeout(ESPERA_DE_LA_PAGINA_MS);
  }
}
/**
 * Contesta los avisos de la mesa («Entró Beto») que haya; con `cuantos`, espera antes a que salgan esos. El hueco que dejan no recibe
 * toques 600 ms (`llave/PilaDeAvisos.tsx`): se espera como una persona. En «Mi cuenta» no salen.
 */
export async function contestarAvisos(pagina, { cuantos = 0, plazo = 5_000 } = {}) {
  const botones = pagina.getByRole('region', { name: 'Avisos de la mesa' }).getByRole('button', { name: /^(Está bien|Entendido|No)$/ });
  if (cuantos > 0) await botones.nth(cuantos - 1).waitFor({ timeout: plazo }).catch(() => {});
  if ((await botones.count()) === 0) return;
  while ((await botones.count()) > 0) await botones.first().click();
  await pagina.waitForTimeout(ESPERA_DE_LA_PAGINA_MS);
}
// «Mi orden» se arma en «Mi mesa» (T-4.148). El botón dice el total, o «Sólo faltas tú» si nadie más detiene la orden; la cantidad,
// «Quitar» y la nota de un platillo están detrás de «Cantidad y nota».
export const CONFIRMAR = /^(Confirmar mi orden|Confirmar\. Sólo faltas tú)/;
/** Confirma como una persona: el pie que acaba de salir no atiende toques 600 ms. */
export async function confirmarMiOrden(raiz) {
  const boton = raiz.getByRole('button', { name: CONFIRMAR });
  await boton.waitFor();
  await new Promise((r) => setTimeout(r, ESPERA_DE_LA_PAGINA_MS));
  await boton.click();
}
/**
 * Abre «Cantidad y nota» del platillo que se llama así, o del primero; si ya está abierta, la deja. Un toque recién movida la
 * página no cuenta: se toca hasta que abre, como una persona.
 */
export async function abrirCantidadYNota(raiz, nombre) {
  const de = raiz.getByRole('button', nombre ? { name: `Cantidad y nota de ${nombre}`, exact: true } : { name: /^Cantidad y nota de / }).first();
  await de.waitFor();
  const abrio = await esperarA(async () => (await de.getAttribute('aria-expanded')) === 'true' || (await de.click(), false), { plazo: 10_000, paso: ESPERA_DE_LA_PAGINA_MS });
  if (!abrio) throw new Error('«Cantidad y nota» no abrió.');
}
/** La hoja de la campana, abierta. */
export async function abrirCampana(pagina) {
  await campana(pagina).last().click();
  const hoja = pagina.getByRole('dialog', { name: '¿Qué necesitas?' });
  await hoja.waitFor();
  return hoja;
}
/** La campana y «Llamar al mesero»; la hoja se queda abierta. */
export async function llamarAlMesero(pagina) {
  const hoja = await abrirCampana(pagina);
  await hoja.getByRole('button', { name: 'Llamar al mesero' }).click();
  return hoja;
}
/** Desde «Mi mesa», el círculo al final de las personas: la hoja con el QR y las cifras. */
export async function abrirAgregar(pagina) {
  await pagina.getByRole('main', { name: MI_MESA }).getByRole('button', { name: 'Agregar a alguien' }).click();
  const hoja = pagina.getByRole('dialog', { name: 'Agregar a alguien' });
  await hoja.waitFor();
  return hoja;
}
