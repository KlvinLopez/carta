/**
 * Lo común a los guiones de navegador de Carta (T-4.34). Aquí, y sólo aquí:
 *   - **el navegador**: el motor se elige en `MOTOR` (la tarjeta D14, WebKit, sigue sin decidir);
 *   - **el servidor**: base nueva, migraciones, semilla, copia del build y uvicorn con dos workers (`prepararServidor`);
 *   - **entrar a una mesa como una persona**: el dueño autoriza el aparato, el personal entra con su PIN y da la
 *     entrada por la API, y el comensal escribe las cifras (`PersonalDeGuion`, `unirseEnPantalla`, `ComensalHttp`);
 *   - **lo secreto**: códigos de mesa, cifras, secretos de llave, cookies y tokens nunca se imprimen (`limpio`).
 *
 * El día que cambie cómo se entra a una mesa, se arregla este archivo y no cada guion.
 *
 * Necesita `uv`, `psql`, `frontend/dist` construido y `DATABASE_URL_SYNC` con un PostgreSQL de **esta máquina**
 * (de ahí saca la base nueva de cada corrida: se crea `carta_guion_…` y **nunca** se borra ninguna).
 */
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { closeSync, cpSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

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

/** El motor de todos los guiones. Los que abren una sesión CDP (red y procesador limitados) sólo sirven en Chromium. */
const MOTOR = 'chromium';
const playwright = () => require('playwright');
export const abrirNavegador = (opciones) => playwright()[MOTOR].launch(opciones);
export const abrirPerfil = (carpeta, opciones) => playwright()[MOTOR].launchPersistentContext(carpeta, opciones);
export const dispositivo = (nombre) => playwright().devices[nombre];

// ── Esperas ──────────────────────────────────────────────────────────────────────────────────────────────────────

export const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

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

function urlDeLaBase() {
  const texto = process.env.DATABASE_URL_SYNC;
  if (!texto) throw new Error('Falta DATABASE_URL_SYNC (un PostgreSQL de esta máquina; en la nube lo deja el hook de sesión).');
  let url;
  try {
    url = new URL(texto);
  } catch {
    throw new Error('DATABASE_URL_SYNC no es una URL.');
  }
  // Los guiones siembran, abren mesas y escriben en la base: nunca contra staging ni producción (T-4.1).
  if (!esLocal(url.hostname)) throw new Error('DATABASE_URL_SYNC no apunta a esta máquina: los guiones sólo corren en local.');
  return url;
}

function psqlEn(url, sql) {
  try {
    return execFileSync('psql', [url, '-Atq', '-v', 'ON_ERROR_STOP=1', '-c', sql], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    // El error de execFileSync lleva la línea de comando con la URL y su contraseña: nunca se imprime (T-4.1).
    throw new Error('psql falló (revisa DATABASE_URL_SYNC y que PostgreSQL esté arriba).');
  }
}

// ── El servidor ──────────────────────────────────────────────────────────────────────────────────────────────────

const puertoLibre = () =>
  new Promise((listo, falla) => {
    const s = createServer();
    s.once('error', falla);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => listo(port));
    });
  });

/** Corre un paso de la preparación. Su salida no se enseña (la semilla imprime códigos y PIN); su error, tachado. */
function paso(nombre, args, env) {
  try {
    execFileSync('uv', ['run', ...args], { cwd: RAIZ, env, encoding: 'utf8', stdio: ['ignore', 'ignore', 'pipe'] });
  } catch (error) {
    const cola = String(error.stderr ?? '').trim().split('\n').slice(-12).join('\n');
    throw new Error(`Falló la preparación (${nombre}):\n${limpio(cola)}`);
  }
}

/**
 * Un servidor propio para esta corrida: base nueva (`carta_guion_…`), `alembic upgrade head`, la semilla «La Ceiba»,
 * una **copia** de `frontend/dist` (un guion que reescribe `sw.js` no toca la del repositorio) y uvicorn con **dos**
 * workers en un puerto libre. Se apaga con `detener()` o, si el guion muere, al salir del proceso.
 */
export async function prepararServidor() {
  const dist = join(RAIZ, 'frontend', 'dist');
  if (!existsSync(join(dist, 'index.html'))) throw new Error('Falta frontend/dist: corre `npm --prefix frontend run build`.');
  const origenBase = urlDeLaBase();
  const nombre = `carta_guion_${Date.now()}_${process.pid}`;
  psqlEn(origenBase.href, `create database ${nombre} template template0`);
  const base = new URL(origenBase);
  base.pathname = `/${nombre}`;

  const carpeta = mkdtempSync(join(tmpdir(), 'carta-guion-'));
  cpSync(dist, join(carpeta, 'dist'), { recursive: true });
  const token = secreto(randomBytes(32).toString('hex'), 'token');
  const env = {
    ...process.env,
    ENTORNO: 'desarrollo',
    DOMINIO: 'localhost',
    DATABASE_URL_SYNC: base.href,
    DATABASE_URL: base.href.replace(/^postgres(?:ql)?:/, 'postgresql+asyncpg:'),
    SECRET_KEY: randomBytes(32).toString('base64url'),
    ALMACEN_LOCAL_RUTA: join(carpeta, 'datos'),
    FRONTEND_DIST: join(carpeta, 'dist'),
    CARTA_GUION_TOKEN: token,
    PYTHONPATH: [RAIZ, CARPETA].join(delimiter),
  };
  // Nada de fuera: ni fotos a un bucket, ni errores a Sentry, ni correos.
  for (const clave of Object.keys(env)) if (/^(R2_|RESEND_|ALERTAS_|SENTRY_|CLOUDFLARE_|VITE_)/.test(clave)) delete env[clave];

  let proceso = null;
  const matar = (senal) => {
    if (proceso?.pid === undefined) return;
    try {
      process.kill(-proceso.pid, senal); // el grupo entero: uv, uvicorn y sus dos workers
    } catch {
      // ya no hay grupo
    }
  };
  const alSalir = () => matar('SIGKILL');
  const interrumpido = () => process.exit(130);

  async function detener() {
    matar('SIGTERM');
    await esperarA(() => proceso === null || proceso.exitCode !== null || proceso.signalCode !== null, { plazo: 8000 });
    matar('SIGKILL');
    process.off('exit', alSalir);
    process.off('SIGINT', interrumpido);
    process.off('SIGTERM', interrumpido);
    rmSync(carpeta, { recursive: true, force: true });
  }

  try {
    paso('alembic upgrade head', ['alembic', 'upgrade', 'head'], env);
    paso('scripts/seed.py', ['python', 'scripts/seed.py'], env);

    const puerto = await puertoLibre();
    const registro = join(carpeta, 'uvicorn.log');
    const salida = openSync(registro, 'a');
    proceso = spawn(
      'uv',
      ['run', 'uvicorn', 'servidor_de_guiones:app', '--app-dir', CARPETA, '--port', String(puerto), '--workers', '2', '--timeout-graceful-shutdown', '3'],
      { cwd: RAIZ, env, detached: true, stdio: ['ignore', salida, salida] },
    );
    closeSync(salida);
    process.on('exit', alSalir);
    process.on('SIGINT', interrumpido);
    process.on('SIGTERM', interrumpido);

    const origen = `http://localhost:${puerto}`;
    const listo = await esperarA(
      async () => {
        if (proceso.exitCode !== null) return true;
        return (await fetch(`${origen}/ready`)).status === 200;
      },
      { plazo: 90_000, paso: 250 },
    );
    if (!listo || proceso.exitCode !== null) {
      const cola = readFileSync(registro, 'utf8').trim().split('\n').slice(-20).join('\n');
      throw new Error(`El servidor no arrancó:\n${limpio(cola)}`);
    }

    const sql = (consulta) => psqlEn(base.href, consulta);
    /** La API del dueño (`/admin`): la única puerta que este servidor abre con un token propio. */
    const admin = async (metodo, ruta, cuerpo) => {
      const r = await fetch(`${origen}/api/v1/admin${ruta}`, {
        method: metodo,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
      });
      return { estado: r.status, datos: await r.json().catch(() => null) };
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

    return { origen, dist: join(carpeta, 'dist'), sql, admin, mesas, aprobarAparato, detener };
  } catch (error) {
    await detener();
    throw error;
  }
}

// ── Entrar como una persona ──────────────────────────────────────────────────────────────────────────────────────

/** Peticiones HTTP con sus cookies, como un teléfono sin pantalla. */
class ClienteHttp {
  constructor(base) {
    this.base = base;
    this.cookies = new Map();
  }
  async pedir(metodo, ruta, cuerpo, cabeceras = {}) {
    const r = await fetch(`${this.base}${ruta}`, {
      method: metodo,
      headers: { 'Content-Type': 'application/json', Cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '), ...cabeceras },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
    });
    for (const linea of r.headers.getSetCookie()) {
      const [par] = linea.split(';');
      const corte = par.indexOf('=');
      this.cookies.set(par.slice(0, corte), secreto(par.slice(corte + 1), 'cookie'));
    }
    return { estado: r.status, datos: await r.json().catch(() => null) };
  }
}

const exigir = (que, r, ...estados) => {
  if (!estados.includes(r.estado)) throw new Error(`${que}: HTTP ${r.estado} ${r.datos?.error?.codigo ?? ''}`.trim());
  return r.datos;
};

/** Un teléfono del personal ya autorizado y con la persona dentro. Todo por la API real (ADR-019, Spec 004). */
export class PersonalDeGuion {
  static async entrar(servidor, { persona = 'Marisol', aparato = 'Teléfono del guion' } = {}) {
    const http = new ClienteHttp(`${servidor.origen}/api/v1/op`);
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
    const comensal = new ComensalHttp(new ClienteHttp(`${servidor.origen}/api/v1/p`));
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

/** De la carta de la mesa a «Estás en la mesa N», sin recargar. */
export async function irALaMesa(pagina) {
  await pagina.getByRole('button', { name: 'Mi mesa', exact: true }).click({ timeout: 20_000 });
  await pagina.getByRole('heading', { name: /^Estás en la mesa \d+$/ }).waitFor({ timeout: 20_000 });
}
